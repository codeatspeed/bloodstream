import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { gzipSync } from 'node:zlib'
import { crawlSite, parseRobots } from 'bloodstream/crawl'

const dir = mkdtempSync(join(tmpdir(), 'bloodstream-crawl-'))
after(() => rmSync(dir, { recursive: true, force: true }))

/** Serve `pages`, and note what was asked for and how many requests there were at once. */
async function serve(pages) {
  const log = []
  let now = 0
  const server = createServer(async (req, res) => {
    log.push(req.url)
    log.most = Math.max(log.most ?? 0, ++now)
    await new Promise(r => setTimeout(r, 5))
    now--
    const found = pages[req.url]
    const [status, body, headers] = found === undefined ? [404, 'none', {}] : Array.isArray(found) ? found : [200, found, {}]
    res.writeHead(status, { 'content-type': 'text/html', ...headers }).end(body)
  })
  await new Promise(r => server.listen(0, '127.0.0.1', r))
  after(() => { server.closeAllConnections(); server.close() })
  return { base: `http://127.0.0.1:${server.address().port}`, log, pages }
}
const urls = ({ pages }) => pages.map(p => new URL(p.url).pathname + new URL(p.url).search)

test('follows links of the same site, breadth first', async () => {
  const other = await serve({ '/': 'other' })
  const { base, log } = await serve({
    '/': `<title>Home</title><a href=/b>b</a> <a href="a/?utm_source=x#part">a</a> <a href=/b#x>b</a> <a href="${other.base}/">other</a> <a href=/file.pdf>pdf</a>
      <a href="mailto:x@y.z">m</a> <a rel=nofollow href=/no>no</a> <!-- <a href=/comment>c</a> --> <script>'<a href=/script>'</script> <a href=/moved>m</a> <a href=/away>w</a>`,
    '/a/': '<h1>A</h1><a href="c.html">c</a><a href=/?q=1&amp;r=2>q</a>', '/a/c.html': '<h1>C</h1>', '/b': '<h1>B</h1><a href=/gone>gone</a>',
    '/?q=1&r=2': 'query', '/moved': [302, '', { location: '/b' }], '/away': [302, '', { location: `${other.base}/` }],
  })
  const result = await crawlSite(base)
  assert.deepEqual(urls(result), ['/', '/b', '/a/', '/a/c.html', '/?q=1&r=2'])
  assert.deepEqual(result.pages.map(p => p.path), ['index.md', 'b.md', 'a/index.md', 'a/c.md', 'index@q=1&r=2.md'])
  assert.deepEqual(result.errors.map(e => [new URL(e.url).pathname, e.reason.replace(/:\d+/g, '')]), [['/away', 'redirects to http://127.0.0.1/'], ['/gone', 'HTTP 404']])
  assert.match(result.llmsTxt, /^# Home\n\n## Pages\n\n- \[Home\]\(index\.md\)\n- \[B\]\(b\.md\)/)
  assert.match(result.pages[2].markdown, new RegExp(`\\[c\\]\\(${base}/a/c\\.html\\)`))
  assert.ok(!log.includes('/no') && !log.includes('/comment') && !log.includes('/script') && !log.includes('/file.pdf'))
})

test('prefers the sitemap, also an index of compressed ones', async () => {
  const site = await serve({ '/': '<a href=/unlisted>u</a>', '/one': 'one', '/two': 'two', '/unlisted': 'u', '/img.png': 'x' })
  const { base, log } = site
  Object.assign(site.pages, {
    '/robots.txt': [200, 'Sitemap: /maps/index.xml', { 'content-type': 'text/plain' }],
    '/maps/index.xml': `<sitemapindex><sitemap><loc>${base}/maps/a.xml.gz</loc></sitemap></sitemapindex>`,
    '/maps/a.xml.gz': gzipSync(`<urlset><url><loc>${base}/one</loc></url><url><loc> <![CDATA[${base}/two]]> </loc></url><url><loc>https://elsewhere.example/</loc></url><url><loc>${base}/img.png</loc></url></urlset>`),
  })
  assert.deepEqual(urls(await crawlSite(base)), ['/', '/one', '/two'])
  assert.ok(!log.includes('/unlisted') && !log.includes('/img.png'))
})

test('respects robots.txt', async () => {
  const text = { 'content-type': 'text/plain' }
  const { base, log } = await serve({
    '/robots.txt': [200, 'User-agent: *\nDisallow: /private\nAllow: /private/ok$\n', text],
    '/': '<a href=/private/x>x</a><a href=/private/ok>ok</a>', '/private/ok': 'ok', '/private/x': 'x',
  })
  assert.deepEqual(urls(await crawlSite(base)), ['/', '/private/ok'])
  assert.ok(!log.includes('/private/x'))
  await assert.rejects(crawlSite((await serve({ '/robots.txt': [200, 'User-agent: *\nDisallow: /', text], '/': 'x' })).base), /robots\.txt does not allow/)
  await assert.rejects(crawlSite((await serve({ '/robots.txt': [500, ''], '/': 'x' })).base), /HTTP 500/)

  const rules = parseRobots('User-agent: other\nDisallow: /\n\nUser-agent: a\nUser-Agent: Bloodstream # me\nCrawl-delay: 2\nDisallow: /*.php$\nDisallow: /a+b\nDisallow:\n\nuser-agent: *\nDisallow: /')
  const allows = path => rules.allows(new URL(path, 'https://e.com'))
  assert.deepEqual([rules.delay, allows('/'), allows('/x.php'), allows('/x.php?y'), allows('/a+b/c'), allows('/aab')], [2, true, false, true, false, true])
})

test('limits: pages, requests at once, and paths', async () => {
  const pages = { '/': Array.from({ length: 40 }, (_, i) => `<a href=/docs/${i}>${i}</a><a href=/blog/${i}>${i}</a>`).join('') }
  for (let i = 0; i < 40; i++) pages[`/docs/${i}`] = pages[`/blog/${i}`] = `<p>${i}`
  const { base, log } = await serve(pages)
  const some = await crawlSite(base, { maxPages: 7, concurrency: 3 })
  assert.equal(some.pages.length, 7)
  assert.ok(log.most === 3, `${log.most} requests at once`)
  assert.ok(log.length <= 7 + 3, `${log.length} requests`)
  const docs = await crawlSite(base, { include: ['/docs/*'], exclude: ['/docs/1?'], maxPages: 100 })
  assert.equal(docs.pages.length, 30)
  assert.ok(urls(docs).every(u => u.startsWith('/docs/')))
  await assert.rejects(crawlSite(base, { maxPages: 0 }), TypeError)
  await assert.rejects(crawlSite('ftp://e.com'), TypeError)
})

test('tries again when the server is busy, and gives up on a slow page', async () => {
  let times = 0
  const site = await serve({ '/': '<a href=/busy>b</a>' })
  Object.defineProperty(site.pages, '/busy', { get: () => ++times === 1 ? [429, '', { 'retry-after': '0' }] : 'fine' })
  assert.deepEqual(urls(await crawlSite(site.base)), ['/', '/busy'])
  const slow = createServer((req, res) => { if (req.url === '/') res.writeHead(200, { 'content-type': 'text/html' }).end('<a href=/slow>s</a>'); else if (req.url !== '/slow') res.writeHead(404).end() })
  await new Promise(r => slow.listen(0, '127.0.0.1', r))
  after(() => { slow.closeAllConnections(); slow.close() })
  const result = await crawlSite(`http://127.0.0.1:${slow.address().port}`, { timeout: 300 })
  assert.deepEqual([result.pages.length, result.errors[0].reason], [1, 'no answer within 0.3 s'])
})

test('file names cannot leave the directory', async () => {
  const names = ['/%2e%2e%2f%2e%2e%2fetc%2fpasswd', '/a%5c..%5cb', '/CON', '/x%00y', '/Case', '/case', '/...']
  const { base } = await serve({ '/': names.map(n => `<a href="${n}">x</a>`).join(''), ...Object.fromEntries(names.map(n => [n, 'x'])) })
  const { pages } = await crawlSite(base)
  assert.deepEqual(pages.map(p => p.path), ['index.md', '.._.._etc_passwd.md', 'a_.._b.md', '_CON.md', 'x_y.md', 'Case.md', 'case-2.md', '_.md'])
})

test('the command', async () => {
  const { base } = await serve({ '/': '<title>Home</title><nav>menu</nav><main><p>hello <a href=/docs/a>a</a></p></main>', '/docs/a': '<title>A</title><p>a' })
  const run = (...args) => new Promise((done) => {
    const child = spawn(process.execPath, [fileURLToPath(new URL('node_modules/bloodstream/bin/bloodstream.mjs', import.meta.url)), 'crawl', ...args], { cwd: dir })
    let stdout = '', stderr = ''
    child.stdout.on('data', d => { stdout += d })
    child.stderr.on('data', d => { stderr += d })
    child.on('close', status => done({ status, stdout, stderr }))
  })
  const good = await run(base, '--out', 'site', '--minimal', '--frontmatter', '--no-links')
  assert.deepEqual([good.status, good.stderr], [0, ''])
  assert.match(good.stdout, /^wrote 2 pages, llms\.txt and llms-full\.txt to /)
  assert.deepEqual(readdirSync(join(dir, 'site'), { recursive: true }).sort(), ['docs', join('docs', 'a.md'), 'index.md', 'llms-full.txt', 'llms.txt'])
  assert.equal(readFileSync(join(dir, 'site/index.md'), 'utf8'), '---\ntitle: "Home"\n---\n\nhello a\n')

  assert.match((await run('--help')).stdout, /--max-pages/)
  for (const args of [[], ['a', 'b'], [base, '--max-pages', '0'], [base, '--nope']]) assert.equal((await run(...args)).status, 2, args.join(' '))
  assert.equal((await run('http://127.0.0.1:1')).status, 1)
  // Playwright is not installed here, and nothing should be written.
  const browser = await run(base, '--playwright', '--out', 'none')
  assert.equal(browser.status, 1)
  assert.match(browser.stderr, /npm install playwright/)
  assert.ok(!existsSync(join(dir, 'none')))
})
