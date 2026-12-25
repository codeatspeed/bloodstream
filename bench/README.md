# Benchmark suite

Results and setup steps are in [BENCHMARKS.md](../BENCHMARKS.md).

- `run.mjs`: speed, memory, tokens and sizes, against mdream and the converters mdream compares itself with
- `fidelity.mjs`: whether any text is lost
- `split.mjs`: `--split` budgets against the real `o200k_base` tokenizer
- `fuzz.mjs`: random and malformed input, and streaming against one-shot output
- `mdream-pure/`: times the mdream Rust library without process startup
- `rust-compare/`: the same for six other Rust crates
- `fixtures/`: the test pages, most of them from mdream
