/**
 * `mount(template, { runScripts: true })` runs the rendered client side the
 * way a browser would, so a test can drive a component's state, handlers and
 * lifecycle: the signals runtime, the module registry and each
 * `<script client>` setup, with `/_stx/<kind>.<hash>.js` answered from what
 * this process serves (`servedClientAssetContent`, the module bundles).
 *
 * very-happy-dom parses scripts and runs none. Without this, a component's
 * client behaviour could only be tested through the SPA harness in this
 * repository, which no app can import.
 */
import { afterEach, describe, expect, it } from 'bun:test'
import { writeFileSync } from 'node:fs'
import path from 'node:path'
import { cleanup, mount, servedScriptContent, waitFor } from '../../src/testing'
import { createTempDir } from '../../src/temp-dir'

// eslint-disable-next-line ts/no-explicit-any
const g = globalThis as any

afterEach(() => {
  cleanup()
  delete g.__mounts
  delete g.__destroys
})

const tick = (ms = 60): Promise<void> => new Promise(resolve => setTimeout(resolve, ms))
const textOf = (selector: string): string | undefined => document.querySelector(selector)?.textContent ?? undefined

describe('mount with runScripts', () => {
  it('runs a <script client> setup: state, a click handler and onMount', async () => {
    g.__mounts = 0
    await mount(`<script client>
const count = state(0)
onMount(() => { globalThis.__mounts++ })
function add() { count.set(count() + 1) }
</script>
<div><button class="add" @click="add()">add</button><p class="count" :text="count()"></p></div>`, { runScripts: true })

    expect(g.__mounts).toBe(1)
    expect(textOf('.count')).toBe('0')
    ;(document.querySelector('.add') as HTMLElement).click()
    ;(document.querySelector('.add') as HTMLElement).click()
    await tick()
    expect(textOf('.count')).toBe('2')
  })

  it('leaves the scripts inert without it', async () => {
    g.__mounts = 0
    await mount(`<script client>
onMount(() => { globalThis.__mounts++ })
</script>
<div><p>static</p></div>`)
    await tick()
    expect(g.__mounts).toBe(0)
  })

  it('runs the page\'s and a component\'s onDestroy when unmounted', async () => {
    g.__destroys = []
    const components = createTempDir('stx-mount-components-')
    writeFileSync(path.join(components, 'Ticker.stx'), `<script client>
onDestroy(() => { globalThis.__destroys.push('ticker') })
</script>
<span class="ticker">tick</span>`)
    const wrapper = await mount(`<script client>
onDestroy(() => { globalThis.__destroys.push('page') })
</script>
<div><Ticker /></div>`, { runScripts: true, stxOptions: { componentsDir: components } as never })

    expect(textOf('.ticker')).toBe('tick')
    expect(g.__destroys).toEqual([])
    wrapper.unmount()
    expect([...g.__destroys].sort()).toEqual(['page', 'ticker'])
  })

  it('answers the runtime, the module registry and a lazily imported module from what this process serves', async () => {
    const dir = createTempDir('stx-mount-modules-')
    writeFileSync(path.join(dir, 'greet.ts'), `export function greet(name: string) { return 'hi ' + name }\n`)
    writeFileSync(path.join(dir, 'heavy.ts'), `export const heavy = 'heavy loaded'\n`)
    const wrapper = await mount(`<script client>
import { greet } from '${dir}/greet.ts'
const message = state(greet('ann'))
const loaded = state('')
async function load() { loaded.set((await import('${dir}/heavy.ts')).heavy) }
</script>
<div><p class="greeting" :text="message()"></p><button class="load" @click="load()">load</button><p class="loaded" :text="loaded()"></p></div>`, {
      runScripts: true,
      stxOptions: { buildMode: 'serve' } as never,
    })

    const sources = [...wrapper.html().matchAll(/<script\b[^>]*\bsrc="([^"]+)"/g)].map(match => match[1]!)
    expect(sources.some(src => /^\/_stx\/runtime\.[0-9a-f]{16}\.js$/.test(src))).toBe(true)
    expect(sources.some(src => /^\/_stx\/modules\.[0-9a-f]{16}\.js$/.test(src))).toBe(true)
    expect(wrapper.html()).toContain('data-stx-lazy-modules')
    expect(textOf('.greeting')).toBe('hi ann')

    ;(document.querySelector('.load') as HTMLElement).click()
    // The lazy module is bundled on first request, which takes longer than
    // any fixed pause on a loaded CI runner: wait for its value instead.
    await waitFor(() => textOf('.loaded') === 'heavy loaded', { timeout: 10_000 })
    expect(textOf('.loaded')).toBe('heavy loaded')
    expect(wrapper.scriptErrors()).toEqual([])
  })

  it('reports a script that throws without stopping the others', async () => {
    g.__mounts = 0
    const wrapper = await mount(`<script client>
onMount(() => { globalThis.__mounts++ })
</script>
<div><p>page</p></div>`, { runScripts: true })
    const broken = document.createElement('script')
    broken.textContent = 'throw new Error("boom")'
    document.body.appendChild(broken)
    expect(wrapper.scriptErrors()).toEqual(['parsed script: Error: boom'])
    expect(g.__mounts).toBe(1)
  })

  it('undoes its DOM patches on cleanup', async () => {
    const proto = Object.getPrototypeOf(document.body)
    const appendChild = proto.appendChild
    const createElement = document.createElement
    await mount(`<script client>
const n = state(1)
</script>
<div><p :text="n()"></p></div>`, { runScripts: true })
    expect(proto.appendChild).not.toBe(appendChild)
    cleanup()
    expect(proto.appendChild).toBe(appendChild)
    expect(document.createElement).toBe(createElement)
  })
})

describe('servedScriptContent', () => {
  it('reads only /_stx/ files this process serves', () => {
    expect(servedScriptContent('/_stx/runtime.0000000000000000.js')).toBeUndefined()
    expect(servedScriptContent('https://cdn.example.com/lib.js')).toBeUndefined()
    expect(servedScriptContent('/js/app.js')).toBeUndefined()
  })
})
