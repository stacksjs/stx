import { expect, test } from 'bun:test'
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import process from 'node:process'
import { createTempDir } from '../../stx/src/temp-dir'

test('serve reports the actual port of a kernel-assigned listener', async () => {
  const root = createTempDir('stx-listener-')
  const driver = join(root, 'driver.ts')
  const serveSource = join(import.meta.dir, '../src/serve.ts')
  const { promise, resolve } = Promise.withResolvers<number>()
  let child: ReturnType<typeof Bun.spawn> | undefined
  try {
    await Bun.write(join(root, 'index.stx'), '<h1>Bound on the reported port</h1>')
    await Bun.write(driver, `
import { serve } from ${JSON.stringify(serveSource)}
await serve({
  patterns: ['index.stx'],
  hostname: '127.0.0.1',
  port: 0,
  quiet: true,
  onListening: server => process.send({ port: server.port }),
})
`)
    child = Bun.spawn([process.execPath, '--no-env-file', driver], {
      cwd: root,
      stdout: 'ignore',
      stderr: 'inherit',
      ipc(message) {
        if (message && typeof message === 'object' && 'port' in message && typeof message.port === 'number')
          resolve(message.port)
      },
    })
    const signal = AbortSignal.timeout(10_000)
    const port = await Promise.race([
      promise,
      child.exited.then(code => { throw new Error(`STX exited before reporting its port (code ${code})`) }),
      new Promise<never>((_, reject) => {
        signal.addEventListener('abort', () => reject(new Error('STX did not report its bound port')), { once: true })
      }),
    ])
    expect(port).toBeGreaterThan(0)
    const response = await fetch(`http://127.0.0.1:${port}/`, { signal })
    expect(response.ok).toBe(true)
    expect(await response.text()).toContain('Bound on the reported port')
  }
  finally {
    child?.kill()
    await child?.exited
    await rm(root, { recursive: true, force: true })
  }
}, 15_000)
