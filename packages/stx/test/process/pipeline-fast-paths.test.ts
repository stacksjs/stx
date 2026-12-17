import { describe, expect, it } from 'bun:test'
import { hasPotentialComponentTag } from '../../src/component-renderer'
import { defaultConfig } from '../../src/config'
import { processDirectives } from '../../src/process'
import { templateHasReactiveContext, templateNeedsRuntime } from '../../src/runtime-globals'

describe('processDirectives outer pipeline fast paths', () => {
  it('classifies standard HTML vs potential component tags without false negatives', () => {
    expect(hasPotentialComponentTag('<!DOCTYPE html><html><body><div class="a"><h1>Hi</h1><p>1 < 2</p></div></body></html>')).toBe(false)
    expect(hasPotentialComponentTag('<DIV><STYLE>.a{}</STYLE><SPAN>ok</SPAN></DIV>')).toBe(false)
    expect(hasPotentialComponentTag('plain text with no tags')).toBe(false)

    // PascalCase (including mixed-case names that match HTML tag names)
    expect(hasPotentialComponentTag('<div><Button>Save</Button></div>')).toBe(true)
    expect(hasPotentialComponentTag('<div><Div>Wrapped</Div></div>')).toBe(true)
    expect(hasPotentialComponentTag('<div><Header /></div>')).toBe(true)
    expect(hasPotentialComponentTag('<X />')).toBe(true)

    // Kebab-case and unknown lowercase tags
    expect(hasPotentialComponentTag('<div><my-card>Hi</my-card></div>')).toBe(true)
    expect(hasPotentialComponentTag('<div><card>Hi</card></div>')).toBe(true)

    // Conservative fallback for tag-like attribute text
    expect(hasPotentialComponentTag('<div title="<Card>">ok</div>')).toBe(true)
  })

  it('preserves reactive runtime detection across static colons, live directives, and inert regions', () => {
    expect(templateNeedsRuntime('<div>Item 0: 10</div><div>Item 1: 20</div>')).toBe(false)
    expect(templateHasReactiveContext('<div>Item 0: 10</div><div>Item 1: 20</div>')).toBe(false)

    // Live reactive attributes & directives
    expect(templateNeedsRuntime('<div :if="open">hi</div>')).toBe(true)
    expect(templateHasReactiveContext('<div :if="open">hi</div>')).toBe(true)
    expect(templateNeedsRuntime('<button @click="save()">Save</button>')).toBe(true)
    expect(templateHasReactiveContext('<button @click="save()">Save</button>')).toBe(false)
    expect(templateNeedsRuntime('<div x-data="{ open: false }"></div>')).toBe(true)
    expect(templateNeedsRuntime('<div data-stx="setup"></div>')).toBe(true)
    expect(templateNeedsRuntime('<div @bind:title></div>')).toBe(true)

    // Inert code/comment examples remain false
    expect(templateNeedsRuntime('<code>:if="open"</code><!-- @click="go()" -->')).toBe(false)

    // Real interactive element inside <pre> still requires runtime
    expect(templateNeedsRuntime('<pre><button @click="go()">Run</button></pre>')).toBe(true)
  })

  it('renders expression-only, looped, reactive-cloaked, and animated templates accurately', async () => {
    const opts = { ...defaultConfig, defaultLayout: undefined, seo: { enabled: false } }

    // Expression-only (no `<`, no `@`) skips memo wrappers and renders identically
    const exprOut = await processDirectives(
      '{{ title }} - {{ count }}',
      { title: 'STX', count: 42 },
      'expr.stx',
      opts as any,
      new Set(),
    )
    expect(exprOut).toBe('STX - 42')

    // Loop with colons in text does not add spurious x-cloak or signals runtime
    const loopOut = await processDirectives(
      '@foreach(items as item)<div>{{ item.name }}: {{ item.value }}</div>@endforeach',
      { items: Array.from({ length: 80 }, (_, i) => ({ name: `Item ${i}`, value: i })) },
      'loop.stx',
      opts as any,
      new Set(),
    )
    expect(loopOut).toContain('<div>Item 0: 0</div>')
    expect(loopOut).toContain('<div>Item 79: 79</div>')
    expect(loopOut).not.toContain('x-cloak')
    expect(loopOut).not.toContain('data-stx-runtime')

    // Real conditional directive still gets x-cloak stamped
    const cloakOut = await processDirectives(
      '<div :if="visible">Shown</div>',
      { visible: true },
      'cloak.stx',
      { ...opts, skipSignalsRuntime: true } as any,
      new Set(),
    )
    expect(cloakOut).toContain('x-cloak')

    // Real animation class still triggers animation base styles
    const animOut = await processDirectives(
      '<html><head></head><body><div class="stx-fade">Hi</div></body></html>',
      {},
      'anim.stx',
      opts as any,
      new Set(),
    )
    expect(animOut).toContain('stx-animation-base')
  })

  it('preserves client-declared names for reactive bindings on standard-HTML pages without custom components', async () => {
    const opts = { ...defaultConfig, defaultLayout: undefined, seo: { enabled: false }, skipSignalsRuntime: true }
    const template = `
      <script client>
        var selected = undefined;
        var mode = undefined;
        var __bundle = (function () {
          var selected = state(-1);
          var mode = state(null);
          return { selected, mode };
        })();
        selected = __bundle.selected;
        mode = __bundle.mode;
      </script>
      <main>
        @foreach(durations as minutes)
          <button :class="{ selected: selected === {{ minutes }} }" :data-mode="mode ?? 'waiting'">{{ minutes }}</button>
        @endforeach
      </main>
    `
    const ctx: Record<string, any> = {
      durations: [5, -1],
      selected: 'stale server value',
      mode: 'stale server value',
    }
    const html = await processDirectives(template, ctx, 'panel.stx', opts as any, new Set())

    expect(ctx.__stx_client_declared_names).toContain('selected')
    expect(ctx.__stx_client_declared_names).toContain('mode')
    expect(html).toContain(':class="{ selected: selected === 5 }"')
    expect(html).toContain(':class="{ selected: selected === -1 }"')
    expect(html).toContain(':data-mode="mode ?? \'waiting\'"')
    expect(html).not.toContain('stale server value')

    // Commented-out `<script client>` must not register client-declared names
    const commentedCtx: Record<string, any> = { mode: 'server-mode' }
    const commentedHtml = await processDirectives(
      '<!-- <script client>var mode = state(null)</script> --><div :data-mode="mode">ok</div>',
      commentedCtx,
      'commented.stx',
      opts as any,
      new Set(),
    )
    expect(commentedCtx.__stx_client_declared_names).toBeUndefined()
    expect(commentedHtml).toContain('data-mode="server-mode"')
  })
})
