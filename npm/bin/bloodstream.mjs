#!/usr/bin/env node
// Runs the native program where the package has one for this machine. Everywhere else, and for all that loads
// pages from the web, the same command line on top of the WASM module does the job.
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { constants } from 'node:os'
import { fileURLToPath } from 'node:url'

const args = process.argv.slice(2)
const name = process.platform === 'win32' ? 'bloodstream.exe' : 'bloodstream'
const native = fileURLToPath(new URL(`../native/${process.platform}-${process.arch}/${name}`, import.meta.url))

/** On Linux it needs glibc 2.34. An older one ends the program with status 1, as a real error does. */
function runs() {
  if (process.platform !== 'linux') return true
  process.report.excludeNetwork = true
  const [major, minor] = (process.report.getReport().header.glibcVersionRuntime ?? '0.0').split('.').map(Number)
  return major > 2 || (major === 2 && minor >= 34)
}

/** Whether pages have to be loaded, which the native program cannot do. `--origin` also takes an address. */
const web = ['crawl', 'sitemap', 'mcp'].includes(args[0]) || args.some((arg, i) => /^https?:\/\//i.test(arg) && args[i - 1] !== '--origin')

let done = false
if (!web &&!process.env.BLOODSTREAM_WASM && existsSync(native) && runs()) {
  const { status, signal, error } = spawnSync(native, args, { stdio: 'inherit' })
  // It may be there and still not start, for instance on an older processor.
  if (!error && signal !== 'SIGILL' && status !== 126 && status !== 127) {
    process.exitCode = signal ? 128 + constants.signals[signal] : status
    done = true
  }
}
if (!done) process.exitCode = await (await import('../dist/cli.js')).run(args)
