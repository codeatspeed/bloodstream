# Guide

## Install it

```sh
npm install bloodstream          # for JavaScript
npx bloodstream --help           # the command line program
```

The package has the native program for macOS on Apple silicon, Linux on x64 and arm64 (glibc 2.34 or newer),
and Windows on x64. Everywhere else it runs the same converter as WASM, with the same options. An Intel Mac
program is blocked by a [compiler bug](../REPRO.md).

To build it from source, you need [Blood](https://github.com/anomalyco/blood) 0.0.22, Node.js, and
LLVM with `wasm-ld` and `wasm-opt`. On macOS:

```sh
brew install llvm lld binaryen
git clone https://github.com/codeatspeed/bloodstream && cd bloodstream
sh scripts/build.sh
npm install ./npm                # in your own project, with the path to this folder
```

That also writes `dist/bloodstream`, the command line program as one file. Copy it to any directory on
your `PATH`. `sh scripts/native.sh` builds only this file and needs only Blood.

## Convert a page

```sh
npx bloodstream https://example.com --minimal
bloodstream page.html -o page.md
curl -s https://example.com | bloodstream --minimal
```

It reads an address, a file or stdin and writes GitHub Flavored Markdown. Files and stdin are read as UTF-8.

Addresses need the npm package, because the native program does not load pages. Relative links become
absolute by themselves. `--header 'cookie: a=b'` sends a header, for pages behind a login. Plain text and
Markdown, such as a README on `raw.githubusercontent.com`, come out as they are.

`--playwright` loads the page in a browser, for pages that build themselves with scripts, and
`--wait-for '.article'` waits until something is there. That needs `npm install playwright`. Where it is
installed, pages with almost no text and pages that answer with HTTP 403 are tried in a browser without being
asked, and `--no-playwright` turns that off. The browser

- says that it is `bloodstream-crawl`, which some sites let in that refuse a headless Chrome without a name,
- reads what is in web components (open shadow trees) and in frames that are large enough to read,
- makes its window as tall as the page, up to 10,000 pixels, for parts that load when they are scrolled to,
- takes what is there if something on the page never finishes loading.

It does not solve puzzles or pretend to be a person. If a site refuses it too, save the page from your own
browser and convert the file.

`--origin https://example.com/docs/` makes relative links absolute. `--frontmatter` starts the
output with YAML from the title, the meta tags and the canonical link. `--json` gives the metadata and
the Markdown as one JSON object.

## Spend fewer tokens

`--minimal` is for text that goes to a language model. It

- keeps `<main>` when the page has one,
- drops navigation, footers, forms, buttons and hidden elements, but not a form that goes around the whole page,
- removes link titles, `#fragment` links and tracking parameters such as `utm_source`,
- writes compact tables.

On the [test pages](../BENCHMARKS.md#tokens) this leaves 5 to 49 % of the tokens of the HTML.

`--no-links` writes only the text of links and the descriptions of images. Use it when the model has to
read a page and not to follow its links. On a long Wikipedia list it goes
from 51 % fewer tokens to 74 %.

Without `--minimal`, all visible text stays, menus included.

## Choose what stays

```sh
bloodstream page.html --minimal --exclude '.ad, #comments, [data-promo]' --include 'nav#toc'
```

A selector is `tag`, `.class`, `#id`, `[attr]` or `[attr=value]`, or a tag followed by those.
Separate several with commas. `--include` wins over `--exclude` and over `--minimal`. There are no
descendant selectors such as `main p`.

## Split into chunks

```sh
bloodstream page.html --split 800
bloodstream page.html --split 800 --json
```

This breaks at headings first, then between blocks, then after sentences. Code blocks and tables
are never cut, so one that is larger than the limit becomes a chunk of its own.

Token counts are estimates. They usually run about 10 % high, which keeps chunks under the limit,
but [unusual vocabulary](../BENCHMARKS.md#is-any-text-lost) can push a chunk over it.

## Map a page for an agent

```sh
bloodstream page.html --mode interact
```

Instead of Markdown, this lists every button, link and form field with a unique CSS selector and a
label. A browser agent can pick a target from that without reading the page:

```js
import { interact } from 'bloodstream'

const { elements, text } = await interact(await page.content())   // page is from Playwright
// Give text to the model, and click what it picks.
await page.click(elements.find(e => e.label === 'Sign in').selector)
```

For coding agents there is a [skill](../SKILL.md) that explains the command line program.

## JavaScript

```js
import { htmlToMarkdown, streamHtmlToMarkdown, convert, splitMarkdown } from 'bloodstream'

htmlToMarkdown(html, { minimal: true, origin: 'https://example.com/', exclude: '.ad' })

// Markdown comes out while HTML is still coming in.
for await (const part of streamHtmlToMarkdown(response.body, { minimal: true })) process.stdout.write(part)

const { markdown, title, description, canonical, og } = convert(html)
const chunks = splitMarkdown(markdown, { maxTokens: 800 })   // [{ text, tokens }]
```

The options are `minimal`, `frontmatter`, `links`, `origin`, `exclude` and `include`, and do what they do
on the command line. `links: false` is `--no-links`.

It works in Node.js 20 and newer, Bun, Deno, Cloudflare Workers and browsers. There is an entry for
Vercel’s edge runtime too. Input can be a string or bytes. In a browser, give it the bytes of a page if you
have them: turning a string into UTF-8 takes longer there than converting it.

```js
// A Cloudflare Worker
import { streamHtmlToMarkdown } from 'bloodstream'

export default {
  async fetch() {
    const page = await fetch('https://example.com/')
    const markdown = streamHtmlToMarkdown(page.body, { minimal: true }).pipeThrough(new TextEncoderStream())
    return new Response(markdown, { headers: { 'content-type': 'text/markdown; charset=utf-8' } })
  },
}
```

If a bundler cannot find the WASM module, load it yourself:

```js
import { htmlToMarkdown, init } from 'bloodstream/manual'

await init(fetch('/bloodstream.wasm'))
```

## Serve Markdown from your site

`bloodstream/middleware` answers clients that send `Accept: text/markdown`, or ask for `/page.md`, with
the Markdown of the page. Everybody else gets the HTML.

```js
import { Hono } from 'hono'
import { createMarkdownMiddleware } from 'bloodstream/middleware'

const app = new Hono()
app.use(createMarkdownMiddleware({ minimal: true }))
```

Without Hono, call it with a `Request` and a function that answers one:
`createMarkdownMiddleware()(request, handler)`. The page is converted as it streams. With `tokens: true` it
is converted as a whole, and an `X-Markdown-Tokens` header gives the estimated size.

In Next.js, in `proxy.js` (`middleware.js` before version 16):

```js
import { NextResponse } from 'next/server'
import { createMarkdownMiddleware, wantsMarkdown } from 'bloodstream/middleware'

const markdown = createMarkdownMiddleware({ minimal: true })

export const proxy = request =>
  wantsMarkdown(request) ? markdown(request, page => fetch(page)) : NextResponse.next()
export const config = { matcher: '/((?!_next/).*)' }
```

In Nuxt, in `server/middleware/markdown.ts`:

```js
import { createMarkdownMiddleware, wantsMarkdown } from 'bloodstream/middleware'

const markdown = createMarkdownMiddleware({ minimal: true })

export default defineEventHandler(event => {
  const request = toWebRequest(event)
  if (wantsMarkdown(request)) return markdown(request, page => fetch(page))
})
```

Both ask the site itself for the HTML, so the page is made as usual. Tried with Next.js 16.5 and Nuxt 4.7.

## Vite

```js
// vite.config.js
import bloodstream from 'bloodstream/vite'

export default { plugins: [bloodstream({ minimal: true, siteUrl: 'https://example.com/' })] }
```

`vite` and `vite preview` then answer like the middleware does, and `vite build` writes a `.md` file next to
every HTML file, with `llms.txt` and `llms-full.txt`.

## A whole site

From a directory of HTML files:

```sh
bloodstream llms ./site --origin https://example.com
```

This writes a `.md` file next to every HTML file, plus `llms.txt` and `llms-full.txt`. In GitHub Actions:

```yaml
- uses: codeatspeed/bloodstream@v0.4.0
  with:
    input-dir: dist
    site-url: https://example.com/
```

`output-dir`, `minimal`, `frontmatter` and `llms-txt` can be set too. This website is
[made into Markdown](https://codeatspeed.github.io/bloodstream/llms.txt) the same way.

From a site that is online, with the npm package:

```sh
npx bloodstream crawl https://example.com/docs/ --include '/docs/**' --max-pages 50 --out docs
```

It reads the sitemap and follows links, because sitemaps are often old or have gaps. It stays on the site and
respects `robots.txt`. `--include` and `--exclude` are paths here, where `*` stays within one part of a path and
`**` does not. The address can also be that of a sitemap, of an RSS or Atom feed, or of a text file with one
address on each line, and then only the pages in it are used.

At the end it says whether that was everything, or how many more pages it found and which option left them out.
Until then it shows how far it is: a line that moves on a terminal, and a new line every 10 seconds in a log.
`--quiet` turns that off.

What it writes:

| Option | |
| --- | --- |
| `--out DIR` | A file for each page, `llms.txt` and `llms-full.txt`. This is the default. Links between the pages lead to their files, so that they work offline; with `--absolute-links` they lead to the site |
| `--single FILE` | All pages in one document, with a table of contents. Links between the pages stay inside it |
| `--jsonl FILE` | One line of JSON for each page, with address, title, description, tokens and Markdown |
| `--images` | The images too, in `images/` |
| `--strip-repeated` | Without the header and footer that most pages share, for sites where `--minimal` does not find them. What repeats in the middle of a page stays |

`-` as `FILE` is stdout. `--minimal`, `--no-links` and `--frontmatter` work as they do for one page.

What it loads:

| Option | |
| --- | --- |
| `--max-pages N` | At most this many pages. Default: 50 |
| `--max-tokens N` | Pages with about this many tokens together, so that they fit a model. Shows the tokens of each |
| `--subdomains` | Pages on subdomains too: for `example.com` also `docs.example.com`, but not the other way round. Each has its own `robots.txt` and sitemap, and gets a directory of its own. `--header` is not sent to them |
| `--common-crawl` | Look in the index of [Common Crawl](https://commoncrawl.org/), a public archive of the web, for pages that nothing links to. Its servers can tell which site you look for |
| `--sitemap-only` | Only pages in the sitemap |
| `--no-sitemap` | Only follow links |
| `--depth N` | At most this many clicks from the start or from a page in the sitemap |
| `--delay SECONDS` | Wait between pages. Where `robots.txt` asks for more, that counts |
| `--concurrency N` | Pages to load at the same time. Default: 8 |
| `--header 'N: V'` | Send this to the site, such as a cookie. Other sites do not get it |
| `--playwright`, `--wait-for` | Load all pages in a browser, as above |
| `--no-playwright` | Never use a browser |

If [Playwright](https://playwright.dev/) is installed in the current directory, pages that have almost no text are
loaded again in a browser, and the others are not. Where that never helps, it stops trying. Without Playwright, it
says how many pages may need it. A page that answers with HTTP 403 is left alone, because that may mean that the site
does not want to be crawled; `--playwright` loads those in a browser as well.

Pages that are there twice are left out: those with the same text under addresses that differ only in `?…`, a slash
at the end or `index.html`, and those that name another page as the original (`rel=canonical`), if the text or the
rest of the address is the same. Links to them lead to the page that is kept.

### When it is interrupted

Pages are kept in a file next to the output while a crawl is under way. If you stop it with Ctrl-C, or the network
goes away, run the same command again within a day and it goes on from there. `--restart` begins again. The file is
deleted at the end. Pages do not have to fit in memory, so a site can be large.

### Keep a copy up to date

```sh
npx bloodstream crawl https://example.com/docs/ --out docs --update
```

The first run remembers the pages in `docs/.bloodstream.jsonl`. Later ones ask the server whether a page is
newer, and say what is new, changed and gone. Servers that cannot answer that send the page again. Files of
pages that are gone are not deleted. Use the same options each time: with others, all pages are loaded again.

### From JavaScript

```js
import { crawlSite, fetchPage } from 'bloodstream/crawl'

const { pages, single, errors, complete, left, cache } = await crawlSite('https://example.com/docs/', {
  minimal: true, include: ['/docs/**'], maxTokens: 100_000, single: true, playwright: 'auto',
  onProgress: ({ phase, done, total }) => console.error(phase, done, total),
})
for (const { url, title, markdown, tokens } of pages) console.log(url, title, tokens)

// `markdown` is only there if the address leads to plain text or Markdown. Then `html` is empty.
const { html, markdown } = await fetchPage('https://example.com/', { headers: { cookie: 'a=b' } })
```

Nothing is written to disk, and a browser is only used with `playwright: true` or `'auto'`. Give the `cache` of one result to the next crawl to load only what changed.

## All links of a site in one file

```sh
npx bloodstream sitemap https://example.com/sitemap.xml -o links.md
```

This writes one Markdown document with a link to every page, nested like the addresses are. Each top-level
folder is a section, and the table of contents links to it:

```md
# example.com

4 pages, from <https://example.com/sitemap.xml>

## Contents

- [Pages](#pages) (1)
- [Docs](#docs) (3)

## Pages

- [Home](https://example.com/)

## Docs

- [Docs](https://example.com/docs/)
- [Getting started](https://example.com/docs/getting-started)
- **Api**
  - [Convert](https://example.com/docs/api/convert)
```

Give it a sitemap, an index of sitemaps, or just the site, whose sitemap it then looks for. It lists all pages in
the sitemap and those that the first page links to. That is quick, because names are made from the addresses.
`--titles` loads all pages, uses their titles and descriptions, and follows their links to find what the sitemap
does not have. Without a sitemap it follows links, up to 50 pages or `--max-pages`. `--search 'install linux'` lists only pages with all of these words in their address or title.
What `crawl` has for loading pages works here too. From JavaScript:

```js
import { siteMap } from 'bloodstream/crawl'

const { markdown, pages, errors } = await siteMap('https://example.com/', { titles: true })
```

## Give it to an agent

Agents that can run commands need only the command line and the [skill](../SKILL.md), which explains when to
use what. For Claude Code:

```sh
mkdir -p ~/.claude/skills/bloodstream
curl -fsSL https://raw.githubusercontent.com/codeatspeed/bloodstream/main/SKILL.md -o ~/.claude/skills/bloodstream/SKILL.md
```

Others can be pointed to the file from their own instructions, such as `AGENTS.md`. Web pages can try to give
an agent instructions, and the skill tells it not to follow them.

## Limits

- It is built in pre-alpha Blood. Expect rough edges.
- With `--minimal`, no Markdown comes out until `<main>` starts or the page ends. `--frontmatter`
  holds everything back until the end.
- Bytes that are not valid UTF-8 become U+FFFD. Other encodings are only read by the middleware and the
  crawler.
- Named entities cover HTML 4, not the full HTML 5 list.
- Elements nested more than 512 deep keep their text but lose their formatting.
- It does not run scripts. A page that builds itself in the browser has to be rendered first, which
  Playwright does for addresses.
- It does not read PDF or Office files.
