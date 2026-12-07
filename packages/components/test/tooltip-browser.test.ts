import { WebView } from 'bun'
import { expect, it } from 'bun:test'
import { join } from 'node:path'
import { getServeModuleBundle, servedClientAssetContent } from '../../stx/src/caching'
import { defaultConfig } from '../../stx/src/config'
import { finalizeCspDocument, hashedCspHeader } from '../../stx/src/csp-hashes'
import { getCssServeAsset } from '../../stx/src/dev-server/serve-css-assets'
import { generateCss } from '../../stx/src/dev-server/ts-css'
import { processDirectives } from '../../stx/src/process'
import { authorizeServeScripts, prepareServePageAssets } from '../../stx/src/serve-page-assets'

it('positions only open tooltips and toggles explicit help without moving focus', async () => {
  const root = join(import.meta.dir, '..')
  const tips = Array.from({ length: 32 }, (_, index) =>
    `<Tooltip content="Hint ${index}" pressToToggle><button id="help-${index}" type="button">Help</button></Tooltip>`).join('')
  const imports = Object.entries({ Tooltip: 'tooltip', Button: 'button', Dialog: 'dialog', DialogPanel: 'dialog' })
    .map(([name, folder]) => `@import('${name}', '${join(root, 'src/ui', folder, name + '.stx')}')`).join('\n')
  const html = await processDirectives(`${imports}
<!doctype html><html><head></head><body>
<script client>const opened = state(false)</script>
<main>${tips}<button id="open-dialog" @click="opened.set(true)">Open dialog</button></main>
<Dialog :open="opened()" @close="opened.set(false)" title="Dialog">
  <DialogPanel>
    <Tooltip content="Shared help copy" pressToToggle><Button ariaLabel="Shared help" type="button">Help</Button></Tooltip>
  </DialogPanel>
</Dialog>
</body></html>`, {}, join(root, 'tooltip-fixture.stx'), { ...defaultConfig, root, cache: false, debug: false }, new Set())
  const css = await generateCss(html, root)
  const instrumentation = `<script>
    const active = { scroll: new Set(), resize: new Set() };
    const add = window.addEventListener.bind(window);
    const remove = window.removeEventListener.bind(window);
    window.addEventListener = (type, handler, options) => {
      active[type]?.add(handler);
      add(type, handler, options);
    };
    window.removeEventListener = (type, handler, options) => {
      active[type]?.delete(handler);
      remove(type, handler, options);
    };
    window.listenerCount = () => [active.scroll.size, active.resize.size];
  </script>`
  const page = html.replace('<head>', '<head>' + instrumentation).replace('</head>', '<style>' + css + '</style></head>')
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response(page, { headers: { 'Content-Type': 'text/html' } }) })
  const view = new WebView({ headless: true, width: 800, height: 600, backend: { type: 'chrome', url: false } })
  try {
    await view.navigate(server.url.href)
    const read = () => view.evaluate(`(() => {
      const button = document.querySelector('#help-0');
      const id = button?.getAttribute('aria-describedby');
      const panel = id && document.getElementById(id);
      return {
        count: listenerCount(),
        ready: !!panel,
        visible: !!panel && getComputedStyle(panel).display !== 'none',
        positioned: !!panel?.style.left,
        focus: document.activeElement?.id,
        text: panel?.textContent.trim()
      };
    })()`) as Promise<{ count: number[], ready: boolean, visible: boolean, positioned: boolean, focus: string, text: string }>
    const waitFor = async (predicate: (data: Awaited<ReturnType<typeof read>>) => boolean) => {
      for (let i = 0; i < 80; i++) {
        if (predicate(await read())) return
        await Bun.sleep(20)
      }
      expect(await read()).toSatisfy(predicate)
    }
    await waitFor(data => data.ready)
    expect(await read()).toMatchObject({ count: [0, 0], text: 'Hint 0', visible: false })
    await view.evaluate("document.querySelector('#help-0').focus()")
    expect(await read()).toMatchObject({ focus: 'help-0', visible: false })
    await view.click('#help-0')
    await waitFor(data => data.visible && data.positioned)
    expect(await read()).toMatchObject({ count: [1, 1], focus: 'help-0' })
    const reads = await view.evaluate(`(async () => {
      await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
      const trigger = document.querySelector('#help-0').parentElement;
      const bounds = trigger.getBoundingClientRect.bind(trigger);
      let reads = 0;
      trigger.getBoundingClientRect = () => { reads++; return bounds() };
      for (let i = 0; i < 20; i++) {
        document.querySelector('main').dispatchEvent(new Event('scroll'));
        window.dispatchEvent(new Event('resize'));
      }
      await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
      return reads;
    })()`)
    expect(reads).toBe(1)

    await view.click('#help-0')
    await waitFor(data => !data.visible)
    expect(await read()).toMatchObject({ count: [0, 0], focus: 'help-0', text: 'Hint 0' })
    await view.click('#help-0')
    await waitFor(data => data.visible)
    await view.evaluate(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))`)
    await waitFor(data => !data.visible)
    expect(await read()).toMatchObject({ count: [0, 0], focus: 'help-0' })

    await view.click('#open-dialog')
    await view.click('button[aria-label="Shared help"]')
    const modalHelp = () => view.evaluate(`(() => {
      const button = document.querySelector('button[aria-label="Shared help"]');
      const ids = button.getAttribute('aria-describedby')?.split(/\\s+/) ?? [];
      const panel = ids.map(id => document.getElementById(id)).find(el => el?.role === 'tooltip');
      return {
        visible: !!panel && getComputedStyle(panel).display !== 'none',
        inert: !!panel?.closest('[inert]'),
        inModal: !!panel?.closest('[aria-modal="true"]'),
        focused: document.activeElement === button,
      };
    })()`)
    expect(await modalHelp()).toMatchObject({ visible: true, inert: false, inModal: true, focused: true })
    await view.press('Escape')
    expect(await modalHelp()).toMatchObject({ visible: false, focused: true })
    expect(await view.evaluate("document.body.style.overflow")).toBe('hidden')
    await view.press('Enter')
    expect(await modalHelp()).toMatchObject({ visible: true, focused: true })
  }
  finally { view.close(); server.stop(true) }
}, 60_000)

it('keeps hover help open across the trigger gap and dismisses it with Escape from another control', async () => {
  const root = join(import.meta.dir, '..')
  const source = `@import('Tooltip', '${join(root, 'src/ui/tooltip/Tooltip.stx')}')
