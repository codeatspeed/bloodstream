// Several converters open at once in one WASM instance, with whole conversions in between.
import { assert, choice, expect, host, test, type Choice } from '@anomaly/tear/mbt'
const { StreamConverter, htmlToMarkdown, interact } = await import('bloodstream')
const DOCS = ['<h1>Títle 😀</h1><p>one <b>two</b> <a href="/x?utm_source=a">three</a></p>', '<form><input name=__VIEWSTATE><main><table><tr><td>a|b<td>c</table></main></form>', '<ul><li>a<ul><li>b</ul><li><code>c`d</code></ul><!-- x --><pre>  y\n z</pre>' + '<p>long text here</p>'.repeat(300)]
type Act = { op: 'open'; doc: number; minimal: boolean } | { op: 'push'; slot: number; size: number } | { op: 'finish' | 'close' | 'late'; slot: number } | { op: 'whole' | 'interact'; doc: number }
interface Slot { c: any; doc: number; minimal: boolean; at: number; out: string; over: boolean }
const h = host<{ slots: Slot[] }, Act, any, any>({
  open: () => ({ slots: [] }),
  async act(app, a: any) {
    if (a.op === 'open') { app.slots.push({ c: new StreamConverter({ minimal: a.minimal }), doc: a.doc, minimal: a.minimal, at: 0, out: '', over: false }); return null }
    if (a.op === 'whole') return { got: htmlToMarkdown(DOCS[a.doc]), doc: a.doc }
    if (a.op === 'interact') return { count: (await interact(DOCS[a.doc])).elements.length }
    const s = app.slots[a.slot]
    // The other half of the same round may have ended it.
    if (s.over && a.op !== 'late') return null
    if (a.op === 'push') {
      const part = DOCS[s.doc].slice(s.at, s.at + a.size)
      s.at += a.size
      s.out += s.c.push(part)
      return null
    }
    if (a.op === 'finish') { s.over = true; s.out += s.c.finish(DOCS[s.doc].slice(s.at)); return { got: s.out, doc: s.doc, minimal: s.minimal } }
    if (a.op === 'close') { s.over = true; s.c.close(); s.c.close(); return null }
    try { s.c.push('x'); return { late: 'accepted' } } catch (e: any) { return { late: e.message } }
  },
  observe: app => ({ slots: app.slots.map(s => ({ over: s.over })) }),
})
const right = DOCS.map(d => [false, true].map(minimal => htmlToMarkdown(d, { minimal })))
export default test<Act, {}, { h: typeof h }>({
  id: 'converters', maxSteps: 40, concurrency: 3, hosts: { h }, state: () => ({}),
  choices(w): Choice<Act>[] {
    const s = w.snapshots.h.slots, out: Choice<Act>[] = [choice<Act>({ op: 'whole', doc: w.step % 3 }), choice<Act>({ op: 'interact', doc: w.step % 3 })]
    if (s.length < 6) for (const minimal of [false, true]) out.push(choice<Act>({ op: 'open', doc: (w.step + s.length) % 3, minimal }, 2))
    s.forEach((x: any, slot: number) => {
      if (x.over) { out.push(choice<Act>({ op: 'late', slot })); return }
      for (const size of [1, 7, 900]) out.push(choice<Act>({ op: 'push', slot, size }, 2))
      out.push(choice<Act>({ op: 'finish', slot }), choice<Act>({ op: 'close', slot }))
    })
    return out
  },
  act(w, a) { w.hosts.h.send(a) },
  reply(w, sent, r: any) {
    if (r?.got !== undefined) expect(r.got, 'same-as-whole').toEqual(right[r.doc][r.minimal ? 1 : 0])
    if (r?.late) assert(r.late === 'this StreamConverter is finished', 'finished-refuses', r.late)
  },
  check() {},
})
