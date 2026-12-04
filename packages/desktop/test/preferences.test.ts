import type { Preferences } from '../src/preferences'
import { afterAll, afterEach, describe, expect, mock, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createPreferences } from '../src/preferences'

interface AppPrefs {
  theme: 'dark' | 'light'
  fontSize: number
  autoSave: boolean
  window: { width: number, height: number, tags: string[] }
}

const DEFAULT_PREFS: AppPrefs = {
  theme: 'dark',
  fontSize: 14,
  autoSave: true,
  window: { width: 1024, height: 768, tags: ['main'] },
}

const tempDirs: string[] = []
const openStores: Array<Preferences<Record<string, unknown>>> = []

function makeTempFile(filename = 'prefs.json'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stx-prefs-test-'))
  tempDirs.push(dir)
  return path.join(dir, filename)
}

function track<T extends Record<string, unknown>>(store: Preferences<T>): Preferences<T> {
  openStores.push(store as unknown as Preferences<Record<string, unknown>>)
  return store
}

async function waitFor(predicate: () => boolean, timeoutMs = 1500, intervalMs = 20): Promise<boolean> {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    if (predicate())
      return true
    await new Promise(resolve => setTimeout(resolve, intervalMs))
  }
  return predicate()
}

afterEach(() => {
  while (openStores.length > 0) {
    openStores.pop()!.close()
  }
})

