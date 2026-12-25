# Benchmarks

Measured on the machine below on 2026-12-25 by the scripts in `bench/`, on the test pages mdream uses for its own benchmarks and against the libraries it compares itself with, in the same settings. Raw results: [`bench/out/results.json`](bench/out/results.json).

## Setup

- Apple M2 (8 cores), 16 GB, macOS 27.0.1, on battery power
- Blood 0.0.22 (`#609f4152`), Rust 1.100.1, Node 24.24.0, hyperfine 2.0.0
- mdream 2.3.0: Rust library, CLI, native addon, WASM and `@mdream/js`
- JavaScript: turndown 7.2.2 with turndown-plugin-gfm 1.0.2, node-html-markdown 2.0.0, rehype-remark 10.0.1 with remark-gfm 4.0.1, `@kreuzberg/html-to-markdown-node` 3.7.2
- Rust crates: htmd 0.5.5, html2md 0.2.17, html2md-rs 0.12.2, mdka 3.3.0, html_to_markdown 0.1.0, fast_html2md 0.0.63
- CLIs: html-to-markdown-cli 4.1.1 (Rust), html2markdown 2.5.3 (Go)

| Page | Source | Bytes |
| --- | --- | ---: |
| wikipedia-small | Wikipedia, Order (biology) | 166,054 |
| github-markdown-complete | GitHub Docs, Basic writing and formatting syntax | 429,661 |
| wikipedia-largest | Wikipedia, List of chiropterans | 1,813,514 |
| mdn-array | MDN, Array | 235,421 |
| react-learn | React docs, Learn | 265,127 |
| vuejs-docs | Vue docs, Introduction | 112,239 |
| nuxt-example | A small Nuxt demo page | 3,577 |

These seven files are byte for byte the ones in the mdream 2.3.0 repository. mdream publishes numbers for the first three. The native table has three more pages, saved for this project: newer copies of the first two, and a 2.46 MB Wikipedia article.

As a check on the setup, mdream's Rust library took 0.33, 0.35 and 5.45 ms here on those three pages. Its README reports 0.34, 0.41 and 5.20 ms on its author's machine.

## Targets

| | Target | Measured | |
| --- | --- | --- | --- |
| Conversion, 166 KB / 430 KB / 1.8 MB | 0.34 / 0.41 / 5.20 ms | 0.097 / 0.099 / 1.63 ms | met |
| CLI end to end, 166 KB | 1.4 ms | 1.87 ms | **missed** |
| CLI end to end, 430 KB / 1.8 MB | 2.1 / 10.1 ms | 1.81 / 3.61 ms | met |
| Token reduction, `--minimal` | 70–92 % | 76.0–95.4 % on five of seven pages | **missed on two** |
| Body text lost | none | none | met |
| WASM | < 80 KB raw | 77.3 KB raw, 36.3 KB gzip | met, without interact mode |
| Stripped CLI | < 3 MB | 0.78 MB | met |

The 1.4 ms target is out of reach on this machine, where an empty C program already takes 1.33 ms.

The two pages below 70 % are nearly all content. wikipedia-largest is a list of all bat genera in tables (51.3 %, mdream 44.3 %), and nuxt-example is a short demo page (69.6 %, mdream 64.7 %).

## Native library

Conversion only, in process. Median ms of 60 runs after 8 warmups; the middle of three interleaved rounds.

`scripts/build.sh` builds bloodstream with a profile, and mdream is built with its normal release settings. The profile makes it 14 % faster on average; without it, wikipedia-small takes 0.12 ms and wikipedia-largest 1.91 ms. The profile is recorded on wikipedia-medium, github-docs-large and wikipedia-xl, so those three rows flatter bloodstream a little. mdream's seven pages are not used for it.

| Page | bloodstream | mdream | bloodstream `--minimal` | mdream minimal |
| --- | ---: | ---: | ---: | ---: |
| wikipedia-small | **0.097** | 0.33 | **0.052** | 0.44 |
| github-markdown-complete | **0.099** | 0.35 | **0.064** | 0.41 |
| wikipedia-largest | **1.63** | 5.44 | **1.62** | 6.61 |
| mdn-array | **0.12** | 0.58 | **0.10** | 0.58 |
| react-learn | **0.089** | 0.37 | **0.10** | 0.58 |
| vuejs-docs | **0.049** | 0.18 | **0.044** | 0.21 |
| nuxt-example | **0.001** | 0.005 | **0.001** | 0.009 |
| wikipedia-medium | **0.11** | 0.36 | **0.072** | 0.50 |
| github-docs-large | **0.080** | 0.32 | **0.057** | 0.49 |
| wikipedia-xl | **1.35** | 3.72 | **1.25** | 4.95 |

The other Rust crates, on mdream's pages. 60 runs after 3 warmups, or as many as fit into two seconds.

