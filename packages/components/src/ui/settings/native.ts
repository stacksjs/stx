/**
 * A Settings window on a native host.
 *
 * `./view` is the window in a DOM. A native host (Craft's AppKit host) has no
 * DOM: its screen is a tree of views behind stx's host adapter
 * (`window.stx._host`), which answers the same few questions a DOM does: what
 * is under a node, what attributes it carries, show it, hide it, hear a press
 * on it. This is the window written against that adapter.
 *
 * The pieces meet the way they do on the web. A sidebar item is a node
 * carrying `data-settings-item`, a pane `data-settings-pane`, a row
 * `data-settings-row`. A single-pass tree snapshot collects panes, sidebar
 * items, rows, groups, and accounts once per structural change (coalescing
 * bursts such as `:for` loops in a microtask) so large Settings screens stay
 * responsive on mount and pane switches.
 *
 * Deferred native panes (`<SettingsPane defer>`) stay unmounted until opened
 * or prewarmed via `preloadPane()` / `preloadPanes()`, avoiding upfront view
 * creation for hidden heavy panes like multi-palette theme pickers.
 */
import type { SettingsHistory, SettingsItemInfo, SettingsPaneInfo, SettingsRowInfo, SettingsSearchHit } from './core'
import type { SettingsNavigateDetail, SettingsPaneDetail, SettingsSearchDetail } from './view'
import { emptySettingsHistory, findSettingsPane, resolveSettingsPane, searchSettings, SETTINGS_HIGHLIGHT_MS, settingsCanGoBack, settingsCanGoForward, settingsHistoryBack, settingsHistoryCurrent, settingsHistoryForward, settingsHistoryVisit, settingsParentPane, settingsSidebarPane, settingsStorageName } from './core'

/** The part of stx's host adapter (`window.stx._host`) the window uses. */
export interface SettingsTreeHost<N = unknown> {
  parent: (node: N) => N | null
  descendants: (node: N) => N[]
  getAttribute: (node: N, name: string) => string | null
  setAttribute: (node: N, name: string, value: unknown) => void
  removeAttribute: (node: N, name: string) => void
  setStyle: (node: N, value: unknown) => void
  listen: (node: N, event: string, handler: (payload?: unknown) => void) => (() => void)
  observeChildren: (node: N, callback: () => void) => (() => void)
}

/** Where the open pane is remembered. On a native host, the app's storage. */
export interface SettingsTreeStorage {
  get: (name: string) => string | null
  set: (name: string, value: string) => void
}

export interface SettingsTreeOptions {
  /** Explicit pane override (e.g. `:pane`). Wins ahead of `initialPane` and `storageKey` (#2382). */
  pane?: string
  /** An explicit first pane, ahead of storage when valid. Later navigation is unaffected. */
  initialPane?: string
  /** Two-way `v-model:pane` fallback value (yields to `initialPane` and `storageKey`). */
  modelPane?: string
  /** Remembers the open pane under `stx:settings:<key>`. */
  storageKey?: string
  storage?: SettingsTreeStorage
  /** The fill a found row wears for a moment, or nothing to leave it undrawn. */
  wash?: () => string
  /** Optional theme override for the active sidebar item pill (defaults to Rex frosted glass). */
  selectedItemStyle?: () => { row?: Record<string, unknown>, label?: Record<string, unknown>, badge?: Record<string, unknown> } | null
  /** Optional explicit reset style for unselected sidebar items (native hosts ignore empty `{}`). */
  unselectedItemStyle?: () => { row?: Record<string, unknown>, label?: Record<string, unknown>, badge?: Record<string, unknown> } | null
}

export interface SettingsPreloadPanesOptions {
  /** Optional initial delay before starting background warmup (ms). Default `0`. */
  delayMs?: number
  /** Delay between warming consecutive deferred panes so frames stay smooth (ms). Default `32`. */
  staggerMs?: number
}

