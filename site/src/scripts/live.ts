// The benchmark that runs in the browser of the visitor. The settings are those of bench/run.mjs: every
// converter with its defaults, and Turndown with its GFM plugin.
import { load } from "./engine";

export interface Result { tool: string; median: number; least: number; speed: number; runs: number }
type Convert = (html: string) => string;

const BUDGET = 5000;
const pause = () => new Promise((done) => setTimeout(done));

/** Loaded when the benchmark starts, so that the page itself stays small. */
async function converters(): Promise<[string, Convert][]> {
  const [engine, mdream, turndown, plugin] = await Promise.all([
    load(), import("mdream/wasm"), import("turndown"),
    // @ts-expect-error it has no types
    import("turndown-plugin-gfm"),
  ]);
  await mdream.default();
  const service = new turndown.default({ headingStyle: "atx", codeBlockStyle: "fenced" });
  service.use(plugin.gfm);
  return [
    ["bloodstream", (html) => engine.htmlToMarkdown(html)],
    ["mdream", (html) => mdream.htmlToMarkdown(html)],
    ["turndown", (html) => service.turndown(html)],
  ];
}

/** The smallest step of the clock, between 0.005 ms and 1 ms depending on the browser. */
function step(): number {
  let least = Infinity;
  for (let i = 0; i < 5; i++) {
    const from = performance.now();
    let now = from;
    while (now === from) now = performance.now();
    least = Math.min(least, now - from);
  }
  return least;
}

export async function run(page: string, runs: number, say: (text: string) => void): Promise<Result[]> {
  say("Loading the converters and the page");
  const [tools, html] = await Promise.all([converters(), fetch(`${import.meta.env.BASE_URL.replace(/\/?$/, "/")}live/${page}.txt`).then((r) => { if (!r.ok) throw new Error(r.statusText); return r.text(); })]);
  const bytes = new Blob([html]).size, enough = Math.max(2, 20 * step());
  // Uses every result, so that no engine can skip the work.
  let written = 0;
  const time = (convert: Convert, times: number) => {
    const from = performance.now();
    for (let i = 0; i < times; i++) written += convert(html).length;
    return performance.now() - from;
  };

  say("Warming up");
  await pause();
  const state = [];
  for (const [tool, convert] of tools) {
    let spent = 0, done = 0;
    while (done < 3 || (spent < 300 && done < 200)) { spent += time(convert, 1); done++; }
    // How many at once make a sample that the clock can measure well.
    const once = Math.max(time(convert, done) / done, 1e-3);
    state.push({ tool, convert, batch: Math.max(1, Math.ceil(enough / once)), samples: [] as number[], done: 0, spent: 0 });
    await pause();
  }

  // They take turns, so that a computer that slows down slows all of them.
  let shown = 0;
  for (;;) {
    const open = state.filter((s) => (s.done < runs || s.samples.length < 5) && s.spent < BUDGET);
    if (!open.length) break;
    for (const s of open) {
      const took = time(s.convert, s.batch);
      s.samples.push(took / s.batch);
      s.done += s.batch;
      s.spent += took;
    }
    if (performance.now() - shown > 100) {
      const part = Math.min(...state.map((s) => Math.max(s.done / runs, s.spent / BUDGET)));
      say(`Measuring, ${Math.min(99, Math.floor(100 * part))}%`);
      shown = performance.now();
      await pause();
    }
  }
  if (!written) throw new Error("nothing was converted");
  return state.map(({ tool, samples, done }) => {
    const sorted = samples.sort((a, b) => a - b), half = sorted.length >> 1;
    const median = sorted.length % 2 ? sorted[half] : (sorted[half - 1] + sorted[half]) / 2;
    return { tool, median, least: sorted[0], speed: bytes / 1000 / median, runs: done };
  });
}
