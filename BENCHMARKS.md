# Benchmarks

Measured on the machine below on 2026-12-31 by the scripts in `bench/`, on the test pages mdream uses for its own benchmarks and against the libraries it compares itself with, in the same settings. Raw results: [`bench/out/results.json`](bench/out/results.json).

## Setup

- Apple M2 (8 cores), 16 GB, macOS 27.0.1, on mains power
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

As a check on the setup, mdream's Rust library took 0.33, 0.35 and 5.43 ms here on those three pages. Its README reports 0.34, 0.41 and 5.20 ms on its author's machine.

## Targets

| | Target | Measured | |
| --- | --- | --- | --- |
| Conversion, 166 KB / 430 KB / 1.8 MB | 0.34 / 0.41 / 5.20 ms | 0.097 / 0.100 / 1.58 ms | met |
| CLI end to end, 166 KB | 1.4 ms | 1.83 ms | **missed** |
| CLI end to end, 430 KB / 1.8 MB | 2.1 / 10.1 ms | 1.84 / 3.48 ms | met |
| Token reduction, `--minimal` | 70–92 % | 76.0–95.4 % on five of seven pages | **missed on two** |
| Token reduction, `--minimal --no-links` | 70–92 % | 74.0–96.1 % on six of seven pages | **missed on one** |
| Body text lost | none | none | met |
| WASM | < 80 KB raw | 69.4 KB raw, 33.3 KB gzip | met, without interact mode |
| Stripped CLI | < 3 MB | 0.76 MB | met |

The 1.4 ms target is out of reach on this machine, where an empty C program already takes 1.29 ms.

The two pages below 70 % are nearly all content. wikipedia-largest is a list of all bat genera in tables (51.3 %, mdream 44.3 %), and nuxt-example is a short demo page (69.6 %, mdream 64.7 %). Nearly half of the first page’s remaining tokens are the addresses of links, so `--no-links` brings it to 74.0 %. That is an option you have to choose, because it leaves out something the page has. The demo page has almost nothing left to drop.

## Native library

Conversion only, in process. Median ms of 60 runs after 8 warmups; the middle of three interleaved rounds.

`scripts/build.sh` builds bloodstream with a profile, and mdream is built with its normal release settings. In 0.3.0 the profile made it 14 % faster on average; without it, wikipedia-small took 0.12 ms and wikipedia-largest 1.91 ms. The profile is recorded on wikipedia-medium, github-docs-large and wikipedia-xl, so those three rows flatter bloodstream a little. mdream's seven pages are not used for it.

| Page | bloodstream | mdream | bloodstream `--minimal` | mdream minimal |
| --- | ---: | ---: | ---: | ---: |
| wikipedia-small | **0.097** | 0.33 | **0.053** | 0.44 |
| github-markdown-complete | **0.100** | 0.35 | **0.065** | 0.42 |
| wikipedia-largest | **1.58** | 5.43 | **1.65** | 6.59 |
| mdn-array | **0.13** | 0.58 | **0.11** | 0.58 |
| react-learn | **0.089** | 0.37 | **0.10** | 0.58 |
| vuejs-docs | **0.048** | 0.18 | **0.044** | 0.21 |
| nuxt-example | **0.001** | 0.005 | **0.001** | 0.009 |
| wikipedia-medium | **0.11** | 0.36 | **0.073** | 0.50 |
| github-docs-large | **0.080** | 0.32 | **0.057** | 0.49 |
| wikipedia-xl | **1.29** | 3.71 | **1.28** | 4.91 |

The other Rust crates, on mdream's pages. 60 runs after 3 warmups, or as many as fit into two seconds.

