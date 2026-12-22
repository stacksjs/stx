/**
 * OpenAPI 3.0 / 3.1 to an API reference model (stacksjs/stx#2324).
 *
 * `loadOpenApi` reads a document (an object, a path to JSON or YAML, or a URL)
 * and validates it, failing with a message that names the offending path.
 * `buildApiReference` turns it into a model a template renders without any
 * logic of its own: operations grouped by tag, parameters and bodies and
 * responses with `$ref` resolved, schemas flattened to rows, the security each
 * operation needs, request examples in curl, JavaScript and Python, stable
 * anchors, a table of contents and search index entries.
 *
 * No dependency: YAML goes through Bun's own parser.
 */

export type JsonObject = Record<string, any>

export class OpenApiError extends Error {
  /** Where in the document, as a JSON pointer-ish path: `paths./keys.get.responses`. */
  readonly path: string
  /** Thrown from a server script, it fails the build that renders the page (stx reads this flag). */
  readonly stxBuildFailure = true
  constructor(path: string, message: string) {
    super(`Invalid OpenAPI document at ${path || '(root)'}: ${message}`)
    this.name = 'OpenApiError'
    this.path = path
  }
}

const METHODS = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const
type Method = typeof METHODS[number]

/** Parse JSON or YAML text. */
export function parseOpenApiText(text: string, source = 'document'): JsonObject {
  const trimmed = text.trim()
  if (trimmed.startsWith('{')) {
    try {
      return JSON.parse(trimmed)
    }
    catch (error) {
      throw new OpenApiError('', `${source} is not valid JSON (${(error as Error).message})`)
    }
  }
  const yaml = (globalThis as { Bun?: { YAML?: { parse: (s: string) => unknown } } }).Bun?.YAML
  if (!yaml)
    throw new OpenApiError('', `${source} looks like YAML, which needs Bun's YAML parser; give the document as JSON`)
  try {
    return yaml.parse(trimmed) as JsonObject
  }
  catch (error) {
    throw new OpenApiError('', `${source} is not valid YAML (${(error as Error).message})`)
  }
}

async function readText(location: string): Promise<string> {
  if (/^https?:\/\//i.test(location)) {
    const response = await fetch(location)
    if (!response.ok)
      throw new OpenApiError('', `could not fetch ${location} (${response.status})`)
    return response.text()
  }
  const file = (globalThis as { Bun?: { file: (p: string) => { exists: () => Promise<boolean>, text: () => Promise<string> } } }).Bun?.file(location)
  if (!file || !(await file.exists()))
    throw new OpenApiError('', `no OpenAPI document at ${location}`)
  return file.text()
}

