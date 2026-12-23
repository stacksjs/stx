/**
 * Server HTML renderer for `<ApiReference>` (stacksjs/stx#2336).
 *
 * Rendering a ~100-operation OpenAPI document through nested STX sub-components
 * (`<ApiOperation>` -> `<ApiSchema>` + `<CodeGroup>` + 4-6 `<CodeBlock>`s per
 * operation) compiles ~1,000 component instances and duplicates hundreds of
 * identical `<script>` and `<style>` blocks per page. Rendering the static
 * sections in TypeScript with a shared per-render highlight memo and compact
 * component-scoped styling keeps the exact semantic markup, anchors, ARIA
 * tablist/tabpanel wiring, and syntax highlighting while letting
 * `<ApiReference>` ship a single stylesheet and a single delegated client
 * script.
 */
import type { ApiOperation, ApiReferenceModel, ApiSchema, SchemaRow } from './openapi'
import { highlightToHtml } from '../../utils/highlighter'

const METHOD_TONES: Record<string, string> = {
  GET: 'stx-api-m-get',
  POST: 'stx-api-m-post',
  PUT: 'stx-api-m-put',
  PATCH: 'stx-api-m-put',
  DELETE: 'stx-api-m-del',
}

const PARAM_PLACES = ['path', 'query', 'header', 'cookie'] as const

const ICON_SPRITE_HTML = '<svg hidden aria-hidden="true"><defs><symbol id="stx-api-check" viewBox="0 0 24 24" fill="none" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M5 13l4 4L19 7" /></symbol><symbol id="stx-api-copy" viewBox="0 0 24 24" fill="none" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z" /></symbol></defs></svg>'

const COPY_BUTTON_HTML = '<button type="button" data-stx-copy-code aria-label="Copy code"><span data-stx-copy-done hidden><svg aria-hidden="true"><use href="#stx-api-check" /></svg>Copied!</span><span data-stx-copy-idle><svg aria-hidden="true"><use href="#stx-api-copy" /></svg>Copy</span></button>'

