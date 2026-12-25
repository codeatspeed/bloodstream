// Converts a directory of HTML files. Used by the Vite plugin, the GitHub Action and the command line.
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { type BloodstreamOptions, convert, generateLlmsTxt, type LlmsOptions, type PageEntry } from 'bloodstream'
import { heading } from './llms.js'

export interface DirectoryOptions extends Omit<BloodstreamOptions, 'origin'>, LlmsOptions {
  /** Where the Markdown goes. Default: next to the HTML. */
  outDir?: string
  /** Address of the site. Makes links in the Markdown and in `llms.txt` absolute. */
  siteUrl?: string
  /** Write `llms.txt` and `llms-full.txt`. Default: true. */
  llmsTxt?: boolean
}

const HTML = /\.html?$/i

async function htmlFiles(root: string, rel = ''): Promise<string[]> {
  const found: string[] = []
  for (const entry of await readdir(join(root, rel), { withFileTypes: true })) {
    const path = rel ? `${rel}/${entry.name}` : entry.name
    if (entry.isDirectory()) found.push(...await htmlFiles(root, path))
    else if (entry.isFile() && HTML.test(entry.name)) found.push(path)
  }
  return found
}

/** Write a `.md` for every HTML file, then `llms.txt` and `llms-full.txt`. Returns the pages.
 * `relative` keeps the links in `llms.txt` relative, as the native program does. */
export async function convertDirectory(dir: string, options: DirectoryOptions = {}, relative = false): Promise<PageEntry[]> {
  const { outDir = dir, siteUrl, llmsTxt = true, frontmatter, title, description, ...rest } = options
  const base = siteUrl && siteUrl.replace(/\/*$/, '/'), pages: PageEntry[] = []
  const order = (a: string, b: string) => Buffer.compare(Buffer.from(a), Buffer.from(b))
  const write = async (path: string, text: string) => {
    await mkdir(dirname(join(outDir, path)), { recursive: true })
    await writeFile(join(outDir, path), text)
  }
  for (const file of (await htmlFiles(dir)).sort(order)) {
    // Relative links are resolved against the page itself, not against the root of the site.
    const page = convert(await readFile(join(dir, file)), { ...rest, origin: base ? base + file : undefined })
    const path = file.replace(HTML, '') + '.md'
    await write(path, (frontmatter ? page.frontmatter : '') + page.markdown)
    pages.push({ url: path, markdown: page.markdown, title: page.title || page.og.title || heading(page.markdown) || path, description: page.description || page.og.description })
  }
  if (llmsTxt) {
    const root = pages.find(page => page.url === 'index.md') ?? pages[0]
    const files = generateLlmsTxt(base && !relative ? pages.map(page => ({ ...page, url: base + page.url })) : pages, {
      title: title ?? root?.title,
      description: description ?? (root?.url === 'index.md' ? root.description : undefined),
    })
    await write('llms.txt', files.llmsTxt)
    await write('llms-full.txt', files.llmsFullTxt)
  }
  return pages
}
