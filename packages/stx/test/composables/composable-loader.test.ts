import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { clearComposableCache, getComposableScript } from '../../src/composable-loader'
import { processDirectives } from '../../src/process'
import { createTempDir } from '../../src/temp-dir'

// Regression: stacksjs/stx#1780
//
// `import { useThing } from '@composables'` was already rewritten by
// store-imports.ts into `const { useThing } = window.__composables` — a plain
// destructure in the page's own scope, exactly where template directives can
// see it. But NOTHING populated window.__composables: there was no
// composablesDir, no loader, no auto-discovery. The destructure therefore
// unpacked `undefined`, and every binding referencing a composable silently did
// nothing — @click never fired, @show never flipped, with no console error, no
// build warning and no runtime exception.
//
// The practical consequence was that client logic could not be shared between
// pages at all, so the same block got copy-pasted from page to page (and two
// pages in the reporter's dashboard ended up shipping delete buttons with no
// confirmation, because there was no single place to get it right).
//
// composable-loader.ts now discovers the directory and emits a
// <script data-stx-composables> bundle that fills window.__composables.
describe('stx#1780: composables directory populates window.__composables', () => {
  let dir: string

  beforeAll(async () => {
    dir = createTempDir('stx-composables-')
    await Bun.write(
      path.join(dir, 'use-op-confirm.ts'),
      `import { state } from 'stx'\n`
      + `export function useOpConfirm(opts: { endpoint: string }) {\n`
      + `  const pending = state<string | null>(null)\n`
      + `  function askOp(op: string) { pending.set(op) }\n`
      + `  return { pending, askOp, endpoint: opts.endpoint }\n`
      + `}\n`
      + `export const CONFIRM_WORD = 'DELETE'\n`,
    )
    // Must be ignored by discovery.
    await Bun.write(path.join(dir, 'index.ts'), `export * from './use-op-confirm'\n`)
    await Bun.write(path.join(dir, 'types.ts'), `export interface Nope { a: string }\n`)
    clearComposableCache()
  })

  afterAll(async () => {
    clearComposableCache()
    await fs.promises.rm(dir, { recursive: true, force: true })
  })

  it('emits a bundle that registers every exported binding', async () => {
    const code = await getComposableScript(dir)
    expect(code).not.toBeNull()

    // The bundle must run standalone and populate the global.
    const win: any = {}
    // eslint-disable-next-line no-new-func
    expect(() => new Function('window', code!)(win)).not.toThrow()
    expect(Object.keys(win.__composables).sort()).toEqual(['CONFIRM_WORD', 'useOpConfirm'])
    expect(typeof win.__composables.useOpConfirm).toBe('function')
  })

  it('strips TypeScript annotations so the bundle is valid browser JS', async () => {
    const code = await getComposableScript(dir)
    // A leaked annotation (`opts: { endpoint: string }`) would be a syntax error
    // in the browser — the transpiler must have removed it.
    expect(code).not.toContain(': string')
    expect(code).not.toContain('interface ')
  })

  it('skips index.ts and types.ts', async () => {
    const code = await getComposableScript(dir)
    expect(code).not.toContain('Composable: index')
    expect(code).not.toContain('Composable: types')
  })

  it('returns null for a directory with no composables', async () => {
    const empty = createTempDir('stx-empty-')
    try {
      expect(await getComposableScript(empty)).toBeNull()
    }
    finally {
      await fs.promises.rm(empty, { recursive: true, force: true })
    }
  })

  it('renders a page whose @composables import reaches the template scope', async () => {
    const page = `<script client>\n`
      + `import { useOpConfirm } from '@composables'\n`
      + `const { pending, askOp } = useOpConfirm({ endpoint: '/api/x' })\n`
      + `</script>\n`
      + `<button @click="askOp('backup:run')">Back up</button>\n`
      + `<div @show="pending() !== null">confirm</div>`

    const out = await processDirectives(page, {}, 'page.stx', { composablesDir: dir, debug: false } as any, new Set())

    // 1. The bundle is injected...
    expect(out).toContain('<script data-stx-scoped data-stx-run="always" data-stx-composables>')
    // 2. ...the import compiled to a destructure of the global...
    expect(out).toMatch(/const \{\s*useOpConfirm\s*\} = window\.__composables/)
    // 3. ...and the names the directives reference are returned from the page
    //    setup, which is what puts them in the template scope. Without this the
    //    button renders but the click does nothing.
    expect(out).toMatch(/return \{[^}]*\bpending\b[^}]*\baskOp\b[^}]*\}/)
  })

  it('publishes each composable as a bare global so pages need no import', async () => {
    const code = await getComposableScript(dir)
    const win: any = {}
    // eslint-disable-next-line no-new-func
    new Function('window', 'console', code!)(win, { warn() {} })

    // The ergonomic the composables directory exists for: `useOpConfirm(...)`
    // with no import line. A page's <script client> resolves free identifiers
    // against the global scope, so this is what makes a bare call bind.
    expect(typeof win.useOpConfirm).toBe('function')
    expect(win.CONFIRM_WORD).toBe('DELETE')
  })

  it('does not clobber a built-in of the same name, and warns instead', async () => {
    const collide = createTempDir('stx-collide-')
    try {
      await Bun.write(path.join(collide, 'useFetch.ts'), `export function useFetch(u: string) { return { mine: true, u } }\n`)
      clearComposableCache()
      const code = await getComposableScript(collide)

      const warnings: string[] = []
      const builtin = () => 'BUILTIN'
      const win: any = { stx: { useFetch: builtin } }
      // eslint-disable-next-line no-new-func
      new Function('window', 'console', code!)(win, { warn: (...a: unknown[]) => warnings.push(a.join(' ')) })

      // The page destructures built-ins from window.stx, which would shadow our
      // global anyway — so overwriting it buys nothing and risks breaking code
      // that reads the global directly.
      expect(win.useFetch).toBeUndefined()
      expect(win.stx.useFetch).toBe(builtin)
      // ...but the user's version is still reachable via the explicit import.
      expect(win.__composables.useFetch('x').mine).toBe(true)
      // And the shadowing is announced, not silent.
      expect(warnings.some(w => w.includes('useFetch') && w.includes('built-in'))).toBe(true)
    }
    finally {
      clearComposableCache()
      await fs.promises.rm(collide, { recursive: true, force: true })
    }
  })

  it('does not overwrite an existing window property', async () => {
    const collide = createTempDir('stx-winprop-')
    try {
      await Bun.write(path.join(collide, 'name.ts'), `export const name = 'mine'\n`)
      clearComposableCache()
      const code = await getComposableScript(collide)

      const warnings: string[] = []
      const win: any = { name: 'the real window.name' }
      // eslint-disable-next-line no-new-func
      new Function('window', 'console', code!)(win, { warn: (...a: unknown[]) => warnings.push(a.join(' ')) })

      expect(win.name).toBe('the real window.name')
      expect(warnings.some(w => w.includes('name'))).toBe(true)
    }
    finally {
      clearComposableCache()
      await fs.promises.rm(collide, { recursive: true, force: true })
    }
  })

  it('injects composables after the signals runtime', async () => {
    const page = `<script client>\nimport { useOpConfirm } from '@composables'\nconst { pending } = useOpConfirm({ endpoint: '/x' })\n</script>\n<div @show="pending()">x</div>`
    const out = await processDirectives(page, {}, 'page.stx', { composablesDir: dir, debug: false } as any, new Set())

    const runtimeIdx = out.indexOf('data-stx-runtime')
    const composablesIdx = out.indexOf('<script data-stx-scoped data-stx-run="always" data-stx-composables>')
    expect(runtimeIdx).toBeGreaterThanOrEqual(0)
    expect(composablesIdx).toBeGreaterThan(runtimeIdx)
  })

  it('keeps the runtime ahead of layout-hoisted setup and composable scripts', async () => {
    const layoutDir = createTempDir('stx-composable-layout-')
    try {
      await Bun.write(
        path.join(layoutDir, 'guest.stx'),
        `<html><head><title>Guest</title></head><body>@yield('content')</body></html>`,
      )
      const page = `@extends('guest')
@section('content')
<script client>
import { useOpConfirm } from '@composables'
const { pending } = useOpConfirm({ endpoint: '/x' })
const ready = state(true)
</script>
<div @show="ready() && pending()">x</div>
@endsection`

      const out = await processDirectives(
        page,
        {},
        path.join(layoutDir, 'page.stx'),
        { layoutsDir: layoutDir, composablesDir: dir, debug: false } as any,
        new Set(),
      )

      const runtimeIdx = out.indexOf('data-stx-runtime')
      const setupIdx = out.indexOf('function __stx_setup_')
      const composablesIdx = out.indexOf('<script data-stx-scoped data-stx-run="always" data-stx-composables>')

      expect(runtimeIdx).toBeGreaterThanOrEqual(0)
      expect(setupIdx).toBeGreaterThan(runtimeIdx)
      expect(composablesIdx).toBeGreaterThan(runtimeIdx)
    }
    finally {
      await fs.promises.rm(layoutDir, { recursive: true, force: true })
    }
  })

  it('binds preferred media helpers directly from the runtime', async () => {
    const mediaDir = createTempDir('stx-media-composable-')
    try {
      await Bun.write(
        path.join(mediaDir, 'dark.ts'),
        `export const preferredDark = usePreferredDark()\n`,
      )
      clearComposableCache()
      const code = await getComposableScript(mediaDir)
      const preferredDark = () => true
      const win: any = { stx: { usePreferredDark: () => preferredDark } }

      // eslint-disable-next-line no-new-func
      new Function('window', 'console', code!)(win, { warn() {} })

      expect(win.__composables.preferredDark).toBe(preferredDark)
    }
    finally {
      clearComposableCache()
      await fs.promises.rm(mediaDir, { recursive: true, force: true })
    }
  })
})

