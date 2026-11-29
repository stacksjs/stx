// Upstream: vuejs/core@009507782 packages/server-renderer/__tests__/ssrRenderAttrs.spec.ts
import { describe, expect, test } from 'bun:test'
import { registerVueWarnMatchers } from '../_vue-test-helpers'
registerVueWarnMatchers()

import { escapeHtml, h, normalizeClass, renderToString, stringifyStyle } from '../../../src'

function renderAttrsOf(props: Record<string, any>, tag = 'div'): string {
  const html = renderToString(h(tag, props))
  const openTag = html.slice(0, html.indexOf('>'))
  return openTag.slice(1 + tag.length)
}

describe('ssr: renderAttrs', () => {
  test('ignore reserved props', () => {
    expect(
      renderAttrsOf({
        key: 1,
        ref_key: 'foo',
        ref_for: 'bar',
        ref: () => {},
        onClick: () => {},
      }),
    ).toBe('')
  })

  test('normal attrs', () => {
    expect(
      renderAttrsOf({
        id: 'foo',
        title: 'bar',
      }),
    ).toBe(` id="foo" title="bar"`)
  })

  test('escape attrs', () => {
    expect(
      renderAttrsOf({
        id: '"><script',
      }),
    ).toBe(` id="&quot;&gt;&lt;script"`)
  })

  test('boolean attrs', () => {
    expect(
      renderAttrsOf({
        checked: true,
        multiple: false,
        readonly: 0,
        disabled: '',
      }),
    ).toBe(` checked disabled`)
  })

  test('playsinline boolean attr', () => {
    expect(renderAttrsOf({ playsinline: true })).toBe(` playsinline`)
    expect(renderAttrsOf({ playsinline: false })).toBe(``)
  })

  test('media boolean attrs', () => {
    expect(
      renderAttrsOf({
        disablepictureinpicture: true,
        disableremoteplayback: true,
      }),
    ).toBe(` disablepictureinpicture disableremoteplayback`)
    expect(
      renderAttrsOf({
        disablepictureinpicture: false,
        disableremoteplayback: false,
      }),
    ).toBe(``)
  })

  test('hidden enumerated attribute', () => {
    expect(renderAttrsOf({ hidden: true })).toBe(` hidden`)
    expect(renderAttrsOf({ disabled: true, hidden: false })).toBe(` disabled`)
    expect(renderAttrsOf({ hidden: 'until-found' })).toBe(
      ` hidden="until-found"`,
    )
    expect(renderAttrsOf({ hidden: '' })).toBe(` hidden`)
    expect(renderAttrsOf({ hidden: 0 })).toBe(``)
    expect(renderAttrsOf({ hidden: NaN })).toBe(``)
    expect(renderAttrsOf({ hidden: 1 })).toBe(` hidden`)
    expect(renderAttrsOf({ hidden: '0' })).toBe(` hidden="0"`)
  })

  test('ignore non-renderable values', () => {
    expect(
      renderAttrsOf({
        foo: {},
        bar: [],
        baz: () => {},
      }),
    ).toBe(``)
  })

  test('props to attrs', () => {
    expect(
      renderAttrsOf({
        readOnly: true,
        htmlFor: 'foobar',
      }),
    ).toBe(` readonly for="foobar"`)
  })

  test('preserve name on custom element', () => {
    expect(
      renderAttrsOf(
        {
          fooBar: 'ok',
        },
        'my-el',
      ),
    ).toBe(` fooBar="ok"`)
  })

  test('preserve name on svg elements', () => {
    expect(
      renderAttrsOf(
        {
          viewBox: 'foo',
        },
        'svg',
      ),
    ).toBe(` viewBox="foo"`)
  })

  test('ignore attr names containing carriage returns', () => {
    expect(
      renderAttrsOf({
        id: 'safe',
        ['x\rautofocus\ronfocus']: 'alert(1)',
      }),
    ).toBe(` id="safe"`)
    expect(`Skipped rendering unsafe attribute name`).toHaveBeenWarned()
  })

  test.each([
    'hasOwnProperty',
    'toString',
    'valueOf',
    'constructor',
  ])('attribute named %s does not collide with Object.prototype', key => {
    expect(renderAttrsOf({ [key]: 'foo' })).toBe(` ${key}="foo"`)
  })
})

describe('ssr: renderClass', () => {
  test('via renderProps', () => {
    expect(
      renderAttrsOf({
        class: ['foo', 'bar'],
      }),
    ).toBe(` class="foo bar"`)
  })

  test('standalone', () => {
    expect(normalizeClass(`foo`)).toBe(`foo`)
    expect(normalizeClass([`foo`, `bar`])).toBe(`foo bar`)
    expect(normalizeClass({ foo: true, bar: false })).toBe(`foo`)
    expect(normalizeClass([{ foo: true, bar: false }, `baz`])).toBe(`foo baz`)
  })

  test('escape class values', () => {
    expect(renderAttrsOf({ class: `"><script` })).toBe(` class="&quot;&gt;&lt;script"`)
  })
})

describe('ssr: renderStyle', () => {
  test('via renderProps', () => {
    const attrs = renderAttrsOf({
      style: {
        color: 'red',
        '--a': 2,
        '-webkit-line-clamp': 1,
      },
    })
    expect(attrs).toContain('color: red')
    expect(attrs).toContain('--a: 2')
    expect(attrs).toContain('-webkit-line-clamp: 1')
  })

  test('standalone stringifyStyle', () => {
    expect(stringifyStyle(`color:red`)).toBe(`color:red`)
    expect(
      stringifyStyle({
        color: `red`,
      }),
    ).toBe(`color:red;`)
    expect(
      stringifyStyle({
        fontSize: null,
        opacity: 0.5,
      }),
    ).toBe(`opacity:0.5;`)
  })

  test('escape inline CSS', () => {
    expect(renderAttrsOf({ style: `"><script` })).toBe(` style="&quot;&gt;&lt;script"`)
    expect(renderAttrsOf({ style: { color: `"><script` } })).toBe(` style="color: &quot;&gt;&lt;script"`)
  })

  test('escapeHtml text interpolation', () => {
    expect(renderToString(h('div', null, '<script>'))).toBe(`<div>${escapeHtml('<script>')}</div>`)
  })
})
