import { afterEach, describe, expect, it } from 'bun:test'
import { getBatteryLevel, hasBattery, isCharging, useBattery } from '../../src/composables/use-battery'
import { broadcast, isBroadcastChannelSupported, useBroadcastChannel } from '../../src/composables/use-broadcast-channel'
import { useChannel } from '../../src/composables/use-channel'
import { isDeviceMotionSupported, isDeviceOrientationSupported, requestMotionPermission, requestOrientationPermission, useDeviceMotion, useDeviceOrientation, useParallax } from '../../src/composables/use-device-orientation'
import { isEventSourceSupported, useEventSource, useSSE } from '../../src/composables/use-event-source'
import { hexToHsl, hexToRgb, isEyeDropperSupported, pickColor, useColorHistory, useEyeDropper } from '../../src/composables/use-eye-dropper'
import { isInFullscreen, toggleFullscreen, useFullscreen } from '../../src/composables/use-fullscreen'
import { calculateDistance, getCurrentPosition, useGeolocation, useGeolocationWatch } from '../../src/composables/use-geolocation'
import { useAutoLogout, useIdle, useIdleState, useLastActive } from '../../src/composables/use-idle'
import { useElementVisibility, useInfiniteScroll, useIntersectionObserver, useIntersectionObserverMultiple, useLazyLoad } from '../../src/composables/use-intersection-observer'
import { shortcuts, useHotkey, useKeyboard, useKeyPressed, useKeySequence } from '../../src/composables/use-keyboard'
import { breakpoints, useBreakpoint, useIsDesktop, useIsMobile, useIsTablet, useMediaQuery, usePreferredContrast, usePreferredDark, usePreferredLight, usePreferredReducedMotion } from '../../src/composables/use-media-query'
import { useMeta } from '../../src/composables/use-meta'
import { useMouse, useMouseInElement, usePointer } from '../../src/composables/use-mouse'
import { isMutationObserverSupported, useAttributeObserver, useChildListObserver, useMutationObserver, useTextObserver } from '../../src/composables/use-mutation-observer'
import { useNetwork, useOnline } from '../../src/composables/use-network'
import { canNotify, notifications, notify, requestNotificationPermission, useNotification } from '../../src/composables/use-notification'
import { hasCameraPermission, hasGeolocationPermission, hasMicrophonePermission, hasNotificationPermission, isPermissionGranted, permissionGroups, requestMediaPermissions, usePermission, usePermissions } from '../../src/composables/use-permissions'
import { hasResizeObserver, useElementSize, useResizeObserver, useResizeObserverMultiple } from '../../src/composables/use-resize-observer'
import { createShareableFile, share, shareCurrentPage, shareFiles, shareText, shareURL, shareWithFallback, useShare } from '../../src/composables/use-share'
import { useCopySelection, useElementTextSelection, useSelectionPopup, useTextSelection } from '../../src/composables/use-text-selection'
import { isWakeLockSupported, useAutoWakeLock, useConditionalWakeLock, useWakeLock } from '../../src/composables/use-wake-lock'
import { useFavicon, useScroll, useTitle, useVisibility, useWindowSize } from '../../src/composables/use-window'

const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))

/** Lightweight EventTarget compatible with very-happy-dom Event instances. */
class SimpleEventTarget {
  private listeners = new Map<string, Set<EventListener>>()

  addEventListener(type: string, listener: EventListenerOrEventListenerObject | null): void {
    if (!listener || typeof listener !== 'function')
      return
    let set = this.listeners.get(type)
    if (!set) {
      set = new Set()
      this.listeners.set(type, set)
    }
    set.add(listener)
  }

  removeEventListener(type: string, listener: EventListenerOrEventListenerObject | null): void {
    if (!listener || typeof listener !== 'function')
      return
    this.listeners.get(type)?.delete(listener)
  }

  dispatchEvent(event: Event): boolean {
    const set = this.listeners.get(event.type)
    if (set) {
      for (const fn of set)
        fn(event)
    }
    return true
  }
}

function makeKeyEvent(
  type: 'keydown' | 'keyup',
  init: {
    key: string
    code?: string
    ctrlKey?: boolean
    altKey?: boolean
    shiftKey?: boolean
    metaKey?: boolean
    repeat?: boolean
    cancelable?: boolean
  },
): KeyboardEvent {
  const ev = new Event(type, { bubbles: true, cancelable: init.cancelable ?? true })
  return Object.assign(ev, {
    key: init.key,
    code: init.code ?? '',
    ctrlKey: init.ctrlKey ?? false,
    altKey: init.altKey ?? false,
    shiftKey: init.shiftKey ?? false,
    metaKey: init.metaKey ?? false,
    repeat: init.repeat ?? false,
  }) as unknown as KeyboardEvent
}

function makeMouseEvent(
  type: string,
  init: {
    clientX?: number
    clientY?: number
    pageX?: number
    pageY?: number
    movementX?: number
    movementY?: number
    buttons?: number
  } = {},
): MouseEvent {
  const ev = new Event(type, { bubbles: true, cancelable: true })
  return Object.assign(ev, {
    clientX: init.clientX ?? 0,
    clientY: init.clientY ?? 0,
    pageX: init.pageX ?? init.clientX ?? 0,
    pageY: init.pageY ?? init.clientY ?? 0,
    movementX: init.movementX ?? 0,
    movementY: init.movementY ?? 0,
    buttons: init.buttons ?? 0,
  }) as unknown as MouseEvent
}

/**
 * Safely override an own or inherited property on an object and return a restorer.
 * When `deleteProp` is true, deletes the property from `obj` if present.
 */
function patchProp(target: object, key: string, value: unknown, deleteProp = false): () => void {
  const hadOwn = Object.prototype.hasOwnProperty.call(target, key)
  const prevDescriptor = Object.getOwnPropertyDescriptor(target, key)

  if (deleteProp) {
    try {
      delete (target as Record<string, unknown>)[key]
    }
    catch {
      Object.defineProperty(target, key, { value: undefined, configurable: true, writable: true })
    }
  }
  else {
    Object.defineProperty(target, key, {
      value,
      configurable: true,
      writable: true,
      enumerable: true,
    })
  }

  return () => {
    if (hadOwn && prevDescriptor) {
      Object.defineProperty(target, key, prevDescriptor)
    }
    else {
      try {
        delete (target as Record<string, unknown>)[key]
      }
      catch {
        // Ignore non-configurable inherited properties
      }
    }
  }
}

const restorers: Array<() => void> = []

function trackRestore(fn: () => void): void {
  restorers.push(fn)
}

afterEach(() => {
  while (restorers.length > 0) {
    const restore = restorers.pop()
    restore?.()
  }
  document.body.innerHTML = ''
  document.head.innerHTML = ''
  document.title = ''
})

