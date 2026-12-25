// The GitHub Action in action.yml. Built into dist/action/, which is committed: an action runs from its
// repository, without an install or a build.
import { appendFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { convertDirectory } from './directory.js'

const input = (name: string) => process.env[`INPUT_${name.toUpperCase()}`]?.trim() ?? ''
const flag = (name: string) => {
  const value = input(name).toLowerCase()
  if (!['', 'true', 'false'].includes(value)) throw new Error(`${name} must be true or false, not ${value}`)
  return value !== 'false'
}

try {
  const from = input('input-dir')
  if (!from) throw new Error('input-dir is required')
  const to = resolve(input('output-dir') || from)
  const pages = await convertDirectory(resolve(from), {
    outDir: to,
    minimal: flag('minimal'),
    frontmatter: flag('frontmatter'),
    llmsTxt: flag('llms-txt'),
    siteUrl: input('site-url') || undefined,
  })
  if (!pages.length) throw new Error(`there are no HTML files in ${from}`)
  console.log(`${pages.length} pages as Markdown in ${to}`)
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `pages=${pages.length}\n`)
} catch (error) {
  console.log(`::error title=bloodstream::${(error as Error).message.replace(/%/g, '%25').replace(/\r?\n/g, '%0A')}`)
  process.exitCode = 1
}
