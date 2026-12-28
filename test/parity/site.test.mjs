// What `crawl`, `sitemap`, `mcp` and an address on the command line do beyond finding pages.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { after, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { crawlSite, fetchPage, siteMap } from 'bloodstream/crawl'

const dir = mkdtempSync(join(tmpdir(), 'bloodstream-site-'))
after(() => rmSync(dir, { recursive: true, force: true }))
const PNG = Buffer.from('iVBORw0KGgo=', 'base64'), png = [200, PNG, { 'content-type': 'image/png' }]
const program = fileURLToPath(new URL('node_modules/bloodstream/bin/bloodstream.mjs', import.meta.url))

/** Serve `pages`: a body, or [status, body, headers], or a function of the request that returns one of those. */
async function serve(pages, host = '127.0.0.1') {
  const log = []
  const server = createServer((req, res) => {
    log.push(req)
    let found = pages[req.url]
    if (typeof found === 'function') found = found(req)
    const [status, body, headers] = found === undefined ? [404, 'none', {}] : Array.isArray(found) ? found : [200, found, {}]
    res.writeHead(status, { 'content-type': 'text/html', ...headers }).end(status === 304 ? undefined : body)
  })
  await new Promise(r => server.listen(0, '127.0.0.1', r))
  after(() => { server.closeAllConnections(); server.close() })
  return { base: `http://${host}:${server.address().port}`, log, pages, asked: () => log.splice(0).map(r => r.url) }
}

const run = (...args) => new Promise((done) => {
  const child = spawn(process.execPath, [program, ...args], { cwd: dir })
  let stdout = '', stderr = ''
  child.stdout.on('data', d => { stdout += d })
  child.stderr.on('data', d => { stderr += d })
  child.on('close', status => done({ status, stdout, stderr }))
})
const read = (...path) => readFileSync(join(dir, ...path), 'utf8')

test('the command converts an address', async () => {
  const { base, log } = await serve({
    '/old': [302, '', { location: '/a/page' }],
    '/a/page': '<title>T</title><nav>menu</nav><main><a href=b>b</a></main>',
    '/doc.pdf': [200, 'x', { 'content-type': 'application/pdf' }],
    '/latin': [200, Buffer.from('<p>caf\xe9', 'latin1'), { 'content-type': 'text/html; charset=iso-8859-1' }],
  })
  // Links are resolved against where the page really is.
  assert.deepEqual(await run(`${base}/old`, '--minimal', '--header', 'cookie: a=b'), { status: 0, stdout: `[b](${base}/a/b)\n`, stderr: '' })
  assert.equal(log[1].headers.cookie, 'a=b')
  assert.equal((await run(`${base}/latin`)).stdout, 'café\n')
  assert.equal(JSON.parse((await run(`${base}/old`, '--json')).stdout).title, 'T')
  assert.equal((await run(`${base}/a/page`, '-o', 'page.md', '--no-links')).status, 0)
  assert.equal(read('page.md'), 'menu\n\nb\n')
  for (const [path, reason] of [['/gone', /HTTP 404/], ['/doc.pdf', /application\/pdf, not HTML/]]) {
    const { status, stderr } = await run(base + path)
    assert.equal(status, 1)
    assert.match(stderr, reason)
  }
  assert.equal((await run('http://127.0.0.1:1/')).status, 1)
  for (const args of [['page.md', '--playwright'], [base, '--wait-for', 'p'], [base, '--header', 'nothing'], [base, base]]) assert.equal((await run(...args)).status, 2, args.join(' '))
})

test('headers go to the site and to no other', async () => {
  const other = await serve({ '/': 'other', '/i.png': png }, 'localhost')
  const { base, log } = await serve({ '/': `<a href=/away>w</a><img src="${other.base}/i.png">`, '/away': [302, '', { location: `${other.base}/` }] })
  const headers = { 'X-Key': 'secret' }
  await crawlSite(base, { headers, onImage() {} })
  assert.ok(log.length >= 3 && log.every(r => r.headers['x-key'] === 'secret'))
  await fetchPage(`${base}/away`, { headers })
  assert.deepEqual(other.log.map(r => r.url).sort(), ['/', '/', '/i.png'])
  assert.ok(other.log.every(r => r.headers['x-key'] === undefined))
})

