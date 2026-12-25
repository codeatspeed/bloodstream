// The recorded benchmark results, arranged for the website. Nothing is measured here.
import raw from "../../../bench/out/results.json";

type Row = Record<string, string | number>;
const data = raw as unknown as Record<string, Row[]>;

export const ms = (x: number) => `${x >= 1000 ? Math.round(x).toLocaleString("en-US") : x.toFixed(x < 0.1 ? 3 : x < 10 ? 2 : 1)} ms`;
export const pages = [
  { id: "wikipedia-small", name: "Wikipedia", size: "166 KB" },
  { id: "github-markdown-complete", name: "GitHub Docs", size: "430 KB" },
  { id: "wikipedia-largest", name: "Wikipedia list", size: "1.8 MB" },
  { id: "mdn-array", name: "MDN", size: "235 KB" },
  { id: "react-learn", name: "React docs", size: "265 KB" },
  { id: "vuejs-docs", name: "Vue docs", size: "112 KB" },
  { id: "nuxt-example", name: "Small demo", size: "4 KB" },
];
export const row = (section: string, page: string) => data[section].find((r) => r.fixture === page)!;

export interface Bar { tool: string; who: "us" | "mdream" | "other"; value: number | null; text: string; note?: string }
export interface Set { name: string; say: string; bars: Bar[][] }

const names: Record<string, string> = {
  "bloodstream (WASM)": "bloodstream", "mdream (WASM)": "mdream, WASM", "mdream (native addon)": "mdream, native addon",
  "html-to-markdown (native addon)": "html-to-markdown, native addon", "turndown + GFM": "turndown", "bloodstream --minimal": "bloodstream", "bloodstream --minimal --no-links": "bloodstream, no links", "mdream minimal": "mdream",
};
function set(name: string, say: string, get: (page: string) => Row, show: (x: number, row: Row) => { text: string; note?: string }): Set {
  return {
    name, say,
    bars: pages.map(({ id }) => {
      const from = get(id);
      return Object.entries(from).filter(([tool]) => tool !== "fixture").map(([tool, v]): Bar => ({
        tool: names[tool] ?? tool,
        who: tool.startsWith("bloodstream") ? "us" : tool.includes("mdream") ? "mdream" : "other",
        value: typeof v === "number" ? v : null,
        ...(typeof v === "number" ? show(v, from) : { text: v }),
      })).sort((a, b) => (a.value ?? Infinity) - (b.value ?? Infinity));
    }),
  };
}
const only = (section: string, tools: string[]) => (page: string): Row => Object.fromEntries(tools.map((t) => [t, row(section, page)[t]]));
const time = (x: number) => ({ text: ms(x) });
const tokens = (page: string) => row("tokens", page);
const saved = (page: string, tools: string[]): Row => only("tokens", tools)(page);

export const sets: Set[] = [
  set("Native library", "Conversion alone, compiled code, called in process. mdream and six other Rust crates.", (p) => ({ ...only("pure", ["bloodstream", "mdream"])(p), ...row("rust", p) }), time),
  set("From Node", "A string in and a string out, called from JavaScript. bloodstream runs as WASM here, also against native addons.", (p) => row("js", p), time),
  set("Streaming", "The page arrives in chunks of 16 KB, and Markdown leaves while it does.", (p) => row("stream", p), time),
  set("Command line", "The whole program from start to exit, with the page on stdin. Starting an empty C program takes 1.3 ms of this.", (p) => only("cli", ["bloodstream", "mdream", "html-to-markdown (Rust)", "html2markdown (Go)"])(p), time),
  set("Memory", "The most memory the command line program uses. mdream uses slightly less on most pages.", (p) => row("rss", p), (x) => ({ text: `${x.toFixed(1)} MiB` })),
  set("Tokens", "Size of the Markdown in o200k_base tokens, with everything visible kept.", (p) => saved(p, ["bloodstream", "mdream", "turndown + GFM", "node-html-markdown"]), (x) => ({ text: x.toLocaleString("en-US") })),
  set("Tokens, minimal", "The same with the option each has for language models. bloodstream drops the most on Wikipedia, whose menus it knows. Its no-links option also leaves out every address, and mdream has nothing like it.", (p) => saved(p, ["bloodstream --minimal", "bloodstream --minimal --no-links", "mdream minimal"]), (x) => ({ text: x.toLocaleString("en-US") })),
];
// How much of the HTML's tokens are gone.
for (const s of sets.filter((s) => s.name.startsWith("Tokens"))) {
  s.bars.forEach((bars, i) => { for (const b of bars) b.note = `${(100 * (1 - b.value! / (tokens(pages[i].id).html as number))).toFixed(1)}% fewer than the HTML`; });
}

/** The bars of one set and page. Used at build time and in the browser. */
export const draw = (bars: Bar[]) => {
  const most = Math.max(...bars.map((b) => b.value ?? 0));
  return bars.map((b) => `<li class="${b.who}"><span class="tool">${b.tool}</span><i style="width:${b.value === null ? 0 : (b.value / most) * 100}%"></i><b>${b.text}</b>${b.note ? `<span class="sub">${b.note}</span>` : ""}</li>`).join("");
};
