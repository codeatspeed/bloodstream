#!/usr/bin/env node
// Every number in BENCHMARKS.md comes from this script. Prints Markdown tables and writes each
// section to bench/out/results.json. Timings run one at a time; close other programs first.
//
//   node bench/run.mjs [pure] [rust] [js] [stream] [cli] [rss] [tokens] [size]     (default: all)
//
// The pages, the libraries and their settings are those of mdream 2.3.0's own benchmarks.
//
// Needs dist/ (sh scripts/build.sh), `npm install` in bench/, `cargo build --release` in
// bench/mdream-pure and bench/rust-compare, hyperfine, and on PATH or in these variables:
//   MDREAM_BIN             mdream 2.3.0              cargo install mdream --version 2.3.0
//   HTML_TO_MARKDOWN_BIN   html-to-markdown (Rust)   cargo install html-to-markdown-cli
//   HTML2MARKDOWN_BIN      html2markdown (Go)        github.com/JohannesKaufmann/html-to-markdown
import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { gzipSync } from 'node:zlib'
import h2m from '@kreuzberg/html-to-markdown-node'
import * as mdreamJs from '@mdream/js'
import { encode } from 'gpt-tokenizer/encoding/o200k_base'
import * as mdreamNative from 'mdream'
import * as mdreamWasm from 'mdream/wasm'
import { NodeHtmlMarkdown } from 'node-html-markdown'
import rehypeParse from 'rehype-parse'
import rehypeRemark from 'rehype-remark'
import remarkGfm from 'remark-gfm'
import remarkStringify from 'remark-stringify'
import TurndownService from 'turndown'
import { gfm } from 'turndown-plugin-gfm'
import { unified } from 'unified'
import * as bloodstream from '../dist/bloodstream.js'

const at = p => fileURLToPath(new URL(p, import.meta.url))
const BS = at('../dist/bloodstream')
const MDREAM_PURE = at('mdream-pure/target/release/mdream-pure')
const RUST_COMPARE = at('rust-compare/target/release/rust-compare')
const MDREAM_CLI = process.env.MDREAM_BIN ?? 'mdream'
const H2M_CLI = process.env.HTML_TO_MARKDOWN_BIN ?? 'html-to-markdown'
const GO_CLI = process.env.HTML2MARKDOWN_BIN ?? 'html2markdown'
const OUT = at('out/results.json')

const pages = names => names.map(name => ({ name, file: at(`fixtures/${name}.html`) }))
// mdream's test pages: first the three it publishes numbers for, then the rest.
const FIXTURES = pages(['wikipedia-small', 'github-markdown-complete', 'wikipedia-largest', 'mdn-array', 'react-learn', 'vuejs-docs', 'nuxt-example'])
// Newer copies of two of them, and a larger page.
const NEWER = pages(['wikipedia-medium', 'github-docs-large', 'wikipedia-xl'])

const wanted = process.argv.slice(2)
const results = fs.existsSync(OUT) ? JSON.parse(fs.readFileSync(OUT, 'utf8')) : {}
results.machine = `${os.cpus()[0].model}, ${os.cpus().length} cores, ${os.totalmem() / 2 ** 30} GB, ${os.platform()} ${os.release()}, node ${process.version}`

const median = xs => xs.toSorted((a, b) => a - b)[xs.length >> 1]
const ms = x => x.toFixed(x < 0.1 ? 3 : x < 10 ? 2 : 1)
const table = (head, rows) => console.log([head, head.map(() => '---'), ...rows].map(r => `| ${r.join(' | ')} |`).join('\n') + '\n')
const run = (bin, args, input) => execFileSync(bin, args, { input, maxBuffer: 1 << 28 }).toString()

const turndown = new TurndownService({ headingStyle: 'atx', codeBlockStyle: 'fenced' })
turndown.use(gfm)
mdreamWasm.initSync({ module: fs.readFileSync(at('node_modules/mdream/wasm/mdream_edge_bg.wasm')) })
const nhm = new NodeHtmlMarkdown()
const rehype = unified().use(rehypeParse).use(rehypeRemark).use(remarkGfm).use(remarkStringify)