test('links between files, one document, images and JSON lines', async () => {
  const { base } = await serve({
    '/': '<title>Home</title><h1>Home <em>page</em></h1><a href=/docs/a#part>a</a> <a href=/old>old</a> <a href=/gone>gone</a> <img src="/i/pic.png?v=1" alt=p>',
    '/old': [301, '', { location: '/docs/b' }],
    '/docs/a': '<title>A</title><h2>Sub</h2><a href="/">home</a> <a href="/docs/b">b</a><pre><code># no heading\n[x](/docs/b)</code></pre><code>[y](/)</code> <img src="/i/pic.png?v=1"><a href="https://e.com/x_(y)">e</a>',
    '/docs/b': '<title>B</title><p>b</p><img src=/i/none.png><img src=/i/page>',
    '/i/pic.png?v=1': png, '/i/page': '<p>not an image',
  })
  const result = await run('crawl', base, '--out', 'files', '--images')
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stderr, /skipped .*\/gone: HTTP 404/)
  assert.match(result.stderr, /skipped .*none\.png: HTTP 404/)
  assert.match(result.stderr, /skipped .*\/i\/page: is text\/html, not an image/)
  assert.match(result.stdout, /saved 1 image in /)
  assert.deepEqual(readFileSync(join(dir, 'files/images/pic.png')), PNG)
  assert.equal(read('files/index.md'), `# Home *page*\n\n[a](docs/a.md#part) [old](docs/b.md) [gone](${base}/gone) ![p](images/pic.png)\n`)
  assert.equal(read('files/docs/a.md'), '## Sub\n\n[home](../index.md) [b](b.md)\n\n```\n# no heading\n[x](/docs/b)\n```\n\n`[y](/)` ![](../images/pic.png)[e](https://e.com/x_\\(y\\))\n'.replace('\\(y\\)', '(y)'))
  assert.match(read('files/llms-full.txt'), new RegExp(`\\[b\\]\\(${base}/docs/b\\)`))

  const both = await run('crawl', base, '--single', 'site/all.md', '--jsonl', '-', '--images')
  assert.equal(both.status, 0, both.stderr)
  assert.ok(!existsSync(join(dir, new URL(base).hostname)), 'no directory unless asked for')
  const lines = both.stdout.trim().split('\n').map(line => JSON.parse(line))
  assert.deepEqual(lines.map(l => [new URL(l.url).pathname, l.title, l.tokens > 0]), [['/', 'Home', true], ['/docs/a', 'A', true], ['/docs/b', 'B', true]])
  const single = read('site/all.md')
  assert.ok(existsSync(join(dir, 'site/images/pic.png')))
  assert.ok(single.startsWith(`# ${new URL(base).host}\n\n3 pages, from <${base}/>\n\n## Contents\n\n- [Home](#page-1)\n- **Docs**\n  - [A](#page-2)\n  - [B](#page-3)\n\n---\n\n<a id="page-1"></a>\n\n## Home *page*\n\n<${base}/> · [Contents](#contents)\n\n[a](#page-2) [old](#page-3) [gone](${base}/gone) ![p](images/pic.png)\n`), single)
  assert.match(single, /<a id="page-2"><\/a>\n\n## A\n\n.*\n\n### Sub\n\n\[home\]\(#page-1\) \[b\]\(#page-3\)\n\n```\n# no heading\n\[x\]\(\/docs\/b\)\n```/)

  assert.equal((await run('crawl', base, '--out', 'far', '--absolute-links')).status, 0)
  assert.match(read('far/index.md'), new RegExp(`\\[a\\]\\(${base}/docs/a#part\\)`))
  for (const args of [['--images', '--out', 'x', '--single', 'y'], ['--images', '--jsonl', 'y'], ['--update', '--single', 'y'], ['--single', '-', '--jsonl', '-'], ['--delay', 'x'], ['--depth', '-1'], ['--wait-for', 'p']]) {
    assert.equal((await run('crawl', base, ...args)).status, 2, args.join(' '))
  }
})

