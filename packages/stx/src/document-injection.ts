import { scanAtElementPosition } from './html-masking'

const HEAD_CLOSE_RE = /<\/head\s*>/iy
const BODY_CLOSE_RE = /<\/body\s*>/iy

/** Insert only at document markup, never tag-like text in scripts or comments. */
export function insertBeforeDocumentClose(html: string, tag: 'head' | 'body', content: string): string | null {
  const close = tag === 'head' ? HEAD_CLOSE_RE : BODY_CLOSE_RE
  const match = scanAtElementPosition(html, (source, index) => {
    close.lastIndex = index
    return close.exec(source) ? close.lastIndex : -1
  }, { firstOnly: true })[0]
  return match ? html.slice(0, match.start) + content + html.slice(match.start) : null
}
