/**
 * useShare - share sheet for the web and for native Craft hosts
 *
 * Presents `craft.share.present` on Craft iOS/macOS/Android hosts and the Web
 * Share API in browsers.
 *
 * @example
 * ```ts
 * const { share, shareOrCopy, canShare, copyImage, intentUrl } = useShare()
 *
 * // Share text
 * await share({ title: 'Check this out!', text: 'Amazing content', url: 'https://example.com' })
 *
 * // Share files, when the device takes them
 * if (canShare({ files: [pdfFile] })) {
 *   await share({ files: [pdfFile] })
 * }
 *
 * // Share an image, copying the text where there is no share sheet
 * const outcome = await shareOrCopy({ text: 'My score', image: cardBlob })
 *
 * // Link to a pre-filled post
 * const href = intentUrl('bluesky', { text: 'My score', url: 'https://example.com' })
 * ```
 */

export interface ShareData {
  /** Title of the shared content */
  title?: string
  /** Text/description to share */
  text?: string
  /** URL to share */
  url?: string
  /** Files to share (images, documents, etc.) */
  files?: File[]
}

export interface SharePayload extends ShareData {
  /** Optional PNG/JPEG Blob or File to share on supporting Web Share Level 2 / Craft native hosts. */
  image?: Blob | File | null
  /** Filename used when wrapping an image Blob into a File. */
  filename?: string
}

export interface ShareResult {
  /** Whether the share was successful */
  success: boolean
  /** Error if share failed */
  error?: Error
  /** Whether user cancelled the share */
  cancelled?: boolean
}

export type ShareOutcome = 'native' | 'web-share' | 'clipboard' | 'cancelled' | 'unsupported'

export type SharePlatform = 'x' | 'bluesky' | 'reddit' | 'whatsapp'

export interface ShareControls {
  /** Whether a native Craft share sheet or Web Share API is available. */
  readonly supported: boolean
  /** Present the native Craft or browser share sheet, copying the text and URL when there is none, and say which happened. */
  shareOrCopy: (payload: SharePayload) => Promise<ShareOutcome>
  /** Copy a PNG image blob directly to the system clipboard when supported. */
  copyImage: (blob: Blob) => Promise<boolean>
  /** Build a pre-filled social platform intent URL for X, Bluesky, Reddit, or WhatsApp. */
  intentUrl: (platform: SharePlatform, payload: Pick<SharePayload, 'title' | 'text' | 'url'>) => string
}

export interface ShareRef extends ShareControls {
  /** Check if a native Craft share sheet or Web Share API is available */
  isSupported: () => boolean
  /** Check if file sharing is supported */
  isFileShareSupported: () => boolean
  /** Check if specific data can be shared */
  canShare: (data?: SharePayload) => boolean
  /** Share content using native dialog */
  share: (data: SharePayload) => Promise<ShareResult>
}

interface CraftShareBridge {
  craft?: {
    share?: {
      present?: (payload: { title?: string, text?: string, url?: string, imageBase64?: string, filename?: string }) => Promise<boolean> | boolean
    }
  }
}

type PresentResult = { via: 'native' | 'web-share' | 'cancelled' } | { error: Error }

function craftShare() {
  return (globalThis as unknown as CraftShareBridge).craft?.share
}

function isWebShareSupported(): boolean {
  return typeof navigator !== 'undefined' && typeof navigator.share === 'function'
}

function isShareSupported(): boolean {
  return !!craftShare()?.present || isWebShareSupported()
}

function isFileShareSupported(): boolean {
  return typeof navigator !== 'undefined' && typeof navigator.canShare === 'function'
}

function canShareFiles(files: File[]): boolean {
  if (!isWebShareSupported() || !isFileShareSupported())
    return false
  try {
    return navigator.canShare({ files })
  }
  catch {
    return false
  }
}

const DEFAULT_FILENAME = 'share-card.png'

function toFile(image: Blob | File, filename = DEFAULT_FILENAME): File {
  return image instanceof File ? image : new File([image], filename, { type: image.type || 'image/png' })
}

