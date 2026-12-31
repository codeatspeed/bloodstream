// Links, robots.txt, sitemaps, Common Crawl, Markdown changes, maps, llms.txt and progress.
import assert from 'node:assert/strict'
import { gzipSync } from 'node:zlib'
import { gen } from '@anomaly/tear/pbt'
import { estimateTokens, generateLlmsTxt, convert, htmlToMarkdown, splitMarkdown } from 'bloodstream'
import * as I from './built/internals.mjs'
import { answer, check } from './kit.mjs'

const word = gen.constantFrom('one', 'two', 'x', 'é', '日本', '*', '_', '[', ']', '`', '``', '\\', '|', '<', '#', '(', ')', '&', '!', '1.')
const words = (max = 5) => gen.array(word, { minLength: 1, maxLength: max }).map(x => x.join(' '))
const esc = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;')

// ---- linksIn
const href = gen.constantFrom('/a', '/b?x=1&amp;y=2', 'c/d', '../e', 'https://o.com/f', '#g', '/h(1)')
const item = gen.oneOf(
  gen.tuple(href, gen.constantFrom('"', "'", ''), gen.constantFrom('', ' class=x', ' title="q"', ' data-href="/no"', ' title="a > b"', ' title="see href=/no here"', '\n id=z'), gen.bool()).map(([h, q, more, first]) => ({ html: first ? `<a href=${q}${h}${q}${more}>t</a>` : `<A${more} HREF = ${q}${h}${q}>t</A>`, href: h })),
  href.map(h => ({ html: `<a rel="nofollow" href="${h}">t</a>` })),
  gen.constantFrom('<!-- <a href=/no>t</a> -->', '<!---->', '<!-->', '<!--->', '<script>"<a href=/no>"</script>', '<style>a{}</style>', '<template><a href=/no>t</a></template>', 'text', '<p>', '<abbr href=/no>', '<b>x</b>', '<p title="<a href=/no>">', '<title><a href=/no></title>', '<textarea><!-- <a href=/no></textarea>', '<script data-a="</script>"><a href=/no></script>', '<br/>', '1 <2').map(html => ({ html })))
check('linksIn finds every link and nothing else', gen.array(item, { maxLength: 8 }), (items) => {
  const page = new URL('https://e.com/dir/page')
  assert.deepEqual(I.linksIn(items.map(i => i.html).join(''), page), items.filter(i => i.href).map(i => new URL(i.href.replace('&amp;', '&'), page).href))
})

// ---- robots.txt, against a matcher without regular expressions
const part = gen.constantFrom('a', 'b', '/', '*', '.', '?', '$', '+')
const rule = gen.tuple(gen.bool(), gen.array(part, { maxLength: 5 }).map(x => '/' + x.join('')), gen.bool()).map(([allow, path, end]) => ({ allow, path: path + (end ? '$' : '') }))
const matches = (pattern, path) => {
  const end = pattern.endsWith('$'), p = end ? pattern.slice(0, -1) : pattern
  let at = new Set([0])
  for (const c of p) {
    const next = new Set()
    for (const i of at) if (c === '*') for (let k = i; k <= path.length; k++) next.add(k); else if (path[i] === c) next.add(i + 1)
    at = next
  }
  return end ? at.has(path.length) : at.size > 0
}
check('robots.txt: the longest rule wins', gen.array(rule, { maxLength: 6 }), gen.array(gen.constantFrom('a', 'b', '/', '.', '?', '$', '+'), { maxLength: 6 }), gen.bool(), (rules, path, named) => {
  const url = new URL('https://e.com/' + path.join('')), at = url.pathname + url.search
  const lines = rules.map(r => `${r.allow ? 'Allow' : 'disallow'}: ${r.path} # note`).join('\r\n')
  const text = named ? `User-agent: *\nDisallow: /\n\nUser-agent: other\nuser-agent: BloodStream\n${lines}\n` : `User-agent: other\nDisallow: /\n\nUser-agent: *\n${lines}`
  let best = { allow: true, length: -1 }
  for (const r of rules) if (matches(r.path, at) && (r.path.length > best.length || (r.path.length === best.length && r.allow))) best = { allow: r.allow, length: r.path.length }
  assert.equal(I.parseRobots(text).allows(url), best.allow)
})
check('robots.txt cannot make it slow', gen.int(1, 4), gen.int(1, 40), (stars, length) => {
  const rules = I.parseRobots(`User-agent: *\nDisallow: /${'*a'.repeat(stars)}b`), from = performance.now()
  rules.allows(new URL('https://e.com/' + 'a'.repeat(length)))
  assert.ok(performance.now() - from < 200, `${Math.round(performance.now() - from)} ms`)
})

