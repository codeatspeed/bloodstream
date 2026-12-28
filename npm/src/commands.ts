// The commands that load pages from the web: `crawl` and `sitemap`. The native program has neither.
import { type FileHandle, mkdir, open, writeFile } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { type CrawledPage, type CrawlResult, crawlSite, siteMap, type SiteMapResult, type SiteOptions } from 'bloodstream/crawl'
import { progress } from './progress.js'
import { openStore } from './store.js'

declare const VERSION: string

const LOADING = `  --include GLOB      only these paths, as in '/docs/**'; may be repeated
  --exclude GLOB      not these paths; may be repeated
  --subdomains        pages on subdomains too, such as docs.example.com
  --common-crawl      look for pages in the index of commoncrawl.org too, which
                      learns the name of the site
  --sitemap-only      only pages in the sitemap; do not follow links
  --no-sitemap        only follow links; do not look for a sitemap
  --depth N           at most N clicks from the start or from the sitemap
  --concurrency N     pages to load at the same time (default: 8)
  --delay SECONDS     wait between pages; robots.txt can ask for more
  --header 'N: V'     send this header to the site, such as a cookie; may be repeated
  --playwright        load all pages in a browser. Without it, only those that
                      have almost no text, if Playwright is installed
  --no-playwright     never use a browser
  --wait-for SELECTOR with --playwright: wait until this is on the page
  --quiet             do not show how far it is
  -h, --help          show this help
`

const CRAWL_HELP = `usage: bloodstream crawl <URL> [OPTIONS]

Convert the pages of a site. They come from its sitemap and from its links. URL
can also be a sitemap or a feed, and then only the pages in it are used.
robots.txt is respected. A crawl that is interrupted goes on where it was when
you run the same command again within a day.

What to write; - as FILE is stdout:
  --out DIR           a file for each page, with llms.txt and llms-full.txt
                      (default: a directory with the name of the host)
  --single FILE       all pages in one document with a table of contents
  --jsonl FILE        one JSON object for each page, one on each line
  --images            save the images too, and link to them
  --absolute-links    let links in the files of --out lead to the site, not to
                      the files of other pages
  --update            load only what changed since the last --update in --out
  --restart           do not go on with a crawl that was interrupted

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
folder, with a table of contents. They come from its sitemap and from the links
of the first page, or from the links of all pages where it has no sitemap. URL
can also be a sitemap or a feed, and then only the pages in it are listed.
robots.txt is respected.
  -o, --output FILE   write to FILE instead of stdout
  --titles            load every page for its title, description and links;
                      without it, names are made from the addresses
  --search WORDS      only pages with all of these words in address or title
  --max-pages N       default: all, or 50 when following links; with --titles
                      twice as many as the sitemap lists
${LOADING}`

/** What the user did wrong (2), or what went wrong (1). */
export class Failure extends Error { constructor(message: string, readonly code: number) { super(message) } }

export async function print(text: string): Promise<void> {
  await new Promise<void>((done, fail) => process.stdout.write(text, error => error ? fail(error) : done()))
}

const text = { type: 'string' as const }, flag = { type: 'boolean' as const }, texts = { ...text, multiple: true as const }
const help = { ...flag, short: 'h' }
/** What `crawl` and `sitemap` have in common. */
const SITE = {
  'max-pages': text, concurrency: text, depth: text, delay: text, include: texts, exclude: texts, header: texts, subdomains: flag, 'common-crawl': flag,
  playwright: flag, 'no-playwright': flag, 'wait-for': text, 'no-sitemap': flag, 'sitemap-only': flag, quiet: flag, help,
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
  subdomains?: boolean; 'common-crawl'?: boolean; playwright?: boolean; 'no-playwright'?: boolean; 'wait-for'?: string
  'no-sitemap'?: boolean; 'sitemap-only'?: boolean
}

