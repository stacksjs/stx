/**
 * What a sidebar tree shows and how a keyboard moves through it. No DOM.
 *
 * Groups of items, and under an item one more level of children. The model
 * turns them into a flat list of the rows on show, each with its place in
 * pixels, so the view can draw the few that are on screen.
 */
import type { MatchRange } from '../text'
import { findRanges, foldCase } from '../text'

export interface SidebarTreeItem {
  /** Unique in its group, and among all items when it is to be found by id. */
  id: string
  label: string
  /** A CSS class that draws an icon: `i-hugeicons-layout-table-01`. */
  icon?: string
  /** A number is written with thousands separators, text as it is. */
  count?: number | string | null
  /** A few quiet words after the label: a column's type, a schema. */
  hint?: string
  /** Drawn quieter than the rest. */
  muted?: boolean
  /** One more level. An empty list still gets its chevron, for children that are loaded when it opens. */
  children?: SidebarTreeItem[]
  /** Whether its children show. Default false. */
  expanded?: boolean
  /** Anything the host wants back in an event. */
  value?: unknown
}

export interface SidebarTreeGroup {
  id: string
  label: string
  /** Whether its items show. Default true. */
  expanded?: boolean
  items: SidebarTreeItem[]
}

/** One row on show. */
export interface SidebarTreeRow {
  /** Names the row for as long as the tree lives, whatever moves around it. */
  key: string
  kind: 'group' | 'item'
  /** 1 for a group, 2 for its items, 3 for their children. */
  level: number
  group: SidebarTreeGroup
  item: SidebarTreeItem | null
  parent: SidebarTreeItem | null
  /** The row it sits under, or -1. */
  parentIndex: number
  label: string
  expandable: boolean
  expanded: boolean
  /** Where it is among the rows beside it, from 1, and how many those are. */
  position: number
  siblings: number
  /** Pixels from the top of the list. */
  top: number
  matches: MatchRange[]
}

export interface SidebarTreeSizes {
  /** From the top of one row to the top of the next. */
  row: number
  group: number
}

// The prototype's: a capsule of 30 pixels with one between it and the next, and a title of 28.
export const SIDEBAR_TREE_SIZES: SidebarTreeSizes = { row: 31, group: 28 }

const groupKey = (group: SidebarTreeGroup): string => `g:${group.id}`
const itemKey = (group: SidebarTreeGroup, item: SidebarTreeItem, parent: SidebarTreeItem | null): string => JSON.stringify(parent ? [group.id, parent.id, item.id] : [group.id, item.id])
const listOf = <T>(value: readonly T[] | null | undefined): T[] => (Array.isArray(value) ? value.filter(entry => entry && typeof entry === 'object') : [])

export class SidebarTreeModel {
  groups: SidebarTreeGroup[] = []
  rows: SidebarTreeRow[] = []
  /** The height of every row together, in pixels. */
  height = 0
  /** Items that match the filter. Every item there is, with no filter. */
  matchCount = 0
  filter = ''

  /** What each row was told to be by the host, and what it is now, which a person may have changed. */
  private readonly given = new Map<string, boolean>()
  private readonly expanded = new Map<string, boolean>()
  /** Opened or closed by hand while filtering. Forgotten with the filter, which opened the rest. */
  private readonly whileFiltering = new Map<string, boolean>()

  constructor(groups: readonly SidebarTreeGroup[] | null = null, private readonly sizes: SidebarTreeSizes = SIDEBAR_TREE_SIZES) {
    this.setGroups(groups)
  }

  /**
   * New data. What a person opened or closed stays that way: only an
   * `expanded` that differs from the one given before is an instruction.
   */
  setGroups(groups: readonly SidebarTreeGroup[] | null | undefined): void {
    this.groups = listOf(groups).map(group => ({ ...group, items: listOf(group.items) }))
    const seen = new Set<string>()
    const settle = (key: string, given: boolean): void => {
      seen.add(key)
      if (this.given.get(key) !== given) {
        this.given.set(key, given)
        this.expanded.set(key, given)
      }
    }
    for (const group of this.groups) {
      settle(groupKey(group), group.expanded !== false)
      for (const item of group.items) {
        if (Array.isArray(item.children))
          settle(itemKey(group, item, null), item.expanded === true)
      }
    }
    for (const key of this.given.keys()) {
      if (!seen.has(key)) {
        this.given.delete(key)
        this.expanded.delete(key)
        this.whileFiltering.delete(key)
      }
    }
    this.layout()
  }

