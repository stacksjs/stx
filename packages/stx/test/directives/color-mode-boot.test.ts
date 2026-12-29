/**
 * Pre-paint color-mode bootstrap (stacksjs/stx#1794).
 *
 * `useColorMode` runs after the signals runtime has loaded and hydration has
 * begun, so it cannot apply the theme before first paint. Apps therefore
 * hand-write a render-blocking snippet in `<head>` and keep it in sync with the
 * composable by hand. This suite covers the generated replacement.
 *
 * The suite that matters most is the last one: it runs the boot script and THEN
 * `useColorMode`, and asserts the root element is untouched by the second step.
 * That equivalence IS the absence of a flash — if the two ever disagree, the
 * boot script sets one thing and hydration immediately undoes it, which is
 * worse than shipping no boot script at all.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test'
import { COLOR_MODE_BOOT_MARKER, generateColorModeBootScript, hoistColorModeBootScript, injectColorModeBootScript } from '../../src/color-mode-boot'
import { defaultConfig } from '../../src/config'
import { generateDocumentShell } from '../../src/document-shell'
import { processDirectives } from '../../src/process'
import { generateSignalsRuntimeDev } from '../../src/signals'

// eslint-disable-next-line ts/no-explicit-any
const g = globalThis as any

// ---------------------------------------------------------------------------
// Controllable environment
// ---------------------------------------------------------------------------

class MemoryStorage {
  private map = new Map<string, string>()
  failGet: Error | null = null

  getItem(key: string): string | null {
    if (this.failGet)
      throw this.failGet
    return this.map.has(key) ? this.map.get(key)! : null
  }

  setItem(key: string, value: string): void { this.map.set(key, value) }
  removeItem(key: string): void { this.map.delete(key) }
  clear(): void { this.map.clear() }
  seed(key: string, raw: string): void { this.map.set(key, raw) }
}

const store = new MemoryStorage()
let systemPrefersDark = false
const saved: Record<string, unknown> = {}

/** Every colour-scheme listener added, so a test can flip the system under them. */
let schemeListeners: Array<() => void> = []

function fakeMatchMedia(query: string) {
  const scheme = /prefers-color-scheme:\s*dark/i.test(query)
  return {
    get matches() { return scheme ? systemPrefersDark : false },
    media: query,
    onchange: null,
    addListener(fn: () => void) { if (scheme) schemeListeners.push(fn) },
    removeListener(fn: () => void) { schemeListeners = schemeListeners.filter(f => f !== fn) },
    addEventListener(_type: string, fn: () => void) { if (scheme) schemeListeners.push(fn) },
    removeEventListener(_type: string, fn: () => void) { schemeListeners = schemeListeners.filter(f => f !== fn) },
    dispatchEvent: () => true,
  }
}

/** The system switching, as the OS does it: the media query changes and says so. */
function switchSystem(dark: boolean): void {
  systemPrefersDark = dark
  for (const fn of [...schemeListeners]) fn()
}

/** Run the JS out of a generated `<script …>BODY</script>` string. */
function runBootScript(html: string): void {
  const body = /<script[^>]*>([\s\S]*?)<\/script>/.exec(html)
  if (!body)
    throw new Error('no <script> found in generated boot markup')
  // eslint-disable-next-line no-new-func
  new Function(body[1])()
}

function root(): HTMLElement {
  return g.document.documentElement
}

function rootState(): { class: string | null, theme: string | null } {
  return {
    class: root().getAttribute('class'),
    theme: root().getAttribute('data-theme'),
  }
}

function resetRoot(): void {
  root().removeAttribute('class')
  root().removeAttribute('data-theme')
}

beforeAll(() => {
  saved.localStorage = g.localStorage
  saved.matchMedia = g.matchMedia
  saved.windowMatchMedia = g.window?.matchMedia
  saved.windowLocalStorage = g.window?.localStorage

  g.localStorage = store
  g.matchMedia = fakeMatchMedia
  if (g.window) {
    g.window.localStorage = store
    g.window.matchMedia = fakeMatchMedia
  }

  // eslint-disable-next-line no-new-func
  new Function(generateSignalsRuntimeDev())()
})

