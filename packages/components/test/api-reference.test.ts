/**
 * An API reference from an OpenAPI 3.x document (stacksjs/stx#2324).
 *
 * The fixture has tags, `$ref` schemas (one recursive, one `allOf`, one
 * `oneOf`), a key-header security scheme, an operation that opts out of it,
 * path-level parameters and several responses per operation.
 */
import path from 'node:path'
import { describe, expect, it } from 'bun:test'
import { buildApiReference, loadOpenApi, OpenApiError, validateOpenApi } from '../src/ui/api-reference/openapi'
import { layout, page, renderApp } from '../../stx/test/router/spa-harness'

const FIXTURE = path.join(import.meta.dir, 'fixtures', 'openapi-maps.json')
const SRC = path.join(import.meta.dir, '..', 'src')
const SLOW = 60_000

describe('loading and validating', () => {
  it('reads JSON from a path, and YAML text', async () => {
    const doc = await loadOpenApi(FIXTURE)
    expect(doc.info.title).toBe('Maps API')
    const yaml = await loadOpenApi(`openapi: 3.0.3
info:
  title: Tiny
  version: '1'
paths:
  /ping:
    get:
      responses:
        '200':
          description: pong
`)
    expect(buildApiReference(yaml).tags[0]!.operations[0]!.path).toBe('/ping')
  })

  it.each([
    [{ openapi: '2.0', info: { title: 'x' } }, 'openapi'],
    [{ openapi: '3.1.0', info: {} }, 'info.title'],
    [{ openapi: '3.1.0', info: { title: 'x' }, paths: { '/a': { get: { responses: {} } } } }, 'paths./a.get.responses'],
    [{ openapi: '3.1.0', info: { title: 'x' }, paths: { '/a': { get: { parameters: [{ name: 'q', in: 'body' }], responses: { 200: { description: 'ok' } } } } } }, 'paths./a.get.parameters[0].in'],
    [{ openapi: '3.1.0', info: { title: 'x' }, paths: { '/a': { get: { responses: { 200: { $ref: '#/components/responses/Nope' } } } } } }, 'paths./a.get.responses.200'],
  ])('names the offending path (%#)', (doc, where) => {
    let caught: unknown
    try {
      validateOpenApi(doc)
    }
    catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(OpenApiError)
    expect((caught as OpenApiError).path).toBe(where)
    expect((caught as Error).message).toContain(`at ${where}`)
  })
})

describe('documents split across files', () => {
  it('inlines refs to other files, and local refs inside them', async () => {
    const model = buildApiReference(await loadOpenApi(path.join(import.meta.dir, 'fixtures', 'openapi-split', 'root.yaml')))
    const list = model.tags[0]!.operations[0]!
    expect(list.responses[0]!.rows.map(r => [r.name, r.type])).toEqual([['id', 'string'], ['owner', 'object'], ['owner.email', 'string']])
    expect(list.responses[0]!.example).toContain('"id": "key_9"')
  })

  it('renders response headers', async () => {
    const model = buildApiReference(await loadOpenApi(path.join(import.meta.dir, 'fixtures', 'openapi-split', 'root.yaml')))
    expect(model.tags[0]!.operations[0]!.responses[0]!.headers).toEqual([{ name: 'X-RateLimit-Remaining', type: 'integer', description: 'Requests left in the window.', required: false }])
  })

  it('lists 3.1 webhooks as operations the API sends, without request examples', async () => {
    const model = buildApiReference(await loadOpenApi(path.join(import.meta.dir, 'fixtures', 'openapi-split', 'root.yaml')))
    const hooks = model.tags.find(t => t.name === 'Webhooks')!
    expect(hooks.operations.map(o => [o.anchor, o.method, o.path, o.webhook, o.examples])).toEqual([['webhook-keyrevoked', 'POST', 'keyRevoked', true, null]])
    expect(hooks.operations[0]!.security).toEqual([])
  })

  it('names a webhook that is not a valid operation', () => {
    expect(() => validateOpenApi({ openapi: '3.1.0', info: { title: 'x' }, webhooks: { ping: { post: { responses: {} } } } })).toThrow('at webhooks.ping.post.responses')
  })
})