// Each page ships the composables it reaches, and the router runs the next
// page's bundle on navigation: from a page that used only useA to one that
// also calls useB, useB has to become available without useA being replaced
// or warned about.
describe('a later page\'s composables arrive on navigation', () => {
  it('publishes what is new, keeps what an earlier page published, and runs a bundle once', async () => {
    const first = createTempDir('stx-nav-a-')
    const second = createTempDir('stx-nav-b-')
    try {
      const useA = `export function useA() { return 'a' }\n`
      await Bun.write(path.join(first, 'use-a.ts'), useA)
      await Bun.write(path.join(second, 'use-a.ts'), useA)
      await Bun.write(path.join(second, 'use-b.ts'), `export function useB() { return 'b' }\nexport const LOADED = (globalThis.__loads = (globalThis.__loads || 0) + 1)\n`)
      clearComposableCache()
      const pageA = await getComposableScript(first)
      clearComposableCache()
      const pageB = await getComposableScript(second)

      const warnings: string[] = []
      const console = { warn: (...a: unknown[]) => warnings.push(a.join(' ')) }
      const win: any = {}
      // eslint-disable-next-line no-new-func
      const run = (code: string) => new Function('window', 'console', code)(win, console)
      run(pageA!)
      const firstUseA = win.useA
      expect(typeof win.useB).toBe('undefined')

      run(pageB!)
      expect(win.useA).toBe(firstUseA)
      expect(win.useB()).toBe('b')
      expect(warnings).toEqual([])

      // Back and forth again: each bundle has already run.
      run(pageA!)
      run(pageB!)
      expect(globalThis.__loads).toBe(1)
      expect(warnings).toEqual([])
    }
    finally {
      delete (globalThis as any).__loads
      clearComposableCache()
      await fs.promises.rm(first, { recursive: true, force: true })
      await fs.promises.rm(second, { recursive: true, force: true })
    }
  })
})