| Page | bloodstream | html2md-rs | fast_html2md | html_to_markdown | htmd | mdka | html2md |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| wikipedia-small | **0.097** | 1.40 | 1.65 | 2.24 | 2.67 | 3.51 | 3.56 |
| github-markdown-complete | **0.099** | 1.64 | 1.42 | 3.47 | 4.64 | 5.13 | 5.76 |
| wikipedia-largest | **1.63** | 18.5 | 19.3 | 25.8 | 31.4 | 45.0 | gave up after 30 s |
| mdn-array | **0.12** | 1.60 | 1.71 | 2.73 | 3.08 | 4.26 | 3.72 |
| react-learn | **0.089** | 1.75 | 1.37 | 2.59 | 2.91 | 4.16 | 3.57 |
| vuejs-docs | **0.049** | 0.87 | 0.70 | 1.44 | 1.60 | 2.03 | 1.92 |
| nuxt-example | **0.001** | 0.017 | 0.029 | 0.029 | 0.041 | 0.053 | 0.048 |

html2md had 30 seconds for each page, warmups included. On wikipedia-largest it did not finish.

## From Node

Median ms, strings in and out. 50 runs after 20 warmups; a library that needs more than two seconds for that stops early.

| Page | bloodstream (WASM) | mdream (WASM) | mdream (native addon) | @mdream/js | html-to-markdown (native addon) | turndown + GFM | node-html-markdown | rehype-remark |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| wikipedia-small | **0.32** | 0.78 | 0.72 | 3.83 | 7.39 | 12.9 | 14.0 | 35.9 |
| github-markdown-complete | **0.28** | 1.07 | 1.19 | 5.87 | 13.2 | 16.2 | 17.8 | 47.0 |
| wikipedia-largest | **3.99** | 11.0 | 9.68 | 75.0 | 153.9 | 278.4 | 12,949 | 858.0 |
| mdn-array | **0.33** | 1.20 | 1.10 | 6.36 | 7.93 | 16.2 | 39.3 | 53.3 |
| react-learn | **0.22** | 0.89 | 0.89 | 5.31 | 13.0 | 19.2 | 11.4 | 43.0 |
| vuejs-docs | **0.13** | 0.42 | 0.42 | 2.63 | 6.40 | 9.38 | 3.78 | 25.6 |
| nuxt-example | **0.006** | 0.015 | 0.007 | 0.083 | 0.038 | 0.17 | 0.050 | 0.59 |

node-html-markdown on wikipedia-largest is a single run.

## Streaming

Median ms for a `ReadableStream` of 16 KB string chunks, as in mdream's stream benchmark.

| Page | bloodstream (WASM) | mdream (native addon) | @mdream/js |
| --- | ---: | ---: | ---: |
| wikipedia-small | **0.32** | 0.72 | 4.65 |
| github-markdown-complete | **0.36** | 1.23 | 6.83 |
| wikipedia-largest | **4.25** | 9.75 | 82.5 |
| mdn-array | **0.34** | 1.14 | 7.27 |
| react-learn | **0.26** | 0.93 | 6.02 |
| vuejs-docs | **0.14** | 0.43 | 2.83 |
| nuxt-example | **0.008** | 0.011 | 0.080 |

## Command line

The whole process, page on stdin, no shell (`hyperfine -N`). Median ms of 300 runs after 10 warmups, 50 runs for the two slower tools.

| Page | bloodstream | mdream | html-to-markdown (Rust) | html2markdown (Go) | Empty C program |
| --- | ---: | ---: | ---: | ---: | ---: |
| wikipedia-small | **1.87** | 2.30 | 9.32 | 7.70 | 1.33 |
| github-markdown-complete | **1.81** | 2.36 | 13.8 | 8.07 | 1.32 |
| wikipedia-largest | **3.61** | 8.47 | 143.8 | 92.7 | 1.32 |
| mdn-array | **1.90** | 2.58 | 13.4 | 8.81 | 1.32 |
| react-learn | **1.85** | 2.35 | 13.4 | 7.25 | 1.32 |
| vuejs-docs | **1.76** | 2.05 | 8.98 | 5.04 | 1.32 |
| nuxt-example | **1.65** | 1.71 | 3.48 | 2.85 | 1.32 |

## Memory

Peak resident memory of the CLI in MiB, page on stdin, median of 5 runs. mdream uses slightly less on most pages.

| Page | bloodstream | mdream | html-to-markdown (Rust) | html2markdown (Go) |
| --- | ---: | ---: | ---: | ---: |
| wikipedia-small | 2.5 | **2.3** | 12.1 | 11.3 |
| github-markdown-complete | 2.5 | **2.4** | 14.7 | 11.4 |
| wikipedia-largest | **2.6** | 2.7 | 61.4 | 39.2 |
| mdn-array | 2.5 | **2.3** | 14.0 | 11.7 |
| react-learn | 2.4 | **2.3** | 15.1 | 11.2 |
| vuejs-docs | 2.4 | **2.2** | 12.9 | 8.6 |
| nuxt-example | **2.1** | **2.1** | 9.0 | 6.6 |

## Tokens

Counted with `o200k_base`. The default modes of bloodstream and mdream are about equal, and mdream is slightly smaller on two pages.

