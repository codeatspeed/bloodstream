// `bloodstream/crawl`: every page of a site as Markdown. Uses `fetch`; Playwright only when asked to.
import { type BloodstreamOptions, convert, estimateTokens } from 'bloodstream'
import { COMMON_CRAWL, fromCommonCrawl, fromSitemaps, linksIn, parseRobots, type Rules } from './discover.js'
import { llmsEntry, llmsIndex, type PageEntry, titleOf } from './llms.js'
import { type MapEntry, renderSiteMap, singleDocument, tidy } from './sitemap.js'
import { imagesIn, mapLinks, mark, normal, relative, stripper } from './text.js'
import { client, type Failures, type Get, MAX_PAGE, readBody, reasonOf, siteOf, sleep, type Validators, type WebOptions, withFetch, withPlaywright, withRenderer } from './web.js'

export { parseRobots } from './discover.js'
export type { MapEntry } from './sitemap.js'
export { fetchPage, PLAYWRIGHT_HINT } from './web.js'
export type { FetchedPage, PageOptions, WebOptions } from './web.js'

export interface Progress {
  /** What it is doing: reading robots.txt and sitemaps, asking Common Crawl, loading pages or images, or putting the result together. */
  phase: 'sitemaps' | 'common-crawl' | 'pages' | 'images' | 'writing'
  done: number
  /** 0 where it cannot be known. While links are being followed it grows, up to `maxPages`. */
  total: number
  url: string
  /** With `pages`: all addresses that were found, also those that `maxPages` leaves out. */
  known?: number
  /** With `pages`: how many could not be loaded. */
  failed?: number
}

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
  /** Pages come from the sitemap and from links. `false` does not look for a sitemap, and `'only'` does not follow links. */
  sitemap?: boolean | 'only'
  /** How many clicks away from the start, or from a page in the sitemap, a page can be. */
  depth?: number
  /** Pages on subdomains too: with `example.com`, also `docs.example.com`. `headers` are not sent to them. */
  subdomains?: boolean
  /** Look for pages in the index of commoncrawl.org too, which learns the name of the host. */
  commonCrawl?: boolean
  onProgress?(progress: Progress): void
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
  /** Called with every page at the end, in order. */
  onPage?(page: CrawledPage): void | Promise<void>
  /** Called with the parts of `llmsFullTxt` and `single`, which are then not in the result. */
  onText?(document: 'full' | 'single', part: string): void | Promise<void>
  /** Keep pages here and not in memory, for sites of any size. In the result, `pages` are then without their text. */
  store?: CrawlStore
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

export interface CachedPage extends Validators, Pick<CrawledPage, 'url' | 'markdown' | 'frontmatter' | 'title' | 'description' | 'change'> {
  /** The address that the page itself gives as its own, if it is another one. */
  canonical?: string
  links?: string[]
  /** Not part of the result, and only here for its links. */
  passed?: boolean
}

/** What a later crawl can use. */
export interface CrawlCache {
  /** By address, before redirects. */
  pages: Map<string, CachedPage>
  /** Address and path of the images that were loaded. */
  images: Map<string, string>
}

/** Where a crawl keeps its pages, by address before redirects. */
export interface CrawlStore {
  /** Whether there was an earlier crawl to compare with. */
  compares?: boolean
  /** A page that this crawl has loaded already, before it was interrupted. */
  saved(address: string): Promise<CachedPage | undefined>
  /** A page of the crawl before this one. */
  earlier(address: string): Promise<CachedPage | undefined>
  earlierPages(): Iterable<string>
  save(address: string, page: CachedPage): Promise<void>
  /** A page that was given to `save`. */
  load(address: string): Promise<CachedPage>
  /** Address and path of images that are there already. */
  images(): Iterable<[string, string]>
  saveImage(address: string, path: string): Promise<void>
}

interface Completeness {
  /** Whether every page that could be found is there, apart from `errors`. */
  complete: boolean
  /** What ended it before that. */
  limit?: 'pages' | 'tokens' | 'depth'
  /** Addresses that were found and not loaded. There may be more behind them. */
  left: number
  /** Pages that have almost no text without their scripts, and why no browser could be used. Only with `playwright: 'auto'`. */
  unrendered?: { pages: number; reason: string }
}

export interface CrawlResult extends Completeness {
  pages: CrawledPage[]
  errors: Failures
  llmsTxt: string
  llmsFullTxt: string
  single?: string
  /** Addresses that were left out because they lead to a page that is there already. */
  merged: number
  /** Pages that a browser made. Only with `playwright: 'auto'`. */
  rendered: number
  /** How many images were saved, or were there already. */
  images: number
  cache: CrawlCache
  /** Addresses of pages in the given `cache` that the site does not have any more. */
  gone: string[]
}

