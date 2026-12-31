// Finding every page: sitemaps and links together, subdomains, Common Crawl, pages that need a browser, pages that
// are there twice, and crawls that are interrupted.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { gzipSync } from 'node:zlib'
import { crawlSite, siteMap } from 'bloodstream/crawl'

const dir = mkdtempSync(join(tmpdir(), 'bloodstream-discover-'))
after(() => rmSync(dir, { recursive: true, force: true }))
const program = fileURLToPath(new URL('node_modules/bloodstream/bin/bloodstream.mjs', import.meta.url))

/** Serve `pages`: a body, or [status, body, headers], or a function that returns one of those. */
async function serve(pages) {
  const log = []
  const server = createServer(async (req, res) => {
    log.push(req.url)
    let found = pages[req.url]
    if (typeof found === 'function') found = await found()
    const [status, body, headers] = found === undefined ? [404, 'none', {}] : Array.isArray(found) ? found : [200, found, {}]
    res.writeHead(status, { 'content-type': 'text/html', ...headers }).end(body)
  })
  await new Promise(r => server.listen(0, '127.0.0.1', r))
  after(() => { server.closeAllConnections(); server.close() })
  return { base: `http://127.0.0.1:${server.address().port}`, pages, asked: () => log.splice(0).filter(url => !/robots|sitemap/.test(url)).sort() }
}

/** Answer `fetch` from `pages`, by whole address, while `work` runs. */
async function pretend(pages, work) {
  const real = globalThis.fetch, log = []
  globalThis.fetch = async (address, { headers }) => {
    const url = String(address), found = pages[url], range = /^bytes=(\d+)-(\d+)$/.exec(headers.get('range') ?? '')
    log.push({ url, headers })
    let response
    if (found === undefined) response = new Response('none', { status: 404 })
    else if (range) response = new Response(found.subarray(Number(range[1]), Number(range[2]) + 1), { status: 206, headers: { 'content-range': `bytes ${range[1]}-${range[2]}/${found.length}` } })
    else response = new Response(found, { headers: { 'content-type': /robots|\.json/.test(url) ? 'text/plain' : /\.xml/.test(url) ? 'text/xml' : 'text/html' } })
    Object.defineProperty(response, 'url', { value: url })
    return response
  }
  try { return await work(log) } finally { globalThis.fetch = real }
}

function start(...args) {
  const child = spawn(process.execPath, [program, ...args], { cwd: dir })
  let stdout = '', stderr = ''
  child.stdout.on('data', d => { stdout += d })
  child.stderr.on('data', d => { stderr += d })
  return { child, end: new Promise(done => child.on('close', status => done({ status, stdout, stderr }))) }
}
const run = (...args) => start(...args).end
const paths = ({ pages }) => pages.map(p => new URL(p.url).pathname)