// ---- sitemaps
const node = gen.tuple(gen.constantFrom('index', 'urls', 'urls', 'gz', 'text', 'missing'), gen.array(gen.int(0, 6), { maxLength: 5 }))
check('sitemaps: every page of every map, once around', gen.array(node, { minLength: 7, maxLength: 7 }), async (nodes) => {
  const at = i => `https://e.com/m${i}.xml`, page = i => `https://e.com/p${i}?a=1&b=2`, asked = []
  const get = async (url) => {
    asked.push(url)
    const [kind, list] = nodes[+/m(\d)/.exec(url)[1]]
    if (kind === 'missing') return answer(url, 'no', { status: 404 })
    if (kind === 'text') return answer(url, '\ufeff' + list.map(page).concat('https://e.com/last').join('\r\n'))
    const xml = kind === 'index' ? `<sitemapindex>${list.map(i => `<sitemap><loc> ${at(i)}\n</loc></sitemap>`).join('')}</sitemapindex>`
      : `<ns:urlset>${list.map(i => `<ns:url><ns:loc><![CDATA[${page(i)}]]></ns:loc><image:loc>https://e.com/i.png</image:loc></ns:url>`).join('')}</ns:urlset>`
    return answer(url, kind === 'gz' ? gzipSync(xml) : xml)
  }
  const queue = [0], seen = new Set(), pages = []; let missing = 0
  for (let i; (i = queue.shift()) !== undefined;) {
    if (seen.has(i)) continue
    seen.add(i)
    const [kind, list] = nodes[i]
    if (kind === 'missing') missing++
    else if (kind === 'index') queue.push(...list)
    else pages.push(...list.map(page), ...(kind === 'text' ? ['https://e.com/last'] : []))
  }
  const found = await I.fromSitemaps([at(0)], 'https://e.com', get)
  assert.deepEqual([found.pages, found.errors.length, found.read, asked.length], [pages, missing, seen.size - missing, seen.size])
})

// ---- Common Crawl: a sorted index in compressed blocks
const hosts = ['com,a', 'com,example', 'com,example,docs', 'com,example-x', 'com,examples', 'com,z', 'org,example']
check('Common Crawl: exactly the pages of the host', gen.array(gen.tuple(gen.int(0, 6), gen.int(0, 40), gen.constantFrom('200', '200', '404')), { maxLength: 60 }), gen.int(1, 9), gen.int(0, 700), gen.bool(), async (rows, per, padding, subdomains) => {
  const lines = new Map(rows.map(([h, p, status]) => [`${hosts[h]})/p${p} 2026`, { url: `https://${hosts[h].split(',').reverse().join('.')}/p${p}`, status, host: hosts[h] }]))
  const before = Array.from({ length: padding }, (_, i) => [`aaa,h${String(i).padStart(5, '0')})/ 2026`, { url: 'https://x.aaa/', status: '200' }]), after = before.map(([k, v]) => [k.replace('aaa', 'zzz'), v])
  // Order of bytes, as in the archive.
  const all = [...before, ...lines, ...after].sort(([a], [b]) => a < b ? -1 : 1)
  let data = Buffer.alloc(0), index = ''; const parts = []
  for (let i = 0; i < all.length; i += per) {
    const block = gzipSync(all.slice(i, i + per).map(([k, { url, status }]) => `${k} ${JSON.stringify({ url, status, 'mime-detected': 'text/html' })}\n`).join(''), { level: 1 })
    index += `${all[i][0]}\tcdx-00000.gz\t${data.length + parts.reduce((n, p) => n + p.length, 0)}\t${block.length}\t${i}${' '.repeat(120)}\n`
    parts.push(block)
  }
  data = Buffer.concat(parts)
  const get = async (url, _accept, extra) => {
    if (url.endsWith('collinfo.json')) return answer(url, '[{"id":"CC-MAIN-2026-50"}]')
    const file = url.endsWith('cluster.idx') ? Buffer.from(index) : data, [, from, to] = /(\d+)-(\d+)/.exec(extra.range).map(Number)
    return answer(url, file.subarray(from, to + 1), { status: 206, headers: { 'content-range': `bytes ${from}-${to}/${file.length}` } })
  }
  if (!all.length) return
  const mine = [...lines.values()].filter(l => l.status === '200' && (l.host === 'com,example' || (subdomains && l.host === 'com,example,docs'))).map(l => l.url)
  assert.deepEqual((await I.fromCommonCrawl('www.example.com', subdomains, get)).sort(), mine.sort())
})

