// Writes the bloodstream logo and icon to every file that uses them.
//
//   node scripts/logo.mjs
//
// The name goes from HTML to Markdown: it starts heavy, loses weight, breaks into flowing lines, and
// ends as the Markdown mark, `m↓`. Set in Archivo (SIL Open Font License), from width 125 and weight
// 900 to width 108 and weight 380; word.json holds the outlines.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";

const at = (path) => new URL(path, import.meta.url);
const word = JSON.parse(readFileSync(at("word.json"), "utf8"));
const arrow = word.end + 21, width = Math.ceil(arrow + 15);
const cuts = [50, 57, 64, 71].map((y) => `<path d="M${word.from} ${y}L${word.to} ${y - 2.1}V${y + 2.1}Z"/>`).join("");

/** `lines` cuts the flowing letters into lines, which needs some size to be seen. */
const logo = (ink, red, lines, attrs) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 6 ${width} 76" ${attrs}>`
  + (lines ? `<mask id="lines" maskUnits="userSpaceOnUse" x="0" y="0" width="${width}" height="92"><path d="M0 0H${width}V92H0Z" fill="#fff"/>${cuts}</mask>` : "")
  + `<path d="${word.heavy}" fill="${ink}"/><path d="${word.flow}" fill="${ink}"${lines ? ' mask="url(#lines)"' : ""}/>`
  + `<path d="${word.mark}" fill="${red}"/><path d="M${arrow} 27V75M${arrow - 13} 61.5L${arrow} 74.5L${arrow + 13} 61.5" fill="none" stroke="${red}" stroke-width="7.4"/></svg>`;
const icon = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect width="100" height="100" rx="22" fill="#111a33"/><path d="${word.b}" fill="#fff" transform="translate(-4 0)"/><path d="M79 29V75M66.5 61.5L79 74L91.5 61.5" fill="none" stroke="#ff4a60" stroke-width="9"/></svg>\n`;
const named = 'role="img" aria-label="bloodstream"', hidden = 'aria-hidden="true"';

mkdirSync(at("../../assets/"), { recursive: true });
writeFileSync(at("../src/components/Logo.astro"), `---
// Written by scripts/logo.mjs.
interface Props { big?: boolean }
const { big = false } = Astro.props;
---
{big ? ${logo("currentColor", "var(--blood)", true, hidden)} : ${logo("currentColor", "var(--blood)", false, hidden)}}
`);
writeFileSync(at("../../assets/logo.svg"), logo("#111a33", "#c4122f", true, named) + "\n");
writeFileSync(at("../../assets/logo-dark.svg"), logo("#eef2fb", "#ff4a60", true, named) + "\n");
writeFileSync(at("../../assets/icon.svg"), icon);
writeFileSync(at("../public/favicon.svg"), icon);
