import { describe, expect, it } from 'bun:test'
import { SIGNALS_HEAD_RUNTIME } from '../../src/client/signals-head-runtime'
import { generateSignalsRuntimeDev } from '../../src/signals'

describe('signals head runtime boundary', () => {
  it('assembles the head fragment exactly once', () => {
    const runtime = generateSignalsRuntimeDev()
    const first = runtime.indexOf(SIGNALS_HEAD_RUNTIME)

    expect(first).toBeGreaterThan(-1)
    expect(runtime.indexOf(SIGNALS_HEAD_RUNTIME, first + 1)).toBe(-1)
  })

  it('keeps document head and SEO helpers together', () => {
    expect(SIGNALS_HEAD_RUNTIME).toContain('function useHead(config)')
    expect(SIGNALS_HEAD_RUNTIME).toContain('function useSeoMeta(config)')
    expect(SIGNALS_HEAD_RUNTIME).toContain('document.documentElement.setAttribute(hk, hv)')
  })

  it('gives each media query its own meta tag, and updates the matching one', () => {
    class Tag {
      attributes = new Map<string, string>()
      getAttribute(name: string): string | null { return this.attributes.get(name) ?? null }
      setAttribute(name: string, value: string): void { this.attributes.set(name, value) }
    }
    const tags: Tag[] = []
    const document = {
      readyState: 'complete',
      createElement: () => new Tag(),
      querySelectorAll: () => tags,
      head: { appendChild: (tag: Tag) => tags.push(tag) },
    }
    // eslint-disable-next-line no-new-func
    const useHead = new Function('document', `${SIGNALS_HEAD_RUNTIME}; return useHead`)(document)
    const scheme = (name: string, content: string) => ({ name: 'theme-color', content, media: `(prefers-color-scheme: ${name})` })
    useHead({ meta: [scheme('light', '#fff'), scheme('dark', '#000')] })
    useHead({ meta: [scheme('dark', '#111')] })
    expect(tags.map(tag => tag.getAttribute('content'))).toEqual(['#fff', '#111'])
    expect(tags.map(tag => tag.getAttribute('media'))).toEqual(['(prefers-color-scheme: light)', '(prefers-color-scheme: dark)'])
  })
})
