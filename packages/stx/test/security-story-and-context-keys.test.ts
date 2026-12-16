import { describe, expect, it } from 'bun:test'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { processComputedDirectives } from '../src/computed'
import { processJsDirectives } from '../src/js-ts'
import { processLoops } from '../src/loops'
import { processServerBindings } from '../src/server-bindings'
import { createContext } from '../src/story/context'
import { renderStoryVariant } from '../src/story/renderer'
import { createStoryServer } from '../src/story/server'
import { scanStoryFiles } from '../src/story/collect/scanner'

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

describe('context key parameter-injection hardening', () => {
  it('ignores non-identifier destructuring keys in processServerBindings', () => {
    ;(globalThis as any).__stx_sb_probe = false
    const crafted: Record<string, unknown> = {
      '{x=(globalThis.__stx_sb_probe=true)}': {},
      variant: 'primary',
    }
    const html = processServerBindings('<div :class="variant">Badge</div>', crafted)
    const executed = Boolean((globalThis as any).__stx_sb_probe)
    delete (globalThis as any).__stx_sb_probe

    expect(executed).toBe(false)
    expect(html).toBe('<div class="primary">Badge</div>')
  })

  it('ignores non-identifier destructuring keys in @for, @while, @computed, and @js', async () => {
    ;(globalThis as any).__stx_ctx_probe = false
    const crafted: Record<string, any> = {
      '{x=(globalThis.__stx_ctx_probe=true)}': {},
      items: ['a', 'b'],
      n: 2,
      count: 0,
    }

    const forOut = processLoops('@for(let i = 0; i < n; i++){{ i }}@endfor', crafted, 'test.stx')
    expect(forOut).toBe('01')

    const nestedForOut = processLoops('@for(const item of items)@if(true){{ item }}@endif@endfor', crafted, 'test.stx')
    expect(nestedForOut).toBe('ab')

    const whileOut = processLoops('@while(count < 1){{ count++ }}@endwhile', { ...crafted }, 'test.stx')
    expect(whileOut).toBe('0')

    const computedOut = processComputedDirectives('@computed(doubled, n * 2)', crafted, 'test.stx')
    expect(computedOut).toContain('doubled = 4')

    await processJsDirectives('@js\nconst greeting = "hi"\n@endjs', crafted, 'test.stx')
    expect(crafted.greeting).toBe('hi')

    const executed = Boolean((globalThis as any).__stx_ctx_probe)
    delete (globalThis as any).__stx_ctx_probe
    expect(executed).toBe(false)
  })

  it('rejects crafted prop keys and cross-site requests in stx story server', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stx-story-sec-'))
    const compDir = path.join(tmpDir, 'components')
    fs.mkdirSync(compDir, { recursive: true })
    fs.writeFileSync(path.join(compDir, 'Badge.story.stx'), '<div :class="variant">Badge</div>')

    const ctx = await createContext({ root: tmpDir })
    ctx.storyFiles = await scanStoryFiles(ctx)
    expect(ctx.storyFiles.length).toBeGreaterThan(0)
    const storyFile = ctx.storyFiles[0]!

    // Direct renderer call with crafted destructuring key must not execute code
    ;(globalThis as any).__stx_story_probe = false
    const direct = await renderStoryVariant(ctx, storyFile, 'default', {
      '{x=(globalThis.__stx_story_probe=true)}': {},
      variant: 'ok',
    })
    const directRan = Boolean((globalThis as any).__stx_story_probe)
    delete (globalThis as any).__stx_story_probe
    expect(directRan).toBe(false)
    expect(direct.html).toContain('class="ok"')

    // HTTP endpoint: rejects cross-site headers and drops crafted props keys
    const port = await freePort()
    const server = await createStoryServer(ctx, { port, host: '127.0.0.1', open: false })
    try {
      const base = `http://127.0.0.1:${port}`
      const props = encodeURIComponent(JSON.stringify({
        '{x=(globalThis.__stx_story_http_probe=true)}': {},
        variant: 'safe',
      }))
      ;(globalThis as any).__stx_story_http_probe = false

      const crossSite = await fetch(`${base}/api/render/${storyFile.id}/default?props=${props}`, {
        headers: {
          'Origin': 'null',
          'Sec-Fetch-Site': 'cross-site',
        },
      })
      expect(crossSite.status).toBe(403)
      expect(Boolean((globalThis as any).__stx_story_http_probe)).toBe(false)

      const sameOrigin = await fetch(`${base}/api/render/${storyFile.id}/default?props=${props}`)
      expect(sameOrigin.status).toBe(200)
      const body = await sameOrigin.json() as { html: string }
      expect(body.html).toContain('class="safe"')
      expect(Boolean((globalThis as any).__stx_story_http_probe)).toBe(false)
    }
    finally {
      delete (globalThis as any).__stx_story_http_probe
      await server.close()
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})
