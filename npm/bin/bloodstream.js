#!/usr/bin/env node
// Runs the native binary for this platform. Where there is none, the WASM build does the job.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { parseArgs } from 'node:util'

const require = createRequire(import.meta.url)

function nativeBinary() {
  try {
    const dir = path.dirname(require.resolve(`@bloodstream/${process.platform}-${process.arch}/package.json`))
    const bin = path.join(dir, process.platform === 'win32' ? 'bloodstream.exe' : 'bloodstream')
    return fs.existsSync(bin) ? bin : undefined
  } catch {
    return undefined // no package for this platform
  }
}

function fail(message, code) {
  console.error(`bloodstream: ${message}`)
  process.exit(code)
}

const NATIVE_ONLY = 'needs the native binary, which is not available for this platform'

async function runWasm(args) {
  if (args[0] === 'llms') fail(`llms ${NATIVE_ONLY}`, 2)
  let parsed
  try {
    parsed = parseArgs({
      args,
      allowPositionals: true,
      options: {
        minimal: { type: 'boolean' }, frontmatter: { type: 'boolean' }, json: { type: 'boolean' },
        exclude: { type: 'string' }, include: { type: 'string' }, split: { type: 'string' },
        mode: { type: 'string', default: 'markdown' }, origin: { type: 'string' }, output: { type: 'string', short: 'o' },
      },
    })
  } catch (e) {
    fail(e.message, 2)
  }
  const { values, positionals } = parsed
  if (values.json || values.split) fail(`--${values.json ? 'json' : 'split'} ${NATIVE_ONLY}`, 2)
  if (values.mode !== 'markdown' && values.mode !== 'interact') fail(`--mode must be markdown or interact, not ${values.mode}`, 2)
  if (positionals.length > 1) fail('only one FILE is allowed', 2)

  const { interact, StreamConverter } = await import('../wasm.js')
  const file = positionals[0] ?? '-'
  const input = file === '-' ? process.stdin : fs.createReadStream(file)
  const out = values.output === undefined ? process.stdout : fs.createWriteStream(values.output)
  try {
    if (values.mode === 'interact') {
      const chunks = []
      for await (const chunk of input) chunks.push(chunk)
      out.write(await interact(Buffer.concat(chunks)))
      return
    }
    const converter = new StreamConverter(values)
    for await (const chunk of input) out.write(converter.push(chunk))
    out.write(converter.finish())
  } catch (e) {
    fail(e.message, 1)
  }
}

const args = process.argv.slice(2)
const bin = process.env.BLOODSTREAM_WASM ? undefined : nativeBinary()
if (bin) {
  const result = spawnSync(bin, args, { stdio: 'inherit' })
  if (result.error) fail(result.error.message, 1)
  process.exitCode = result.status ?? 1
} else {
  await runWasm(args)
}
