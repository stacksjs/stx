import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'
import { serve } from '../../src/serve'
import { createTempDir } from '../../src/temp-dir'

const tmpDir = createTempDir('serve-cache-option')
const pagesDir = path.join(tmpDir, 'pages')
const partialsDir = path.join(tmpDir, 'partials')
const servers: Array<Awaited<ReturnType<typeof serve>>> = []

async function startServer(stxOptions: Record<string, unknown> = {}) {
  const server = await serve({
    port: 0,
    root: pagesDir,
    configDir: tmpDir,
    watch: false,
    stxOptions: {
      partialsDir,
      ...stxOptions,
    },
  })
  servers.push(server)
  const base = server.url.replace(/\/$/, '')
  return async (route: string) => {
    const res = await fetch(`${base}/${route}`)
    expect(res.status).toBe(200)
    return await res.text()
  }
}

beforeAll(async () => {
  await fs.promises.mkdir(pagesDir, { recursive: true })
  await fs.promises.mkdir(partialsDir, { recursive: true })

  await fs.promises.writeFile(
    path.join(pagesDir, 'counter.stx'),
    `<script server>
globalThis.__serveCacheTestCount = (globalThis.__serveCacheTestCount || 0) + 1
const n = globalThis.__serveCacheTestCount
</script>
<main>count:{{ n }}</main>`,
  )

  await fs.promises.writeFile(path.join(partialsDir, 'banner.stx'), 'banner:v1')
  await fs.promises.writeFile(
    path.join(pagesDir, 'with-partial.stx'),
    `<main>@include('banner')</main>`,
  )
})

afterAll(async () => {
  for (const server of servers) {
    server.stop()
  }
  delete (globalThis as any).__serveCacheTestCount
  await fs.promises.rm(tmpDir, { recursive: true, force: true })
})

describe('serve() cache option (#2106)', () => {
  it('re-renders every request when cache is false', async () => {
    ;(globalThis as any).__serveCacheTestCount = 0
    const get = await startServer({ cache: false })

    const first = await get('counter')
    const second = await get('counter')

    expect(first).toContain('count:1')
    expect(second).toContain('count:2')
  })

  it('picks up updated partials without touching the page file when cache is false', async () => {
    await fs.promises.writeFile(path.join(partialsDir, 'banner.stx'), 'banner:v1')
    const get = await startServer({ cache: false })

    expect(await get('with-partial')).toContain('banner:v1')

    await fs.promises.writeFile(path.join(partialsDir, 'banner.stx'), 'banner:v2')
    expect(await get('with-partial')).toContain('banner:v2')
  })

  it('keeps caching unchanged pages by default when cache is not false', async () => {
    ;(globalThis as any).__serveCacheTestCount = 0
    const get = await startServer({})

    const first = await get('counter')
    const second = await get('counter')

    expect(first).toContain('count:1')
    expect(second).toContain('count:1')
  })
})
