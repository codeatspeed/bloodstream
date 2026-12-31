// What a conversion gives, whole and in pieces.
import assert from 'node:assert/strict'
import { gen } from '@anomaly/tear/pbt'
import * as now from 'bloodstream'
import { mapLinks } from './built/internals.mjs'
import { check } from './kit.mjs'

const word = gen.constantFrom('a', 'word', '日本', 'é', '😀', '&amp;', '&eacute;', '&#150;', '&notin', '&lt;b&gt;', '*', '_', '`', '``', '|', '[', ']', '(', ')', '\\', '#', '-', '1.', '~~', '---', '"', "'", '\n', '\n\n', ' ', '  ', '\u00a0', '\0', '<', '>', '--')
const text = gen.array(word, { maxLength: 8 }).map(x => x.join(' '))
const tag = gen.constantFrom('p', 'div', 'b', 'em', 'code', 'pre', 'a href="../x?utm_source=1&q=2"', 'a href=/y title=t', 'ul', 'ol start=3', 'li', 'table', 'tr', 'td', 'th align=right', 'h1', 'h3', 'blockquote', 'main', 'form', 'nav', 'article', 'span', 'del', 'template shadowrootmode=open', 'template', 'script', 'style', 'svg', 'title', 'textarea', 'div hidden', 'div class="noprint x"', 'div role=menu', 'p aria-hidden="true"', 'dl', 'dt', 'dd', 'q', 'button', 'select', 'option')
const piece = gen.oneOf(text,
  gen.tuple(tag, text, gen.bool()).map(([t, x, shut]) => `<${t}>${x}${shut ? `</${t.split(' ')[0]}>` : ''}`),
  tag.map(t => `</${t.split(' ')[0]}>`), text.map(x => `<!--${x}-->`),
  gen.tuple(text, text).map(([a, t]) => `<img src="i.png" alt="${a}" title="${t}">`),
  gen.constantFrom('<br>', '<hr>', '<input type=checkbox checked>', '<input name=__VIEWSTATE>', '<', '</', '<a href="', '<!--', '<![CDATA[x]]>', '\ud800', '\udc00'),
  gen.tuple(gen.constantFrom('og:title', 'og:url', 'description', 'og:x'), text).map(([n, c]) => `<meta name="${n}" property="${n}" content="${c}">`))
const html = gen.array(piece, { maxLength: 14 }).map(x => x.join(''))
const long = gen.tuple(html, gen.int(0, 6)).map(([h, n]) => h + '<p>' + 'plain text é '.repeat(n * 8) + h)
const options = gen.record({ minimal: gen.bool(), frontmatter: gen.bool(), links: gen.bool(), origin: gen.constantFrom(undefined, 'https://e.com/a/b/'), exclude: gen.constantFrom(undefined, 'nav', '.noprint,[role=menu]'), include: gen.constantFrom(undefined, 'table', '.x') })
const cuts = gen.array(gen.int(0, 40), { maxLength: 30 })
const split = (x, sizes) => { const out = []; let at = 0; for (const s of sizes) { out.push(x.slice(at, at + s)); at += s } out.push(x.slice(at)); return out }
const streamed = (chunks, o) => { const c = new now.StreamConverter(o); return chunks.map(x => c.push(x)).join('') + c.finish() }

// A lone surrogate at a cut is held for the next chunk, and `finish` with a text takes it.
const streamedText = (chunks, o) => { const c = new now.StreamConverter(o), last = chunks.pop(); return chunks.map(x => c.push(x)).join('') + c.finish(last) }
check('text chunks give the whole output', long, options, cuts, (h, o, s) => assert.equal(streamedText(split(h, s), o), now.htmlToMarkdown(h, o)))
check('byte chunks give the whole output', long, options, cuts, (h, o, s) => { const b = Buffer.from(h); assert.equal(streamed(split(b, s), o), now.htmlToMarkdown(b, o)) })
check('text and its UTF-8 bytes convert alike', gen.tuple(gen.wtf16String({ maxLength: 60 }), gen.int(1, 20)), ([x, n]) => {
  const h = '<pre>' + (x + 'filler text ').repeat(n)
  assert.equal(now.htmlToMarkdown(h), now.htmlToMarkdown(new TextEncoder().encode(h)))
})
check('convert takes frontmatter apart', long, options, (h, { frontmatter, ...o }) => {
  const c = now.convert(h, o)
  assert.equal(c.markdown, now.htmlToMarkdown(h, o), 'markdown')
  assert.equal(c.frontmatter + c.markdown, now.htmlToMarkdown(h, { ...o, frontmatter: true }), 'joined')
})
const inline = gen.constantFrom('b', 'em', 'span', 'code', 'del', 'a href=/x', 'sup'), block = gen.constantFrom('p', 'div', 'h2', 'blockquote', 'ul><li', 'table><tr><td', 'article', 'form', 'pre', 'dl><dd')
check('every visible word comes out once and in order', gen.array(gen.tuple(block, gen.array(gen.option(inline), { maxLength: 6 })), { maxLength: 8 }), (t) => {
  let n = 0
  const body = t.map(([b, xs]) => `<${b}>` + xs.map(i => i ? `<${i}>w${n++}q</${i.split(' ')[0]}>` : ` w${n++}q `).join('') + b.split('><').reverse().map(x => `</${x}>`).join('')).join('')
  assert.deepEqual(now.htmlToMarkdown(body).match(/w\d+q/g) ?? [], Array.from({ length: n }, (_, i) => `w${i}q`))
})
check('split loses no text', long, gen.int(1, 60), (h, maxTokens) => {
  const md = now.htmlToMarkdown(h), bare = x => x.replace(/[ \t\n\v\f\r]+/g, '')
  assert.equal(bare(now.splitMarkdown(md, { maxTokens }).map(c => c.text).join('')), bare(md))
})
check('rewriting no links changes nothing', long, (h) => {
  const md = now.htmlToMarkdown(h, { origin: 'https://e.com/' })
  assert.equal(mapLinks(md, () => undefined), md)
})
