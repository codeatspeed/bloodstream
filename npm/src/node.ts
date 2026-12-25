// Node.js, Bun and Deno: the modules are read from disk at the first call.
import { readFileSync } from 'node:fs'
import { initFrom, setLoaders, type WasmSource } from './engine.js'

export * from './api.js'

declare const WASM_DIR: string
const file = (name: string) => new WebAssembly.Module(readFileSync(new URL(WASM_DIR + name, import.meta.url)))
setLoaders({ core: () => file('bloodstream.wasm'), interact: () => file('bloodstream-interact.wasm') })

/** Not needed here: the converter loads itself. With `source`, it uses that module instead. */
export async function init(source?: WasmSource): Promise<void> {
  if (source) await initFrom(source)
}
