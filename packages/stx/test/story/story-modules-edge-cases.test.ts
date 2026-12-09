import type { AddonContext, StoryAddon } from '../../src/story/addons'
import type { AnalyzedComponent, ServerStoryFile, StoryAnalyzedProp, StoryContext } from '../../src/story/types'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'bun:test'
import { a11yAddon, actionsAddon, applyDecorators, backgroundsAddon, docsAddon, getAddon, getAddonPanels, getAddons, getToolbarItems, i18nAddon, initializeAddons, measureAddon, outlineAddon, performanceAddon, registerAddon, registerBuiltinAddons, stateAddon, unregisterAddon, viewportAddon } from '../../src/story/addons'
import { autoGenerateCommand, autoGenerateStories, generateStoryContent, generateStoryForComponent } from '../../src/story/auto-stories'
import { BookmarksManager, getBookmarksPanelHtml, getBookmarksPanelStyles, getBookmarksScript } from '../../src/story/bookmarks'
import { generateCompiledOutputPanel, getCompiledOutput, getCompiledOutputScript, getCompiledOutputStyles } from '../../src/story/compiled-output'
import { exportDesignTokens, generateComponentCatalog, generateComponentDocs, generateDocsIndex, generateStoryDocs } from '../../src/story/docs-generator'
import { cssColorToFigma, exportToFigma, exportToFigmaFile, figmaColorToCss, generateFigmaImportCode, generateFigmaPluginManifest } from '../../src/story/figma-export'
import { defaultShortcuts, formatShortcutKey, getShortcutsModalHtml, getShortcutsScript, getShortcutsStyles } from '../../src/story/keyboard-shortcuts'
import { formatValidationResult, generateValidationErrorsHTML, getValidationScript, getValidationStyles, validateProps } from '../../src/story/props-validation'
import { buildPersistedSearchIndex, getOrBuildSearchIndex, isIndexStale, loadSearchIndex, saveSearchIndex, searchIndex } from '../../src/story/search-index'
import { generateCodePanel, getCodePanelStyles, getComponentSource, getCopyCodeScript, getHighlightStyles, getOpenInVSCodeScript, getPropsJson, getStoryCode, highlightCode } from '../../src/story/ui/code-panel'
import { createControlsPanelState, generateAutoPropsDisabled, generateControlsPanel, getControlsPanelStyles } from '../../src/story/ui/controls-panel'

function makeStoryContext(root: string, storyFiles: ServerStoryFile[] = []): StoryContext {
  return {
    root,
    mode: 'dev',
    storyFiles,
    config: {
      enabled: true,
      outDir: '.stx/story',
      storyMatch: ['**/*.story.stx'],
      storyIgnored: ['**/node_modules/**'],
      tree: {
        file: 'title',
        order: 'asc',
        groups: [],
      },
      theme: { title: 'Test Story' },
      responsivePresets: [
        { label: 'Mobile', width: 375, height: 667 },
        { label: 'Desktop', width: 1280, height: 800 },
      ],
      backgroundPresets: [
        { label: 'White', color: '#ffffff' },
        { label: 'Dark', color: '#111827', contrastColor: '#ffffff' },
      ],
      autoApplyContrastColor: false,
      port: 6006,
    },
  }
}

function makeAnalyzedComponent(overrides: Partial<AnalyzedComponent> = {}): AnalyzedComponent {
  return {
    name: 'Button',
    path: '/components/Button.stx',
    description: 'Primary action button',
    props: [
      { name: 'label', type: 'string', required: true, default: 'Click me', description: 'Button label' },
      { name: 'disabled', type: 'boolean', required: false, default: false, description: 'Disabled state' },
      { name: 'size', type: 'string', required: false, default: 'md', options: ['sm', 'md', 'lg'] },
      { name: 'count', type: 'number', required: false, default: 1 },
    ],
    slots: [
      { name: 'default', description: 'Main content' },
      { name: 'icon', description: 'Leading icon' },
    ],
    dependencies: ['Icon', 'Spinner'],
    cssClasses: ['bg-blue-500', 'text-white', 'p-4', 'font-bold', 'rounded-lg', 'border-gray-200', 'shadow-md'],
    directives: [
      { name: 'if', count: 2 },
      { name: 'foreach', count: 1 },
    ],
    category: 'Inputs',
    tags: ['interactive', 'form'],
    ...overrides,
  }
}

function makeStoryFile(overrides: Partial<ServerStoryFile> = {}): ServerStoryFile {
  return {
    id: 'story-button',
    path: '/components/Button.story.stx',
    relativePath: 'components/Button.story.stx',
    fileName: 'Button.story',
    story: {
      id: 'button',
      title: 'Button',
      variants: [
        {
          id: 'default',
          title: 'Default',
          state: { label: 'Click <me>', count: 3, active: true, meta: { a: 1 } },
          source: '@if(active)<button>{{ label }} ({{ count }}) {{ meta }} {{ missing }}</button>@endif',
        },
        {
          id: 'list',
          title: 'List',
          state: {},
          source: '@foreach(items as item)@unless(hidden)@component("Card")<span>{{ item }}</span>@endcomponent@endunless@endforeach',
        },
      ],
    },
    ...overrides,
  }
}

let tempDir: string

beforeAll(async () => {
  tempDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'stx-story-edge-'))
})

afterAll(async () => {
  await fs.promises.rm(tempDir, { recursive: true, force: true })
})