test('an update loads only what changed', async () => {
  const tagged = (tag, body) => req => req.headers['if-none-match'] === tag ? [304, ''] : [200, body, { etag: tag }]
  const site = await serve({
    '/': tagged('"1"', '<title>Home</title><a href=/a>a</a><a href=/b>b</a><a href=/c>c</a><img src=/p.png>'),
    '/a': tagged('"a1"', 'first'), '/b': 'no tag', '/c': 'c', '/p.png': png,
  })
  const update = () => run('crawl', site.base, '--out', 'up', '--update', '--images')
  assert.match((await update()).stdout, /^4 new, 0 changed, 0 unchanged\n/)
  site.asked()
  Object.assign(site.pages, { '/a': tagged('"a2"', 'second <a href=/d>d</a>'), '/b': [500, ''], '/c': undefined, '/d': 'new' })
  const second = await update()
  assert.match(second.stdout, new RegExp(`^1 new, 1 changed, 2 unchanged\nno longer on the site, and its file is left as it is: ${site.base}/c\n`))
  assert.match(second.stderr, /\/b: HTTP 500/)
  // The links of the page that did not change are followed all the same, and the image is not loaded again.
  assert.deepEqual(site.asked().filter(url => !/robots|sitemap/.test(url)), ['/', '/', '/a', '/b', '/c', '/d'])
  assert.deepEqual(['index', 'a', 'b', 'c', 'd'].map(name => read('up', `${name}.md`)), ['[a](a.md)[b](b.md)[c](https://c.invalid)![](images/p.png)\n'.replace('https://c.invalid', `${site.base}/c`), 'second [d](d.md)\n', 'no tag\n', 'c\n', 'new\n'])

  // A limit does not make pages disappear, other options start again, and so does a broken file.
  assert.ok(!(await run('crawl', site.base, '--out', 'up', '--update', '--max-pages', '1')).stdout.includes('no longer'))
  assert.match((await run('crawl', site.base, '--out', 'up', '--update', '--no-links')).stdout, /^3 new, 0 changed, 0 unchanged/)
  writeFileSync(join(dir, 'up/.bloodstream.json'), '{')
  assert.match((await update()).stderr, /cannot be read/)
})

test('limits: tokens, clicks, delay, and no sitemap', async () => {
  const words = n => `<p>${'word '.repeat(n)}`
  const { base, asked } = await serve({
    '/': `${words(50)}<a href=/big>b</a><a href=/small>s</a>`, '/big': words(500), '/small': `${words(20)}<a href=/deep>d</a>`, '/deep': 'deep',
    '/robots.txt': [200, 'Sitemap: /map.txt', { 'content-type': 'text/plain' }], '/map.txt': [200, 'x', { 'content-type': 'text/plain' }],
  })
  const paths = ({ pages }) => pages.map(p => new URL(p.url).pathname)
  const few = await crawlSite(base, { maxTokens: 200, concurrency: 1 })
  assert.ok(few.pages.reduce((n, p) => n + p.tokens, 0) <= 200)
  assert.ok(!paths(few).includes('/big'))
  assert.match((await run('crawl', base, '--max-tokens', '5000', '--out', 'tokens')).stdout, /^ +\d+ {2}http.*\n/)
  assert.match((await run('crawl', base, '--max-tokens', '1', '--out', 'none')).stderr, /no page fits in 1 tokens/)
  assert.deepEqual(paths(await crawlSite(base, { depth: 1 })), ['/', '/big', '/small'])
  assert.deepEqual(paths(await crawlSite(base, { depth: 0 })), ['/'])
  asked()
  await crawlSite(base, { sitemap: false, depth: 0 })
  assert.ok(!asked().includes('/map.txt'))
  const from = Date.now()
  await crawlSite(base, { delay: 0.1 })
  assert.ok(Date.now() - from >= 300)
  const seen = []
  await crawlSite(base, { onProgress: p => seen.push(p) })
  assert.deepEqual([seen.length, seen.at(-1).done, seen.at(-1).total], [4, 4, 4])
})

