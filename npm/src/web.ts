// Loading pages: with `fetch`, or in a browser with Playwright.
import { convert } from 'bloodstream'

export interface WebOptions {
  /** Milliseconds for one page. Default: 30,000. */
  timeout?: number
  /** Sent with every request to the site, and to no other: a cookie, `authorization`, `user-agent`. */
  headers?: Record<string, string>
  /**
   * Load pages in a browser, for sites that build themselves with scripts. Needs `playwright`. `'auto'` does this
   * only for pages that have almost no text without it, and does without where there is no Playwright.
   */
  playwright?: boolean | 'auto'
  /** With `playwright`: wait until this selector matches something. */
  waitFor?: string
  signal?: AbortSignal
}

export type Failures = { url: string; reason: string }[]
export type Get = (url: string, accept?: string, extra?: Record<string, string>) => Promise<Response>

/** What a server said about a version of a page, to ask later whether there is a newer one. */
export interface Validators { etag?: string; modified?: string }
export interface Loaded extends Validators {
  /** Address, after redirects. */
  url: string
  /** The page, or an empty string if it is `unchanged`. */
  html: string
  unchanged?: boolean
}
/** `text` is for a browser: how many characters to wait for, but not for long. */
export interface Loader { load(url: string, known?: Validators, text?: number): Promise<Loaded>; close(): Promise<void> }

const USER_AGENT = 'bloodstream-crawl (+https://github.com/codeatspeed/bloodstream)'
const HTML = 'text/html,application/xhtml+xml'
export const MAX_PAGE = 20_000_000

/** With or without `www.`, it is the same site. */
export const siteOf = (url: URL) => url.host.replace(/^www\./, '')

export const reasonOf = (error: unknown, timeout = 30_000) => error instanceof Error
  ? (error.name === 'TimeoutError' ? `no answer within ${timeout / 1000} s` : error.cause instanceof Error ? error.cause.message : error.message)
  : String(error)

export const sleep = (ms: number, signal?: AbortSignal) => new Promise<void>((done, fail) => {
  const timer = setTimeout(done, ms)
  signal?.addEventListener('abort', () => { clearTimeout(timer); fail(signal.reason) }, { once: true })
})

/** Whether the caller's headers, which may be secret, can go to `url`. */
const trusted = (url: URL, start: URL) => siteOf(url) === siteOf(start) && (url.protocol === 'https:' || start.protocol === 'http:')

export function client({ timeout = 30_000, headers, signal }: WebOptions, start: URL): Get {
  const once = async (url: string, accept: string, extra?: Record<string, string>): Promise<Response> => {
    const limit = AbortSignal.timeout(timeout), either = signal ? AbortSignal.any([signal, limit]) : limit
    const send = (to: string, redirect: RequestRedirect) => {
      const all = new Headers({ accept, 'user-agent': USER_AGENT, ...extra })
      if (headers && trusted(new URL(to), start)) for (const [name, value] of Object.entries(headers)) all.set(name, value)
      return fetch(to, { headers: all, redirect, signal: either })
    }
    if (!headers) return send(url, 'follow')
    // Followed by hand, so that the headers are not taken along to another site.
    for (let hops = 0; hops < 20; hops++) {
      const response = await send(url, 'manual'), location = response.headers.get('location')
      if (![301, 302, 303, 307, 308].includes(response.status) || !location) return response
      await response.body?.cancel()
      url = new URL(location, url).href
    }
    throw new Error('too many redirects')
  }
  return async (url, accept = HTML, extra) => {
    for (let attempt = 0; ; attempt++) {
      const response = await once(url, accept, extra)
      if ((response.status !== 429 && response.status !== 503) || attempt === 2) return response
      await response.body?.cancel()
      await sleep(Math.min(Number(response.headers.get('retry-after')) || 2 ** attempt, 30) * 1000, signal)
    }
  }
}

