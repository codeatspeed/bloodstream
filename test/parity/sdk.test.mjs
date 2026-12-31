import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import * as sdk from 'bloodstream'
import * as manual from 'bloodstream/manual'

const at = path => fileURLToPath(new URL(path, import.meta.url))
const page = readFileSync(at('../../bench/fixtures/github-markdown-complete.html'), 'utf8')
const { htmlToMarkdown, convert, splitMarkdown, streamHtmlToMarkdown, generateLlmsTxt, interact } = sdk
const read = async (stream) => { let all = ''; for await (const part of stream) all += part; return all }
const inChunks = (text, size) => new ReadableStream({
  start(controller) {
    for (let i = 0; i < text.length; i += size) controller.enqueue(text.slice(i, i + size))
    controller.close()
  },
})

test('htmlToMarkdown converts text and bytes', () => {
  assert.equal(htmlToMarkdown('<h1>Hi</h1><p>a <b>b</b></p>'), '# Hi\n\na **b**\n')
  assert.equal(htmlToMarkdown(new TextEncoder().encode('<p>é 😀</p>')), 'é 😀\n')
  assert.equal(htmlToMarkdown(''), '')
})

test('options do what they say', () => {
  const html = '<nav>menu</nav><p class=ad>ad</p><a href=/x?utm_source=a title=t>x</a><img src=i.png alt=cat>'
  assert.equal(htmlToMarkdown(html, { minimal: true, exclude: '.ad', origin: 'https://e.com/a/' }), '[x](https://e.com/x)![cat](https://e.com/a/i.png)\n')
  assert.equal(htmlToMarkdown(html, { links: false, exclude: ['.ad', 'nav'] }), 'xcat\n')
  assert.equal(htmlToMarkdown(html, { minimal: true, include: 'nav', exclude: '.ad,a,img' }), 'menu\n')
  assert.throws(() => htmlToMarkdown('', { exclude: 'a > b' }), TypeError)
})

test('convert returns metadata, and frontmatter apart from the Markdown', () => {
  const html = '<title>A "b"</title><meta name=description content="d"><meta property="og:type" content="article"><hr><p>x</p>'
  const got = convert(html)
  assert.deepEqual(got, { markdown: '---\n\nx\n', frontmatter: '---\ntitle: "A \\"b\\""\ndescription: "d"\n"og:type": "article"\n---\n\n', title: 'A "b"', description: 'd', canonical: '', og: { type: 'article' } })
  assert.equal(got.frontmatter + got.markdown, htmlToMarkdown(html, { frontmatter: true }))
  assert.deepEqual(convert('<hr><p>x</p>'), { markdown: '---\n\nx\n', frontmatter: '', title: '', description: '', canonical: '', og: {} })
})

test('a stream gives the same as one call, whatever the chunks', async () => {
  for (const size of [1000, 4097, 1e6]) assert.equal(await read(streamHtmlToMarkdown(inChunks(page, size), { minimal: true })), htmlToMarkdown(page, { minimal: true }))
  assert.equal(await read(streamHtmlToMarkdown(inChunks('<p>a 😀 b</p>', 1))), 'a 😀 b\n')
})

test('a stream passes on failure and cancellation', async () => {
  let cancelled
  const endless = new ReadableStream({ pull(c) { c.enqueue('<p>some text</p>') }, cancel(reason) { cancelled = reason } })
  const reader = streamHtmlToMarkdown(endless).getReader()
  await reader.read()
  await reader.cancel('enough')
  assert.equal(cancelled, 'enough')
  await assert.rejects(read(streamHtmlToMarkdown(new ReadableStream({ pull() { throw new Error('gone') } }))), /gone/)
})

