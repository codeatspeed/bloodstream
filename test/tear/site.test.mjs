// Whole crawls of small made-up sites, with pages that answer in any order.
import assert from 'node:assert/strict'
import { posix } from 'node:path'
import { gen } from '@anomaly/tear/pbt'
import { crawlSite, siteMap } from 'bloodstream/crawl'
import * as I from './built/internals.mjs'
import { answer, check, ticks } from './kit.mjs'

const NAMES = ['/', '/a', '/A', '/con', '/b.html', '/x?q=1', '/x?q=2', '/%2e%2e%2fz', '/d/e/', '/LLMS'], O = 'https://e.com'
const page = gen.record({
  kind: gen.constantFrom('ok', 'ok', 'ok', 'ok', 'ok', 'missing', 'pdf', 'moved', 'image'), to: gen.int(0, 9), links: gen.array(gen.int(0, 9), { maxLength: 4 }), wait: gen.int(0, 60), size: gen.int(1, 30),
})
const site = gen.record({ pages: gen.array(page, { minLength: 10, maxLength: 10 }), listed: gen.array(gen.int(0, 9), { maxLength: 4 }), closed: gen.array(gen.int(1, 9), { maxLength: 2 }) })
const options = gen.record({
  concurrency: gen.int(1, 5), depth: gen.constantFrom(undefined, undefined, 0, 1, 2, 3), maxPages: gen.constantFrom(50, 50, 50, 1, 2, 4), maxTokens: gen.constantFrom(undefined, undefined, 40, 90),
  localLinks: gen.bool(), single: gen.bool(), sitemap: gen.constantFrom(true, true, false), images: gen.bool(), headers: gen.constantFrom(undefined, { cookie: 'x' }),
})
function serve({ pages, listed, closed }) {
  const log = { asked: [], most: 0 }; let busy = 0
  const target = (i, hops = 0) => pages[i].kind === 'moved' && i && hops < 12 ? target(pages[i].to, hops + 1) : i
  globalThis.fetch = async (to, init) => {
    const url = new URL(String(to)), at = url.pathname + url.search
    if (at === '/robots.txt') return answer(url.href, `User-agent: *\n${closed.map(i => `Disallow: ${NAMES[i]}$`).join('\n')}`, { type: 'text/plain' })
    if (at === '/sitemap.xml') return listed.length ? answer(url.href, `<urlset>${listed.map(i => `<loc>${O}${NAMES[i]}</loc>`).join('')}</urlset>`, { type: 'text/xml' }) : answer(url.href, '', { status: 404 })
    log.asked.push(at)
    log.most = Math.max(log.most, ++busy)
    const i = NAMES.indexOf(at), p = pages[i]
    await ticks(p ? p.wait : 1)
    busy--
    init?.signal?.throwIfAborted()
    if (/^\/i\d/.test(at)) return answer(url.href, 'png', { type: 'image/png' })
    if (i > 0 && p.kind === 'moved') {
      if (init.redirect === 'manual') return answer(url.href, '', { status: 302, headers: { location: NAMES[p.to] } })
      const end = target(i)
      if (pages[end].kind === 'moved' && end) throw new TypeError('fetch failed')
      return body(end)
    }
    return body(i)
  }
  const body = (i) => {
    const p = pages[i], url = O + NAMES[i]
    if (i > 0 && p.kind === 'missing') return answer(url, 'no', { status: 404 })
    if (i > 0 && p.kind === 'pdf') return answer(url, 'x', { type: 'application/pdf' })
    return answer(url, `<title>P${i}</title><h1>P${i}</h1><p>${`w${i} `.repeat(p.size)}</p>${p.links.map(l => `<a href="${NAMES[l].replace('&', '&amp;')}#s">l${l}</a> `).join('')}${p.kind === 'image' ? `<img src="/i${p.to}.png" alt=i>` : ''}`)
  }
  /** Fewest clicks to every page that can be read. */
  const reach = (depth, seeds) => {
    const at = new Map(), queue = [[0, 0], ...seeds.map(i => [i, 0])], asked = new Map(), wrong = new Set()
    const ok = i => !closed.includes(i)
    queue.sort((a, b) => a[1] - b[1])
    for (let q; (q = queue.shift());) {
      const [i, clicks] = q
      if (clicks > depth || !ok(i) || asked.has(i)) continue
      asked.set(i, clicks)
      const end = i ? target(i) : 0
      if (end && ['missing', 'pdf', 'moved'].includes(pages[end].kind)) { wrong.add(i); continue }
      if (!ok(end)) { wrong.add(i); continue }
      if (at.has(end)) continue
      at.set(end, clicks)
      for (const l of pages[end].links) queue.push([l, clicks + 1])
    }
    return { at, wrong }
  }
  return { log, reach }
}
const canonical = path => new URL(path, O).pathname + new URL(path, O).search

