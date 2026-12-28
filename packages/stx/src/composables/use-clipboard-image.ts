export interface ClipboardImageResult {
  copied: boolean
  method: 'craft-native' | 'web-clipboard' | 'unsupported'
}

export interface ClipboardImageControls {
  copyPng: (input: Blob | string) => Promise<ClipboardImageResult>
  isSupported: () => boolean
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onloadend = () => resolve(typeof reader.result === 'string' ? reader.result : '')
    reader.onerror = () => reject(reader.error ?? new Error('Failed to encode image blob'))
    reader.readAsDataURL(blob)
  })
}

function base64ToBlob(raw: string): Blob {
  const cleaned = raw.replace(/^data:image\/[^;]+;base64,/, '')
  const binary = atob(cleaned)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return new Blob([bytes], { type: 'image/png' })
}

/**
 * Cross-platform PNG clipboard image copy composable for Web + native Craft (iOS/Android/macOS).
 * Prefers `window.craft.clipboard.writeImage(base64Png)` when running inside a native Craft host,
 * falling back cleanly to the Web Clipboard API `ClipboardItem` on browsers.
 */
export function useClipboardImage(): ClipboardImageControls {
  const nativeWriteImage = (): ((imageBase64: string) => Promise<boolean> | boolean) | undefined => {
    const craft = (globalThis as { craft?: { clipboard?: { writeImage?: (data: string) => Promise<boolean> | boolean } } }).craft
    return typeof craft?.clipboard?.writeImage === 'function' ? craft.clipboard.writeImage.bind(craft.clipboard) : undefined
  }

  function isSupported(): boolean {
    if (nativeWriteImage()) return true
    return typeof navigator !== 'undefined'
      && typeof navigator.clipboard?.write === 'function'
      && typeof (globalThis as { ClipboardItem?: unknown }).ClipboardItem === 'function'
  }

  async function copyPng(input: Blob | string): Promise<ClipboardImageResult> {
    const writeNative = nativeWriteImage()
    if (writeNative) {
      try {
        const base64 = typeof input === 'string' ? input : await blobToBase64(input)
        const ok = await writeNative(base64)
        return { copied: Boolean(ok), method: 'craft-native' }
      }
      catch {
        return { copied: false, method: 'craft-native' }
      }
    }

    const ClipboardItemCtor = (globalThis as { ClipboardItem?: new (items: Record<string, Blob>) => unknown }).ClipboardItem
    if (typeof navigator !== 'undefined' && typeof navigator.clipboard?.write === 'function' && typeof ClipboardItemCtor === 'function') {
      try {
        const blob = typeof input === 'string' ? base64ToBlob(input) : input
        await navigator.clipboard.write([new ClipboardItemCtor({ 'image/png': blob }) as ClipboardItem])
        return { copied: true, method: 'web-clipboard' }
      }
      catch {
        return { copied: false, method: 'web-clipboard' }
      }
    }

    return { copied: false, method: 'unsupported' }
  }

  return { copyPng, isSupported }
}
