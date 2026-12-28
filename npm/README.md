# bloodstream

⚠️ Built in pre-alpha Blood. Single-pass, zero-dependency HTML-to-Markdown engine.

Turns web pages into clean Markdown for language models and docs. It reads the HTML once, builds no DOM,
and can write Markdown while the HTML is still arriving.

```sh
npm install bloodstream
```

```js
import { htmlToMarkdown } from 'bloodstream'

const url = 'https://example.com/'
const html = await (await fetch(url)).text()
console.log(htmlToMarkdown(html, { minimal: true, origin: url }))
```

[Guide](https://codeatspeed.github.io/bloodstream/guide/) ·
[Playground](https://codeatspeed.github.io/bloodstream/playground/) ·
[Benchmarks, with one that runs in your browser](https://codeatspeed.github.io/bloodstream/benchmarks/)

## What is in it

| Import | For |
| --- | --- |
| `bloodstream` | `htmlToMarkdown`, `streamHtmlToMarkdown`, `convert` (with title and description), `splitMarkdown`, `generateLlmsTxt`, `interact` |
| `bloodstream/middleware` | Markdown for clients that send `Accept: text/markdown` or ask for `/page.md` |
| `bloodstream/vite` | The same in the Vite dev server, and `.md` files and `llms.txt` in the build |
| `bloodstream/crawl` | `crawlSite`, which turns a whole site into Markdown, and `siteMap`, which puts all its links in one document |
| `bloodstream/manual` | The first one without automatic loading: call `await init(source)` with the WASM module |

Works in Node.js 20 and newer, Bun, Deno, Cloudflare Workers and browsers, as ES module or CommonJS, with
types. There are no dependencies.

## Command line

```sh
npx bloodstream https://example.com --minimal
npx bloodstream page.html --split 800 --json
npx bloodstream crawl https://example.com/docs/ --out docs          # a file for each page
npx bloodstream crawl https://example.com/docs/ --single docs.md    # all pages in one
npx bloodstream sitemap https://example.com/ -o links.md            # only the links
claude mcp add bloodstream -- npx -y bloodstream mcp                # for agents
npx bloodstream --help
```

This runs a native program on macOS (Apple silicon), Linux (x64 and arm64, glibc) and Windows (x64), and
the WASM module everywhere else, with the same options and the same output. `BLOODSTREAM_WASM=1` chooses
WASM.

## Limits

It does not run scripts: load pages that build themselves in the browser with `--playwright`. It is built in a
pre-alpha language, so expect rough edges. [All limits](https://codeatspeed.github.io/bloodstream/guide/#limits)

MIT