/** What the shell draws from signals. */
export interface SettingsTreeState {
  pane: string
  title: string
  canGoBack: boolean
  canGoForward: boolean
  query: string
  searching: boolean
  /** The settings a search found, best first. */
  results: Array<{ position: number, label: string, pane: string }>
  /** A search that found nothing at all. */
  empty: boolean
}

export interface SettingsTreeCallbacks {
  onPane?: (detail: SettingsPaneDetail) => void
  onSearch?: (detail: SettingsSearchDetail) => void
  onNavigate?: (detail: SettingsNavigateDetail) => void
  onState?: (state: SettingsTreeState) => void
}

interface TreeItemDescendants<N> {
  all: N[]
  labels: N[]
  badges: N[]
}

interface TreeSnapshot<N> {
  paneNodes: N[]
  panes: SettingsPaneInfo[]
  paneById: Map<string, N>
  itemNodes: N[]
  items: SettingsItemInfo[]
  rowNodes: N[]
  rowPane: Map<N, string>
  groupNodes: N[]
  groupItems: Map<N, N[]>
  groupGaps: Map<N, N[]>
  accountNodes: N[]
  itemDescendants: Map<N, TreeItemDescendants<N>>
}

interface SearchHitTarget<N> {
  hit: SettingsSearchHit
  row: N | null
  deferredRow?: { pane: string, id: string, position: number }
}

const ROOT = 'data-stx-settings'
const ITEM = 'data-settings-item'
const PANE = 'data-settings-pane'
const ROW = 'data-settings-row'

export class SettingsWindowTree<N = unknown> {
  private history: SettingsHistory = emptySettingsHistory()
  private current = ''
  private query = ''
  private hits: Array<SearchHitTarget<N>> = []
  private queuedReveal: { pane: string, id: string, position: number } | null = null
  private highlighted: N | null = null
  private highlightTimer: ReturnType<typeof setTimeout> | null = null
  private readonly pressed = new Map<N, () => void>()
  private readonly visible = new Map<N, boolean>()
  private readonly itemSelected = new Map<N, boolean>()
  private readonly styledItems = new Set<N>()
  private readonly mountedPanes = new Set<string>()
  private readonly parsedRowMetadata = new Map<string, Array<[string, string, string]>>()
  private readonly preloadTimers = new Set<ReturnType<typeof setTimeout>>()
  private readonly disposers: Array<() => void> = []
  private snapshotCache: TreeSnapshot<N> | null = null
  private syncDirty = false
  private syncScheduled = false
  private groupsDirty = true
  private wasSearching = false
  private shownItems = 0
  private destroyed = false

  constructor(
    private readonly tree: SettingsTreeHost<N>,
    private readonly root: N,
    private readonly options: SettingsTreeOptions = {},
    private readonly callbacks: SettingsTreeCallbacks = {},
  ) {
    this.hear()
    // A row or an item a `:for` or an `:if` adds later is heard too.
    // Coalesce bursts within a microtask so multi-row inserts scan the tree once.
    this.disposers.push(tree.observeChildren(root, () => {
      if (this.destroyed)
        return
      this.scheduleSync()
    }))

    const snap = this.snapshot()
    const shown = snap.paneNodes.find(pane => this.tree.getAttribute(pane, 'data-active') != null)
    this.history = settingsHistoryVisit(
      this.history,
      resolveSettingsPane(
        snap.panes,
        options.pane,
        options.initialPane,
        this.stored(),
        options.modelPane,
        shown ? this.attribute(shown, PANE) : '',
      ),
    )
    this.show(true)
    // Place gaps between sidebar groups on first mount.
    this.applySearch(false)
  }

  /** The id of the open pane. */
  getPane(): string {
    return this.current
  }

  /** Open a pane, as a press on its sidebar item would. False when there is no such pane. */
  showPane(id: string): boolean {
    this.flushIfDirty()
    if (!findSettingsPane(this.snapshot().panes, id))
      return false
    this.open(id)
    return true
  }

