/**
 * The window around a desktop app's pages: a toolbar of links that docks to any
 * edge or hides, the pane beside it, and the interface choices a person makes
 * about both. Apps keep the choices in a signal and hand them to these helpers,
 * so every app's window behaves the same and only the brand differs.
 */
import type { STXBoxShadow } from './compiler/ir'
import type { DesktopSidebarIconMode, DesktopSidebarPosition, DesktopSurfaceTheme } from './desktop'
import type { DesktopScheme } from './palettes'

/** Where the toolbar (the links to an app's pages) sits around the page. */
export type DesktopToolbarLayout = 'above' | 'left' | 'right' | 'below'
export type DesktopToolbarBehavior = 'always' | 'hover' | 'hidden'
export type DesktopInterfaceStyle = 'classic' | 'glass'
export type DesktopPaneMaterial = 'regular' | 'glass'
export type DesktopTabIconColor = 'always' | 'active' | 'never'

export interface DesktopInterfacePrefs {
  style: DesktopInterfaceStyle
  paneMaterial: DesktopPaneMaterial
  layout: DesktopToolbarLayout
  behavior: DesktopToolbarBehavior
  showIcons: boolean
  iconColor: DesktopTabIconColor
  fillTabs: boolean
}

export const DESKTOP_TOOLBAR_LAYOUT_OPTIONS: ReadonlyArray<{ value: DesktopToolbarLayout, label: string, symbol: string }> = [
  { value: 'above', label: 'Above', symbol: 'menubar.rectangle' },
  { value: 'left', label: 'Left', symbol: 'sidebar.left' },
  { value: 'right', label: 'Right', symbol: 'sidebar.right' },
  { value: 'below', label: 'Below', symbol: 'dock.rectangle' },
]
export const DESKTOP_TOOLBAR_BEHAVIOR_OPTIONS: ReadonlyArray<{ value: DesktopToolbarBehavior, label: string }> = [
  { value: 'always', label: 'Always show' },
  { value: 'hover', label: 'Show on hover' },
  { value: 'hidden', label: 'Hidden' },
]
export const DESKTOP_INTERFACE_STYLE_OPTIONS: ReadonlyArray<{ value: DesktopInterfaceStyle, label: string }> = [
  { value: 'classic', label: 'Classic' },
  { value: 'glass', label: 'Glass' },
]
export const DESKTOP_PANE_MATERIAL_OPTIONS: ReadonlyArray<{ value: DesktopPaneMaterial, label: string }> = [
  { value: 'regular', label: 'Regular' },
  { value: 'glass', label: 'Glass' },
]
export const DESKTOP_TAB_ICON_COLOR_OPTIONS: ReadonlyArray<{ value: DesktopTabIconColor, label: string }> = [
  { value: 'always', label: 'Always' },
  { value: 'active', label: 'For active tab' },
  { value: 'never', label: 'Never' },
]

function oneOf<T extends string>(options: ReadonlyArray<{ value: T }>, value: unknown, fallback: T): T {
  return options.find(option => option.value === value)?.value ?? fallback
}

/** Reads whatever was stored, field by field: a bad or missing field falls back on its own. */
export function parseDesktopInterface(raw: unknown, fallbackLayout: DesktopToolbarLayout = 'left'): DesktopInterfacePrefs {
  const value = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  return {
    style: oneOf(DESKTOP_INTERFACE_STYLE_OPTIONS, value.style, 'glass'),
    paneMaterial: oneOf(DESKTOP_PANE_MATERIAL_OPTIONS, value.paneMaterial, 'glass'),
    layout: oneOf(DESKTOP_TOOLBAR_LAYOUT_OPTIONS, value.layout, fallbackLayout),
    behavior: oneOf(DESKTOP_TOOLBAR_BEHAVIOR_OPTIONS, value.behavior, 'always'),
    showIcons: value.showIcons !== false,
    iconColor: oneOf(DESKTOP_TAB_ICON_COLOR_OPTIONS, value.iconColor, 'always'),
    fillTabs: value.fillTabs === true,
  }
}

export interface DesktopInterfaceOptions {
  /** Storage key prefix, e.g. `'bughq'` -> `'bughq.native.interface.v1'`. */
  storagePrefix: string
  readStorage: (key: string) => string | null
  writeStorage: (key: string, value: string) => void
  /** Tells the app's other windows, so the main window follows Settings at once. */
  notifyOtherWindows?: (message: { type: string, prefs: DesktopInterfacePrefs }) => void
  /** The older left/right choice: read when nothing newer was saved, and kept in step after. */
  sidebarPosition?: { selected: () => DesktopSidebarPosition, select: (position: DesktopSidebarPosition) => unknown }
}