describe('the model', () => {
  it('groups operations by tag, in the document order, with stable anchors', async () => {
    const model = buildApiReference(await loadOpenApi(FIXTURE))
    expect(model.tags.map(t => [t.name, t.anchor, t.operations.map(o => o.anchor)])).toEqual([
      ['Geocoding', 'tag-geocoding', ['op-geocode']],
      ['Keys', 'tag-keys', ['op-createkey', 'op-revokekey']],
      ['Endpoints', 'tag-endpoints', ['op-health']],
    ])
    expect(model.schemas.map(s => s.anchor)).toEqual(['schema-place', 'schema-placelist', 'schema-newkey', 'schema-hostrestriction', 'schema-key', 'schema-error'])
    expect(model.search.find(s => s.anchor === 'op-geocode')).toEqual({ title: 'Search for places', anchor: 'op-geocode', text: 'GET /geocode Forward geocoding.', kind: 'operation' })
  })

  it('resolves $ref, merges allOf, lists oneOf, and links a recursive schema instead of expanding it', async () => {
    const model = buildApiReference(await loadOpenApi(FIXTURE))
    const place = model.schemas.find(s => s.name === 'Place')!
    expect(place.rows.map(r => r.name)).toEqual(['id', 'name', 'location', 'location.lat', 'location.lng', 'kind', 'parent'])
    expect(place.rows.find(r => r.name === 'parent')).toMatchObject({ type: 'Place', ref: 'schema-place' })
    expect(place.rows.find(r => r.name === 'kind')!.notes).toEqual(['one of: "city", "street", "poi"'])
    const key = model.schemas.find(s => s.name === 'Key')!
    expect(key.rows.map(r => r.name)).toEqual(['name', 'restriction', 'restriction (option 1)', 'restriction (option 2)', 'restriction.ips', 'id', 'createdAt'])
    expect(key.rows.find(r => r.name === 'id')!.required).toBe(true)
    const revoke = model.tags[1]!.operations[1]!
    expect(revoke).toMatchObject({ deprecated: true, method: 'DELETE' })
    expect(revoke.parameters).toEqual([{ name: 'keyId', in: 'path', required: true, type: 'string', description: '', deprecated: false, example: 'key_123' }])
    expect(model.tags[0]!.operations[0]!.responses.map(r => [r.status, r.description, r.ref, r.schema])).toEqual([
      ['200', 'The places found.', 'schema-placelist', 'PlaceList'],
      ['401', 'Missing or invalid key.', 'schema-error', 'Error'],
      ['429', 'Rate limited.', 'schema-error', 'Error'],
    ])
  })

  it('knows which operations need which scheme', async () => {
    const model = buildApiReference(await loadOpenApi(FIXTURE))
    expect(model.securitySchemes).toEqual([{ name: 'ApiKeyHeader', anchor: 'security-apikeyheader', type: 'apiKey', summary: 'Header X-Api-Key', description: 'Your secret key.', in: 'header', paramName: 'X-Api-Key', scheme: undefined }])
    expect(model.tags[0]!.operations[0]!.security).toEqual([[{ name: 'ApiKeyHeader', anchor: 'security-apikeyheader', scopes: [] }]])
    expect(model.tags[2]!.operations[0]!.security).toEqual([])
  })
})

describe('request examples', () => {
  it('include the required parameters and the auth header', async () => {
    const model = buildApiReference(await loadOpenApi(FIXTURE))
    const geocode = model.tags[0]!.operations[0]!
    expect(geocode.examples.curl).toBe(`curl -X GET 'https://api.maps.test/v1/geocode?q=Berlin' \\\n  -H "X-Api-Key: $API_KEY"`)
    expect(geocode.examples.javascript).toContain('fetch("https://api.maps.test/v1/geocode?q=Berlin", {')
    expect(geocode.examples.javascript).toContain('"X-Api-Key": `${process.env.API_KEY}`')
    expect(geocode.examples.python).toContain(`headers={"X-Api-Key": f"{os.environ['API_KEY']}"}`)
    const revoke = model.tags[1]!.operations[1]!
    expect(revoke.examples.curl.split(' \\\n')[0]).toBe(`curl -X DELETE 'https://api.maps.test/v1/keys/key_123'`)
    const health = model.tags[2]!.operations[0]!
    expect(health.examples.curl).toBe(`curl -X GET 'https://api.maps.test/v1/health'`)
  })

  it('are valid: the JavaScript parses and runs, and the curl body is the JSON example', async () => {
    const model = buildApiReference(await loadOpenApi(FIXTURE))
    const create = model.tags[1]!.operations[0]!
    const calls: Array<{ url: string, init: any }> = []
    const fetch = async (url: string, init: any) => {
      calls.push({ url, init })
      return { json: async () => ({}) }
    }
    // eslint-disable-next-line no-new-func
    const run = new Function('fetch', 'process', `return (async () => { ${create.examples.javascript} })()`)
    await run(fetch, { env: { API_KEY: 'k' } })
    expect(calls[0]!.url).toBe('https://api.maps.test/v1/keys')
    expect(calls[0]!.init.headers).toEqual({ 'X-Api-Key': 'k', 'Content-Type': 'application/json' })
    expect(JSON.parse(calls[0]!.init.body)).toEqual({ name: 'Production', restriction: { hosts: ['maps.example.com'] } })
    const body = create.examples.curl.match(/-d '([\s\S]*)'$/)![1]!
    expect(JSON.parse(body)).toEqual({ name: 'Production', restriction: { hosts: ['maps.example.com'] } })
  })
})

