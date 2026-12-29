/**
 * Tests for signal-processing loop-expression parser & `@foreach` → `@for`
 * attribute conversion.
 *
 * Regression focus: `@foreach(items as idx => item)` must NOT be converted to a
 * client-side `@for` attribute when `items` is server-side data. Before the
 * fix, the regex only recognized `items as item` and `items as item, idx`, so
 * `idx => item` and `(item, idx)` variants fell through to client-side
 * conversion even though the iterable was server data.
 */

import { describe, expect, it } from 'bun:test'
import { defaultConfig } from '../src/config'
import { convertSignalDirectivesToAttributes, convertSignalLoopsToAttributes, extractClientSignalNames, findMarkupIndexOutsideScripts, parseLoopExpression, processScriptSetup, processSignals } from '../src/signal-processing'

describe('client signal declarations', () => {
  it('reads authored script elements and resolves actual script attribute names', () => {
    const template = `
      <!-- <script>const comment = state()</script> -->
      <div title="<script>const attribute = state()</script>"></div>
      <script data-description="server">const visible = state()</script>
      <script server>const serverOnly = state()</script>
      <script src="/module.js">const external = state()</script>
      <script type="application/json">"const dataValue = state()"</script>
    `

    expect([...extractClientSignalNames(template)]).toEqual(['visible'])
  })

  it('reuses large script declarations with fresh component bindings', () => {
    const body = `/*${'x'.repeat(4096)}*/ const visible = state(false)`
    const first = extractClientSignalNames(`<script>${body}</script><p>First render</p>`, { __stx_client_signal_names: ['first'] })
    first.add('callerMutation')
    const later = extractClientSignalNames(`<script>${body}</script><p>Later render</p>`, { __stx_client_signal_names: ['later'] })

    expect([...later]).toEqual(['later', 'visible'])
  })
})

describe('parseLoopExpression', () => {
  it('parses Blade-style "items as item"', () => {
    expect(parseLoopExpression('items as item')).toEqual({
      style: 'as', iterable: 'items', itemVar: 'item', indexVar: null,
    })
  })

  it('parses Blade-style "items as idx => item"', () => {
    expect(parseLoopExpression('items as idx => item')).toEqual({
      style: 'as', iterable: 'items', itemVar: 'item', indexVar: 'idx',
    })
  })

  it('parses Blade-style "items as item, idx"', () => {
    expect(parseLoopExpression('items as item, idx')).toEqual({
      style: 'as', iterable: 'items', itemVar: 'item', indexVar: 'idx',
    })
  })

  it('parses Blade-style "items as (item, idx)"', () => {
    expect(parseLoopExpression('items as (item, idx)')).toEqual({
      style: 'as', iterable: 'items', itemVar: 'item', indexVar: 'idx',
    })
  })

  it('parses Blade-style "obj.list as item"', () => {
    expect(parseLoopExpression('obj.list as item')).toEqual({
      style: 'as', iterable: 'obj.list', itemVar: 'item', indexVar: null,
    })
  })

  it('parses JS-style "item in items"', () => {
    expect(parseLoopExpression('item in items')).toEqual({
      style: 'in', iterable: 'items', itemVar: 'item', indexVar: null,
    })
  })

  it('parses JS-style "(item, idx) in items"', () => {
    expect(parseLoopExpression('(item, idx) in items')).toEqual({
      style: 'in', iterable: 'items', itemVar: 'item', indexVar: 'idx',
    })
  })

  it('parses JS-style "item of items"', () => {
    expect(parseLoopExpression('item of items')).toEqual({
      style: 'in', iterable: 'items', itemVar: 'item', indexVar: null,
    })
  })

  it('parses comma-form in JS style: "item, idx in items"', () => {
    expect(parseLoopExpression('item, idx in items')).toEqual({
      style: 'in', iterable: 'items', itemVar: 'item', indexVar: 'idx',
    })
  })

  it('returns unknown for malformed input', () => {
    const parsed = parseLoopExpression('<<<garbage>>>')
    expect(parsed.style).toBe('unknown')
    expect(parsed.iterable).toBeNull()
  })
})

