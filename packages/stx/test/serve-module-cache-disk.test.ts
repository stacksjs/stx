import path from 'node:path'
import { rmSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'bun:test'
import { createTempDir } from '../src/temp-dir'

it('sweeps module bundles nothing reads while sparing fresh and recently read ones', async () => {
  const root = createTempDir('stx-module-cache-disk-')
  try {
    const caching = fileURLToPath(new URL('../src/caching.ts', import.meta.url))
    const state = fileURLToPath(new URL('../src/state-dir.ts', import.meta.url))
    const script = `
      import { registerServeModuleBundle, getServeModuleBundle, sweepServeModuleBundleDisk } from ${JSON.stringify(caching)}
      import { stateDir } from ${JSON.stringify(state)}
      import { existsSync, rmSync, unlinkSync, utimesSync } from 'node:fs'

      const hash = url => url.slice('/_stx/modules.'.length, -'.js'.length)
      const file = url => stateDir(process.cwd(), 'module-bundles', [hash(url), '.js'].join(''))
      const HOUR = 60 * 60 * 1000
      const DAY = 24 * HOUR
      const age = (url, ms) => { const when = new Date(Date.now() - ms); utimesSync(file(url), when, when) }
      // Each sweep is thrown two hours past the last, clearing the per-process
      // throttle without moving 'now' far enough to age a fresh bundle out.
      let tick = 0
      const sweep = () => sweepServeModuleBundleDisk(Date.now() + ++tick * 2 * HOUR)

      // Age alone does not evict: a bundle still being read stays.
      const cold = registerServeModuleBundle('export const cold = 1')
      const warm = registerServeModuleBundle('export const warm = 1')
      age(cold, 40 * DAY)
      age(warm, 40 * DAY)
      const warmReadBack = getServeModuleBundle(hash(warm)) === 'export const warm = 1'
      sweep()
      const coldSwept = !existsSync(file(cold))
      const warmKept = existsSync(file(warm))

      // Nothing under the minimum age is swept, whatever its neighbours cost.
      // The sweep in between is what lets this be tested at all: registering a
      // bundle marks it live, so its file is refreshed until a sweep has run
      // and cleared the read set. Only then does an aged mtime stick.
      const fresh = registerServeModuleBundle('export const fresh = 1')
      const stale = registerServeModuleBundle('export const stale = 1')
      sweep()
      age(stale, 40 * DAY)
      sweep()
      const freshKept = existsSync(file(fresh))
      const staleSwept = !existsSync(file(stale))

      // A hash the sweep took while memory still held it is written again, so
      // another process behind the balancer does not answer 404 for it.
      const code = 'export const memory = 1'
      const memory = registerServeModuleBundle(code)
      unlinkSync(file(memory))
      registerServeModuleBundle(code)
      const rewrittenAfterSweep = existsSync(file(memory))

      // A missing or unwritable state directory leaves the store alone rather
      // than failing the render that triggered the sweep.
      rmSync(stateDir(process.cwd(), 'module-bundles'), { recursive: true, force: true })
      let threw = false
      try { sweep() }
      catch { threw = true }
      const missingDirSurvives = !threw

      console.log(JSON.stringify({ warmReadBack, coldSwept, warmKept, freshKept, staleSwept, rewrittenAfterSweep, missingDirSurvives }))
    `
    const child = Bun.spawn([process.execPath, '-e', script], { cwd: root, env: { ...process.env, STX_DIR: path.join(root, 'state') }, stdout: 'pipe', stderr: 'pipe' })
    const [output, error] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()])
    expect(await child.exited, error).toBe(0)
    expect(JSON.parse(output)).toEqual({
      warmReadBack: true,
      coldSwept: true,
      warmKept: true,
      freshKept: true,
      staleSwept: true,
      rewrittenAfterSweep: true,
      missingDirSurvives: true,
    })
  }
  finally {
    rmSync(root, { recursive: true, force: true })
  }
})
