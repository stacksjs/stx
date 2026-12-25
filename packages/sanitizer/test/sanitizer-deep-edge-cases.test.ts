import { describe, expect, it } from 'bun:test'
import defaultSanitize, {
  basic,
  escape,
  getPreset,
  isSafe,
  markdown,
  relaxed,
  sanitize,
  sanitizeWithInfo,
  strict,
  stripTags,
} from '../src/index'

const ALL_DANGEROUS_TAGS = [
  'script',
  'iframe',
  'object',
  'embed',
  'applet',
  'base',
  'link',
  'meta',
  'style',
] as const

const ALL_URL_ATTRIBUTES = [
  'href',
  'src',
  'action',
  'formaction',
  'data',
  'poster',
  'cite',
  'background',
  'longdesc',
] as const

describe('sanitizer deep edge cases', () => {
  describe('exports and default behavior', () => {
    it('exports default sanitize identical to named sanitize', () => {
      expect(defaultSanitize).toBe(sanitize)
      expect(defaultSanitize('<script>x</script><p>ok</p>', 'basic')).toBe('x<p>ok</p>')
    })

    it('with no options (allowedTags: []), strips dangerous tags and all attributes while keeping non-dangerous tags', () => {
      const info = sanitizeWithInfo('<div class="foo"><script>bad</script><span>hi</span></div>')
      expect(info.html).toBe('<div>bad<span>hi</span></div>')
      expect(info.modified).toBe(true)
      expect(info.removedTags).toEqual(['script'])
      expect(info.removedAttributes).toEqual(['class'])
    })
  })

  describe('all 9 dangerous tags (case, closing, self-closing, explicit allowlist override)', () => {
    it('strips all 9 dangerous tags across lowercase, uppercase, mixed-case, closing, and self-closing forms', () => {
      for (const tag of ALL_DANGEROUS_TAGS) {
        const upper = tag.toUpperCase()
        const mixed = tag[0].toUpperCase() + tag.slice(1, 2).toLowerCase() + tag.slice(2).toUpperCase()

        const cases = [
          `<${tag}>inner</${tag}>`,
          `<${upper} id="x">inner</${upper}>`,
          `<${mixed} attr="1">inner</${mixed}>`,
          `<${tag} src="https://evil.test" />`,
          `<${upper}/>`,
        ]

        for (const html of cases) {
          const info = sanitizeWithInfo(html, { allowedTags: [tag, 'p'] })
          expect(info.html.toLowerCase()).not.toContain(`<${tag}`)
          expect(info.html.toLowerCase()).not.toContain(`</${tag}`)
          expect(info.modified).toBe(true)
          expect(info.removedTags).toEqual([tag])
        }
      }
    })

    it('escapes dangerous tags instead of stripping when stripTags is false', () => {
      for (const tag of ALL_DANGEROUS_TAGS) {
        const html = `<${tag} id="x">body</${tag}>`
        const info = sanitizeWithInfo(html, { stripTags: false })

        expect(info.html).toBe(`&lt;${tag} id=&quot;x&quot;&gt;body&lt;/${tag}&gt;`)
        expect(info.modified).toBe(true)
        expect(info.removedTags).toEqual([tag])
      }
    })

    it('escapes disallowed non-dangerous tags when stripTags is false', () => {
      const html = `<div data-x='1'><p>keep</p></div>`
      const info = sanitizeWithInfo(html, {
        allowedTags: ['p'],
        stripTags: false,
      })

      expect(info.html).toBe('&lt;div data-x=&#39;1&#39;&gt;<p>keep</p>&lt;/div&gt;')
      expect(info.modified).toBe(true)
      expect(info.removedTags).toEqual(['div'])
    })
  })

  describe('all 9 URL attributes and dangerous scheme/control-char obfuscation', () => {
    it('blocks dangerous schemes and allows safe schemes on every one of the 9 URL attributes', () => {
      for (const attr of ALL_URL_ATTRIBUTES) {
        const opts = {
          allowedTags: ['div'],
          allowedAttributes: { div: [attr] },
          allowedSchemes: ['http', 'https'],
        }

        const unsafe = sanitizeWithInfo(`<div ${attr}="javascript:alert(1)">ok</div>`, opts)
        expect(unsafe.html).toBe('<div>ok</div>')
        expect(unsafe.modified).toBe(true)
        expect(unsafe.removedAttributes).toEqual([attr])

        const upperAttr = sanitizeWithInfo(`<div ${attr.toUpperCase()}="javascript:alert(1)">ok</div>`, opts)
        expect(upperAttr.html).toBe('<div>ok</div>')
        expect(upperAttr.removedAttributes).toEqual([attr])

        const safe = sanitizeWithInfo(`<div ${attr}="https://example.com/res">ok</div>`, opts)
        expect(safe.html).toBe(`<div ${attr}="https://example.com/res">ok</div>`)
        expect(safe.modified).toBe(false)
        expect(safe.removedAttributes).toBeUndefined()
      }
    })

    it('blocks ASCII control characters (\\x00-\\x1F) and whitespace injected into dangerous schemes', () => {
      const obfuscatedUrls = [
        'java\x00script:alert(1)',
        'java\x01\x07\x08\x1Fscript:alert(1)',
        '\x00\x0B\x0Cjavascript:alert(1)',
        'j\ta\nv\ra\x00s\x1Fc\x0Er\x0Fi\x10p\x11t:alert(1)',
        'vb\tscript:msgbox(1)',
        'vb\x00script:msgbox(1)',
        'VB\r\nSCRIPT:msgbox(1)',
        'fi\x00le:///etc/passwd',
        '  \x1Ffile:///C:/Windows/win.ini',
        'data:\x00text/html;base64,PHNjcmlwdD4=',
        'da\tta:text/html;base64,PHNjcmlwdD4=',
        'DATA:TEXT/HTML,hello',
      ]

      for (const url of obfuscatedUrls) {
        const info = sanitizeWithInfo(`<a href="${url}">click</a>`, {
          allowedTags: ['a'],
          allowedAttributes: { a: ['href'] },
          allowedSchemes: ['http', 'https', 'data'],
        })
        expect(info.html).toBe('<a>click</a>')
        expect(info.modified).toBe(true)
        expect(info.removedAttributes).toEqual(['href'])
      }
    })

    it('handles ">" inside quoted attribute values without truncating the tag', () => {
      const info = sanitizeWithInfo('<a href="data:text/html,<script>alert(1)</script>">click</a>', 'relaxed')
      expect(info.html).toBe('<a>click</a>')
      expect(info.removedAttributes).toEqual(['href'])
      expect(info.modified).toBe(true)

      const safeTitle = sanitizeWithInfo('<a href="https://example.com" title="a > b">click</a>', 'basic')
      expect(safeTitle.html).toBe('<a href="https://example.com" title="a > b">click</a>')
      expect(safeTitle.modified).toBe(false)
    })

    it('allows relative, fragment, and query URLs without colons', () => {
      const safeRelatives = [
        '/docs/getting-started',
        './local/page.html',
        '../parent/image.png',
        '#section-heading',
        '?page=2&sort=asc',
        'plain-relative-path',
      ]

      for (const url of safeRelatives) {
        const info = sanitizeWithInfo(`<a href="${url}">link</a>`, 'basic')
        expect(info.html).toBe(`<a href="${url}">link</a>`)
        expect(info.modified).toBe(false)
      }
    })

    it('rejects disallowed non-dangerous schemes like ftp: and custom schemes unless listed in allowedSchemes', () => {
      const blocked = sanitizeWithInfo('<a href="ftp://files.example.com/a.zip">ftp</a>', 'basic')
      expect(blocked.html).toBe('<a>ftp</a>')
      expect(blocked.removedAttributes).toEqual(['href'])

      const allowed = sanitizeWithInfo('<a href="ftp://files.example.com/a.zip">ftp</a>', {
        allowedTags: ['a'],
        allowedAttributes: { a: ['href'] },
        allowedSchemes: ['ftp'],
      })
      expect(allowed.html).toBe('<a href="ftp://files.example.com/a.zip">ftp</a>')
      expect(allowed.modified).toBe(false)
    })

    it('still blocks dangerous schemes even when allowedSchemes is empty', () => {
      const opts = {
        allowedTags: ['a'],
        allowedAttributes: { a: ['href'] },
        allowedSchemes: [],
      }

      expect(sanitize('<a href="javascript:void(0)">x</a>', opts)).toBe('<a>x</a>')
      expect(sanitize('<a href="vbscript:x">x</a>', opts)).toBe('<a>x</a>')
      expect(sanitize('<a href="file:///etc/hosts">x</a>', opts)).toBe('<a>x</a>')
      expect(sanitize('<a href="data:text/html,hi">x</a>', opts)).toBe('<a>x</a>')
      // Non-dangerous custom scheme passes when allowedSchemes is empty
      expect(sanitize('<a href="custom://resource">x</a>', opts)).toBe('<a href="custom://resource">x</a>')
    })

    it('delegates URL checks to custom urlValidator when provided', () => {
      const opts = {
        allowedTags: ['a'],
        allowedAttributes: { a: ['href'] },
        urlValidator: (url: string) => url.startsWith('https://trusted.example/'),
      }

      expect(sanitize('<a href="https://trusted.example/ok">ok</a>', opts)).toBe('<a href="https://trusted.example/ok">ok</a>')
      expect(sanitize('<a href="https://other.example/no">no</a>', opts)).toBe('<a>no</a>')
    })

    it('allows relative URLs containing a colon in path, query, or hash when allowedSchemes is non-empty', () => {
      for (const url of ['/search?time=12:30', './item:1', '#section:top', '?filter=a:b']) {
        const info = sanitizeWithInfo(`<a href="${url}">time</a>`, 'basic')
        expect(info.html).toBe(`<a href="${url}">time</a>`)
        expect(info.modified).toBe(false)
        expect(info.removedAttributes).toBeUndefined()
      }
    })

    it('blocks entity-encoded dangerous schemes even when allowedSchemes is empty and survives out-of-range code points', () => {
      const opts = {
        allowedTags: ['a'],
        allowedAttributes: { a: ['href'] },
        allowedSchemes: [],
      }
      expect(sanitize('<a href="&#106;&#97;&#118;&#97;&#115;&#99;&#114;&#105;&#112;&#116;&#58;alert(1)">x</a>', opts)).toBe('<a>x</a>')
      expect(sanitize('<a href="&#x6a;avascript:alert(1)">x</a>', opts)).toBe('<a>x</a>')
      expect(() => sanitize('<a href="&#99999999999;test">x</a>', opts)).not.toThrow()
    })
  })

  describe('allowedAttributes formats and data-/aria- matrix', () => {
    it('supports global string[] allowedAttributes format across all tags', () => {
      const html = '<div class="box" id="d1" title="t" role="main"><a href="https://a.test" class="lnk" target="_blank">go</a></div>'
      const info = sanitizeWithInfo(html, {
        allowedTags: ['div', 'a'],
        allowedAttributes: ['class', 'href'],
      })

      expect(info.html).toBe('<div class="box"><a href="https://a.test" class="lnk">go</a></div>')
      expect(info.removedAttributes).toEqual(['id', 'title', 'role', 'target'])
    })

    it('supports per-tag object allowedAttributes with and without "*" wildcard', () => {
      const withoutWildcard = sanitizeWithInfo(
        '<div class="d"><a href="https://a.test" class="a">x</a><img src="x.png" href="https://b.test"></div>',
        {
          allowedTags: ['div', 'a', 'img'],
          allowedAttributes: { a: ['href'], img: ['src'] },
        },
      )
      expect(withoutWildcard.html).toBe('<div><a href="https://a.test">x</a><img src="x.png"></div>')

      const withWildcard = sanitizeWithInfo(
        '<div class="d" id="i"><a href="https://a.test" class="a">x</a><img src="x.png" class="pic"></div>',
        {
          allowedTags: ['div', 'a', 'img'],
          allowedAttributes: { '*': ['class'], a: ['href'], img: ['src'] },
        },
      )
      expect(withWildcard.html).toBe('<div class="d"><a href="https://a.test" class="a">x</a><img src="x.png" class="pic"></div>')
      expect(withWildcard.removedAttributes).toEqual(['id'])
    })

    it('rejects all attributes (including data- and aria-) when allowedAttributes is explicitly undefined', () => {
      const info = sanitizeWithInfo(
        '<div class="x" data-id="1" aria-label="lbl">hi</div>',
        {
          allowedTags: ['div'],
          allowedAttributes: undefined,
          allowDataAttributes: true,
          allowAriaAttributes: true,
        },
      )

      expect(info.html).toBe('<div>hi</div>')
      expect(info.removedAttributes).toEqual(['class', 'data-id', 'aria-label'])
    })

    it('enforces the full 2x2 matrix of allowDataAttributes x allowAriaAttributes', () => {
      const html = '<div data-id="42" DATA-ROLE="card" aria-label="Card" ARIA-HIDDEN="true">ok</div>'
      const base = { allowedTags: ['div'], allowedAttributes: {} }

      const ff = sanitizeWithInfo(html, { ...base, allowDataAttributes: false, allowAriaAttributes: false })
      expect(ff.html).toBe('<div>ok</div>')
      expect(ff.removedAttributes).toEqual(['data-id', 'data-role', 'aria-label', 'aria-hidden'])

      const tf = sanitizeWithInfo(html, { ...base, allowDataAttributes: true, allowAriaAttributes: false })
      expect(tf.html).toBe('<div data-id="42" DATA-ROLE="card">ok</div>')
      expect(tf.removedAttributes).toEqual(['aria-label', 'aria-hidden'])

      const ft = sanitizeWithInfo(html, { ...base, allowDataAttributes: false, allowAriaAttributes: true })
      expect(ft.html).toBe('<div aria-label="Card" ARIA-HIDDEN="true">ok</div>')
      expect(ft.removedAttributes).toEqual(['data-id', 'data-role'])

      const tt = sanitizeWithInfo(html, { ...base, allowDataAttributes: true, allowAriaAttributes: true })
      expect(tt.html).toBe(html)
      expect(tt.modified).toBe(false)
      expect(tt.removedAttributes).toBeUndefined()
    })

    it('strips event handlers matching /^on\\w+/i while preserving non-event attributes', () => {
      const info = sanitizeWithInfo(
        '<div onclick="x" ONMOUSEENTER="y" on1="z" class="ok">hi</div>',
        { allowedTags: ['div'], allowedAttributes: ['class', 'onclick', 'onmouseenter', 'on1'] },
      )
      expect(info.html).toBe('<div class="ok">hi</div>')
      expect(info.removedAttributes).toEqual(['onclick', 'onmouseenter', 'on1'])
    })
  })

  describe('sanitizeStyle edge cases', () => {
    const styleOpts = {
      allowedTags: ['div'],
      allowedAttributes: { div: ['style'] },
      allowedStyles: ['color', 'font-size', 'background-image', 'width'],
    }

    it('filters disallowed CSS properties, normalizes uppercase property names, and handles extra semicolons', () => {
      const html = '<div style=";;;COLOR: red;  FONT-SIZE: 14px;; position: fixed; ; ">hi</div>'
      const out = sanitize(html, styleOpts)

      expect(out).toBe('<div style="color: red; font-size: 14px">hi</div>')
    })

    it('skips malformed style declarations missing colons', () => {
      const html = '<div style="no-colon-here; color: blue; also-broken; font-size: 12px">hi</div>'
      const out = sanitize(html, styleOpts)

      expect(out).toBe('<div style="color: blue; font-size: 12px">hi</div>')
    })

    it('blocks expression() and javascript: CSS values case-insensitively', () => {
      const cases = [
        '<div style="width: expression(alert(1)); color: green">x</div>',
        '<div style="width: ExPrEsSiOn(document.cookie); color: green">x</div>',
        '<div style="background-image: url(javascript:alert(1)); color: green">x</div>',
        '<div style="background-image: url(JaVaScRiPt:alert(1)); color: green">x</div>',
      ]

      for (const html of cases) {
        const out = sanitize(html, styleOpts)
        expect(out).toBe('<div style="color: green">x</div>')
      }
    })

    it('preserves colons inside allowed CSS values such as https URLs', () => {
      const html = '<div style="background-image: url(https://cdn.example.com/bg.png)">x</div>'
      const out = sanitize(html, styleOpts)

      expect(out).toBe('<div style="background-image: url(https://cdn.example.com/bg.png)">x</div>')
    })

    it('omits style attribute and records it in removedAttributes when all CSS properties are filtered out', () => {
      const html = '<div style="position: absolute; width: expression(1); background-image: url(vbscript:x)">x</div>'
      const info = sanitizeWithInfo(html, styleOpts)

      expect(info.html).toBe('<div>x</div>')
      expect(info.modified).toBe(true)
      expect(info.removedAttributes).toEqual(['style'])
    })

    it('passes style attribute through unchanged when allowedStyles is omitted', () => {
      const html = '<div style="color: red; padding: 8px;">x</div>'
      const out = sanitize(html, {
        allowedTags: ['div'],
        allowedAttributes: { div: ['style'] },
      })

      expect(out).toBe('<div style="color: red; padding: 8px;">x</div>')
    })
  })

  describe('transformTag edge cases', () => {
    it('modifies tagName only and marks result as modified', () => {
      const info = sanitizeWithInfo('<b class="lead">bold</b>', {
        allowedTags: ['b', 'strong'],
        allowedAttributes: ['class'],
        transformTag: (tagName, attributes) => (tagName === 'b' ? { tagName: 'strong', attributes } : { tagName, attributes }),
      })

      expect(info.html).toBe('<strong class="lead">bold</strong>')
      expect(info.modified).toBe(true)
    })

    it('modifies attributes only (adding rel/target) and escapes double quotes in attribute values', () => {
      const info = sanitizeWithInfo('<a href="https://example.com">link</a>', {
        allowedTags: ['a'],
        allowedAttributes: { a: ['href'] },
        transformTag: (tagName, attributes) => {
          if (tagName === 'a') {
            return {
              tagName,
              attributes: { ...attributes, rel: 'noopener noreferrer', title: 'Say "hi"' },
            }
          }
          return { tagName, attributes }
        },
      })

      expect(info.html).toBe('<a href="https://example.com" rel="noopener noreferrer" title="Say &quot;hi&quot;">link</a>')
      expect(info.modified).toBe(true)
    })

    it('leaves modified as false when transformTag returns unchanged tagName and attributes', () => {
      const info = sanitizeWithInfo('<p class="note">unchanged</p>', {
        allowedTags: ['p'],
        allowedAttributes: ['class'],
        transformTag: (tagName, attributes) => ({ tagName, attributes }),
      })

      expect(info.html).toBe('<p class="note">unchanged</p>')
      expect(info.modified).toBe(false)
      expect(info.removedTags).toBeUndefined()
    })

    it('removes tag and records it in removedTags when transformTag returns null', () => {
      const info = sanitizeWithInfo('<span class="drop">bye</span><p>stay</p>', {
        allowedTags: ['span', 'p'],
        allowedAttributes: ['class'],
        transformTag: (tagName, attributes) => (tagName === 'span' ? null : { tagName, attributes }),
      })

      expect(info.html).not.toContain('<span')
      expect(info.html).toContain('<p>stay</p>')
      expect(info.modified).toBe(true)
      expect(info.removedTags).toEqual(['span'])
    })

    it('parses single-quoted and unquoted attributes cleanly before passing to transformTag', () => {
      const captured: Record<string, string>[] = []
      const html = `<a href='https://example.com' title=Greeting>go</a>`
      const out = sanitize(html, {
        allowedTags: ['a'],
        allowedAttributes: { a: ['href', 'title'] },
        transformTag: (tagName, attributes) => {
          captured.push(attributes)
          return { tagName, attributes: { ...attributes, target: '_blank' } }
        },
      })

      expect(captured).toEqual([{ href: 'https://example.com', title: 'Greeting' }])
      expect(out).toBe('<a href="https://example.com" title="Greeting" target="_blank">go</a>')
    })
  })

  describe('presets and getPreset', () => {
    it('returns the exact preset objects and falls back to basic for unknown preset names', () => {
      expect(getPreset('strict')).toBe(strict)
      expect(getPreset('basic')).toBe(basic)
      expect(getPreset('relaxed')).toBe(relaxed)
      expect(getPreset('markdown')).toBe(markdown)
      expect(getPreset('unknown')).toBe(basic)
      expect(getPreset('')).toBe(basic)
      expect(getPreset('STRICT')).toBe(basic)
    })

    it('markdown preset preserves task-list checkbox inputs and strips data-/aria- attributes', () => {
      const html = '<ul><li><input type="checkbox" checked disabled onclick="x" name="bad" data-task="1" aria-label="done"> Done</li></ul>'
      const info = sanitizeWithInfo(html, 'markdown')

      expect(info.html).toBe('<ul><li><input type="checkbox" checked disabled> Done</li></ul>')
      expect(info.modified).toBe(true)
      expect(info.removedAttributes).toEqual(['onclick', 'name', 'data-task', 'aria-label'])
    })

    it('markdown preset allows syntax-highlighting class and global id on code, table align/scope, and strips disallowed attrs', () => {
      const html = '<pre><code class="language-ts" id="c1" style="color:red" title="t">const x = 1</code></pre><table><tr><th align="left" scope="col">H</th><td align="right">V</td></tr></table>'
      const out = sanitize(html, 'markdown')

      expect(out).toContain('<code class="language-ts" id="c1">')
      expect(out).not.toContain('style=')
      expect(out).not.toContain('title=')
      expect(out).toContain('<th align="left" scope="col">')
      expect(out).toContain('<td align="right">')
    })

    it('relaxed preset allows media tags, poster/controls, data: image URIs, data-* and aria-* while blocking data:text/html', () => {
      const safeMedia = '<video src="https://cdn.test/v.mp4" poster="data:image/png;base64,abc" controls width="320" data-player="1" aria-label="Demo"><source src="https://cdn.test/v.webm" type="video/webm"><track src="/subs.vtt" kind="subtitles" srclang="en" label="English"></video><audio src="https://cdn.test/a.mp3" controls preload="none"></audio>'
      const safeInfo = sanitizeWithInfo(safeMedia, 'relaxed')

      expect(safeInfo.html).toBe(safeMedia)
      expect(safeInfo.modified).toBe(false)

      const unsafeDataHtml = '<img src="data:text/html;base64,PHNjcmlwdD4=" alt="x">'
      const unsafeInfo = sanitizeWithInfo(unsafeDataHtml, 'relaxed')
      expect(unsafeInfo.html).toBe('<img alt="x">')
      expect(unsafeInfo.removedAttributes).toEqual(['src'])
    })

    it('strict preset allows basic text formatting and aria-* while stripping links, images, divs, and data-*', () => {
      const html = '<p class="lead" aria-live="polite" data-track="1"><strong>Bold</strong> <a href="https://a.test">link</a><img src="x.png"></p>'
      const info = sanitizeWithInfo(html, 'strict')

      expect(info.html).toBe('<p class="lead" aria-live="polite"><strong>Bold</strong> link</p>')
      expect(info.removedTags).toEqual(['a', 'img'])
      expect(info.removedAttributes).toEqual(['data-track'])
    })
  })

  describe('sanitizeWithInfo, isSafe, escape, and stripTags', () => {
    it('deduplicates removedTags and removedAttributes across repeated violations', () => {
      const html = '<script>1</script><SCRIPT>2</SCRIPT><iframe src="a"></iframe><p onclick="a" ONCLICK="b" style="color:red" style="color:blue">hi</p>'
      const info = sanitizeWithInfo(html, 'basic')

      expect(info.modified).toBe(true)
      expect(info.removedTags).toEqual(['script', 'iframe'])
      expect(info.removedAttributes).toEqual(['onclick', 'style'])
    })

    it('returns modified: false and undefined removed lists for clean HTML', () => {
      const html = '<p class="intro">Hello <strong>world</strong></p>'
      const info = sanitizeWithInfo(html, 'basic')

      expect(info).toEqual({
        html,
        modified: false,
        removedTags: undefined,
        removedAttributes: undefined,
      })
      expect(isSafe(html, 'basic')).toBe(true)
    })

    it('marks comment removal as modified with undefined removedTags and preserves comments when allowComments is true', () => {
      const html = '<!-- secret --><p>ok</p><!-- end -->'

      const stripped = sanitizeWithInfo(html, 'basic')
      expect(stripped.html).toBe('<p>ok</p>')
      expect(stripped.modified).toBe(true)
      expect(stripped.removedTags).toBeUndefined()
      expect(isSafe(html, 'basic')).toBe(false)

      const kept = sanitizeWithInfo(html, { allowedTags: ['p'], allowComments: true })
      expect(kept.html).toBe(html)
      expect(kept.modified).toBe(false)
      expect(isSafe(html, { allowedTags: ['p'], allowComments: true })).toBe(true)
    })

    it('escape escapes all 5 HTML special characters (&, <, >, ", \')', () => {
      expect(escape('&')).toBe('&amp;')
      expect(escape('<')).toBe('&lt;')
      expect(escape('>')).toBe('&gt;')
      expect(escape('"')).toBe('&quot;')
      expect(escape('\'')).toBe('&#39;')
      expect(escape(`<a href="x?a=1&b=2" title='it'>&</a>`)).toBe(
        '&lt;a href=&quot;x?a=1&amp;b=2&quot; title=&#39;it&#39;&gt;&amp;&lt;/a&gt;',
      )
      expect(escape('')).toBe('')
      expect(escape('&amp;')).toBe('&amp;amp;')
    })

    it('stripTags strips nested tags, self-closing tags, attributes, and comments and leaves no < that could open a tag', () => {
      expect(stripTags('<div><p>Hello <b><span>world</span></b>!</p></div>')).toBe('Hello world!')
      expect(stripTags('before<!-- hidden comment -->after')).toBe('beforeafter')
      expect(stripTags('<img src="a.png" alt="pic" /><br/>text')).toBe('text')
      expect(stripTags('5 < 10 and unclosed <div class="x"')).toBe('5 < 10 and unclosed < div class="x"')
      expect(stripTags('plain text')).toBe('plain text')
      expect(stripTags('')).toBe('')
    })
  })
})