  setFilter(text: string | null | undefined): void {
    const next = text == null ? '' : String(text)
    if (next === this.filter)
      return
    this.filter = next
    this.whileFiltering.clear()
    this.layout()
  }

  get filtering(): boolean {
    return this.filter.trim() !== ''
  }

  setExpanded(index: number, expanded: boolean): boolean {
    const row = this.rows[index]
    if (!row || !row.expandable || row.expanded === expanded)
      return false
    ;(this.filtering ? this.whileFiltering : this.expanded).set(row.key, expanded)
    this.layout()
    return true
  }

  indexOf(key: string): number {
    return this.rows.findIndex(row => row.key === key)
  }

  /** The row of an item, or -1 when it is not on show. */
  indexOfItem(id: string): number {
    return this.rows.findIndex(row => row.item !== null && row.item.id === id)
  }

  indexOfGroup(id: string): number {
    return this.rows.findIndex(row => row.kind === 'group' && row.group.id === id)
  }

  /** Open whatever an item is inside. False when there is no such item. */
  revealItem(id: string): boolean {
    for (const group of this.groups) {
      for (const item of group.items) {
        const child = item.id !== id && listOf(item.children).some(entry => entry.id === id)
        if (item.id !== id && !child)
          continue
        const store = this.filtering ? this.whileFiltering : this.expanded
        store.set(groupKey(group), true)
        if (child)
          store.set(itemKey(group, item, null), true)
        this.layout()
        return this.indexOfItem(id) >= 0
      }
    }
    return false
  }

  /** The rows between two places in the list, in pixels, and `overscan` more at each end. */
  range(from: number, to: number, overscan = 0): { start: number, end: number } {
    const count = this.rows.length
    if (count === 0)
      return { start: 0, end: 0 }
    const first = this.rowAt(from)
    const last = this.rowAt(to)
    return { start: Math.max(0, first - overscan), end: Math.min(count, last + 1 + overscan) }
  }

  heightOf(row: SidebarTreeRow): number {
    return row.kind === 'group' ? this.sizes.group : this.sizes.row
  }

  /** The row at a distance from the top, the nearest one when it is past either end. */
  private rowAt(offset: number): number {
    let low = 0
    let high = this.rows.length - 1
    while (low < high) {
      const middle = Math.ceil((low + high) / 2)
      if (this.rows[middle].top <= offset)
        low = middle
      else
        high = middle - 1
    }
    return low
  }

  private isExpanded(key: string, filtering: boolean, fallback: boolean): boolean {
    if (filtering)
      return this.whileFiltering.get(key) ?? fallback
    return this.expanded.get(key) ?? fallback
  }

