import type { SanitizerOptions, SanitizerPreset } from '../src/types'
import { describe, expect, it } from 'bun:test'
import { isSafe, sanitize, sanitizeWithInfo, stripTags } from '../src/index'

/**
 * A browser runs malformed HTML just as it runs valid HTML. The sanitizer once
 * looked only at what matched its tag regex and copied the rest through, so
 * one stray quote was enough to get past it.
 */

const PRESETS: (SanitizerPreset | undefined)[] = [undefined, 'strict', 'basic', 'relaxed', 'markdown']

// Everything the sanitizer may write that starts with `<`. Values hold no `"`
// and no `<` that could open a tag, so nothing can hide inside one.
const VALUE = String.raw`"(?:[^"<]|<(?=[\s\d=]))*"`
const WRITTEN = new RegExp(String.raw`</?[a-z][\w:.-]*(?: [^\s"'<>/=]+(?:=${VALUE})?)*>|<!--(?:[^<]|<(?=[\s\d=]))*?-->`, 'gi')

function strayMarkup(html: string): string | undefined {
  return html.replace(WRITTEN, '').match(/<(?![\s\d=])[\s\S]{0,40}/)?.[0]
}

function expectInert(html: string): void {
  expect(strayMarkup(html)).toBeUndefined()
  for (const tag of html.match(WRITTEN) ?? [])
    expect(tag.replace(new RegExp(VALUE, 'g'), '')).not.toMatch(/\son|script/i)
}

const MALFORMED = [
  // One spare quote, in every position
  '<img src=x onerror=alert(1) ">',
  '<img src=x onerror=alert(1) \'>',
  '<img src=x " onerror=alert(1)>',
  '<img src=x onerror=alert(1) a"b>',
  '<svg onload=alert(1) a\'b>',
  '<img/src=x/onerror=alert(1)/">',
  // No `>`: the next one in the page would finish the tag
  '<img src=x onerror=alert(1) ',
  '<img src=x onerror=alert(1)\n"',
  'text <script',
  // Pieces that would assemble once something between them is removed
  '<<script>img src=x onerror=alert(1)>',
  '<<b>img src=x onerror=alert(1)>',
  '<<!-- -->img src=x onerror=alert(1)>',
  '<scr<script>ipt>alert(1)</scr</script>ipt>',
  // Attributes on closing tags
  '</p "><img src=x onerror=alert(1)>">',
  '</p onclick=alert(1)>',
  // Comments end sooner than they seem to
  '<!--><img src=x onerror=alert(1)>-->',
  '<!---><img src=x onerror=alert(1)>-->',
  '<!-- a --!><img src=x onerror=alert(1)>-->',
  '<!-- <img src=x onerror=alert(1)>',
  '<!x "><img src=x onerror=alert(1)>">',
  '<?x "><img src=x onerror=alert(1)>">',
  // Elements whose content is text until their own closing tag
  '<noembed><p aria-label="</noembed><img src=x onerror=alert(1)>">',
  '<xmp><p aria-label="</xmp><img src=x onerror=alert(1)>">',
  '<textarea><p aria-label="</textarea><img src=x onerror=alert(1)>">',
  '<title><p aria-label="</title><img src=x onerror=alert(1)>">',
  '<iframe srcdoc="<script>alert(1)</script>" ">',
]

