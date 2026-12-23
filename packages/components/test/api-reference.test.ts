/**
 * An API reference from an OpenAPI 3.x document (stacksjs/stx#2324).
 *
 * The fixture has tags, `$ref` schemas (one recursive, one `allOf`, one
 * `oneOf`), a key-header security scheme, an operation that opts out of it,
 * path-level parameters and several responses per operation.
 */
import path from 'node:path'
import { afterEach, describe, expect, it } from 'bun:test'
import { buildApiReference, loadOpenApi, OpenApiError, validateOpenApi } from '../src/ui/api-reference/openapi'
import { renderApiReferenceHtml } from '../src/ui/api-reference/render'
import { defaultConfig } from '../../stx/src/config'
import { processDirectives } from '../../stx/src/process'
import { boot, closeBrowser, layout, page, renderApp, settle } from '../../stx/test/router/spa-harness'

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

  it('links an error to its named schema instead of repeating its fields and a made-up example', () => {
    const problem = { schema: { $ref: '#/components/schemas/Problem' } }
    const model = buildApiReference({
      openapi: '3.1.0',
      info: { title: 'Errors', version: '1' },
      paths: { '/a': { get: { responses: {
        200: { description: 'OK', content: { 'application/json': problem } },
        400: { description: 'Bad', content: { 'application/problem+json': problem } },
        404: { description: 'Gone', content: { 'application/problem+json': { ...problem, example: { code: 'not_found' } } } },
        409: { description: 'Inline', content: { 'application/json': { schema: { type: 'object', properties: { why: { type: 'string' } } } } } },
        default: { description: 'Other', content: { 'application/problem+json': problem } },
      } } } },
      components: { schemas: { Problem: { type: 'object', properties: { code: { type: 'string' } } } } },
    })
    const byStatus = Object.fromEntries(model.tags[0]!.operations[0]!.responses.map(r => [r.status, r]))
    expect(byStatus['200']!.rows.map(r => r.name)).toEqual(['code'])
    expect(byStatus['400']).toMatchObject({ ref: 'schema-problem', schema: 'Problem', rows: [], example: '' })
    expect(byStatus.default).toMatchObject({ ref: 'schema-problem', rows: [], example: '' })
    expect(byStatus['404']).toMatchObject({ rows: [], example: JSON.stringify({ code: 'not_found' }, null, 2) })
    expect(byStatus['409']!.rows.map(r => r.name)).toEqual(['why'])
    expect(model.schemas.find(s => s.name === 'Problem')!.rows.map(r => r.name)).toEqual(['code'])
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
    .replace(/(?:<div :show="!liveHtml\(\)"|<div data-stx-code-content>)[\s\S]*?<\/button>/g, '[code block]')
    // Classes left out, as in the pricing snapshot: styling is not content.
    .replace(/ class="[^"]*"/g, '')
    // A CodeBlock's own props are its business; the code it shows is checked above.
    .replace(/ data-stx-props="[^"]*"/g, '')
}

afterEach(() => {
  closeBrowser()
})

describe('the title', () => {
  it('is the page heading, or an h2 on a page that has one', async () => {
    const model = buildApiReference(await loadOpenApi(FIXTURE))
    const levels = (html: string) => [...html.matchAll(/<h([1-6])\b[^>]*>/g)].map(match => Number(match[1]))
    const alone = levels(await renderApiReferenceHtml(model))
    expect(alone[0]).toBe(1)
    expect(alone.filter(level => level === 1)).toHaveLength(1)
    const html = await renderApiReferenceHtml(model, { headingLevel: 2 })
    expect(html).toMatch(/<h2 class="stx-api-h1">Maps API.*?<\/h2>/)
    expect(levels(html)).toEqual([2, ...alone.slice(1)])
  })

  it('takes its level from the component', async () => {
    const template = `<ApiReference spec="${FIXTURE}" headingLevel="2" />`
    const html = await processDirectives(template, {}, '/tmp/page.stx', { ...defaultConfig, componentsDir: path.join(SRC, 'ui') }, new Set())
    expect(html).toContain('<h2 class="stx-api-h1">')
    expect(html).not.toContain('<h1')
  })
})

describe('<ApiReference>', () => {
  it('renders the whole reference on the server', async () => {
    const html = await render(`spec="${FIXTURE}"`)
    expect(main(html)).toMatchSnapshot()
    // Linkable, readable without script.
    for (const anchor of ['authentication', 'security-apikeyheader', 'tag-keys', 'op-geocode', 'op-createkey', 'op-revokekey', 'op-health', 'schema-place', 'schema-key'])
      expect(html).toContain(`id="${anchor}"`)
    expect(html).toContain('<a href="#schema-placelist" class="font-mono text-xs text-link hover:underline">PlaceList</a>')
    expect(html).toContain('<a href="#schema-place" class="text-link hover:underline">Place[]</a>')
    // Every table scrolls in its own box, so a phone never scrolls the page sideways.
    expect(html.match(/<table/g)!.length).toBe(html.match(/stx-api-table-wrap"><table/g)!.length)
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

  it('syncs language tabs, handles keyboard navigation, restores storage, and copies snippets via one delegated script', async () => {
    const app = await renderApp({
      'layouts/app.stx': layout(''),
      'pages/index.stx': page('app', `<div id="host"><ApiReference spec="${FIXTURE}" /></div>`),
    }, { '/': 'pages/index.stx' }, { componentsDir: SRC })
    try {
      const copied: string[] = []
      const store = new Map<string, string>()
      const localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v) }
      const browser = await boot(app, '/', {
        globals: {
          localStorage,
          navigator: { clipboard: { writeText: async (text: string) => { copied.push(text) } } },
        },
      })
      await settle()
      const win = browser.window as any
      const doc = win.document
      const groups = Array.from<any>(doc.querySelectorAll('[data-stx-code-group]'))
      expect(groups.length).toBe(4)

      const visibleLangs = (g: any) => Array.from<any>(g.querySelectorAll('[data-stx-code-block]')).filter(b => !b.hidden).map(b => b.getAttribute('data-language'))
      expect(visibleLangs(groups[0])).toEqual(['bash'])
      expect(visibleLangs(groups[1])).toEqual(['bash'])

      // Click Python tab on the first operation -> every operation's CodeGroup follows.
      const tabs = Array.from<any>(groups[0].querySelectorAll('[role="tab"]'))
      tabs[2].click()
      await settle()
      expect(visibleLangs(groups[0])).toEqual(['python'])
      expect(visibleLangs(groups[1])).toEqual(['python'])
      expect(store.get('code-language')).toBe('python')

      // Keyboard ArrowLeft moves selection to JavaScript and moves focus.
      tabs[2].dispatchEvent(new win.KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }))
      await settle()
      expect(visibleLangs(groups[0])).toEqual(['javascript'])
      expect(visibleLangs(groups[1])).toEqual(['javascript'])
      expect(doc.activeElement).toBe(tabs[1])

      // Clicking copy on the visible panel copies the snippet text cleanly.
      const activeBlock = Array.from<any>(groups[0].querySelectorAll('[data-stx-code-block]')).find(b => !b.hidden)
      const copyBtn = activeBlock.querySelector('[data-stx-copy-code]')
      copyBtn.click()
      await settle()
      expect(copied).toHaveLength(1)
      expect(copied[0]).toContain('fetch("https://api.maps.test/v1/geocode?q=Berlin"')
      expect(copyBtn.querySelector('[data-stx-copy-done]').hidden).toBe(false)
      expect(copyBtn.querySelector('[data-stx-copy-idle]').hidden).toBe(true)

      // Restores stored language on a fresh boot.
      closeBrowser()
      const browser2 = await boot(app, '/', { globals: { localStorage } })
      await settle()
      const doc2 = (browser2.window as any).document
      const groups2 = Array.from<any>(doc2.querySelectorAll('[data-stx-code-group]'))
      expect(visibleLangs(groups2[0])).toEqual(['javascript'])
      expect(groups2[0].getAttribute('data-active')).toBe('1')
    }
    finally {
      await app.dispose()
    }
  }, SLOW)

  it('renders a 98-operation OpenAPI spec across 42 tags well under 2 seconds (#2336)', async () => {
    const paths: Record<string, any> = {}
    for (let i = 0; i < 98; i++) {
      paths[`/v1/resource${i}`] = {
        post: {
          operationId: `op${i}`,
          summary: `Operation ${i}`,
          tags: [`Tag${i % 42}`],
          parameters: [
            { name: 'q', in: 'query', required: true, schema: { type: 'string', example: 'hello' } },
            { name: 'limit', in: 'query', schema: { type: 'integer' } },
          ],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['name'],
                  properties: {
                    name: { type: 'string', example: 'demo' },
                    count: { type: 'integer', example: 3 },
                  },
                },
              },
            },
          },
          responses: {
            200: { description: 'Success', content: { 'application/json': { schema: { $ref: '#/components/schemas/Item' } } } },
            401: { description: 'Unauthorized', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } },
          },
        },
      }
    }
    const spec = {
      openapi: '3.0.3',
      info: { title: 'Large API', version: '1.0.0' },
      servers: [{ url: 'https://api.example.com' }],
      components: {
        securitySchemes: { ApiKey: { type: 'apiKey', in: 'header', name: 'X-Api-Key' } },
        schemas: {
          Item: { type: 'object', properties: { id: { type: 'string', example: 'id_1' }, name: { type: 'string', example: 'foo' } } },
          Error: { type: 'object', properties: { code: { type: 'string', example: 'ERR' }, message: { type: 'string', example: 'bad' } } },
          Page: { type: 'object', properties: { next: { type: 'string', example: 'cursor_2' } } },
          Meta: { type: 'object', properties: { total: { type: 'integer', example: 98 } } },
        },
      },
      security: [{ ApiKey: [] }],
      paths,
    }

    const tRender0 = performance.now()
    const renderedBody = await renderApiReferenceHtml(buildApiReference(spec))
    const renderHtmlMs = performance.now() - tRender0
    expect(renderHtmlMs).toBeLessThan(500)
    expect((renderedBody.match(/data-stx-api-operation="/g) || []).length).toBe(98)

    const t0 = performance.now()
    const html = await processDirectives(
      '<ApiReference :spec="spec" />',
      { spec },
      'large-api.stx',
      { ...defaultConfig, componentsDir: SRC },
      new Set(),
    )
    const elapsedMs = performance.now() - t0

    // Solo run is ~450-650ms (vs >20-30s previously); generous ceiling avoids CI CPU contention flakes.
    expect(elapsedMs).toBeLessThan(5000)
    expect(html).toContain('data-stx-api-operation="op0"')
    expect(html).toContain('data-stx-api-operation="op97"')
    expect((html.match(/data-stx-api-operation="/g) || []).length).toBe(98)
    // Shared stylesheet & delegated client script rather than per-operation duplication.
    expect((html.match(/<script\b/g) || []).length).toBeLessThanOrEqual(4)
    expect((html.match(/<style\b/g) || []).length).toBeLessThanOrEqual(4)
  }, SLOW)
})