// A composable is browser code like a <script client> block, so what it
// imports has to reach the browser. The loader stripped every import, which is
// right for `state`/`derived` (runtime globals) and wrong for anything else:
// `import { contextMenu } from '@stacksjs/desktop/browser'` became a bare
// `contextMenu.show(...)` that threw a ReferenceError only when it ran.
describe('composable reachability memoization', () => {
  it('separates identical script references across directories with different exports', async () => {
    const first = createTempDir('stx-composable-exports-first-')
    const second = createTempDir('stx-composable-exports-second-')
    try {
      await Bun.write(path.join(first, 'values.ts'), "export const firstFixtureValue = 'first-fixture'\n")
      await Bun.write(path.join(second, 'values.ts'), "export const secondFixtureValue = 'second-fixture'\n")
      const sharedScript = ['globalThis.output = firstFixtureValue ?? secondFixtureValue']
      const firstOutput = await getComposableScript(first, '<main>First page</main>', sharedScript)
      const secondOutput = await getComposableScript(second, '<main>Second page</main>', sharedScript)

      expect(firstOutput).toContain('first-fixture')
      expect(secondOutput).toContain('second-fixture')
    }
    finally {
      clearComposableCache()
      await fs.promises.rm(first, { recursive: true, force: true })
      await fs.promises.rm(second, { recursive: true, force: true })
    }
  })

  it('finds leading dollar signs in script and template composable names', async () => {
    const dir = createTempDir('stx-composable-dollar-')
    try {
      await Bun.write(path.join(dir, 'value.ts'), "export const $fixtureValue = 'dollar-fixture'\n")
      const scriptOutput = await getComposableScript(dir, '<script>$fixtureValue;</script>')
      const expressionOutput = await getComposableScript(dir, '<main :text="$fixtureValue"></main>')

      expect(scriptOutput).toContain('dollar-fixture')
      expect(expressionOutput).toContain('dollar-fixture')
    }
    finally {
      clearComposableCache()
      await fs.promises.rm(dir, { recursive: true, force: true })
    }
  })
})

