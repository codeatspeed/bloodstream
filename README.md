<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/logo-dark.svg">
  <img src="assets/logo.svg" alt="bloodstream" width="460">
</picture>

⚠️ Built in pre-alpha Blood. Single-pass, zero-dependency HTML-to-Markdown engine.

**As WASM, bloodstream converts HTML 1.3 to 4.2 times as fast from Node as mdream does as a native
Rust addon, on all seven of mdream’s own test pages.**
[Run the comparison in your browser](https://codeatspeed.github.io/bloodstream/benchmarks/#live).

It turns web pages into GitHub Flavored Markdown for language models and docs. It reads the bytes once,
builds no DOM, and streams. The same engine is a command line program, a 78 KB WASM module and a
TypeScript package.

[Guide](docs/guide.md) · [Playground](https://codeatspeed.github.io/bloodstream/playground/) ·
[How it works](docs/how-it-works.md) · [Benchmarks](BENCHMARKS.md)

## Use

```sh
npm install bloodstream
```

**Node.js, Bun, Deno**

```js
import { htmlToMarkdown } from 'bloodstream'

const url = 'https://example.com/'
const html = await (await fetch(url)).text()
console.log(htmlToMarkdown(html, { minimal: true, origin: url }))
```

**Cloudflare Workers**, or anything else that streams

```js
import { streamHtmlToMarkdown } from 'bloodstream'

const page = await fetch('https://example.com/')
const markdown = streamHtmlToMarkdown(page.body, { minimal: true }).pipeThrough(new TextEncoderStream())
return new Response(markdown, { headers: { 'content-type': 'text/markdown; charset=utf-8' } })
```

**Vite**: Markdown from the dev server, and `.md` files with `llms.txt` in the build

```js
import bloodstream from 'bloodstream/vite'

export default { plugins: [bloodstream({ minimal: true, siteUrl: 'https://example.com/' })] }
```

**Hono**: Markdown for clients that ask for it. The guide has
[Next.js and Nuxt](docs/guide.md#serve-markdown-from-your-site).

```js
import { createMarkdownMiddleware } from 'bloodstream/middleware'

app.use(createMarkdownMiddleware({ minimal: true }))
```

**Playwright**: what an agent can click, with selectors

```js
import { interact } from 'bloodstream'

const { elements, text } = await interact(await page.content())
await page.click(elements[0].selector)
```

**GitHub Actions**: your built site as Markdown

```yaml
- uses: codeatspeed/bloodstream@v0.3.0
  with:
    input-dir: dist
    site-url: https://example.com/
```

**Command line**

```sh
npx bloodstream https://example.com --minimal
npx bloodstream page.html --split 800
npx bloodstream crawl https://example.com/docs/ --out docs          # a file for each page
npx bloodstream crawl https://example.com/docs/ --single docs.md    # all pages in one
npx bloodstream sitemap https://example.com/ -o links.md            # only the links
```

**Coding agents** use the command line. [SKILL.md](SKILL.md) tells them how. For Claude Code:

```sh
mkdir -p ~/.claude/skills/bloodstream
curl -fsSL https://raw.githubusercontent.com/codeatspeed/bloodstream/main/SKILL.md -o ~/.claude/skills/bloodstream/SKILL.md
```

## Benchmarks

Measured on an Apple M2, on the test pages mdream uses for its own benchmarks. Median ms, lower is
better. [BENCHMARKS.md](BENCHMARKS.md) has all pages, eleven other converters, the method and the
missed targets.

| Page | From Node: bloodstream, WASM | mdream 2.3.0, native addon | Conversion alone, native: bloodstream | mdream |
| --- | --- | --- | --- | --- |
| Wikipedia, 166 KB | **0.31** | 0.71 | **0.099** | 0.33 |
| GitHub Docs, 430 KB | **0.28** | 1.19 | **0.099** | 0.35 |
| Wikipedia, 1.8 MB | **3.99** | 9.68 | **1.63** | 5.45 |

| | bloodstream | mdream 2.3.0 |
| --- | --- | --- |
| `o200k_base` tokens saved, minimal mode | **51.3–95.4 %** | 44.3–95.2 % |
| The same with `--no-links` | 69.6–96.1 % | |
| WASM, raw / gzip | **78.1 / 36.6 KB** | 292.8 / 129.2 KB (edge), 235.3 / 103.5 KB (markdown-only) |
| CLI peak memory | 2.1–2.6 MiB | 2.1–2.7 MiB |

## Build

`sh scripts/native.sh` builds the command line program and needs only
[Blood](https://github.com/anomalyco/blood) 0.0.22. Everything else also needs Node.js and LLVM with
`wasm-ld` and `wasm-opt`; on macOS, `brew install llvm lld binaryen`.

```sh
sh scripts/build.sh                           # dist/ and the npm package in npm/
blood test                                    # the engine
cd test/parity && npm install && npm test     # the package, as npm would install it
cd test/tear && npm ci && npm test            # the same with random input: `npm test -- RUNS SEED`
cd test/parity && npm run live                # real sites, which needs the internet
```

The tests in `test/tear` use [Tear](https://github.com/anomalyco/tear). They also need `npm --prefix npm ci`
and Bun. Those that open pages in a real browser run if Playwright is there:
`cd test/parity && npm install --no-save playwright && npx playwright install chromium`.

The program is built and tested for macOS (Apple silicon), Linux (x64 and arm64) and Windows (x64). The
package uses WASM everywhere else. macOS on Intel is blocked by a [compiler bug](REPRO.md).

The website in `site/` is built with Astro. It reads its numbers from `bench/out/results.json` and its
text from `docs/` and `BENCHMARKS.md`: `cd site && npm install && npm run dev`.

## License

[MIT](LICENSE). The test pages in `bench/fixtures/` belong to their owners.
