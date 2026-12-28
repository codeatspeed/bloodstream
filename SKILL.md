---
name: bloodstream
description: Convert HTML to clean, token-efficient Markdown with bloodstream, from the command line or from JavaScript. Use when reading a web page or saved HTML, cutting the tokens of a page before giving it to a model, splitting a page into chunks for retrieval, listing the buttons, links and fields an agent can act on, or turning a whole site into Markdown and llms.txt.
license: MIT
compatibility: Node.js 20 or newer for npx. The native program needs nothing.
---

# bloodstream

`npx bloodstream` runs the npm package. A copy built from
[the repository](https://github.com/codeatspeed/bloodstream) is the program `bloodstream`, with the same
options except `crawl` and `sitemap`.

## Read a page

```sh
curl -sL https://example.com/article | npx bloodstream --minimal --origin https://example.com/article
```

- `--minimal` keeps the content and drops menus, forms, hidden elements and tracking parameters. Start
  with it. Leave it out if something you need is missing: the default keeps all visible text.
- `--origin URL` makes relative links absolute. Give the address of the page.
- `--no-links` writes only the text of links and the descriptions of images. Use it when you want to
  read and not to follow links. On pages full of links it saves the most tokens.
- `--exclude '.ad,#comments'` drops more, and `--include 'nav#toc'` keeps something `--minimal` would
  drop. Both take tags, `.class`, `#id` and `[attr=value]`, separated by commas.
- `--frontmatter` starts with YAML: title, description, canonical address. `--json` gives the same as
  one JSON object, with an estimate of the tokens.

It does not run scripts. If the output is nearly empty, the page builds itself in the browser: render it
first, for example with Playwright, and pipe in the HTML.

## Split a page into chunks

```sh
npx bloodstream --minimal --split 800 page.html
```

Chunks have at most about 800 tokens and are cut at headings first, then between blocks, then between
sentences. Code blocks and tables are never cut, so one that is larger stays whole. With `--json` the
chunks are an array in `chunks`.

## Find what can be clicked or filled in

```sh
npx bloodstream --mode interact page.html
```

One line for each button, link and field, with its label and a CSS selector that matches only that
element. Use the selector as it is with Playwright or Puppeteer. Take the HTML from the browser
(`page.content()`), so that the selectors fit the page as it is now.

## Convert a whole site

```sh
npx bloodstream crawl https://example.com/docs/ --out docs --include '/docs/**' --max-pages 50 --minimal
```

It reads the sitemap, or follows links if there is none, respects `robots.txt`, and writes one Markdown
file for each page, with `llms.txt` and `llms-full.txt`. For HTML files you already have:

```sh
npx bloodstream llms dist --origin https://example.com/
```

## See what a site has

```sh
npx bloodstream sitemap https://example.com/ --include '/docs/**'
```

One Markdown list with the links of all pages, grouped by folder. Use it to choose what to read. The address
can also be that of a sitemap. Without a sitemap it follows links, up to `--max-pages`. `--titles` loads every
page for its title and description, which takes longer.

## From JavaScript

```js
import { htmlToMarkdown, interact, splitMarkdown } from 'bloodstream'

const markdown = htmlToMarkdown(html, { minimal: true, links: false, origin: url })
const chunks = splitMarkdown(markdown, { maxTokens: 800 })
const { elements, text } = await interact(html)
```
