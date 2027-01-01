type Entities = typeof import('entities')

let entities: Entities | undefined

/** The package with every named entity, whose table takes a while to build: only when one is needed. */
function allEntities(): Entities {
  return entities ??= require('entities') as Entities
}

const COMMON: Record<string, string> = {
  'amp;': '&',
  'lt;': '<',
  'gt;': '>',
  'quot;': '"',
  '#39;': '\'',
  '#34;': '"',
  '#x27;': '\'',
}

/** An ampersand that may start an entity. Any other stands for itself. */
const ENTITY = /&(?:(amp;|lt;|gt;|quot;|#39;|#34;|#x27;)|(?=[a-z\d#]))/gi

/** Decode the entities that escaping writes, or null if the text has any others. */
function decodeCommon(text: string): string | null {
  let hasOthers = false
  const decoded = text.replace(ENTITY, (match, name: string | undefined) => {
    const character = name && COMMON[name]
    if (!character) hasOthers = true
    return character || match
  })
  return hasOthers ? null : decoded
}

/** The text that HTML stands for. */
export function decodeHTML(html: string): string {
  return html.includes('&') ? decodeCommon(html) ?? allEntities().decodeHTML(html) : html
}

/** The value that a quoted attribute stands for. */
export function decodeHTMLAttribute(value: string): string {
  return value.includes('&') ? decodeCommon(value) ?? allEntities().decodeHTMLAttribute(value) : value
}

const ATTRIBUTE_ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  '\u00A0': '&nbsp;',
}

/** Text as the value of a double-quoted attribute. */
export function escapeAttribute(text: string): string {
  return text.replace(/[&<>"\u00A0]/g, character => ATTRIBUTE_ESCAPES[character]!)
}
