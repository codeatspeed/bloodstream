// Installs the package here exactly as npm would publish it, so that the tests see what users get. In CI
// it is the one in package/, which was built for every system.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const at = path => fileURLToPath(new URL(path, import.meta.url))
const npm = (...args) => execFileSync('npm', args, { cwd: at('.'), encoding: 'utf8', shell: process.platform === 'win32' })
const { version } = JSON.parse(readFileSync(at('../../npm/package.json'), 'utf8'))
mkdirSync(at('node_modules'), { recursive: true })
rmSync(at('node_modules/bloodstream'), { recursive: true, force: true })
mkdirSync(at('node_modules/bloodstream'))
const packed = existsSync(at('package')) && readdirSync(at('package')).find(name => name.endsWith('.tgz'))
if (!packed) npm('pack', '../../npm', '--silent')
const tarball = packed ? `package/${packed}` : `bloodstream-${version}.tgz`
execFileSync('tar', ['-xzf', tarball, '-C', 'node_modules/bloodstream', '--strip-components', '1'], { cwd: at('.') })
if (!packed) rmSync(at(tarball))
console.log(`bloodstream ${version} is installed for the tests`)
