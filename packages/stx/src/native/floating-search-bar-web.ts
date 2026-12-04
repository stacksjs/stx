/**
 * `<FloatingSearchBar>` on a web page: the Apple Mail-style Liquid Glass
 * floating bottom dock (`[Leading Orb]  [Search Capsule]  [Trailing Orb]`).
 *
 * Uses zero-specificity `:where()` rules so any utility class passed via
 * `class`, `pillClass`, `orbClass`, `badgeClass`, or `menuClass` overrides it
 * cleanly, plus CSS custom properties on `:root`:
 *
 *   --stx-search-bar-bottom      distance from the bottom edge
 *   --stx-search-bar-max-width   maximum width of the floating row
 *   --stx-search-bar-background  the Liquid Glass fill
 *   --stx-search-bar-color       symbol & primary ink
 *   --stx-search-bar-muted       search placeholder ink
 *   --stx-search-bar-tint        active & badge accent
 *   --stx-search-bar-z           stacking layer
 */
import type { NativeFloatingAction, NativeFloatingSearchBarOptions } from './floating-actions'

export interface FloatingSearchBarWebClasses {
  group?: string
  orb?: string
  pill?: string
  badge?: string
  menu?: string
  active?: string
}

export interface FloatingSearchBarWeb {
  update: (options: NativeFloatingSearchBarOptions | null | undefined, classes?: string | FloatingSearchBarWebClasses) => void
  dispose: () => void
  readonly element: HTMLElement | null
}

const GLASS = 'background:var(--stx-search-bar-background,color-mix(in srgb,Canvas 76%,transparent));backdrop-filter:blur(22px) saturate(185%);-webkit-backdrop-filter:blur(22px) saturate(185%);box-shadow:inset 0 0 0 .5px color-mix(in srgb,currentColor 16%,transparent),inset 0 1px 0 color-mix(in srgb,#fff 55%,transparent),0 10px 28px rgba(0,0,0,.14),0 2px 6px rgba(0,0,0,.06)'
const TINT = 'var(--stx-search-bar-tint,#007aff)'
const R = '[data-floating-search-bar]'

export const FLOATING_SEARCH_BAR_CSS = [
  `:where(${R}){position:fixed;z-index:var(--stx-search-bar-z,45);inset-inline:16px;bottom:var(--stx-search-bar-bottom,calc(12px + env(safe-area-inset-bottom)));display:flex;align-items:center;gap:10px;max-width:var(--stx-search-bar-max-width,520px);margin-inline:auto;color:var(--stx-search-bar-color,CanvasText);pointer-events:none}`,
  `:where(${R}) > *{pointer-events:auto}`,
  `:where([data-search-bar-orb]){position:relative;display:inline-flex;align-items:center;justify-content:center;width:48px;height:48px;flex-shrink:0;margin:0;padding:0;border:0;border-radius:9999px;color:inherit;font:inherit;text-decoration:none;cursor:pointer;-webkit-tap-highlight-color:transparent;transition:transform 160ms ease,background-color 160ms ease;${GLASS}}`,
  `:where([data-search-bar-orb]:active){transform:scale(.95)}`,
  `:where([data-search-bar-orb][data-on]){color:${TINT}}`,
  `:where([data-search-bar-pill]){flex:1;min-width:0;display:inline-flex;align-items:center;gap:10px;height:48px;padding:0 18px;border:0;border-radius:9999px;color:inherit;font:inherit;text-decoration:none;cursor:pointer;-webkit-tap-highlight-color:transparent;transition:transform 160ms ease;${GLASS}}`,
  `:where([data-search-bar-pill]:active){transform:scale(.985)}`,
  `:where([data-search-bar-placeholder]){font-size:16px;font-weight:400;line-height:1.2;color:var(--stx-search-bar-muted,color-mix(in srgb,currentColor 56%,transparent));overflow:hidden;text-overflow:ellipsis;white-space:nowrap}`,
  `:where([data-search-bar-symbol]){display:inline-block;width:20px;height:20px;flex-shrink:0}`,
  `:where([data-search-bar-badge]){position:absolute;top:-2px;inset-inline-end:-2px;display:inline-flex;align-items:center;justify-content:center;min-width:20px;height:20px;padding:0 5px;border-radius:9999px;background:${TINT};color:#fff;font-size:11px;font-weight:700;line-height:1;box-shadow:0 2px 6px rgba(0,0,0,.22)}`,
  `:where([data-search-bar-menu]){position:absolute;bottom:calc(100% + 10px);display:flex;flex-direction:column;width:max-content;min-width:204px;max-width:min(280px,calc(100vw - 32px));padding:6px;border-radius:18px;color:inherit;${GLASS}}`,
  `:where([data-search-bar-menu="leading"]){inset-inline-start:0}`,
  `:where([data-search-bar-menu="trailing"]){inset-inline-end:0}`,
  `:where([data-search-bar-choice]){display:flex;align-items:center;gap:12px;min-height:42px;padding:0 12px;border-radius:12px;color:inherit;text-decoration:none;font-size:15px;font-weight:500;line-height:20px}`,
  `:where([data-search-bar-choice]:hover){background:color-mix(in srgb,currentColor 8%,transparent)}`,
  `:where([data-search-bar-choice-badge]){margin-inline-start:auto;min-width:20px;height:20px;padding:0 6px;border-radius:9999px;background:${TINT};color:#fff;font-size:11px;font-weight:700;line-height:20px;text-align:center}`,
].join('\n')

