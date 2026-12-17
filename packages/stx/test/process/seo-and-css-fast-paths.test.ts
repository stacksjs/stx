import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { defaultConfig } from '../../src/config'
import { generateCss, getCachedGeneratedCss, injectCss, injectCssWithPrecomputed } from '../../src/dev-server/ts-css'
import { dedupeAndHoistDocumentStyles, planHoistDocumentStyles } from '../../src/document-styles'
import { processDirectives } from '../../src/process'
import { injectSeoTags } from '../../src/seo'

const BENCH_FIXTURES = join(import.meta.dir, '../../../benchmarks/fixtures')

describe('SEO, body-style hoisting, and sync CSS cache fast paths', () => {
  it('skips body-style scanning when <style> exists only inside <head> while still hoisting body styles', () => {
    const headOnly = '<!DOCTYPE html><html><head><style data-stx-cloak>[x-cloak]{display:none}</style></head><body><div class="a">Hi</div></body></html>'
    expect(planHoistDocumentStyles(headOnly)).toBeNull()
    expect(dedupeAndHoistDocumentStyles(headOnly, true, false)).toBe(headOnly)

    // Lowercase body <style> is still hoisted
    const lowerBody = '<!DOCTYPE html><html><head><title>T</title></head><body><style>.a{color:red}</style><div class="a">Hi</div></body></html>'
    const hoistedLower = dedupeAndHoistDocumentStyles(lowerBody, true, false)
    expect(hoistedLower.indexOf('.a{color:red}')).toBeLessThan(hoistedLower.indexOf('</head>'))

    // Uppercase / mixed-case body <STYLE> is still hoisted
    const upperBody = '<!DOCTYPE html><html><head><title>T</title></head><body><STYLE>.b{color:blue}</STYLE></body></html>'
    const hoistedUpper = dedupeAndHoistDocumentStyles(upperBody, true, false)
    expect(hoistedUpper.indexOf('.b{color:blue}')).toBeLessThan(hoistedUpper.indexOf('</head>'))
  })

  it('preserves injectSeoTags entity unescaping, escaping, fallback precedence, and og/twitter dedupe', () => {
    // Reads <title> and <meta name="description"> from <head> when context omits them
    const fromHead = '<!DOCTYPE html><html><head><title>Tom &amp; Jerry</title><meta name="description" content="Cats &amp; &quot;Mice&quot;"></head><body></body></html>'
    const injectedFromHead = injectSeoTags(fromHead, {}, defaultConfig)
    expect(injectedFromHead).toContain('<meta property="og:title" content="Tom &amp; Jerry">')
    expect(injectedFromHead).toContain('<meta property="og:description" content="Cats &amp; &quot;Mice&quot;">')
    expect(injectedFromHead).not.toContain('<meta name="description" content="A website')
    expect(injectedFromHead.match(/<meta name="description"/g)?.length).toBe(1)

    // Context values take precedence and escape all 5 HTML special characters
    const fromCtx = '<!DOCTYPE html><html><head><title>Fallback</title></head><body></body></html>'
    const injectedFromCtx = injectSeoTags(fromCtx, {
      title: 'A <B> & "C" \'D\'',
      description: 'Desc & more',
      image: '/img/a&b.png',
    }, defaultConfig)
    expect(injectedFromCtx).toContain('<meta property="og:title" content="A &lt;B&gt; &amp; &quot;C&quot; &#39;D&#39;">')
    expect(injectedFromCtx).toContain('<meta property="twitter:image" content="/img/a&amp;b.png">'.replace('property="twitter:image"', 'name="twitter:image"'))

    // Existing og:title suppresses duplicate default SEO tags
    const withOg = '<!DOCTYPE html><html><head><meta property="og:title" content="Custom"></head><body></body></html>'
    expect(injectSeoTags(withOg, { title: 'Ignored' }, defaultConfig)).toBe(withOg)
  })

  it('matches async injectCss and full pipeline byte-for-byte on cached pure templates', async () => {
    const complexTpl = readFileSync(join(BENCH_FIXTURES, 'template-complex.stx'), 'utf-8')
    const data = {
      title: 'E-commerce Store',
      description: 'Best shop',
      heading: 'Products',
      user: { name: 'John', isAdmin: true },
      navItems: [{ url: '/home', label: 'Home' }],
      products: [
        { name: 'P1', description: 'D1', price: 99, originalPrice: 149, onSale: true, inStock: true },
        { name: 'P2', description: 'D2', price: 49, onSale: false, inStock: false },
      ],
      showTestimonials: true,
      testimonials: [{ text: 'Great!', author: 'Alice' }],
      footer: 'Footer',
      year: 2025,
      company: 'Corp',
    }

    // Cold render (warms CSS cache)
    const cold = await processDirectives(complexTpl, { ...data }, 'complex.stx', defaultConfig, new Set())
    // Warm render (hits sync CSS cache path)
    const warm = await processDirectives(complexTpl, { ...data }, 'complex.stx', defaultConfig, new Set())
    // Full pipeline reference
    const full = await processDirectives(
      complexTpl,
      { ...data, __stx_preserved_client_expressions: ['__force_full__'] },
      'complex.stx',
      defaultConfig,
      new Set(),
    )

    expect(cold).toBe(full)
    expect(warm).toBe(full)

    // Direct sync vs async injectCss equivalence
    const sampleDoc = '<!DOCTYPE html><html><head><title>X</title></head><body><div class="badge">Hi</div></body></html>'
    const asyncOut = await injectCss(sampleDoc, undefined, false, true, 0, { deferFragments: false })
    const cached = getCachedGeneratedCss(sampleDoc)
    expect(cached).toBe(await generateCss(sampleDoc))
    const syncOut = injectCssWithPrecomputed(sampleDoc, cached!, false, true, 0, { deferFragments: false })
    expect(syncOut).toBe(asyncOut)

    // Pure template with <meta charset="utf-8"> still preserves charset position at top of <head>
    const withCharset = '<!DOCTYPE html><html><head><meta charset="utf-8"><title>{{ title }}</title></head><body><p>{{ body }}</p></body></html>'
    const fastCharset = await processDirectives(withCharset, { title: 'Hi', body: 'World' }, 'charset.stx', defaultConfig, new Set())
    const fullCharset = await processDirectives(
      withCharset,
      { title: 'Hi', body: 'World', __stx_preserved_client_expressions: ['__force_full__'] },
      'charset.stx',
      defaultConfig,
      new Set(),
    )
    expect(fastCharset).toBe(fullCharset)
  })
})
