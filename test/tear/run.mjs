// node run.mjs [RUNS] [SEED] [NAME...]: all tests, as many at a time as there are processors. RUNS is for the quick
// ones; those that start programs or browsers do a share of it. Without a SEED it is a new one each time.
import { spawn } from 'node:child_process'
import { availableParallelism } from 'node:os'
import { fileURLToPath } from 'node:url'

const [runs = '1000', seed = String(Math.floor(Math.random() * 1e6)), ...only] = process.argv.slice(2)
const share = part => String(Math.max(1, Math.ceil(runs * part)))
const property = (name, part = 1) => ({ name, command: process.execPath, args: ['--test', `${name}.test.mjs`], env: { PBT_MAX_RUNS: share(part), PBT_SEED: seed } })
const model = (name, part, env) => ({ name: [name, ...Object.values(env ?? {})].join(' '), command: 'bun', args: ['x', '--no-install', 'tear', 'test', `${name}.tear.ts`, '--runs', share(part), '--seed', seed], env })
const jobs = [
  property('cli', 0.1), property('browser', 0.3), property('web'), property('site'), property('text'), property('convert'), property('hostile'),
  model('converters', 0.3), model('crawl', 0.2), ...['works', 'launch', 'context'].map(mode => model('renderer', 0.3, { PW_MODE: mode })),
].filter(job => !only.length || only.some(name => job.name.startsWith(name)))
if (!jobs.length) throw new Error(`no test is called ${only.join(' or ')}`)
console.log(`${runs} runs, seed ${seed}`)

const run = ({ name, command, args, env }) => new Promise((done) => {
  const start = Date.now(), child = spawn(command, args, { cwd: fileURLToPath(new URL('.', import.meta.url)), env: { ...process.env, ...env } })
  let output = ''
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (d) => { output += d })
  child.on('error', (error) => { output += error.message })
  child.on('close', (status) => {
    console.log(`${status === 0 ? 'ok    ' : 'FAILED'} ${name}, ${((Date.now() - start) / 1000).toFixed(1)} s`)
    if (status !== 0) { console.log(output); process.exitCode = 1 }
    done()
  })
})
await Promise.all(Array.from({ length: Math.min(availableParallelism(), 8) }, async () => { while (jobs.length) await run(jobs.shift()) }))
