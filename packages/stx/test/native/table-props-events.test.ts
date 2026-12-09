/**
 * CraftMacTable-backed FlatList props/events and mountNativeScreen storage reads
 * (stacksjs/stx#2335, craft-native/craft#624).
 */
import { describe, expect, it } from 'bun:test'
import { translateHtmlToIR } from '../../src/native/compiler/html-to-ir'
import { NATIVE_EVENT_NAMES } from '../../src/native/event-names'
import { NATIVE_BOOLEAN_PROPS, nativePropName } from '../../src/native/prop-names'
import { compileNativeScreen, mountNativeScreen } from '../../src/native/testing'

describe('CraftMacTable FlatList props and events (#2335)', () => {
  it('preserves camelCase table props and boolean table flag', () => {
    expect(nativePropName('selectionmode')).toBe('selectionMode')
    expect(nativePropName('selection-mode')).toBe('selectionMode')
    expect(nativePropName('selectionMode')).toBe('selectionMode')
    expect(nativePropName('selectedkeys')).toBe('selectedKeys')
    expect(nativePropName('selected-keys')).toBe('selectedKeys')
    expect(nativePropName('selectedKeys')).toBe('selectedKeys')
    expect(NATIVE_BOOLEAN_PROPS.has('table')).toBe(true)
  })

  it('maps table events in NATIVE_EVENT_NAMES and retains them through html-to-ir', async () => {
    expect(NATIVE_EVENT_NAMES['selection-change']).toBe('onSelectionChange')
    expect(NATIVE_EVENT_NAMES.selectionchange).toBe('onSelectionChange')
    expect(NATIVE_EVENT_NAMES['row-activate']).toBe('onRowActivate')
    expect(NATIVE_EVENT_NAMES.rowactivate).toBe('onRowActivate')
    expect(NATIVE_EVENT_NAMES['sort-change']).toBe('onSortChange')
    expect(NATIVE_EVENT_NAMES.sortchange).toBe('onSortChange')
    expect(NATIVE_EVENT_NAMES['row-context-menu']).toBe('onRowContextMenu')
    expect(NATIVE_EVENT_NAMES.rowcontextmenu).toBe('onRowContextMenu')

    const { root, diagnostics } = await translateHtmlToIR(
      `<div data-native="FlatList" table selectionMode="single" selectedKeys='["row-1"]' columns='[{"key":"name","title":"Name"}]' @selection-change="onSel($event)" @row-activate="onAct($event)" @sort-change="onSort($event)" @row-context-menu="onMenu($event)"></div>`,
    )
    expect(diagnostics).toEqual([])
    expect(root.type).toBe('FlatList')
    expect(root.props).toMatchObject({
      table: true,
      selectionMode: 'single',
      selectedKeys: ['row-1'],
      columns: [{ key: 'name', title: 'Name' }],
    })
    expect(root.props.selectionmode).toBeUndefined()
    expect(root.props.selectedkeys).toBeUndefined()
    expect(root.events).toEqual({
      onSelectionChange: 'onSel($event)',
      onRowActivate: 'onAct($event)',
      onSortChange: 'onSort($event)',
      onRowContextMenu: 'onMenu($event)',
    })
  })

  it('delivers camelCase table props, reactive selectedKeys updates, and table events on a mounted screen', async () => {
    const compiled = await compileNativeScreen(`<script client>
const mode = state('single')
const selected = state(['row-1'])
const cols = [{ key: 'name', title: 'Name' }, { key: 'status', title: 'Status' }]
const log = []
window.probe = { mode, selected, log }
function onSelection(e) { log.push(['selection', e.keys]) }
function onActivate(e) { log.push(['activate', e.key, e.index]) }
function onSort(e) { log.push(['sort', e.column, e.direction]) }
function onContext(e) { log.push(['context', e.key, e.x, e.y]) }
</script>
<View>
  <FlatList
    testID="keys-table"
    table
    :selectionMode="mode()"
    :selectedKeys="selected()"
    :columns="cols"
    @selection-change="onSelection($event)"
    @row-activate="onActivate($event)"
    @sort-change="onSort($event)"
    @row-context-menu="onContext($event)"
  />
</View>`, { name: 'MacTableScreen', minify: false })

    const phone = mountNativeScreen(compiled.code, 'MacTableScreen', { platform: 'macos' })
    try {
      await phone.settle()
      const list = phone.byTestID('keys-table')!
      expect(list.type).toBe('FlatList')
      expect(list.props.table).toBe(true)
      expect(list.props.selectionMode).toBe('single')
      expect(list.props.selectedKeys).toEqual(['row-1'])
      expect(list.props.columns).toEqual([
        { key: 'name', title: 'Name' },
        { key: 'status', title: 'Status' },
      ])
      expect(list.props.selectionmode).toBeUndefined()
      expect(list.props.selectedkeys).toBeUndefined()
      expect(list.events.onSelectionChange).toBeDefined()
      expect(list.events.onRowActivate).toBeDefined()
      expect(list.events.onSortChange).toBeDefined()
      expect(list.events.onRowContextMenu).toBeDefined()

      // Reactive updates keep camelCase prop names.
      phone.context.probe.mode.set('multiple')
      phone.context.probe.selected.set(['row-1', 'row-2'])
      await phone.settle()
      const updated = phone.byTestID('keys-table')!
      expect(updated.props.selectionMode).toBe('multiple')
      expect(updated.props.selectedKeys).toEqual(['row-1', 'row-2'])
      expect(updated.props.selectionmode).toBeUndefined()
      expect(updated.props.selectedkeys).toBeUndefined()

      // Dispatch all four CraftMacTable events.
      phone.press(updated, 'onSelectionChange', { keys: ['row-2'] })
      phone.press(updated, 'onRowActivate', { key: 'row-2', index: 1 })
      phone.press(updated, 'onSortChange', { column: 'name', direction: 'asc' })
      phone.press(updated, 'onRowContextMenu', { key: 'row-2', x: 40, y: 120 })
      await phone.settle()

      expect(phone.context.probe.log).toEqual([
        ['selection', ['row-2']],
        ['activate', 'row-2', 1],
        ['sort', 'name', 'asc'],
        ['context', 'row-2', 40, 120],
      ])
    }
    finally {
      phone.unmount()
    }
  })
})

