// The converter, on top of bloodstream.wasm. Nothing here needs Node.js: how the module is found is
// up to the entry point (node.ts, browser.ts, workerd.ts, edge-light.ts).

/** A compiled module, its bytes, a response with them, or anything that resolves to one of those. */
export type WasmSource = WebAssembly.Module | BufferSource | Response | Promise<WebAssembly.Module | BufferSource | Response>

export interface BloodstreamOptions {
  /** Keep the content and drop menus, forms, hidden elements and tracking parameters. */
  minimal?: boolean
  /** Start with YAML from the title, the meta tags and the canonical link. */
  frontmatter?: boolean
  /** `false` writes only the text of links and the descriptions of images. Default: true. */
  links?: boolean
  /** Address of the page, to make relative links absolute. */
  origin?: string
  /** Selectors to drop: `tag`, `.class`, `#id`, `[attr=value]`. */
  exclude?: string | string[]
  /** Selectors to keep, even if `minimal` or `exclude` drops them. */
  include?: string | string[]
}

export interface PageMetadata {
  title: string
  description: string
  canonical: string
  /** `og:*` properties, without the `og:`. */
  og: Record<string, string>
}

export interface ConvertedPage extends PageMetadata {
  /** The Markdown, without frontmatter. */
  markdown: string
  /** The YAML block that `frontmatter: true` would put before it, or an empty string. */
  frontmatter: string
}

export interface InteractiveElement {
  /** `a`, `button`, `select`, `input[type=email]` and so on. */
  kind: string
  /** A CSS selector that matches only this element. */
  selector: string
  label: string
}

export interface InteractResult {
  elements: InteractiveElement[]
  /** The same as text, one line per element, ready for a prompt. */
  text: string
}

interface Exports {
  memory: WebAssembly.Memory
  blood_alloc(size: number, align: number): number
  blood_free(ptr: number, size: number): void
  __wasm_call_ctors?(): void
}
interface Core extends Exports {
  bloodstream_open(flags: number, ptr: number, len: number): bigint
  bloodstream_push(handle: bigint, ptr: number, len: number): number
  bloodstream_end(handle: bigint, ptr: number, len: number): number
  bloodstream_meta(handle: bigint): number
  bloodstream_read(handle: bigint, ptr: number, len: number): number
  bloodstream_close(handle: bigint): boolean
  bloodstream_utf8(ptr: number, len: number, units: number): number
}
interface Interact extends Exports {
  bloodstream_interact(ptr: number, len: number): bigint
  bloodstream_interact_size(handle: bigint): number
  bloodstream_interact_read(handle: bigint, ptr: number, len: number): number
  bloodstream_interact_close(handle: bigint): boolean
}

const MINIMAL = 1, FRONTMATTER = 2, METADATA = 4, NO_LINKS = 8

interface HostBuffer { from(buffer: ArrayBufferLike, offset: number, length: number): { write(text: string, length: number, encoding: string): number } }
const host = globalThis as { process?: { versions?: { node?: string } }; Buffer?: HostBuffer; navigator?: { userAgent?: string } }
const encoder = new TextEncoder()
// Node, Bun and Deno can copy a string's UTF-16 straight into the module, which then makes UTF-8 of
// it much faster than TextEncoder does. Workers emulate Buffer, which gains nothing.
const HostBuffer = host.process?.versions?.node && host.navigator?.userAgent !== 'Cloudflare-Workers' ? host.Buffer : undefined

let core: Core | undefined
let loadCore: (() => WebAssembly.Module) | undefined
let loadInteract: (() => WasmSource) | undefined
let interactive: Promise<Interact> | undefined

/** Entry points say here where the modules are. `core` has to be synchronous. */
export function setLoaders(loaders: { core?: () => WebAssembly.Module; interact?: () => WasmSource }): void {
  loadCore = loaders.core
  loadInteract = loaders.interact
}

function start<T extends Exports>(module: WebAssembly.Module): T {
  const exports = new WebAssembly.Instance(module, {}).exports as unknown as T
  exports.__wasm_call_ctors?.()
  return exports
}

async function compile(source: WasmSource): Promise<WebAssembly.Module> {
  const found = await source
  if (found instanceof WebAssembly.Module) return found
  if (typeof Response !== 'undefined' && found instanceof Response) {
    if (!found.ok) throw new Error(`the WASM module could not be loaded: HTTP ${found.status}`)
    return WebAssembly.compile(await found.arrayBuffer())
  }
  return WebAssembly.compile(found as BufferSource)
}

