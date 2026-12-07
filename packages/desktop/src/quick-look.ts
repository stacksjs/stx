/**
 * Native macOS Quick Look (`QLPreviewPanel`).
 *
 * Previews local files, images, PDFs, and multi-item galleries in macOS's
 * floating Quick Look panel via `window.craft.nativeUI`. Degrades cleanly to
 * returning `false` outside a Craft window.
 */
import { hasBridge } from './_bridge'

export interface QuickLookFile {
  id: string
  path: string
  title?: string
}

interface CraftQuickLookBridge {
  showQuickLook?: (options: { files: QuickLookFile[], currentIndex?: number }) => void
  toggleQuickLook?: (options: { files: QuickLookFile[], currentIndex?: number }) => void
  closeQuickLook?: () => void
  previewFile?: (path: string, title?: string) => void
}

function bridge(): CraftQuickLookBridge | null {
  if (!hasBridge('nativeUI')) return null
  return (window.craft as unknown as { nativeUI: CraftQuickLookBridge }).nativeUI
}

function normalizeFiles(input: string | string[] | QuickLookFile[]): QuickLookFile[] {
  const list = Array.isArray(input) ? input : [input]
  const files: QuickLookFile[] = []
  for (const item of list) {
    if (typeof item === 'string') {
      if (!item) continue
      const parts = item.split('/')
      files.push({ id: item, path: item, title: parts[parts.length - 1] || item })
    }
    else if (item && typeof item.path === 'string' && item.path) {
      files.push({
        id: item.id || item.path,
        path: item.path,
        title: item.title || item.path.split('/').pop() || item.path,
      })
    }
  }
  return files
}

export interface QuickLookAPI {
  readonly available: boolean
  show: (input: string | string[] | QuickLookFile[], currentIndex?: number) => boolean
  toggle: (input: string | string[] | QuickLookFile[], currentIndex?: number) => boolean
  previewFile: (path: string, title?: string) => boolean
  close: () => void
}

function openPanel(input: string | string[] | QuickLookFile[], currentIndex: number, toggle: boolean): boolean {
  const ui = bridge()
  if (!ui) return false
  const files = normalizeFiles(input)
  if (files.length === 0) return false
  const index = Math.max(0, Math.min(currentIndex, files.length - 1))
  try {
    if (toggle && typeof ui.toggleQuickLook === 'function') {
      ui.toggleQuickLook({ files, currentIndex: index })
      return true
    }
    if (typeof ui.showQuickLook === 'function') {
      ui.showQuickLook({ files, currentIndex: index })
      return true
    }
    if (typeof ui.previewFile === 'function') {
      ui.previewFile(files[index]!.path, files[index]!.title)
      return true
    }
  }
  catch {
    // Unsupported host or invalid path.
  }
  return false
}

export const quickLook: QuickLookAPI = {
  get available(): boolean {
    const ui = bridge()
    return Boolean(ui && (typeof ui.toggleQuickLook === 'function' || typeof ui.showQuickLook === 'function' || typeof ui.previewFile === 'function'))
  },
  show(input, currentIndex = 0): boolean {
    return openPanel(input, currentIndex, false)
  },
  toggle(input, currentIndex = 0): boolean {
    return openPanel(input, currentIndex, true)
  },
  previewFile(path: string, title?: string): boolean {
    if (!path) return false
    return openPanel([{ id: path, path, title }], 0, false)
  },
  close(): void {
    try {
      bridge()?.closeQuickLook?.()
    }
    catch {}
  },
}
