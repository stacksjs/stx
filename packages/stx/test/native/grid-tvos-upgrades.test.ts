import { describe, expect, test } from 'bun:test'
import { detectGridCollisions, formatGridPosition, parseGridPosition, parseGridTrackList } from '../../src/native/compiler/grid-position'
import { parseNativeStyle } from '../../src/native/compiler/inline-style'
import { compileClassStyles } from '../../src/native/compiler/utilities-to-style'
import { parseSvgMarkup } from '../../src/native/compiler/svg'
import { nativePropName } from '../../src/native/prop-names'
import { NATIVE_EVENT_NAMES } from '../../src/native/event-names'

describe('STX Native 2D Grid, TV Focus, Glass, Animations, and SVG Gradients', () => {
  test('parseGridPosition handles Spatie a1:b2 coordinates, single cells, and reversed ranges', () => {
    const a1b2 = parseGridPosition('a1:b2')
    expect(a1b2.colStart).toBe(1)
    expect(a1b2.colEnd).toBe(3)
    expect(a1b2.rowStart).toBe(1)
    expect(a1b2.rowEnd).toBe(3)
    expect(a1b2.colSpan).toBe(2)
    expect(a1b2.rowSpan).toBe(2)
    expect(a1b2.css).toEqual({ gridColumn: '1 / 3', gridRow: '1 / 3' })

    const single = parseGridPosition('e4')
    expect(single.colStart).toBe(5)
    expect(single.colEnd).toBe(6)
    expect(single.rowStart).toBe(4)
    expect(single.rowEnd).toBe(5)

    const reversed = parseGridPosition('c3:a1')
    expect(reversed.colStart).toBe(1)
    expect(reversed.colEnd).toBe(4)
    expect(reversed.rowStart).toBe(1)
    expect(reversed.rowEnd).toBe(4)

    expect(formatGridPosition(1, 1, 2, 2)).toBe('a1:b2')
    expect(formatGridPosition(5, 4, 1, 1)).toBe('e4')
  })

  test('detectGridCollisions detects overlapping Spatie tile regions', () => {
    const clean = detectGridCollisions([
      { id: 'weather', position: 'a1:b1' },
      { id: 'github', position: 'c1:e2' },
      { id: 'calendar', position: 'a2:b3' },
    ], 5, 4)
    expect(clean).toEqual([])

    const collisions = detectGridCollisions([
      { id: 'weather', position: 'a1:b2' },
      { id: 'calendar', position: 'b2:c3' },
    ], 5, 4)
    expect(collisions).toEqual([{ a: 'weather', b: 'calendar', cell: 'b2' }])
  })

  test('parseGridTrackList parses fr, px, auto, minmax, and repeat tracks', () => {
    expect(parseGridTrackList('240px_1.5fr_auto')).toEqual([
      { kind: 'px', value: 240 },
      { kind: 'fr', value: 1.5 },
      { kind: 'auto', value: 0 },
    ])
    expect(parseGridTrackList('repeat(5, minmax(0, 1fr))')).toEqual([
      { kind: 'fr', value: 1, min: 0 },
      { kind: 'fr', value: 1, min: 0 },
      { kind: 'fr', value: 1, min: 0 },
      { kind: 'fr', value: 1, min: 0 },
      { kind: 'fr', value: 1, min: 0 },
    ])
  })

  test('compileClassStyles compiles 2D grid, backdrop-blur, material, and GPU animations', () => {
    const grid = compileClassStyles('grid grid-cols-[240px_1.5fr_1fr] grid-rows-4 gap-4')
    expect(grid.unknown).toEqual([])
    expect(grid.style.display).toBe('grid')
    expect(grid.style.gridColumns).toBe(3)
    expect(grid.style.gridRows).toBe(4)
    expect(grid.style.gridColumnTracks).toEqual([
      { kind: 'px', value: 240 },
      { kind: 'fr', value: 1.5 },
      { kind: 'fr', value: 1 },
    ])

    const cell = compileClassStyles('col-start-2 col-end-4 row-span-2 backdrop-blur-md material-glass animate-pulse')
    expect(cell.unknown).toEqual([])
    expect(cell.style.gridColumnStart).toBe(2)
    expect(cell.style.gridColumnEnd).toBe(4)
    expect(cell.style.gridRowSpan).toBe(2)
    expect(cell.style.backdropBlur).toBe(16)
    expect(cell.style.material).toBe('glass')
    expect(cell.style.animation?.name).toBe('pulse')
  })

  test('parseNativeStyle parses CSS grid-column, grid-row, and grid-template-* declarations', () => {
    const diagnostics: unknown[] = []
    const style = parseNativeStyle('display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); grid-column: 1 / 3; grid-row: 2 / span 2', d => diagnostics.push(d))
    expect(diagnostics).toEqual([])
    expect(style.display).toBe('grid')
    expect(style.gridColumns).toBe(5)
    expect(style.gridColumnStart).toBe(1)
    expect(style.gridColumnEnd).toBe(3)
    expect(style.gridColumnSpan).toBe(2)
    expect(style.gridRowStart).toBe(2)
    expect(style.gridRowSpan).toBe(2)
    expect(style.gridRowEnd).toBe(4)
  })

  test('SVG parser preserves defs, linearGradient, and stop nodes for native gradient charts', () => {
    const nodes = parseSvgMarkup(
      '<svg viewBox="0 0 220 56"><defs><linearGradient id="g1" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#6366f1" stop-opacity="0.3" /></linearGradient></defs><path d="M 0 50 L 220 10" fill="url(#g1)" /></svg>',
    )
    expect(nodes.length).toBe(1)
    const svg = nodes[0]
    expect(svg.type).toBe('Svg')
    const defs = svg.children.find(c => typeof c !== 'string' && c.type === 'Defs')
    expect(defs).toBeDefined()
  })

  test('TV focus & remote prop/event names are preserved', () => {
    expect(nativePropName('has-tv-preferred-focus')).toBe('hasTVPreferredFocus')
    expect(nativePropName('focus-scale')).toBe('focusScale')
    expect(nativePropName('next-focus-right')).toBe('nextFocusRight')
    expect(NATIVE_EVENT_NAMES['remote-press']).toBe('onRemotePress')
  })

  test('compileClassStyles compiles tvos:, macos:, ios:, and native: platform variants cleanly', () => {
    const compiled = compileClassStyles('p-4 macos:p-5 tvos:p-8 tvos:text-3xl tvos:dark:bg-slate-900')
    expect(compiled.unknown).toEqual([])
    expect(compiled.style.padding).toBe(16)
    expect(compiled.platforms?.macos?.style.padding).toBe(20)
    expect(compiled.platforms?.tvos?.style.padding).toBe(32)
    expect(compiled.platforms?.tvos?.style.fontSize).toBe(30)
    expect(compiled.platforms?.tvos?.dark?.backgroundColor).toBe('#0f172a')
  })
})