// =============================================================================
// 1. Addons System (addons.ts)
// =============================================================================
describe('Story Addons (addons.ts)', () => {
  afterEach(() => {
    for (const addon of getAddons()) {
      unregisterAddon(addon.id)
    }
  })

  it('registers, retrieves, overwrites, and unregisters addons', () => {
    const custom: StoryAddon = { name: 'Custom', id: 'custom-1' }
    registerAddon(custom)
    expect(getAddon('custom-1')).toBe(custom)
    expect(getAddons().some(a => a.id === 'custom-1')).toBe(true)

    // Overwriting an existing addon replaces it
    const updated: StoryAddon = { name: 'Custom Updated', id: 'custom-1' }
    const origWarn = console.warn
    const warnings: string[] = []
    console.warn = (...args: unknown[]) => { warnings.push(args.map(String).join(' ')) }
    try {
      registerAddon(updated)
    }
    finally {
      console.warn = origWarn
    }
    expect(getAddon('custom-1')?.name).toBe('Custom Updated')
    expect(warnings.some(w => w.includes('custom-1'))).toBe(true)

    expect(unregisterAddon('custom-1')).toBe(true)
    expect(unregisterAddon('custom-1')).toBe(false)
    expect(getAddon('custom-1')).toBeUndefined()
  })

  it('initializes both sync and async addons in registration order', async () => {
    const order: string[] = []
    registerAddon({
      id: 'sync-addon',
      name: 'Sync',
      init: () => { order.push('sync') },
    })
    registerAddon({
      id: 'async-addon',
      name: 'Async',
      init: async () => {
        await Promise.resolve()
        order.push('async')
      },
    })
    registerAddon({
      id: 'no-init',
      name: 'NoInit',
    })

    const ctx = makeStoryContext(tempDir)
    await initializeAddons(ctx)
    expect(order).toEqual(['sync', 'async'])
  })

  it('chains multiple decorators in order and leaves story untouched when none exist', () => {
    const story = makeStoryFile()
    const ctx: AddonContext = {
      story,
      variantId: 'default',
      storyContext: makeStoryContext(tempDir),
      state: {},
    }

    expect(applyDecorators(story, ctx)).toBe(story)

    registerAddon({
      id: 'dec-1',
      name: 'Dec 1',
      decorator: s => ({ ...s, fileName: `${s.fileName}-first` }),
    })
    registerAddon({
      id: 'dec-2',
      name: 'Dec 2',
      decorator: s => ({ ...s, fileName: `${s.fileName}-second` }),
    })

    const decorated = applyDecorators(story, ctx)
    expect(decorated.fileName).toBe('Button.story-first-second')
    expect(story.fileName).toBe('Button.story')
  })

  it('registers all 10 built-in addons and renders their panels and toolbar items', () => {
    registerBuiltinAddons()
    const all = getAddons()
    expect(all.length).toBe(10)

    const panels = getAddonPanels()
    expect(panels.map(p => p.id)).toEqual([
      'actions-panel',
      'docs-panel',
      'performance-panel',
      'state-panel',
      'a11y-panel',
    ])

    const toolbarItems = getToolbarItems()
    expect(toolbarItems.map(t => t.id)).toEqual([
      'viewport-select',
      'background-select',
      'measure-toggle',
      'outline-toggle',
      'locale-select',
    ])

    const ctx: AddonContext = {
      storyContext: makeStoryContext(tempDir),
      state: {},
    }

    expect(actionsAddon.panel!.render(ctx)).toContain('clearActions()')
    expect(docsAddon.panel!.render(ctx)).toContain('addon-docs')
    expect(performanceAddon.panel!.render(ctx)).toContain('measurePerformance()')
    expect(stateAddon.panel!.render(ctx)).toContain('refreshState()')
    expect(a11yAddon.panel!.render(ctx)).toContain('runA11yAudit()')

    const viewportHtml = viewportAddon.toolbar![0].render(ctx)
    expect(viewportHtml).toContain('<option value="375">Mobile</option>')
    expect(viewportHtml).toContain('<option value="1280">Desktop</option>')

    const bgHtml = backgroundsAddon.toolbar![0].render(ctx)
    expect(bgHtml).toContain('<option value="#ffffff">White</option>')
    expect(bgHtml).toContain('<option value="#111827">Dark</option>')

    expect(measureAddon.toolbar![0].render(ctx)).toContain('toggleMeasure()')
    expect(outlineAddon.toolbar![0].render(ctx)).toContain('toggleOutline()')
    const i18nHtml = i18nAddon.toolbar![0].render(ctx)
    expect(i18nHtml).toContain('<option value="en">EN</option>')
    expect(i18nHtml).toContain('<option value="ja">JA</option>')
  })
})

