import { describe, expect, it, test } from 'bun:test'
import { maskAtElementPosition, matchHtmlComment, matchScriptElement, matchStyleElement, mightContainOwnTextMustache, scanAtElementPosition, scanHtmlTags, scanHtmlScriptElements, tagsHolding, withHtmlMaskMemos } from '../src/html-masking'

function markTokens(html: string): string[] {
  return scanAtElementPosition(html, (source, i) =>
    source.startsWith('<mark>', i) ? i + '<mark>'.length : -1).map(item => item.token)
}

describe('element-position mask scan', () => {
  it('keeps ordinary markup unchanged when masking known token types', () => {
    const html = '<main><div title="plain text">Ready</div></main>'.repeat(80)
    for (const match of [matchHtmlComment, matchScriptElement, matchStyleElement]) {
      expect(scanAtElementPosition(html, match)).toEqual([])
      expect(maskAtElementPosition(html, match, () => 'MASKED', 'fixture')).toEqual({ output: html, tokens: [] })
    }
  })

  it('still scans markup boundaries when a known token could be present', () => {
    const html = '<div title="<SCRIPT>fake</SCRIPT>"><SCRIPT>real</SCRIPT><STYLE>body{}</STYLE><!-- note --></div>'
    expect(scanAtElementPosition(html, matchScriptElement).map(item => item.token)).toEqual(['<SCRIPT>real</SCRIPT>'])
    expect(scanAtElementPosition(html, matchStyleElement).map(item => item.token)).toEqual(['<STYLE>body{}</STYLE>'])
    expect(scanAtElementPosition(html, matchHtmlComment).map(item => item.token)).toEqual(['<!-- note -->'])
  })

  it('reads the complete opening tag before looking for the raw text close', () => {
    const script = '<SCRIPT data-example="a > </script> marker">let value = "<mark>"</SCRIPT>'
    const style = '<STYLE data-example="a > </style> marker">.example { content: "<mark>" }</STYLE>'
    const html = script + style + '<mark>'

    expect(scanAtElementPosition(html, matchScriptElement).map(item => item.token)).toEqual([script])
    expect(scanAtElementPosition(html, matchStyleElement).map(item => item.token)).toEqual([style])
    expect(markTokens(html)).toEqual(['<mark>'])
  })

  it('does not confuse custom tag names with script or style openings', () => {
    const html = '<script-note><mark></script-note><style-guide><mark></style-guide><script>actual</script><style>actual</style>'

    expect(scanAtElementPosition(html, matchScriptElement).map(item => item.token)).toEqual(['<script>actual</script>'])
    expect(scanAtElementPosition(html, matchStyleElement).map(item => item.token)).toEqual(['<style>actual</style>'])
    expect(markTokens(html)).toEqual(['<mark>', '<mark>'])
  })

  it('finds only real element positions across long text', () => {
    const html = `<div title="<mark>">${'plain text '.repeat(1000)}<mark></div>`

    expect(markTokens(html)).toEqual(['<mark>'])
  })

  it('skips comments and raw script/style text', () => {
    const html = '<!-- <mark> --><SCRIPT>const x = "<mark>"</SCRIPT><style>.x::after{content:"<mark>"}</style><mark>'

    expect(markTokens(html)).toEqual(['<mark>'])
  })

  it('stops at an unfinished quoted attribute', () => {
    const html = '<mark><div title="quote > <mark> {{ text }}'
    expect(markTokens(html)).toEqual(['<mark>'])
    expect(mightContainOwnTextMustache(html)).toBe(false)
  })

  it('treats an unclosed script as opaque through the document end', () => {
    expect(markTokens('<script>const x = "<mark>"')).toEqual([])
  })
})

describe('selective HTML tag scans', () => {
  it('preserves script boundaries across cached scans and markup changes', async () => withHtmlMaskMemos(async () => {
    const filler = '<p>Rendered body</p>'.repeat(100)
    const html = filler + '<script data-label="a > b">keep()</script><script>last()</script>'
    const first = scanHtmlScriptElements(html)
    first[0]!.attrs = 'changed by the caller'
    first.reverse()

    const second = scanHtmlScriptElements(html)
    expect(second.map(script => html.slice(script.bodyStart, script.bodyEnd))).toEqual(['keep()', 'last()'])
    expect(second[0]!.attrs).toBe(' data-label="a > b"')

    const edited = '<main>' + html + '</main>'
    expect(scanHtmlScriptElements(edited)[0]!.start).toBe(second[0]!.start + '<main>'.length)
  }))

  it('retains script boundaries while skipping raw text and quoted lookalikes', () => {
    const html = '<title><script>Title text</script></title>'
      + '<textarea><script>Editor text</script></textarea>'
      + '<DIV title="a > <script>attribute text</script>">'
      + '<SCRIPT data-label="a > b">let text = "<script>"</SCRIPT>'
      + '</DIV><!-- <script>comment text</script> -->'
    const names = new Set(['script'])
    const tags = scanHtmlTags(html, names)

    expect(tags).toEqual(scanHtmlTags(html).filter(tag => names.has(tag.name.toLowerCase())))
    expect(tags.map(tag => [tag.name, tag.closing])).toEqual([['SCRIPT', false], ['SCRIPT', true]])
    expect(scanHtmlScriptElements(html).map(script => html.slice(script.bodyStart, script.bodyEnd))).toEqual(['let text = "<script>"'])
  })
})

describe('mustache preflight', () => {
  it('ignores browser scripts, styles, comments, and attributes', () => {
    const html = '<main title="{{ attr }}"><!-- {{ note }} --><script>const x = "{{ runtime }}"</script><style>.x { color: red }</style>Ready</main>'

    expect(mightContainOwnTextMustache(html)).toBe(false)
  })

  it('keeps delimiters split across child elements on the cloak path', () => {
    expect(mightContainOwnTextMustache('<p>{<b>x</b>{ name }<i>x</i>}</p>')).toBe(true)
  })

  it('is conservative across unrelated text nodes', () => {
    expect(mightContainOwnTextMustache('<p>{{ start</p><p>end }}</p>')).toBe(true)
  })
})

describe('tagsHolding', () => {
  const holding = (html: string): string[] => {
    const holds = tagsHolding(html, /:for\s*=/g)
    return scanHtmlTags(html).filter(tag => holds(tag.start)).map(tag => tag.name)
  }

  test('names the tags whose own markup matches', () => {
    expect(holding('<ul class="a"><li :for="x in y" title="a > b">:for=</li><p>:for=</p></ul><b :for="z in w">')).toEqual(['li', 'b'])
  })

  test('is not misled by a less-than sign and a quote in text', () => {
    const html = '<p>1 < 2, it\'s "so</p><li :for="x in y">don\'t</li>'
    const holds = tagsHolding(html, /:for\s*=/g)
    const asked = [...html.matchAll(/</g)].map(match => match.index).filter(holds)
    expect(asked).toEqual([html.indexOf('<li')])
  })

  test('keeps a tag that never ends', () => {
    expect(tagsHolding('<li :for="x in y', /:for\s*=/g)(0)).toBe(true)
    expect(tagsHolding('<li class="x', /:for\s*=/g)(0)).toBe(false)
  })
})
