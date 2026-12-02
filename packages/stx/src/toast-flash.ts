/**
 * Flash toasts: queue a toast on the server for the next page the browser
 * shows (stacksjs/stx#2328), so a form post that redirects can confirm.
 *
 * ```ts
 * import { withToast } from '@stacksjs/stx'
 *
 * return withToast(Response.redirect('/keys', 303), { type: 'success', title: 'Key created' })
 * ```
 *
 * The toasts ride in a short-lived `stx-toast` cookie that the client
 * runtime reads once, shows in the page's `<ToastOutlet />` and clears. Only
 * `type`, `title`, `message`, `duration` and `id` travel, and they are drawn
 * as text: a flash cannot carry markup or handlers.
 */

export interface FlashToast {
  type?: 'success' | 'error' | 'info' | 'warning'
  title?: string
  message?: string
  /** Milliseconds; 0 keeps it until dismissed. */
  duration?: number
  /** A semantic id: a toast with the same id replaces it. */
  id?: string
}

export const FLASH_TOAST_COOKIE = 'stx-toast'

/** Browsers cap a cookie near 4 KB; a flash is a sentence, not a payload. */
const MAX_COOKIE_VALUE = 3800

function clean(toast: FlashToast): FlashToast {
  const out: FlashToast = {}
  if (toast.type && ['success', 'error', 'info', 'warning'].includes(toast.type))
    out.type = toast.type
  if (typeof toast.title === 'string' && toast.title)
    out.title = toast.title
  if (typeof toast.message === 'string')
    out.message = toast.message
  if (typeof toast.duration === 'number' && Number.isFinite(toast.duration))
    out.duration = toast.duration
  if (typeof toast.id === 'string' && toast.id)
    out.id = toast.id
  return out
}

/**
 * The `Set-Cookie` value that queues `toasts` for the next page. Not
 * HttpOnly, because the browser's runtime reads it; it holds only the words
 * shown to the user.
 */
export function flashToast(toasts: FlashToast | FlashToast[], options: { secure?: boolean } = {}): string {
  const list = (Array.isArray(toasts) ? toasts : [toasts]).filter(t => t && typeof t === 'object').map(clean)
  const value = encodeURIComponent(JSON.stringify(list))
  if (value.length > MAX_COOKIE_VALUE)
    throw new RangeError(`flashToast: ${list.length} toast(s) encode to ${value.length} bytes, more than a cookie holds; keep a flash to a sentence or two`)
  return `${FLASH_TOAST_COOKIE}=${value}; Path=/; Max-Age=60; SameSite=Lax${options.secure ? '; Secure' : ''}`
}

/** `response` with `toasts` queued for the next page (a new Response; headers copied). */
export function withToast(response: Response, toasts: FlashToast | FlashToast[], options: { secure?: boolean } = {}): Response {
  const headers = new Headers(response.headers)
  headers.append('Set-Cookie', flashToast(toasts, options))
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers })
}
