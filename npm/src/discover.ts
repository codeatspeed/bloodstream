// Where the pages of a site are: robots.txt, sitemaps, links, and the index of Common Crawl.
import { type Failures, type Get, readBody, reasonOf } from './web.js'

const AGENT = 'bloodstream', MAX_SITEMAP = 52_428_800, MAX_SITEMAPS = 500

export interface Rules { allows(url: URL): boolean; delay: number; sitemaps: string[] }

/**
 * Whether a path begins like this, where `*` is anything and a `$` at the end is the end. Not a regular expression,
 * because one with many stars could keep a crawl busy for hours.
 */
function pattern(path: string): (text: string) => boolean {
  const whole = path.endsWith('$'), [first, ...rest] = (whole ? path.slice(0, -1) : path).split('*'), last = whole ? rest.pop() : undefined
  return (text) => {
    if (!text.startsWith(first)) return false
    let at = first.length
    // The first place where a part fits leaves the most for those after it.
    for (const part of rest) {
      const found = text.indexOf(part, at)
      if (found < 0) return false
      at = found + part.length
    }
    return !whole || (last === undefined ? at === text.length : text.length - last.length >= at && text.endsWith(last))
  }
}

/** robots.txt as RFC 9309 has it: the longest matching rule wins, and `Allow` wins a tie. */
export function parseRobots(text: string, agent = AGENT): Rules {
  const groups: { agents: string[]; rules: { allow: boolean; path: string }[]; delay: number }[] = [], sitemaps: string[] = []
  let inAgents = false
  for (const line of text.split(/\r\n?|\n/)) {
    const [raw] = line.slice(0, 4096).split('#', 1), colon = raw.indexOf(':')
    const name = colon < 0 ? '' : raw.slice(0, colon).trim().toLowerCase(), value = raw.slice(colon + 1).trim(), group = groups[groups.length - 1]
    if (name === 'sitemap') sitemaps.push(value)
    else if (name === 'user-agent') {
      if (inAgents) group.agents.push(value.toLowerCase())
      else groups.push({ agents: [value.toLowerCase()], rules: [], delay: 0 })
      inAgents = true
    } else if (/^[a-z-]+$/.test(name) && group) {
      inAgents = false
      if ((name === 'allow' || name === 'disallow') && value) group.rules.push({ allow: name === 'allow', path: value })
      else if (name === 'crawl-delay') group.delay = Number(value) || 0
    }
  }
  const named = groups.filter(g => g.agents.includes(agent)), mine = named.length ? named : groups.filter(g => g.agents.includes('*'))
  const rules = mine.flatMap(g => g.rules).map(({ allow, path }) => ({ allow, length: path.length, matches: pattern(path) }))
  return {
    sitemaps,
    delay: Math.max(0, ...mine.map(g => g.delay)),
    allows(url) {
      const path = url.pathname + url.search
      let best = { allow: true, length: -1 }
      for (const rule of rules) if (rule.matches(path) && (rule.length > best.length || (rule.length === best.length && rule.allow))) best = rule
      return best.allow
    },
  }
}

const entities = (s: string) => s.replace(/&(amp|lt|gt|quot|apos|#\d+|#x[\da-f]+);/gi, (all, name: string) => {
  if (name[0] === '#') {
    const code = name[1].toLowerCase() === 'x' ? parseInt(name.slice(2), 16) : Number(name.slice(1))
    return code <= 0x10ffff ? String.fromCodePoint(code) : all
  }
  return ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" } as Record<string, string>)[name.toLowerCase()]
})

function attribute(tag: string, name: string): string | undefined {
  const m = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(tag)
  return m ? entities(m[1] ?? m[2] ?? m[3]).trim() : undefined
}