describe('malformed markup', () => {
  it('leaves nothing a browser would run, with every preset', () => {
    for (const preset of PRESETS) {
      for (const html of MALFORMED) {
        expectInert(sanitize(html, preset))
        expect(isSafe(html, preset)).toBe(false)
      }
    }
  })

  it('cleans a tag with a stray quote like any other', () => {
    expect(sanitize('<img src=x onerror=alert(1) ">', 'basic')).toBe('<img src="x">')
    expect(sanitize('<a href=/x a"b title=t>y</a>', 'basic')).toBe('<a href="/x" title="t">y</a>')
  })

  it('escapes a tag that never ends and carries on after it', () => {
    expect(sanitize('<p>a</p><img src=x', 'basic')).toBe('<p>a</p>&lt;img src=x')
    expect(sanitize('<p title="open>a</p><p>b</p>', 'basic')).toBe('&lt;p title="open>a<p>b</p>')
  })

  it('keeps a < that cannot open a tag', () => {
    expect(sanitize('<p>1 < 2, 3 <4, a <= b</p>', 'basic')).toBe('<p>1 < 2, 3 <4, a <= b</p>')
    expect(isSafe('1 < 2', 'basic')).toBe(true)
    expect(sanitize('a<b', 'basic')).toBe('a&lt;b')
    // What gets appended to it later is unknown
    expect(sanitize('a <', 'basic')).toBe('a &lt;')
  })

  it('holds for random markup, and sanitizing twice changes nothing', () => {
    const pieces = [
      '<', '</', '>', '/>', '/', '"', '\'', '=', ' ', '\n', '\0', '&', '&lt;', '<!--', '-->', '--!>', '<!-->', '<!', '<?', '<![CDATA[', ']]>',
      '<img', '<a', '<p', '</p', '<svg', '<math', '<textarea', '</textarea', '<title', '</title', '<noscript', '</noscript', '<xmp', '</xmp', '<script', '</script', '<style',
      ' onerror=alert(1)', ' src=x', ' href="', ' href=\'', ' title="', ' aria-label=\'', ' class=x', ' data-a="', '<img src=x onerror=alert(1)>', 'text', '1 < 2',
    ]
    const everything: SanitizerOptions = {
      allowedTags: ['img', 'a', 'p', 'svg', 'math', 'textarea', 'title', 'noscript', 'template'],
      allowedAttributes: ['href', 'src', 'title', 'class'],
      allowDataAttributes: true,
      allowComments: true,
    }
    let seed = 1
    const random = (below: number): number => {
      seed = (seed * 48271) % 2147483647
      return seed % below
    }

    for (let i = 0; i < 4000; i++) {
      let html = ''
      for (let n = 2 + random(12); n > 0; n--)
        html += pieces[random(pieces.length)]

      for (const options of [...PRESETS, everything]) {
        const result = sanitizeWithInfo(html, options)
        const stray = strayMarkup(result.html)
        if (stray !== undefined)
          throw new Error(`${JSON.stringify(html)} left ${JSON.stringify(stray)}`)
        if (sanitize(result.html, options) !== result.html)
          throw new Error(`not stable: ${JSON.stringify(html)}`)
        expect(result.modified).toBe(result.html !== html)
      }
      expect(stripTags(html)).not.toMatch(/<[a-z/!?]/i)
    }
  })

  it('takes linear time on input made to be slow', () => {
    const n = 100_000
    const options: SanitizerOptions = {
      allowedAttributes: ['x', 'href', 'srcset', 'style'],
      allowedStyles: ['color'],
      allowComments: true,
      urlValidator: () => true,
    }
    const inputs = [
      '<'.repeat(n),
      '<a '.repeat(n),
      `${'<a x="'.repeat(n)}>`,
      `${'<a x=\''.repeat(n)}<b ">`,
      `${'<!--'.repeat(n)}>`,
      '<!'.repeat(n),
      `<a href="x${' '.repeat(n)}y:">`,
      `<img srcset="a${','.repeat(n)}b">`,
      `<p style="color:${'/*'.repeat(n)}">`,
      '<b>'.repeat(n) + '</i>'.repeat(n),
    ]
    // Quadratic time is many seconds for each of these
    const start = performance.now()
    for (const html of inputs) {
      sanitize(html, options)
      stripTags(html)
    }
    expect(performance.now() - start).toBeLessThan(3000)
  })
})

