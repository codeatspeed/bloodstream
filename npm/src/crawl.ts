// `bloodstream/crawl`: every page of a site as Markdown. Uses `fetch`; Playwright only when asked to.
import { type BloodstreamOptions, convert, estimateTokens, generateLlmsTxt } from 'bloodstream'
import { type MapEntry, renderSingle, renderSiteMap, tidy } from './sitemap.js'
import { imagesIn, mapLinks, normal, relative, stripRepeated } from './text.js'
import { client, type Get, type Loaded, MAX_PAGE, readBody, reasonOf, siteOf, sleep, type Validators, type WebOptions, withFetch, withPlaywright } from './web.js'

export type { MapEntry } from './sitemap.js'
export { fetchPage, PLAYWRIGHT_HINT } from './web.js'
export type { WebOptions } from './web.js'

/** What to load, for `crawlSite` and `siteMap`. */
export interface SiteOptions extends WebOptions {
  /** Pages to load at the same time. Default: 8, or 1 where there is a delay. */
  concurrency?: number
  /** Seconds between two pages. Default: what robots.txt asks for. A longer one there wins. */
  delay?: number
  /** Only pages whose path matches one of these: `/docs/**`. `*` stays within a segment, `**` does not. */
  include?: string[]
  /** No pages whose path matches one of these. */
  exclude?: string[]
  /** `false` does not look for a sitemap and follows links. */
  sitemap?: boolean
  /** When following links: how many clicks away from the start a page can be. */
  depth?: number
  /** After each page. `total` grows while links are being followed. */
  onProgress?(progress: { done: number; total: number; url: string }): void
  onError?(url: string, reason: string): void
}

export interface CrawlOptions extends SiteOptions, Pick<BloodstreamOptions, 'minimal' | 'links'> {
  /** Default: 50. */
  maxPages?: number
  /** Stop when the pages have this many tokens together. A page that would be too much is left out. */
  maxTokens?: number
  /** Selectors to drop from every page. */
  drop?: string | string[]
  /** Selectors to keep in every page. */
  keep?: string | string[]
  /** Drop the header and footer that most pages share. Needs at least 3 pages. */
  stripRepeated?: boolean
  /** Give every page a `local` version, whose links to other crawled pages lead to their files. */
  localLinks?: boolean
  /** Return `single`, all pages in one document. */
  single?: boolean
  /** Load the images of the pages too, and let `local` and `single` use them. Called with each one. */
  onImage?(path: string, bytes: Uint8Array): void | Promise<void>
  /** The `cache` of an earlier result with the same options. Pages that did not change are not loaded again. */
  cache?: CrawlCache
  onPage?(page: CrawledPage): void
}

export interface CrawledPage {
  /** Address, after redirects. */
  url: string
  /** Path for the Markdown file, such as `docs/start.md`. Never leaves the output directory. */
  path: string
  markdown: string
  /** `markdown` with links to the files of other pages and images, relative to `path`. Only with `localLinks` or `onImage`. */
  local?: string
  frontmatter: string
  title: string
  description: string
  /** Estimated. */
  tokens: number
  /** Compared to the `cache`, if there was one. */
  change?: 'new' | 'changed' | 'unchanged'
}

interface CachedPage extends Validators, Pick<CrawledPage, 'url' | 'markdown' | 'frontmatter' | 'title' | 'description'> {
  links?: string[]
}

/** What a later crawl can use. */
export interface CrawlCache {
  /** By address, before redirects. */
  pages: Map<string, CachedPage>
  /** Address and path of the images that were loaded. */
  images: Map<string, string>
}

type Failures = { url: string; reason: string }[]

export interface CrawlResult {
  pages: CrawledPage[]
  errors: Failures
  llmsTxt: string
  llmsFullTxt: string
  single?: string
  cache: CrawlCache
  /** Addresses of pages in the given `cache` that the site does not have any more. */
  gone: string[]
}

export interface SiteMapOptions extends SiteOptions {
  /** Default: all that the sitemap lists, or 50 when following links. */
  maxPages?: number
  /** Load every page for its title and description. Without it, names are made from the addresses. */
  titles?: boolean
  /** Only pages that have all of these words in their address, title or description. */
  search?: string
}

export interface SiteMapResult {
  /** All links in one document, grouped by folder, with a table of contents. */
  markdown: string
  pages: MapEntry[]
  /** Sitemaps and pages that could not be read. A page from a sitemap is listed all the same. */
  errors: Failures
  /** `false` where no sitemap lists the pages, and they were found by following links. */
  sitemap: boolean
}

