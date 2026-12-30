/**
 * The generated stylesheet split into one shared sheet and a small one per page
 * (stacksjs/stx#2230), without changing which rule wins anywhere.
 */
import { describe, expect, it } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  describeCssRule,
  diagnoseCssOrderConflict,
  diagnoseSharedCssFailure,
  formatNamedCssGroupFallback,
  type NamedCssGroupFallback,
  planCssRemainder,
  planSharedCss,
  propertyFamilies,
  shareGeneratedCss,
  sharedThreshold,
  splitTopLevelCss,
} from '../../src/build-share-css'

describe('splitTopLevelCss', () => {
  it('reads rules, at-rule blocks and statements in order, with nested braces and strings', () => {
    const css = `@layer a, b;\n:root { --x: "}"; }\n/* note */\n.p-4 { padding: 1rem; }\n@media (min-width: 768px) { .md\\:p-8 { padding: 2rem; } }\n.c::before { content: '{'; }`
    expect(splitTopLevelCss(css)).toEqual([
      '@layer a, b;',
      ':root { --x: "}"; }',
      '/* note */\n.p-4 { padding: 1rem; }',
      '@media (min-width: 768px) { .md\\:p-8 { padding: 2rem; } }',
      `.c::before { content: '{'; }`,
    ])
  })
})

describe('propertyFamilies', () => {
  it('puts a shorthand with its longhands', () => {
    expect([...propertyFamilies('.px-2 { padding-left: .5rem; padding-right: .5rem; }')]).toEqual(['padding'])
    expect([...propertyFamilies('.inset-0 { inset: 0; }')]).toEqual(['inset'])
    expect([...propertyFamilies('.top-0 { top: 0; }')]).toEqual(['inset'])
    expect([...propertyFamilies('.leading-6 { line-height: 1.5rem; }')]).toEqual(['font'])
    expect([...propertyFamilies('.gap-x-2 { column-gap: .5rem; }')]).toEqual(['gap'])
    expect([...propertyFamilies('.a { -webkit-backdrop-filter: blur(2px); backdrop-filter: blur(2px); }')]).toEqual(['backdrop'])
  })

  it('keeps custom properties apart, reads inside media, and takes all as everything', () => {
    expect([...propertyFamilies('@media (min-width: 768px) { .md\\:x { --tw-x: 1; transform: translateX(var(--tw-x)); } }')]).toEqual(['--tw-x', 'transform'])
    expect([...propertyFamilies('.reset { all: unset; }')]).toEqual(['*'])
    expect([...propertyFamilies('@layer a, b;')]).toEqual([])
  })
})

