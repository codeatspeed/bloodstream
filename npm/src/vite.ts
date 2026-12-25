// `bloodstream/vite`: Markdown from the development server, and Markdown files in the build.
import type { IncomingMessage, ServerResponse } from 'node:http'
import { resolve } from 'node:path'
import { type BloodstreamOptions, htmlToMarkdown } from 'bloodstream'
import { acceptsMarkdown, pageOf } from 'bloodstream/middleware'
import { convertDirectory, type DirectoryOptions } from './directory.js'

export interface VitePluginOptions extends DirectoryOptions {
  /** Answer `Accept: text/markdown` and `.md` addresses in `vite` and `vite preview`. Default: true. */
  serve?: boolean
  /** Write Markdown files after `vite build`. Default: true. */
  build?: boolean
}

type Handler = (req: IncomingMessage, res: ServerResponse, next: (error?: unknown) => void) => void
interface Server { middlewares: { use(handler: Handler): unknown } }
interface Config { root: string; command: string; build: { outDir: string; ssr?: unknown }; logger: { info(text: string): void } }
/** The parts of Vite's plugin type that this uses, so that the package does not depend on Vite. */
export interface BloodstreamVitePlugin {
  name: string
  config(): { optimizeDeps: { exclude: string[] } }
  configResolved(config: Config): void
  configureServer(server: Server): void
  configurePreviewServer(server: Server): void
  closeBundle: { order: 'post'; sequential: true; handler(this: unknown): Promise<void> }
}

/** Let the server make the HTML, and convert it on its way out. */
function serve(options: BloodstreamOptions): Handler {
  return (req, res, next) => {
    const [path = '/', query] = (req.url ?? '/').split('?'), page = pageOf(path)
    if ((req.method !== 'GET' && req.method !== 'HEAD') || (page === undefined && !acceptsMarkdown(req.headers.accept))) return next()
    // `/start.md?raw` and `/start.md?import` are modules, not pages.
    if (page !== undefined && (query !== undefined || req.headers['sec-fetch-dest'] === 'script')) return next()
    if (page !== undefined) req.url = page
    req.headers.accept = 'text/html'
    for (const name of ['accept-encoding', 'if-none-match', 'if-modified-since', 'range']) delete req.headers[name]

    const chunks: Buffer[] = [], { writeHead, write, end } = res
    let head: [status: number, reason?: unknown, headers?: unknown] | undefined
    const keep = (chunk: unknown, encoding: unknown) => {
      if (chunk && typeof chunk !== 'function') chunks.push(typeof chunk === 'string' ? Buffer.from(chunk, typeof encoding === 'string' ? encoding as BufferEncoding : 'utf8') : Buffer.from(chunk as Uint8Array))
    }
    res.writeHead = ((...args: [number, unknown?, unknown?]) => { head = args; return res }) as typeof writeHead
    res.write = ((chunk: unknown, encoding?: unknown, done?: unknown) => {
      keep(chunk, encoding)
      const callback = typeof encoding === 'function' ? encoding : done
      if (typeof callback === 'function') callback()
      return true
    }) as typeof write
    res.end = ((chunk?: unknown, encoding?: unknown, done?: unknown) => {
      keep(chunk, encoding)
      Object.assign(res, { writeHead, write, end })
      if (head) {
        const [status, reason, headers] = head
        res.statusCode = status
        const given = typeof reason === 'string' ? headers : reason
        if (Array.isArray(given)) for (let i = 0; i < given.length; i += 2) res.setHeader(String(given[i]), given[i + 1] as string)
        else for (const [name, value] of Object.entries(given ?? {})) if (value !== undefined) res.setHeader(name, value as string)
      }
      let body: Buffer | string = Buffer.concat(chunks)
      if (/^text\/html\b/.test(String(res.getHeader('content-type') ?? ''))) {
        body = htmlToMarkdown(body, options)
        for (const name of ['etag', 'last-modified', 'content-encoding']) res.removeHeader(name)
        res.setHeader('content-type', 'text/markdown; charset=utf-8')
        res.setHeader('vary', 'Accept')
        res.setHeader('content-length', Buffer.byteLength(body))
      }
      const callback = [chunk, encoding, done].find(x => typeof x === 'function') as (() => void) | undefined
      return end.call(res, body, 'utf8', callback)
    }) as typeof end
    next()
  }
}

export default function bloodstream(options: VitePluginOptions = {}): BloodstreamVitePlugin {
  const { serve: serves = true, build = true, ...rest } = options
  const all: DirectoryOptions = { minimal: true, frontmatter: true, ...rest }
  const { minimal, frontmatter, links, exclude, include } = all
  const handler = serve({ minimal, frontmatter, links, exclude, include })
  const install = (server: Server) => { if (serves) server.middlewares.use(handler) }
  let config: Config
  return {
    name: 'bloodstream',
    // Vite would move the JavaScript away from its .wasm file.
    config: () => ({ optimizeDeps: { exclude: ['bloodstream'] } }),
    configResolved(resolved) { config = resolved },
    configureServer: install,
    configurePreviewServer: install,
    closeBundle: {
      order: 'post',
      sequential: true,
      async handler() {
        const environment = (this as { environment?: { name: string } } | undefined)?.environment?.name ?? 'client'
        if (!build || config.command !== 'build' || config.build.ssr || environment !== 'client') return
        const pages = await convertDirectory(resolve(config.root, config.build.outDir), all)
        config.logger.info(`bloodstream: ${pages.length} ${pages.length === 1 ? 'page' : 'pages'} as Markdown`)
      },
    },
  }
}

export { bloodstream }