function siteOptions(values: SiteValues): SiteOptions & { maxPages?: number } {
  if (values.delay !== undefined && !/^\d+(\.\d+)?$/.test(values.delay)) throw new Failure('--delay needs a number of seconds', 2)
  if (values['wait-for'] !== undefined && !values.playwright) throw new Failure('--wait-for needs --playwright', 2)
  for (const [a, b] of [['playwright', 'no-playwright'], ['sitemap-only', 'no-sitemap']] as const) if (values[a] && values[b]) throw new Failure(`--${a} and --${b} do not go together`, 2)
  return {
    maxPages: whole('max-pages', values['max-pages']),
    concurrency: whole('concurrency', values.concurrency),
    depth: whole('depth', values.depth, 0),
    delay: values.delay === undefined ? undefined : Number(values.delay),
    include: values.include,
    exclude: values.exclude,
    headers: parseHeaders(values.header),
    subdomains: values.subdomains,
    commonCrawl: values['common-crawl'],
    playwright: values.playwright || (!values['no-playwright'] && 'auto'),
    waitFor: values['wait-for'],
    sitemap: values['sitemap-only'] ? 'only' : !values['no-sitemap'],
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

async function write(file: string, content: string | Uint8Array): Promise<void> {
  if (file === '-') return print(content as string)
  try {
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, content)
  } catch { throw new Failure(`cannot write ${file}`, 1) }
}

/** A file that is written in parts. It is only opened when the first one comes. */
function parts(file: string) {
  let handle: FileHandle | undefined
  return {
    async write(part: string) {
      if (file === '-') return print(part)
      try {
        if (!handle) {
          await mkdir(dirname(file), { recursive: true })
          handle = await open(file, 'w')
        }
        await handle.writeFile(part)
      } catch { throw new Failure(`cannot write ${file}`, 1) }
    },
    close: () => handle?.close(),
  }
}

const counted = (n: number, one: string) => `${n.toLocaleString('en')} ${one}${n === 1 ? '' : one.endsWith('s') ? 'es' : 's'}`

/** Whether that was everything, and if not, how to get more. */
function completeness({ limit, left, errors }: Pick<CrawlResult, 'limit' | 'left' | 'errors'>): string {
  const more = left ? `at least ${counted(left, 'more page')} ${left === 1 ? 'was' : 'were'} found and left out` : 'there may be more'
  if (limit === 'pages') return `not complete: ${more} (--max-pages)`
  if (limit === 'tokens') return `not complete: ${more} (--max-tokens)`
  if (limit === 'depth') return `not complete: ${more} (--depth)`
  return errors.length ? `complete, except for ${counted(errors.length, 'address')} that could not be loaded` : 'complete: no page that was found is left out'
}

const browserHint = ({ unrendered }: Pick<CrawlResult, 'unrendered'>) => unrendered
  ? `${counted(unrendered.pages, 'page')} had almost no text, perhaps because ${unrendered.pages === 1 ? 'it needs' : 'they need'} scripts: ${unrendered.reason}`
  : undefined

export async function sitemap(args: string[]): Promise<void> {
  const { values, positionals } = understand('sitemap', () => parseArgs({
    args, allowPositionals: true, options: { ...SITE, output: { ...text, short: 'o' }, titles: flag, search: text },
  }))
  if (values.help) return print(SITEMAP_HELP)
  const address = siteAddress('sitemap', positionals), options = siteOptions(values), line = progress(values.quiet)
  let result: SiteMapResult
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
    line.stop()
  }
  const { markdown, pages, unchecked } = result
  // Not part of the document, but whoever reads it should know that it may not be complete.
  const hint = browserHint(result)
  if (hint) line.say(hint)
  if (!pages.length) throw new Failure('found no pages', 1)
  if (!result.sitemap) line.say('no sitemap lists these pages; they were found by following links')
  if (result.limit) line.say(completeness(result))
  if (unchecked) line.say(`${counted(unchecked, 'page')} ${unchecked === 1 ? 'is' : 'are'} only known from Common Crawl and may be gone; --titles checks that`)
  await write(values.output ?? '-', markdown)
  if (values.output !== undefined && values.output !== '-') await print(`wrote ${counted(pages.length, 'link')} to ${values.output}\n`)
}

