export { default as ThemeToggle } from './ThemeToggle.stx'

export interface ThemeToggleProps {
  /** `group` shows light / dark / system; `button` cycles through them. */
  variant?: 'group' | 'button'
  /**
   * The control's accessible name as the server renders it. Default: `Colour theme`.
   * Once hydrated, the icon-only button names the current theme instead.
   */
  label?: string
  /** What the icon-only button says once hydrated; `{theme}` is the current theme's label. Default: `Theme: {theme}`. */
  themeLabel?: string
  lightLabel?: string
  darkLabel?: string
  systemLabel?: string
  /** Defaults to true for `group`, false for `button`. */
  showLabels?: boolean
  className?: string
  onChange?: (state: { preference: 'light' | 'dark' | 'auto', mode: 'light' | 'dark' }) => void
}
