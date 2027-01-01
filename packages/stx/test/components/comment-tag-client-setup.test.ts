/**
 * Regression tests for stacksjs/stx#2400:
 * A tag name (such as `<style>`, `<script>`, or `<template>`) written inside a
 * component's `{{-- ... --}}` template comment must not disrupt script/style
 * extraction or prevent the component's `<script client>` setup from running.
 */
import { afterEach, describe, expect, it } from 'bun:test'
import { stripTemplateComments } from '../../src/html-masking'
import { boot, closeBrowser, layout, page, renderApp, settle } from '../router/spa-harness'

afterEach(() => {
  closeBrowser()
})

describe('stripTemplateComments (#2400)', () => {
  it('removes {{-- ... --}} comments naming tags while preserving literal comment markers inside scripts and styles', () => {
    const source = `{{-- Markup and the <style> and <script> travel together. --}}
<script client>
const example = '{{-- keep <style> inside string --}}'
</script>
<style>
/* {{-- keep inside css --}} */
.box { color: red; }
</style>
{{-- trailing <template> note --}}
<div class="box">ok</div>`

    const cleaned = stripTemplateComments(source)
    expect(cleaned).not.toContain('travel together')
    expect(cleaned).not.toContain('trailing <template> note')
    expect(cleaned).toContain('{{-- keep <style> inside string --}}')
    expect(cleaned).toContain('/* {{-- keep inside css --}} */')
    expect(cleaned).toContain('<div class="box">ok</div>')
  })
})

describe('component {{-- --}} comment naming a tag does not stop client setup (#2400)', () => {
  const probeA = `{{-- Markup and the <style> travel together. --}}
<script>
const { label } = defineProps<{ label: string }>()
</script>

<script client>
const probeItems: string[] = ['a', 'b']
function probeClass(): string {
  return 'is-on'
}
</script>

<div class="probe-A"><span :class="probeClass()">{{ label }}</span><i :for="x in probeItems">{{ x }}</i></div>`

  const probeB = probeA.replace('<style>', 'style block').replace('probe-A', 'probe-B')

  it('hydrates ProbeA identically to ProbeB when a {{-- --}} comment names <style>', async () => {
    const app = await renderApp({
      'layouts/app.stx': layout(''),
      'components/ProbeA.stx': probeA,
      'components/ProbeB.stx': probeB,
      'pages/index.stx': page('app', '<ProbeA label="with tag in comment" /><ProbeB label="without tag in comment" />'),
    }, { '/': 'pages/index.stx' })

    try {
      const browser = await boot(app, '/')
      await settle()
      const doc = browser.window.document

      const read = (selector: string) => {
        const root = doc.querySelector(selector)
        return {
          spanClass: root?.querySelector('span')?.getAttribute('class') ?? '',
          spanText: root?.querySelector('span')?.textContent ?? '',
          items: [...(root?.querySelectorAll('i') ?? [])].map((el: any) => el.textContent),
        }
      }

      expect(read('.probe-A')).toEqual({
        spanClass: 'is-on',
        spanText: 'with tag in comment',
        items: ['a', 'b'],
      })
      expect(read('.probe-B')).toEqual({
        spanClass: 'is-on',
        spanText: 'without tag in comment',
        items: ['a', 'b'],
      })
      expect(browser.errors).toEqual([])
    }
    finally {
      await app.dispose()
    }
  })

  it('hydrates ProbeA identically with deferScripts enabled', async () => {
    const app = await renderApp({
      'layouts/app.stx': layout(''),
      'components/ProbeA.stx': probeA,
      'pages/index.stx': page('app', '<ProbeA label="deferred" />'),
    }, { '/': 'pages/index.stx' }, { deferScripts: true })

    try {
      const browser = await boot(app, '/')
      await settle()
      const root = browser.window.document.querySelector('.probe-A')
      expect(root?.querySelector('span')?.getAttribute('class')).toBe('is-on')
      expect(root?.querySelector('span')?.textContent).toBe('deferred')
      expect([...(root?.querySelectorAll('i') ?? [])].map((el: any) => el.textContent)).toEqual(['a', 'b'])
      expect(browser.errors).toEqual([])
    }
    finally {
      await app.dispose()
    }
  })
})
