/**
 * What a strip of tabs is made of and how its order changes. No DOM.
 */

export interface DocumentTab {
  id: string
  title: string
  /** A CSS class that draws an icon: `i-hugeicons-source-code`. */
  icon?: string
  /** Opened for a look: in italics, and the one the next look replaces. */
  preview?: boolean
  /** Has changes that are not saved. */
  unsaved?: boolean
  /** Stays: it has no close button, and keeps to its own end of the strip. */
  pinned?: boolean
  /** Something is running in it. */
  busy?: boolean
  /** What a pointer resting on the tab reads. Default: the title. */
  tooltip?: string
  /** Anything the host wants back in an event. */
  value?: unknown
}

/** Tabs as they can be drawn: objects with an id, each id once. */
export function cleanTabs(tabs: readonly DocumentTab[] | null | undefined): DocumentTab[] {
  if (!Array.isArray(tabs))
    return []
  const seen = new Set<string>()
  return tabs.filter((tab) => {
    if (!tab || typeof tab !== 'object' || tab.id == null || seen.has(String(tab.id)))
      return false
    seen.add(String(tab.id))
    return true
  }).map(tab => ({ ...tab, id: String(tab.id), title: String(tab.title ?? '') }))
}

/**
 * Where a tab may be dropped. A pinned one stays among the pinned tabs it is
 * beside, and the others cannot get in between them.
 */
export function tabDropRange(tabs: readonly DocumentTab[], index: number): { first: number, last: number } {
  const pinned = Boolean(tabs[index]?.pinned)
  let first = index
  let last = index
  while (first > 0 && Boolean(tabs[first - 1].pinned) === pinned)
    first--
  while (last < tabs.length - 1 && Boolean(tabs[last + 1].pinned) === pinned)
    last++
  return { first, last }
}

/** The ids in order after moving the tab at `from` to `to`, as near to it as the tab may go. */
export function moveTab(tabs: readonly DocumentTab[], from: number, to: number): { ids: string[], to: number } {
  const ids = tabs.map(tab => tab.id)
  if (from < 0 || from >= ids.length)
    return { ids, to: from }
  const { first, last } = tabDropRange(tabs, from)
  const target = Math.min(last, Math.max(first, to))
  ids.splice(target, 0, ...ids.splice(from, 1))
  return { ids, to: target }
}

/** The tab an arrow key goes to, around the ends. -1 for a key that is not one. */
export function tabForKey(key: string, index: number, count: number): number {
  if (count === 0)
    return -1
  switch (key) {
    case 'ArrowLeft': return (index - 1 + count) % count
    case 'ArrowRight': return (index + 1) % count
    case 'Home': return 0
    case 'End': return count - 1
    default: return -1
  }
}

export interface TabBox {
  left: number
  width: number
}

/** The tabs that are not wholly in view, by position. A pixel of rounding does not count. */
export function hiddenTabs(boxes: readonly TabBox[], scroll: number, viewport: number): number[] {
  const hidden: number[] = []
  boxes.forEach((box, index) => {
    if (box.left < scroll - 1 || box.left + box.width > scroll + viewport + 1)
      hidden.push(index)
  })
  return hidden
}

/**
 * Where a dragged tab would land: past every neighbour whose middle its own
 * edge has crossed.
 */
export function dropIndex(boxes: readonly TabBox[], from: number, offset: number, range: { first: number, last: number }): number {
  const left = boxes[from].left + offset
  const right = left + boxes[from].width
  let to = from
  while (to < range.last && right > boxes[to + 1].left + boxes[to + 1].width / 2)
    to++
  while (to > range.first && left < boxes[to - 1].left + boxes[to - 1].width / 2)
    to--
  return to
}