describe('convertSignalLoopsToAttributes — server-data detection', () => {
  it('leaves server-data @foreach alone with "as item" syntax', () => {
    const input = `
      @foreach(items as item)
        <div>{{ item.name }}</div>
      @endforeach
    `
    const output = convertSignalLoopsToAttributes(input, { items: [{ name: 'a' }] })
    // When the iterable is server data, signal-processing should NOT convert
    // to a client-side @for attribute — processLoops runs server-side instead.
    expect(output).toContain('@foreach(items as item)')
    expect(output).not.toMatch(/@for\s*=/)
  })

  it('leaves server-data @foreach alone with "as idx => item" syntax', () => {
    // This is the regression: previously the regex didn't recognize
    // `idx => item`, so convertSignalLoops would hoist it to client-side
    // even when `items` was in the server context.
    const input = `
      @foreach(items as idx => item)
        <div>{{ idx }}: {{ item.name }}</div>
      @endforeach
    `
    const output = convertSignalLoopsToAttributes(input, { items: [{ name: 'a' }] })
    expect(output).toContain('@foreach(items as idx => item)')
    expect(output).not.toMatch(/@for\s*=/)
  })

  it('leaves server-data @foreach alone with "as (item, idx)" syntax', () => {
    const input = `
      @foreach(items as (item, idx))
        <p>{{ idx }}</p>
      @endforeach
    `
    const output = convertSignalLoopsToAttributes(input, { items: [] })
    expect(output).toContain('@foreach(items as (item, idx))')
    expect(output).not.toMatch(/@for\s*=/)
  })

  it('leaves server-data @foreach alone with "as item, idx" syntax', () => {
    const input = `
      @foreach(items as item, idx)
        <p>{{ idx }}</p>
      @endforeach
    `
    const output = convertSignalLoopsToAttributes(input, { items: [] })
    expect(output).toContain('@foreach(items as item, idx)')
    expect(output).not.toMatch(/@for\s*=/)
  })

  it('converts client-data @foreach into @for attribute (idx => item form)', () => {
    // When the iterable is NOT in context, signal-processing legitimately
    // converts to client-side @for. The converted expression must use JS-style
    // `(item, idx) in items` form so bindFor can parse it.
    const input = `
      @foreach(clientList as idx => item)
        <div>{{ item }}</div>
      @endforeach
    `
    const output = convertSignalLoopsToAttributes(input, {})
    expect(output).toMatch(/@for\s*=\s*"\(item, idx\) in clientList"/)
  })

  it('converts client-data @foreach into @for attribute (single-var form)', () => {
    const input = `
      @foreach(clientList as item)
        <div>{{ item }}</div>
      @endforeach
    `
    const output = convertSignalLoopsToAttributes(input, {})
    expect(output).toMatch(/@for\s*=\s*"item in clientList"/)
  })

  it('handles nested @foreach where outer is server + inner is client', () => {
    const input = `
      @foreach(serverItems as item)
        @foreach(clientSub as subItem)
          <span>{{ subItem }}</span>
        @endforeach
      @endforeach
    `
    const output = convertSignalLoopsToAttributes(input, { serverItems: [] })
    // Outer left alone
    expect(output).toContain('@foreach(serverItems as item)')
    // Inner converted
    expect(output).toMatch(/@for\s*=\s*"subItem in clientSub"/)
  })

  it('respects deep property access for server-data detection', () => {
    // Should use the root variable name for the context check.
    const input = `
      @foreach(state.users as idx => user)
        <p>{{ user.name }}</p>
      @endforeach
    `
    const output = convertSignalLoopsToAttributes(input, { state: { users: [] } })
    expect(output).toContain('@foreach(state.users as idx => user)')
    expect(output).not.toMatch(/@for\s*=/)
  })

  it('keeps a nested loop over the outer loop variable server-side', () => {
    const input = `
      @foreach (board as ev)
        <tbody>
          @foreach (ev.selections as s)
            <tr><td>{{ s.label }}</td></tr>
          @endforeach
        </tbody>
      @endforeach
    `
    const output = convertSignalLoopsToAttributes(input, { board: [] })
    expect(output).toContain('@foreach (board as ev)')
    expect(output).toContain('@foreach (ev.selections as s)')
    expect(output).not.toMatch(/@for\s*=/)
  })

  it('keeps a third-level loop over an inner loop variable server-side', () => {
    const input = `
      @foreach (board as ev)
        @foreach (ev.selections as s)
          @foreach (s.cells as cell)
            <td>{{ cell.price }}</td>
          @endforeach
        @endforeach
      @endforeach
    `
    const output = convertSignalLoopsToAttributes(input, { board: [] })
    expect(output).toContain('@foreach (s.cells as cell)')
    expect(output).not.toMatch(/@for\s*=/)
  })

  it('keeps a nested loop over the outer index variable server-side', () => {
    const input = `
      @foreach (rows as idx => row)
        @foreach (idx.parts as part)
          <span>{{ part }}</span>
        @endforeach
      @endforeach
    `
    const output = convertSignalLoopsToAttributes(input, { rows: [] })
    expect(output).toContain('@foreach (idx.parts as part)')
    expect(output).not.toMatch(/@for\s*=/)
  })

  it('still converts a nested loop over client state inside a server loop', () => {
    const input = `
      @foreach (board as ev)
        @foreach (clientPicks as pick)
          <span>{{ pick }}</span>
        @endforeach
      @endforeach
    `
    const output = convertSignalLoopsToAttributes(input, { board: [] })
    expect(output).toContain('@foreach (board as ev)')
    expect(output).toMatch(/@for\s*=\s*"pick in clientPicks"/)
  })

  it('does not treat a loop variable as server data outside its own block', () => {
    const input = `
      @foreach (board as ev)
        <p>{{ ev.title }}</p>
      @endforeach
      @foreach (ev.selections as s)
        <span>{{ s }}</span>
      @endforeach
    `
    const output = convertSignalLoopsToAttributes(input, { board: [] })
    expect(output).toContain('@foreach (board as ev)')
    expect(output).toMatch(/@for\s*=\s*"s in ev.selections"/)
  })

  it('inherits server-side scope from a literal outer iterable', () => {
    const input = `
      @foreach ([1, 2, 3] as n)
        @foreach (n.parts as part)
          <span>{{ part }}</span>
        @endforeach
      @endforeach
    `
    const output = convertSignalLoopsToAttributes(input, {})
    expect(output).toContain('@foreach (n.parts as part)')
    expect(output).not.toMatch(/@for\s*=/)
  })

  it('keeps an enclosing server conditional intact when converting nested client loops', () => {
    const input = `
      @if (arbEvents.length === 0)
        <p>No arbitrage on the board right now.</p>
      @else
        <div>
          @foreach (arbEvents as ev)
            <section>
              @foreach (ev.selections as selection)
                <span>{{ selection.label }}</span>
              @endforeach
            </section>
          @endforeach
        </div>
      @endif
    `
    const output = convertSignalLoopsToAttributes(input, {})

    expect(output).toContain('@if (arbEvents.length === 0)')
    expect(output).toContain('@else')
    expect(output).toContain('@endif')
    expect(output).toContain('@for="ev in arbEvents"')
    expect(output).toContain('@for="selection in ev.selections"')
    expect(output).not.toContain('@foreach')
    expect(output).not.toContain('@endforeach')
  })

  it('keeps an element carrying :for inside <template @else> instead of merging @else onto the loop element (#2373)', () => {
    const input = `<script client>const items = state([])</script>
      @if(items().length === 0)
        <text>Empty</text>
      @else
        <view :for="item in items()"><text :text="item.title"></text></view>
      @endif
    `
    const output = convertSignalDirectivesToAttributes(input, {})
    expect(output).toContain('<template @else><view :for="item in items()">')
    expect(output).not.toContain('<view :for="item in items()" @else>')
  })

  it('wraps same-tag multi-root @foreach bodies in <template @for> instead of attaching @for to the first root only (#2371)', () => {
    const sameTag = `
      @foreach(groups() as group)
        <view><text :text="group.header"></text></view>
        <view><text :text="group.sub"></text></view>
      @endforeach
    `
    const outSame = convertSignalLoopsToAttributes(sameTag, {})
    expect(outSame).toContain('<template @for="group in groups()">')
    expect(outSame).not.toContain('<view @for=')

    const selfClosingFirst = `
      @foreach(groups() as group)
        <view />
        <view><text :text="group.sub"></text></view>
      @endforeach
    `
    const outSelfClosing = convertSignalLoopsToAttributes(selfClosingFirst, {})
    expect(outSelfClosing).toContain('<template @for="group in groups()">')
    expect(outSelfClosing).not.toContain('<view / @for=')

    const nestedSelfClosing = `
      @foreach(groups() as group)
        <view><view /></view>
        <view><text :text="group.sub"></text></view>
      @endforeach
    `
    const outNested = convertSignalLoopsToAttributes(nestedSelfClosing, {})
    expect(outNested).toContain('<template @for="group in groups()">')
    expect(outNested).not.toContain('<view @for=')
  })
})

