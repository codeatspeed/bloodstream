// The command line without the native program: the same options, output and exit codes, on top of the
// WASM module. And `crawl`, which only exists here. test/parity/cli.test.mjs compares the two.
import { createReadStream } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { type BloodstreamOptions, convert, estimateTokens, interact, splitMarkdown, StreamConverter } from 'bloodstream'
import { crawlSite } from 'bloodstream/crawl'
import { convertDirectory } from './directory.js'

declare const VERSION: string
declare const HELP: string

const CRAWL_HELP = `usage: bloodstream crawl <URL> [OPTIONS]

Convert the pages of a site. They come from its sitemap, or from its links where
it has none. robots.txt is respected.
  --out DIR           where the Markdown goes (default: the host name)
  --max-pages N       default: 50
  --concurrency N     pages to load at the same time (default: 8)
  --include GLOB      only these paths, as in '/docs/**'; may be repeated
  --exclude GLOB      not these paths; may be repeated
  --minimal           drop page chrome and minimise LLM tokens
  --no-links          write only the text of links and the descriptions of images
  --frontmatter       start every page with YAML from its title and meta tags
  --playwright        load pages in a browser, for sites that need scripts
  -h, --help          show this help
`

/** What the user did wrong (2), or what went wrong (1). */
class Failure extends Error { constructor(message: string, readonly code: number) { super(message) } }
const usage = (message: string) => new Failure(`${message} (try --help)`, 2)

async function print(text: string): Promise<void> {
  await new Promise<void>((done, fail) => process.stdout.write(text, error => error ? fail(error) : done()))
}

/** JSON escapes as the native program writes them. */
const json = (s: string) => JSON.stringify(s).replace(/\\[bf]/g, m => m === '\\b' ? '\\u0008' : '\\u000c')

const TEXT = ['exclude', 'include', 'split', 'mode', 'origin', 'output'] as const
const FLAGS = ['minimal', 'no-links', 'frontmatter', 'json'] as const

function parse(args: string[]) {
  let parsed
  try {
    parsed = parseArgs({
      args,
      allowPositionals: true,
      options: {
        ...Object.fromEntries(FLAGS.map(name => [name, { type: 'boolean' as const }])),
        ...Object.fromEntries(TEXT.map(name => [name, { type: 'string' as const, multiple: true as const, ...(name === 'output' && { short: 'o' }) }])),
      },
    })
  } catch {
    throw usage('invalid arguments')
  }
  // A flag may be repeated, a value may not.
  const given = Object.entries(parsed.values)
  if (parsed.positionals.length > 1 || given.some(([, value]) => Array.isArray(value) && value.length > 1)) throw usage('invalid arguments')
  const values = Object.fromEntries(given.map(([name, value]) => [name, Array.isArray(value) ? value[0] : value])) as Partial<Record<typeof TEXT[number], string> & Record<typeof FLAGS[number], boolean>>
  if (values.split !== undefined && !/^\d+$/.test(values.split)) throw usage('invalid arguments')
  return { ...values, file: parsed.positionals[0] ?? '-' }
}

async function convertOne(args: string[]): Promise<void> {
  const cli = parse(args), mode = cli.mode ?? 'markdown', split = cli.split === undefined ? undefined : Number(cli.split)
  if (mode !== 'markdown' && mode !== 'interact') throw usage(`--mode must be markdown or interact, not ${mode}`)
  if (split === 0) throw usage('--split needs a positive token count')
  const options: BloodstreamOptions = { minimal: cli.minimal, links: !cli['no-links'], origin: cli.origin, exclude: cli.exclude, include: cli.include }
  for (const name of ['exclude', 'include'] as const) {
    try { new StreamConverter({ [name]: cli[name] }).close() } catch { throw usage(`unsupported selector in --${name}`) }
  }
  const input = cli.file === '-' ? process.stdin : createReadStream(cli.file)
  const read = async function* () {
    try { yield* input as AsyncIterable<Uint8Array> } catch { throw new Failure(`cannot read ${cli.file}`, 1) }
  }
  if (!cli.json && !cli.frontmatter && mode === 'markdown' && split === undefined && cli.output === undefined) {
    const converter = new StreamConverter(options)
    for await (const chunk of read()) {
      const text = converter.push(chunk)
      if (text) await print(text)
    }
    return print(converter.finish())
  }
  const chunks: Uint8Array[] = []
  for await (const chunk of read()) chunks.push(chunk)
  const html = Buffer.concat(chunks)
  const page = mode === 'interact'
    ? { markdown: (await interact(html)).text, frontmatter: '', title: '', description: '', canonical: '', og: {} }
    : convert(html, options)
  // The native program does not add frontmatter to JSON, which has the same fields already.
  const markdown = (cli.frontmatter && !cli.json ? page.frontmatter : '') + page.markdown
  const pieces = split === undefined ? undefined : splitMarkdown(markdown, { maxTokens: split }).map(chunk => chunk.text)
  let out = pieces ? pieces.join('\n<!-- chunk -->\n\n') : markdown
  if (cli.json) {
    const og = Object.entries(page.og).map(([key, value]) => `${json(key)}:${json(value)}`).join(',')
    out = `{"html_bytes":${html.length},"markdown_bytes":${Buffer.byteLength(markdown)},"estimated_tokens":${estimateTokens(markdown)}`
      + `,"title":${json(page.title)},"description":${json(page.description)},"canonical":${json(page.canonical)},"og":{${og}}`
      + (pieces ? `,"chunks":[${pieces.map(json).join(',')}]` : `,"markdown":${json(markdown)}`) + '}\n'
  }
  if (cli.output === undefined) return print(out)
  try { await writeFile(cli.output, out) } catch { throw new Failure(`cannot write ${cli.output}`, 1) }
}