// =============================================================================
// 2. Auto Stories (auto-stories.ts)
// =============================================================================
describe('Auto Stories (auto-stories.ts)', () => {
  it('generates story content with defaults, boolean variants, and enum variants', () => {
    const comp = makeAnalyzedComponent()
    const content = generateStoryContent(comp)

    expect(content).toContain('Primary action button')
    expect(content).toContain(`import Button from './Button.stx'`)
    expect(content).toContain(`@story('Default')`)
    expect(content).toContain(`@story('Disabled (true)')`)
    expect(content).toContain(`@story('Disabled (false)')`)
    expect(content).toContain(`@story('Size: sm')`)
    expect(content).toContain(`@story('Size: md')`)
    expect(content).toContain(`@story('Size: lg')`)
    expect(content).toContain('label="Click me"')
    expect(content).toContain(':count="1"')
    expect(content).toContain(':disabled="false"')
  })

  it('respects generateVariants: false and includeDefaults: false', () => {
    const comp = makeAnalyzedComponent({ description: undefined })
    const content = generateStoryContent(comp, { generateVariants: false, includeDefaults: false })

    expect(content).toContain('Stories for Button component')
    expect(content).toContain(`@story('Default')`)
    expect(content).not.toContain('Disabled (true)')
    expect(content).not.toContain('Size: sm')
    expect(content).toContain('<Button  />')
  })

  it('formats camelCase prop names cleanly in generated variant titles', () => {
    const comp = makeAnalyzedComponent({
      props: [
        { name: 'isLoading', type: 'boolean', required: false, default: false },
        { name: 'buttonVariant', type: 'string', required: false, options: ['solid', 'ghost'] },
      ],
    })
    const content = generateStoryContent(comp)
    expect(content).toContain(`@story('Is Loading (true)')`)
    expect(content).toContain(`@story('Button Variant: solid')`)
  })

  it('autoGenerateStories discovers nested components, skips existing, overwrites when enabled, and writes to outputDir', async () => {
    const compDir = path.join(tempDir, 'auto-stories-components')
    const subDir = path.join(compDir, 'ui')
    const outDir = path.join(tempDir, 'auto-stories-out')
    await fs.promises.mkdir(subDir, { recursive: true })

    const alertPath = path.join(subDir, 'Alert.stx')
    await fs.promises.writeFile(
      alertPath,
      `<script>\nconst dismissible = true\nconst title = 'Notice'\n</script>\n<div class="alert">{{ title }}</div>`,
    )

    // Single component helper
    const singleContent = await generateStoryForComponent(alertPath)
    expect(singleContent).toContain(`import Alert from './Alert.stx'`)
    expect(singleContent).toContain(`@story('Default')`)

    // First run creates story in-place
    const first = await autoGenerateStories({ componentsDir: compDir })
    expect(first.length).toBe(1)
    expect(first[0].status).toBe('created')
    expect(fs.existsSync(path.join(subDir, 'Alert.story.stx'))).toBe(true)

    // Second run without overwrite skips existing
    const second = await autoGenerateStories({ componentsDir: compDir, overwrite: false })
    expect(second.length).toBe(1)
    expect(second[0].status).toBe('skipped')
    expect(second[0].content).toBe('')

    // Third run with overwrite updates existing
    const third = await autoGenerateStories({ componentsDir: compDir, overwrite: true })
    expect(third.length).toBe(1)
    expect(third[0].status).toBe('updated')

    // Writing to a separate outputDir creates even with overwrite: false when outputDir has no story yet
    const toOut = await autoGenerateStories({ componentsDir: compDir, outputDir: outDir, overwrite: false })
    expect(toOut[0].status).toBe('created')
    expect(toOut[0].storyPath).toBe(path.join(outDir, 'Alert.story.stx'))
    expect(fs.existsSync(path.join(outDir, 'Alert.story.stx'))).toBe(true)

    // Re-running into outputDir without overwrite skips existing story in outputDir
    const toOutSkip = await autoGenerateStories({ componentsDir: compDir, outputDir: outDir, overwrite: false })
    expect(toOutSkip[0].status).toBe('skipped')
    expect(toOutSkip[0].storyPath).toBe(path.join(outDir, 'Alert.story.stx'))

    // Default '**/*.stx' glob discovers top-level component files directly inside componentsDir too
    const topFile = path.join(compDir, 'TopBadge.stx')
    await fs.promises.writeFile(topFile, '<span>Badge</span>')
    const withDefaultGlob = await autoGenerateStories({ componentsDir: compDir })
    expect(withDefaultGlob.some(r => r.componentPath === topFile && r.status === 'created')).toBe(true)
  })

  it('autoGenerateCommand runs without throwing and prints summary', async () => {
    const cmdDir = path.join(tempDir, 'auto-cmd-dir')
    await fs.promises.mkdir(path.join(cmdDir, 'sub'), { recursive: true })
    await fs.promises.writeFile(path.join(cmdDir, 'sub', 'Chip.stx'), '<span>Chip</span>')

    const logs: string[] = []
    const origLog = console.log
    console.log = (...args: unknown[]) => { logs.push(args.map(String).join(' ')) }
    try {
      await autoGenerateCommand([cmdDir])
    }
    finally {
      console.log = origLog
    }
    expect(logs.some(l => l.includes('Created: 1'))).toBe(true)
    expect(logs.some(l => l.includes('Total: 1'))).toBe(true)
  })
})

// =============================================================================
// 3. Bookmarks (bookmarks.ts)
// =============================================================================
describe('Bookmarks (bookmarks.ts)', () => {
  it('handles CRUD, toggle, persistence, corrupt storage fallback, and import/export', async () => {
    const bmRoot = path.join(tempDir, 'bookmarks-root')
    await fs.promises.mkdir(bmRoot, { recursive: true })

    const manager = new BookmarksManager(bmRoot)
    expect(manager.getAllBookmarks()).toEqual([])

    // save() when not dirty should not create file
    await manager.save()
    expect(fs.existsSync(path.join(bmRoot, '.stx/story/bookmarks.json'))).toBe(false)

    // Add bookmarks
    const b1 = manager.addBookmark('button', 'primary', { label: 'Save' }, { name: 'Save CTA', notes: 'Main button', color: '#3b82f6' })
    const b2 = manager.addBookmark('button', 'danger', { label: 'Delete' })
    expect(b1.name).toBe('Save CTA')
    expect(b2.name).toBe('button/danger')
    expect(manager.getBookmarksForStory('button').length).toBe(2)
    expect(manager.getBookmarksForStory('unknown').length).toBe(0)
    expect(manager.isBookmarked('button', 'primary')).toBe(true)
    expect(manager.isBookmarked('button', 'ghost')).toBe(false)

    // getAllBookmarks returns a shallow copy
    const snapshot = manager.getAllBookmarks()
    snapshot.pop()
    expect(manager.getAllBookmarks().length).toBe(2)

    // Update existing and missing
    const updated = manager.updateBookmark(b1.id, { notes: 'Updated notes', props: { label: 'Submit' } })
    expect(updated?.notes).toBe('Updated notes')
    expect(updated?.props).toEqual({ label: 'Submit' })
    expect(manager.updateBookmark('nonexistent', { name: 'X' })).toBeUndefined()

    // Toggle removes existing, then re-adds
    const toggleOff = manager.toggleBookmark('button', 'danger', { label: 'Delete' })
    expect(toggleOff.added).toBe(false)
    expect(manager.isBookmarked('button', 'danger')).toBe(false)

    const toggleOn = manager.toggleBookmark('button', 'danger', { label: 'Delete' })
    expect(toggleOn.added).toBe(true)
    expect(toggleOn.bookmark).toBeDefined()

    // Save and reload from disk
    await manager.save()
    const reloaded = new BookmarksManager(bmRoot)
    expect(reloaded.getAllBookmarks().length).toBe(2)
    expect(reloaded.getBookmark(b1.id)?.name).toBe('Save CTA')

    // Export and import (merge update + new, and merge=false)
    const exported = reloaded.exportBookmarks()
    const parsed = JSON.parse(exported)
    expect(parsed.version).toBe(1)
    expect(parsed.bookmarks.length).toBe(2)

    const importPayload = JSON.stringify({
      version: 1,
      bookmarks: [
        { ...b1, name: 'Merged Name' },
        { id: 'bm-imported', name: 'Imported', storyId: 'card', variantId: 'v1', props: {}, created: 1 },
      ],
    })
    expect(reloaded.importBookmarks(importPayload, true)).toBe(2)
    expect(reloaded.getBookmark(b1.id)?.name).toBe('Merged Name')
    expect(reloaded.getBookmark('bm-imported')?.storyId).toBe('card')

    // merge=false replaces existing bookmarks cleanly without leaving stale/duplicate entries
    expect(reloaded.importBookmarks(JSON.stringify({ version: 1, bookmarks: [{ id: 'bm-extra', name: 'Extra', storyId: 'x', variantId: 'y', props: {}, created: 2 }] }), false)).toBe(1)
    expect(reloaded.getAllBookmarks().map(b => b.id)).toEqual(['bm-extra'])
    expect(reloaded.deleteBookmark('bm-extra')).toBe(true)
    expect(reloaded.deleteBookmark('bm-extra')).toBe(false)

    // Corrupt JSON on disk gracefully falls back to empty storage
    const corruptRoot = path.join(tempDir, 'bookmarks-corrupt')
    await fs.promises.mkdir(path.join(corruptRoot, '.stx/story'), { recursive: true })
    await fs.promises.writeFile(path.join(corruptRoot, '.stx/story/bookmarks.json'), '{not valid json')
    const corruptMgr = new BookmarksManager(corruptRoot)
    expect(corruptMgr.getAllBookmarks()).toEqual([])
  })

  it('generates bookmarks panel HTML, styles, and client script', () => {
    const emptyHtml = getBookmarksPanelHtml([])
    expect(emptyHtml).toContain('No bookmarks yet')

    const populatedHtml = getBookmarksPanelHtml([
      { id: 'bm-1', name: 'My Bookmark', storyId: 'btn', variantId: 'v1', props: {}, created: 1, notes: 'Note here', color: '#ff0000' },
      { id: 'bm-2', name: 'Plain', storyId: 'btn', variantId: 'v2', props: {}, created: 2 },
    ])
    expect(populatedHtml).toContain('border-left: 3px solid #ff0000')
    expect(populatedHtml).toContain('<div class="bookmark-notes">Note here</div>')
    expect(populatedHtml).toContain(`loadBookmark('bm-1')`)
    expect(populatedHtml).toContain(`deleteBookmark('bm-2')`)

    expect(getBookmarksPanelStyles()).toContain('.bookmarks-panel')
    expect(getBookmarksScript()).toContain('window.__stxBookmarks')
  })
})

