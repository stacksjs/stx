import type { STXGridTrack, STXStyle } from './ir'

export interface ParsedGridPosition {
  /** 1-based CSS Grid column start line (`a` -> 1, `b` -> 2, ...). */
  colStart: number
  /** 1-based exclusive CSS Grid column end line (`a1:b2` -> 3). */
  colEnd: number
  /** 1-based CSS Grid row start line. */
  rowStart: number
  /** 1-based exclusive CSS Grid row end line (`a1:b2` -> 3). */
  rowEnd: number
  /** Number of columns spanned (>= 1). */
  colSpan: number
  /** Number of rows spanned (>= 1). */
  rowSpan: number
  /** Ready-to-apply CSS declarations for web rendering. */
  css: {
    gridColumn: string
    gridRow: string
  }
  /** Ready-to-apply STXStyle fields for native Craft rendering. */
  style: Pick<
    STXStyle,
    'gridColumnStart' | 'gridColumnEnd' | 'gridColumnSpan' | 'gridRowStart' | 'gridRowEnd' | 'gridRowSpan'
  >
}

export interface GridCollision {
  a: string
  b: string
  cell: string
}

const CELL_RE = /^([a-z]+)(\d+)$/i

function columnLettersToIndex(letters: string): number {
  const upper = letters.toUpperCase()
  let index = 0
  for (let i = 0; i < upper.length; i++) {
    const code = upper.charCodeAt(i) - 64
    if (code < 1 || code > 26)
      throw new Error(`Invalid grid column letters: "${letters}"`)
    index = index * 26 + code
  }
  return index
}

export function columnIndexToLetters(index: number): string {
  if (!Number.isInteger(index) || index < 1)
    throw new Error(`Grid column index must be a positive integer, got ${index}`)
  let remaining = index
  let result = ''
  while (remaining > 0) {
    const rem = (remaining - 1) % 26
    result = String.fromCharCode(97 + rem) + result
    remaining = Math.floor((remaining - 1) / 26)
  }
  return result
}

function parseCell(cell: string): { col: number; row: number } {
  const match = CELL_RE.exec(cell.trim())
  if (!match)
    throw new Error(`Invalid grid cell coordinate: "${cell}". Expected format like "a1" or "c3".`)
  const col = columnLettersToIndex(match[1])
  const row = Number.parseInt(match[2], 10)
  if (!Number.isInteger(row) || row < 1 || row > 99)
    throw new Error(`Invalid grid row in "${cell}": must be between 1 and 99.`)
  return { col, row }
}

/**
 * Parse a Spatie-style dashboard grid coordinate (`"a1"` or `"a1:b2"`) into
 * normalized 1-based CSS Grid line numbers and native STXStyle fields.
 */
export function parseGridPosition(position: string): ParsedGridPosition {
  const trimmed = position.trim()
  if (!trimmed)
    throw new Error('Grid position cannot be empty.')

  const parts = trimmed.split(':')
  if (parts.length > 2)
    throw new Error(`Invalid grid position "${position}". Expected "a1" or "a1:b2".`)

  const first = parseCell(parts[0])
  const second = parts.length === 2 ? parseCell(parts[1]) : first

  const colStart = Math.min(first.col, second.col)
  const colEnd = Math.max(first.col, second.col) + 1
  const rowStart = Math.min(first.row, second.row)
  const rowEnd = Math.max(first.row, second.row) + 1
  const colSpan = colEnd - colStart
  const rowSpan = rowEnd - rowStart

  return {
    colStart,
    colEnd,
    rowStart,
    rowEnd,
    colSpan,
    rowSpan,
    css: {
      gridColumn: `${colStart} / ${colEnd}`,
      gridRow: `${rowStart} / ${rowEnd}`,
    },
    style: {
      gridColumnStart: colStart,
      gridColumnEnd: colEnd,
      gridColumnSpan: colSpan,
      gridRowStart: rowStart,
      gridRowEnd: rowEnd,
      gridRowSpan: rowSpan,
    },
  }
}

/** Format 1-based column/row origin and spans back into Spatie `"a1:b2"` notation. */
export function formatGridPosition(colStart: number, rowStart: number, colSpan = 1, rowSpan = 1): string {
  const safeColSpan = Math.max(1, Math.floor(colSpan))
  const safeRowSpan = Math.max(1, Math.floor(rowSpan))
  const start = `${columnIndexToLetters(colStart)}${rowStart}`
  if (safeColSpan === 1 && safeRowSpan === 1)
    return start
  const end = `${columnIndexToLetters(colStart + safeColSpan - 1)}${rowStart + safeRowSpan - 1}`
  return `${start}:${end}`
}

