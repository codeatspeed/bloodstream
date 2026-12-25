// `bloodstream/middleware`: the Markdown of a page for whoever asks for it, on the web's own Request and
// Response. A client asks with `Accept: text/markdown`, or with `.md` after the address.
import { type BloodstreamOptions, estimateTokens, htmlToMarkdown, streamHtmlToMarkdown } from 'bloodstream'

export interface MarkdownMiddlewareOptions extends BloodstreamOptions {
  /** Answer `/page.md` with the Markdown of `/page`. Default: true. */
  suffix?: boolean
  /**
   * Send the estimated size in tokens as `X-Markdown-Tokens`. Headers go first, so the page is then
   * converted as a whole and not streamed. Default: false.
   */
  tokens?: boolean
}

type Awaitable<T> = T | Promise<T>
export type Next = (request: Request) => Awaitable<Response>
/** What this uses of the context that Hono passes to its middleware. */
export interface HonoContext { req: { raw: Request }; res: Response }

export interface MarkdownMiddleware {
  (request: Request, next: Next): Promise<Response>
  (context: HonoContext, next: () => Promise<void>): Promise<void>
}

/** Quality that an `Accept` header gives to a type it names, or 0. */
function quality(accept: string, type: string): number {
  for (const part of accept.toLowerCase().split(',')) {
    const [name, ...params] = part.split(';').map(s => s.trim())
    if (name !== type) continue
    const q = params.find(p => p.startsWith('q='))
    return q ? Number(q.slice(2)) || 0 : 1
  }
  return 0
}

/** Whether an `Accept` header asks for Markdown, and does not like HTML better. */
export function acceptsMarkdown(accept: string | null | undefined): boolean {
  const q = quality(accept ?? '', 'text/markdown')
  return q > 0 && q >= quality(accept ?? '', 'text/html')
}

/** The address of the page behind an address that ends in `.md`, or undefined. */
export function pageOf(pathname: string): string | undefined {
  if (!pathname.endsWith('.md')) return undefined
  const page = pathname.slice(0, -3)
  return page.endsWith('/index') ? page.slice(0, -5) : page.endsWith('/') ? undefined : page
}

/** Whether this request asks for the Markdown of a page. */
export function wantsMarkdown(request: Request, options: { suffix?: boolean } = {}): boolean {
  if (request.method !== 'GET' && request.method !== 'HEAD') return false
  return acceptsMarkdown(request.headers.get('accept')) || (options.suffix !== false && pageOf(new URL(request.url).pathname) !== undefined)
}

const isHtml = (response: Response) => /^\s*(text\/html|application\/xhtml\+xml)\b/i.test(response.headers.get('content-type') ?? '')

function varyOnAccept(headers: Headers): void {
  const vary = headers.get('vary') ?? ''
  if (!/(^|,)\s*(accept|\*)\s*(,|$)/i.test(vary)) headers.set('vary', vary ? `${vary}, Accept` : 'Accept')
}

/** HTML that is not UTF-8, as text. */
function decoded(body: ReadableStream<Uint8Array>, contentType: string): ReadableStream<string | Uint8Array> {
  const charset = /charset\s*=\s*"?([^\s;"]+)/i.exec(contentType)?.[1] ?? 'utf-8'
  if (/^utf-?8$/i.test(charset)) return body
  let decoder: TextDecoder
  try { decoder = new TextDecoder(charset) } catch { return body }
  return body.pipeThrough(new TransformStream<Uint8Array, string>({
    transform(chunk, controller) { controller.enqueue(decoder.decode(chunk, { stream: true })) },
    flush(controller) { controller.enqueue(decoder.decode()) },
  }))
}

/** Turn an HTML response into a Markdown one. Any other response comes back as it is. */
export async function toMarkdownResponse(response: Response, options: MarkdownMiddlewareOptions = {}, method = 'GET'): Promise<Response> {
  if (!isHtml(response)) return response
  const headers = new Headers(response.headers), type = headers.get('content-type')!
  // These describe the HTML.
  for (const name of ['content-length', 'content-encoding', 'content-range', 'accept-ranges', 'content-md5', 'digest', 'etag', 'last-modified']) headers.delete(name)
  headers.set('content-type', 'text/markdown; charset=utf-8')
  varyOnAccept(headers)
  const init = { status: response.status, statusText: response.statusText, headers }
  if (method === 'HEAD' || !response.body) return new Response(null, init)
  const html = decoded(response.body, type)
  if (options.tokens) {
    const markdown = htmlToMarkdown(await new Response(asBytes(html)).text(), options)
    headers.set('x-markdown-tokens', String(estimateTokens(markdown)))
    return new Response(markdown, init)
  }
  return new Response(asBytes(streamHtmlToMarkdown(html, options)), init)
}

function asBytes(stream: ReadableStream<string | Uint8Array>): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder()
  return stream.pipeThrough(new TransformStream<string | Uint8Array, Uint8Array>({
    transform(chunk, controller) { controller.enqueue(typeof chunk === 'string' ? encoder.encode(chunk) : chunk) },
  }))
}

/** Tell caches that this address has two versions. */
function negotiated(response: Response): Response {
  if (!isHtml(response)) return response
  const copy = new Response(response.body, response)
  varyOnAccept(copy.headers)
  return copy
}

/**
 * A handler that answers with Markdown when the client asks for it. Call it as `(request, next)`, where
 * `next(request)` gives the HTML response, or pass it to Hono's `app.use`.
 */
export function createMarkdownMiddleware(options: MarkdownMiddlewareOptions = {}): MarkdownMiddleware {
  async function onRequest(request: Request, next: Next): Promise<Response> {
    if (!wantsMarkdown(request, options)) return negotiated(await next(request))
    const headers = new Headers(request.headers), url = new URL(request.url), page = options.suffix === false ? undefined : pageOf(url.pathname)
    // Otherwise a framework that calls this again for the page itself would never stop.
    headers.set('accept', 'text/html')
    // Those would be about the HTML.
    for (const name of ['if-none-match', 'if-modified-since', 'range']) headers.delete(name)
    if (page === undefined) return toMarkdownResponse(await next(new Request(request, { headers })), options, request.method)
    url.pathname = page
    const found = await next(new Request(new Request(url, request), { headers }))
    if (found.ok && isHtml(found)) return toMarkdownResponse(found, options, request.method)
    // There is no such page, so this must be a Markdown file.
    await found.body?.cancel()
    return next(request)
  }
  return (async (first: Request | HonoContext, next: Next | (() => Promise<void>)) => {
    if (!('req' in first)) return onRequest(first, next as Next)
    await (next as () => Promise<void>)()
    const { raw } = first.req
    // By now the route has been chosen, so `.md` addresses are left to the app.
    const response = acceptsMarkdown(raw.headers.get('accept')) && (raw.method === 'GET' || raw.method === 'HEAD')
      ? await toMarkdownResponse(first.res, options, raw.method) : negotiated(first.res)
    if (response === first.res) return
    // Hono merges the old headers into a new response unless the old one is dropped first.
    ;(first as { res: Response | undefined }).res = undefined
    first.res = response
  }) as MarkdownMiddleware
}