afterAll(() => {
  g.localStorage = saved.localStorage
  g.matchMedia = saved.matchMedia
  if (g.window) {
    g.window.localStorage = saved.windowLocalStorage
    g.window.matchMedia = saved.windowMatchMedia
  }
})

beforeEach(() => {
  store.clear()
  store.failGet = null
  systemPrefersDark = false
  schemeListeners = []
  resetRoot()
  delete g.window.__STX_COLOR_MODE__
})

afterEach(resetRoot)

// ---------------------------------------------------------------------------

describe('generateColorModeBootScript', () => {
  it('emits a marked inline script', () => {
    const script = generateColorModeBootScript()
    expect(script.startsWith(`<script ${COLOR_MODE_BOOT_MARKER}>`)).toBe(true)
    expect(script.endsWith('</script>')).toBe(true)
    // No defer/async/type=module — the whole point is that it blocks.
    expect(script).not.toContain('defer')
    expect(script).not.toContain('async')
    expect(script).not.toContain('type="module"')
  })

  it('carries the configured options into the script', () => {
    const script = generateColorModeBootScript({ storageKey: 'theme', attribute: 'data-theme', darkClass: 'night', initialMode: 'dark' })
    expect(script).toContain('"storageKey":"theme"')
    expect(script).toContain('"attribute":"data-theme"')
    expect(script).toContain('"darkClass":"night"')
    expect(script).toContain('"initialMode":"dark"')
  })

  it('escapes a storage key that would close the script element', () => {
    const script = generateColorModeBootScript({ storageKey: 'a</script><script>alert(1)' })
    // Exactly one closing tag — the payload's is neutralised.
    expect(script.match(/<\/script>/g)).toHaveLength(1)
    expect(script).not.toContain('<script>alert(1)')
    expect(script).toContain('\\u003c')
  })

  it('rejects configuration that cannot be applied safely', () => {
    expect(() => generateColorModeBootScript({ initialMode: 'midnight' as never })).toThrow(/light, dark, auto, system/)
    expect(() => generateColorModeBootScript({ darkClass: 'has space' })).toThrow(/CSS class/)
    expect(() => generateColorModeBootScript({ attribute: 'not valid!' })).toThrow(/attribute name/)
    expect(() => generateColorModeBootScript({ storageKey: '' })).toThrow(/non-empty/)
    expect(() => generateColorModeBootScript({ autoValue: 'sys' as never })).toThrow(/auto.*system/)
  })

  it('rejects a config where nothing would mark the mode', () => {
    // darkClass:null opts out of the class, so an attribute has to carry it.
    expect(() => generateColorModeBootScript({ darkClass: null, attribute: null })).toThrow(/at least one/)
    expect(() => generateColorModeBootScript({ darkClass: null, attribute: 'data-theme' })).not.toThrow()
  })

  it('accepts system as an initialMode alias', () => {
    // 'system' is a spelling of 'auto', not a fourth mode (#1788).
    expect(() => generateColorModeBootScript({ initialMode: 'system' })).not.toThrow()
    expect(generateColorModeBootScript({ initialMode: 'system' })).toContain('"initialMode":"auto"')
  })
})