// ---- changes to Markdown
const target = gen.constantFrom('https://o.com/a', 'https://o.com/a(b)', 'https://o.com/a(b', 'https://o.com/a)b', 'https://o.com/x?y=[1]', 'https://o.com/%20z')
const bit = gen.oneOf(
  gen.tuple(target, words()).map(([u, t]) => ({ html: `<a href="${u}">${esc(t)}w</a> `, url: u })),
  gen.tuple(target, words()).map(([u, t]) => ({ html: `<img src="${u}" alt="${esc(t)}w"> `, url: u, image: true })),
  words().map(t => ({ html: esc(t) + ' ' })), words().map(t => ({ html: `<code>${esc(t)} [no](https://no.com)</code> ` })),
  gen.constantFrom('<pre>[no](https://no.com)\n```\n</pre>', '<p>', '<h2>h</h2>', '<ul><li>', '<table><tr><td>', '</table>').map(html => ({ html })))
const seenIn = (md) => { const all = []; I.mapLinks(md, (u) => { all.push(u) }); return all }
check('mapLinks sees the links, and what it writes can be read again', gen.array(bit, { maxLength: 8 }), target, (bits, to) => {
  const md = htmlToMarkdown(bits.map(b => b.html).join('')), urls = bits.filter(b => b.url)
  assert.deepEqual(seenIn(md), urls.map(b => b.url), 'found')
  assert.deepEqual(I.imagesIn(md), urls.filter(b => b.image).map(b => b.url), 'images')
  assert.deepEqual(seenIn(I.mapLinks(md, () => to)), urls.map(() => to), 'written')
})
const block = gen.oneOf(gen.int(1, 6).map(n => ['#'.repeat(n) + ' t', n < 6 ? '#'.repeat(n + 1) + ' t' : null]), gen.constantFrom('text', '#no', '- a', '> q', '\\# x').map(t => [t, null]),
  gen.constantFrom('```\n# code\n```', '````\n```\n# code\n````', '- ```js\n  # code\n  ```', '> ```\n> # code\n> ```').map(t => [t, null]))
check('demote moves headings and leaves code', gen.array(block, { maxLength: 8 }), b => assert.equal(I.demote(b.map(x => x[0]).join('\n\n')), b.map(x => x[1] ?? x[0]).join('\n\n')))
const shared = gen.array(gen.constantFrom('Menu', '[Home](/)', '```\ncode\n\nmore\n```', '# Site', '---'), { maxLength: 4 })
check('stripper drops the shared header and footer only', shared, shared, gen.array(gen.array(gen.constantFrom('p', 'q', '```\na\n\nb\n```', '## H'), { minLength: 1, maxLength: 4 }), { minLength: 3, maxLength: 6 }), (head, foot, bodies) => {
  const own = bodies.map((b, i) => [`first ${i}`, ...b, `last ${i}`]), s = I.stripper()
  const pages = own.map(b => [...head, ...b, ...foot].join('\n\n') + '\n')
  for (const p of pages) s.count(p)
  assert.deepEqual(pages.map(p => s.strip(p)), own.map(b => b.join('\n\n') + '\n'))
})