// =============================================================================
// 4. Compiled Output (compiled-output.ts)
// =============================================================================
describe('Compiled Output (compiled-output.ts)', () => {
  it('compiles directives, interpolates values with HTML escaping, formats, and minifies', async () => {
    const ctx = makeStoryContext(tempDir)
    const story = makeStoryFile()

    // Missing variant
    expect(await getCompiledOutput(ctx, story, 'missing')).toBe('<!-- Variant not found -->')

    // Missing story object on file
    expect(await getCompiledOutput(ctx, { ...story, story: undefined }, 'default')).toBe('<!-- Variant not found -->')

    // Basic compilation + interpolation
    const compiled = await getCompiledOutput(ctx, story, 'default')
    expect(compiled).toContain('<!-- @if -->')
    expect(compiled).toContain('<!-- @endif -->')
    expect(compiled).toContain('Click &lt;me&gt;')
    expect(compiled).toContain('(3)')
    expect(compiled).toContain('{"a":1}')
    expect(compiled).toContain('{{ missing }}')

    // Directive comments for @foreach, @unless, @component
    const listOut = await getCompiledOutput(ctx, story, 'list')
    expect(listOut).toContain('<!-- @foreach -->')
    expect(listOut).toContain('<!-- @unless -->')
    expect(listOut).toContain('<!-- @component -->')
    expect(listOut).toContain('<!-- @endcomponent -->')
    expect(listOut).toContain('<!-- @endunless -->')
    expect(listOut).toContain('<!-- @endforeach -->')

    // Format option indents nested tags
    const nestedStory = makeStoryFile({
      story: {
        id: 'nested',
        title: 'Nested',
        variants: [{ id: 'v', title: 'V', state: { flag: false }, source: '<div><span>{{ flag }}</span><br/></div>' }],
      },
    })
    const formatted = await getCompiledOutput(ctx, nestedStory, 'v', { format: true })
    expect(formatted).toContain('  <span>false</span>')
    expect(formatted).toContain('  <br/>')

    // Minify option collapses whitespace
    const minified = await getCompiledOutput(ctx, nestedStory, 'v', { format: true, minify: true })
    expect(minified).toBe('<div><span>false</span><br/></div>')
  })

  it('escapes HTML in compiled output panel and returns styles/scripts', () => {
    const panel = generateCompiledOutputPanel('<div class="a" data-x=\'1\'>&amp;</div>')
    expect(panel).toContain('&lt;div class=&quot;a&quot; data-x=&#039;1&#039;&gt;&amp;amp;&lt;/div&gt;')
    expect(getCompiledOutputStyles()).toContain('.stx-compiled-output')
    expect(getCompiledOutputScript()).toContain('toggleCompiledOutput')
  })
})

