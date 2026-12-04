import { describe, expect, it } from 'bun:test'
import { minifyCssText } from '../src/dev-server/ts-css'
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
