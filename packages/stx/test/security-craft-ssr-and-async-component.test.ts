import { describe, expect, it } from 'bun:test'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { compileTemplate, prerenderForCraft, renderSSR } from '../src/craft-ssr'

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address()
      const port = typeof addr === 'object' && addr ? addr.port : 0
      server.close(() => resolve(port))
    })
    server.on('error', reject)
  })
}

describe('Craft SSR expression & hydration hardening', () => {
  it('never re-evaluates {{ }} output containing {!! !!} as a raw expression', async () => {
    let executed = false
    const tpl = compileTemplate('<div><p>Hello {{ name }}</p></div>')
    const payload = '{!! globalThis.__stx_craft_probe = true !!}'
    ;(globalThis as any).__stx_craft_probe = false

    const { html } = await renderSSR(tpl, { name: payload })
    executed = Boolean((globalThis as any).__stx_craft_probe)
    delete (globalThis as any).__stx_craft_probe

    expect(executed).toBe(false)
    expect(html).toBe(`<div><p>Hello ${payload}</p></div>`)
  })

  it('never re-evaluates {{ }} output in attributes or prerenderForCraft', () => {
    const tpl = compileTemplate('<div title="{{ label }}">ok</div>')
    const payload = '{!! 1 + 1 !!}'
    const { staticHTML } = prerenderForCraft('<p>Hi {{ name }}</p>', { name: payload })
    expect(staticHTML).toContain(payload)
    expect(staticHTML).not.toContain('Hi 2')

    const attrHtml = renderSSR(tpl, { label: payload })
    return attrHtml.then(({ html }) => {
      expect(html).toContain(`title="${payload}"`)
      expect(html).not.toContain('title="2"')
    })
  })

  it('blocks dangerous host globals and unsafe context keys in Craft SSR expressions', async () => {
    const tpl = compileTemplate('<p>{!! Bun.version !!}|{{ process.pid }}|{{ 2 + 3 }}</p>')
    const craftedContext: Record<string, unknown> = {
      '{x=(globalThis.__stx_craft_key_probe=true)}': {},
      ok: 'yes',
    }
    ;(globalThis as any).__stx_craft_key_probe = false

    const { html } = await renderSSR(tpl, craftedContext)
    const keyExecuted = Boolean((globalThis as any).__stx_craft_key_probe)
    delete (globalThis as any).__stx_craft_key_probe

    expect(keyExecuted).toBe(false)
    expect(html).toBe('<p>||5</p>')
  })

  it('escapes </script> and line separators in hydration JSON', async () => {
    const tpl = compileTemplate('<p>{{ msg }}</p>')
    const { html } = await renderSSR(
      tpl,
      { msg: '</script><script>alert(1)</script>\u2028\u2029' },
      { hydrate: true },
    )

    expect(html).toContain('<script data-craft-hydration>')
    expect(html).not.toContain('</script><script>alert(1)</script>')
    expect(html).toContain('\\u003c/script\\u003e')
    expect(html).toContain('\\u2028')
    expect(html).toContain('\\u2029')
  })
})

describe('async component route hardening', () => {
  it('rejects markup in /_stx/component/{name} and omits wildcard CORS', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stx-async-sec-'))
    const viewsDir = path.join(tmpDir, 'views')
    fs.mkdirSync(viewsDir, { recursive: true })
    fs.writeFileSync(path.join(viewsDir, 'index.stx'), '<p>ok</p>')

    const port = await freePort()
    const serveEntry = path.resolve(import.meta.dir, '../../bun-plugin/src/serve.ts')
    const proc = Bun.spawn([
      process.execPath,
      '-e',
      `import { serve } from ${JSON.stringify(serveEntry)}; serve({ patterns: ['views'], port: ${port}, quiet: true })`,
    ], {
      cwd: tmpDir,
      stdout: 'pipe',
      stderr: 'pipe',
    })

    try {
      const base = `http://127.0.0.1:${port}`
      let ready = false
      for (let i = 0; i < 60; i++) {
        try {
          const r = await fetch(`${base}/`)
          if (r.ok) { ready = true; break }
        }
        catch {}
        await Bun.sleep(100)
      }
      expect(ready).toBe(true)

      const payload = encodeURIComponent('div><script server>const o = "PWNED"</script>{{ o }}<div')
      const bad = await fetch(`${base}/_stx/component/${payload}`)
      expect(bad.status).toBe(400)
      expect(await bad.text()).not.toContain('PWNED')
      expect(bad.headers.get('access-control-allow-origin')).toBeNull()

      const ok = await fetch(`${base}/_stx/component/div`)
      expect(ok.status).toBe(200)
      expect(ok.headers.get('access-control-allow-origin')).toBeNull()
    }
    finally {
      proc.kill()
      await proc.exited.catch(() => {})
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  }, 15_000)
})