export interface SiteMapOptions extends SiteOptions {
  /** Default: all that the sitemap and the first page link to, or 50 when following links. With `titles`, twice as many as the sitemap lists. */
  maxPages?: number
  /** Load every page for its title, description and links. Without it, names are made from the addresses. */
  titles?: boolean
  /** Only pages that have all of these words in their address, title or description. */
  search?: string
}

export interface SiteMapResult extends Completeness {
  /** All links in one document, grouped by folder, with a table of contents. */
  markdown: string
  pages: MapEntry[]
  /** Sitemaps and pages that could not be read. A page from a sitemap is listed all the same. */
  errors: Failures
  /** `false` where no sitemap lists the pages, and they were found by following links. */
  sitemap: boolean
  /** Pages that only Common Crawl has. They were not loaded, and may be gone. */
  unchecked: number
}

/** After so many pages in a row without an answer, the site or the network is down. */
const MAX_SILENT = 20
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

/** One part of a path. The address is not to be trusted, so it is made harmless. */
function clean(part: string): string {
  try { part = decodeURIComponent(part) } catch { /* stays as it is */ }
  part = part.replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, '_').replace(/[. ]+$/, '_').slice(0, 100)
  return /^(con|prn|aux|nul|com\d|lpt\d)$/i.test(part) ? `_${part}` : part
}

/** Where the Markdown of a page goes. */
function filePath(url: URL, folder: string, taken: Set<string>): string {
  const parts = url.pathname.split('/').slice(1), last = parts.pop()!
  const name = clean(last.replace(/\.(html?|php|aspx?)$/i, '')) || 'index'
  return free([...folder ? [clean(folder)] : [], ...parts.filter(Boolean).map(clean), name + (url.search ? clean(url.search.replace('?', '@')) : '')].join('/'), 'md', taken)
}

function free(stem: string, extension: string, taken: Set<string>): string {
  // Some file systems do not tell upper from lower case.
  let path = `${stem}.${extension}`
  for (let n = 2; taken.has(path.toLowerCase()); n++) path = `${stem}-${n}.${extension}`
  taken.add(path.toLowerCase())
  return path
}

/** Keeps pages in memory. Without `texts`, it keeps none. */
function memory(cache?: CrawlCache, texts = true): CrawlStore & { kept: CrawlCache } {
  const kept: CrawlCache = { pages: new Map(), images: new Map() }
  return {
    kept,
    saved: async () => undefined,
    earlier: async address => cache?.pages.get(address),
    earlierPages: () => cache?.pages.keys() ?? [],
    async save(address, page) { if (texts) kept.pages.set(address, page) },
    load: async address => kept.pages.get(address)!,
    images: () => cache?.images ?? [],
    async saveImage(address, path) { kept.images.set(address, path) },
  }
}

/** What is known about a host: its robots.txt and its sitemaps. */
interface Host { robots: Rules; delay: number; listed: string[]; isNew: boolean; turn: Promise<void> }

interface Site {
  /** The address that was given, after redirects. */
  home: URL
  /** Whether `home` is a sitemap and not a page. */
  isSitemap: boolean
  /** Every address in the sitemaps, unfiltered. */
  listed: string[]
  /** Sitemaps that could not be read. */
  errors: Failures
  get: Get
  host(origin: string): Promise<Host>
  /** The address as this site has it, without what makes no difference. Nothing if it is of another site. */
  own(address: string): URL | undefined
  /** Do `include` and `exclude` let it through? */
  matches(url: URL): boolean
}

/** So that a server that answers for every name cannot keep a crawl going. */
const MAX_HOSTS = 100