export async function crawl(args: string[]): Promise<void> {
  const { values, positionals } = understand('crawl', () => parseArgs({
    args, allowPositionals: true,
    options: {
      ...SITE, out: text, single: text, jsonl: text, images: flag, 'absolute-links': flag, update: flag, restart: flag,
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

  const minimal = values.minimal, links = !values['no-links'], line = progress(values.quiet)
  // Next to what is written. Where that is only stdout, there is no place for it.
  const file = [single, jsonl].find(name => name !== undefined && name !== '-')
  const state = files ? join(out, '.bloodstream.jsonl') : file && join(dirname(resolve(file)), `.${basename(file)}.bloodstream.jsonl`)
  const made = JSON.stringify([VERSION, address, !!minimal, links, shared.include, shared.exclude, shared.subdomains, shared.playwright, shared.sitemap])
  const store = state ? await openStore(state, made, { update: !!values.update, restart: !!values.restart, images }) : undefined
  if (store?.resumed) line.say(`going on with a crawl that was interrupted: ${counted(store.resumed, 'page')} ${store.resumed === 1 ? 'is' : 'are'} there already (--restart to begin again)`)

  const stop = new AbortController(), interrupt = () => stop.abort()
  process.once('SIGINT', interrupt).once('SIGTERM', interrupt)
  const full = files ? parts(join(out, 'llms-full.txt')) : undefined, whole_ = single !== undefined ? parts(single) : undefined, lines = jsonl !== undefined ? parts(jsonl) : undefined
  let result: CrawlResult
  try {
    result = await crawlSite(address, {
      ...shared, minimal, links, maxTokens, store,
      signal: stop.signal,
      stripRepeated: values['strip-repeated'],
      single: single !== undefined,
      localLinks: files && !values['absolute-links'],
      onImage: values.images ? (path, bytes) => write(join(images, path), bytes) : undefined,
      async onPage(page: CrawledPage) {
        const { url, title, description, tokens, markdown } = page
        if (files) await write(join(out, page.path), (values.frontmatter ? page.frontmatter : '') + (page.local ?? markdown))
        await lines?.write(`${JSON.stringify({ url, title, description, tokens, markdown })}\n`)
      },
      onText: (document, part) => (document === 'full' ? full : whole_)?.write(part),
      onProgress: line.show,
      onError: (url, reason) => line.say(`skipped ${url}: ${reason}`),
    })
    if (result.pages.length) {
      if (files) await write(join(out, 'llms.txt'), result.llmsTxt)
      await store?.finish(!!values.update)
    } else await store?.close()
  } catch (error) {
    line.stop()
    await store?.close()
    const again = store?.size() ? `. ${counted(store.size(), 'page')} ${store.size() === 1 ? 'is' : 'are'} kept: run the same command again to go on` : ''
    if (stop.signal.aborted) throw new Failure(`interrupted${again}`, 130)
    const failure = error instanceof Failure ? error : webFailure(error, address)
    throw new Failure(failure.message + again, failure.code)
  } finally {
    line.stop()
    process.off('SIGINT', interrupt).off('SIGTERM', interrupt)
    await Promise.all([full?.close(), whole_?.close(), lines?.close()])
  }
  const { pages } = result, tokens = pages.reduce((n, page) => n + page.tokens, 0), hint = browserHint(result)
  if (hint) line.say(hint)
  if (!pages.length) throw new Failure(result.limit === 'tokens' ? `no page fits in ${maxTokens} tokens` : 'found no pages', 1)

  const report: string[] = []
  if (files) {
    if (values.update) {
      const of = (change: string) => pages.filter(page => page.change === change).length
      report.push(`${of('new')} new, ${of('changed')} changed, ${of('unchanged')} unchanged`)
      // The files stay: they may have been edited, and the site may only be broken for now.
      for (const url of result.gone) report.push(`no longer on the site, and its file is left as it is: ${url}`)
    }
    report.push(`wrote ${counted(pages.length, 'page')}, llms.txt and llms-full.txt to ${out} (about ${counted(tokens, 'token')})`)
  }
  if (single !== undefined) report.push(`wrote ${counted(pages.length, 'page')} to ${single} (about ${counted(tokens, 'token')})`)
  if (jsonl !== undefined) report.push(`wrote ${counted(pages.length, 'page')} to ${jsonl}`)
  if (values.images) report.push(`saved ${counted(result.images, 'image')} in ${join(images, 'images')}`)
  if (result.rendered) report.push(`${counted(result.rendered, 'page')} needed a browser`)
  if (result.merged) report.push(`left out ${counted(result.merged, 'duplicate page')}`)
  report.push(completeness(result))
  if (maxTokens !== undefined) report.unshift(...pages.map(page => `${page.tokens.toLocaleString('en').padStart(9)}  ${page.url}`))
  const said = `${report.join('\n')}\n`
  if (single === '-' || jsonl === '-') process.stderr.write(said)
  else await print(said)
}
