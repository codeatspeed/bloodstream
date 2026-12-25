// Records what the website shows of the real program. Run it after changing the engine.
//
//   npm run record        (needs dist/bloodstream)
//
// src/data/flow.json   where the bytes of a benchmark page go, with a little of each kind
// src/data/runs.json   commands on src/data/sample.html and their output
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const at = (path) => fileURLToPath(new URL(path, import.meta.url));
const bin = at("../../dist/bloodstream");
const run = (args) => execFileSync(bin, args, { cwd: at("../src/data"), encoding: "utf8", maxBuffer: 1 << 28 });

const page = "github-markdown-complete", file = at(`../../bench/fixtures/${page}.html`);
const html = readFileSync(file, "utf8"), markdown = run(["--minimal", file]);
const bytes = (s) => Buffer.byteLength(s), flat = (s) => s.replace(/\s+/g, " ").trim();
const parts = { script: [], style: [], svg: [] };
const rest = html.replace(/<(script|style|svg)\b[\s\S]*?<\/\1\s*>/gi, (all, tag) => { parts[tag.toLowerCase()].push(all); return ""; });
const sum = (list) => list.reduce((n, s) => n + bytes(s), 0);
const dropped = [
  { name: "Scripts", bytes: sum(parts.script), text: flat(parts.script.join("")).slice(0, 9000) },
  { name: "Styles", bytes: sum(parts.style), text: flat(parts.style.join("")).slice(0, 7000) },
  { name: "Drawings", bytes: sum(parts.svg), text: flat(parts.svg.join("")).slice(0, 3000) },
];
// What is left is the Markdown, and the tags, attributes and menus around it.
dropped.unshift({ name: "Tags and menus", bytes: bytes(html) - bytes(markdown) - sum(Object.values(parts).flat()), text: flat((rest.match(/<body[\s\S]*/i)?.[0] ?? rest).match(/<[a-z][^>]*>/gi).join("")).slice(0, 12000) });
writeFileSync(at("../src/data/flow.json"), JSON.stringify({ page, html: bytes(html), markdown: bytes(markdown), text: flat(markdown).slice(0, 600), dropped }, null, 1) + "\n");

const runs = [
  { name: "Everything", args: [], say: "All visible text, menus included." },
  { name: "For a model", args: ["--minimal"], say: "Only the content: no menus, no forms, no tracking parameters." },
  { name: "Metadata", args: ["--minimal", "--frontmatter", "--origin", "https://harbor.example/"], say: "Title and description on top, and links made absolute." },
  { name: "Chunks", args: ["--minimal", "--split", "40"], say: "Pieces of at most about 40 tokens, cut at headings first." },
  { name: "Buttons and links", args: ["--mode", "interact"], say: "What an agent can click or fill in, each with a unique CSS selector." },
];
writeFileSync(at("../src/data/runs.json"), JSON.stringify(runs.map((r) => ({ ...r, out: run([...r.args, "sample.html"]) })), null, 1) + "\n");