<!doctype html><html><head></head><body><main style="padding:120px 80px">
<Tooltip content="Read this explanation at your own pace"><button id="hover-help">Help</button></Tooltip>
<button id="elsewhere">Elsewhere</button>
</main></body></html>`
  const html = await processDirectives(source, {}, join(root, 'tooltip-hover-fixture.stx'), { ...defaultConfig, root, cache: false, debug: false }, new Set())
  const css = await generateCss(html, root)
  const page = html.replace('</head>', `<style>${css}</style></head>`)
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response(page, { headers: { 'Content-Type': 'text/html' } }) })
  const view = new WebView({ headless: true, width: 800, height: 600, backend: { type: 'chrome', url: false } })
  try {
    await view.navigate(server.url.href)
    const status = () => view.evaluate(`(() => {
      const trigger = document.querySelector('#hover-help');
      const panel = document.getElementById(trigger.getAttribute('aria-describedby'));
      const from = trigger.getBoundingClientRect();
      const to = panel?.getBoundingClientRect();
      return {
        visible: !!panel && getComputedStyle(panel).display !== 'none',
        positioned: !!panel?.style.left,
        focus: document.activeElement?.id,
        x: from.left + from.width / 2,
        triggerY: from.top + from.height / 2,
        gapY: to && (from.top + to.bottom) / 2,
        panelY: to && to.top + to.height / 2,
      };
    })()`) as Promise<{ visible: boolean, positioned: boolean, focus: string, x: number, triggerY: number, gapY: number, panelY: number }>
    const move = (x: number, y: number) => view.cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y })
    await view.evaluate("document.querySelector('#elsewhere').focus()")
    const trigger = await status()
    expect(trigger.visible).toBe(false)
    await move(trigger.x, trigger.triggerY)
    for (let i = 0; i < 80; i++) {
      const current = await status()
      if (current.visible && current.positioned) break
      await Bun.sleep(20)
    }
    const panel = await status()
    expect(panel).toMatchObject({ visible: true, positioned: true, focus: 'elsewhere' })
    expect(panel.panelY).toBeLessThan(panel.gapY)
    expect(panel.gapY).toBeLessThan(panel.triggerY)
    // Cross beside the arrow so the pointer really leaves both elements.
    await move(panel.x + 6, panel.gapY)
    await Bun.sleep(40)
    await move(panel.x, panel.panelY)
    await Bun.sleep(220)
    expect(await status()).toMatchObject({ visible: true, focus: 'elsewhere' })
    await view.press('Escape')
    expect(await status()).toMatchObject({ visible: false, focus: 'elsewhere' })

    await move(panel.x, panel.triggerY)
    expect(await status()).toMatchObject({ visible: true, focus: 'elsewhere' })
    await move(4, 4)
    await Bun.sleep(220)
    expect(await status()).toMatchObject({ visible: false, focus: 'elsewhere' })
  }
  finally { view.close(); server.stop(true) }
}, 60_000)

it('stops positioning an open tooltip that is disabled or torn down', async () => {
  const root = join(import.meta.dir, '..')
  const html = await processDirectives(`@import('Tooltip', '${join(root, 'src/ui/tooltip/Tooltip.stx')}')
