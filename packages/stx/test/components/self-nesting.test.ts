/**
 * A component can contain another instance of itself through its slot.
 *
 * It could not: `<Box><Box>deep</Box></Box>` rendered as
 * `[Circular component reference: box]`, with no error and no warning -- a
 * text marker where the content should have been.
 *
 * The recursion guard is keyed by component name and cloned per branch, so
 * sibling uses are fine and a component whose own template references itself
 * is caught. Slot content was being counted as part of the component's own
 * subtree, which it is not: it is the caller's markup, handed over. The outer
 * Box is not an ancestor of the inner one in any sense that matters.
 *
 * The shapes this broke are the most ordinary ones there are -- a Card inside
 * a Card, a list inside a list, a layout View inside a View -- which is the
 * reason it is worth a file of its own rather than a line in another.
 */

import type { StxOptions } from '../../src/types'
import { describe, expect, it } from 'bun:test'
import path from 'node:path'
import { defaultConfig } from '../../src/config'
import { compileNativeScreen, mountNativeScreen } from '../../src/native/testing'
import { processDirectives } from '../../src/process'

const options = {
  ...defaultConfig,
  componentsDir: path.resolve(__dirname, '../fixtures/self-nesting'),
} as StxOptions

async function render(template: string): Promise<string> {
  return processDirectives(template, {}, '/app/page.stx', options, new Set<string>())
}

describe('a component inside itself', () => {
  it('nests one level', async () => {
    const html = await render('<Box><Box><em>deep</em></Box></Box>')
    expect(html).not.toContain('Circular component reference')
    expect(html).toContain('<div class="box"><div class="box"><em>deep</em></div></div>')
  })

  it('nests three levels', async () => {
    const html = await render('<Box><Box><Box><em>d</em></Box></Box></Box>')
    expect((html.match(/class="box"/g) ?? []).length).toBe(3)
    expect(html).toContain('<em>d</em>')
  })

  it('keeps each instance its own props', async () => {
    const html = await render('<Titled heading="Outer"><Titled heading="Inner"><p>body</p></Titled></Titled>')
    expect(html).not.toContain('Circular component reference')
    expect(html).toContain('<h3>Outer</h3>')
    expect(html).toContain('<h3>Inner</h3>')
    expect(html).toContain('<p>body</p>')
  })

  it('still nests a different component in between', async () => {
    const html = await render('<Box><Titled heading="Mid"><Box><em>x</em></Box></Titled></Box>')
    expect(html).not.toContain('Circular component reference')
    expect((html.match(/class="box"/g) ?? []).length).toBe(2)
    expect(html).toContain('<h3>Mid</h3>')
  })

  it('nests lowercase and kebab-case components through slots (#2365)', async () => {
    const lower = await render('<box><box><em>deep</em></box></box>')
    expect(lower).not.toContain('Circular component reference')
    expect(lower).toContain('<div class="box"><div class="box"><em>deep</em></div></div>')

    const titled = await render('<titled heading="Outer"><titled heading="Inner"><p>body</p></titled></titled>')
    expect(titled).not.toContain('Circular component reference')
    expect(titled).toContain('<h3>Outer</h3>')
    expect(titled).toContain('<h3>Inner</h3>')
    expect(titled).toContain('<p>body</p>')
  })

  it('nests native <scroll-view horizontal> inside an outer <scroll-view> without circular reference (#2365)', async () => {
    const template = `<scroll-view class="flex-1">
  <scroll-view horizontal class="py-1">
    <view><text>Child</text></view>
  </scroll-view>
</scroll-view>`
    const { code } = await compileNativeScreen(template)
    const screen = mountNativeScreen(code)
    try {
      await screen.settle()
      const scrolls = screen.ofType('ScrollView')
      expect(scrolls).toHaveLength(2)
      expect(scrolls[0]!.props.horizontal).toBeUndefined()
      expect(scrolls[1]!.props.horizontal).toBe(true)
      const texts = screen.ofType('Text')
      expect(texts.some(node => node.children.includes('Child'))).toBe(true)
      expect(texts.some(node => node.children.some(c => typeof c === 'string' && c.includes('Circular component reference')))).toBe(false)
    }
    finally {
      screen.unmount()
    }
  })

  it('nests mixed PascalCase <ScrollView> and kebab-case <scroll-view> across three levels (#2365)', async () => {
    const template = `<ScrollView class="flex-1">
  <scroll-view horizontal class="py-1">
    <scroll-view class="px-2">
      <view><text>Deep child</text></view>
    </scroll-view>
  </scroll-view>
</ScrollView>`
    const { code } = await compileNativeScreen(template)
    const screen = mountNativeScreen(code)
    try {
      await screen.settle()
      expect(screen.ofType('ScrollView')).toHaveLength(3)
      expect(screen.ofType('Text').some(node => node.children.includes('Deep child'))).toBe(true)
    }
    finally {
      screen.unmount()
    }
  })
})

describe('what the guard is actually for', () => {
  it('still catches a component whose own template references itself', async () => {
    const html = await render('<Recursive />')
    expect(html).toContain('Circular component reference: recursive')
  })

  it('still catches that even when the self-reference carries slot content', async () => {
    // The tag is in the component's OWN template, so it is a real cycle --
    // the distinction the fix turns on.
    const html = await render('<SelfSlot />')
    expect(html).toContain('Circular component reference: self-slot')
    const kebab = await render('<self-slot />')
    expect(kebab).toContain('Circular component reference: self-slot')
  })
})
