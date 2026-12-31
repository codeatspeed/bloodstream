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
var interactive;
function setLoaders(loaders) {
  loadCore = loaders.core;
  loadInteract = loaders.interact;
}
function start(module) {
  const exports = new WebAssembly.Instance(module, {}).exports;
  exports.__wasm_call_ctors?.();
  return exports;
}
async function compile(source) {
  const found = await source;
  if (found instanceof WebAssembly.Module) return found;
  if (typeof Response !== "undefined" && found instanceof Response) {
    if (!found.ok) throw new Error(`the WASM module could not be loaded: HTTP ${found.status}`);
    return WebAssembly.compile(await found.arrayBuffer());
  }
  return WebAssembly.compile(found);
}
async function initFrom(source) {
  const module = await compile(source);
  core ??= start(module);
}
function use() {
  if (core) return core;
  if (!loadCore) throw new Error("bloodstream is not loaded yet: await init(source) with the module bloodstream.wasm first");
  return core = start(loadCore());
}
function withInput(wasm, input, fn) {
  const size = typeof input === "string" ? input.length * 3 : input.length;
  const ptr = wasm.blood_alloc(size || 1, 16) >>> 0;
  try {
    const view = new Uint8Array(wasm.memory.buffer, ptr, size);
    let length = size;
    if (typeof input !== "string") view.set(input);
    else if (HostBuffer && wasm.bloodstream_utf8 && input.length > 256) {
      HostBuffer.from(view.buffer, ptr, size).write(input, input.length, "utf16le");
      length = wasm.bloodstream_utf8(ptr, size, input.length) >>> 0;
    } else length = encoder.encodeInto(input, view).written;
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
var StreamConverter = class {
  #core = use();
  #handle;
  #decoder = newDecoder();
  #surrogate = "";
  constructor(options) {
    this.#handle = open(this.#core, options);
    abandoned?.register(this, this.#handle, this);
  }
  /** Any split is fine, even inside a tag or a character. */
  push(chunk) {
    const handle = this.#open();
    if (typeof chunk === "string") {
      chunk = this.#surrogate + chunk;
      const end = chunk.charCodeAt(chunk.length - 1);
      this.#surrogate = end >= 55296 && end <= 56319 ? chunk.slice(-1) : "";
      if (this.#surrogate) chunk = chunk.slice(0, -1);
    }
    return this.#read(handle, withInput(this.#core, chunk, (ptr, len) => this.#core.bloodstream_push(handle, ptr, len)), false);
  }
  /** @param chunk The last chunk, if it was not pushed. */
  finish(chunk = "") {
    const handle = this.#open();
    if (this.#surrogate) {
      if (typeof chunk !== "string") throw new TypeError("the last chunk ended inside a character");
      chunk = this.#surrogate + chunk;
      this.#surrogate = "";
    }
    try {
      return this.#read(handle, withInput(this.#core, chunk, (ptr, len) => this.#core.bloodstream_end(handle, ptr, len)), true);
    } finally {
      this.close();
    }
  }
  /** Release the converter without finishing. `finish` does this for you. */
  close() {
    if (this.#handle === void 0) return;
    this.#core.bloodstream_close(this.#handle);
    abandoned?.unregister(this);
    this.#handle = void 0;
  }
  #open() {
    if (this.#handle === void 0) throw new Error("this StreamConverter is finished");
    return this.#handle;
  }
  #read(handle, size, last) {
    return readOutput(this.#core, size >>> 0, (ptr, len) => this.#core.bloodstream_read(handle, ptr, len), this.#decoder, last);
  }
};
function htmlToMarkdown(html, options) {
  const wasm = use(), handle = open(wasm, options);
  try {
    const size = withInput(wasm, html, (ptr, len) => wasm.bloodstream_end(handle, ptr, len)) >>> 0;
    return readOutput(wasm, size, (ptr, len) => wasm.bloodstream_read(handle, ptr, len), wholeDecoder, true);
  } finally {
    wasm.bloodstream_close(handle);
  }
}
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
function streamHtmlToMarkdown(stream, options) {
  const converter = new StreamConverter(options), reader = stream.getReader();
  return new ReadableStream({
    async pull(controller) {
      try {
        for (; ; ) {
          const { done, value } = await reader.read();
          const text = done ? converter.finish() : converter.push(value);
          if (text) controller.enqueue(text);
          if (done) controller.close();
          if (done || text) return;
        }
      } catch (error) {
        converter.close();
        reader.cancel(error).catch(() => {
        });
        throw error;
      }
    },
    cancel(reason) {
      converter.close();
      return reader.cancel(reason);
    }
  });
}
async function interact(html, source) {
  if (!interactive) {
    const from = source ?? loadInteract?.();
    if (!from) throw new Error("interact(html, source) needs the module bloodstream-interact.wasm here");
    interactive = compile(from).then((module) => start(module));
    interactive.catch(() => {
      interactive = void 0;
    });
  }
  const wasm = await interactive;
  const handle = withInput(wasm, html, (ptr, len) => wasm.bloodstream_interact(ptr, len));
  try {
    const read = (ptr, len) => wasm.bloodstream_interact_read(handle, ptr, len);
    const text = readOutput(wasm, wasm.bloodstream_interact_size(handle) >>> 0, read, newDecoder(), true);
    const elements = text.split("\n").filter(Boolean).map((line) => {
      const [, kind = "", selector = "", label] = /^(\S+) (.*?)(?: ("(?:[^"\\]|\\.)*"))?$/.exec(line) ?? [];
      return { kind, selector, label: label ? JSON.parse(label) : "" };
    });
    return { elements, text };
  } finally {
    wasm.bloodstream_interact_close(handle);
  }
}

// src/split.ts
var SPACE = 32;
var NEWLINE = 10;
var TICK = 96;
var PIPE = 124;
var HASH = 35;
var DASH = 45;
var DOT = 46;
var QUOTE = 62;
var isDigit = (c) => c >= 48 && c <= 57;
var isLetter = (c) => {
  c |= 32;
  return c >= 97 && c <= 122;
};
function estimateTokens(text) {
  return estimate(new TextEncoder().encode(text), 0);
}
function estimate(b, i, end = b.length) {
  let q = 0;
  while (i < end) {
    const c = b[i], from = i;
    if (isLetter(c)) {
      while (i < end && isLetter(b[i])) i++;
      q += Math.max(4, i - from - 2);
    } else if (isDigit(c)) {
      while (i < end && isDigit(b[i])) i++;
      q += 4 * Math.trunc((i - from + 2) / 3);
    } else if (c >= 128) {
      i++;
      if (c >= 224) q += 5;
      else if (c >= 192) q += 3;
    } else if (c === SPACE) {
      i++;
      if (i < end && b[i] === SPACE) {
        while (i < end && b[i] === SPACE) i++;
        q += 4;
      }
    } else {
      while (i < end && b[i] === c) i++;
      q += c === NEWLINE ? 3 : 3 + Math.trunc((i - from) / 2);
    }
  }
  return Math.trunc((q + 3) / 4);
}
function splitMarkdown(markdown, options = {}) {
  const budget = options.maxTokens ?? 800;
  if (!Number.isInteger(budget) || budget < 1) throw new TypeError("maxTokens must be a positive whole number");
  const b = new TextEncoder().encode(markdown), units = scan(b, budget), chunks = [];
  const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
  const push = (from, to) => {
    const text = decoder.decode(b.subarray(from, to)).replace(/[ \t\n\v\f\r]+$/, "");
    if (!text) return;
    chunks.push({ text: text + "\n", tokens: estimateTokens(text + "\n") });
  };
  let first = 0, used = 0;
  for (let i = 0; i < units.length; i++) {
    const u = units[i];
    if (i > first && (used + u.tokens > budget || u.heading && used * 2 >= budget)) {
      let cut = i, carried = 0;
      while (cut > first && units[cut - 1].heading) cut--;
      for (let k = cut; k < i; k++) carried += units[k].tokens;
      if (cut === first || carried + u.tokens > budget && !u.heading && u.tokens <= budget) {
        cut = i;
        carried = 0;
      }
      push(units[first].from, units[cut - 1].to);
      first = cut;
      used = carried;
    }
    used += u.tokens;
  }
  if (first < units.length) push(units[first].from, units[units.length - 1].to);
  return chunks;
}
function lineBody(b, i, to) {
  while (i < to && (b[i] === SPACE || b[i] === QUOTE)) i++;
  return i;
}
function tickRun(b, from, to) {
  let i = from;
  while (i < to && b[i] === TICK) i++;
  return i - from;
}
function lineEnd(b, from) {
  const at = b.indexOf(NEWLINE, from);
  return at < 0 ? b.length : at;
}
function markerEnd(b, from, to) {
  let i = from;
  if (i < to && b[i] === DASH) i++;
  else {
    while (i < to && isDigit(b[i])) i++;
    if (i === from || i >= to || b[i] !== DOT) return from;
    i++;
  }
  return i < to && b[i] === SPACE ? i + 1 : from;
}
function scan(b, budget) {
  const n = b.length, units = [];
  const push = (from, to, heading2) => units.push({ from, to, tokens: estimate(b, from, to), heading: heading2 });
  let i = 0;
  while (i < n) {
    const end = lineEnd(b, i), at = lineBody(b, i, end), next = Math.min(end + 1, n);
    if (at >= end) {
      if (units.length) units[units.length - 1].to = next;
      i = next;
      continue;
    }
    let ticks = tickRun(b, at, end);
    if (ticks < 3) {
      const mark = markerEnd(b, at, end);
      if (mark > at) ticks = tickRun(b, mark, end);
    }
    const fence = ticks >= 3;
    if (fence || b[at] === PIPE) {
      let stop = next;
      while (stop < n) {
        const e = lineEnd(b, stop), a = lineBody(b, stop, e);
        if (!fence && (a >= e || b[a] !== PIPE)) break;
        const run = tickRun(b, a, e);
        stop = Math.min(e + 1, n);
        if (fence && run >= ticks && a + run === e) break;
      }
      push(i, stop, false);
      i = stop;
      continue;
    }
    if (estimate(b, i, next) <= budget) push(i, next, b[at] === HASH);
    else splitLine(b, i, next, budget, push);
    i = next;
  }
  return units;
}
function splitLine(b, start2, to, budget, push) {
  while (start2 < to) {
    let hi = Math.min(start2 + 8 * budget, to);
    while (hi < to && estimate(b, start2, hi) <= budget) hi = Math.min(start2 + 2 * (hi - start2), to);
    if (hi === to && estimate(b, start2, to) <= budget) return push(start2, to, false);
    let lo = start2;
    while (hi - lo > 1) {
      const mid = lo + Math.trunc((hi - lo) / 2);
      if (estimate(b, start2, mid) <= budget) lo = mid;
      else hi = mid;
    }
    let cut = Math.max(lo, start2 + 1), word = 0, sentence = 0;
    for (let k = cut - 1; k > start2; k--) {
      if (b[k] !== SPACE) continue;
      if (!word) word = k + 1;
      if (b[k - 1] === DOT || b[k - 1] === 33 || b[k - 1] === 63) {
        sentence = k + 1;
        break;
      }
    }
    if (sentence > start2 + Math.trunc((cut - start2) / 2)) cut = sentence;
    else if (word > start2) cut = word;
    while (cut < to && (b[cut] & 192) === 128) cut++;
    push(start2, cut, false);
    start2 = cut;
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

// src/browser.ts
async function load(url) {
  if (url.protocol !== "file:") return fetch(url);
  const node = "node:fs/promises";
  return (await import(
    /* @vite-ignore */
    /* webpackIgnore: true */
    node
  )).readFile(url);
}
setLoaders({ interact: () => load(new URL("./bloodstream-interact.wasm", import.meta.url)) });
await initFrom(load(new URL("./bloodstream.wasm", import.meta.url)));
async function init(source) {
  if (source) await initFrom(source);
}
export {
  StreamConverter,
  convert,
  estimateTokens,
  generateLlmsTxt,
  htmlToMarkdown,
  init,
  interact,
  splitMarkdown,
  streamHtmlToMarkdown
};
