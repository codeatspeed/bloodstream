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

export function generateLlmsTxt(entries: PageEntry[], options: LlmsOptions = {}): { llmsTxt: string; llmsFullTxt: string } {
  const pages = entries.map(page => ({ ...page, title: page.title || heading(page.markdown) || page.url }))
  const root = pages.find(page => page.url === 'index.md')
  const site = options.title ?? (root ?? pages[0])?.title ?? 'Site', about = options.description ?? root?.description
  let llmsTxt = `# ${site}\n\n${about ? `> ${about}\n\n` : ''}## Pages\n\n`, llmsFullTxt = ''
  for (const { url, title, description, markdown } of pages) {
    llmsTxt += `- [${title.replace(/[[\]]/g, '\\$&')}](${destination(url)})${description ? `: ${description}` : ''}\n`
    if (llmsFullTxt) llmsFullTxt += '\n---\n\n'
    // Pages that already open with their own heading do not need the title repeated.
    llmsFullTxt += `<!-- ${url} -->\n\n${markdown.startsWith('# ') ? '' : `# ${title}\n\n`}${markdown}`
  }
  return { llmsTxt, llmsFullTxt }
}