// =============================================================================
// 5. Docs Generator (docs-generator.ts)
// =============================================================================
describe('Docs Generator (docs-generator.ts)', () => {
  it('generates index grouping categorized and uncategorized components', () => {
    const comps = [
      makeAnalyzedComponent({ name: 'Button', category: 'Inputs' }),
      makeAnalyzedComponent({ name: 'Input', category: 'Inputs', description: undefined }),
      makeAnalyzedComponent({ name: 'Divider', category: undefined, description: 'Horizontal rule' }),
    ]
    const index = generateDocsIndex(comps)
    expect(index).toContain('### Inputs')
    expect(index).toContain('- [Button](./Button.md) - Primary action button')
    expect(index).toContain('- [Input](./Input.md) - No description')
    expect(index).toContain('### Other')
    expect(index).toContain('- [Divider](./Divider.md) - Horizontal rule')

    // Only uncategorized should not render "### Other"
    const uncatOnly = generateDocsIndex([makeAnalyzedComponent({ name: 'Plain', category: undefined })])
    expect(uncatOnly).not.toContain('### Other')
    expect(uncatOnly).toContain('- [Plain](./Plain.md)')
  })

  it('generates full component docs with props, slots, deps, classes, stories, and usage', () => {
    const comp = makeAnalyzedComponent()
    const storyFile = makeStoryFile()

    const doc = generateComponentDocs(comp, storyFile, { includeStories: true })
    expect(doc).toContain('# Button')
    expect(doc).toContain('**Tags:** interactive, form')
    expect(doc).toContain('| label | `string` | ✓ | `"Click me"` | Button label |')
    expect(doc).toContain('| default | Main content |')
    expect(doc).toContain('- Icon')
    expect(doc).toContain('bg-blue-500 text-white')
    expect(doc).toContain('## Examples')
    expect(doc).toContain('### Default')
    expect(doc).toContain('Content goes here')

    // Self-closing usage when no default slot
    const noSlots = makeAnalyzedComponent({
      name: 'Badge',
      slots: [],
      props: [
        { name: 'active', type: 'boolean', required: false, default: true },
        { name: 'text', type: 'string', required: true },
      ],
      dependencies: [],
      cssClasses: [],
      tags: [],
    })
    const badgeDoc = generateComponentDocs(noSlots)
    expect(badgeDoc).not.toContain('## Slots')
    expect(badgeDoc).not.toContain('## Dependencies')
    expect(badgeDoc).not.toContain('## CSS Classes')
    expect(badgeDoc).toContain('<Badge active text="value" />')
  })

  it('writes README.md and component markdown files via generateStoryDocs', async () => {
    const outDir = path.join(tempDir, 'generated-docs')
    const storyFile = makeStoryFile()
    const ctx = makeStoryContext(tempDir, [storyFile])
    const comp = makeAnalyzedComponent()

    await generateStoryDocs(ctx, [comp], { outDir, includeStories: true })

    const readme = await fs.promises.readFile(path.join(outDir, 'README.md'), 'utf-8')
    const buttonDoc = await fs.promises.readFile(path.join(outDir, 'Button.md'), 'utf-8')
    expect(readme).toContain('# Component Documentation')
    expect(buttonDoc).toContain('# Button')
    expect(buttonDoc).toContain('## Examples')
  })

  it('generates JSON catalog and exports deduplicated design tokens', () => {
    const comp = makeAnalyzedComponent()
    const catalog = JSON.parse(generateComponentCatalog([comp]))
    expect(catalog.length).toBe(1)
    expect(catalog[0].name).toBe('Button')
    expect(catalog[0].props.length).toBe(4)

    const tokens = exportDesignTokens([
      comp,
      makeAnalyzedComponent({ name: 'Card', cssClasses: ['bg-blue-500', 'm-2', 'leading-tight', 'shadow-lg'] }),
    ])
    expect(tokens.colors).toContain('bg-blue-500')
    expect(tokens.colors).toContain('text-white')
    expect(tokens.colors).toContain('border-gray-200')
    expect(tokens.colors.filter((c: string) => c === 'bg-blue-500').length).toBe(1)
    expect(tokens.spacing).toEqual(['p-4', 'm-2'])
    expect(tokens.typography).toContain('font-bold')
    expect(tokens.typography).toContain('leading-tight')
    expect(tokens.borders).toContain('rounded-lg')
    expect(tokens.shadows).toEqual(['shadow-md', 'shadow-lg'])
  })
})

// =============================================================================
// 6. Figma Export (figma-export.ts)
// =============================================================================
describe('Figma Export (figma-export.ts)', () => {
  it('exports components to Figma document structure with positioning and options', () => {
    const c1 = makeAnalyzedComponent({ name: 'BtnA' })
    const c2 = makeAnalyzedComponent({ name: 'BtnB', description: undefined, props: [] })

    const doc = exportToFigma([c1, c2], {
      frameWidth: 500,
      frameHeight: 350,
      componentSpacing: 50,
      includeProps: true,
    })

    expect(doc.document.type).toBe('DOCUMENT')
    expect(Object.keys(doc.components).length).toBe(2)

    const canvas = doc.document.children[0] as unknown as { children: Array<{ name: string, absoluteBoundingBox: { x: number, width: number, height: number }, children: Array<{ name: string }> }> }
    expect(canvas.children.length).toBe(2)
    expect(canvas.children[0].absoluteBoundingBox).toEqual({ x: 0, y: 0, width: 500, height: 350 })
    expect(canvas.children[1].absoluteBoundingBox).toEqual({ x: 550, y: 0, width: 500, height: 350 })
    expect(canvas.children[0].children.some(ch => ch.name === 'Props')).toBe(true)
    expect(canvas.children[0].children.some(ch => ch.name === 'Description')).toBe(true)
    expect(canvas.children[1].children.some(ch => ch.name === 'Props')).toBe(false)
    expect(canvas.children[1].children.some(ch => ch.name === 'Description')).toBe(false)

    // includeProps: false omits Props frame even when component has props
    const noPropsDoc = exportToFigma([c1], { includeProps: false })
    const noPropsCanvas = noPropsDoc.document.children[0] as unknown as { children: Array<{ children: Array<{ name: string }> }> }
    expect(noPropsCanvas.children[0].children.some(ch => ch.name === 'Props')).toBe(false)
  })

  it('writes valid Figma JSON file via exportToFigmaFile', async () => {
    const outFile = path.join(tempDir, 'figma', 'components.figma.json')
    await exportToFigmaFile([makeAnalyzedComponent()], outFile)
    const raw = await fs.promises.readFile(outFile, 'utf-8')
    const parsed = JSON.parse(raw)
    expect(parsed.name).toBe('STX Components')
    expect(parsed.version).toBe('1.0.0')
  })

  it('converts CSS colors to Figma colors and back', () => {
    // 3-digit and 4-digit shorthand hex
    expect(cssColorToFigma('#fff')).toEqual({ r: 1, g: 1, b: 1, a: 1 })
    expect(cssColorToFigma('#f0a')).toEqual({ r: 1, g: 0, b: 170 / 255, a: 1 })
    expect(cssColorToFigma('#f008').a).toBeCloseTo(136 / 255, 5)

    // 6-digit hex
    const white = cssColorToFigma('#ffffff')
    expect(white).toEqual({ r: 1, g: 1, b: 1, a: 1 })
    expect(figmaColorToCss(white)).toBe('#ffffff')

    // 8-digit hex with alpha
    const semiRed = cssColorToFigma('#ff000080')
    expect(semiRed.r).toBe(1)
    expect(semiRed.g).toBe(0)
    expect(semiRed.b).toBe(0)
    expect(semiRed.a).toBeCloseTo(128 / 255, 5)

    // rgb() and rgba()
    const rgb = cssColorToFigma('rgb(0, 128, 255)')
    expect(rgb.r).toBe(0)
    expect(rgb.g).toBeCloseTo(128 / 255, 5)
    expect(rgb.b).toBe(1)
    expect(rgb.a).toBe(1)

    const rgba = cssColorToFigma('rgba(255, 0, 128, 0.5)')
    expect(rgba.a).toBe(0.5)
    expect(figmaColorToCss(rgba)).toBe('rgba(255, 0, 128, 0.5)')

    // Unknown CSS color falls back to opaque black
    expect(cssColorToFigma('rebeccapurple')).toEqual({ r: 0, g: 0, b: 0, a: 1 })
  })

  it('generates Figma plugin manifest and import code snippet', () => {
    const manifest = generateFigmaPluginManifest('My Design System') as Record<string, unknown>
    expect(manifest.id).toBe('stx-story-my-design-system')
    expect(manifest.editorType).toEqual(['figma'])

    const code = generateFigmaImportCode([makeAnalyzedComponent({ name: 'Card' })])
    expect(code).toContain('figma.createFrame()')
    expect(code).toContain('Imported Card')
  })
})