describe('use-keyboard composables', () => {
  it('tracks pressed keys, modifiers, blur reset, and stops cleanly', () => {
    const target = document.createElement('div')
    const kb = useKeyboard({ target })
    const states: number[] = []
    const unsub = kb.subscribe(s => states.push(s.pressed.size))

    expect(kb.isPressed('a')).toBe(false)

    target.dispatchEvent(makeKeyEvent('keydown', { key: 'A', code: 'KeyA', ctrlKey: true }))
    expect(kb.isPressed('a')).toBe(true)
    expect(kb.isPressed('keya')).toBe(true)
    expect(kb.get().ctrl).toBe(true)
    expect(kb.get().lastKey).toBe('A')

    target.dispatchEvent(makeKeyEvent('keyup', { key: 'A', code: 'KeyA', ctrlKey: false }))
    expect(kb.isPressed('a')).toBe(false)

    // Press again then fire window blur to clear pressed set
    target.dispatchEvent(makeKeyEvent('keydown', { key: 'Shift', code: 'ShiftLeft', shiftKey: true }))
    expect(kb.get().pressed.size).toBeGreaterThan(0)
    window.dispatchEvent(new Event('blur'))
    expect(kb.get().pressed.size).toBe(0)
    expect(kb.get().shift).toBe(false)

    unsub()
    kb.stop()
    expect(states.length).toBeGreaterThanOrEqual(4)
  })

  it('matches hotkeys with modifiers, aliases, repeat/input guards, and keyup mode', () => {
    const target = document.createElement('div')
    let hits = 0
    const stop = useHotkey(['ctrl+s', 'esc'], () => {
      hits++
    }, { target, stopPropagation: true })

    // Non-matching key
    target.dispatchEvent(makeKeyEvent('keydown', { key: 'x', code: 'KeyX' }))
    expect(hits).toBe(0)

    // Matching ctrl+s
    const ev = makeKeyEvent('keydown', { key: 's', code: 'KeyS', ctrlKey: true, cancelable: true })
    target.dispatchEvent(ev)
    expect(hits).toBe(1)
    expect(ev.defaultPrevented).toBe(true)

    // Repeat is ignored by default
    target.dispatchEvent(makeKeyEvent('keydown', { key: 's', code: 'KeyS', ctrlKey: true, repeat: true }))
    expect(hits).toBe(1)

    // Escape alias matches
    target.dispatchEvent(makeKeyEvent('keydown', { key: 'Escape', code: 'Escape' }))
    expect(hits).toBe(2)

    // Input focused ignores hotkey when ignoreInputs=true
    const input = document.createElement('input')
    document.body.appendChild(input)
    input.focus()
    target.dispatchEvent(makeKeyEvent('keydown', { key: 'Escape', code: 'Escape' }))
    expect(hits).toBe(2)
    input.blur()

    stop()
    target.dispatchEvent(makeKeyEvent('keydown', { key: 'Escape', code: 'Escape' }))
    expect(hits).toBe(2)

    // Null target returns no-op cleanup
    expect(() => useHotkey('ctrl+a', () => {}, { target: null })()).not.toThrow()
    expect(shortcuts.save).toBe('ctrl+s')
    expect(shortcuts.saveMac).toBe('meta+s')
  })

  it('tracks single key pressed state and key sequences', () => {
    const target = document.createElement('div')
    const space = useKeyPressed('space', { target })
    const transitions: boolean[] = []
    const unsub = space.subscribe(val => transitions.push(val))

    target.dispatchEvent(makeKeyEvent('keydown', { key: ' ', code: 'Space' }))
    target.dispatchEvent(makeKeyEvent('keydown', { key: ' ', code: 'Space' }))
    target.dispatchEvent(makeKeyEvent('keyup', { key: ' ', code: 'Space' }))

    expect(transitions).toEqual([false, true, false])
    unsub()

    let seqMatched = 0
    const stopSeq = useKeySequence(['ArrowUp', 'ArrowDown', 'a'], () => {
      seqMatched++
    }, { target, timeout: 1000 })

    target.dispatchEvent(makeKeyEvent('keydown', { key: 'x' }))
    target.dispatchEvent(makeKeyEvent('keydown', { key: 'ArrowUp' }))
    target.dispatchEvent(makeKeyEvent('keydown', { key: 'ArrowDown' }))
    target.dispatchEvent(makeKeyEvent('keydown', { key: 'A' }))
    expect(seqMatched).toBe(1)
    stopSeq()

    expect(() => useKeySequence(['a'], () => {}, { target: null })()).not.toThrow()
  })
})

describe('use-idle composables', () => {
  it('transitions to idle after timeout, resets on activity, and stops cleanly on unsubscribe', async () => {
    const target = document.createElement('div')
    let idleCalls = 0
    let activeCalls = 0

    const idle = useIdle({
      timeout: 30,
      events: ['mousedown'],
      listenTo: target,
      onIdle: () => { idleCalls++ },
      onActive: () => { activeCalls++ },
    })
    const unsub = idle.subscribe(() => {})

    try {
      expect(idle.isIdle()).toBe(false)
      await wait(50)
      expect(idle.isIdle()).toBe(true)
      expect(idleCalls).toBe(1)

      // Activity brings user back to active
      target.dispatchEvent(new Event('mousedown'))
      expect(idle.isIdle()).toBe(false)
      expect(activeCalls).toBe(1)

      // Manual reset keeps user active
      idle.reset()
      expect(idle.get().idleTime).toBe(0)
    }
    finally {
      unsub()
    }
  })

  it('supports useIdleState, useLastActive, and useAutoLogout', async () => {
    const idleState = useIdleState(30)
    const unsubState = idleState.subscribe(() => {})
    const lastActive = useLastActive()
    const unsubLast = lastActive.subscribe(() => {})

    let warned = 0
    let loggedOut = 0
    const autoLogout = useAutoLogout(50, () => {
      loggedOut++
    }, {
      warningTime: 20,
      onWarning: () => { warned++ },
    })
    const unsubLogout = autoLogout.subscribe(() => {})

    let noWarnLoggedOut = 0
    const autoLogoutNoWarn = useAutoLogout(50, () => {
      noWarnLoggedOut++
    }, { warningTime: 30 })
    const unsubNoWarn = autoLogoutNoWarn.subscribe(() => {})

    const infiniteIdle = useIdle({ timeout: Number.POSITIVE_INFINITY })
    const unsubInf = infiniteIdle.subscribe(() => {})

    try {
      expect(idleState.get()).toBe(false)
      expect(lastActive.get()).toBeGreaterThan(0)
      await wait(40)
      // Non-finite timeout never overflows setTimeout to 1ms
      expect(infiniteIdle.isIdle()).toBe(false)
      expect(idleState.get()).toBe(true)
      expect(warned).toBeGreaterThanOrEqual(1)
      // Reset cancels both warning interval and no-warning logout timer cleanly
      autoLogout.reset()
      autoLogoutNoWarn.reset()
      await wait(45)
      expect(loggedOut).toBe(0)
      expect(noWarnLoggedOut).toBe(0)
    }
    finally {
      unsubState()
      unsubLast()
      unsubLogout()
      unsubNoWarn()
      unsubInf()
    }
  })
})

describe('use-mouse composables', () => {
  it('tracks mouse move/down/up/enter/leave and resetOnLeave', () => {
    const target = document.createElement('div')
    const mouse = useMouse({ target, resetOnLeave: true })
    const unsub = mouse.subscribe(() => {})

    try {
      target.dispatchEvent(makeMouseEvent('mousemove', { clientX: 40, clientY: 60, buttons: 1 }))
      expect(mouse.get().clientX).toBe(40)
      expect(mouse.get().clientY).toBe(60)
      expect(mouse.get().isPressed).toBe(true)
      expect(mouse.get().isInside).toBe(true)

      target.dispatchEvent(makeMouseEvent('mouseup', { buttons: 0 }))
      expect(mouse.get().isPressed).toBe(false)

      target.dispatchEvent(makeMouseEvent('mousedown', { buttons: 2 }))
      expect(mouse.get().isPressed).toBe(true)
      expect(mouse.get().buttons).toBe(2)

      target.dispatchEvent(new Event('mouseleave'))
      expect(mouse.get().isInside).toBe(false)
      expect(mouse.get().clientX).toBe(0)
      expect(mouse.get().clientY).toBe(0)
    }
    finally {
      unsub()
      mouse.stop()
    }
  })

  it('tracks element-relative coordinates in useMouseInElement and pointer events in usePointer', () => {
    const el = document.createElement('div')
    el.getBoundingClientRect = () => ({
      left: 100,
      top: 50,
      width: 200,
      height: 100,
      right: 300,
      bottom: 150,
      x: 100,
      y: 50,
      toJSON: () => ({}),
    }) as DOMRect

    const inEl = useMouseInElement(() => el)
    const unsubEl = inEl.subscribe(() => {})

    const ptrTarget = document.createElement('div')
    const ptr = usePointer({ target: ptrTarget })
    const unsubPtr = ptr.subscribe(() => {})

    try {
      window.dispatchEvent(makeMouseEvent('mousemove', { clientX: 150, clientY: 90 }))
      expect(inEl.get().elementX).toBe(50)
      expect(inEl.get().elementY).toBe(40)
      expect(inEl.get().isOutside).toBe(false)
      expect(inEl.get().isInside).toBe(true)

      window.dispatchEvent(makeMouseEvent('mousemove', { clientX: 10, clientY: 10 }))
      expect(inEl.get().isOutside).toBe(true)

      const pointerMove = new Event('pointermove')
      Object.assign(pointerMove, {
        pageX: 12,
        pageY: 24,
        clientX: 12,
        clientY: 24,
        movementX: 3,
        movementY: 4,
        buttons: 1,
        pressure: 0.5,
      })
      ptrTarget.dispatchEvent(pointerMove)
      expect(ptr.get().x).toBe(12)
      expect(ptr.get().y).toBe(24)
      expect(ptr.get().isPressed).toBe(true)

      ptrTarget.dispatchEvent(new Event('pointerup'))
      expect(ptr.get().isPressed).toBe(false)
    }
    finally {
      unsubEl()
      inEl.stop()
      unsubPtr()
      ptr.stop()
    }
  })
})

