import { hasBridge, onCraftEvent } from './_bridge'

export interface NativeTrayMenuItem {
  id?: string
  label?: string
  title?: string
  action?: string
  type?: 'normal' | 'separator' | 'checkbox' | 'radio' | 'submenu'
  separator?: boolean
  checked?: boolean
  enabled?: boolean
  icon?: string
  shortcut?: string
  submenu?: NativeTrayMenuItem[]
}

export interface NativeTrayClick {
  button: 'left' | 'right'
  timestamp: number
  modifiers: Record<string, boolean>
}

/** Update the existing Craft status item from its page, without host imports. */
interface CraftTrayNamespace {
  setIcon: (icon: string) => Promise<unknown>
  setIconAnimation?: (frames: string[], intervalMs?: number, options?: { respectReduceMotion?: boolean }) => Promise<unknown>
  stopIconAnimation?: () => Promise<unknown>
  setTitle: (title: string) => Promise<unknown>
  setTooltip: (tooltip: string) => Promise<unknown>
  setMenu: (items: NativeTrayMenuItem[]) => Promise<unknown>
}

function normalizeTrayItem(item: NativeTrayMenuItem): NativeTrayMenuItem {
  if (item.separator && !item.type)
    return { type: 'separator' }
  if (item.title && !item.label)
    return { ...item, label: item.title }
  return item
}

async function call(action: (tray: CraftTrayNamespace) => Promise<unknown>): Promise<void> {
  if (!hasBridge('tray')) return
  const tray = (window.craft as unknown as { tray: CraftTrayNamespace }).tray
  await action(tray)
}

export const nativeTray = {
  /** True when the Craft tray bridge is available in this window. */
  get available(): boolean {
    return hasBridge('tray')
  },
  /** An SF Symbol name, file URL, or PNG data URL. Craft draws it as a template. */
  setIcon: (icon: string): Promise<void> => call(tray => tray.setIcon(icon)),
  /** Animate the tray icon natively using pre-decoded template image frames. */
  setIconAnimation: (frames: string[], intervalMs?: number, options?: { respectReduceMotion?: boolean }): Promise<void> => call(async (tray) => {
    if (typeof tray.setIconAnimation === 'function')
      await tray.setIconAnimation(frames, intervalMs, options)
    else if (frames[0])
      await tray.setIcon(frames[0])
  }),
  /** Stop any active native tray icon animation. */
  stopIconAnimation: (): Promise<void> => call(async (tray) => {
    if (typeof tray.stopIconAnimation === 'function')
      await tray.stopIconAnimation()
  }),
  /** Fetch a PNG/image URL and apply it as a base64 data-URL template icon. */
  async setIconFromUrl(url: string): Promise<void> {
    if (!hasBridge('tray') || typeof fetch !== 'function') return
    const response = await fetch(url)
    if (!response.ok) throw new Error(`Could not load tray icon from ${url} (${response.status})`)
    const bytes = new Uint8Array(await response.arrayBuffer())
    let binary = ''
    for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]!)
    const mime = response.headers.get('content-type')?.split(';')[0]?.trim() || 'image/png'
    await call(tray => tray.setIcon(`data:${mime};base64,${btoa(binary)}`))
  },
  setTitle: (title: string): Promise<void> => call(tray => tray.setTitle(title)),
  setTooltip: (tooltip: string): Promise<void> => call(tray => tray.setTooltip(tooltip)),
  /** Replace the native right-click menu. Built-in actions include show, hide and quit. */
  setMenu: (items: NativeTrayMenuItem[]): Promise<void> => call(tray => tray.setMenu(items.map(normalizeTrayItem))),
  /** Left clicks arrive directly from AppKit, including while the window is hidden. */
  onClick: (callback: (event: NativeTrayClick) => void): (() => void) => onCraftEvent<NativeTrayClick>('craft:tray:click', callback),
  /** Custom menu actions; built-in show/hide/quit are handled by Craft. */
  onMenuAction: (callback: (event: { action: string }) => void): (() => void) => onCraftEvent<{ action: string }>('craft:tray:menuAction', callback),
}
