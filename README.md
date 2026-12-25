# Bloodstream

⚠️ Built in pre-alpha Blood. Single-pass, zero-dependency HTML-to-Markdown engine.

`bloodstream` converts HTML to GitHub Flavored Markdown for LLM and docs pipelines. The same core compiles to a native CLI and a small WASM module.

## Install / build

Needs Blood 0.0.22+, Clang, and `wasm-ld`.

```sh
export PATH="$HOME/.blood/bin:$PATH"
sh scripts/build.sh
```

## CLI

```sh
curl -s https://example.com | dist/bloodstream --minimal
dist/bloodstream page.html --frontmatter
dist/bloodstream --mode interact page.html
dist/bloodstream --split 800 page.html
dist/bloodstream llms ./site
```

Flags: `--minimal`, `--frontmatter`, `--exclude`, `--include`, `--split N`, `--mode interact`, `--origin URL`, `--json`, `-o FILE`.

## Library / WASM

```js
import { loadBloodstream } from './dist/bloodstream.js'
const bs = await loadBloodstream()
const md = bs.htmlToMarkdown('<h1>Hello</h1>', { minimal: true })
```

## Benchmarks (this VM)

Native pure conversion, median of 50 runs:

| Fixture | Bloodstream | mdream NAPI |
|---|---|---|
| Wikipedia medium (208014 B) | 0.885 ms | 1.143 ms |
| GitHub Docs (402381 B) | 0.912 ms | 1.176 ms |
| Wikipedia XL (2456193 B) | 9.758 ms | 11.226 ms |

CLI end-to-end median, including startup:

| Fixture | Bloodstream | mdream Node CLI |
|---|---|---|
| Wikipedia medium | 2.271 ms | 41.620 ms |
| GitHub Docs | 2.477 ms | 43.753 ms |
| Wikipedia XL | 14.866 ms | 62.448 ms |

`--minimal` `o200k_base` tokens: 10198 / 6387 / 136182 versus raw HTML 63617 / 125248 / 813660.

WASM: 121385 bytes raw, 46291 bytes gzip. Native stripped binary: 827456 bytes.

Full methodology, competitor rows, RSS, and reproduction commands: [BENCHMARKS.md](BENCHMARKS.md).

## Tests

```sh
blood test
```

## Limitations

- Blood is pre-alpha.
- Windows cross-compile from this Linux VM failed: MSVC import libs (`kernel32.lib`, `ucrt.lib`, …) are not installed.
- `--minimal` still leaves some Wikipedia chrome.
- The splitter uses an approximate token budget, not a full `o200k_base` encoder.