| Page | bloodstream | html2md-rs | fast_html2md | html_to_markdown | htmd | mdka | html2md |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| wikipedia-small | **0.097** | 1.39 | 1.65 | 2.17 | 2.56 | 3.47 | 3.54 |
| github-markdown-complete | **0.100** | 1.62 | 1.41 | 3.47 | 4.57 | 5.02 | 5.76 |
| wikipedia-largest | **1.58** | 18.5 | 19.6 | 25.7 | 30.8 | 44.3 | gave up after 30 s |
| mdn-array | **0.13** | 1.60 | 1.72 | 2.72 | 3.06 | 4.16 | 3.71 |
| react-learn | **0.089** | 1.75 | 1.36 | 2.58 | 2.87 | 4.14 | 3.57 |
| vuejs-docs | **0.048** | 0.87 | 0.70 | 1.42 | 1.57 | 2.04 | 1.90 |
| nuxt-example | **0.001** | 0.017 | 0.029 | 0.029 | 0.041 | 0.053 | 0.047 |

html2md had 30 seconds for each page, warmups included. On wikipedia-largest it did not finish.

### Compiler flags and `target-cpu=native` fairness

Neither side of the tables above is built for this machine in particular. No script here sets `BLOOD_CPU` or `RUSTFLAGS`, and on a Mac with Apple silicon both compilers then build for the oldest such chip, the M1. Without `BLOOD_CPU`, with `generic` and with `apple-m1`, Blood gives the same machine code. To see whether it matters, both were built again for this machine and measured the same way. The times in this section are those of bloodstream 0.3.0 on 2026-12-25.

- Apple M2 (arm64, NEON; AVX2 does not exist here), macOS 27.0.1, on mains power
- Blood 0.0.22 (`#609f4152`), Rust 1.100.1, mdream 2.3.0 unchanged
- Portable: `BLOOD_CPU=generic sh scripts/native.sh` against `cargo build --release`
- Native: `BLOOD_CPU=native sh scripts/native.sh` against `RUSTFLAGS="-C target-cpu=native" cargo build --release`, each into an empty target directory, so that mdream itself is compiled again

Median ms, the mean of two runs of `node bench/run.mjs pure`, in the order portable, native, native, portable. Raw results: [`bench/out/target-cpu.json`](bench/out/target-cpu.json).

| Default output | bloodstream, generic | mdream, default | Ratio | bloodstream, native | mdream, native | Ratio |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| wikipedia-small | 0.099 | 0.33 | 3.32× | 0.099 | 0.33 | 3.33× |
| github-markdown-complete | 0.099 | 0.35 | 3.51× | 0.099 | 0.35 | 3.54× |
| wikipedia-largest | 1.63 | 5.44 | 3.34× | 1.63 | 5.45 | 3.34× |
| mdn-array | 0.12 | 0.58 | 4.67× | 0.13 | 0.59 | 4.68× |
| react-learn | 0.089 | 0.37 | 4.18× | 0.088 | 0.37 | 4.23× |
| vuejs-docs | 0.049 | 0.18 | 3.73× | 0.049 | 0.18 | 3.74× |
| nuxt-example | 0.0011 | 0.0051 | 4.56× | 0.0011 | 0.0052 | 4.63× |
| Geometric mean | | | 3.86× | | | 3.89× |

| `--minimal` | bloodstream, generic | mdream, default | Ratio | bloodstream, native | mdream, native | Ratio |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| wikipedia-small | 0.052 | 0.44 | 8.41× | 0.052 | 0.44 | 8.39× |
| github-markdown-complete | 0.064 | 0.41 | 6.47× | 0.064 | 0.42 | 6.51× |
| wikipedia-largest | 1.62 | 6.67 | 4.13× | 1.62 | 6.60 | 4.08× |
| mdn-array | 0.10 | 0.58 | 5.59× | 0.10 | 0.58 | 5.60× |
| react-learn | 0.10 | 0.58 | 5.66× | 0.10 | 0.58 | 5.70× |
| vuejs-docs | 0.044 | 0.21 | 4.82× | 0.044 | 0.21 | 4.84× |
| nuxt-example | 0.0012 | 0.0091 | 7.70× | 0.0012 | 0.0092 | 7.79× |
| Geometric mean | | | 5.95× | | | 5.96× |

`RUSTFLAGS="-C target-cpu=native"` did not help mdream here: it took 0.5 % longer on average, and 0.2 % longer with its minimal mode, which is within the noise, and bloodstream did not gain either. The WASM results do not depend on any of this, because both modules are portable bytecode that the same engine compiles.