test('splitMarkdown keeps the text, the limit, code and tables', () => {
  const markdown = htmlToMarkdown(page)
  const chunks = splitMarkdown(markdown, { maxTokens: 300 })
  assert.equal(chunks.map(c => c.text).join('').replace(/\s/g, ''), markdown.replace(/\s/g, ''))
  assert.ok(chunks.length > 10)
  for (const { text, tokens } of chunks) assert.ok(tokens <= 300 || /^\s*(#.*\s+)*([|]|.*```)/.test(text), text)
  assert.deepEqual(splitMarkdown('# A\n\ntext\n'), [{ text: '# A\n\ntext\n', tokens: 5 }])
  assert.deepEqual(splitMarkdown(' \n'), [])
  assert.throws(() => splitMarkdown('x', { maxTokens: 0 }), TypeError)
  const start = performance.now()
  assert.equal(splitMarkdown('a'.repeat(1_000_000), { maxTokens: 10 }).map(c => c.text.trim()).join('').length, 1_000_000)
  assert.ok(performance.now() - start < 5000)
})

test('generateLlmsTxt writes an index and a full text', () => {
  const { llmsTxt, llmsFullTxt } = generateLlmsTxt([
    { url: 'a (1).md', markdown: '# A [x]\n' },
    { url: 'index.md', title: 'Home', description: 'About', markdown: 'text\n' },
  ])
  assert.equal(llmsTxt, '# Home\n\n> About\n\n## Pages\n\n- [A \\[x\\]](a%20(1).md)\n- [Home](index.md): About\n')
  assert.equal(llmsFullTxt, '<!-- a (1).md -->\n\n# A [x]\n\n---\n\n<!-- index.md -->\n\n# Home\n\ntext\n')
})

test('interact lists what can be used', async () => {
  const { elements, text } = await interact('<a href="/a b">x</a><button id=go>Say "hi"</button><input type=email name=e><input name=plain>')
  assert.deepEqual(elements[1], { kind: 'button', selector: '#go', label: 'Say "hi"' })
  assert.equal(elements[0].selector, 'a[href="/a b"]')
  assert.equal(elements[0].label, 'x')
  assert.equal(text.trim().split('\n').length, elements.length)
  assert.equal(elements.length, 4)
})

test('manual loads only when told to', async () => {
  assert.throws(() => manual.htmlToMarkdown('<p>x</p>'), /await init/)
  await assert.rejects(manual.interact('<a href=x>x</a>'), /bloodstream-interact\.wasm/)
  await manual.init(readFileSync(fileURLToPath(import.meta.resolve('bloodstream/bloodstream.wasm'))))
  assert.equal(manual.htmlToMarkdown('<p>x</p>'), 'x\n')
  const module = WebAssembly.compile(readFileSync(fileURLToPath(import.meta.resolve('bloodstream/bloodstream-interact.wasm'))))
  assert.equal((await manual.interact('<a href=x>x</a>', module)).elements.length, 1)
})

test('require() works for every entry point', () => {
  const require = createRequire(import.meta.url)
  const cjs = require('bloodstream')
  assert.equal(cjs.htmlToMarkdown('<p>x</p>'), 'x\n')
  assert.deepEqual(Object.keys(cjs).sort(), Object.keys(sdk).sort())
  for (const name of ['manual', 'middleware', 'vite', 'crawl']) assert.ok(Object.keys(require(`bloodstream/${name}`)).length)
})

test('the browser entry point exports the same', async () => {
  const browser = await import(new URL('node_modules/bloodstream/dist/browser.js', import.meta.url))
  assert.deepEqual(Object.keys(browser).sort(), Object.keys(sdk).sort())
  assert.equal(browser.htmlToMarkdown(page, { minimal: true }), htmlToMarkdown(page, { minimal: true }))
})

test('the types work in strict TypeScript, from ESM and CommonJS', () => {
  execFileSync(process.execPath, [at('node_modules/typescript/bin/tsc'), '--noEmit', '--strict', '--module', 'nodenext', '--target', 'es2023', '--lib', 'es2023,dom', '--types', 'node', at('types/esm.mts'), at('types/cjs.cts')], { stdio: 'pipe', cwd: at('.') })
})