describe('injectColorModeBootScript', () => {
  it('puts the script ahead of every stylesheet', () => {
    const html = '<html><head><link rel="stylesheet" href="/app.css"></head><body></body></html>'
    const out = injectColorModeBootScript(html, {})
    // A stylesheet above the script would block its execution, delaying the
    // one thing it exists to do early.
    expect(out.indexOf(COLOR_MODE_BOOT_MARKER)).toBeLessThan(out.indexOf('stylesheet'))
  })

  it('keeps <meta charset> first', () => {
    const html = '<html><head><meta charset="UTF-8"><link rel="stylesheet" href="/a.css"></head><body></body></html>'
    const out = injectColorModeBootScript(html, {})
    expect(out.indexOf('charset')).toBeLessThan(out.indexOf(COLOR_MODE_BOOT_MARKER))
    expect(out.indexOf(COLOR_MODE_BOOT_MARKER)).toBeLessThan(out.indexOf('stylesheet'))
  })

  it('is idempotent', () => {
    const html = '<html><head><title>t</title></head><body></body></html>'
    const once = injectColorModeBootScript(html, {})
    expect(injectColorModeBootScript(once, {})).toBe(once)
    expect(once.match(new RegExp(COLOR_MODE_BOOT_MARKER, 'g'))).toHaveLength(1)
  })

  it('leaves a fragment without a head alone', () => {
    const fragment = '<div>just content</div>'
    expect(injectColorModeBootScript(fragment, {})).toBe(fragment)
  })

  it('handles a head element carrying attributes', () => {
    const html = '<html><head data-x="1"><title>t</title></head><body></body></html>'
    expect(injectColorModeBootScript(html, {})).toContain(COLOR_MODE_BOOT_MARKER)
  })
})

describe('boot script behaviour', () => {
  it('applies the dark class from a stored preference', () => {
    store.seed('stx-color-mode', 'dark')
    runBootScript(generateColorModeBootScript())
    expect(root().getAttribute('class')).toContain('dark')
  })

  it('leaves the class off for a stored light preference', () => {
    store.seed('stx-color-mode', 'light')
    runBootScript(generateColorModeBootScript())
    expect(root().getAttribute('class') || '').not.toContain('dark')
  })

  it('resolves auto against the system preference', () => {
    store.seed('stx-color-mode', 'auto')
    systemPrefersDark = true
    runBootScript(generateColorModeBootScript())
    expect(root().getAttribute('class')).toContain('dark')
  })

  it('falls back to initialMode when nothing is stored', () => {
    runBootScript(generateColorModeBootScript({ initialMode: 'dark' }))
    expect(root().getAttribute('class')).toContain('dark')
  })

  it('ignores a stored value outside the accepted vocabulary', () => {
    store.seed('stx-color-mode', 'midnight')
    runBootScript(generateColorModeBootScript({ initialMode: 'light' }))
    expect(root().getAttribute('class') || '').not.toContain('dark')
  })

  it('accepts a stored "system" as auto', () => {
    // Rejecting it used to send the app down a silent data-loss path: read
    // 'system' → unrecognised → fall back to 'auto' → overwrite (#1788).
    store.seed('stx-color-mode', 'system')
    systemPrefersDark = true
    runBootScript(generateColorModeBootScript({ initialMode: 'light' }))
    expect(root().getAttribute('class')).toContain('dark')
  })

  it('publishes the stored spelling so the composable writes it back', () => {
    store.seed('stx-color-mode', 'system')
    runBootScript(generateColorModeBootScript())
    expect(g.window.__STX_COLOR_MODE__.autoValue).toBe('system')
  })

  it('defaults autoValue to auto when nothing is stored', () => {
    runBootScript(generateColorModeBootScript())
    expect(g.window.__STX_COLOR_MODE__.autoValue).toBe('auto')
  })

  it('lets an explicit autoValue win over what is stored', () => {
    store.seed('stx-color-mode', 'system')
    runBootScript(generateColorModeBootScript({ autoValue: 'auto' }))
    expect(g.window.__STX_COLOR_MODE__.autoValue).toBe('auto')
  })

  it('sets the attribute AND the class when an attribute is configured', () => {
    // They are complements, not alternatives: the class drives the utility
    // framework's dark: variants, the attribute drives everything else (#1788).
    store.seed('stx-color-mode', 'dark')
    runBootScript(generateColorModeBootScript({ attribute: 'data-theme' }))
    expect(root().getAttribute('data-theme')).toBe('dark')
    expect(root().getAttribute('class')).toContain('dark')
  })

  it('lets darkClass:null opt out of the class', () => {
    store.seed('stx-color-mode', 'dark')
    runBootScript(generateColorModeBootScript({ attribute: 'data-theme', darkClass: null }))
    expect(root().getAttribute('data-theme')).toBe('dark')
    expect(root().getAttribute('class') || '').not.toContain('dark')
  })

  it('degrades to the default when storage throws', () => {
    // Sandboxed iframe / storage disabled. This script sits above the whole
    // application shell, so an uncaught throw here blocks the document.
    store.failGet = new Error('SecurityError')
    expect(() => runBootScript(generateColorModeBootScript({ initialMode: 'dark' }))).not.toThrow()
    expect(root().getAttribute('class')).toContain('dark')
  })

  it('publishes its resolved config for the composable to pick up', () => {
    store.seed('theme', 'dark')
    runBootScript(generateColorModeBootScript({ storageKey: 'theme', darkClass: 'night' }))
    expect(g.window.__STX_COLOR_MODE__).toMatchObject({
      storageKey: 'theme',
      darkClass: 'night',
      preference: 'dark',
      mode: 'dark',
    })
  })
})