  /**
   * Mount a deferred native pane ahead of opening so switching to it later is
   * immediate. Returns `true` when the pane was newly mounted.
   */
  preloadPane(id: string): Promise<boolean> {
    if (this.destroyed || !id)
      return Promise.resolve(false)
    this.flushIfDirty()
    const node = this.snapshot().paneById.get(id)
    if (!node)
      return Promise.resolve(false)
    return Promise.resolve(this.ensurePaneMounted(node, id))
  }

  /**
   * Progressively mount all remaining deferred native panes one per staggered
   * tick so background warmup never stalls active interaction.
   */
  preloadPanes(options: SettingsPreloadPanesOptions = {}): Promise<number> {
    if (this.destroyed)
      return Promise.resolve(0)
    this.flushIfDirty()
    const delayMs = Math.max(0, options.delayMs ?? 0)
    const staggerMs = Math.max(0, options.staggerMs ?? 32)
    const targets = this.snapshot().panes
      .map(pane => pane.id)
      .filter((id) => {
        if (id === this.current || this.mountedPanes.has(id))
          return false
        const node = this.snapshot().paneById.get(id)
        return Boolean(node && this.attribute(node, 'data-settings-deferred') === 'true')
      })

    if (targets.length === 0)
      return Promise.resolve(0)

    const wait = (ms: number) => new Promise<void>((resolve) => {
      if (ms <= 0) {
        resolve()
        return
      }
      const timer = setTimeout(() => {
        this.preloadTimers.delete(timer)
        resolve()
      }, ms)
      this.preloadTimers.add(timer)
    })

    return (async () => {
      if (delayMs > 0)
        await wait(delayMs)
      let warmed = 0
      for (const id of targets) {
        if (this.destroyed)
          break
        const node = this.snapshot().paneById.get(id)
        if (node && this.ensurePaneMounted(node, id))
          warmed++
        if (staggerMs > 0)
          await wait(staggerMs)
      }
      return warmed
    })()
  }

  /**
   * Open the pane holding the row whose `data-setting` is `id` and highlight
   * the row. False when no row has that id.
   */
  revealSetting(id: string): boolean {
    if (!id)
      return false
    this.flushIfDirty()
    const snap = this.snapshot()
    const row = snap.rowNodes.find(node => this.attribute(node, 'data-setting') === id)
    if (row) {
      const pane = snap.rowPane.get(row) || ''
      if (!pane)
        return false
      this.open(pane)
      this.reveal(row)
      return true
    }
    for (const paneNode of snap.paneNodes) {
      const paneId = this.attribute(paneNode, PANE)
      if (!paneId || !this.isPaneDeferred(paneNode, paneId))
        continue
      const meta = this.deferredRowsFor(paneNode)
      const position = meta.findIndex(([setting]) => setting === id)
      if (position !== -1) {
        this.queuedReveal = { pane: paneId, id, position }
        this.open(paneId)
        return true
      }
    }
    return false
  }

  back(): void {
    this.flushIfDirty()
    this.travel(settingsHistoryBack(this.history, this.snapshot().panes))
  }

  forward(): void {
    this.flushIfDirty()
    this.travel(settingsHistoryForward(this.history))
  }

  /** Search for `query`, as typing it into the field would. */
  search(query: string): void {
    this.flushIfDirty()
    this.query = String(query ?? '')
    this.applySearch(true)
  }

  /** Open the setting a search found, by its place in `state.results`. */
  chooseResult(position: number): void {
    this.flushIfDirty()
    const found = this.hits[position]
    if (!found)
      return
    if (found.row) {
      if (this.tree.parent(found.row) === null)
        return
      this.open(found.hit.pane)
      this.reveal(found.row)
      return
    }
    if (found.deferredRow) {
      this.queuedReveal = found.deferredRow
      this.open(found.hit.pane)
    }
  }

