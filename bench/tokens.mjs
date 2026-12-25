#!/usr/bin/env node
import fs from 'node:fs'
import path from 'node:path'
import { encode } from 'gpt-tokenizer/encoding/o200k_base'
import { htmlToMarkdown as mdreamConvert } from 'mdream'
import TurndownService from 'turndown'
import { gfm } from 'turndown-plugin-gfm'
import { NodeHtmlMarkdown } from 'node-html-markdown'
import { spawnSync } from 'node:child_process'

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..')
const fixtures = [
  ['wikipedia-medium', 'bench/fixtures/wikipedia-medium.html'],
  ['github-docs-large', 'bench/fixtures/github-docs-large.html'],
  ['wikipedia-xl', 'bench/fixtures/wikipedia-xl.html'],
]
const turndown = new TurndownService({ headingStyle: 'atx', codeBlockStyle: 'fenced' })
turndown.use(gfm)
const nhm = new NodeHtmlMarkdown()

function tok(s) { return encode(s).length }

const out = {}
for (const [name, rel] of fixtures) {
  const html = fs.readFileSync(path.join(root, rel), 'utf8')
  const bs = spawnSync(path.join(root, 'dist/bloodstream'), ['--minimal'], { input: html, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  if (bs.status !== 0) throw new Error(bs.stderr)
  const mdream = mdreamConvert(html, { minimal: true })
  const mdreamNative = spawnSync(process.env.MDREAM_BIN || 'mdream', [], { input: html, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  if (mdreamNative.status !== 0) throw new Error(mdreamNative.stderr)
  const td = turndown.turndown(html)
  const nh = nhm.translate(html)
  const htmlTok = tok(html)
  out[name] = {
    html_tokens: htmlTok,
    bloodstream_minimal: tok(bs.stdout),
    mdream_minimal: tok(mdream),
    mdream_native_cli: tok(mdreamNative.stdout),
    turndown: tok(td),
    node_html_markdown: tok(nh),
    bloodstream_reduction_pct: +(100 * (1 - tok(bs.stdout) / htmlTok)).toFixed(1),
    mdream_reduction_pct: +(100 * (1 - tok(mdream) / htmlTok)).toFixed(1),
    mdream_native_cli_reduction_pct: +(100 * (1 - tok(mdreamNative.stdout) / htmlTok)).toFixed(1),
  }
}
fs.mkdirSync(path.join(root, 'bench/out'), { recursive: true })
fs.writeFileSync(path.join(root, 'bench/out/tokens.json'), JSON.stringify(out, null, 2))
console.log(JSON.stringify(out, null, 2))
