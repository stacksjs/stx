export { default as AddressField } from './AddressField.stx'
export { default as CommandBar } from './CommandBar.stx'
export { default as ContentCard } from './ContentCard.stx'
export { default as FloatingPanel } from './FloatingPanel.stx'
export { default as SidebarDivider } from './SidebarDivider.stx'
export { default as SidebarRow } from './SidebarRow.stx'
export { default as SpaceSwitcher } from './SpaceSwitcher.stx'
export { default as TileGrid } from './TileGrid.stx'

/** What one sidebar row shows: `<SidebarRow :item="..." />`. */
export interface SidebarRowItem {
  label: string
  /** A picture for the leading box (a favicon); wins over `symbol` and `emoji`. */
  image?: string
  /** A system symbol name (`folder.fill`, `plus`). */
  symbol?: string
  emoji?: string
  /** The open row, drawn as a white card. */
  active?: boolean
  /** A heading row (a folder): the label in semibold. */
  strong?: boolean
  /** A quiet row (New Tab): the label at half strength. */
  muted?: boolean
  /** A hibernated or unloaded tab: dims the leading icon. */
  sleeping?: boolean
  /** Actively playing audio: shows a muteable speaker icon. */
  audible?: boolean
  /** Tab audio is muted: shows a slashed speaker icon. */
  audioMuted?: boolean
  /** Optional trailing count or short label (e.g., folder item count). */
  badge?: string
  /** Subtle indicator dot (e.g., a pinned tab that navigated away from its saved URL). */
  drifted?: boolean
  /** Hover tooltip; defaults to `label`. */
  tooltip?: string
  /** Nesting level; each one indents 16pt. */
  depth?: number
  /** Offers a close button (on hover with a pointer, always on touch). */
  closable?: boolean
  closeSymbol?: string
  /** Edits the label in place; the row emits `rename` with the new text. */
  editing?: boolean
  /** A ring for a drop about to land here. */
  highlighted?: boolean
  dragData?: string
  dragUrl?: string
  /** A folder takes drops inside it. */
  dropInside?: boolean
  testId?: string
}

/** Shared by every row: `<SidebarRow :theme="..." />`. */
export interface SidebarRowTheme {
  tint?: string
  activeBackground?: string
  activeBorderColor?: string
  hoverBackground?: string
  /** No hovering pointer: 44pt rows with their buttons always shown. */
  touch?: boolean
}

/**
 * Default plain app-frame palette matched to Rex's macOS light/dark UI:
 * luminous neutral canvas (`#fafafa` / `#141416`), floating pure-white card
 * (`#ffffff` / `#1c1c1e`) with crisp 1px hairline borders (`#0000000f` / `#ffffff14`),
 * and elevated capsule sidebar pills.
 */
export const plainFrameColors = {
  light: {
    canvas: '#fafafa',
    card: '#ffffff',
    border: '#0000000f',
    divider: '#0000000f',
    ink: '#18181b',
    inkMuted: '#8e8e93',
    activeRow: '#ffffff',
    activeRowBorder: '#0000000f',
    hoverRow: '#0000000a',
    controlFill: '#0000000a',
  },
  dark: {
    canvas: '#141416',
    card: '#1c1c1e',
    border: '#ffffff14',
    divider: '#ffffff14',
    ink: '#f4f4f5',
    inkMuted: '#8e8e93',
    activeRow: '#232326',
    activeRowBorder: '#ffffff14',
    hoverRow: '#ffffff0f',
    controlFill: '#ffffff10',
  },
} as const

/** One tile of a `<TileGrid :items="..." />`. */
export interface TileGridItem {
  id: string
  label?: string
  image?: string
  symbol?: string
  emoji?: string
  active?: boolean
  audible?: boolean
  audioMuted?: boolean
  tooltip?: string
  dragData?: string
  dragUrl?: string
  testId?: string
}

/** One icon of a `<SpaceSwitcher :items="..." />`. */
export interface SpaceSwitcherItem {
  id: string
  label?: string
  symbol?: string
  emoji?: string
  testId?: string
}

/** One result of a `<CommandBar :results="..." />`. */
export interface CommandBarResult {
  key: string
  title: string
  /** Secondary line beneath or beside the title (e.g., domain or path). */
  subtitle?: string
  /** Right-aligned, quieter: "Switch to Tab", a kind. */
  detail?: string
  /** Optional keyboard shortcut keycap hint (e.g., "⌘E", "⌘⇧K"). */
  shortcut?: string
  image?: string
  symbol?: string
}

/** Where a `<FloatingPanel>` sits, in points from the window's edges. */
export interface FloatingPanelPlace {
  left?: number
  right?: number
  top?: number
  bottom?: number
}