  destroy(): void {
    this.destroyed = true
    this.syncDirty = false
    for (const timer of this.preloadTimers) clearTimeout(timer)
    this.preloadTimers.clear()
    for (const dispose of this.disposers) dispose()
    this.disposers.length = 0
    for (const stop of this.pressed.values()) stop()
    this.pressed.clear()
    this.visible.clear()
    this.itemSelected.clear()
    this.styledItems.clear()
    this.mountedPanes.clear()
    this.parsedRowMetadata.clear()
    this.snapshotCache = null
    this.queuedReveal = null
    this.clearHighlight()
  }

  // -------------------------------------------------------------------------
  // Reading the tree (single-pass cached snapshot)
  // -------------------------------------------------------------------------

  private scheduleSync(): void {
    this.snapshotCache = null
    this.groupsDirty = true
    this.syncDirty = true
    if (this.syncScheduled || this.destroyed)
      return
    this.syncScheduled = true
    Promise.resolve().then(() => {
      this.syncScheduled = false
      if (this.destroyed || !this.syncDirty)
        return
      this.flushSync()
    })
  }

  private flushIfDirty(): void {
    if (this.syncDirty && !this.destroyed)
      this.flushSync()
  }

  private flushSync(): void {
    this.syncDirty = false
    this.hear()
    this.show(false)
    this.applySearch(false)
    this.tryQueuedReveal()
  }

  private attribute(node: N, name: string): string {
    return this.tree.getAttribute(node, name) ?? ''
  }

  private has(node: N, name: string): boolean {
    return this.tree.getAttribute(node, name) != null
  }

  private isPaneDeferred(pane: N, id: string): boolean {
    return this.attribute(pane, 'data-settings-deferred') === 'true'
      && !this.mountedPanes.has(id)
      && this.attribute(pane, 'data-settings-mounted') !== 'true'
  }

  private ensurePaneMounted(pane: N, id: string): boolean {
    if (!this.isPaneDeferred(pane, id))
      return false
    this.mountedPanes.add(id)
    this.tree.setAttribute(pane, 'data-settings-mounted', 'true')
    return true
  }

  private deferredRowsFor(pane: N): Array<[string, string, string]> {
    const raw = this.attribute(pane, 'data-settings-rows')
    if (!raw)
      return []
    const cached = this.parsedRowMetadata.get(raw)
    if (cached)
      return cached
    try {
      const parsed = JSON.parse(raw)
      const list = Array.isArray(parsed) ? parsed as Array<[string, string, string]> : []
      this.parsedRowMetadata.set(raw, list)
      return list
    }
    catch {
      return []
    }
  }

  private tryQueuedReveal(): void {
    const pending = this.queuedReveal
    if (!pending || pending.pane !== this.current)
      return
    const snap = this.snapshot()
    const paneRows = snap.rowNodes.filter(row => snap.rowPane.get(row) === pending.pane)
    if (paneRows.length === 0)
      return
    const row = pending.id
      ? paneRows.find(node => this.attribute(node, 'data-setting') === pending.id)
      : paneRows[pending.position]
    if (row) {
      this.queuedReveal = null
      this.reveal(row)
    }
  }

  /**
   * Show or hide a node by the `hidden` class, as `classList.toggle` would.
   * What the server left hidden (every pane but the open one, so a window
   * never draws them all for a frame) is hidden by that class, and a class
   * is not something the host's own show and hide can lift. The adapter
   * answers `class` with what the template wrote, not what was set since, so
   * what each node was last told is kept here.
   */
  private toggle(node: N, shown: boolean): void {
    const authored = this.attribute(node, 'class').split(/\s+/).filter(Boolean)
    const was = this.visible.has(node) ? this.visible.get(node)! : !authored.includes('hidden')
    this.visible.set(node, shown)
    if (was === shown)
      return
    const classes = authored.filter(name => name !== 'hidden')
    this.tree.setAttribute(node, 'class', (shown ? classes : [...classes, 'hidden']).join(' '))
  }