describe('use-media-query composables', () => {
  it('handles missing window.matchMedia gracefully', () => {
    trackRestore(patchProp(window, 'matchMedia', undefined))

    const mq = useMediaQuery('(min-width: 768px)')
    const seen: boolean[] = []
    const unsub = mq.subscribe(v => seen.push(v))
    expect(mq.matches).toBe(false)
    expect(seen).toEqual([false])
    unsub()
  })

  it('tracks matchMedia changes, supports legacy addListener fallback, and exposes helpers', () => {
    let changeHandler: ((ev: MediaQueryListEvent) => void) | null = null
    const mql = {
      matches: true,
      media: '(prefers-color-scheme: dark)',
      addEventListener: (_type: string, fn: (ev: MediaQueryListEvent) => void) => {
        changeHandler = fn
      },
      removeEventListener: (_type: string, fn: (ev: MediaQueryListEvent) => void) => {
        if (changeHandler === fn)
          changeHandler = null
      },
    }

    trackRestore(patchProp(window, 'matchMedia', () => mql))

    const dark = usePreferredDark()
    const seen: boolean[] = []
    const unsub = dark.subscribe(v => seen.push(v))

    expect(dark.matches).toBe(true)
    expect(seen).toEqual([true])

    mql.matches = false
    changeHandler?.({ matches: false } as MediaQueryListEvent)
    expect(seen).toEqual([true, false])

    unsub()
    expect(changeHandler).toBeNull()

    // Smoke-test convenience helpers
    expect(breakpoints.md).toBe('(min-width: 768px)')
    expect(usePreferredLight().matches).toBe(false)
    expect(usePreferredReducedMotion().matches).toBe(false)
    expect(usePreferredContrast().matches).toBe(false)
    expect(useBreakpoint('lg').matches).toBe(false)
    expect(useIsMobile().matches).toBe(false)
    expect(useIsTablet().matches).toBe(false)
    expect(useIsDesktop().matches).toBe(false)
  })
})

describe('use-network composables', () => {
  it('tracks online/offline events, stxOffline reachability, and NetworkInformation changes', () => {
    const connTarget = new SimpleEventTarget() as SimpleEventTarget & {
      type: string
      effectiveType: '4g' | '2g'
      downlink: number
      rtt: number
      saveData: boolean
    }
    connTarget.type = 'wifi'
    connTarget.effectiveType = '4g'
    connTarget.downlink = 10
    connTarget.rtt = 50
    connTarget.saveData = false

    trackRestore(patchProp(navigator, 'connection', connTarget))
    trackRestore(patchProp(navigator, 'onLine', true))
    trackRestore(patchProp(window, 'stxOffline', { reachable: true }))

    const network = useNetwork()
    const online = useOnline()
    const seenOnline: boolean[] = []
    const unsubNet = network.subscribe(() => {})
    const unsubOnline = online.subscribe(v => seenOnline.push(v))

    expect(network.isOnline).toBe(true)
    expect(network.isOffline).toBe(false)
    expect(network.effectiveType).toBe('4g')
    expect(network.downlink).toBe(10)

    // Captive portal / unreachable server marks app offline
    ;(window as unknown as { stxOffline: { reachable: boolean } }).stxOffline.reachable = false
    window.dispatchEvent(new Event('stx:reachability'))
    expect(network.isOnline).toBe(false)
    expect(network.isOffline).toBe(true)
    expect(online.isOnline).toBe(false)

    // NetworkInformation change updates metrics
    ;(window as unknown as { stxOffline: { reachable: boolean } }).stxOffline.reachable = true
    connTarget.effectiveType = '2g'
    connTarget.saveData = true
    connTarget.dispatchEvent(new Event('change'))
    expect(network.isOnline).toBe(true)
    expect(network.effectiveType).toBe('2g')
    expect(network.saveData).toBe(true)

    unsubNet()
    unsubOnline()
    expect(seenOnline).toEqual([true, false, true])
  })
})

describe('use-window and use-meta composables', () => {
  it('tracks window resize, scroll helpers, visibility, title, and favicon', () => {
    const scrollCalls: unknown[][] = []
    trackRestore(patchProp(window, 'scrollTo', (...args: unknown[]) => {
      scrollCalls.push(args)
    }))

    const size = useWindowSize()
    const scroll = useScroll()
    const visibility = useVisibility()
    const unsubSize = size.subscribe(() => {})
    const unsubScroll = scroll.subscribe(() => {})
    const unsubVis = visibility.subscribe(() => {})

    trackRestore(patchProp(window, 'innerWidth', 1280))
    trackRestore(patchProp(window, 'innerHeight', 720))
    window.dispatchEvent(new Event('resize'))
    expect(size.width).toBe(1280)
    expect(size.height).toBe(720)

    scroll.scrollTo(10, 20)
    scroll.scrollTo({ top: 50 })
    scroll.scrollToTop()
    scroll.scrollToBottom()
    expect(scrollCalls.length).toBe(4)

    trackRestore(patchProp(document, 'visibilityState', 'hidden'))
    document.dispatchEvent(new Event('visibilitychange'))
    expect(visibility.isVisible).toBe(false)

    const title = useTitle('Initial Title')
    expect(title.value).toBe('Initial Title')
    title.value = 'Setter Title'
    expect(document.title).toBe('Setter Title')
    title.set('Method Title')
    expect(document.title).toBe('Method Title')

    const favicon = useFavicon('/fav.ico')
    expect(favicon.value).toContain('/fav.ico')
    favicon.set('/fav2.ico')
    expect(favicon.value).toContain('/fav2.ico')

    unsubSize()
    unsubScroll()
    unsubVis()
  })

  it('manages standard and Open Graph meta tags and handles SSR gracefully', () => {
    const meta = useMeta({
      title: 'Docs',
      description: 'STX docs',
      meta: { author: 'Chris' },
      og: { image: 'https://example.com/og.png', 'og:type': 'website' },
    })

    expect(document.title).toBe('Docs')
    expect(document.querySelector('meta[name="description"]')?.getAttribute('content')).toBe('STX docs')
    expect(document.querySelector('meta[name="author"]')?.getAttribute('content')).toBe('Chris')
    expect(document.querySelector('meta[property="og:image"]')?.getAttribute('content')).toBe('https://example.com/og.png')
    expect(document.querySelector('meta[property="og:type"]')?.getAttribute('content')).toBe('website')

    // Updates existing tags without creating duplicates
    meta.setMeta('description', 'Updated')
    expect(document.querySelectorAll('meta[name="description"]').length).toBe(1)
    expect(document.querySelector('meta[name="description"]')?.getAttribute('content')).toBe('Updated')

    meta.removeMeta('author')
    expect(document.querySelector('meta[name="author"]')).toBeNull()

    // SSR fallback
    const origDoc = globalThis.document
    Object.defineProperty(globalThis, 'document', { value: undefined, configurable: true, writable: true })
    try {
      const ssrMeta = useMeta({ title: 'Ignored' })
      expect(() => ssrMeta.setTitle('x')).not.toThrow()
      expect(() => ssrMeta.setMeta('a', 'b')).not.toThrow()
      expect(() => ssrMeta.setOgMeta('title', 'b')).not.toThrow()
      expect(() => ssrMeta.removeMeta('a')).not.toThrow()
    }
    finally {
      Object.defineProperty(globalThis, 'document', { value: origDoc, configurable: true, writable: true })
    }
  })
})

