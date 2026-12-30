/**
 * What a quick palette shows, and which results still count. No DOM.
 *
 * Results can come from two places. A list the palette holds itself is ranked
 * as the query is typed. Results a host looks up somewhere slower arrive when
 * they arrive, and those for a query that is no longer the one in the field
 * are dropped.
 */
import type { MatchRange } from '../text'
import { rankItems } from './rank'

export * from './rank'

export interface QuickPaletteItem {
  id: string
  label: string
  /** A few quiet words at the end of the row. */
  detail?: string
  /** A CSS class that draws an icon: `i-hugeicons-layout-table-01`. */
  icon?: string
  /** `Mod+T`, written the way this platform writes it. Shown, not bound. */
  shortcut?: string
  /** What to highlight in the label. */
  matches?: MatchRange[]
  /** Anything the host wants back in the pick. */
  value?: unknown
}

export interface QuickPaletteGroup {
  id?: string
  /** The heading over the items. Left out, they stand on their own. */
  label?: string
  items: QuickPaletteItem[]
}

export interface QuickPaletteResultOptions {
  /** The query these are the results of. Left out, they are taken for the current one's. */
  query?: string
}

/** One row on show: an item, and the group it is under. */
export interface QuickPaletteRow {
  item: QuickPaletteItem
  group: QuickPaletteGroup
  /** From the palette's own list, and so always for the current query. */
  local: boolean
}

const listOf = <T>(value: readonly T[] | null | undefined): T[] => (Array.isArray(value) ? value.filter(entry => entry && typeof entry === 'object') : [])
const groupsOf = (groups: readonly QuickPaletteGroup[] | null | undefined): QuickPaletteGroup[] => listOf(groups).map(group => ({ ...group, items: listOf(group.items) }))

export class QuickPaletteModel {
  query = ''
  busy = false
  /** The groups on show, the palette's own first. */
  groups: QuickPaletteGroup[] = []
  rows: QuickPaletteRow[] = []
  /** The row the keyboard is on, or -1. */
  active = -1

  private local: QuickPaletteGroup[] = []
  private remote: QuickPaletteGroup[] = []
  /** The query the host's results are for, or null when none have come since it was opened. */
  private remoteQuery: string | null = null
  /** The keyboard or pointer chose the active row, so results that arrive later must not take it away. */
  private chosen = false

  /** `limit` is how many items of one of its own groups are shown at most. */
  constructor(private readonly limit = 50) {}

  /** Start over, with nothing left of the last time. */
  reset(query = ''): void {
    this.remote = []
    this.remoteQuery = null
    this.busy = false
    this.active = -1
    this.chosen = false
    this.query = query
    this.layout()
  }

  setQuery(query: string): void {
    if (query === this.query)
      return
    this.query = query
    this.chosen = false
    this.active = -1
    // The host's results stay up until the next ones come. An empty list in
    // between would only be a flicker.
    this.layout()
  }

  /** The palette's own list, which it ranks itself. */
  setItems(groups: readonly QuickPaletteGroup[] | null | undefined): void {
    this.local = groupsOf(groups)
    this.layout()
  }

  /** Results from the host. False when they are for a query that is gone, and were dropped. */
  setResults(groups: readonly QuickPaletteGroup[] | null | undefined, options: QuickPaletteResultOptions = {}): boolean {
    if (options.query !== undefined && options.query !== this.query)
      return false
    this.remote = groupsOf(groups)
    this.remoteQuery = this.query
    this.layout()
    return true
  }

  /** Whether the host's results are for what is in the field now. */
  get resultsAreCurrent(): boolean {
    return this.remoteQuery === this.query
  }

  get activeRow(): QuickPaletteRow | null {
    return this.rows[this.active] ?? null
  }

  /**
   * Whether Enter means the active row. It does not when that row is left over
   * from an earlier query and nobody chose it: the letters typed since were
   * meant to change it, and their answer is still on its way.
   */
  get activeIsCurrent(): boolean {
    const row = this.activeRow
    return row !== null && (row.local || this.chosen || this.resultsAreCurrent)
  }

  setActive(index: number): void {
    if (index < 0 || index >= this.rows.length)
      return
    this.active = index
    this.chosen = true
  }

  /** Move with a key, around the ends. False for a key that does not move. */
  move(key: string, page = 8): boolean {
    const count = this.rows.length
    const at = this.active
    let next: number
    switch (key) {
      case 'ArrowDown': next = at < 0 ? 0 : (at + 1) % count; break
      case 'ArrowUp': next = at <= 0 ? count - 1 : at - 1; break
      case 'Home': next = 0; break
      case 'End': next = count - 1; break
      case 'PageDown': next = Math.min(count - 1, Math.max(0, at) + page); break
      case 'PageUp': next = Math.max(0, at - page); break
      default: return false
    }
    if (count > 0)
      this.setActive(next)
    return true
  }

  private layout(): void {
    const kept = this.chosen ? this.activeRow : null
    const own = this.local.map(group => ({
      ...group,
      items: rankItems(this.query, group.items, { limit: this.limit }).map(({ item, matches }) => (matches.length > 0 ? { ...item, matches } : item)),
    }))
    const shown = [...own.map(group => ({ group, local: true })), ...this.remote.map(group => ({ group, local: false }))].filter(({ group }) => group.items.length > 0)

    this.groups = shown.map(({ group }) => group)
    this.rows = shown.flatMap(({ group, local }) => group.items.map(item => ({ item, group, local })))
    // A chosen row is kept wherever it went. With none, or with it gone, it is the best one.
    this.active = kept ? this.rows.findIndex(row => row.item.id === kept.item.id && row.group.id === kept.group.id) : -1
    if (this.active < 0) {
      this.active = this.rows.length > 0 ? 0 : -1
      this.chosen = false
    }
  }
}
