#!/usr/bin/env node
import fs from 'node:fs'
import path from 'node:path'
import { performance } from 'node:perf_hooks'
import { createRequire } from 'node:module'
import { htmlToMarkdown as mdreamConvert } from 'mdream'
import TurndownService from 'turndown'
import { gfm } from 'turndown-plugin-gfm'
import { NodeHtmlMarkdown } from 'node-html-markdown'
import { encode } from 'gpt-tokenizer/encoding/o200k_base'
import { loadBloodstream } from '../dist/bloodstream.js'

const require = createRequire(import.meta.url)
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..')
const fixtures = [
  ['wikipedia-medium', path.join(root, 'bench/fixtures/wikipedia-medium.html')],
  ['github-docs-large', path.join(root, 'bench/fixtures/github-docs-large.html')],
  ['wikipedia-xl', path.join(root, 'bench/fixtures/wikipedia-xl.html')],
]

function median(xs) {
  const a = [...xs].sort((x, y) => x - y)
  return a[Math.floor(a.length / 2)]
}

function bench(fn, warmup = 8, iters = 50) {
  for (let i = 0; i < warmup; i++) fn()
  const samples = []
  for (let i = 0; i < iters; i++) {
    const t0 = performance.now()
    fn()
    samples.push(performance.now() - t0)
  }
  return { median_ms: median(samples), samples }
}

function tokens(s) {
  return encode(s).length
}

const turndown = new TurndownService({ headingStyle: 'atx', codeBlockStyle: 'fenced' })
turndown.use(gfm)
const nhm = new NodeHtmlMarkdown()
const wasm = await loadBloodstream(fs.readFileSync(path.join(root, 'dist/bloodstream.wasm')))

const report = { fixtures: {}, wasm: {}, tokens: {} }

for (const [name, file] of fixtures) {
  const html = fs.readFileSync(file, 'utf8')
  const bytes = Buffer.byteLength(html)
  const row = { bytes }
  row.mdream_napi_ms = bench(() => mdreamConvert(html)).median_ms
  row.bloodstream_wasm_ms = bench(() => wasm.htmlToMarkdown(html)).median_ms
  row.turndown_ms = bench(() => turndown.turndown(html), 3, bytes > 1_000_000 ? 20 : 50).median_ms
  const nhmIters = bytes > 1_000_000 ? 5 : 50
  row.node_html_markdown_ms = bench(() => nhm.translate(html), 1, nhmIters).median_ms
  row.nhm_iters = nhmIters
  report.fixtures[name] = row

  const mdMin = (() => {
    // token comparison uses CLI outputs written by bench/tokens.sh if present
    return null
  })()
  void mdMin
}

function sizeOf(p) {
  const raw = fs.statSync(p).size
  return raw
}

report.wasm.bloodstream_raw = sizeOf(path.join(root, 'dist/bloodstream.wasm'))
report.wasm.mdream_edge = sizeOf(path.join(root, 'bench/node_modules/mdream/wasm/mdream_edge_bg.wasm'))
report.wasm.mdream_markdown = sizeOf(path.join(root, 'bench/node_modules/mdream/wasm-bundler/mdream_markdown_bg.wasm'))

fs.writeFileSync(path.join(root, 'bench/out/js-pure.json'), JSON.stringify(report, null, 2))
console.log(JSON.stringify(report, null, 2))
