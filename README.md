<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/logo-dark.svg">
  <img src="assets/logo.svg" alt="bloodstream" width="460">
</picture>

⚠️ Built in pre-alpha Blood. Single-pass, zero-dependency HTML-to-Markdown engine.

Converts HTML to GitHub Flavored Markdown for LLM and documentation pipelines. It scans the bytes
once, builds no DOM, and streams, so memory stays flat however large the page is. The same engine is
a native CLI and a 77 KB WASM module.

[Guide](docs/guide.md) · [How it works](docs/how-it-works.md) · [Benchmarks](BENCHMARKS.md)

## Benchmarks

Measured on an Apple M2, on the test pages mdream uses for its own benchmarks. Median ms, lower is
better. [BENCHMARKS.md](BENCHMARKS.md) has all pages, eleven other converters, the method and the
missed targets.

| Page | Conversion: bloodstream | mdream 2.3.0 | CLI with startup: bloodstream | mdream 2.3.0 |
| --- | --- | --- | --- | --- |
| Wikipedia, 166 KB | **0.097** | 0.33 | **1.87** | 2.30 |
| GitHub Docs, 430 KB | **0.099** | 0.35 | **1.81** | 2.36 |
| Wikipedia, 1.8 MB | **1.63** | 5.45 | **3.61** | 8.47 |

| | bloodstream | mdream 2.3.0 |
| --- | --- | --- |
| `o200k_base` tokens saved, minimal mode | **51.3–95.4 %** | 44.3–95.2 % |
| WASM, raw / gzip | **77.3 / 36.3 KB** | 292.8 / 129.2 KB (edge), 235.3 / 103.5 KB (markdown-only) |
| CLI peak memory | 2.1–2.6 MiB | **2.1–2.7 MiB** |

## Build

Needs [Blood](https://github.com/anomalyco/blood) 0.0.22. The WASM modules also need LLVM with `wasm-ld`,
and `wasm-opt`; on macOS, `brew install llvm lld binaryen`.

```sh
sh scripts/build.sh     # dist/bloodstream, dist/*.wasm, npm/wasm/
blood test
```

Nothing is published yet, and only the macOS arm64 binary has been built. Elsewhere, use the WASM
build. macOS x64 is blocked by a [compiler bug](REPRO.md).

## Use

```sh
curl -s https://example.com | bloodstream --minimal
bloodstream page.html --frontmatter --origin https://example.com/docs/
bloodstream page.html --minimal --exclude '.ad, #comments, [data-promo]' --include 'nav#toc'
bloodstream page.html --split 800
bloodstream page.html --mode interact
bloodstream page.html --json
bloodstream llms ./site --origin https://example.com
```

```js
import { htmlToMarkdown, StreamConverter, interact } from './dist/bloodstream.js'

htmlToMarkdown('<h1>Hello</h1>', { minimal: true, origin: 'https://example.com/', exclude: '.ad' })
```

The [guide](docs/guide.md) explains every option and the [limits](docs/guide.md#limits).

## Website

`site/` is the website, built with Astro. It reads its numbers from `bench/out/results.json` and its
text from `docs/` and `BENCHMARKS.md`.

```sh
cd site && npm install && npm run dev
```

## License

[MIT](LICENSE). The test pages in `bench/fixtures/` belong to their owners.
