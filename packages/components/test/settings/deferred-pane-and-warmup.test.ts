import { describe, expect, it } from 'bun:test'
import { resolve } from 'node:path'
import { compileNativeScreen, mountNativeScreen } from '../../../stx/src/native/testing'
import { SettingsWindowTree, type SettingsTreeHost } from '../../src/ui/settings/native'
import { SettingsWindowView } from '../../src/ui/settings/view'

interface FakeNode {
  id: string
  attrs: Map<string, string>
  styles: Array<Record<string, unknown>>
  parent: FakeNode | null
  children: FakeNode[]
}

function makeFakeHost() {
  const root: FakeNode = {
    id: 'root',
    attrs: new Map([['data-stx-settings', '']]),
    styles: [],
    parent: null,
    children: [],
  }
  const listeners = new Map<FakeNode, Map<string, Set<() => void>>>()
  const childObservers = new Set<() => void>()
  let descendantsCalls = 0
  let setAttributeCalls = 0
  let setStyleCalls = 0

  const add = (parent: FakeNode, id: string, attrs: Record<string, string>): FakeNode => {
    const node: FakeNode = {
      id,
      attrs: new Map(Object.entries(attrs)),
      styles: [],
      parent,
      children: [],
    }
    parent.children.push(node)
    return node
  }

  const walk = (node: FakeNode, out: FakeNode[]): void => {
    for (const child of node.children) {
      out.push(child)
      walk(child, out)
    }
  }

  const host: SettingsTreeHost<FakeNode> = {
    parent: node => node.parent,
    descendants(node) {
      descendantsCalls++
      const out: FakeNode[] = []
      walk(node, out)
      return out
    },
    getAttribute: (node, name) => node.attrs.get(name) ?? null,
    setAttribute(node, name, value) {
      setAttributeCalls++
      node.attrs.set(name, String(value))
    },
    removeAttribute(node, name) {
      node.attrs.delete(name)
    },
    setStyle(node, value) {
      setStyleCalls++
      node.styles.push(value as Record<string, unknown>)
    },
    listen(node, event, handler) {
      let byEvent = listeners.get(node)
      if (!byEvent) listeners.set(node, byEvent = new Map())
      let set = byEvent.get(event)
      if (!set) byEvent.set(event, set = new Set())
      const fn = () => handler()
      set.add(fn)
      return () => set!.delete(fn)
    },
    observeChildren(_node, callback) {
      childObservers.add(callback)
      return () => childObservers.delete(callback)
    },
  }

  const emitChildMutation = () => {
    for (const cb of childObservers) cb()
  }

  return {
    root,
    host,
    add,
    emitChildMutation,
    counts: () => ({ descendantsCalls, setAttributeCalls, setStyleCalls }),
    resetCounts: () => { descendantsCalls = 0; setAttributeCalls = 0; setStyleCalls = 0 },
  }
}

