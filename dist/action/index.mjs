var __defProp = Object.defineProperty;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __esm = (fn, res, err) => function __init() {
  if (err) throw err[0];
  try {
    return fn && (res = (0, fn[__getOwnPropNames(fn)[0]])(fn = 0)), res;
  } catch (e) {
    throw err = [e], e;
  }
};
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};

// wasm:bloodstream-interact
var bloodstream_interact_exports = {};
__export(bloodstream_interact_exports, {
  default: () => bloodstream_interact_default
});
import { readFileSync as readFileSync2 } from "node:fs";
var bloodstream_interact_default;
var init_bloodstream_interact = __esm({
  "wasm:bloodstream-interact"() {
    bloodstream_interact_default = readFileSync2(new URL("../bloodstream-interact.wasm", import.meta.url), "base64");
  }
});

// src/action.ts
import { appendFileSync } from "node:fs";
import { resolve } from "node:path";

// src/directory.ts
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

// wasm:bloodstream
import { readFileSync } from "node:fs";
var bloodstream_default = readFileSync(new URL("../bloodstream.wasm", import.meta.url), "base64");

// src/engine.ts
var MINIMAL = 1;
var FRONTMATTER = 2;
var METADATA = 4;
var NO_LINKS = 8;
var host = globalThis;
var encoder = new TextEncoder();
var HostBuffer = host.process?.versions?.node && host.navigator?.userAgent !== "Cloudflare-Workers" ? host.Buffer : void 0;
var core;
var loadCore;
var loadInteract;
function setLoaders(loaders) {
  loadCore = loaders.core;
  loadInteract = loaders.interact;
}
function start(module) {
  const exports = new WebAssembly.Instance(module, {}).exports;
  exports.__wasm_call_ctors?.();
  return exports;
}
function use() {
  if (core) return core;
  if (!loadCore) throw new Error("bloodstream is not loaded yet: await init(source) with the module bloodstream.wasm first");
  return core = start(loadCore());
}
function withInput(wasm, input2, fn) {
  const size = typeof input2 === "string" ? input2.length * 3 : input2.length;
  const ptr = wasm.blood_alloc(size || 1, 16) >>> 0;
  try {
    const view = new Uint8Array(wasm.memory.buffer, ptr, size);
    let length = size;
    if (typeof input2 !== "string") view.set(input2);
    else if (HostBuffer && wasm.bloodstream_utf8 && input2.length > 256) {
      HostBuffer.from(view.buffer, ptr, size).write(input2, input2.length, "utf16le");
      length = wasm.bloodstream_utf8(ptr, size, input2.length) >>> 0;
    } else length = encoder.encodeInto(input2, view).written;
    return fn(ptr, length);
  } finally {
    wasm.blood_free(ptr, size || 1);
  }
}
function readOutput(wasm, size, read, decoder, last) {
  if (size === 0) return last ? decoder.decode() : "";
  const ptr = wasm.blood_alloc(size, 16) >>> 0;
  try {
    read(ptr, size);
    return decoder.decode(new Uint8Array(wasm.memory.buffer, ptr, size), { stream: !last });
  } finally {
    wasm.blood_free(ptr, size);
  }
}
var list = (value) => Array.isArray(value) ? value.join(",") : value ?? "";
function open(wasm, options = {}, extra = 0) {
  const flags = extra | (options.minimal ? MINIMAL : 0) | (options.frontmatter ? FRONTMATTER : 0) | (options.links === false ? NO_LINKS : 0);
  const config = [options.origin ?? "", list(options.exclude), list(options.include)];
  if (config.some((part) => part.includes("\0"))) throw new TypeError("options must not contain NUL");
  const handle = withInput(wasm, config.join("\0"), (ptr, len) => wasm.bloodstream_open(flags, ptr, len));
  if (handle === 0n) throw new TypeError("unsupported selector in exclude or include");
  return handle;
}
var newDecoder = () => new TextDecoder("utf-8", { ignoreBOM: true });
var wholeDecoder = newDecoder();
var abandoned = typeof FinalizationRegistry === "undefined" ? void 0 : new FinalizationRegistry((handle) => core?.bloodstream_close(handle));
function convert(html, options) {
  const wasm = use(), handle = open(wasm, options, FRONTMATTER | METADATA);
  const read = (size) => readOutput(wasm, size >>> 0, (ptr, len) => wasm.bloodstream_read(handle, ptr, len), wholeDecoder, true);
  try {
    const all = read(withInput(wasm, html, (ptr, len) => wasm.bloodstream_end(handle, ptr, len)));
    const meta = JSON.parse(read(wasm.bloodstream_meta(handle)));
    const has = meta.title || meta.description || meta.canonical || Object.keys(meta.og).length > 0;
    const end = has && all.startsWith("---\n") ? all.indexOf("\n---\n\n") + 6 : 0;
    return { markdown: all.slice(end), frontmatter: all.slice(0, end), ...meta };
  } finally {
    wasm.bloodstream_close(handle);
  }
}

