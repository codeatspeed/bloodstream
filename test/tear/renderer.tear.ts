// The browser is started by whichever page needs it first. Pages come in at the same time.
import { assert, choice, expect, host, test, type Choice } from '@anomaly/tear/mbt'
const { withRenderer } = await import('./built/internals.mjs')
/** works, launch: no browser starts, context: it starts and is of no use. */
const MODE = process.env.PW_MODE ?? 'works'
type Act = { op: 'open' | 'refused' | 'broken' | 'complete' | 'plain' | 'close' }
const ticks = async (n: number) => { while (n--) await Promise.resolve() }
const LONG = '<p>' + 'text from a script '.repeat(30) + '</p>', EMPTY = '<div id=r></div><script src=a.js></script>'
class World {
  launches = 0; browsers = 0; pages = 0; closed = false
  r: any = withRenderer({ playwright: 'auto' } as any, new URL('https://e.com/'), () => true)
  async launch() {
    this.launches++
    await ticks(3)
    if (MODE === 'launch') throw new Error('no chromium')
    this.browsers++
    return { version: () => '150.0.0.0', close: async () => { await ticks(1); this.browsers-- }, newContext: async () => {
      await ticks(2)
      if (MODE === 'context') throw new Error('context failed')
      return { route: async () => {}, newPage: async () => this.page() }
    } }
  }
  page() {
    this.pages++
    let at = ''
    return {
      goto: async (u: string) => {
        at = u
        await ticks(2)
        if (u.endsWith('broken')) throw new Error('net::ERR')
        return { ok: () => !u.endsWith('refused'), status: () => 403, headers: () => ({}), text: async () => '' }
      },
      waitForLoadState: async () => {}, waitForSelector: async () => {}, waitForFunction: async () => {}, url: () => at, content: async () => LONG, close: async () => { this.pages-- },
    }
  }
}
const h = host<World, Act, any, any>({
  open: () => new World(),
  async act(w, { op }) {
    ;(globalThis as any).pw = w
    if (op === 'close') { if (w.closed) return { op }; w.closed = true; await w.r.close(); return { op } }
    if (op === 'plain') return { op, html: (await w.r.complete({ url: 'https://e.com/p', html: LONG })).html }
    if (op === 'complete') return { op, html: (await w.r.complete({ url: 'https://e.com/c', html: EMPTY })).html }
    try { return { op, html: (await w.r.open('https://e.com/' + op)).html } } catch (e: any) { return { op, error: e.message } }
  },
  observe: w => ({ launches: w.launches, browsers: w.browsers, pages: w.pages, closed: w.closed, rendered: w.r.rendered }),
})
export default test<Act, { shown: number }, { h: typeof h }>({
  id: 'renderer', maxSteps: 8, concurrency: 3, hosts: { h }, state: () => ({ shown: 0 }),
  choices(w): Choice<Act>[] {
    if (w.snapshots.h.closed) return []
    const pages = (['open', 'refused', 'broken', 'complete', 'plain'] as const).map(op => choice<Act>({ op }))
    // The crawl closes it when no page is on its way.
    return w.step >= 5 ? [choice<Act>({ op: 'close' })] : pages
  },
  act(w, a) { w.hosts.h.send(a) },
  reply(w, sent, r: any) {
    if (r.op === 'refused' && MODE === 'works') expect(r.error, 'refused-says-403').toEqual('HTTP 403')
    if (r.op !== 'open' && r.op !== 'complete') return
    if (MODE === 'works') { w.state.shown++; expect(r.html, 'browser-page').toEqual(LONG) }
    else if (r.op === 'complete') expect(r.html, 'falls-back').toEqual(EMPTY)
    else assert(/^HTTP 403\. The site may/.test(r.error), 'explains', r.error)
  },
  check(w) {
    const s = w.snapshots.h
    assert(s.launches <= 1, 'one-browser', String(s.launches))
    expect(s.pages, 'pages-closed').toEqual(0)
    if (s.closed) expect(s.browsers, 'browser-closed').toEqual(0)
    expect(s.rendered, 'rendered-count').toEqual(w.state.shown)
  },
})
