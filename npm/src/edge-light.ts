// Vercel Edge and Next.js middleware: `?module` gives a compiled module.
import core from './bloodstream.wasm?module'
import { initFrom, setLoaders, type WasmSource } from './engine.js'

export * from './api.js'

setLoaders({ core: () => core, interact: () => import('./bloodstream-interact.wasm?module').then(m => m.default) })

/** Not needed here: the converter loads itself. */
export async function init(source?: WasmSource): Promise<void> {
  if (source) await initFrom(source)
}