describe('use-text-selection composables', () => {
  it('tracks selection changes, element scoping, popup positioning, and clipboard formatting', async () => {
    const editor = document.createElement('div')
    editor.textContent = 'Hello\nWorld'
    document.body.appendChild(editor)

    let currentText = ''
    let containerNode: Node = editor
    let removedAll = 0
    const fakeRect = { left: 100, top: 80, width: 40, height: 20 } as DOMRect

    const fakeRange = {
      commonAncestorContainer: containerNode,
      cloneRange: () => fakeRange,
      getClientRects: () => [fakeRect] as unknown as DOMRectList,
    } as unknown as Range

    const fakeSelection = {
      get rangeCount() { return currentText ? 1 : 0 },
      get isCollapsed() { return currentText.length === 0 },
      toString: () => currentText,
      getRangeAt: () => {
        ;(fakeRange as unknown as { commonAncestorContainer: Node }).commonAncestorContainer = containerNode
        return fakeRange
      },
      removeAllRanges: () => {
        removedAll++
        currentText = ''
      },
      addRange: () => {},
    } as unknown as Selection

    const copied: string[] = []
    trackRestore(patchProp(window, 'getSelection', () => fakeSelection))
    trackRestore(patchProp(navigator, 'clipboard', {
      writeText: async (text: string) => {
        copied.push(text)
      },
    }))

    let selectedEvents = 0
    let clearedEvents = 0
    let popupShown = false
    let popupHidden = false
    let popupPos: { x: number, y: number } | null = null

    const sel = useTextSelection({
      onSelect: () => { selectedEvents++ },
      onClear: () => { clearedEvents++ },
    })
    const elemSel = useElementTextSelection(editor)
    const popup = useSelectionPopup({
      minLength: 3,
      onShow: (_text, pos) => {
        popupShown = true
        popupPos = pos
      },
      onHide: () => { popupHidden = true },
    })
    const copySel = useCopySelection()

    const unsubSel = sel.subscribe(() => {})
    const unsubElem = elemSel.subscribe(() => {})
    const unsubPopup = popup.subscribe(() => {})
    const unsubCopy = copySel.subscribe(() => {})

    try {
      // Nothing selected yet -> copy returns false
      expect(await copySel.copy()).toBe(false)

      // Select text inside editor
      currentText = 'Hello\nWorld'
      containerNode = editor
      document.dispatchEvent(new Event('selectionchange'))

      expect(sel.getText()).toBe('Hello\nWorld')
      expect(sel.getRects().length).toBe(1)
      expect(elemSel.get()).toBe('Hello\nWorld')
      expect(selectedEvents).toBe(1)
      expect(popupShown).toBe(true)
      expect(popup.isShowing()).toBe(true)
      expect(popupPos).toEqual({ x: 120, y: 70 })

      expect(await copySel.copy()).toBe(true)
      expect(await copySel.copyAsMarkdown()).toBe(true)
      expect(await copySel.copyWithPrefix('Quote: ')).toBe(true)
      expect(await copySel.copyWithWrapper('`', '`')).toBe(true)
      expect(copied).toEqual([
        'Hello\nWorld',
        '> Hello\n> World',
        'Quote: Hello\nWorld',
        '`Hello\nWorld`',
      ])

      // Clear selection
      sel.clear()
      document.dispatchEvent(new Event('selectionchange'))
      expect(removedAll).toBe(1)
      expect(clearedEvents).toBe(1)
      expect(popupHidden).toBe(true)
      expect(popup.isShowing()).toBe(false)
      expect(elemSel.get()).toBe('')
    }
    finally {
      unsubSel()
      unsubElem()
      unsubPopup()
      unsubCopy()
    }
  })
})

describe('use-broadcast-channel composable', () => {
  it('handles unsupported BroadcastChannel safely', () => {
    trackRestore(patchProp(window, 'BroadcastChannel', undefined, true))
    expect(isBroadcastChannelSupported()).toBe(false)

    const ch = useBroadcastChannel('sync')
    expect(ch.isSupported()).toBe(false)
    expect(ch.get().channel).toBeNull()
    expect(() => ch.post({ a: 1 })).not.toThrow()
    expect(() => ch.close()).not.toThrow()
    expect(() => broadcast('sync', { a: 1 })).not.toThrow()
  })

  it('posts, receives messages and errors, and closes with mocked BroadcastChannel', () => {
    const instances: MockBC[] = []
    class MockBC {
      name: string
      onmessage: ((ev: MessageEvent) => void) | null = null
      onmessageerror: ((ev: MessageEvent) => void) | null = null
      posted: unknown[] = []
      closed = false

      constructor(name: string) {
        this.name = name
        instances.push(this)
      }

      postMessage(msg: unknown) {
        this.posted.push(msg)
      }

      close() {
        this.closed = true
      }
    }

    trackRestore(patchProp(window, 'BroadcastChannel', MockBC))
    trackRestore(patchProp(globalThis, 'BroadcastChannel', MockBC))

    expect(isBroadcastChannelSupported()).toBe(true)

    const received: unknown[] = []
    const errors: MessageEvent[] = []
    const ch = useBroadcastChannel<{ ok: boolean }>('app-sync', {
      onMessage: ev => received.push(ev.data),
      onError: ev => errors.push(ev),
    })

    ch.post({ ok: true })
    expect(instances[0].posted).toEqual([{ ok: true }])

    instances[0].onmessage?.(new MessageEvent('message', { data: { ok: false } }))
    expect(ch.get().lastMessage).toEqual({ ok: false })
    expect(received).toEqual([{ ok: false }])

    instances[0].onmessageerror?.(new MessageEvent('messageerror'))
    expect(ch.get().error).toBeInstanceOf(Error)
    expect(errors.length).toBe(1)

    ch.close()
    expect(ch.get().isClosed).toBe(true)
    expect(instances[0].closed).toBe(true)

    // One-shot broadcast helper
    broadcast('alerts', 'hello')
    expect(instances[1].name).toBe('alerts')
    expect(instances[1].posted).toEqual(['hello'])
    expect(instances[1].closed).toBe(true)
  })
})

describe('use-channel composable', () => {
  it('handles missing WebSocket safely and processes full ts-broadcasting protocol when mocked', () => {
    trackRestore(patchProp(globalThis, 'WebSocket', undefined))
    const noWs = useChannel('metrics')
    expect(noWs.get().isConnected).toBe(false)
    noWs.close()

    const sockets: MockWS[] = []
    class MockWS {
      url: string
      sent: string[] = []
      closed = false
      onmessage: ((e: MessageEvent) => void) | null = null
      onclose: (() => void) | null = null
      onerror: (() => void) | null = null

      constructor(url: string) {
        this.url = url
        sockets.push(this)
      }

      send(data: string) {
        this.sent.push(data)
      }

      close() {
        this.closed = true
      }
    }

    trackRestore(patchProp(globalThis, 'WebSocket', MockWS))
    trackRestore(patchProp(window, '__stx_broadcasting', { host: 'broadcast.test', port: 7001, scheme: 'wss' }))

    const ch = useChannel<{ cpu: number }>('metrics', { autoReconnect: false })
    const specific: unknown[] = []
    const wildcards: unknown[] = []
    const unsubEvent = ch.on('metrics.updated', data => specific.push(data))
    const unsubWild = ch.on('*', data => wildcards.push(data))

    try {
      expect(sockets[0].url).toBe('wss://broadcast.test:7001/ws')

      // Handshake -> sends subscribe frame
      sockets[0].onmessage?.(new MessageEvent('message', {
        data: JSON.stringify({ event: 'connection_established', data: { socket_id: 'sock-1' } }),
      }))
      expect(ch.get().isConnected).toBe(true)
      expect(ch.get().socketId).toBe('sock-1')
      expect(JSON.parse(sockets[0].sent[0])).toEqual({ event: 'subscribe', channel: 'metrics' })

      // Subscription succeeded
      sockets[0].onmessage?.(new MessageEvent('message', {
        data: JSON.stringify({ event: 'subscription_succeeded', channel: 'metrics' }),
      }))
      expect(ch.get().isSubscribed).toBe(true)

      // Broadcast event
      sockets[0].onmessage?.(new MessageEvent('message', {
        data: JSON.stringify({ event: 'metrics.updated', channel: 'metrics', data: { cpu: 42 } }),
      }))
      expect(ch.get().data).toEqual({ cpu: 42 })
      expect(ch.get().event).toBe('metrics.updated')
      expect(specific).toEqual([{ cpu: 42 }])
      expect(wildcards).toEqual([{ cpu: 42 }])

      // Malformed JSON is ignored silently
      expect(() => {
        sockets[0].onmessage?.(new MessageEvent('message', { data: 'not-json' }))
      }).not.toThrow()

      // Closing sends unsubscribe frame and closes socket
      ch.close()
      expect(JSON.parse(sockets[0].sent[1])).toEqual({ event: 'unsubscribe', channel: 'metrics' })
      expect(sockets[0].closed).toBe(true)
      expect(ch.get().isConnected).toBe(false)
    }
    finally {
      unsubEvent()
      unsubWild()
      ch.close()
    }
  })
})