test('pages come from the sitemap and from links', async () => {
  const site = await serve({ '/': '<a href=/linked>l</a><a href=/blog/1>b</a>', '/docs/a': '<a href=/docs/b>b</a><a href=/blog/2>b</a>', '/docs/b': 'b', '/linked': 'l', '/blog/1': '1', '/blog/2': '2' })
  const { base, pages, asked } = site
  pages['/sitemap.xml'] = `<urlset><url><loc>${base}/docs/a</loc></url></urlset>`
  const all = await crawlSite(base)
  assert.deepEqual(paths(all), ['/', '/docs/a', '/linked', '/blog/1', '/docs/b', '/blog/2'])
  assert.deepEqual([all.complete, all.left, all.limit], [true, 0, undefined])
  assert.deepEqual(paths(await crawlSite(base, { sitemap: 'only' })), ['/docs/a'])
  assert.deepEqual(paths(await crawlSite(`${base}/sitemap.xml`)), ['/docs/a'])

  // With a sitemap, links are not followed through all the pages that nobody asked for.
  asked()
  assert.deepEqual(paths(await crawlSite(base, { include: ['/docs/**'] })), ['/docs/a', '/docs/b'])
  assert.deepEqual(asked(), ['/', '/', '/docs/a', '/docs/b'])

  // It says when that was not everything.
  const few = await crawlSite(base, { maxPages: 2, concurrency: 1 })
  assert.deepEqual([few.complete, few.limit, few.left], [false, 'pages', 4])
  const near = await crawlSite(base, { depth: 0 })
  assert.deepEqual([paths(near), near.limit, near.left], [['/', '/docs/a'], 'depth', 4])
  assert.match((await run('crawl', base, '--max-pages', '2', '--out', 'few')).stdout, /\nnot complete: at least \d more pages were found and left out \(--max-pages\)\n$/)
  assert.match((await run('crawl', base, '--out', 'all')).stdout, /\ncomplete: no page that was found is left out\n$/)

  // A map loads the first page only, or all with `titles`.
  asked()
  assert.deepEqual(paths(await siteMap(base)), ['/docs/a', '/linked', '/blog/1'])
  assert.deepEqual(asked(), ['/', '/'])
  assert.deepEqual(paths(await siteMap(base, { sitemap: 'only' })), ['/docs/a'])
  assert.deepEqual(paths(await siteMap(base, { titles: true })), ['/docs/a', '/', '/linked', '/blog/1', '/docs/b', '/blog/2'])
  assert.equal((await run('crawl', base, '--sitemap-only', '--no-sitemap')).status, 2)
})

test('pages that are there twice', async () => {
  const site = await serve({}), { base, pages } = site
  const named = (path, text) => `<link rel=canonical href="${base}${path}"><p>${text}</p>`
  Object.assign(pages, {
    '/': ['/list?sort=price', '/list', '/print/list', '/a/', '/a', '/other', '/wrong', '/lost', '/b?x=1', '/b?x=2'].map(p => `<a href="${p}">${p}</a>`).join(' '),
    '/list': named('/list', 'the list'), '/list?sort=price': named('/list', 'the list, sorted'), '/print/list': named('/list', 'the list'),
    '/a/': 'same', '/a': 'same', '/other': 'same',
    // A site that names its home page everywhere, and one whose original does not exist.
    '/wrong': named('/', 'its own text'), '/lost': named('/gone', 'no original'),
    '/b?x=1': 'one', '/b?x=2': 'two',
  })
  const result = await crawlSite(base, { localLinks: true, concurrency: 1 })
  assert.deepEqual(result.pages.map(p => p.url.slice(base.length)), ['/', '/list', '/a/', '/other', '/wrong', '/lost', '/b?x=1', '/b?x=2'])
  assert.equal(result.merged, 3)
  // Links to those that are left out lead to the one that is there.
  assert.match(result.pages[0].local, /\[\/list\?sort=price\]\(list\.md\) .*\[\/print\/list\]\(list\.md\).*\[\/a\]\(a\/index\.md\)/)
})

test('subdomains', async () => {
  const pages = {
    'https://example.com/': '<a href=http://www.example.com/a>a</a><a href=https://docs.example.com/x>x</a><a href=https://docs.example.com/no>n</a><a href=https://notexample.com/>n</a><a href=https://down.example.com/>d</a>',
    'https://example.com/a': 'a',
    'https://docs.example.com/robots.txt': 'User-agent: *\nDisallow: /no',
    'https://docs.example.com/sitemap.xml': '<urlset><url><loc>https://docs.example.com/listed</loc></url></urlset>',
    'https://docs.example.com/x': '<a href=https://example.com/a>a</a>', 'https://docs.example.com/listed': 'listed', 'https://docs.example.com/no': 'no', 'https://notexample.com/': 'n',
  }
  await pretend(pages, async (log) => {
    assert.deepEqual((await crawlSite('https://example.com/')).pages.map(p => p.url), ['https://example.com/', 'https://example.com/a'])
    log.length = 0
    const result = await crawlSite('https://example.com/', { subdomains: true, localLinks: true, headers: { cookie: 'secret' } })
    assert.deepEqual(result.pages.map(p => p.url), ['https://example.com/', 'https://example.com/a', 'https://docs.example.com/x', 'https://docs.example.com/listed'])
    assert.deepEqual(result.pages.map(p => p.path), ['index.md', 'a.md', 'docs.example.com/x.md', 'docs.example.com/listed.md'])
    assert.equal(result.pages[2].local, '[a](../a.md)\n')
    assert.ok(!log.some(({ url }) => url.endsWith('/no') || url.includes('notexample')))
    for (const { url, headers } of log) assert.equal(headers.get('cookie'), url.startsWith('https://example.com/') ? 'secret' : null, url)
  })
})