function resolveLocation(base: string, relative: string): string {
  if (/^https?:\/\//i.test(relative) || relative.startsWith('/'))
    return relative
  if (/^https?:\/\//i.test(base))
    return new URL(relative, base).href
  const dir = base.includes('/') ? base.slice(0, base.lastIndexOf('/') + 1) : ''
  return dir + relative
}

function pointerInto(doc: unknown, pointer: string, at: string): unknown {
  let target: any = doc
  for (const part of pointer.replace(/^#?\/?/, '').split('/').filter(Boolean).map(p => p.replace(/~1/g, '/').replace(/~0/g, '~'))) {
    target = target?.[part]
    if (target === undefined)
      throw new OpenApiError(at, `#/${pointer.replace(/^#?\/?/, '')} does not exist`)
  }
  return target
}

/**
 * Inline every `$ref` to another file (`./schemas/key.yaml#/Key`), relative
 * to the document that holds it, so the rest of the renderer only ever meets
 * local references. A file is read once; a cycle through files keeps its
 * reference rather than recursing.
 */
export async function bundleExternalRefs(doc: JsonObject, location: string): Promise<JsonObject> {
  const files = new Map<string, Promise<unknown>>()
  const load = (where: string): Promise<unknown> => {
    if (!files.has(where))
      files.set(where, readText(where).then(text => parseOpenApiText(text, where)))
    return files.get(where)!
  }

  async function visit(node: unknown, base: string, at: string, active: Set<string>): Promise<unknown> {
    if (Array.isArray(node))
      return Promise.all(node.map((item, i) => visit(item, base, `${at}[${i}]`, active)))
    if (!node || typeof node !== 'object')
      return node
    const ref = (node as JsonObject).$ref
    // Another file's ref, or a `#/...` ref inside another file (local to THAT file).
    if (typeof ref === 'string' && (!ref.startsWith('#') || base !== location)) {
      const [file, pointer = ''] = ref.split('#')
      const where = file ? resolveLocation(base, file) : base
      const key = `${where}#${pointer}`
      if (active.has(key))
        return node
      const target = pointerInto(await load(where), pointer, at)
      return visit(target, where, at, new Set(active).add(key))
    }
    const out: JsonObject = {}
    for (const [k, v] of Object.entries(node as JsonObject))
      out[k] = await visit(v, base, at ? `${at}.${k}` : k, active)
    return out
  }

  return await visit(doc, location, '', new Set()) as JsonObject
}

/** Read a document from an object, a file path or a URL, at build time, and validate it. */
export async function loadOpenApi(input: unknown): Promise<JsonObject> {
  let doc: unknown = input
  let location = ''
  if (typeof input === 'string') {
    if (input.trim().startsWith('{') || /^\s*openapi\s*:/m.test(input)) {
      doc = parseOpenApiText(input)
    }
    else {
      location = input
      doc = parseOpenApiText(await readText(input), input)
    }
  }
  if (location && doc && typeof doc === 'object')
    doc = await bundleExternalRefs(doc as JsonObject, location)
  validateOpenApi(doc)
  return doc as JsonObject
}

/** The checks a renderer depends on. Throws `OpenApiError` naming the first offending path. */
export function validateOpenApi(doc: unknown): asserts doc is JsonObject {
  if (!doc || typeof doc !== 'object' || Array.isArray(doc))
    throw new OpenApiError('', 'the document must be an object')
  const d = doc as JsonObject
  if (typeof d.openapi !== 'string' || !/^3\.[01]\./.test(d.openapi))
    throw new OpenApiError('openapi', `expected a 3.0.x or 3.1.x version string, found ${JSON.stringify(d.openapi)}`)
  if (!d.info || typeof d.info !== 'object')
    throw new OpenApiError('info', 'is required')
  if (typeof d.info.title !== 'string')
    throw new OpenApiError('info.title', 'is required')
  if (d.paths !== undefined && (typeof d.paths !== 'object' || Array.isArray(d.paths)))
    throw new OpenApiError('paths', 'must be an object')
  if (d.webhooks !== undefined && (typeof d.webhooks !== 'object' || Array.isArray(d.webhooks)))
    throw new OpenApiError('webhooks', 'must be an object')
  for (const [route, item] of Object.entries<JsonObject>(d.paths || {}))
    checkPathItem(d, `paths.${route}`, item, route)
  for (const [name, item] of Object.entries<JsonObject>(d.webhooks || {}))
    checkPathItem(d, `webhooks.${name}`, item, null)
  // Every $ref must point at something.
  walkRefs(d, d, '')
}

function checkPathItem(d: JsonObject, base: string, rawItem: unknown, route: string | null): void {
  if (route !== null && !route.startsWith('/'))
    throw new OpenApiError(base, 'a path must start with "/"')
  const item = resolveRef(d, rawItem, base)
  if (!item || typeof item !== 'object')
    throw new OpenApiError(base, 'must be a path item object')
  for (const method of METHODS) {
    const op = item[method]
    if (op === undefined)
      continue
    const at = `${base}.${method}`
    if (!op || typeof op !== 'object')
      throw new OpenApiError(at, 'must be an operation object')
    if (!op.responses || typeof op.responses !== 'object' || !Object.keys(op.responses).length)
      throw new OpenApiError(`${at}.responses`, 'an operation needs at least one response')
    for (const [i, p] of (op.parameters || []).entries())
      checkParameter(d, p, `${at}.parameters[${i}]`)
  }
  for (const [i, p] of (item.parameters || []).entries())
    checkParameter(d, p, `${base}.parameters[${i}]`)
}

function checkParameter(doc: JsonObject, raw: unknown, at: string): void {
  const p = resolveRef(doc, raw, at)
  if (!p || typeof p !== 'object')
    throw new OpenApiError(at, 'must be a parameter object')
  if (typeof p.name !== 'string' || !p.name)
    throw new OpenApiError(`${at}.name`, 'is required')
  if (!['query', 'header', 'path', 'cookie'].includes(p.in))
    throw new OpenApiError(`${at}.in`, `must be query, header, path or cookie, found ${JSON.stringify(p.in)}`)
}

function walkRefs(doc: JsonObject, node: unknown, at: string, seen = new Set<unknown>()): void {
  if (!node || typeof node !== 'object' || seen.has(node))
    return
  seen.add(node)
  if (typeof (node as JsonObject).$ref === 'string')
    resolveRef(doc, node, at)
  for (const [key, value] of Object.entries(node as JsonObject))
    walkRefs(doc, value, at ? `${at}.${key}` : key, seen)
}

/** Follow a local `$ref` (`#/components/schemas/Key`). */
export function resolveRef(doc: JsonObject, node: unknown, at = ''): any {
  let current: any = node
  const chain = new Set<string>()
  while (current && typeof current === 'object' && typeof current.$ref === 'string') {
    const ref: string = current.$ref
    if (chain.has(ref))
      return current
    chain.add(ref)
    if (!ref.startsWith('#/'))
      throw new OpenApiError(at, `${ref} is in another file, which is resolved only when the document is loaded from a path or URL`)
    let target: any = doc
    for (const part of ref.slice(2).split('/').map(p => p.replace(/~1/g, '/').replace(/~0/g, '~'))) {
      target = target?.[part]
      if (target === undefined)
        throw new OpenApiError(at, `${ref} does not exist`)
    }
    current = target
  }
  return current
}

export function slugify(value: string): string {
  return value.toLowerCase().replace(/\{([^}]+)\}/g, '$1').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'item'
}

export interface SchemaRow {
  /** Dotted from the top: `data.items[].name`. */
  name: string
  depth: number
  type: string
  required: boolean
  description: string
  /** Enum, format, default, constraints, in words. */
  notes: string[]
  /** The named schema this row is, for a link: `schema-key`. */
  ref?: string
  /** `oneOf`, `anyOf` or `allOf` heading this row's alternatives. */
  combinator?: 'oneOf' | 'anyOf' | 'allOf'
}

export interface ApiParameter {
  name: string
  in: 'query' | 'header' | 'path' | 'cookie'
  required: boolean
  type: string
  description: string
  deprecated: boolean
  example?: unknown
}

export interface ApiBody {
  mediaType: string
  required: boolean
  description: string
  rows: SchemaRow[]
  ref?: string
  /** The named schema the body is, when it is one. */
  schema?: string
  example: string
}

export interface ApiResponse {
  status: string
  description: string
  mediaType: string
  rows: SchemaRow[]
  ref?: string
  schema?: string
  example: string
  /** Response headers: name, type and description. */
  headers: Array<{ name: string, type: string, description: string, required: boolean }>
}

export interface ApiSecurityScheme {
  name: string
  anchor: string
  type: string
  /** `Header X-Api-Key`, `Bearer (JWT)`, `OAuth 2 (authorizationCode)`. */
  summary: string
  description: string
  /** For an apiKey scheme. */
  in?: string
  paramName?: string
  scheme?: string
}

export interface ApiOperation {
  id: string
  anchor: string
  method: string
  path: string
  summary: string
  description: string
  deprecated: boolean
  tag: string
  parameters: ApiParameter[]
  body: ApiBody | null
  responses: ApiResponse[]
  /** Each alternative is a set of schemes that must all be present. Empty: no auth. */
  security: Array<Array<{ name: string, anchor: string, scopes: string[] }>>
  /** Request examples; null for a webhook, which the API sends rather than receives. */
  examples: { curl: string, javascript: string, python: string } | null
  /** A 3.1 `webhooks` entry: a request the API makes to the subscriber. */
  webhook: boolean
}

export interface ApiTag {
  name: string
  anchor: string
  description: string
  operations: ApiOperation[]
}

export interface ApiSchema {
  name: string
  anchor: string
  description: string
  type: string
  rows: SchemaRow[]
}

export interface ApiReferenceModel {
  title: string
  version: string
  description: string
  baseUrl: string
  tags: ApiTag[]
  schemas: ApiSchema[]
  securitySchemes: ApiSecurityScheme[]
  toc: Array<{ text: string, anchor: string, children: Array<{ text: string, anchor: string, method?: string }> }>
  search: Array<{ title: string, anchor: string, text: string, kind: 'operation' | 'schema' | 'tag' }>
}

function schemaName(node: unknown): string | undefined {
  const ref = node && typeof node === 'object' ? (node as JsonObject).$ref : undefined
  if (typeof ref === 'string' && ref.startsWith('#/components/schemas/'))
    return ref.slice('#/components/schemas/'.length)
  return undefined
}

function typeOf(doc: JsonObject, raw: unknown): string {
  const name = schemaName(raw)
  const s = resolveRef(doc, raw)
  if (!s || typeof s !== 'object')
    return 'any'
  if (name)
    return name
  if (s.oneOf)
    return 'one of'
  if (s.anyOf)
    return 'any of'
  if (s.allOf)
    return 'all of'
  let type = Array.isArray(s.type) ? s.type.filter((t: string) => t !== 'null').join(' | ') : s.type
  if (!type)
    type = s.properties ? 'object' : s.items ? 'array' : 'any'
  if (type === 'array')
    return `${typeOf(doc, s.items)}[]`
  const nullable = s.nullable === true || (Array.isArray(s.type) && s.type.includes('null'))
  return nullable ? `${type} | null` : type
}

function notesOf(s: JsonObject): string[] {
  const notes: string[] = []
  if (s.format)
    notes.push(`format: ${s.format}`)
  if (Array.isArray(s.enum))
    notes.push(`one of: ${s.enum.map((v: unknown) => JSON.stringify(v)).join(', ')}`)
  if (s.default !== undefined)
    notes.push(`default: ${JSON.stringify(s.default)}`)
  if (s.minimum !== undefined)
    notes.push(`min: ${s.minimum}`)
  if (s.maximum !== undefined)
    notes.push(`max: ${s.maximum}`)
  if (s.minLength !== undefined)
    notes.push(`min length: ${s.minLength}`)
  if (s.maxLength !== undefined)
    notes.push(`max length: ${s.maxLength}`)
  if (s.pattern)
    notes.push(`pattern: ${s.pattern}`)
  if (s.readOnly)
    notes.push('read only')
  if (s.writeOnly)
    notes.push('write only')
  if (s.deprecated)
    notes.push('deprecated')
  return notes
}

/**
 * A schema as rows, depth-first. A named schema met below the top is one row
 * linking to its own section, so a recursive or shared schema is never
 * expanded twice; `maxDepth` bounds an anonymous one.
 */
export function schemaRows(doc: JsonObject, raw: unknown, options: { expandTopRef?: boolean, maxDepth?: number } = {}): SchemaRow[] {
  const rows: SchemaRow[] = []
  const maxDepth = options.maxDepth ?? 6

  function walk(node: unknown, prefix: string, depth: number, required: Set<string>, expand: boolean): void {
    const s = resolveRef(doc, node)
    if (!s || typeof s !== 'object' || depth > maxDepth)
      return
    const name = schemaName(node)
    if (name && !expand)
      return
    for (const combinator of ['allOf', 'oneOf', 'anyOf'] as const) {
      if (!Array.isArray(s[combinator]))
        continue
      if (combinator === 'allOf') {
        // allOf merges: its members' properties are this object's.
        for (const member of s[combinator])
          walk(member, prefix, depth, new Set([...required, ...(resolveRef(doc, member)?.required || [])]), true)
        continue
      }
      s[combinator].forEach((member: unknown, i: number) => {
        const memberName = schemaName(member)
        rows.push({
          name: `${prefix || 'value'} (option ${i + 1})`,
          depth,
          type: typeOf(doc, member),
          required: false,
          description: resolveRef(doc, member)?.description || '',
          notes: [],
          ref: memberName ? `schema-${slugify(memberName)}` : undefined,
          combinator,
        })
        if (!memberName)
          walk(member, prefix, depth + 1, new Set(resolveRef(doc, member)?.required || []), true)
      })
    }
    const props = s.properties && typeof s.properties === 'object' ? s.properties : null
    if (props) {
      const req = new Set<string>([...(s.required || []), ...required])
      for (const [key, value] of Object.entries<JsonObject>(props)) {
        const child = resolveRef(doc, value) || {}
        const childName = schemaName(value)
        // An array of a named schema links to that schema, as the schema itself would.
        const linked = childName || (child.items ? schemaName(child.items) : undefined)
        const full = prefix ? `${prefix}.${key}` : key
        rows.push({
          name: full,
          depth,
          type: typeOf(doc, value),
          required: req.has(key),
          description: child.description || '',
          notes: notesOf(child),
          ref: linked ? `schema-${slugify(linked)}` : undefined,
        })
        if (childName)
          continue
        if (child.properties || child.allOf || child.oneOf || child.anyOf)
          walk(value, full, depth + 1, new Set(child.required || []), true)
        else if (child.items) {
          const items = resolveRef(doc, child.items)
          if (!schemaName(child.items) && items && (items.properties || items.allOf))
            walk(child.items, `${full}[]`, depth + 1, new Set(items.required || []), true)
        }
      }
    }
    else if (s.items && depth === 0 && !prefix) {
      const itemsName = schemaName(s.items)
      rows.push({ name: '[]', depth, type: typeOf(doc, s.items), required: true, description: resolveRef(doc, s.items)?.description || '', notes: [], ref: itemsName ? `schema-${slugify(itemsName)}` : undefined })
      if (!itemsName)
        walk(s.items, '[]', depth + 1, new Set(resolveRef(doc, s.items)?.required || []), true)
    }
  }

  walk(raw, '', 0, new Set(), options.expandTopRef !== false)
  return rows
}

/** An example value for a schema: its own example, else one made from its shape. */
export function exampleFor(doc: JsonObject, raw: unknown, depth = 0, seen = new Set<string>()): unknown {
  const name = schemaName(raw)
  if (name) {
    if (seen.has(name) || depth > 6)
      return {}
    seen = new Set(seen).add(name)
  }
  const s = resolveRef(doc, raw)
  if (!s || typeof s !== 'object')
    return null
  if (s.example !== undefined)
    return s.example
  if (Array.isArray(s.examples) && s.examples.length)
    return s.examples[0]
  if (s.default !== undefined)
    return s.default
  if (Array.isArray(s.enum) && s.enum.length)
    return s.enum[0]
  if (s.allOf)
    return Object.assign({}, ...s.allOf.map((m: unknown) => exampleFor(doc, m, depth + 1, seen)).filter((v: unknown) => v && typeof v === 'object'))
  if (s.oneOf || s.anyOf)
    return exampleFor(doc, (s.oneOf || s.anyOf)[0], depth + 1, seen)
  const type = Array.isArray(s.type) ? s.type.find((t: string) => t !== 'null') : s.type
  if (type === 'object' || s.properties) {
    const out: JsonObject = {}
    for (const [key, value] of Object.entries<unknown>(s.properties || {}))
      out[key] = exampleFor(doc, value, depth + 1, seen)
    return out
  }
  if (type === 'array')
    return [exampleFor(doc, s.items, depth + 1, seen)]
  if (type === 'integer' || type === 'number')
    return s.minimum ?? 0
  if (type === 'boolean')
    return true
  if (type === 'string') {
    if (s.format === 'date-time')
      return '2026-01-01T00:00:00Z'
    if (s.format === 'date')
      return '2026-01-01'
    if (s.format === 'email')
      return 'user@example.com'
    if (s.format === 'uuid')
      return '00000000-0000-0000-0000-000000000000'
    if (s.format === 'uri' || s.format === 'url')
      return 'https://example.com'
    return 'string'
  }
  return null
}

function pickMedia(content: JsonObject | undefined): [string, JsonObject] | null {
  if (!content || typeof content !== 'object')
    return null
  const entries = Object.entries<JsonObject>(content)
  return entries.find(([type]) => type.includes('json')) || entries[0] || null
}

function mediaExample(doc: JsonObject, media: JsonObject): unknown {
  if (media.example !== undefined)
    return media.example
  const first = media.examples && Object.values<JsonObject>(media.examples)[0]
  if (first) {
    const resolved = resolveRef(doc, first)
    if (resolved && resolved.value !== undefined)
      return resolved.value
  }
  return exampleFor(doc, media.schema)
}

function securitySummary(s: JsonObject): string {
  if (s.type === 'apiKey')
    return `${String(s.in).charAt(0).toUpperCase()}${String(s.in).slice(1)} ${s.name}`
  if (s.type === 'http')
    return s.scheme === 'bearer' ? `Bearer token${s.bearerFormat ? ` (${s.bearerFormat})` : ''}` : `HTTP ${s.scheme}`
  if (s.type === 'oauth2')
    return `OAuth 2 (${Object.keys(s.flows || {}).join(', ') || 'flows'})`
  if (s.type === 'openIdConnect')
    return 'OpenID Connect'
  if (s.type === 'mutualTLS')
    return 'Mutual TLS'
  return String(s.type || 'unknown')
}

const shellQuote = (value: string): string => `'${value.replace(/'/g, `'\\''`)}'`

function placeholder(param: ApiParameter): string {
  if (param.example !== undefined)
    return String(param.example)
  return param.in === 'path' ? `{${param.name}}` : `<${param.name}>`
}

/** Request examples that include every required parameter and the auth the operation needs. */
export function requestExamples(op: Omit<ApiOperation, 'examples' | 'webhook'>, baseUrl: string, schemes: ApiSecurityScheme[]): NonNullable<ApiOperation['examples']> {
  let path = op.path
  for (const p of op.parameters.filter(p => p.in === 'path'))
    path = path.replace(`{${p.name}}`, encodeURIComponent(placeholder(p)).replace(/%7B/g, '{').replace(/%7D/g, '}'))
  const query = op.parameters.filter(p => p.in === 'query' && p.required)
  const qs = query.length ? `?${query.map(p => `${encodeURIComponent(p.name)}=${encodeURIComponent(placeholder(p))}`).join('&')}` : ''
  const url = `${baseUrl.replace(/\/+$/, '')}${path}${qs}`

  const headers: Array<[string, string]> = []
  const auth = op.security[0] || []
  for (const requirement of auth) {
    const scheme = schemes.find(s => s.name === requirement.name)
    if (!scheme)
      continue
    if (scheme.type === 'apiKey' && scheme.in === 'header')
      headers.push([scheme.paramName!, '$API_KEY'])
    else if (scheme.type === 'http' && scheme.scheme === 'bearer')
      headers.push(['Authorization', 'Bearer $TOKEN'])
    else if (scheme.type === 'http' && scheme.scheme === 'basic')
      headers.push(['Authorization', 'Basic $CREDENTIALS'])
    else if (scheme.type === 'oauth2' || scheme.type === 'openIdConnect')
      headers.push(['Authorization', 'Bearer $ACCESS_TOKEN'])
  }
  for (const p of op.parameters.filter(p => p.in === 'header' && p.required))
    headers.push([p.name, placeholder(p)])
  const apiKeyQuery = auth.map(r => schemes.find(s => s.name === r.name)).find(s => s?.type === 'apiKey' && s.in === 'query')
  const fullUrl = apiKeyQuery ? `${url}${url.includes('?') ? '&' : '?'}${encodeURIComponent(apiKeyQuery.paramName!)}=$API_KEY` : url
  const bodyJson = op.body ? op.body.example : ''
  if (op.body)
    headers.push(['Content-Type', op.body.mediaType])

  const method = op.method.toUpperCase()
  // Double quotes where a shell variable must expand, single quotes otherwise.
  const sh = (v: string): string => v.includes('$') ? `"${v.replace(/(["\\`])/g, '\\$1')}"` : shellQuote(v)
  const curl = [`curl -X ${method} ${sh(fullUrl)}`]
    .concat(headers.map(([k, v]) => `  -H ${sh(`${k}: ${v}`)}`))
    .concat(op.body ? [`  -d ${shellQuote(bodyJson)}`] : [])
    .join(' \\\n')

  const env = (v: string): string => v.replace(/\$(API_KEY|TOKEN|ACCESS_TOKEN|CREDENTIALS)/g, (_, n) => `\${process.env.${n}}`)
  const jsUrl = fullUrl.includes('$') ? `\`${env(fullUrl)}\`` : JSON.stringify(fullUrl)
  const jsHeaders = headers.map(([k, v]) => `    ${JSON.stringify(k)}: ${v.includes('$') ? `\`${env(v)}\`` : JSON.stringify(v)},`)
  const javascript = [
    `const response = await fetch(${jsUrl}, {`,
    `  method: ${JSON.stringify(method)},`,
    ...(jsHeaders.length ? ['  headers: {', ...jsHeaders, '  },'] : []),
    ...(op.body ? [`  body: JSON.stringify(${bodyJson.replace(/\n/g, '\n  ')}),`] : []),
    '})',
    'const data = await response.json()',
  ].join('\n')

  const py = (v: string): string => v.replace(/\$(API_KEY|TOKEN|ACCESS_TOKEN|CREDENTIALS)/g, (_, n) => `{os.environ['${n}']}`)
  const pyStr = (v: string): string => v.includes('$') ? `f${JSON.stringify(py(v))}` : JSON.stringify(v)
  const needsOs = headers.some(([, v]) => v.includes('$')) || fullUrl.includes('$')
  const python = [
    ...(needsOs ? ['import os', ''] : []),
    'import requests',
    '',
    `response = requests.request(`,
    `    ${JSON.stringify(method)},`,
    `    ${pyStr(fullUrl)},`,
    ...(headers.length ? [`    headers={${headers.map(([k, v]) => `${JSON.stringify(k)}: ${pyStr(v)}`).join(', ')}},`] : []),
    ...(op.body ? [`    json=${toPython(JSON.parse(bodyJson || 'null'))},`] : []),
    ')',
    'data = response.json()',
  ].join('\n')
  return { curl, javascript, python }
}

function toPython(value: unknown): string {
  if (value === null || value === undefined)
    return 'None'
  if (value === true)
    return 'True'
  if (value === false)
    return 'False'
  if (typeof value === 'number')
    return String(value)
  if (typeof value === 'string')
    return JSON.stringify(value)
  if (Array.isArray(value))
    return `[${value.map(toPython).join(', ')}]`
  return `{${Object.entries(value as JsonObject).map(([k, v]) => `${JSON.stringify(k)}: ${toPython(v)}`).join(', ')}}`
}

/** The whole reference, ready for a template. The document must already be valid (`loadOpenApi`). */
export function buildApiReference(doc: JsonObject, options: { baseUrl?: string } = {}): ApiReferenceModel {
  const baseUrl = options.baseUrl || doc.servers?.[0]?.url || 'https://api.example.com'
  const components = doc.components || {}

  const securitySchemes: ApiSecurityScheme[] = Object.entries<JsonObject>(components.securitySchemes || {}).map(([name, raw]) => {
    const s = resolveRef(doc, raw)
    return {
      name,
      anchor: `security-${slugify(name)}`,
      type: s.type,
      summary: securitySummary(s),
      description: s.description || '',
      in: s.in,
      paramName: s.name,
      scheme: s.scheme,
    }
  })

  const tagMeta = new Map<string, JsonObject>((doc.tags || []).map((t: JsonObject) => [t.name, t]))
  const byTag = new Map<string, ApiOperation[]>()
  const usedIds = new Set<string>()

  // Paths, then 3.1 webhooks: a webhook is described like an operation, but
  // the API sends it, so it has no request examples and no auth of its own.
  const sources: Array<[string, JsonObject, boolean]> = [
    ...Object.entries<JsonObject>(doc.paths || {}).map(([route, item]): [string, JsonObject, boolean] => [route, item, false]),
    ...Object.entries<JsonObject>(doc.webhooks || {}).map(([name, item]): [string, JsonObject, boolean] => [name, item, true]),
  ]
  for (const [route, rawItem, webhook] of sources) {
    const item = resolveRef(doc, rawItem)
    for (const method of METHODS) {
      const raw = item[method] as JsonObject | undefined
      if (!raw)
        continue
      // Path-level parameters, overridden by the operation's own of the same name and place.
      const params = new Map<string, JsonObject>()
      for (const p of [...(item.parameters || []), ...(raw.parameters || [])]) {
        const r = resolveRef(doc, p)
        params.set(`${r.in}:${r.name}`, r)
      }
      const parameters: ApiParameter[] = [...params.values()].map(p => ({
        name: p.name,
        in: p.in,
        required: p.in === 'path' ? true : p.required === true,
        type: typeOf(doc, p.schema),
        description: p.description || '',
        deprecated: p.deprecated === true,
        example: p.example ?? resolveRef(doc, p.schema)?.example,
      }))

      let body: ApiBody | null = null
      if (raw.requestBody) {
        const rb = resolveRef(doc, raw.requestBody)
        const media = pickMedia(rb.content)
        if (media) {
          const [mediaType, m] = media
          const name = schemaName(m.schema)
          body = {
            mediaType,
            required: rb.required === true,
            description: rb.description || '',
            rows: schemaRows(doc, m.schema),
            ref: name ? `schema-${slugify(name)}` : undefined,
            schema: name,
            example: JSON.stringify(mediaExample(doc, m), null, 2),
          }
        }
      }

      const responses: ApiResponse[] = Object.entries<JsonObject>(raw.responses || {}).map(([status, rawResponse]) => {
        const r = resolveRef(doc, rawResponse)
        const media = pickMedia(r.content)
        const name = media ? schemaName(media[1].schema) : undefined
        // An API answers every error in one shape. Its link to that schema's
        // section says so; the fields and a made-up example on each response
        // would be most of the page. An example the document wrote is kept.
        const linked = name !== undefined && /^(?:[45]|default$)/i.test(status)
        const ownExample = media !== null && (media[1].example !== undefined || media[1].examples !== undefined)
        return {
          status,
          description: r.description || '',
          mediaType: media ? media[0] : '',
          rows: media && !linked ? schemaRows(doc, media[1].schema) : [],
          ref: name ? `schema-${slugify(name)}` : undefined,
          schema: name,
          example: media && (!linked || ownExample) ? JSON.stringify(mediaExample(doc, media[1]), null, 2) : '',
          headers: Object.entries<JsonObject>(r.headers || {}).map(([headerName, rawHeader]) => {
            const h = resolveRef(doc, rawHeader) || {}
            return { name: headerName, type: typeOf(doc, h.schema), description: h.description || '', required: h.required === true }
          }),
        }
      })

      const requirements: JsonObject[] = webhook ? (raw.security ?? []) : (raw.security ?? doc.security ?? [])
      const security = requirements.map(req => Object.entries<string[]>(req).map(([name, scopes]) => ({ name, anchor: `security-${slugify(name)}`, scopes: scopes || [] })))
        .filter(alt => alt.length > 0)

      let id = typeof raw.operationId === 'string' && raw.operationId ? raw.operationId : `${method}-${route}`
      let anchor = `${webhook ? 'webhook' : 'op'}-${slugify(id)}`
      for (let n = 2; usedIds.has(anchor); n++)
        anchor = `${webhook ? 'webhook' : 'op'}-${slugify(id)}-${n}`
      usedIds.add(anchor)
      id = raw.operationId || id

      const tag = webhook ? 'Webhooks' : Array.isArray(raw.tags) && raw.tags.length ? String(raw.tags[0]) : 'Endpoints'
      const partial = {
        id,
        anchor,
        method: method.toUpperCase(),
        path: route,
        summary: raw.summary || '',
        description: raw.description || '',
        deprecated: raw.deprecated === true,
        tag,
        parameters,
        body,
        responses,
        security,
      }
      const op: ApiOperation = { ...partial, webhook, examples: webhook ? null : requestExamples(partial, baseUrl, securitySchemes) }
      if (!byTag.has(tag))
        byTag.set(tag, [])
      byTag.get(tag)!.push(op)
    }
  }

  // Tags in the document's order, then any others in the order first used.
  const order = [...(doc.tags || []).map((t: JsonObject) => t.name), ...byTag.keys()].filter((t, i, all) => byTag.has(t) && all.indexOf(t) === i)
  const tags: ApiTag[] = order.map(name => ({
    name,
    anchor: `tag-${slugify(name)}`,
    description: tagMeta.get(name)?.description || '',
    operations: byTag.get(name)!,
  }))

  const schemas: ApiSchema[] = Object.entries<JsonObject>(components.schemas || {}).map(([name, raw]) => {
    const s = resolveRef(doc, raw)
    return {
      name,
      anchor: `schema-${slugify(name)}`,
      description: s?.description || '',
      type: typeOf(doc, { ...s, $ref: undefined }),
      rows: schemaRows(doc, raw),
    }
  })

  const toc: ApiReferenceModel['toc'] = [
    ...(securitySchemes.length ? [{ text: 'Authentication', anchor: 'authentication', children: securitySchemes.map(s => ({ text: s.name, anchor: s.anchor })) }] : []),
    ...tags.map(t => ({ text: t.name, anchor: t.anchor, children: t.operations.map(o => ({ text: o.summary || `${o.method} ${o.path}`, anchor: o.anchor, method: o.method })) })),
    ...(schemas.length ? [{ text: 'Schemas', anchor: 'schemas', children: schemas.map(s => ({ text: s.name, anchor: s.anchor })) }] : []),
  ]

  const search: ApiReferenceModel['search'] = [
    ...tags.map(t => ({ title: t.name, anchor: t.anchor, text: t.description, kind: 'tag' as const })),
    ...tags.flatMap(t => t.operations.map(o => ({ title: o.summary || `${o.method} ${o.path}`, anchor: o.anchor, text: `${o.method} ${o.path} ${o.description}`.trim(), kind: 'operation' as const }))),
    ...schemas.map(s => ({ title: s.name, anchor: s.anchor, text: s.description, kind: 'schema' as const })),
  ]

  return {
    title: doc.info.title,
    version: doc.info.version || '',
    description: doc.info.description || '',
    baseUrl,
    tags,
    schemas,
    securitySchemes,
    toc,
    search,
  }
}
