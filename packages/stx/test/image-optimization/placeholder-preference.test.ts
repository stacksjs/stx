import { afterEach, describe, expect, it } from 'bun:test'
import { clearImageDeliveryCatalog, deliveredImage, installImageDelivery } from '../../src/builtins/image-delivery'
import { clearImagePlaceholders, setImagePlaceholder } from '../../src/builtins/image-placeholder'
import { StxImageBuiltin } from '../../src/builtins/stx-image'

const SVG_PLACEHOLDER = 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4='
const BMP_PLACEHOLDER = `data:image/bmp;base64,${'A'.repeat(4000)}`

function seedDelivery(src: string, placeholderDataUrl?: string): void {
  installImageDelivery({
    entries: [[src, {
      source: { width: 1440, height: 960, format: 'webp', bytes: 120000 },
      fallback: { format: 'webp', url: '/_stx/images/hero-1280.webp', path: '/tmp/hero-1280.webp', width: 1280, height: 853, bytes: 90000 },
      variants: [{ format: 'webp', url: '/_stx/images/hero-1280.webp', path: '/tmp/hero-1280.webp', width: 1280, height: 853, bytes: 90000 }],
      sources: { webp: '/_stx/images/hero-1280.webp 1280w' },
      ...(placeholderDataUrl ? { placeholder: { dataUrl: placeholderDataUrl, width: 32, height: 32, format: 'bmp' } } : {}),
    } as any]],
    transparent: [],
  })
}

describe('image placeholder preference', () => {
  afterEach(() => {
    clearImageDeliveryCatalog()
    clearImagePlaceholders()
  })

  it('prefers the compact SVG mesh placeholder and average color over a large delivery bitmap', () => {
    seedDelivery('/images/hero.webp', BMP_PLACEHOLDER)
    setImagePlaceholder('/images/hero.webp', { dataUrl: SVG_PLACEHOLDER, color: '#1a2b3c', transparent: false })

    const html = StxImageBuiltin.render({
      static: { src: '/images/hero.webp', alt: 'Hero', width: '1440', height: '960' },
      dynamic: {},
      serverDynamic: {},
      events: {},
    } as any, '')
    expect(html).toContain(SVG_PLACEHOLDER)
    expect(html).toContain('background-color:#1a2b3c')
    expect(html).not.toContain('data:image/bmp')

    expect(deliveredImage('/images/hero.webp')?.placeholder).toBe(SVG_PLACEHOLDER)
  })

  it('falls back to the delivery placeholder when no SVG mesh placeholder was warmed', () => {
    seedDelivery('/images/hero.webp', BMP_PLACEHOLDER)

    const html = StxImageBuiltin.render({
      static: { src: '/images/hero.webp', alt: 'Hero', width: '1440', height: '960' },
      dynamic: {},
      serverDynamic: {},
      events: {},
    } as any, '')
    expect(html).toContain(BMP_PLACEHOLDER)
    expect(deliveredImage('/images/hero.webp')?.placeholder).toBe(BMP_PLACEHOLDER)
  })
})
