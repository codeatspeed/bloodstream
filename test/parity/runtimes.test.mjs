// The same small program in Node.js, Bun, Deno and a Cloudflare Worker.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { fileURLToPath } from 'node:url'

const root = mkdtempSync(join(fileURLToPath(new URL('.', import.meta.url)), 'runtime-'))
after(() => rmSync(root, { recursive: true, force: true }))
const PROGRAM = `
import { htmlToMarkdown, interact, splitMarkdown, streamHtmlToMarkdown } from 'bloodstream'
import { createMarkdownMiddleware } from 'bloodstream/middleware'
const long = '<main><h1>Hé</h1>' + '<p>some text 😀 here</p>'.repeat(50) + '</main>'
export async function check() {
  const whole = htmlToMarkdown(long, { minimal: true })
  let streamed = ''
  const reader = streamHtmlToMarkdown(new Response(long).body, { minimal: true }).getReader()
  for (let r; !(r = await reader.read()).done;) streamed += r.value
  const { elements } = await interact('<button id=go>Go</button>')
  const answer = await createMarkdownMiddleware()(new Request('https://x/', { headers: { accept: 'text/markdown' } }), () => new Response(long, { headers: { 'content-type': 'text/html' } }))
  return [whole.startsWith('# Hé\\n\\nsome text 😀 here\\n'), streamed === whole, splitMarkdown(whole, { maxTokens: 50 }).length > 3, elements[0].selector, (await answer.text()) === whole].join()
}
`
const WANT = 'true,true,true,#go,true'
writeFileSync(join(root, 'check.mjs'), PROGRAM)
writeFileSync(join(root, 'main.mjs'), "import { check } from './check.mjs'\nconsole.log(await check())\n")
const has = name => spawnSync(name, ['--version'], { shell: process.platform === 'win32' }).status === 0

test('Node.js', () => assert.equal(spawnSync(process.execPath, ['main.mjs'], { cwd: root, encoding: 'utf8' }).stdout.trim(), WANT))

test('Bun', { skip: !has('bun') && 'not installed' }, () => {
  const run = spawnSync('bun', ['main.mjs'], { cwd: root, encoding: 'utf8' })
  assert.equal(run.stdout.trim(), WANT, run.stderr)
})

test('a server that a bundler has put into one folder, without node_modules', async () => {
  const { rolldown } = await import('rolldown')
  const out = mkdtempSync(join(tmpdir(), 'bundled-'))
  after(() => rmSync(out, { recursive: true, force: true }))
  await (await rolldown({ input: join(root, 'main.mjs'), platform: 'node', logLevel: 'silent' })).write({ dir: out, entryFileNames: '[name].mjs', chunkFileNames: '[name].mjs' })
  const run = spawnSync(process.execPath, [join(out, 'main.mjs')], { cwd: out, encoding: 'utf8' })
  assert.equal(run.stdout.trim(), WANT, run.stderr)
})

test('Deno', { skip: !has('deno') && 'not installed' }, () => {
  const run = spawnSync('deno', ['run', '--allow-read', '--node-modules-dir=manual', 'main.mjs'], { cwd: root, encoding: 'utf8' })
  assert.equal(run.stdout.trim(), WANT, run.stderr)
})

test('a Cloudflare Worker', { skip: parseInt(process.versions.node) < 22 && 'wrangler needs Node.js 22' }, async () => {
  const { unstable_startWorker: startWorker } = await import('wrangler')
  writeFileSync(join(root, 'worker.mjs'), "import { check } from './check.mjs'\nexport default { fetch: async () => new Response(await check()) }\n")
  writeFileSync(join(root, 'wrangler.json'), JSON.stringify({ name: 'check', main: 'worker.mjs', compatibility_date: '2026-01-01' }))
  const worker = await startWorker({ config: join(root, 'wrangler.json'), dev: { server: { port: 0 }, inspector: false, logLevel: 'error' } })
  try {
    assert.equal(await (await worker.fetch('http://x/')).text(), WANT)
  } finally {
    await worker.dispose()
  }
})
