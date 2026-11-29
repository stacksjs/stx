// Upstream: vuejs/core@009507782 packages/runtime-core/__tests__/h.spec.ts
// & packages/runtime-core/__tests__/vnode.spec.ts (mergeProps)
import { describe, expect, test } from 'bun:test'
import { Fragment, h, mergeProps, renderToString } from '../../../src'

describe('renderer: h', () => {
  test('type only', () => {
    const vnode = h('div')
    expect(vnode.type).toBe('div')
    expect(vnode.props).toEqual({})
    expect(vnode.children).toEqual([])
    expect(renderToString(vnode)).toBe('<div></div>')
  })

  test('type + props', () => {
    const vnode = h('div', { id: 'foo' })
    expect(vnode.type).toBe('div')
    expect(vnode.props).toEqual({ id: 'foo' })
    expect(renderToString(vnode)).toBe('<div id="foo"></div>')
  })

  test('type + omit props', () => {
    // array
    expect(renderToString(h('div', ['foo']))).toBe('<div>foo</div>')
    // single vnode
    const vnode = h('span', 'inner')
    expect(renderToString(h('div', vnode))).toBe('<div><span>inner</span></div>')
    // text
    expect(renderToString(h('div', 'foo'))).toBe('<div>foo</div>')
    // number
    expect(renderToString(h('div', 42))).toBe('<div>42</div>')
  })

  test('type + props + children', () => {
    // array
    expect(renderToString(h('div', { id: 'a' }, ['foo', 'bar']))).toBe('<div id="a">foobar</div>')
    // single vnode
    expect(renderToString(h('div', { id: 'b' }, h('span', 'x')))).toBe('<div id="b"><span>x</span></div>')
    // text
    expect(renderToString(h('div', { id: 'c' }, 'foo'))).toBe('<div id="c">foo</div>')
  })

  test('support variadic children', () => {
    const vnode = h('div', null, h('span'), h('span'))
    expect(vnode.children).toMatchObject([
      { type: 'span' },
      { type: 'span' },
    ])
    expect(renderToString(vnode)).toBe('<div><span></span><span></span></div>')
  })

  test('Fragment', () => {
    const vnode = h(Fragment, null, [h('span', 'a'), h('span', 'b')])
    expect(renderToString(vnode)).toBe('<span>a</span><span>b</span>')
  })
})

describe('mergeProps', () => {
  test('class', () => {
    const props1 = { class: { c: true } }
    const props2 = { class: ['cc'] }
    const props3 = { class: [{ ccc: true }] }
    const props4 = { class: { cccc: true } }
    expect(mergeProps(props1, props2, props3, props4)).toMatchObject({
      class: 'c cc ccc cccc',
    })
  })

  test('style', () => {
    const props1 = {
      style: [
        {
          color: 'red',
          fontSize: 10,
        },
      ],
    }
    const props2 = {
      style: [
        {
          color: 'blue',
          width: '200px',
        },
        {
          width: '300px',
          height: '300px',
          fontSize: 30,
        },
      ],
    }
    expect(mergeProps(props1, props2)).toMatchObject({
      style: {
        color: 'blue',
        width: '300px',
        height: '300px',
        fontSize: 30,
      },
    })
  })

  test('style w/ strings', () => {
    const props1 = {
      style: 'width:100px;right:10;top:10',
    }
    const props2 = {
      style: [
        {
          color: 'blue',
          width: '200px',
        },
        {
          width: '300px',
          height: '300px',
          fontSize: 30,
        },
      ],
    }
    expect(mergeProps(props1, props2)).toMatchObject({
      style: {
        color: 'blue',
        width: '300px',
        height: '300px',
        fontSize: 30,
        right: '10',
        top: '10',
      },
    })
  })

  test('handlers', () => {
    const clickHandler1 = function () {}
    const clickHandler2 = function () {}
    const focusHandler2 = function () {}

    const props1 = { onClick: clickHandler1 }
    const props2 = { onClick: clickHandler2, onFocus: focusHandler2 }
    expect(mergeProps(props1, props2)).toMatchObject({
      onClick: [clickHandler1, clickHandler2],
      onFocus: focusHandler2,
    })
    const props3 = { onClick: undefined }
    expect(mergeProps(props1, props3)).toMatchObject({
      onClick: clickHandler1,
    })
    const props4 = { onClick: undefined }
    expect(mergeProps(props4)).toHaveProperty('onClick', undefined)
    expect(mergeProps({ onClick: null })).toMatchObject({
      onClick: null,
    })
  })

  test('other props', () => {
    const props1 = { id: 'a', name: 'x' }
    const props2 = { id: 'b', title: 'y' }
    expect(mergeProps(props1, props2)).toEqual({
      id: 'b',
      name: 'x',
      title: 'y',
    })
  })
})