async function llms(args: string[]): Promise<void> {
  let dir = '', siteUrl: string | undefined
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--origin' && i + 1 < args.length) siteUrl = args[++i]
    else if (dir || args[i].startsWith('-')) throw usage('llms takes one directory and an optional --origin URL')
    else dir = args[i]
  }
  if (!dir) throw usage('llms needs a directory')
  try {
    const pages = await convertDirectory(dir, { minimal: true, siteUrl }, true)
    await print(`wrote llms.txt and llms-full.txt (${pages.length} pages)\n`)
  } catch (error) {
    // Windows gives the whole path of a directory that was named with a relative one.
    const { path = dir } = error as NodeJS.ErrnoException
    throw new Failure(`cannot read or write ${resolve(path) === resolve(dir) ? dir : path}`, 1)
  }
}

async function crawl(args: string[]): Promise<void> {
  let parsed
  try {
    const text = { type: 'string' as const }, flag = { type: 'boolean' as const }
    parsed = parseArgs({
      args,
      allowPositionals: true,
      options: {
        out: text, 'max-pages': text, concurrency: text, include: { ...text, multiple: true }, exclude: { ...text, multiple: true },
        minimal: flag, 'no-links': flag, frontmatter: flag, playwright: flag, help: { ...flag, short: 'h' },
      },
    })
  } catch (error) {
    throw new Failure(`${(error as Error).message} (try crawl --help)`, 2)
  }
  const { values, positionals } = parsed
  if (values.help) return print(CRAWL_HELP)
  if (positionals.length !== 1) throw new Failure('crawl needs one address (try crawl --help)', 2)
  const count = (name: 'max-pages' | 'concurrency') => {
    const value = values[name]
    if (value !== undefined && !/^[1-9]\d*$/.test(value)) throw new Failure(`--${name} needs a positive whole number`, 2)
    return value === undefined ? undefined : Number(value)
  }
  const address = /^[a-z][a-z\d+.-]*:\/\//i.test(positionals[0]) ? positionals[0] : `https://${positionals[0]}`
  if (!URL.canParse(address)) throw new Failure(`${positionals[0]} is not an address`, 2)
  const out = resolve(values.out ?? new URL(address).hostname)
  let result
  try {
    result = await crawlSite(address, {
      maxPages: count('max-pages'),
      concurrency: count('concurrency'),
      include: values.include,
      exclude: values.exclude,
      minimal: values.minimal,
      links: !values['no-links'],
      playwright: values.playwright,
      onError: (url, reason) => console.error(`skipped ${url}: ${reason}`),
    })
  } catch (error) {
    if (error instanceof Failure) throw error
    const { cause, message } = error as Error
    throw new Failure(cause instanceof Error ? `cannot reach ${address}: ${cause.message || (cause as NodeJS.ErrnoException).code}` : message, 1)
  }
  if (!result.pages.length) throw new Failure('found no pages', 1)
  const write = async (path: string, text: string) => {
    await mkdir(dirname(join(out, path)), { recursive: true })
    await writeFile(join(out, path), text)
  }
  for (const page of result.pages) await write(page.path, (values.frontmatter ? page.frontmatter : '') + page.markdown)
  await write('llms.txt', result.llmsTxt)
  await write('llms-full.txt', result.llmsFullTxt)
  await print(`wrote ${result.pages.length} ${result.pages.length === 1 ? 'page' : 'pages'}, llms.txt and llms-full.txt to ${out}\n`)
}

/** Run a command and return its exit code. */
export async function run(args: string[]): Promise<number> {
  // Whoever reads the output may stop early, as `head` does.
  process.stdout.on('error', (error: NodeJS.ErrnoException) => { process.exit(error.code === 'EPIPE' ? 0 : 1) })
  try {
    if (args[0] === '--help' || args[0] === '-h') await print(HELP)
    else if (args[0] === '--version' || args[0] === '-V') await print(`bloodstream ${VERSION}\n`)
    else if (args[0] === 'llms') await llms(args.slice(1))
    else if (args[0] === 'crawl') await crawl(args.slice(1))
    else await convertOne(args)
    return 0
  } catch (error) {
    if (!(error instanceof Failure)) throw error
    console.error(`bloodstream: ${error.message}`)
    return error.code
  }
}