describe('attributes', () => {
  it('reads them the way a browser does', () => {
    expect(sanitize('<a href = "/x"\ttitle\n=\n\'t\'>y</a>', 'basic')).toBe('<a href="/x" title="t">y</a>')
    // The first of two wins
    expect(sanitize('<a href="/first" HREF="/second">x</a>', 'basic')).toBe('<a href="/first">x</a>')
  })

  it('leaves an empty value as it was written', () => {
    expect(isSafe('<img src="a.png" alt="">', 'basic')).toBe(true)
    expect(sanitize('<input checked>', 'markdown')).toBe('<input checked>')
  })

  it('matches names in the options whatever their case', () => {
    const html = '<svg viewBox="0 0 1 1"></svg>'
    expect(sanitize(html, { allowedTags: ['SVG'], allowedAttributes: { Svg: ['viewBox'] } })).toBe(html)
  })

  it('does not let an SVG animation write what could not be written directly', () => {
    const options = { allowedTags: ['svg', 'a', 'set', 'animate', 'svg:set'], allowedAttributes: ['attributeName', 'to', 'values'] }
    expect(sanitize('<svg><a><set attributeName="href" to="javascript:alert(1)"/></a></svg>', options)).not.toContain('attributeName')
    expect(sanitize('<animate attributeName="xlink&colon;href" values="javascript:alert(1)">', options)).not.toContain('attributeName')
    // SMIL extra-colon QName bypasses (CVE-2026-145156 / GHSA-8g6g-w2rq-xcmc) and obfuscated/prefixed targets
    expect(sanitize('<svg><a><set attributeName="xlink:href:x" to="javascript:alert(1)"/></a></svg>', options)).not.toContain('attributeName')
    expect(sanitize('<svg><a><set attributeName="href:x" to="javascript:alert(1)"/></a></svg>', options)).not.toContain('attributeName')
    expect(sanitize('<svg><a><set attributeName="xlink:&#x09;href" to="javascript:alert(1)"/></a></svg>', options)).not.toContain('attributeName')
    expect(sanitize('<svg><a><set attributeName="href\x00" to="javascript:alert(1)"/></a></svg>', options)).not.toContain('attributeName')
    expect(sanitize('<svg><a><set attributeName="svg:onbegin" to="alert(1)"/></a></svg>', options)).not.toContain('attributeName')
    expect(sanitize('<svg><a><set attributeName="srcdoc" to="<script>alert(1)</script>"/></a></svg>', options)).not.toContain('attributeName')
    expect(sanitize('<svg><a><set attributeName="formaction" to="javascript:alert(1)"/></a></svg>', options)).not.toContain('attributeName')
    expect(sanitize('<svg><a><svg:set attributeName="xlink:href:x" to="javascript:alert(1)"/></a></svg>', options)).not.toContain('attributeName')
    expect(sanitize('<animate attributeName="opacity" values="0;1">', options)).toContain('attributeName="opacity"')
    expect(sanitize('<animate attributeName="xml:space" values="preserve">', options)).toContain('attributeName="xml:space"')
  })

  it('blocks namespaced event handlers and extra-colon URL attributes even under permissive allowlists', () => {
    const permissive = { allowedTags: ['svg', 'a'], allowedAttributes: ['xlink:href', 'xlink:href:x', 'foo:href', 'svg:onclick'] }
    expect(sanitize('<svg><a xlink:href:x="javascript:alert(1)">go</a></svg>', permissive)).not.toContain('javascript:')
    expect(sanitize('<svg><a foo:href="javascript:alert(1)">go</a></svg>', permissive)).not.toContain('javascript:')
    expect(sanitize('<svg><a svg:onclick="alert(1)">go</a></svg>', permissive)).not.toContain('onclick')
    expect(sanitize('<svg><a xlink:href="https://example.com">go</a></svg>', permissive)).toContain('xlink:href="https://example.com"')
  })
})

