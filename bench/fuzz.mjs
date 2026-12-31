#!/usr/bin/env node
// Random-input checks against dist/bloodstream.wasm (the same engine source as the native CLI).
//
//   node bench/fuzz.mjs [CASES] [SEED]
//
// 1. Hostile input: tag soup, broken entities, cut-off markup, random bytes. Must not trap.
// 2. Streaming: any chunking must give exactly the one-shot output.
//    Also on the inputs mdream keeps for this.
// 3. Well-formed input: the words parse5 sees must be the words markdown-it sees in the output.
import fs from 'node:fs'
import MarkdownIt from 'markdown-it'
import { parse } from 'parse5'
import { htmlToMarkdown, StreamConverter } from '../dist/bloodstream.js'

const cases = Number(process.argv[2] ?? 20000)
let seed = Number(process.argv[3] ?? 1)
const rnd = n => {
  seed = (seed + 0x6d2b79f5) | 0
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
  return ((t ^ (t >>> 14)) >>> 0) % n
}
const pick = xs => xs[rnd(xs.length)]

const TAGS = ['p', 'div', 'b', 'strong', 'i', 'em', 'code', 'pre', 'a', 'ul', 'ol', 'li', 'table', 'tr', 'td', 'th', 'h1', 'h3',
  'blockquote', 'span', 'del', 'sup', 'script', 'style', 'nav', 'main', 'form', 'article', 'svg', 'template', 'textarea', 'title', 'br', 'hr', 'img', 'input', 'q', 'x-y', 'dl', 'dt', 'dd']
const JUNK = ['<', '>', '&', '&amp;', '&#', '&#x', '&#x41;', '&notin;', '&lt;b&gt;', '<!--', '-->', '<!-->', '<![CDATA[', ']]>', '<!doctype html>', '</', '<?', '"', "'", '=',
  '`', '```', '*', '_', '|', '[', ']', '\\', '#', '- ', '1. ', '~~', '\n', '\n\n', '  ', '\t', '\r\n', '\u00a0', '\u00e9', '\u{1F600}', '\u4e2d', 'word', 'two words', '7', '']
const ATTRS = ['', ' href="/a b"', ' href="x(1"', " href='#f'", ' href=y', ' src="i.png" alt="a|b"', ' title="q"', ' class="language-js"', ' type=checkbox checked',
  ' hidden', ' align=right', ' colspan=3', ' colspan=999999999', ' start=5', ' href="', ' =', ' style="display:none"', ' role=navigation', ' data-x="a>b"', ' shadowrootmode=open', ' name=__VIEWSTATE']

function soup() {
  let s = ''
  for (let i = rnd(40); i >= 0; i--) {
    const k = rnd(10)
    if (k < 4) s += '<' + pick(TAGS) + pick(ATTRS) + (rnd(12) ? '>' : '')
    else if (k < 6) s += '</' + pick(TAGS) + (rnd(12) ? '>' : '')
    else s += pick(JUNK)
  }
  return s
}

const WORDS = ['alpha', 'beta', 'x*y', 'snake_case_name', '_private', '5 * 3', 'a|b', '[note]', 'C:\\dir', '#tag', '1. item', '- dash', '+ plus', '> quote', 'back`tick', '~~tilde~~',
  'a&amp;b', '&lt;div&gt;', '&amp;lt;', 'caf\u00e9', '\u4e2d\u6587', '**bold**', '***', '---', '===', '2 &lt; 3', '![x](y)', '[x](y)', '\\*', 'end.', '&copy;', '``', '# h']
const inline = d => {
  let s = ''
  for (let i = rnd(4); i >= 0; i--) {
    const k = rnd(d > 0 ? 9 : 4)
    if (k < 4) s += pick(WORDS) + ' '
    else if (k === 4) s += '<b>' + inline(d - 1).trim() + '</b> '
    else if (k === 5) s += '<em>' + inline(d - 1).trim() + '</em> ' + (rnd(5) ? '' : '<em>alpha</em><em>joined</em> ')
    else if (k === 6) s += '<code>' + pick(WORDS) + '</code>' + (rnd(5) ? ' ' : '<code>joined</code> ')
    else if (k === 7) s += '<a href="/u?a=1&amp;b=(2">' + pick(WORDS) + '</a> '
    else s += '<del>' + pick(WORDS) + '</del> '
  }
  return s
}
const times = (n, f) => Array.from({ length: n }, f).join('')
const block = d => {
  const k = rnd(d > 0 ? 9 : 3)
  if (k < 2) return '<p>' + inline(2) + '</p>'
  if (k === 2) return '<h' + (1 + rnd(6)) + '>' + inline(1) + '</h1>'
  if (k === 3) return '<ul>' + times(1 + rnd(3), () => '<li>' + inline(1) + (rnd(2) ? block(d - 1) : '') + '</li>') + '</ul>'
  if (k === 4) return '<ol start="' + (1 + rnd(12)) + '">' + times(1 + rnd(3), () => '<li>' + (rnd(2) ? inline(1) : block(d - 1)) + '</li>') + '</ol>'
  if (k === 5) return '<blockquote>' + times(1 + rnd(2), () => block(d - 1)) + '</blockquote>'
  if (k === 6) return '<pre><code>' + times(1 + rnd(3), () => pick(WORDS) + pick(['\n', '\n\n', ' '])) + '</code></pre>'
  if (k === 7) return '<table>' + times(1 + rnd(3), () => '<tr>' + times(2, () => '<td>' + inline(1) + '</td>') + '</tr>') + '</table>'
  return '<div>' + inline(1) + block(d - 1) + '</div>'
}

