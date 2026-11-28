import { expect, test } from 'bun:test'
import { getServeModuleBundle } from '../../src/caching'
import { getCssServeAsset } from '../../src/dev-server/serve-css-assets'
import { prepareServePageAssets } from '../../src/serve-page-assets'

test('SSR setup and island chunks use the native served-asset registry', () => {
  const html = '<html><head><style stx-inline>.critical{color:red}</style><script data-stx-appearance-bootstrap>preferences()</script><script data-stx-runtime src="/_stx/runtime.12345678.js"></script></head><body><div data-stx-scope="island" stx-hydrate="visible">SSR content</div><script type="stx/island" data-stx-island="island">window.islandReady=true;</script><script data-stx-scoped>window.setupReady=true;</script></body></html>'
  const output = prepareServePageAssets(html)
  expect(output).toContain('<style stx-inline>.critical{color:red}</style>')
  expect(output).toContain('<script data-stx-appearance-bootstrap>preferences()</script>')
  expect(output).toContain('src="/_stx/runtime.12345678.js" defer')
  expect(output).toContain('SSR content')
  expect(output).toContain('rel="prefetch"')
  const hashes = [...output.matchAll(/(?:src|data-stx-src)="\/_stx\/modules\.([a-f0-9]{16})\.js"/g)].map(match => match[1]!)
  const code = hashes.map(hash => getServeModuleBundle(hash)).join('\n')
  expect(code).toContain('window.islandReady')
  expect(code).toContain('window.setupReady')
  expect(prepareServePageAssets(output)).toBe(output)
})

test('SSR keeps marked styles inline when the CSP only permits inline styles', () => {
  const html = '<style data-stx-public-style>.setting{color:green}</style>'
  const csp = { enabled: true, useHashes: true, directives: { 'style-src-elem': ["'none'"], 'style-src': ["'self'"] } }
  expect(prepareServePageAssets(html, csp)).toBe(html)
})

test('SSR links public styles in order and preserves document-specific styles', () => {
  const base = '@font-face{font-family:Local;src:url(/fonts/local.woff2)}'
  const controls = '.setting{color:green}'
  const unmarked = '<style>.setting{color:red}</style>'
  const relative = '<style data-stx-public-style>.setting{background:url(icons/copy.png)}</style>'
  const conditional = '<template x-if="show"><style data-stx-public-style>.setting{color:blue}</style></template>'
  const withMedia = '<style data-stx-public-style media="print">.setting{color:black}</style>'
  const output = prepareServePageAssets(`<style data-stx-public-style>${base}</style>${unmarked}<style data-native-exclude data-stx-public-style>${controls}</style>${relative}${conditional}${withMedia}`)
  const assets = [...output.matchAll(/href="\/_stx\/css\.([a-f0-9]{16})\.css"/g)]
  expect(assets.map(match => getCssServeAsset(match[1]!))).toEqual([base, controls])
  expect(assets[0]!.index).toBeLessThan(output.indexOf(unmarked))
  expect(assets[1]!.index).toBeGreaterThan(output.indexOf(unmarked))
  expect(output).toContain(relative)
  expect(output).toContain(conditional)
  expect(output).toContain(withMedia)
  expect(prepareServePageAssets(output)).toBe(output)
})

