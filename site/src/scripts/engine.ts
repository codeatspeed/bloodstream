// Loads the real converter, copied into the website by scripts/prepare.mjs.
export interface Options { minimal?: boolean; links?: boolean; frontmatter?: boolean; origin?: string; exclude?: string; include?: string }
export interface Engine {
  htmlToMarkdown(html: string, options?: Options): string;
  interact(html: string): Promise<{ text: string }>;
  estimateTokens(text: string): number;
  StreamConverter: new (options?: Options) => { push(chunk: string): string; finish(): string; close(): void };
}
export const load = (): Promise<Engine> => import(/* @vite-ignore */ `${import.meta.env.BASE_URL.replace(/\/?$/, "/")}wasm/bloodstream.js`);