export async function readBody(response: Response, limit = MAX_PAGE): Promise<Uint8Array> {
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

async function refuse(response: Response, reason: string): Promise<never> {
  await response.body?.cancel()
  throw new Error(reason)
}

export function withFetch(get: Get, allowed: (url: string) => boolean): Loader {
  return {
    async load(url, known) {
      const extra: Record<string, string> = {}
      if (known?.etag) extra['if-none-match'] = known.etag
      if (known?.modified) extra['if-modified-since'] = known.modified
      const response = await get(url, HTML, extra), type = response.headers.get('content-type') ?? ''
      if (response.status === 304 && known) return { url: response.url || url, html: '', unchanged: true }
      if (!response.ok) await refuse(response, `HTTP ${response.status}`)
      if (!allowed(response.url || url)) await refuse(response, `redirects to ${response.url}`)
      if (!/html/i.test(type)) await refuse(response, `is ${type || 'of no type'}, not HTML`)
      return {
        url: response.url || url, html: decode(await readBody(response), type),
        etag: response.headers.get('etag') ?? undefined, modified: response.headers.get('last-modified') ?? undefined,
      }
    },
    async close() {},
  }
}

export const PLAYWRIGHT_HINT = 'playwright is not installed. Install it with: npm install playwright && npx playwright install chromium'

interface Route { request(): { headers(): Record<string, string> }; continue(options: object): Promise<void> }
interface Browser {
  newContext(options: object): Promise<{
    route(match: (url: URL) => boolean, handle: (route: Route) => Promise<void>): Promise<void>
    newPage(): Promise<{
      goto(url: string, options: object): Promise<{ ok(): boolean; status(): number } | null>
      waitForLoadState(state: string, options: object): Promise<void>
      waitForSelector(selector: string, options: object): Promise<unknown>
      waitForFunction(script: string, argument: undefined, options: object): Promise<unknown>
      content(): Promise<string>; url(): string; close(): Promise<void>
    }>
  }>
  close(): Promise<void>
}

export async function withPlaywright({ timeout = 30_000, headers, waitFor }: WebOptions, start: URL, allowed: (url: string) => boolean): Promise<Loader> {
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
  if (headers) {
    const own = Object.fromEntries(Object.entries(headers).map(([name, value]) => [name.toLowerCase(), value]))
    await context.route(url => trusted(url, start), route => route.continue({ headers: { ...route.request().headers(), ...own } }))
  }
  return {
    async load(url, _known, text) {
      const page = await context.newPage()
      try {
        const response = await page.goto(url, { waitUntil: 'load', timeout })
        if (response && !response.ok()) throw new Error(`HTTP ${response.status()}`)
        if (waitFor) await page.waitForSelector(waitFor, { timeout, state: 'attached' })
        // Many pages never go quiet; what is there after a while has to do.
        await page.waitForLoadState('networkidle', { timeout: Math.min(timeout, 5000) }).catch(() => {})
        if (text) await page.waitForFunction(`document.body.innerText.trim().length > ${text}`, undefined, { timeout: Math.min(timeout, 3000) }).catch(() => {})
        if (!allowed(page.url())) throw new Error(`redirects to ${page.url()}`)
        return { url: page.url(), html: await page.content() }
      } finally {
        await page.close()
      }
    },
    close: () => browser.close(),
  }
}

/** Load one page, wherever it redirects to. */
export async function fetchPage(address: string, options: WebOptions = {}): Promise<FetchedPage> {
  const start = new URL(address)
  if (!/^https?:$/.test(start.protocol)) throw new TypeError('the address must start with http:// or https://')
  const loader = options.playwright === true ? await withPlaywright(options, start, () => true) : withFetch(client(options, start), () => true)
  const renderer = options.playwright === 'auto' ? withRenderer(options, start, () => true) : undefined
  try {
    const loaded = await loader.load(start.href), { url, html } = await renderer?.complete(loaded) ?? loaded
    return { url, html, rendered: options.playwright === true || !!renderer?.rendered, ...(renderer?.problem && { problem: renderer.problem }) }
  } finally {
    await Promise.all([loader.close(), renderer?.close()])
  }
}

export interface FetchedPage {
  /** Address, after redirects. */
  url: string
  html: string
  /** Whether a browser made it. */
  rendered: boolean
  /** The page has almost no text without its scripts, and this is why no browser could be used. */
  problem?: string
}

/** Pages with less text than this, in characters, may be waiting for their scripts. */
const LITTLE = 200

/** Loads pages again in a browser where they have almost no text without their scripts. It starts when the first one does. */
export function withRenderer(options: WebOptions, start: URL, allowed: (url: string) => boolean) {
  const textOf = (html: string) => convert(html, { links: false }).markdown.trim().length
  const links = (html: string) => html.split(/<a\s/i).length
  let browser: Promise<Loader | undefined> | undefined, tries = 0
  const renderer = {
    /** Pages that a browser made. */
    rendered: 0,
    /** Pages that needed one, where there was none. */
    missed: 0,
    /** Why there was none. */
    problem: undefined as string | undefined,
    /** With `menu`, a page also needs a browser if it has text and no links. */
    async complete(loaded: Loaded, menu = false): Promise<Loaded> {
      if (loaded.unchanged || !/<script[\s>]/i.test(loaded.html)) return loaded
      const before = textOf(loaded.html)
      // On some sites pages are just short.
      if ((before >= LITTLE && !menu) || (tries >= 3 && !renderer.rendered)) return loaded
      browser ??= withPlaywright(options, start, allowed).catch((error: Error) => {
        renderer.problem = error.message.split('\n')[0]
        return undefined
      })
      const loader = await browser
      if (!loader) {
        renderer.missed++
        return loaded
      }
      tries++
      try {
        const shown = await loader.load(loaded.url, undefined, LITTLE)
        if (textOf(shown.html) < before + 50 && !(menu && links(shown.html) > links(loaded.html))) return loaded
        renderer.rendered++
        return shown
      } catch {
        options.signal?.throwIfAborted()
        return loaded
      }
    },
    close: async () => { await (await browser)?.close() },
  }
  return renderer
}
