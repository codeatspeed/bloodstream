// Builds the JavaScript side of the npm package. scripts/build.sh runs this after the WASM modules.
//
//   npm/dist/              ES modules, types and the two .wasm files; cjs/ has the same for require()
//   npm/native/            the native program, for the machines it has been built for
//   dist/bloodstream.js    the browser entry point, for the website and the benchmarks
//   dist/action/           the GitHub Action, which runs from the repository
import { execFileSync } from 'node:child_process'
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const at = path => fileURLToPath(new URL(path, import.meta.url))
const { version } = JSON.parse(readFileSync(at('package.json'), 'utf8'))
const program = readFileSync(at('../src/main.blood'), 'utf8')
if (/VERSION: str = "(.*)"/.exec(program)[1] !== version) throw new Error('src/main.blood and npm/package.json have different versions')
// The help text, so that it is the same without the native program.
const help = JSON.parse(/HELP: str = (".*")/.exec(program)[1])

const common = {
  absWorkingDir: at('.'), bundle: true, target: 'es2022', logLevel: 'warning', legalComments: 'none',
  define: { VERSION: JSON.stringify(version), HELP: JSON.stringify(help), WASM_DIR: '"./"' },
}
const external = ['bloodstream', 'bloodstream/*', '*.wasm', '*.wasm?module']
const entry = names => names.map(name => `src/${name}.ts`)
const forNode = ['node', 'middleware', 'vite', 'crawl', 'manual']

rmSync(at('dist'), { recursive: true, force: true })
await Promise.all([
  build({ ...common, entryPoints: entry([...forNode, 'browser', 'workerd', 'edge-light', 'cli']), outdir: 'dist', format: 'esm', platform: 'neutral', external: [...external, 'node:*'] }),
  build({
    ...common, entryPoints: entry(forNode), outdir: 'dist/cjs', format: 'cjs', platform: 'node', external,
    define: { ...common.define, WASM_DIR: '"../"', 'import.meta.url': 'here' },
    banner: { js: 'const here = require("node:url").pathToFileURL(__filename).href;' },
  }),
  build({ ...common, entryPoints: entry(['browser']), outfile: '../dist/bloodstream.js', format: 'esm', platform: 'neutral' }),
  // The action carries everything with it.
  build({
    ...common, entryPoints: entry(['action']), outfile: '../dist/action/index.mjs', format: 'esm', platform: 'node',
    alias: { bloodstream: './src/node.ts' }, define: { ...common.define, WASM_DIR: '"../"' },
  }),
])
execFileSync(process.execPath, [at('node_modules/typescript/bin/tsc'), '-p', at('tsconfig.json')], { stdio: 'inherit' })
cpSync(at('dist/types'), at('dist/cjs/types'), { recursive: true })
writeFileSync(at('dist/cjs/package.json'), '{ "type": "commonjs" }\n')

for (const name of ['bloodstream.wasm', 'bloodstream-interact.wasm']) copyFileSync(at(`../dist/${name}`), at(`dist/${name}`))
// Where the release workflow has put programs for other machines, they stay.
const target = `${process.platform}-${process.arch}`, file = process.platform === 'win32' ? 'bloodstream.exe' : 'bloodstream'
if (existsSync(at(`../dist/${file}`)) && !process.argv.includes('--no-native')) {
  mkdirSync(at(`native/${target}`), { recursive: true })
  const copy = at(`native/${target}/${file}`)
  // A new file, because macOS remembers the signature of the old one.
  copyFileSync(at(`../dist/${file}`), copy + '.new')
  chmodSync(copy + '.new', 0o755)
  renameSync(copy + '.new', copy)
}
copyFileSync(at('../LICENSE'), at('LICENSE'))