/** Find out what a site has: robots.txt and sitemaps. */
async function openSite(start: string, options: SiteOptions & { maxPages?: number }): Promise<Site> {
  const { timeout, signal, subdomains } = options
  for (const name of ['maxPages', 'concurrency', 'depth', 'delay'] as const) {
    const value = options[name], least = name === 'maxPages' || name === 'concurrency' ? 1 : 0
    if (value !== undefined && (!(value >= least) || (name !== 'delay' && !Number.isInteger(value)))) throw new TypeError(`${name} must be a ${least ? 'positive ' : ''}${name === 'delay' ? '' : 'whole '}number`)
  }
  const first = normal(start)
  if (!/^https?:$/.test(first.protocol)) throw new TypeError('the address must start with http:// or https://')
  const get = client(options, first)
  const show = (url: string, done = 0) => options.onProgress?.({ phase: 'sitemaps', done, total: 0, url })
  show(first.href)

  // The start may redirect to another host, such as from example.com to www.example.com.
  const landed = await get(first.href)
  await landed.body?.cancel()
  const home = landed.ok && landed.url ? normal(landed.url) : first
  // Was it a sitemap that was asked for?
  const named = /\.(xml|rss|atom|txt)(\.gz)?$/i.test(first.pathname), type = landed.ok ? landed.headers.get('content-type') ?? '' : ''

  const errors: Failures = [], hosts = new Map<string, Promise<Host>>()
  const open = async (origin: string, withMaps: boolean): Promise<Host> => {
    const answer = await get(`${origin}/robots.txt`, 'text/plain')
    // As the standard asks: no file means no rules, and a broken server means stay out.
    if (answer.status >= 500) throw new Error(`${origin}/robots.txt answers with HTTP ${answer.status}, so it is not clear what may be crawled`)
    const robots = parseRobots(answer.ok && !/html/i.test(answer.headers.get('content-type') ?? '') ? new TextDecoder().decode(await readBody(answer, 5_000_000)) : '')
    const host: Host = { robots, delay: Math.min(Math.max(robots.delay, options.delay ?? 0), 60), listed: [], isNew: true, turn: Promise.resolve() }
    if (!withMaps) return host
    const guess = `${origin}/sitemap.xml`
    const maps = await fromSitemaps(robots.sitemaps.length ? robots.sitemaps : [guess], origin, get, timeout, signal, (read, url) => show(url, read))
    host.listed = maps.pages
    // Where robots.txt names no sitemap, it is no error that there is none.
    errors.push(...robots.sitemaps.length ? maps.errors : maps.errors.filter(e => e.url !== guess))
    return host
  }
  const closed: Host = { robots: { allows: () => false, delay: 0, sitemaps: [] }, delay: 0, listed: [], isNew: false, turn: Promise.resolve() }

  const main = await open(home.origin, false)
  if (!main.robots.allows(home)) throw new Error(`robots.txt does not allow ${home.href}`)
  hosts.set(home.origin, Promise.resolve(main))
  let isSitemap = false, base = home
  if (named || (/xml|gzip/i.test(type) && !/xhtml/i.test(type))) {
    const maps = await fromSitemaps([home.href], home.origin, get, timeout, signal, (read, url) => show(url, read))
    if (maps.read) {
      isSitemap = true
      main.listed = maps.pages
      errors.push(...maps.errors)
      // Its pages may be with www. where it is without, or with https.
      const same = maps.pages.flatMap((page) => { try { return [new URL(page)] } catch { return [] } }).find(page => /^https?:$/.test(page.protocol) && siteOf(page) === siteOf(home))
      if (same) base = same
    } else if (named) throw new Error(`cannot read ${home.href}: ${maps.errors[0].reason}`)
  }
  if (!isSitemap && options.sitemap !== false) {
    const guess = `${home.origin}/sitemap.xml`, { sitemaps } = main.robots
    const maps = await fromSitemaps(sitemaps.length ? sitemaps : [guess], home.origin, get, timeout, signal, (read, url) => show(url, read))
    main.listed = maps.pages
    errors.push(...sitemaps.length ? maps.errors : maps.errors.filter(e => e.url !== guess))
  }

  const wanted = (options.include ?? []).map(glob), unwanted = (options.exclude ?? []).map(glob)
  const bare = `.${base.hostname.replace(/^www\./, '')}`
  return {
    home, isSitemap, get, errors, listed: main.listed,
    matches: url => (!wanted.length || wanted.some(r => r.test(url.pathname))) && !unwanted.some(r => r.test(url.pathname)),
    host(origin) {
      let host = hosts.get(origin)
      if (!host) {
        host = hosts.size >= MAX_HOSTS ? Promise.resolve(closed) : open(origin, options.sitemap !== false && !isSitemap).catch((error) => {
          signal?.throwIfAborted()
          const failed = { url: `${origin}/robots.txt`, reason: reasonOf(error, timeout) }
          errors.push(failed)
          options.onError?.(failed.url, failed.reason)
          return closed
        })
        hosts.set(origin, host)
      }
      return host
    },
    own(address) {
      let url
      try { url = normal(address) } catch { return }
      if (!/^https?:$/.test(url.protocol)) return
      if (siteOf(url) === siteOf(base)) {
        url.protocol = base.protocol
        url.host = base.host
      } else if (!subdomains || url.port !== base.port || !url.hostname.endsWith(bare)) return
      return url
    },
  }
}

/** The path without what usually leads to the same page. */
const stemOf = ({ origin, pathname }: URL) => origin + pathname.replace(/\/index\.(html?|php|aspx?)$/i, '/').replace(/\.html?$/i, '').replace(/\/+$/, '')

