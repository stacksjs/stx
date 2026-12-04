import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { generateSEOTags, setLink, setMeta, setTitle, useSEO } from '../src/composables/useSEO'
import { useClickOutside } from '../src/composables/utilities/useClickOutside'
import { useFocusTrap } from '../src/composables/utilities/useFocusTrap'
import { KeyboardShortcuts, useKeyboard } from '../src/composables/utilities/useKeyboard'
import { useLocalStorage } from '../src/composables/utilities/useLocalStorage'
import { Breakpoints, useBreakpoint, useIsDarkMode, useIsDesktop, useIsMobile, useMediaQuery, usePrefersReducedMotion } from '../src/composables/utilities/useMediaQuery'
import { componentMessages, createI18n, d, dateTimeFormats, getI18n, isRTL, loadLocaleMessages, n, numberFormats, pluralRules, setI18n, t, tc } from '../src/utils/i18n'
import { clearModuleCache, createRouteLoader, getCacheStats, lazyLoad, lazyLoadAll, lazyLoadComponent, lazyLoadImage, lazyLoadImages, lazyLoadModule, preloadModule, preloadModules } from '../src/utils/lazy-loading'

describe('components utils/i18n edge cases', () => {
  it('translates flat and deeply nested keys with parameter interpolation', () => {
    const i18n = createI18n({
      locale: 'en',
      fallbackLocale: 'en',
      warnMissing: false,
      messages: {
        en: {
          greeting: 'Hello, {name}!',
          nested: {
            deep: {
              msg: 'Count: {count}, Zero: {zero}, Missing: {absent}',
            },
          },
          nonString: { child: 'ok' },
        },
        es: {
          greeting: 'Hola, {name}!',
        },
      },
    })

    expect(i18n.locale).toBe('en')
    expect(i18n.availableLocales).toEqual(['en', 'es'])
    expect(i18n.t('greeting', { name: 'Ada' })).toBe('Hello, Ada!')
    expect(i18n.t('nested.deep.msg', { count: 42, zero: 0 })).toBe('Count: 42, Zero: 0, Missing: {absent}')
    // Non-string nested node stringifies cleanly
    expect(i18n.t('nonString')).toBe('[object Object]')
  })

  it('falls back to fallbackLocale and handles missing translation callbacks', () => {
    const missingCalls: Array<[string, string]> = []
    const i18n = createI18n({
      locale: 'es',
      fallbackLocale: 'en',
      warnMissing: false,
      messages: {
        en: { onlyInEn: 'English {x}' },
        es: { onlyInEs: 'Español' },
      },
      missing: (loc, key) => {
        missingCalls.push([loc, key])
        if (key === 'custom.missing')
          return 'Fallback for {item}'
      },
    })

    expect(i18n.t('onlyInEs')).toBe('Español')
    expect(i18n.t('onlyInEn', { x: '!' })).toBe('English !')
    expect(i18n.t('custom.missing', { item: 'widget' })).toBe('Fallback for widget')
    expect(i18n.t('totally.unknown')).toBe('totally.unknown')
    expect(missingCalls).toEqual([
      ['es', 'custom.missing'],
      ['es', 'totally.unknown'],
    ])
  })

  it('checks key existence via te() across current and fallback locales', () => {
    const i18n = createI18n({
      locale: 'fr',
      fallbackLocale: 'en',
      warnMissing: false,
      messages: {
        en: { shared: 'Hello', nested: { leaf: 'Leaf' } },
        fr: { localOnly: 'Bonjour' },
      },
    })

    expect(i18n.te('localOnly')).toBe(true)
    expect(i18n.te('shared')).toBe(true)
    expect(i18n.te('nested.leaf')).toBe(true)
    expect(i18n.te('nested.missing')).toBe(false)
    expect(i18n.te('nonexistent')).toBe(false)
  })

  it('manages locales via setLocale, addMessages, and removeLocale', () => {
    const warnSpy = mock(() => {})
    const origWarn = console.warn
    console.warn = warnSpy
    try {
      const i18n = createI18n({
        locale: 'en',
        warnMissing: false,
        messages: { en: { a: 'A' } },
      })

      // Unknown locale keeps current locale unchanged
      i18n.setLocale('zz')
      expect(i18n.locale).toBe('en')
      expect(warnSpy).toHaveBeenCalled()

      // Add new locale and deep-merge nested namespaces without wiping sibling keys
      i18n.addMessages('de', { a: 'A-de', nav: { home: 'Start', docs: 'Doku' } })
      i18n.addMessages('de', { b: 'B-de', nav: { about: 'Über' } })
      i18n.setLocale('de')
      expect(i18n.locale).toBe('de')
      expect(i18n.t('a')).toBe('A-de')
      expect(i18n.t('b')).toBe('B-de')
      expect(i18n.t('nav.home')).toBe('Start')
      expect(i18n.t('nav.docs')).toBe('Doku')
      expect(i18n.t('nav.about')).toBe('Über')

      // Inherited Object.prototype keys must not resolve as translations
      expect(i18n.te('toString')).toBe(false)
      expect(i18n.t('toString')).toBe('toString')
      expect(i18n.te('constructor')).toBe(false)

      i18n.removeLocale('de')
      expect(i18n.availableLocales).toEqual(['en'])
    }
    finally {
      console.warn = origWarn
    }
  })

  it('pluralizes with tc() using default and language-specific rules', () => {
    const i18n = createI18n({
      locale: 'en',
      warnMissing: false,
      pluralRules,
      messages: {
        en: {
          items: 'One {thing} | {count} {thing}s',
          plain: 'No pipes here ({count})',
        },
        ru: {
          cats: '{count} кот | {count} кота | {count} котов',
        },
        ar: {
          books: 'zero | one | two | few {count} | many {count} | other {count}',
        },
      },
    })

    expect(i18n.tc('items', 1, { thing: 'apple' })).toBe('One apple')
    expect(i18n.tc('items', 0, { thing: 'apple' })).toBe('0 apples')
    expect(i18n.tc('items', 5, { thing: 'apple' })).toBe('5 apples')
    expect(i18n.tc('plain', 3)).toBe('No pipes here (3)')

    i18n.setLocale('ru')
    expect(i18n.tc('cats', 1)).toBe('1 кот')
    expect(i18n.tc('cats', 2)).toBe('2 кота')
    expect(i18n.tc('cats', 5)).toBe('5 котов')
    expect(i18n.tc('cats', 11)).toBe('11 котов')
    expect(i18n.tc('cats', 21)).toBe('21 кот')
    expect(i18n.tc('cats', 24)).toBe('24 кота')

    i18n.setLocale('ar')
    expect(i18n.tc('books', 0)).toBe('zero')
    expect(i18n.tc('books', 1)).toBe('one')
    expect(i18n.tc('books', 2)).toBe('two')
    expect(i18n.tc('books', 5)).toBe('few 5')
    expect(i18n.tc('books', 15)).toBe('many 15')
    expect(i18n.tc('books', 100)).toBe('other 100')
  })

  it('exercises all predefined pluralRules edge boundaries', () => {
    expect(pluralRules.fr(0, 'fr')).toBe(0)
    expect(pluralRules.fr(1, 'fr')).toBe(0)
    expect(pluralRules.fr(2, 'fr')).toBe(1)

    expect(pluralRules.pl(1, 'pl')).toBe(0)
    expect(pluralRules.pl(2, 'pl')).toBe(1)
    expect(pluralRules.pl(12, 'pl')).toBe(2)
    expect(pluralRules.pl(22, 'pl')).toBe(1)

    expect(pluralRules.cs(1, 'cs')).toBe(0)
    expect(pluralRules.cs(3, 'cs')).toBe(1)
    expect(pluralRules.cs(5, 'cs')).toBe(2)

    expect(pluralRules.ja(0, 'ja')).toBe(0)
    expect(pluralRules.ja(99, 'ja')).toBe(0)
    expect(pluralRules.zh(42, 'zh')).toBe(0)
    expect(pluralRules.ko(7, 'ko')).toBe(0)
    expect(pluralRules.th(3, 'th')).toBe(0)
    expect(pluralRules.vi(10, 'vi')).toBe(0)
  })

  it('falls back to last plural form when custom pluralRule returns out-of-bounds index', () => {
    const i18n = createI18n({
      locale: 'custom',
      warnMissing: false,
      pluralRules: {
        custom: () => 99,
      },
      messages: {
        custom: {
          things: 'one | many ({count})',
        },
      },
    })
    expect(i18n.tc('things', 7)).toBe('many (7)')
  })

  it('formats dates and numbers with custom presets and fallbacks', () => {
    const i18n = createI18n({
      locale: 'en-US',
      messages: { 'en-US': {} },
      dateTimeFormats,
      numberFormats,
    })

    const date = new Date(Date.UTC(2025, 0, 15, 12, 0, 0))
    expect(i18n.d(date, 'short')).toContain('2025')
    expect(i18n.d(date.getTime(), 'long')).toContain('2025')
    expect(i18n.d(date, 'nonexistent')).toContain('2025')

    expect(i18n.n(1234.5, 'decimal')).toBe('1,234.50')
    expect(i18n.n(99.95, 'currency')).toContain('99.95')
    expect(i18n.n(0.256, 'percent')).toContain('25.6')
    expect(i18n.n(1500, 'compact')).toMatch(/1\.5K/i)
    expect(i18n.n(42, 'unknownFormat')).toBe('42')
  })

  it('detects RTL locales with region subtags and casing', () => {
    expect(isRTL('ar')).toBe(true)
    expect(isRTL('ar-SA')).toBe(true)
    expect(isRTL('ar_SA')).toBe(true)
    expect(isRTL('HE-IL')).toBe(true)
    expect(isRTL('he_IL')).toBe(true)
    expect(isRTL('fa-IR')).toBe(true)
    expect(isRTL('ur')).toBe(true)
    expect(isRTL('yi')).toBe(true)
    expect(isRTL('en')).toBe(false)
    expect(isRTL('en-US')).toBe(false)
    expect(isRTL('ja-JP')).toBe(false)
    expect(isRTL('')).toBe(false)
  })

  it('loads dynamic locale messages and gracefully recovers on rejection', async () => {
    const origError = console.error
    console.error = mock(() => {})
    try {
      const ok = await loadLocaleMessages('it', async () => ({ hello: 'Ciao' }))
      expect(ok).toEqual({ hello: 'Ciao' })

      const failed = await loadLocaleMessages('it', async () => {
        throw new Error('network down')
      })
      expect(failed).toEqual({})
    }
    finally {
      console.error = origError
    }
  })

  it('supports global i18n singleton helpers', () => {
    const prev = getI18n()
    const instance = createI18n({
      locale: 'en',
      warnMissing: false,
      messages: componentMessages,
      dateTimeFormats,
      numberFormats,
    })

    setI18n(instance)
    expect(getI18n()).toBe(instance)
    expect(t('common.save')).toBe('Save')
    expect(t('form.tooShort', { min: 8 })).toBe('Value is too short (minimum 8 characters)')
    expect(tc('pagination.page', 2, { page: 2 })).toBe('Page 2')
    expect(d(new Date(Date.UTC(2026, 5, 1)), 'short')).toContain('2026')
    expect(n(500, 'decimal')).toBe('500.00')

    if (prev)
      setI18n(prev)
  })
})