describe('use-event-source composable', () => {
  it('handles unsupported EventSource and full SSE lifecycle with mocked EventSource', () => {
    trackRestore(patchProp(window, 'EventSource', undefined, true))
    expect(isEventSourceSupported()).toBe(false)
    const unsupported = useEventSource('/api/events')
    expect(unsupported.get().status).toBe('closed')

    const instances: MockES[] = []
    class MockES extends SimpleEventTarget {
      static CLOSED = 2
      url: string
      withCredentials: boolean
      readyState = 0
      onopen: ((e: Event) => void) | null = null
      onmessage: ((e: MessageEvent) => void) | null = null
      onerror: ((e: Event) => void) | null = null
      closed = false

      constructor(url: string, init?: EventSourceInit) {
        super()
        this.url = url
        this.withCredentials = init?.withCredentials ?? false
        instances.push(this)
      }

      close() {
        this.readyState = 2
        this.closed = true
      }
    }

    trackRestore(patchProp(window, 'EventSource', MockES))
    trackRestore(patchProp(globalThis, 'EventSource', MockES))

    let failedCalls = 0
    const sse = useEventSource<{ count: number }>('/api/stream', {
      withCredentials: true,
      events: ['tick'],
      autoReconnect: { retries: 0, delay: 10, onFailed: () => { failedCalls++ } },
    })

    const customEvents: unknown[] = []
    const unsubTick = sse.on('tick', e => customEvents.push(e.data))

    try {
      expect(sse.get().status).toBe('connecting')
      expect(instances[0].withCredentials).toBe(true)

      instances[0].onopen?.(new Event('open'))
      expect(sse.get().status).toBe('open')

      instances[0].onmessage?.(new MessageEvent('message', {
        data: JSON.stringify({ count: 7 }),
        lastEventId: 'id-7',
      }))
      expect(sse.get().data).toEqual({ count: 7 })
      expect(sse.get().lastEventId).toBe('id-7')

      // Custom named event
      instances[0].dispatchEvent(new MessageEvent('tick', { data: '{"count":8}' }))
      expect(sse.get().event).toBe('tick')
      expect(sse.get().data).toEqual({ count: 8 })
      expect(customEvents).toEqual(['{"count":8}'])

      // Closed error triggers onFailed when retries=0
      instances[0].readyState = MockES.CLOSED
      instances[0].onerror?.(new Event('error'))
      expect(sse.get().status).toBe('closed')
      expect(failedCalls).toBe(1)

      // useSSE wrapper
      const simple = useSSE<string>('/api/simple')
      instances[1].onmessage?.(new MessageEvent('message', { data: 'plain-text' }))
      expect(simple.data.get()).toBe('plain-text')
      simple.close()
    }
    finally {
      unsubTick()
      sse.close()
    }
  })
})

describe('observer composables (Intersection, Mutation, Resize)', () => {
  it('handles IntersectionObserver fallback, once mode, useElementVisibility, useLazyLoad, useInfiniteScroll, and multiple', async () => {
    trackRestore(patchProp(globalThis, 'IntersectionObserver', undefined))
    const el = document.createElement('div')
    const unsupported = useIntersectionObserver(el)
    expect(unsupported.isVisible()).toBe(false)

    const observers: MockIO[] = []
    class MockIO {
      cb: IntersectionObserverCallback
      observed: Element[] = []
      disconnected = false

      constructor(cb: IntersectionObserverCallback) {
        this.cb = cb
        observers.push(this)
      }

      observe(target: Element) { this.observed.push(target) }
      unobserve(target: Element) { this.observed = this.observed.filter(e => e !== target) }
      disconnect() { this.disconnected = true }
      trigger(entry: Partial<IntersectionObserverEntry>) {
        this.cb([entry as IntersectionObserverEntry], this as unknown as IntersectionObserver)
      }
    }

    trackRestore(patchProp(globalThis, 'IntersectionObserver', MockIO))

    let lazyTriggered = 0
    const lazy = useLazyLoad(el, () => { lazyTriggered++ })
    observers[0].trigger({ isIntersecting: true, intersectionRatio: 1 })
    expect(lazyTriggered).toBe(1)
    expect(observers[0].disconnected).toBe(true)
    lazy.stop()

    const vis = useElementVisibility(el)
    const visStates: boolean[] = []
    const unsubVis = vis.subscribe(v => visStates.push(v))
    observers[1].trigger({ isIntersecting: true, intersectionRatio: 0.5 })
    observers[1].trigger({ isIntersecting: false, intersectionRatio: 0 })
    expect(visStates).toEqual([false, true, false])
    unsubVis()

    let loadedMore = 0
    const inf = useInfiniteScroll(el, () => { loadedMore++ }, { debounce: 15 })
    observers[2].trigger({ isIntersecting: true, intersectionRatio: 1 })
    await wait(35)
    expect(loadedMore).toBe(1)
    inf.stop()

    const el2 = document.createElement('span')
    const multi = useIntersectionObserverMultiple([el, el2], () => {})
    expect(observers[3].observed).toEqual([el, el2])
    multi.unobserve(el2)
    expect(observers[3].observed).toEqual([el])
    multi.stop()
    expect(observers[3].disconnected).toBe(true)
  })

  it('handles MutationObserver fallback and attribute/childList/text observers', () => {
    trackRestore(patchProp(window, 'MutationObserver', undefined, true))
    expect(isMutationObserverSupported()).toBe(false)
    const unsupported = useMutationObserver()
    expect(unsupported.isSupported()).toBe(false)
    expect(unsupported.takeRecords()).toEqual([])
    expect(() => useAttributeObserver(null, ['class'], () => {})()).not.toThrow()
    expect(() => useChildListObserver(null, () => {})()).not.toThrow()
    expect(() => useTextObserver(null, () => {})()).not.toThrow()

    const instances: MockMO[] = []
    class MockMO {
      cb: MutationCallback
      disconnected = false
      records: MutationRecord[] = []

      constructor(cb: MutationCallback) {
        this.cb = cb
        instances.push(this)
      }

      observe() {}
      disconnect() { this.disconnected = true }
      takeRecords() { return this.records }
      emit(recs: Partial<MutationRecord>[]) {
        this.cb(recs as MutationRecord[], this as unknown as MutationObserver)
      }
    }

    trackRestore(patchProp(window, 'MutationObserver', MockMO))
    trackRestore(patchProp(globalThis, 'MutationObserver', MockMO))

    const el = document.createElement('div')
    el.setAttribute('data-state', 'open')

    let mutated = 0
    const mo = useMutationObserver({ onMutate: () => { mutated++ } })
    mo.observe(el)
    expect(mo.get().isObserving).toBe(true)
    instances[0].emit([{ type: 'attributes' }])
    expect(mutated).toBe(1)
    mo.disconnect()
    expect(mo.get().isObserving).toBe(false)

    const attrChanges: Array<[string, string | null, string | null]> = []
    const stopAttr = useAttributeObserver(el, ['data-state'], (name, oldVal, newVal) => {
      attrChanges.push([name, oldVal, newVal])
    })
    instances[1].emit([{ type: 'attributes', attributeName: 'data-state', oldValue: 'closed', target: el }])
    expect(attrChanges).toEqual([['data-state', 'closed', 'open']])
    stopAttr()

    const childChanges: Array<[number, number]> = []
    const stopChild = useChildListObserver(el, (added, removed) => {
      childChanges.push([added.length, removed.length])
    })
    const child = document.createElement('span')
    instances[2].emit([{
      type: 'childList',
      addedNodes: [child] as unknown as NodeList,
      removedNodes: [] as unknown as NodeList,
    }])
    expect(childChanges).toEqual([[1, 0]])
    stopChild()

    const textChanges: Array<[string | null, string]> = []
    const stopText = useTextObserver(el, (oldT, newT) => textChanges.push([oldT, newT]))
    const txt = document.createTextNode('updated')
    instances[3].emit([{ type: 'characterData', oldValue: 'old', target: txt }])
    expect(textChanges).toEqual([['old', 'updated']])
    stopText()
  })

  it('handles ResizeObserver fallback, box size extraction, multiple elements, and useElementSize', () => {
    trackRestore(patchProp(window, 'ResizeObserver', undefined, true))
    expect(hasResizeObserver()).toBe(false)
    const unsupported = useResizeObserver(document.createElement('div'))
    expect(unsupported.isSupported()).toBe(false)
    unsupported.observe()

    const observers: MockRO[] = []
    class MockRO {
      cb: ResizeObserverCallback
      observed: Element[] = []
      disconnected = false

      constructor(cb: ResizeObserverCallback) {
        this.cb = cb
        observers.push(this)
      }

      observe(target: Element) { this.observed.push(target) }
      unobserve() {}
      disconnect() { this.disconnected = true }
      trigger(entries: Partial<ResizeObserverEntry>[]) {
        this.cb(entries as ResizeObserverEntry[], this as unknown as ResizeObserver)
      }
    }

    trackRestore(patchProp(window, 'ResizeObserver', MockRO))
    trackRestore(patchProp(globalThis, 'ResizeObserver', MockRO))

    const box = document.createElement('div')
    const ro = useResizeObserver(box)
    const unsubRo = ro.subscribe(() => {})
    observers[0].trigger([{
      target: box,
      contentRect: { width: 320, height: 180 } as DOMRectReadOnly,
      contentBoxSize: [{ inlineSize: 320, blockSize: 180 }] as unknown as readonly ResizeObserverSize[],
      borderBoxSize: [{ inlineSize: 340, blockSize: 200 }] as unknown as readonly ResizeObserverSize[],
      devicePixelContentBoxSize: [],
    }])
    expect(ro.get().contentBoxSize).toEqual({ width: 320, height: 180, inlineSize: 320, blockSize: 180 })
    expect(ro.get().borderBoxSize?.width).toBe(340)
    expect(ro.get().devicePixelContentBoxSize).toBeNull()
    unsubRo()
    expect(observers[0].disconnected).toBe(true)

    const elSize = useElementSize(box)
    const sizes: Array<{ width: number, height: number }> = []
    const unsubSize = elSize.subscribe(s => sizes.push(s))
    observers[1].trigger([{
      target: box,
      contentRect: { width: 500, height: 250 } as DOMRectReadOnly,
    }])
    expect(elSize.get()).toEqual({ width: 500, height: 250 })
    expect(sizes).toEqual([{ width: 0, height: 0 }, { width: 500, height: 250 }])
    unsubSize()

    const box2 = document.createElement('div')
    const multi = useResizeObserverMultiple([box, box2])
    const unsubMulti = multi.subscribe(() => {})
    observers[2].trigger([
      { target: box, contentRect: { width: 10, height: 20 } as DOMRectReadOnly },
      { target: box2, contentRect: { width: 30, height: 40 } as DOMRectReadOnly },
    ])
    expect(multi.states().size).toBe(2)
    unsubMulti()
    expect(multi.states().size).toBe(0)
  })
})

