// Node.js, Bun and Deno. The modules are JavaScript files with the bytes in them, and not .wasm files
// that are read from disk, because bundlers for servers do not take those along.
import core from 'wasm:bloodstream'
import { initFrom, setLoaders, type WasmSource } from './engine.js'

export * from './api.js'

const bytes = (base64: string) => new Uint8Array(Buffer.from(base64, 'base64'))
setLoaders({
  core: () => new WebAssembly.Module(bytes(core)),
  interact: () => import('wasm:bloodstream-interact').then(module => bytes(module.default)),
})

/** Not needed here: the converter loads itself. With `source`, it uses that module instead. */
export async function init(source?: WasmSource): Promise<void> {
  if (source) await initFrom(source)
}
