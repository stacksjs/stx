import { expect, test } from 'bun:test'
import { WebView } from 'bun'
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { freePort } from '../../stx/test-utils/test-port'

test('serve carries the compiled table in real fragments and retains nonce authorization through navigation', async () => {
  const root = mkdtempSync(join(tmpdir(), 'stx-serve-csp-'))
  const port = freePort()
  const base = `http://127.0.0.1:${port}`
  let child: ReturnType<typeof Bun.spawn> | undefined
  let view: WebView | undefined
  let logs: Promise<string[]> | undefined
  try {
    mkdirSync(join(root, 'views'))
    writeFileSync(join(root, 'stx.config.ts'), `export default {cache:false,csp:{enabled:true,precompile:true,useNonce:true,addMetaTag:true,directives:{'script-src':["'self'"]}},router:{progress:false,prefetch:false,viewTransitions:false}}`)
    for (const name of ['index', 'two']) writeFileSync(join(root, 'views', name + '.stx'), `<!doctype html><html><head></head><body><main data-stx-content><script client>const count=state(1);window.serveProbe={name:'${name}',count};window.serveErrors=window.serveErrors||[];window.addEventListener('error',e=>window.serveErrors.push(e.message))</script><span id="served-count" x-text="count"></span><button id="served-add" @click="count += 2">More</button><StxLink to="/two">Two</StxLink><StxLink to="/">One</StxLink></main></body></html>`)
    writeFileSync(join(root, 'driver.ts'), `import {serve} from ${JSON.stringify(resolve(import.meta.dir, '../src/serve.ts'))};await serve({patterns:['views'],port:${port},open:false,imageWarmup:false})`)
    child = Bun.spawn([process.execPath, 'driver.ts'], { cwd: root, stdout: 'pipe', stderr: 'pipe' })
    logs = Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()])
    let started = false
    for (let i = 0; i < 400; i++) {
      try { const response = await fetch(base); if (response.ok) { started = true; break } }
      catch { /* Starting. */ }
      await Bun.sleep(25)
    }
    expect(started).toBe(true)
    const fragment = await fetch(base + '/two', { headers: { 'X-STX-Router': 'true' } })
    const html = await fragment.text()
    expect(fragment.headers.get('X-STX-Fragment')).toBe('true')
    expect(html).toContain('data-stx-csp ')
    expect(html).not.toContain('<script data-stx-page>if(window.stx)window.stx._latestSetup=null;</script>')
    view = new WebView({ headless: true, backend: process.platform === 'darwin' ? { type: 'webkit' } : { type: 'chrome', url: false } } as any)
    await view.navigate(base)
    const until = async (expression: string) => {
      for (let i = 0; i < 200; i++) {
        if (await view!.evaluate(`Boolean(${expression})`)) return true
        await Bun.sleep(25)
      }
      return false
    }
    expect(await until('window.serveProbe && document.querySelector("#served-count")?.textContent === "1"')).toBe(true)
    await view.evaluate(`document.querySelector('a[href="/two"]').click()`)
    expect(await until('window.serveProbe.name === "two"')).toBe(true)
    await view.evaluate(`document.querySelector('#served-add').click()`)
    expect(await until('document.querySelector("#served-count").textContent === "3"')).toBe(true)
    await view.evaluate(`document.querySelector('a[href="/"]').click()`)
    expect(await until('window.serveProbe.name === "index"')).toBe(true)
    expect(JSON.parse(await view.evaluate('JSON.stringify(window.serveErrors)') as string)).toEqual([])
  }
  finally {
    view?.close()
    child?.kill()
    if (child) await child.exited
    await logs
    rmSync(root, { recursive: true, force: true })
  }
}, 45_000)