const AGENT = 'bloodstream', MAX_SITEMAP = 52_428_800, MAX_SITEMAPS = 500
/** Files that are certainly not pages. */
const NOT_A_PAGE = /\.(?:avif|bmp|css|csv|docx?|dmg|epub|exe|gif|gz|ico|jpe?g|js|json|mjs|mov|mp[34]|og[gv]|pdf|png|pptx?|rss|svg|tar|tgz|ttf|txt|wasm|wav|web[mp]|woff2?|xlsx?|xml|zip)$/i
const IMAGE_TYPES: Record<string, string> = {
  'image/avif': 'avif', 'image/bmp': 'bmp', 'image/gif': 'gif', 'image/jpeg': 'jpg', 'image/png': 'png', 'image/svg+xml': 'svg',
  'image/webp': 'webp', 'image/x-icon': 'ico', 'image/vnd.microsoft.icon': 'ico',
}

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
  for (const line of text.split(/\r\n?|\n/)) {
    const raw = line.slice(0, 4096)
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

function attribute(tag: string, name: string): string | undefined {
  const m = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(tag)
  return m ? entities(m[1] ?? m[2] ?? m[3]).trim() : undefined
}

/** Addresses of the links in a page. Goes through it once, also when the page is made to be slow to read. */
function linksIn(html: string, page: URL): string[] {
  const hrefs: string[] = [], start = /<(?:!--|(script|style|template|a|base)(?=[\s>]))/gi
  let base: string | undefined
  for (let m; (m = start.exec(html));) {
    const name = m[1]?.toLowerCase(), from = start.lastIndex
    let end
    if (!name) end = html.indexOf('-->', from)
    else if (name === 'a' || name === 'base') end = html.indexOf('>', from)
    else {
      const close = new RegExp(`</${name}`, 'gi')
      close.lastIndex = from
      end = close.exec(html)?.index ?? -1
    }
    // What is not closed goes on to the end of the page.
    if (end < 0) break
    start.lastIndex = end
    if (name !== 'a' && name !== 'base') continue
    const tag = html.slice(m.index, end + 1), href = attribute(tag, 'href')
    if (!href) continue
    if (name === 'base') base ??= href
    else if (!/\bnofollow\b/i.test(attribute(tag, 'rel') ?? '')) hrefs.push(href)
  }
  return hrefs.flatMap((href) => {
    try { return [new URL(href, base ? new URL(base, page) : page).href] } catch { return [] }
  })
}

/** One part of a path. The address is not to be trusted, so it is made harmless. */
function clean(part: string): string {
  try { part = decodeURIComponent(part) } catch { /* stays as it is */ }
  part = part.replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, '_').replace(/[. ]+$/, '_').slice(0, 100)
  return /^(con|prn|aux|nul|com\d|lpt\d)$/i.test(part) ? `_${part}` : part
}

/** Where the Markdown of a page goes. */
function filePath(url: URL, taken: Set<string>): string {
  const parts = url.pathname.split('/').slice(1), last = parts.pop()!
  const name = clean(last.replace(/\.(html?|php|aspx?)$/i, '')) || 'index'
  return free([...parts.filter(Boolean).map(clean), name + (url.search ? clean(url.search.replace('?', '@')) : '')].join('/'), 'md', taken)
}

function free(stem: string, extension: string, taken: Set<string>): string {
  // Some file systems do not tell upper from lower case.
  let path = `${stem}.${extension}`
  for (let n = 2; taken.has(path.toLowerCase()); n++) path = `${stem}-${n}.${extension}`
  taken.add(path.toLowerCase())
  return path
}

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
  /** Seconds between two pages. */
  delay: number
  get: Get
  /** Do `include` and `exclude` let it through? */
  matches(url: URL): boolean
}

