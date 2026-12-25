// Browsers, and any bundler that does not say what it builds for. The module loads during the import,
// so every call after that is synchronous. Also works in Node.js from a plain file.
import { initFrom, setLoaders, type WasmSource } from './engine.js'

export * from './api.js'

async function load(url: URL): Promise<BufferSource | Response> {
  if (url.protocol !== 'file:') return fetch(url)
  const node = 'node:fs/promises'
  return (await import(/* @vite-ignore */ /* webpackIgnore: true */ node)).readFile(url)
}

setLoaders({ interact: () => load(new URL('./bloodstream-interact.wasm', import.meta.url)) })
await initFrom(load(new URL('./bloodstream.wasm', import.meta.url)))

/** Not needed here: importing this file has loaded the converter. */
export async function init(source?: WasmSource): Promise<void> {
  if (source) await initFrom(source)
}
