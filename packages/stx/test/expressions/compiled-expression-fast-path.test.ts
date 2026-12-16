import { describe, expect, it } from 'bun:test'
import { processConditionals } from '../../src/conditionals'
import { processExpressions } from '../../src/expressions'
import { UnsafeInterpolationContextError } from '../../src/interpolation-context'
import { processLoops } from '../../src/loops'

describe('compiled expression, loop, and conditional fast paths', () => {
  it('renders identical output on cold and cached expression hits across types', () => {
    const template = '<div class="row-{{ item.id }}" data-active="{{ item.active }}">{{ item.name }}: ${{ item.price }} ({{ item.note }})</div>'

    const first = processExpressions(template, {
      item: { id: 1, active: true, name: 'Widget & Co', price: 19.99, note: null },
    }, 'test.stx')
    const second = processExpressions(template, {
      item: { id: 2, active: false, name: '<b>Gadget</b>', price: 0, note: undefined },
    }, 'test.stx')
    const third = processExpressions(template, {
      item: { id: 1, active: true, name: 'Widget & Co', price: 19.99, note: null },
    }, 'test.stx')

    expect(first).toBe('<div class="row-1" data-active="true">Widget &amp; Co: $19.99 ()</div>')
    expect(second).toBe('<div class="row-2" data-active="false">&lt;b&gt;Gadget&lt;/b&gt;: $0 ()</div>')
    expect(third).toBe(first)
  })

  it('preserves template-syntax neutralization on cached expression hits', () => {
    const template = '<p>{{ bio }}</p>'

    const cold = processExpressions(template, { bio: '{{ secret }} @if(true)boom@endif {!! raw !!}' }, 'test.stx')
    const warm = processExpressions(template, { bio: '{{ secret }} @if(true)boom@endif {!! raw !!}' }, 'test.stx')

    expect(warm).toBe(cold)
    expect(warm).not.toContain('{{')
    expect(warm).not.toContain('{!')
    expect(warm).not.toContain('@if(')
  })

  it('rejects dangerous property paths identically on cold and cached hits', () => {
    const tplProto = '<span>{{ item.__proto__ }}</span>'
    const tplCtor = '<span>{{ item.constructor }}</span>'

    expect(processExpressions(tplProto, { item: { name: 'ok' } }, 'test.stx')).toBe('<span></span>')
    expect(processExpressions(tplProto, { item: { name: 'ok' } }, 'test.stx')).toBe('<span></span>')
    expect(processExpressions(tplCtor, { item: { name: 'ok' } }, 'test.stx')).toBe('<span></span>')
    expect(processExpressions(tplCtor, { item: { name: 'ok' } }, 'test.stx')).toBe('<span></span>')
  })

  it('enforces HTML context security rules on cached hits, including primitive values', () => {
    // Event handler attribute must reject even numeric/boolean values on cold & cached calls
    const eventTpl = '<button onclick="{{ val }}">Click</button>'
    expect(() => processExpressions(eventTpl, { val: 42 }, 'test.stx')).toThrow(UnsafeInterpolationContextError)
    expect(() => processExpressions(eventTpl, { val: true }, 'test.stx')).toThrow(UnsafeInterpolationContextError)

    // Dynamic tag name must reject invalid tag names including numbers
    const tagTpl = '<{{ tag }}>hi</{{ tag }}>'
    expect(processExpressions(tagTpl, { tag: 'div' }, 'test.stx')).toBe('<div>hi</div>')
    expect(() => processExpressions(tagTpl, { tag: 123 }, 'test.stx')).toThrow(UnsafeInterpolationContextError)

    // Dangerous URL neutralization
    const hrefTpl = '<a href="{{ url }}">{{ label }}</a>'
    expect(processExpressions(hrefTpl, { url: '/safe', label: 'Safe' }, 'test.stx')).toBe('<a href="/safe">Safe</a>')
    expect(processExpressions(hrefTpl, { url: 'javascript:alert(1)', label: 'Bad' }, 'test.stx'))
      .toBe('<a href="unsafe:javascript:alert(1)">Bad</a>')

    // Unquoted attribute whitespace escaping
    const unquotedTpl = '<div data-val={{ val }}></div>'
    expect(processExpressions(unquotedTpl, { val: 'ok' }, 'test.stx')).toBe('<div data-val=ok></div>')
    expect(processExpressions(unquotedTpl, { val: 'a onclick=alert(1)' }, 'test.stx'))
      .toBe('<div data-val=a&#32;onclick&#61;alert(1)></div>')

    // Double-escaped srcdoc
    const srcdocTpl = '<iframe srcdoc="{{ html }}"></iframe>'
    expect(processExpressions(srcdocTpl, { html: '<script>x</script>' }, 'test.stx'))
      .toBe('<iframe srcdoc="&amp;lt;script&amp;gt;x&amp;lt;/script&amp;gt;"></iframe>')
    expect(processExpressions(srcdocTpl, { html: '<b>ok</b>' }, 'test.stx'))
      .toBe('<iframe srcdoc="&amp;lt;b&amp;gt;ok&amp;lt;/b&amp;gt;"></iframe>')

    // Style attribute CSS validation
    const styleTpl = '<div style="{{ css }}"></div>'
    expect(processExpressions(styleTpl, { css: 'color: red' }, 'test.stx')).toBe('<div style="color: red"></div>')
    expect(() => processExpressions(styleTpl, { css: 'background: url(https://evil.example/x.png)' }, 'test.stx'))
      .toThrow(UnsafeInterpolationContextError)
  })

  it('bypasses the fast path for compile mode, signals, client loop scopes, and brace literals', () => {
    const tpl = '<span>{{ missing }}</span>'
    const compiled = processExpressions(tpl, { __stx_buildMode: 'compile' }, 'test.stx')
    expect(compiled).toContain('__STX_EXPR_')

    const signalOut = processExpressions('<span>{{ count() }}</span>', { __stx_signals_gate: true }, 'test.stx')
    expect(signalOut).toBe('<span>{{ count() }}</span>')

    const clientNameOut = processExpressions('<span>{{ title }}</span>', {
      title: 'server',
      __stx_client_signal_names: ['title'],
    }, 'test.stx')
    expect(clientNameOut).toBe('<span>{{ title }}</span>')

    const clientLoopOut = processExpressions('<span>{{ row.name }}</span>', {
      row: { name: 'server' },
      __stx_client_loop_names: ['row'],
    }, 'test.stx')
    expect(clientLoopOut).toBe('<span>{{ row.name }}</span>')

    const braceLiteral = '<span :text="\'{{\' + name + \'}}\'">{{ label }}</span>'
    expect(processExpressions(braceLiteral, { label: 'Hi' }, 'test.stx'))
      .toBe('<span :text="\'{{\' + name + \'}}\'">Hi</span>')
    expect(processExpressions(braceLiteral, { label: 'Again' }, 'test.stx'))
      .toBe('<span :text="\'{{\' + name + \'}}\'">Again</span>')
  })

  it('renders pure-expression @foreach fast loops with accurate loop metadata and SSTI protection', () => {
    const template = '@foreach(items as idx => item)<li data-i="{{ idx }}" data-n="{{ loop.iteration }}" data-first="{{ loop.first }}" data-last="{{ $loop.last }}" data-count="{{ loop.count }}">{{ item.id }}: {{ item.name }} - ${{ item.price }}</li>@endforeach'
    const items = [
      { id: 1, name: 'Alpha', price: 10 },
      { id: 2, name: '{{ secret }}', price: 20 },
      { id: 3, name: 'Gamma', price: 30 },
    ]

    const html = processLoops(template, { items, secret: 'LEAKED' }, 'test.stx')
    expect(html).toContain('<li data-i="0" data-n="1" data-first="true" data-last="false" data-count="3">1: Alpha - $10</li>')
    expect(html).toContain('<li data-i="2" data-n="3" data-first="false" data-last="true" data-count="3">3: Gamma - $30</li>')
    expect(html).not.toContain('LEAKED')
    expect(html).not.toContain('{{ secret }}')

    // Object key => value iteration
    const objTpl = '@foreach(record as k => v)[{{ k }}={{ v }}]@endforeach'
    expect(processLoops(objTpl, { record: { a: 1, b: 2 } }, 'test.stx')).toBe('[a=1][b=2]')

    // Comma item, index syntax
    const commaTpl = '@foreach(items as item, i){{ i }}:{{ item.id }};@endforeach'
    expect(processLoops(commaTpl, { items }, 'test.stx')).toBe('0:1;1:2;2:3;')

    // Empty array
    expect(processLoops(commaTpl, { items: [] }, 'test.stx')).toBe('')

    // Loop variable named `loop` shadows `loop` while `$loop` stays intact
    const shadowTpl = '@foreach(nums as loop)({{ loop }}/{{ $loop.iteration }})@endforeach'
    expect(processLoops(shadowTpl, { nums: ['x', 'y'] }, 'test.stx')).toBe('(x/1)(y/2)')
  })

  it('evaluates cached @if blocks accurately across changing contexts and withheld __ names', () => {
    const tpl = '@if(product.onSale)SALE:{{ product.price }}@elseif(product.inStock)STOCK@elseOUT@endif'

    expect(processConditionals(tpl, { product: { onSale: true, inStock: true, price: 5 } }, 'test.stx'))
      .toBe('SALE:{{ product.price }}')
    expect(processConditionals(tpl, { product: { onSale: false, inStock: true, price: 5 } }, 'test.stx'))
      .toBe('STOCK')
    expect(processConditionals(tpl, { product: { onSale: false, inStock: false, price: 5 } }, 'test.stx'))
      .toBe('OUT')

    // Withheld __-prefixed variables still fail closed
    const secretTpl = '@if(__secret)VISIBLE@elseHIDDEN@endif'
    expect(processConditionals(secretTpl, { __secret: true }, 'test.stx')).toBe('HIDDEN')
    expect(processConditionals(secretTpl, { __secret: true }, 'test.stx')).toBe('HIDDEN')
  })
})