afterAll(() => {
  for (const dir of tempDirs) {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

// =============================================================================
// 1. Defaults, CRUD & No-op Equality
// =============================================================================

describe('createPreferences — defaults, get/set/has/delete/getAll/reset', () => {
  test('returns default values initially and reports has() as false until set', () => {
    const file = makeTempFile()
    const prefs = track(createPreferences<AppPrefs>({
      name: 'test-app',
      defaults: DEFAULT_PREFS,
      path: file,
      watch: false,
    }))

    expect(prefs.path).toBe(file)
    expect(prefs.get('theme')).toBe('dark')
    expect(prefs.get('fontSize')).toBe(14)
    expect(prefs.get('autoSave')).toBe(true)
    expect(prefs.get('window')).toEqual({ width: 1024, height: 768, tags: ['main'] })

    expect(prefs.has('theme')).toBe(false)
    expect(prefs.has('fontSize')).toBe(false)

    const all = prefs.getAll()
    expect(all).toEqual(DEFAULT_PREFS)
    // Mutating returned snapshot does not mutate internal state
    all.theme = 'light'
    expect(prefs.get('theme')).toBe('dark')
  })

  test('setting an identical primitive or deeply equal nested object is a no-op', () => {
    const file = makeTempFile()
    const prefs = track(createPreferences<AppPrefs>({
      name: 'test-noop',
      defaults: DEFAULT_PREFS,
      path: file,
      watch: false,
    }))

    const onTheme = mock(() => {})
    const onWindow = mock(() => {})
    const onAny = mock(() => {})
    prefs.onChange('theme', onTheme)
    prefs.onChange('window', onWindow)
    prefs.onAnyChange(onAny)

    // Identical to default primitive
    prefs.set('theme', 'dark')
    // Identical to default nested object
    prefs.set('window', { width: 1024, height: 768, tags: ['main'] })

    expect(onTheme).not.toHaveBeenCalled()
    expect(onWindow).not.toHaveBeenCalled()
    expect(onAny).not.toHaveBeenCalled()
    expect(prefs.has('theme')).toBe(false)
    expect(prefs.has('window')).toBe(false)

    // Change nested object, then set identical copy again
    prefs.set('window', { width: 1280, height: 800, tags: ['main', 'wide'] })
    expect(onWindow).toHaveBeenCalledTimes(1)
    expect(onAny).toHaveBeenCalledTimes(1)

    prefs.set('window', { width: 1280, height: 800, tags: ['main', 'wide'] })
    expect(onWindow).toHaveBeenCalledTimes(1)
    expect(onAny).toHaveBeenCalledTimes(1)
  })

  test('delete of unset key is a no-op; delete of set key reverts to default and notifies', () => {
    const file = makeTempFile()
    const prefs = track(createPreferences<AppPrefs>({
      name: 'test-delete',
      defaults: DEFAULT_PREFS,
      path: file,
      watch: false,
    }))

    const onFontSize = mock((_newVal: number, _oldVal: number) => {})
    const onAny = mock((_key: keyof AppPrefs, _val: unknown, _old: unknown) => {})
    prefs.onChange('fontSize', onFontSize)
    prefs.onAnyChange(onAny)

    // Delete unset key -> no-op
    prefs.delete('fontSize')
    expect(onFontSize).not.toHaveBeenCalled()
    expect(onAny).not.toHaveBeenCalled()

    // Set then delete
    prefs.set('fontSize', 20)
    expect(prefs.has('fontSize')).toBe(true)
    expect(prefs.get('fontSize')).toBe(20)

    prefs.delete('fontSize')
    expect(prefs.has('fontSize')).toBe(false)
    expect(prefs.get('fontSize')).toBe(14)
    expect(onFontSize).toHaveBeenCalledTimes(2)
    expect(onFontSize.mock.calls[1]).toEqual([14, 20])
    expect(onAny.mock.calls[1]).toEqual(['fontSize', 14, 20])
  })

  test('reset reverts all set keys to defaults and notifies only previously set keys', () => {
    const file = makeTempFile()
    const prefs = track(createPreferences<AppPrefs>({
      name: 'test-reset',
      defaults: DEFAULT_PREFS,
      path: file,
      watch: false,
    }))

    prefs.set('theme', 'light')
    prefs.set('fontSize', 18)

    const notified: Array<{ key: string, value: unknown, oldValue: unknown }> = []
    prefs.onAnyChange((key, value, oldValue) => {
      notified.push({ key: String(key), value, oldValue })
    })
    const onAutoSave = mock(() => {})
    prefs.onChange('autoSave', onAutoSave)

    prefs.reset()

    expect(prefs.get('theme')).toBe('dark')
    expect(prefs.get('fontSize')).toBe(14)
    expect(prefs.has('theme')).toBe(false)
    expect(prefs.has('fontSize')).toBe(false)
    expect(onAutoSave).not.toHaveBeenCalled()
    expect(notified.sort((a, b) => a.key.localeCompare(b.key))).toEqual([
      { key: 'fontSize', value: 14, oldValue: 18 },
      { key: 'theme', value: 'dark', oldValue: 'light' },
    ])

    // Disk file should contain defaults immediately after reset, and no stale debounced write should overwrite later edits
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'))
    expect(saved).toEqual(DEFAULT_PREFS)
  })

  test('reset cancels pending debounced writes so stale timer does not fire redundantly', async () => {
    const file = makeTempFile('reset-debounce.json')
    const prefs = track(createPreferences<AppPrefs>({
      name: 'test-reset-debounce',
      defaults: DEFAULT_PREFS,
      path: file,
      watch: false,
    }))

    prefs.set('theme', 'light')
    prefs.reset()
    // Overwrite file externally to verify no stale debounced write from set('theme', 'light') clobbers it
    fs.writeFileSync(file, JSON.stringify({ ...DEFAULT_PREFS, fontSize: 99 }, null, 2), 'utf8')
    await new Promise(resolve => setTimeout(resolve, 90))
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).fontSize).toBe(99)
  })
})

// =============================================================================
// 2. Listeners, Unsubscribe & Error Isolation
// =============================================================================

describe('createPreferences — listeners and error isolation', () => {
  test('supports multiple onChange/onAnyChange listeners, unsubscribe, and isolates throwing handlers', () => {
    const file = makeTempFile()
    const prefs = track(createPreferences<AppPrefs>({
      name: 'test-listeners',
      defaults: DEFAULT_PREFS,
      path: file,
      watch: false,
    }))

    const badKeyHandler = mock(() => {
      throw new Error('key listener failed')
    })
    const goodKeyHandler = mock((_v: string, _o: string) => {})
    const badAnyHandler = mock(() => {
      throw new Error('any listener failed')
    })
    const goodAnyHandler = mock((_k: keyof AppPrefs, _v: unknown, _o: unknown) => {})

    const unsubBadKey = prefs.onChange('theme', badKeyHandler)
    const unsubGoodKey = prefs.onChange('theme', goodKeyHandler)
    prefs.onAnyChange(badAnyHandler)
    const unsubGoodAny = prefs.onAnyChange(goodAnyHandler)

    expect(() => prefs.set('theme', 'light')).not.toThrow()
    expect(badKeyHandler).toHaveBeenCalledTimes(1)
    expect(goodKeyHandler).toHaveBeenCalledTimes(1)
    expect(goodKeyHandler.mock.calls[0]).toEqual(['light', 'dark'])
    expect(badAnyHandler).toHaveBeenCalledTimes(1)
    expect(goodAnyHandler).toHaveBeenCalledTimes(1)
    expect(goodAnyHandler.mock.calls[0]).toEqual(['theme', 'light', 'dark'])

    // Unsubscribe and verify double-unsubscribe is safe
    unsubBadKey()
    unsubBadKey()
    unsubGoodAny()

    prefs.set('theme', 'dark')
    expect(badKeyHandler).toHaveBeenCalledTimes(1)
    expect(goodKeyHandler).toHaveBeenCalledTimes(2)
    expect(goodAnyHandler).toHaveBeenCalledTimes(1)

    unsubGoodKey()
    prefs.set('theme', 'light')
    expect(goodKeyHandler).toHaveBeenCalledTimes(2)
  })
})

// =============================================================================
// 3. Persistence, Debounced Save, Flush on close(), Corrupt JSON, Nested Dirs
// =============================================================================

describe('createPreferences — persistence & filesystem edge cases', () => {
  test('auto-creates deeply nested missing parent directories', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'stx-prefs-nested-'))
    tempDirs.push(root)
    const nestedFile = path.join(root, 'a', 'b', 'c', 'settings.json')

    const prefs = track(createPreferences<AppPrefs>({
      name: 'test-nested',
      defaults: DEFAULT_PREFS,
      path: nestedFile,
      watch: false,
    }))

    expect(fs.existsSync(path.dirname(nestedFile))).toBe(true)
    prefs.set('theme', 'light')
    prefs.close()

    expect(fs.existsSync(nestedFile)).toBe(true)
    expect(JSON.parse(fs.readFileSync(nestedFile, 'utf8')).theme).toBe('light')
  })

  test('debounces rapid writes and flushes pending writes immediately on close()', async () => {
    const file = makeTempFile()
    const prefs = track(createPreferences<AppPrefs>({
      name: 'test-debounce',
      defaults: DEFAULT_PREFS,
      path: file,
      watch: false,
    }))

    prefs.set('fontSize', 16)
    prefs.set('fontSize', 18)
    prefs.set('fontSize', 22)

    // Before the 50ms debounce fires, file has not been created yet
    expect(fs.existsSync(file)).toBe(false)

    // Calling close() flushes synchronously
    prefs.close()
    expect(fs.existsSync(file)).toBe(true)
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).fontSize).toBe(22)
  })

  test('writes debounced changes to disk after debounce delay and persists across instances', async () => {
    const file = makeTempFile()
    const prefs1 = track(createPreferences<AppPrefs>({
      name: 'test-persist',
      defaults: DEFAULT_PREFS,
      path: file,
      watch: false,
    }))

    prefs1.set('theme', 'light')
    prefs1.set('fontSize', 24)

    const written = await waitFor(() => fs.existsSync(file), 500)
    expect(written).toBe(true)

    const prefs2 = track(createPreferences<AppPrefs>({
      name: 'test-persist',
      defaults: DEFAULT_PREFS,
      path: file,
      watch: false,
    }))

    expect(prefs2.get('theme')).toBe('light')
    expect(prefs2.get('fontSize')).toBe(24)
    expect(prefs2.get('autoSave')).toBe(true)
    expect(prefs2.has('theme')).toBe(true)
  })

  test('recovers cleanly to defaults when existing JSON file is corrupt or truncated', () => {
    const file = makeTempFile('corrupt.json')
    fs.writeFileSync(file, '{ "theme": "light", BROKEN_JSON', 'utf8')

    const prefs = track(createPreferences<AppPrefs>({
      name: 'test-corrupt',
      defaults: DEFAULT_PREFS,
      path: file,
      watch: false,
    }))

    expect(prefs.getAll()).toEqual(DEFAULT_PREFS)
    expect(prefs.has('theme')).toBe(false)

    // Subsequent writes repair the file
    prefs.set('theme', 'light')
    prefs.close()
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).theme).toBe('light')
  })
})