test('feeds and text files are sitemaps too, and a map can be searched', async () => {
  const { base, pages } = await serve({ '/': 'x' })
  const plain = { 'content-type': 'text/plain' }
  Object.assign(pages, {
    '/rss.xml': `<rss><channel><link>${base}/channel</link><item><title>x</title><link>${base}/one?a=1&amp;b=2</link></item><item><link><![CDATA[${base}/two]]></link></item></channel></rss>`,
    '/atom.xml': `<feed xmlns="http://www.w3.org/2005/Atom"><link href="${base}/self"/><entry><link rel="edit" href="/edit"/><link rel="alternate" href="/three"/></entry><entry><link href="${base}/four"/></entry></feed>`,
    '/list.txt': [200, `${base}/five\r\n${base}/getting-started\n`, plain], '/notes.txt': [200, 'hello', plain],
  })
  const found = async (path, options) => (await siteMap(base + path, options)).pages.map(p => p.url.slice(base.length))
  assert.deepEqual(await found('/rss.xml'), ['/one?a=1&b=2', '/two'])
  assert.deepEqual(await found('/atom.xml'), ['/three', '/four'])
  assert.deepEqual(await found('/list.txt'), ['/five', '/getting-started'])
  assert.deepEqual(await found('/list.txt', { search: 'Started getting' }), ['/getting-started'])
  await assert.rejects(siteMap(`${base}/notes.txt`), /not a sitemap/)
})

test('a page made to be slow to read does not hold up the crawl', { timeout: 30_000 }, async () => {
  const hostile = ['<p>' + '![x '.repeat(50_000), '<p>' + '`a'.repeat(50_000), '<a '.repeat(80_000), '<!--'.repeat(80_000), '<script>'.repeat(40_000), `<a href="${' '.repeat(200_000)}`]
  const { base } = await serve({ '/': hostile.map((_, i) => `<a href=/${i}>${i}</a>`).join(' '), ...Object.fromEntries(hostile.map((page, i) => [`/${i}`, page])) })
  const start = performance.now()
  const { pages } = await crawlSite(base, { localLinks: true, single: true, stripRepeated: true, onImage() {} })
  assert.equal(pages.length, hostile.length + 1)
  assert.ok(performance.now() - start < 15_000)
})

test('repeated headers and footers go, repeated content in between stays', async () => {
  const page = (name, code = '') => `<p>Top bar</p><p>Menu</p><h1>${name}</h1><h2>Parameters</h2><p>of ${name}</p>${code}<p>Imprint</p>`
  const { base } = await serve({ '/': `${page('Home')}<a href=/a>a</a><a href=/b>b</a><a href=/c>c</a>`, '/a': page('A'), '/b': page('B', '<pre>x\n\nImprint</pre>'), '/c': '<p>Top bar</p><p>Menu</p><p>Imprint</p>' })
  const { pages } = await crawlSite(base, { stripRepeated: true })
  assert.deepEqual(pages.slice(1).map(p => p.markdown), ['# A\n\n## Parameters\n\nof A\n', '# B\n\n## Parameters\n\nof B\n\n```\nx\n\nImprint\n```\n', 'Top bar\n\nMenu\n\nImprint\n'])
  assert.match((await crawlSite(base)).pages[1].markdown, /^Top bar/)
})

/** Talk to `bloodstream mcp`. */
function connect() {
  const child = spawn(process.execPath, [program, 'mcp'], { cwd: dir, stdio: ['pipe', 'pipe', 'inherit'] })
  after(() => child.kill())
  const waiting = new Map(), notes = []
  createInterface({ input: child.stdout }).on('line', (line) => {
    const message = JSON.parse(line)
    if (waiting.has(message.id)) waiting.get(message.id)(message)
    else notes.push(message)
  })
  let last = 0
  const send = message => child.stdin.write(`${typeof message === 'string' ? message : JSON.stringify({ jsonrpc: '2.0', ...message })}\n`)
  const ask = (method, params, id = ++last) => new Promise((done) => { waiting.set(id, done); send({ id, method, params }) })
  return { child, send, ask, notes, call: async (name, args, meta) => (await ask('tools/call', { name, arguments: args, ...(meta && { _meta: meta }) })).result }
}

