// Where the command keeps the pages of a crawl: in a file that grows by a line for each page. A crawl that is
// interrupted goes on from there, `--update` compares with it, and the pages do not have to fit in memory.
import { existsSync } from 'node:fs'
import { type FileHandle, mkdir, open, rename, rm, stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { CachedPage, CrawlStore } from 'bloodstream/crawl'

/** Where in a file a page is. */
interface Place { at: number; length: number }
interface Journal { file: FileHandle; pages: Map<string, Place>; images: Map<string, string>; end: number }
type Line = ['page', string, CachedPage] | ['image', string, string]

/** What was saved longer ago is not taken up again. */
const FRESH = 24 * 60 * 60 * 1000

/** Read `path`, if it was made with the same `options`. A line that was cut off, and what comes after it, does not count. */
async function readJournal(path: string, options: string, flags: 'r' | 'r+'): Promise<Journal | undefined> {
  let file
  try { file = await open(path, flags) } catch { return }
  const pages = new Map<string, Place>(), images = new Map<string, string>(), chunk = Buffer.alloc(1 << 20)
  let parts: Buffer[] = [], end = 0, header = false
  const take = (line: Buffer): boolean => {
    try {
      const value = JSON.parse(line.toString())
      if (!header) return (header = value.options === options)
      const [kind, address, what] = value as Line
      if (kind === 'page') pages.set(address, { at: end, length: line.length })
      else images.set(address, what)
      return true
    } catch { return false }
  }
  read: for (let from = 0; ;) {
    const { bytesRead } = await file.read(chunk, 0, chunk.length, from)
    if (!bytesRead) break
    from += bytesRead
    let start = 0
    for (let stop; (stop = chunk.subarray(0, bytesRead).indexOf(10, start)) >= 0; start = stop + 1) {
      const line = Buffer.concat([...parts, chunk.subarray(start, stop)])
      parts = []
      if (!take(line)) break read
      end += line.length + 1
    }
    parts.push(Buffer.from(chunk.subarray(start, bytesRead)))
  }
  if (header) return { file, pages, images, end }
  await file.close()
}

export interface FileStore extends CrawlStore {
  /** Pages that were there from before an interruption. */
  resumed: number
  /** Whether there is something to go on from. */
  size(): number
  /** The crawl is complete. With `keep`, the next one can compare with it. */
  finish(keep: boolean): Promise<void>
  /** Leave everything for the next time. */
  close(): Promise<void>
}

/**
 * @param path Where the finished crawl is. One that is under way is next to it.
 * @param options What has to be the same for its pages to be of use.
 * @param images The directory that images are in.
 */
export async function openStore(path: string, options: string, { update, restart, images: folder }: { update: boolean; restart: boolean; images: string }): Promise<FileStore> {
  const partial = `${path}.partial`, before = update ? await readJournal(path, options, 'r') : undefined
  const fresh = !restart && await stat(partial).then(({ mtimeMs }) => Date.now() - mtimeMs < FRESH, () => false)
  let now = fresh ? await readJournal(partial, options, 'r+') : undefined, turn = Promise.resolve()
  const resumed = now?.pages.size ?? 0
  if (now) await now.file.truncate(now.end)

  const get = async (from: Journal | undefined, address: string): Promise<CachedPage | undefined> => {
    const place = from?.pages.get(address)
    if (!place) return
    const bytes = Buffer.alloc(place.length)
    await from!.file.read(bytes, 0, place.length, place.at)
    return (JSON.parse(bytes.toString()) as Line)[2] as CachedPage
  }
  const write = async (value: unknown) => {
    const line = Buffer.from(`${JSON.stringify(value)}\n`)
    await now!.file.write(line, 0, line.length, now!.end)
    const place = { at: now!.end, length: line.length - 1 }
    now!.end += line.length
    return place
  }
  // One after the other, so that the file never has a gap. It is only made when there is something to keep.
  const append = (line: Line) => {
    const mine = turn.then(async () => {
      if (!now) {
        await mkdir(dirname(partial), { recursive: true })
        now = { file: await open(partial, 'w+'), pages: new Map(), images: new Map(), end: 0 }
        await write({ options })
      }
      const place = await write(line)
      if (line[0] === 'page') now.pages.set(line[1], place)
      else now.images.set(line[1], line[2])
    })
    turn = mine.catch(() => {})
    return mine
  }
  const close = async () => {
    await turn
    await Promise.all([before?.file.close(), now?.file.close()])
  }
  return {
    resumed,
    compares: update,
    size: () => now?.pages.size ?? 0,
    saved: address => get(now, address),
    earlier: address => get(before, address),
    earlierPages: () => before?.pages.keys() ?? [],
    save: (address, page) => append(['page', address, page]),
    load: async address => (await get(now, address))!,
    images: () => [...before?.images ?? [], ...now?.images ?? []].filter(([, file]) => existsSync(join(folder, file))),
    saveImage: async (address, file) => { if (now?.images.get(address) !== file) await append(['image', address, file]) },
    async finish(keep) {
      await close()
      if (!now) return
      if (keep) await rename(partial, path)
      else await rm(partial, { force: true })
    },
    close,
  }
}
