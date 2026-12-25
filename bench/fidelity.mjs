#!/usr/bin/env node
// Is any body text lost? Compares the words a browser would show (parse5 DOM) with the words in
// the Markdown after an independent CommonMark/GFM parser (markdown-it) renders it back to HTML.
//
//   node bench/fidelity.mjs <converter that reads stdin> [--minimal] FILE...
//
// With --minimal the expectation is the <main> element minus page chrome. Every dropped word is
// counted under the rule that dropped it, so nothing disappears silently.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import MarkdownIt from 'markdown-it'
import { parse } from 'parse5'

const args = process.argv.slice(2)
const minimal = args.includes('--minimal')
const [bin, ...files] = args.filter(a => a !== '--minimal')
const md = new MarkdownIt({ html: true })

const NEVER = new Set(['head', 'script', 'style', 'noscript', 'template', 'svg'])
const CHROME = new Set(['nav', 'footer', 'aside', 'form', 'iframe', 'canvas', 'dialog', 'button', 'select', 'object', 'embed', 'textarea'])
const ROLES = new Set(['navigation', 'search', 'contentinfo', 'banner', 'complementary', 'menu', 'menubar', 'toolbar', 'dialog'])
const CLASSES = ['noprint', 'no-print', 'breadcrumb', 'mw-editsection', 'mw-portlet', 'vector-dropdown']
const INLINE = new Set(['a', 'abbr', 'b', 'bdi', 'bdo', 'cite', 'code', 'data', 'del', 'dfn', 'em', 'font', 'i', 'ins', 'kbd', 'label',
  'mark', 'q', 's', 'samp', 'small', 'span', 'strong', 'sub', 'sup', 'time', 'tt', 'u', 'var', 'wbr', 'rt', 'rp', 'ruby', 'math', 'semantics',
  'link', 'meta', 'style', 'button', 'input', 'img'])
// Inline formatting is content even when its class says otherwise, as in Wikipedia's [page needed].
const FORMATTING = new Set(['strong', 'b', 'em', 'i', 'del', 's', 'strike', 'code', 'kbd', 'samp', 'tt', 'sup', 'sub', 'ins', 'u', 'mark', 'q', 'pre'])

const attr = (n, k) => n.attrs?.find(a => a.name === k)?.value

function reason(n) {
  if (CHROME.has(n.tagName)) return n.tagName
  if (ROLES.has(attr(n, 'role'))) return 'role=' + attr(n, 'role')
  if (attr(n, 'hidden') !== undefined) return 'hidden'
  if (attr(n, 'aria-hidden') === 'true') return 'aria-hidden'
  if (/display:\s*none/.test(attr(n, 'style') ?? '')) return 'display:none'
  const cls = (attr(n, 'class') ?? '').split(/\s+/)
  return CLASSES.map(c => cls.includes(c) && '.' + c).find(Boolean)
}

function words(root, dropped) {
  let text = ''
  const walk = (n, out) => {
    if (n.nodeName === '#text') return void out(n.value)
    if (NEVER.has(n.tagName)) return
    const why = dropped && n.tagName && !FORMATTING.has(n.tagName) && reason(n)
    if (why) {
      let t = ''
      n.childNodes.forEach(c => walk(c, s => { t += s }))
      const count = t.split(/\s+/).filter(Boolean).length
      if (count) dropped.set(why, (dropped.get(why) ?? 0) + count)
      return
    }
    const pad = n.tagName && !INLINE.has(n.tagName) ? ' ' : ''
    // Browsers draw quotation marks around <q>.
    const quote = n.tagName === 'q' ? '"' : ''
    out(pad + quote)
    if (n.tagName === 'img') out(attr(n, 'alt') ?? '')
    n.childNodes?.forEach(c => walk(c, out))
    out(quote + pad)
  }
  walk(root, s => { text += s })
  // U+00AD and U+200B are invisible, so the engine drops them. `--minimal` writes 10<sup>5</sup>
  // as 10^5.
  return text.replace(/[\u00ad\u200b^]/g, '').split(/\s+/).filter(Boolean)
}

const find = (n, tag) => n.tagName === tag ? n : n.childNodes?.reduce((hit, c) => hit ?? find(c, tag), undefined)

let failed = false
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fidelity-'))
for (const file of files) {
  const doc = parse(fs.readFileSync(file, 'utf8'))
  const dropped = minimal ? new Map() : undefined
  const want = words((minimal && find(doc, 'main')) || find(doc, 'body'), dropped)
  const out = execFileSync(bin, minimal ? ['--minimal'] : [], { input: fs.readFileSync(file), maxBuffer: 1 << 28 }).toString()
  const got = words(find(parse(md.render(out)), 'body'))
  fs.writeFileSync(path.join(tmp, 'want'), want.join('\n') + '\n')
  fs.writeFileSync(path.join(tmp, 'got'), got.join('\n') + '\n')
  let diff = ''
  try { execFileSync('diff', ['-d', path.join(tmp, 'want'), path.join(tmp, 'got')], { maxBuffer: 1 << 28 }) } catch (e) { diff = e.stdout.toString() }
  const lines = diff.split('\n')
  const lost = lines.filter(l => l.startsWith('< ')).length, added = lines.filter(l => l.startsWith('> ')).length
  console.log(path.basename(file) + ':', want.length, 'words expected,', got.length, 'found,', lost, 'lost,', added, 'added')
  if (dropped?.size) console.log('  dropped as chrome:', [...dropped].map(([k, v]) => k + ' ' + v).join(', '))
  if (lost || added) {
    failed = true
    console.log(lines.slice(0, Number(process.env.SHOW ?? 24)).map(l => '  ' + l).join('\n'))
  }
}
process.exitCode = failed ? 1 : 0
