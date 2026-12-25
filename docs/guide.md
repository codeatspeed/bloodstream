# Guide

## Build it

There is no published package or download yet, so you build it from source. You need
[Blood](https://github.com/anomalyco/blood) 0.0.22, and for the WASM modules LLVM with `wasm-ld`
and `wasm-opt`. On macOS:

```sh
brew install llvm lld binaryen
git clone https://github.com/codeatspeed/bloodstream && cd bloodstream
sh scripts/build.sh
```

That writes `dist/bloodstream`, one file with no dependencies, and two WASM modules. Copy the
binary to any directory on your `PATH`.

Only the Apple silicon build has been made and tested. The WASM build runs wherever Node or a
browser does. An Intel Mac build is blocked by a [compiler bug](../REPRO.md).

## Convert a page

```sh
curl -s https://example.com | bloodstream --minimal
bloodstream page.html -o page.md
```

It reads a file or stdin and writes GitHub Flavored Markdown. Input is read as UTF-8.

`--origin https://example.com/docs/` makes relative links absolute. `--frontmatter` starts the
output with YAML from the title, the meta tags and the canonical link.

## Spend fewer tokens

`--minimal` is for text that goes to a language model. It

- keeps `<main>` when the page has one,
- drops navigation, footers, forms, buttons and hidden elements,
- removes link titles, `#fragment` links and tracking parameters such as `utm_source`,
- writes compact tables.

On the [test pages](../BENCHMARKS.md#tokens) this leaves 5 to 49 % of the tokens of the HTML.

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
label. A browser agent can pick a target from that without reading the page.

## A whole site

```sh
bloodstream llms ./site --origin https://example.com
```

This writes a `.md` file next to every HTML file in the directory, plus `llms.txt` and
`llms-full.txt`.

## JavaScript

```js
import { htmlToMarkdown, StreamConverter, interact } from './dist/bloodstream.js'

htmlToMarkdown('<h1>Hello</h1>', { minimal: true, origin: 'https://example.com/', exclude: '.ad' })

const converter = new StreamConverter({ minimal: true })
for await (const chunk of response.body) process.stdout.write(converter.push(chunk))
process.stdout.write(converter.finish())

await interact('<button>Go</button>')   // button button:nth-of-type(1) "Go"
```

It works in Node, Bun, Deno, browsers and workers. The options `minimal`, `frontmatter`, `origin`,
`exclude` and `include` do what they do on the command line. Splitting, JSON and `llms` are only in
the native program.

## Limits

- It is built in pre-alpha Blood. Expect rough edges.
- With `--minimal`, no Markdown comes out until `<main>` starts or the page ends. `--frontmatter`
  holds everything back until the end.
- Bytes that are not valid UTF-8 become U+FFFD. Other encodings are not detected.
- Named entities cover HTML 4, not the full HTML 5 list.
- Elements nested more than 512 deep keep their text but lose their formatting.
- It does not run scripts. A page that builds itself in the browser has to be rendered first.
