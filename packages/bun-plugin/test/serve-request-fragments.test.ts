import { expect, it } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { deferredFragmentHeader } from '../../stx/src/fragment-protocol'

it('runs the owning route and its session checks before serving a named region', async () => {
  const root = await mkdtemp(join(tmpdir(), 'stx-request-fragments-'))
  const socket = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response() })
  const port = socket.port
  socket.stop(true)
  const base = `http://127.0.0.1:${port}`
  let child: Bun.Subprocess<'ignore', 'pipe', 'pipe'> | undefined
  try {
    await Bun.write(join(root, 'stx.config.ts'), 'export default { serveDeferredFragments: true }')
    await Bun.write(join(root, 'views/index.stx'), `<script server>
      const sessionLabel = __stxServeContext.sessionLabel
    </script>
    <!doctype html><html><head><title>Workspace</title></head><body><main>
      <section data-stx-defer-fragment="channels"><p id="private">Channel for {{ sessionLabel }}</p></section>
      <section data-stx-defer-fragment><p>Static-only region</p></section>
      <section data-stx-defer-fragment="duplicate">One</section>
      <section data-stx-defer-fragment="duplicate">Two</section>
    </main></body></html>`)
    await Bun.write(join(root, 'driver.ts'), `
import { serve } from ${JSON.stringify(join(import.meta.dir, '../src/serve.ts'))}
import * as stx from ${JSON.stringify(join(import.meta.dir, '../../stx/src/index.ts'))}
serve({ patterns: ['views'], port: ${port}, stxModule: stx, quiet: true, imageWarmup: false, watch: false,
  onRequest(request) {
    const cookie = request.headers.get('cookie')
    if (cookie !== 'session=first' && cookie !== 'session=second')
      return new Response('Sign in', { status: 401 })
    return { sessionLabel: cookie.slice('session='.length) }
  },
})
`)
    child = Bun.spawn([process.execPath, 'driver.ts'], { cwd: root, stdout: 'pipe', stderr: 'pipe' })
    const pageUrl = `${base}/?view=channels&sort=name`
    const first = { cookie: 'session=first' }
    let page: Response | undefined
    const deadline = Date.now() + 15_000
    while (Date.now() < deadline) {
      if (child.exitCode !== null) throw new Error(await new Response(child.stderr).text())
      page = await fetch(pageUrl, { headers: first }).catch(() => undefined)
      if (page) break
      await Bun.sleep(25)
    }
    expect(page?.status).toBe(200)
    expect(page?.headers.get('vary')).toContain(deferredFragmentHeader)
    const html = await page!.text()
    expect(html).toContain('data-stx-fragment="request:channels"')
    expect(html).toContain('data-stx-fragment-source="/?view=channels&amp;sort=name"')
    expect(html).not.toContain('id="private"')
    expect(html).toContain('Static-only region')
    expect(html).toContain('>Two</section>')

    const navigation = await fetch(pageUrl, { headers: { ...first, 'X-STX-Router': 'true' } })
    expect(navigation.headers.get('X-STX-Fragment')).toBe('true')
    expect(navigation.headers.get('vary')).toContain(deferredFragmentHeader)
    expect(await navigation.text()).toContain('data-stx-fragment="request:channels"')

    const fragment = { [deferredFragmentHeader]: 'channels' }
    const owned = await fetch(pageUrl, { headers: { ...first, ...fragment } })
    expect(owned.headers.get('cache-control')).toBe('private, no-store')
    expect((await owned.json()).html).toContain('Channel for first')
    const other = await fetch(pageUrl, { headers: { cookie: 'session=second', ...fragment } })
    expect((await other.json()).html).toContain('Channel for second')
    expect((await fetch(pageUrl, { headers: fragment })).status).toBe(401)
    const ambiguous = await fetch(pageUrl, { headers: { ...first, [deferredFragmentHeader]: 'duplicate' } })
    expect(ambiguous.status).toBe(404)
    expect(ambiguous.headers.get('cache-control')).toBe('private, no-store')
  }
  finally {
    child?.kill()
    await child?.exited
    await rm(root, { recursive: true, force: true })
  }
}, 20_000)