<!doctype html><html><head></head><body>
<script client>
const off = state(false)
const shown = state(true)
window.probe = { off, shown }
</script>
<main>
<Tooltip content="Disable me" pressToToggle :disabled="off()"><button id="disable-help" type="button">Help</button></Tooltip>
<div :if="shown()"><Tooltip content="Remove me" pressToToggle><button id="remove-help" type="button">Help</button></Tooltip></div>
</main>
</body></html>`, {}, join(root, 'tooltip-teardown-fixture.stx'), { ...defaultConfig, root, cache: false, debug: false }, new Set())
  const css = await generateCss(html, root)
  const instrumentation = `<script>
    const active = { scroll: new Set(), resize: new Set() };
    const add = window.addEventListener.bind(window);
    const remove = window.removeEventListener.bind(window);
    window.addEventListener = (type, handler, options) => { active[type]?.add(handler); add(type, handler, options) };
    window.removeEventListener = (type, handler, options) => { active[type]?.delete(handler); remove(type, handler, options) };
    window.listenerCount = () => [active.scroll.size, active.resize.size];
    window.pageErrors = [];
    add('error', event => window.pageErrors.push(String(event.message)));
  </script>`
  const page = html.replace('<head>', '<head>' + instrumentation).replace('</head>', '<style>' + css + '</style></head>')
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response(page, { headers: { 'Content-Type': 'text/html' } }) })
  const view = new WebView({ headless: true, width: 800, height: 600, backend: { type: 'chrome', url: false } })
  try {
    await view.navigate(server.url.href)
    const read = (id: string) => view.evaluate(`(() => {
      const button = document.querySelector('#${id}');
      const describedBy = button?.getAttribute('aria-describedby');
      const panel = describedBy && document.getElementById(describedBy);
      return { count: listenerCount(), ready: !!panel, visible: !!panel && getComputedStyle(panel).display !== 'none', errors: pageErrors };
    })()`) as Promise<{ count: number[], ready: boolean, visible: boolean, errors: string[] }>
    const waitFor = async (id: string, predicate: (data: Awaited<ReturnType<typeof read>>) => boolean) => {
      for (let i = 0; i < 80; i++) {
        if (predicate(await read(id))) return
        await Bun.sleep(20)
      }
      expect(await read(id)).toSatisfy(predicate)
    }

    await waitFor('disable-help', data => data.ready)
    await waitFor('remove-help', data => data.ready)
    expect((await read('disable-help')).count).toEqual([0, 0])

    await view.click('#disable-help')
    await waitFor('disable-help', data => data.visible)
    expect((await read('disable-help')).count).toEqual([1, 1])
    await view.evaluate('probe.off.set(true)')
    await waitFor('disable-help', data => !data.visible)
    expect((await read('disable-help')).count).toEqual([0, 0])

    await view.click('#remove-help')
    await waitFor('remove-help', data => data.visible)
    expect((await read('remove-help')).count).toEqual([1, 1])
    await view.evaluate('probe.shown.set(false)')
    for (let i = 0; i < 80 && await view.evaluate(`!!document.querySelector('#remove-help')`); i++) await Bun.sleep(20)
    expect(await view.evaluate(`!!document.querySelector('#remove-help')`)).toBe(false)
    expect(await view.evaluate('listenerCount()')).toEqual([0, 0])
    // The panel was portaled to the body; it leaves with its tooltip.
    expect(await view.evaluate(`Array.from(document.querySelectorAll('[role="tooltip"]')).map(el => el.textContent.trim())`)).toEqual(['Disable me'])
    expect(await view.evaluate('pageErrors')).toEqual([])
  }
  finally { view.close(); server.stop(true) }
}, 60_000)

it('omits closed visual panels from initial HTML, keeps AX descriptions live, and wraps on a narrow viewport under strict CSP (#2297)', async () => {
  const root = join(import.meta.dir, '..')
  const csp = {
    enabled: true,
    precompile: true,
    useHashes: true,
    addMetaTag: true,
    directives: {
      'default-src': ['\'self\''],
      'script-src': ['\'none\''],
      'style-src-elem': ['\'self\'', '\'unsafe-inline\''],
      'style-src-attr': ['\'none\''],
    },
  }
  const source = `@import('Tooltip', '${join(root, 'src/ui/tooltip/Tooltip.stx')}')