describe('composables that import packages and helpers', () => {
  let root: string
  let dir: string

  beforeAll(async () => {
    // The helper lives OUTSIDE the composables directory, as a package or a
    // shared module does: a file inside it is concatenated anyway.
    root = createTempDir('stx-composables-imports-')
    dir = path.join(root, 'functions')
    await Bun.write(
      path.join(root, 'shared', 'format.ts'),
      `export function shout(text: string): string { return text.toUpperCase() + '!' }\n`,
    )
    await Bun.write(
      path.join(dir, 'greet.ts'),
      `import { state } from 'stx'\n`
      + `import { shout } from '../shared/format'\n`
      + `export function greet(name: string): string { return shout('hi ' + name) }\n`
      + `export function useGreeting() { return state(greet('there')) }\n`,
    )
    clearComposableCache()
  })

  afterAll(async () => {
    clearComposableCache()
    await fs.promises.rm(root, { recursive: true, force: true })
  })

  it('bundles the import instead of erasing its binding', async () => {
    const code = await getComposableScript(dir)
    expect(code).not.toBeNull()
    expect(code).not.toContain("from '../shared/format'")

    const win: any = { stx: { state: (value: unknown) => () => value } }
    // eslint-disable-next-line no-new-func
    new Function('window', code!)(win)
    expect(win.__composables.greet('ada')).toBe('HI ADA!')
    // A runtime global used beside a bundled import still resolves.
    expect(win.__composables.useGreeting()()).toBe('HI THERE!')
  })
})

describe('a composable importing a sibling composable', () => {
  let dir: string

  beforeAll(async () => {
    // HQ's native-snapshots.ts imports OURA_RECOVERY_SNAPSHOT from
    // oura-recovery.ts, which imports nothing and so is concatenated as is.
    dir = createTempDir('stx-composables-sibling-')
    await Bun.write(path.join(dir, 'recovery.ts'), `export const RECOVERY_KEY = 'recovery'\nexport function rows() { return [RECOVERY_KEY] }\n`)
    await Bun.write(
      path.join(dir, 'snapshots.ts'),
      `import { RECOVERY_KEY } from './recovery'\n`
      + `export function saveRecovery(): string { return 'saved ' + RECOVERY_KEY }\n`,
    )
    clearComposableCache()
  })

  afterAll(async () => {
    clearComposableCache()
    await fs.promises.rm(dir, { recursive: true, force: true })
  })

  it('does not re-declare the imported name beside the sibling\'s own declaration', async () => {
    const code = await getComposableScript(dir)
    expect(code).not.toBeNull()
    const win: any = { stx: {} }
    // A `var RECOVERY_KEY` from the bundle next to recovery.ts's
    // `const RECOVERY_KEY` used to be a SyntaxError here.
    // eslint-disable-next-line no-new-func
    new Function('window', code!)(win)
    expect(win.__composables.saveRecovery()).toBe('saved recovery')
    expect(win.__composables.RECOVERY_KEY).toBe('recovery')
    expect(win.__composables.rows()).toEqual(['recovery'])
  })
})
