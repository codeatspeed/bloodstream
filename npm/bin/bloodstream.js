#!/usr/bin/env node
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import fs from 'node:fs'

const require = createRequire(import.meta.url)
const here = path.dirname(fileURLToPath(import.meta.url))

function nativeBinary() {
  const platform = `${process.platform}-${process.arch === 'x64' ? 'x64' : process.arch}`
  const names = {
    'linux-x64': '@bloodstream/linux-x64',
    'darwin-arm64': '@bloodstream/darwin-arm64',
    'darwin-x64': '@bloodstream/darwin-x64',
    'win32-x64': '@bloodstream/win32-x64',
  }
  const pkg = names[platform]
  if (pkg) {
    try {
      const dir = path.dirname(require.resolve(`${pkg}/package.json`))
      const bin = path.join(dir, process.platform === 'win32' ? 'bloodstream.exe' : 'bloodstream')
      if (fs.existsSync(bin)) return bin
    } catch {
      // optional native package is absent
    }
  }
  const local = path.resolve(here, '../../dist/bloodstream')
  if (fs.existsSync(local)) return local
  return null
}

const bin = nativeBinary()
if (bin) {
  const result = spawnSync(bin, process.argv.slice(2), { stdio: 'inherit' })
  process.exit(result.status ?? 1)
}

const { loadBloodstream } = await import('../wasm.js')
const chunks = []
for await (const chunk of process.stdin) chunks.push(chunk)
const html = Buffer.concat(chunks).toString('utf8')
const mod = await loadBloodstream()
const minimal = process.argv.includes('--minimal')
process.stdout.write(mod.htmlToMarkdown(html, { minimal }))
