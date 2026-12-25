// After the build: this website as Markdown. Runs the GitHub Action of this repository on it, which
// writes index.md next to every index.html, and llms.txt and llms-full.txt.
process.env["INPUT_INPUT-DIR"] = "dist";
process.env["INPUT_SITE-URL"] = "https://codeatspeed.github.io/bloodstream/";
await import("../../dist/action/index.mjs");