/**
 * A reactive branch whose only child is a COMPONENT keeps its condition on a
 * wrapper. Placed on the component tag, `@if="..."` was read as a listener for
 * an event named `if` (every `@`-prefixed attribute on a component tag is an
 * event the parent listens for), so the condition never ran and every branch
 * of the chain showed at once: a Settings pane offered Install and Check Now
 * side by side and never the third branch.
 */
describe('convertSignalDirectivesToAttributes: a component branch', () => {
  it('leaves inline attribute conditions available for server rendering', () => {
    const button = '<button title="5 > 3" @if(disabled)disabled@endif :disabled="disabled()">Save</button>'
    const output = convertSignalDirectivesToAttributes(`${button}@if(disabled)<p>Unavailable</p>@endif`, {}, ['disabled'])
    expect(output).toContain(button)
    expect(output).toContain('<p @if="disabled"')
  })

  const page = (body: string): string => `<script client>\nconst ready = state(false)\nconst done = state(false)\n</script>\n${body}`

  it('wraps a component branch of a chain instead of putting the condition on its tag', () => {
    const output = convertSignalDirectivesToAttributes(page(`
      @if(done())
        <Button variant="primary" @click="restart()">Restart</Button>
      @elseif(ready())
        <Button variant="primary" @click="install()">Install</Button>
      @else
        <Button @click="check()">Check</Button>
      @endif
    `))

    expect(output).toContain('<template @if="done()"><Button variant="primary" @click="restart()">Restart</Button></template>')
    expect(output).toContain('<template @else-if="ready()"><Button variant="primary" @click="install()">Install</Button></template>')
    expect(output).toContain('<template @else><Button @click="check()">Check</Button></template>')
    expect(output).not.toMatch(/<Button[^>]*\s@(?:if|else-if|else)[\s=>]/)
  })

  it('wraps a lone component under @if the same way', () => {
    const output = convertSignalDirectivesToAttributes(page(`@if(ready())<Card title="x">Body</Card>@endif`))
    expect(output).toContain('<template @if="ready()"><Card title="x">Body</Card></template>')
  })

  it('still puts the condition on a plain element', () => {
    const output = convertSignalDirectivesToAttributes(page(`@if(ready())<button type="button">Go</button>@endif`))
    expect(output).toContain('<button type="button" @if="ready()">Go</button>')
  })
})

/**
 * Regression: `@if (expr) ... @else ... @endif` must NOT be converted into a
 * reactive `@if="expr"` attribute. The attribute form is a simple boolean
 * show/hide — it has no concept of else branches. Before the fix, the
 * converter blindly grabbed everything between `@if(...)` and `@endif` as the
 * element's content, leaving `@else` and the second branch as raw tokens in
 * the final DOM. The converter must skip branched blocks so the server-side
 * `processConditionals` can handle them instead.
 *
 * Seen in the drivly host/dashboard page rendering literal "@else" text in
 * the DOM next to the status chips and inbox previews.
 */
