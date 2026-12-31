// Real Chromium: shadow trees, slots and frames in any nesting.
import assert from 'node:assert/strict'
import { after } from 'node:test'
import { gen } from '@anomaly/tear/pbt'
import { htmlToMarkdown } from 'bloodstream'
import { composed } from './built/internals.mjs'
import { check } from './kit.mjs'
import { createRequire } from 'node:module'

// The real one is where the other tests have it. The one here only pretends.
let chromium
try { ({ chromium } = createRequire(new URL('../parity/package.json', import.meta.url))('playwright')) } catch { console.log('Playwright is not installed in test/parity') }
const browser = await chromium?.launch(), page = await browser?.newPage()
after(() => browser?.close())

const leaf = gen.int(0, 0).map(() => ({ t: 'word' })), kids = inner => gen.array(inner, { maxLength: 3 })
const level = inner => gen.oneOf(leaf, gen.tuple(gen.constantFrom('div', 'p', 'b', 'ul', 'main', 'section', 'h2', 'x-y'), kids(inner)).map(([tag, k]) => ({ t: 'el', tag, kids: k })),
  gen.tuple(kids(inner), kids(inner), gen.constantFrom('all', 'none', 'named', 'fallback'), gen.bool()).map(([shadow, light, slot, first]) => ({ t: 'shadow', shadow, light, slot, first })))
const deep = level(level(level(leaf))), framed = kids(gen.oneOf(deep, kids(gen.oneOf(deep, kids(deep).map(k => ({ t: 'frame', kids: k })))).map(k => ({ t: 'frame', kids: k }))))

/** Gives every word a number. Returns those that can be seen, in the order in which they are. */
function number(nodes, count, seen = true) {
  const out = []
  for (const x of nodes) {
    if (x.t === 'word') { x.n = count.n++; if (seen) out.push(x.n) } else if (x.t === 'shadow') {
      const slotted = x.slot === 'all' || x.slot === 'named', shadow = number(x.shadow, count, seen)
      const light = number(x.light, count, seen && slotted && x.light.length > 0)
      // A slot shows its own words where nothing is given to it.
      x.own = count.n++
      const middle = x.slot === 'none' ? [] : slotted && x.light.length ? light : seen ? [x.own] : []
      out.push(...x.first ? [...middle, ...shadow] : [...shadow, ...middle])
    } else out.push(...number(x.kids, count, seen))
  }
  return out
}
function build(nodes) {
  const make = (doc, list, into, slot) => {
    for (const x of list) {
      let el
      if (x.t === 'word') { el = doc.createElement('span'); el.textContent = ` w${x.n}q ` } else if (x.t === 'el') { el = doc.createElement(x.tag); make(doc, x.kids, el) } else if (x.t === 'shadow') {
        el = doc.createElement('div')
        const root = el.attachShadow({ mode: 'open' }), s = x.slot === 'none' ? undefined : doc.createElement('slot')
        if (s) { s.textContent = ` w${x.own}q `; if (x.slot !== 'all') s.name = 'here' }
        if (s && x.first) root.append(s)
        make(doc, x.shadow, root)
        if (s && !x.first) root.append(s)
        make(doc, x.light, el, x.slot === 'named' ? 'here' : undefined)
      } else {
        el = doc.createElement('iframe')
        el.style.cssText = 'width:900px;height:400px;display:block'
        into.append(el)
        make(el.contentDocument, x.kids, el.contentDocument.body)
        if (slot) el.slot = slot
        continue
      }
      if (slot) el.slot = slot
      into.append(el)
    }
  }
  document.body.replaceChildren()
  make(document, nodes, document.body)
}
if (browser) check('what is seen in the browser is in the Markdown', framed, async (nodes) => {
  const count = { n: 0 }, want = number(nodes, count)
  await page.evaluate(build, nodes)
  const html = await composed(page) ?? await page.content()
  assert.deepEqual((htmlToMarkdown(html).match(/w\d+q/g) ?? []).map(w => +w.slice(1, -1)), want)
})