function badgeText(badge: NativeFloatingAction['badge']): string | null {
  if (typeof badge === 'number') return badge > 99 ? '99+' : badge > 0 ? String(Math.floor(badge)) : null
  return badge ? String(badge).slice(0, 8) : null
}

function sitePath(value: unknown, fallback: string): string {
  return typeof value === 'string' && value.startsWith('/') && !value.startsWith('//') ? value : fallback
}

export function mountFloatingSearchBarWeb(doc: Document = document): FloatingSearchBarWeb {
  let root: HTMLElement | null = null
  let closeMenu: (() => void) | null = null
  let classes: FloatingSearchBarWebClasses = {}

  const ensureStyle = (): void => {
    if (doc.querySelector('style[data-floating-search-bar-style]')) return
    const style = doc.createElement('style')
    style.setAttribute('data-floating-search-bar-style', '')
    style.textContent = FLOATING_SEARCH_BAR_CSS
    ;(doc.head || doc.body).append(style)
  }

  const iconSpan = (icon: string | undefined, fallbackText: string): HTMLElement => {
    const el = doc.createElement('span')
    el.setAttribute('aria-hidden', 'true')
    if (icon) {
      el.setAttribute('data-search-bar-symbol', '')
      el.className = icon
    }
    else {
      el.textContent = fallbackText.slice(0, 1).toUpperCase()
      el.style.fontSize = '14px'
      el.style.fontWeight = '600'
    }
    return el
  }

  const openMenu = (button: HTMLButtonElement, action: NativeFloatingAction, side: 'leading' | 'trailing'): void => {
    closeMenu?.()
    const choices = (action.menu || []).slice(0, 12).filter(choice => choice.title && sitePath(choice.path, '') !== '')
    if (!choices.length || !root) return
    const menu = doc.createElement('div')
    menu.setAttribute('data-search-bar-menu', side)
    menu.setAttribute('role', 'menu')
    menu.setAttribute('aria-label', button.getAttribute('aria-label') || action.label)
    if (classes.menu) menu.className = classes.menu

    for (const choice of choices) {
      const link = doc.createElement('a')
      link.setAttribute('role', 'menuitem')
      link.href = sitePath(choice.href, choice.path)
      link.setAttribute('data-search-bar-choice', choice.path)
      const badge = badgeText(choice.badge)
      if (choice.accessibilityLabel || badge)
        link.setAttribute('aria-label', `${choice.accessibilityLabel || choice.title}${badge ? `, ${badge}` : ''}`)
      if (choice.icon) link.append(iconSpan(choice.icon, choice.title))
      const title = doc.createElement('span')
      title.textContent = choice.title
      link.append(title)
      if (badge) {
        const count = doc.createElement('span')
        count.setAttribute('data-search-bar-choice-badge', '')
        count.setAttribute('aria-hidden', 'true')
        if (classes.badge) count.className = classes.badge
        count.textContent = badge
        link.append(count)
      }
      link.addEventListener('click', () => closeMenu?.())
      menu.append(link)
    }

    const outside = (event: Event): void => {
      const target = event.target as Node | null
      if (target && (menu.contains(target) || button.contains(target))) return
      closeMenu?.()
    }
    const keys = (event: Event): void => {
      const key = (event as KeyboardEvent).key
      if (key === 'Escape') {
        closeMenu?.()
        button.focus()
        return
      }
      if (key !== 'ArrowDown' && key !== 'ArrowUp') return
      event.preventDefault()
      const items = [...menu.querySelectorAll<HTMLElement>('[role="menuitem"]')]
      const at = items.indexOf(doc.activeElement as HTMLElement)
      items[(at + (key === 'ArrowDown' ? 1 : items.length - 1)) % items.length]?.focus()
    }
    closeMenu = () => {
      closeMenu = null
      menu.remove()
      button.setAttribute('aria-expanded', 'false')
      doc.removeEventListener('pointerdown', outside, true)
      doc.removeEventListener('keydown', keys, true)
    }
    button.setAttribute('aria-expanded', 'true')
    root.append(menu)
    doc.addEventListener('pointerdown', outside, true)
    doc.addEventListener('keydown', keys, true)
  }

  const buildOrb = (action: NativeFloatingAction, side: 'leading' | 'trailing'): HTMLElement => {
    const hasMenu = Boolean(action.menu?.length)
    const el = hasMenu ? doc.createElement('button') : doc.createElement('a')
    if (hasMenu) {
      ;(el as HTMLButtonElement).type = 'button'
      el.setAttribute('aria-haspopup', 'menu')
      el.setAttribute('aria-expanded', 'false')
      el.addEventListener('click', () => {
        if (el.getAttribute('aria-expanded') === 'true') closeMenu?.()
        else openMenu(el as HTMLButtonElement, action, side)
      })
    }
    else {
      ;(el as HTMLAnchorElement).href = sitePath(action.href, action.path)
    }
    el.setAttribute('data-search-bar-orb', side)
    if (classes.orb) el.className = classes.orb
    const currentPath = doc.defaultView?.location?.pathname || ''
    const isActive = Boolean(action.active) || currentPath === sitePath(action.href, action.path)
    if (isActive) {
      el.setAttribute('data-on', '')
      if (classes.active) el.classList.add(...classes.active.split(/\s+/).filter(Boolean))
    }
    const badge = badgeText(action.badge)
    const spoken = action.accessibilityValue !== undefined
      ? (action.accessibilityValue ? `, ${action.accessibilityValue}` : '')
      : (badge ? `, ${badge}` : '')
    el.setAttribute('aria-label', `${action.accessibilityLabel || action.label}${spoken}`)
    el.append(iconSpan(action.icon, action.label))
    if (badge) {
      const b = doc.createElement('span')
      b.setAttribute('data-search-bar-badge', '')
      b.setAttribute('aria-hidden', 'true')
      if (classes.badge) b.className = classes.badge
      b.textContent = badge
      el.append(b)
    }
    return el
  }

  const dispose = (): void => {
    closeMenu?.()
    root?.remove()
    root = null
  }

  const update = (options: NativeFloatingSearchBarOptions | null | undefined, nextClasses?: string | FloatingSearchBarWebClasses): void => {
    closeMenu?.()
    classes = typeof nextClasses === 'string' ? { group: nextClasses } : (nextClasses || {})
    if (!options?.trailing) {
      dispose()
      return
    }
    ensureStyle()
    if (!root) {
      root = doc.createElement('nav')
      root.setAttribute('data-floating-search-bar', '')
      root.setAttribute('aria-label', options.search?.accessibilityLabel || options.search?.placeholder || 'Quick navigation')
      doc.body.append(root)
    }
    root.className = classes.group || ''
    root.replaceChildren()

    if (options.leading)
      root.append(buildOrb(options.leading, 'leading'))

    const search = options.search || {}
    const searchHref = sitePath(search.href, search.path || '/search')
    const pill = doc.createElement('a')
    pill.href = searchHref
    pill.setAttribute('data-search-bar-pill', '')
    pill.setAttribute('aria-label', search.accessibilityLabel || search.placeholder || 'Search')
    if (classes.pill) pill.className = classes.pill
    pill.append(iconSpan(search.icon || 'i-hugeicons-search-01', 'S'))
    const label = doc.createElement('span')
    label.setAttribute('data-search-bar-placeholder', '')
    label.textContent = search.placeholder || 'Search'
    pill.append(label)
    root.append(pill)

    root.append(buildOrb(options.trailing, 'trailing'))
  }

  return {
    update,
    dispose,
    get element() { return root },
  }
}