describe('planSharedCss', () => {
  const base = ':root { --c: red; }'
  it('shares what enough pages carry and keeps the rest on the page', () => {
    const plan = planSharedCss([[base, '.flex { display: flex; }', '.a { color: red; }'], [base, '.flex { display: flex; }', '.b { margin: 0; }']], 2)!
    expect(plan.shared).toEqual([base, '.flex { display: flex; }'])
    expect(plan.pages).toEqual([['.a { color: red; }'], ['.b { margin: 0; }']])
  })

  it('repeats a shared rule after a page rule it competes with, and what competes with that', () => {
    const p4 = '.p-4 { padding: 1rem; }'
    const px = '.px-2 { padding-left: .5rem; }'
    const md = '@media (min-width: 768px) { .md\\:p-8 { padding: 2rem; } }'
    const color = '.text-red { color: red; }'
    const plan = planSharedCss([[base, p4, px, color, md], [base, px, color, md], [base, px, color, md]], 2)!
    expect(plan.shared).toEqual([base, px, color, md])
    // p-4 is the first page's own; px-2 and md:p-8 come after it and touch
    // padding, so they come after it again. text-red competes with nothing.
    expect(plan.pages[0]).toEqual([p4, px, md])
    expect(plan.pages[1]).toEqual([])
  })

  it('refuses what it cannot split safely', () => {
    expect(planSharedCss([[base]])).toBeNull()
    expect(planSharedCss([['@import url(x.css);', base], [base]], 2)).toBeNull()
    expect(planSharedCss([['.a{}', '.b{}'], ['.b{}', '.a{}']], 2), 'pages disagree on the order').toBeNull()
    expect(planSharedCss([['.a{}'], ['.b{}']], 2), 'nothing in common').toBeNull()
  })

  it('keeps rules used by only some routes out of the default shared sheet', () => {
    const settings = '.settings { display: grid; }'
    const charts = '.chart { min-height: 240px; }'
    const plans = [[base, settings, charts], [base, charts], [base, settings], [base]]
    const plan = planSharedCss(plans)
    expect(plan?.shared).toEqual([base])
    expect(plan?.pages).toEqual([[settings, charts], [charts], [settings], []])
    expect(sharedThreshold(12)).toBe(12)
    expect(sharedThreshold(1)).toBe(2)
    // A named group can still share the union when the site opts into it.
    expect(planSharedCss(plans, 1)?.shared).toEqual([base, settings, charts])
  })

  it('deduplicates inner rules across matching @media and @supports blocks while preserving order (#2374)', () => {
    const page1 = splitTopLevelCss(`
      :root { --c: red; }
      @media (min-width: 640px) { .sm\\:p-6 { padding: 1.5rem; } .sm\\:gap-4 { gap: 1rem; } }
      @media (min-width: 1024px) { .lg\\:block { display: block; } .lg\\:flex { display: flex; } }
      @supports (color: lab(0% 0 0)) { .a { color: lab(50% 20 10); } .b { color: lab(40% 10 5); } }
    `)
    const page2 = splitTopLevelCss(`
      :root { --c: red; }
      @media (min-width: 640px) { .sm\\:p-6 { padding: 1.5rem; } .sm\\:px-8 { padding-left: 2rem; } }
      @media (min-width: 1024px) { .lg\\:block { display: block; } .lg\\:inline { display: inline; } }
      @supports (color: lab(0% 0 0)) { .a { color: lab(50% 20 10); } .c { color: lab(30% 5 2); } }
    `)
    const page3 = splitTopLevelCss(`
      :root { --c: red; }
      @media (min-width: 640px) { .sm\\:mt-2 { margin-top: .5rem; } }
      @media (min-width: 1024px) { .lg\\:size-8 { width: 2rem; height: 2rem; } }
    `)

    const groupPlan = planSharedCss([page1, page2, page3], 1)!
    expect(groupPlan).not.toBeNull()
    const merged = groupPlan.shared.join('\n')
    expect(merged.match(/@media \(min-width: 640px\)/g)).toHaveLength(1)
    expect(merged.match(/@media \(min-width: 1024px\)/g)).toHaveLength(1)
    expect(merged.match(/@supports \(color: lab\(0% 0 0\)\)/g)).toHaveLength(1)
    expect(merged.match(/\.sm\\:p-6/g)).toHaveLength(1)
    expect(merged.match(/\.lg\\:block/g)).toHaveLength(1)
    expect(merged.match(/\.a \{/g)).toHaveLength(1)
    // Order between breakpoints stays intact: 640px before 1024px
    expect(merged.indexOf('@media (min-width: 640px)')).toBeLessThan(merged.indexOf('@media (min-width: 1024px)'))

    // Automatic sharing (threshold = 2) also shares overlapping rules inside @media
    const splitPlan = planSharedCss([page1, page2], 2)!
    expect(splitPlan).not.toBeNull()
    const sharedCss = splitPlan.shared.join('\n')
    expect(sharedCss).toContain('.sm\\:p-6')
    expect(sharedCss).toContain('.lg\\:block')
    expect(sharedCss).not.toContain('.sm\\:gap-4')
    expect(splitPlan.pages[0]!.join('\n')).not.toContain('.sm\\:p-6')
    expect(splitPlan.pages[1]!.join('\n')).not.toContain('.sm\\:p-6')

    // Live remainder matching understands subsets inside merged @media blocks
    expect(planCssRemainder(groupPlan.shared, page2)).toEqual([])
  })

  it('preserves cascade order when an intervening rule separates two blocks of the same @media query (#2374)', () => {
    const p1 = splitTopLevelCss(`
      @media (min-width: 640px) { .a { color: red; } }
      .mid { color: green; }
      @media (min-width: 640px) { .b { color: blue; } }
    `)
    const p2 = splitTopLevelCss(`
      @media (min-width: 640px) { .a { color: red; } }
      .mid { color: green; }
    `)
    const plan = planSharedCss([p1, p2], 1)!
    const joined = plan.shared.join('\n')
    expect(joined.indexOf('.a { color: red; }')).toBeLessThan(joined.indexOf('.mid { color: green; }'))
    expect(joined.indexOf('.mid { color: green; }')).toBeLessThan(joined.indexOf('.b { color: blue; }'))
  })

  /*
   * The invariant, over random sites: on every page, any two rules that can
   * compete (they share a property family) end up with the later one in
   * canonical order last, counting the shared sheet first and the page's
   * after it, exactly as the browser applies them.
   */
  it('never changes which of two competing rules a page applies last', () => {
    const families = ['padding', 'color', 'display', 'margin', 'gap']
    let seed = 7
    const random = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648
    for (let round = 0; round < 300; round++) {
      const canonical = Array.from({ length: 12 }, (_, i) => `.r${round}-${i} { ${families[Math.floor(random() * families.length)]}: ${i}; }`)
      const pages = Array.from({ length: 2 + Math.floor(random() * 5) }, () => canonical.filter(() => random() < 0.6))
      const plan = planSharedCss(pages, 2)
      if (!plan) continue
      pages.forEach((page, index) => {
        const applied = [...plan.shared, ...plan.pages[index]!]
        const lastAt = (rule: string) => applied.lastIndexOf(rule)
        for (let a = 0; a < page.length; a++) {
          for (let b = a + 1; b < page.length; b++) {
            const [x, y] = [page[a]!, page[b]!]
            const shared = [...propertyFamilies(x)].some(f => propertyFamilies(y).has(f))
            if (shared) expect(lastAt(x) < lastAt(y), `${x} before ${y}`).toBe(true)
          }
        }
        for (const rule of page) expect(applied).toContain(rule)
      })
    }
  })
})

describe('planCssRemainder', () => {
  const color = '.probe { color: blue; }'
  const left = '.probe { padding-left: 6px; }'
  const padding = '.private { padding: 2px; }'
  const base = [color, left]

  it('keeps live rules and reasserts subsequent overlapping known rules', () => {
    expect(planCssRemainder(base, [color, padding, left])).toEqual([padding, left])
    expect(planCssRemainder(base, [left])).toEqual([])
  })

  it('falls back when rules cannot safely follow the public base', () => {
    expect(planCssRemainder(base, [left, color])).toBeNull()
    expect(planCssRemainder(base, [padding])).toBeNull()
    expect(planCssRemainder(base, [color, '/* note */ @layer reset, theme;'])).toBeNull()
  })
})

describe('named CSS group conflict diagnostics (#2314)', () => {
  it('describes rules concisely and pinpoints 2-page, 3-page, and single-page duplicate cycles', () => {
    expect(describeCssRule('/* banner */\n@keyframes pulse { 50% { opacity: .5; } }')).toBe('@keyframes pulse')
    expect(describeCssRule('.workspace-skeleton-line { height: 1rem; }')).toBe('.workspace-skeleton-line')

    // Direct 2-page rule-order inversion
    const swap = diagnoseCssOrderConflict(
      [
        ['.a { color: red; }', '.b { color: blue; }'],
        ['.b { color: blue; }', '.a { color: red; }'],
      ],
      ['campaigns.html', 'settings.html'],
    )
    expect(swap).not.toBeNull()
    expect(swap!.kind).toBe('cycle')
    expect(swap!.pages).toEqual(['campaigns.html', 'settings.html'])
    expect(swap!.rules).toContain('.a')
    expect(swap!.rules).toContain('.b')
    expect(swap!.message).toContain('campaigns.html')
    expect(swap!.message).toContain('settings.html')
    expect(swap!.message).toContain('`.a`')
    expect(swap!.message).toContain('`.b`')

    // 3-page cycle A -> B -> C -> A
    const triple = diagnoseCssOrderConflict(
      [
        ['.a { color: red; }', '.b { color: blue; }'],
        ['.b { color: blue; }', '.c { color: green; }'],
        ['.c { color: green; }', '.a { color: red; }'],
      ],
      ['one.html', 'two.html', 'three.html'],
    )
    expect(triple).not.toBeNull()
    expect(triple!.kind).toBe('cycle')
    expect(triple!.edges.length).toBe(3)
    expect(triple!.pages).toEqual(['one.html', 'two.html', 'three.html'])

    // Single-page duplicate rule (the #2314 duplicate `@keyframes pulse` shape)
    const dup = diagnoseCssOrderConflict(
      [
        ['@keyframes pulse { 50% { opacity: .5; } }', '.btn { display: flex; }', '@keyframes pulse { 50% { opacity: .5; } }'],
        ['.btn { display: flex; }', '@keyframes pulse { 50% { opacity: .5; } }'],
      ],
      ['campaigns.html', 'settings.html'],
    )
    expect(dup).not.toBeNull()
    expect(dup!.kind).toBe('duplicate')
    expect(dup!.pages).toEqual(['campaigns.html'])
    expect(dup!.rules).toEqual(['@keyframes pulse'])
    expect(dup!.message).toContain('campaigns.html')
    expect(dup!.message).toContain('@keyframes pulse')

    // Cleanly mergeable sequences return null
    expect(diagnoseCssOrderConflict([['.a{}', '.b{}'], ['.b{}', '.c{}']], ['a.html', 'b.html'])).toBeNull()
  })

  it('reports non-shareable @import and rule-order conflicts in diagnoseSharedCssFailure and shareGeneratedCss', () => {
    const importFailure = diagnoseSharedCssFailure(
      [['@import url("x.css");', '.a { color: red; }'], ['.a { color: red; }']],
      ['one.html', 'two.html'],
      1,
    )
    expect(importFailure).not.toBeNull()
    expect(importFailure!.pages).toEqual(['one.html'])
    expect(importFailure!.reason).toContain('@import')

    const dir = mkdtempSync(join(tmpdir(), 'stx-share-css-diag-'))
    try {
      const groupMeta = '<meta name="stx-css-group" content="workspace">'
      writeFileSync(join(dir, 'campaigns.html'), `<!doctype html><html><head>${groupMeta}<style data-css="generated">.a { color: red; } .b { color: blue; }</style></head><body></body></html>`)
      writeFileSync(join(dir, 'settings.html'), `<!doctype html><html><head>${groupMeta}<style data-css="generated">.b { color: blue; } .a { color: red; }</style></head><body></body></html>`)
      // Unmarked default pages with conflicting order must NOT emit a named-group diagnostic
      writeFileSync(join(dir, 'plain1.html'), `<!doctype html><html><head><style data-css="generated">.x { color: red; } .y { color: blue; }</style></head><body></body></html>`)
      writeFileSync(join(dir, 'plain2.html'), `<!doctype html><html><head><style data-css="generated">.y { color: blue; } .x { color: red; }</style></head><body></body></html>`)

      const fallbacks: NamedCssGroupFallback[] = []
      const res = shareGeneratedCss(dir, undefined, fb => fallbacks.push(fb))
      expect(res.pages).toBe(0)
      expect(fallbacks).toHaveLength(1)
      expect(fallbacks[0]!.group).toBe('workspace')
      expect(fallbacks[0]!.pages).toEqual(['campaigns.html', 'settings.html'])
      expect(formatNamedCssGroupFallback(fallbacks[0]!)).toContain('group "workspace"')
      expect(formatNamedCssGroupFallback(fallbacks[0]!)).toContain('campaigns.html')
      expect(formatNamedCssGroupFallback(fallbacks[0]!)).toContain('settings.html')
    }
    finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('minifies shared and remainder stylesheets and deduplicates icon mask URIs (#2381)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'stx-share-css-minify-'))
    try {
      const sharedIconUrl = 'url("data:image/svg+xml;utf8,%3Csvg xmlns=\'http://www.w3.org/2000/svg\' viewBox=\'0 0 24 24\'%3E%3Cpath d=\'M2 2\'/%3E%3C/svg%3E")'
      const sharedCss = `
        /* Generated utility layer */
        :root {
          --bg: #ffffff;
        }
        .i-test-lock {
          display: inline-block;
          -webkit-mask: ${sharedIconUrl} no-repeat;
          mask: ${sharedIconUrl} no-repeat;
        }
      `
      const loginOnly = `
        /* Login only */
        .max-w-sm {
          max-width: 24rem;
        }
      `
      const signupOnly = `
        /* Signup only */
        .max-w-md {
          max-width: 28rem;
        }
      `
      writeFileSync(join(dir, 'login.html'), `<!doctype html><html><head><style data-css="generated">${sharedCss}\n${loginOnly}</style></head><body></body></html>`)
      writeFileSync(join(dir, 'signup.html'), `<!doctype html><html><head><style data-css="generated">${sharedCss}\n${signupOnly}</style></head><body></body></html>`)

      const res = shareGeneratedCss(dir)
      expect(res.pages).toBe(2)
      expect(res.shared).toBeDefined()

      const emittedShared = readFileSync(join(dir, '_stx', res.shared!), 'utf8')
      expect(emittedShared).not.toContain('/* Generated utility layer */')
      expect(emittedShared).not.toContain('\n')
      expect(emittedShared).toContain(':root{--bg:#ffffff}')
      expect(emittedShared).toContain(`--stx-icon:${sharedIconUrl};-webkit-mask:var(--stx-icon) no-repeat;mask:var(--stx-icon) no-repeat`)
      expect(emittedShared.split('data:image/svg+xml').length - 1).toBe(1)

      const loginHtml = readFileSync(join(dir, 'login.html'), 'utf8')
      expect(loginHtml).toContain('<style data-css="generated">.max-w-sm{max-width:24rem}</style>')
      expect(loginHtml).not.toContain('/* Login only */')
    }
    finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
