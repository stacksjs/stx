/**
 * Native OS File Drop (`craft:fileDrop`).
 *
 * Delivers real filesystem paths when a user drops files or folders from Finder,
 * Explorer, or their desktop onto a Craft window.
 */
import { onCraftEvent } from './_bridge'

export interface FileDropAPI {
  onDrop: (callback: (paths: string[]) => void) => () => void
}

export const fileDrop: FileDropAPI = {
  onDrop(callback: (paths: string[]) => void): () => void {
    return onCraftEvent<{ paths?: unknown[] }>('craft:fileDrop', (detail) => {
      const paths = Array.isArray(detail?.paths)
        ? detail.paths.filter((p): p is string => typeof p === 'string' && p.length > 0)
        : []
      if (paths.length > 0) callback(paths)
    })
  },
}
