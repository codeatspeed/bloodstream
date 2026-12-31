// Loading pages, the middleware, streams and the Vite plugin's server.
import assert from 'node:assert/strict'
import { createServer, request as ask } from 'node:http'
import { after } from 'node:test'
import { gen } from '@anomaly/tear/pbt'
import { estimateTokens, htmlToMarkdown, streamHtmlToMarkdown } from 'bloodstream'
import { fetchPage } from 'bloodstream/crawl'
import { createMarkdownMiddleware } from 'bloodstream/middleware'
import vite from 'bloodstream/vite'
import * as I from './built/internals.mjs'
import { answer, check, ticks } from './kit.mjs'

const real = globalThis.fetch
const html = gen.array(gen.constantFrom('<h1>T</h1>', '<p>é ü', '<b>x</b>', '<!-- c -->', '<nav>n</nav>', '<table><tr><td>a', '</table>', '<a href="/x">l</a>', 'text ', '<pre>a\n b</pre>', '</-- z>'), { maxLength: 8 }).map(x => x.join(''))
const sizes = gen.array(gen.int(1, 30), { maxLength: 8 })
const cut = (bytes, by) => { const out = []; let at = 0; for (const n of by) if (at < bytes.length) { out.push(bytes.subarray(at, at + n)); at += n } if (at < bytes.length) out.push(bytes.subarray(at)); return out }
const streamOf = chunks => new ReadableStream({ async pull(c) { await ticks(2); const x = chunks.shift(); if (x === undefined) c.close(); else c.enqueue(x) } })

// ---- headers stay on the site
const HOSTS = ['https://e.com', 'https://www.e.com', 'http://e.com', 'https://e.com.evil.com', 'https://o.com', 'https://e.com:444', 'https://sub.e.com']
check('a cookie goes to the site only, and never unprotected', gen.array(gen.tuple(gen.int(0, 6), gen.constantFrom(301, 302, 303, 307, 308)), { maxLength: 6 }), gen.int(0, 2), async (hops, from) => {
  const sent = [], start = new URL(HOSTS[from] + '/0')
  globalThis.fetch = async (to, init) => {
    const url = new URL(to), i = +url.pathname.slice(1)
    sent.push([url.origin, init.headers.get('cookie')])
    return i < hops.length ? answer(url.href, '', { status: hops[i][1], headers: { location: `${HOSTS[hops[i][0]]}/${i + 1}` } }) : answer(url.href, '<p>end')
  }
  const page = await fetchPage(start.href, { headers: { Cookie: 'secret' } }).finally(() => { globalThis.fetch = real })
  assert.equal(new URL(page.url).pathname, `/${hops.length}`)
  assert.equal(sent.length, hops.length + 1)
  for (const [origin, cookie] of sent) {
    const mine = origin.replace('www.', '').replace(/^https?/, '') === start.origin.replace('www.', '').replace(/^https?/, '') && (origin.startsWith('https') || start.protocol === 'http:')
    assert.equal(cookie, mine ? 'secret' : null, origin)
  }
})
check('busy servers are asked three times', gen.array(gen.constantFrom(429, 503, 200, 500, 404), { minLength: 1, maxLength: 5 }), async (codes) => {
  let n = 0
  globalThis.fetch = async (to) => { const status = codes[n++] ?? 200; return answer(String(to), '<p>x', { status, headers: { 'retry-after': '0.001' } }) }
  const stop = codes.findIndex(c => c !== 429 && c !== 503), used = stop < 0 ? codes.length + 1 : stop + 1, last = Math.min(used, 3)
  const got = await fetchPage('https://e.com/').then(() => 200, e => e.message).finally(() => { globalThis.fetch = real })
  assert.deepEqual([n, got], [last, (codes[last - 1] ?? 200) === 200 ? 200 : `HTTP ${codes[last - 1]}`])
})
const TYPES = ['text/html', 'text/html; charset=iso-8859-1', 'application/xhtml+xml', 'text/plain', 'text/markdown; charset=utf-8', 'application/pdf', '']
check('what a page is depends on its type and status', gen.int(0, 6), gen.constantFrom(200, 200, 403, 404, 500), gen.constantFrom(undefined, 'auto', true), gen.constantFrom(200, 200, 403), sizes, async (t, status, playwright, inside, by) => {
  const type = TYPES[t], text = '<h1>é</h1>' + '<p>words that are there </p>'.repeat(20), bytes = Buffer.from(text, /8859/.test(type) ? 'latin1' : 'utf8')
  globalThis.fetch = async to => answer(String(to), streamOf(cut(bytes, by)), { status, type })
  let open = 0, browsers = 0
  globalThis.pw = { launch: async () => { browsers++; return { version: () => '150.0.0.0', close: async () => { browsers-- }, newContext: async () => ({ route: async () => {}, newPage: async () => {
    open++
    return { goto: async () => ({ ok: () => inside === 200, status: () => inside, headers: () => ({ 'content-type': type }), text: async () => text }), waitForLoadState: async () => {}, waitForFunction: async () => {}, url: () => 'https://e.com/', content: async () => text, close: async () => { open-- } }
  } }) } } }
  const got = await fetchPage('https://e.com/', { playwright }).catch(e => e.message).finally(() => { globalThis.fetch = real })
  assert.deepEqual([open, browsers], [0, 0], 'left open')
  const isText = /plain|markdown/.test(type), browser = playwright === true || (playwright === 'auto' && status === 403)
  const code = browser ? inside : status
  if (code !== 200) assert.match(String(got), new RegExp(`^HTTP ${code}${playwright && code === 403 ? ', in a browser too' : '$'}`))
  else if (isText) assert.deepEqual(got, { url: 'https://e.com/', html: '', markdown: text, rendered: browser })
  else if (!browser && !/html/.test(type)) assert.match(got, /not HTML/)
  else assert.deepEqual(got, { url: 'https://e.com/', html: text, rendered: browser })
})

