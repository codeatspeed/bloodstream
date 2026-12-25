// Checks every link, picture and script of the built website, and that links into this repository name
// files that git tracks or would add.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../dist/", import.meta.url)), BASE = "/bloodstream/", REPO = "https://github.com/codeatspeed/bloodstream";
const files = (dir) => readdirSync(dir).flatMap((n) => { const p = join(dir, n); return statSync(p).isDirectory() ? files(p) : [p]; });
const tracked = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard", "--full-name", ":/"], { encoding: "utf8" }).split("\n");
const bad = [];
let count = 0;
for (const file of files(root).filter((f) => f.endsWith(".html"))) {
  const page = `https://x${BASE}${relative(root, file).replace(/index\.html$/, "")}`;
  for (const [, to] of readFileSync(file, "utf8").matchAll(/\s(?:href|src|data-refs)="([^"]+)"/g)) {
    if (/^(data|mailto):/.test(to)) continue;
    count++;
    const url = new URL(to.replaceAll("&amp;", "&"), page), id = decodeURIComponent(url.hash.slice(1));
    const wrong = (why) => bad.push(`${relative(root, file)}: ${to} (${why})`);
    if (url.href.startsWith(REPO)) {
      const path = url.pathname.slice(new URL(REPO).pathname.length).replace(/^\/(blob|tree)\/main\//, "").replace(/\/$/, "");
      if (path && !["/issues", "/releases/latest"].includes(path) && !tracked.some((t) => t === path || t.startsWith(path + "/"))) wrong("not in the repository");
    } else if (url.origin === "https://x") {
      if (!url.pathname.startsWith(BASE)) { wrong("outside the website"); continue; }
      let at = join(root, decodeURIComponent(url.pathname.slice(BASE.length)));
      if (existsSync(at) && statSync(at).isDirectory()) at = join(at, "index.html");
      if (!existsSync(at)) wrong("no such file");
      else if (id && !readFileSync(at, "utf8").includes(`id="${id}"`)) wrong("no such place");
    }
  }
}
console.log(`${count} links checked, ${bad.length} broken`);
if (bad.length) { console.error(bad.join("\n")); process.exit(1); }
