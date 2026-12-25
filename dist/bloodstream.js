/** Zero-dependency JS wrapper for dist/bloodstream.wasm */
const FLAG_MINIMAL = 1
const FLAG_FRONTMATTER = 2
const FLAG_INTERACT = 4

function flagsFrom(options = {}) {
  let flags = 0
  if (options.minimal) flags |= FLAG_MINIMAL
  if (options.frontmatter) flags |= FLAG_FRONTMATTER
  if (options.interact || options.mode === 'interact') flags |= FLAG_INTERACT
  return flags
}

export async function loadBloodstream(wasmBytes) {
  const bytes = wasmBytes ?? (typeof process !== 'undefined'
    ? (await import('node:fs')).readFileSync(new URL('./bloodstream.wasm', import.meta.url))
    : await (await fetch(new URL('./bloodstream.wasm', import.meta.url))).arrayBuffer())
  const { instance } = await WebAssembly.instantiate(bytes, {})
  const e = instance.exports
  if (e.__wasm_call_ctors) e.__wasm_call_ctors()
  return new BloodstreamModule(e)
}

export class BloodstreamModule {
  constructor(exports) {
    this.e = exports
  }

  htmlToMarkdown(html, options = {}) {
    const input = typeof html === 'string' ? new TextEncoder().encode(html) : html
    const flags = flagsFrom(options)
    const inPtr = this.e.blood_alloc(input.length || 1, 16) >>> 0
    if (input.length) new Uint8Array(this.e.memory.buffer, inPtr, input.length).set(input)
    let cap = Math.max(256, input.length * 2 + 64)
    let outPtr = this.e.blood_alloc(cap, 16) >>> 0
    let n = this.e.bloodstream_convert(inPtr, input.length, flags, outPtr, cap) >>> 0
    if (n > cap) {
      this.e.blood_free(outPtr, cap)
      cap = n
      outPtr = this.e.blood_alloc(cap, 16) >>> 0
      n = this.e.bloodstream_convert(inPtr, input.length, flags, outPtr, cap) >>> 0
    }
    const md = new TextDecoder().decode(new Uint8Array(this.e.memory.buffer, outPtr, n))
    this.e.blood_free(inPtr, input.length || 1)
    this.e.blood_free(outPtr, cap)
    return md
  }
}

export class StreamConverter {
  constructor(mod, options = {}) {
    this.mod = mod
    this.options = options
    this.chunks = []
  }
  push(chunk) {
    this.chunks.push(typeof chunk === 'string' ? chunk : new TextDecoder().decode(chunk))
  }
  finish() {
    return this.mod.htmlToMarkdown(this.chunks.join(''), this.options)
  }
}

export async function htmlToMarkdown(html, options = {}) {
  const mod = await loadBloodstream()
  return mod.htmlToMarkdown(html, options)
}
