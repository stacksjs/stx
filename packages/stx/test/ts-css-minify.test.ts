import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'
import { dedupeIconMaskUrls, generateCss, minifyCssText } from '../src/dev-server/ts-css'
import { mergeCssConfig } from '../src/ts-css-config'

describe('minifyCssText', () => {
  it('strips comments and redundant whitespace while keeping valid CSS syntax', () => {
    const input = `
      /* stx role tokens — generated */
      :root {
        --bg: #f1ecdd;
        --muted: #5c5446;
      }

      @media (min-width: 640px) {
        .sm\\:grid {
          display: grid;
          width: calc( 100% - 1rem );
        }
      }

      html.dark:not(.marketing) body {
        color: var(--ink);
      }

      .a :hover {
        content: "a { b } /* keep */";
      }

      .empty-var {
        --tw-empty: ;
        color: red;
      }
    `

    const output = minifyCssText(input)
    expect(output).not.toContain('/* stx role tokens')
    expect(output).toContain(':root{--bg:#f1ecdd;--muted:#5c5446}')
    expect(output).toContain('@media (min-width:640px){.sm\\:grid{display:grid;width:calc(100% - 1rem)}}')
    expect(output).toContain('html.dark:not(.marketing) body{color:var(--ink)}')
    expect(output).toContain('.a :hover{content:"a { b } /* keep */"}')
    expect(output).toContain('.empty-var{--tw-empty: ;color:red}')
  })

  it('deduplicates repeated -webkit-mask and mask SVG data URIs via --stx-icon (#2381)', () => {
    const svgUrl = 'url("data:image/svg+xml;utf8,%3Csvg xmlns=\'http://www.w3.org/2000/svg\' viewBox=\'0 0 24 24\'%3E%3Cpath d=\'M1 1\'/%3E%3C/svg%3E")'
    const input = `
      .i-test-home {
        display: inline-block;
        width: 1em;
        height: 1em;
        background-color: currentColor;
        -webkit-mask: ${svgUrl} no-repeat;
        mask: ${svgUrl} no-repeat;
        -webkit-mask-size: 100% 100%;
        mask-size: 100% 100%;
      }
      @media (min-width: 640px) {
        .sm\\:i-test-gear {
          -webkit-mask-image: ${svgUrl};
          mask-image: ${svgUrl};
        }
      }
      .different-masks {
        -webkit-mask: url("data:image/svg+xml;utf8,%3Csvg%3E1%3C/svg%3E") no-repeat;
        mask: url("data:image/svg+xml;utf8,%3Csvg%3E2%3C/svg%3E") no-repeat;
      }
    `

    const deduped = dedupeIconMaskUrls(input)
    // Idempotent when called twice
    expect(dedupeIconMaskUrls(deduped)).toBe(deduped)

    const minified = minifyCssText(input)
    expect(minified).toContain(`--stx-icon:${svgUrl};-webkit-mask:var(--stx-icon) no-repeat;mask:var(--stx-icon) no-repeat`)
    expect(minified).toContain(`--stx-icon:${svgUrl};-webkit-mask-image:var(--stx-icon);mask-image:var(--stx-icon)`)
    // Original SVG URI now appears once per icon rule (2 total, down from 4)
    expect(minified.split('data:image/svg+xml;utf8,%3Csvg xmlns').length - 1).toBe(2)
    // Mismatched masks stay untouched
    expect(minified).toContain('.different-masks{-webkit-mask:url("data:image/svg+xml;utf8,%3Csvg%3E1%3C/svg%3E") no-repeat;mask:url("data:image/svg+xml;utf8,%3Csvg%3E2%3C/svg%3E") no-repeat}')
  })

  it('hoists shared :where() icon mask base rules, tail-groups sorted icon vars, and preserves variant cascade (#2403)', () => {
    const svgA = 'url("data:image/svg+xml;utf8,%3Csvg xmlns=\'http://www.w3.org/2000/svg\' viewBox=\'0 0 24 24\' width=\'24\' height=\'24\'%3E%3Cpath d=\'M1 1h22\'/%3E%3C/svg%3E")'
    const svgB = 'url("data:image/svg+xml;utf8,%3Csvg xmlns=\'http://www.w3.org/2000/svg\' viewBox=\'0 0 24 24\' width=\'24\' height=\'24\'%3E%3Cpath d=\'M2 2h20\'/%3E%3C/svg%3E")'
    const svgC = 'url("data:image/svg+xml;utf8,%3Csvg xmlns=\'http://www.w3.org/2000/svg\' viewBox=\'0 0 24 24\' width=\'24\' height=\'24\'%3E%3Cpath d=\'M3 3h18\'/%3E%3C/svg%3E")'
    const svgDark = 'url("data:image/svg+xml;utf8,%3Csvg xmlns=\'http://www.w3.org/2000/svg\' viewBox=\'0 0 24 24\' width=\'24\' height=\'24\'%3E%3Cpath d=\'M4 4h16\'/%3E%3C/svg%3E")'
    const svgHover = 'url("data:image/svg+xml;utf8,%3Csvg xmlns=\'http://www.w3.org/2000/svg\' viewBox=\'0 0 24 24\' width=\'24\' height=\'24\'%3E%3Cpath d=\'M5 5h14\'/%3E%3C/svg%3E")'
    const svgSm = 'url("data:image/svg+xml;utf8,%3Csvg xmlns=\'http://www.w3.org/2000/svg\' viewBox=\'0 0 24 24\' width=\'24\' height=\'24\'%3E%3Cpath d=\'M6 6h12\'/%3E%3C/svg%3E")'

    const iconRule = (selector: string, url: string) => `${selector} {
      display: inline-block;
      width: 1em;
      height: 1em;
      background-color: currentColor;
      -webkit-mask: ${url} no-repeat;
      mask: ${url} no-repeat;
      -webkit-mask-size: 100% 100%;
      mask-size: 100% 100%;
      vertical-align: -0.125em;
    }`

    const input = `
      .flex { display: flex; }
      ${iconRule(':where(.dark .dark\\:i-test-alpha)', svgDark)}
      ${iconRule(':where(.i-test-zeta)', svgC)}
      .p-4 { padding: 1rem; }
      ${iconRule(':where(.hover\\:i-test-zeta:hover)', svgHover)}
      ${iconRule(':where(.i-test-alpha)', svgA)}
      .w-5 { width: 1.25rem; }
      ${iconRule(':where(.i-test-mid)', svgB)}
      .h-5 { height: 1.25rem; }
      @media (min-width: 640px) {
        ${iconRule(':where(.sm\\:i-test-mid)', svgSm)}
      }
    `

    const deduped = dedupeIconMaskUrls(input)
    expect(dedupeIconMaskUrls(deduped)).toBe(deduped)

    const minified = minifyCssText(input)
    expect(minifyCssText(minified)).toBe(minified)
    expect(dedupeIconMaskUrls(minified)).toBe(minified)

    // Redundant width/height matching viewBox is stripped everywhere (top-level and @media)
    expect(minified).not.toContain('width=\'24\'')
    expect(minified).not.toContain('height=\'24\'')
    expect(minified).toContain('viewBox=\'0 0 24 24\'%3E')

    // Shared top-level base declarations are hoisted once into a single :where(...) rule
    const expectedHoistedBase = ':where(.i-test-alpha,.i-test-mid,.i-test-zeta,.dark .dark\\:i-test-alpha,.hover\\:i-test-zeta:hover){display:inline-block;width:1em;height:1em;background-color:currentColor;-webkit-mask:var(--stx-icon) no-repeat;mask:var(--stx-icon) no-repeat;-webkit-mask-size:100% 100%;mask-size:100% 100%;vertical-align:-0.125em}'
    expect(minified).toContain(expectedHoistedBase)
    // Only 2 occurrences of -webkit-mask-size:100% 100% remain (1 hoisted top-level + 1 nested @media)
    expect(minified.split('-webkit-mask-size:100% 100%').length - 1).toBe(2)

    // Regular utility rules and @media precede the tail-grouped hoisted icon block
    const hoistedAt = minified.indexOf(expectedHoistedBase)
    expect(minified.indexOf('.flex{display:flex}')).toBeLessThan(hoistedAt)
    expect(minified.indexOf('.p-4{padding:1rem}')).toBeLessThan(hoistedAt)
    expect(minified.indexOf('.w-5{width:1.25rem}')).toBeLessThan(hoistedAt)
    expect(minified.indexOf('.h-5{height:1.25rem}')).toBeLessThan(hoistedAt)
    expect(minified.indexOf('@media (min-width:640px)')).toBeLessThan(hoistedAt)

    // Plain :where(.i-...) vars are sorted alphabetically at the tail, followed by variants in original order
    const alphaAt = minified.indexOf(':where(.i-test-alpha){--stx-icon:')
    const midAt = minified.indexOf(':where(.i-test-mid){--stx-icon:')
    const zetaAt = minified.indexOf(':where(.i-test-zeta){--stx-icon:')
    const darkAt = minified.indexOf(':where(.dark .dark\\:i-test-alpha){--stx-icon:')
    const hoverAt = minified.indexOf(':where(.hover\\:i-test-zeta:hover){--stx-icon:')
    expect(hoistedAt).toBeLessThan(alphaAt)
    expect(alphaAt).toBeLessThan(midAt)
    expect(midAt).toBeLessThan(zetaAt)
    expect(zetaAt).toBeLessThan(darkAt)
    expect(darkAt).toBeLessThan(hoverAt)
  })

  it('strips only redundant SVG width/height matching viewBox and preserves inner elements (#2403)', () => {
    const redundant = 'url("data:image/svg+xml;utf8,%3Csvg xmlns=\'http://www.w3.org/2000/svg\' viewBox=\'0 0 24 24\' width=\'24\' height=\'24\'%3E%3Crect width=\'24\' height=\'24\'/%3E%3C/svg%3E")'
    const mismatched = 'url("data:image/svg+xml;utf8,%3Csvg xmlns=\'http://www.w3.org/2000/svg\' viewBox=\'0 0 24 24\' width=\'16\' height=\'16\'%3E%3Cpath d=\'M0 0\'/%3E%3C/svg%3E")'
    const unitWidth = 'url("data:image/svg+xml;utf8,%3Csvg xmlns=\'http://www.w3.org/2000/svg\' viewBox=\'0 0 24 24\' width=\'1em\' height=\'1em\'%3E%3Cpath d=\'M0 0\'/%3E%3C/svg%3E")'

    const input = `
      :where(.i-a){-webkit-mask:${redundant} no-repeat;mask:${redundant} no-repeat}
      :where(.i-b){-webkit-mask:${mismatched} no-repeat;mask:${mismatched} no-repeat}
      :where(.i-c){-webkit-mask:${unitWidth} no-repeat;mask:${unitWidth} no-repeat}
    `
    const out = minifyCssText(input)
    // Outer <svg> redundant width/height stripped, inner <rect width='24' height='24'/> preserved
    expect(out).toContain(':where(.i-a){--stx-icon:url("data:image/svg+xml;utf8,%3Csvg xmlns=\'http://www.w3.org/2000/svg\' viewBox=\'0 0 24 24\'%3E%3Crect width=\'24\' height=\'24\'/%3E%3C/svg%3E")}')
    // Non-matching numeric width/height and unit-based width/height preserved
    expect(out).toContain(`:where(.i-b){--stx-icon:${mismatched}}`)
    expect(out).toContain(`:where(.i-c){--stx-icon:${unitWidth}}`)
  })

  it('merges already-hoisted sheets even when Bun.build reordered declarations (#2403)', () => {
    const svgA = 'url("data:image/svg+xml;utf8,%3Csvg xmlns=\'http://www.w3.org/2000/svg\' viewBox=\'0 0 24 24\'%3E%3Cpath d=\'M1 1\'/%3E%3C/svg%3E")'
    const svgB = 'url("data:image/svg+xml;utf8,%3Csvg xmlns=\'http://www.w3.org/2000/svg\' viewBox=\'0 0 24 24\'%3E%3Cpath d=\'M2 2\'/%3E%3C/svg%3E")'
    const svgC = 'url("data:image/svg+xml;utf8,%3Csvg xmlns=\'http://www.w3.org/2000/svg\' viewBox=\'0 0 24 24\'%3E%3Cpath d=\'M3 3\'/%3E%3C/svg%3E")'

    // Sheet 1 uses Bun.build declaration ordering (`-.125em`, `var(--stx-icon)no-repeat`)
    const sheet1 = `.p-2{padding:.5rem}:where(.i-a,.i-b){display:inline-block;-webkit-mask:var(--stx-icon)no-repeat;mask:var(--stx-icon)no-repeat;-webkit-mask-size:100% 100%;mask-size:100% 100%;vertical-align:-.125em;background-color:currentColor;width:1em;height:1em}:where(.i-a){--stx-icon:${svgA}}:where(.i-b){--stx-icon:${svgB}}`
    // Sheet 2 uses ts-css ordering with an overlapping icon and a new icon
    const sheet2 = `.p-4{padding:1rem}:where(.i-b,.i-c){display:inline-block;width:1em;height:1em;background-color:currentColor;-webkit-mask:var(--stx-icon) no-repeat;mask:var(--stx-icon) no-repeat;-webkit-mask-size:100% 100%;mask-size:100% 100%;vertical-align:-0.125em}:where(.i-b){--stx-icon:${svgB}}:where(.i-c){--stx-icon:${svgC}}`

    const merged = dedupeIconMaskUrls(`${sheet1}${sheet2}`)
    expect(dedupeIconMaskUrls(merged)).toBe(merged)
    expect(merged.split('-webkit-mask-size:100% 100%').length - 1).toBe(1)
    expect(merged).toContain(':where(.i-a,.i-b,.i-c){')
    expect(merged.split(':where(.i-b){--stx-icon:').length - 1).toBe(1)
    expect(merged.indexOf('.p-4{padding:1rem}')).toBeLessThan(merged.indexOf(':where(.i-a,.i-b,.i-c){'))
  })

  it('shrinks real multi-icon stylesheets in both raw and gzip size while preserving every icon rule (#2403)', async () => {
    const f7Path = join(process.cwd(), 'node_modules/@iconify-json/f7/icons.json')
    const f7 = JSON.parse(readFileSync(f7Path, 'utf8')) as { icons: Record<string, unknown> }
    const iconNames = Object.keys(f7.icons).slice(0, 60)
    const html = `<div class="${iconNames.map(name => `i-f7-${name}`).join(' ')} flex grid gap-4 p-4 text-sm w-5 h-5"></div>`

    const raw = await generateCss(html, process.cwd())
    const optimized = minifyCssText(raw)

    // Compare against a naive per-rule --stx-icon baseline (without hoisting, tail-grouping, or width/height stripping)
    const naivePerRule = raw.replace(
      /-webkit-mask:\s*(url\("data:image\/svg\+xml;[^"]+"\))\s*no-repeat;\s*mask:\s*\1\s*no-repeat;/g,
      '--stx-icon:$1;-webkit-mask:var(--stx-icon) no-repeat;mask:var(--stx-icon) no-repeat;',
    ).replace(/\s+/g, ' ')

    expect(optimized.length).toBeLessThan(naivePerRule.length)
    expect(gzipSync(optimized).length).toBeLessThan(gzipSync(naivePerRule).length)
    // All 60 top-level icons share a single hoisted base rule
    expect(optimized.split('-webkit-mask-size:100% 100%').length - 1).toBe(1)
    expect(optimized).not.toContain('width=\'56\'')
    for (const name of iconNames)
      expect(optimized).toContain(`:where(.i-f7-${name}){--stx-icon:`)
  })
})

describe('mergeCssConfig production minify default', () => {
  it('defaults minify to true in production unless explicitly disabled', () => {
    const prevNodeEnv = process.env.NODE_ENV
    const prevAppEnv = process.env.APP_ENV
    try {
      process.env.NODE_ENV = 'production'
      delete process.env.APP_ENV
      expect(mergeCssConfig({}, {}).minify).toBe(true)
      expect(mergeCssConfig({}, { minify: false }).minify).toBe(false)

      process.env.NODE_ENV = 'development'
      expect(mergeCssConfig({}, {}).minify).toBe(false)
      expect(mergeCssConfig({}, { minify: true }).minify).toBe(true)
    }
    finally {
      if (prevNodeEnv === undefined) delete process.env.NODE_ENV
      else process.env.NODE_ENV = prevNodeEnv
      if (prevAppEnv === undefined) delete process.env.APP_ENV
      else process.env.APP_ENV = prevAppEnv
    }
  })
})