// Median of 50 runs after 20 warmups. Either part stops after two seconds, with at least one run.
async function time(convert) {
  const spend = async (runs) => {
    const samples = []
    const started = performance.now()
    while (samples.length < runs && (!samples.length || performance.now() - started < 2000)) {
      const t = performance.now()
      await convert()
      samples.push(performance.now() - t)
    }
    return samples
  }
  const warmup = await spend(20)
  // When one run already takes longer than that, the first is the measurement.
  return median(warmup[0] > 2000 ? warmup : await spend(50))
}
const timeAll = async (cases) => {
  const rows = []
  for (const { name, file } of FIXTURES) {
    const html = fs.readFileSync(file, 'utf8')
    const row = { fixture: name }
    for (const k in cases) row[k] = await time(() => cases[k](html))
    rows.push(row)
  }
  return rows
}

const sections = {
  // In-process conversion, native code: 60 timed runs after 8 warmups, three interleaved rounds,
  // median of the round medians.
  pure() {
    const once = (bin, args) => Number(/median_ns=(\d+)/.exec(run(bin, args))[1]) / 1e6
    return [...FIXTURES, ...NEWER].map(({ name, file }) => {
      const row = { fixture: name }
      const jobs = {
        bloodstream: () => once(BS, ['--pure-bench', file, '60']),
        mdream: () => once(MDREAM_PURE, [file, '60']),
        'bloodstream --minimal': () => once(BS, ['--pure-bench', file, '60', '--minimal']),
        'mdream minimal': () => once(MDREAM_PURE, [file, '60', '--minimal']),
      }
      const samples = Object.fromEntries(Object.keys(jobs).map(k => [k, []]))
      for (let round = 0; round < 3; round++) for (const k in jobs) samples[k].push(jobs[k]())
      for (const k in jobs) row[k] = median(samples[k])
      return row
    })
  },

  // The Rust crates mdream compares itself with, one process each: 60 runs after 3 warmups, or
  // as many as fit into two seconds (at least 3). A crate gets 30 seconds per page.
  rust() {
    const once = (crate, file) => {
      const { stdout, error } = spawnSync(RUST_COMPARE, [crate, file], { timeout: 30_000, encoding: 'utf8' })
      if (error?.code === 'ETIMEDOUT') return 'gave up after 30 s'
      return stdout.includes('median_ns') ? Number(/median_ns=(\d+)/.exec(stdout)[1]) / 1e6 : 'panicked'
    }
    const crates = ['fast_html2md', 'html2md-rs', 'html_to_markdown', 'htmd', 'mdka', 'html2md']
    return FIXTURES.map(({ name, file }) => ({ fixture: name, ...Object.fromEntries(crates.map(crate => [crate, once(crate, file)])) }))
  },

  // From JavaScript, input and output as strings.
  js: () => timeAll({
    'bloodstream (WASM)': html => bloodstream.htmlToMarkdown(html),
    'mdream (WASM)': html => mdreamWasm.htmlToMarkdown(html),
    'mdream (native addon)': html => mdreamNative.htmlToMarkdown(html),
    '@mdream/js': html => mdreamJs.htmlToMarkdown(html),
    'html-to-markdown (native addon)': html => h2m.convert(html),
    'turndown + GFM': html => turndown.turndown(html),
    'node-html-markdown': html => nhm.translate(html),
    'rehype-remark': html => rehype.process(html),
  }),

  // A ReadableStream of 16 KB string chunks in, Markdown chunks out, as in mdream's stream benchmark.
  stream() {
    async function* ours(stream) {
      const converter = new bloodstream.StreamConverter()
      for await (const chunk of stream) yield converter.push(chunk)
      yield converter.finish()
    }
    const consume = convert => async (html) => {
      const stream = new ReadableStream({
        start(controller) {
          for (let i = 0; i < html.length; i += 16384) controller.enqueue(html.slice(i, i + 16384))
          controller.close()
        },
      })
      for await (const _ of convert(stream)) { /* discard */ }
    }
    return timeAll({
      'bloodstream (WASM)': consume(ours),
      'mdream (native addon)': consume(mdreamNative.streamHtmlToMarkdown),
      '@mdream/js': consume(mdreamJs.streamHtmlToMarkdown),
    })
  },

  // Whole process, page on stdin, no shell in between. The empty C program is the time the system
  // needs to start any process at all. 300 runs, or 50 for the two slower tools, after 10 warmups.
  cli() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bench-'))
    fs.writeFileSync(path.join(dir, 'empty.c'), 'int main(void) { return 0; }\n')
    execFileSync('cc', ['-O2', '-o', path.join(dir, 'empty'), path.join(dir, 'empty.c')])
    // hyperfine 2 lists every measurement; version 1 has the median ready.
    const medianMs = r => 1000 * (r.median ?? median(r.measurements.map(m => m.time_wall_clock.value)))
    const hyperfine = (file, runs, bins) => {
      const json = path.join(dir, 'out.json')
      execFileSync('hyperfine', ['-N', '--warmup', '10', '--runs', String(runs), '--input', file, '--export-json', json, ...bins], { stdio: 'ignore' })
      return JSON.parse(fs.readFileSync(json, 'utf8')).results.map(medianMs)
    }
    return FIXTURES.map(({ name, file }) => {
      const [ours, theirs, empty] = hyperfine(file, 300, [BS, MDREAM_CLI, path.join(dir, 'empty')])
      const [rust, go] = hyperfine(file, 50, [H2M_CLI, GO_CLI])
      return { fixture: name, bloodstream: ours, mdream: theirs, 'html-to-markdown (Rust)': rust, 'html2markdown (Go)': go, 'empty C program': empty }
    })
  },

  // Peak resident memory of the CLI, page on stdin: median of 5.
  rss() {
    const mac = os.platform() === 'darwin'
    const peak = (bin, html) => median(Array.from({ length: 5 }, () => {
      const { stderr } = spawnSync('/usr/bin/time', [mac ? '-l' : '-v', bin], { input: html, maxBuffer: 1 << 28 })
      const n = Number((mac ? /(\d+)\s+maximum resident/ : /Maximum resident.*: (\d+)/).exec(stderr)[1])
      return mac ? n / 2 ** 20 : n / 2 ** 10
    }))
    return FIXTURES.map(({ name, file }) => {
      const html = fs.readFileSync(file)
      return { fixture: name, bloodstream: peak(BS, html), mdream: peak(MDREAM_CLI, html), 'html-to-markdown (Rust)': peak(H2M_CLI, html), 'html2markdown (Go)': peak(GO_CLI, html) }
    })
  },

  tokens() {
    const count = s => encode(s).length
    return FIXTURES.map(({ name, file }) => {
      const html = fs.readFileSync(file, 'utf8')
      return {
        fixture: name,
        html: count(html),
        bloodstream: count(run(BS, [file])),
        'bloodstream --minimal': count(run(BS, ['--minimal', file])),
        'bloodstream --minimal --no-links': count(run(BS, ['--minimal', '--no-links', file])),
        mdream: count(mdreamNative.htmlToMarkdown(html)),
        'mdream minimal': count(mdreamNative.htmlToMarkdown(html, { minimal: true })),
        'turndown + GFM': count(turndown.turndown(html)),
        'node-html-markdown': count(nhm.translate(html)),
      }
    })
  },

  size() {
    const files = {
      'bloodstream.wasm': at('../dist/bloodstream.wasm'),
      'bloodstream-interact.wasm (loaded on demand)': at('../dist/bloodstream-interact.wasm'),
      'mdream 2.3.0 edge': at('node_modules/mdream/wasm/mdream_edge_bg.wasm'),
      'mdream 2.3.0 markdown-only': at('node_modules/mdream/wasm-bundler/mdream_markdown_bg.wasm'),
      'bloodstream CLI': BS,
    }
    return Object.entries(files).map(([file, p]) => {
      const b = fs.readFileSync(p)
      return { file, raw: b.length, gzip: gzipSync(b, { level: 9 }).length }
    })
  },
}

const format = {
  pure: ms, rust: ms, js: ms, stream: ms, cli: ms, rss: x => x.toFixed(1), size: x => x.toLocaleString('en-US'),
  tokens: (x, row) => x === row.html ? x.toLocaleString('en-US') : `${x.toLocaleString('en-US')} (−${(100 * (1 - x / row.html)).toFixed(1)}%)`,
}
const title = {
  pure: 'Conversion only, native, median ms', rust: 'Other Rust crates, median ms', js: 'Conversion from Node, median ms',
  stream: 'Streaming from Node, median ms', cli: 'CLI end to end, median ms', rss: 'CLI peak memory, MiB', tokens: 'o200k_base tokens', size: 'Size, bytes',
}
fs.mkdirSync(at('out'), { recursive: true })
console.log(results.machine + '\n')
for (const name of wanted.length ? wanted : Object.keys(sections)) {
  const rows = results[name] = await sections[name]()
  fs.writeFileSync(OUT, JSON.stringify(results, null, 2) + '\n')
  console.log(`### ${title[name]}\n`)
  table(Object.keys(rows[0]), rows.map(row => Object.values(row).map(v => typeof v === 'number' ? format[name](v, row) : v)))
}