// src/llms.ts
var heading = (markdown) => markdown.split("\n").find((line) => line.startsWith("# "))?.slice(2).trim();
function destination(url) {
  let depth = 0, balanced = true;
  for (const c of url) {
    if (c === "(") depth++;
    if (c === ")" && depth-- === 0) balanced = false;
  }
  const safe = url.replace(/[\0- <>]/g, (c) => c <= " " ? "%20" : c === "<" ? "%3C" : "%3E");
  return balanced && depth === 0 ? safe : safe.replace(/[()]/g, "\\$&");
}
var titleOf = (page) => page.title || heading(page.markdown) || page.url;
function llmsIndex(pages, options = {}) {
  const root = pages.find((page) => page.url === "index.md"), first = root ?? pages[0];
  const site = options.title ?? (first ? titleOf(first) : "Site"), about = options.description ?? root?.description;
  let out = `# ${site}

${about ? `> ${about}

` : ""}## Pages

`;
  for (const page of pages) out += `- [${titleOf(page).replace(/[[\]]/g, "\\$&")}](${destination(page.url)})${page.description ? `: ${page.description}` : ""}
`;
  return out;
}
function llmsEntry(page, first) {
  return `${first ? "" : "\n---\n\n"}<!-- ${page.url} -->

${page.markdown.startsWith("# ") ? "" : `# ${titleOf(page)}

`}${page.markdown}`;
}
function generateLlmsTxt(pages, options = {}) {
  return { llmsTxt: llmsIndex(pages, options), llmsFullTxt: pages.map((page, i) => llmsEntry(page, i === 0)).join("") };
}

// src/node.ts
var bytes = (base64) => new Uint8Array(Buffer.from(base64, "base64"));
setLoaders({
  core: () => new WebAssembly.Module(bytes(bloodstream_default)),
  interact: () => Promise.resolve().then(() => (init_bloodstream_interact(), bloodstream_interact_exports)).then((module) => bytes(module.default))
});

// src/directory.ts
var HTML = /\.html?$/i;
async function htmlFiles(root, rel = "") {
  const found = [];
  for (const entry of await readdir(join(root, rel), { withFileTypes: true })) {
    const path = rel ? `${rel}/${entry.name}` : entry.name;
    if (entry.isDirectory()) found.push(...await htmlFiles(root, path));
    else if (entry.isFile() && HTML.test(entry.name)) found.push(path);
  }
  return found;
}
async function convertDirectory(dir, options = {}, relative = false) {
  const { outDir = dir, siteUrl, llmsTxt = true, frontmatter, title, description, ...rest } = options;
  const base = siteUrl && siteUrl.replace(/\/*$/, "/"), pages = [];
  const order = (a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b));
  const write = async (path, text) => {
    await mkdir(dirname(join(outDir, path)), { recursive: true });
    await writeFile(join(outDir, path), text);
  };
  for (const file of (await htmlFiles(dir)).sort(order)) {
    const page = convert(await readFile(join(dir, file)), { ...rest, origin: base ? base + file : void 0 });
    const path = file.replace(HTML, "") + ".md";
    await write(path, (frontmatter ? page.frontmatter : "") + page.markdown);
    pages.push({ url: path, markdown: page.markdown, title: page.title || page.og.title || heading(page.markdown) || path, description: page.description || page.og.description });
  }
  if (llmsTxt) {
    const root = pages.find((page) => page.url === "index.md") ?? pages[0];
    const files = generateLlmsTxt(base && !relative ? pages.map((page) => ({ ...page, url: base + page.url })) : pages, {
      title: title ?? root?.title,
      description: description ?? (root?.url === "index.md" ? root.description : void 0)
    });
    await write("llms.txt", files.llmsTxt);
    await write("llms-full.txt", files.llmsFullTxt);
  }
  return pages;
}

// src/action.ts
var input = (name) => process.env[`INPUT_${name.toUpperCase()}`]?.trim() ?? "";
var flag = (name) => {
  const value = input(name).toLowerCase();
  if (!["", "true", "false"].includes(value)) throw new Error(`${name} must be true or false, not ${value}`);
  return value !== "false";
};
try {
  const from = input("input-dir");
  if (!from) throw new Error("input-dir is required");
  const to = resolve(input("output-dir") || from);
  const pages = await convertDirectory(resolve(from), {
    outDir: to,
    minimal: flag("minimal"),
    frontmatter: flag("frontmatter"),
    llmsTxt: flag("llms-txt"),
    siteUrl: input("site-url") || void 0
  });
  if (!pages.length) throw new Error(`there are no HTML files in ${from}`);
  console.log(`${pages.length} pages as Markdown in ${to}`);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `pages=${pages.length}
`);
} catch (error) {
  console.log(`::error title=bloodstream::${error.message.replace(/%/g, "%25").replace(/\r?\n/g, "%0A")}`);
  process.exitCode = 1;
}