| Page | HTML | bloodstream | bloodstream `--minimal` | mdream | mdream minimal | turndown + GFM | node-html-markdown |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| wikipedia-small | 47,332 | **14,428 (−69.5%)** | **4,108 (−91.3%)** | 14,486 (−69.4%) | 12,255 (−74.1%) | 20,965 (−55.7%) | 15,731 (−66.8%) |
| github-markdown-complete | 117,324 | 9,813 (−91.6%) | **6,027 (−94.9%)** | **9,783 (−91.7%)** | 6,152 (−94.8%) | 70,954 (−39.5%) | 9,839 (−91.6%) |
| wikipedia-largest | 611,333 | 355,861 (−41.8%) | **297,677 (−51.3%)** | **353,573 (−42.2%)** | 340,573 (−44.3%) | 488,086 (−20.2%) | 382,626 (−37.4%) |
| mdn-array | 64,855 | **20,353 (−68.6%)** | **15,572 (−76.0%)** | 22,714 (−65.0%) | 16,775 (−74.1%) | 20,770 (−68.0%) | 22,102 (−65.9%) |
| react-learn | 93,308 | **5,911 (−93.7%)** | **4,258 (−95.4%)** | 6,341 (−93.2%) | 4,436 (−95.2%) | 19,414 (−79.2%) | 5,912 (−93.7%) |
| vuejs-docs | 43,239 | **4,393 (−89.8%)** | **2,728 (−93.7%)** | 4,619 (−89.3%) | 2,797 (−93.5%) | 11,905 (−72.5%) | 4,401 (−89.8%) |
| nuxt-example | 946 | **288 (−69.6%)** | **288 (−69.6%)** | **288 (−69.6%)** | 334 (−64.7%) | 516 (−45.5%) | 292 (−69.1%) |

The large `--minimal` gap on Wikipedia comes from dropping more, not from denser Markdown: language menus, navigation boxes, link titles and `#fragment` links go. Some of those rules know MediaWiki class names (`mw-portlet`, `mw-editsection`, `vector-dropdown`), so expect less on other sites.

## Is any text lost?

`bench/fidelity.mjs` compares the words in the parse5 DOM with the words in the Markdown after markdown-it has rendered it back to HTML.

| Page | Default: words, lost | `--minimal`: words, lost | Dropped inside `<main>` as page chrome |
| --- | --- | --- | --- |
| wikipedia-small | 1,764, **0** | 1,282, **0** | 293 words, mostly the language menu and navigation boxes |
| github-markdown-complete | 4,066, **0** | 3,538, **0** | 66 words of menus |
| wikipedia-largest | 44,304, **0** | 43,680, **0** | 369 words, mostly navigation boxes |
| mdn-array | 6,459, **0** | 6,006, **0** | 19 words of menus |
| react-learn | 2,518, **0** | 2,220, **0** | 80 words of footer and buttons |
| vuejs-docs | 1,668, **0** | 1,435, **0** | 3 words of buttons |
| nuxt-example | 223, **0** | 223, **0** | none |

"Lost" excludes that last column, which the script lists rule by rule. With `--minimal`, everything outside `<main>` is dropped as well.

`bench/fuzz.mjs` checks random input for crashes, for streaming output that differs from one-shot output, and for lost words. It also cuts the 202 inputs of mdream's own streaming test in two at every byte. The last engine change was followed by 600,000 random cases with no failures.

`bench/split.mjs` checks `--split`. Chunk sizes rest on an estimate, not on the real tokenizer. It is 8 to 16 % high on nine of the ten pages, but 5 % low on wikipedia-largest, where some chunks full of Latin species names are up to 27 % over their budget. No text was lost.

## Size

| File | Raw bytes | gzip |
| --- | ---: | ---: |
| `bloodstream.wasm` | **77,263** | **36,313** |
| `bloodstream-interact.wasm`, loaded only when `interact()` is called | 90,091 | 38,928 |
| mdream edge WASM | 292,813 | 129,178 |
| mdream markdown-only WASM | 235,323 | 103,509 |
| `bloodstream` CLI, macOS arm64, stripped | 776,304 | 393,141 |

`bloodstream.wasm` has conversion, streaming, `--minimal`, selectors and frontmatter. Interact mode is a second file because one module with both was over 80 KB.

## Reproduce

```sh
brew install llvm lld binaryen hyperfine html2markdown
cargo install mdream --locked --version 2.3.0
cargo install html-to-markdown-cli --locked --version 4.1.1
sh scripts/build.sh
(cd bench && npm install)
(cd bench/mdream-pure && cargo build --release)
(cd bench/rust-compare && cargo build --release)

node bench/run.mjs            # all tables, about four minutes; or name a section, as in `run.mjs pure`
node bench/fidelity.mjs dist/bloodstream bench/fixtures/*.html
node bench/fidelity.mjs dist/bloodstream --minimal bench/fixtures/*.html
node bench/split.mjs
node bench/fuzz.mjs 100000 1
```

`run.mjs` lists the environment variables for tools that are not on `PATH`.
