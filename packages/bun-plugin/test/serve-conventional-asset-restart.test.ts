/**
 * A restarted server serves the current resources/assets file on the first
 * request (#2282). The state directory keeps the last session's copy, and the
 * build-artifact lookup answered from it before the conventional asset branch
 * refreshed the copy, so an edited stylesheet came back stale with HTTP 200.
 */
import { expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { freePort } from '../../stx/test-utils/test-port'

async function serveOnce(root: string, port: number, request: (base: string) => Promise<void>): Promise<void> {
  const child = Bun.spawn([process.execPath, 'driver.ts'], { cwd: root, stdout: 'ignore', stderr: 'ignore', env: { ...process.env, STX_TEST_PORT: String(port) } })
  const base = `http://127.0.0.1:${port}`
  try {
    let started = false
    for (let i = 0; i < 400 && !started; i++) {
      try { started = (await fetch(base)).ok }
      catch { await Bun.sleep(25) }
    }
    expect(started).toBe(true)
    await request(base)
  }
  finally {
    child.kill()
    await child.exited
  }
}

test('the first request after a restart returns the edited stylesheet and script', async () => {
  const root = mkdtempSync(join(tmpdir(), 'stx-serve-asset-restart-'))
  try {
    mkdirSync(join(root, 'views'))
    mkdirSync(join(root, 'resources', 'assets', 'styles'), { recursive: true })
    mkdirSync(join(root, 'resources', 'assets', 'scripts'), { recursive: true })
    writeFileSync(join(root, 'stx.config.ts'), 'export default { cache: false }')
    writeFileSync(join(root, 'views', 'index.stx'), '<!doctype html><html><head></head><body><p>Home</p></body></html>')
    writeFileSync(join(root, 'resources', 'assets', 'styles', 'example.css'), '.a { color: red; }\n')
    writeFileSync(join(root, 'resources', 'assets', 'scripts', 'example.js'), 'window.version = 1\n')
    writeFileSync(join(root, 'driver.ts'), `import {serve} from ${JSON.stringify(resolve(import.meta.dir, '../src/serve.ts'))};await serve({patterns:['views'],port:Number(process.env.STX_TEST_PORT),open:false,imageWarmup:false})`)

    await serveOnce(root, freePort(), async (base) => {
      expect(await (await fetch(`${base}/assets/styles/example.css`)).text()).toContain('red')
      expect(await (await fetch(`${base}/assets/scripts/example.js`)).text()).toContain('version = 1')
    })

    writeFileSync(join(root, 'resources', 'assets', 'styles', 'example.css'), '.a { color: blue; }\n')
    writeFileSync(join(root, 'resources', 'assets', 'scripts', 'example.js'), 'window.version = 2\n')

    await serveOnce(root, freePort(), async (base) => {
      const css = await fetch(`${base}/assets/styles/example.css`)
      expect(css.status).toBe(200)
      expect(await css.text()).toContain('blue')
      // In development nothing is kept, or an edit needs a hard reload.
      expect(css.headers.get('cache-control')).toBe('no-store')
      expect(await (await fetch(`${base}/assets/scripts/example.js`)).text()).toContain('version = 2')
    })
  }
  finally {
    rmSync(root, { recursive: true, force: true })
  }
}, 60_000)