const encoder = new TextEncoder()
function streamed(html, options) {
  const bytes = encoder.encode(html)
  const c = new StreamConverter(options)
  let out = ''
  for (let i = 0; i < bytes.length;) {
    const n = 1 + rnd(bytes.length > 20000 ? 9000 : pick([2, 8, 64]))
    out += c.push(bytes.subarray(i, i + n))
    i += n
  }
  return out + c.finish()
}

const INLINE = new Set(['a', 'b', 'strong', 'em', 'i', 'code', 'del', 's', 'span', 'sup', 'sub'])
const words = root => {
  let t = ''
  const walk = n => {
    if (n.nodeName === '#text') { t += n.value; return }
    const pad = INLINE.has(n.tagName) ? '' : ' '
    t += pad
    n.childNodes?.forEach(walk)
    t += pad
  }
  walk(root)
  return t.split(/\s+/).filter(Boolean).join(' ')
}
const md = new MarkdownIt({ html: false, linkify: false })

// Text runs longer than the engine's 4 KB hold-back window, and the benchmark pages.
const long = () => times(1 + rnd(3), () => pick(['<p>', '<pre>', '<code>', '<table><tr><td>', '<ul><li>']) + times(3000 + rnd(3000), () => pick(WORDS) + pick([' ', ' ', ' ', '\n', '\r\n', ''])))
const fixtures = new URL('fixtures/', import.meta.url)
const pages = fs.readdirSync(fixtures).filter(f => f.endsWith('.html')).map(f => fs.readFileSync(new URL(f, fixtures), 'utf8'))

const failures = { trap: 0, stream: 0, words: 0 }
const show = (kind, html, extra) => {
  if (++failures[kind] <= Number(process.env.SHOW ?? 3)) console.log('FAIL', kind, JSON.stringify(html), ...extra.map(x => '\n   ' + JSON.stringify(x)))
}
for (let i = 0; i < cases; i++) {
  const hostile = i % 2 === 0
  const html = hostile ? soup() : (rnd(4) ? '' : inline(1)) + times(1 + rnd(3), () => block(3) + (rnd(6) ? '' : inline(1)))
  const options = hostile ? { minimal: rnd(2) === 1, frontmatter: rnd(4) === 0, origin: rnd(3) ? '' : 'https://e.com/d/p' } : {}
  let whole
  try { whole = htmlToMarkdown(html, options) } catch (e) {
    show('trap', html, [options, String(e)])
    break // the instance is unusable after a trap
  }
  const parts = streamed(html, options)
  if (parts !== whole) show('stream', html, [options, whole, parts])
  if (hostile) continue
  const want = words(parse(html)), got = words(parse(md.render(whole)))
  if (want !== got) show('words', html, [whole, want, got])
}
for (const [i, html] of [...pages, ...pages, ...Array.from({ length: 60 }, long)].entries()) {
  const options = { minimal: i % 2 === 1 }
  const whole = htmlToMarkdown(html, options), parts = streamed(html, options)
  if (whole === parts) continue
  let at = 0
  while (whole[at] === parts[at]) at++
  show('stream', 'long input ' + i, [options, whole.slice(at - 60, at + 60), parts.slice(at - 60, at + 60)])
}
// mdream's own streaming corpus: each input byte by byte, and cut in two at every position.
const corpus = fs.readFileSync(new URL('html-stream-parity.txt', fixtures), 'utf8').split('\x1e')
for (const html of corpus) {
  const whole = htmlToMarkdown(html), bytes = encoder.encode(html)
  const cut = (at) => {
    const c = new StreamConverter()
    const parts = at ? [bytes.subarray(0, at), bytes.subarray(at)] : [...bytes].map(b => Uint8Array.of(b))
    if (parts.map(p => c.push(p)).join('') + c.finish() !== whole) show('stream', html, [at])
  }
  for (let at = 0; at < Math.min(bytes.length, 2048); at++) cut(at)
}
console.log(corpus.length, 'streaming inputs from mdream,', cases, 'cases,', JSON.stringify(failures))
process.exitCode = Object.values(failures).some(Boolean) ? 1 : 0