// ---- streams and the middleware
check('a stream gives the whole page', html, sizes, gen.bool(), async (h, by, minimal) => {
  let out = ''
  for await (const x of streamHtmlToMarkdown(streamOf(cut(Buffer.from(h), by)), { minimal })) { assert.ok(x); out += x }
  assert.equal(out, htmlToMarkdown(h, { minimal }))
})
check('a stream that breaks or is cancelled ends once', html, sizes, gen.int(0, 5), gen.bool(), async (h, by, after, cancel) => {
  const chunks = cut(Buffer.from(h + '<p>more text to come'), by); let ended = 0, n = 0
  const source = new ReadableStream({ async pull(c) { await ticks(1); if (n++ === after && !cancel) c.error(new Error('broken')); else { const x = chunks.shift(); if (x) c.enqueue(x); else c.close() } }, cancel() { ended++ } })
  const reader = streamHtmlToMarkdown(source).getReader(), will = !cancel && after <= chunks.length
  let failed = false
  try { for (let i = 0; ; i++) { if (cancel && i === after) { await reader.cancel('enough'); break } const { done } = await reader.read(); if (done) break } } catch (e) { failed = e.message === 'broken' }
  assert.equal(failed, will)
  assert.ok(ended <= 1)
})
const accept = gen.constantFrom(null, 'text/html', 'text/markdown', 'text/markdown;q=0.5, text/html', 'text/html;q=0.5, text/markdown', 'text/markdown;q=0', 'text/markdown, text/html', '*/*', 'TEXT/Markdown ; Q=0.9')
const WANTS = { 'text/markdown': 1, 'text/html;q=0.5, text/markdown': 1, 'text/markdown, text/html': 1, 'TEXT/Markdown ; Q=0.9': 1 }
check('the middleware', html, sizes, accept, gen.record({
  method: gen.constantFrom('GET', 'GET', 'HEAD', 'POST'), path: gen.constantFrom('/p', '/p.md', '/', '/index.md', '/d/index.md', '/file.md', '/.md', '/p.md?x=1'), status: gen.constantFrom(200, 200, 404),
  latin: gen.bool(), tokens: gen.bool(), suffix: gen.bool(), minimal: gen.bool(), vary: gen.constantFrom(null, 'Cookie', 'accept', '*', 'Accept-Encoding'), hono: gen.bool(),
}), async (h, by, accepts, o) => {
  const type = o.latin ? 'text/html; charset="ISO-8859-1"' : 'text/html', url = 'https://e.com' + o.path, calls = []
  const next = async (request) => {
    const { pathname } = new URL(request.url)
    calls.push(pathname)
    if (pathname === '/file.md') return answer(request.url, '# file', { type: 'text/markdown' })
    if (/\.md$/.test(pathname) || pathname === '/file') return answer(request.url, 'none', { status: 404, type: 'text/plain' })
    return answer(request.url, request.method === 'HEAD' ? null : streamOf(cut(Buffer.from(h, o.latin ? 'latin1' : 'utf8'), by)), { status: o.status, type, headers: { etag: '"1"', 'content-length': '5', 'x-own': 'y', ...(o.vary && { vary: o.vary }) } })
  }
  const { minimal, tokens, suffix, method } = o, handle = createMarkdownMiddleware({ minimal, tokens, suffix }), request = new Request(url, { method, headers: accepts ? { accept: accepts } : {} })
  let response
  if (o.hono) { const c = { req: { raw: request }, res: undefined }; await handle(c, async () => { c.res = await next(request) }); response = c.res } else response = await handle(request, next)
  const read = method === 'GET' || method === 'HEAD', wants = read && !!WANTS[accepts], isMd = /\.md(\?|$)/.test(o.path) && o.path !== '/.md', body = await response.text(), md = htmlToMarkdown(h, { minimal })
  if (o.path === '/file.md') { if (!o.hono || true) assert.equal(body, '# file'); return }
  if (o.path === '/.md') { assert.equal(response.status, 404); return }
  const viaSuffix = isMd && suffix && read && !o.hono
  if (isMd && !viaSuffix) { assert.equal(response.status, 404); return }
  if (viaSuffix && o.status !== 200) { assert.equal(response.status, 404); return }
  assert.equal(response.status, o.status)
  assert.equal(response.headers.get('x-own'), 'y')
  assert.match(response.headers.get('vary') ?? '', /(^|, ?)(accept|\*)(,|$)/i)
  if (wants || viaSuffix) {
    assert.match(response.headers.get('content-type'), /^text\/markdown/)
    assert.deepEqual([response.headers.get('etag'), response.headers.get('content-length')], [null, null])
    assert.equal(body, method === 'HEAD' ? '' : md)
    if (tokens && method === 'GET') assert.equal(response.headers.get('x-markdown-tokens'), String(estimateTokens(md)))
  } else assert.equal(Buffer.from(body).length > 0 && !o.latin && method !== 'HEAD' ? body : '', !o.latin && method !== 'HEAD' ? h : '')
})

