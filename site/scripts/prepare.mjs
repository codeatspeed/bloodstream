// Before the build: puts the real converter, the pages of the live benchmark and SKILL.md where the
// website can load them, and measures what each converter of that benchmark costs to download.
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { rolldown } from "rolldown";

const at = (path) => fileURLToPath(new URL(path, import.meta.url));
mkdirSync(at("../public/wasm/"), { recursive: true });
mkdirSync(at("../public/live/"), { recursive: true });
for (const file of ["bloodstream.js", "bloodstream.wasm", "bloodstream-interact.wasm"]) copyFileSync(at(`../../dist/${file}`), at(`../public/wasm/${file}`));
// As .txt, so that no server treats them as pages of this website.
for (const page of ["vuejs-docs", "wikipedia-small", "github-markdown-complete"]) copyFileSync(at(`../../bench/fixtures/${page}.html`), at(`../public/live/${page}.txt`));
copyFileSync(at("../../SKILL.md"), at("../public/SKILL.md"));

// JavaScript minified the same way for all of them, and the WASM as it is published.
const gzip = (data) => gzipSync(data, { level: 9 }).length;
async function weight(code, wasm) {
  const bundle = await rolldown({ input: "entry", platform: "browser", logLevel: "silent", plugins: [{ name: "entry", resolveId: (id) => (id === "entry" ? at("../entry.js") : null), load: (id) => (id === at("../entry.js") ? code : null) }] });
  const { output } = await bundle.generate({ minify: true, format: "esm" });
  return { js: gzip(output[0].code), wasm: wasm ? gzip(readFileSync(at(wasm))) : 0 };
}
const weights = {
  bloodstream: await weight('export { htmlToMarkdown } from "../dist/bloodstream.js"', "../../dist/bloodstream.wasm"),
  mdream: await weight('export { default, htmlToMarkdown } from "mdream/wasm"', "../node_modules/mdream/wasm/mdream_edge_bg.wasm"),
  turndown: await weight('export { default } from "turndown"; export { gfm } from "turndown-plugin-gfm"'),
};
writeFileSync(at("../src/data/weights.json"), JSON.stringify(weights, null, 1) + "\n");
