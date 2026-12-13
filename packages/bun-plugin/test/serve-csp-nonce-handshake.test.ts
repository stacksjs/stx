import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test'
import { rm } from 'node:fs/promises'
import path from 'node:path'
import { freePort } from '../../stx/test-utils/test-port'
import { createTempDir } from '../../stx/src/temp-dir'

/**
 * A framework that writes the page's Content-Security-Policy in `onResponse`
 * (Stacks' page CSP) has to name the nonce stx stamped on the page's scripts.
 * Serve hands it over as `X-CSP-Nonce` and takes the header off again before
 * the response leaves. Without it the policy named no nonce, every inline
 * script was refused, and no component hydrated: a signup form showed its
 * `{{ noticeText() }}` placeholders as text.
 */

setDefaultTimeout(60_000)

const PORT = freePort()
const BASE = `http://localhost:${PORT}`
const SERVE_SRC = path.join(import.meta.dir, '..', 'src', 'serve.ts')

let dir: string
let proc: ReturnType<typeof Bun.spawn> | null = null

beforeAll(async () => {
  dir = createTempDir('stx-csp-nonce-handshake-')

  await Bun.write(path.join(dir, 'stx.config.ts'), `export default { cache: false, csp: { enabled: true, precompile: true, useNonce: true, addMetaTag: false, directives: { 'script-src': ["'self'"] } } }`)
  await Bun.write(path.join(dir, 'views', 'index.stx'), `<!doctype html><html><head></head><body><main><script client>const count = state(1)</script><output id="count">{{ count() }}</output></main></body></html>`)

  // The hook does what @stacksjs/server's withPageCsp does: reads the
  // upstream nonce and writes a policy naming it.
  await Bun.write(path.join(dir, 'driver.ts'), `import { serve } from ${JSON.stringify(SERVE_SRC)}

const handed: Array<string | null> = []

serve({
  patterns: ['views'],
  port: ${PORT},
  open: false,
  imageWarmup: false,
  routes: {
    '/__handed': () => new Response(JSON.stringify(handed), { headers: { 'Content-Type': 'application/json' } }),
  },
  onResponse(req, res) {
    if (new URL(req.url).pathname !== '/')
      return
    const nonce = res.headers.get('X-CSP-Nonce')
    handed.push(nonce)
    res.headers.set('Content-Security-Policy', nonce ? "script-src 'self' 'nonce-" + nonce + "'" : "script-src 'self'")
  },
})
`)

  proc = Bun.spawn(['bun', 'driver.ts'], { cwd: dir, stdout: 'pipe', stderr: 'pipe' })

  const deadline = Date.now() + 30_000
  while (true) {
    try {
      await fetch(`${BASE}/__handed`)
      break
    }
    catch {
      if (Date.now() > deadline)
        throw new Error('serve did not start')
      await Bun.sleep(100)
    }
  }
})

afterAll(async () => {
  proc?.kill()
  if (proc)
    await proc.exited
  await rm(dir, { recursive: true, force: true })
})

describe('the CSP nonce handed to onResponse', () => {
  it('is the nonce on every script of the page, and does not reach the browser', async () => {
    const response = await fetch(`${BASE}/`)
    const html = await response.text()
    const policy = response.headers.get('Content-Security-Policy') ?? ''
    const named = /'nonce-([^']+)'/.exec(policy)?.[1]

    expect(named).toBeTruthy()
    expect(response.headers.has('X-CSP-Nonce')).toBe(false)

    const inline = [...html.matchAll(/<script\b(?![^>]*\bsrc=)[^>]*>/gi)].map(match => match[0])
    expect(inline.length).toBeGreaterThan(0)
    for (const tag of inline)
      expect(tag).toContain(`nonce="${named}"`)

    const handed = await (await fetch(`${BASE}/__handed`)).json() as Array<string | null>
    expect(handed.at(-1)).toBe(named!)
  })

  it('is a fresh nonce for each response', async () => {
    const first = (await fetch(`${BASE}/`)).headers.get('Content-Security-Policy')
    const second = (await fetch(`${BASE}/`)).headers.get('Content-Security-Policy')
    expect(first).not.toBe(second)
  })
})