test('pages that only Common Crawl knows', async () => {
  const dir = 'https://data.commoncrawl.org/cc-index/collections/CC-TEST/indexes/'
  const line = (key, url, status = '200', type = 'text/html') => `${key} 2026 ${JSON.stringify({ url, status, 'mime-detected': type })}\n`
  // Three blocks for the site, among many of others, so that it has to be searched for.
  const others = (from, n) => Array.from({ length: n }, (_, i) => `${from}${String(i).padStart(5, '0')})/ 2026\tcdx-00000.gz\t0\t1\t1\n`)
  const blocks = [
    line('com,exampl)/', 'https://exampl.com/') + line('com,example)/', 'http://www.example.com/') + line('com,example)/old', 'https://example.com/old?ref=x'),
    line('com,example)/old', 'https://example.com/old') + line('com,example)/gone', 'https://example.com/gone') + line('com,example)/moved', 'https://example.com/moved', '301') + line('com,example)/pic', 'https://example.com/pic', '200', 'image/png'),
    line('com,example,docs)/x', 'https://docs.example.com/x') + line('com,example-shop)/', 'https://example-shop.com/'),
  ].map(text => gzipSync(text))
  let at = 0
  const own = blocks.map((block, i) => `${['com,exampl)/', 'com,example)/old', 'com,example,docs)/x'][i]} 2026\tcdx-00001.gz\t${(at += block.length) - block.length}\t${block.length}\t2\n`)
  const pages = {
    'https://index.commoncrawl.org/collinfo.json': '[{"id":"CC-TEST"},{"id":"CC-OLD"}]',
    [`${dir}cluster.idx`]: Buffer.from([...others('com,a', 9000), ...own, ...others('com,z', 9000)].join('')),
    [`${dir}cdx-00001.gz`]: Buffer.concat(blocks),
    'https://example.com/': 'home', 'https://example.com/old': 'old', 'https://docs.example.com/x': 'x',
  }
  await pretend(pages, async (log) => {
    const result = await crawlSite('https://example.com/', { commonCrawl: true, headers: { cookie: 'secret' } })
    assert.deepEqual(result.pages.map(p => p.url), ['https://example.com/', 'https://example.com/old'])
    assert.deepEqual([result.errors, result.complete], [[], true], 'that a page is gone is no error')
    const asked = log.filter(({ url }) => url.includes('commoncrawl'))
    assert.ok(asked.length < 20 && asked.every(({ headers }) => !headers.has('cookie')))
    assert.deepEqual((await crawlSite('https://example.com/', { commonCrawl: true, subdomains: true })).pages.map(p => p.url), ['https://example.com/', 'https://example.com/old', 'https://docs.example.com/x'])
    pages['https://example.com/sitemap.xml'] = '<urlset><url><loc>https://example.com/listed</loc></url></urlset>'
    const map = await siteMap('https://example.com/', { commonCrawl: true })
    assert.deepEqual([map.pages.map(p => new URL(p.url).pathname), map.unchecked], [['/listed', '/', '/old', '/gone'], 3])

    // Without it, the crawl goes on.
    delete pages['https://index.commoncrawl.org/collinfo.json']
    const without = await crawlSite('https://example.com/', { commonCrawl: true })
    assert.deepEqual([without.pages.length, without.errors.map(e => e.reason)], [1, ['Common Crawl cannot be used: HTTP 404', 'HTTP 404']])
  })
})

