// A crawl that is interrupted, loses the end of its file, goes on, and is updated later, against a site that changes.
import { mkdtempSync, rmSync, statSync, truncateSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, choice, expect, host, test, type Choice } from '@anomaly/tear/mbt'
const { crawlSite } = await import('bloodstream/crawl'), { openStore } = await import('./built/internals.mjs')
type Act = { op: 'crawl'; stop: number; slow?: string } | { op: 'cut'; bytes: number } | { op: 'edit' | 'remove'; path: string }
interface Page { v: number; links: string[]; etag: boolean }
const LINKS: Record<string, string[]> = { '/': ['/a', '/b', '/r'], '/a': ['/c', '/'], '/b': ['/c', '/d', '/none'], '/c': ['/e'], '/d': ['/a'], '/e': ['/b'] }
const ORIGIN = 'https://site.test'
class World {
  dir = mkdtempSync(join(tmpdir(), 'tear-crawl-'))
  pages = new Map<string, Page>(Object.entries(LINKS).map(([path, links], i) => [path, { v: 0, links, etag: i % 2 === 0 }]))
  last = new Map<string, string>(); fetched = 0; stop = 0; slow?: string; controller = new AbortController()
  fetch = async (to: any, init: any = {}): Promise<Response> => {
    const url = new URL(String(to)), n = ++this.fetched
    if (this.stop && n >= this.stop) this.controller.abort()
    for (let i = (n * 7 + url.pathname.length) % 5; i--;) await Promise.resolve()
    // /d is there twice, also as /r, and either can be the first to answer.
    if (url.pathname === this.slow) await new Promise(done => setTimeout(done, 3))
    init.signal?.throwIfAborted()
    const path = url.pathname === '/r' ? '/d' : url.pathname, page = this.pages.get(path)
    const etag = page?.etag ? `"${page.v}"` : '', same = etag && new Headers(init.headers).get('if-none-match') === etag
    const response = !page ? new Response('no', { status: 404 }) : same ? new Response(null, { status: 304 })
      : new Response(`<title>T ${path}</title><h1>Page ${path}</h1><p>version ${page.v}</p>` + page.links.map(l => `<a href="${l}">to ${l}</a> `).join(''), { headers: { 'content-type': 'text/html', ...(etag && { etag }) } })
    Object.defineProperty(response, 'url', { value: ORIGIN + path })
    return response
  }
}
const texts = (result: any) => Object.fromEntries(result.pages.map((p: any) => [p.url, p.markdown]).sort())
const h = host<World, Act, any, any>({
  open: () => new World(),
  async act(w, a) {
    const file = join(w.dir, 'state.jsonl'), partial = file + '.partial'
    if (a.op === 'edit') { w.pages.get(a.path)!.v++; return null }
    if (a.op === 'remove') { w.pages.delete(a.path); return null }
    if (a.op === 'cut') { truncateSync(partial, Math.max(0, statSync(partial).size - a.bytes)); return null }
    globalThis.fetch = w.fetch as any
    w.fetched = 0; w.stop = a.stop; w.slow = a.slow; w.controller = new AbortController()
    const store = await openStore(file, 'same', { update: true, restart: false, images: w.dir }), got: any[] = []
    let result
    try { result = await crawlSite(ORIGIN + '/', { store, concurrency: 3, signal: w.controller.signal, onPage: (p: any) => { got.push(p) } }) }
    catch (e: any) { await store.close(); return { interrupted: e.name } }
    await store.finish(true)
    w.stop = 0; w.slow = undefined
    const fresh = await crawlSite(ORIGIN + '/', { concurrency: 3 }), before = w.last
    w.last = new Map(Object.entries(texts(fresh)) as any)
    const changes = Object.fromEntries(got.map(p => [p.url, p.change ?? null]).sort())
    const expected = Object.fromEntries([...w.last].map(([url, md]) => [url, !before.has(url) ? 'new' : before.get(url) === md ? 'unchanged' : 'changed']))
    return { pages: texts({ pages: got }), fresh: texts(fresh), changes, expected, first: !before.size, gone: [...new Set(result.gone.map((u: string) => u.replace('/r', '/d')))].sort(), left: [...before.keys()].filter(url => !w.last.has(url)).sort(), errors: result.errors.map((e: any) => e.url).sort(), freshErrors: fresh.errors.map((e: any) => e.url).sort() }
  },
  observe: w => ({ partial: existsSync(join(w.dir, 'state.jsonl.partial')), pages: [...w.pages.keys()] }),
  close: (w) => { rmSync(w.dir, { recursive: true, force: true }) },
})
export default test<Act, {}, { h: typeof h }>({
  id: 'crawl', maxSteps: 14, hosts: { h }, state: () => ({}),
  choices(w): Choice<Act>[] {
    const s = w.snapshots.h, out: Choice<Act>[] = [choice<Act>({ op: 'crawl', stop: 0 }, 3), ...['/d', '/r'].map(slow => choice<Act>({ op: 'crawl', stop: 0, slow }, 2)), ...[3, 5, 6, 7, 8, 9].map(stop => choice<Act>({ op: 'crawl', stop }))]
    // What an interrupted crawl has loaded stays as it was then, so the site only changes between crawls.
    if (s.partial) for (const bytes of [1, 2, 40, 300]) out.push(choice<Act>({ op: 'cut', bytes }))
    else for (const path of s.pages) { out.push(choice<Act>({ op: 'edit', path })); if (path !== '/') out.push(choice<Act>({ op: 'remove', path })) }
    return out
  },
  act(w, a) { w.hosts.h.send(a) },
  reply(w, sent, r: any) {
    if (!r) return
    if (r.interrupted) { assert(r.interrupted === 'AbortError', 'only-interrupted', r.interrupted); return }
    expect(r.pages, 'same-pages-as-a-fresh-crawl').toEqual(r.fresh)
    expect(r.errors, 'same-errors').toEqual(r.freshErrors)
    if (!r.first) expect(r.changes, 'right-changes').toEqual(r.expected)
    expect(r.gone, 'right-gone').toEqual(r.left)
  },
  check() {},
})
