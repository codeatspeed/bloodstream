// `llms.txt` (an index, as llmstxt.org describes it) and `llms-full.txt` (every page), laid out as
// src/llms.blood does.

export interface PageEntry {
  /** Where the page is: a path such as `docs/start.md`, or a whole address. */
  url: string
  markdown: string
  /** Default: the page's first heading, or its address. */
  title?: string
  description?: string
}

export interface LlmsOptions {
  /** Name of the site. Default: the title of `index.md`, or of the first page. */
  title?: string
  description?: string
}

export const heading = (markdown: string) => markdown.split('\n').find(line => line.startsWith('# '))?.slice(2).trim()

/** A link destination. Parentheses are only a problem when they are not in pairs. */
export function destination(url: string): string {
  let depth = 0, balanced = true
  for (const c of url) {
    if (c === '(') depth++
    if (c === ')' && depth-- === 0) balanced = false
  }
  const safe = url.replace(/[\0- <>]/g, c => c <= ' ' ? '%20' : c === '<' ? '%3C' : '%3E')
  return balanced && depth === 0 ? safe : safe.replace(/[()]/g, '\\$&')
}

export const titleOf = (page: PageEntry) => page.title || heading(page.markdown) || page.url

/** `llms.txt`. Of pages that have a title, it does not need the Markdown. */
export function llmsIndex(pages: PageEntry[], options: LlmsOptions = {}): string {
  const root = pages.find(page => page.url === 'index.md'), first = root ?? pages[0]
  const site = options.title ?? (first ? titleOf(first) : 'Site'), about = options.description ?? root?.description
  let out = `# ${site}\n\n${about ? `> ${about}\n\n` : ''}## Pages\n\n`
  for (const page of pages) out += `- [${titleOf(page).replace(/[[\]]/g, '\\$&')}](${destination(page.url)})${page.description ? `: ${page.description}` : ''}\n`
  return out
}

/** A page as `llms-full.txt` has it. */
export function llmsEntry(page: PageEntry, first: boolean): string {
  // Pages that already open with their own heading do not need the title repeated.
  return `${first ? '' : '\n---\n\n'}<!-- ${page.url} -->\n\n${page.markdown.startsWith('# ') ? '' : `# ${titleOf(page)}\n\n`}${page.markdown}`
}

export function generateLlmsTxt(pages: PageEntry[], options: LlmsOptions = {}): { llmsTxt: string; llmsFullTxt: string } {
  return { llmsTxt: llmsIndex(pages, options), llmsFullTxt: pages.map((page, i) => llmsEntry(page, i === 0)).join('') }
}
