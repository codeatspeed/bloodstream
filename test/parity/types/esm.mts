import { type BloodstreamOptions, convert, htmlToMarkdown, init, interact, type MarkdownChunk, splitMarkdown, streamHtmlToMarkdown } from 'bloodstream'
import { crawlSite } from 'bloodstream/crawl'
import { init as load } from 'bloodstream/manual'
import { createMarkdownMiddleware } from 'bloodstream/middleware'
import bloodstream from 'bloodstream/vite'
import { Hono } from 'hono'
import { defineConfig } from 'vite'

const options: BloodstreamOptions = { minimal: true, exclude: ['.ad'], links: false }
export const text: string = htmlToMarkdown('<p>x</p>', options)
export const chunks: MarkdownChunk[] = splitMarkdown(text, { maxTokens: 100 })
export const stream: ReadableStream<string> = streamHtmlToMarkdown(new Response('').body!, options)
export const label: string = (await interact('')).elements[0].label
export const title: string = convert('').og.title
await init()
await load(fetch('x'))
export const pages = (await crawlSite('https://example.com', { maxPages: 1 })).pages.map(page => page.path)
export const app = new Hono().use(createMarkdownMiddleware({ minimal: true }))
export const answer: Promise<Response> = createMarkdownMiddleware()(new Request('https://x'), request => fetch(request))
export default defineConfig({ plugins: [bloodstream({ siteUrl: 'https://example.com' })] })
// @ts-expect-error there is no such option
htmlToMarkdown('', { maximal: true })
