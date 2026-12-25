// The command line on top of WASM against the native program: same output, same errors, same exit code.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { fileURLToPath } from 'node:url'

const at = path => fileURLToPath(new URL(path, import.meta.url))
const shim = at('node_modules/bloodstream/bin/bloodstream.mjs'), fixtures = at('../../bench/fixtures/')
const native = at(`node_modules/bloodstream/native/${process.platform}-${process.arch}/bloodstream${process.platform === 'win32' ? '.exe' : ''}`)
const hasNative = existsSync(native)
const dir = mkdtempSync(join(tmpdir(), 'bloodstream-'))
after(() => rmSync(dir, { recursive: true, force: true }))
const options = input => ({ input, cwd: dir, encoding: 'utf8', maxBuffer: 1 << 28 })
const wasm = (args, input = '') => spawnSync(process.execPath, [shim, ...args], { ...options(input), env: { ...process.env, BLOODSTREAM_WASM: '1' } })
const result = ({ status, stdout, stderr }) => ({ status, stdout, stderr })

const small = '<title>T "q"\u00a0x</title><meta property="og:title" content="O"><meta property="og:x" content="1"><meta property="og:x" content="2">'
  + '<nav><a href=/n>nav</a></nav><main><h1>H</h1><p>Text with <a href="/a?utm_source=b&amp;c=1" title=t>a link</a>, ünï 😀 and\u0001 more.</p><img src=i.png alt="pic">'
  + '<pre><code class="language-js">let a = 1\n\nb()</code></pre><table><tr><th>a<th>b<tr><td>1<td>2</table><button>Go</button></main>'

const CASES = [
  [], ['-'], ['--minimal'], ['--no-links'], ['--frontmatter'], ['--json'], ['--json', '--frontmatter', '--minimal'],
  ['--split', '5'], ['--split=20', '--json'], ['--split', '1', '--frontmatter'], ['--mode', 'interact'], ['--mode=interact', '--json'], ['--mode', 'markdown'],
  ['--origin', 'https://e.com/d/'], ['--exclude', 'h1,.x', '--include', 'nav'], ['--minimal', '--include=nav'], ['--exclude', ''],
  ['--help'], ['-h'], ['--version'], ['-V'],
  // Mistakes.
  ['--split', '0'], ['--split', 'x'], ['--split', '-1'], ['--split'], ['--mode', 'x'], ['--mode'], ['--exclude', 'a > b'], ['--include', 'a > b'], ['--exclude', 'a > b', '--include', 'c > d'],
  ['--unknown'], ['-x'], ['--minimal', '--minimal'], ['--minimal=1'], ['--json=true'], ['--origin', 'a', '--origin', 'b'], ['one', 'two'], ['missing.html'], ['--json', 'missing.html'],
  ['--mode', 'x', '--split', '0'], ['llms'], ['llms', 'a', 'b'], ['llms', '--x'], ['llms', 'missing'], ['llms', '--origin'],
]

test('the same answers as the native program', { skip: !hasNative && 'no native program here' }, () => {
  for (const args of CASES) assert.deepEqual(result(wasm(args, small)), result(spawnSync(native, args, options(small))), args.join(' '))
})

test('the same output for real pages', { skip: !hasNative && 'no native program here' }, () => {
  for (const name of readdirSync(fixtures).filter(f => f.endsWith('.html'))) {
    for (const args of [['--minimal'], ['--json', '--split', '100'], ['--split', '700', '--no-links', '--minimal'], ['--frontmatter', '--mode', 'interact']]) {
      const all = [...args, join(fixtures, name)]
      const a = wasm(all), b = spawnSync(native, all, options(''))
      assert.equal(a.status, 0)
      assert.ok(a.stdout === b.stdout, `${all.join(' ')} differs`)
    }
  }
})

test('llms writes the same files', { skip: !hasNative && 'no native program here' }, () => {
  const pages = {
    'index.html': '<title>Home [1]</title><meta name=description content="About it"><p><a href=docs/a.html>a</a></p>',
    'docs/a b (c.html': '<h1>No title</h1><p><a href=../x>x</a></p>', 'docs/Z.HTM': '<meta property=og:title content=Og><p>text</p>', 'docs/é.html': '<p>nothing</p>', 'skip.txt': 'x',
  }
  for (const [name, args] of [['plain', []], ['origin', ['--origin', 'https://e.com/s']]]) {
    const one = join(dir, name), two = join(dir, name + '-native')
    for (const [path, html] of Object.entries(pages)) {
      mkdirSync(join(one, 'docs'), { recursive: true })
      writeFileSync(join(one, path), html)
    }
    cpSync(one, two, { recursive: true })
    assert.deepEqual(result(wasm(['llms', one, ...args])), result(spawnSync(native, ['llms', two, ...args], options(''))))
    const files = readdirSync(two, { recursive: true, withFileTypes: true }).filter(f => f.isFile()).map(f => join(f.parentPath, f.name).slice(two.length))
    assert.equal(files.length, 11)
    for (const file of files) assert.equal(readFileSync(one + file, 'utf8'), readFileSync(two + file, 'utf8'), file)
  }
})

test('without a native program', () => {
  const run = wasm(['--minimal', '-o', 'out.md'], small)
  assert.equal(run.status, 0)
  assert.match(readFileSync(join(dir, 'out.md'), 'utf8'), /^# H\n\nText with \[a link\]\(\/a\?c=1\), ünï 😀/)
  const failed = wasm(['-o', 'no/such/dir.md'], small)
  assert.deepEqual([failed.status, failed.stderr], [1, 'bloodstream: cannot write no/such/dir.md\n'])
  // Reads from a pipe that sends its page in pieces, and stops quietly when nobody listens.
  assert.equal(wasm([], 'x'.repeat(300_000)).stdout, 'x'.repeat(300_000) + '\n')
})

test('the launcher starts the native program', { skip: !hasNative && 'no native program here' }, () => {
  const run = spawnSync(process.execPath, [shim, '--pure-bench'], options(''))
  assert.deepEqual([run.status, run.stderr], [2, 'bloodstream: --pure-bench needs a file (try --help)\n'])
})