  /** Build or return the single-pass classification of all nodes owned by this shell. */
  private snapshot(): TreeSnapshot<N> {
    if (this.snapshotCache)
      return this.snapshotCache

    const allNodes = this.tree.descendants(this.root)
    const ownerCache = new Map<N, boolean>()
    const paneOwnerCache = new Map<N, string>()
    const groupOwnerCache = new Map<N, N | null>()
    const itemOwnerCache = new Map<N, N | null>()

    const ownedByRoot = (node: N): boolean => {
      const known = ownerCache.get(node)
      if (known !== undefined)
        return known
      const parent = this.tree.parent(node)
      if (!parent) {
        ownerCache.set(node, false)
        return false
      }
      if (parent === this.root) {
        ownerCache.set(node, true)
        return true
      }
      if (this.has(parent, ROOT)) {
        ownerCache.set(node, false)
        return false
      }
      const owned = ownedByRoot(parent)
      ownerCache.set(node, owned)
      return owned
    }

    const paneOf = (node: N): string => {
      const known = paneOwnerCache.get(node)
      if (known !== undefined)
        return known
      let value = ''
      if (this.has(node, PANE)) {
        value = this.attribute(node, PANE)
      }
      else {
        const parent = this.tree.parent(node)
        if (parent && parent !== this.root && !this.has(parent, ROOT))
          value = paneOf(parent)
      }
      paneOwnerCache.set(node, value)
      return value
    }

    const groupOf = (node: N): N | null => {
      const known = groupOwnerCache.get(node)
      if (known !== undefined)
        return known
      const parent = this.tree.parent(node)
      let value: N | null = null
      if (parent && parent !== this.root && !this.has(parent, ROOT))
        value = this.has(parent, 'data-settings-group') ? parent : groupOf(parent)
      groupOwnerCache.set(node, value)
      return value
    }

    const itemOf = (node: N): N | null => {
      const known = itemOwnerCache.get(node)
      if (known !== undefined)
        return known
      const parent = this.tree.parent(node)
      let value: N | null = null
      if (parent && parent !== this.root && !this.has(parent, ROOT))
        value = this.has(parent, ITEM) ? parent : itemOf(parent)
      itemOwnerCache.set(node, value)
      return value
    }

    const paneNodes: N[] = []
    const panes: SettingsPaneInfo[] = []
    const paneById = new Map<string, N>()
    const itemNodes: N[] = []
    const items: SettingsItemInfo[] = []
    const rowNodes: N[] = []
    const rowPane = new Map<N, string>()
    const groupNodes: N[] = []
    const groupItems = new Map<N, N[]>()
    const groupGaps = new Map<N, N[]>()
    const accountNodes: N[] = []
    const itemDescendants = new Map<N, TreeItemDescendants<N>>()

    const ensureItemDesc = (item: N): TreeItemDescendants<N> => {
      let bucket = itemDescendants.get(item)
      if (!bucket) {
        bucket = { all: [], labels: [], badges: [] }
        itemDescendants.set(item, bucket)
      }
      return bucket
    }

    for (const node of allNodes) {
      if (!ownedByRoot(node))
        continue

      if (this.has(node, PANE)) {
        const id = this.attribute(node, PANE)
        paneNodes.push(node)
        if (id) {
          paneById.set(id, node)
          panes.push({
            id,
            title: this.attribute(node, 'data-title') || id,
            keywords: this.attribute(node, 'data-keywords'),
            parent: this.attribute(node, 'data-parent'),
          })
        }
      }
      if (this.has(node, ITEM)) {
        itemNodes.push(node)
        ensureItemDesc(node)
        items.push({
          id: this.attribute(node, ITEM),
          label: this.attribute(node, 'data-label').trim(),
          keywords: this.attribute(node, 'data-keywords'),
        })
        const group = groupOf(node)
        if (group) {
          let list = groupItems.get(group)
          if (!list)
            groupItems.set(group, list = [])
          list.push(node)
        }
      }
      if (this.has(node, ROW)) {
        const ownerPane = paneOf(node)
        if (ownerPane) {
          rowNodes.push(node)
          rowPane.set(node, ownerPane)
        }
      }
      if (this.has(node, 'data-settings-group')) {
        groupNodes.push(node)
      }
      if (this.has(node, 'data-settings-group-gap')) {
        const group = groupOf(node)
        if (group) {
          let gaps = groupGaps.get(group)
          if (!gaps)
            groupGaps.set(group, gaps = [])
          gaps.push(node)
        }
      }
      if (this.has(node, 'data-settings-account')) {
        accountNodes.push(node)
      }

      const enclosingItem = itemOf(node)
      if (enclosingItem) {
        const bucket = ensureItemDesc(enclosingItem)
        bucket.all.push(node)
        if (this.has(node, 'data-settings-item-label'))
          bucket.labels.push(node)
        if (this.has(node, 'data-settings-item-badge'))
          bucket.badges.push(node)
      }
    }

    this.snapshotCache = {
      paneNodes,
      panes,
      paneById,
      itemNodes,
      items,
      rowNodes,
      rowPane,
      groupNodes,
      groupItems,
      groupGaps,
      accountNodes,
      itemDescendants,
    }
    return this.snapshotCache
  }

