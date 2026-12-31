// Pages in a real browser. Only runs where there is one:
//   npm install --no-save playwright && npx playwright install chromium
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { after, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { convert } from 'bloodstream'
import { crawlSite, fetchPage } from 'bloodstream/crawl'

const here = fileURLToPath(new URL('.', import.meta.url))
let skip = false
try { createRequire(import.meta.url).resolve('playwright') } catch { skip = 'Playwright is not installed here' }

const agents = {}, accepts = {}
const late = '<script>new IntersectionObserver((e,o)=>{if(e[0].isIntersecting){o.disconnect();fetch("/more").then(r=>r.text()).then(t=>{s.innerHTML=t})}}).observe(s)</script>'
const pages = {
  '/component': '<h1>T</h1><x-a><b slot=name>named</b><i>rest</i></x-a><p>a &lt;b&gt; &amp;amp;</p><script>customElements.define("x-a",class extends HTMLElement{constructor(){super();this.attachShadow({mode:"open"}).innerHTML="<style>p{color:red}</style><p>shadow <slot name=name></slot></p><slot></slot><slot name=none>fallback</slot>"}})</script>',
  '/frames': '<main><p>before</p><iframe src="/in/frame" width=600 height=400></iframe><p>after</p></main><iframe src="/in/small" width=20 height=20></iframe>',
  '/in/frame': '<main><p>framed <a href="next">link</a></p></main>', '/in/small': '<p>pixel</p>',
  '/wrapped': '<h1>T</h1><iframe src="/in/wrapper" width=600 height=400></iframe><iframe src="/in/made" width=600 height=400></iframe>', '/in/wrapper': '<iframe src="/in/frame" width=500 height=300></iframe>',
  '/in/made': '<x-b></x-b><script>customElements.define("x-b",class extends HTMLElement{constructor(){super();this.attachShadow({mode:"open"}).innerHTML="<p>made in a frame</p>"}})</script>',
  '/tall': `<h1>T</h1><div style="height:4000px"></div><div id=s style="height:20px"></div>${late}`, '/more': '<p>scrolled to</p>',
  '/feed': '<h1>T</h1><div style="height:900px"></div><script>let n=0;addEventListener("scroll",()=>{if(n<3&&scrollY+innerHeight>=document.documentElement.scrollHeight-1){const p=document.createElement("p");p.style.height="500px";p.textContent="part "+ ++n;document.body.append(p)}})</script>',
  '/framesets': '<title>T</title><frameset rows="50%,50%"><frame src="/in/frame"><frameset cols="50%,50%"><frame src="/in/small"><frame src="/in/wrapper"></frameset><noframes>no frames</noframes></frameset>',
  '/hangs': '<h1>T</h1><p>there</p><img src="/never">',
  '/readme.md': [200, '# T\n\n<b>a</b> \\*b\n', 'text/markdown; charset=utf-8'], '/a.txt': [200, 'a < b\n', 'text/plain'],
  '/refused': [403, '<p>no</p>'], '/gone': [404, 'none'],
}
const server = createServer((req, res) => {
  const agent = agents[req.url] = req.headers['user-agent']
  accepts[req.url] = req.headers.accept
  if (req.url === '/never') return
  if (req.url === '/browsers') return res.writeHead(/Chrome\//.test(agent) && !/Headless/.test(agent) ? 200 : 403, { 'content-type': 'text/html' }).end('<h1>Let in</h1>')
  const found = pages[req.url] ?? [404, 'none'], [status, body, type = 'text/html'] = Array.isArray(found) ? found : [200, found]
  res.writeHead(status, { 'content-type': type }).end(body)
})
await new Promise(done => server.listen(0, '127.0.0.1', done))
after(() => { server.closeAllConnections(); server.close() })
const base = `http://127.0.0.1:${server.address().port}`
const read = async (path, options) => convert((await fetchPage(base + path, { playwright: true, ...options })).html).markdown
const cli = (...args) => new Promise((done) => {
  const child = spawn(process.execPath, [`${here}node_modules/bloodstream/bin/bloodstream.mjs`, ...args], { cwd: here })
  let stdout = '', stderr = ''
  child.stdout.on('data', (d) => { stdout += d })
  child.stderr.on('data', (d) => { stderr += d })
  child.on('close', status => done({ status, stdout, stderr }))
})

test('reads what is in web components', { skip }, async () => {
  assert.equal(await read('/component'), '# T\n\nshadow **named**\n\n*rest*fallback\n\na \\<b> \\&amp;\n')
  assert.ok(!(await read('/component', { whole: false })).includes('shadow'))
})

test('reads frames in their place, and not the small ones', { skip }, async () => {
  assert.equal(await read('/frames'), `before\n\nframed [link](${base}/in/next)\n\nafter\n`)
})

test('reads frames that have only a frame or a web component in them', { skip }, async () => {
  assert.equal(await read('/wrapped'), `# T\n\nframed [link](${base}/in/next)\n\nmade in a frame\n`)
})

test('reads the frames of a frameset', { skip }, async () => {
  const link = `framed [link](${base}/in/next)\n`
  assert.equal(await read('/framesets'), `${link}\npixel\n\n${link}`)
})

test('reads what only loads when it is scrolled to', { skip }, async () => {
  assert.equal(await read('/tall'), '# T\n\nscrolled to\n')
  assert.equal(await read('/feed'), '# T\n\npart 1\n\npart 2\n\npart 3\n')
})

test('takes a page that never finishes loading', { skip }, async () => {
  assert.match(await read('/hangs', { timeout: 3000 }), /there/)
})

test('says who it is, and tries a browser where a page is refused', { skip }, async () => {
  const page = await fetchPage(`${base}/browsers`, { playwright: 'auto' })
  assert.deepEqual([page.rendered, convert(page.html).markdown], [true, '# Let in\n'])
  assert.match(agents['/browsers'], /bloodstream-crawl; \+https:\/\/github.*\) Chrome\/\d+\.0\.0\.0/)
  await assert.rejects(fetchPage(`${base}/browsers`), /^Error: HTTP 403$/)
  await assert.rejects(fetchPage(`${base}/refused`, { playwright: 'auto' }), /in a browser too/)
  await assert.rejects(fetchPage(`${base}/refused`, { playwright: true }), /in a browser too/)
  await assert.rejects(fetchPage(`${base}/gone`, { playwright: 'auto' }), /^Error: HTTP 404$/)
  const { stdout, status } = await cli(`${base}/browsers`)
  assert.deepEqual([status, stdout], [0, '# Let in\n'])
  // A crawl takes a refusal as an answer, unless it is told to use a browser.
  assert.deepEqual((await crawlSite(`${base}/browsers`, { playwright: 'auto', sitemap: false })).errors.map(e => e.reason), ['HTTP 403'])
  assert.equal((await crawlSite(`${base}/browsers`, { playwright: true, sitemap: false })).pages.length, 1)
})

test('text in a browser stays as it is', { skip }, async () => {
  assert.deepEqual(await fetchPage(`${base}/readme.md`, { playwright: true }), { url: `${base}/readme.md`, html: '', markdown: pages['/readme.md'][1], rendered: true })
})

test('plain text and Markdown stay as they are', async () => {
  assert.deepEqual(await fetchPage(`${base}/a.txt`), { url: `${base}/a.txt`, html: '', markdown: 'a < b\n', rendered: false })
  // Some sites have Markdown of their own for whoever asks, which would not follow the options.
  assert.ok(!/markdown|plain/.test(accepts['/a.txt']))
  assert.equal((await cli(`${base}/readme.md`, '--minimal', '--no-playwright')).stdout, pages['/readme.md'][1])
  assert.equal(JSON.parse((await cli(`${base}/readme.md`, '--json')).stdout).markdown, pages['/readme.md'][1])
  const none = await cli(`${base}/readme.md`, '--mode', 'interact')
  assert.deepEqual([none.status, none.stdout], [1, ''])
})

test('a refused page says that a browser may help', { skip: !skip && 'Playwright is installed here' }, async () => {
  const { status, stderr } = await cli(`${base}/refused`)
  assert.equal(status, 1)
  assert.match(stderr, /HTTP 403\. The site may let a browser in, but playwright is not installed/)
  assert.equal((await cli(`${base}/refused`, '--no-playwright')).stderr, 'bloodstream: HTTP 403\n')
})