describe('convertSignalDirectivesToAttributes — @if/@else chains', () => {
  // A chain is promoted to a reactive @if/@else-if/@else attribute chain ONLY when
  // its conditions are signal-driven. Chains over server/loop data stay textual so
  // processConditionals can pick a single branch server-side. This keeps `@if`/`v-if`
  // interchangeable with `:if` on signal pages without mangling server conditionals.

  it('leaves a server/loop-data @if/@else chain textual (no declared signal)', () => {
    const input = `
      @if(b.status === 'Confirmed')
        <span class="good">{{ b.status }}</span>
      @else
        <span class="bad">{{ b.status }}</span>
      @endif
    `
    const output = convertSignalDirectivesToAttributes(input)

    // Whole block is left intact for processConditionals to handle.
    expect(output).toContain("@if(b.status === 'Confirmed')")
    expect(output).toContain('@else')
    expect(output).toContain('@endif')

    // No attribute form should appear — the `@if="..."` attribute and any
    // leaked `@else` text were the two halves of the original bug.
    expect(output).not.toMatch(/<span[^>]*\s@if\s*=/)
    expect(output).not.toContain('<template @if=')
  })

  it('leaves a server-data @if/@elseif chain textual too', () => {
    const input = `
      @if(status === 'a')
        <span>A</span>
      @elseif(status === 'b')
        <span>B</span>
      @endif
    `
    const output = convertSignalDirectivesToAttributes(input)
    expect(output).toContain('@if(')
    expect(output).toContain('@elseif(')
    expect(output).toContain('@endif')
    expect(output).not.toMatch(/<span[^>]*\s@if\s*=/)
  })

  it('promotes a signal-driven @if/@else chain to a reactive sibling chain', () => {
    // `open` is a declared signal → the chain is reactive, exactly like :if/:else.
    const input = `
      <script client>
        const open = state(false)
      </script>
      @if(open())
        <p class="a">Open</p>
      @else
        <p class="b">Closed</p>
      @endif
    `
    const output = convertSignalDirectivesToAttributes(input)
    expect(output).toMatch(/<p class="a"\s@if="open\(\)">Open<\/p>/)
    expect(output).toMatch(/<p class="b"\s@else>Closed<\/p>/)
    // Directive form is gone — the runtime drives it now.
    expect(output).not.toContain('@if(open())')
    expect(output).not.toContain('@endif')
  })

  it('promotes a signal-driven @if/@elseif/@else chain (all branches reactive)', () => {
    const input = `
      <script client>
        const status = state('a')
      </script>
      @if(status() === 'a')
        <span>A</span>
      @elseif(status() === 'b')
        <span>B</span>
      @else
        <span>C</span>
      @endif
    `
    const output = convertSignalDirectivesToAttributes(input)
    expect(output).toMatch(/<span\s@if="status\(\) === 'a'">A<\/span>/)
    expect(output).toMatch(/<span\s@else-if="status\(\) === 'b'">B<\/span>/)
    expect(output).toMatch(/<span\s@else>C<\/span>/)
    expect(output).not.toContain('@elseif(')
    expect(output).not.toContain('@endif')
  })

  it('wraps a multi-child signal-driven branch in <template>', () => {
    const input = `
      <script client>
        const open = state(false)
      </script>
      @if(open())
        <p>one</p>
        <p>two</p>
      @else
        <p>closed</p>
      @endif
    `
    const output = convertSignalDirectivesToAttributes(input)
    expect(output).toContain('<template @if="open()">')
    expect(output).toMatch(/<p\s@else>closed<\/p>/)
  })

  it('still converts a simple @if/@endif (no else) to the attribute form', () => {
    // The no-else path is unchanged: it converts any @if (it cannot leak a
    // dangling @else), regardless of whether a signal is declared.
    const input = `
      @if(loading())
        <div class="spinner">Loading…</div>
      @endif
    `
    const output = convertSignalDirectivesToAttributes(input)
    expect(output).toMatch(/<div[^>]*\s@if="loading\(\)"/)
    expect(output).not.toContain('@if(loading())')
    expect(output).not.toContain('@endif')
  })

  it('regression — dashboard status chip with @if/@else inside @foreach', () => {
    // Reproduces the exact shape from drivly/pages/host/dashboard.stx where
    // literal "@else" was rendering to the DOM next to the status chips. `b` is a
    // server loop variable, not a signal, so the chain must stay textual.
    const input = `
      @foreach (upcomingBookings as b)
        <tr>
          <td>
            @if (b.status === 'Confirmed')
              <span class="good">{{ b.status }}</span>
            @else
              <span class="warn">{{ b.status }}</span>
            @endif
          </td>
        </tr>
      @endforeach
    `
    const output = convertSignalDirectivesToAttributes(input)
    // The @if-branch block must remain textual so processConditionals can
    // pick a single branch server-side. No attribute-form leak.
    expect(output).toContain("@if (b.status === 'Confirmed')")
    expect(output).toContain('@else')
    expect(output).toContain('@endif')
    expect(output).not.toMatch(/<span[^>]*\s@if\s*=/)
  })

  it('regression — dashboard chip stays textual even on a page that uses signals elsewhere', () => {
    // The whole point of signal-gating: a page can mix a reactive signal chain
    // with a server-loop chip. The loop chip must NOT be dragged client-side.
    const input = `
      <script client>
        const open = state(false)
      </script>
      @if(open())
        <p>panel</p>
      @endif
      @foreach (upcomingBookings as b)
        @if (b.status === 'Confirmed')
          <span class="good">{{ b.status }}</span>
        @else
          <span class="warn">{{ b.status }}</span>
        @endif
      @endforeach
    `
    const output = convertSignalDirectivesToAttributes(input)
    // Signal chip converted…
    expect(output).toMatch(/<p\s@if="open\(\)">panel<\/p>/)
    // …server-loop chip left textual.
    expect(output).toContain("@if (b.status === 'Confirmed')")
    expect(output).toContain('@else')
    expect(output).not.toMatch(/<span[^>]*\s@if\s*=/)
  })

  it('promotes conditionals over attribute-loop aliases to the client runtime', () => {
    const input = `
      <script client>
        const fields = state([])
      </script>
      <template :for="field in fields()">
        @if(field.editable)
          <input :value="field.value">
        @elseif(field.kind === 'secret')
          <span>Hidden</span>
        @else
          <span>{{ field.value }}</span>
        @endif
      </template>
    `
    const output = convertSignalDirectivesToAttributes(input, {})

    expect(output).toContain('<template @if="field.editable"><input :value="field.value"></template>')
    expect(output).toMatch(/<span\s@else-if="field\.kind === 'secret'">Hidden<\/span>/)
    expect(output).toMatch(/<span\s@else>\{\{ field\.value \}\}<\/span>/)
    expect(output).not.toContain('@if(field.editable)')
    expect(output).not.toContain('@endif')
  })

  it('keeps attribute-loop aliases scoped to their owning element', () => {
    const input = `
      <script client>
        const fields = state([])
      </script>
      <template :for="field in fields()">
        @if(field.editable)<span>Editable</span>@endif
      </template>
      @if(field.editable)<span>Server value</span>@endif
    `
    const output = convertSignalDirectivesToAttributes(input, {})

    expect(output).toMatch(/<span\s@if="field\.editable">Editable<\/span>/)
    expect(output).toContain('@if(field.editable)<span>Server value</span>@endif')
  })

  it('inherits outer and inner aliases in nested attribute loops', () => {
    const input = `
      <script client>
        const groups = state([])
      </script>
      <template :for="group in groups()">
        <template :for="(field, index) in group.fields">
          @if(group.enabled && field.editable && index >= 0)
            <span>{{ field.value }}</span>
          @endif
        </template>
      </template>
    `
    const output = convertSignalDirectivesToAttributes(input, {})

    expect(output).toMatch(/<span\s@if="group\.enabled && field\.editable && index >= 0">/)
    expect(output).not.toContain('@endif')
  })

  // #1784 — a nested reactive @if inside the @else branch of an outer reactive
  // chain used to be matched TWICE (once inside the outer block, once on its
  // own by the top-level scan). Applying the two overlapping rewrites
  // end-to-start dropped the inner content and left an unbalanced </template>.
  // On a full page load browsers hide that; the SPA router's innerHTML swap
  // reproduces it verbatim → a duplicate <main> + aborted view transition.
  it('#1784 — nested reactive @if inside @else yields balanced, well-formed markup', () => {
    const input = `
      <script client>
        const sent = state(false)
        const error = state('')
      </script>
      @if(sent())
        <div class="ok">Sent</div>
        <p>done</p>
      @else
        <form>
          @if(error())
            <div class="err">{{ error() }}</div>
          @endif
          <input name="email">
        </form>
        <p>after</p>
      @endif
    `
    const output = convertSignalDirectivesToAttributes(input)

    // Balanced templates — the exact symptom of the overlapping-replacement bug
    // was an opening `<template>` count that didn't match the closings.
    const opens = (output.match(/<template\b/g) || []).length
    const closes = (output.match(/<\/template>/g) || []).length
    expect(opens).toBe(closes)
    expect(opens).toBe(2) // one for @if, one for @else (both multi-child → template)

    // Both arms of the OUTER chain are present and attributed.
    expect(output).toContain('<template @if="sent()">')
    expect(output).toContain('<template @else>')

    // The NESTED @if was converted in place (recursion), on its single element,
    // not left as a raw directive and not spilled outside its branch.
    expect(output).toMatch(/<div class="err"\s@if="error\(\)">/)
    expect(output).not.toContain('@if(error())')
    expect(output).not.toContain('@endif')

    // Inner branch content survived (it was dropped by the old overlapping rewrite).
    expect(output).toContain('<input name="email">')
    expect(output).toContain('<p>after</p>')
  })

  it('#1784 — nested reactive @if inside a single (else-less) reactive @if also stays balanced', () => {
    const input = `
      <script client>
        const open = state(false)
        const busy = state(false)
      </script>
      @if(open())
        <section>
          @if(busy())
            <span class="spin">…</span>
          @endif
          <p>body</p>
        </section>
      @endif
    `
    const output = convertSignalDirectivesToAttributes(input)
    const opens = (output.match(/<template\b/g) || []).length
    const closes = (output.match(/<\/template>/g) || []).length
    expect(opens).toBe(closes)
    // Both branches are single-rooted (<section>, <span>), so the attribute lands
    // directly on the element — no <template> wrapper. The point is the nested
    // @if is converted in place and nothing is left as a raw directive.
    expect(output).toMatch(/<section\s@if="open\(\)">/)
    expect(output).toMatch(/<span class="spin"\s@if="busy\(\)">/)
    expect(output).not.toContain('@if(')
    expect(output).not.toContain('@endif')
  })
})

