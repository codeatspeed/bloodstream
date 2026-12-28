// `bloodstream/crawl`: every page of a site as Markdown. Uses `fetch`; Playwright only when asked to.
import { type BloodstreamOptions, convert, generateLlmsTxt } from 'bloodstream'
import { type MapEntry, renderSiteMap, tidy } from './sitemap.js'

export type { MapEntry } from './sitemap.js'

export interface CrawlOptions extends Omit<BloodstreamOptions, 'origin' | 'exclude' | 'include'> {
  /** Default: 50. */
  maxPages?: number
  /** Pages to load at the same time. Default: 8, or 1 where robots.txt asks for a delay. */
  concurrency?: number
  /** Only pages whose path matches one of these: `/docs/**`. `*` stays within a segment, `**` does not. */
  include?: string[]
  /** No pages whose path matches one of these. */
  exclude?: string[]
  /** Selectors to drop from every page. */
  drop?: string | string[]
  /** Selectors to keep in every page. */
  keep?: string | string[]
  /** Load pages in a browser, for sites that build themselves with scripts. Needs `playwright`. */
  playwright?: boolean
  /** Milliseconds for one page. Default: 30,000. */
  timeout?: number
  onPage?(page: CrawledPage): void
  onError?(url: string, reason: string): void
  signal?: AbortSignal
}

export interface CrawledPage {
  /** Address, after redirects. */
  url: string
  /** Path for the Markdown file, such as `docs/start.md`. Never leaves the output directory. */
  path: string
  markdown: string
  frontmatter: string
  title: string
  description: string
}

export interface CrawlResult {
  pages: CrawledPage[]
  errors: { url: string; reason: string }[]
  llmsTxt: string
  llmsFullTxt: string
}

export interface SiteMapOptions extends Pick<CrawlOptions, 'concurrency' | 'include' | 'exclude' | 'playwright' | 'timeout' | 'onError' | 'signal'> {
  /** Default: all that the sitemap lists, or 50 when following links. */
  maxPages?: number
  /** Load every page for its title and description. Without it, names are made from the addresses. */
  titles?: boolean
}

export interface SiteMapResult {
  /** All links in one document, grouped by folder, with a table of contents. */
  markdown: string
  pages: MapEntry[]
  /** Sitemaps and pages that could not be read. A page from a sitemap is listed all the same. */
  errors: { url: string; reason: string }[]
  /** `false` where no sitemap lists the pages, and they were found by following links. */
  sitemap: boolean
}

const AGENT = 'bloodstream', USER_AGENT = 'bloodstream-crawl (+https://github.com/codeatspeed/bloodstream)'
const MAX_PAGE = 20_000_000, MAX_SITEMAP = 52_428_800, MAX_SITEMAPS = 500
/** Files that are certainly not pages. */
const NOT_A_PAGE = /\.(?:avif|bmp|css|csv|docx?|dmg|epub|exe|gif|gz|ico|jpe?g|js|json|mjs|mov|mp[34]|og[gv]|pdf|png|pptx?|rss|svg|tar|tgz|ttf|txt|wasm|wav|web[mp]|woff2?|xlsx?|xml|zip)$/i

/** `*` matches within a path segment, `**` anything, `?` one character. */
function glob(pattern: string): RegExp {
  const source = pattern.replace(/\*\*|[*?]|[\\^$.|+()[\]{}]/g, m => m === '**' ? '.*' : m === '*' ? '[^/]*' : m === '?' ? '[^/]' : '\\' + m)
  return new RegExp(`^${source.startsWith('/') || source.startsWith('.*') ? '' : '.*'}${source}$`)
}

interface Rules { allows(url: URL): boolean; delay: number; sitemaps: string[] }

