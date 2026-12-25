// `bloodstream/manual`: loads nothing by itself. Call `await init(source)` once, then everything else
// works as usual. For places where the other entry points cannot find the module.
import { initFrom, type WasmSource } from './engine.js'

export * from './api.js'

/** Load the converter from bloodstream.wasm: a compiled module, its bytes, or a response with them. */
export const init = (source: WasmSource): Promise<void> => initFrom(source)