/** Detect overlapping cells among positioned tiles on a grid of `columns x rows`. */
export function detectGridCollisions(
  items: ReadonlyArray<{ id: string; position: string }>,
  columns: number,
  rows: number,
): GridCollision[] {
  const occupied = new Map<string, string>()
  const collisions: GridCollision[] = []

  for (const item of items) {
    const parsed = parseGridPosition(item.position)
    const maxCol = Math.min(parsed.colEnd - 1, Math.max(1, columns))
    const maxRow = Math.min(parsed.rowEnd - 1, Math.max(1, rows))
    for (let c = parsed.colStart; c <= maxCol; c++) {
      for (let r = parsed.rowStart; r <= maxRow; r++) {
        const cell = `${columnIndexToLetters(c)}${r}`
        const existing = occupied.get(cell)
        if (existing && existing !== item.id) {
          collisions.push({ a: existing, b: item.id, cell })
        }
        else {
          occupied.set(cell, item.id)
        }
      }
    }
  }
  return collisions
}

/**
 * Parse a Tailwind arbitrary track list (`"240px_1.5fr_1fr"`) or CSS
 * `grid-template-columns` / `grid-template-rows` value (`"repeat(5, minmax(0, 1fr))"`)
 * into structured `STXGridTrack[]` entries for Craft's Zig layout engine.
 */
export function parseGridTrackList(raw: string): STXGridTrack[] | null {
  const input = raw.trim()
  if (!input) return null

  const repeatMatch = /^repeat\(\s*(\d+)\s*,\s*(.+)\)$/i.exec(input)
  if (repeatMatch) {
    const count = Number.parseInt(repeatMatch[1], 10)
    if (!Number.isInteger(count) || count < 1 || count > 32) return null
    const inner = parseSingleTrack(repeatMatch[2])
    if (!inner) return null
    return Array.from({ length: count }, () => ({ ...inner }))
  }

  // Split by whitespace or Tailwind's `_` separator (outside parentheses).
  const tokens: string[] = []
  let depth = 0
  let current = ''
  for (let i = 0; i < input.length; i++) {
    const ch = input[i]
    if (ch === '(') depth++
    else if (ch === ')') depth = Math.max(0, depth - 1)
    if (depth === 0 && (ch === ' ' || ch === '\t' || ch === '_')) {
      if (current.trim()) tokens.push(current.trim())
      current = ''
    }
    else {
      current += ch
    }
  }
  if (current.trim()) tokens.push(current.trim())
  if (tokens.length === 0 || tokens.length > 32) return null

  const tracks: STXGridTrack[] = []
  for (const token of tokens) {
    const parsed = parseSingleTrack(token)
    if (!parsed) return null
    tracks.push(parsed)
  }
  return tracks
}

function parseSingleTrack(token: string): STXGridTrack | null {
  const trimmed = token.trim()
  if (!trimmed) return null
  if (trimmed === 'auto') return { kind: 'auto', value: 0 }

  const minmax = /^minmax\(\s*([^,]+)\s*,\s*([^)]+)\s*\)$/i.exec(trimmed)
  if (minmax) {
    const minVal = parseLengthPx(minmax[1])
    const maxTrack = parseSingleTrack(minmax[2])
    if (!maxTrack) return null
    if (minVal !== null) maxTrack.min = minVal
    return maxTrack
  }

  const fr = /^(\d+(?:\.\d+)?)fr$/i.exec(trimmed)
  if (fr) {
    const val = Number.parseFloat(fr[1])
    return Number.isFinite(val) && val > 0 ? { kind: 'fr', value: val } : null
  }

  const px = parseLengthPx(trimmed)
  if (px !== null) return { kind: 'px', value: px }

  return null
}

function parseLengthPx(raw: string): number | null {
  const trimmed = raw.trim()
  if (trimmed === '0') return 0
  const match = /^(\d+(?:\.\d+)?)(px|rem|em)?$/i.exec(trimmed)
  if (!match) return null
  const val = Number.parseFloat(match[1])
  if (!Number.isFinite(val) || val < 0) return null
  return /^r?em$/i.test(match[2] || '') ? val * 16 : val
}
