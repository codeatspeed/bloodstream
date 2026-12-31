import { fileURLToPath } from 'node:url'
import { property } from '@anomaly/tear/pbt'
import { propTest } from '@anomaly/tear/pbt/node'

const at = path => fileURLToPath(new URL(path, import.meta.url))
export const repository = at('../../'), bin = at('node_modules/bloodstream/bin/bloodstream.mjs')
export const native = at(`node_modules/bloodstream/native/${process.platform}-${process.arch}/bloodstream`)

/** PBT_MAX_RUNS and PBT_SEED, which run.mjs sets, say how often and with what. */
export const check = (name, ...rest) => propTest(name, { failureDir: 'none', timeout: 600_000 }, property(...rest))
export const ticks = async (n) => { while (n-- > 0) await Promise.resolve() }
export const answer = (url, body, { status = 200, type = 'text/html', headers = {} } = {}) => {
  const response = new Response(body, { status, headers: { ...(type && { 'content-type': type }), ...headers } })
  Object.defineProperty(response, 'url', { value: url })
  return response
}