describe('document shell integration', () => {
  it('emits the boot script above the stylesheets it injects', () => {
    const html = generateDocumentShell('<div>hi</div>', {}, {
      colorMode: { storageKey: 'theme' },
      styles: ['<style>body{color:red}</style>'],
    })
    expect(html.indexOf(COLOR_MODE_BOOT_MARKER)).toBeLessThan(html.indexOf('<style>body'))
    expect(html.indexOf('charset')).toBeLessThan(html.indexOf(COLOR_MODE_BOOT_MARKER))
  })

  it('emits nothing when colorMode is not configured', () => {
    const html = generateDocumentShell('<div>hi</div>', {}, {})
    expect(html).not.toContain(COLOR_MODE_BOOT_MARKER)
  })
})

describe('wiring through processDirectives', () => {
  const base = { ...defaultConfig, partialsDir: '/tmp', componentsDir: '/tmp', autoShell: true }

  it('injects from app.colorMode when stx generates the shell', async () => {
    const result = await processDirectives('<h1>Hello</h1>', {}, '/test.stx', {
      ...base,
      app: { colorMode: { storageKey: 'theme' } },
    } as any, new Set<string>())

    expect(result).toContain(COLOR_MODE_BOOT_MARKER)
    expect(result).toContain('"storageKey":"theme"')
  })

  it('injects into a head the page brought itself', async () => {
    // The common case, and what SSG emits — ensureDocumentShell is a no-op
    // here, so without a separate injection the boot script would never land.
    const page = '<!DOCTYPE html><html><head><meta charset="UTF-8"><link rel="stylesheet" href="/a.css"></head><body><h1>Hi</h1></body></html>'
    const result = await processDirectives(page, {}, '/test.stx', {
      ...base,
      app: { colorMode: { storageKey: 'theme' } },
    } as any, new Set<string>())

    expect(result).toContain(COLOR_MODE_BOOT_MARKER)
    expect(result.indexOf(COLOR_MODE_BOOT_MARKER)).toBeLessThan(result.indexOf('stylesheet'))
    expect(result.match(new RegExp(COLOR_MODE_BOOT_MARKER, 'g'))).toHaveLength(1)
  })

  it('stays out of the way when app.colorMode is unset', async () => {
    const result = await processDirectives('<h1>Hello</h1>', {}, '/test.stx', base as any, new Set<string>())
    expect(result).not.toContain(COLOR_MODE_BOOT_MARKER)
  })

  // Both scripts write data-theme and the dark class. The site's writes again
  // on pageshow and on return to the tab, so it undid the page's own choice.
  const own = (options: string) => `@appearanceBootstrap(${options})<h1>Panel</h1>`
  const documents = {
    'a page stx wraps': (body: string) => body,
    'a page with its own head': (body: string) => `<!DOCTYPE html><html><head><meta charset="UTF-8"></head><body>${body}</body></html>`,
  }
  for (const [name, wrap] of Object.entries(documents)) {
    it(`leaves light and dark to ${name} when it handles them itself`, async () => {
      const result = await processDirectives(wrap(own(`{ storageKey: 'panel', colorMode: { key: 'colorMode', attribute: 'color-mode', default: 'system' } }`)), {}, '/test.stx', {
        ...base,
        app: { colorMode: { storageKey: 'theme' } },
      } as any, new Set<string>())

      expect(result).toContain('data-stx-appearance-bootstrap')
      expect(result).not.toContain(COLOR_MODE_BOOT_MARKER)
    })

    it(`still injects into ${name} when its directive only keeps a flag`, async () => {
      const result = await processDirectives(wrap(own(`{ flags: [{ key: 'compact', attribute: 'compact', storageKey: 'panel-compact' }] }`)), {}, '/test.stx', {
        ...base,
        app: { colorMode: { storageKey: 'theme' } },
      } as any, new Set<string>())

      expect(result).toContain('data-stx-appearance-bootstrap')
      expect(result).toContain(COLOR_MODE_BOOT_MARKER)
    })
  }

  it('stays ahead of the signals runtime and every other injected script (#1803)', async () => {
    // The boot script is inserted first, then overtaken. placeSignalsRuntimeBeforeScripts
    // moves the runtime before the first <script> on the page — which is the
    // boot script — and the store and composable bundles then anchor to the
    // runtime tag. It ended up fifth.
    //
    // Not just a paint-timing problem: those bundles READ what this script
    // publishes. A useColorMode() in a store saw window.__STX_COLOR_MODE__
    // undefined and silently fell back to the default storage key and a null
    // attribute — persisting the user's choice somewhere the boot script never
    // reads back, and never applying the configured attribute.
    const page = '<!DOCTYPE html><html><head><meta charset="UTF-8"></head>'
      + '<body><script client>const n = state(0)</script><h1>Hi</h1></body></html>'
    const result = await processDirectives(page, {}, '/test.stx', {
      ...base,
      app: { colorMode: { storageKey: 'theme', attribute: 'data-theme' } },
    } as any, new Set<string>())

    expect(result).toContain('data-stx-runtime')
    expect(result.indexOf(COLOR_MODE_BOOT_MARKER)).toBeLessThan(result.indexOf('data-stx-runtime'))

    // Nothing may precede it inside <head> except <meta charset>. Slice to the
    // boot script's own opening tag, not to the marker, which sits inside it.
    const head = result.slice(result.indexOf('<head'), result.indexOf('</head>'))
    const before = head.slice(0, head.lastIndexOf('<script', head.indexOf(COLOR_MODE_BOOT_MARKER)))
    expect(before).not.toContain('<script')
    expect(before).not.toContain('<link')
    expect(before).not.toContain('<title')
    expect(before).toContain('charset')
  })

  it('keeps <meta charset> ahead of it after the hoist', async () => {
    // The charset declaration must stay inside the spec's first 1024 bytes.
    const page = '<!DOCTYPE html><html><head><meta charset="UTF-8"></head>'
      + '<body><script client>const n = state(0)</script><h1>Hi</h1></body></html>'
    const result = await processDirectives(page, {}, '/test.stx', {
      ...base,
      app: { colorMode: { storageKey: 'theme' } },
    } as any, new Set<string>())

    expect(result.indexOf('charset')).toBeLessThan(result.indexOf(COLOR_MODE_BOOT_MARKER))
  })

  it('emits exactly one boot script after hoisting', async () => {
    const page = '<!DOCTYPE html><html><head><meta charset="UTF-8"></head>'
      + '<body><script client>const n = state(0)</script><h1>Hi</h1></body></html>'
    const result = await processDirectives(page, {}, '/test.stx', {
      ...base,
      app: { colorMode: { storageKey: 'theme' } },
    } as any, new Set<string>())

    expect(result.match(new RegExp(COLOR_MODE_BOOT_MARKER, 'g'))).toHaveLength(1)
  })
})