describe('URLs', () => {
  it('decodes named character references before checking the scheme', () => {
    const urls = [
      'javascript&colon;alert(1)',
      'java&Tab;script:alert(1)',
      'java&NewLine;script&colon;alert(1)',
      '&Tab;javascript&#58alert(1)',
      '&#x6A;avascript&#x3a;alert(1)',
    ]
    for (const preset of ['basic', 'relaxed', 'markdown'] as const) {
      for (const url of urls)
        expect(sanitize(`<a href="${url}">x</a>`, preset)).toBe('<a>x</a>')
    }
    // Decoded once, as a browser does: this is a relative URL
    expect(sanitize('<a href="?q=a&amp;colon;b">x</a>', 'basic')).toBe('<a href="?q=a&amp;colon;b">x</a>')
  })

  it('hands urlValidator the URL the browser will request, and never lets it allow script', () => {
    const seen: string[] = []
    const options: SanitizerOptions = {
      allowedTags: ['a'],
      allowedAttributes: ['href'],
      urlValidator: (url) => {
        seen.push(url)
        return !url.startsWith('javascript:')
      },
    }
    expect(sanitize('<a href="&#106;avascript:alert(1)">x</a>', options)).toBe('<a>x</a>')
    expect(sanitize('<a href="java\nscript:alert(1)">x</a>', options)).toBe('<a>x</a>')
    expect(sanitize('<a href=" https://a.test/?a=1&amp;b=2 ">x</a>', options)).toContain('href')
    expect(seen).toEqual(['https://a.test/?a=1&b=2'])
    expect(sanitize('<a href="javascript:alert(1)">x</a>', { ...options, urlValidator: () => true })).toBe('<a>x</a>')
  })

  it('checks every URL of a srcset', () => {
    const ok = '<img srcset="a.png 1x, https://a.test/b.png 2x, data:image/png;base64,AA== 3x">'
    expect(sanitize(ok, 'relaxed')).toBe(ok)
    expect(sanitize('<img srcset="a.png 1x, ftp://a.test/b.png 2x">', 'relaxed')).toBe('<img>')
    expect(sanitize('<img srcset="a.png 1x,ftp://a.test/b.png 2x">', 'relaxed')).toBe('<img>')
  })

  it('allows an SVG data: URL as an image but not as a link', () => {
    const svg = 'data:image/svg+xml;base64,PHN2Zz4='
    expect(sanitize(`<img src="${svg}">`, 'relaxed')).toBe(`<img src="${svg}">`)
    expect(sanitize(`<a href="${svg}">x</a>`, 'relaxed')).toBe('<a>x</a>')
    expect(sanitize('<a href="data:application/xhtml+xml,x">x</a>', 'relaxed')).toBe('<a>x</a>')
  })
})

describe('styles', () => {
  const options: SanitizerOptions = { allowedTags: ['p'], allowedAttributes: ['style'], allowedStyles: ['color', 'width', 'background-image'] }
  const style = (value: string): string => sanitize(`<p style="${value}">x</p>`, options)

  it('sees a declaration written with character references', () => {
    expect(style('color: red&#59; position: fixed')).toBe('<p style="color: red">x</p>')
    expect(style('color: red&semi;position&colon;fixed')).toBe('<p style="color: red">x</p>')
  })

  it('sees through comments and escapes', () => {
    expect(style('width: exp/**/ression(1)')).toBe('<p>x</p>')
    expect(style('background-image: url(java\\73 cript:x)')).toBe('<p>x</p>')
  })

  it('drops a value that does not end where its declaration does', () => {
    expect(style('color: red; width: calc(1px')).toBe('<p style="color: red">x</p>')
    expect(style('color: \'a; width: 1px')).toBe('<p style="width: 1px">x</p>')
  })

  it('keeps an ampersand in a URL', () => {
    expect(style('background-image: url(https://a.test/?a=1&amp;b=2)')).toBe('<p style="background-image: url(https://a.test/?a=1&amp;b=2)">x</p>')
  })
})

describe('closing tags', () => {
  it('drops one that would close an element of the surrounding page', () => {
    expect(sanitize('</div></div><p>x</p>', 'basic')).toBe('<p>x</p>')
    expect(sanitize('<div>x</div></div>', 'basic')).toBe('<div>x</div>')
  })

  it('closes a transformed element under its new name', () => {
    const options: SanitizerOptions = {
      transformTag: (tagName, attributes) => tagName === 'i' ? null : { tagName: tagName === 'b' ? 'strong' : tagName, attributes },
    }
    expect(sanitize('<b>a <i>b</i></b>', options)).toBe('<strong>a b</strong>')
  })
})

describe('transformTag output', () => {
  const run = (tagName: string, attributes: Record<string, string>): string =>
    sanitize('<p>x</p>', { transformTag: () => ({ tagName, attributes }) })

  it('cannot bring script back', () => {
    expect(run('script', {})).toBe('x')
    expect(run('p onclick=alert(1)', {})).toBe('x')
    expect(run('a', { href: 'javascript:alert(1)', title: 't' })).toBe('<a title="t">x</a>')
    expect(run('a', { onclick: 'alert(1)' })).toBe('<a>x</a>')
    expect(run('a', { 'x onclick': 'alert(1)' })).toBe('<a>x</a>')
  })

  it('receives names in lower case', () => {
    let seen: Record<string, string> = {}
    sanitize('<A HREF="/x">y</A>', {
      allowedAttributes: ['href'],
      transformTag: (tagName, attributes) => {
        seen = attributes
        return { tagName, attributes }
      },
    })
    expect(seen).toEqual({ href: '/x' })
  })
})
