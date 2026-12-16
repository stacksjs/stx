import { splitTopLevelCss } from './build-share-css'

const KEYFRAMES_DETECT_RE = /@(?:-[\w]+-)?keyframes\b/i
const KEYFRAMES_COUNT_RE = /@(?:-[\w]+-)?keyframes\b/gi
const KEYFRAMES_DECL_RE = /@(?:-[\w]+-)?keyframes\s+(?:"([^"\\]*)"|'([^'\\]*)'|([\w-]+))\s*\{/gi
const LEADING_COMMENT_WS_RE = /^(?:\s*\/\*[\s\S]*?\*\/)*\s*/

/** Give shortcut and utility generators one order for their animation definitions.
 * Ordinary rules retain their cascade order. Definitions nested in a layer or
 * condition stay there, and a name they use is left in place at top level too. */
export function normalizeGeneratedKeyframes(css: string): string {
  if (!css.includes('@') || !KEYFRAMES_DETECT_RE.test(css)) return css
  const chunks = splitTopLevelCss(css)
  const names: Array<string | undefined> = []
  const nested = new Set<string>()
  for (const chunk of chunks) {
    if (!chunk.includes('@') || !KEYFRAMES_DETECT_RE.test(chunk)) {
      names.push(undefined)
      continue
    }
    const rule = chunk.replace(LEADING_COMMENT_WS_RE, '')
    const matches = [...rule.matchAll(KEYFRAMES_DECL_RE)]
    // Escaped or otherwise unfamiliar names may alias a simple name. Leave
    // that sheet alone rather than change which definition the browser uses.
    if (matches.length !== (rule.match(KEYFRAMES_COUNT_RE)?.length ?? 0)) return css
    const first = matches[0]
    const topLevel = first?.index === 0
    const nameOf = (match: RegExpMatchArray) => match[1] ?? match[2] ?? match[3]!
    names.push(topLevel ? nameOf(first!) : undefined)
    if (!topLevel) for (const match of matches) nested.add(nameOf(match))
  }

  const rules: string[] = []
  const animations = new Map<string, Set<string>>()
  chunks.forEach((chunk, index) => {
    const name = names[index]
    if (name === undefined || nested.has(name)) {
      rules.push(chunk)
      return
    }
    let definitions = animations.get(name)
    if (!definitions) animations.set(name, definitions = new Set())
    // Keep the last occurrence: if a name has differing definitions, the
    // original last one must still win (including A, B, A sequences).
    definitions.delete(chunk)
    definitions.add(chunk)
  })
  if (!animations.size) return css
  for (const name of [...animations.keys()].sort()) rules.push(...animations.get(name)!)
  return rules.join('\n')
}
