import type { Icon, IconData, IconProps } from '../src/index'
import { describe, expect, it } from 'bun:test'
import { generateIconCSS, renderIcon } from '../src/index'

const SIMPLE_BODY = '<path fill="currentColor" d="M10 20v-6h4v6h5v-8h3L12 3 2 12h3v8z"/>'
const MULTI_COLOR_BODY = '<path fill="currentColor" d="M0 0h10v10H0z"/><circle stroke="currentColor" fill="#ff0000" cx="12" cy="12" r="5"/>'

describe('renderIcon', () => {
  describe('defaults and basic rendering', () => {
    it('renders minimal iconData with default 24x24 dimensions and viewBox', () => {
      const icon: IconData = { body: SIMPLE_BODY }
      const svg = renderIcon(icon)

      expect(svg).toBe(
        `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24">${SIMPLE_BODY}</svg>`,
      )
    })

    it('supports the Icon type alias identically to IconData', () => {
      const icon: Icon = { body: SIMPLE_BODY, width: 16, height: 16 }
      const svg = renderIcon(icon)

      expect(svg).toContain('width="16" height="16" viewBox="0 0 16 16"')
    })

    it('renders an empty body cleanly', () => {
      const svg = renderIcon({ body: '' })

      expect(svg).toBe('<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"></svg>')
    })

    it('renders with explicit empty props object', () => {
      const svg = renderIcon({ body: SIMPLE_BODY }, {})

      expect(svg).toBe(
        `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24">${SIMPLE_BODY}</svg>`,
      )
    })

    it('preserves multi-element SVG bodies including groups and defs', () => {
      const complexBody = '<defs><linearGradient id="g"><stop offset="0%"/></linearGradient></defs><g fill="url(#g)"><rect width="10" height="10"/><circle cx="5" cy="5" r="3"/></g>'
      const svg = renderIcon({ body: complexBody })

      expect(svg).toContain(complexBody)
      expect(svg.startsWith('<svg ')).toBe(true)
      expect(svg.endsWith('</svg>')).toBe(true)
    })
  })

  describe('dimension precedence (width/height > size > iconData > 24)', () => {
    it('falls back to 24 when neither props nor iconData specify dimensions', () => {
      const svg = renderIcon({ body: '' })
      expect(svg).toContain('width="24" height="24"')
    })

    it('uses iconData.width and iconData.height when props omit size/width/height', () => {
      const svg = renderIcon({ body: '', width: 32, height: 48 })
      expect(svg).toContain('width="32" height="48"')
    })

    it('handles asymmetric iconData where only width or only height is defined', () => {
      const onlyWidth = renderIcon({ body: '', width: 36 })
      expect(onlyWidth).toContain('width="36" height="24" viewBox="0 0 36 24"')

      const onlyHeight = renderIcon({ body: '', height: 40 })
      expect(onlyHeight).toContain('width="24" height="40" viewBox="0 0 24 40"')
    })

    it('lets size override iconData.width and iconData.height', () => {
      const svg = renderIcon({ body: '', width: 32, height: 48 }, { size: 64 })
      expect(svg).toContain('width="64" height="64"')
      expect(svg).toContain('viewBox="0 0 32 48"')
    })

    it('supports string units for size, width, and height', () => {
      const bySize = renderIcon({ body: '' }, { size: '1.5em' })
      expect(bySize).toContain('width="1.5em" height="1.5em"')

      const byDims = renderIcon({ body: '' }, { width: '2rem', height: '100%' })
      expect(byDims).toContain('width="2rem" height="100%"')
    })

    it('lets width and height override size independently', () => {
      const widthOverrides = renderIcon({ body: '', width: 16, height: 16 }, { size: 32, width: 48 })
      expect(widthOverrides).toContain('width="48" height="32"')

      const heightOverrides = renderIcon({ body: '', width: 16, height: 16 }, { size: 32, height: 64 })
      expect(heightOverrides).toContain('width="32" height="64"')

      const bothOverride = renderIcon({ body: '', width: 16, height: 16 }, { size: 32, width: '3em', height: '2em' })
      expect(bothOverride).toContain('width="3em" height="2em"')
    })

    it('falls through on falsy 0 dimensions due to || precedence', () => {
      const zeroWidth = renderIcon({ body: '', width: 32, height: 32 }, { width: 0, size: 40 })
      expect(zeroWidth).toContain('width="40" height="40"')

      const zeroSize = renderIcon({ body: '', width: 18, height: 20 }, { size: 0 })
      expect(zeroSize).toContain('width="18" height="20"')

      const zeroData = renderIcon({ body: '', width: 0, height: 0 })
      expect(zeroData).toContain('width="24" height="24" viewBox="0 0 24 24"')
    })
  })

  describe('viewBox handling', () => {
    it('uses custom iconData.viewBox verbatim when provided', () => {
      const svg = renderIcon(
        { body: '', width: 24, height: 24, viewBox: '-4 -4 32 32' },
        { size: 48 },
      )
      expect(svg).toContain('width="48" height="48" viewBox="-4 -4 32 32"')
    })

    it('uses custom viewBox even when iconData.width and iconData.height are omitted', () => {
      const svg = renderIcon({ body: '', viewBox: '0 0 512 512' })
      expect(svg).toContain('width="24" height="24" viewBox="0 0 512 512"')
    })

    it('derives viewBox from iconData dimensions rather than prop dimensions', () => {
      const svg = renderIcon(
        { body: '', width: 16, height: 20 },
        { width: 100, height: 200 },
      )
      expect(svg).toContain('width="100" height="200" viewBox="0 0 16 20"')
    })

    it('falls back to derived viewBox when iconData.viewBox is empty string', () => {
      const svg = renderIcon({ body: '', width: 48, height: 48, viewBox: '' })
      expect(svg).toContain('viewBox="0 0 48 48"')
    })
  })

  describe('color replacement', () => {
    it('leaves body intact when color is omitted (defaults to currentColor)', () => {
      const svg = renderIcon({ body: MULTI_COLOR_BODY })
      expect(svg).toContain('fill="currentColor"')
      expect(svg).toContain('stroke="currentColor"')
      expect(svg).toContain('fill="#ff0000"')
    })

    it('leaves body intact when color is explicitly "currentColor"', () => {
      const svg = renderIcon({ body: MULTI_COLOR_BODY }, { color: 'currentColor' })
      expect(svg).toContain('fill="currentColor"')
      expect(svg).toContain('stroke="currentColor"')
    })

    it('leaves body intact when color is empty string', () => {
      const svg = renderIcon({ body: MULTI_COLOR_BODY }, { color: '' })
      expect(svg).toContain('fill="currentColor"')
      expect(svg).toContain('stroke="currentColor"')
    })

    it('replaces ALL occurrences of currentColor in body while preserving hardcoded colors', () => {
      const svg = renderIcon({ body: MULTI_COLOR_BODY }, { color: '#3b82f6' })
      expect(svg).not.toContain('currentColor')
      expect(svg).toContain('fill="#3b82f6"')
      expect(svg).toContain('stroke="#3b82f6"')
      expect(svg).toContain('fill="#ff0000"')
    })

    it('supports named CSS colors, rgb(), hsl(), and CSS variables', () => {
      expect(renderIcon({ body: SIMPLE_BODY }, { color: 'rebeccapurple' })).toContain('fill="rebeccapurple"')
      expect(renderIcon({ body: SIMPLE_BODY }, { color: 'rgb(10, 20, 30)' })).toContain('fill="rgb(10, 20, 30)"')
      expect(renderIcon({ body: SIMPLE_BODY }, { color: 'var(--icon-accent)' })).toContain('fill="var(--icon-accent)"')
    })

    it('leaves body unchanged when custom color is set on a palette icon without currentColor', () => {
      const paletteBody = '<path fill="#123456" d="M0 0h24v24H0z"/>'
      const svg = renderIcon({ body: paletteBody, currentColor: false }, { color: 'red' })
      expect(svg).toContain(paletteBody)
    })
  })

  describe('transforms (rotate, hFlip, vFlip)', () => {
    it('omits style attribute when rotate is 0 and flips are false', () => {
      const svg = renderIcon({ body: '' }, { rotate: 0, hFlip: false, vFlip: false })
      expect(svg).not.toContain('style=')
      expect(svg).not.toContain('transform')
    })

    it('converts quadrant rotate values 1, 2, 3 to 90deg, 180deg, 270deg', () => {
      expect(renderIcon({ body: '' }, { rotate: 1 })).toContain('style="transform: rotate(90deg);"')
      expect(renderIcon({ body: '' }, { rotate: 2 })).toContain('style="transform: rotate(180deg);"')
      expect(renderIcon({ body: '' }, { rotate: 3 })).toContain('style="transform: rotate(270deg);"')
    })

    it('uses degree rotate values 90, 180, 270 directly', () => {
      expect(renderIcon({ body: '' }, { rotate: 90 })).toContain('style="transform: rotate(90deg);"')
      expect(renderIcon({ body: '' }, { rotate: 180 })).toContain('style="transform: rotate(180deg);"')
      expect(renderIcon({ body: '' }, { rotate: 270 })).toContain('style="transform: rotate(270deg);"')
    })

    it('applies hFlip and vFlip individually', () => {
      expect(renderIcon({ body: '' }, { hFlip: true })).toContain('style="transform: scaleX(-1);"')
      expect(renderIcon({ body: '' }, { vFlip: true })).toContain('style="transform: scaleY(-1);"')
    })

    it('orders combined transforms strictly as hFlip -> vFlip -> rotate', () => {
      const allThree = renderIcon({ body: '' }, { hFlip: true, vFlip: true, rotate: 90 })
      expect(allThree).toContain('style="transform: scaleX(-1) scaleY(-1) rotate(90deg);"')

      const hAndV = renderIcon({ body: '' }, { hFlip: true, vFlip: true })
      expect(hAndV).toContain('style="transform: scaleX(-1) scaleY(-1);"')

      const hAndRot = renderIcon({ body: '' }, { hFlip: true, rotate: 3 })
      expect(hAndRot).toContain('style="transform: scaleX(-1) rotate(270deg);"')

      const vAndRot = renderIcon({ body: '' }, { vFlip: true, rotate: 180 })
      expect(vAndRot).toContain('style="transform: scaleY(-1) rotate(180deg);"')
    })
  })

  describe('class and style merging', () => {
    it('omits class and style attributes when empty or undefined', () => {
      const svg = renderIcon({ body: '' }, { class: '', style: '' })
      expect(svg).not.toContain('class=')
      expect(svg).not.toContain('style=')
    })

    it('renders class attribute alone', () => {
      const svg = renderIcon({ body: '' }, { class: 'icon icon-lg text-blue-500' })
      expect(svg).toContain(' class="icon icon-lg text-blue-500">')
      expect(svg).not.toContain('style=')
    })

    it('renders custom style alone when no transforms are applied', () => {
      const svg = renderIcon({ body: '' }, { style: 'opacity: 0.75; vertical-align: middle;' })
      expect(svg).toContain(' style="opacity: 0.75; vertical-align: middle;">')
    })

    it('merges transform style before custom style with a space separator', () => {
      const svg = renderIcon(
        { body: '' },
        { hFlip: true, rotate: 90, style: 'opacity: 0.5; color: green;' },
      )
      expect(svg).toContain(' style="transform: scaleX(-1) rotate(90deg); opacity: 0.5; color: green;">')
    })

    it('renders every prop together in deterministic attribute order', () => {
      const props: IconProps = {
        name: 'home',
        size: 20,
        width: '2em',
        height: 32,
        color: '#112233',
        hFlip: true,
        vFlip: true,
        rotate: 2,
        class: 'nav-icon active',
        style: 'margin-right: 4px;',
      }
      const svg = renderIcon(
        { body: SIMPLE_BODY, width: 24, height: 24, viewBox: '0 0 24 24', currentColor: true },
        props,
      )

      expect(svg).toBe(
        '<svg xmlns="http://www.w3.org/2000/svg" width="2em" height="32" viewBox="0 0 24 24" class="nav-icon active" style="transform: scaleX(-1) scaleY(-1) rotate(180deg); margin-right: 4px;"><path fill="#112233" d="M10 20v-6h4v6h5v-8h3L12 3 2 12h3v8z"/></svg>',
      )
    })
  })
})

describe('generateIconCSS', () => {
  it('generates trimmed CSS rules for a standard prefix', () => {
    const css = generateIconCSS('mdi')

    expect(css).toBe(`.icon-mdi {
  display: inline-block;
  width: 1em;
  height: 1em;
  vertical-align: -0.125em;
}

.icon-mdi svg {
  width: 100%;
  height: 100%;
}`)
  })

  it('supports hyphenated, numeric, and empty prefixes without leading/trailing whitespace', () => {
    for (const prefix of ['heroicons-outline', 'fa6-solid', 'simple-icons', 'lucide', '']) {
      const css = generateIconCSS(prefix)
      expect(css.startsWith(`.icon-${prefix} {`)).toBe(true)
      expect(css.endsWith('}')).toBe(true)
      expect(css).toContain(`.icon-${prefix} svg {`)
      expect(css).toContain('display: inline-block;')
      expect(css).toContain('vertical-align: -0.125em;')
    }
  })
})
