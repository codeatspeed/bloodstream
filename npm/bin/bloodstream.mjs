#!/usr/bin/env node
// Runs the native program where the package has one for this machine. Everywhere else, and for `crawl`,
// the same command line on top of the WASM module does the job.
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { constants } from 'node:os'
import { fileURLToPath } from 'node:url'

const args = process.argv.slice(2)
const name = process.platform === 'win32' ? 'bloodstream.exe' : 'bloodstream'
const native = fileURLToPath(new URL(`../native/${process.platform}-${process.arch}/${name}`, import.meta.url))

let done = false
if (args[0] !== 'crawl' && !process.env.BLOODSTREAM_WASM && existsSync(native)) {
  const { status, signal, error } = spawnSync(native, args, { stdio: 'inherit' })
  // It may be there and still not start, for instance on an older system.
  if (!error && signal !== 'SIGILL' && status !== 126 && status !== 127) {
    process.exitCode = signal ? 128 + constants.signals[signal] : status
    done = true
  }
}
if (!done) process.exitCode = await (await import('../dist/cli.js')).run(args)
