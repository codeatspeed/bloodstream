import bloodstream = require('bloodstream')
import middleware = require('bloodstream/middleware')

export const text: string = bloodstream.htmlToMarkdown('<p>x</p>', { minimal: true })
export const handler = middleware.createMarkdownMiddleware({ tokens: true })