describe('components utils/lazy-loading edge cases', () => {
  let observers: Array<{
    callback: IntersectionObserverCallback
    observed: Element[]
    disconnected: boolean
  }> = []
  let origIntersectionObserver: typeof IntersectionObserver | undefined

  beforeEach(() => {
    clearModuleCache()
    observers = []
    origIntersectionObserver = globalThis.IntersectionObserver

    class MockIntersectionObserver {
      callback: IntersectionObserverCallback
      observed: Element[] = []
      disconnected = false
      root: Element | Document | null = null
      rootMargin = ''
      thresholds: ReadonlyArray<number> = []

      constructor(cb: IntersectionObserverCallback) {
        this.callback = cb
        observers.push(this)
      }

      observe(el: Element) {
        this.observed.push(el)
      }

      unobserve(el: Element) {
        this.observed = this.observed.filter(item => item !== el)
      }

      disconnect() {
        this.disconnected = true
      }

      takeRecords(): IntersectionObserverEntry[] {
        return []
      }
    }

    globalThis.IntersectionObserver = MockIntersectionObserver as unknown as typeof IntersectionObserver
  })

  afterEach(() => {
    clearModuleCache()
    if (origIntersectionObserver) {
      globalThis.IntersectionObserver = origIntersectionObserver
    }
  })

  it('caches modules by key and evicts on error so subsequent retries succeed', async () => {
    let calls = 0
    const loader = async () => {
      calls++
      if (calls === 1)
        throw new Error('transient')
      return { ok: true, calls }
    }

    await expect(lazyLoadModule(loader, 'k1')).rejects.toThrow('transient')
    expect(getCacheStats().size).toBe(0)

    const first = await lazyLoadModule(loader, 'k1')
    const second = await lazyLoadModule(loader, 'k1')
    expect(first).toEqual({ ok: true, calls: 2 })
    expect(second).toBe(first)
    expect(calls).toBe(2)
    expect(getCacheStats()).toEqual({ size: 1, keys: ['k1'] })

    clearModuleCache('k1')
    expect(getCacheStats().size).toBe(0)
  })

  it('retries failed lazyLoadComponent calls and transitions state accurately', async () => {
    let attempts = 0
    const loadingCalls = mock(() => {})
    const loadedCalls = mock(() => {})

    const comp = lazyLoadComponent(
      async () => {
        attempts++
        if (attempts < 2)
          throw new Error('fail-once')
        return { name: 'Recovered' }
      },
      {
        retryAttempts: 2,
        retryDelay: 5,
        onLoading: loadingCalls,
        onLoaded: loadedCalls,
      },
    )

    expect(comp.state).toBe('idle')
    expect(comp.module).toBeUndefined()

    const mod = await comp.load()
    expect(mod).toEqual({ name: 'Recovered' })
    expect(comp.state).toBe('loaded')
    expect(comp.module).toEqual({ name: 'Recovered' })
    expect(loadedCalls).toHaveBeenCalledTimes(1)

    // Subsequent preload returns cached module without re-invoking importFn
    const mod2 = await comp.preload()
    expect(mod2).toBe(mod)
    expect(attempts).toBe(2)
  })

  it('enters error state after exhausting retryAttempts', async () => {
    const onError = mock(() => {})
    const comp = lazyLoadComponent(
      async () => {
        throw new Error('permanent-failure')
      },
      {
        retryAttempts: 1,
        retryDelay: 5,
        onError,
      },
    )

    await expect(comp.load()).rejects.toThrow('permanent-failure')
    expect(comp.state).toBe('error')
    expect(comp.error?.message).toBe('permanent-failure')
    expect(onError).toHaveBeenCalledTimes(1)
  })

  it('supports preloadModule, preloadModules, and createRouteLoader', async () => {
    const m = await preloadModule(async () => ({ id: 'single' }))
    expect(m).toEqual({ id: 'single' })

    const mods = await preloadModules([
      async () => ({ id: 'a' }),
      async () => ({ id: 'b' }),
    ])
    expect(mods).toEqual([{ id: 'a' }, { id: 'b' }])

    let homeCalls = 0
    const routeLoader = createRouteLoader({
      '/': async () => ({ page: 'home', n: ++homeCalls }),
      '/about': async () => ({ page: 'about' }),
    })

    const results = await routeLoader.preloadRoutes(['/', '/about'])
    expect(results).toEqual([{ page: 'home', n: 1 }, { page: 'about' }])
    // Cached under route:/
    expect(await routeLoader.load('/')).toEqual({ page: 'home', n: 1 })
    expect(homeCalls).toBe(1)

    await expect(routeLoader.load('/missing')).rejects.toThrow('No route found for path: /missing')
  })

  it('lazyLoad handles null element, placeholders, intersection render, errors, and cleanup', async () => {
    const origWarn = console.warn
    console.warn = mock(() => {})
    try {
      const noop = lazyLoad(null, async () => ({}))
      expect(typeof noop).toBe('function')
      noop()
    }
    finally {
      console.warn = origWarn
    }

    const host = document.createElement('div')
    const onLoading = mock(() => {})
    const onLoaded = mock(() => {})
    const cleanup = lazyLoad(
      host,
      async () => ({ default: { render: () => '<span>Hydrated</span>' } }),
      {
        placeholder: '<em>Loading...</em>',
        onLoading,
        onLoaded,
      },
    )

    expect(host.innerHTML).toBe('<em>Loading...</em>')
    expect(observers.length).toBe(1)

    // Non-intersecting entry does not trigger load
    await observers[0].callback(
      [{ isIntersecting: false } as IntersectionObserverEntry],
      {} as IntersectionObserver,
    )
    expect(onLoading).not.toHaveBeenCalled()

    // Intersecting entry triggers render and disconnects
    await observers[0].callback(
      [{ isIntersecting: true } as IntersectionObserverEntry],
      {} as IntersectionObserver,
    )
    expect(onLoading).toHaveBeenCalledTimes(1)
    expect(onLoaded).toHaveBeenCalledTimes(1)
    expect(host.innerHTML).toBe('<span>Hydrated</span>')
    expect(observers[0].disconnected).toBe(true)

    cleanup()

    // Error handling with custom HTMLElement errorContent and default fallback
    const errHost = document.createElement('div')
    const errNode = document.createElement('b')
    errNode.textContent = 'Custom Error'
    const onError = mock(() => {})
    lazyLoad(
      errHost,
      async () => {
        throw new Error('boom')
      },
      { errorContent: errNode, onError },
    )
    await observers[1].callback(
      [{ isIntersecting: true } as IntersectionObserverEntry],
      {} as IntersectionObserver,
    )
    expect(onError).toHaveBeenCalledTimes(1)
    expect(errHost.innerHTML).toBe('<b>Custom Error</b>')

    const defaultErrHost = document.createElement('div')
    lazyLoad(
      defaultErrHost,
      async () => {
        throw new Error('bad-chunk')
      },
    )
    await observers[2].callback(
      [{ isIntersecting: true } as IntersectionObserverEntry],
      {} as IntersectionObserver,
    )
    expect(defaultErrHost.innerHTML).toContain('Failed to load component: bad-chunk')
  })

  it('lazyLoadAll and lazyLoadImages observe multiple elements and clean up cleanly', async () => {
    const el1 = document.createElement('div')
    const el2 = document.createElement('div')
    const seen: Element[] = []
    const cleanupAll = lazyLoadAll([el1, el2], async (el) => {
      seen.push(el)
      return { ok: true }
    })

    expect(observers.length).toBe(2)
    await observers[0].callback([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver)
    expect(seen).toEqual([el1])
    cleanupAll()
    expect(observers[1].disconnected).toBe(true)

    const container = document.createElement('div')
    container.innerHTML = '<img data-lazy-src="/a.png" /><img data-lazy-src="/b.png" /><img />'
    const cleanupImgs = lazyLoadImages(container, { placeholder: '/placeholder.png' })
    const imgs = container.querySelectorAll('img')
    expect(imgs[0].getAttribute('src')).toBe('/placeholder.png')
    expect(imgs[1].getAttribute('src')).toBe('/placeholder.png')
    expect(observers.length).toBe(4)

    // Null image guard
    const noopImg = lazyLoadImage(null, '/x.png')
    noopImg()

    // Trigger intersection on first image
    observers[2].callback([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver)
    expect(imgs[0].getAttribute('src')).toBe('/a.png')
    imgs[0].dispatchEvent(new Event('load'))
    expect(imgs[0].classList.contains('loaded')).toBe(true)

    observers[3].callback([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver)
    imgs[1].dispatchEvent(new Event('error'))
    expect(imgs[1].classList.contains('error')).toBe(true)

    cleanupImgs()
  })
})

describe('components composables/useSEO edge cases', () => {
  beforeEach(() => {
    document.head.innerHTML = ''
    document.title = ''
  })

  it('sets title with and without template and upserts meta/link tags without duplicates', () => {
    setTitle('Dashboard')
    expect(document.title).toBe('Dashboard')

    setTitle('Settings', '%s | My App')
    expect(document.title).toBe('Settings | My App')

    setMeta('description', 'First')
    setMeta('description', 'Updated')
    expect(document.querySelectorAll('meta[name="description"]').length).toBe(1)
    expect(document.querySelector('meta[name="description"]')?.getAttribute('content')).toBe('Updated')

    setMeta('og:title', 'OG', true)
    expect(document.querySelector('meta[property="og:title"]')?.getAttribute('content')).toBe('OG')

    setLink('canonical', 'https://example.com/a')
    setLink('canonical', 'https://example.com/b')
    expect(document.querySelectorAll('link[rel="canonical"]').length).toBe(1)
    expect(document.querySelector('link[rel="canonical"]')?.getAttribute('href')).toBe('https://example.com/b')
  })

  it('populates full DOM tags via useSEO and escapes XSS in generateSEOTags', () => {
    useSEO({
      title: 'Docs',
      description: 'Fast engine',
      author: 'Chris',
      keywords: ['stx', 'bun'],
      ogImage: 'https://example.com/og.png',
      ogImageWidth: '1200',
      ogImageHeight: '630',
      twitterCard: 'summary',
      twitterSite: '@stacksjs',
      twitterCreator: '@chris',
      canonical: 'https://example.com/docs',
    })

    expect(document.title).toBe('Docs')
    expect(document.querySelector('meta[name="keywords"]')?.getAttribute('content')).toBe('stx, bun')
    expect(document.querySelector('meta[name="twitter:card"]')?.getAttribute('content')).toBe('summary')
    expect(document.querySelector('meta[property="og:type"]')?.getAttribute('content')).toBe('website')
    expect(document.querySelector('link[rel="canonical"]')?.getAttribute('href')).toBe('https://example.com/docs')

    const ssr = generateSEOTags({
      title: 'A <script>"&\'\</script>',
      description: 'Desc "quoted" & <tag>',
      keywords: [],
    })
    expect(ssr).toContain('&lt;script&gt;&quot;&amp;&#039;')
    expect(ssr).not.toContain('<script>')
    expect(ssr).not.toContain('name="keywords"')
    expect(ssr).toContain('<meta name="twitter:card" content="summary_large_image" />')
    expect(ssr).toContain('<meta property="og:type" content="website" />')
  })
})

function makeKeyEvent(init: {
  key: string
  ctrlKey?: boolean
  shiftKey?: boolean
  altKey?: boolean
  metaKey?: boolean
  cancelable?: boolean
}): KeyboardEvent {
  const evt = new KeyboardEvent('keydown', { cancelable: init.cancelable ?? true })
  return Object.assign(evt, {
    key: init.key,
    ctrlKey: init.ctrlKey ?? false,
    shiftKey: init.shiftKey ?? false,
    altKey: init.altKey ?? false,
    metaKey: init.metaKey ?? false,
  })
}

describe('components composables/utilities edge cases', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
    window.localStorage.clear()
  })

  it('useClickOutside detects outside clicks, respects ignore selectors, enabled flag, and cleanup', () => {
    const box = document.createElement('div')
    const child = document.createElement('span')
    box.appendChild(child)
    const ignored = document.createElement('div')
    ignored.className = 'tooltip-ignore'
    const ignoredChild = document.createElement('b')
    ignored.appendChild(ignoredChild)
    const outside = document.createElement('button')
    document.body.append(box, ignored, outside)

    const hits: Event[] = []
    const cleanup = useClickOutside(box, e => hits.push(e), { ignore: ['.tooltip-ignore'] })

    // Inside clicks ignored
    box.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
    child.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
    expect(hits.length).toBe(0)

    // Ignored selector target and descendant suppressed
    ignored.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
    ignoredChild.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
    expect(hits.length).toBe(0)

    // Outside mousedown triggers callback
    outside.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
    expect(hits.length).toBe(1)

    // After cleanup, further outside clicks do not fire
    cleanup()
    outside.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
    expect(hits.length).toBe(1)

    // Disabled and null refs never fire
    const disabledHits = mock(() => {})
    const c1 = useClickOutside(box, disabledHits, { enabled: false })
    const c2 = useClickOutside(null, disabledHits)
    outside.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
    expect(disabledHits).not.toHaveBeenCalled()
    c1()
    c2()
  })

  it('useFocusTrap manages initial focus, Tab/Shift+Tab cycling, Escape, and focus restoration', () => {
    const trigger = document.createElement('button')
    const modal = document.createElement('div')
    modal.tabIndex = -1
    const firstBtn = document.createElement('button')
    const disabledBtn = document.createElement('button')
    disabledBtn.disabled = true
    const skippedDiv = document.createElement('div')
    skippedDiv.tabIndex = -1
    const lastInput = document.createElement('input')
    modal.append(firstBtn, disabledBtn, skippedDiv, lastInput)
    document.body.append(trigger, modal)

    trigger.focus()
    expect(document.activeElement).toBe(trigger)

    const trap = useFocusTrap(modal, { returnFocus: true })
    trap.activate()
    // Idempotent second activate
    trap.activate()
    expect(document.activeElement).toBe(firstBtn)

    // Shift+Tab from first wraps to last
    const shiftTab = makeKeyEvent({ key: 'Tab', shiftKey: true, cancelable: true })
    document.dispatchEvent(shiftTab)
    expect(shiftTab.defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(lastInput)

    // Tab from last wraps to first
    const tab = makeKeyEvent({ key: 'Tab', cancelable: true })
    document.dispatchEvent(tab)
    expect(tab.defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(firstBtn)

    // Escape deactivates and restores trigger focus
    document.dispatchEvent(makeKeyEvent({ key: 'Escape' }))
    expect(document.activeElement).toBe(trigger)

    // Empty container uses fallbackFocus and prevents Tab
    const emptyModal = document.createElement('div')
    const fallback = document.createElement('button')
    document.body.append(emptyModal, fallback)
    const emptyTrap = useFocusTrap(emptyModal, { fallbackFocus: fallback, returnFocus: false })
    emptyTrap.activate()
    expect(document.activeElement).toBe(fallback)
    const emptyTab = makeKeyEvent({ key: 'Tab', cancelable: true })
    document.dispatchEvent(emptyTab)
    expect(emptyTab.defaultPrevented).toBe(true)
    emptyTrap.deactivate()
    // Idempotent second deactivate
    emptyTrap.deactivate()
  })

  it('useKeyboard matches single/multi keys, modifiers, custom targets, and cleanup', () => {
    const events: string[] = []
    const el = document.createElement('div')
    document.body.appendChild(el)

    const cleanup = useKeyboard(
      [
        { key: KeyboardShortcuts.ESCAPE, handler: () => events.push('esc') },
        { key: 's', ctrl: true, shift: false, handler: () => events.push('save') },
        { key: [KeyboardShortcuts.ARROW_UP, KeyboardShortcuts.ARROW_DOWN], handler: e => events.push(e.key) },
      ],
      { target: el, preventDefault: true, stopPropagation: true },
    )

    const escEvent = makeKeyEvent({ key: 'Escape', cancelable: true })
    el.dispatchEvent(escEvent)
    expect(escEvent.defaultPrevented).toBe(true)

    // Wrong modifier doesn't trigger save
    el.dispatchEvent(makeKeyEvent({ key: 'S', ctrlKey: true, shiftKey: true }))
    expect(events).toEqual(['esc'])

    // Case-insensitive match with exact modifiers
    el.dispatchEvent(makeKeyEvent({ key: 'S', ctrlKey: true, shiftKey: false }))
    el.dispatchEvent(makeKeyEvent({ key: 'ArrowUp' }))
    el.dispatchEvent(makeKeyEvent({ key: 'ArrowDown' }))
    expect(events).toEqual(['esc', 'save', 'ArrowUp', 'ArrowDown'])

    cleanup()
    el.dispatchEvent(makeKeyEvent({ key: 'Escape' }))
    expect(events.length).toBe(4)

    // Disabled hook ignores everything
    const disabledMock = mock(() => {})
    const cleanupDisabled = useKeyboard({ key: 'Enter', handler: disabledMock }, { enabled: false })
    document.dispatchEvent(makeKeyEvent({ key: 'Enter' }))
    expect(disabledMock).not.toHaveBeenCalled()
    cleanupDisabled()
  })

  it('useLocalStorage reads, updates via value/fn, removes, and handles corrupt JSON via onError', () => {
    const errors: Error[] = []
    window.localStorage.setItem('bad-json', '{not valid')
    const bad = useLocalStorage('bad-json', { fallback: true }, { onError: e => errors.push(e) })
    expect(bad.value).toEqual({ fallback: true })
    expect(errors.length).toBe(1)

    const store = useLocalStorage('counter', 10)
    expect(store.value).toBe(10)
    store.setValue(20)
    expect(store.value).toBe(20)
    expect(window.localStorage.getItem('counter')).toBe('20')
    store.setValue(prev => prev + 5)
    expect(store.value).toBe(25)
    expect(window.localStorage.getItem('counter')).toBe('25')
    store.removeValue()
    expect(store.value).toBe(10)
    expect(window.localStorage.getItem('counter')).toBeNull()

    // Pre-existing value with custom serializer/deserializer
    window.localStorage.setItem('custom', 'val:42')
    const custom = useLocalStorage('custom', 0, {
      serializer: v => `val:${v}`,
      deserializer: s => Number(s.replace('val:', '')),
    })
    expect(custom.value).toBe(42)
    custom.setValue(99)
    expect(window.localStorage.getItem('custom')).toBe('val:99')
  })

  it('useMediaQuery and breakpoint helpers handle modern and legacy matchMedia APIs', () => {
    const origMatchMedia = window.matchMedia
    try {
      let currentMatches = true
      const listeners: Array<(e: MediaQueryListEvent) => void> = []

      window.matchMedia = ((query: string) => ({
        matches: query === Breakpoints.dark ? true : currentMatches,
        media: query,
        onchange: null,
        addEventListener: (_type: string, cb: (e: MediaQueryListEvent) => void) => listeners.push(cb),
        removeEventListener: () => {},
        addListener: () => {},
        removeListener: () => {},
        dispatchEvent: () => true,
      })) as unknown as typeof window.matchMedia

      const mq = useMediaQuery('(min-width: 768px)')
      expect(mq.matches).toBe(true)
      expect(typeof mq.updateMatches).toBe('function')
      // Change event updates live getter
      listeners[0]({ matches: false } as MediaQueryListEvent)
      expect(mq.matches).toBe(false)
      // updateMatches re-reads current MediaQueryList.matches
      mq.updateMatches()
      expect(mq.matches).toBe(true)

      expect(useBreakpoint('md').matches).toBe(true)
      expect(useIsMobile().matches).toBe(true)
      expect(useIsDesktop().matches).toBe(true)
      expect(useIsDarkMode().matches).toBe(true)
      expect(usePrefersReducedMotion().matches).toBe(true)

      // Legacy addListener branch when addEventListener is absent
      currentMatches = false
      const legacyListeners: Array<(e: MediaQueryListEvent) => void> = []
      window.matchMedia = ((query: string) => ({
        matches: false,
        media: query,
        addListener: (cb: (e: MediaQueryListEvent) => void) => legacyListeners.push(cb),
      })) as unknown as typeof window.matchMedia

      const legacy = useMediaQuery('(max-width: 500px)', { defaultValue: true })
      expect(legacy.matches).toBe(false)
      expect(legacyListeners.length).toBe(1)
    }
    finally {
      window.matchMedia = origMatchMedia
    }
  })
})