  private stored(): string {
    if (!this.options.storageKey || !this.options.storage)
      return ''
    try {
      return this.options.storage.get(settingsStorageName(this.options.storageKey)) || ''
    }
    catch {
      // Storage can be missing, and a window that forgets still opens.
      return ''
    }
  }

  private store(): void {
    if (!this.options.storageKey || !this.options.storage || !this.current)
      return
    try {
      this.options.storage.set(settingsStorageName(this.options.storageKey), this.current)
    }
    catch {}
  }

  // -------------------------------------------------------------------------
  // Presses
  // -------------------------------------------------------------------------

  /** Hear a press on every sidebar item and navigation row, once each. */
  private hear(): void {
    const snap = this.snapshot()
    const live = new Set<N>()
    for (const item of snap.itemNodes) {
      live.add(item)
      if (!this.pressed.has(item))
        this.pressed.set(item, this.tree.listen(item, 'click', () => this.open(this.attribute(item, ITEM))))
    }
    for (const row of snap.rowNodes) {
      if (!this.has(row, 'data-navigate'))
        continue
      live.add(row)
      if (!this.pressed.has(row))
        this.pressed.set(row, this.tree.listen(row, 'click', () => this.navigate(row)))
    }
    for (const [node, stop] of this.pressed) {
      if (live.has(node))
        continue
      stop()
      this.pressed.delete(node)
      this.itemSelected.delete(node)
      this.styledItems.delete(node)
    }
  }

  private navigate(row: N): void {
    if (this.attribute(row, 'aria-disabled') === 'true')
      return
    const id = this.attribute(row, 'data-navigate')
    if (!findSettingsPane(this.snapshot().panes, id))
      return
    const from = this.current
    this.open(id)
    this.callbacks.onNavigate?.({ id, from, setting: this.attribute(row, 'data-setting') })
  }

  // -------------------------------------------------------------------------
  // Panes and history
  // -------------------------------------------------------------------------

  private open(id: string): void {
    if (!id)
      return
    this.history = settingsHistoryVisit(this.history, id)
    this.show(true)
  }

  private travel(next: SettingsHistory): void {
    if (next === this.history)
      return
    this.history = next
    this.show(true)
  }

  /** Re-apply active sidebar item theme styles after a live theme change. */
  refreshTheme(): void {
    this.flushIfDirty()
    const snap = this.snapshot()
    const selected = settingsSidebarPane(snap.panes, this.current)
    this.applySelectedItemStyles(snap, selected, true)
  }

