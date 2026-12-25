#!/usr/bin/env node
// Checks `--split N` against the real o200k_base tokenizer: how close the built-in estimate is,
// whether chunks stay in budget, and whether any text, code block or table is lost or cut.
//
//   node bench/split.mjs [BINARY]
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { encode } from 'gpt-tokenizer/encoding/o200k_base'

const bin = process.argv[2] ?? fileURLToPath(new URL('../dist/bloodstream', import.meta.url))
const dir = fileURLToPath(new URL('fixtures/', import.meta.url))
const squash = s => s.replace(/\s+/g, '')
let bad = false

for (const name of fs.readdirSync(dir).filter(f => f.endsWith('.html'))) {
  const run = (...args) => JSON.parse(execFileSync(bin, ['--json', ...args, dir + name], { maxBuffer: 1 << 28 }))
  const whole = run()
  const actual = encode(whole.markdown).length
  console.log(name, 'tokens', actual, 'estimate', whole.estimated_tokens, ((whole.estimated_tokens / actual - 1) * 100).toFixed(1) + '%')
  for (const budget of [256, 1000, 4000]) {
    const { chunks } = run('--split', String(budget))
    const sizes = chunks.map(c => encode(c).length)
    // A single table or code block may be larger than the budget; anything else may not.
    const atomic = c => { const b = c.trim().split(/\n\n+/).filter(p => !p.startsWith('#')); return /^\s*(>\s*)*(```|\|)/.test(b[0] ?? '') && (b.length === 1 || b[0].includes('```')) }
    const over = chunks.filter((c, i) => sizes[i] > budget)
    const loose = over.filter(c => !atomic(c))
    const lost = squash(chunks.join('')) !== squash(whole.markdown)
    const fences = chunks.some(c => (c.match(/^\s*(>\s*)*`{3,}/gm) ?? []).length % 2)
    const worst = Math.max(0, ...loose.map(c => encode(c).length / budget - 1))
    if (lost || fences || worst > 0.05) bad = true
    console.log('  budget', budget, 'chunks', chunks.length, 'largest', Math.max(...sizes), 'over budget', over.length, 'of which not one table/code block', loose.length,
      loose.length ? '(worst +' + (worst * 100).toFixed(1) + '%)' : '', lost ? 'TEXT LOST' : 'text intact', fences ? 'FENCE CUT' : '')
  }
}
process.exitCode = bad ? 1 : 0