describe('convertSignalDirectivesToAttributes — per-condition server vs reactive', () => {
  // The keyword (@if) is fixed; what decides conversion is the data the condition
  // reads. These cover the no-else path too (which is now gated, not unconditional).

  it('does NOT convert a no-else @if over a server-context variable', () => {
    // `user` is server data (in context) → stays textual for processConditionals.
    const input = `@if(user.isAdmin)<span>admin</span>@endif`
    const output = convertSignalDirectivesToAttributes(input, { user: { isAdmin: true } })
    expect(output).toContain('@if(user.isAdmin)')
    expect(output).not.toMatch(/<span[^>]*\s@if\s*=/)
  })

  it('does NOT convert a no-else @if over a server loop variable', () => {
    // `b` is neither a declared signal nor a context var → not client-reactive.
    const input = `@if(b.active)<span>on</span>@endif`
    const output = convertSignalDirectivesToAttributes(input, { rows: [] })
    expect(output).toContain('@if(b.active)')
    expect(output).not.toMatch(/<span[^>]*\s@if\s*=/)
  })

  it('converts a no-else @if that calls a store/getter not in server context', () => {
    // `cart.count()` is a getter call on a non-server value → client-reactive,
    // even without a local `state()` declaration.
    const input = `@if(cart.count())<span>items</span>@endif`
    const output = convertSignalDirectivesToAttributes(input, {})
    expect(output).toMatch(/<span\s@if="cart\.count\(\)">items<\/span>/)
  })

  it('keeps a chain that mixes a signal with a bare server var server-side', () => {
    // `open` is a signal but the elseif reads a bare server var `role` → the whole
    // mutually-exclusive chain must resolve in one place, so keep it on the server.
    const input = `
      <script client>
        const open = state(false)
      </script>
      @if(open())
        <p>a</p>
      @elseif(role === 'admin')
        <p>b</p>
      @else
        <p>c</p>
      @endif
    `
    const output = convertSignalDirectivesToAttributes(input, { role: 'admin' })
    expect(output).toContain('@if(open())')
    expect(output).toContain('@elseif(')
    expect(output).not.toMatch(/<p[^>]*\s@if\s*=/)
  })

  it('does not count identifiers inside string literals as signals', () => {
    // `state` appears only inside a string — must not be mistaken for a signal ref.
    const input = `@if(label === 'state')<span>x</span>@endif`
    const output = convertSignalDirectivesToAttributes(input, { label: 'state' })
    expect(output).toContain("@if(label === 'state')")
    expect(output).not.toMatch(/<span[^>]*\s@if\s*=/)
  })

  it('does NOT convert a with-arg helper call (likely a server helper)', () => {
    // `formatDate(user.date)` takes an argument → treated as a server helper, not a
    // signal getter, even though `formatDate` isn't in context. Stays server-side.
    const input = `@if(formatDate(d))<span>x</span>@endif`
    const output = convertSignalDirectivesToAttributes(input, {})
    expect(output).toContain('@if(formatDate(d))')
    expect(output).not.toMatch(/<span[^>]*\s@if\s*=/)
  })

  it('converts a zero-arg getter call (signal/derived/store getter)', () => {
    const input = `@if(items())<span>x</span>@endif`
    const output = convertSignalDirectivesToAttributes(input, {})
    expect(output).toMatch(/<span\s@if="items\(\)">x<\/span>/)
  })

  it('still converts when a getter is mixed with a with-arg call on a signal value', () => {
    // `items()` is a zero-arg getter (reactive); the trailing `.includes(x)` is a
    // method on its value, not a separate server helper.
    const input = `
      <script client>
        const items = state([])
      </script>
      @if(items().length)<span>x</span>@endif
    `
    const output = convertSignalDirectivesToAttributes(input, {})
    expect(output).toMatch(/<span\s@if="items\(\).length">x<\/span>/)
  })
})

