/**
 * The parts of a desktop workspace without their stx templates.
 *
 * `@stacksjs/components/workspace`. For each part its model (no DOM: the tree
 * of a sidebar, the order of tabs, the results of a palette and how names are
 * ranked) and the view that draws it. Importing it touches no DOM either, so a
 * worker or a server can use the models and the ranking.
 */
export * from './document-tabs/core'
export * from './document-tabs/view'
export * from './quick-palette/core'
export * from './quick-palette/view'
export * from './shell/core'
export * from './shell/view'
export * from './sidebar-tree/core'
export * from './sidebar-tree/view'
export type { MatchRange } from './text'
