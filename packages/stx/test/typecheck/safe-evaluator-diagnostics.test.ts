/**
 * `stx typecheck` must report server-evaluated template expressions that the
 * safe evaluator rejects at render time (stacksjs/stx#2337).
 */
import { afterEach, describe, expect, it } from 'bun:test'
import { rmSync } from 'node:fs'
import path from 'node:path'
import { configureSafeEvaluator, resetSafeEvaluatorConfig } from '../../src/safe-evaluator'
import { createTempDir } from '../../src/temp-dir'
import { formatTypecheckDiagnostics, typecheckStxFiles } from '../../src/typecheck'

const dirs: string[] = []

function makePage(source: string, name = 'page.stx'): string {
  const dir = createTempDir('stx-tc-safety-')
  dirs.push(dir)
  const file = path.join(dir, name)
  Bun.write(file, source)
  return file
}

afterEach(() => {
  resetSafeEvaluatorConfig()
  while (dirs.length)
    rmSync(dirs.pop()!, { recursive: true, force: true })
})

describe('stx typecheck safe-evaluator parity (#2337)', () => {
  it('flags dynamic and string-literal bracket lookups in {{ }} and {!! !!} while allowing MAP[k] and dot access', async () => {
    const file = makePage(`<script server>
const MAP: Record<string, string> = { a: '<b>A</b>', b: '<b>B</b>' }
const items = [{ kind: 'a', html: MAP.a }, { kind: 'b', html: MAP.b }]
const k = 'a'
</script>
<div id="out-loop-index">@foreach (items as c)[{!! MAP[c.kind] !!}]@endforeach</div>
<div id="out-loop-escaped">@foreach (items as c)[{{ MAP[c.kind] }}]@endforeach</div>
<div id="out-loop-field">@foreach (items as c)[{!! c.html !!}]@endforeach</div>
<div id="out-top-literal">[{!! MAP['a'] !!}]</div>
<div id="out-top-var">[{!! MAP[k] !!}]</div>
`)

    const result = await typecheckStxFiles([file])
    const safety = result.diagnostics.filter(d => d.diagnosticId === 'STX_UNSAFE_TEMPLATE_EXPRESSION')

    expect(safety.map(d => [d.line, d.expression])).toEqual([
      [6, 'MAP[c.kind]'],
      [7, 'MAP[c.kind]'],
      [9, "MAP['a']"],
    ])
    for (const d of safety) {
      expect(d.category).toBe('error')
      expect(d.blockKind).toBe('template')
    }
    // Explains what IS allowed (arr[0] / map[key]) so authors know why MAP[k] works.
    expect(safety[0]!.message).toContain('dynamic bracket notation is not allowed')
    expect(safety[0]!.message).toContain('arr[0]')
    expect(safety[0]!.message).toContain('map[key]')
    expect(safety[2]!.message).toContain('bracket notation with a string key')
    expect(safety[2]!.message).toContain('dot notation')

    const formatted = formatTypecheckDiagnostics(safety)
    expect(formatted).toContain('STX_UNSAFE_TEMPLATE_EXPRESSION')
    expect(formatted).toContain('[template: MAP[c.kind]]')
  })

  it('flags compound bracket shapes, @if conditions, and @foreach collections rejected by the safe evaluator', async () => {
    const file = makePage(`<script server>
const bars = [{ label: 'First' }, { label: 'Last' }]
const counts: Record<string, number> = { r1: 3 }
const reports = [{ id: 'r1' }]
const T: Record<string, string[]> = { hr: ['bpm'] }
const vital = { metric: 'hr' }
const groups: Record<string, string[]> = { g1: ['x'] }
const active = { id: 'g1' }
const topLevelKey = 'r1'
</script>
<p>{{ bars[0].label }}</p>
<p>{{ counts[topLevelKey] }}</p>
<p>{{ bars[bars.length - 1].label }}</p>
@foreach (reports as report)
  <span>{{ counts[report.id] || 0 }}</span>
@endforeach
<p>{{ T[vital.metric][0] }}</p>
@if (counts[active.id])
  <p>has count</p>
@endif
@foreach (groups[active.id] as item)
  <p>{{ item }}</p>
@endforeach
`)

    const result = await typecheckStxFiles([file])
    const safety = result.diagnostics.filter(d => d.diagnosticId === 'STX_UNSAFE_TEMPLATE_EXPRESSION')

    expect(safety.map(d => d.expression)).toEqual([
      'bars[bars.length - 1].label',
      'counts[report.id] || 0',
      'T[vital.metric][0]',
      'counts[active.id]',
      'groups[active.id]',
    ])
  })

  it('does not falsely flag client directives, client loops, client signals, or build placeholders', async () => {
    const file = makePage(`<script client>
const ICONS: Record<string, string> = { a: 'A' }
const items = state([{ kind: 'a' }])
const idx = state(0)
function openLink() { window.scrollTo(0, 0) }
</script>
<div :for="c in items">
  <span :class="ICONS[c.kind]">{{ ICONS[c.kind] }}</span>
</div>
<p>{{ items()[idx()] }}</p>
<button @click="window.scrollTo(0, 0)">Top</button>
<title>{{ __TITLE__ }}</title>
`)

    const result = await typecheckStxFiles([file])
    const safety = result.diagnostics.filter(d => d.diagnosticId === 'STX_UNSAFE_TEMPLATE_EXPRESSION')
    expect(safety).toEqual([])
  })

  it('respects configureSafeEvaluator({ allowBracketNotation: true }) and options.templates = false', async () => {
    const file = makePage(`<script server>
const MAP: Record<string, string> = { a: '<b>A</b>' }
const item = { kind: 'a' }
</script>
<p>{!! MAP['a'] !!}</p>
<p>{!! MAP[item.kind] !!}</p>
`)

    configureSafeEvaluator({ allowBracketNotation: true })
    const withBrackets = await typecheckStxFiles([file])
    const safety = withBrackets.diagnostics.filter(d => d.diagnosticId === 'STX_UNSAFE_TEMPLATE_EXPRESSION')
    expect(safety.map(d => d.expression)).toEqual(['MAP[item.kind]'])

    const skipped = await typecheckStxFiles([file], { templates: false })
    expect(skipped.diagnostics.filter(d => d.diagnosticId === 'STX_UNSAFE_TEMPLATE_EXPRESSION')).toEqual([])
  })
})
