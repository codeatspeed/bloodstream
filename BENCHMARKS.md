# Bloodstream benchmarks

Every number below was measured on this VM. Nothing is copied from mdream’s published tables.

## Hardware and software

- CPU: Intel(R) Xeon(R) Processor, 4 cores, 1 thread/core, x86_64
- RAM: 15 GiB
- OS: Linux cursor 6.12.120+ x86_64
- Blood: 0.0.22 (`#22a8a91f`)
- Node: v22.24.0
- mdream native CLI: 2.3.0, installed with `cargo +stable install mdream --locked --version 2.3.0` using rustc 1.101.0 (crate MSRV 1.95; the VM default rustc 1.83 cannot build it)
- mdream NAPI: 2.3.0 with `@mdream/rust-linux-x64-gnu` 2.3.0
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

Median of 50 runs after warmup. Bloodstream native uses `bloodstream --pure-bench` (`std.perf.now_ns`). mdream native uses `bench/mdream-pure` (`Instant`, default `HtmlToMarkdownOptions`). JS/NAPI engines use `performance.now()`.

| Fixture | Bloodstream native | mdream native | mdream NAPI | Bloodstream WASM | turndown+GFM | node-html-markdown |
|---|---|---|---|---|---|---|
| wikipedia-medium (208014 B) | 0.816 ms | **0.668 ms** | 1.269 ms | 2.207 ms | 28.947 ms | 35.774 ms |
| github-docs-large (402381 B) | 0.809 ms | **0.597 ms** | 1.196 ms | 2.128 ms | 28.187 ms | 38.966 ms |
| wikipedia-xl (2456193 B) | 9.715 ms | **6.206 ms** | 11.261 ms | 23.700 ms | 392.243 ms | 10927.008 ms (5 iters) |

node-html-markdown on the XL fixture used 5 timed iterations because each conversion took about 11 seconds.

## CLI end-to-end speed

`hyperfine --warmup 5 --min-runs 50`, command `cat FIXTURE | TOOL > /dev/null`. Includes process startup. Medians from `bench/out/cli-*.json`. mdream is the native Rust binary at `/usr/local/cargo/bin/mdream`.

| Fixture | Bloodstream CLI | mdream native CLI |
|---|---|---|
| wikipedia-medium | 2.164 ms | **1.888 ms** |
| github-docs-large | 2.420 ms | **1.951 ms** |
| wikipedia-xl | 14.732 ms | **9.156 ms** |

The native mdream CLI reads stdin only and has no `--minimal` / `--preset` flag.

## Token efficiency (`o200k_base`)

| Fixture | Raw HTML | Bloodstream `--minimal` | mdream NAPI `{minimal:true}` | mdream native CLI (default) | turndown | node-html-markdown |
|---|---|---|---|---|---|---|
| wikipedia-medium | 63617 | **10198** (−84.0%) | 13598 (−78.6%) | 15927 (−75.0%) | 25352 | 17298 |
| github-docs-large | 125248 | 6387 (−94.9%) | **6170** (−95.1%) | 9976 (−92.0%) | 79942 | 9947 |
| wikipedia-xl | 813660 | **136182** (−83.3%) | 156353 (−80.8%) | 173179 (−78.7%) | 201217 | 189409 |

Spot checks found article body text still present after `--minimal` (`Order (taxonomy)`, GitHub heading/docs prose, `Elon Musk` / Tesla / SpaceX). Wikipedia chrome such as login and language links is only partly stripped.

## Bundle and memory

| Artifact | Raw bytes | gzip bytes |
|---|---|---|
| `dist/bloodstream` (stripped release) | 827456 | — |
| native `mdream` 2.3.0 CLI (`cargo install`) | 1019960 | — |
| `dist/bloodstream.wasm` | 121385 | 46291 |
| mdream `wasm/mdream_edge_bg.wasm` | 292813 | 129395 |
| mdream `wasm-bundler/mdream_markdown_bg.wasm` | 235323 | 104121 |

Peak RSS from `/proc/<pid>/status` `VmHWM` during one CLI conversion:

| Fixture | Bloodstream | mdream native CLI |
|---|---|---|
| wikipedia-medium | 2952 KB | **2600 KB** |
| github-docs-large | 3324 KB | **2572 KB** |
| wikipedia-xl | 8032 KB | **2612 KB** |

## Reproduction

```sh
# toolchain
export PATH="$HOME/.blood/bin:$HOME/.cargo/bin:/usr/local/cargo/bin:$PATH"
rustup toolchain install stable
cargo +stable install mdream --locked --version 2.3.0
sh scripts/build.sh

# fixtures already saved under bench/fixtures/
cd bench && npm install && npm install @mdream/rust-linux-x64-gnu@2.3.0
cd bench/mdream-pure && cargo +stable build --release && cd ../..

dist/bloodstream --pure-bench bench/fixtures/wikipedia-medium.html 50
dist/bloodstream --pure-bench bench/fixtures/github-docs-large.html 50
dist/bloodstream --pure-bench bench/fixtures/wikipedia-xl.html 50

bench/mdream-pure/target/release/mdream-pure bench/fixtures/wikipedia-medium.html 50
bench/mdream-pure/target/release/mdream-pure bench/fixtures/github-docs-large.html 50
bench/mdream-pure/target/release/mdream-pure bench/fixtures/wikipedia-xl.html 50

node bench/run.mjs
node bench/tokens.mjs
sh bench/cli.sh
```

RSS measurement used a `/proc` `VmHWM` sampler because `/usr/bin/time` was not installed.
