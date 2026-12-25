# Benchmark suite

See [BENCHMARKS.md](../BENCHMARKS.md) for measured results and reproduction commands.

Fixtures in `fixtures/` were downloaded from the public URLs listed there.
Competitor packages install into `bench/node_modules` via `npm install`.
The native mdream CLI is installed with `cargo +stable install mdream --locked --version 2.3.0`.
`bench/mdream-pure` times the mdream Rust library without process startup.
