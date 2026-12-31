/**
 * The shapes a sidebar's rows are described with.
 *
 * These live apart from `index.ts` because both the barrel and `spaces.ts`
 * need them: a space carries sections exactly like a plain sidebar does. With
 * the definitions in the barrel, the leaf had to import from it and the two
 * modules formed a cycle — legal for types, but it drags the whole public
 * surface into any program that touches one small module.
 *
 * `index.ts` re-exports everything here, so this split is invisible to callers.
 *
 * @module
 */

/**
 * One small mark beside a row's label: an icon, or a few characters of text.
 *
 * Glyphs are decoration. They are hidden from assistive technology, so say
 * what they mean in the row's `description`.
 */
export interface SidebarGlyph {
  /** Published as `data-sidebar-glyph`, for styling and for live updates. */
  id?: string
  /** Iconify utility class. */
  icon?: string
  /** Short text instead of an icon, such as `4h`. */
  text?: string
  /** macOS system color name or any CSS color. */
  color?: string
  /** Shown as a tooltip. */
  label?: string
}

/**
 * One navigation row.
 *
 * ```ts
 * { id: 'icloud', label: 'iCloud', icon: 'i-f7-tray', iconColor: 'blue', count: 248, active: true }
 * ```
 */
export interface SidebarItemData {
  id: string
  label: string
  /** Iconify utility class, e.g. `i-f7-tray`. F7 icons mirror SF Symbols. */
  icon?: string
  /** macOS system color name (`"blue"`, `"red"`, `"yellow"`, …) or any CSS color. */
  iconColor?: string
  /** Image URL rendered instead of an icon (album art, avatars). */
  image?: string
  href?: string
  /** Right-aligned count — rendered as plain gray text like native macOS. */
  count?: string | number
  /** @deprecated Use `count`. */
  badge?: string | number
  /** Marks between the icon and the label. */
  before?: SidebarGlyph[]
  /** Marks at the end of the row, after the label. */
  after?: SidebarGlyph[]
  /** Draw the label as unread. */
  unread?: boolean
  /** What the row's icon and marks mean, in words. Read after the label, and shown as its tooltip. */
  description?: string
  active?: boolean
  disabled?: boolean
  /** Nested rows, indented and collapsible under this one. */
  children?: SidebarItemData[]
  /** Show a disclosure chevron even without children. */
  expandable?: boolean
  /** Initial disclosure state when the item has children. Defaults to true. */
  expanded?: boolean
}

/** A titled group of rows (e.g. "Favorites"). Untitled when `label` is empty. */
export interface SidebarSectionData {
  id: string
  label?: string
  items: SidebarItemData[]
  /** Section headers collapse their group on click. Defaults to true. */
  collapsible?: boolean
  /** Initial collapse state. Defaults to false (expanded). */
  collapsed?: boolean
  /** Iconify utility class drawn before the label. */
  icon?: string
  /** macOS system color name or any CSS color, applied to `icon`. */
  iconColor?: string
  /** Right-aligned total in the header. */
  count?: string | number
  /** One control in the header, beside the disclosure. */
  action?: SidebarSectionActionData
}

/**
 * A control in a section's header. It sits next to the disclosure button, not
 * inside it, so both work from the keyboard.
 */
export interface SidebarSectionActionData {
  /** Published as `data-sidebar-section-action`. */
  id?: string
  /** Accessible name and tooltip. */
  label: string
  /** Iconify utility class. Defaults to a plus. */
  icon?: string
  /** Renders a link. Without it the control is a button. */
  href?: string
}
