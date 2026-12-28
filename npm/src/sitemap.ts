// The map of a site: one Markdown list of links, nested the way the addresses are.
import { destination } from './llms.js'

export interface MapEntry {
  url: string
  /** Default: made from the last part of the address. */
  title?: string
  description?: string
}

interface Node { key: string; pages: MapEntry[]; children: Map<string, Node> }

const node = (key: string): Node => ({ key, pages: [], children: new Map() })
const escape = (text: string) => text.replace(/\s+/g, ' ').trim().replace(/[\\`*_[\]<]/g, '\\$&')

function decoded(part: string): string {
  try { return decodeURIComponent(part) } catch { return part }
}

/** `getting-started` is Getting started. Dates and versions stay as they are. */
function readable(key: string): string {
  const text = decoded(key), words = /^v?[\d._-]+$/i.test(text) ? text : text.replace(/[-_+\s]+/g, ' ').trim() || text
  return words.replace(/^./u, c => c.toUpperCase())
}

/** The id that GitHub gives a heading. `used` has those that are taken. */
function anchor(heading: string, used: Set<string>): string {
  const id = heading.toLowerCase().replace(/[^\p{L}\p{M}\p{N}\p{Pc}\- ]/gu, '').replace(/ /g, '-')
  let free = id
  for (let n = 1; used.has(free); n++) free = `${id}-${n}`
  used.add(free)
  return free
}

function count(at: Node): number {
  let n = at.pages.length
  for (const child of at.children.values()) n += count(child)
  return n
}

/** Without what a site says on every page: the ` | Site` after titles, and descriptions that several pages share. */
export function tidy(pages: MapEntry[]): MapEntry[] {
  const tally = (values: (string | undefined)[]) => {
    const times = new Map<string, number>()
    for (const value of values) if (value) times.set(value, (times.get(value) ?? 0) + 1)
    return times
  }
  const suffix = (title?: string) => /\s[|·•–—-]\s[^|·•–—]+$/.exec(title ?? '')?.[0]
  const suffixes = tally(pages.map(page => suffix(page.title))), descriptions = tally(pages.map(page => page.description))
  const titled = pages.filter(page => page.title).length
  return pages.map(({ url, title, description }) => {
    const end = suffix(title)
    if (end && titled > 2 && suffixes.get(end)! * 2 > titled) title = title!.slice(0, -end.length).trim()
    return { url, ...(title && { title }), ...(description && descriptions.get(description) === 1 && { description }) }
  })
}

/** Every page as a link:a section for each top-level folder, with a table of contents above them. */
export function renderSiteMap(entries: MapEntry[], source: string): string {
  let root = node('')
  for (const entry of entries) {
    const parts = new URL(entry.url).pathname.split('/').filter(Boolean)
    // `/docs`, `/docs/`, `/docs.html` and `/docs/index.html` are all the page of the folder `docs`.
    if (parts.length) parts.push(parts.pop()!.replace(/(.)\.(html?|php|aspx?)$/i, '$1'))
    if (/^index$/i.test(parts[parts.length - 1] ?? '')) parts.pop()
    let at = root
    for (const part of parts) {
      if (!at.children.has(part)) at.children.set(part, node(part))
      at = at.children.get(part)!
    }
    at.pages.push(entry)
  }
  // Where everything is in one folder, start there.
  let prefix = ''
  while (!root.pages.length && root.children.size === 1) {
    const [only] = root.children.values()
    if (!only.children.size) break
    root = only
    prefix += `/${decoded(root.key)}`
  }

  const link = (page: MapEntry, name: string) => {
    const { search } = new URL(page.url)
    const text = page.title || (search ? `${name} (${decoded(search)})` : name)
    return `- [${escape(text)}](${destination(page.url)})${page.description ? `: ${escape(page.description)}` : ''}\n`
  }
  const lines = (at: Node, indent: string): string => {
    const name = readable(at.key)
    let out = at.pages.map(page => indent + link(page, name)).join('')
    // A folder without a page of its own.
    out ||= `${indent}- **${escape(name)}**\n`
    for (const child of at.children.values()) out += lines(child, `${indent}  `)
    return out
  }

  const top = [...root.children.values()], isFolder = (at: Node) => at.children.size > 0
  const loose = root.pages.map(page => link(page, root.key ? readable(root.key) : 'Home')).join('')
    + top.filter(at => !isFolder(at)).map(at => lines(at, '')).join('')
  const sections = top.filter(isFolder).map(at => ({
    name: readable(at.key),
    size: count(at),
    // The heading has the name of the folder already, so what is in it is not nested any further.
    text: at.pages.map(page => link(page, readable(at.key))).join('') + [...at.children.values()].map(child => lines(child, '')).join(''),
  }))
  if (loose) sections.unshift({ name: 'Pages', size: entries.length - sections.reduce((n, { size }) => n + size, 0), text: loose })

  const site = new URL(entries[0]?.url ?? source).host + prefix
  let out = `# ${escape(site)}\n\n${entries.length} ${entries.length === 1 ? 'page' : 'pages'}, from <${source}>\n`
  if (sections.length < 2) return `${out}\n${sections[0]?.text ?? ''}`
  const used = new Set<string>()
  anchor(site, used)
  anchor('Contents', used)
  out += '\n## Contents\n\n'
  for (const { name, size } of sections) out += `- [${escape(name)}](#${encodeURIComponent(anchor(name, used))}) (${size})\n`
  for (const { name, text } of sections) out += `\n## ${escape(name)}\n\n${text}`
  return out
}
