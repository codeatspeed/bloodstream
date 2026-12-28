// The commands that load pages from the web: `crawl`, `sitemap` and `mcp`. The native program has none of them.
import { existsSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { type CrawlCache, type CrawlResult, crawlSite, siteMap, type SiteOptions } from 'bloodstream/crawl'
import { serve } from './mcp.js'

declare const VERSION: string

const LOADING = `  --include GLOB      only these paths, as in '/docs/**'; may be repeated
  --exclude GLOB      not these paths; may be repeated
  --depth N           when following links: at most N clicks from the start
  --no-sitemap        follow links even if there is a sitemap
  --concurrency N     pages to load at the same time (default: 8)
  --delay SECONDS     wait between pages; robots.txt can ask for more
  --header 'N: V'     send this header to the site, such as a cookie; may be repeated
  --playwright        load pages in a browser, for sites that need scripts
  --wait-for SELECTOR with --playwright: wait until this is on the page
  -h, --help          show this help
`

const CRAWL_HELP = `usage: bloodstream crawl <URL> [OPTIONS]

Convert the pages of a site. They come from its sitemap, or from its links where
it has none. URL can also be a sitemap or a feed. robots.txt is respected.

What to write; - as FILE is stdout:
  --out DIR           a file for each page, with llms.txt and llms-full.txt
                      (default: a directory with the name of the host)
  --single FILE       all pages in one document with a table of contents
  --jsonl FILE        one JSON object for each page, one on each line
  --images            save the images too, and link to them
  --absolute-links    let links in the files of --out lead to the site, not to
                      the files of other pages
  --update            load only what changed since the last --update in --out

What to keep:
  --minimal           drop page chrome and minimise LLM tokens
  --strip-repeated    drop the header and footer that most pages share
  --no-links          write only the text of links and the descriptions of images
  --frontmatter       start every page with YAML from its title and meta tags

What to load:
  --max-pages N       default: 50
  --max-tokens N      stop at about N tokens for all pages, and show those of each
${LOADING}`

const SITEMAP_HELP = `usage: bloodstream sitemap <URL> [OPTIONS]

Write one Markdown document with a link to every page of a site, grouped by
folder, with a table of contents. URL is a sitemap, a feed, or any page of the
site. Where there is no sitemap, it follows links. robots.txt is respected.
  -o, --output FILE   write to FILE instead of stdout
  --titles            load every page for its title and description; without it,
                      names are made from the addresses
  --search WORDS      only pages with all of these words in address or title
  --max-pages N       default: all in the sitemap, or 50 when following links
${LOADING}`

const MCP_HELP = `usage: bloodstream mcp [OPTIONS]

A Model Context Protocol server on stdin and stdout, with which agents can read
pages, list the pages of a site, and find buttons and form fields. For example:
  claude mcp add bloodstream -- npx -y bloodstream mcp
It can load every address that this computer can, also in the local network.
  --header 'N: V'     send this header to every site, such as a user-agent; may
                      be repeated
  --playwright        load pages in a browser, for sites that need scripts
  -h, --help          show this help
`

/** What the user did wrong (2), or what went wrong (1). */
export class Failure extends Error { constructor(message: string, readonly code: number) { super(message) } }

export async function print(text: string): Promise<void> {
  await new Promise<void>((done, fail) => process.stdout.write(text, error => error ? fail(error) : done()))
}

const text = { type: 'string' as const }, flag = { type: 'boolean' as const }, texts = { ...text, multiple: true as const }
const help = { ...flag, short: 'h' }
/** What `crawl` and `sitemap` have in common. */
const SITE = {
  'max-pages': text, concurrency: text, depth: text, delay: text, include: texts, exclude: texts, header: texts,
  playwright: flag, 'wait-for': text, 'no-sitemap': flag, help,
}

/** `parseArgs`, with an error that says which command it was. */
function understand<T>(command: string, parse: () => T): T {
  try { return parse() } catch (error) { throw new Failure(`${(error as Error).message} (try ${command} --help)`, 2) }
}

function whole(name: string, value: string | undefined, least = 1): number | undefined {
  if (value !== undefined && (!/^\d+$/.test(value) || Number(value) < least)) throw new Failure(`--${name} needs a ${least ? 'positive ' : ''}whole number`, 2)
  return value === undefined ? undefined : Number(value)
}

export function parseHeaders(given: string[] | undefined): Record<string, string> | undefined {
  if (!given) return
  const headers: Record<string, string> = {}
  for (const header of given) {
    const [, name, value] = /^([\w!#$%&'*+.^`|~-]+)\s*:\s*(\S.*)$/.exec(header) ?? []
    if (!name) throw new Failure('--header needs a name and a value, as in \'cookie: a=b\'', 2)
    headers[name] = value
  }
  return headers
}

interface SiteValues {
  'max-pages'?: string; concurrency?: string; depth?: string; delay?: string; include?: string[]; exclude?: string[]; header?: string[]
  playwright?: boolean; 'wait-for'?: string; 'no-sitemap'?: boolean
}

function siteOptions(values: SiteValues): SiteOptions & { maxPages?: number } {
  if (values.delay !== undefined && !/^\d+(\.\d+)?$/.test(values.delay)) throw new Failure('--delay needs a number of seconds', 2)
  if (values['wait-for'] !== undefined && !values.playwright) throw new Failure('--wait-for needs --playwright', 2)
  return {
    maxPages: whole('max-pages', values['max-pages']),
    concurrency: whole('concurrency', values.concurrency),
    depth: whole('depth', values.depth, 0),
    delay: values.delay === undefined ? undefined : Number(values.delay),
    include: values.include,
    exclude: values.exclude,
    headers: parseHeaders(values.header),
    playwright: values.playwright,
    waitFor: values['wait-for'],
    sitemap: !values['no-sitemap'],
  }
}

function siteAddress(command: string, positionals: string[]): string {
  if (positionals.length !== 1) throw new Failure(`${command} needs one address (try ${command} --help)`, 2)
  const address = /^[a-z][a-z\d+.-]*:\/\//i.test(positionals[0]) ? positionals[0] : `https://${positionals[0]}`
  if (!URL.canParse(address)) throw new Failure(`${positionals[0]} is not an address`, 2)
  return address
}

export function webFailure(error: unknown, address: string): Failure {
  const { cause, message } = error as Error
  return new Failure(cause instanceof Error ? `cannot reach ${address}: ${cause.message || (cause as NodeJS.ErrnoException).code}` : message, 1)
}

/** One line on the terminal that says how far it is. Nothing where stderr goes to a file or another program. */
function progressLine() {
  const { stderr } = process, on = stderr.isTTY
  const clear = () => { if (on) stderr.write('\r\u001b[K') }
  return {
    clear,
    show({ done, total, url }: { done: number; total: number; url: string }) {
      if (!on) return
      const line = `${done}/${total}  ${url}`
      stderr.write(`\r\u001b[K${line.slice(0, Math.max(10, (stderr.columns ?? 80) - 1))}`)
    },
    /** A message that stays. */
    say(line: string) {
      clear()
      console.error(line)
    },
  }
}

async function write(file: string, content: string | Uint8Array): Promise<void> {
  if (file === '-') return print(content as string)
  try {
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, content)
  } catch { throw new Failure(`cannot write ${file}`, 1) }
}

const counted = (n: number, one: string) => `${n.toLocaleString('en')} ${one}${n === 1 ? '' : 's'}`

export async function sitemap(args: string[]): Promise<void> {
  const { values, positionals } = understand('sitemap', () => parseArgs({
    args, allowPositionals: true, options: { ...SITE, output: { ...text, short: 'o' }, titles: flag, search: text },
  }))
  if (values.help) return print(SITEMAP_HELP)
  const address = siteAddress('sitemap', positionals), options = siteOptions(values), line = progressLine()
  let result
  try {
    result = await siteMap(address, {
      ...options,
      titles: values.titles,
      search: values.search,
      onProgress: line.show,
      onError: (url, reason) => line.say(`could not read ${url}: ${reason}`),
    })
  } catch (error) {
    throw webFailure(error, address)
  } finally {
    line.clear()
  }
  const { markdown, pages } = result
  if (!pages.length) throw new Failure('found no pages', 1)
  // Not part of the document, but whoever reads it should know that it may not be complete.
  if (!result.sitemap) console.error(`no sitemap lists these pages; they were found by following links, up to ${options.maxPages ?? 50} (--max-pages)`)
  await write(values.output ?? '-', markdown)
  if (values.output !== undefined && values.output !== '-') await print(`wrote ${counted(pages.length, 'link')} to ${values.output}\n`)
}

const STATE = '.bloodstream.json'

/** What the last `--update` left in `out`, if it was made with the same `options`. */
async function readState(out: string, options: string): Promise<CrawlCache> {
  const none = { pages: new Map(), images: new Map() }
  let file
  try { file = await readFile(join(out, STATE), 'utf8') } catch { return none }
  try {
    const state = JSON.parse(file)
    if (state.options !== options) return none
    return { pages: new Map(state.pages), images: new Map((state.images as [string, string][]).filter(([, path]) => existsSync(join(out, path)))) }
  } catch {
    console.error(`${join(out, STATE)} cannot be read, so all pages are loaded again`)
    return none
  }
}

export async function crawl(args: string[]): Promise<void> {
  const { values, positionals } = understand('crawl', () => parseArgs({
    args, allowPositionals: true,
    options: {
      ...SITE, out: text, single: text, jsonl: text, images: flag, 'absolute-links': flag, update: flag,
      minimal: flag, 'strip-repeated': flag, 'no-links': flag, frontmatter: flag, 'max-tokens': text,
    },
  }))
  if (values.help) return print(CRAWL_HELP)
  const address = siteAddress('crawl', positionals), shared = siteOptions(values), maxTokens = whole('max-tokens', values['max-tokens'])
  const { single, jsonl } = values, files = values.out !== undefined || (single === undefined && jsonl === undefined)
  if (values.images && files && single !== undefined) throw new Failure('--images works with --out or with --single, not with both', 2)
  if (values.images && !files && (single === undefined || single === '-')) throw new Failure('--images needs --out or --single FILE', 2)
  if (values.update && !files) throw new Failure('--update needs --out', 2)
  if (single === '-' && jsonl === '-') throw new Failure('only one of --single and --jsonl can go to stdout', 2)
  const out = resolve(values.out ?? new URL(address).hostname), images = files ? out : dirname(resolve(single ?? '.'))

  const minimal = values.minimal, links = !values['no-links'], line = progressLine()
  const made = JSON.stringify([VERSION, address, !!minimal, links, shared.include, shared.exclude]), cache = values.update ? await readState(out, made) : undefined
  let result: CrawlResult
  try {
    result = await crawlSite(address, {
      ...shared, minimal, links, maxTokens, cache,
      stripRepeated: values['strip-repeated'],
      single: single !== undefined,
      localLinks: files && !values['absolute-links'],
      onImage: values.images ? (path, bytes) => write(join(images, path), bytes) : undefined,
      onProgress: line.show,
      onError: (url, reason) => line.say(`skipped ${url}: ${reason}`),
    })
  } catch (error) {
    throw error instanceof Failure ? error : webFailure(error, address)
  } finally {
    line.clear()
  }
  const { pages } = result, tokens = pages.reduce((n, page) => n + page.tokens, 0)
  if (!pages.length) throw new Failure(result.cache.pages.size ? `no page fits in ${maxTokens} tokens` : 'found no pages', 1)

  const report: string[] = []
  if (files) {
    for (const page of pages) await write(join(out, page.path), (values.frontmatter ? page.frontmatter : '') + (page.local ?? page.markdown))
    await write(join(out, 'llms.txt'), result.llmsTxt)
    await write(join(out, 'llms-full.txt'), result.llmsFullTxt)
    if (cache) {
      await write(join(out, STATE), JSON.stringify({ options: made, pages: [...result.cache.pages], images: [...result.cache.images] }))
      const of = (change: string) => pages.filter(page => page.change === change).length
      report.push(`${of('new')} new, ${of('changed')} changed, ${of('unchanged')} unchanged`)
      // The files stay: they may have been edited, and the site may only be broken for now.
      for (const url of result.gone) report.push(`no longer on the site, and its file is left as it is: ${url}`)
    }
    report.push(`wrote ${counted(pages.length, 'page')}, llms.txt and llms-full.txt to ${out} (about ${counted(tokens, 'token')})`)
  }
  if (single !== undefined) {
    await write(single, result.single!)
    report.push(`wrote ${counted(pages.length, 'page')} to ${single} (about ${counted(tokens, 'token')})`)
  }
  if (jsonl !== undefined) {
    await write(jsonl, pages.map(({ url, title, description, tokens, markdown }) => `${JSON.stringify({ url, title, description, tokens, markdown })}\n`).join(''))
    report.push(`wrote ${counted(pages.length, 'page')} to ${jsonl}`)
  }
  if (values.images) report.push(`saved ${counted(result.cache.images.size, 'image')} in ${join(images, 'images')}`)
  if (maxTokens !== undefined) report.unshift(...pages.map(page => `${page.tokens.toLocaleString('en').padStart(9)}  ${page.url}`))
  const said = `${report.join('\n')}\n`
  if (single === '-' || jsonl === '-') process.stderr.write(said)
  else await print(said)
}

export async function mcp(args: string[]): Promise<void> {
  const { values } = understand('mcp', () => parseArgs({ args, options: { header: texts, playwright: flag, help } }))
  if (values.help) return print(MCP_HELP)
  await serve(VERSION, { headers: parseHeaders(values.header), playwright: values.playwright })
}