/** Find out what a site has: robots.txt and sitemaps. */
async function openSite(start: string, options: SiteOptions & { maxPages?: number }): Promise<Site> {
  const { timeout, signal } = options
  for (const name of ['maxPages', 'concurrency', 'depth', 'delay'] as const) {
    const value = options[name], least = name === 'maxPages' || name === 'concurrency' ? 1 : 0
    if (value !== undefined && (!(value >= least) || (name !== 'delay' && !Number.isInteger(value)))) throw new TypeError(`${name} must be a ${least ? 'positive ' : ''}${name === 'delay' ? '' : 'whole '}number`)
  }
  const first = normal(start)
  if (!/^https?:$/.test(first.protocol)) throw new TypeError('the address must start with http:// or https://')
  const get = client(options, first)

  // The start may redirect to another host, such as from example.com to www.example.com.
  const landed = await get(first.href)
  await landed.body?.cancel()
  const home = landed.ok && landed.url ? normal(landed.url) : first, origin = home.origin
  // Was it a sitemap that was asked for?
  const named = /\.(xml|rss|atom|txt)(\.gz)?$/i.test(first.pathname), type = landed.ok ? landed.headers.get('content-type') ?? '' : ''

  const answer = await get(`${origin}/robots.txt`, 'text/plain')
  // As the standard asks: no file means no rules, and a broken server means stay out.
  if (answer.status >= 500) throw new Error(`${origin}/robots.txt answers with HTTP ${answer.status}, so it is not clear what may be crawled`)
  const robots = parseRobots(answer.ok && !/html/i.test(answer.headers.get('content-type') ?? '') ? new TextDecoder().decode(await readBody(answer, 5_000_000)) : '')

  const wanted = (options.include ?? []).map(glob), unwanted = (options.exclude ?? []).map(glob)
  const matches = (url: URL) => (!wanted.length || wanted.some(r => r.test(url.pathname))) && !unwanted.some(r => r.test(url.pathname))
  if (!robots.allows(home)) throw new Error(`robots.txt does not allow ${home.href}`)

  const site = { home, robots, get, matches, delay: Math.min(Math.max(robots.delay, options.delay ?? 0), 60) }
  if (named || (/xml|gzip/i.test(type) && !/xhtml/i.test(type))) {
    const { pages, errors, read } = await fromSitemaps([home.href], origin, get, timeout, signal)
    if (read) return { ...site, isSitemap: true, listed: pages, errors }
    if (named) throw new Error(`cannot read ${home.href}: ${errors[0].reason}`)
  }
  if (options.sitemap === false) return { ...site, isSitemap: false, listed: [], errors: [] }
  const guess = `${origin}/sitemap.xml`
  const { pages, errors } = await fromSitemaps(robots.sitemaps.length ? robots.sitemaps : [guess], origin, get, timeout, signal)
  // Where robots.txt names no sitemap, it is no error that there is none.
  return { ...site, isSitemap: false, listed: pages, errors: robots.sitemaps.length ? errors : errors.filter(e => e.url !== guess) }
}

const inScope = ({ home, robots }: Site, url: URL) => url.origin === home.origin && !NOT_A_PAGE.test(url.pathname) && robots.allows(url)

/** `from` is the address before redirects. */
interface Found { from: string; page: CachedPage; change?: CrawledPage['change'] }

/** Load `addresses`, and with `follow` also what they link to. `complete` unless a limit ended it.
 * `aliases` has where every address that was loaded ended up. */