// ---- maps, one document, llms.txt
const seg = gen.constantFrom('a', 'b', 'docs', 'index.html', 'c.html', 'd%20e', '%E0%A4%A', 'v1.2', 'contents', 'A', '日本', 'x_y')
const address = gen.tuple(gen.array(seg, { maxLength: 4 }), gen.constantFrom('', '', '?q=1', '?q=(2)')).map(([p, q]) => new URL(`https://e.com/${p.join('/')}${q}`).href)
const entry = gen.record({ url: address, title: gen.option(gen.tuple(words(), gen.constantFrom('', ' | Site', ' - Site')).map(x => x.join('')), { nil: undefined }), description: gen.option(words(), { nil: undefined }) })
const entries = gen.uniqueArray(entry, { maxLength: 12, by: e => e.url })
check('a map has every page once', entries, (all) => {
  const md = I.renderSiteMap(I.tidy(all), 'https://e.com/'), urls = seenIn(md)
  assert.deepEqual(urls.filter(u => u[0] !== '#').sort(), all.map(e => e.url).sort())
  const inside = urls.filter(u => u[0] === '#')
  assert.equal(new Set(inside).size, inside.length, 'anchors')
  if (inside.length) assert.equal([...md.matchAll(/^- \[.*\]\(#.*\) \((\d+)\)$/gm)].reduce((n, m) => n + +m[1], 0), all.length, 'counts')
})
check('one document: links lead to pages that are there', gen.uniqueArray(address, { minLength: 1, maxLength: 6 }), gen.array(gen.int(0, 5), { maxLength: 8 }), (urls, to) => {
  const pages = urls.map(url => ({ url, title: '' })), doc = I.singleDocument(pages, urls[0], () => undefined, u => u)
  const links = to.map(i => urls[i] ?? 'https://o.com/'), body = '# T\n\n' + links.map(u => `[x](${I.destination(u)})`).join('\n\n') + '\n\n## S\n'
  const text = doc.head + pages.map((_, i) => doc.page(i, body)).join('')
  const ids = new Set([...text.matchAll(/<a id="([^"]+)">/g)].map(m => '#' + m[1])), inner = seenIn(text).filter(u => /^#page/.test(u))
  assert.equal(ids.size, urls.length)
  for (const u of inner) assert.ok(ids.has(u), u)
  assert.equal(inner.length, urls.length * (1 + to.filter(i => urls[i]).length))
})
const raw = gen.array(gen.constantFrom('a', ' ', '\n', '\n\n', '- x', '[', ']', '&amp;', '# h', '"', '\t'), { maxLength: 6 }).map(x => x.join(''))
check('llms.txt has one line for each page', gen.array(gen.tuple(raw, raw, raw), { minLength: 1, maxLength: 5 }), (all) => {
  const pages = all.map(([t, d, b], i) => { const c = convert(`<title>${t}</title><meta name=description content='${d}'><p>${b}`); return { url: `p${i} (x.md`, markdown: c.markdown, title: c.title, description: c.description } })
  const { llmsTxt, llmsFullTxt } = generateLlmsTxt(pages, { title: 'S' })
  assert.equal(llmsTxt.split('## Pages\n\n')[1].trimEnd().split('\n').length, pages.length, llmsTxt)
  assert.deepEqual(seenIn(llmsTxt), pages.map((_, i) => `p${i}%20(x.md`))
  for (const p of pages) assert.ok(llmsFullTxt.includes(`<!-- ${p.url} -->`) && llmsFullTxt.includes(p.markdown))
})
const file = gen.array(gen.constantFrom('a', 'b', 'c d', '%', '#1', 'q?', '日本', '100%25'), { minLength: 1, maxLength: 4 }).map(x => x.join('/') + '.md')
check('relative leads from one file to the other', file, file, (from, to) => {
  const path = f => '/' + f.split('/').map(encodeURIComponent).join('/')
  assert.equal(new URL(I.relative(from, to), 'https://e.com' + path(from)).pathname, path(to))
})

// ---- numbers
const prose = gen.array(gen.constantFrom('word', 'longerword', 'a.', 'b!', '日本語', '12345', '\n\n', '\n', '# H\n\n', '- x', '😀'), { maxLength: 60 }).map(x => x.join(' ').replace(/\s*\n\s*/g, '\n\n'))
check('chunks keep to the limit', prose, gen.int(8, 60), (md, maxTokens) => {
  for (const c of splitMarkdown(md, { maxTokens })) { assert.equal(c.tokens, estimateTokens(c.text)); assert.ok(estimateTokens(c.text.trimEnd()) <= maxTokens, `${c.tokens} of ${maxTokens}: ${JSON.stringify(c.text)}`) }
})
const n = gen.int(0, 5000)
check('progress is always readable', gen.constantFrom('sitemaps', 'common-crawl', 'pages', 'images', 'writing'), n, n, n, n, gen.int(0, 10_000_000), (phase, done, more, known, failed, time) => {
  assert.doesNotMatch(I.describe({ phase, done, total: done + more, known, failed, url: '' }, time, 0, 0), /NaN|undefined|Infinity|-\d/)
})
