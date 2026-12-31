// Real sites. Run by `npm run live` in test/parity, and once a week in CI, because sites change and fail without us.
// Everything here holds for whatever a site has written lately. A site that does not answer is left out, but most must.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, test } from 'node:test'
import { fileURLToPath } from 'node:url'

const installed = new URL('../parity/', import.meta.url), cwd = fileURLToPath(installed)
const { htmlToMarkdown } = await import(new URL('node_modules/bloodstream/dist/node.js', installed))
let chromium
try { ({ chromium } = createRequire(new URL('package.json', installed))('playwright')) } catch {}
const needs = !chromium && 'Playwright is not installed in test/parity'
const root = mkdtempSync(join(tmpdir(), 'bloodstream-live-'))
let browser
after(async () => { rmSync(root, { recursive: true, force: true }); await (await browser)?.close() })

const AWAY = /HTTP (403|429|5\d\d)|fetch failed|timed? ?out|ECONN|ENOTFOUND|EAI_AGAIN|net::ERR_/i
let answered = 0, away = 0
const live = (name, options, run) => test(name, { timeout: 90_000, ...options }, async (t) => {
  try { await run(t); answered++ } catch (error) {
    if (error.code === 'ERR_ASSERTION' || !AWAY.test(error.message)) throw error
    away++
    t.skip(`no answer: ${error.message.trim().split('\n').pop()}`)
  }
})
const bloodstream = (...args) => new Promise((done, fail) => {
  const child = spawn(process.execPath, ['node_modules/bloodstream/bin/bloodstream.mjs', ...args], { cwd }), out = []
  let stderr = ''
  child.stdout.on('data', d => out.push(d)); child.stderr.on('data', (d) => { stderr += d })
  child.on('close', status => status === 0 ? done({ stdout: Buffer.concat(out).toString(), stderr }) : fail(new Error(stderr)))
})
const read = async (...args) => (await bloodstream(...args)).stdout
/** Without what is in code, where tags and relative links are fine. */
const prose = md => md.replace(/^( *(?:> ?)*(?:[-*] +)?)(`{3,})[^`\n]*\n[\s\S]*?\n[ >]*\2`*$/gm, '').replace(/(`+)(?!`)[\s\S]*?[^`]\1(?!`)/g, '')

const PAGES = {
  'https://en.wikipedia.org/wiki/HTML': [/^# HTML$/m, /^## History/m, 'Tim Berners-Lee'],
  'https://ja.wikipedia.org/wiki/HTML': [/^# HTML$/m, 'マークアップ言語'],
  'https://ar.wikipedia.org/wiki/HTML': [/^# /m, /\p{Script=Arabic}{4}/u],
  'https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/table': [/^# `?<?table>?/m, '```'],
  'https://docs.python.org/3/library/json.html': [/^# `json`/m, 'import json'],
  'https://react.dev/learn': [/^# Quick Start$/m, '```'],
  'https://doc.rust-lang.org/book/ch04-01-what-is-ownership.html': [/^## What Is Ownership\?$/m, 'fn main()'],
  'https://www.rfc-editor.org/rfc/rfc9110.html': ['HTTP Semantics', /Status Codes/],
  // Shift_JIS, which only the page itself says.
  'https://www.aozora.gr.jp/cards/000148/files/789_14547.html': [/^# 吾輩は猫である$/m, '名前はまだ無い'],
  // A page made of tables.
  'https://news.ycombinator.com/': ['Hacker News', /\d+ points?/],
  // Redirects to https.
  'http://github.com/anomalyco/blood': ['https://github.com/anomalyco/blood'],
}

describe('one page', { concurrency: 4 }, () => {
  for (const [url, wanted] of Object.entries(PAGES)) {
    live(url, {}, async () => {
      const md = await read('--minimal', '--no-playwright', url), text = prose(md)
      for (const w of wanted) assert.ok(w instanceof RegExp ? w.test(md) : md.includes(w), `${w} is not in it:\n${md.slice(0, 500)}`)
      assert.doesNotMatch(text, /^<(div|span|script|style|p|table)[\s>]/m)
      assert.doesNotMatch(text, /\]\((?!https?:|#|mailto:|data:|<|[a-z]+:)[^)\s]/, 'a link is relative')
      assert.ok(!md.includes('\ufffd'), 'characters were not decoded')
    })
  }
  live('Markdown stays as it is', {}, async () => {
    const url = 'https://raw.githubusercontent.com/codeatspeed/bloodstream/v0.3.0/README.md', at = await fetch(url)
    if (!at.ok) throw new Error(`HTTP ${at.status}`)
    assert.equal(await read(url), await at.text())
  })
  live('a page that is not there', {}, async () => {
    await assert.rejects(read('--no-playwright', 'https://nodejs.org/en/not-a-page'), /HTTP 404/)
  })
})

describe('every line that a browser shows is in the Markdown', { concurrency: 3, skip: needs }, () => {
  const bare = text => text.replace(/<\/?(br|sup|sub|ins|kbd|mark)[ /]*>/g, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')
  for (const url of Object.keys(PAGES)) {
    live(url, {}, async () => {
      browser ??= chromium.launch()
      const page = await (await browser).newPage({ javaScriptEnabled: false })
      try {
        // With its styles, which say what is hidden.
        const response = await page.goto(url, { waitUntil: 'load' })
        if (!response.ok()) throw new Error(`HTTP ${response.status()}`)
        // What cannot be seen, and descriptions of images, would stand between the words of a line.
        await page.evaluate(() => {
          for (const element of [...document.body.querySelectorAll('*')]) {
            const { display, visibility } = getComputedStyle(element)
            if (display === 'none') element.remove()
            else if (visibility !== 'visible') for (const node of [...element.childNodes]) if (node.nodeType === 3) node.remove()
          }
          for (const image of document.images) image.alt = ''
        })
        const [shown, html] = [await page.innerText('body'), await page.content()]
        const md = bare(htmlToMarkdown(html, { links: false }))
        const lines = shown.split('\n').map(line => line.trim()).filter(line => bare(line)), lost = lines.filter(line => !md.includes(bare(line)))
        assert.ok(lines.length > 20, `only ${lines.length} lines`)
        assert.deepEqual(lost, [])
      } finally { await page.close() }
    })
  }
})

describe('in a browser', { concurrency: 3, skip: needs }, () => {
  live('made by a script', {}, async () => assert.match(await read('--playwright', 'https://quotes.toscrape.com/js/'), /Albert Einstein/))
  live('without being asked', {}, async () => assert.match(await read('https://quotes.toscrape.com/js/'), /Albert Einstein/))
  live('a list that goes on when it is scrolled', {}, async () => {
    const quotes = (await read('--playwright', 'https://quotes.toscrape.com/scroll')).match(/^“/gm)?.length
    assert.ok(quotes > 10, `${quotes} quotes, and 10 are there at first`)
  })
  live('web components', {}, async () => {
    assert.match(await read('--playwright', 'https://mdn.github.io/web-components-examples/popup-info-box-web-component/'), /card validation code/)
    assert.match(await read('--playwright', 'https://the-internet.herokuapp.com/shadowdom'), /In a list!/)
  })
  live('frames in frames', {}, async () => assert.equal(await read('--playwright', 'https://the-internet.herokuapp.com/nested_frames'), 'LEFT\n\nMIDDLE\n\nRIGHT\n\nBOTTOM\n'))
})

describe('a site', { concurrency: 3 }, () => {
  const files = dir => readdirSync(dir, { recursive: true }).filter(name => name.endsWith('.md')).sort()
  live('a crawl, and an update of it', {}, async () => {
    const out = join(root, 'quotes'), crawl = () => bloodstream('crawl', 'https://quotes.toscrape.com/', '--max-pages', '8', '--no-playwright', '--update', '--out', out)
    await crawl()
    const first = files(out), texts = first.map(name => readFileSync(join(out, name), 'utf8'))
    assert.equal(first.length, 8)
    assert.ok(texts.some(text => text.includes('Albert Einstein')))
    // What leads to a page that was saved leads to its file.
    for (const [i, text] of texts.entries()) for (const [, to] of prose(text).matchAll(/\]\((?!\w+:|#)([^)#\s]+)/g)) assert.ok(first.includes(join(first[i], '..', decodeURI(to))), `${first[i]} leads to ${to}`)
    await crawl()
    assert.deepEqual(files(out).map(name => readFileSync(join(out, name), 'utf8')), texts)
  })
  live('at most one click away', {}, async () => {
    const pages = (await read('crawl', 'https://books.toscrape.com/', '--depth', '1', '--max-pages', '10', '--include', '/catalogue/category/**', '--no-playwright', '--jsonl', '-')).trim().split('\n').map(line => JSON.parse(line))
    assert.ok(pages.length > 1 && pages.length <= 10, `${pages.length} pages`)
    for (const { url, markdown } of pages) { assert.match(url, /^https:\/\/books\.toscrape\.com\//); assert.match(markdown, /£\d/) }
  })
  live('our own', {}, async () => {
    const { stdout, stderr } = await bloodstream('sitemap', 'https://codeatspeed.github.io/bloodstream/', '--no-playwright')
    for (const path of ['', 'playground/', 'guide/', 'how-it-works/', 'benchmarks/']) assert.ok(stdout.includes(`(https://codeatspeed.github.io/bloodstream/${path})`), path || 'home')
    assert.doesNotMatch(stderr, /HTTP 404/)
  })
  live('a large site map', {}, async () => {
    const md = await read('sitemap', 'https://react.dev/', '--no-playwright', '--max-pages', '12', '--delay', '0.2')
    assert.match(md, /\(https:\/\/react\.dev\/[a-z]/)
  })
})

test('most sites answered', () => assert.ok(answered > 2 * away, `${away} of ${answered + away} did not`))