<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Composer</title></head><body>
<script client>
const collapsed = state(false)
const submitting = state(false)
const swapped = state(false)
const rows = state([
  { id: 1, label: 'Remove post 1' },
  { id: 2, label: 'Remove post 2' },
  { id: 3, label: 'Remove post 3' },
])
window.__errors = []
window.__violations = []
window.addEventListener('error', event => window.__errors.push(String(event.message)))
window.addEventListener('unhandledrejection', event => window.__errors.push('rejection: ' + String(event.reason)))
window.addEventListener('securitypolicyviolation', event => window.__violations.push(event.violatedDirective))
window.composerProbe = { collapsed, submitting, swapped, rows }
</script>
<header>
  <Tooltip content="Collapse sidebar" :content="collapsed() ? 'Expand sidebar' : 'Collapse sidebar'" position="bottom"><button id="tb-sidebar" type="button">Sidebar</button></Tooltip>
  <Tooltip content="Back" position="bottom"><button id="tb-back" type="button">Back</button></Tooltip>
  <Tooltip content="Forward" position="bottom"><button id="tb-forward" type="button">Forward</button></Tooltip>
  <Tooltip content="Open command palette" position="bottom"><button id="tb-commands" type="button">Commands</button></Tooltip>
  <Tooltip content="Dynamic slot help" position="bottom">
    <button :if="!swapped()" id="slot-first" type="button">First action</button>
    <button :else id="slot-second" type="button">Replacement action</button>
  </Tooltip>
</header>
<main>
  <div x-for="row in rows()" :key="row.id">
    <Tooltip content="Remove post" :content="row.label" position="bottom">
      <button type="button" :aria-label="row.label">Remove</button>
    </Tooltip>
  </div>
  <div style="padding:72px 24px">
    <Tooltip content="Pinned onboarding note" show><button id="pinned-help" type="button">Onboarding</button></Tooltip>
  </div>
</main>
<footer>
  <span id="attach-shortcut" hidden>Ctrl+Shift+A</span>
  <Tooltip content="Attach up to four images or one short video clip to this scheduled post" :disabled="submitting()">
    <button id="footer-attach" type="button" aria-describedby="attach-shortcut">Attach media</button>
  </Tooltip>
  <Tooltip content="Add post to thread" :disabled="submitting()">
    <button id="footer-add" type="button">Add post</button>
  </Tooltip>