  private layout(): void {
    const filtering = this.filtering
    const needle = foldCase(this.filter.trim())
    const rows: SidebarTreeRow[] = []
    let top = 0
    let matched = 0

    const push = (row: Omit<SidebarTreeRow, 'top'>): number => {
      rows.push({ ...row, top })
      top += row.kind === 'group' ? this.sizes.group : this.sizes.row
      return rows.length - 1
    }
    const matchesOf = (item: SidebarTreeItem): MatchRange[] => (filtering ? findRanges(String(item.label ?? ''), needle) : [])

    // What is left of each group first: a group with nothing to show is not
    // a row, and every row says how many rows are beside it.
    const kept = this.groups.map((group) => {
      const items = []
      for (const item of group.items) {
        const matches = matchesOf(item)
        const all = listOf(item.children)
        const found = filtering ? all.filter(child => matchesOf(child).length > 0) : []
        if (filtering && matches.length === 0 && found.length === 0)
          continue
        matched += filtering ? (matches.length > 0 ? 1 : 0) + found.length : 1 + all.length
        // An item that matches by its own name can still be opened, onto everything in it.
        items.push({ item, matches, children: filtering && found.length > 0 ? found : all, found: found.length > 0 })
      }
      return { group, items }
    }).filter(entry => !filtering || entry.items.length > 0)

    kept.forEach(({ group, items }, groupIndex) => {
      const key = groupKey(group)
      const open = this.isExpanded(key, filtering, true)
      const groupRow = push({
        key, kind: 'group', level: 1, group, item: null, parent: null, parentIndex: -1, label: String(group.label ?? ''),
        expandable: true, expanded: open, position: groupIndex + 1, siblings: kept.length, matches: [],
      })
      if (!open)
        return

      items.forEach(({ item, matches, children, found }, index) => {
        const itemRowKey = itemKey(group, item, null)
        const expandable = Array.isArray(item.children)
        const itemOpen = expandable && this.isExpanded(itemRowKey, filtering, found)
        const itemRow = push({
          key: itemRowKey, kind: 'item', level: 2, group, item, parent: null, parentIndex: groupRow, label: String(item.label ?? ''),
          expandable, expanded: itemOpen, position: index + 1, siblings: items.length, matches,
        })
        if (!itemOpen)
          return
        children.forEach((child, childIndex) => push({
          key: itemKey(group, child, item), kind: 'item', level: 3, group, item: child, parent: item, parentIndex: itemRow, label: String(child.label ?? ''),
          expandable: false, expanded: false, position: childIndex + 1, siblings: children.length, matches: matchesOf(child),
        }))
      })
    })

    this.rows = rows
    this.height = top
    this.matchCount = matched
  }
}

/** Where a key takes the keyboard from a row. The rows are read, never opened or closed: see `sidebarTreeKey`. */
export type SidebarTreeMove =
| { type: 'move', index: number }
| { type: 'expand' }
| { type: 'collapse' }
| null

/**
 * What a key does on a row, as a tree is expected to: right opens a closed
 * row and goes into an open one, left closes an open row and goes back out of
 * a closed one.
 */
export function sidebarTreeKey(rows: readonly SidebarTreeRow[], index: number, key: string, page = 10): SidebarTreeMove {
  const last = rows.length - 1
  if (last < 0)
    return null
  const at = Math.min(last, Math.max(0, index))
  const row = rows[at]
  const move = (to: number): SidebarTreeMove => ({ type: 'move', index: Math.min(last, Math.max(0, to)) })

  switch (key) {
    case 'ArrowDown': return move(index < 0 ? 0 : at + 1)
    case 'ArrowUp': return move(at - 1)
    case 'Home': return move(0)
    case 'End': return move(last)
    case 'PageDown': return move(at + Math.max(1, page))
    case 'PageUp': return move(at - Math.max(1, page))
    case 'ArrowRight':
    if (row.expandable && !row.expanded)
      return { type: 'expand' }
    return row.expanded && rows[at + 1]?.parentIndex === at ? move(at + 1) : null
    case 'ArrowLeft':
    if (row.expandable && row.expanded)
      return { type: 'collapse' }
    return row.parentIndex >= 0 ? move(row.parentIndex) : null
    default: return null
  }
}

/**
 * The row typed letters jump to, or -1. One letter over and over goes through
 * the rows that start with it; more letters are the start of one, looked for
 * from the current row so that typing on keeps it.
 */
export function sidebarTreeTypeAhead(rows: readonly SidebarTreeRow[], index: number, typed: string): number {
  const query = foldCase(typed)
  if (query === '' || rows.length === 0)
    return -1
  const repeated = query.length > 1 && [...query].every(letter => letter === query.charAt(0))
  const needle = repeated ? query.charAt(0) : query
  const start = query.length === 1 || repeated ? index + 1 : Math.max(index, 0)
  for (let offset = 0; offset < rows.length; offset++) {
    const at = (start + offset) % rows.length
    if (foldCase(rows[at].label).startsWith(needle))
      return at
  }
  return -1
}
