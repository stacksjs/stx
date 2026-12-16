/**
 * Internal markdown utilities to replace ts-md dependency
 * Provides frontmatter parsing and markdown to HTML conversion
 */

const FRONTMATTER_RE = /^---\r?\n([\s\S]*?)\r?\n---\r?\n/
const NUMERIC_VALUE_RE = /^-?\d+(?:\.\d+)?$/
const CODE_BLOCK_RE = /```(\w*)\n([\s\S]*?)```/g
const INLINE_CODE_RE = /`([^`]*)`/g
const HEADING_RE = /^(#{1,6})\s+(.*)$/gm
const BOLD_ITALIC_STAR_RE = /\*\*\*(.+?)\*\*\*/g
const BOLD_ITALIC_UNDER_RE = /___(.+?)___/g
const BOLD_STAR_RE = /\*\*(.+?)\*\*/g
const BOLD_UNDER_RE = /__(.+?)__/g
const ITALIC_STAR_RE = /\*(.+?)\*/g
const ITALIC_UNDER_RE = /(?<![a-zA-Z0-9])_(.+?)_(?![a-zA-Z0-9])/g
const STRIKE_RE = /~~(.+?)~~/g
const IMAGE_RE = /!\[([^\]]*)\]\(([^)]+)\)/g
const LINK_RE = /\[([^\]]+)\]\(([^)]+)\)/g
const HR_RE = /^(?:---|\*\*\*|___)\s*$/gm
const BLOCKQUOTE_RE = /^>\s+(.*)$/gm
const UL_ITEM_RE = /^[*\-+]\s+(.*)$/gm
const UL_WRAP_RE = /(<li data-ul>.*<\/li>\n?)+/g
const OL_ITEM_RE = /^\d+\.\s+(.*)$/gm
const OL_WRAP_RE = /(<li data-ol>.*<\/li>\n?)+/g
const GFM_TABLE_RE = /^\|(.+)\|\s*\n\|[-:\s|]+\|\s*\n((?:\|.+\|\s*\n)*)/gm
const TASK_UNCHECKED_RE = /<li>\s*\[\s*\]\s*/g
const TASK_CHECKED_RE = /<li>\s*\[x\]\s*/gi
const BLOCK_ELEM_RE = /^<(?:h[1-6]|ul|ol|li|blockquote|pre|table|thead|tbody|tr|th|td|hr|div|p)/
const CODEBLOCK_MARKER_LINE_RE = /^\0CODEBLOCK\d+\0$/
const CODEBLOCK_RESTORE_RE = /\x00CODEBLOCK(\d+)\x00/g
const EMPTY_PARAGRAPH_RE = /<p>\s*<\/p>/g
// eslint-disable-next-line no-control-regex
const CTRL_AND_SPACE_RE = /[\u0000-\u0020]+/g

function escapeHtml(str: string): string {
  const len = str.length
  let out = ''
  let last = 0
  for (let i = 0; i < len; i++) {
    const code = str.charCodeAt(i)
    let esc: string | null = null
    if (code === 38) esc = '&amp;'
    else if (code === 60) esc = '&lt;'
    else if (code === 62) esc = '&gt;'
    else if (code === 34) esc = '&quot;'
    else if (code === 39) esc = '&#039;'
    if (esc !== null) {
      if (last !== i) out += str.slice(last, i)
      out += esc
      last = i + 1
    }
  }
  if (last === 0) return str
  return last < len ? out + str.slice(last) : out
}

function isSafeUrl(url: string): boolean {
  if (!url.includes(':'))
    return true
  const normalized = url.replace(CTRL_AND_SPACE_RE, '').toLowerCase()
  return !normalized.startsWith('javascript:')
    && !normalized.startsWith('vbscript:')
    && !normalized.startsWith('data:text/html')
}

export interface FrontmatterResult {
  data: Record<string, unknown>
  content: string
}

export interface MarkdownOptions {
  gfm?: boolean
  breaks?: boolean
}

/**
 * Parse YAML frontmatter from markdown content
 * Frontmatter is delimited by --- at the start of the file
 */
export function parseFrontmatter(content: string): FrontmatterResult {
  if (!content.startsWith('---')) {
    return {
      data: {},
      content: content.trim(),
    }
  }

  const match = FRONTMATTER_RE.exec(content)

  if (!match) {
    return {
      data: {},
      content: content.trim(),
    }
  }

  const yamlContent = match[1]
  const markdownContent = content.slice(match[0].length)

  // Simple YAML parser for common cases
  const data: Record<string, unknown> = {}

  for (const line of yamlContent.split('\n')) {
    const trimmedLine = line.trim()
    if (!trimmedLine || trimmedLine.startsWith('#'))
      continue

    const colonIndex = trimmedLine.indexOf(':')
    if (colonIndex === -1)
      continue

    const key = trimmedLine.slice(0, colonIndex).trim()
    if (!key || key === '__proto__' || key === 'constructor' || key === 'prototype')
      continue
    let value: unknown = trimmedLine.slice(colonIndex + 1).trim()

    // Remove quotes if present
    if (typeof value === 'string') {
      if ((value.startsWith('"') && value.endsWith('"'))
        || (value.startsWith('\'') && value.endsWith('\''))) {
        value = value.slice(1, -1)
      }
      // Handle arrays (basic support)
      else if (value.startsWith('[') && value.endsWith(']')) {
        try {
          value = JSON.parse(value)
        }
        catch {
          // Keep as string if not valid JSON
        }
      }
      // Handle booleans
      else if (value === 'true') {
        value = true
      }
      else if (value === 'false') {
        value = false
      }
      // Handle numbers
      else if (NUMERIC_VALUE_RE.test(value)) {
        value = Number(value)
      }
    }

    data[key] = value
  }

  return {
    data,
    content: markdownContent.trim(),
  }
}

/**
 * Convert markdown to HTML
 * Simple implementation that handles common markdown patterns
 */
export function parseMarkdown(content: string, options: MarkdownOptions = {}): string {
  const { gfm = true, breaks = false } = options

  let html = content

  // Process code blocks first (to avoid processing markdown inside them)
  // Use a placeholder that won't be affected by any markdown patterns (no *, _, `, etc.)
  const codeBlocks: string[] = []
  if (html.includes('```')) {
    CODE_BLOCK_RE.lastIndex = 0
    html = html.replace(CODE_BLOCK_RE, (_match, lang, code) => {
      const index = codeBlocks.length
      const langAttr = lang ? ` class="language-${escapeHtml(lang)}"` : ''
      codeBlocks.push(`<pre><code${langAttr}>${escapeHtml(code.trim())}</code></pre>`)
      return `\x00CODEBLOCK${index}\x00`
    })
  }

  // Inline code (including empty code spans like ``)
  if (html.includes('`')) {
    INLINE_CODE_RE.lastIndex = 0
    html = html.replace(INLINE_CODE_RE, (_m, code) => `<code>${escapeHtml(code)}</code>`)
  }

  // Headers
  if (html.includes('#')) {
    HEADING_RE.lastIndex = 0
    html = html.replace(HEADING_RE, (_m, hashes: string, text: string) => {
      const level = hashes.length
      return `<h${level}>${text}</h${level}>`
    })
  }

  // Bold and italic
  if (html.includes('*')) {
    html = html.replace(BOLD_ITALIC_STAR_RE, '<strong><em>$1</em></strong>')
    html = html.replace(BOLD_STAR_RE, '<strong>$1</strong>')
    html = html.replace(ITALIC_STAR_RE, '<em>$1</em>')
  }
  if (html.includes('_')) {
    html = html.replace(BOLD_ITALIC_UNDER_RE, '<strong><em>$1</em></strong>')
    html = html.replace(BOLD_UNDER_RE, '<strong>$1</strong>')
    // Require non-word char or start/end around _ to avoid matching identifiers like my_var_name
    html = html.replace(ITALIC_UNDER_RE, '<em>$1</em>')
  }

  // Strikethrough (GFM)
  if (gfm && html.includes('~~')) {
    html = html.replace(STRIKE_RE, '<del>$1</del>')
  }

  // Images and links (images before links since ![alt](url) contains [text](url))
  if (html.includes('[')) {
    if (html.includes('![')) {
      html = html.replace(IMAGE_RE, (_m, alt, url) => {
        const safeUrl = isSafeUrl(url) ? escapeHtml(url) : ''
        return `<img src="${safeUrl}" alt="${escapeHtml(alt)}" />`
      })
    }
    html = html.replace(LINK_RE, (_m, text, url) => {
      const safeUrl = isSafeUrl(url) ? escapeHtml(url) : ''
      return `<a href="${safeUrl}">${text}</a>`
    })
  }

  // Horizontal rules
  if (html.includes('---') || html.includes('***') || html.includes('___')) {
    html = html.replace(HR_RE, '<hr />')
  }

  // Blockquotes
  if (html.includes('>')) {
    html = html.replace(BLOCKQUOTE_RE, '<blockquote>$1</blockquote>')
    // Merge adjacent blockquotes
    if (html.includes('</blockquote>\n<blockquote>'))
      html = html.replaceAll('</blockquote>\n<blockquote>', '\n')
  }

  // Unordered lists — use a unique marker to distinguish from ordered list items
  html = html.replace(UL_ITEM_RE, '<li data-ul>$1</li>')
  if (html.includes('<li data-ul>')) {
    html = html.replace(UL_WRAP_RE, '<ul>$&</ul>')
    html = html.replaceAll('</ul>\n<ul>', '')
    html = html.replaceAll('<li data-ul>', '<li>')
  }

  // Ordered lists — use a different marker
  html = html.replace(OL_ITEM_RE, '<li data-ol>$1</li>')
  if (html.includes('<li data-ol>')) {
    html = html.replace(OL_WRAP_RE, '<ol>$&</ol>')
    html = html.replaceAll('</ol>\n<ol>', '')
    html = html.replaceAll('<li data-ol>', '<li>')
  }

  // Tables (GFM)
  if (gfm && html.includes('|')) {
    html = html.replace(GFM_TABLE_RE, (_match, header, body) => {
      const headers = header.split('|').map((h: string) => h.trim()).filter(Boolean)
      const headerRow = `<tr>${headers.map((h: string) => `<th>${escapeHtml(h)}</th>`).join('')}</tr>`

      const bodyRows = body
        .trim()
        .split('\n')
        .map((row: string) => {
          const cells = row.split('|').map((c: string) => c.trim()).filter(Boolean)
          return `<tr>${cells.map((c: string) => `<td>${escapeHtml(c)}</td>`).join('')}</tr>`
        })
        .join('\n')

      return `<table>\n<thead>\n${headerRow}\n</thead>\n<tbody>\n${bodyRows}\n</tbody>\n</table>`
    })
  }

  // Task lists (GFM)
  if (gfm && html.includes('<li>')) {
    html = html.replace(TASK_UNCHECKED_RE, '<li><input type="checkbox" disabled /> ')
    html = html.replace(TASK_CHECKED_RE, '<li><input type="checkbox" checked disabled /> ')
  }

  // Paragraphs - wrap text blocks not already in tags
  const lines = html.split('\n')
  const processedLines: string[] = []
  let inParagraph = false
  let paragraphContent: string[] = []

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!
    const trimmed = line.trim()
    const isBlockElement = trimmed === ''
      || (trimmed.charCodeAt(0) === 60 && BLOCK_ELEM_RE.test(trimmed))
      || (trimmed.charCodeAt(0) === 0 && CODEBLOCK_MARKER_LINE_RE.test(trimmed))

    if (isBlockElement) {
      if (inParagraph && paragraphContent.length > 0) {
        processedLines.push(`<p>${paragraphContent.join(breaks ? '<br />\n' : '\n')}</p>`)
        paragraphContent = []
        inParagraph = false
      }
      processedLines.push(line)
    }
    else {
      inParagraph = true
      paragraphContent.push(trimmed)
    }
  }

  if (inParagraph && paragraphContent.length > 0) {
    processedLines.push(`<p>${paragraphContent.join(breaks ? '<br />\n' : '\n')}</p>`)
  }

  html = processedLines.join('\n')

  // Line breaks (if breaks option is enabled) — BEFORE restoring code blocks
  // so that newlines inside <pre><code> blocks are not converted to <br>
  if (breaks && html.includes('\n')) {
    html = html.replaceAll('\n', '<br />\n')
  }

  // Restore code blocks in a single pass using a callback so `$` sequences
  // inside code blocks are never interpreted as String.replace patterns.
  if (codeBlocks.length > 0) {
    CODEBLOCK_RESTORE_RE.lastIndex = 0
    html = html.replace(CODEBLOCK_RESTORE_RE, (m, idx) => codeBlocks[Number(idx)] ?? m)
  }

  // Clean up empty paragraphs
  if (html.includes('<p>')) {
    html = html.replace(EMPTY_PARAGRAPH_RE, '')
  }

  return html.trim()
}
