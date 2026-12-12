/** The shell can be outside the sidebar's component tree or in a Craft webview. */
export function syncSidebarHost(pane: HTMLElement, collapsed: boolean, selector: string, widthVar: string, width: string, collapsedClass: string): void {
  const document = pane.ownerDocument
  if (selector) {
    for (const shell of document.querySelectorAll<HTMLElement>(selector)) {
      shell.style.setProperty(widthVar, width)
      shell.dataset.sidebarCollapsed = String(collapsed)
    }
  }
  const root = document.documentElement
  root.dataset.stxSidebarCollapsed = String(collapsed)
  if (collapsedClass)
    root.classList.toggle(collapsedClass, collapsed)
  const host = document.defaultView as (Window & {
    craft?: { window?: { setWebSidebarCollapsed?: (value: boolean) => Promise<void> | void } }
  }) | null
  host?.craft?.window?.setWebSidebarCollapsed?.(collapsed)?.catch(() => {})
}

export function syncSidebarAppearance(pane: HTMLElement, dark: boolean): void {
  const root = pane.ownerDocument.documentElement
  if (!root.dataset.theme)
    root.classList.toggle('dark', dark)
}

/** A keyboard shortcut belongs to the focused sidebar, or the only sidebar. */
export function ownsSpaceShortcut(root: HTMLElement): boolean {
  const document = root.ownerDocument
  const owner = document.activeElement?.closest('[data-stx-sidebar-spaces]')
  return owner ? owner === root : document.querySelectorAll('[data-stx-sidebar-spaces]').length === 1
}