async function render(attrs: string): Promise<string> {
  const app = await renderApp({
    'layouts/app.stx': layout(''),
    'pages/index.stx': page('app', `<div id="host"><ApiReference ${attrs} /></div>`),
  }, { '/': 'pages/index.stx' }, { componentsDir: SRC })
  try {
    return app.documents.get('/')!
  }
  finally {
    await app.dispose()
  }
}

function main(html: string): string {
  const start = html.indexOf('<div id="host">')
  return html.slice(start, html.indexOf('</main>', start))
    .replace(/<script[\s\S]*?<\/script>/g, '')
    .replace(/stx_[a-z_]+_\d+_[a-z0-9]+/g, 'UID')
    .replace(/<div :show="!liveHtml\(\)"[\s\S]*?<\/button>/g, '[code block]')
    // Classes left out, as in the pricing snapshot: styling is not content.
    .replace(/ class="[^"]*"/g, '')
    // A CodeBlock's own props are its business; the code it shows is checked above.
    .replace(/ data-stx-props="[^"]*"/g, '')
}

describe('<ApiReference>', () => {
  it('renders the whole reference on the server', async () => {
    const html = await render(`spec="${FIXTURE}"`)
    expect(main(html)).toMatchSnapshot()
    // Linkable, readable without script.
    for (const anchor of ['authentication', 'security-apikeyheader', 'tag-keys', 'op-geocode', 'op-createkey', 'op-revokekey', 'op-health', 'schema-place', 'schema-key'])
      expect(html).toContain(`id="${anchor}"`)
    expect(html).toContain('<a href="#schema-placelist" class="font-mono text-xs text-link hover:underline">PlaceList</a>')
    expect(html).toContain('<a href="#schema-place" class="text-link hover:underline">Place[]</a>')
    expect(html).toMatch(/Requires\s*<a href="#security-apikeyheader"[^>]*>ApiKeyHeader<\/a>/)
    expect(html).toContain('No authentication.')
    expect(html).toContain('data-stx-api-example="200"')
    expect(html).toContain('>Deprecated</span>')
    expect(html).toMatch(/role="tablist" aria-label="Example request"/)
    const index = html.match(/data-search-index="([^"]*)"/)![1]!.replace(/&quot;/g, '"').replace(/&amp;/g, '&')
    expect(JSON.parse(index).map((e: { anchor: string }) => e.anchor)).toContain('op-createkey')
  }, SLOW)

  it('fails the build on an invalid document, naming the path', async () => {
    const failures: Array<{ kind: string, message: string }> = []
    const app = await renderApp({
      'layouts/app.stx': layout(''),
      'pages/index.stx': page('app', `<div id="host"><ApiReference :spec="{ openapi: '3.1.0', info: { title: 'Broken' }, paths: { '/a': { get: { responses: {} } } } }" /></div>`),
    }, { '/': 'pages/index.stx' }, { componentsDir: SRC, onServerScriptError: (f: { kind: string, message: string }) => failures.push(f) })
    try {
      const html = app.documents.get('/')!
      expect(failures).toEqual([{ kind: 'build', message: 'Invalid OpenAPI document at paths./a.get.responses: an operation needs at least one response', sourcePath: expect.stringContaining('ApiReference.stx') } as never])
      expect(html).toContain('data-stx-api-reference-error')
      expect(html).not.toContain('data-stx-api-reference ')
    }
    finally {
      await app.dispose()
    }
  }, SLOW)
})