test('the MCP server', async () => {
  const long = Array.from({ length: 3000 }, (_, i) => `<p>Paragraph number ${i} of a long page.</p>`).join('')
  const { base, asked } = await serve({
    '/': '<title>Home</title><nav>menu</nav><main><p>hello <a href=/a>a</a><button id=go>Go</button></main>', '/a': '<title>A</title><p>a', '/long': long,
  })
  const { child, send, ask, call, notes } = connect(), version = { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientCapabilities': {} }

  // The current revision: every request stands on its own.
  const { result: found } = await ask('server/discover', { _meta: version })
  assert.deepEqual([found.resultType, found.supportedVersions, found.capabilities], ['complete', ['2026-07-28'], { tools: {} }])
  assert.deepEqual((await ask('tools/list', { _meta: { ...version, 'io.modelcontextprotocol/protocolVersion': '1900-01-01' } })).error, { code: -32022, message: 'Unsupported protocol version', data: { supported: ['2026-07-28'], requested: '1900-01-01' } })
  const { result: list } = await ask('tools/list', { _meta: version })
  assert.deepEqual([list.resultType, list.tools.map(t => t.name)], ['complete', ['read_page', 'list_pages', 'read_site', 'page_controls']])
  assert.equal((await call('read_page', { url: base }, version)).resultType, 'complete')

  // The older ones begin with a handshake.
  const { result: hello } = await ask('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } })
  assert.deepEqual([hello.protocolVersion, hello.serverInfo.name], ['2025-06-18', 'bloodstream'])
  assert.equal((await ask('initialize', { protocolVersion: 'x' })).result.protocolVersion, '2025-11-25')
  send({ method: 'notifications/initialized' })
  assert.deepEqual((await ask('ping')).result, {})

  assert.deepEqual(await call('read_page', { url: base }), { content: [{ type: 'text', text: `---\ntitle: "Home"\n---\n\nhello [a](${base}/a)\n` }] })
  assert.match((await call('read_page', { url: base, everything: true, links: false })).content[0].text, /menu\n\nhello a/)
  assert.match((await call('page_controls', { url: base })).content[0].text, /button.*#go.*"Go"/)
  assert.match((await call('list_pages', { url: base })).content[0].text, /- \[A\]\(.*\/a\)[\s\S]*following links/)
  assert.match((await call('read_site', { url: base }, { progressToken: 'p' })).content[0].text, /## Contents[\s\S]*- \[A\]\(#page-2\)/)
  assert.deepEqual(notes.at(-1), { jsonrpc: '2.0', method: 'notifications/progress', params: { progressToken: 'p', progress: 2, total: 2 } })

  // Long results come in parts, and the page is loaded once.
  asked()
  const first = (await call('read_page', { url: `${base}/long` })).content[0].text, parts = Number(/\[Part 1 of (\d+)\. Call read_page again with part: 2/.exec(first)[1])
  const last = (await call('read_page', { url: `${base}/long`, part: parts })).content[0].text
  assert.match(last, /Paragraph number 2999 of a long page\.\n\n\[Part \d+ of \d+\.\]\n$/)
  assert.deepEqual(asked(), ['/long'])

  for (const [name, args, message] of [
    ['read_page', {}, /url is missing/], ['read_page', { url: 'x' }, /not an address/], ['read_page', { url: 'file:///etc/passwd' }, /http/], ['read_page', { url: base, part: 0 }, /whole number/],
    ['read_page', { url: base, nope: 1 }, /no argument nope/], ['read_page', { url: `${base}/gone` }, /HTTP 404/], ['read_page', { url: base, part: 9 }, /only 1 part/], ['read_site', { url: base, include: 'x' }, /list of strings/],
  ]) {
    const { isError, content } = await call(name, args)
    assert.ok(isError, name)
    assert.match(content[0].text, message)
  }
  assert.equal((await ask('tools/call', { name: 'nope' })).error.code, -32602)
  assert.equal((await ask('nope')).error.code, -32601)
  send('{')
  send('[]')
  await ask('ping')
  assert.deepEqual(notes.slice(-2).map(n => n.error.code), [-32700, -32600])

  // It ends when the client does.
  const closed = new Promise(done => child.on('close', done))
  child.stdin.end()
  assert.equal(await closed, 0)
})