function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function escapePlainCode(code: string): string {
  return code
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

type HighlightMemo = Map<string, string>

async function highlightCached(code: string, language: string, memo: HighlightMemo): Promise<string> {
  const key = `${language}\0${code}`
  const cached = memo.get(key)
  if (cached !== undefined)
    return cached

  const html = (await highlightToHtml(code, { language, theme: 'auto' }))
  ?? `<pre class="syntax"><code>${escapePlainCode(code)}</code></pre>`
  memo.set(key, html)
  return html
}

async function renderStaticCodeBlock(
  code: string,
  language: string,
  memo: HighlightMemo,
  options: {
    label?: string
    id?: string
    tabId?: string
    hidden?: boolean
    isTabPanel?: boolean
  } = {},
): Promise<string> {
  const highlighted = await highlightCached(code, language, memo)
  const attrs: string[] = [
    'data-stx-code-block',
    `data-language="${escapeHtml(language)}"`,
    `data-label="${escapeHtml(options.label ?? '')}"`,
  ]
  if (options.id)
    attrs.push(`id="${escapeHtml(options.id)}"`)
  if (options.isTabPanel) {
    attrs.push('role="tabpanel"')
    attrs.push('tabindex="0"')
    if (options.tabId)
      attrs.push(`aria-labelledby="${escapeHtml(options.tabId)}"`)
  }
  if (options.hidden)
    attrs.push('hidden')

  return `<div ${attrs.join(' ')}><div data-stx-code-content>${highlighted}</div>${COPY_BUTTON_HTML}</div>`
}

async function renderStaticCodeGroup(
  groupId: string,
  syncKey: string,
  label: string,
  tabs: ReadonlyArray<{ language: string, label: string, code: string }>,
  memo: HighlightMemo,
): Promise<string> {
  const escapedGroupId = escapeHtml(groupId)
  const tabButtons = tabs.map((tab, index) => {
    const selected = index === 0
    const tabId = `${groupId}-tab-${index}`
    const panelId = `${groupId}-panel-${index}`
    return `<button type="button" id="${escapeHtml(tabId)}" role="tab" data-stx-code-tab data-index="${index}" data-language="${escapeHtml(tab.language)}" data-selected="${selected ? 'true' : 'false'}" aria-selected="${selected ? 'true' : 'false'}" aria-controls="${escapeHtml(panelId)}" tabindex="${selected ? '0' : '-1'}">${escapeHtml(tab.label)}</button>`
  }).join('')

  const panels: string[] = []
  for (let index = 0; index < tabs.length; index++) {
    const tab = tabs[index]!
    panels.push(await renderStaticCodeBlock(tab.code, tab.language, memo, {
      label: tab.label,
      id: `${groupId}-panel-${index}`,
      tabId: `${groupId}-tab-${index}`,
      hidden: index !== 0,
      isTabPanel: true,
    }))
  }

  return `<div id="${escapedGroupId}" data-stx-code-group data-sync-key="${escapeHtml(syncKey)}" data-active="0"><div role="tablist" aria-label="${escapeHtml(label)}">${tabButtons}</div><div data-stx-code-panels>${panels.join('')}</div></div>`
}

export function renderApiSchemaTableHtml(rows: SchemaRow[], caption: string): string {
  if (!rows.length)
    return ''
  const bodyRows = rows.map((row) => {
    const required = row.required
      ? '<span class="stx-api-req" aria-hidden="true">*</span><span class="sr-only"> (required)</span>'
      : ''
    const typeCell = row.ref
      ? `<a href="#${escapeHtml(row.ref)}" class="text-link hover:underline">${escapeHtml(row.type)}</a>`
      : escapeHtml(row.type)
    const notes = row.notes.length
      ? row.notes.map(note => `<span class="stx-api-note">${escapeHtml(note)}</span>`).join('')
      : ''
    return `<tr><th scope="row" style="padding-left: ${row.depth * 1.25}rem">${escapeHtml(row.name)}${required}</th><td>${typeCell}</td><td>${escapeHtml(row.description)}${notes}</td></tr>`
  }).join('')

  return `<div class="stx-api-table-wrap"><table><caption class="sr-only">${escapeHtml(caption)}</caption><thead><tr><th scope="col">Field</th><th scope="col">Type</th><th scope="col">Description</th></tr></thead><tbody>${bodyRows}</tbody></table></div>`
}

export function renderApiSchemaSectionHtml(schema: ApiSchema, className = ''): string {
  const cls = className ? `stx-api-anchor ${escapeHtml(className)}` : 'stx-api-anchor'
  const anchor = escapeHtml(schema.anchor)
  const desc = schema.description
    ? `<p class="stx-api-subdesc">${escapeHtml(schema.description)}</p>`
    : ''
  const table = renderApiSchemaTableHtml(schema.rows, `${schema.name} fields`)
  return `<section id="${anchor}" class="${cls}" data-stx-api-schema="${escapeHtml(schema.name)}" aria-labelledby="${anchor}-title"><h3 id="${anchor}-title" class="stx-api-schema-h"><a href="#${anchor}">${escapeHtml(schema.name)}</a> <span class="stx-api-schema-t">${escapeHtml(schema.type)}</span></h3>${desc}${table}</section>`
}

export async function renderApiOperationHtml(
  op: ApiOperation,
  syncKey: string,
  memo: HighlightMemo = new Map(),
  className = '',
): Promise<string> {
  const anchor = escapeHtml(op.anchor)
  const titleText = op.summary || `${op.method} ${op.path}`
  const methodClass = METHOD_TONES[op.method] || 'stx-api-m-other'
  const sectionClass = className ? `stx-api-op ${escapeHtml(className)}` : 'stx-api-op'

  const parts: string[] = []
  parts.push(`<section id="${anchor}" class="${sectionClass}" data-stx-api-operation="${escapeHtml(op.id)}" aria-labelledby="${anchor}-title">`)
  parts.push(`<h3 id="${anchor}-title" class="stx-api-op-h"><a href="#${anchor}">${escapeHtml(titleText)}</a>`)
  if (op.webhook)
    parts.push('<span class="stx-api-badge-info">Webhook</span>')
  if (op.deprecated)
    parts.push('<span class="stx-api-badge-warn">Deprecated</span>')
  parts.push('</h3>')

  parts.push(`<p class="stx-api-endpoint"><span class="stx-api-m ${methodClass}">${escapeHtml(op.method)}</span><code>${escapeHtml(op.path)}</code></p>`)
  if (op.description)
    parts.push(`<p class="stx-api-desc">${escapeHtml(op.description)}</p>`)

  // Security summary
  if (op.webhook) {
    parts.push('<p class="stx-api-desc" data-stx-api-security>Sent by the API to the URL you subscribe; answer with one of the responses below.</p>')
  }
  else if (op.security.length) {
    const alts = op.security.map((alternative) => {
      return alternative.map((req) => {
        const scopes = req.scopes.length ? ` (${escapeHtml(req.scopes.join(', '))})` : ''
        return `<a href="#${escapeHtml(req.anchor)}" class="font-medium text-link hover:underline">${escapeHtml(req.name)}</a>${scopes}`
      }).join(' and ')
    }).join(' or ')
    parts.push(`<p class="stx-api-desc" data-stx-api-security>Requires ${alts}</p>`)
  }
  else {
    parts.push('<p class="stx-api-desc" data-stx-api-security>No authentication.</p>')
  }

  // Parameters grouped by location
  for (const place of PARAM_PLACES) {
    const items = op.parameters.filter(p => p.in === place)
    if (!items.length)
      continue
    const title = `${place.charAt(0).toUpperCase()}${place.slice(1)} parameters`
    const rows = items.map((param) => {
      const req = param.required
        ? '<span class="stx-api-req" aria-hidden="true">*</span><span class="sr-only"> (required)</span>'
        : ''
      const dep = param.deprecated ? ' <span class="text-warning">Deprecated.</span>' : ''
      return `<tr><th scope="row">${escapeHtml(param.name)}${req}</th><td>${escapeHtml(param.type)}</td><td>${escapeHtml(param.description)}${dep}</td></tr>`
    }).join('')
    parts.push(`<h4 class="stx-api-h4">${escapeHtml(title)}</h4>`)
    parts.push(`<div class="stx-api-table-wrap"><table><caption class="sr-only">${escapeHtml(title)}</caption><thead><tr><th scope="col">Name</th><th scope="col">Type</th><th scope="col">Description</th></tr></thead><tbody>${rows}</tbody></table></div>`)
  }

  // Request body
  if (op.body) {
    const bodyRef = op.body.ref
      ? ` <a href="#${escapeHtml(op.body.ref)}" class="font-mono text-xs font-normal text-link hover:underline">${escapeHtml(op.body.schema ?? '')}</a>`
      : ''
    const bodyReq = op.body.required
      ? '<span class="stx-api-req-lbl">required</span>'
      : ''
    parts.push(`<h4 class="stx-api-h4">Request body <span class="stx-api-media">${escapeHtml(op.body.mediaType)}</span>${bodyRef}${bodyReq}</h4>`)
    if (op.body.description)
      parts.push(`<p class="stx-api-subdesc">${escapeHtml(op.body.description)}</p>`)
    parts.push(renderApiSchemaTableHtml(op.body.rows, 'Request body fields'))
    if (op.body.example) {
      const block = await renderStaticCodeBlock(op.body.example, 'json', memo)
      parts.push(`<details class="stx-api-details" data-stx-api-example="request"><summary>Example body</summary><div class="stx-api-code-gap">${block}</div></details>`)
    }
  }

  // Responses
  parts.push('<h4 class="stx-api-h4">Responses</h4><dl class="stx-api-resps">')
  for (const response of op.responses) {
    const statusTone = response.status.startsWith('2')
      ? 'stx-api-s-ok'
      : (response.status.startsWith('4') || response.status.startsWith('5'))
      ? 'stx-api-s-err'
      : 'stx-api-s-other'
    const respRef = response.ref
      ? `<a href="#${escapeHtml(response.ref)}" class="font-mono text-xs text-link hover:underline">${escapeHtml(response.schema ?? '')}</a>`
      : ''
    const respMedia = response.mediaType
      ? `<span class="stx-api-media">${escapeHtml(response.mediaType)}</span>`
      : ''
    parts.push(`<div data-stx-api-response="${escapeHtml(response.status)}"><dt class="stx-api-resp-dt"><span class="stx-api-status ${statusTone}">${escapeHtml(response.status)}</span><span class="stx-api-muted">${escapeHtml(response.description)}</span>${respRef}${respMedia}</dt>`)

    if (response.headers.length) {
      const headerRows = response.headers.map(h => `<tr><th scope="row">${escapeHtml(h.name)}</th><td>${escapeHtml(h.type)}</td><td>${escapeHtml(h.description)}</td></tr>`).join('')
      parts.push(`<dd class="stx-api-dd stx-api-table-wrap"><table><caption class="sr-only">${escapeHtml(response.status)} response headers</caption><thead><tr><th scope="col">Header</th><th scope="col">Type</th><th scope="col">Description</th></tr></thead><tbody>${headerRows}</tbody></table></dd>`)
    }

    if (response.rows.length)
      parts.push(`<dd>${renderApiSchemaTableHtml(response.rows, `${response.status} response fields`)}</dd>`)

    if (response.example && response.example !== 'null') {
      const block = await renderStaticCodeBlock(response.example, 'json', memo)
      parts.push(`<dd><details class="stx-api-details" data-stx-api-example="${escapeHtml(response.status)}"><summary>Example response</summary><div class="stx-api-code-gap">${block}</div></details></dd>`)
    }

    parts.push('</div>')
  }
  parts.push('</dl>')

  // Request examples CodeGroup
  if (op.examples) {
    const groupHtml = await renderStaticCodeGroup(
      `code-group-${op.anchor}`,
      syncKey,
      'Example request',
      [
        { language: 'bash', label: 'curl', code: op.examples.curl },
        { language: 'javascript', label: 'JavaScript', code: op.examples.javascript },
        { language: 'python', label: 'Python', code: op.examples.python },
      ],
      memo,
    )
    parts.push(`<h4 class="stx-api-h4">Example request</h4><div class="stx-api-code-gap">${groupHtml}</div>`)
  }

  parts.push('</section>')
  return parts.join('')
}

/**
 * Render all tag/operation sections and named schema sections of an
 * `ApiReferenceModel` in one pass with shared syntax-highlight memoization.
 */
export async function renderApiReferenceBodyHtml(
  reference: ApiReferenceModel,
  syncKey: string,
): Promise<string> {
  const memo: HighlightMemo = new Map()
  const parts: string[] = []

  for (const tag of reference.tags) {
    const anchor = escapeHtml(tag.anchor)
    parts.push(`<section id="${anchor}" class="stx-api-tag" aria-labelledby="${anchor}-title" data-stx-api-tag="${escapeHtml(tag.name)}">`)
    parts.push(`<h2 id="${anchor}-title" class="stx-api-h2"><a href="#${anchor}">${escapeHtml(tag.name)}</a></h2>`)
    if (tag.description)
      parts.push(`<p class="stx-api-lead">${escapeHtml(tag.description)}</p>`)
    for (const operation of tag.operations)
      parts.push(await renderApiOperationHtml(operation, syncKey, memo))
    parts.push('</section>')
  }

  if (reference.schemas.length) {
    parts.push('<section id="schemas" class="stx-api-schemas" aria-labelledby="schemas-title"><h2 id="schemas-title" class="stx-api-h2"><a href="#schemas">Schemas</a></h2>')
    for (const schema of reference.schemas)
      parts.push(renderApiSchemaSectionHtml(schema))
    parts.push('</section>')
  }

  return parts.join('')
}

export interface RenderApiReferenceOptions {
  syncKey?: string
  showToc?: boolean
  className?: string
  /** The title's heading level: 1 (default), or 2 on a page that has a title of its own. */
  headingLevel?: 1 | 2
}

/**
 * Render the complete `<ApiReference>` root markup (TOC, header, auth schemes,
 * tag/operation sections, and named schemas) in a single TypeScript pass.
 */
export async function renderApiReferenceHtml(
  reference: ApiReferenceModel,
  options: RenderApiReferenceOptions = {},
): Promise<string> {
  const syncKey = options.syncKey || 'code-language'
  const showToc = options.showToc ?? true
  const className = options.className || ''
  const searchJson = escapeHtml(JSON.stringify(reference.search))
  const rootClass = className
    ? `lg:grid lg:grid-cols-[16rem_minmax(0,1fr)] lg:gap-10 ${escapeHtml(className)}`
    : 'lg:grid lg:grid-cols-[16rem_minmax(0,1fr)] lg:gap-10'

  const parts: string[] = []
  parts.push(`<div class="${rootClass}" data-stx-api-reference data-search-index="${searchJson}">`)
  parts.push(ICON_SPRITE_HTML)

  if (showToc) {
    parts.push('<nav class="stx-api-toc" aria-label="API reference"><ul role="list">')
    for (const section of reference.toc) {
      parts.push(`<li><a href="#${escapeHtml(section.anchor)}" class="stx-api-toc-h">${escapeHtml(section.text)}</a><ul role="list">`)
      for (const item of section.children) {
        const methodBadge = item.method
          ? `<span class="stx-api-toc-m">${escapeHtml(item.method)}</span>`
          : ''
        parts.push(`<li><a href="#${escapeHtml(item.anchor)}" class="stx-api-toc-i">${methodBadge}<span>${escapeHtml(item.text)}</span></a></li>`)
      }
      parts.push('</ul></li>')
    }
    parts.push('</ul></nav>')
  }

  parts.push('<div class="min-w-0"><header>')
  const version = reference.version
    ? ` <span class="stx-api-ver">v${escapeHtml(reference.version)}</span>`
    : ''
  // The sections below are h2 either way: beside the title at level 2, a
  // page's outline skips no level.
  const title = options.headingLevel === 2 ? 'h2' : 'h1'
  parts.push(`<${title} class="stx-api-h1">${escapeHtml(reference.title)}${version}</${title}>`)
  if (reference.description)
    parts.push(`<p class="stx-api-lead">${escapeHtml(reference.description)}</p>`)
  parts.push(`<p class="stx-api-base">Base URL <code>${escapeHtml(reference.baseUrl)}</code></p></header>`)

  if (reference.securitySchemes.length) {
    parts.push('<section id="authentication" class="stx-api-auth" aria-labelledby="authentication-title"><h2 id="authentication-title" class="stx-api-h2"><a href="#authentication">Authentication</a></h2><dl>')
    for (const scheme of reference.securitySchemes) {
      const desc = scheme.description ? `. ${escapeHtml(scheme.description)}` : ''
      parts.push(`<div id="${escapeHtml(scheme.anchor)}" class="stx-api-anchor" data-stx-api-security-scheme="${escapeHtml(scheme.name)}"><dt>${escapeHtml(scheme.name)}</dt><dd>${escapeHtml(scheme.summary)}${desc}</dd></div>`)
    }
    parts.push('</dl></section>')
  }

  parts.push(await renderApiReferenceBodyHtml(reference, syncKey))
  parts.push('</div></div>')
  return parts.join('')
}