export interface DesktopInterface {
  readonly messageType: string
  readonly storageKey: string
  load: () => DesktopInterfacePrefs
  save: (change: Partial<DesktopInterfacePrefs>) => DesktopInterfacePrefs
  /** The preferences another window sent, or null when the message is about something else. */
  fromMessage: (message: { type?: unknown, prefs?: unknown }) => DesktopInterfacePrefs | null
}

/** One app's saved interface choices, shared between its windows. */
export function createDesktopInterface(options: DesktopInterfaceOptions): DesktopInterface {
  const { storagePrefix, readStorage, writeStorage, notifyOtherWindows, sidebarPosition } = options
  const messageType = `${storagePrefix}:interface`
  const storageKey = `${storagePrefix}.native.interface.v1`
  const load = (): DesktopInterfacePrefs => {
    let raw: unknown = null
    try {
      raw = JSON.parse(readStorage(storageKey) || 'null')
    }
    catch {}
    return parseDesktopInterface(raw, sidebarPosition?.selected() ?? 'left')
  }
  return {
    messageType,
    storageKey,
    load,
    save(change) {
      const next = parseDesktopInterface({ ...load(), ...change })
      writeStorage(storageKey, JSON.stringify(next))
      if (next.layout === 'left' || next.layout === 'right')
        sidebarPosition?.select(next.layout)
      notifyOtherWindows?.({ type: messageType, prefs: next })
      return next
    },
    fromMessage: message => (message.type === messageType ? parseDesktopInterface(message.prefs) : null),
  }
}

export interface DesktopMenuItem {
  id?: string
  label?: string
  shortcut?: string
  icon?: string
  checked?: boolean
  disabled?: boolean
  separator?: boolean
}

/** The View menu's interface choices, with a check beside each current one. */
export function desktopInterfaceMenu(prefs: DesktopInterfacePrefs): DesktopMenuItem[] {
  return [
    { id: 'toggle-toolbar', label: 'Toggle Toolbar', shortcut: 'ctrl+cmd+s', icon: 'sidebar.left' },
    { id: 'reveal-toolbar', label: 'Reveal Toolbar', shortcut: 'ctrl+cmd+t', icon: 'eye', disabled: prefs.behavior === 'always' },
    { separator: true },
    ...DESKTOP_TOOLBAR_LAYOUT_OPTIONS.map(option => ({ id: `layout-${option.value}`, label: `Toolbar ${option.label}`, icon: option.symbol, checked: prefs.layout === option.value })),
    { separator: true },
    ...DESKTOP_TOOLBAR_BEHAVIOR_OPTIONS.map(option => ({ id: `behavior-${option.value}`, label: `Toolbar: ${option.label}`, checked: prefs.behavior === option.value })),
    { separator: true },
    ...DESKTOP_INTERFACE_STYLE_OPTIONS.map(option => ({ id: `style-${option.value}`, label: `${option.label} Interface`, checked: prefs.style === option.value })),
  ]
}

/**
 * The change a View menu command asks for, or null when it is not one of them.
 * AppKit sends a menu command to the key window only, so every window asks.
 */
export function desktopInterfaceCommand(id: string): Partial<DesktopInterfacePrefs> | null {
  const split = id.indexOf('-')
  const [group, value] = [id.slice(0, split), id.slice(split + 1)]
  if (group === 'layout' && DESKTOP_TOOLBAR_LAYOUT_OPTIONS.some(option => option.value === value))
    return { layout: value as DesktopToolbarLayout }
  if (group === 'behavior' && DESKTOP_TOOLBAR_BEHAVIOR_OPTIONS.some(option => option.value === value))
    return { behavior: value as DesktopToolbarBehavior }
  if (group === 'style' && DESKTOP_INTERFACE_STYLE_OPTIONS.some(option => option.value === value))
    return { style: value as DesktopInterfaceStyle }
  return null
}

export function isHorizontalToolbar(layout: DesktopToolbarLayout): boolean {
  return layout === 'above' || layout === 'below'
}

/** How much of its edge the toolbar takes, in points. */
export const DESKTOP_TOOLBAR_SIZE: Readonly<Record<DesktopToolbarLayout, number>> = { above: 46, left: 240, right: 240, below: 46 }
/** The margin around a pane that no toolbar is docked beside. */
const PANE_MARGIN = 8
const REVEAL_EDGE = 10

export interface DesktopPointerSpot { x: number, y: number, width: number, height: number }

