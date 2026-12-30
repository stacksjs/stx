// Export shared components (these will be imported as .stx files)
export { default as CodeBlock } from './components/CodeBlock.stx'
export { default as CodeGroup } from './components/CodeGroup.stx'
export { type CodeTab, defaultTabIndex, readCodeTabs } from './components/code-group'

export { default as Footer } from './components/Footer.stx'
export { default as Hero } from './components/Hero.stx'
export { default as Installation } from './components/Installation.stx'
// Export composables
export * from './composables'
// The page's overlay stack, for overlays an app draws itself (stacksjs/stx#2057).
export * from './utils/overlays'
// Theme seam — see src/theme for how an app redirects the components' colours.
export * from './theme'
// Export UI components
export * from './ui/accordion'
export * from './ui/api-reference'
export * from './ui/app-frame'
export * from './ui/appearance-picker'
export * from './ui/audio'
export * from './ui/auth'
export * from './ui/avatar'
export * from './ui/badge'

export * from './ui/breadcrumb'
export * from './ui/button'
export * from './ui/calendar'
export * from './ui/date-range-picker'
export * from './ui/date-time-picker'
export * from './ui/empty-state'
export * from './ui/error-state'
export * from './ui/theme-toggle'
export * from './ui/card'
export * from './ui/chart'

export * from './ui/checkbox'
export * from './ui/choice-chips'
export * from './ui/code-editor'
export * from './ui/color-swatches'
export * from './ui/combobox'
export * from './ui/command-palette'
export * from './ui/context-menu'
export * from './ui/data-grid'
export * from './ui/dialog'
export * from './ui/drawer'
export * from './ui/dropdown'
export * from './ui/form'
// Pick a file by dropping or choosing it, see it, and watch it go.
export * from './ui/file-drop'
// Form-ready multipart file upload with drag-and-drop and live image previews.
export * from './ui/file-upload'
export * from './ui/graph-view'
export * from './ui/grouped-list'
export * from './ui/image'
export * from './ui/input'
export * from './ui/json-tree'
export * from './ui/list'
export * from './ui/listbox'
// The phone primitives: a bottom tab bar, filter pills, dense list rows.
export * from './ui/mobile'
export * from './ui/navigator'
export * from './ui/notification'
export * from './ui/pager'
export * from './ui/pagination'
export * from './ui/payment'
export * from './ui/popover'
export * from './ui/portal'
export * from './ui/preview-frame'
export * from './ui/pricing'
export * from './ui/progress'
export * from './ui/radio'
export * from './ui/radio-group'
export * from './ui/render-surface'
export * from './ui/segmented-control'
export * from './ui/select'
export * from './ui/settings'
export * from './ui/sidebar'
export * from './ui/skeleton'
export * from './ui/slider'
export * from './ui/spinner'
export * from './ui/splash-screen'
export * from './ui/split-pane'
export * from './ui/stat'
export * from './ui/stepper'
export * from './ui/storage'
export * from './ui/switch'
export * from './ui/table'
export * from './ui/tabs'
export * from './ui/teleport'
export * from './ui/textarea'
export * from './ui/tooltip'
export * from './ui/transition'
export * from './ui/video'
export * from './ui/virtual-list'
export * from './ui/virtual-table'
// The window of a desktop app: its shell, sidebar tree, document tabs and quick palette.
export * from './ui/workspace'
export * from './utils/accessibility'
export * from './utils/animation'
// A component's exposed methods, from outside it.
export * from './utils/component-api'
export * from './utils/error-handling'
// Export utilities
export * from './utils/highlighter'
export * from './utils/i18n'
export * from './utils/keep-alive'
export * from './utils/lazy-loading'
// The Mac theme the Settings window and every `variant="mac"` control are drawn with.
export * from './utils/mac-theme'
export * from './utils/prop-validation'
export * from './utils/syntax-theme'
export * from './utils/theme'

// Types
export interface ComponentProps {
  className?: string
  [key: string]: any
}

export interface CodeBlockProps extends ComponentProps {
  code: string
  language?: string
  theme?: 'light' | 'dark' | 'auto'
  lineNumbers?: boolean
  copyable?: boolean
  /** The tab name inside a `<CodeGroup>`. Default: the language. */
  label?: string
  /** Inside a `<CodeGroup>`, the tab shown first. */
  default?: boolean
}

export interface CodeGroupProps extends ComponentProps {
  /** Groups with the same key share the chosen language, stored in localStorage under it. Default `code-language`. */
  syncKey?: string
  /** Accessible name of the tab list. Default `Code examples`. */
  label?: string
  id?: string
}

export interface HeroProps extends ComponentProps {
  title?: string
  description?: string
  githubUrl?: string
}

export interface FooterProps extends ComponentProps {
  author?: string
  authorUrl?: string
  project?: string
  projectUrl?: string
  twitterUrl?: string
  sponsorUrl?: string
  coffeeUrl?: string
}

export interface InstallationProps extends ComponentProps {
  packageName?: string
}

export * from './ui/chat'