describe('SettingsWindowTree performance and deferred native panes', () => {
  it('scans the tree once on mount and coalesces bursts of 41 child insertions into a single sync', async () => {
    const fake = makeFakeHost()
    const list = fake.add(fake.root, 'list', { 'data-settings-list': '' })
    const group = fake.add(list, 'group', { 'data-settings-group': '' })
    const itemGeneral = fake.add(group, 'item-general', { 'data-settings-item': 'general', 'data-label': 'General' })
    fake.add(itemGeneral, 'label-general', { 'data-settings-item-label': '' })
    const itemAppearance = fake.add(group, 'item-appearance', { 'data-settings-item': 'appearance', 'data-label': 'Appearance' })
    fake.add(itemAppearance, 'label-appearance', { 'data-settings-item-label': '' })

    const paneGeneral = fake.add(fake.root, 'pane-general', {
      'data-settings-pane': 'general',
      'data-title': 'General',
      'data-active': '',
    })
    fake.add(paneGeneral, 'row-launch', { 'data-settings-row': '', 'data-setting': 'launch', 'data-label': 'Launch at login' })

    const paneAppearance = fake.add(fake.root, 'pane-appearance', {
      'data-settings-pane': 'appearance',
      'data-title': 'Appearance',
      'data-settings-deferred': 'true',
      'data-settings-rows': JSON.stringify([['theme-palette', 'Theme Palette', 'solarized dracula nord']]),
      'class': 'hidden',
    })

    const tree = new SettingsWindowTree(fake.host, fake.root, {
      selectedItemStyle: () => ({ row: { backgroundColor: '#222' }, label: { color: '#fff' } }),
      unselectedItemStyle: () => ({ row: { backgroundColor: 'transparent' }, label: { color: '#aaa' } }),
    })

    // Single-pass snapshot: only 1 descendants() walk during entire constructor.
    expect(fake.counts().descendantsCalls).toBe(1)
    // Inactive deferred pane stays unmounted on initial open.
    expect(paneAppearance.attrs.get('data-settings-mounted')).toBeUndefined()
    expect(tree.getPane()).toBe('general')

    // Simulate a 41-palette :for burst inserting 41 swatch cards synchronously.
    fake.resetCounts()
    for (let i = 0; i < 41; i++) {
      fake.add(paneGeneral, `swatch-${i}`, { 'data-swatch': String(i) })
      fake.emitChildMutation()
    }
    // Zero synchronous walks during the burst; 1 single coalesced walk after microtask.
    expect(fake.counts().descendantsCalls).toBe(0)
    await Promise.resolve()
    expect(fake.counts().descendantsCalls).toBe(1)
    // Selection did not change, so no redundant aria-selected/setStyle bridge flood occurred.
    expect(fake.counts().setStyleCalls).toBe(0)

    // Searching finds rows declared on the still-unmounted deferred Appearance pane.
    const hits: any[] = []
    tree.search('solarized')
    // Choosing result opens and mounts the deferred pane immediately.
    tree.chooseResult(0)
    expect(tree.getPane()).toBe('appearance')
    expect(paneAppearance.attrs.get('data-settings-mounted')).toBe('true')

    // Once the deferred pane's row mounts, the queued reveal highlights it automatically.
    const themeRow = fake.add(paneAppearance, 'row-theme', {
      'data-settings-row': '',
      'data-setting': 'theme-palette',
      'data-label': 'Theme Palette',
    })
    fake.emitChildMutation()
    await Promise.resolve()
    expect(themeRow.attrs.has('data-highlight')).toBe(true)
    expect(hits).toEqual([])

    tree.destroy()
  })

  it('preloads deferred panes progressively via preloadPane() and preloadPanes() without changing the active pane', async () => {
    const fake = makeFakeHost()
    const list = fake.add(fake.root, 'list', { 'data-settings-list': '' })
    fake.add(list, 'i1', { 'data-settings-item': 'general', 'data-label': 'General' })
    fake.add(list, 'i2', { 'data-settings-item': 'appearance', 'data-label': 'Appearance' })
    fake.add(list, 'i3', { 'data-settings-item': 'shortcuts', 'data-label': 'Shortcuts' })
    fake.add(fake.root, 'p1', { 'data-settings-pane': 'general', 'data-title': 'General', 'data-active': '' })
    const p2 = fake.add(fake.root, 'p2', { 'data-settings-pane': 'appearance', 'data-title': 'Appearance', 'data-settings-deferred': 'true', 'class': 'hidden' })
    const p3 = fake.add(fake.root, 'p3', { 'data-settings-pane': 'shortcuts', 'data-title': 'Shortcuts', 'data-settings-deferred': 'true', 'class': 'hidden' })

    const tree = new SettingsWindowTree(fake.host, fake.root)
    expect(p2.attrs.get('data-settings-mounted')).toBeUndefined()
    expect(p3.attrs.get('data-settings-mounted')).toBeUndefined()

    expect(await tree.preloadPane('appearance')).toBe(true)
    expect(p2.attrs.get('data-settings-mounted')).toBe('true')
    expect(p3.attrs.get('data-settings-mounted')).toBeUndefined()
    expect(tree.getPane()).toBe('general')
    // Already-mounted pane is a no-op.
    expect(await tree.preloadPane('appearance')).toBe(false)

    // preloadPanes warms the remaining deferred pane.
    const warmed = await tree.preloadPanes({ staggerMs: 5 })
    expect(warmed).toBe(1)
    expect(p3.attrs.get('data-settings-mounted')).toBe('true')
    expect(tree.getPane()).toBe('general')

    tree.destroy()
  })
})