/**
 * Regression: when a page merges with a layout that ALSO has a signal
 * script (state/useStore/etc.), both must end up in the same single
 * __stx_setup_ function. The prior implementation picked only the first
 * script and let the rest fall through to processClientScript, which
 * wrapped them in stx.mount() — setting __stx_scope on <main> and blocking
 * processElement from walking the page tree. Symptom: `:text="step"` stuck
 * at its fallback value, wizard forms unresponsive.
 */
describe('processScriptSetup — multi-script merge', () => {
  it('merges multiple signal scripts into a single setup function', async () => {
    const layout = `<script client>
      const session = useStore('session')
      const mobileOpen = state(false)
    </script>`
    const page = `<script client>
      const step = state(1)
      const draft = useLocalStorage('app-draft', {})
    </script>`
    const template = `<!DOCTYPE html>\n<html><body>\n${layout}\n<main>content</main>\n${page}\n</body></html>`

    const result = await processScriptSetup(template)
    expect(result.setupCode).not.toBeNull()
    const code = result.setupCode!

    // Both scripts ended up inside ONE __stx_setup_ function.
    const setupMatches = code.match(/function __stx_setup_/g) || []
    expect(setupMatches.length).toBe(1)

    // Both scripts' declarations are present. transformStoreImports may
    // normalize single quotes to double quotes, so match on the key tokens.
    expect(code).toMatch(/const\s+session\s*=\s*useStore\(["']session["']\)/)
    expect(code).toContain('const mobileOpen = state(false)')
    expect(code).toContain('const step = state(1)')
    expect(code).toMatch(/const\s+draft\s*=\s*useLocalStorage\(["']app-draft["']/)

    // The merged return object exports BOTH scripts' top-level declarations
    // so the DOMContentLoaded handler can assign them to componentScope in
    // one shot.
    expect(code).toMatch(/return\s*\{[^}]*session/)
    expect(code).toMatch(/return\s*\{[^}]*step/)

    // The merge markers are present so developers inspecting generated code
    // can tell where each script came from.
    expect(code).toContain('merged signal script #1')
    expect(code).toContain('merged signal script #2')

    // Both originals are gone from the HTML template — we don't want
    // duplicate execution when processClientScript runs later.
    const scriptMatches = result.output.match(/<script\s+client\s*>/g) || []
    expect(scriptMatches.length).toBe(0)
  })

  it('deduplicates top-level const declarations across scripts', async () => {
    // Layout and page both call `useStore('favorites')` — without dedup the
    // concatenation throws "Identifier 'favorites' has already been declared".
    const layout = `<script client>
      const favorites = useStore('favorites')
      const session = useStore('session')
    </script>`
    const page = `<script client>
      const favorites = useStore('favorites')
      const step = state(1)
    </script>`
    const template = `<body>\n${layout}\n<main></main>\n${page}\n</body>`

    const result = await processScriptSetup(template)
    const code = result.setupCode!

    // Only ONE `const favorites = ...` remains.
    const favDecls = code.match(/const\s+favorites\s*=/g) || []
    expect(favDecls.length).toBe(1)

    // The dedup marker replaces the second declaration.
    expect(code).toContain('stx: deduped const favorites')

    // Other declarations from both scripts survive.
    expect(code).toMatch(/const\s+session\s*=\s*useStore\(["']session["']\)/)
    expect(code).toContain('const step = state(1)')
  })

  it('does not treat // or braces inside regex literals as comments when deduping declarations (#2367)', async () => {
    const template = `<body><script client>
      const count = state(0)
      async function a(file) {
        if (!/^image\\//.test(file.type)) {
          return;
        }
        if (/^https?:\\/\\//.test(file.name)) {
          return;
        }
        if (/[{"]/.test(file.name)) {
          return;
        }
        if (file.ok) /^image\\//.test(file.type);
      }
      async function b() {
        const d = await f(1);
        return d;
      }
      async function c() {
        const d = await f(2);
        return d;
      }
    </script><main></main></body>`

    const result = await processScriptSetup(template)
    const code = result.setupCode!

    expect(code).not.toContain('stx: deduped const d')
    const localDecls = code.match(/const\s+d\s*=/g) || []
    expect(localDecls.length).toBe(2)
  })

  it('dedupes top-level declarations whose regex initializers contain semicolons or // (#2367)', async () => {
    const template = `<body>
      <script client>
        const urlRe = /^https?:\\/\\/[^;}]+/;
        const count = state(0);
      </script>
      <script client>
        const urlRe = /^https?:\\/\\/[^;}]+/;
        const after = state(1);
      </script>
      <main></main>
    </body>`

    const result = await processScriptSetup(template)
    const code = result.setupCode!

    expect(code).toContain('stx: deduped const urlRe')
    expect((code.match(/const\s+urlRe\s*=/g) || []).length).toBe(1)
    expect(code).toContain('const after = state(1)')
  })

  it('does nothing when no scripts use signal APIs', async () => {
    const template = `<body><script client>console.log('just logging')</script></body>`
    const result = await processScriptSetup(template)
    expect(result.setupCode).toBeNull()
    expect(result.output).toBe(template)
  })

  it('still works with a single signal script (backward compat)', async () => {
    const template = `<body><script client>const count = state(0)</script><main></main></body>`
    const result = await processScriptSetup(template)
    expect(result.setupCode).not.toBeNull()
    expect(result.setupCode).toContain('const count = state(0)')
    expect(result.setupCode).toMatch(/return\s*\{[^}]*count/)
    // Body tagged with data-stx="__stx_setup_..."
    expect(result.output).toMatch(/<body[^>]*\sdata-stx="__stx_setup_/)
  })

  it('marks the first non-skip element on a bare page with a leading <style> (Bug A)', async () => {
    // A bare page (no <body>) whose first tag is a skip-tag (<style>/<script>)
    // must still get the data-stx hydration marker on the real content element,
    // or its @submit/@input/:value directives never bind at runtime.
    const template = `<script client>const loading = state(false)</script>\n<style>.wrap{padding:2rem}</style>\n<div class="wrap"><form @submit="handleSubmit"></form></div>`
    const result = await processScriptSetup(template)
    expect(result.output).toMatch(/<div class="wrap" data-stx="__stx_setup_/)
    expect(result.output).not.toMatch(/<style[^>]*data-stx=/)
  })

  it('ignores body-looking text inside a removed signal script', async () => {
    const template = `<script client>
      const example = '<body class="fake">'
      const count = state(0)
    </script><body class="real"><main></main></body>`
    const result = await processScriptSetup(template, '/app/page.stx')

    expect(result.output).toMatch(/^<body class="real" data-stx="__stx_setup_/)
    expect(result.output).not.toContain('class="fake"')
  })

  it('preserves an identical script literal outside the scanned source range', async () => {
    const script = '<script client>const count = state(0)</script>'
    const result = await processScriptSetup(`<!--${script}-->${script}<body><main></main></body>`, '/app/page.stx')
    const setupName = result.setupCode?.match(/function (__stx_setup_\w+)\(/)?.[1]

    expect(setupName).toBeTruthy()
    expect(result.output).toBe(`<!--${script}--><body data-stx="${setupName}"><main></main></body>`)
  })

  it('preserves mixed-case body markup while adding the owner marker', async () => {
    const template = '<script client>const count = state(0)</script><BODY class="page"><main></main></BODY>'
    const result = await processScriptSetup(template, '/app/page.stx')

    expect(result.output).toMatch(/^<BODY class="page" data-stx="__stx_setup_/)
    expect(result.output).toEndWith('</BODY>')
  })

  it('prefers the real body to body-like text and the fragment fallback', async () => {
    const head = `<html><head><!-- <body fake> --><meta content="<body fake>"><style>/* <body fake> */</style><template><div></div></template></head>`
    const body = `<body data-label="one > zero"><script client>const count = state(0)</script><main></main></body></html>`
    const result = await processScriptSetup(head + body, '/app/page.stx')

    expect(result.output.startsWith(head)).toBe(true)
    expect(result.output.slice(head.length)).toMatch(/^<body data-label="one > zero" data-stx="__stx_setup_/)
  })
})

describe('processSignals — body ownership marker', () => {
  function bodyTag(html: string): string {
    const index = findMarkupIndexOutsideScripts(html, /<body[^>]*>/i)
    return index === -1 ? '' : /<body[^>]*>/i.exec(html.slice(index))?.[0] ?? ''
  }

  it('keeps setup-owned pages on their data-stx marker', async () => {
    const html = '<html><body><script client>const count = state(0)</script><button :text="count"></button></body></html>'
    const output = await processSignals(html, defaultConfig)

    expect(bodyTag(output)).toMatch(/^<body data-stx="__stx_setup_/)
    expect(bodyTag(output)).not.toContain('data-stx-auto')
  })

  it('adds data-stx-auto when reactive markup has no setup function', async () => {
    const html = '<html><body><button @click="doIt()">go</button></body></html>'
    const output = await processSignals(html, defaultConfig)

    expect(bodyTag(output)).toBe('<body data-stx-auto>')
  })
})

// Regression: stacksjs/stx#1771
//
// The data-stx marker injection matched an opening tag with `<tag([^>]*)>`,
// which stops at the FIRST `>` — including one inside a quoted attribute value.
// On `<button @click="flag.update(v => !v)">` the arrow's `>` was read as the
// tag close, so the marker was spliced into the middle of the handler:
//
//   <button @click="flag.update(v = data-stx="__stx_setup_…"> !v)">
//
// The handler died silently — no parse error, no console output, nothing bound.
// The runtime itself handles arrow handlers fine (see signal-api-event.test.ts),
// so this injection was the whole bug. The tag matcher now consumes quoted spans
// as a unit, the way a browser tokenizes them.
describe('processScriptSetup — marker injection preserves > inside attributes (#1771)', () => {
  it('does not truncate an @click arrow function on the marked element', async () => {
    const template = `<script client>const flag = state(false)</script>\n<button @click="flag.update(v => !v)">arrow</button>`
    const result = await processScriptSetup(template)

    // The handler survives intact and the marker lands AFTER the full attribute.
    expect(result.output).toContain('@click="flag.update(v => !v)"')
    expect(result.output).toMatch(/<button @click="flag\.update\(v => !v\)" data-stx="__stx_setup_/)
    // The corruption signature: marker spliced inside the attribute value.
    expect(result.output).not.toMatch(/@click="[^"]*data-stx=/)
  })

  it('does not truncate a bare > comparison in a handler', async () => {
    const template = `<script client>const c = state(5)</script>\n<button @click="c.set(c() > 0)">gt</button>`
    const result = await processScriptSetup(template)
    expect(result.output).toContain('@click="c.set(c() > 0)"')
    expect(result.output).toMatch(/data-stx="__stx_setup_/)
    expect(result.output).not.toMatch(/@click="[^"]*data-stx=/)
  })

  it('does not truncate a ternary containing > in a handler', async () => {
    const template = `<script client>const c = state(5)</script>\n<button @click="set(c() > 3 ? true : false)">tern</button>`
    const result = await processScriptSetup(template)
    expect(result.output).toContain('@click="set(c() > 3 ? true : false)"')
    expect(result.output).not.toMatch(/@click="[^"]*data-stx=/)
  })

  it('handles a > inside a single-quoted attribute value', async () => {
    const template = `<script client>const f = state(false)</script>\n<button @click='f.update(v => !v)'>sq</button>`
    const result = await processScriptSetup(template)
    expect(result.output).toContain(`@click='f.update(v => !v)'`)
    expect(result.output).not.toMatch(/@click='[^']*data-stx=/)
  })

  it('still marks <body> when an earlier tag carries a > in an attribute', async () => {
    const template = `<!DOCTYPE html>\n<html><body>\n<script client>const f = state(false)</script>\n<button @click="f.update(v => !v)">x</button>\n</body></html>`
    const result = await processScriptSetup(template)
    expect(result.output).toMatch(/<body[^>]*data-stx="__stx_setup_/)
    expect(result.output).toContain('@click="f.update(v => !v)"')
  })
})
