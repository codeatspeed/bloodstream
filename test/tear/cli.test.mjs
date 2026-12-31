// The native program against the command line on WASM, whole directories, the Action, and every entry point.
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { after } from 'node:test'
import { gen } from '@anomaly/tear/pbt'
import * as node from 'bloodstream'
import * as I from './built/internals.mjs'
import { bin, check, native, repository } from './kit.mjs'
const root = mkdtempSync(join(tmpdir(), 'tear-cli-'))
after(() => rmSync(root, { recursive: true, force: true }))

const piece = gen.constantFrom('<h1>Tí</h1>', '<p>one two. three! ', '<b>x</b>', '<title>A "b" &amp; \\ c</title>', '<meta name=description content="D\n\tx">', '<meta property=og:title content="O">', '<meta property="og:x\u0001" content="\u0007\u000c">', '<link rel=canonical href="/c">',
  '<nav>n</nav>', '<ul><li>a<li>b</ul>', '<table><tr><td>a|b<td>c</table>', '<pre>x\n```\ny</pre>', '<a href="../u?utm_source=1">l</a>', '<img src=i.png alt="i">', '<button id=b>Go "now"</button>', '<input name=q placeholder="é">', '<select name=s><option>1</select>', '<form><main>m</main></form>', '😀 日本 ', '<!-- c -->', '</-- z>', '&nbsp;&copy;', '\u2028', '<x-a><template shadowrootmode=open>s</template></x-a>', '<div class="ad" data-a=1>d</div>')
const bytes = gen.tuple(gen.array(piece, { maxLength: 9 }), gen.option(gen.bytes({ maxLength: 6 }))).map(([p, b]) => Buffer.concat([Buffer.from(p.join('')), Buffer.from(b ?? [])]))
const flags = gen.tuple(gen.bool(), gen.bool(), gen.bool(), gen.bool(), gen.constantFrom([], [], ['--split', '9'], ['--split', '40'], ['--split', '0'], ['--split', 'x']), gen.constantFrom([], ['--mode', 'interact'], ['--mode', 'x']),
  gen.constantFrom([], ['--exclude', '.ad, nav'], ['--exclude', 'a > b'], ['--include', 'nav,[data-a=1]']), gen.constantFrom([], ['--origin', 'https://e.com/a/b'], ['--origin', '']), gen.constantFrom([], [], [], ['--nope'], ['a', 'b'], ['missing.html']))
  .map(([m, l, f, j, ...rest]) => [...(m ? ['--minimal'] : []), ...(l ? ['--no-links'] : []), ...(f ? ['--frontmatter'] : []), ...(j ? ['--json'] : []), ...rest.flat()])
const start = (command, args, input, env) => new Promise((done) => {
  const child = spawn(command, args, { cwd: root, env: { ...process.env, ...env } }), out = [], err = []
  child.stdout.on('data', d => out.push(d)); child.stderr.on('data', d => err.push(d))
  child.on('close', status => done({ status, stdout: Buffer.concat(out).toString('latin1'), stderr: Buffer.concat(err).toString() }))
  child.stdin.on('error', () => {}); child.stdin.end(input)
})
check('the native program and WASM answer alike', bytes, flags, async (input, args) => {
  const [a, b] = await Promise.all([start(native, args, input), start(process.execPath, [bin, ...args], input, { BLOODSTREAM_WASM: '1' })])
  assert.deepEqual(b, a)
})

const line = gen.tuple(gen.array(gen.constantFrom('a', 'word', 'longerword', '. ', '! ', ' ', '     ', '12345', '日本', '😀', 'é'), { minLength: 1, maxLength: 12 }), gen.int(1, 60)).map(([p, n]) => p.join('').repeat(n))
check('long lines are split at the same places', gen.array(line, { minLength: 1, maxLength: 3 }), gen.int(1, 120), async (lines, maxTokens) => {
  const input = `<p>${lines.join('<p>')}`
  const [whole, chunks] = await Promise.all([start(native, ['--json'], input), start(native, ['--split', String(maxTokens), '--json'], input)])
  const text = x => JSON.parse(Buffer.from(x.stdout, 'latin1').toString())
  assert.deepEqual(text(chunks).chunks, node.splitMarkdown(text(whole).markdown, { maxTokens }).map(c => c.text))
})

const names = gen.uniqueArray(gen.tuple(gen.array(gen.constantFrom('d', 'e f', 'é'), { maxLength: 2 }), gen.constantFrom('index.html', 'a.html', 'b.htm', 'c.HTML', 'z.txt', 'ü.html', '-x.html')).map(([d, f]) => [...d, f].join('/')), { minLength: 1, maxLength: 6 })
const tree = dir => Object.fromEntries(readdirSync(dir, { recursive: true, withFileTypes: true }).filter(e => e.isFile()).map((e) => { const p = join(e.parentPath, e.name); return [p.slice(dir.length).normalize(), readFileSync(p, 'latin1')] }).sort())
let n = 0
check('llms writes the same files, and the Action works', names, gen.array(bytes, { minLength: 6, maxLength: 6 }), gen.constantFrom(undefined, 'https://e.com/x', 'https://e.com/'), async (files, contents, origin) => {
  const [a, b, c] = ['a', 'b', 'c'].map(k => join(root, `${k}${n}`)); n++
  files.forEach((f, i) => { mkdirSync(dirname(join(a, f)), { recursive: true }); writeFileSync(join(a, f), contents[i]) })
  cpSync(a, b, { recursive: true })
  const pages = files.filter(f => /\.html?$/i.test(f)).length, action = I.convertDirectory(b, { minimal: true, siteUrl: origin }, true)
  const [run, , act] = await Promise.all([start(native, ['llms', a, ...(origin ? ['--origin', origin] : [])], ''), action,
    n % 5 ? undefined : start(process.execPath, [repository + 'dist/action/index.mjs'], '', { 'INPUT_INPUT-DIR': a, 'INPUT_OUTPUT-DIR': c, 'INPUT_LLMS-TXT': 'false' })])
  assert.equal(run.status, 0, run.stderr)
  assert.deepEqual(tree(b), tree(a))
  if (act) assert.deepEqual([act.status, pages ? Object.keys(tree(c)).length : 0], [pages ? 0 : 1, new Set(files.filter(f => /\.html?$/i.test(f)).map(f => f.replace(/\.html?$/i, ''))).size], act.stdout)
  for (const d of [a, b, c]) rmSync(d, { recursive: true, force: true })
})

const require = createRequire(import.meta.url), dist = new URL('./node_modules/bloodstream/dist/', import.meta.url)
const manual = await import('bloodstream/manual'), browser = await import(new URL('browser.js', dist))
await manual.init(readFileSync(new URL('bloodstream.wasm', dist)))
const all = { manual, browser, required: require('bloodstream'), edge: await import('./built/edge.mjs'), worker: await import('./built/worker.mjs') }
check('every entry point gives the same', bytes, gen.bool(), async (input, minimal) => {
  const text = input.toString(), want = node.convert(text, { minimal, frontmatter: true }), map = await node.interact(text)
  for (const [name, m] of Object.entries(all)) {
    assert.deepEqual(m.convert(text, { minimal, frontmatter: true }), want, name)
    if (name !== 'manual') assert.deepEqual(await m.interact(text), map, name)
    assert.deepEqual(m.splitMarkdown(want.markdown, { maxTokens: 9 }), node.splitMarkdown(want.markdown, { maxTokens: 9 }), name)
  }
})