// =============================================================================
// 7. Keyboard Shortcuts (keyboard-shortcuts.ts)
// =============================================================================
describe('Keyboard Shortcuts (keyboard-shortcuts.ts)', () => {
  it('formats modifiers and special keys accurately', () => {
    expect(formatShortcutKey({ key: 'k', modifiers: ['meta'], description: '', category: '', action: '' })).toBe('⌘ + K')
    expect(formatShortcutKey({ key: 's', modifiers: ['ctrl', 'alt', 'shift'], description: '', category: '', action: '' })).toBe('Ctrl + Alt + ⇧ + S')
    expect(formatShortcutKey({ key: 'ArrowUp', description: '', category: '', action: '' })).toBe('↑')
    expect(formatShortcutKey({ key: 'ArrowDown', description: '', category: '', action: '' })).toBe('↓')
    expect(formatShortcutKey({ key: 'ArrowLeft', description: '', category: '', action: '' })).toBe('←')
    expect(formatShortcutKey({ key: 'ArrowRight', description: '', category: '', action: '' })).toBe('→')
    expect(formatShortcutKey({ key: 'Enter', description: '', category: '', action: '' })).toBe('↵')
    expect(formatShortcutKey({ key: 'Escape', description: '', category: '', action: '' })).toBe('Esc')
    expect(formatShortcutKey({ key: '?', description: '', category: '', action: '' })).toBe('?')
  })

  it('renders shortcuts modal grouped by category along with styles and script', () => {
    expect(defaultShortcuts.length).toBeGreaterThan(10)

    const defaultHtml = getShortcutsModalHtml()
    expect(defaultHtml).toContain('<h4>Navigation</h4>')
    expect(defaultHtml).toContain('<h4>View</h4>')
    expect(defaultHtml).toContain('<h4>Actions</h4>')
    expect(defaultHtml).toContain('<h4>Help</h4>')
    expect(defaultHtml).toContain('⌘ + K')

    const customHtml = getShortcutsModalHtml([
      { key: 'g', modifiers: ['ctrl'], description: 'Custom action', category: 'Custom', action: 'doCustom' },
    ])
    expect(customHtml).toContain('<h4>Custom</h4>')
    expect(customHtml).toContain('Ctrl + G')
    expect(customHtml).not.toContain('<h4>Navigation</h4>')

    expect(getShortcutsStyles()).toContain('.shortcuts-modal')
    expect(getShortcutsScript()).toContain('window.__stxShortcuts')
  })
})

// =============================================================================
// 8. Props Validation (props-validation.ts)
// =============================================================================
describe('Props Validation (props-validation.ts)', () => {
  const definitions: StoryAnalyzedProp[] = [
    { name: 'title', type: 'string', required: true },
    { name: 'count', type: 'number', required: false },
    { name: 'enabled', type: 'boolean', required: false },
    { name: 'items', type: 'array', required: false },
    { name: 'tags', type: 'string[]', required: false },
    { name: 'scores', type: 'Array<number>', required: false },
    { name: 'config', type: 'object', required: false },
    { name: 'onClick', type: 'function', required: false },
    { name: 'anything', type: 'any', required: false },
    { name: 'id', type: 'string | number', required: false },
    { name: 'nullable', type: 'string | null', required: false },
    { name: 'optionalUndef', type: 'string?', required: false },
    { name: 'size', type: 'string', required: false, options: ['sm', 'md', 'lg'] },
  ]

  it('passes valid props across all supported types', () => {
    const res = validateProps(
      {
        title: 'Hello',
        count: 42,
        enabled: true,
        items: [1, 2],
        tags: ['a'],
        scores: [10],
        config: { a: 1 },
        onClick: () => {},
        anything: Symbol('x'),
        id: 123,
        nullable: null,
        optionalUndef: undefined,
        size: 'md',
      },
      definitions,
    )
    expect(res.valid).toBe(true)
    expect(res.errors).toEqual([])
    expect(res.warnings).toEqual([])
  })

  it('reports missing required props, type mismatches, NaN, array-as-object, invalid options, and unknown props', () => {
    const res = validateProps(
      {
        count: Number.NaN,
        enabled: 'true',
        items: { not: 'array' },
        tags: 'not-array',
        scores: 5,
        config: [1, 2, 3],
        onClick: 'not-a-fn',
        id: true,
        size: 'xl',
        extraProp: 'surprise',
      },
      definitions,
    )

    expect(res.valid).toBe(false)
    const errorProps = res.errors.map(e => e.prop)
    expect(errorProps).toContain('title')
    expect(errorProps).toContain('count')
    expect(errorProps).toContain('enabled')
    expect(errorProps).toContain('items')
    expect(errorProps).toContain('tags')
    expect(errorProps).toContain('scores')
    expect(errorProps).toContain('config')
    expect(errorProps).toContain('onClick')
    expect(errorProps).toContain('id')
    expect(errorProps).toContain('size')

    expect(res.warnings.length).toBe(1)
    expect(res.warnings[0].prop).toBe('extraProp')
  })

  it('rejects null/undefined when type does not allow them', () => {
    const res = validateProps({ title: null, count: undefined }, definitions)
    expect(res.valid).toBe(false)
    expect(res.errors.some(e => e.prop === 'title' && e.message.includes('null'))).toBe(true)
    expect(res.errors.some(e => e.prop === 'count' && e.message.includes('undefined'))).toBe(true)
  })

  it('formats validation results, generates HTML, styles, and client script', () => {
    const ok = { valid: true, errors: [], warnings: [] }
    expect(formatValidationResult(ok)).toBe('✓ All props are valid')
    expect(generateValidationErrorsHTML(ok)).toBe('')

    const warnOnly = { valid: true, errors: [], warnings: [{ prop: 'foo', message: 'Unknown' }] }
    expect(formatValidationResult(warnOnly)).toContain('Warnings:')
    expect(generateValidationErrorsHTML(warnOnly)).toContain('warnings-only')

    const failed = { valid: false, errors: [{ prop: 'title', message: 'Missing' }], warnings: [] }
    expect(formatValidationResult(failed)).toContain('✗ Validation failed:')
    expect(generateValidationErrorsHTML(failed)).toContain('has-errors')

    expect(getValidationStyles()).toContain('.stx-validation-panel')
    const script = getValidationScript([{ name: 'title', type: 'string', required: true }])
    expect(script).toContain('window.__stxValidateProps')
  })
})