const BETWEEN = /[\s/]*/y, NAME = /[^\s/>][^\s/>=]*/y, VALUE = /\s*=\s*(?:(["'])|([^\s>]*))/y

/** The attributes of a tag, if they are wanted, from after its name, and where it ends. Nothing if it does not. */
function readTag(html: string, at: number, wanted: boolean): { end: number; attributes: Map<string, string> } | undefined {
  const attributes = new Map<string, string>()
  const next = (what: RegExp) => {
    what.lastIndex = at
    const found = what.exec(html)
    if (found) at = what.lastIndex
    return found
  }
  for (;;) {
    next(BETWEEN)
    if (html[at] === '>') return { end: at + 1, attributes }
    const name = next(NAME)?.[0].toLowerCase()
    if (!name) return
    const [, quote, plain = ''] = next(VALUE) ?? []
    let value = plain
    if (quote) {
      const close = html.indexOf(quote, at)
      if (close < 0) return
      value = html.slice(at, close)
      at = close + 1
    }
    if (wanted && !attributes.has(name)) attributes.set(name, entities(value).trim())
  }
}

/** Addresses of the links in a page. Goes through it once, also when the page is made to be slow to read. */
export function linksIn(html: string, page: URL): string[] {
  const hrefs: string[] = [], start = /<(?:!--|([a-z][^\s/>]*))/gi
  let base: string | undefined
  for (let m; (m = start.exec(html));) {
    const name = m[1]?.toLowerCase()
    let from = start.lastIndex, end
    // An attribute of any tag may have something in it that looks like a link.
    if (name) {
      const link = name === 'a' || name === 'base', tag = readTag(html, from, link)
      if (!tag) break
      from = start.lastIndex = tag.end
      if (!link && !/^(script|style|template|textarea|title)$/.test(name)) continue
      const href = tag.attributes.get('href')
      if (name === 'base') base ??= href || undefined
      else if (link && href && !/\bnofollow\b/i.test(tag.attributes.get('rel') ?? '')) hrefs.push(href)
      if (link) continue
    }
    // `<!-->` and `<!--->` are whole comments.
    if (!name) end = /^-?>/.test(html.slice(from, from + 2)) ? from : html.indexOf('-->', from)
    else {
      const close = new RegExp(`</${name}`, 'gi')
      close.lastIndex = from
      end = close.exec(html)?.index ?? -1
    }
    // What is not closed goes on to the end of the page.
    if (end < 0) break
    start.lastIndex = end
  }
  return hrefs.flatMap((href) => {
    try { return [new URL(href, base ? new URL(base, page) : page).href] } catch { return [] }
  })
}

/** The pages that sitemaps list, in order. `read` is how many sitemaps there were. */
export async function fromSitemaps(maps: string[], origin: string, get: Get, timeout?: number, signal?: AbortSignal, onRead?: (read: number, url: string) => void): Promise<{ pages: string[]; errors: Failures; read: number }> {
  const queue = [...maps], seen = new Set<string>(), pages: string[] = [], errors: Failures = []
  let read = 0
  for (let next = 0; next < queue.length; next++) {
    let url = queue[next]
    try {
      url = new URL(url, origin).href
      if (seen.has(url)) continue
      if (seen.size === MAX_SITEMAPS) {
        errors.push({ url, reason: `only the first ${MAX_SITEMAPS} sitemaps are read` })
        break
      }
      seen.add(url)
      onRead?.(read, url)
      const response = await get(url, 'application/xml,text/xml,text/plain')
      if (!response.ok) { await response.body?.cancel(); throw new Error(`HTTP ${response.status}`) }
      let bytes = await readBody(response, MAX_SITEMAP)
      if (bytes[0] === 0x1f && bytes[1] === 0x8b) bytes = await unzip(bytes)
      const { maps: more, pages: listed } = parseSitemap(new TextDecoder().decode(bytes), url)
      read++
      for (const address of more) queue.push(address)
      for (const address of listed) pages.push(address)
    } catch (error) {
      signal?.throwIfAborted()
      errors.push({ url, reason: reasonOf(error, timeout) })
    }
  }
  return { pages, errors, read }
}

const unzip = (bytes: Uint8Array) => readBody(new Response(new Blob([bytes as BlobPart]).stream().pipeThrough(new DecompressionStream('gzip'))), MAX_SITEMAP)

/** The text of an XML element. */
const content = (xml: string) => entities(xml.trim().replace(/^<!\[CDATA\[|\]\]>$/g, '').trim())

/** A sitemap, an index of sitemaps, an RSS or Atom feed, or a text file with one address on each line. */
function parseSitemap(text: string, address: string): { maps: string[]; pages: string[] } {
  const index = /<(?:\w+:)?sitemapindex[\s>]/i.test(text)
  if (index || /<(?:\w+:)?urlset[\s>]/i.test(text)) {
    // Not <image:loc>, which is a picture on a page.
    const found = [...text.matchAll(/<(?!image:)(?:\w{1,20}:)?loc>((?:[^<]|<!\[CDATA\[){0,4096})<\/(?:\w{1,20}:)?loc>/gi)].map(m => content(m[1]))
    return index ? { maps: found, pages: [] } : { maps: [], pages: found }
  }
  const pages: string[] = []
  const add = (link?: string) => { try { if (link) pages.push(new URL(link, address).href) } catch { /* not an address */ } }
  if (/<(rss|rdf:RDF|feed)[\s>]/i.test(text.slice(0, 2000))) {
    for (const rest of text.split(/<(?:item|entry)[\s>]/i).slice(1)) {
      const [item] = rest.split(/<\/(?:item|entry)>/i, 1), links = [...item.matchAll(/<link\s[^<>]*>/gi)].map(([tag]) => tag)
      const atom = links.find(tag => /^(alternate)?$/.test(attribute(tag, 'rel') ?? ''))
      add(content(/<link>((?:[^<]|<!\[CDATA\[){0,4096})<\/link>/i.exec(item)?.[1] ?? '') || (atom && attribute(atom, 'href')))
    }
    return { maps: [], pages }
  }
  const lines = text.replace(/^\ufeff/, '').split(/\r\n?|\n/).map(line => line.trim()).filter(Boolean)
  if (!lines.length || !lines.every(line => /^https?:\/\/\S+$/i.test(line))) throw new Error('not a sitemap')
  return { maps: [], pages: lines }
}

export const COMMON_CRAWL = 'https://data.commoncrawl.org/'
const COLLECTIONS = 'https://index.commoncrawl.org/collinfo.json', MAX_BLOCKS = 40, STEP = 65_536
/** Added to links by the pages that have them. They do not change the page. */
const REFERRER = /^(ref|source|via)$/

/**
 * Pages of a site in the newest crawl of commoncrawl.org, a public archive of the web. Its index is one sorted text
 * in files of many gigabytes, and this reads only the parts that it needs. There is also a server that answers
 * queries, but it is often too busy.
 */
export async function fromCommonCrawl(host: string, subdomains: boolean, get: Get): Promise<string[]> {
  if (!host.includes('.') || /^[\d.]+$|[:[]/.test(host)) throw new Error('it only has public sites')
  const latin = (bytes: Uint8Array) => new TextDecoder('latin1').decode(bytes)
  const newest = await get(COLLECTIONS, 'application/json')
  if (!newest.ok) { await newest.body?.cancel(); throw new Error(`HTTP ${newest.status}`) }
  const id = (JSON.parse(latin(await readBody(newest))) as { id?: string }[])[0]?.id
  if (!id || !/^[\w-]+$/.test(id)) throw new Error('its list of crawls is not as expected')

  const read = async (file: string, from: number, to: number): Promise<{ bytes: Uint8Array; size: number }> => {
    const response = await get(`${COMMON_CRAWL}cc-index/collections/${id}/indexes/${file}`, '*/*', { range: `bytes=${from}-${to - 1}` })
    if (response.status !== 206) {
      // A whole file would be far too much.
      await response.body?.cancel()
      throw new Error(`HTTP ${response.status}`)
    }
    return { bytes: await readBody(response), size: Number(response.headers.get('content-range')?.split('/')[1]) }
  }

  // Sorted by the name of the host from its end: `com,example)/path`, then `com,example,docs)/path`.
  const key = host.toLowerCase().replace(/^www\./, '').split('.').reverse().join(','), first = `${key})`, end = key + (subdomains ? '-' : '*')
  // cluster.idx has the first line of every block. Halve it until the one with `first` is in sight.
  const { size } = await read('cluster.idx', 0, 1)
  if (!(size > 0)) throw new Error('its index is not as expected')
  let low = 0
  for (let high = size; high - low > STEP;) {
    const middle = Math.floor((low + high) / 2), part = latin((await read('cluster.idx', middle, Math.min(size, middle + 4096))).bytes)
    if (part.slice(part.indexOf('\n') + 1) < first) low = middle
    else high = middle
  }
  let blocks: string[] = [], rest = ''
  for (let at = low, done = false; at < size && !done && blocks.length <= MAX_BLOCKS; at += 4 * STEP) {
    const lines = (rest + latin((await read('cluster.idx', at, Math.min(size, at + 4 * STEP))).bytes)).split('\n')
    rest = lines.pop()!
    // It begins in the middle of a line.
    if (at === low && low) lines.shift()
    for (const line of lines) {
      if (line >= end) { done = true; break }
      // The last block that begins before `first` can have it too.
      if (line < first) blocks = []
      blocks.push(line)
    }
  }

  const found = new Set<string>()
  for (const block of blocks.slice(0, MAX_BLOCKS)) {
    const [, file = '', from, length] = block.split('\t')
    if (!/^cdx-\d+\.gz$/.test(file)) throw new Error('its index is not as expected')
    const { bytes } = await read(file, Number(from), Number(from) + Number(length))
    for (const line of latin(await unzip(bytes)).split('\n')) {
      if (line < first || line >= end) continue
      try {
        const { url, status, 'mime-detected': type } = JSON.parse(line.slice(line.indexOf('{')))
        if (status !== '200' || !/html/.test(type)) continue
        const page = new URL(url)
        for (const name of [...page.searchParams.keys()]) if (REFERRER.test(name)) page.searchParams.delete(name)
        found.add(page.href)
      } catch { /* not a line of the index */ }
    }
  }
  return [...found]
}