test('a browser for the pages that need one', async () => {
  const script = '<script src=/app.js></script>', long = `<p>${'text '.repeat(100)}</p>`
  const { base } = await serve({ '/': `<div id=root>Loading</div>${script}`, '/full': long + script, '/short': 'short', '/app': `<div id=root></div>${script}` })
  const args = ['crawl', base, '--out', 'browser']
  const without = await run(...args)
  assert.match(without.stderr, /^1 page had almost no text, perhaps because it needs scripts: playwright is not installed/)

  // Stands in for Playwright, which finds the links and the text that the scripts make.
  const module = join(dir, 'node_modules/playwright')
  mkdirSync(module, { recursive: true })
  writeFileSync(join(module, 'package.json'), '{ "name": "playwright", "main": "index.js" }')
  writeFileSync(join(module, 'index.js'), `
    const { appendFileSync } = require('node:fs')
    const newPage = async () => {
      let at
      return {
        goto: async (url) => { at = url; appendFileSync('shown.txt', new URL(url).pathname + '\\n'); return { ok: () => true, status: () => 200, headers: () => ({}) } },
        waitForLoadState: async () => {}, waitForSelector: async () => {}, waitForFunction: async () => {}, close: async () => {}, url: () => at,
        content: async () => '<p>' + 'made by a script '.repeat(9) + '</p><a href=/full>f</a><a href=/short>s</a><a href=/app>a</a>',
      }
    }
    exports.chromium = { launch: async () => ({ version: () => '150.0.0.0', newContext: async () => ({ newPage, route: async () => {} }), close: async () => {} }) }`)
  const shown = () => existsSync(join(dir, 'shown.txt')) ? readFileSync(join(dir, 'shown.txt'), 'utf8').trim().split('\n').sort() : []
  assert.equal((await run(...args, '--no-playwright')).stderr, '')
  assert.deepEqual(shown(), [])
  const result = await run(...args)
  assert.deepEqual([result.status, result.stderr], [0, ''])
  assert.match(result.stdout, /^wrote 4 pages[^\n]*\n2 pages needed a browser\n/)
  assert.deepEqual(shown(), ['/', '/app'])
  assert.match((await run(`${base}/app`)).stdout, /made by a script/)
  assert.equal((await run(`${base}/app`, '--no-playwright')).stdout, '')
  for (const args of [['crawl', base], [base]]) assert.equal((await run(...args, '--playwright', '--no-playwright')).status, 2)

  // A browser that starts and cannot be used is closed again.
  writeFileSync(join(module, 'index.js'), `
    const { appendFileSync } = require('node:fs')
    exports.chromium = { launch: async () => ({ version: () => '150.0.0.0', newContext: async () => { throw new Error('no context') }, close: async () => { appendFileSync('closed.txt', 'x') } }) }`)
  assert.match((await run(`${base}/app`, '--playwright')).stderr, /no context/)
  assert.equal(readFileSync(join(dir, 'closed.txt'), 'utf8'), 'x')
})

test('links are read as browsers read them', async () => {
  const { base } = await serve({
    '/': '<a title="a > b" href="/a">x</a><a title="see href=/no" href=/b>x</a><!--><a href=/c>x</a><!-- <a href=/no>x</a> --><a data-href=/no\nhref = \'/d\'>x</a><a href=/e rel="x nofollow">x</a><p title="<a href=/no>">x</p><textarea><a href=/no></textarea>',
    ...Object.fromEntries(['/a', '/b', '/c', '/d', '/e', '/no'].map(path => [path, path])),
  })
  assert.deepEqual(paths(await crawlSite(base)), ['/', '/a', '/b', '/c', '/d'])
})

test('clicks are counted the short way, whichever page answers first', async () => {
  const link = (...to) => to.map(path => `<a href=${path}>x</a>`).join('')
  // /near is slow, so /shared is first found by the long way.
  const { base, pages } = await serve({ '/': link('/far', '/near'), '/far': link('/further'), '/further': link('/shared'), '/shared': link('/behind') + 'shared', '/behind': 'behind' })
  let found
  const long = new Promise((done) => { found = done })
  pages['/shared'] = () => { found(); return link('/behind') + 'shared' }
  pages['/near'] = async () => { await long; return link('/shared') + 'near' }
  assert.deepEqual(paths(await crawlSite(base, { depth: 3, concurrency: 2 })).sort(), ['/', '/behind', '/far', '/further', '/near', '/shared'])
})