describe('hoistColorModeBootScript', () => {
  const BOOT = `<script ${COLOR_MODE_BOOT_MARKER}>(function(){}());</script>`

  it('moves a displaced boot script back to the top of <head>', () => {
    const html = `<html><head><meta charset="utf-8"><script src="/runtime.js"></script>${BOOT}</head><body></body></html>`
    const out = hoistColorModeBootScript(html)
    expect(out.indexOf(COLOR_MODE_BOOT_MARKER)).toBeLessThan(out.indexOf('/runtime.js'))
    expect(out.indexOf('charset')).toBeLessThan(out.indexOf(COLOR_MODE_BOOT_MARKER))
    expect(out.match(new RegExp(COLOR_MODE_BOOT_MARKER, 'g'))).toHaveLength(1)
  })

  it('is a no-op when it is already in place', () => {
    const html = `<html><head><meta charset="utf-8">\n  ${BOOT}<title>x</title></head><body></body></html>`
    expect(hoistColorModeBootScript(html)).toBe(html)
  })

  it('is a no-op when there is no boot script', () => {
    const html = '<html><head><title>x</title></head><body></body></html>'
    expect(hoistColorModeBootScript(html)).toBe(html)
  })

  it('is a no-op when there is no <head>', () => {
    const html = `<div>${BOOT}</div>`
    expect(hoistColorModeBootScript(html)).toBe(html)
  })

  it('preserves the script body verbatim', () => {
    // The body carries the serialised config; a lossy move would ship the
    // wrong storage key, which is the very bug being fixed.
    const boot = `<script ${COLOR_MODE_BOOT_MARKER}>var c={"storageKey":"bughq_theme"};</script>`
    const html = `<html><head><meta charset="utf-8"><link rel="stylesheet" href="/a.css">${boot}</head><body></body></html>`
    const out = hoistColorModeBootScript(html)
    expect(out).toContain('"storageKey":"bughq_theme"')
    expect(out.indexOf(COLOR_MODE_BOOT_MARKER)).toBeLessThan(out.indexOf('stylesheet'))
  })

  it('is idempotent', () => {
    const html = `<html><head><script src="/runtime.js"></script>${BOOT}</head><body></body></html>`
    const once = hoistColorModeBootScript(html)
    expect(hoistColorModeBootScript(once)).toBe(once)
  })
})