// =============================================================================
// 9. Search Index Persistence (search-index.ts)
// =============================================================================
describe('Search Index Persistence (search-index.ts)', () => {
  it('builds, persists, loads, validates version/staleness, and scores search queries', async () => {
    const idxRoot = path.join(tempDir, 'search-idx-root')
    const compFile = path.join(idxRoot, 'components/Button.story.stx')
    await fs.promises.mkdir(path.dirname(compFile), { recursive: true })
    await fs.promises.writeFile(compFile, '<div>Button</div>')

    const ctx = makeStoryContext(idxRoot)

    // Missing index returns null
    expect(await loadSearchIndex(ctx)).toBeNull()

    const files: ServerStoryFile[] = [
      makeStoryFile({ id: '1', path: compFile, fileName: 'Button', relativePath: 'components/Button.story.stx' }),
      makeStoryFile({ id: '2', path: compFile, fileName: 'ButtonGroup', relativePath: 'components/Button.story.stx' }),
      makeStoryFile({ id: '3', path: compFile, fileName: 'IconButton', relativePath: 'components/Button.story.stx' }),
      makeStoryFile({ id: '4', path: compFile, fileName: 'Card', relativePath: 'components/Button.story.stx' }),
    ]

    const components = new Map<string, AnalyzedComponent>([
      ['Button', makeAnalyzedComponent({ name: 'Button' })],
      ['Card', makeAnalyzedComponent({ name: 'Card', description: 'Surface container with button action', props: [{ name: 'elevated', type: 'boolean', required: false }], slots: [{ name: 'footer' }], dependencies: ['Badge'], directives: [] })],
    ])

    const sourceStat = await fs.promises.stat(compFile)
    const entries = buildPersistedSearchIndex(files, components)
    expect(entries.length).toBe(4)
    expect(entries[0].mtime).toBe(sourceStat.mtimeMs)
    expect(entries[0].props).toContain('label')
    expect(entries[0].tags).toContain('slot:default')
    expect(entries[0].tags).toContain('directive:if')
    expect(entries[0].tags).toContain('uses:Icon')
    // Entry without analyzed component still builds cleanly
    expect(entries[1].props).toEqual([])

    await saveSearchIndex(ctx, entries)
    const loaded = await loadSearchIndex(ctx)
    expect(loaded).not.toBeNull()
    expect(loaded!.entries.length).toBe(4)

    // Empty / whitespace query returns all entries
    expect(searchIndex(loaded!, '').length).toBe(4)
    expect(searchIndex(loaded!, '   ').length).toBe(4)

    // Scoring hierarchy: exact name > startsWith > includes > searchText
    const ranked = searchIndex(loaded!, 'button')
    expect(ranked.map(e => e.name)).toEqual(['Button', 'ButtonGroup', 'IconButton', 'Card'])

    // Prop and tag matching
    expect(searchIndex(loaded!, 'elevated')[0].name).toBe('Card')
    expect(searchIndex(loaded!, 'slot:footer')[0].name).toBe('Card')
    expect(searchIndex(loaded!, 'nonexistent-xyz')).toEqual([])

    // Fresh index is not stale (even when file has fractional mtime)
    expect(await isIndexStale(ctx, loaded!)).toBe(false)

    // Touching file into the future makes index stale
    const future = new Date(Date.now() + 60_000)
    await fs.promises.utimes(compFile, future, future)
    expect(await isIndexStale(ctx, loaded!)).toBe(true)

    // Restoring file to an older timestamp also invalidates the persisted index (#2317)
    const restoredOlder = new Date(sourceStat.mtimeMs - 60_000)
    await fs.promises.utimes(compFile, restoredOlder, restoredOlder)
    expect(await isIndexStale(ctx, loaded!)).toBe(true)

    // Rebuilding via ctx.root picks up the restored source mtime even without an absolute file.path
    const relativeOnlyFiles: ServerStoryFile[] = [
      makeStoryFile({ id: '1', path: '/nonexistent/Button.story.stx', fileName: 'Button', relativePath: 'components/Button.story.stx' }),
    ]
    const rebuiltFromRoot = buildPersistedSearchIndex(relativeOnlyFiles, components, ctx.root)
    expect(rebuiltFromRoot[0].mtime).toBe((await fs.promises.stat(compFile)).mtimeMs)
    await saveSearchIndex(ctx, rebuiltFromRoot)
    const reloaded = await loadSearchIndex(ctx)
    expect(await isIndexStale(ctx, reloaded!)).toBe(false)

    // Missing file makes index stale
    const staleMissing = {
      ...loaded!,
      entries: [{ ...loaded!.entries[0], path: 'components/Deleted.story.stx' }],
    }
    expect(await isIndexStale(ctx, staleMissing)).toBe(true)

    // Version mismatch returns null on load
    const indexPath = path.join(idxRoot, '.stx/story/search-index.json')
    await fs.promises.writeFile(indexPath, JSON.stringify({ ...loaded!, version: 999 }))
    expect(await loadSearchIndex(ctx)).toBeNull()

    // getOrBuildSearchIndex rebuilds when forceRebuild=true or version invalid
    const rebuilt = await getOrBuildSearchIndex(ctx, files, components, true)
    expect(rebuilt.length).toBe(4)
  })
})

