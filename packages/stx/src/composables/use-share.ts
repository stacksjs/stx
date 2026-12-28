export interface SharePayload {
  title?: string
  text?: string
  url?: string
  /** Optional PNG/JPEG Blob or File to share on supporting Web Share Level 2 / Craft native hosts. */
  image?: Blob | File | null
  /** Filename used when wrapping a Blob into a File or downloading as fallback. */
  filename?: string
}

export type ShareOutcome = 'native' | 'web-share' | 'clipboard' | 'downloaded' | 'cancelled' | 'unsupported'

export interface ShareControls {
  /** Whether a native Craft share sheet or Web Share API is available. */
  readonly supported: boolean
  /** Present the native Craft or browser OS share sheet, falling back cleanly to clipboard copy. */
  share: (payload: SharePayload) => Promise<ShareOutcome>
  /** Copy a PNG image blob directly to the system clipboard when supported. */
  copyImage: (blob: Blob) => Promise<boolean>
  /** Build a pre-filled social platform intent URL for X, Bluesky, Reddit, or WhatsApp. */
  intentUrl: (platform: 'x' | 'bluesky' | 'reddit' | 'whatsapp', payload: Pick<SharePayload, 'title' | 'text' | 'url'>) => string
}

interface CraftShareBridge {
  craft?: {
    share?: {
      present?: (payload: { title?: string, text?: string, url?: string, imageBase64?: string, filename?: string }) => Promise<boolean> | boolean
    }
  }
}

async function blobToBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer())
  let binary = ''
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk))
  }
  return typeof btoa === 'function' ? btoa(binary) : Buffer.from(bytes).toString('base64')
}

/**
 * Cross-platform sharing composable for STX web and native Craft screens.
 * Uses `globalThis.craft.share.present` on native iOS/macOS/Android hosts,
 * Web Share API (Level 2 files when supported) in browsers, and graceful
 * clipboard/download fallbacks everywhere else.
 */
export function useShare(): ShareControls {
  const craftShare = () => (globalThis as unknown as CraftShareBridge).craft?.share
  const hasWebShare = () => typeof navigator !== 'undefined' && typeof navigator.share === 'function'

  function intentUrl(platform: 'x' | 'bluesky' | 'reddit' | 'whatsapp', payload: Pick<SharePayload, 'title' | 'text' | 'url'>): string {
    const text = (payload.text ?? payload.title ?? '').trim()
    const url = (payload.url ?? '').trim()
    const combined = [text, url].filter(Boolean).join(' ')
    if (platform === 'x') {
      const q = new URLSearchParams()
      if (text) q.set('text', text)
      if (url) q.set('url', url)
      return `https://twitter.com/intent/tweet?${q.toString()}`
    }
    if (platform === 'bluesky') {
      return `https://bsky.app/intent/compose?text=${encodeURIComponent(combined)}`
    }
    if (platform === 'reddit') {
      const q = new URLSearchParams()
      if (url) q.set('url', url)
      if (payload.title || text) q.set('title', payload.title || text)
      return `https://www.reddit.com/submit?${q.toString()}`
    }
    return `https://wa.me/?text=${encodeURIComponent(combined)}`
  }

  async function copyImage(blob: Blob): Promise<boolean> {
    if (typeof navigator === 'undefined' || !navigator.clipboard || typeof navigator.clipboard.write !== 'function') return false
    const ItemCtor = (globalThis as unknown as { ClipboardItem?: new (items: Record<string, Blob>) => ClipboardItem }).ClipboardItem
    if (!ItemCtor) return false
    try {
      await navigator.clipboard.write([new ItemCtor({ [blob.type || 'image/png']: blob })])
      return true
    }
    catch {
      return false
    }
  }

  async function share(payload: SharePayload): Promise<ShareOutcome> {
    const filename = payload.filename || 'share-card.png'
    const native = craftShare()
    if (native?.present) {
      try {
        const imageBase64 = payload.image ? await blobToBase64(payload.image) : undefined
        const ok = await native.present({ title: payload.title, text: payload.text, url: payload.url, imageBase64, filename })
        return ok === false ? 'cancelled' : 'native'
      }
      catch { /* fall through to Web Share / clipboard */ }
    }

    if (hasWebShare()) {
      try {
        const data: ShareData = {}
        if (payload.title) data.title = payload.title
        if (payload.text) data.text = payload.text
        if (payload.url) data.url = payload.url
        if (payload.image && typeof File !== 'undefined') {
          const file = payload.image instanceof File
            ? payload.image
            : new File([payload.image], filename, { type: payload.image.type || 'image/png' })
          if (typeof navigator.canShare === 'function' && navigator.canShare({ files: [file] })) {
            data.files = [file]
          }
        }
        await navigator.share(data)
        return 'web-share'
      }
      catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return 'cancelled'
      }
    }

    const fallbackText = [payload.text ?? payload.title, payload.url].filter(Boolean).join('\n')
    if (fallbackText && typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      try {
        await navigator.clipboard.writeText(fallbackText)
        return 'clipboard'
      }
      catch { /* continue */ }
    }

    return 'unsupported'
  }

  return {
    get supported(): boolean {
      return !!(craftShare()?.present || hasWebShare())
    },
    share,
    copyImage,
    intentUrl,
  }
}