// =============================================================================
// 4. File Watcher (watch: true)
// =============================================================================

describe('createPreferences — file watching', () => {
  test('creates initial file, notifies on external edits, and stops watching after close()', async () => {
    const file = makeTempFile('watched.json')
    const prefs = track(createPreferences<AppPrefs>({
      name: 'test-watch',
      defaults: DEFAULT_PREFS,
      path: file,
      watch: true,
    }))

    // Watcher setup creates the file if it did not exist
    expect(fs.existsSync(file)).toBe(true)

    // Wait past the 100ms self-write suppression window from initial _save()
    await new Promise(resolve => setTimeout(resolve, 160))

    const themeChanges: Array<[string, string]> = []
    const anyChanges: Array<[string, unknown, unknown]> = []
    prefs.onChange('theme', (val, old) => themeChanges.push([val, old]))
    prefs.onAnyChange((key, val, old) => anyChanges.push([String(key), val, old]))

    const updated: AppPrefs = { ...DEFAULT_PREFS, theme: 'light', fontSize: 19 }
    fs.writeFileSync(file, JSON.stringify(updated, null, 2), 'utf8')

    const received = await waitFor(() => themeChanges.length > 0 && prefs.get('fontSize') === 19, 1500)
    expect(received).toBe(true)
    expect(prefs.get('theme')).toBe('light')
    expect(prefs.get('fontSize')).toBe(19)
    expect(themeChanges[0]).toEqual(['light', 'dark'])
    expect(anyChanges.some(([k, v]) => k === 'fontSize' && v === 19)).toBe(true)

    // Unchanged keys should not fire spurious change notifications
    expect(anyChanges.some(([k]) => k === 'autoSave')).toBe(false)

    // After close(), external modifications do not notify
    prefs.close()
    const countBefore = themeChanges.length
    fs.writeFileSync(file, JSON.stringify({ ...DEFAULT_PREFS, theme: 'dark' }, null, 2), 'utf8')
    await new Promise(resolve => setTimeout(resolve, 150))
    expect(themeChanges.length).toBe(countBefore)
  })
})