/** A page that was loaded. Its text is in the store, under `from`, the address before redirects. */
interface Found extends Pick<CachedPage, 'url' | 'title' | 'description'> { from: string; tokens: number; change?: CrawledPage['change'] }
/** `guess`: it may be gone, and that is no error. */
interface Seed { address: string; guess?: boolean }
interface Loading {
  found: Found[]
  errors: Failures
  limit?: CrawlResult['limit']
  left: number
  /** Addresses that are more clicks away than `depth`. */
  beyond: string[]
  merged: number
  rendered: number
  unrendered?: CrawlResult['unrendered']
  /** The page that an address leads to, after redirects, and after leaving out pages that are there twice. */
  resolve(address: string): string | undefined
}

/** An address to load. `links`: what the page links to, which is only kept where `depth` counts. */
interface Item { url: URL; clicks: number; guess?: boolean; links?: string[] }

/**
 * Load `seeds`, and with `follow` also what they link to. `everywhere` also follows links of pages that `include` and
 * `exclude` leave out, to find some that they do not.
 */
async function loadPages(site: Site, seeds: Seed[], follow: boolean, everywhere: boolean, store: CrawlStore, options: CrawlOptions): Promise<Loading> {
  const { maxPages = 50, maxTokens = Infinity, depth = Infinity, timeout, signal, minimal, links, drop, keep } = options
  const { get, matches, own } = site, main = await site.host(site.home.origin)
  const queue: Item[] = [], seen = new Map<string, Item>(), beyond = new Set<string>()
  /** A shorter way to a page, which also makes it shorter to those behind it. */
  const nearer = (item: Item, clicks: number) => {
    if (clicks >= item.clicks) return
    item.clicks = clicks
    for (const link of item.links ?? []) add(link, clicks + 1)
  }
  const addLinks = (item: Item, links: string[]) => {
    if (depth !== Infinity) item.links = links
    for (const link of links) add(link, item.clicks + 1)
  }
  const add = (address: string, clicks: number, guess?: boolean) => {
    const url = own(address)
    const there = url && seen.get(url.href)
    if (there) return nearer(there, clicks)
    if (!url || NOT_A_PAGE.test(url.pathname) || (url.origin === site.home.origin && !main.robots.allows(url))) return
    if (!matches(url) && !everywhere && queue.length) return
    if (clicks > depth) {
      if (matches(url)) beyond.add(url.href)
      return
    }
    beyond.delete(url.href)
    const item: Item = { url, clicks, guess }
    seen.set(url.href, item)
    queue.push(item)
  }
  for (const { address, guess } of seeds) add(address, 0, guess)

  const here = (url: string) => own(url) !== undefined
  const loader = options.playwright === true ? await withPlaywright(options, site.home, here) : withFetch(get, here)
  const renderer = options.playwright === 'auto' ? withRenderer(options, site.home, here) : undefined
  const aliases = new Map<string, string>(), done = new Set<string>()
  const found = new Map<number, Found>(), failed = new Map<number, Failures[number]>()
  let next = 0, tokens = 0, finished = 0, merged = 0, silent = 0

  /** Pages by address and by `stemOf`, and those that name another one as the original, by that one. */
  const known = new Map<string, number>(), stems = new Map<string, number[]>(), copies = new Map<string, number[]>(), marks = new Map<number, string>()
  const same = (a: number, b: number) => marks.get(a) === marks.get(b) || stemOf(new URL(found.get(a)!.url)) === stemOf(new URL(found.get(b)!.url))
  const merge = (index: number, into: number) => {
    const page = found.get(index)!
    tokens -= page.tokens
    merged++
    aliases.set(page.url, found.get(into)!.url)
    found.delete(index)
  }
  const list = (map: Map<string, number[]>, key: string, index: number) => { map.set(key, [...map.get(key) ?? [], index]) }
  const keepPage = (index: number, clicks: number, from: string, page: CachedPage, change: Found['change']) => {
    const { url, title, description, markdown } = page, size = estimateTokens(markdown), stem = stemOf(new URL(url))
    found.set(index, { from, url, title, description, tokens: size, ...(change && { change }) })
    marks.set(index, mark(markdown))
    tokens += size
    const original = page.canonical && own(page.canonical)?.href, there = (i?: number) => i !== undefined && found.has(i)
    if (original && original !== url) {
      const other = known.get(original)
      // Some sites name their home page on every page, so what the page says is not enough.
      if (there(other)) { if (same(index, other!)) return merge(index, other!) }
      else {
        list(copies, original, index)
        if (follow) add(original, clicks)
      }
    }
    const twin = stems.get(stem)?.find(i => found.has(i) && marks.get(i) === marks.get(index))
    if (twin !== undefined) return merge(index, twin)
    known.set(url, index)
    list(stems, stem, index)
    for (const copy of copies.get(url) ?? []) if (there(copy) && copy !== index && same(copy, index)) merge(copy, index)
  }

  /** Whether `item` is the first to lead to the page `at`, after redirects. */
  const arrives = (item: Item, at: string): boolean => {
    const there = seen.get(at)
    aliases.set(item.url.href, at)
    if (done.has(at)) {
      if (there) {
        seen.set(item.url.href, there)
        nearer(there, item.clicks)
      }
      return false
    }
    done.add(at)
    seen.set(at, item)
    if (there) nearer(item, there.clicks)
    return true
  }

  /** The page that the crawl before this one has for an address. It may have come to it by a redirect, as whichever address answers first is the one that counts. */
  let redirected: Promise<Map<string, string>> | undefined
  const earlier = async (address: string): Promise<CachedPage | undefined> => {
    const page = await store.earlier(address)
    if (page) return page
    redirected ??= (async () => {
      const from = new Map<string, string>()
      for (const other of store.earlierPages()) {
        const { url, passed } = (await store.earlier(other))!
        if (url !== other && !passed) from.set(url, other)
      }
      return from
    })()
    const from = (await redirected).get(address)
    return from === undefined ? undefined : store.earlier(from)
  }

  /** One page, from the store or the site. Nothing if it leads to one that is there already. */
  const read = async (item: Item, menu: boolean): Promise<{ at: URL; page: CachedPage; change?: Found['change'] } | undefined> => {
    const { url } = item, again = await store.saved(url.href)
    if (again && (!follow || again.links)) {
      const at = new URL(again.url)
      if (!arrives(item, at.href)) return
      return { at, page: again, change: again.change }
    }
    const before = await earlier(url.href), usable = before && (!follow || before.links) ? before : undefined
    const wait = async () => {
      const host = await site.host(url.origin)
      if (!host.delay) return
      const mine = host.turn
      host.turn = mine.then(() => sleep(host.delay * 1000, signal))
      host.turn.catch(() => {})
      await mine
    }
    await wait()
    let loaded = await loader.load(url.href, usable)
    const at = loaded.unchanged ? new URL(usable!.url) : own(loaded.url)!
    // Two addresses can redirect to the same page.
    if (!arrives(item, at.href)) return
    if (!(await site.host(at.origin)).robots.allows(at)) throw new Error(`redirects to ${at.href}, which robots.txt does not allow`)
    if (loaded.unchanged) return { at, page: { ...usable!, change: undefined }, change: 'unchanged' }
    if (renderer) loaded = await renderer.complete(loaded, menu && follow && !linksIn(loaded.html, at).some(link => link !== at.href && here(link)))
    const { html, etag, modified } = loaded
    const { markdown, frontmatter, title, description, canonical, og } = convert(html, { minimal, links, exclude: drop, include: keep, origin: loaded.url })
    const old = before?.url === at.href ? before : await earlier(at.href) ?? before
    let original
    try { original = canonical && own(new URL(canonical, loaded.url).href)?.href } catch { /* not an address */ }
    return {
      at,
      page: {
        url: at.href, markdown, frontmatter, title: title || og.title || '', description: description || og.description || '', etag, modified,
        ...(original && original !== at.href && { canonical: original }),
        ...(follow && { links: [...new Set(linksIn(html, at).flatMap(link => own(link)?.href ?? []))] }),
      },
      change: old ? (old.markdown === markdown && old.frontmatter === frontmatter ? 'unchanged' : 'changed') : 'new',
    }
  }

  const waiting: (() => void)[] = []
  let busy = 0
  const full = () => found.size >= maxPages || next >= maxPages * 20 || tokens >= maxTokens
  const work = async (): Promise<void> => {
    for (;;) {
      signal?.throwIfAborted()
      if (full()) return
      // Enough pages are on their way; wait to see whether they all arrive.
      if (next >= queue.length || found.size + busy >= maxPages) {
        if (busy === 0) return
        await new Promise<void>(resume => waiting.push(resume))
        continue
      }
      const index = next++, item = queue[index], { url, guess } = item, wanted = matches(url)
      // A page that is not wanted itself can still lead to some that are.
      if (!wanted && !follow) continue
      busy++
      try {
        const host = await site.host(url.origin)
        if (host.isNew && host !== main) {
          host.isNew = false
          for (const address of host.listed) add(address, 0)
        }
        if (!host.robots.allows(url)) continue
        const loaded = await read(item, index === 0)
        silent = 0
        if (!loaded) continue
        const { at, page, change } = loaded, compared = options.cache || store.compares ? change : undefined
        // Where a page redirects to counts too.
        const kept = wanted && (at.href === url.href || matches(at))
        await store.save(url.href, kept ? { ...page, change: compared } : { ...page, markdown: '', frontmatter: '', etag: undefined, modified: undefined, passed: true })
        addLinks(item, page.links ?? [])
        if (kept && !page.passed) keepPage(index, item.clicks, url.href, page, compared)
      } catch (error) {
        signal?.throwIfAborted()
        const reason = reasonOf(error, timeout), gone = /^HTTP 4(04|10)$/.test(reason)
        if (/^(HTTP|is |redirects|larger)/.test(reason)) silent = 0
        // Better to stop than to call every page that is left broken.
        else if (++silent >= MAX_SILENT) throw new Error(`${url.host} does not answer any more: ${reason}`)
        if (guess && gone) continue
        failed.set(index, { url: url.href, reason })
        options.onError?.(url.href, reason)
        // What is only out of reach for now stays as it was.
        const before = await earlier(url.href)
        if (before && !before.passed && wanted && !gone && !/^redirects/.test(reason) && !done.has(before.url)) {
          done.add(before.url)
          aliases.set(url.href, before.url)
          addLinks(item, (follow && before.links) || [])
          await store.save(url.href, { ...before, change: 'unchanged' })
          keepPage(index, item.clicks, url.href, before, 'unchanged')
        }
      } finally {
        busy--
        options.onProgress?.({ phase: 'pages', done: ++finished, total: Math.max(finished, Math.min(queue.length, maxPages)), url: url.href, known: queue.length, failed: failed.size })
        for (const resume of waiting.splice(0)) resume()
      }
    }
  }
  try {
    await Promise.all(Array.from({ length: main.delay ? 1 : options.concurrency ?? 8 }, work))
  } finally {
    await Promise.all([loader.close(), renderer?.close()])
  }

  const inOrder = <T>(map: Map<number, T>) => [...map].sort(([a], [b]) => a - b).map(([, value]) => value)
  const rest = queue.slice(next).filter(({ url }) => !done.has(url.href)), left = rest.filter(({ url }) => matches(url)).length
  return {
    // In the order they were found, whichever answered first.
    found: inOrder(found).slice(0, maxPages),
    errors: inOrder(failed),
    ...(rest.length ? { limit: tokens >= maxTokens ? 'tokens' as const : 'pages' as const } : beyond.size ? { limit: 'depth' as const } : {}),
    left: rest.length ? left : beyond.size,
    beyond: [...beyond],
    merged,
    rendered: renderer?.rendered ?? 0,
    ...(renderer?.missed && { unrendered: { pages: renderer.missed, reason: renderer.problem! } }),
    resolve(address) {
      let url = own(address)?.href
      for (let hops = 0; url && aliases.has(url) && aliases.get(url) !== url && hops < 20; hops++) url = aliases.get(url)
      return url
    },
  }
}

