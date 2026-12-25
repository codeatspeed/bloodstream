// The plugin in a real Vite, and the GitHub Action on a built site.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import bloodstream from 'bloodstream/vite'
import { build, createServer, preview } from 'vite'

const here = fileURLToPath(new URL('.', import.meta.url))
// Inside this directory, so that the site can import the package.
const root = mkdtempSync(join(here, 'site-'))
after(() => rmSync(root, { recursive: true, force: true }))
const page = (title, body) => `<!doctype html><html><head><title>${title}</title><meta name="description" content="About ${title}"></head><body><nav>menu</nav><main><h1>${title}</h1>${body}</main></body></html>`
mkdirSync(join(root, 'docs'))
writeFileSync(join(root, 'index.html'), page('Home', '<p><a href="docs/start.html">Start</a></p><script type="module" src="/main.js"></script>'))
writeFileSync(join(root, 'docs/start.html'), page('Start', '<p>Read <b>this</b>.</p>'))
writeFileSync(join(root, 'main.js'), "import { htmlToMarkdown } from 'bloodstream'\ndocument.title = htmlToMarkdown('<p>x</p>')\n")
writeFileSync(join(root, 'notes.md'), '# Notes')
const config = options => ({
  root, configFile: false, logLevel: 'silent', plugins: [bloodstream(options)],
  build: { rollupOptions: { input: [join(root, 'index.html'), join(root, 'docs/start.html')] } },
})
const read = path => readFileSync(join(root, 'dist', path), 'utf8')

test('vite build writes Markdown and llms.txt', async () => {
  await build(config({ siteUrl: 'https://e.com/s' }))
  assert.equal(read('docs/start.md'), '---\ntitle: "Start"\ndescription: "About Start"\n---\n\n# Start\n\nRead **this**.\n')
  assert.equal(read('index.md'), '---\ntitle: "Home"\ndescription: "About Home"\n---\n\n# Home\n\n[Start](https://e.com/s/docs/start.html)\n')
  assert.equal(read('llms.txt'), '# Home\n\n> About Home\n\n## Pages\n\n- [Start](https://e.com/s/docs/start.md): About Start\n- [Home](https://e.com/s/index.md): About Home\n')
  assert.match(read('llms-full.txt'), /# Start\n\nRead \*\*this\*\*\.\n\n---\n\n<!-- https:\/\/e\.com\/s\/index\.md -->\n\n# Home/)
})

test('the package itself can be bundled for browsers', () => {
  const script = read(/src="\/(assets\/[^"]+\.js)"/.exec(read('index.html'))[1])
  const [wasm] = /[\w-]*bloodstream-[\w-]+\.wasm/.exec(script) ?? []
  assert.ok(wasm && existsSync(join(root, 'dist/assets', wasm)), 'the .wasm file is an asset of the build')
})

async function check(address) {
  const get = async (path, accept = '*/*', init = {}) => {
    const response = await fetch(new URL(path, address), { headers: { accept }, ...init })
    return [response.status, response.headers.get('content-type'), await response.text(), response.headers.get('vary')]
  }
  const start = [200, 'text/markdown; charset=utf-8', '---\ntitle: "Start"\ndescription: "About Start"\n---\n\n# Start\n\nRead **this**.\n', 'Accept']
  assert.deepEqual(await get('docs/start.html', 'text/markdown'), start)
  assert.deepEqual(await get('docs/start.md'), start)
  assert.match((await get('index.md'))[2], /# Home/)
  const [status, type, html] = await get('docs/start.html', 'text/html')
  assert.equal(status, 200)
  assert.match(type, /text\/html/)
  assert.match(html, /<h1>Start<\/h1>/)
  const head = await fetch(new URL('docs/start.html', address), { method: 'HEAD', headers: { accept: 'text/markdown' } })
  assert.deepEqual([head.headers.get('content-type'), await head.text()], [start[1], ''])
}

test('vite serves Markdown while developing', async () => {
  const server = await createServer({ ...config(), server: { port: 0, host: '127.0.0.1' } })
  await server.listen()
  try { await check(server.resolvedUrls.local[0]) } finally { await server.close() }
})

test('vite preview serves Markdown', async () => {
  await build(config({ build: false }))
  const server = await preview({ ...config(), preview: { port: 0, host: '127.0.0.1' } })
  try { await check(server.resolvedUrls.local[0]) } finally { await server.close() }
})

test('nothing is written when that is turned off', async () => {
  await build(config({ build: false }))
  assert.ok(!existsSync(join(root, 'dist/llms.txt')))
})

test('the GitHub Action', () => {
  const action = join(here, '../../dist/action/index.mjs'), output = join(root, 'output')
  writeFileSync(output, '')
  const run = inputs => spawnSync(process.execPath, [action], { cwd: root, encoding: 'utf8', env: { ...process.env, GITHUB_OUTPUT: output, ...Object.fromEntries(Object.entries(inputs).map(([k, v]) => [`INPUT_${k.toUpperCase()}`, v])) } })
  const good = run({ 'input-dir': 'dist', 'output-dir': 'md', minimal: 'true', frontmatter: 'false', 'site-url': 'https://e.com', 'llms-txt': 'true' })
  assert.deepEqual([good.status, good.stderr], [0, ''])
  assert.equal(readFileSync(join(root, 'md/docs/start.md'), 'utf8'), '# Start\n\nRead **this**.\n')
  assert.match(readFileSync(join(root, 'md/llms.txt'), 'utf8'), /https:\/\/e\.com\/docs\/start\.md/)
  assert.equal(readFileSync(output, 'utf8'), 'pages=2\n')
  const bad = run({ 'input-dir': 'missing' })
  assert.equal(bad.status, 1)
  assert.match(bad.stdout, /^::error title=bloodstream::/)
  assert.equal(run({ 'input-dir': 'dist', minimal: 'yes' }).status, 1)
})