/** Load the converter from `source`. Only needed where it cannot find its module by itself. */
export async function initFrom(source: WasmSource): Promise<void> {
  const module = await compile(source)
  core ??= start<Core>(module)
}

function use(): Core {
  if (core) return core
  if (!loadCore) throw new Error('bloodstream is not loaded yet: await init(source) with the module bloodstream.wasm first')
  return (core = start<Core>(loadCore()))
}

/** Copy text or bytes into the module, call `fn(pointer, length)`, and free the copy. */
function withInput<R>(wasm: Exports & Partial<Core>, input: string | Uint8Array, fn: (ptr: number, len: number) => R): R {
  const size = typeof input === 'string' ? input.length * 3 : input.length
  const ptr = wasm.blood_alloc(size || 1, 16) >>> 0
  try {
    const view = new Uint8Array(wasm.memory.buffer, ptr, size)
    let length = size
    if (typeof input !== 'string') view.set(input)
    else if (HostBuffer && wasm.bloodstream_utf8 && input.length > 256) {
      HostBuffer.from(view.buffer, ptr, size).write(input, input.length, 'utf16le')
      length = wasm.bloodstream_utf8(ptr, size, input.length) >>> 0
    } else length = encoder.encodeInto(input, view).written
    return fn(ptr, length)
  } finally {
    wasm.blood_free(ptr, size || 1)
  }
}

/** Let `read(pointer, length)` fill `size` bytes and decode them. */
function readOutput(wasm: Exports, size: number, read: (ptr: number, len: number) => unknown, decoder: TextDecoder, last: boolean): string {
  if (size === 0) return last ? decoder.decode() : ''
  const ptr = wasm.blood_alloc(size, 16) >>> 0
  try {
    read(ptr, size)
    return decoder.decode(new Uint8Array(wasm.memory.buffer, ptr, size), { stream: !last })
  } finally {
    wasm.blood_free(ptr, size)
  }
}

const list = (value: string | string[] | undefined) => Array.isArray(value) ? value.join(',') : value ?? ''

function open(wasm: Core, options: BloodstreamOptions = {}, extra = 0): bigint {
  const flags = extra | (options.minimal ? MINIMAL : 0) | (options.frontmatter ? FRONTMATTER : 0) | (options.links === false ? NO_LINKS : 0)
  const config = [options.origin ?? '', list(options.exclude), list(options.include)]
  if (config.some(part => part.includes('\0'))) throw new TypeError('options must not contain NUL')
  const handle = withInput(wasm, config.join('\0'), (ptr, len) => wasm.bloodstream_open(flags, ptr, len))
  if (handle === 0n) throw new TypeError('unsupported selector in exclude or include')
  return handle
}

const newDecoder = () => new TextDecoder('utf-8', { ignoreBOM: true })
const wholeDecoder = newDecoder()

const abandoned = typeof FinalizationRegistry === 'undefined' ? undefined
  : new FinalizationRegistry<bigint>(handle => core?.bloodstream_close(handle))

/**
 * Incremental conversion. `push` returns the Markdown that is ready so far; `finish` returns the
 * rest. Joined together, the pieces equal the output of `htmlToMarkdown`.
 */
export class StreamConverter {
  #core = use()
  #handle: bigint | undefined
  #decoder = newDecoder()
  #surrogate = ''

