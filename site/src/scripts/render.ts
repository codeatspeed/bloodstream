// Shows Markdown as a reader would see it. The Markdown can come from any web page, so nothing in it
// may run or load: HTML other than a few plain tags is shown as text, links that are not to a website
// or a mail address are not links, and pictures are only named.
import { Marked } from "marked";

const NAMES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" };
const escape = (s: string) => s.replace(/[&<>"]/g, (c) => NAMES[c]);
const CUT = "<!-- chunk -->";

const target = (href: string, base?: string) => {
  try {
    const url = new URL(href, base || undefined);
    return /^(https?|mailto|tel):$/.test(url.protocol) ? url.href : null;
  } catch { return null; }
};

export function render(markdown: string, base?: string): string {
  const marked = new Marked({
    renderer: {
      html({ text }) {
        if (text.trim() === CUT) return '<p class="cut">Next chunk</p>';
        return escape(text).replace(/&lt;(\/?(?:sup|sub|ins|mark)|br)&gt;/g, "<$1>");
      },
      link({ href, tokens }) {
        const to = target(href, base), text = this.parser.parseInline(tokens);
        return to ? `<a href="${escape(to)}" target="_blank" rel="noopener noreferrer nofollow">${text}</a>` : `<span class="to" title="${escape(href)}">${text}</span>`;
      },
      image({ text }) { return `<span class="picture">${escape(text) || "Picture"}</span>`; },
    },
  });
  const meta = markdown.match(/^---\n([\s\S]*?)\n---(?:\n|$)/);
  return (meta ? `<pre class="meta">${escape(meta[1])}</pre>` : "") + marked.parse(meta ? markdown.slice(meta[0].length) : markdown, { async: false });
}