describe('lockstep with useColorMode (no flash on hydration)', () => {
  // Each case: what's stored, what the system says, and how the app configured
  // the composable. For every one, hydration must be a no-op on the root
  // element — that equivalence is precisely "no flash".
  const cases: Array<{ name: string, stored?: string, systemDark: boolean, options: Record<string, unknown> }> = [
    { name: 'stored dark, class strategy', stored: 'dark', systemDark: false, options: {} },
    { name: 'stored light, class strategy', stored: 'light', systemDark: true, options: {} },
    { name: 'stored auto with dark system', stored: 'auto', systemDark: true, options: {} },
    { name: 'stored auto with light system', stored: 'auto', systemDark: false, options: {} },
    { name: 'nothing stored, auto default, dark system', systemDark: true, options: {} },
    { name: 'nothing stored, explicit dark default', systemDark: false, options: { initialMode: 'dark' } },
    { name: 'custom storage key and class', stored: 'dark', systemDark: false, options: { storageKey: 'theme', darkClass: 'night' } },
    { name: 'attribute strategy, stored dark', stored: 'dark', systemDark: false, options: { attribute: 'data-theme' } },
    { name: 'attribute strategy, auto with dark system', stored: 'auto', systemDark: true, options: { attribute: 'data-theme' } },
    { name: 'unrecognised stored value falls back', stored: 'system', systemDark: false, options: { initialMode: 'dark' } },
  ]

  for (const c of cases) {
    it(`hydration does not change the DOM: ${c.name}`, () => {
      const key = (c.options.storageKey as string) || 'stx-color-mode'
      if (c.stored)
        store.seed(key, c.stored)
      systemPrefersDark = c.systemDark

      runBootScript(generateColorModeBootScript(c.options))
      const afterBoot = rootState()
      const bootDecision = g.window.__STX_COLOR_MODE__

      // Now hydrate exactly as a page would, with NO options — the composable
      // is expected to recover them from what the boot script published.
      const cm = g.window.stx.useColorMode()

      expect(rootState()).toEqual(afterBoot)
      // Compare the decision too, not just the resulting DOM. Some
      // combinations leave the DOM coincidentally identical — a composable
      // that read the wrong storage key and removed class "dark" would not
      // disturb a root carrying class "night" — and would otherwise pass
      // while being entirely out of step with the boot script.
      expect({ preference: cm.preference, mode: cm.mode })
        .toEqual({ preference: bootDecision.preference, mode: bootDecision.mode })
    })
  }

  it('agrees even when the composable is called with the options repeated', () => {
    // The other path apps take: config in stx.config.ts AND options at the call
    // site. Passing them explicitly must not produce a different result.
    store.seed('theme', 'dark')
    const options = { storageKey: 'theme', attribute: 'data-theme' }

    runBootScript(generateColorModeBootScript(options))
    const afterBoot = rootState()

    g.window.stx.useColorMode(options)
    expect(rootState()).toEqual(afterBoot)
  })
})

