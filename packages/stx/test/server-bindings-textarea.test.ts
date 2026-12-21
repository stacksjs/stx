import { describe, expect, it } from 'bun:test'
import { processServerBindings } from '../src/server-bindings'

describe('server bindings on a textarea', () => {
  it('writes a bound value as the text, which is all a browser reads', () => {
    expect(processServerBindings('<textarea id="src" :value="source"></textarea>', { source: 'a < b && "c"' }))
      .toBe('<textarea id="src">a &lt; b &amp;&amp; &quot;c&quot;</textarea>')
  })

  it('replaces text written between the tags, as the value does in a browser', () => {
    expect(processServerBindings('<textarea :value="source">placeholder <b :title="x"></b></textarea><i :title="x"></i>', { source: 'kept', x: 'y' }))
      .toBe('<textarea>kept</textarea><i title="y"></i>')
  })

  it('keeps a value\'s opening newline, which a parser would otherwise drop', () => {
    expect(processServerBindings('<textarea :value="source"></textarea>', { source: '\nsecond' }))
      .toBe('<textarea>\n\nsecond</textarea>')
  })

  it('renders an absent value as an empty field', () => {
    expect(processServerBindings('<textarea rows="3" :value="source"></textarea>', { source: null }))
      .toBe('<textarea rows="3"></textarea>')
  })

  it('leaves a value attribute on any other element as it was', () => {
    expect(processServerBindings('<input :value="source">', { source: 'x' })).toBe('<input value="x">')
  })
})
