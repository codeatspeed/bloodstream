// The command line without the native program: the same options, output and exit codes, on top of the
// WASM module. And addresses and commands.ts, which only exist here. test/parity/cli.test.mjs compares the two.
import { createReadStream } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { type BloodstreamOptions, convert, estimateTokens, interact, splitMarkdown, StreamConverter } from 'bloodstream'
import { fetchPage } from 'bloodstream/crawl'
import { crawl, Failure, parseHeaders, print, sitemap, webFailure } from './commands.js'
import { convertDirectory } from './directory.js'

declare const VERSION: string
declare const HELP: string

/** JSON escapes as the native program writes them. */
const json = (s: string) => JSON.stringify(s).replace(/\\[bf]/g, m => m === '\\b' ? '\\u0008' : '\\u000c')

const TEXT = ['exclude', 'include', 'split', 'mode', 'origin', 'output'] as const
const FLAGS = ['minimal', 'no-links', 'frontmatter', 'json'] as const
const ADDRESS = /^https?:\/\//i
const usage = (message: string) => new Failure(`${message} (try --help)`, 2)

function parse(args: string[]) {
  let parsed
  try {
    parsed = parseArgs({
      args,
      allowPositionals: true,
      options: {
        ...Object.fromEntries(FLAGS.map(name => [name, { type: 'boolean' as const }])),
        ...Object.fromEntries(TEXT.map(name => [name, { type: 'string' as const, multiple: true as const, ...(name === 'output' && { short: 'o' }) }])),
        // Only for addresses, which the native program cannot load.
        header: { type: 'string', multiple: true }, playwright: { type: 'boolean' }, 'no-playwright': { type: 'boolean' }, 'wait-for': { type: 'string' },
      },
    })
  } catch {
    throw usage('invalid arguments')
  }
  const { header, playwright, 'no-playwright': plain, 'wait-for': waitFor, ...rest } = parsed.values as { header?: string[]; playwright?: boolean; 'no-playwright'?: boolean; 'wait-for'?: string }
  if ((header || playwright || plain || waitFor !== undefined) && !ADDRESS.test(parsed.positionals[0] ?? '')) throw usage('invalid arguments')
  if (waitFor !== undefined && !playwright) throw usage('--wait-for needs --playwright')
  if (playwright && plain) throw usage('--playwright and --no-playwright do not go together')
  // A flag may be repeated, a value may not.
  const given = Object.entries(rest as Record<string, string[] | boolean>)
  if (parsed.positionals.length > 1 || given.some(([, value]) => Array.isArray(value) && value.length > 1)) throw usage('invalid arguments')
  const values = Object.fromEntries(given.map(([name, value]) => [name, Array.isArray(value) ? value[0] : value])) as Partial<Record<typeof TEXT[number], string> & Record<typeof FLAGS[number], boolean>>
  if (values.split !== undefined && !/^\d+$/.test(values.split)) throw usage('invalid arguments')
  return { ...values, header, playwright: playwright || (!plain && 'auto' as const), 'wait-for': waitFor, file: parsed.positionals[0] ?? '-' }
}

async function convertOne(args: string[]): Promise<void> {
  const cli = parse(args), mode = cli.mode ?? 'markdown', split = cli.split === undefined ? undefined : Number(cli.split)
  if (mode !== 'markdown' && mode !== 'interact') throw usage(`--mode must be markdown or interact, not ${mode}`)
  if (split === 0) throw usage('--split needs a positive token count')
  const options: BloodstreamOptions = { minimal: cli.minimal, links: !cli['no-links'], origin: cli.origin, exclude: cli.exclude, include: cli.include }
  for (const name of ['exclude', 'include'] as const) {
    try { new StreamConverter({ [name]: cli[name] }).close() } catch { throw usage(`unsupported selector in --${name}`) }
  }
  let input: AsyncIterable<Uint8Array>, text: string | undefined
  if (ADDRESS.test(cli.file)) {
    if (!URL.canParse(cli.file)) throw new Failure(`${cli.file} is not an address`, 2)
    const headers = parseHeaders(cli.header)
    let page
    try {
      page = await fetchPage(cli.file, { headers, playwright: cli.playwright, waitFor: cli['wait-for'], whole: mode !== 'interact' })
    } catch (error) {
      throw webFailure(error, cli.file)
    }
    options.origin ??= page.url
    text = page.markdown
    if (text !== undefined && mode === 'interact') throw new Failure(`${cli.file} is text, which has nothing to interact with`, 1)
    if (page.problem) console.error(`this page has almost no text, perhaps because it needs scripts: ${page.problem}`)
    input = (async function* () { yield Buffer.from(text ?? page.html) })()
  } else input = cli.file === '-' ? process.stdin : createReadStream(cli.file)
  const read = async function* () {
    try { yield* input } catch { throw new Failure(`cannot read ${cli.file}`, 1) }
  }
  if (!cli.json && !cli.frontmatter && mode === 'markdown' && split === undefined && cli.output === undefined && text === undefined) {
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
    // Plain text and Markdown stay as they are.
    : text !== undefined ? { markdown: text, frontmatter: '', title: '', description: '', canonical: '', og: {} } : convert(html, options)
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

/** Run a command and return its exit code. */
export async function run(args: string[]): Promise<number> {
  // Whoever reads the output may stop early, as `head` does.
  process.stdout.on('error', (error: NodeJS.ErrnoException) => { process.exit(error.code === 'EPIPE' ? 0 : 1) })
  try {
    if (args[0] === '--help' || args[0] === '-h') await print(HELP)
    else if (args[0] === '--version' || args[0] === '-V') await print(`bloodstream ${VERSION}\n`)
    else if (args[0] === 'llms') await llms(args.slice(1))
    else if (args[0] === 'crawl') await crawl(args.slice(1))
    else if (args[0] === 'sitemap') await sitemap(args.slice(1))
    else await convertOne(args)
    return 0
  } catch (error) {
    if (!(error instanceof Failure)) throw error
    console.error(`bloodstream: ${error.message}`)
    return error.code
  }
}