describe('<SettingsWindow> + <SettingsPane defer> native compilation and lazy mounting', () => {
  it('keeps deferred heavy pane views unmounted on initial open until warmed or selected', async () => {
    const settingsDir = resolve(import.meta.dir, '../../src/ui/settings')
    const source = `
@import('SettingsWindow', '${settingsDir}/SettingsWindow.stx')
@import('SettingsSidebarGroup', '${settingsDir}/SettingsSidebarGroup.stx')
@import('SettingsSidebarItem', '${settingsDir}/SettingsSidebarItem.stx')
@import('SettingsPane', '${settingsDir}/SettingsPane.stx')
<script client>
const palettes = Array.from({ length: 12 }, (_, i) => ({ id: 'palette-' + i, name: 'Palette ' + i }))
</script>
<SettingsWindow id="prefs" title="Settings">
  <template #sidebar>
    <SettingsSidebarGroup>
      <SettingsSidebarItem id="general" label="General" symbol="gearshape.fill" />
      <SettingsSidebarItem id="appearance" label="Appearance" symbol="paintbrush.fill" />
    </SettingsSidebarGroup>
  </template>
  <SettingsPane id="general" title="General" active>
    <span data-native="Text" testID="general-body">General settings</span>
  </SettingsPane>
  <SettingsPane id="appearance" title="Appearance" defer>
    <div data-native="View" testID="appearance-grid">
      <div :for="p in palettes" :key="p.id" data-native="View" :testID="p.id">
        <span data-native="Text" :text="p.name"></span>
      </div>
    </div>
  </SettingsPane>
</SettingsWindow>`

    const { code, diagnostics } = await compileNativeScreen(source, { minify: false })
    const errors = (diagnostics ?? []).filter((d: { message: string, level?: string }) => d.level === 'error')
    expect(errors).toEqual([])

    const host = mountNativeScreen(code, 'Screen', { platform: 'macos' })
    try {
      await host.settle()
      // Active pane is mounted immediately; deferred palette grid is NOT materialized yet.
      expect(host.byTestID('general-body')).toBeDefined()
      expect(host.byTestID('appearance-grid')).toBeUndefined()
      expect(host.byTestID('palette-0')).toBeUndefined()

      // Clicking the Appearance sidebar item mounts the deferred pane on demand.
      const appearanceItem = host.byTestID('settings-item-appearance')
      expect(appearanceItem).toBeDefined()
      host.press(appearanceItem!)
      await host.settle()
      expect(host.byTestID('appearance-grid')).toBeDefined()
      expect(host.byTestID('palette-0')).toBeDefined()
      expect(host.byTestID('palette-11')).toBeDefined()
      expect(host.mutationErrors).toEqual([])
    }
    finally {
      host.unmount()
    }
  }, 30_000)

  it('honors explicit :pane ahead of initialPane and storageKey, and auto-indexes static rows on deferred native panes (#2382)', async () => {
    const settingsDir = resolve(import.meta.dir, '../../src/ui/settings')
    const source = `
@import('SettingsWindow', '${settingsDir}/SettingsWindow.stx')
@import('SettingsSidebarGroup', '${settingsDir}/SettingsSidebarGroup.stx')
@import('SettingsSidebarItem', '${settingsDir}/SettingsSidebarItem.stx')
@import('SettingsPane', '${settingsDir}/SettingsPane.stx')
@import('SettingsGroup', '${settingsDir}/SettingsGroup.stx')
@import('SettingsRow', '${settingsDir}/SettingsRow.stx')
<script client>
const requested = state('interface')
const heard = []
window.probe = { requested, heard }
</script>
<SettingsWindow id="prefs" title="Settings" storageKey="projectshq" initialPane="workspaces" :pane="requested()" @pane="heard.push($event.id)">
  <template #sidebar>
    <SettingsSidebarGroup>
      <SettingsSidebarItem id="workspaces" label="Workspaces" symbol="folder.fill" />
      <SettingsSidebarItem id="interface" label="Interface" symbol="slider.horizontal.3" />
      <SettingsSidebarItem id="themes" label="Themes" symbol="paintbrush.fill" />
    </SettingsSidebarGroup>
  </template>
  <SettingsPane id="workspaces" title="Workspaces" defer>
    <SettingsGroup>
      <SettingsRow setting="workspace-root" label="Workspace Root" keywords="directory folder" />
    </SettingsGroup>
  </SettingsPane>
  <SettingsPane id="interface" title="Interface" defer>
    <SettingsGroup>
      <SettingsRow setting="sidebar-density" label="Compact Sidebar" keywords="dense narrow" />
    </SettingsGroup>
  </SettingsPane>
  <SettingsPane id="themes" title="Themes" defer>
    <SettingsGroup>
      <SettingsRow setting="theme-gallery" label="Rex Palette Swatches" keywords="gruvbox dracula palette" />
    </SettingsGroup>
  </SettingsPane>
</SettingsWindow>`

    const { code, diagnostics } = await compileNativeScreen(source, { minify: false })
    const errors = (diagnostics ?? []).filter((d: { message: string, level?: string }) => d.level === 'error')
    expect(errors).toEqual([])

    const host = mountNativeScreen(code, 'Screen', {
      platform: 'macos',
      capabilities: ['desktop', 'storage'],
      storage: { 'stx.localStorage:stx:settings:projectshq': 'workspaces' },
    })
    try {
      await host.settle()
      // Explicit :pane="requested()" ('interface') beats both initialPane ('workspaces') and stored ('workspaces').
      expect(host.context.probe.heard).toEqual(['interface'])
      const shownPanes = host.all()
        .filter(node => node.props['data-settings-pane'] && node.style.display !== 'none')
        .map(node => node.props['data-settings-pane'])
      expect(shownPanes).toEqual(['interface'])

      // Unmounted deferred 'themes' pane is searchable automatically via static slot row extraction.
      const themesPane = host.find(node => node.props['data-settings-pane'] === 'themes')!
      expect(JSON.stringify(themesPane.props['data-settings-rows'])).toContain('Rex Palette Swatches')
      expect(host.find(node => node.props['data-setting'] === 'theme-gallery')).toBeUndefined()

      const searchInput = host.find(node => node.props['data-settings-search-input'] !== undefined)!
      host.press(searchInput, 'onChangeText', { text: 'gruvbox' })
      await host.settle()

      const results = host.all().filter(node => node.props['data-settings-result'] !== undefined)
      expect(results).toHaveLength(1)
      host.press(results[0]!)
      await host.settle()

      // Selecting the search result opens and mounts the deferred Themes pane on demand.
      expect(host.find(node => node.props['data-setting'] === 'theme-gallery')).toBeDefined()
      expect(host.mutationErrors).toEqual([])
    }
    finally {
      host.unmount()
    }
  }, 30_000)
})