/** Where the pointer is for a toolbar that hides: on its edge, over its place, or on the page. */
export function desktopPointerZone(layout: DesktopToolbarLayout, spot: DesktopPointerSpot): 'edge' | 'toolbar' | 'page' {
  const distance = {
    above: spot.y,
    left: spot.x,
    right: spot.width - spot.x,
    below: spot.height - spot.y,
  }[layout]
  if (distance <= REVEAL_EDGE)
    return 'edge'
  return distance <= DESKTOP_TOOLBAR_SIZE[layout] ? 'toolbar' : 'page'
}

/**
 * Room for the toolbar beside the pane. The toolbar is pinned to its edge and
 * the pane is inset by its size: the host lays boxes out in document order, so
 * reversing a row would not move it. Pass null while no toolbar is docked.
 */
export function desktopPaneInsets(docked: DesktopToolbarLayout | null): { marginTop: number, marginLeft: number, marginRight: number, marginBottom: number } {
  const inset = (side: DesktopToolbarLayout) => (docked === side ? DESKTOP_TOOLBAR_SIZE[side] : PANE_MARGIN)
  return { marginTop: inset('above'), marginLeft: inset('left'), marginRight: inset('right'), marginBottom: inset('below') }
}

/** Pins the toolbar to its edge. One that hides floats over the page as a panel. */
export function desktopToolbarStyle(
  theme: Pick<DesktopSurfaceTheme, 'popover'>,
  scheme: DesktopScheme,
  prefs: Pick<DesktopInterfacePrefs, 'layout' | 'behavior'>,
): Record<string, unknown> {
  const { layout, behavior } = prefs
  const pinned = {
    position: 'absolute',
    zIndex: 15,
    ...(layout === 'below' ? {} : { top: 0 }),
    ...(layout === 'above' ? {} : { bottom: 0 }),
    ...(layout === 'right' ? {} : { left: 0 }),
    ...(layout === 'left' ? {} : { right: 0 }),
  }
  if (behavior === 'always')
    return pinned
  return {
    ...pinned,
    backgroundColor: theme.popover.backgroundColor,
    boxShadow: [
      { offsetX: 0, offsetY: 0, spreadDistance: 0.5, color: scheme === 'dark' ? '#ffffff24' : '#0000001f' },
      { offsetX: 0, offsetY: 0, blurRadius: 24, color: '#00000038' },
    ] satisfies STXBoxShadow[],
  }
}

/** Where the switcher's panel opens: beside its button, whichever edge that is on. */
export function desktopPopoverPosition(layout: DesktopToolbarLayout): Record<string, number> {
  return {
    above: { top: 46, left: 118 },
    left: { top: 78, left: 10 },
    right: { top: 78, right: 10 },
    below: { bottom: 44, left: 44 },
  }[layout] as Record<string, number>
}

/** `never` and an inactive tab under `active` draw the plain graphite badge. */
export function desktopTabIconMode(mode: DesktopSidebarIconMode, color: DesktopTabIconColor, active: boolean): DesktopSidebarIconMode {
  return color === 'always' || (color === 'active' && active) ? mode : 'monochrome'
}

/** The same `color(...)` or six-digit hex color at another opacity. */
export function withDesktopOpacity(color: string, opacity: number): string {
  const hex = /^(#[0-9a-f]{6})(?:[0-9a-f]{2})?$/i.exec(color)
  if (hex)
    return opacity < 1 ? hex[1]! + Math.round(opacity * 255).toString(16).padStart(2, '0') : hex[1]!
  return color.replace(/\s*(?:\/\s*[\d.]+\s*)?\)$/, opacity < 1 ? ` / ${opacity})` : ')')
}

/** The window without the theme in it: what "Tint with theme" turns off. */
const UNTINTED: Readonly<Record<DesktopScheme, string>> = {
  light: 'color(display-p3 0.949 0.949 0.957)',
  dark: 'color(display-p3 0.145 0.145 0.153)',
}

const dressed = new WeakMap<DesktopSurfaceTheme, Map<string, DesktopSurfaceTheme>>()

/**
 * Dresses a theme for the chosen interface style. Glass lets the desktop and
 * the window behind the pane through and lights the rims; Classic is opaque and
 * flat. Pane material only means something under Glass.
 */