test('robots.txt with many stars does not hold up the crawl', { timeout: 30_000 }, async () => {
  const rules = `User-agent: *\nDisallow: /${'*a'.repeat(12)}b\nDisallow: /*/no*x$\n${`Disallow: a${' '.repeat(4000)}b\n`.repeat(300)}`, long = `/${'a'.repeat(1000)}`
  const { base } = await serve({ '/robots.txt': [200, rules, { 'content-type': 'text/plain' }], '/': `<a href=${long}>x</a><a href=/d/no/x>x</a><a href=/d/no/xy>x</a>`, [long]: 'long', '/d/no/x': 'no', '/d/no/xy': 'yes' })
  const start = performance.now()
  assert.deepEqual(paths(await crawlSite(base)), ['/', long, '/d/no/xy'])
  assert.ok(performance.now() - start < 5000)
})

test('an interrupted crawl goes on', async () => {
  const site = await serve({}), { base, pages, asked } = site
  const names = Array.from({ length: 12 }, (_, i) => `/p${i}`)
  let hold = true
  const reached = new Promise((done) => {
    for (const [i, name] of names.entries()) pages[name] = () => i < 6 || !hold ? `<title>${name}</title>${name}` : (done(), new Promise(() => {}))
  })
  pages['/'] = names.map(name => `<a href=${name}>x</a>`).join('')
  const args = ['crawl', base, '--out', 'long', '--concurrency', '1'], first = start(...args)
  await reached
  first.child.kill('SIGINT')
  // Windows has no signals: there it ends at once, and what is in the file counts all the same.
  const { status, stderr } = await first.end
  if (process.platform !== 'win32') {
    assert.equal(status, 130, stderr)
    assert.match(stderr, /interrupted\. 7 pages are kept: run the same command again to go on/)
  }
  assert.deepEqual(readdirSync(join(dir, 'long')), ['.bloodstream.jsonl.partial'])
  // As if it had been in the middle of a line.
  appendFileSync(join(dir, 'long/.bloodstream.jsonl.partial'), '["page","http')

  hold = false
  asked()
  const second = await run(...args)
  assert.equal(second.status, 0, second.stderr)
  assert.match(second.stderr, /going on with a crawl that was interrupted: 7 pages are there already/)
  assert.match(second.stdout, /^wrote 13 pages/)
  assert.deepEqual(asked(), ['/', ...names.slice(6)].sort())
  assert.equal(readFileSync(join(dir, 'long/p3.md'), 'utf8'), '/p3\n')
  assert.ok(!existsSync(join(dir, 'long/.bloodstream.jsonl.partial')), 'nothing is left when it is done')
  assert.equal((await run(...args)).stderr, '')

  // The network goes away: what is there is kept, and not every page that is left is called broken.
  const more = Array.from({ length: 60 }, (_, i) => `/m${i}`)
  const gone = await serve({ '/': more.map(name => `<a href=${name}>x</a>`).join('') })
  for (const name of more) gone.pages[name] = () => { throw 0 }
  const server = createServer((req, res) => { req.url === '/' ? res.writeHead(200, { 'content-type': 'text/html' }).end(gone.pages['/']) : /^\/m/.test(req.url) ? req.socket.destroy() : res.writeHead(404).end() })
  await new Promise(r => server.listen(0, '127.0.0.1', r))
  after(() => { server.closeAllConnections(); server.close() })
  const lost = await run('crawl', `http://127.0.0.1:${server.address().port}`, '--single', 'lost.md')
  assert.equal(lost.status, 1)
  assert.match(lost.stderr, /does not answer any more: .*\. 1 page is kept: run the same command again to go on\n$/)
  assert.ok(existsSync(join(dir, '.lost.md.bloodstream.jsonl.partial')) && !existsSync(join(dir, 'lost.md')))
})