/** Load the images in `pages` and return their paths by address. Those that cannot be loaded are left out. */
async function loadImages(site: Site, addresses: Set<string>, errors: Failures, store: CrawlStore, options: CrawlOptions): Promise<Map<string, string>> {
  const images = new Map<string, string>(), wanted: string[] = [], known = new Map(store.images()), { delay, robots } = await site.host(site.home.origin)
  const taken = new Set([...known.values()].map(path => path.toLowerCase()))
  for (const url of addresses) {
    const path = known.get(url)
    if (path) {
      images.set(url, path)
      await store.saveImage(url, path)
    } else if (/^https?:\/\//i.test(url)) wanted.push(url)
  }
  let next = 0, finished = 0
  const work = async () => {
    while (next < wanted.length) {
      options.signal?.throwIfAborted()
      const address = wanted[next++]
      try {
        const url = new URL(address)
        if (url.origin === site.home.origin && !robots.allows(url)) throw new Error('robots.txt does not allow it')
        const response = await site.get(address, 'image/*'), type = (response.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase()
        if (!response.ok || !IMAGE_TYPES[type]) {
          await response.body?.cancel()
          throw new Error(response.ok ? `is ${type || 'of no type'}, not an image` : `HTTP ${response.status}`)
        }
        const bytes = await readBody(response, MAX_PAGE)
        const [, name, extension] = /^(.*?)(?:\.(avif|bmp|gif|ico|jpe?g|png|svg|webp))?$/i.exec(clean(url.pathname.split('/').pop()!))!
        const path = free(`images/${name || 'image'}`, extension ?? IMAGE_TYPES[type], taken)
        await options.onImage!(path, bytes)
        await store.saveImage(address, path)
        images.set(address, path)
      } catch (error) {
        options.signal?.throwIfAborted()
        const reason = reasonOf(error, options.timeout)
        errors.push({ url: address, reason })
        options.onError?.(address, reason)
      }
      options.onProgress?.({ phase: 'images', done: ++finished, total: wanted.length, url: address })
      if (delay) await sleep(delay * 1000, options.signal)
    }
  }
  await Promise.all(Array.from({ length: delay ? 1 : options.concurrency ?? 8 }, work))
  return images
}

/** What Common Crawl knows about the site. That it does not answer is no reason to stop. */
async function archived(site: Site, options: SiteOptions): Promise<Seed[]> {
  if (!options.commonCrawl) return []
  options.onProgress?.({ phase: 'common-crawl', done: 0, total: 0, url: COMMON_CRAWL })
  try {
    return (await fromCommonCrawl(site.home.hostname, !!options.subdomains, site.get)).map(address => ({ address, guess: true }))
  } catch (error) {
    options.signal?.throwIfAborted()
    const reason = `Common Crawl cannot be used: ${reasonOf(error, options.timeout)}`
    site.errors.push({ url: COMMON_CRAWL, reason })
    options.onError?.(COMMON_CRAWL, reason)
    return []
  }
}

/** The addresses in the sitemaps that are pages of the site and wanted. */
function listedPages(site: Site): URL[] {
  const seen = new Set<string>()
  return site.listed.flatMap((address) => {
    const url = site.own(address)
    if (!url || seen.has(url.href) || NOT_A_PAGE.test(url.pathname) || !site.matches(url)) return []
    seen.add(url.href)
    return [url]
  })
}

/**
 * Convert the pages of a site. They come from its sitemap and from its links.
 * @param start A page of the site, or the address of a sitemap or feed, of which only the pages in it are used.
 */
export async function crawlSite(start: string, options: CrawlOptions = {}): Promise<CrawlResult> {
  const { maxTokens } = options
  if (maxTokens !== undefined && (!Number.isInteger(maxTokens) || maxTokens < 1)) throw new TypeError('maxTokens must be a positive whole number')
  const site = await openSite(start, options), { home } = site, own = memory(options.cache), store = options.store ?? own
  for (const { url, reason } of site.errors) options.onError?.(url, reason)
  const listed = listedPages(site), follow = !site.isSitemap && options.sitemap !== 'only', more = await archived(site, options)
  const seeds: Seed[] = [...site.isSitemap || (!follow && listed.length) ? [] : [{ address: home.href }], ...listed.map(({ href }) => ({ address: href })), ...more]
  const loading = await loadPages(site, seeds, follow, !listed.length, store, options), { found, errors, resolve } = loading
  errors.unshift(...site.errors)

  // Pages are read from the store one at a time, because all of them together may not fit in memory.
  const strip = options.stripRepeated ? stripper() : undefined
  if (strip) for (const { from } of found) strip.count((await store.load(from)).markdown)
  const text = async (from: string) => {
    const page = await store.load(from)
    return { ...page, markdown: strip ? strip.strip(page.markdown) : page.markdown }
  }
  let left = maxTokens ?? Infinity, tooLarge = 0
  const taken = new Set(['llms.txt', 'llms-full.txt']), pages: CrawledPage[] = [], from: string[] = [], pictures = new Set<string>(), index: PageEntry[] = []
  for (const page of found) {
    const { markdown, frontmatter, url, title, description } = await text(page.from), tokens = estimateTokens(markdown), at = new URL(url)
    if (tokens > left) { tooLarge++; continue }
    left -= tokens
    const path = filePath(at, siteOf(at) === siteOf(site.own(home.href) ?? home) ? '' : at.host, taken)
    from.push(page.from)
    pages.push({ url, path, markdown: '', frontmatter, title, description, tokens, ...(page.change && { change: page.change }) })
    index.push({ url: path, title: titleOf({ url: path, markdown, title }), description, markdown: '' })
    if (options.onImage) for (const image of imagesIn(markdown)) pictures.add(image)
  }
  const images = await loadImages(site, pictures, errors, store, options)

  const files = new Map(options.localLinks ? pages.map(page => [page.url, page.path]) : []), local = options.localLinks || options.onImage
  const single = options.single ? singleDocument(pages, home.href, address => images.get(address)?.split('/').map(encodeURIComponent).join('/'), resolve) : undefined
  const documents = { full: '', single: '' }
  const write = options.onText ?? ((document, part) => { documents[document] += part })
  if (single) await write('single', single.head)
  for (const [i, page] of pages.entries()) {
    options.signal?.throwIfAborted()
    const { markdown } = await text(from[i]), complete: CrawledPage = { ...page, markdown }
    if (local) {
      complete.local = mapLinks(markdown, (address) => {
        const image = images.get(address), file = image ?? files.get(resolve(address) ?? '')
        return file && relative(page.path, file) + (image ? '' : new URL(address).hash)
      })
    }
    await write('full', llmsEntry({ url: page.path, title: page.title, markdown }, i === 0))
    if (single) await write('single', single.page(i, markdown))
    await options.onPage?.(complete)
    if (!options.store) pages[i] = complete
    options.onProgress?.({ phase: 'writing', done: i + 1, total: pages.length, url: page.url })
  }

  const gone: string[] = [], there = new Set(found.map(page => page.from)), broken = new Set(errors.map(error => error.url)), urls = new Set(pages.map(page => page.url))
  for (const address of store.earlierPages()) {
    if (there.has(address)) continue
    const before = (await store.earlier(address))!
    // Another address can have led to the same page this time.
    if (before.passed || urls.has(before.url) || urls.has(resolve(address) ?? '')) continue
    // Pages that a limit kept from being asked for may still be there.
    if (!loading.limit || broken.has(address)) gone.push(address)
    else await store.save(address, before)
  }
  const limit = tooLarge ? 'tokens' as const : loading.limit
  return {
    pages,
    errors,
    complete: !limit,
    ...(limit && { limit }),
    left: loading.left + tooLarge,
    merged: loading.merged,
    rendered: loading.rendered,
    ...(loading.unrendered && { unrendered: loading.unrendered }),
    images: images.size,
    llmsTxt: llmsIndex(index, pages[0] && { title: pages[0].title || home.host, description: pages[0].description }),
    llmsFullTxt: documents.full,
    ...(single && !options.onText && { single: documents.single }),
    cache: own.kept,
    gone,
  }
}

/**
 * One Markdown document with a link to every page of a site, grouped by folder.
 * @param start A page of the site, or the address of a sitemap or feed, of which only the pages in it are used.
 */
export async function siteMap(start: string, options: SiteMapOptions = {}): Promise<SiteMapResult> {
  const { maxPages } = options, site = await openSite(start, options), { home, errors } = site
  for (const { url, reason } of errors) options.onError?.(url, reason)
  const listed = listedPages(site), follow = !site.isSitemap && options.sitemap !== 'only', more = await archived(site, options)
  const words = (options.search ?? '').toLowerCase().split(/\s+/).filter(Boolean)
  const search = (pages: MapEntry[]) => pages.filter(({ url, title = '', description = '' }) => {
    let text = `${url} ${title} ${description}`
    try { text += decodeURIComponent(url) } catch { /* only as it is written */ }
    return words.every(word => text.toLowerCase().includes(word))
  })
  const result = (entries: MapEntry[], loading?: Loading, limit = loading?.limit, left = loading?.left ?? 0, unchecked = 0): SiteMapResult => {
    const pages = search(tidy(entries))
    return {
      markdown: renderSiteMap(pages, home.href), pages, errors, sitemap: listed.length > 0 || site.isSitemap, complete: !limit, ...(limit && { limit }), left, unchecked,
      ...(loading?.unrendered && { unrendered: loading.unrendered }),
    }
  }
  const load = async (seeds: Seed[], also: CrawlOptions) => {
    const loading = await loadPages(site, seeds, follow, !listed.length, memory(undefined, false), { ...options, ...also })
    errors.push(...loading.errors)
    return loading
  }
  const start_ = { address: home.href }, seeds: Seed[] = [...listed.map(({ href }) => ({ address: href })), ...more]

  if (options.titles || !listed.length) {
    if (site.isSitemap && !seeds.length) return result([])
    // Following links could go on for ever, so there is an end even where the sitemap is long.
    const most = maxPages ?? (follow ? Math.max(50, 2 * seeds.length) : Math.max(1, seeds.length))
    const loading = await load(follow || !seeds.length ? [start_, ...seeds] : seeds, { maxPages: most })
    const entries: MapEntry[] = loading.found.map(({ url, title, description }) => ({ url, title, description })), there = new Set(entries.map(page => page.url))
    // What the sitemap lists stays in the list, also when it cannot be loaded.
    for (const { href } of listed) if (entries.length < most && !there.has(loading.resolve(href) ?? href)) entries.push({ url: href })
    return result(inOrderOf(listed, entries), loading)
  }

  // Without loading them all: what the sitemap lists, and what the first page links to.
  const all = new Set(listed.map(({ href }) => href))
  const loading = follow ? await load([start_], { depth: 0, maxPages: 1 }) : undefined
  for (const address of loading?.beyond ?? []) all.add(address)
  const linked = all.size
  for (const { address } of more) {
    const url = site.own(address)
    if (url && !NOT_A_PAGE.test(url.pathname) && site.matches(url)) all.add(url.href)
  }
  const entries = search([...all].map(url => ({ url })))
  return result(entries.slice(0, maxPages), undefined, entries.length > (maxPages ?? Infinity) ? 'pages' : undefined, Math.max(0, entries.length - (maxPages ?? Infinity)), all.size - linked)
}

/** `entries` with those of the sitemap first, as it has them. */
function inOrderOf(listed: URL[], entries: MapEntry[]): MapEntry[] {
  const place = new Map(listed.map(({ href }, i) => [href, i]))
  return entries.map((page, i) => ({ page, at: place.get(page.url) ?? listed.length + i })).sort((a, b) => a.at - b.at).map(({ page }) => page)
}