export function dressDesktopTheme(
  theme: DesktopSurfaceTheme,
  scheme: DesktopScheme,
  look: Pick<DesktopInterfacePrefs, 'style' | 'paneMaterial'> & { tint: boolean },
): DesktopSurfaceTheme {
  let looks = dressed.get(theme)
  if (!looks)
    dressed.set(theme, looks = new Map())
  const key = `${scheme}|${look.style}|${look.paneMaterial}|${look.tint}`
  const known = looks.get(key)
  if (known)
    return known

  const dark = scheme === 'dark'
  const glass = look.style === 'glass'
  const chrome = look.tint ? theme.sidebarBackground : UNTINTED[scheme]
  const next: DesktopSurfaceTheme = {
    ...theme,
    canvas: { backgroundColor: withDesktopOpacity(chrome, glass ? (dark ? 0.72 : 0.9) : 1) },
    pane: {
      ...theme.pane,
      backgroundColor: withDesktopOpacity(theme.paneBackground, glass && look.paneMaterial === 'glass' ? (dark ? 0.72 : 0.8) : 1),
      boxShadow: glass ? theme.pane.boxShadow : theme.pane.boxShadow.filter(shadow => !shadow.inset),
    },
    selection: glass
      ? theme.selection
      : { ...theme.selection, backgroundColor: dark ? '#ffffff1f' : '#00000014', boxShadow: [] },
  }
  looks.set(key, next)
  return next
}

/** What `<DesktopNavItem>` draws. One object, since a sidebar holds dozens of rows. */
export interface DesktopNavItemContent {
  id: string
  label: string
  selected?: boolean
  /** In use without being the page on screen, like the open project: full-strength label, no capsule. */
  current?: boolean
  /** The badge from `appearance.sidebarBadge()`; leave it out to show no icon. */
  badge?: DesktopSidebarBadge | null
  /** A shortcut, shown in place of the count. */
  hint?: string
  count?: string
  compact?: boolean
  /** Share the topbar's width evenly instead of hugging the label. */
  fill?: boolean
}

/** The small screen beside a sidebar label: its mat, its lit face and the glyph on it. */
export interface DesktopSidebarBadge {
  path: string
  viewBox: string
  stroke: string
  strokeWidth: number
  frame: Record<string, unknown>
  screen: Record<string, unknown>
}

export interface DesktopToolbarControllerOptions {
  prefs: () => Pick<DesktopInterfacePrefs, 'layout' | 'behavior'>
  /** Whether the toolbar is on screen. Keep it in a signal the window draws from. */
  shown: () => boolean
  setShown: (shown: boolean) => void
  /** Something open on the toolbar, such as its project switcher, that must not vanish with it. */
  held?: () => boolean
  /** How long the pointer may be off the toolbar before it hides. Default: 300 ms. */
  hideDelay?: number
}

export interface DesktopToolbarController {
  pointerMoved: (spot: DesktopPointerSpot) => void
  /** The pointer left the window. */
  pointerLeft: () => void
  toggle: () => void
  show: () => void
  /** What held the toolbar open has closed. */
  released: () => void
  /** The layout or behavior changed: start over from how the new one rests. */
  reset: () => void
  dispose: () => void
}

/**
 * Shows and hides a desktop toolbar as its behavior asks: always there, only
 * while the pointer is at its edge, or only when called. Under "Show on hover"
 * the window follows the pointer and works out where it is, because a strip to
 * enter would vanish under the toolbar it reveals and lose the pointer.
 */
export function createDesktopToolbarController(options: DesktopToolbarControllerOptions): DesktopToolbarController {
  const { prefs, shown, setShown, held = () => false, hideDelay = 300 } = options
  let onToolbar = false
  let timer: ReturnType<typeof setTimeout> | undefined
  const stay = (): void => {
    clearTimeout(timer)
    timer = undefined
  }
  const hideSoon = (): void => {
    stay()
    timer = setTimeout(() => {
      timer = undefined
      if (prefs().behavior === 'hover' && !onToolbar && !held())
        setShown(false)
    }, hideDelay)
  }
  const show = (): void => {
    stay()
    setShown(true)
  }
  return {
    pointerMoved(spot) {
      if (prefs().behavior !== 'hover')
        return
      const zone = desktopPointerZone(prefs().layout, spot)
      if (zone === 'edge' && !shown())
        setShown(true)
      const was = onToolbar
      onToolbar = shown() && zone !== 'page'
      if (onToolbar)
        stay()
      else if (was)
        hideSoon()
    },
    pointerLeft() {
      if (prefs().behavior !== 'hover')
        return
      onToolbar = false
      hideSoon()
    },
    toggle() {
      onToolbar = false
      if (shown()) {
        stay()
        setShown(false)
      }
      else {
        show()
      }
    },
    show,
    released() {
      if (prefs().behavior === 'hover' && shown() && !onToolbar)
        hideSoon()
    },
    reset() {
      stay()
      onToolbar = false
      setShown(prefs().behavior === 'always')
    },
    dispose: stay,
  }
}