The stripped bloodstream program has 759,888 bytes either way. The mdream one has 699,936 bytes, and 699,968 for this machine.

Two differences remain. bloodstream is built with a profile and mdream is not, as described above. And on Intel and AMD, Blood’s default already uses AVX2, where Rust’s stays with SSE2. The programs in the npm package are built without AVX2 (`BLOOD_CPU=x86-64-v2`), so that they run on older processors. There are no results for those chips here, and a fair comparison on them would need `-C target-cpu=x86-64-v3` for mdream.

## From Node

Median ms, strings in and out. 50 runs after 20 warmups; a library that needs more than two seconds for that stops early.

| Page | bloodstream (WASM) | mdream (WASM) | mdream (native addon) | @mdream/js | html-to-markdown (native addon) | turndown + GFM | node-html-markdown | rehype-remark |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| wikipedia-small | **0.28** | 0.77 | 0.70 | 3.80 | 7.44 | 12.7 | 14.0 | 36.0 |
| github-markdown-complete | **0.27** | 1.06 | 1.18 | 5.89 | 13.2 | 16.0 | 17.7 | 46.8 |
| wikipedia-largest | **3.72** | 10.5 | 9.61 | 75.1 | 152.4 | 278.0 | 12,668 | 865.6 |
| mdn-array | **0.33** | 1.18 | 1.10 | 6.31 | 7.86 | 16.0 | 37.9 | 53.1 |
| react-learn | **0.22** | 0.90 | 0.89 | 5.33 | 12.9 | 18.9 | 11.3 | 43.0 |
| vuejs-docs | **0.12** | 0.42 | 0.41 | 2.51 | 6.40 | 9.37 | 3.76 | 25.4 |
| nuxt-example | **0.005** | 0.015 | 0.007 | 0.085 | 0.038 | 0.16 | 0.050 | 0.60 |

node-html-markdown on wikipedia-largest is a single run.

