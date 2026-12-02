/**
 * The tabs of a `<CodeGroup>`, read from its slot (stacksjs/stx#2321).
 *
 * A slot normally arrives rendered, where each CodeBlock's root carries
 * `data-stx-code-block` with `data-language`, `data-label` and
 * `data-default`; reading those also counts blocks a loop produced. A slot
 * that arrives as source is read from its `<CodeBlock>` tags instead.
 * Attributes are read quote-aware, so a `>` inside a value such as
 * `code="a > b"` does not end the tag.
 */
export interface CodeTab {
  index: number
  language: string
  label: string
  isDefault: boolean
}

const RENDERED = /<[a-z][\w-]*((?:\s+[^\s=>/]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?)*)\s*\/?>/gi
const TAG = /<CodeBlock\b((?:\s+[^\s=>/]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?)*)\s*\/?>/g
const ATTR = /([^\s=>/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g
const FALSE = new Set(['false', '0', 'no', 'off'])

function attributes(text: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const m of text.matchAll(ATTR))
    out[m[1]!] = m[2] ?? m[3] ?? m[4] ?? ''
  return out
}

export function readCodeTabs(slot: unknown): CodeTab[] {
  const source = typeof slot === 'string' ? slot : ''
  const rendered = [...source.matchAll(RENDERED)]
    .map(m => attributes(m[1] || ''))
    .filter(attrs => 'data-stx-code-block' in attrs)
  if (rendered.length) {
    return rendered.map((attrs, index) => {
      const language = attrs['data-language'] || 'typescript'
      return { index, language, label: attrs['data-label'] || language, isDefault: 'data-default' in attrs }
    })
  }
  return [...source.matchAll(TAG)].map((m, index) => {
    const attrs = attributes(m[1] || '')
    const language = attrs.language || 'typescript'
    return {
      index,
      language,
      label: attrs.label || language,
      isDefault: 'default' in attrs && !FALSE.has(String(attrs.default).toLowerCase()),
    }
  })
}

/** The tab to show first: the one marked `default`, else the first. */
export function defaultTabIndex(tabs: CodeTab[]): number {
  const chosen = tabs.findIndex(t => t.isDefault)
  return chosen >= 0 ? chosen : 0
}