async function loadPages(site: Site, addresses: string[], follow: boolean, options: CrawlOptions): Promise<{ found: Found[]; errors: Failures; complete: boolean; aliases: Map<string, string> }> {
  const { maxPages = 50, maxTokens = Infinity, depth = Infinity, timeout, signal, minimal, links, drop, keep, cache } = options
  const { robots, get, matches, delay, home: { origin } } = site
  const queue: { url: URL; clicks: number }[] = [], seen = new Set<string>()
  const add = (address: string, clicks: number) => {
    let url: URL
    try { url = normal(address) } catch { return }
    if (clicks > depth || seen.has(url.href) || !inScope(site, url)) return
    seen.add(url.href)
    queue.push({ url, clicks })
  }
  for (const address of addresses) add(address, 0)

  const here = (url: string) => new URL(url).origin === origin
  const loader = options.playwright ? await withPlaywright(options, site.home, here) : withFetch(get, here)
  const aliases = new Map<string, string>()
  const found = new Map<number, Found>(), done = new Set<string>(), failed = new Map<number, Failures[number]>()
  let next = 0, turn = Promise.resolve(), tokens = 0, finished = 0
  const save = (index: number, page: Found) => {
    found.set(index, page)
    tokens += estimateTokens(page.page.markdown)
  }
  const waiting: (() => void)[] = []
  let busy = 0
  const work = async (): Promise<void> => {
    for (;;) {
      signal?.throwIfAborted()
      if (found.size >= maxPages || next >= maxPages * 20 || tokens >= maxTokens) return
      // Enough pages are on their way; wait to see whether they all arrive.
      if (next >= queue.length || found.size + busy >= maxPages) {
        if (busy === 0) return
        await new Promise<void>(resume => waiting.push(resume))
        continue
      }
      const index = next++, { url, clicks } = queue[index], wanted = matches(url)
      // A page that is not wanted itself can still lead to some that are.
      if (!wanted && !follow) continue
      const before = cache?.pages.get(url.href), known = before && (!follow || before.links) ? before : undefined
      busy++
      try {
        if (delay) {
          const mine = turn
          turn = mine.then(() => sleep(delay * 1000, signal))
          await mine
        }
        const loaded: Loaded = await loader.load(url.href, known), at = loaded.unchanged ? new URL(known!.url) : normal(loaded.url)
        aliases.set(url.href, at.href)
        // Two addresses can redirect to the same page.
        if (done.has(at.href)) continue
        done.add(at.href)
        seen.add(at.href)
        if (!robots.allows(at)) throw new Error(`redirects to ${at.href}, which robots.txt does not allow`)
        const leads = !follow ? undefined : loaded.unchanged ? known!.links! : linksIn(loaded.html, at)
        for (const link of leads ?? []) add(link, clicks + 1)
        if (!wanted) continue
        if (loaded.unchanged) {
          save(index, { from: url.href, page: known!, change: 'unchanged' })
          continue
        }
        const { markdown, frontmatter, title, description, og } = convert(loaded.html, { minimal, links, exclude: drop, include: keep, origin: loaded.url })
        const { etag, modified } = loaded
        save(index, {
          from: url.href,
          page: { url: at.href, markdown, frontmatter, title: title || og.title || '', description: description || og.description || '', etag, modified, links: leads },
          change: cache && (!before ? 'new' : before.markdown === markdown && before.frontmatter === frontmatter ? 'unchanged' : 'changed'),
        })
      } catch (error) {
        signal?.throwIfAborted()
        const reason = reasonOf(error, timeout)
        failed.set(index, { url: url.href, reason })
        options.onError?.(url.href, reason)
        // What is only out of reach for now stays as it was.
        if (before && wanted && !/^HTTP 4(04|10)$|^redirects/.test(reason) && !done.has(before.url)) {
          done.add(before.url)
          aliases.set(url.href, before.url)
          for (const link of (follow && before.links) || []) add(link, clicks + 1)
          save(index, { from: url.href, page: before, change: 'unchanged' })
        }
      } finally {
        busy--
        options.onProgress?.({ done: ++finished, total: Math.max(finished, Math.min(queue.length, maxPages)), url: url.href })
        for (const resume of waiting.splice(0)) resume()
      }
    }
  }
  try {
    await Promise.all(Array.from({ length: delay ? 1 : options.concurrency ?? 8 }, work))
  } finally {
    await loader.close()
  }

  const inOrder = <T>(map: Map<number, T>) => [...map].sort(([a], [b]) => a - b).map(([, value]) => value)
  // In the order they were found, whichever answered first.
  return { found: inOrder(found).slice(0, maxPages), errors: inOrder(failed), complete: next >= queue.length, aliases }
}

