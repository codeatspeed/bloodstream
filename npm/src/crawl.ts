// `bloodstream/crawl`: every page of a site as Markdown. Uses `fetch`; Playwright only when asked to.
import { type BloodstreamOptions, convert, generateLlmsTxt } from 'bloodstream'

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

const AGENT = 'bloodstream', USER_AGENT = 'bloodstream-crawl (+https://github.com/codeatspeed/bloodstream)'
const MAX_PAGE = 20_000_000, MAX_SITEMAPS = 50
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

async function readBody(response: Response): Promise<Uint8Array> {
  const parts: Uint8Array[] = [], reader = response.body?.getReader()
  let size = 0
  while (reader) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.length
    if (size > MAX_PAGE) {
      await reader.cancel()
      throw new Error(`larger than ${MAX_PAGE / 1e6} MB`)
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

/** Convert the pages of a site. They come from its sitemap, or from its links where it has none. */
export async function crawlSite(start: string, options: CrawlOptions = {}): Promise<CrawlResult> {
  const { maxPages = 50, timeout = 30_000, signal, minimal, links, drop, keep } = options
  if (!Number.isInteger(maxPages) || maxPages < 1) throw new TypeError('maxPages must be a positive whole number')
  if (options.concurrency !== undefined && (!Number.isInteger(options.concurrency) || options.concurrency < 1)) throw new TypeError('concurrency must be a positive whole number')
  const first = normal(start)
  if (!/^https?:$/.test(first.protocol)) throw new TypeError('the address must start with http:// or https://')

  const get = async (url: string, accept = 'text/html,application/xhtml+xml'): Promise<Response> => {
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

  const answer = await get(`${origin}/robots.txt`, 'text/plain')
  // As the standard asks: no file means no rules, and a broken server means stay out.
  if (answer.status >= 500) throw new Error(`${origin}/robots.txt answers with HTTP ${answer.status}, so it is not clear what may be crawled`)
  const robots = parseRobots(answer.ok && !/html/i.test(answer.headers.get('content-type') ?? '') ? await answer.text() : '')

  const wanted = (options.include ?? []).map(glob), unwanted = (options.exclude ?? []).map(glob)
  const inScope = (url: URL) => url.origin === origin && !NOT_A_PAGE.test(url.pathname) && robots.allows(url)
  const matches = (url: URL) => (!wanted.length || wanted.some(r => r.test(url.pathname))) && !unwanted.some(r => r.test(url.pathname))
  if (!robots.allows(home)) throw new Error(`robots.txt does not allow ${home.href}`)

  const queue: URL[] = [], seen = new Set<string>()
  const add = (address: string) => {
    let url: URL
    try { url = normal(address) } catch { return }
    if (seen.has(url.href) || !inScope(url)) return
    seen.add(url.href)
    queue.push(url)
  }
  add(home.href)
  const listed = await fromSitemaps(robots.sitemaps.length ? robots.sitemaps : [`${origin}/sitemap.xml`], origin, get)
  const pagesListed = listed.filter((address) => { try { const url = normal(address); return inScope(url) && matches(url) } catch { return false } })
  for (const address of pagesListed) add(address)
  const follow = pagesListed.length === 0

  const loader = options.playwright
    ? await withPlaywright(timeout, url => new URL(url).origin === origin)
    : withFetch(get, url => new URL(url).origin === origin)
  const found = new Map<number, Omit<CrawledPage, 'path'>>(), done = new Set<string>(), failed = new Map<number, CrawlResult['errors'][number]>()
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
        found.set(index, { url: at.href, markdown, frontmatter, title: title || og.title || '', description: description || og.description || '' })
      } catch (error) {
        signal?.throwIfAborted()
        const reason = error instanceof Error ? (error.name === 'TimeoutError' ? `no answer within ${timeout / 1000} s` : error.cause instanceof Error ? error.cause.message : error.message) : String(error)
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
  const errors = inOrder(failed), taken = new Set(['llms.txt', 'llms-full.txt'])
  // In the order they were found, whichever answered first.
  const pages = inOrder(found).slice(0, maxPages).map(page => ({ ...page, path: filePath(new URL(page.url), taken) }))
  for (const page of pages) options.onPage?.(page)
  return {
    pages,
    errors,
    ...generateLlmsTxt(pages.map(({ path, ...page }) => ({ ...page, url: path })), pages[0] && { title: pages[0].title || home.host, description: pages[0].description }),
  }
}

/** The pages that sitemaps list, in order. */
async function fromSitemaps(maps: string[], origin: string, get: (url: string, accept: string) => Promise<Response>): Promise<string[]> {
  const queue = [...maps], seen = new Set<string>(), pages: string[] = []
  while (queue.length && seen.size < MAX_SITEMAPS) {
    const address = queue.shift()!
    try {
      const url = new URL(address, origin).href
      if (seen.has(url)) continue
      seen.add(url)
      const response = await get(url, 'application/xml,text/xml')
      if (!response.ok) { await response.body?.cancel(); continue }
      let bytes = await readBody(response)
      if (bytes[0] === 0x1f && bytes[1] === 0x8b) {
        bytes = await readBody(new Response(new Blob([bytes as BlobPart]).stream().pipeThrough(new DecompressionStream('gzip'))))
      }
      const xml = new TextDecoder().decode(bytes)
      const locations = [...xml.matchAll(/<(?:\w+:)?loc>\s*(?:<!\[CDATA\[)?\s*([^<\]]*?)\s*(?:\]\]>)?\s*<\/(?:\w+:)?loc>/gi)].map(m => entities(m[1]))
      if (/<(?:\w+:)?sitemapindex[\s>]/i.test(xml)) queue.push(...locations)
      else if (/<(?:\w+:)?urlset[\s>]/i.test(xml)) pages.push(...locations)
    } catch { /* one sitemap less */ }
  }
  return pages
}
