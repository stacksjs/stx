import { describe, expect, it } from 'bun:test'
import * as entities from 'entities'
import { decodeHTML, decodeHTMLAttribute, escapeAttribute } from '../src/html-entities'

const PARTS = ['a', ' ', ';', '&', '&&', '&amp;', '&AMP;', '&Amp;', '&amp', '&lt;', '&lt', '&gt;', '&quot;', '&#39;', '&#34;', '&#x27;', '&#X27;', '&#x27', '&nbsp;', '&copy', '&#8364;', '&#', '#39;', 'amp;', '=', '"', '<', '>', '\'', '\u00A0', 'é', '😀', '&notit;', '&1']

describe('HTML entities', () => {
  it('decodes and escapes as the entities package does', () => {
    for (const a of PARTS) {
      for (const b of PARTS) {
        for (const c of PARTS) {
          const text = a + b + c
          if (decodeHTML(text) !== entities.decodeHTML(text)) expect({ text, decoded: decodeHTML(text) }).toEqual({ text, decoded: entities.decodeHTML(text) })
          if (decodeHTMLAttribute(text) !== entities.decodeHTMLAttribute(text)) expect({ text, value: decodeHTMLAttribute(text) }).toEqual({ text, value: entities.decodeHTMLAttribute(text) })
          if (escapeAttribute(text) !== entities.escapeAttribute(text)) expect({ text, escaped: escapeAttribute(text) }).toEqual({ text, escaped: entities.escapeAttribute(text) })
        }
      }
    }
    expect(decodeHTML('a &amp;&amp; b &lt; &quot;c&#39;')).toBe('a && b < "c\'')
  })

  it('does not load the table of entities for the common ones', async () => {
    const script = `
      const { decodeHTML, decodeHTMLAttribute, escapeAttribute } = await import(${JSON.stringify(new URL('../src/html-entities.ts', import.meta.url).href)})
      const isLoaded = () => Object.keys(require.cache).some(file => file.includes('/entities/'))
      decodeHTML('a &amp; b && c'); decodeHTMLAttribute('&quot;x&quot;'); escapeAttribute('"&"')
      const before = isLoaded()
      console.log(before, decodeHTML('&copy;'), isLoaded())
    `
    const run = Bun.spawn([process.execPath, '-e', script], { cwd: import.meta.dir, stdout: 'pipe', stderr: 'pipe' })
    expect((await new Response(run.stdout).text()).trim()).toBe('false © true')
  })
})