/** Load the images in `pages` and return their paths by address. Those that cannot be loaded are left out. */
async function loadImages(site: Site, pages: string[], errors: Failures, options: CrawlOptions): Promise<Map<string, string>> {
  const images = new Map<string, string>(), wanted: string[] = [], known = options.cache?.images
  const taken = new Set([...known?.values() ?? []].map(path => path.toLowerCase()))
  for (const url of new Set(pages.flatMap(imagesIn))) {
    const path = known?.get(url)
    if (path) images.set(url, path)
    else if (/^https?:\/\//i.test(url)) wanted.push(url)
  }
  let next = 0
  const work = async () => {
    while (next < wanted.length) {
      options.signal?.throwIfAborted()
      const address = wanted[next++]
      try {
        const url = new URL(address)
        if (url.origin === site.home.origin && !site.robots.allows(url)) throw new Error('robots.txt does not allow it')
        const response = await site.get(address, 'image/*'), type = (response.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase()
        if (!response.ok || !IMAGE_TYPES[type]) {
          await response.body?.cancel()
          throw new Error(response.ok ? `is ${type || 'of no type'}, not an image` : `HTTP ${response.status}`)
        }
        const bytes = await readBody(response, MAX_PAGE)
        const [, name, extension] = /^(.*?)(?:\.(avif|bmp|gif|ico|jpe?g|png|svg|webp))?$/i.exec(clean(url.pathname.split('/').pop()!))!
        const path = free(`images/${name || 'image'}`, extension ?? IMAGE_TYPES[type], taken)
        await options.onImage!(path, bytes)
        images.set(address, path)
      } catch (error) {
        options.signal?.throwIfAborted()
        const reason = reasonOf(error, options.timeout)
        errors.push({ url: address, reason })
        options.onError?.(address, reason)
      }
      if (site.delay) await sleep(site.delay * 1000, options.signal)
    }
  }
  await Promise.all(Array.from({ length: site.delay ? 1 : options.concurrency ?? 8 }, work))
  return images
}

/**
 * Convert the pages of a site. They come from its sitemap, or from its links where it has none.
 * @param start A page of the site, or the address of a sitemap or feed.
 */
export async function crawlSite(start: string, options: CrawlOptions = {}): Promise<CrawlResult> {
  const { maxTokens, cache } = options
  if (maxTokens !== undefined && (!Number.isInteger(maxTokens) || maxTokens < 1)) throw new TypeError('maxTokens must be a positive whole number')
  const site = await openSite(start, options), { home } = site
  const listed = site.listed.filter((address) => {
    try { const url = normal(address); return inScope(site, url) && site.matches(url) } catch { return false }
  })
  const { found, errors, complete, aliases } = await loadPages(site, site.isSitemap ? listed : [home.href, ...listed], !site.isSitemap && !listed.length, options)

  let texts = found.map(({ page }) => page.markdown), left = maxTokens ?? Infinity
  if (options.stripRepeated) texts = stripRepeated(texts)
  const taken = new Set(['llms.txt', 'llms-full.txt'])
  const pages: CrawledPage[] = []
  for (const [i, { change, page: { url, frontmatter, title, description } }] of found.entries()) {
    const markdown = texts[i], tokens = estimateTokens(markdown)
    if (tokens > left) continue
    left -= tokens
    pages.push({ url, path: filePath(new URL(url), taken), markdown, frontmatter, title, description, tokens, ...(change && { change }) })
  }

  const images = options.onImage ? await loadImages(site, pages.map(page => page.markdown), errors, options) : new Map<string, string>()
  if (options.localLinks || options.onImage) {
    const files = new Map(options.localLinks ? pages.map(page => [page.url, page.path]) : [])
    for (const page of pages) {
      page.local = mapLinks(page.markdown, (address) => {
        const image = images.get(address)
        if (image) return relative(page.path, image)
        try {
          const to = normal(address).href, file = files.get(aliases.get(to) ?? to)
          return file && relative(page.path, file) + new URL(address).hash
        } catch { return undefined }
      })
    }
  }
  for (const page of pages) options.onPage?.(page)

  const kept: CrawlCache = { pages: new Map(found.map(({ from, page }) => [from, page])), images }
  const gone: string[] = []
  for (const [address, page] of cache?.pages ?? []) {
    if (kept.pages.has(address)) continue
    // Pages that a limit kept from being asked for may still be there.
    if (complete || errors.some(error => error.url === address)) gone.push(address)
    else kept.pages.set(address, page)
  }
  return {
    pages,
    errors,
    ...generateLlmsTxt(pages.map(({ path, url: _, ...page }) => ({ ...page, url: path })), pages[0] && { title: pages[0].title || home.host, description: pages[0].description }),
    ...(options.single && { single: renderSingle(pages, aliases, home.href, address => images.get(address)?.split('/').map(encodeURIComponent).join('/')) }),
    cache: kept,
    gone,
  }
}

/**
 * One Markdown document with a link to every page of a site, grouped by folder.
 * @param start A page of the site, or the address of a sitemap or feed.
 */
export async function siteMap(start: string, options: SiteMapOptions = {}): Promise<SiteMapResult> {
  const { maxPages, titles } = options, site = await openSite(start, options), { home, errors } = site
  for (const { url, reason } of errors) options.onError?.(url, reason)
  // The links are only written down, not loaded, so http or www does not make it another site.
  const seen = new Set<string>(), listed: MapEntry[] = []
  for (const address of site.listed) {
    let url: URL
    try { url = normal(address) } catch { continue }
    if (seen.has(url.href) || !/^https?:$/.test(url.protocol) || siteOf(url) !== siteOf(home) || NOT_A_PAGE.test(url.pathname) || !site.matches(url)) continue
    seen.add(url.href)
    listed.push({ url: url.href })
  }
  const words = (options.search ?? '').toLowerCase().split(/\s+/).filter(Boolean)
  const search = (pages: MapEntry[]) => pages.filter(({ url, title = '', description = '' }) => {
    let text = `${url} ${title} ${description}`
    try { text += decodeURIComponent(url) } catch { /* only as it is written */ }
    return words.every(word => text.toLowerCase().includes(word))
  })
  const result = (entries: MapEntry[], sitemap: boolean): SiteMapResult => {
    const pages = search(tidy(entries))
    return { markdown: renderSiteMap(pages, home.href), pages, errors, sitemap }
  }

  if (!listed.length && !site.isSitemap) {
    const loaded = await loadPages(site, [home.href], true, options)
    errors.push(...loaded.errors)
    return result(loaded.found.map(({ page }) => page), false)
  }
  if (!titles) return result(search(listed).slice(0, maxPages), true)
  const pages = listed.slice(0, maxPages)
  if (!pages.length) return result([], true)
  const loaded = await loadPages(site, pages.map(page => page.url), false, { ...options, maxPages: pages.length })
  errors.push(...loaded.errors)
  const known = new Map(loaded.found.map(({ from, page }) => [from, page]))
  return result(pages.map(({ url }) => ({ ...known.get(url), url })), true)
}

/** The pages that sitemaps list, in order. `read` is how many sitemaps there were. */
async function fromSitemaps(maps: string[], origin: string, get: Get, timeout?: number, signal?: AbortSignal): Promise<{ pages: string[]; errors: Failures; read: number }> {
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
      const response = await get(url, 'application/xml,text/xml,text/plain')
      if (!response.ok) { await response.body?.cancel(); throw new Error(`HTTP ${response.status}`) }
      let bytes = await readBody(response, MAX_SITEMAP)
      if (bytes[0] === 0x1f && bytes[1] === 0x8b) {
        bytes = await readBody(new Response(new Blob([bytes as BlobPart]).stream().pipeThrough(new DecompressionStream('gzip'))), MAX_SITEMAP)
      }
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

/** The text of an XML element. */
const content = (xml: string) => entities(xml.trim().replace(/^<!\[CDATA\[|\]\]>$/g, '').trim())

/** A sitemap, an index of sitemaps, an RSS or Atom feed, or a text file with one address on each line. */
function parseSitemap(text: string, address: string): { maps: string[]; pages: string[] } {
  const index = /<(?:\w+:)?sitemapindex[\s>]/i.test(text)
  if (index || /<(?:\w+:)?urlset[\s>]/i.test(text)) {
    // Not <image:loc>, which is a picture on a page.
    const found = [...text.matchAll(/<(?!image:)(?:\w{1,20}:)?loc>([\s\S]{0,4096}?)<\/(?:\w{1,20}:)?loc>/gi)].map(m => content(m[1]))
    return index ? { maps: found, pages: [] } : { maps: [], pages: found }
  }
  const pages: string[] = []
  const add = (link?: string) => { try { if (link) pages.push(new URL(link, address).href) } catch { /* not an address */ } }
  if (/<(rss|rdf:RDF|feed)[\s>]/i.test(text.slice(0, 2000))) {
    for (const rest of text.split(/<(?:item|entry)[\s>]/i).slice(1)) {
      const [item] = rest.split(/<\/(?:item|entry)>/i, 1), links = [...item.matchAll(/<link\s[^<>]*>/gi)].map(([tag]) => tag)
      const atom = links.find(tag => /^(alternate)?$/.test(attribute(tag, 'rel') ?? ''))
      add(content(/<link>([\s\S]{0,4096}?)<\/link>/i.exec(item)?.[1] ?? '') || (atom && attribute(atom, 'href')))
    }
    return { maps: [], pages }
  }
  const lines = text.replace(/^\ufeff/, '').split(/\r\n?|\n/).map(line => line.trim()).filter(Boolean)
  if (!lines.length || !lines.every(line => /^https?:\/\/\S+$/i.test(line))) throw new Error('not a sitemap')
  return { maps: [], pages: lines }
}
