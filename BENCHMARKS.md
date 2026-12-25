# Bloodstream benchmarks

Every number below was measured on this VM. Nothing is copied from mdream’s published tables.

## Hardware and software

- CPU: Intel(R) Xeon(R) Processor, 4 cores, 1 thread/core, x86_64
- RAM: 15 GiB
- OS: Linux cursor 6.12.120+ x86_64
- Blood: 0.0.22 (`#22a8a91f`)
- Node: v22.24.0
- mdream: 2.3.0 with `@mdream/rust-linux-x64-gnu` 2.3.0
- turndown: 7.2.2 + turndown-plugin-gfm 1.0.2
- node-html-markdown: 2.0.0
- Tokenizer: `gpt-tokenizer` `o200k_base`

## Fixtures

Fetched live on 2026-12-25:

| Fixture | Source | Bytes |
|---|---|---|
| wikipedia-medium | https://en.wikipedia.org/wiki/Order_(biology) | 208014 |
| github-docs-large | https://docs.github.com/en/get-started/writing-on-github/getting-started-with-writing-and-formatting-on-github/basic-writing-and-formatting-syntax | 402381 |
| wikipedia-xl | https://en.wikipedia.org/wiki/Elon_Musk | 2456193 |

These are the same URLs mdream uses. Live page sizes differ from the historical ~166 KB / ~420 KB / ~1.8 MB figures.

## Pure conversion speed

Median of 50 runs after warmup. Bloodstream native uses `bloodstream --pure-bench` (`std.perf.now_ns`). JS/NAPI engines use `performance.now()`.

| Fixture | Bloodstream native | mdream NAPI | Bloodstream WASM | turndown+GFM | node-html-markdown |
|---|---|---|---|---|---|
| wikipedia-medium (208014 B) | **0.885 ms** | 1.143 ms | 2.010 ms | 28.789 ms | 38.681 ms |
| github-docs-large (402381 B) | **0.912 ms** | 1.176 ms | 2.114 ms | 27.068 ms | 35.556 ms |
| wikipedia-xl (2456193 B) | **9.758 ms** | 11.226 ms | 22.880 ms | 411.857 ms | 10969.572 ms (5 iters) |

node-html-markdown on the XL fixture used 5 timed iterations because each conversion took about 11 seconds.

## CLI end-to-end speed

`hyperfine --warmup 5 --min-runs 50`, command `cat FIXTURE | TOOL > /dev/null`. Includes process startup. Medians from `bench/out/cli-*.json`.

| Fixture | Bloodstream CLI | mdream CLI (`npx`/`bin/mdream.mjs`) |
|---|---|---|
| wikipedia-medium | **2.271 ms** | 41.620 ms |
| github-docs-large | **2.477 ms** | 43.753 ms |
| wikipedia-xl | **14.866 ms** | 62.448 ms |

The installed mdream CLI is the Node launcher, not a standalone Rust executable. No separate native `mdream` binary was published in the npm package.

## Token efficiency (`o200k_base`)

| Fixture | Raw HTML | Bloodstream `--minimal` | mdream `{minimal:true}` | turndown | node-html-markdown |
|---|---|---|---|---|---|
| wikipedia-medium | 63617 | **10198** (−84.0%) | 13598 (−78.6%) | 25352 | 17298 |
| github-docs-large | 125248 | 6387 (−94.9%) | **6170** (−95.1%) | 79942 | 9947 |
| wikipedia-xl | 813660 | **136182** (−83.3%) | 156353 (−80.8%) | 201217 | 189409 |

Spot checks found article body text still present after `--minimal` (`Order (taxonomy)`, GitHub heading/docs prose, `Elon Musk` / Tesla / SpaceX). Wikipedia chrome such as login and language links is only partly stripped.

## Bundle and memory

| Artifact | Raw bytes | gzip bytes |
|---|---|---|
| `dist/bloodstream` (stripped release) | 827456 | — |
| `dist/bloodstream.wasm` | 121385 | 46291 |
| mdream `wasm/mdream_edge_bg.wasm` | 292813 | 129395 |
| mdream `wasm-bundler/mdream_markdown_bg.wasm` | 235323 | 104121 |

Peak RSS from `/proc/<pid>/status` `VmHWM` during one CLI conversion:

| Fixture | Bloodstream | mdream CLI |
|---|---|---|
| wikipedia-medium | 2956 KB | 51744 KB |
| github-docs-large | 3320 KB | 51820 KB |
| wikipedia-xl | 8008 KB | 53540 KB |

## Reproduction

```sh
# toolchain
export PATH="$HOME/.blood/bin:$PATH"
sh scripts/build.sh

# fixtures already saved under bench/fixtures/
cd bench && npm install && npm install @mdream/rust-linux-x64-gnu@2.3.0
cd ..

dist/bloodstream --pure-bench bench/fixtures/wikipedia-medium.html 50
dist/bloodstream --pure-bench bench/fixtures/github-docs-large.html 50
dist/bloodstream --pure-bench bench/fixtures/wikipedia-xl.html 50

node bench/run.mjs
node bench/tokens.mjs
sh bench/cli.sh
```

RSS measurement used a `/proc` `VmHWM` sampler because `/usr/bin/time` was not installed.
