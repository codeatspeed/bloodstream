// The same splitter as src/split.blood, line for line, so that `--split` gives the same chunks with and
// without the native program. It works on UTF-8 bytes. test/parity/cli.test.mjs compares the two.

export interface SplitOptions {
  /** Upper limit for a chunk, in estimated `o200k_base` tokens. Default: 800. */
  maxTokens?: number
}

export interface MarkdownChunk {
  text: string
  /** Estimated, usually about 10 % too high. */
  tokens: number
}

interface Unit { from: number; to: number; tokens: number; heading: boolean }

const SPACE = 32, NEWLINE = 10, TICK = 96, PIPE = 124, HASH = 35, DASH = 45, DOT = 46, QUOTE = 62
const isDigit = (c: number) => c >= 48 && c <= 57
const isLetter = (c: number) => { c |= 32; return c >= 97 && c <= 122 }

/** Estimated number of `o200k_base` tokens, without the vocabulary. */
export function estimateTokens(text: string): number { return estimate(new TextEncoder().encode(text), 0) }

function estimate(b: Uint8Array, i: number, end = b.length): number {
  // Counted in quarter tokens.
  let q = 0
  while (i < end) {
    const c = b[i], from = i
    if (isLetter(c)) {
      while (i < end && isLetter(b[i])) i++
      q += Math.max(4, i - from - 2)
    } else if (isDigit(c)) {
      while (i < end && isDigit(b[i])) i++
      q += 4 * Math.trunc((i - from + 2) / 3)
    } else if (c >= 128) {
      i++
      if (c >= 0xe0) q += 5
      else if (c >= 0xc0) q += 3
    } else if (c === SPACE) {
      i++
      if (i < end && b[i] === SPACE) {
        while (i < end && b[i] === SPACE) i++
        q += 4
      }
    } else {
      while (i < end && b[i] === c) i++
      q += c === NEWLINE ? 3 : 3 + Math.trunc((i - from) / 2)
    }
  }
  return Math.trunc((q + 3) / 4)
}

/**
 * Cut Markdown into chunks: at headings first, then between blocks, then after sentences. Code blocks
 * and tables stay whole, so one that is over the limit becomes a chunk of its own.
 */
export function splitMarkdown(markdown: string, options: SplitOptions = {}): MarkdownChunk[] {
  const budget = options.maxTokens ?? 800
  if (!Number.isInteger(budget) || budget < 1) throw new TypeError('maxTokens must be a positive whole number')
  const b = new TextEncoder().encode(markdown), units = scan(b, budget), chunks: MarkdownChunk[] = []
  const decoder = new TextDecoder('utf-8', { ignoreBOM: true })
  const push = (from: number, to: number) => {
    // Only ASCII white space: a no-break space is text.
    const text = decoder.decode(b.subarray(from, to)).replace(/[ \t\n\v\f\r]+$/, '')
    if (!text) return
    chunks.push({ text: text + '\n', tokens: estimateTokens(text + '\n') })
  }
  let first = 0, used = 0
  for (let i = 0; i < units.length; i++) {
    const u = units[i]
    // A heading starts a new chunk once the current one is reasonably full.
    if (i > first && (used + u.tokens > budget || (u.heading && used * 2 >= budget))) {
      // Never leave headings stranded at the end of a chunk.
      let cut = i, carried = 0
      while (cut > first && units[cut - 1].heading) cut--
      for (let k = cut; k < i; k++) carried += units[k].tokens
      if (cut === first || (carried + u.tokens > budget && !u.heading && u.tokens <= budget)) {
        cut = i
        carried = 0
      }
      push(units[first].from, units[cut - 1].to)
      first = cut
      used = carried
    }
    used += u.tokens
  }
  if (first < units.length) push(units[first].from, units[units.length - 1].to)
  return chunks
}

/** Offset past the quote markers and indentation that start the line at `i`. */
function lineBody(b: Uint8Array, i: number, to: number): number {
  while (i < to && (b[i] === SPACE || b[i] === QUOTE)) i++
  return i
}

function tickRun(b: Uint8Array, from: number, to: number): number {
  let i = from
  while (i < to && b[i] === TICK) i++
  return i - from
}

function lineEnd(b: Uint8Array, from: number): number {
  const at = b.indexOf(NEWLINE, from)
  return at < 0 ? b.length : at
}

function markerEnd(b: Uint8Array, from: number, to: number): number {
  let i = from
  if (i < to && b[i] === DASH) i++
  else {
    while (i < to && isDigit(b[i])) i++
    if (i === from || i >= to || b[i] !== DOT) return from
    i++
  }
  return i < to && b[i] === SPACE ? i + 1 : from
}

function scan(b: Uint8Array, budget: number): Unit[] {
  const n = b.length, units: Unit[] = []
  const push = (from: number, to: number, heading: boolean) => units.push({ from, to, tokens: estimate(b, from, to), heading })
  let i = 0
  while (i < n) {
    const end = lineEnd(b, i), at = lineBody(b, i, end), next = Math.min(end + 1, n)
    if (at >= end) {
      // Blank lines belong to the unit before them.
      if (units.length) units[units.length - 1].to = next
      i = next
      continue
    }
    let ticks = tickRun(b, at, end)
    // A fence can also follow a list marker: "- ```js".
    if (ticks < 3) {
      const mark = markerEnd(b, at, end)
      if (mark > at) ticks = tickRun(b, mark, end)
    }
    const fence = ticks >= 3
    if (fence || b[at] === PIPE) {
      let stop = next
      while (stop < n) {
        const e = lineEnd(b, stop), a = lineBody(b, stop, e)
        if (!fence && (a >= e || b[a] !== PIPE)) break
        const run = tickRun(b, a, e)
        stop = Math.min(e + 1, n)
        if (fence && run >= ticks && a + run === e) break
      }
      push(i, stop, false)
      i = stop
      continue
    }
    if (estimate(b, i, next) <= budget) push(i, next, b[at] === HASH)
    else splitLine(b, i, next, budget, push)
    i = next
  }
  return units
}

/** Cut one overlong line after sentences where possible, else after words, else anywhere. */
function splitLine(b: Uint8Array, start: number, to: number, budget: number, push: (from: number, to: number, heading: boolean) => void): void {
  while (start < to) {
    // Far enough to be too much, but not all of a line that may be very long.
    let hi = Math.min(start + 8 * budget, to)
    while (hi < to && estimate(b, start, hi) <= budget) hi = Math.min(start + 2 * (hi - start), to)
    if (hi === to && estimate(b, start, to) <= budget) return push(start, to, false)
    // Largest prefix that fits, by bisection on byte offsets.
    let lo = start
    while (hi - lo > 1) {
      const mid = lo + Math.trunc((hi - lo) / 2)
      if (estimate(b, start, mid) <= budget) lo = mid
      else hi = mid
    }
    let cut = Math.max(lo, start + 1), word = 0, sentence = 0
    for (let k = cut - 1; k > start; k--) {
      if (b[k] !== SPACE) continue
      if (!word) word = k + 1
      if (b[k - 1] === DOT || b[k - 1] === 33 || b[k - 1] === 63) {
        sentence = k + 1
        break
      }
    }
    if (sentence > start + Math.trunc((cut - start) / 2)) cut = sentence
    else if (word > start) cut = word
    while (cut < to && (b[cut] & 0xc0) === 0x80) cut++
    push(start, cut, false)
    start = cut
  }
}
