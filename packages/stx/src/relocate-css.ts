/** Check whether a stylesheet can move from its document to an asset URL. */
export function canRelocateCss(css: string): boolean {
  if (/@(?:charset|import|namespace|scope)\b|\b(?:-webkit-)?image-set\s*\(/i.test(css))
    return false
  for (const match of css.matchAll(/\burl\s*\(\s*(?:"([^"]*)"|'([^']*)'|([^\s)]*))/gi)) {
    if (!/^(?:\/|data:|https?:)/i.test(match[1] ?? match[2] ?? match[3] ?? ''))
      return false
  }
  return true
}
