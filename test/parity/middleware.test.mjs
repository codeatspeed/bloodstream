import assert from 'node:assert/strict'
import { test } from 'node:test'
import { estimateTokens } from 'bloodstream'
import { acceptsMarkdown, createMarkdownMiddleware, wantsMarkdown } from 'bloodstream/middleware'
import { Hono } from 'hono'

const HTML = '<title>T</title><nav>menu</nav><main><h1>Hi</h1><p>text</p></main>'
const html = (body = HTML, init = {}) => new Response(body, { ...init, headers: { 'content-type': 'text/html; charset=utf-8', etag: '"1"', 'content-length': '99', 'x-kept': 'yes', ...init.headers } })
const ask = (path, accept = 'text/markdown', init = {}) => new Request(`https://e.com${path}`, { ...init, headers: { accept, ...init.headers } })

test('Accept decides', () => {
  for (const yes of ['text/markdown', 'text/markdown, text/html;q=0.9, */*;q=0.1', 'text/html, TEXT/MARKDOWN', 'text/markdown;q=0.5']) assert.ok(acceptsMarkdown(yes), yes)
  for (const no of [null, '', '*/*', 'text/html,application/xhtml+xml,*/*;q=0.8', 'text/markdown;q=0', 'text/markdown;q=0.5, text/html', 'text/markdown-x']) assert.ok(!acceptsMarkdown(no), String(no))
  assert.ok(wantsMarkdown(ask('/a.md', '*/*')))
  assert.ok(!wantsMarkdown(ask('/a.md', '*/*'), { suffix: false }))
  assert.ok(!wantsMarkdown(ask('/', 'text/markdown', { method: 'POST' })))
})

test('a client that asks gets Markdown, streamed', async () => {
  let seen
  const answer = await createMarkdownMiddleware({ minimal: true })(ask('/a?b=1', 'text/markdown', { headers: { 'if-none-match': '"1"', cookie: 'c=1' } }), (request) => { seen = request; return html(HTML, { headers: { vary: 'Cookie' } }) })
  assert.equal(await answer.text(), '# Hi\n\ntext\n')
  assert.equal(answer.headers.get('content-type'), 'text/markdown; charset=utf-8')
  assert.equal(answer.headers.get('vary'), 'Cookie, Accept')
  assert.equal(answer.headers.get('x-kept'), 'yes')
  for (const name of ['etag', 'content-length', 'x-markdown-tokens']) assert.equal(answer.headers.get(name), null, name)
  // The page is asked for as HTML, so that this cannot call itself for ever.
  assert.equal(seen.url, 'https://e.com/a?b=1')
  assert.deepEqual([seen.headers.get('accept'), seen.headers.get('if-none-match'), seen.headers.get('cookie')], ['text/html', null, 'c=1'])
})

test('Markdown starts before the HTML has ended', async () => {
  let more
  const body = new ReadableStream({ start(c) { more = c; c.enqueue(new TextEncoder().encode('<h1>One</h1><p>two</p><p>three')) } })
  const answer = await createMarkdownMiddleware()(ask('/'), () => html(body))
  const reader = answer.body.getReader()
  assert.match(new TextDecoder().decode((await reader.read()).value), /^# /)
  more.close()
  await reader.cancel()
})

test('everybody else gets the HTML, marked for caches', async () => {
  const answer = await createMarkdownMiddleware()(ask('/', 'text/html,*/*'), () => html())
  assert.equal(await answer.text(), HTML)
  assert.deepEqual([answer.headers.get('vary'), answer.headers.get('etag')], ['Accept', '"1"'])
  const picture = new Response('x', { headers: { 'content-type': 'image/png' } })
  assert.equal(await createMarkdownMiddleware()(ask('/x.png'), () => picture), picture)
})

test('tokens', async () => {
  const answer = await createMarkdownMiddleware({ tokens: true })(ask('/'), () => html())
  assert.equal(answer.headers.get('x-markdown-tokens'), String(estimateTokens(await answer.text())))
})

test('.md addresses', async () => {
  const site = (request) => {
    const { pathname } = new URL(request.url)
    if (pathname === '/real.md') return new Response('# Real', { headers: { 'content-type': 'text/markdown' } })
    return ['/', '/docs/', '/docs/a'].includes(pathname) ? html(`<p>${pathname}`) : new Response('none', { status: 404 })
  }
  const get = async (path) => { const r = await createMarkdownMiddleware()(ask(path, '*/*'), site); return [r.status, await r.text()] }
  assert.deepEqual(await get('/docs/a.md'), [200, '/docs/a\n'])
  assert.deepEqual(await get('/index.md'), [200, '/\n'])
  assert.deepEqual(await get('/docs/index.md'), [200, '/docs/\n'])
  assert.deepEqual(await get('/real.md'), [200, '# Real'])
  assert.deepEqual(await get('/gone.md'), [404, 'none'])
})

test('HEAD, errors, and other encodings', async () => {
  const head = await createMarkdownMiddleware()(ask('/', 'text/markdown', { method: 'HEAD' }), () => html(null))
  assert.deepEqual([await head.text(), head.headers.get('content-type')], ['', 'text/markdown; charset=utf-8'])
  const missing = await createMarkdownMiddleware()(ask('/'), () => html('<h1>Not found</h1>', { status: 404 }))
  assert.deepEqual([missing.status, await missing.text()], [404, '# Not found\n'])
  const latin = await createMarkdownMiddleware()(ask('/'), () => html(new Uint8Array([60, 112, 62, 0xe9]), { headers: { 'content-type': 'text/html; charset=iso-8859-1' } }))
  assert.equal(await latin.text(), 'é\n')
})

test('Hono', async () => {
  const app = new Hono()
  app.use(createMarkdownMiddleware({ minimal: true }))
  app.get('/', c => c.html(HTML))
  app.get('/json', c => c.json({ a: 1 }))
  const markdown = await app.request('/', { headers: { accept: 'text/markdown' } })
  assert.deepEqual([await markdown.text(), markdown.headers.get('content-type'), markdown.headers.get('vary')], ['# Hi\n\ntext\n', 'text/markdown; charset=utf-8', 'Accept'])
  const page = await app.request('/')
  assert.deepEqual([await page.text(), page.headers.get('vary')], [HTML, 'Accept'])
  assert.deepEqual(await (await app.request('/json', { headers: { accept: 'text/markdown' } })).json(), { a: 1 })
})