describe('device & platform browser API composables', () => {
  it('handles useFullscreen unsupported and mocked enter/exit/toggle lifecycle', async () => {
    trackRestore(patchProp(document, 'fullscreenEnabled', false))
    trackRestore(patchProp(document, 'fullscreenElement', null))

    const unsupported = useFullscreen()
    expect(unsupported.isSupported()).toBe(false)
    await unsupported.enter()
    expect(isInFullscreen()).toBe(false)

    let fsEl: Element | null = null
    const target = document.createElement('div')
    target.requestFullscreen = async () => {
      fsEl = target
      Object.defineProperty(document, 'fullscreenElement', { value: fsEl, configurable: true, writable: true })
      document.dispatchEvent(new Event('fullscreenchange'))
    }
    trackRestore(patchProp(document, 'fullscreenEnabled', true))
    trackRestore(patchProp(document, 'exitFullscreen', async () => {
      fsEl = null
      Object.defineProperty(document, 'fullscreenElement', { value: null, configurable: true, writable: true })
      document.dispatchEvent(new Event('fullscreenchange'))
    }))

    const fs = useFullscreen(target)
    const unsub = fs.subscribe(() => {})
    try {
      expect(fs.isSupported()).toBe(true)
      await fs.toggle()
      expect(fs.isFullscreen()).toBe(true)
      expect(fs.get().element).toBe(target)
      expect(isInFullscreen()).toBe(true)

      await fs.toggle()
      expect(fs.isFullscreen()).toBe(false)
      expect(isInFullscreen()).toBe(false)

      // toggleFullscreen helper on documentElement
      trackRestore(patchProp(document.documentElement, 'requestFullscreen', async () => {
        Object.defineProperty(document, 'fullscreenElement', { value: document.documentElement, configurable: true, writable: true })
      }))
      await toggleFullscreen()
      expect(isInFullscreen()).toBe(true)
    }
    finally {
      unsub()
    }
  })

  it('handles useBattery unsupported and mocked BatteryManager events', async () => {
    trackRestore(patchProp(navigator, 'getBattery', undefined, true))
    expect(hasBattery()).toBe(false)
    expect(await getBatteryLevel()).toBeNull()
    expect(await isCharging()).toBeNull()

    const manager = Object.assign(new SimpleEventTarget(), {
      charging: false,
      chargingTime: Number.POSITIVE_INFINITY,
      dischargingTime: 3600,
      level: 0.15,
    })
    trackRestore(patchProp(navigator, 'getBattery', async () => manager))

    expect(hasBattery()).toBe(true)
    expect(await getBatteryLevel()).toBe(15)
    expect(await isCharging()).toBe(false)

    const battery = useBattery()
    const unsub = battery.subscribe(() => {})
    await wait(5)

    expect(battery.getPercentage()).toBe(15)
    expect(battery.isLow(0.2)).toBe(true)
    expect(battery.isCritical()).toBe(false)

    manager.level = 0.08
    manager.dispatchEvent(new Event('levelchange'))
    expect(battery.isCritical()).toBe(true)

    manager.charging = true
    manager.dispatchEvent(new Event('chargingchange'))
    expect(battery.isLow()).toBe(false)
    expect(battery.isCritical()).toBe(false)

    unsub()
  })

  it('handles useGeolocation, calculateDistance, getCurrentPosition, and watch controls', async () => {
    expect(calculateDistance(0, 0, 0, 0)).toBe(0)
    // 1 degree of latitude is ~111.195 km
    const oneDegMeters = calculateDistance(0, 0, 1, 0)
    expect(oneDegMeters).toBeGreaterThan(111_000)
    expect(oneDegMeters).toBeLessThan(111_400)

    // Unsupported fallback
    trackRestore(patchProp(navigator, 'geolocation', undefined, true))
    await expect(getCurrentPosition()).rejects.toThrow('Geolocation is not supported')
    const unsupportedGeo = useGeolocation()
    expect(unsupportedGeo.get().supported).toBe(false)

    // Mocked geolocation
    let clearedWatchId: number | null = null
    let watchCb: PositionCallback | null = null
    let watchErrCb: PositionErrorCallback | null = null
    const mockGeo = {
      getCurrentPosition: (ok: PositionCallback) => {
        ok({
          coords: { latitude: 37.7749, longitude: -122.4194, altitude: null, accuracy: 10, altitudeAccuracy: null, heading: null, speed: null },
          timestamp: 12345,
        } as GeolocationPosition)
      },
      watchPosition: (ok: PositionCallback, err?: PositionErrorCallback) => {
        watchCb = ok
        watchErrCb = err ?? null
        return 99
      },
      clearWatch: (id: number) => { clearedWatchId = id },
    }
    trackRestore(patchProp(navigator, 'geolocation', mockGeo))

    const pos = await getCurrentPosition()
    expect(pos.coords.latitude).toBeCloseTo(37.7749, 4)

    const geo = useGeolocationWatch()
    const unsub = geo.subscribe(() => {})
    watchCb?.({
      coords: { latitude: 40.7128, longitude: -74.006, altitude: 5, accuracy: 8, altitudeAccuracy: 2, heading: 90, speed: 1.5 },
      timestamp: 55555,
    } as GeolocationPosition)
    expect(geo.get().coords?.latitude).toBeCloseTo(40.7128, 4)
    expect(geo.get().loading).toBe(false)

    watchErrCb?.({ code: 1, message: 'Permission denied' } as GeolocationPositionError)
    expect(geo.get().error?.code).toBe(1)

    geo.refresh()
    expect(geo.get().coords?.latitude).toBeCloseTo(37.7749, 4)

    geo.pause()
    expect(clearedWatchId).toBe(99)
    geo.resume()
    unsub()
  })

  it('handles usePermission, usePermissions, permission helpers, and requestMediaPermissions', async () => {
    trackRestore(patchProp(navigator, 'permissions', undefined, true))
    trackRestore(patchProp(navigator, 'mediaDevices', undefined, true))

    const unsupportedPerm = usePermission('camera')
    expect(unsupportedPerm.isSupported()).toBe(false)
    expect((await unsupportedPerm.query()).isPrompt).toBe(true)
    expect((await requestMediaPermissions()).granted).toBe(false)
    expect(permissionGroups.media).toEqual(['camera', 'microphone'])

    const permStatus = Object.assign(new SimpleEventTarget(), { state: 'granted' as PermissionState })
    trackRestore(patchProp(navigator, 'permissions', {
      query: async ({ name }: { name: string }) => {
        if (name === 'midi')
          throw new TypeError('unsupported')
        return permStatus
      },
    }))
    trackRestore(patchProp(navigator, 'mediaDevices', {
      getUserMedia: async () => ({ id: 'stream-1' } as unknown as MediaStream),
    }))

    expect(await hasCameraPermission()).toBe(true)
    expect(await hasMicrophonePermission()).toBe(true)
    expect(await hasGeolocationPermission()).toBe(true)
    expect(await hasNotificationPermission()).toBe(true)
    expect(await isPermissionGranted('midi')).toBe(false)

    const multi = usePermissions(['camera', 'microphone'])
    const unsubMulti = multi.subscribe(() => {})
    const queried = await multi.queryAll()
    expect(queried.camera.isGranted).toBe(true)

    permStatus.state = 'denied'
    permStatus.dispatchEvent(new Event('change'))
    expect(multi.get().camera.isDenied).toBe(true)
    unsubMulti()

    const mediaResult = await requestMediaPermissions()
    expect(mediaResult.granted).toBe(true)
    expect(mediaResult.stream).toBeDefined()
  })

  it('handles useNotification, notify, tag replacement, and unsupported fallback', async () => {
    trackRestore(patchProp(window, 'Notification', undefined, true))
    expect(canNotify()).toBe(false)
    expect(await requestNotificationPermission()).toBe('denied')
    const unsupported = useNotification()
    expect(unsupported.isSupported()).toBe(false)
    expect(unsupported.show('Hi')).toBeNull()

    const created: MockNotification[] = []
    class MockNotification extends SimpleEventTarget {
      static permission: NotificationPermission = 'default'
      static requestPermission = async (): Promise<NotificationPermission> => {
        MockNotification.permission = 'granted'
        return 'granted'
      }

      title: string
      options: NotificationOptions | undefined
      closed = false

      constructor(title: string, options?: NotificationOptions) {
        super()
        this.title = title
        this.options = options
        created.push(this)
      }

      close() {
        this.closed = true
        this.dispatchEvent(new Event('close'))
      }
    }

    trackRestore(patchProp(window, 'Notification', MockNotification))
    trackRestore(patchProp(globalThis, 'Notification', MockNotification))

    const n = useNotification()
    expect(n.isSupported()).toBe(true)
    expect(n.show('Blocked')).toBeNull()

    expect(await n.requestPermission()).toBe('granted')
    expect(canNotify()).toBe(true)

    const first = n.show('First', { tag: 'updates' })
    const second = n.show('Second', { tag: 'updates', autoClose: 20 })
    expect(first).not.toBeNull()
    expect(second).not.toBeNull()
    expect(created[0].closed).toBe(true)

    await wait(35)
    expect(created[1].closed).toBe(true)

    const third = await notify('Hello')
    expect(third).not.toBeNull()
    await notifications.success('Saved')
    expect(created[created.length - 1].title).toBe('Success')
    n.close('updates')
  })

  it('handles useShare, validation, AbortError cancellation, files, and shareWithFallback', async () => {
    trackRestore(patchProp(navigator, 'share', undefined, true))
    trackRestore(patchProp(navigator, 'canShare', undefined, true))

    const unsupported = useShare()
    expect(unsupported.isSupported()).toBe(false)
    expect(unsupported.canShare({ title: 'Hi' })).toBe(false)
    expect((await share({ title: 'Hi' })).success).toBe(false)

    // Fallback to clipboard when unsupported
    let clipboardText = ''
    trackRestore(patchProp(navigator, 'clipboard', {
      writeText: async (text: string) => { clipboardText = text },
    }))
    const fb = await shareWithFallback({ url: 'https://stx.dev' })
    expect(fb).toEqual({ success: true, usedFallback: true })
    expect(clipboardText).toBe('https://stx.dev')

    // Empty shareWithFallback returns error
    const emptyFb = await shareWithFallback({})
    expect(emptyFb.success).toBe(false)

    // Mocked Web Share API
    let shareMode: 'ok' | 'abort' | 'error' = 'ok'
    trackRestore(patchProp(navigator, 'share', async () => {
      if (shareMode === 'abort') {
        const err = new Error('Cancelled')
        err.name = 'AbortError'
        throw err
      }
      if (shareMode === 'error')
        throw new Error('Share failed')
    }))
    trackRestore(patchProp(navigator, 'canShare', () => true))

    const sharer = useShare()
    expect(sharer.isSupported()).toBe(true)
    expect(sharer.isFileShareSupported()).toBe(true)
    expect((await sharer.share({})).success).toBe(false)
    expect((await shareURL('https://stx.dev', 'STX')).success).toBe(true)
    expect((await shareText('hello')).success).toBe(true)
    expect((await shareCurrentPage('check this')).success).toBe(true)

    const file = createShareableFile(new Blob(['abc'], { type: 'text/plain' }), 'note.txt')
    expect(file.name).toBe('note.txt')
    expect((await shareFiles([file])).success).toBe(true)

    shareMode = 'abort'
    expect(await sharer.share({ text: 'x' })).toEqual({ success: false, cancelled: true })

    shareMode = 'error'
    const errRes = await sharer.share({ text: 'x' })
    expect(errRes.success).toBe(false)
    expect(errRes.error?.message).toBe('Share failed')
  })

  it('handles useWakeLock, useAutoWakeLock, and useConditionalWakeLock', async () => {
    trackRestore(patchProp(navigator, 'wakeLock', undefined, true))
    expect(isWakeLockSupported()).toBe(false)
    const unsupported = useWakeLock()
    expect(await unsupported.request()).toBe(false)
    expect(unsupported.get().error).toBeInstanceOf(Error)

    let releasedCount = 0
    const makeSentinel = () => {
      const s = new SimpleEventTarget() as SimpleEventTarget & { release: () => Promise<void> }
      s.release = async () => {
        releasedCount++
        s.dispatchEvent(new Event('release'))
      }
      return s
    }

    let lastSentinel: (SimpleEventTarget & { release: () => Promise<void> }) | null = null
    trackRestore(patchProp(navigator, 'wakeLock', {
      request: async () => {
        lastSentinel = makeSentinel()
        return lastSentinel
      },
    }))

    expect(isWakeLockSupported()).toBe(true)
    const wl = useWakeLock()
    const unsub = wl.subscribe(() => {})

    expect(await wl.toggle()).toBe(true)
    expect(wl.isActive()).toBe(true)

    // External release event updates state
    lastSentinel?.dispatchEvent(new Event('release'))
    expect(wl.isActive()).toBe(false)

    // Re-acquire then release via toggle
    expect(await wl.toggle()).toBe(true)
    expect(await wl.toggle()).toBe(false)
    expect(releasedCount).toBeGreaterThanOrEqual(1)
    unsub()

    // useConditionalWakeLock
    let playing = true
    const cond = useConditionalWakeLock(() => playing)
    await cond.check()
    expect(cond.isActive()).toBe(true)
    playing = false
    await cond.check()
    expect(cond.isActive()).toBe(false)

    // useAutoWakeLock
    const auto = useAutoWakeLock()
    await wait(5)
    const unsubAuto = auto.subscribe(() => {})
    expect(auto.isActive()).toBe(true)
    unsubAuto()
  })

  it('shares through a Craft host, and copies where there is no share sheet', async () => {
    trackRestore(patchProp(navigator, 'share', undefined, true))
    trackRestore(patchProp(navigator, 'canShare', undefined, true))
    let copied = ''
    trackRestore(patchProp(navigator, 'clipboard', {
      writeText: async (text: string) => { copied = text },
    }))

    const sharer = useShare()
    expect(sharer.supported).toBe(false)
    expect(await sharer.shareOrCopy({ text: 'Score 9', url: 'https://stx.dev' })).toBe('clipboard')
    expect(copied).toBe('Score 9\nhttps://stx.dev')
    expect(await sharer.shareOrCopy({})).toBe('unsupported')

    const presented: Record<string, unknown>[] = []
    let answer = true
    trackRestore(patchProp(globalThis, 'craft', {
      share: { present: async (payload: Record<string, unknown>) => { presented.push(payload); return answer } },
    }))
    expect(sharer.supported).toBe(true)
    expect(sharer.isSupported()).toBe(true)
    expect(await sharer.shareOrCopy({ text: 'Hi', image: new Blob(['abc']), filename: 'card.png' })).toBe('native')
    expect(presented[0]).toMatchObject({ text: 'Hi', imageBase64: btoa('abc'), filename: 'card.png' })
    expect(await sharer.share({ text: 'Hi' })).toEqual({ success: true })

    answer = false
    expect(await sharer.shareOrCopy({ text: 'Hi' })).toBe('cancelled')
    expect(await sharer.share({ text: 'Hi' })).toEqual({ success: false, cancelled: true })
  })

  it('reports what the browser share sheet did, and builds intent URLs', async () => {
    let shared: { files?: File[] } = {}
    trackRestore(patchProp(navigator, 'share', async (data: { files?: File[] }) => { shared = data }))
    trackRestore(patchProp(navigator, 'canShare', () => true))

    const sharer = useShare()
    expect(await sharer.shareOrCopy({ text: 'Hi', image: new Blob(['abc'], { type: 'image/png' }) })).toBe('web-share')
    expect(shared.files?.[0]?.name).toBe('share-card.png')

    const post = { text: 'Hi there', url: 'https://stx.dev' }
    expect(sharer.intentUrl('x', post)).toBe('https://twitter.com/intent/tweet?text=Hi+there&url=https%3A%2F%2Fstx.dev')
    expect(sharer.intentUrl('bluesky', post)).toBe('https://bsky.app/intent/compose?text=Hi%20there%20https%3A%2F%2Fstx.dev')
    expect(sharer.intentUrl('reddit', post)).toBe('https://www.reddit.com/submit?url=https%3A%2F%2Fstx.dev&title=Hi+there')
    expect(sharer.intentUrl('whatsapp', post)).toBe('https://wa.me/?text=Hi%20there%20https%3A%2F%2Fstx.dev')
  })

  it('keeps the display awake through a Craft host, with live getters on every wake lock', async () => {
    trackRestore(patchProp(navigator, 'wakeLock', undefined, true))
    const calls: boolean[] = []
    trackRestore(patchProp(globalThis, 'craft', {
      display: { keepAwake: (enabled: boolean) => { calls.push(enabled); return true } },
    }))

    expect(isWakeLockSupported()).toBe(true)
    let wanted = true
    const lock = useConditionalWakeLock(() => wanted)
    expect(lock.supported).toBe(true)
    expect(lock.active).toBe(false)
    await lock.check()
    expect(lock.active).toBe(true)
    expect(lock.get().type).toBe('screen')
    wanted = false
    await lock.check()
    expect(lock.active).toBe(false)
    expect(calls).toEqual([true, false])

    const auto = useAutoWakeLock()
    await wait(5)
    expect(auto.active).toBe(true)
    auto.subscribe(() => {})()
    await wait(5)
    expect(auto.active).toBe(false)
  })

  it('handles useDeviceOrientation, useDeviceMotion, permissions, and useParallax', async () => {
    trackRestore(patchProp(window, 'DeviceOrientationEvent', undefined, true))
    trackRestore(patchProp(window, 'DeviceMotionEvent', undefined, true))
    expect(isDeviceOrientationSupported()).toBe(false)
    expect(isDeviceMotionSupported()).toBe(false)
    expect(await requestOrientationPermission()).toBe(true)
    expect(await requestMotionPermission()).toBe(true)

    class MockOrientEvent {
      static requestPermission = async () => 'granted' as const
    }
    class MockMotionEvent {
      static requestPermission = async () => 'denied' as const
    }
    trackRestore(patchProp(window, 'DeviceOrientationEvent', MockOrientEvent))
    trackRestore(patchProp(window, 'DeviceMotionEvent', MockMotionEvent))

    expect(isDeviceOrientationSupported()).toBe(true)
    expect(isDeviceMotionSupported()).toBe(true)
    expect(await requestOrientationPermission()).toBe(true)
    expect(await requestMotionPermission()).toBe(false)

    const orient = useDeviceOrientation()
    const motion = useDeviceMotion()
    const parallax = useParallax()
    const unsubO = orient.subscribe(() => {})
    const unsubM = motion.subscribe(() => {})
    const unsubP = parallax.subscribe(() => {})

    try {
      const oEv = new Event('deviceorientation')
      Object.assign(oEv, { absolute: true, alpha: 90, beta: 45, gamma: -90 })
      window.dispatchEvent(oEv)
      expect(orient.get().alpha).toBe(90)
      expect(orient.get().isAbsolute).toBe(true)
      // gamma=-90 -> -90/45 clamped to -1, beta=45 -> 45/45 = 1
      expect(parallax.get()).toEqual({ x: -1, y: 1 })

      const mEv = new Event('devicemotion')
      Object.assign(mEv, {
        acceleration: { x: 1, y: 2, z: 3 },
        accelerationIncludingGravity: { x: 1, y: 2, z: 9.8 },
        rotationRate: { alpha: 0.1, beta: 0.2, gamma: 0.3 },
        interval: 16,
      })
      window.dispatchEvent(mEv)
      expect(motion.get().acceleration).toEqual({ x: 1, y: 2, z: 3 })
      expect(motion.get().interval).toBe(16)
    }
    finally {
      unsubO()
      unsubM()
      unsubP()
    }
  })

  it('handles useEyeDropper, useColorHistory, pickColor, hexToRgb, and hexToHsl', async () => {
    // Pure color helpers
    expect(hexToRgb('#ff0000')).toEqual({ r: 255, g: 0, b: 0 })
    expect(hexToRgb('00ff00')).toEqual({ r: 0, g: 255, b: 0 })
    expect(hexToRgb('invalid')).toBeNull()

    expect(hexToHsl('#ff0000')).toEqual({ h: 0, s: 100, l: 50 })
    expect(hexToHsl('#00ff00')).toEqual({ h: 120, s: 100, l: 50 })
    expect(hexToHsl('#0000ff')).toEqual({ h: 240, s: 100, l: 50 })
    expect(hexToHsl('#808080')).toEqual({ h: 0, s: 0, l: 50 })
    expect(hexToHsl('nope')).toBeNull()

    // Unsupported fallback
    trackRestore(patchProp(window, 'EyeDropper', undefined, true))
    expect(isEyeDropperSupported()).toBe(false)
    expect(await pickColor()).toBeNull()

    let unsupportedError: Error | null = null
    const edUnsupported = useEyeDropper({ onError: e => { unsupportedError = e } })
    expect(await edUnsupported.open()).toBeNull()
    expect(unsupportedError).toBeInstanceOf(Error)

    // Mocked EyeDropper
    const queue: Array<string | Error> = ['#ff6188', '#78dce8', '#ff6188', '#a9dc76']
    class MockEyeDropper {
      async open() {
        const next = queue.shift()
        if (next instanceof Error)
          throw next
        return { sRGBHex: next ?? '#000000' }
      }
    }
    trackRestore(patchProp(window, 'EyeDropper', MockEyeDropper))

    expect(isEyeDropperSupported()).toBe(true)

    const history = useColorHistory({ maxHistory: 2 })
    expect(await history.pick()).toBe('#ff6188')
    expect(await history.pick()).toBe('#78dce8')
    // Duplicate is ignored
    expect(await history.pick()).toBe('#ff6188')
    expect(history.get().history).toEqual(['#78dce8', '#ff6188'])
    // Third unique color evicts oldest due to maxHistory=2
    expect(await history.pick()).toBe('#a9dc76')
    expect(history.get().history).toEqual(['#a9dc76', '#78dce8'])

    history.removeFromHistory('#78dce8')
    expect(history.get().history).toEqual(['#a9dc76'])
    history.clearHistory()
    expect(history.get().history).toEqual([])

    // AbortError triggers onAbort without setting error
    const abortErr = new Error('aborted')
    abortErr.name = 'AbortError'
    queue.push(abortErr)
    let aborted = false
    const ed = useEyeDropper({ onAbort: () => { aborted = true } })
    expect(await ed.open()).toBeNull()
    expect(aborted).toBe(true)
    expect(ed.get().error).toBeNull()

    // pickColor helper
    queue.push('#123456')
    expect(await pickColor()).toBe('#123456')
  })
})