  private applySelectedItemStyles(snap: TreeSnapshot<N>, selected: string, force: boolean): void {
    const activeStyle = this.options.selectedItemStyle?.() ?? null
    const inactiveStyle = this.options.unselectedItemStyle?.() ?? null
    if (!activeStyle && !inactiveStyle && this.styledItems.size === 0)
      return
    const clearRow = inactiveStyle?.row ?? {
      backgroundColor: 'transparent',
      borderColor: 'transparent',
      borderWidth: 0,
      boxShadow: [],
    }
    for (const item of snap.itemNodes) {
      const on = this.attribute(item, ITEM) === selected
      const desc = snap.itemDescendants.get(item)
      const labelNodes = desc?.labels ?? []
      const badgeNodes = desc?.badges ?? []
      if (on && activeStyle) {
        if (!force && this.styledItems.has(item))
          continue
        if (activeStyle.row)
          this.tree.setStyle(item, activeStyle.row)
        if (activeStyle.label) {
          for (const node of labelNodes)
            this.tree.setStyle(node, activeStyle.label)
        }
        if (activeStyle.badge) {
          for (const node of badgeNodes)
            this.tree.setStyle(node, activeStyle.badge)
        }
        this.styledItems.add(item)
      }
      else if (this.styledItems.has(item) || (force && activeStyle && inactiveStyle)) {
        // Craft merges style patches instead of clearing omitted keys, so reset every
        // property explicitly rather than passing `{}`.
        this.tree.setStyle(item, clearRow)
        if (inactiveStyle?.label) {
          for (const node of labelNodes)
            this.tree.setStyle(node, inactiveStyle.label)
        }
        if (inactiveStyle?.badge) {
          for (const node of badgeNodes)
            this.tree.setStyle(node, inactiveStyle.badge)
        }
        this.styledItems.delete(item)
      }
    }
  }

  /** Draw the pane the history points at. */
  private show(report: boolean): void {
    const snap = this.snapshot()
    const id = settingsHistoryCurrent(this.history)
    const info = findSettingsPane(snap.panes, id)
    if (!info)
      return

    const targetNode = snap.paneById.get(id)
    if (targetNode)
      this.ensurePaneMounted(targetNode, id)

    for (const pane of snap.paneNodes) {
      this.toggle(pane, this.attribute(pane, PANE) === id)
    }

    // A sub-pane keeps the item of the pane it was reached from selected.
    const selected = settingsSidebarPane(snap.panes, id)
    for (const item of snap.itemNodes) {
      const on = this.attribute(item, ITEM) === selected
      const desc = snap.itemDescendants.get(item)
      const prev = this.itemSelected.get(item)
      if (prev !== on) {
        this.itemSelected.set(item, on)
        // The item's label, tile and badge read the same state for their colours.
        this.tree.setAttribute(item, 'aria-selected', on ? 'true' : 'false')
        if (desc) {
          for (const node of desc.all)
            this.tree.setAttribute(node, 'aria-selected', on ? 'true' : 'false')
        }
      }
    }
    this.applySelectedItemStyles(snap, selected, false)

    const changed = this.current !== id
    this.current = id
    if (changed) {
      if (this.queuedReveal && this.queuedReveal.pane !== id)
        this.queuedReveal = null
      this.report(snap)
      this.store()
      if (report)
        this.callbacks.onPane?.({ id, title: info.title, parent: settingsParentPane(snap.panes, id) })
    }
    else if (report) {
      this.report(snap)
    }
  }

  private report(snap: TreeSnapshot<N> = this.snapshot()): void {
    const info = findSettingsPane(snap.panes, this.current)
    const searching = this.query.trim() !== ''
    this.callbacks.onState?.({
      pane: this.current,
      title: info?.title ?? '',
      canGoBack: settingsCanGoBack(this.history, snap.panes),
      canGoForward: settingsCanGoForward(this.history),
      query: this.query,
      searching,
      results: this.hits.map(({ hit }, position) => ({ position, label: hit.label, pane: hit.paneTitle })),
      empty: searching && this.shownItems === 0 && this.hits.length === 0,
    })
  }

  // -------------------------------------------------------------------------
  // Search
  // -------------------------------------------------------------------------