function toError(err: unknown): Error {
  return err instanceof Error ? err : new Error(String(err))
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
 * Share composable for STX web and native Craft screens
 */
export function useShare(): ShareRef {
  function intentUrl(platform: SharePlatform, payload: Pick<SharePayload, 'title' | 'text' | 'url'>): string {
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

  const canShare = (data?: SharePayload): boolean => {
    if (!isShareSupported())
      return false
    if (!data)
      return true
    if (data.files?.length)
      return canShareFiles(data.files)
    if (data.title || data.text || data.url)
      return true
    if (!data.image)
      return false
    return !!craftShare()?.present || canShareFiles([toFile(data.image, data.filename)])
  }

  // The one place that opens a share sheet. The Craft bridge carries a single
  // image and no other files, so a payload with files goes to the browser.
  async function present(payload: SharePayload): Promise<PresentResult> {
    const native = craftShare()
    if (native?.present && !payload.files?.length) {
      try {
        const shared = await native.present({
          title: payload.title,
          text: payload.text,
          url: payload.url,
          imageBase64: payload.image ? await blobToBase64(payload.image) : undefined,
          filename: payload.filename || DEFAULT_FILENAME,
        })
        return { via: shared === false ? 'cancelled' : 'native' }
      }
      catch (err) {
        if (!isWebShareSupported())
          return { error: toError(err) }
      }
    }

    if (!isWebShareSupported())
      return { error: new Error('Web Share API is not supported') }

    const data: globalThis.ShareData = {}
    if (payload.title)
      data.title = payload.title
    if (payload.text)
      data.text = payload.text
    if (payload.url)
      data.url = payload.url
    if (payload.files?.length) {
      data.files = payload.files
    }
    else if (payload.image) {
      const files = [toFile(payload.image, payload.filename)]
      if (canShareFiles(files))
        data.files = files
    }

    try {
      await navigator.share(data)
      return { via: 'web-share' }
    }
    catch (err) {
      const error = toError(err)
      return error.name === 'AbortError' ? { via: 'cancelled' } : { error }
    }
  }

  const share = async (data: SharePayload): Promise<ShareResult> => {
    if (!isShareSupported())
      return { success: false, error: new Error('Web Share API is not supported') }

    if (!data.title && !data.text && !data.url && !data.image && !data.files?.length)
      return { success: false, error: new Error('Share data must include at least one of: title, text, url, image, or files') }

    if (!canShare(data))
      return { success: false, error: new Error('This content cannot be shared on this device') }

    const result = await present(data)
    if ('error' in result)
      return { success: false, error: result.error }
    return result.via === 'cancelled' ? { success: false, cancelled: true } : { success: true }
  }

  const shareOrCopy = async (payload: SharePayload): Promise<ShareOutcome> => {
    if (canShare(payload)) {
      const result = await present(payload)
      if ('via' in result)
        return result.via
    }

    const text = [payload.text ?? payload.title, payload.url].filter(Boolean).join('\n')
    if (text && typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      try {
        await navigator.clipboard.writeText(text)
        return 'clipboard'
      }
      catch { /* nothing left to try */ }
    }

    return 'unsupported'
  }

  return {
    get supported(): boolean {
      return isShareSupported()
    },
    isSupported: isShareSupported,
    isFileShareSupported,
    canShare,
    share,
    shareOrCopy,
    copyImage,
    intentUrl,
  }
}

/**
 * Simple share helper
 */
export async function share(data: ShareData): Promise<ShareResult> {
  return useShare().share(data)
}

/**
 * Share a URL with optional title and text
 */
export async function shareURL(
  url: string,
  title?: string,
  text?: string
): Promise<ShareResult> {
  return share({ url, title, text })
}

/**
 * Share text content
 */
export async function shareText(text: string, title?: string): Promise<ShareResult> {
  return share({ text, title })
}

/**
 * Share files
 */
export async function shareFiles(
  files: File[],
  title?: string,
  text?: string
): Promise<ShareResult> {
  return share({ files, title, text })
}

/**
 * Create a shareable file from a blob
 */
export function createShareableFile(
  blob: Blob,
  filename: string,
  mimeType?: string
): File {
  return new File([blob], filename, { type: mimeType || blob.type })
}

/**
 * Share current page
 */
export async function shareCurrentPage(text?: string): Promise<ShareResult> {
  if (typeof document === 'undefined' || typeof location === 'undefined') {
    return { success: false, error: new Error('Not in browser environment') }
  }

  return share({
    title: document.title,
    url: location.href,
    text,
  })
}

/**
 * Copy to clipboard as fallback when share is not supported
 */
export async function shareWithFallback(
  data: ShareData,
  fallbackMessage?: string
): Promise<ShareResult & { usedFallback?: boolean }> {
  const sharer = useShare()

  // Try native share first
  if (sharer.isSupported() && sharer.canShare(data)) {
    const result = await sharer.share(data)
    if (result.success || result.cancelled) {
      return result
    }
  }

  // Fallback to clipboard
  const textToCopy = data.url || data.text || data.title || ''
  if (!textToCopy) {
    return { success: false, error: new Error('Nothing to copy') }
  }

  try {
    await navigator.clipboard.writeText(textToCopy)
    if (fallbackMessage) {
      alert(fallbackMessage)
    }
    return { success: true, usedFallback: true }
  }
catch (err) {
    return {
      success: false,
      error: err instanceof Error ? err : new Error(String(err)),
      usedFallback: true,
    }
  }
}