// ---- the server of the Vite plugin, over real HTTP
let handler, site
vite({ minimal: true }).configureServer({ middlewares: { use: (h) => { handler = h } } })
const server = createServer((req, res) => handler(req, res, () => {
  const { chunks, way, status, type } = site
  site.saw = req.url
  if (way === 'head') res.writeHead(status, { 'content-type': type, etag: '"1"', 'x-own': 'y' })
  else if (way === 'reason') res.writeHead(status, 'Fine', ['content-type', type, 'x-own', 'y'])
  else { res.statusCode = status; res.setHeader('content-type', type); res.setHeader('x-own', 'y'); res.setHeader('content-length', chunks.reduce((n, c) => n + c.length, 0)) }
  const last = way === 'head' ? chunks.pop() : undefined
  for (const c of chunks) res.write(way === 'reason' ? c.toString('latin1') : c, way === 'reason' ? 'latin1' : undefined)
  res.end(last)
}))
await new Promise(done => server.listen(0, '127.0.0.1', done))
after(() => { server.closeAllConnections(); server.close() })
const load = (path, headers, method) => new Promise((done, fail) => ask({ port: server.address().port, host: '127.0.0.1', path, headers, method }, (res) => {
  const parts = []; res.on('data', d => parts.push(d)); res.on('end', () => done({ status: res.statusCode, headers: res.headers, body: Buffer.concat(parts).toString() })); res.on('error', fail)
}).on('error', fail).end())
check('the Vite server', html, sizes, gen.constantFrom('head', 'reason', 'set'), gen.constantFrom(200, 404), gen.constantFrom('text/html', 'text/html; charset=utf-8', 'text/plain'), gen.constantFrom('/p', '/p.md', '/p.md?raw', '/index.md'), gen.bool(), gen.constantFrom('GET', 'HEAD', 'POST'), async (h, by, way, status, type, path, asks, method) => {
  site = { chunks: cut(Buffer.from(h), by), way, status, type }
  const got = await load(path, asks ? { accept: 'text/markdown', connection: 'close' } : { connection: 'close' }, method)
  const page = path.endsWith('.md'), wants = method !== 'POST' && (page || (asks && path === '/p')), md = htmlToMarkdown(h, { minimal: true, frontmatter: true })
  assert.deepEqual([got.status, got.headers['x-own'], site.saw], [status, 'y', wants && page ? path.slice(0, -3).replace(/index$/, '') : path])
  const makes = wants && type !== 'text/plain'
  if (method !== 'HEAD') assert.equal(got.body, makes ? md : h)
  if (makes) assert.deepEqual([got.headers['content-type'], got.headers.etag], ['text/markdown; charset=utf-8', undefined])
})
