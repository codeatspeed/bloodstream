use mdream::types::{
    CleanConfig, FilterConfig, HtmlToMarkdownOptions, IsolateMainConfig, PluginConfig, TailwindConfig,
};
use mdream::html_to_markdown;
use std::env;
use std::fs;
use std::time::Instant;

fn median(samples: &mut [u128]) -> u128 {
    samples.sort_unstable();
    samples[samples.len() / 2]
}

fn minimal_options() -> HtmlToMarkdownOptions {
    HtmlToMarkdownOptions {
        clean: Some(CleanConfig::all()),
        plugins: Some(PluginConfig {
            isolate_main: Some(IsolateMainConfig),
            tailwind: Some(TailwindConfig),
            filter: Some(FilterConfig::exclude(&[
                "form", "fieldset", "object", "embed", "footer", "aside", "iframe", "input",
                "textarea", "select", "button", "nav",
            ])),
            ..Default::default()
        }),
        ..Default::default()
    }
}

fn main() {
    let args: Vec<String> = env::args().collect();
    if args.len() < 2 {
        eprintln!("usage: mdream-pure FILE [ITERS] [--minimal] [--print]");
        std::process::exit(2);
    }
    let path = &args[1];
    let iters: usize = args
        .get(2)
        .and_then(|s| s.parse().ok())
        .unwrap_or(50);
    let minimal = args.iter().any(|a| a == "--minimal");
    let print = args.iter().any(|a| a == "--print");
    let html = fs::read_to_string(path).expect("read fixture");
    let opts = if minimal {
        minimal_options()
    } else {
        HtmlToMarkdownOptions::default()
    };

    if print {
        print!("{}", html_to_markdown(&html, opts));
        return;
    }

    for _ in 0..8 {
        let _ = html_to_markdown(&html, opts.clone());
    }
    let mut samples = Vec::with_capacity(iters);
    for _ in 0..iters {
        let t0 = Instant::now();
        let md = html_to_markdown(&html, opts.clone());
        let elapsed = t0.elapsed().as_nanos();
        std::hint::black_box(md.len());
        samples.push(elapsed);
    }
    let mid = median(&mut samples);
    println!(
        "median_ns={} iters={} bytes={} minimal={}",
        mid,
        iters,
        html.len(),
        minimal
    );
}
