import type { ClassStyles, LeafEntry } from './utilities-to-style'
import { activeLeafEntries, activeNativeLeaf, classStyleKey, compileClassStyles, leafFromEntries, seedClassStyles, setNativeLeaf } from './utilities-to-style'
import type { STXNode } from './ir'
import type { NativeStyleVariables } from './style-variables'
import { createStyleVariables } from './style-variables'
import type { NativeStylesheetRules } from './stylesheet-rules'

/**
 * The screen's class lists, compiled by the build and shipped with it.
 *
 * A native screen compiled every class list it used as it mounted: in an
 * interpreted engine that was about a tenth of the browser's start, for lists
 * the build had already read. The table holds each static list as each runtime
 * caller asks for it (as `adopt` reads it, and against the screen's theme in
 * each appearance, with and without a pointer), deduplicated, and the runtime
 * seeds its cache from it. A list the build could not see (a `:class` value,
 * classes forwarded from a caller) is still compiled when it appears.
 */
export interface NativeClassTable {
  /** Each distinct compiled result once. */
  entries: ClassStyles[]
  /** `classStyleKey` to an index in `entries`, for lists read without variables or rules. */
  plain: Record<string, number>
  /** The same against the theme's variables and the page's rules, per appearance. */
  light: Record<string, number>
  dark: Record<string, number>
}

export interface ClassTableOptions {
  /**
   * The class names a bound `:class` expression can produce. Passed in by the
   * build, which has the engine's code-string extractor -- the same one the
   * web uses -- so this file, which the device imports too, never does.
   */
  boundClasses?: (expression: string) => string[]
  /**
   * Filled with each utility the build's leaf resolved while the lists
   * compiled, for the screen to ship as `_classLeaf` (stacksjs/ts-css#38).
   */
  record?: Record<string, LeafEntry>
}

function isFocusableNode(node: STXNode): boolean {
  return node.type === 'TextInput'
    || node.type === 'Pressable'
    || node.type === 'Button'
    || node.type === 'Link'
    || Boolean(node.props?.focusable)
    || Boolean(node.props?.hasTVPreferredFocus)
}

export function buildClassTable(root: STXNode, options: ClassTableOptions = {}): NativeClassTable | undefined {
  // Bitmask per class list: 1 = non-focusable node, 2 = focusable node (TextInput/Pressable/Button/Link).
  const lists = new Map<string, number>()
  // What a `:class` can produce, compiled only so its utilities are recorded.
  const bound = new Map<string, number>()
  const visit = (node: STXNode | string): void => {
    if (typeof node === 'string') return
    // TextInput only compiles with focus=true; Pressable/Button/Link keep both
    // focus=false (for plain class-table callers) and focus=true (for native-host).
    const bit = node.type === 'TextInput' ? 2 : isFocusableNode(node) ? 3 : 1
    if (node._classes) lists.set(node._classes, (lists.get(node._classes) ?? 0) | bit)
    const expression = node.bindings?.class
    if (expression && options.boundClasses) {
      const names = options.boundClasses(expression).join(' ')
      if (names) bound.set(names, (bound.get(names) ?? 0) | bit)
    }
    for (const child of node.children) visit(child)
  }
  visit(root)
  if (!lists.size && !bound.size) return undefined

  // Record each entry the build's leaf hands out while these lists compile.
  // A fresh leaf, so no list is served from a cache that skipped it.
  const source = activeLeafEntries()
  const used: Record<string, LeafEntry> = options.record ?? {}
  const before = activeNativeLeaf()
  if (source) {
    setNativeLeaf(leafFromEntries((utility) => {
      const entry = source(utility)
      if (entry !== undefined) used[utility] = entry
      return entry
    }))
  }
  try {
    return compileTable(root, lists, bound)
  }
  finally {
    if (source) setNativeLeaf(before)
  }
}

function compileTable(root: STXNode, lists: Map<string, number>, bound: Map<string, number>): NativeClassTable | undefined {

  const entries: ClassStyles[] = []
  const indexOf = new Map<string, number>()
  const store = (compiled: ClassStyles): number => {
    const text = JSON.stringify(compiled)
    let index = indexOf.get(text)
    if (index === undefined) {
      index = entries.push(compiled) - 1
      indexOf.set(text, index)
    }
    return index
  }
  const table: NativeClassTable = { entries, plain: {}, light: {}, dark: {} }
  for (const list of lists.keys()) table.plain[classStyleKey(list)] = store(compileClassStyles(list))

  const rules = root._stylesheetRules
  for (const scheme of ['light', 'dark'] as const) {
    const variables = createStyleVariables(root._stylesheetTheme?.[scheme] ?? []).computed()
    for (const [list, mask] of lists) {
      // As the host joins a node's classes with the ones forwarded to it: none, here.
      const classes = `${list} `
      for (const focus of [false, true]) {
        if ((mask & (focus ? 2 : 1)) === 0) continue
        for (const options of [
          { focus, focusWithin: true, appearance: scheme, pointer: false },
          { focus, focusWithin: true, appearance: scheme, pointer: true },
          { focus, focusWithin: true },
        ]) table[scheme][classStyleKey(classes, options)] = store(compileClassStyles(classes, variables, { ...options, rules }))
      }
    }
    // As the device will meet them: in each appearance, with and without a pointer.
    for (const [names, mask] of bound) {
      for (const focus of [false, true]) {
        if ((mask & (focus ? 2 : 1)) === 0) continue
        for (const options of [
          { focus, focusWithin: true, appearance: scheme, pointer: false },
          { focus, focusWithin: true, appearance: scheme, pointer: true },
        ]) compileClassStyles(`${names} `, variables, { ...options, rules })
      }
    }
  }
  return entries.length ? table : undefined
}

/** Seed the class cache from a shipped table: the plain lists, and `scheme`'s against `variables`. */
export function seedClassTable(table: NativeClassTable, scheme: 'light' | 'dark', variables: NativeStyleVariables, rules: NativeStylesheetRules | undefined, plain = true): void {
  const pick = (keys: Record<string, number>) => Object.entries(keys).map(([key, index]) => [key, table.entries[index]!] as [string, ClassStyles])
  if (plain) seedClassStyles(undefined, undefined, pick(table.plain))
  seedClassStyles(variables, rules, pick(table[scheme]))
}
