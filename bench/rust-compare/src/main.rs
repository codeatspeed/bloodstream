//! Times one other Rust HTML-to-Markdown crate in-process, called the way mdream's own benchmark
//! calls it. Prints `median_ns=N runs=N`, or fails when the crate panics.
//!
//!     rust-compare CRATE FILE [RUNS]
use std::time::{Duration, Instant};

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let html = std::fs::read_to_string(&args[2]).expect("read page");
    let runs: usize = args.get(3).map_or(60, |s| s.parse().expect("RUNS"));
    let convert: fn(&str) -> String = match args[1].as_str() {
        "htmd" => |h| htmd::convert(h).unwrap(),
        "html2md" => |h| slow_html2md::parse_html(h),
        "html2md-rs" => |h| html2md_rs::to_md::safe_from_html_to_md(h.to_string()).unwrap(),
        "mdka" => |h| mdka::html_to_markdown(h),
        "html_to_markdown" => |h| {
            html_to_markdown::convert_html_to_markdown(std::io::Cursor::new(h.as_bytes()), &mut Vec::new()).unwrap()
        },
        "fast_html2md" => |h| fast_html2md::rewrite_html(h, false),
        other => panic!("unknown crate {other}"),
    };
    for _ in 0..3 {
        std::hint::black_box(convert(&html));
    }
    // Slow crates stop after two seconds, with at least three runs.
    let started = Instant::now();
    let mut samples = Vec::new();
    while samples.len() < runs && (samples.len() < 3 || started.elapsed() < Duration::from_secs(2)) {
        let t = Instant::now();
        let md = convert(&html);
        samples.push(t.elapsed().as_nanos());
        std::hint::black_box(md.len());
    }
    samples.sort_unstable();
    println!("median_ns={} runs={}", samples[samples.len() / 2], samples.len());
}
