/**
 * `useRoute()` answers where the page is and moves to an anchor on it, so a
 * template never needs `window.location` (which stx templates may not use):
 * `origin` and `protocol` to build a shareable link or check for a secure
 * context, `href`, and `setHash()` to go to `#menu` the way a link would.
 *
 * Both entry points are exercised: the runtime's `window.stx.useRoute` and the
 * `composables/use-router` module, which a `functions/` file imports.
 */
import { afterEach, beforeAll, describe, expect, it } from 'bun:test'
import { useRoute as moduleUseRoute } from '../../src/composables/use-router'
import { generateSignalsRuntimeDev } from '../../src/signals'

const g = globalThis as any
let realWindow: any
let stx: any

beforeAll(() => {
  // eslint-disable-next-line no-new-func
  new Function(generateSignalsRuntimeDev())()
  realWindow = g.window
  stx = g.window.stx
})

afterEach(() => {
  g.window = realWindow
})

function installWindow(withRuntime: boolean) {
  const replaced: string[] = []
  const location = {
    origin: 'https://tipami.org',
    protocol: 'https:',
    pathname: '/places/kitchen',
    search: '?mode=pickup',
    hash: '',
    get href() { return `${this.origin}${this.pathname}${this.search}${this.hash}` },
    replace(target: string) {
      replaced.push(target)
      this.hash = target.startsWith('#') ? target : ''
    },
  }
  g.window = { ...(withRuntime ? { stx } : {}), location }
  return { location, replaced }
}

for (const [entry, useRoute, withRuntime] of [
  ['runtime', () => stx.useRoute(), true],
  ['module', () => moduleUseRoute(), false],
] as const) {
  describe(`useRoute() from the ${entry}`, () => {
    it('reads the origin, protocol and whole address', () => {
      installWindow(withRuntime)
      const route = useRoute()
      expect(route.origin).toBe('https://tipami.org')
      expect(route.protocol).toBe('https:')
      expect(route.href).toBe('https://tipami.org/places/kitchen?mode=pickup')
      expect(new URL(route.path, route.origin).href).toBe('https://tipami.org/places/kitchen')
    })

    it('goes to an anchor, with or without the #, and can replace the entry instead', () => {
      const { location, replaced } = installWindow(withRuntime)
      const route = useRoute()
      route.setHash('menu')
      expect(location.hash).toBe('menu')
      route.setHash('#reviews')
      expect(location.hash).toBe('reviews')
      route.setHash('reservations', { replace: true })
      expect(replaced).toEqual(['#reservations'])
      route.setHash('', { replace: true })
      expect(replaced.at(-1)).toBe('/places/kitchen?mode=pickup')
    })
  })
}

it('renders on the server with empty location fields and a harmless setHash', () => {
  const saved = g.window
  delete g.window
  try {
    const route = moduleUseRoute()
    expect([route.origin, route.protocol, route.href]).toEqual(['', '', ''])
    expect(() => route.setHash('menu')).not.toThrow()
  }
  finally {
    g.window = saved
  }
})