test('hydrates ordinary served reactive pages and SPA navigations under an external per-response nonce CSP without unsafe-eval (#2237)', async () => {
  const root = mkdtempSync(join(tmpdir(), 'stx-serve-nonce-default-'))
  const port = freePort()
  const base = `http://127.0.0.1:${port}`
  let child: ReturnType<typeof Bun.spawn> | undefined
  let view: WebView | undefined
  let unrestrictedView: WebView | undefined

  try {
    mkdirSync(join(root, 'views'))
    // Ordinary stx.config.ts with NO csp compiler configuration.
    writeFileSync(join(root, 'stx.config.ts'), `export default { cache: false, router: { progress: false, prefetch: false, viewTransitions: false } }`)

    writeFileSync(join(root, 'views/index.stx'), `<script client>
const count = state(0)
const items = state([
  { id: 'alpha', label: 'Alpha' },
  { id: 'beta', label: 'Beta' },
])
function increment() {
  count.update(value => value + 1)
}
window.__cspViolations = window.__cspViolations || []
window.__pageErrors = window.__pageErrors || []
if (!window.__cspListenersAttached) {
  window.__cspListenersAttached = true
  window.addEventListener('securitypolicyviolation', event => {
    window.__cspViolations.push({ directive: event.violatedDirective, blockedURI: event.blockedURI })
  })
  window.addEventListener('error', event => window.__pageErrors.push(String(event.message)))
  window.addEventListener('unhandledrejection', event => window.__pageErrors.push('rejection:' + String(event.reason)))
}
</script>
<template>
  <main data-stx-content>
    <button id="update-btn" type="button" @click="increment">Update</button>
    <output id="count-out" :title="'count:' + count()" :class="{ active: count() > 0 }">{{ count() }}</output>
    <ul id="item-list">
      <li :for="item in items" :key="item.id" class="loop-item" :data-item-id="item.id">{{ item.label }}</li>
    </ul>
    <a id="to-dest" href="/destination" data-stx-link>Destination</a>
  </main>
</template>`)

    writeFileSync(join(root, 'views/destination.stx'), `<script client>
const step = state(10)
const note = state('ready')
function advance() {
  step.update(value => value + 5)
}
</script>
<template>
  <main data-stx-content>
    <output id="dest-step" :data-note="note()">{{ step() }}</output>
    <input id="dest-note" x-model="note">
    <button id="dest-advance" type="button" @click="advance">Advance</button>
    <a id="back-home" href="/" data-stx-link>Home</a>
  </main>
</template>`)

    writeFileSync(join(root, 'driver.ts'), `import { randomBytes } from 'node:crypto'
import { serve } from ${JSON.stringify(resolve(import.meta.dir, '../src/serve.ts'))}

const issuedNonces: string[] = []

await serve({
  patterns: ['views'],
  port: ${port},
  open: false,
  imageWarmup: false,
  routes: {
    '/__nonces': () => Response.json(issuedNonces),
  },
  async onResponse(req, res) {
    const url = new URL(req.url)
    if (url.pathname === '/__nonces' || url.searchParams.get('unrestricted') === '1')
      return undefined
    const contentType = res.headers.get('content-type') || ''
    if (!contentType.includes('text/html') || res.headers.has('content-encoding'))
      return undefined

    const nonce = randomBytes(16).toString('base64')
    issuedNonces.push(nonce)
    const stamped = new HTMLRewriter()
      .on('script', {
        element(el) {
          el.setAttribute('nonce', nonce)
        },
      })
      .transform(await res.text())

    const headers = new Headers(res.headers)
    headers.delete('content-length')
    headers.set('Content-Security-Policy', \`script-src 'self' 'nonce-\${nonce}'\`)
    return new Response(stamped, { status: res.status, headers })
  },
})
`)
    child = Bun.spawn([process.execPath, 'driver.ts'], { cwd: root, stdout: 'ignore', stderr: 'ignore' })

    let started = false
    for (let i = 0; i < 400; i++) {
      try {
        const response = await fetch(`${base}/__nonces`)
        if (response.ok) {
          started = true
          break
        }
      }
      catch { /* Starting. */ }
      await Bun.sleep(25)
    }
    expect(started).toBe(true)

    view = new WebView({ headless: true, width: 900, height: 700, backend: { type: 'chrome', url: false } })
    const until = async (target: WebView, expression: string) => {
      for (let i = 0; i < 120; i++) {
        if (await target.evaluate(`Boolean(${expression})`)) return true
        await Bun.sleep(25)
      }
      return false
    }

    await view.navigate(base)
    const hydrated = await until(view, 'document.getElementById("count-out")?.textContent?.trim() === "0"')
    if (!hydrated) {
      const failureState = JSON.parse(await view.evaluate('JSON.stringify({ out: document.getElementById("count-out")?.textContent, violations: window.__cspViolations, errors: window.__pageErrors })') as string)
      expect({ hydrated, ...failureState }).toEqual({ hydrated: true, out: '0', violations: [], errors: [] })
    }
    await view.evaluate('window.__sameDocMarker = true')

    const initial = JSON.parse(await view.evaluate(`JSON.stringify({
      text: document.getElementById('count-out')?.textContent?.trim(),
      title: document.getElementById('count-out')?.getAttribute('title'),
      active: document.getElementById('count-out')?.classList.contains('active'),
      items: Array.from(document.querySelectorAll('.loop-item')).map(el => el.getAttribute('data-item-id') + ':' + el.textContent.trim()),
    })`) as string)
    expect(initial).toEqual({
      text: '0',
      title: 'count:0',
      active: false,
      items: ['alpha:Alpha', 'beta:Beta'],
    })

    await view.click('#update-btn')
    expect(await until(view, 'document.getElementById("count-out")?.textContent?.trim() === "1"')).toBe(true)
    const updated = JSON.parse(await view.evaluate(`JSON.stringify({
      title: document.getElementById('count-out')?.getAttribute('title'),
      active: document.getElementById('count-out')?.classList.contains('active'),
    })`) as string)
    expect(updated).toEqual({ title: 'count:1', active: true })

    // SPA navigation to /destination carrying a distinct fresh response nonce.
    await view.click('#to-dest')
    expect(await until(view, 'location.pathname === "/destination" && document.getElementById("dest-step")?.textContent?.trim() === "10"')).toBe(true)
    const issuedNonces = await (await fetch(`${base}/__nonces`)).json() as string[]
    expect(issuedNonces.length).toBeGreaterThanOrEqual(2)
    expect(issuedNonces[0]).not.toBe(issuedNonces[1])
    expect(await view.evaluate('Boolean(window.__sameDocMarker)')).toBe(true)

    await view.click('#dest-advance')
    expect(await until(view, 'document.getElementById("dest-step")?.textContent?.trim() === "15"')).toBe(true)
    await view.evaluate(`(() => { const input = document.getElementById('dest-note'); input.value = 'updated'; input.dispatchEvent(new Event('input', { bubbles: true })) })()`)
    expect(await until(view, 'document.getElementById("dest-step")?.getAttribute("data-note") === "updated"')).toBe(true)

    // SPA navigation back to /.
    await view.click('#back-home')
    expect(await until(view, 'location.pathname === "/" && document.getElementById("count-out")?.textContent?.trim() === "0"')).toBe(true)
    await view.click('#update-btn')
    expect(await until(view, 'document.getElementById("count-out")?.textContent?.trim() === "1"')).toBe(true)

    const diagnostics = JSON.parse(await view.evaluate('JSON.stringify({ violations: window.__cspViolations, errors: window.__pageErrors })') as string)
    expect(diagnostics).toEqual({ violations: [], errors: [] })

    // When eval is allowed (unrestricted response without CSP header), runtime-injected uncompiled markup still falls back to new Function.
    unrestrictedView = new WebView({ headless: true, width: 800, height: 600, backend: { type: 'chrome', url: false } })
    await unrestrictedView.navigate(`${base}/?unrestricted=1`)
    expect(await until(unrestrictedView, 'document.getElementById("count-out")?.textContent?.trim() === "0"')).toBe(true)
    await unrestrictedView.evaluate(`(() => {
      const el = document.createElement('div')
      el.id = 'runtime-injected'
      el.setAttribute('x-text', '21 * 2')
      document.body.appendChild(el)
      window.stx.hydrate(el)
    })()`)
    expect(await until(unrestrictedView, 'document.getElementById("runtime-injected")?.textContent === "42"')).toBe(true)
  }
  finally {
    unrestrictedView?.close()
    view?.close()
    child?.kill(9)
    if (child) await child.exited
    rmSync(root, { recursive: true, force: true })
  }
}, 45_000)
