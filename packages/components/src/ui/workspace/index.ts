import type { DocumentTab } from './document-tabs/core'
import type { QuickPaletteGroup } from './quick-palette/core'
import type { SidebarTreeGroup } from './sidebar-tree/core'

export { default as DocumentTabs } from './document-tabs/DocumentTabs.stx'
export { default as QuickPalette } from './quick-palette/QuickPalette.stx'
export { default as WorkspaceShell } from './shell/WorkspaceShell.stx'
export { default as SidebarTree } from './sidebar-tree/SidebarTree.stx'
export * from './workspace'

export interface WorkspaceShellProps {
  /** Default true. */
  sidebarOpen?: boolean
  /** Pixels. Default: `defaultSidebarWidth`. */
  sidebarWidth?: number
  /** Pixels. What a double click on the separator goes back to. Default 240. */
  defaultSidebarWidth?: number
  /** Pixels. Default 200. */
  minSidebarWidth?: number
  /** Pixels. Default 400. */
  maxSidebarWidth?: number
  /** Pixels an arrow key moves the separator. Default 16. */
  step?: number
  /** The sidebar's accessible name. Default `Sidebar`. */
  sidebarLabel?: string
  /** The separator's accessible name. Default `Resize sidebar`. */
  resizeLabel?: string
  id?: string
  className?: string
}

export interface SidebarTreeProps {
  /** Bind it (`:groups`), or hand a long list to `setGroups()`. */
  groups?: SidebarTreeGroup[]
  /** The id of the current item. */
  selected?: string | null
  /** Show only what has this text in it. */
  filter?: string
  /** What to say when nothing matches the filter. Default: `Nothing matches "…"`, with the filter in it. */
  noMatchesText?: string
  /** Keep the browser's own menu away on a right click, for a host that shows one from `@context`. */
  contextMenu?: boolean
  /** The tree's accessible name. Default `Sidebar`. */
  label?: string
  id?: string
  className?: string
}

export interface DocumentTabsProps {
  /** Bind it (`:tabs`), or use `setTabs()`. */
  tabs?: DocumentTab[]
  /** The id of the active tab. */
  active?: string | null
  /** Tabs can be dragged, and moved from the keyboard. Default true. */
  reorderable?: boolean
  /** Keep the browser's own menu away on a right click, for a host that shows one from `@context`. */
  contextMenu?: boolean
  /** The id of the element that shows the active tab. */
  panelId?: string
  /** The strip's accessible name. Default `Open tabs`. */
  label?: string
  id?: string
  className?: string
}

export interface QuickPaletteProps {
  /** Groups the palette ranks itself. Results looked up elsewhere go to `setResults()`. */
  items?: QuickPaletteGroup[]
  /** Milliseconds typing has to pause before `@query`. Default 80. */
  debounce?: number
  /** Items shown of one of its own groups at most. Default 50. */
  limit?: number
  /** Close when an item is picked. Default true. */
  closeOnPick?: boolean
  /** Default `Search`. */
  placeholder?: string
  /** What to say when nothing was found. Default `Nothing found`. */
  emptyText?: string
  /** The accessible name of the dialog, its field and its list. Default `Quick open`. */
  label?: string
  id?: string
  className?: string
}
