// JavaScript API for bloodstream.wasm. No dependencies; works in Node, Bun, Deno, browsers and
// workers. The module loads once at import, so every call after that is synchronous.

const MINIMAL = 1
const FRONTMATTER = 2

const encoder = new TextEncoder()
// Node, Bun and Deno can copy a string's UTF-16 straight into the module, which then makes UTF-8 of
// it much faster than TextEncoder does.
const NodeBuffer = globalThis.process?.versions?.node ? globalThis.Buffer : undefined

async function instantiate(name) {
  const url = new URL(name, import.meta.url)
  let source
  if (url.protocol === 'file:' && globalThis.process?.versions?.node) {
    source = (await import('node:fs')).readFileSync(url)
  } else {
    source = await (await fetch(url)).arrayBuffer()
  }
  const { instance } = await WebAssembly.instantiate(source, {})
  instance.exports.__wasm_call_ctors?.()
  return instance.exports
}

const core = await instantiate('./bloodstream.wasm')

/** Copy text or bytes into the module, call `fn(pointer, length)`, and free the copy. */
function withInput(exports, input, fn) {
  const size = typeof input === 'string' ? input.length * 3 : input.length
  const ptr = exports.blood_alloc(size || 1, 16) >>> 0
  try {
    const view = new Uint8Array(exports.memory.buffer, ptr, size)
    let length = size
    if (typeof input !== 'string') view.set(input)
    else if (NodeBuffer && exports.bloodstream_utf8 && input.length > 256) {
      NodeBuffer.from(view.buffer, ptr, size).write(input, input.length, 'utf16le')
      length = exports.bloodstream_utf8(ptr, size, input.length) >>> 0
    } else length = encoder.encodeInto(input, view).written
    return fn(ptr, length)
  } finally {
    exports.blood_free(ptr, size || 1)
  }
}

/** Let `read(pointer, length)` fill `size` bytes and decode them. */
function readOutput(exports, size, read, decoder, last) {
  if (size === 0) return last ? decoder.decode() : ''
  const ptr = exports.blood_alloc(size, 16) >>> 0
  try {
    read(ptr, size)
    return decoder.decode(new Uint8Array(exports.memory.buffer, ptr, size), { stream: !last })
  } finally {
    exports.blood_free(ptr, size)
  }
}

const list = value => Array.isArray(value) ? value.join(',') : value ?? ''

function open(options = {}) {
  if (options.interact || options.mode === 'interact') throw new TypeError('use interact(html) for the interactive element map')
  const flags = (options.minimal ? MINIMAL : 0) | (options.frontmatter ? FRONTMATTER : 0)
  const config = [options.origin ?? '', list(options.exclude), list(options.include)]
  if (config.some(part => part.includes('\0'))) throw new TypeError('options must not contain NUL')
  const handle = withInput(core, config.join('\0'), (ptr, len) => core.bloodstream_open(flags, ptr, len))
  if (handle === 0n) throw new TypeError('unsupported selector in exclude or include')
  return handle
}

const newDecoder = () => new TextDecoder('utf-8', { ignoreBOM: true })
const wholeDecoder = newDecoder()

const abandoned = new FinalizationRegistry(handle => core.bloodstream_close(handle))

/**
 * Incremental conversion. `push` returns the Markdown that is ready so far; `finish` returns the
 * rest. Joined together, the pieces equal the output of `htmlToMarkdown`.
 */
export class StreamConverter {
  #handle
  #decoder = newDecoder()
  #surrogate = ''

  /**
   * @param {{minimal?: boolean, frontmatter?: boolean, origin?: string,
   *   exclude?: string | string[], include?: string | string[]}} [options]
   */
  constructor(options) {
    this.#handle = open(options)
    abandoned.register(this, this.#handle, this)
  }

  /** @param {string | Uint8Array} chunk Any split is fine, even inside a tag or a character. */
  push(chunk) {
    this.#open()
    if (typeof chunk === 'string') {
      chunk = this.#surrogate + chunk
      const end = chunk.charCodeAt(chunk.length - 1)
      this.#surrogate = end >= 0xd800 && end <= 0xdbff ? chunk.slice(-1) : ''
      if (this.#surrogate) chunk = chunk.slice(0, -1)
    }
    return this.#read(withInput(core, chunk, (ptr, len) => core.bloodstream_push(this.#handle, ptr, len)), false)
  }

  /** @param {string | Uint8Array} [chunk] The last chunk, if it was not pushed. */
  finish(chunk = '') {
    this.#open()
    if (this.#surrogate) {
      if (typeof chunk !== 'string') throw new TypeError('the last chunk ended inside a character')
      chunk = this.#surrogate + chunk
      this.#surrogate = ''
    }
    try {
      return this.#read(withInput(core, chunk, (ptr, len) => core.bloodstream_end(this.#handle, ptr, len)), true)
    } finally {
      this.close()
    }
  }

  /** Release the converter without finishing. `finish` does this for you. */
  close() {
    if (this.#handle === undefined) return
    core.bloodstream_close(this.#handle)
    abandoned.unregister(this)
    this.#handle = undefined
  }

  #open() {
    if (this.#handle === undefined) throw new Error('this StreamConverter is finished')
  }

  #read(size, last) {
    return readOutput(core, size >>> 0, (ptr, len) => core.bloodstream_read(this.#handle, ptr, len), this.#decoder, last)
  }
}

/**
 * Convert a whole document.
 * @param {string | Uint8Array} html
 * @param {ConstructorParameters<typeof StreamConverter>[0]} [options]
 * @returns {string}
 */
export function htmlToMarkdown(html, options) {
  const handle = open(options)
  try {
    const size = withInput(core, html, (ptr, len) => core.bloodstream_end(handle, ptr, len)) >>> 0
    return readOutput(core, size, (ptr, len) => core.bloodstream_read(handle, ptr, len), wholeDecoder, true)
  } finally {
    core.bloodstream_close(handle)
  }
}

let interactModule

/**
 * One line per interactive element with a selector and label, for browser agents. Loads
 * bloodstream-interact.wasm on first use.
 * @param {string | Uint8Array} html
 * @returns {Promise<string>}
 */
export async function interact(html) {
  const e = await (interactModule ??= instantiate('./bloodstream-interact.wasm'))
  const handle = withInput(e, html, (ptr, len) => e.bloodstream_interact(ptr, len))
  try {
    const read = (ptr, len) => e.bloodstream_interact_read(handle, ptr, len)
    return readOutput(e, e.bloodstream_interact_size(handle) >>> 0, read, newDecoder(), true)
  } finally {
    e.bloodstream_interact_close(handle)
  }
}
