// How far a crawl is, on stderr: a line that moves on a terminal, and now and then a new one everywhere else.
import type { Progress } from 'bloodstream/crawl'

const FRAMES = '⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏', BAR = 20
/** Milliseconds between two lines where they cannot be replaced, as in a log. */
const EVERY = 10_000

const number = (n: number) => n.toLocaleString('en')

export function duration(ms: number): string {
  const s = Math.max(1, Math.round(ms / 1000))
  return s < 60 ? `${s} s` : s < 3600 ? `${Math.floor(s / 60)} min ${s % 60} s` : `${Math.floor(s / 3600)} h ${Math.floor(s % 3600 / 60)} min`
}

const pathOf = (url: string) => {
  try { const { host, pathname, search } = new URL(url); return pathname === '/' ? host : pathname + search } catch { return url }
}

/** What is being done, in words. `since` is when the pages began, and `steady` when their number last grew. */
export function describe({ phase, done, total, known = 0, failed = 0 }: Progress, now: number, since: number, steady: number): string {
  if (phase === 'sitemaps') return done ? `Reading sitemaps (${number(done)} so far)` : 'Looking for a sitemap'
  if (phase === 'common-crawl') return 'Looking in the index of Common Crawl'
  if (phase === 'images') return `Loading images: ${number(done)} of ${number(total)}`
  if (phase === 'writing') return `Writing pages: ${number(done)} of ${number(total)}`
  const parts = [`Loading pages: ${number(done)} of ${number(total)}`], time = now - since
  if (known > total) parts.push(`${number(known)} found`)
  if (failed) parts.push(`${number(failed)} failed`)
  // The first pages say little, and neither does a number that still grows.
  if (time > 3000 && done >= 5 && total > done && now - steady > 3000) parts.push(`about ${duration(time / done * (total - done))} left`)
  return parts.join(', ')
}

export function progress(quiet = false) {
  const { stderr } = process, live = !!stderr.isTTY && !quiet
  let last: Progress | undefined, since = 0, steady = 0, total = 0, frame = 0, timer: NodeJS.Timeout | undefined
  const clear = () => { if (live) stderr.write('\r\u001b[K') }
  const draw = () => {
    if (!last) return
    const now = Date.now(), text = describe(last, now, since, steady)
    if (!live) return void stderr.write(`${text}\n`)
    // Some terminals say that they have no columns.
    const width = (stderr.columns || 80) - 1, full = last.total ? Math.round(BAR * Math.min(1, last.done / last.total)) : 0
    const line = `${FRAMES[frame++ % FRAMES.length]} ${last.total && width >= 70 ? `${'█'.repeat(full)}${'░'.repeat(BAR - full)} ` : ''}${text}  ${pathOf(last.url)}`
    stderr.write(`\r\u001b[K${line.length > width ? `${line.slice(0, Math.max(0, width - 1))}…` : line}`)
  }
  return {
    show(now: Progress) {
      if (quiet) return
      if (now.phase === 'pages' && last?.phase !== 'pages') since = Date.now()
      if (now.total !== total) { total = now.total; steady = Date.now() }
      last = now
      // By the clock and not with each page, so that it also moves while a page takes long.
      timer ??= setInterval(draw, live ? 100 : EVERY).unref()
    },
    /** A message that stays. */
    say(line: string) {
      clear()
      stderr.write(`${line}\n`)
    },
    stop() {
      clearInterval(timer)
      if (last) clear()
      last = undefined
    },
  }
}