  constructor(options?: BloodstreamOptions) {
    this.#handle = open(this.#core, options)
    abandoned?.register(this, this.#handle, this)
  }

  /** Any split is fine, even inside a tag or a character. */
  push(chunk: string | Uint8Array): string {
    const handle = this.#open()
    if (typeof chunk === 'string') {
      chunk = this.#surrogate + chunk
      const end = chunk.charCodeAt(chunk.length - 1)
      this.#surrogate = end >= 0xd800 && end <= 0xdbff ? chunk.slice(-1) : ''
      if (this.#surrogate) chunk = chunk.slice(0, -1)
    }
    return this.#read(handle, withInput(this.#core, chunk, (ptr, len) => this.#core.bloodstream_push(handle, ptr, len)), false)
  }

  /** @param chunk The last chunk, if it was not pushed. */
  finish(chunk: string | Uint8Array = ''): string {
    const handle = this.#open()
    if (this.#surrogate) {
      if (typeof chunk !== 'string') throw new TypeError('the last chunk ended inside a character')
      chunk = this.#surrogate + chunk
      this.#surrogate = ''
    }
    try {
      return this.#read(handle, withInput(this.#core, chunk, (ptr, len) => this.#core.bloodstream_end(handle, ptr, len)), true)
    } finally {
      this.close()
    }
  }

  /** Release the converter without finishing. `finish` does this for you. */
  close(): void {
    if (this.#handle === undefined) return
    this.#core.bloodstream_close(this.#handle)
    abandoned?.unregister(this)
    this.#handle = undefined
  }

  #open(): bigint {
    if (this.#handle === undefined) throw new Error('this StreamConverter is finished')
    return this.#handle
  }

  #read(handle: bigint, size: number, last: boolean): string {
    return readOutput(this.#core, size >>> 0, (ptr, len) => this.#core.bloodstream_read(handle, ptr, len), this.#decoder, last)
  }
}

/** Convert a whole document. */
export function htmlToMarkdown(html: string | Uint8Array, options?: BloodstreamOptions): string {
  const wasm = use(), handle = open(wasm, options)
  try {
    const size = withInput(wasm, html, (ptr, len) => wasm.bloodstream_end(handle, ptr, len)) >>> 0
    return readOutput(wasm, size, (ptr, len) => wasm.bloodstream_read(handle, ptr, len), wholeDecoder, true)
  } finally {
    wasm.bloodstream_close(handle)
  }
}

/** Convert a whole document and return its title and other metadata as well. */
export function convert(html: string | Uint8Array, options?: Omit<BloodstreamOptions, 'frontmatter'>): ConvertedPage {
  const wasm = use(), handle = open(wasm, options, FRONTMATTER | METADATA)
  const read = (size: number) => readOutput(wasm, size >>> 0, (ptr, len) => wasm.bloodstream_read(handle, ptr, len), wholeDecoder, true)
  try {
    const all = read(withInput(wasm, html, (ptr, len) => wasm.bloodstream_end(handle, ptr, len)))
    const meta = JSON.parse(read(wasm.bloodstream_meta(handle))) as PageMetadata
    // The values are quoted, so the first line that is only `---` ends the block.
    const has = meta.title || meta.description || meta.canonical || Object.keys(meta.og).length > 0
    const end = has && all.startsWith('---\n') ? all.indexOf('\n---\n\n') + 6 : 0
    return { markdown: all.slice(end), frontmatter: all.slice(0, end), ...meta }
  } finally {
    wasm.bloodstream_close(handle)
  }
}

/** Convert HTML while it arrives. The strings that come out are Markdown, in order. */
export function streamHtmlToMarkdown(stream: ReadableStream<string | Uint8Array>, options?: BloodstreamOptions): ReadableStream<string> {
  const converter = new StreamConverter(options), reader = stream.getReader()
  return new ReadableStream<string>({
    async pull(controller) {
      try {
        for (;;) {
          const { done, value } = await reader.read()
          const text = done ? converter.finish() : converter.push(value)
          if (text) controller.enqueue(text)
          if (done) controller.close()
          if (done || text) return
        }
      } catch (error) {
        converter.close()
        reader.cancel(error).catch(() => {})
        throw error
      }
    },
    cancel(reason) {
      converter.close()
      return reader.cancel(reason)
    },
  })
}

/**
 * Every link, button and form field, each with a selector that matches only it. For agents that
 * control a browser. Loads a second module, bloodstream-interact.wasm, the first time.
 * @param source That module, where it cannot be found automatically.
 */
export async function interact(html: string | Uint8Array, source?: WasmSource): Promise<InteractResult> {
  if (!interactive) {
    const from = source ?? loadInteract?.()
    if (!from) throw new Error('interact(html, source) needs the module bloodstream-interact.wasm here')
    interactive = compile(from).then(module => start<Interact>(module))
    // A failed download can be tried again.
    interactive.catch(() => { interactive = undefined })
  }
  const wasm = await interactive
  const handle = withInput(wasm, html, (ptr, len) => wasm.bloodstream_interact(ptr, len))
  try {
    const read = (ptr: number, len: number) => wasm.bloodstream_interact_read(handle, ptr, len)
    const text = readOutput(wasm, wasm.bloodstream_interact_size(handle) >>> 0, read, newDecoder(), true)
    const elements = text.split('\n').filter(Boolean).map((line) => {
      const [, kind = '', selector = '', label] = /^(\S+) (.*?)(?: ("(?:[^"\\]|\\.)*"))?$/.exec(line) ?? []
      return { kind, selector, label: label ? JSON.parse(label) as string : '' }
    })
    return { elements, text }
  } finally {
    wasm.bloodstream_interact_close(handle)
  }
}
