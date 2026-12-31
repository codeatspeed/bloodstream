// Installs the package that ../parity/setup.mjs has unpacked, a pretended Playwright, and what the package does
// not export, which goes to built/.
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const at = path => fileURLToPath(new URL(path, import.meta.url))
const { build } = createRequire(at('../../npm/package.json'))('esbuild')
for (const [from, name] of [['../parity/node_modules/bloodstream', 'bloodstream'], ['fake-playwright', 'playwright']]) {
  rmSync(at(`node_modules/${name}`), { recursive: true, force: true })
  cpSync(at(from), at(`node_modules/${name}`), { recursive: true })
}
writeFileSync(at('node_modules/playwright/package.json'), '{ "name": "playwright", "main": "index.js" }')

rmSync(at('built'), { recursive: true, force: true })
mkdirSync(at('built'))
const common = { bundle: true, format: 'esm', platform: 'node', logLevel: 'error' }
// The sources would resolve `bloodstream` to themselves.
const outside = { name: 'outside', setup(b) { b.onResolve({ filter: /^bloodstream/ }, ({ path }) => ({ path, external: true })) } }
const files = ['text', 'llms', 'discover', 'sitemap', 'web', 'compose', 'progress', 'directory', 'store']
await build({ ...common, stdin: { contents: files.map(f => `export * from './${f}.ts'`).join('\n'), resolveDir: at('../../npm/src') }, plugins: [outside], outfile: at('built/internals.mjs') })

// Those platforms give a module and not a file.
const dist = at('node_modules/bloodstream/dist/')
const compiled = { name: 'compiled', setup(b) {
  b.onResolve({ filter: /\.wasm(\?module)?$/ }, ({ path }) => ({ path: path.replace('?module', '').replace('./', ''), namespace: 'compiled' }))
  b.onLoad({ filter: /.*/, namespace: 'compiled' }, ({ path }) => ({ contents: `export default new WebAssembly.Module(Buffer.from('${readFileSync(dist + path, 'base64')}', 'base64'))` }))
} }
await build({ ...common, entryPoints: { edge: dist + 'edge-light.js', worker: dist + 'workerd.js' }, plugins: [compiled], outdir: at('built'), outExtension: { '.js': '.mjs' } })
