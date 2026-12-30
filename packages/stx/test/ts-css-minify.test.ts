import { describe, expect, it } from 'bun:test'
import { dedupeIconMaskUrls, minifyCssText } from '../src/dev-server/ts-css'
import { mergeCssConfig } from '../src/ts-css-config'

describe('minifyCssText', () => {
  it('strips comments and redundant whitespace while keeping valid CSS syntax', () => {
    const input = `
      /* stx role tokens — generated */
      :root {
        --bg: #f1ecdd;
        --muted: #5c5446;
      }

      @media (min-width: 640px) {
        .sm\\:grid {
          display: grid;
          width: calc( 100% - 1rem );
        }
      }

      html.dark:not(.marketing) body {
        color: var(--ink);
      }

      .a :hover {
        content: "a { b } /* keep */";
      }

      .empty-var {
        --tw-empty: ;
        color: red;
      }
    `

    const output = minifyCssText(input)
    expect(output).not.toContain('/* stx role tokens')
    expect(output).toContain(':root{--bg:#f1ecdd;--muted:#5c5446}')
    expect(output).toContain('@media (min-width:640px){.sm\\:grid{display:grid;width:calc(100% - 1rem)}}')
    expect(output).toContain('html.dark:not(.marketing) body{color:var(--ink)}')
    expect(output).toContain('.a :hover{content:"a { b } /* keep */"}')
    expect(output).toContain('.empty-var{--tw-empty: ;color:red}')
  })

  it('deduplicates repeated -webkit-mask and mask SVG data URIs via --stx-icon (#2381)', () => {
    const svgUrl = 'url("data:image/svg+xml;utf8,%3Csvg xmlns=\'http://www.w3.org/2000/svg\' viewBox=\'0 0 24 24\'%3E%3Cpath d=\'M1 1\'/%3E%3C/svg%3E")'
    const input = `
      .i-test-home {
        display: inline-block;
        width: 1em;
        height: 1em;
        background-color: currentColor;
        -webkit-mask: ${svgUrl} no-repeat;
        mask: ${svgUrl} no-repeat;
        -webkit-mask-size: 100% 100%;
        mask-size: 100% 100%;
      }
      @media (min-width: 640px) {
        .sm\\:i-test-gear {
          -webkit-mask-image: ${svgUrl};
          mask-image: ${svgUrl};
        }
      }
      .different-masks {
        -webkit-mask: url("data:image/svg+xml;utf8,%3Csvg%3E1%3C/svg%3E") no-repeat;
        mask: url("data:image/svg+xml;utf8,%3Csvg%3E2%3C/svg%3E") no-repeat;
      }
    `

    const deduped = dedupeIconMaskUrls(input)
    // Idempotent when called twice
    expect(dedupeIconMaskUrls(deduped)).toBe(deduped)

    const minified = minifyCssText(input)
    expect(minified).toContain(`--stx-icon:${svgUrl};-webkit-mask:var(--stx-icon) no-repeat;mask:var(--stx-icon) no-repeat`)
    expect(minified).toContain(`--stx-icon:${svgUrl};-webkit-mask-image:var(--stx-icon);mask-image:var(--stx-icon)`)
    // Original SVG URI now appears once per icon rule (2 total, down from 4)
    expect(minified.split('data:image/svg+xml;utf8,%3Csvg xmlns').length - 1).toBe(2)
    // Mismatched masks stay untouched
    expect(minified).toContain('.different-masks{-webkit-mask:url("data:image/svg+xml;utf8,%3Csvg%3E1%3C/svg%3E") no-repeat;mask:url("data:image/svg+xml;utf8,%3Csvg%3E2%3C/svg%3E") no-repeat}')
  })
})

describe('mergeCssConfig production minify default', () => {
  it('defaults minify to true in production unless explicitly disabled', () => {
    const prevNodeEnv = process.env.NODE_ENV
    const prevAppEnv = process.env.APP_ENV
    try {
      process.env.NODE_ENV = 'production'
      delete process.env.APP_ENV
      expect(mergeCssConfig({}, {}).minify).toBe(true)
      expect(mergeCssConfig({}, { minify: false }).minify).toBe(false)

      process.env.NODE_ENV = 'development'
      expect(mergeCssConfig({}, {}).minify).toBe(false)
      expect(mergeCssConfig({}, { minify: true }).minify).toBe(true)
    }
    finally {
      if (prevNodeEnv === undefined) delete process.env.NODE_ENV
      else process.env.NODE_ENV = prevNodeEnv
      if (prevAppEnv === undefined) delete process.env.APP_ENV
      else process.env.APP_ENV = prevAppEnv
    }
  })
})
