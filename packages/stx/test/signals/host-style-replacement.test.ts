import { describe, expect, it } from 'bun:test'
import { generateSignalsRuntime, generateSignalsRuntimeDev } from '../../src/signals'
import { setupStxTestDom } from '../../src/testing'
import { shimAttributes } from '../../test-utils/dom-runtime-shim'

declare const window: any
declare const document: any

describe.each([false, true])('browser style replacement (minify=%s)', (minify) => {
  it('clears removed bound properties, restores inline styles, and preserves :show', async () => {
    setupStxTestDom()
    new Function(minify ? generateSignalsRuntime() : generateSignalsRuntimeDev())()
    const styles = window.stx.state({ paddingLeft: '7px', paddingBottom: '5px' })
    const shown = window.stx.state(true)
    window.__stx_setup_style_replacement = () => ({ styles, shown })
    document.body.innerHTML = '<main data-stx="__stx_setup_style_replacement"><div id="field" style="padding-left:9px!important;width:18px;display:flex" x-style="styles" :show="shown"></div></main>'
    shimAttributes(document.body)
    document.dispatchEvent(new window.Event('DOMContentLoaded'))
    const waitFor = async (predicate: () => boolean) => {
      for (let i = 0; i < 50; i++) {
        if (predicate())
          return
        await new Promise(resolve => setTimeout(resolve, 10))
      }
    }
    const node = document.getElementById('field')
    await waitFor(() => node.style.paddingLeft === '7px')
    expect(node.style.paddingLeft).toBe('7px')
    expect(node.style.paddingBottom).toBe('5px')
    expect(node.style.width).toBe('18px')
    styles.set({})
    await waitFor(() => node.style.paddingLeft === '9px')
    expect(node.style.paddingLeft).toBe('9px')
    expect(node.style.getPropertyPriority('padding-left')).toBe('important')
    expect(node.style.getPropertyValue('padding-bottom')).toBe('')
    shown.set(false)
    styles.set({ display: 'grid', paddingLeft: '8px' })
    await waitFor(() => node.style.display === 'none')
    expect(node.style.display).toBe('none')
    styles.set(null)
    await new Promise(resolve => setTimeout(resolve, 30))
    expect(node.style.display).toBe('none')
    shown.set(true)
    await waitFor(() => node.style.display === 'flex' && node.style.paddingLeft === '9px')
    expect(node.style.display).toBe('flex')
    expect(node.style.paddingLeft).toBe('9px')
    styles.set('padding-left:4px!important; --tone: red')
    await waitFor(() => node.style.paddingLeft === '4px')
    expect(node.style.paddingLeft).toBe('4px')
    expect(node.style.getPropertyPriority('padding-left')).toBe('important')
    expect(node.style.getPropertyValue('--tone')).toBe('red')
    styles.set({})
    await waitFor(() => node.style.paddingLeft === '9px' && node.style.getPropertyValue('--tone') === '')
    expect(node.style.paddingLeft).toBe('9px')
    expect(node.style.getPropertyValue('--tone')).toBe('')
    expect(node.style.width).toBe('18px')
  })
})
