import { describe, expect, it } from 'bun:test'
import { defaultConfig, fixText, lintText, mergeConfig } from 'pickier'
import type { PickierConfig, PickierPlugin } from 'pickier'
import {
  findMaxAttributesViolations,
  formatMaxAttributesPerLine,
  formatStxContent,
  parseTagAttributes,
} from '../src/formatter'
import {
  stxPickierPlugin,
  stxRecommendedPluginRules,
} from '../src/pickier-plugin'

function makeConfig(
  rules: Record<string, 'off' | 'warn' | 'error' | ['off' | 'warn' | 'error', unknown]> = stxRecommendedPluginRules,
  formatOverrides: Partial<PickierConfig['format']> = {},
): PickierConfig {
  return mergeConfig(defaultConfig, {
    plugins: [stxPickierPlugin as unknown as PickierPlugin],
    pluginRules: rules,
    format: {
      ...defaultConfig.format,
      ...formatOverrides,
    },
  })
}

describe('stxPickierPlugin — real Pickier integration', () => {
  describe('stx/no-dom-selectors', () => {
    it('flags imperative DOM selector calls in client scripts and skips server scripts, strings, and comments', async () => {
      const cfg = makeConfig({ 'stx/no-dom-selectors': 'error' })
      const source = `<script server>
const ignored = document.getElementById('server-only')
</script>
<script client>
// document.getElementById('commented')
const note = "document.querySelector('#string')"
const a = document.getElementById('search-input')
const b = document.querySelector('.panel')
const c = document.querySelectorAll('li')
const d = document.getElementsByClassName('row')
// stx-strict-ignore-next-line
const suppressed = document.getElementById('allowed')
</script>
<input id="search-input" type="text" />`

      const issues = await lintText(source, cfg, 'pages/search.stx')
      const stxIssues = issues.filter(i => i.ruleId === 'stx/no-dom-selectors')
      expect(stxIssues).toHaveLength(4)
      expect(stxIssues.map(i => i.line)).toEqual([7, 8, 9, 10])
    })

    it('auto-fixes getElementById and querySelector("#id") to template ref + useRef().current', async () => {
      const cfg = makeConfig({ 'stx/no-dom-selectors': 'error' })
      const source = `<script client>
const search = document.getElementById('search-box')
const modal = document.querySelector('#confirm-modal')
search?.focus()
</script>
<div>
  <input id="search-box" type="text" />
  <dialog id="confirm-modal" ref="existingModal"></dialog>
</div>`

      const fixed = await fixText(source, cfg, 'components/Search.stx')
      expect(fixed).toContain(`const search = useRef('searchBox').current`)
      expect(fixed).toContain(`const modal = useRef('existingModal').current`)
      expect(fixed).toContain(`<input id="search-box" type="text" ref="searchBox" />`)
      expect(fixed).toContain(`<dialog id="confirm-modal" ref="existingModal"></dialog>`)

      // Re-linting the fixed output reports zero stx/no-dom-selectors issues
      const remaining = (await lintText(fixed, cfg, 'components/Search.stx'))
        .filter(i => i.ruleId === 'stx/no-dom-selectors')
      expect(remaining).toHaveLength(0)
    })

    it('does not corrupt files when no matching id exists or when id is duplicated', async () => {
      const cfg = makeConfig({ 'stx/no-dom-selectors': 'error' })
      const source = `<script client>
const missing = document.getElementById('not-in-template')
const dup = document.getElementById('dup')
</script>
<div id="dup">1</div>
<div id="dup">2</div>`

      const fixed = await fixText(source, cfg, 'pages/ambiguous.stx')
      expect(fixed).toBe(source)
    })
  })

  describe('stx/no-dom-event-listener', () => {
    it('flags document, window, and element addEventListener calls in client scripts', async () => {
      const cfg = makeConfig({ 'stx/no-dom-event-listener': 'error' })
      const source = `<script client>
document.addEventListener('DOMContentLoaded', init)
document.addEventListener('keydown', onKey)
window.addEventListener('resize', onResize, { passive: true })
panel.addEventListener('scroll', onScroll, true)
</script>`

      const issues = (await lintText(source, cfg, 'components/Panel.stx'))
        .filter(i => i.ruleId === 'stx/no-dom-event-listener')
      expect(issues).toHaveLength(4)
    })

    it('auto-fixes DOMContentLoaded to onMount and addEventListener calls to useEventListener', async () => {
      const cfg = makeConfig({ 'stx/no-dom-event-listener': 'error' })
      const source = `<script client>
document.addEventListener('DOMContentLoaded', () => {
  ready.set(true)
})
document.addEventListener('keydown', onKey)
document.addEventListener('click', onDocClick, { passive: true })
window.addEventListener('resize', onResize)
window.addEventListener('scroll', onScroll, true)
panel.addEventListener('wheel', onWheel, { passive: false })
</script>`

      const fixed = await fixText(source, cfg, 'components/Panel.stx')
      expect(fixed).toContain(`onMount(() => {\n  ready.set(true)\n})`)
      expect(fixed).toContain(`useEventListener('keydown', onKey, { target: document })`)
      expect(fixed).toContain(`useEventListener('click', onDocClick, { target: document, passive: true })`)
      expect(fixed).toContain(`useEventListener('resize', onResize)`)
      expect(fixed).toContain(`useEventListener('scroll', onScroll, { capture: true })`)
      expect(fixed).toContain(`useEventListener('wheel', onWheel, { target: panel, passive: false })`)

      const remaining = (await lintText(fixed, cfg, 'components/Panel.stx'))
        .filter(i => i.ruleId === 'stx/no-dom-event-listener')
      expect(remaining).toHaveLength(0)
    })
  })

  describe('stx/prefer-reactivity', () => {
    it('flags imperative DOM writes and auto-fixes document.title assignments to useTitle()', async () => {
      const cfg = makeConfig({ 'stx/prefer-reactivity': 'warn' })
      const source = `<script client>
document.title = 'Dashboard — STX';
box.innerHTML = '<b>Hi</b>'
label.textContent = count()
const node = document.createElement('div')
</script>`

      const issues = (await lintText(source, cfg, 'pages/dash.stx'))
        .filter(i => i.ruleId === 'stx/prefer-reactivity')
      expect(issues).toHaveLength(4)

      const fixed = await fixText(source, cfg, 'pages/dash.stx')
      expect(fixed).toContain(`useTitle('Dashboard — STX');`)
      expect(fixed).not.toContain(`document.title =`)
    })
  })

  describe('stx/max-attributes-per-line', () => {
    it('parses directives, quoted values with spaces/brackets, and boolean props', () => {
      const attrs = parseTagAttributes(
        ` :spaces="spaces" title="a > b" width="264" showSpaceAdd @click.prevent="go('x')" v-model="query"`,
      )
      expect(attrs).toEqual([
        ':spaces="spaces"',
        'title="a > b"',
        'width="264"',
        'showSpaceAdd',
        '@click.prevent="go(\'x\')"',
        'v-model="query"',
      ])
    })

    it('lints and auto-formats massive one-line components via Pickier', async () => {
      const cfg = makeConfig({
        'stx/max-attributes-per-line': ['error', { singleline: 3, multiline: 1 }],
      })
      const source = `<div class="app">
  <Sidebar :spaces="spaces" space="space-4" width="264" placement="static" showSpaceAdd @spaceChange="onChange($event)">
    <SidebarHeader theme="arc" showWindowControls showNavigation showSearch />
  </Sidebar>
</div>`

      const issues = (await lintText(source, cfg, 'pages/workspace.stx'))
        .filter(i => i.ruleId === 'stx/max-attributes-per-line')
      expect(issues).toHaveLength(2)
      expect(issues[0]!.message).toContain('<Sidebar> has 6 attributes on one line (maximum allowed: 3)')
      expect(issues[1]!.message).toContain('<SidebarHeader> has 4 attributes on one line (maximum allowed: 3)')

      const fixed = await fixText(source, cfg, 'pages/workspace.stx')
      expect(fixed).toBe(`<div class="app">
  <Sidebar
    :spaces="spaces"
    space="space-4"
    width="264"
    placement="static"
    showSpaceAdd
    @spaceChange="onChange($event)"
  >
    <SidebarHeader
      theme="arc"
      showWindowControls
      showNavigation
      showSearch
    />
  </Sidebar>
</div>`)

      // Running fixText / lintText again is idempotent with 0 violations
      expect(await fixText(fixed, cfg, 'pages/workspace.stx')).toBe(fixed)
      const remaining = (await lintText(fixed, cfg, 'pages/workspace.stx'))
        .filter(i => i.ruleId === 'stx/max-attributes-per-line')
      expect(remaining).toHaveLength(0)
    })

    it('supports numeric option shorthand, multiline > 1, componentsOnly, and skips script/style', async () => {
      const source = `<script client>
const s = '<BigTag a="1" b="2" c="3" d="4" />'
</script>
<div a="1" b="2" c="3" d="4">
  <Card a="1" b="2" c="3" d="4" />
</div>`

      // componentsOnly: true ignores <div> and wraps only <Card>
      const compViolations = findMaxAttributesViolations(source, { singleline: 2, multiline: 2, componentsOnly: true })
      expect(compViolations).toHaveLength(1)
      expect(compViolations[0]!.tagName).toBe('Card')

      const formatted = formatMaxAttributesPerLine(source, { singleline: 2, multiline: 2, componentsOnly: true })
      expect(formatted).toContain(`<div a="1" b="2" c="3" d="4">`)
      expect(formatted).toContain(`  <Card\n    a="1" b="2"\n    c="3" d="4"\n  />`)
      expect(formatted).toContain(`const s = '<BigTag a="1" b="2" c="3" d="4" />'`)

      // Numeric shorthand in Pickier config (`['error', 2]`)
      const numCfg = makeConfig({ 'stx/max-attributes-per-line': ['error', 2] })
      const numIssues = (await lintText('<Card a="1" b="2" c="3" />', numCfg, 'c.stx'))
        .filter(i => i.ruleId === 'stx/max-attributes-per-line')
      expect(numIssues).toHaveLength(1)
    })

    it('integrates with formatStxContent({ maxAttributesPerLine }) and stays idempotent', () => {
      const input = `<div><Card title="Hello" subtitle="World" variant="elevated" interactive /></div>`
      const once = formatStxContent(input, { maxAttributesPerLine: 2 })
      expect(once).toBe(`<div>\n  <Card\n    title="Hello"\n    subtitle="World"\n    variant="elevated"\n    interactive\n  />\n</div>\n`)
      const twice = formatStxContent(once, { maxAttributesPerLine: 2 })
      expect(twice).toBe(once)
    })

    it('treats multi-line brace expression attributes (including arrow functions) as one attribute', () => {
      const source = `<Form
  validationSchema={{
    username: { required: true },
    password: {
      validate: (value) => {
        if (value.length > 8) return null
        return 'Too short'
      },
    },
  }}
  onSubmit={handleSubmit}
/>`
      expect(findMaxAttributesViolations(source, { singleline: 3, multiline: 1 })).toEqual([])
      expect(formatMaxAttributesPerLine(source, { singleline: 3, multiline: 1 })).toBe(source)
    })
  })

  describe('stx-strict bridged rules in Pickier', () => {
    it('flags and auto-fixes member-path bare event handlers (@click="store.save")', async () => {
      const cfg = makeConfig({ 'stx/no-bare-function-ref-in-event': 'error' })
      const source = `<button @click="authStore.submit">Save</button>`
      const issues = (await lintText(source, cfg, 'components/Login.stx'))
        .filter(i => i.ruleId === 'stx/no-bare-function-ref-in-event')
      expect(issues).toHaveLength(1)

      const fixed = await fixText(source, cfg, 'components/Login.stx')
      expect(fixed).toBe(`<button @click="authStore.submit($event)">Save</button>`)
    })
  })
})
