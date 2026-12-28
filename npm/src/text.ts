// Changes to Markdown that the converter has written. It escapes every backtick and bracket that is only
// text, so what is left of them is code and links.
import { destination } from './llms.js'

/** One address for every way to write the same page. */
export function normal(address: string): URL {
  const url = new URL(address)
  url.hash = ''
  for (const key of [...url.searchParams.keys()]) if (/^(utm_|mtm_)|^(fbclid|gclid|msclkid|mc_cid|mc_eid|ref_src)$/.test(key)) url.searchParams.delete(key)
  return url
}

/** `from` and `to` are where the address is written. */
interface Link { from: number; to: number; url: string; image: boolean }

/**
 * The links and images that are not in code, in order. Not a regular expression, because a page that is made
 * to be slow could keep one busy for hours. This looks at everything once.
 */
function* links(text: string): Generator<Link> {
  const runs = new Map<number, { starts: number[]; next: number }>()
  for (const { 0: { length }, index } of text.matchAll(/`+/g)) {
    if (!runs.has(length)) runs.set(length, { starts: [], next: 0 })
    runs.get(length)!.starts.push(index)
  }
  // For each open bracket, whether it starts an image.
  const open: boolean[] = [], special = /[\\`[\]]/g
  let wasted = 0
  for (let m; (m = special.exec(text));) {
    const at = m.index
    if (m[0] === '\\') special.lastIndex = at + 2
    else if (m[0] === '`') {
      let end = at + 1
      while (text[end] === '`') end++
      // Code ends at the next run of the same length.
      const run = runs.get(end - at)
      while (run && run.next < run.starts.length && run.starts[run.next] < end) run.next++
      const close = run?.starts[run.next]
      special.lastIndex = close === undefined ? end : close + end - at
    } else if (m[0] === '[') open.push(text[at - 1] === '!' && text[at - 2] !== '\\')
    else {
      const image = open.pop() ?? false
      if (text[at + 1] !== '(') continue
      const from = at + 2
      let to = from, depth = 0
      for (; to < text.length; to++) {
        const c = text[to]
        if (c === '\\') to++
        else if (c === '(') depth++
        else if (c === ' ' || c === '\n' || (c === ')' && depth-- === 0)) break
      }
      if (depth <= 0 && to > from && to < text.length && text[to] !== '\n') {
        yield { from, to, url: text.slice(from, to).replace(/\\([()])/g, '$1'), image }
        special.lastIndex = to
      } else if ((wasted += to - from) > 1e6) return
    }
  }
}

/** Give links and images other addresses. Where `change` returns nothing, they stay. */
export function mapLinks(markdown: string, change: (url: string) => string | undefined): string {
  let out = '', done = 0
  for (const { from, to, url } of links(markdown)) {
    const other = change(url)
    if (!other) continue
    out += markdown.slice(done, from) + destination(other)
    done = to
  }
  return out + markdown.slice(done)
}

/** Addresses of the images in a page. */
export function imagesIn(markdown: string): string[] {
  return [...links(markdown)].filter(link => link.image).map(link => link.url)
}

/** The way from one file to another, as a link. */
export function relative(from: string, to: string): string {
  const a = from.split('/').slice(0, -1), b = to.split('/')
  let same = 0
  while (same < a.length && same < b.length - 1 && a[same] === b[same]) same++
  return [...a.slice(same).map(() => '..'), ...b.slice(same).map(encodeURIComponent)].join('/')
}

/** Put all headings one level lower, except in code. */
export function demote(markdown: string): string {
  let fence = ''
  return markdown.split('\n').map((line) => {
    const run = /^[ \t>]*(?:(?:-|\d+\.) +)*(`{3,})/.exec(line)?.[1]
    if (run && !fence) fence = run
    else if (run && run.length >= fence.length && /`\s*$/.test(line)) fence = ''
    else if (!fence && /^#{1,5} /.test(line)) return `#${line}`
    return line
  }).join('\n')
}

/** Tells texts apart without keeping them. */
export function mark(text: string): string {
  let a = 0xdeadbeef, b = 0x41c6ce57
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i)
    a = Math.imul(a ^ c, 2654435761)
    b = Math.imul(b ^ c, 1597334677)
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909)
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909)
  return `${text.length}:${(b >>> 0).toString(36)}-${(a >>> 0).toString(36)}`
}

/** No header or footer has more blocks than this. */
const EDGE = 200

/**
 * Drops the header and the footer that most pages share. Every page has to be counted first. Only what is at the
 * start or the end of a page goes, because a heading such as "Parameters" can be on every page and still belong there.
 */
export function stripper() {
  const times = new Map<string, number>(), split = (page: string) => page.trimEnd().split(/\n{2,}/)
  let pages = 0
  const repeated = (block: string) => (times.get(mark(block)) ?? 0) * 2 > pages
  const fences = (block: string) => [...block.matchAll(/^[ \t>]*`{3,}/gm)].length
  /** How many of these blocks can go without cutting a code block in two. */
  const whole = (part: string[]) => {
    let most = 0, open = 0
    for (const [i, block] of part.entries()) if ((open += fences(block)) % 2 === 0) most = i + 1
    return most
  }
  return {
    count(page: string) {
      const blocks = split(page), edges = blocks.length > 2 * EDGE ? [...blocks.slice(0, EDGE), ...blocks.slice(-EDGE)] : blocks
      pages++
      for (const block of new Set(edges.map(mark))) times.set(block, (times.get(block) ?? 0) + 1)
    },
    strip(text: string): string {
      if (pages < 3) return text
      const page = split(text)
      let from = 0, to = page.length
      while (from < to && repeated(page[from])) from++
      // A page that is all header and footer is one of its own kind.
      if (from === to) return text
      while (to > from && repeated(page[to - 1])) to--
      from = whole(page.slice(0, from))
      to = page.length - whole(page.slice(to).reverse())
      return `${page.slice(from, to).join('\n\n')}\n`
    },
  }
}