describe('mountNativeScreen SecureStorage.get and Storage.get (#2335)', () => {
  it('answers async SecureStorage.get and Storage.get from seeded and mutated stores without options.native', async () => {
    const compiled = await compileNativeScreen(`<script client>
const results = state({})
window.probe = { results }
onMount(async () => {
  const initialToken = await craft.secureStorage.get('auth.token')
  const missingSecret = await craft.secureStorage.get('missing')
  const initialPrefs = await craft.storage.get('prefs')
  const missingPref = await craft.storage.get('nope')

  await craft.secureStorage.set('auth.token', 'next-token')
  await craft.storage.set('prefs', { sort: 'desc', dense: true })
  const updatedToken = await craft.secureStorage.get('auth.token')
  const updatedPrefs = await craft.storage.get('prefs')

  await craft.secureStorage.remove('auth.token')
  await craft.storage.remove('prefs')
  const afterRemoveToken = await craft.secureStorage.get('auth.token')
  const afterRemovePrefs = await craft.storage.get('prefs')

  results.set({
    initialToken,
    missingSecret,
    initialPrefs,
    missingPref,
    updatedToken,
    updatedPrefs,
    afterRemoveToken,
    afterRemovePrefs,
  })
})
</script><View><Text>ok</Text></View>`, { name: 'StorageGetScreen', minify: false })

    const phone = mountNativeScreen(compiled.code, 'StorageGetScreen', {
      secureStorage: { 'auth.token': 'seed-token' },
      storage: { prefs: { sort: 'asc', dense: false } },
    })
    try {
      await phone.waitFor(() => 'afterRemovePrefs' in phone.context.probe.results(), 'storage reads')
      expect(phone.context.probe.results()).toEqual({
        initialToken: 'seed-token',
        missingSecret: null,
        initialPrefs: { sort: 'asc', dense: false },
        missingPref: null,
        updatedToken: 'next-token',
        updatedPrefs: { sort: 'desc', dense: true },
        afterRemoveToken: null,
        afterRemovePrefs: null,
      })
    }
    finally {
      phone.unmount()
    }
  })

  it('still lets an explicit options.native callback override SecureStorage.get and Storage.get', async () => {
    const compiled = await compileNativeScreen(`<script client>
const out = state(null)
window.probe = { out }
onMount(async () => {
  out.set({
    secret: await craft.secureStorage.get('k'),
    stored: await craft.storage.get('s'),
  })
})
</script><View><Text>ok</Text></View>`, { name: 'StorageOverrideScreen', minify: false })

    const phone = mountNativeScreen(compiled.code, 'StorageOverrideScreen', {
      secureStorage: { k: 'seed' },
      storage: { s: 'seed-s' },
      native: (mod, method) => {
        if (mod === 'SecureStorage' && method === 'get') return 'override-secret'
        if (mod === 'Storage' && method === 'get') return { override: true }
        return undefined
      },
    })
    try {
      await phone.waitFor(() => phone.context.probe.out() !== null, 'overridden storage reads')
      expect(phone.context.probe.out()).toEqual({
        secret: 'override-secret',
        stored: { override: true },
      })
    }
    finally {
      phone.unmount()
    }
  })
})