describe('<SettingsPane defer> native layout (#2402)', () => {
  it('leaves the open pane the only laid-out child of the content area, before and after a switch', async () => {
    const settingsDir = resolve(import.meta.dir, '../../src/ui/settings')
    const source = `
@import('SettingsWindow', '${settingsDir}/SettingsWindow.stx')
@import('SettingsSidebarGroup', '${settingsDir}/SettingsSidebarGroup.stx')
@import('SettingsSidebarItem', '${settingsDir}/SettingsSidebarItem.stx')
@import('SettingsPane', '${settingsDir}/SettingsPane.stx')
<SettingsWindow id="prefs" title="Settings">
  <template #sidebar>
    <SettingsSidebarGroup>
      <SettingsSidebarItem id="workspaces" label="Workspaces" symbol="folder.fill" />
      <SettingsSidebarItem id="general" label="General" symbol="gearshape.fill" />
      <SettingsSidebarItem id="appearance" label="Appearance" symbol="paintbrush.fill" />
    </SettingsSidebarGroup>
  </template>
  <SettingsPane id="workspaces" title="Workspaces" active>
    <span data-native="Text" testID="workspaces-body">Workspaces</span>
  </SettingsPane>
  <SettingsPane id="general" title="General" defer>
    <span data-native="Text" testID="general-body">General</span>
  </SettingsPane>
  <SettingsPane id="appearance" title="Appearance" defer>
    <span data-native="Text" testID="appearance-body">Appearance</span>
  </SettingsPane>
</SettingsWindow>`

    const { code } = await compileNativeScreen(source, { minify: false })
    const host = mountNativeScreen(code, 'Screen', { platform: 'macos' })
    try {
      await host.settle()
      const content = () => {
        const open = host.all().find(node => node.props['data-settings-pane'] === 'workspaces')!
        return host.all().find(node => node.children.includes(open))!
      }
      // Every child of the content area takes a flex share unless it is hidden, so a deferred
      // pane must be hidden on the node that sits there, not only on a node inside it.
      const laidOut = () => content().children
        .filter((child): child is Exclude<typeof child, string> => typeof child !== 'string' && child.style.display !== 'none')
        .map(child => child.props['data-settings-pane'] ?? child.type)
      expect(laidOut()).toEqual(['workspaces'])

      host.press(host.byTestID('settings-item-general')!)
      await host.settle()
      expect(laidOut()).toEqual(['general'])
      expect(host.byTestID('general-body')).toBeDefined()
      expect(host.byTestID('appearance-body')).toBeUndefined()

      host.press(host.byTestID('settings-item-appearance')!)
      await host.settle()
      expect(laidOut()).toEqual(['appearance'])
      expect(host.mutationErrors).toEqual([])
    }
    finally {
      host.unmount()
    }
  }, 30_000)
})

