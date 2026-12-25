// Puts the real converter where the playground can load it.
import { copyFileSync, mkdirSync } from "node:fs";

const at = (path) => new URL(path, import.meta.url);
mkdirSync(at("../public/wasm/"), { recursive: true });
for (const file of ["bloodstream.js", "bloodstream.wasm", "bloodstream-interact.wasm"]) copyFileSync(at(`../../dist/${file}`), at(`../public/wasm/${file}`));
