import { afterAll, expect, it } from 'bun:test'
import { rmSync, symlinkSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { bundleNamedCssGroups } from '../src/build-css-bundles'
import { planSharedCss, splitTopLevelCss } from '../src/build-share-css'
import { generateCss } from '../src/dev-server/ts-css'
import { normalizeGeneratedKeyframes } from '../src/generated-css-keyframes'
import { createTempDir } from '../src/temp-dir'

const roots: string[] = []
afterAll(() => { for (const root of roots) rmSync(root, { recursive: true, force: true }) })

function app(minify: boolean): string {
  const root = createTempDir('stx-keyframe-order-')
  roots.push(root)
  symlinkSync(path.resolve(import.meta.dir, '../../../node_modules'), path.join(root, 'node_modules'))
  writeFileSync(path.join(root, 'css.config.ts'), `export default {
    minify: ${minify},
    shortcuts: {
      'workspace-skeleton-line': 'h-4 bg-gray-200 rounded motion-safe:animate-pulse',
      'workspace-skeleton-avatar': 'size-10 bg-gray-200 rounded-full motion-safe:animate-pulse',
    },
  }`)
  return root
}

const classes = [
  'workspace-skeleton-line workspace-skeleton-avatar p-4',
  'h-4 bg-gray-200 rounded motion-safe:animate-pulse p-4',
  'workspace-skeleton-line motion-safe:animate-pulse p-4',
]

it('keeps ordinary rules in order and gives animations a stable order across pages', () => {
  const pulse = '@keyframes pulse { 50% { opacity: .5 } }'
  const spin = '@keyframes spin { to { transform: rotate(360deg) } }'
  const shortcut = '.shortcut { opacity: .5 }'
  const utility = '.opacity-100 { opacity: 1 }'
  expect(normalizeGeneratedKeyframes([spin, shortcut, pulse, utility, spin].join('\n')))
    .toBe([shortcut, utility, pulse, spin].join('\n'))
})

it('preserves the winning definition when the same name has different bodies', () => {
  const a = '@keyframes pulse { to { opacity: .5 } }'
  const b = '@keyframes pulse { to { opacity: 1 } }'
  expect(normalizeGeneratedKeyframes([a, b, a].join('\n'))).toBe([b, a].join('\n'))
})

it('leaves nested definitions and competing top-level names in place', () => {
  const pulse = '@keyframes pulse { to { opacity: .5 } }'
  for (const wrapper of ['@layer base', '@media (min-width: 1px)', '@supports (display: grid)']) {
    const nested = `${wrapper} { @keyframes pulse { to { opacity: 1 } } }`
    const css = [pulse, '.shortcut { opacity: .5 }', nested, pulse].join('\n')
    expect(normalizeGeneratedKeyframes(css)).toBe(css)
  }
})

it('retains quoted names, vendor rules, comments and braces in strings', () => {
  const a = '/* animation */ @-webkit-keyframes "pulse" { to { content: "}" } }'
  const b = "@keyframes 'pulse' { to { opacity: .5 } }"
  const rule = '.probe { content: "{" }'
  expect(normalizeGeneratedKeyframes([a, rule, b, a].join('\n'))).toBe([rule, b, a].join('\n'))
  const escaped = '@keyframes p\\75lse { to { opacity: 1 } }'
  expect(normalizeGeneratedKeyframes([b, escaped].join('\n'))).toBe([b, escaped].join('\n'))
})

for (const minify of [false, true]) {
  it(`emits pulse once when shortcuts and utilities both need it (minify=${minify}, #2314)`, async () => {
    const css = await generateCss(`<div class="${classes[2]}"></div>`, app(minify))
    expect(css).toContain('prefers-reduced-motion')
    expect(css.match(/@keyframes pulse\s*\{/g)?.length).toBe(1)
    expect(css.indexOf('.workspace-skeleton-line')).toBeLessThan(css.indexOf('.p-4'))
  })

  it(`bundles shortcut-only, utility-only and mixed pages together (minify=${minify}, #2314)`, async () => {
    const root = app(minify)
    const sheets = await Promise.all(classes.map(value => generateCss(`<div class="${value}"></div>`, root)))
    const plan = planSharedCss(sheets.map(splitTopLevelCss), 1)
    expect(plan).not.toBeNull()
    expect(plan!.pages).toEqual([[], [], []])
    const files = await Promise.all(sheets.map(async (css, index) => {
      const file = path.join(root, `${index}.html`)
      await Bun.write(file, `<html><head><meta name="stx-css-group" content="workspace" data-stx-bundle-styles><style data-css="generated">${css}</style></head><body></body></html>`)
      return file
    }))
    expect(await bundleNamedCssGroups(root, files)).toBe(3)
    const documents = await Promise.all(files.map(file => Bun.file(file).text()))
    const links = documents.map(html => html.match(/href="([^"]+\.css)"/)?.[1])
    expect(links[0]).toBeDefined()
    expect(new Set(links).size).toBe(1)
    const shared = await Bun.file(path.join(root, links[0]!)).text()
    expect(shared.match(/@keyframes pulse\s*\{/g)?.length).toBe(1)
  })
}

it('splits a stylesheet only between its top-level rules', () => {
  const rules = [
    '@charset "utf-8";',
    '/* { ; " */ .a{content:"}\\"{;"}',
    `.b{content:'\\\\'}`,
    '@media print{.c{color:red}.d::after{content:"/* }"}}',
    '.e{background:url(data:image/svg+xml;utf8,x)}',
  ]
  expect(splitTopLevelCss(rules.join('\n'))).toEqual(rules)
  expect(splitTopLevelCss('.a{color:red} .b{content:"open')).toEqual(['.a{color:red}', '.b{content:"open'])
  expect(splitTopLevelCss('.a{color:red}/* open')).toEqual(['.a{color:red}', '/* open'])
  expect(splitTopLevelCss(' ')).toEqual([])
})
