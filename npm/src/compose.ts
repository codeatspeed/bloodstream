// The HTML of a page in a browser as it is seen: with the content of web components and of frames in its place.
// `page.content()` leaves out both.

export interface Frame {
  url(): string
  childFrames(): Frame[]
  frameElement(): Promise<{
    boundingBox(): Promise<{ width: number; height: number } | null>
    evaluate<A>(run: (element: Element, given: A) => void, given: A): Promise<void>
  }>
  evaluate<T, A>(run: (given: A) => T, given: A): Promise<T>
}

const MARK = 'data-bloodstream-frame'
/** Frames that nobody reads. */
const ADS = /(^|\.)(doubleclick\.net|googlesyndication\.com|googletagmanager\.com|adnxs\.com|amazon-adsystem\.com|criteo\.com|taboola\.com|outbrain\.com|recaptcha\.net|hcaptcha\.com|challenges\.cloudflare\.com)$/
/** Text that a frame of another site needs to have, in characters. Players and buttons have less. */
const MUCH = 200

/** Whether `page.content()` would leave something out. Runs in the page. */
const incomplete = () => [...document.querySelectorAll('*')].some(element => element.shadowRoot || element.localName === 'iframe')

/** Runs in the page, so it cannot use anything from outside. `inner`: only the body, to go into another page. */
function serialize({ inner, mark }: { inner: boolean; mark: string }): string {
  const empty = /^(area|base|br|col|embed|hr|img|input|link|meta|source|track|wbr)$/, raw = /^(script|style|noscript|xmp|noembed|noframes)$/
  const escape = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  const all = (nodes: Iterable<Node>) => { let out = ''; for (const node of nodes) out += show(node); return out }
  const show = (node: Node): string => {
    if (node.nodeType === 3) return raw.test(node.parentElement?.localName ?? '') ? (node as Text).data : escape((node as Text).data)
    if (node.nodeType !== 1) return ''
    const element = node as HTMLElement, name = element.localName
    if (name === 'iframe') {
      const at = element.getAttribute(mark)
      return at === null ? '' : `<div ${mark}="${at}"></div>`
    }
    if (name === 'template') return ''
    if (name === 'slot' && element.getRootNode() instanceof ShadowRoot) {
      const given = (element as HTMLSlotElement).assignedNodes()
      return all(given.length ? given : element.childNodes)
    }
    let attributes = ''
    for (const { name: key, value } of element.attributes) {
      // An address in a frame is relative to the frame.
      const whole = inner && (key === 'href' || key === 'src') ? (element as unknown as Record<string, unknown>)[key] : undefined
      attributes += ` ${key}="${(typeof whole === 'string' ? whole : value).replace(/&/g, '&amp;').replace(/"/g, '&quot;')}"`
    }
    // The page has its own <main>.
    const tag = inner && name === 'main' ? 'div' : name
    return `<${tag}${attributes}>` + (empty.test(name) ? '' : `${all((element.shadowRoot ?? element).childNodes)}</${tag}>`)
  }
  return inner ? all(document.body.childNodes) : `<!doctype html>${show(document.documentElement)}`
}

/** A frame may never answer. */
const soon = <T>(work: Promise<T>) => {
  let timer: ReturnType<typeof setTimeout>
  return Promise.race([work, new Promise<undefined>((done) => { timer = setTimeout(done, 3000, undefined) })]).finally(() => clearTimeout(timer))
}

const hostOf = (url: string) => { try { return new URL(url).hostname } catch { return '' } }

async function content(frame: Frame, depth: number): Promise<string> {
  const parts = await Promise.all(frame.childFrames().map((child, index) => soon((async () => {
    const host = hostOf(child.url())
    if (depth >= 3 || ADS.test(host)) return
    const element = await child.frameElement(), box = await element.boundingBox()
    if (!box || box.width < 300 || box.height < 100) return
    const length = await child.evaluate(() => document.body?.innerText.trim().length ?? 0, undefined)
    if (length < (!host || host === hostOf(frame.url()) ? 1 : MUCH)) return
    const html = await content(child, depth + 1)
    await element.evaluate((target, [name, at]) => target.setAttribute(name, at), [MARK, String(index)])
    return html
  })()).catch(() => undefined)))
  let html = await frame.evaluate(serialize, { inner: depth > 0, mark: MARK })
  for (const [index, part] of parts.entries()) if (part !== undefined) html = html.replace(`<div ${MARK}="${index}"></div>`, () => `<div>${part}</div>`)
  return html
}

/** The whole page as HTML, or nothing if `page.content()` has everything. */
export async function composed(page: { mainFrame(): Frame }): Promise<string | undefined> {
  const main = page.mainFrame()
  return await main.evaluate(incomplete, undefined) ? content(main, 0) : undefined
}