</footer>
</body></html>`

  // Strip the single inline layout padding into external CSS so style-src 'self' holds strictly.
  const cleanSource = source.replace('style="padding:72px 24px"', 'class="py-16 px-6"')
  const rendered = await processDirectives(
    cleanSource,
    {},
    join(root, 'tooltip-composer-csp.stx'),
    { ...defaultConfig, root, cache: false, debug: false, minifyClient: true, csp } as any,
    new Set(),
  )
  const utilityCss = await generateCss(rendered, root)
  const linked = rendered.replace('</head>', '<link rel="stylesheet" href="/app.css"></head>')
  const finalized = finalizeCspDocument(authorizeServeScripts(prepareServePageAssets(linked, csp)), csp)
  const policy = hashedCspHeader(finalized, csp)

  expect(finalized).toContain('/_stx/css.')
  expect(finalized).not.toContain('data-native="Modal"')
  expect((finalized.match(/role="tooltip"/g) ?? []).length).toBe(9)
  expect((finalized.match(/stx-tooltip-panel/g) ?? []).length).toBe(1)
  expect((finalized.match(/data-stx-tooltip-body/g) ?? []).length).toBe(1)
  expect((finalized.match(/data-stx-tooltip-arrow/g) ?? []).length).toBe(1)
  const closedPanels = finalized.match(/<span\b[^>]*\bhidden\b[^>]*\brole="tooltip"[^>]*>[\s\S]*?<\/span>/g) ?? []
  expect(closedPanels).toHaveLength(8)
  const closedBytes = Buffer.byteLength(closedPanels.join(''), 'utf8')
  expect(closedBytes).toBeLessThan(1100)

  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(request) {
      const { pathname } = new URL(request.url)
      if (pathname === '/') {
        return new Response(finalized, {
          headers: {
            'Content-Type': 'text/html; charset=utf-8',
            'Content-Security-Policy': policy,
          },
        })
      }
      if (pathname === '/app.css')
        return new Response(utilityCss, { headers: { 'Content-Type': 'text/css; charset=utf-8' } })
      const script = /^\/_stx\/(runtime|router|modules)\.([0-9a-f]{16})\.js$/.exec(pathname)
      if (script) {
        const asset = script[1] === 'modules'
          ? getServeModuleBundle(script[2]!)
          : servedClientAssetContent(script[1] as 'runtime' | 'router', script[2]!)
        return asset === undefined
          ? new Response(null, { status: 404 })
          : new Response(asset, { headers: { 'Content-Type': 'text/javascript; charset=utf-8' } })
      }
      const sheet = /^\/_stx\/css\.([0-9a-f]{16})\.css$/.exec(pathname)
      if (sheet) {
        const css = getCssServeAsset(sheet[1]!)
        return css === undefined
          ? new Response(null, { status: 404 })
          : new Response(css, { headers: { 'Content-Type': 'text/css; charset=utf-8' } })
      }
      return new Response(null, { status: 404 })
    },
  })

  const view = new WebView({ headless: true, width: 320, height: 568, backend: { type: 'chrome', url: false } })
  try {
    await view.navigate(server.url.href)
    await view.cdp('Emulation.setDeviceMetricsOverride', {
      width: 320,
      height: 568,
      deviceScaleFactor: 1,
      mobile: true,
    })
    for (let i = 0; i < 100; i++) {
      const ready = await view.evaluate(`Boolean(window.composerProbe && document.querySelectorAll('[role="tooltip"]').length === 11 && document.getElementById('tb-sidebar')?.getAttribute('aria-describedby'))`)
      if (ready) break
      await Bun.sleep(20)
    }

    const axDescriptions = async () => {
      const tree = await view.cdp('Accessibility.getFullAXTree') as {
        nodes: Array<{ role?: { value?: string }, name?: { value?: string }, description?: { value?: string } }>
      }
      const map: Record<string, string> = {}
      for (const node of tree.nodes) {
        if (node.role?.value === 'button' && node.name?.value)
          map[node.name.value] = node.description?.value ?? ''
      }
      return map
    }

    // Before any interaction: 10 closed tooltips remain compact hidden descriptions; only the `show` instance has a visual panel.
    expect(await view.evaluate(`document.querySelectorAll('.stx-tooltip-panel').length`)).toBe(1)
    expect(await view.evaluate(`document.querySelectorAll('[data-stx-tooltip-body]').length`)).toBe(1)
    const pinnedBounds = await view.evaluate(`(() => {
      const id = document.getElementById('pinned-help').getAttribute('aria-describedby');
      const panel = document.getElementById(id);
      const rect = panel.getBoundingClientRect();
      return { visible: getComputedStyle(panel).display !== 'none', left: rect.left, right: rect.right };
    })()`) as { visible: boolean, left: number, right: number }
    expect(pinnedBounds.visible).toBe(true)
    expect(pinnedBounds.left).toBeGreaterThanOrEqual(8)
    expect(pinnedBounds.right).toBeLessThanOrEqual(312)

    expect(await axDescriptions()).toMatchObject({
      'Sidebar': 'Collapse sidebar',
      'Back': 'Back',
      'Forward': 'Forward',
      'Commands': 'Open command palette',
      'First action': 'Dynamic slot help',
      'Remove post 1': 'Remove post 1',
      'Remove post 2': 'Remove post 2',
      'Remove post 3': 'Remove post 3',
      'Onboarding': 'Pinned onboarding note',
      'Attach media': 'Ctrl+Shift+A Attach up to four images or one short video clip to this scheduled post',
      'Add post': 'Add post to thread',
    })

    // Reactive :content updates the AX description while still closed without creating a visual panel.
    await view.evaluate('composerProbe.collapsed.set(true)')
    await Bun.sleep(30)
    expect((await axDescriptions()).Sidebar).toBe('Expand sidebar')
    expect(await view.evaluate(`document.querySelectorAll('.stx-tooltip-panel').length`)).toBe(1)

    // Reactive :disabled detaches only Tooltip's aria-describedby token and restores it when re-enabled.
    await view.evaluate('composerProbe.submitting.set(true)')
    await Bun.sleep(30)
    expect(await axDescriptions()).toMatchObject({
      'Attach media': 'Ctrl+Shift+A',
      'Add post': '',
    })
    await view.evaluate('composerProbe.submitting.set(false)')
    await Bun.sleep(30)
    expect(await axDescriptions()).toMatchObject({
      'Attach media': 'Ctrl+Shift+A Attach up to four images or one short video clip to this scheduled post',
      'Add post': 'Add post to thread',
    })

    // Replacing the slotted control re-attaches aria-describedby to the new control.
    await view.evaluate('composerProbe.swapped.set(true)')
    for (let i = 0; i < 60; i++) {
      if (await view.evaluate(`Boolean(document.getElementById('slot-second')?.getAttribute('aria-describedby'))`)) break
      await Bun.sleep(20)
    }
    expect((await axDescriptions())['Replacement action']).toBe('Dynamic slot help')

    // Focusing the long-sentence trigger on a 320px phone materializes its visual panel, wraps cleanly in bounds, and closes on Escape.
    await view.evaluate(`document.getElementById('footer-attach').focus()`)
    const readAttachPanel = () => view.evaluate(`(() => {
      const btn = document.getElementById('footer-attach');
      const ids = (btn.getAttribute('aria-describedby') || '').split(/\\s+/);
      const panel = ids.map(id => document.getElementById(id)).find(el => el?.getAttribute('role') === 'tooltip');
      const rect = panel?.getBoundingClientRect();
      const styles = panel ? getComputedStyle(panel) : null;
      return {
        visible: Boolean(panel && styles && styles.display !== 'none'),
        positioned: Boolean(panel?.style.left),
        hasBody: Boolean(panel?.querySelector('[data-stx-tooltip-body]')),
        hasArrow: Boolean(panel?.querySelector('[data-stx-tooltip-arrow]')),
        bg: styles?.backgroundColor ?? '',
        left: rect?.left ?? 0,
        right: rect?.right ?? 0,
        height: rect?.height ?? 0,
        focused: document.activeElement === btn,
      };
    })()`) as Promise<{
      visible: boolean
      positioned: boolean
      hasBody: boolean
      hasArrow: boolean
      bg: string
      left: number
      right: number
      height: number
      focused: boolean
    }>
    for (let i = 0; i < 80; i++) {
      const state = await readAttachPanel()
      if (state.visible && state.positioned) break
      await Bun.sleep(20)
    }
    expect(await view.evaluate('window.innerWidth')).toBe(320)
    const opened = await readAttachPanel()
    expect(opened).toMatchObject({
      visible: true,
      positioned: true,
      hasBody: true,
      hasArrow: true,
      focused: true,
    })
    expect(opened.bg).not.toBe('rgba(0, 0, 0, 0)')
    expect(opened.bg).not.toBe('transparent')
    expect(opened.left).toBeGreaterThanOrEqual(8)
    expect(opened.right).toBeLessThanOrEqual(312)
    expect(opened.height).toBeGreaterThan(40)

    await view.press('Escape')
    for (let i = 0; i < 60; i++) {
      if (!(await readAttachPanel()).visible) break
      await Bun.sleep(20)
    }
    expect(await readAttachPanel()).toMatchObject({ visible: false, focused: true })
    expect(await view.evaluate('window.__errors')).toEqual([])
    expect(await view.evaluate('window.__violations')).toEqual([])
  }
  finally { view.close(); server.stop(true) }
}, 60_000)