// =============================================================================
// 10. UI Code Panel (ui/code-panel.ts)
// =============================================================================
describe('UI Code Panel (ui/code-panel.ts)', () => {
  it('generates panel HTML with active tab, reads component source, and formats story code & JSON', async () => {
    const story = makeStoryFile()
    const comp = makeAnalyzedComponent()

    for (const tab of ['source', 'story', 'compiled', 'props'] as const) {
      const html = generateCodePanel(story, comp, tab)
      expect(html).toContain(`class="active" onclick="window.__stxStory.setCodeTab('${tab}')"`)
    }

    const srcFile = path.join(tempDir, 'SampleComp.stx')
    await fs.promises.writeFile(srcFile, '<div>Sample</div>')
    expect(await getComponentSource(srcFile)).toBe('<div>Sample</div>')
    expect(await getComponentSource(path.join(tempDir, 'does-not-exist.stx'))).toBe('// Unable to read source file')

    const storyCode = getStoryCode('Button', {
      label: 'Go',
      disabled: true,
      loading: false,
      count: 5,
      config: { theme: 'dark' },
    })
    expect(storyCode).toContain('label="Go"')
    expect(storyCode).toContain('\n  disabled\n')
    expect(storyCode).toContain(':loading="false"')
    expect(storyCode).toContain(':count="5"')
    expect(storyCode).toContain(`:config="{'theme':'dark'}"`)

    expect(JSON.parse(getPropsJson({ a: 1, b: 'x' }))).toEqual({ a: 1, b: 'x' })
  })

  it('syntax highlights html, stx, json, typescript, javascript and escapes HTML', () => {
    const stxHl = highlightCode('<div class="box">@if(ok){{ title }}<!-- note --></div>', 'stx')
    expect(stxHl).toContain('hl-tag')
    expect(stxHl).toContain('hl-directive')
    expect(stxHl).toContain('hl-interpolation')
    expect(stxHl).toContain('hl-comment')
    expect(stxHl).not.toContain('<div class="box">')

    const jsonHl = highlightCode('{"name": "stx", "count": 42, "ok": true}', 'json')
    expect(jsonHl).toContain('hl-key')
    expect(jsonHl).toContain('hl-string')
    expect(jsonHl).toContain('hl-number')
    expect(jsonHl).toContain('hl-boolean')

    const tsHl = highlightCode(`const x = 'hi'\n// comment\n/* block */\nreturn 123`, 'typescript')
    expect(tsHl).toContain('hl-keyword')
    expect(tsHl).toContain('hl-string')
    expect(tsHl).toContain('hl-number')
    expect(tsHl).toContain('hl-comment')

    const plainHl = highlightCode('<script>alert(1)</script>', 'plaintext')
    expect(plainHl).toContain('&lt;script&gt;alert(1)&lt;/script&gt;')

    expect(getHighlightStyles()).toContain('.hl-keyword')
    expect(getCodePanelStyles()).toContain('.stx-code-panel')
    expect(getCopyCodeScript()).toContain('Copied to clipboard!')
    expect(getOpenInVSCodeScript('/abs/file.stx')).toContain('vscode://file//abs/file.stx')
  })
})

// =============================================================================
// 11. UI Controls Panel (ui/controls-panel.ts)
// =============================================================================
describe('UI Controls Panel (ui/controls-panel.ts)', () => {
  it('initializes state from component defaults and handles null component', () => {
    expect(createControlsPanelState(null)).toEqual({ collapsed: false, values: {}, filter: '' })

    const comp = makeAnalyzedComponent()
    const state = createControlsPanelState(comp)
    expect(state.collapsed).toBe(false)
    expect(state.values).toEqual({
      label: 'Click me',
      disabled: false,
      size: 'md',
      count: 1,
    })
  })

  it('renders empty state, filtered controls, escaped filter value, collapsed state, disabled message, and styles', () => {
    const empty = generateControlsPanel(null, { collapsed: false, values: {}, filter: '' })
    expect(empty).toContain('Select a story to edit props')

    const comp = makeAnalyzedComponent({
      props: [
        { name: 'bgColor', type: 'string', required: false, default: '#ff0000' },
        { name: 'description', type: 'string', required: false, default: 'Long text' },
        { name: 'disabled', type: 'boolean', required: false, default: true },
        { name: 'size', type: 'string', required: false, default: 'md', options: ['sm', 'md', 'lg'] },
      ],
    })
    const state = createControlsPanelState(comp)

    const fullHtml = generateControlsPanel(comp, state)
    expect(fullHtml).toContain('stx-control-color')
    expect(fullHtml).toContain('stx-control-textarea')
    expect(fullHtml).toContain('stx-control-checkbox')
    expect(fullHtml).toContain('stx-control-radio')
    expect(fullHtml).toContain('▶')

    // Case-insensitive filtering & XSS escaping of filter value
    const filtered = generateControlsPanel(comp, { ...state, filter: 'COLOR' })
    expect(filtered).toContain('stx-control-color')
    expect(filtered).not.toContain('stx-control-checkbox')

    const xssFilter = generateControlsPanel(comp, { ...state, filter: '"><script>' })
    expect(xssFilter).toContain('value="&quot;&gt;&lt;script&gt;"')

    // Collapsed panel
    const collapsed = generateControlsPanel(comp, { ...state, collapsed: true })
    expect(collapsed).toContain('stx-controls-panel collapsed')
    expect(collapsed).toContain('◀')

    expect(generateAutoPropsDisabled()).toContain('Auto props are disabled')
    expect(getControlsPanelStyles()).toContain('.stx-controls-panel.collapsed')
  })
})