check('a crawl', site, options, async (s, { images, ...o }) => {
  const { log, reach } = serve(s), saved = []
  const result = await crawlSite(O + '/', { ...o, ...(images && { onImage: (path) => { saved.push(path) } }) }), { pages } = result
  const at = pages.map(p => canonical(p.url))
  assert.ok(pages.length <= o.maxPages, 'maxPages')
  if (o.maxTokens) assert.ok(pages.reduce((n, p) => n + p.tokens, 0) <= o.maxTokens, 'maxTokens')
  assert.ok(log.most <= o.concurrency, `concurrency ${log.most}`)
  for (const i of s.closed) assert.ok(!log.asked.includes(NAMES[i]) || o.headers || s.pages.some(p => p.kind === 'moved'), `asked for ${NAMES[i]}, which is closed`)
  assert.equal(new Set(at).size, at.length, 'twice')
  if (!o.headers) for (const a of new Set(log.asked)) assert.ok(log.asked.filter(x => x === a).length <= (a === '/' ? 2 : 1), `asked twice for ${a}`)
  const files = [...pages.map(p => p.path), ...saved], lower = files.map(f => f.toLowerCase())
  assert.equal(new Set([...lower, 'llms.txt', 'llms-full.txt']).size, files.length + 2, `files ${files}`)
  for (const f of files) assert.ok(!posix.normalize(f).startsWith('../') && !f.startsWith('/') && !/(^|\/)con\.md$/i.test(f), f)
  if (o.localLinks || images) for (const p of pages) {
    const left = []
    I.mapLinks(p.local, (u) => { left.push(u) })
    for (const u of left) {
      if (/^https?:/.test(u)) { assert.ok(!o.localLinks || !at.includes(canonical(u)), `${u} is there and was not made local`); continue }
      const to = decodeURIComponent(new URL(u, `${O}/${p.path.split('/').map(encodeURIComponent).join('/')}`).pathname.slice(1))
      assert.ok(files.includes(to), `${p.path} leads to ${to}`)
    }
  }
  if (o.single) {
    const inner = []
    I.mapLinks(result.single, (u) => { if (u.startsWith('#page')) inner.push(u) })
    for (const u of inner) assert.ok(result.single.includes(`<a id="${u.slice(1)}">`), u)
    if (images) for (const f of saved) assert.ok(result.single.includes(f), f)
  }
  assert.equal(result.llmsTxt.split('\n').filter(l => l.startsWith('- [')).length, pages.length, 'llms.txt')
  assert.equal(result.complete, !result.limit)
  if (result.limit === 'pages' || result.limit === 'tokens' || o.maxTokens || o.maxPages < 50) return
  // Everything within reach is there, whichever page answered first.
  const { at: right } = reach(o.depth ?? Infinity, o.sitemap ? s.listed : [])
  assert.deepEqual([...at].sort(), [...right.keys()].map(i => canonical(NAMES[i])).sort(), 'pages')
})
check('a crawl of a site map', site, options, gen.bool(), async (s, { depth, maxPages, concurrency, sitemap }, titles) => {
  serve(s)
  const result = await siteMap(O + '/', { depth, maxPages, concurrency, sitemap, titles }), links = []
  I.mapLinks(result.markdown, (u) => { links.push(u) })
  assert.ok(result.pages.length <= maxPages)
  assert.equal(new Set(result.pages.map(p => p.url)).size, result.pages.length, 'twice')
  assert.deepEqual(links.filter(u => u[0] !== '#').sort(), result.pages.map(p => p.url).sort())
  assert.equal(result.complete, !result.limit)
})

const plain = gen.record({ kind: gen.constantFrom('ok', 'ok', 'ok', 'moved'), to: gen.int(1, 9), links: gen.array(gen.int(1, 9), { maxLength: 3 }), wait: gen.constantFrom(0, 0, 40, 90, 200), size: gen.constantFrom(1) })
check('clicks are counted the short way, whichever page answers first', gen.array(plain, { minLength: 10, maxLength: 10 }), gen.int(2, 4), gen.int(2, 5), async (pages, depth, concurrency) => {
  const { reach } = serve({ pages, listed: [], closed: [] }), result = await crawlSite(O + '/', { depth, concurrency })
  assert.deepEqual(result.pages.map(p => canonical(p.url)).sort(), [...reach(depth, []).at.keys()].map(i => canonical(NAMES[i])).sort())
})