/**
 * The document keeps following the system after the first paint, on its own.
 *
 * Following it used to be useColorMode's job, so it lasted exactly as long as
 * the component that called it: in an app whose router tore that component's
 * listener down on navigation, every page after the first stayed in the mode
 * it loaded in when the phone switched to dark at sunset - while the native
 * screens beside it switched.
 */
describe('after the first paint', () => {
  it('follows a system switch with no component alive at all', () => {
    runBootScript(generateColorModeBootScript({}))
    expect(root().classList.contains('dark')).toBe(false)
    switchSystem(true)
    expect(root().classList.contains('dark')).toBe(true)
    expect(g.window.__STX_COLOR_MODE__).toMatchObject({ mode: 'dark', preference: 'auto', watching: true })
    switchSystem(false)
    expect(root().classList.contains('dark')).toBe(false)
  })

  it('leaves an explicit choice alone when the system switches', () => {
    store.seed('stx-color-mode', 'light')
    runBootScript(generateColorModeBootScript({}))
    switchSystem(true)
    expect(root().classList.contains('dark')).toBe(false)
  })

  it('picks up a choice another tab stored, on sync', () => {
    runBootScript(generateColorModeBootScript({ attribute: 'data-theme' }))
    store.seed('stx-color-mode', 'dark')
    g.window.__STX_COLOR_MODE__.sync()
    expect(rootState()).toEqual({ class: 'dark', theme: 'dark' })
  })

  it('announces a change so every useColorMode follows it', () => {
    runBootScript(generateColorModeBootScript({}))
    const cm = g.window.stx.useColorMode()
    const seen: string[] = []
    cm.subscribe((mode: string) => seen.push(mode))
    switchSystem(true)
    expect(cm.mode).toBe('dark')
    expect(seen).toEqual(['dark'])
  })

  it('adds no listener of its own to the system when the boot watches', () => {
    runBootScript(generateColorModeBootScript({}))
    const before = schemeListeners.length
    g.window.stx.useColorMode()
    g.window.stx.useColorMode()
    expect(schemeListeners.length).toBe(before)
  })

  it('tells the other instances about a choice made in one', () => {
    runBootScript(generateColorModeBootScript({}))
    const settings = g.window.stx.useColorMode()
    const nav = g.window.stx.useColorMode()
    settings.set('dark')
    expect(root().classList.contains('dark')).toBe(true)
    expect(nav.mode).toBe('dark')
    expect(nav.preference).toBe('dark')
    expect(store.getItem('stx-color-mode')).toBe('dark')
  })

  it('keeps its own listeners when called with a storage key the boot does not watch', () => {
    runBootScript(generateColorModeBootScript({}))
    const before = schemeListeners.length
    g.window.stx.useColorMode({ storageKey: 'other' })
    expect(schemeListeners.length).toBe(before + 1)
  })

  it('runs once per document: a second run re-syncs instead of listening twice', () => {
    runBootScript(generateColorModeBootScript({}))
    const listening = schemeListeners.length
    systemPrefersDark = true
    runBootScript(generateColorModeBootScript({}))
    expect(schemeListeners.length).toBe(listening)
    expect(root().classList.contains('dark')).toBe(true)
  })
})

