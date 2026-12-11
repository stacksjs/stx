import { scanHtmlTags } from './html-masking'

/** A render-local pool for values declared by defineClientPayload. */
export type ClientPayload = Map<string, string>

export function clientPayloadReference(payload: ClientPayload, json: string): string {
  let key = payload.get(json)
  if (!key) {
    key = Bun.CryptoHasher.hash('sha256', json, 'hex')
    payload.set(json, key)
  }
  // Parse a fresh value for each scope, as when each scope owned its own
  // literal. The router replaces the data table when it commits a page swap.
  return `JSON.parse((window.__STX_CLIENT_PAYLOAD__ ??= JSON.parse(document.querySelector('script[data-stx-client-payload]')?.textContent || '{}'))["${key}"])`
}

export function clientPayloadTag(payload: ClientPayload | undefined): string {
  if (!payload?.size)
    return ''
  const json = JSON.stringify(Object.fromEntries(Array.from(payload, ([value, key]) => [key, value])))
    .replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029')
  return `<script data-stx-scoped data-stx-client-payload type="application/json">${json}</script>`
}

const DOCUMENT_DATA_PARENTS = new Set(['head', 'body', 'template'])

/** Put data before executable scripts on a document or a standalone fragment. */
export function prependDocumentData(html: string, dataTag: string): string {
  if (!dataTag)
    return html
  let templates = 0
  for (const tag of scanHtmlTags(html, DOCUMENT_DATA_PARENTS)) {
    const name = tag.name.toLowerCase()
    if (name === 'template')
      templates = Math.max(0, templates + (tag.closing ? -1 : 1))
    else if (!templates && !tag.closing)
      return html.slice(0, tag.end) + dataTag + html.slice(tag.end)
  }
  return dataTag + html
}