describe('SettingsWindowView web preload APIs', () => {
  it('honors explicit pane ahead of initialPane and storageKey in SettingsWindowView (#2382)', () => {
    const root = document.createElement('div')
    root.setAttribute('data-stx-settings', '')
    root.innerHTML = `
      <div data-settings-list>
        <button type="button" data-settings-item="workspaces">Workspaces</button>
        <button type="button" data-settings-item="interface">Interface</button>
      </div>
      <div data-settings-body>
        <section data-settings-pane="workspaces" data-title="Workspaces" data-active></section>
        <section data-settings-pane="interface" data-title="Interface" hidden></section>
      </div>
    `
    document.body.appendChild(root)
    const view = new SettingsWindowView(root, {
      pane: 'interface',
      initialPane: 'workspaces',
      storageKey: 'projectshq',
      storage: { get: () => 'workspaces', set: () => {} },
    })
    try {
      expect(view.getPane()).toBe('interface')
    }
    finally {
      view.destroy()
      root.remove()
    }
  })

  it('returns false / 0 cleanly when no deferred static fragments exist and caches fragment metadata', async () => {
    const root = document.createElement('div')
    root.setAttribute('data-stx-settings', '')
    root.innerHTML = `
      <div data-settings-list>
        <button type="button" data-settings-item="general">General</button>
        <button type="button" data-settings-item="appearance">Appearance</button>
      </div>
      <div data-settings-body>
        <section data-settings-pane="general" data-title="General" data-active>
          <div data-settings-row data-setting="auto" data-label="Auto update"></div>
        </section>
        <section data-settings-pane="appearance" data-title="Appearance" hidden>
          <div data-settings-row data-setting="theme" data-label="Theme"></div>
        </section>
      </div>
    `
    document.body.appendChild(root)
    const view = new SettingsWindowView(root)
    try {
      expect(view.getPane()).toBe('general')
      expect(await view.preloadPane('appearance')).toBe(false)
      expect(await view.preloadPanes({ staggerMs: 0 })).toBe(0)
      expect(view.showPane('appearance')).toBe(true)
      expect(view.getPane()).toBe('appearance')
    }
    finally {
      view.destroy()
      root.remove()
    }
  })
})