In a browser the lead is smaller. Node can copy a string into the module as it is, and a browser has to turn it into UTF-8 first, which takes about half of bloodstream’s time there or more. In Chrome on this machine, bloodstream was 1.5 to 1.8 times as fast as mdream’s WASM on the three pages of the [live benchmark](https://codeatspeed.github.io/bloodstream/benchmarks/#live).

## Streaming

Median ms for a `ReadableStream` of 16 KB string chunks, as in mdream's stream benchmark.

| Page | bloodstream (WASM) | mdream (native addon) | @mdream/js |
| --- | ---: | ---: | ---: |
| wikipedia-small | **0.30** | 0.75 | 4.42 |
| github-markdown-complete | **0.36** | 1.22 | 6.89 |
| wikipedia-largest | **3.96** | 9.75 | 82.9 |
| mdn-array | **0.35** | 1.11 | 7.32 |
| react-learn | **0.26** | 0.92 | 5.98 |
| vuejs-docs | **0.14** | 0.42 | 2.82 |
| nuxt-example | **0.008** | 0.010 | 0.080 |

## Command line

The whole process, page on stdin, no shell (`hyperfine -N`). Median ms of 300 runs after 10 warmups, 50 runs for the two slower tools.

| Page | bloodstream | mdream | html-to-markdown (Rust) | html2markdown (Go) | Empty C program |
| --- | ---: | ---: | ---: | ---: | ---: |
| wikipedia-small | **1.83** | 2.30 | 9.26 | 7.47 | 1.29 |
| github-markdown-complete | **1.84** | 2.33 | 13.7 | 8.16 | 1.29 |
| wikipedia-largest | **3.48** | 8.37 | 142.9 | 91.7 | 1.29 |
| mdn-array | **1.87** | 2.54 | 13.3 | 8.66 | 1.29 |
| react-learn | **1.79** | 2.32 | 13.3 | 7.17 | 1.29 |
| vuejs-docs | **1.72** | 2.01 | 8.92 | 4.97 | 1.29 |
| nuxt-example | **1.62** | 1.67 | 3.46 | 2.81 | 1.29 |

## Memory

Peak resident memory of the CLI in MiB, page on stdin, median of 5 runs. mdream uses slightly less on most pages.

| Page | bloodstream | mdream | html-to-markdown (Rust) | html2markdown (Go) |
| --- | ---: | ---: | ---: | ---: |
| wikipedia-small | 2.4 | **2.3** | 12.1 | 11.3 |
| github-markdown-complete | **2.4** | **2.4** | 14.6 | 11.5 |
| wikipedia-largest | **2.5** | 2.7 | 61.2 | 40.0 |
| mdn-array | 2.4 | **2.3** | 14.0 | 11.7 |
| react-learn | 2.4 | **2.3** | 15.1 | 11.5 |
| vuejs-docs | 2.3 | **2.2** | 13.0 | 8.6 |
| nuxt-example | **2.1** | **2.1** | 9.0 | 6.7 |

## Tokens

Counted with `o200k_base`. The default modes of bloodstream and mdream are about equal, and mdream is slightly smaller on two pages. On mdn-array, bloodstream has 264 more tokens than 0.3.0 had, because it now reads what is in the web components of that page.

| Page | HTML | bloodstream | bloodstream `--minimal` | bloodstream `--minimal --no-links` | mdream | mdream minimal | turndown + GFM | node-html-markdown |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| wikipedia-small | 47,332 | **14,428 (−69.5%)** | **4,108 (−91.3%)** | 2,473 (−94.8%) | 14,486 (−69.4%) | 12,255 (−74.1%) | 20,965 (−55.7%) | 15,731 (−66.8%) |
| github-markdown-complete | 117,324 | 9,813 (−91.6%) | **6,027 (−94.9%)** | 5,119 (−95.6%) | **9,783 (−91.7%)** | 6,152 (−94.8%) | 70,954 (−39.5%) | 9,839 (−91.6%) |
| wikipedia-largest | 611,333 | 355,861 (−41.8%) | **297,677 (−51.3%)** | 158,862 (−74.0%) | **353,573 (−42.2%)** | 340,573 (−44.3%) | 488,086 (−20.2%) | 382,626 (−37.4%) |
| mdn-array | 64,855 | **20,617 (−68.2%)** | **15,582 (−76.0%)** | 10,629 (−83.6%) | 22,714 (−65.0%) | 16,775 (−74.1%) | 20,770 (−68.0%) | 22,102 (−65.9%) |
| react-learn | 93,308 | **5,911 (−93.7%)** | **4,258 (−95.4%)** | 3,622 (−96.1%) | 6,341 (−93.2%) | 4,436 (−95.2%) | 19,414 (−79.2%) | 5,912 (−93.7%) |
| vuejs-docs | 43,239 | **4,393 (−89.8%)** | **2,728 (−93.7%)** | 2,014 (−95.3%) | 4,619 (−89.3%) | 2,797 (−93.5%) | 11,905 (−72.5%) | 4,401 (−89.8%) |
| nuxt-example | 946 | **288 (−69.6%)** | **288 (−69.6%)** | 288 (−69.6%) | **288 (−69.6%)** | 334 (−64.7%) | 516 (−45.5%) | 292 (−69.1%) |

The large `--minimal` gap on Wikipedia comes from dropping more, not from denser Markdown: language menus, navigation boxes, link titles and `#fragment` links go. Some of those rules know MediaWiki class names (`mw-portlet`, `mw-editsection`, `vector-dropdown`), so expect less on other sites.

`--no-links` writes the text of links without their addresses, and descriptions in place of images. mdream’s minimal mode keeps both, so compare it with the column before.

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
| `bloodstream.wasm` | **69,359** | **33,297** |
| `bloodstream-interact.wasm`, loaded only when `interact()` is called | 83,562 | 36,651 |
| mdream edge WASM | 292,813 | 129,178 |
| mdream markdown-only WASM | 235,323 | 103,509 |
| `bloodstream` CLI, macOS arm64, stripped | 759,888 | 382,293 |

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
