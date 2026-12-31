// Input that is made to be slow. Each case has its own process, because one that hangs cannot be stopped from inside.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { describe, test } from 'node:test'
import { fileURLToPath } from 'node:url'

const CASES = {
  'robots: many stars': "I.parseRobots('User-agent: *\\nDisallow: /' + '*a'.repeat(12) + 'b').allows(new URL('https://e.com/' + 'a'.repeat(2000)))",
  'robots: stars that match late': "I.parseRobots('User-agent: *\\n' + ('Disallow: /' + '*a'.repeat(1500) + '\\n').repeat(200)).allows(new URL('https://e.com/' + 'a'.repeat(3000)))",
  'robots: 5 MB of spaces': "I.parseRobots(('Disallow: a' + ' '.repeat(4080) + 'b\\n').repeat(1200))",
  'robots: spaces before a colon': "I.parseRobots(('a' + ' '.repeat(4090) + 'b\\n').repeat(1200))",
  'links: open anchors': "I.linksIn('<a '.repeat(2e6), new URL('https://e.com'))",
  'links: spaces in an anchor': "I.linksIn(('<a' + ' '.repeat(20000) + '>').repeat(200), new URL('https://e.com'))",
  'links: href without end': "I.linksIn('<a' + ' href'.repeat(2e5) + '>', new URL('https://e.com'))",
  'links: open quotes': "I.linksIn('<a' + ' href=\"'.repeat(1e5) + '>', new URL('https://e.com'))",
  'links: open comments and scripts': "I.linksIn('<!--<script>'.repeat(1e6), new URL('https://e.com'))",
  'links: closed anchors': "I.linksIn('<a title=\"'.repeat(5e5) + '>', new URL('https://e.com'))",
  'links: quotes that never end': "I.linksIn('<a title=\">'.repeat(5e5), new URL('https://e.com'))",
  'sitemap: open loc': "await I.fromSitemaps(['https://e.com/s'], 'https://e.com', async () => new Response('<urlset>' + '<loc>'.repeat(2e5)))",
  'sitemap: open items': "await I.fromSitemaps(['https://e.com/s'], 'https://e.com', async () => new Response('<rss>' + '<item><link '.repeat(3e5)))",
  'sitemap: spaces': "await I.fromSitemaps(['https://e.com/s'], 'https://e.com', async () => new Response('<urlset><loc>' + ' '.repeat(4000) + 'x</loc>'.repeat(1e5)))",
  'markdown: brackets': "I.mapLinks('['.repeat(1e6) + ']('.repeat(1e6), () => 'x')",
  'markdown: demote': "I.demote(('> '.repeat(5000) + '\\n').repeat(200) + '- '.repeat(1e5))",
  'markdown: list numbers': "I.demote('1. '.repeat(2e5) + 'x')",
  'titles': "I.tidy(Array.from({ length: 300 }, () => ({ url: 'https://e.com/', title: ' - '.repeat(1e4) })))",
  'convert: 5 MB of open tags': "(await import('bloodstream')).htmlToMarkdown('<div>'.repeat(1e6))",
  'convert: open quotes': "(await import('bloodstream')).htmlToMarkdown('<a b=\"'.repeat(7e5))",
  'convert: </-- and <!--': "(await import('bloodstream')).htmlToMarkdown('</--<!--'.repeat(6e5))",
  'convert: links in links': "(await import('bloodstream')).htmlToMarkdown('<a href=/x>'.repeat(3e5), { origin: 'https://e.com', minimal: true })",
  'convert: forms': "(await import('bloodstream')).htmlToMarkdown('<form><input '.repeat(3e5), { minimal: true })",
  'interact: inputs': "await (await import('bloodstream')).interact('<input name=a>'.repeat(1e5))",
  'stream: open tag in small pieces': "{ const c = new (await import('bloodstream')).StreamConverter(); c.push('<a b=\"'); for (let i = 0; i < 2e4; i++) c.push('x'.repeat(50)); c.finish() }",
  'split: one long line': "(await import('bloodstream')).splitMarkdown('a'.repeat(2e6), { maxTokens: 10 })",
}

const cwd = fileURLToPath(new URL('.', import.meta.url))
// They take less than a second each, and what is quadratic takes minutes.
describe('hostile input', { concurrency: 4 }, () => {
  for (const [name, code] of Object.entries(CASES)) {
    test(name, () => new Promise((done, fail) => {
      execFile(process.execPath, ['--input-type=module', '-e', `const I = await import('./built/internals.mjs'); ${code}`], { cwd, timeout: 15_000 },
        (error, _, stderr) => error ? fail(new assert.AssertionError({ message: error.killed ? 'stopped after 15 s' : stderr })) : done())
    }))
  }
})