  private applySearch(report: boolean): void {
    const trimmed = this.query.trim()
    if (trimmed === '' && !this.wasSearching && !this.groupsDirty && !report)
      return

    const snap = this.snapshot()
    if (trimmed === '') {
      const shown = new Set<N>()
      for (const item of snap.itemNodes) {
        shown.add(item)
        this.toggle(item, true)
      }
      this.shownItems = shown.size
      let first = true
      for (const group of snap.groupNodes) {
        const itemsInGroup = snap.groupItems.get(group) ?? []
        const on = itemsInGroup.some(item => shown.has(item))
        this.toggle(group, on)
        for (const gap of snap.groupGaps.get(group) ?? [])
          this.toggle(gap, on && !first)
        if (on)
          first = false
      }
      for (const account of snap.accountNodes)
        this.toggle(account, true)

      const cleared = this.wasSearching
      this.wasSearching = false
      this.groupsDirty = false
      this.hits = []
      if (report || cleared)
        this.report(snap)
      if (report)
        this.callbacks.onSearch?.({ query: '', panes: [], settings: [] })
      return
    }

    const index: SettingsRowInfo[] = []
    const targets: Array<{ row: N | null, deferredRow?: { pane: string, id: string, position: number } }> = []
    for (const row of snap.rowNodes) {
      index.push({
        id: this.attribute(row, 'data-setting'),
        label: this.attribute(row, 'data-label').trim(),
        keywords: this.attribute(row, 'data-keywords'),
        pane: snap.rowPane.get(row) || '',
      })
      targets.push({ row })
    }
    for (const paneNode of snap.paneNodes) {
      const paneId = this.attribute(paneNode, PANE)
      if (!paneId || !this.isPaneDeferred(paneNode, paneId))
        continue
      const deferredRows = this.deferredRowsFor(paneNode)
      deferredRows.forEach(([setting, label, keywords], position) => {
        index.push({ id: setting, label: label.trim(), keywords, pane: paneId })
        targets.push({ row: null, deferredRow: { pane: paneId, id: setting, position } })
      })
    }

    const found = searchSettings(this.query, { panes: snap.panes, items: snap.items, rows: index })
    const searching = found.query !== ''
    this.wasSearching = searching
    this.groupsDirty = false

    const matchedPanes = new Set(found.panes)
    const shown = new Set<N>()
    for (const item of snap.itemNodes) {
      const on = !searching || matchedPanes.has(this.attribute(item, ITEM))
      if (on)
        shown.add(item)
      this.toggle(item, on)
    }
    this.shownItems = searching ? found.panes.length : shown.size

    let first = true
    for (const group of snap.groupNodes) {
      const itemsInGroup = snap.groupItems.get(group) ?? []
      const on = itemsInGroup.some(item => shown.has(item))
      this.toggle(group, on)
      for (const gap of snap.groupGaps.get(group) ?? [])
        this.toggle(gap, on && !first)
      if (on)
        first = false
    }
    for (const account of snap.accountNodes)
      this.toggle(account, !searching)

    this.hits = found.settings.map((hit) => {
      const entry = targets[hit.row]!
      return { hit, row: entry.row, deferredRow: entry.deferredRow }
    })
    this.report(snap)

    if (report) {
      this.callbacks.onSearch?.({
        query: trimmed,
        panes: found.panes,
        settings: found.settings.map(hit => ({ id: hit.id, label: hit.label, pane: hit.pane })),
      })
    }
  }

  // -------------------------------------------------------------------------
  // Finding a row
  // -------------------------------------------------------------------------

  private reveal(row: N): void {
    this.clearHighlight()
    this.tree.setAttribute(row, 'data-highlight', '')
    const wash = this.options.wash?.()
    if (wash)
      this.tree.setStyle(row, { backgroundColor: wash })
    this.highlighted = row
    this.highlightTimer = setTimeout(() => this.clearHighlight(), SETTINGS_HIGHLIGHT_MS)
  }

  private clearHighlight(): void {
    if (this.highlightTimer)
      clearTimeout(this.highlightTimer)
    this.highlightTimer = null
    if (this.highlighted) {
      this.tree.removeAttribute(this.highlighted, 'data-highlight')
      this.tree.setStyle(this.highlighted, { backgroundColor: 'transparent' })
    }
    this.highlighted = null
  }
}