/** robots.txt as RFC 9309 has it: the longest matching rule wins, and `Allow` wins a tie. */
export function parseRobots(text: string, agent = AGENT): Rules {
  const groups: { agents: string[]; rules: { allow: boolean; path: string }[]; delay: number }[] = [], sitemaps: string[] = []
  let inAgents = false
  for (const raw of text.split(/\r\n?|\n/)) {
    const [, key = '', value = ''] = /^\s*([a-z-]+)\s*:\s*(.*?)\s*(?:#.*)?$/i.exec(raw) ?? []
    const name = key.toLowerCase(), group = groups[groups.length - 1]
    if (name === 'sitemap') sitemaps.push(value)
    else if (name === 'user-agent') {
      if (inAgents) group.agents.push(value.toLowerCase())
      else groups.push({ agents: [value.toLowerCase()], rules: [], delay: 0 })
      inAgents = true
    } else if (name && group) {
      inAgents = false
      if ((name === 'allow' || name === 'disallow') && value) group.rules.push({ allow: name === 'allow', path: value })
      else if (name === 'crawl-delay') group.delay = Number(value) || 0
    }
  }
  const named = groups.filter(g => g.agents.includes(agent)), mine = named.length ? named : groups.filter(g => g.agents.includes('*'))
  const rules = mine.flatMap(g => g.rules).map(({ allow, path }) => {
    const source = path.replace(/[\\^.|+?()[\]{}]|\$(?!$)|\*/g, m => m === '*' ? '.*' : '\\' + m)
    return { allow, length: path.length, match: new RegExp('^' + source) }
  })
  return {
    sitemaps,
    delay: Math.max(0, ...mine.map(g => g.delay)),
    allows(url) {
      const path = url.pathname + url.search
      let best = { allow: true, length: -1 }
      for (const rule of rules) if (rule.match.test(path) && (rule.length > best.length || (rule.length === best.length && rule.allow))) best = rule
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

/** Addresses of the links in a page. */
function linksIn(html: string, page: URL): string[] {
  const attribute = (tag: string, name: string) => {
    const m = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(tag)
    return m && entities(m[1] ?? m[2] ?? m[3]).trim()
  }
  const visible = html.replace(/<!--[\s\S]*?-->|<(script|style|template)\b[\s\S]*?<\/\1\s*>/gi, '')
  const base = attribute(/<base\s[^>]*>/i.exec(visible)?.[0] ?? '', 'href'), found: string[] = []
  for (const [tag] of visible.matchAll(/<a\s[^>]*>/gi)) {
    const href = attribute(tag, 'href')
    if (!href || /\brel\s*=\s*["']?[^"'>]*\bnofollow\b/i.test(tag)) continue
    try { found.push(new URL(href, base ? new URL(base, page) : page).href) } catch { /* not an address */ }
  }
  return found
}

/** One address for every way to write the same page. */
function normal(address: string): URL {
  const url = new URL(address)
  url.hash = ''
  for (const key of [...url.searchParams.keys()]) if (/^(utm_|mtm_)|^(fbclid|gclid|msclkid|mc_cid|mc_eid|ref_src)$/.test(key)) url.searchParams.delete(key)
  return url
}

/** Where the Markdown of a page goes. The address is not to be trusted, so every part is made harmless. */
function filePath(url: URL, taken: Set<string>): string {
  const clean = (part: string) => {
    try { part = decodeURIComponent(part) } catch { /* stays as it is */ }
    part = part.replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, '_').replace(/[. ]+$/, '_').slice(0, 100)
    return /^(con|prn|aux|nul|com\d|lpt\d)$/i.test(part) ? `_${part}` : part
  }
  const parts = url.pathname.split('/').slice(1), last = parts.pop()!
  const name = clean(last.replace(/\.(html?|php|aspx?)$/i, '')) || 'index'
  const stem = [...parts.filter(Boolean).map(clean), name + (url.search ? clean(url.search.replace('?', '@')) : '')].join('/')
  // Some file systems do not tell upper from lower case.
  let path = `${stem}.md`
  for (let n = 2; taken.has(path.toLowerCase()); n++) path = `${stem}-${n}.md`
  taken.add(path.toLowerCase())
  return path
}

async function readBody(response: Response, limit = MAX_PAGE): Promise<Uint8Array> {
  const parts: Uint8Array[] = [], reader = response.body?.getReader()
  let size = 0
  while (reader) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.length
    if (size > limit) {
      await reader.cancel()
      throw new Error(`larger than ${Math.floor(limit / 1e6)} MB`)
    }
    parts.push(value)
  }
  const all = new Uint8Array(size)
  let at = 0
  for (const part of parts) { all.set(part, at); at += part.length }
  return all
}

function decode(bytes: Uint8Array, contentType: string): string {
  const head = new TextDecoder('latin1').decode(bytes.subarray(0, 1024))
  const charset = /charset\s*=\s*["']?([^\s;"'>]+)/i.exec(contentType)?.[1] ?? /<meta[^>]+charset\s*=\s*["']?([^\s;"'/>]+)/i.exec(head)?.[1] ?? 'utf-8'
  try { return new TextDecoder(charset).decode(bytes) } catch { return new TextDecoder().decode(bytes) }
}

const sleep = (ms: number, signal?: AbortSignal) => new Promise<void>((done, fail) => {
  const timer = setTimeout(done, ms)
  signal?.addEventListener('abort', () => { clearTimeout(timer); fail(signal.reason) }, { once: true })
})

interface Loaded { url: string; html: string }
interface Loader { load(url: string): Promise<Loaded>; close(): Promise<void> }

function withFetch(get: (url: string) => Promise<Response>, allowed: (url: string) => boolean): Loader {
  return {
    async load(url) {
      const response = await get(url), type = response.headers.get('content-type') ?? ''
      const refuse = async (reason: string) => { await response.body?.cancel(); throw new Error(reason) }
      if (!response.ok) await refuse(`HTTP ${response.status}`)
      if (!allowed(response.url || url)) await refuse(`redirects to ${response.url}`)
      if (!/html/i.test(type)) await refuse(`is ${type || 'of no type'}, not HTML`)
      return { url: response.url || url, html: decode(await readBody(response), type) }
    },
    async close() {},
  }
}

export const PLAYWRIGHT_HINT = 'playwright is not installed. Install it with: npm install playwright && npx playwright install chromium'

interface Browser {
  newContext(options: object): Promise<{
    newPage(): Promise<{
      goto(url: string, options: object): Promise<{ ok(): boolean; status(): number } | null>
      waitForLoadState(state: string, options: object): Promise<void>
      content(): Promise<string>; url(): string; close(): Promise<void>
    }>
  }>
  close(): Promise<void>
}

async function withPlaywright(timeout: number, allowed: (url: string) => boolean): Promise<Loader> {
  let library: { chromium: { launch(): Promise<Browser> } }
  try {
    // From the project it is used in, not from where this package happens to be installed.
    const [{ createRequire }, { pathToFileURL }] = await Promise.all([import('node:module'), import('node:url')])
    const found = createRequire(`${process.cwd()}/package.json`).resolve('playwright')
    const module = await import(/* @vite-ignore */ /* webpackIgnore: true */ pathToFileURL(found).href)
    library = module.chromium ? module : module.default
  } catch {
    throw new Error(PLAYWRIGHT_HINT)
  }
  const browser = await library.chromium.launch(), context = await browser.newContext({})
  return {
    async load(url) {
      const page = await context.newPage()
      try {
        const response = await page.goto(url, { waitUntil: 'load', timeout })
        if (response && !response.ok()) throw new Error(`HTTP ${response.status()}`)
        // Many pages never go quiet; what is there after a while has to do.
        await page.waitForLoadState('networkidle', { timeout: Math.min(timeout, 5000) }).catch(() => {})
        if (!allowed(page.url())) throw new Error(`redirects to ${page.url()}`)
        return { url: page.url(), html: await page.content() }
      } finally {
        await page.close()
      }
    },
    close: () => browser.close(),
  }
}

type Get = (url: string, accept?: string) => Promise<Response>
type Failures = CrawlResult['errors']

const reasonOf = (error: unknown, timeout: number) => error instanceof Error
  ? (error.name === 'TimeoutError' ? `no answer within ${timeout / 1000} s` : error.cause instanceof Error ? error.cause.message : error.message)
  : String(error)

interface Site {
  /** The address that was given, after redirects. */
  home: URL
  /** Whether `home` is a sitemap and not a page. */
  isSitemap: boolean
  /** Every address in the sitemaps, unfiltered. */
  listed: string[]
  /** Sitemaps that could not be read. */
  errors: Failures
  robots: Rules
  get: Get
  /** Do `include` and `exclude` let it through? */
  matches(url: URL): boolean
}

/** Find out what a site has: robots.txt and sitemaps. */
async function openSite(start: string, options: CrawlOptions): Promise<Site> {
  const { maxPages, timeout = 30_000, signal } = options
  if (maxPages !== undefined && (!Number.isInteger(maxPages) || maxPages < 1)) throw new TypeError('maxPages must be a positive whole number')
  if (options.concurrency !== undefined && (!Number.isInteger(options.concurrency) || options.concurrency < 1)) throw new TypeError('concurrency must be a positive whole number')
  const first = normal(start)
  if (!/^https?:$/.test(first.protocol)) throw new TypeError('the address must start with http:// or https://')

  const get: Get = async (url, accept = 'text/html,application/xhtml+xml') => {
    for (let attempt = 0; ; attempt++) {
      const limit = AbortSignal.timeout(timeout)
      const response = await fetch(url, { headers: { accept, 'user-agent': USER_AGENT }, signal: signal ? AbortSignal.any([signal, limit]) : limit })
      if ((response.status !== 429 && response.status !== 503) || attempt === 2) return response
      await response.body?.cancel()
      await sleep(Math.min(Number(response.headers.get('retry-after')) || 2 ** attempt, 30) * 1000, signal)
    }
  }

  // The start may redirect to another host, such as from example.com to www.example.com.
  const landed = await get(first.href)
  await landed.body?.cancel()
  const home = landed.ok && landed.url ? normal(landed.url) : first, origin = home.origin
  // Was it a sitemap that was asked for?
  const named = /\.xml(\.gz)?$/i.test(first.pathname), type = landed.ok ? landed.headers.get('content-type') ?? '' : ''

  const answer = await get(`${origin}/robots.txt`, 'text/plain')
  // As the standard asks: no file means no rules, and a broken server means stay out.
  if (answer.status >= 500) throw new Error(`${origin}/robots.txt answers with HTTP ${answer.status}, so it is not clear what may be crawled`)
  const robots = parseRobots(answer.ok && !/html/i.test(answer.headers.get('content-type') ?? '') ? await answer.text() : '')

  const wanted = (options.include ?? []).map(glob), unwanted = (options.exclude ?? []).map(glob)
  const matches = (url: URL) => (!wanted.length || wanted.some(r => r.test(url.pathname))) && !unwanted.some(r => r.test(url.pathname))
  if (!robots.allows(home)) throw new Error(`robots.txt does not allow ${home.href}`)

  const site = { home, robots, get, matches }
  if (named || (/xml|gzip/i.test(type) && !/xhtml/i.test(type))) {
    const { pages, errors, read } = await fromSitemaps([home.href], origin, get, timeout, signal)
    if (read) return { ...site, isSitemap: true, listed: pages, errors }
    if (named) throw new Error(`cannot read ${home.href}: ${errors[0].reason}`)
  }
  const guess = `${origin}/sitemap.xml`
  const { pages, errors } = await fromSitemaps(robots.sitemaps.length ? robots.sitemaps : [guess], origin, get, timeout, signal)
  // Where robots.txt names no sitemap, it is no error that there is none.
  return { ...site, isSitemap: false, listed: pages, errors: robots.sitemaps.length ? errors : errors.filter(e => e.url !== guess) }
}

const inScope = ({ home, robots }: Site, url: URL) => url.origin === home.origin && !NOT_A_PAGE.test(url.pathname) && robots.allows(url)

interface Found extends Omit<CrawledPage, 'path'> { /** The address before redirects. */ from: string }

/** Load `addresses`, and with `follow` also what they link to. */
async function loadPages(site: Site, addresses: string[], follow: boolean, options: CrawlOptions): Promise<{ found: Found[]; errors: Failures }> {
  const { maxPages = 50, timeout = 30_000, signal, minimal, links, drop, keep } = options
  const { robots, get, matches, home: { origin } } = site
  const queue: URL[] = [], seen = new Set<string>()
  const add = (address: string) => {
    let url: URL
    try { url = normal(address) } catch { return }
    if (seen.has(url.href) || !inScope(site, url)) return
    seen.add(url.href)
    queue.push(url)
  }
  for (const address of addresses) add(address)

  const loader = options.playwright
    ? await withPlaywright(timeout, url => new URL(url).origin === origin)
    : withFetch(get, url => new URL(url).origin === origin)
  const found = new Map<number, Found>(), done = new Set<string>(), failed = new Map<number, Failures[number]>()
  let next = 0, turn = Promise.resolve()
  const waiting: (() => void)[] = []
  let busy = 0
  const work = async (): Promise<void> => {
    for (;;) {
      signal?.throwIfAborted()
      if (found.size >= maxPages || next >= maxPages * 20) return
      // Enough pages are on their way; wait to see whether they all arrive.
      if (next >= queue.length || found.size + busy >= maxPages) {
        if (busy === 0) return
        await new Promise<void>(resume => waiting.push(resume))
        continue
      }
      const index = next++, url = queue[index], save = matches(url)
      // A page that is not wanted itself can still lead to some that are.
      if (!save && !follow) continue
      busy++
      try {
        if (robots.delay) {
          const mine = turn
          turn = mine.then(() => sleep(Math.min(robots.delay, 60) * 1000, signal))
          await mine
        }
        const page = await loader.load(url.href), at = normal(page.url)
        // Two addresses can redirect to the same page.
        if (done.has(at.href)) continue
        done.add(at.href)
        seen.add(at.href)
        if (!robots.allows(at)) throw new Error(`redirects to ${at.href}, which robots.txt does not allow`)
        if (follow) for (const link of linksIn(page.html, at)) add(link)
        if (!save) continue
        const { markdown, frontmatter, title, description, og } = convert(page.html, { minimal, links, exclude: drop, include: keep, origin: page.url })
        found.set(index, { from: url.href, url: at.href, markdown, frontmatter, title: title || og.title || '', description: description || og.description || '' })
      } catch (error) {
        signal?.throwIfAborted()
        const reason = reasonOf(error, timeout)
        failed.set(index, { url: url.href, reason })
        options.onError?.(url.href, reason)
      } finally {
        busy--
        for (const resume of waiting.splice(0)) resume()
      }
    }
  }
  try {
    await Promise.all(Array.from({ length: robots.delay ? 1 : options.concurrency ?? 8 }, work))
  } finally {
    await loader.close()
  }

  const inOrder = <T>(map: Map<number, T>) => [...map].sort(([a], [b]) => a - b).map(([, value]) => value)
  // In the order they were found, whichever answered first.
  return { found: inOrder(found).slice(0, maxPages), errors: inOrder(failed) }
}

/**
 * Convert the pages of a site. They come from its sitemap, or from its links where it has none.
 * @param start A page of the site, or the address of a sitemap.
 */
export async function crawlSite(start: string, options: CrawlOptions = {}): Promise<CrawlResult> {
  const site = await openSite(start, options), { home } = site
  const listed = site.listed.filter((address) => {
    try { const url = normal(address); return inScope(site, url) && site.matches(url) } catch { return false }
  })
  const { found, errors } = await loadPages(site, site.isSitemap ? listed : [home.href, ...listed], !site.isSitemap && !listed.length, options)
  const taken = new Set(['llms.txt', 'llms-full.txt'])
  const pages = found.map(({ from: _, ...page }) => ({ ...page, path: filePath(new URL(page.url), taken) }))
  for (const page of pages) options.onPage?.(page)
  return {
    pages,
    errors,
    ...generateLlmsTxt(pages.map(({ path, ...page }) => ({ ...page, url: path })), pages[0] && { title: pages[0].title || home.host, description: pages[0].description }),
  }
}

/**
 * One Markdown document with a link to every page of a site, grouped by folder.
 * @param start A page of the site, or the address of a sitemap.
 */
export async function siteMap(start: string, options: SiteMapOptions = {}): Promise<SiteMapResult> {
  const site = await openSite(start, options), { home, errors } = site
  for (const { url, reason } of errors) options.onError?.(url, reason)
  // The links are only written down, not loaded, so http or www does not make it another site.
  const host = (url: URL) => url.host.replace(/^www\./, '')
  const seen = new Set<string>(), listed: string[] = []
  for (const address of site.listed) {
    let url: URL
    try { url = normal(address) } catch { continue }
    if (seen.has(url.href) || !/^https?:$/.test(url.protocol) || host(url) !== host(home) || NOT_A_PAGE.test(url.pathname) || !site.matches(url)) continue
    seen.add(url.href)
    listed.push(url.href)
  }
  const result = (pages: MapEntry[], sitemap: boolean): SiteMapResult => ({ markdown: renderSiteMap(pages, home.href), pages, errors, sitemap })

  if (!listed.length && !site.isSitemap) {
    const loaded = await loadPages(site, [home.href], true, options)
    errors.push(...loaded.errors)
    return result(tidy(loaded.found), false)
  }
  const pages: MapEntry[] = listed.slice(0, options.maxPages).map(url => ({ url }))
  if (options.titles && pages.length) {
    const loaded = await loadPages(site, pages.map(page => page.url), false, { ...options, maxPages: pages.length })
    errors.push(...loaded.errors)
    const titles = new Map(loaded.found.map(page => [page.from, page]))
    return result(tidy(pages.map(({ url }) => ({ ...titles.get(url), url }))), true)
  }
  return result(pages, true)
}

/** The pages that sitemaps list, in order. `read` is how many sitemaps there were. */
async function fromSitemaps(maps: string[], origin: string, get: Get, timeout: number, signal?: AbortSignal): Promise<{ pages: string[]; errors: Failures; read: number }> {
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
      const response = await get(url, 'application/xml,text/xml')
      if (!response.ok) { await response.body?.cancel(); throw new Error(`HTTP ${response.status}`) }
      let bytes = await readBody(response, MAX_SITEMAP)
      if (bytes[0] === 0x1f && bytes[1] === 0x8b) {
        bytes = await readBody(new Response(new Blob([bytes as BlobPart]).stream().pipeThrough(new DecompressionStream('gzip'))), MAX_SITEMAP)
      }
      const xml = new TextDecoder().decode(bytes), index = /<(?:\w+:)?sitemapindex[\s>]/i.test(xml)
      if (!index && !/<(?:\w+:)?urlset[\s>]/i.test(xml)) throw new Error('not a sitemap')
      read++
      // Not <image:loc>, which is a picture on a page.
      for (const m of xml.matchAll(/<(?!image:)(?:\w+:)?loc>\s*(?:<!\[CDATA\[)?\s*([^<\]]*?)\s*(?:\]\]>)?\s*<\/(?:\w+:)?loc>/gi)) (index ? queue : pages).push(entities(m[1]))
    } catch (error) {
      signal?.throwIfAborted()
      errors.push({ url, reason: reasonOf(error, timeout) })
    }
  }
  return { pages, errors, read }
}
