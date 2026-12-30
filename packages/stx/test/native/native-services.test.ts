/**
 * The bridge's newer services on a native screen: the screen coming back and
 * new route params, speech, background sound, push, links, the share sheet,
 * and responses read as they arrive (a server-sent event stream).
 */
import { describe, expect, it } from 'bun:test'
import path from 'node:path'
import vm from 'node:vm'
import { compileSharedScreenBundle } from '../../src/native/compiler/bundle'
import { useBroadcastStream } from '../../src/composables/use-broadcast-stream'
import { createTempDir } from '../../src/temp-dir'

let bundle: Promise<string> | null = null

async function generate(): Promise<string> {
  bundle ??= (async () => {
    const root = createTempDir('stx-native-services-')
    const file = path.join(root, 'Services.stx')
    await Bun.write(file, '<script client></script><View><Text>Services</Text></View>')
    return (await compileSharedScreenBundle(file)).code
  })()
  return bundle
}

const ALL = ['fetch', 'eventStream', 'speech', 'audio', 'push', 'linking', 'share', 'geolocation', 'keepAwake', 'brightness', 'statusBar']

async function runtime(capabilities: string[] = ALL, params: Record<string, unknown> = {}) {
  const sent: Array<Record<string, any>> = []
  let callback: (message: string) => void = () => {}
  const scope: Record<string, any> = {
    __stxNativeParams: params,
    __stxNativeBridge: {
      platform: 'ios',
      mutationProtocolVersion: 1,
      capabilityProtocolVersion: 1,
      capabilityTimeoutMs: 1000,
      capabilities,
      onMessage: (receiver: typeof callback) => { callback = receiver },
      postMessage: (raw: string) => { sent.push(JSON.parse(raw)) },
    },
    setTimeout,
    clearTimeout,
  }
  vm.runInNewContext(await generate(), scope)
  await Promise.resolve()
  const receive = (message: Record<string, any>) => callback(JSON.stringify(message))
  const requests = () => sent.filter(message => message.type === 'API_REQUEST')
  const answer = (request: Record<string, any>, data: unknown) => receive({
    type: 'API_RESPONSE',
    correlationId: request.id,
    payload: { version: 1, requestId: request.id, data },
  })
  return { scope, sent, receive, requests, answer }
}

const tick = () => new Promise(resolve => setTimeout(resolve, 0))

describe('desktop window capabilities', () => {
  it('exposes desktop services only when the host advertises them', async () => {
    const unsupported = await runtime([])
    expect(unsupported.scope.craft.desktop).toBeUndefined()
    expect(unsupported.scope.craft.capabilities.desktop).toBe(false)
    const host = await runtime(['desktop'])
    expect(host.scope.craft.capabilities.desktop).toBe(true)
    const result = host.scope.craft.desktop.openWindow({ name: 'settings', route: 'Settings' })
    const request = host.requests().at(-1)!
    expect(request.payload).toMatchObject({ module: 'Desktop', method: 'openWindow', args: [{ name: 'settings', route: 'Settings' }] })
    host.answer(request, { name: 'settings' })
    expect(await result).toEqual({ name: 'settings' })
    const seen: string[] = []
    const unsubscribe = host.scope.craft.desktop.onCommand((id: string) => seen.push(id))
    host.receive({ type: 'CRAFT_EVENT', payload: { event: 'craftDesktopCommand', detail: { id: 'archive' } } })
    unsubscribe()
    host.receive({ type: 'CRAFT_EVENT', payload: { event: 'craftDesktopCommand', detail: { id: 'settings' } } })
    expect(seen).toEqual(['archive'])
  })

  it('preloads a window only on a host that can (craft-native/craft#695)', async () => {
    const older = await runtime(['desktop'])
    expect(older.scope.craft.desktop.preloadWindow).toBeUndefined()
    const host = await runtime(['desktop', 'preloadWindow'])
    const options = { name: 'settings', route: 'Settings', params: { pane: 'general' }, width: 715 }
    const result = host.scope.craft.desktop.preloadWindow(options)
    const request = host.requests().at(-1)!
    expect(request.payload).toMatchObject({ module: 'Desktop', method: 'preloadWindow', args: [options] })
    host.answer(request, { name: 'settings' })
    expect(await result).toEqual({ name: 'settings' })
  })

  it('holds the quit while a handler is registered, and answers once every handler settles', async () => {
    const host = await runtime(['desktop'])
    const calls = () => host.requests().map(request => [request.payload.method, ...request.payload.args])
    let finishSave!: () => void
    const saved = new Promise<void>((resolve) => { finishSave = resolve })
    const stopSave = host.scope.craft.desktop.onQuit(() => saved)
    const stopThrow = host.scope.craft.desktop.onQuit(() => { throw new Error('ignored') })
    expect(calls()).toEqual([['holdQuit', true]])
    host.receive({ type: 'CRAFT_EVENT', payload: { event: 'craftDesktopQuit', detail: { token: 'q1' } } })
    await tick()
    expect(calls()).toEqual([['holdQuit', true]])
    finishSave()
    await tick()
    expect(calls()).toEqual([['holdQuit', true], ['quitReady', 'q1']])
    stopSave()
    expect(calls()).toHaveLength(2)
    stopThrow()
    expect(calls().at(-1)).toEqual(['holdQuit', false])
  })
})

describe('links from other apps', () => {
  it('hears opened links, hands over early ones, and asks to be the browser', async () => {
    const host = await runtime(['desktop'])
    const seen: string[][] = []
    const stop = host.scope.craft.desktop.onOpenURL((urls: string[]) => seen.push(urls))
    host.receive({ type: 'CRAFT_EVENT', payload: { event: 'craftDesktopOpenURL', detail: { urls: ['https://a.com', 3] } } })
    stop()
    host.receive({ type: 'CRAFT_EVENT', payload: { event: 'craftDesktopOpenURL', detail: { urls: ['https://b.com'] } } })
    expect(seen).toEqual([['https://a.com']])
    const early = host.scope.craft.desktop.takeOpenedURLs()
    host.answer(host.requests().at(-1)!, ['https://launch.com'])
    expect(await early).toEqual(['https://launch.com'])
    const heard: unknown[] = []
    host.scope.craft.desktop.onMessage((message: unknown, from: string) => heard.push([message, from]))
    host.receive({ type: 'CRAFT_EVENT', payload: { event: 'craftDesktopMessage', detail: { from: 'little', message: { adopt: 't1' } } } })
    expect(heard).toEqual([[{ adopt: 't1' }, 'little']])
    const closed: string[] = []
    host.scope.craft.desktop.onWindowClosed((name: string) => closed.push(name))
    host.receive({ type: 'CRAFT_EVENT', payload: { event: 'craftDesktopWindowClosed', detail: { name: 'window-2' } } })
    host.receive({ type: 'CRAFT_EVENT', payload: { event: 'craftDesktopMessage', detail: { from: 'x', message: {} } } })
    expect(closed).toEqual(['window-2'])
    host.scope.craft.desktop.post({ hello: true }).catch(() => {}) // left unanswered on purpose
    expect(host.requests().at(-1)!.payload).toMatchObject({ module: 'Desktop', method: 'post', args: [{ hello: true }] })
    host.scope.craft.desktop.setDefaultBrowser().catch(() => {}) // left unanswered on purpose
    expect(host.requests().at(-1)!.payload).toMatchObject({ module: 'Desktop', method: 'setDefaultBrowser', args: [] })
  })
})

describe('menu-bar items and global shortcuts', () => {
  it('exposes each only when the host advertises it', async () => {
    const plain = await runtime(['desktop'])
    expect(plain.scope.craft.desktop.statusItem).toBeUndefined()
    expect(plain.scope.craft.desktop.shortcuts).toBeUndefined()
    expect(plain.scope.craft.desktop.onGlobalShortcut).toBeUndefined()
    expect(plain.scope.craft.capabilities).toMatchObject({ statusItem: false, globalShortcuts: false })
    const host = await runtime(['desktop', 'statusItem', 'globalShortcuts'])
    expect(host.scope.craft.capabilities).toMatchObject({ statusItem: true, globalShortcuts: true })
  })

  it('creates, changes and removes status items and hears their clicks and popovers', async () => {
    const host = await runtime(['desktop', 'statusItem'])
    const items = host.scope.craft.desktop.statusItem
    const created = items.create({ id: 'geocode', icon: 'mappin', popover: { route: 'QuickGeocode', width: 320 } })
    expect(host.requests().at(-1)!.payload).toMatchObject({ module: 'StatusItem', method: 'create', args: [{ id: 'geocode', icon: 'mappin', popover: { route: 'QuickGeocode', width: 320 } }] })
    host.answer(host.requests().at(-1)!, { id: 'geocode', shown: false })
    expect(await created).toEqual({ id: 'geocode', shown: false })
    for (const [call, method, args] of [
      [() => items.update({ id: 'geocode', title: 'Geo' }), 'update', [{ id: 'geocode', title: 'Geo' }]],
      [() => items.show('geocode'), 'show', ['geocode']],
      [() => items.hide('geocode'), 'hide', ['geocode']],
      [() => items.setPinned('geocode', true), 'setPinned', ['geocode', true]],
      [() => items.list(), 'list', []],
      [() => items.remove('geocode'), 'remove', ['geocode']],
    ] as Array<[() => Promise<unknown>, string, unknown[]]>) {
      call().catch(() => {}) // left unanswered on purpose
      expect(host.requests().at(-1)!.payload).toMatchObject({ module: 'StatusItem', method, args })
    }
    const seen: string[] = []
    const stop = items.onClick(({ id }: { id: string }) => seen.push(`click:${id}`))
    items.onRightClick(({ id }: { id: string }) => seen.push(`right:${id}`))
    items.onPopoverShow(({ id }: { id: string }) => seen.push(`show:${id}`))
    items.onPopoverHide(({ id }: { id: string }) => seen.push(`hide:${id}`))
    for (const type of ['click', 'rightClick', 'popoverShow', 'popoverHide', 'other'])
      host.receive({ type: 'CRAFT_EVENT', payload: { event: 'craftStatusItem', detail: { id: 'geocode', type } } })
    stop()
    host.receive({ type: 'CRAFT_EVENT', payload: { event: 'craftStatusItem', detail: { id: 'geocode', type: 'click' } } })
    expect(seen).toEqual(['click:geocode', 'right:geocode', 'show:geocode', 'hide:geocode'])
  })

  it('registers shortcuts in either form, passes on the host\'s refusal, and hears presses', async () => {
    const host = await runtime(['desktop', 'globalShortcuts'])
    const shortcuts = host.scope.craft.desktop.shortcuts
    const positional = shortcuts.register('summon', 'CommandOrControl+Shift+Space')
    expect(host.requests().at(-1)!.payload).toMatchObject({ module: 'Shortcuts', method: 'register', args: [{ id: 'summon', accelerator: 'CommandOrControl+Shift+Space' }] })
    host.answer(host.requests().at(-1)!, { id: 'summon', accelerator: 'CommandOrControl+Shift+Space' })
    expect(await positional).toEqual({ id: 'summon', accelerator: 'CommandOrControl+Shift+Space' })
    const taken = shortcuts.register({ id: 'dup', accelerator: 'cmd+space' })
    const request = host.requests().at(-1)!
    expect(request.payload).toMatchObject({ module: 'Shortcuts', method: 'register', args: [{ id: 'dup', accelerator: 'cmd+space' }] })
    host.receive({ type: 'API_ERROR', correlationId: request.id, payload: { version: 1, requestId: request.id, code: 'SHORTCUT_TAKEN', message: 'cmd+space is used by macOS.' } })
    await expect(taken).rejects.toMatchObject({ code: 'SHORTCUT_TAKEN', message: 'cmd+space is used by macOS.' })
    for (const [call, method, args] of [
      [() => shortcuts.unregister('summon'), 'unregister', ['summon']],
      [() => shortcuts.unregisterAll(), 'unregisterAll', []],
      [() => shortcuts.isRegistered('summon'), 'isRegistered', ['summon']],
      [() => shortcuts.list(), 'list', []],
    ] as Array<[() => Promise<unknown>, string, unknown[]]>) {
      call().catch(() => {}) // left unanswered on purpose
      expect(host.requests().at(-1)!.payload).toMatchObject({ module: 'Shortcuts', method, args })
    }
    const pressed: unknown[] = []
    const stop = host.scope.craft.desktop.onGlobalShortcut((event: unknown) => pressed.push(event))
    host.receive({ type: 'CRAFT_EVENT', payload: { event: 'craftGlobalShortcut', detail: { id: 'summon', accelerator: 'cmd+shift+space' } } })
    stop()
    host.receive({ type: 'CRAFT_EVENT', payload: { event: 'craftGlobalShortcut', detail: { id: 'summon' } } })
    expect(pressed).toEqual([{ id: 'summon', accelerator: 'cmd+shift+space' }])
  })

  it('delivers modifier key transitions via craft.desktop.onModifiers', async () => {
    const host = await runtime(['desktop'])
    const changes: unknown[] = []
    const stop = host.scope.craft.desktop.onModifiers((mods: unknown) => changes.push(mods))
    host.receive({ type: 'CRAFT_EVENT', payload: { event: 'craftModifierKeys', detail: { command: true, shift: false, option: false, control: false } } })
    host.receive({ type: 'CRAFT_EVENT', payload: { event: 'craftModifierKeys', detail: { command: false, shift: false, option: false, control: false } } })
    stop()
    host.receive({ type: 'CRAFT_EVENT', payload: { event: 'craftModifierKeys', detail: { command: true } } })
    expect(changes).toEqual([
      { command: true, shift: false, option: false, control: false },
      { command: false, shift: false, option: false, control: false },
    ])
  })
})

describe('appearance', () => {
  it('reports the scheme now and each change of it, until unsubscribed', async () => {
    const host = await runtime([])
    const seen: string[] = []
    const stop = host.scope.craft.appearance.onChange((scheme: string) => seen.push(scheme))
    host.receive({ type: 'APPEARANCE', payload: { colorScheme: 'dark' } })
    expect(host.scope.craft.appearance.colorScheme()).toBe('dark')
    host.receive({ type: 'APPEARANCE', payload: { colorScheme: 'sepia' } })
    stop()
    host.receive({ type: 'APPEARANCE', payload: { colorScheme: 'light' } })
    expect(seen).toEqual(['dark'])
  })
})

describe('web tabs', () => {
  it('exposes craft.web only when the host advertises web', async () => {
    const unsupported = await runtime(['desktop'])
    expect(unsupported.scope.craft.web).toBeUndefined()
    expect(unsupported.scope.craft.capabilities.web).toBe(false)
    const host = await runtime(['desktop', 'web'])
    expect(host.scope.craft.capabilities.web).toBe(true)
  })

  it('creates and drives tabs through the Web module, bound or by id', async () => {
    const host = await runtime(['web'])
    const created = host.scope.craft.web.create({ id: 't1', url: 'https://example.com', profile: 'work' })
    let request = host.requests().at(-1)!
    expect(request.payload).toMatchObject({ module: 'Web', method: 'create', args: [{ id: 't1', url: 'https://example.com', profile: 'work' }] })
    host.answer(request, { tab: 't1', title: '' })
    expect(await created).toEqual({ tab: 't1', title: '' })
    const tab = host.scope.craft.web.tab('t1')
    tab.navigate('https://stacksjs.com').catch(() => {}) // left unanswered on purpose
    expect(host.requests().at(-1)!.payload).toMatchObject({ module: 'Web', method: 'navigate', args: ['t1', 'https://stacksjs.com'] })
    tab.reload({ ignoreCache: true }).catch(() => {}) // left unanswered on purpose
    expect(host.requests().at(-1)!.payload).toMatchObject({ method: 'reload', args: ['t1', { ignoreCache: true }] })
    host.scope.craft.web.evaluate('t1', 'document.title', { isolated: true }).catch(() => {}) // left unanswered on purpose
    request = host.requests().at(-1)!
    expect(request.payload).toMatchObject({ method: 'evaluate', args: ['t1', 'document.title', { isolated: true }] })
  })

  it('sends blockers, scripts, permission answers and download actions to the Web module', async () => {
    const host = await runtime(['web'])
    const web = host.scope.craft.web
    const last = () => host.requests().at(-1)!.payload
    web.setContentRules('ads', { version: '3' }).catch(() => {}) // left unanswered on purpose
    expect(last()).toMatchObject({ module: 'Web', method: 'setContentRules', args: ['ads', { version: '3' }] })
    web.allowContent(['example.com']).catch(() => {}) // left unanswered on purpose
    expect(last()).toMatchObject({ method: 'allowContent', args: [['example.com']] })
    web.setUserScripts([{ id: 'b', hosts: ['x.com'], css: 'a{}' }]).catch(() => {}) // left unanswered on purpose
    expect(last()).toMatchObject({ method: 'setUserScripts', args: [[{ id: 'b', hosts: ['x.com'], css: 'a{}' }]] })
    web.answerPermission('r1', 'grant').catch(() => {}) // left unanswered on purpose
    expect(last()).toMatchObject({ method: 'answerPermission', args: ['r1', 'grant'] })
    web.clearData({ profile: 'work', host: 'x.com' }).catch(() => {}) // left unanswered on purpose
    expect(last()).toMatchObject({ method: 'clearData', args: [{ profile: 'work', host: 'x.com' }] })
    web.setCookies({ profile: 'work', cookies: [{ name: 'sid', value: '1', domain: '.x.com', secure: true }] }).catch(() => {}) // left unanswered on purpose
    expect(last()).toMatchObject({ method: 'setCookies', args: [{ profile: 'work', cookies: [{ name: 'sid', value: '1', domain: '.x.com', secure: true }] }] })
    web.revealDownload('/Users/me/Downloads/a.zip').catch(() => {}) // left unanswered on purpose
    expect(last()).toMatchObject({ method: 'revealDownload', args: ['/Users/me/Downloads/a.zip'] })
    web.tab('t1').print().catch(() => {}) // left unanswered on purpose
    expect(last()).toMatchObject({ method: 'print', args: ['t1'] })
  })

  it('delivers tab events by type, and a bound tab hears only its own', async () => {
    const host = await runtime(['web'])
    const titles: string[] = []
    const opened: string[] = []
    const stop = host.scope.craft.web.on('state', (event: any) => titles.push(`${event.tab}:${event.title}`))
    host.scope.craft.web.tab('a').on('open', (event: any) => opened.push(event.child))
    const send = (detail: Record<string, unknown>) => host.receive({ type: 'CRAFT_EVENT', payload: { event: 'craftWebView', detail } })
    send({ tab: 'a', type: 'state', title: 'One' })
    send({ tab: 'b', type: 'state', title: 'Two' })
    send({ tab: 'b', type: 'open', child: 'x' })
    send({ tab: 'a', type: 'open', child: 'y' })
    host.receive({ type: 'CRAFT_EVENT', payload: { event: 'craftDesktopCommand', detail: { id: 'escape', type: 'state' } } })
    stop()
    send({ tab: 'a', type: 'state', title: 'Three' })
    expect(titles).toEqual(['a:One', 'b:Two'])
    expect(opened).toEqual(['y'])
  })

  it('answers what bridged scripts post to their handler, and refuses with what was thrown', async () => {
    const host = await runtime(['web'])
    const web = host.scope.craft.web
    const heard: unknown[] = []
    const stop = web.onBridge('blocker', async (message: any) => {
      heard.push(message)
      if (message.body.api === 'refuse') throw new Error('not here')
      return { ok: true, settings: { enabled: true } }
    })
    const send = (detail: Record<string, unknown>) => host.receive({ type: 'CRAFT_EVENT', payload: { event: 'craftWebView', detail: { type: 'bridge', tab: 't1', url: 'https://x.com/', mainFrame: true, ...detail } } })
    const answers = () => host.requests().filter(request => request.payload.method === 'answerBridge').map(request => request.payload.args)
    const settle = () => new Promise(resolve => setTimeout(resolve, 0))

    send({ request: 'r1', handler: 'blocker', body: { v: 1, api: 'runtime.sendMessage' } })
    send({ request: 'r2', handler: 'someone-else', body: {} })
    send({ request: 'r3', handler: 'blocker', body: { v: 1, api: 'refuse' } })
    await settle()
    expect(heard).toEqual([
      { tab: 't1', url: 'https://x.com/', mainFrame: true, body: { v: 1, api: 'runtime.sendMessage' } },
      { tab: 't1', url: 'https://x.com/', mainFrame: true, body: { v: 1, api: 'refuse' } },
    ])
    expect(answers()).toEqual([['r1', { ok: true, settings: { enabled: true } }], ['r3', null, 'not here']])

    // Nothing to answer is the page's null, and a stopped handler hears nothing more.
    web.answerBridge('r4', undefined).catch(() => {}) // left unanswered on purpose
    expect(answers().at(-1)).toEqual(['r4', null])
    stop()
    send({ request: 'r5', handler: 'blocker', body: {} })
    await settle()
    expect(heard).toHaveLength(2)

    web.setUserScripts([{ id: 'content', hosts: [], js: 'x', world: 'isolated', bridge: 'blocker' }]).catch(() => {}) // left unanswered on purpose
    expect(host.requests().at(-1)!.payload).toMatchObject({ method: 'setUserScripts', args: [[{ id: 'content', bridge: 'blocker' }]] })
  })
})

describe('the screen coming back, and new params', () => {
  it('goes back one screen, or to the first of the stack', async () => {
    const { scope, sent } = await runtime()
    scope.craft.navigation.back()
    expect(sent.at(-1)).toMatchObject({ type: 'NAVIGATE_BACK' })
    scope.craft.navigation.popToRoot()
    expect(sent.at(-1)).toMatchObject({ type: 'NAVIGATE_POP_TO_ROOT' })
  })

  it('tells onAppear and onDisappear, and unsubscribes', async () => {
    const { scope, receive } = await runtime([])
    const seen: string[] = []
    const stop = scope.craft.navigation.onAppear(() => seen.push('appear'))
    scope.craft.navigation.onDisappear(() => seen.push('disappear'))
    receive({ type: 'SCREEN_FOCUS', payload: { focused: false } })
    expect(scope.craft.navigation.isFocused()).toBe(false)
    receive({ type: 'SCREEN_FOCUS', payload: { focused: true } })
    expect(scope.craft.navigation.isFocused()).toBe(true)
    stop()
    receive({ type: 'SCREEN_FOCUS', payload: { focused: true } })
    expect(seen).toEqual(['disappear', 'appear'])
  })

  it('replaces route.params and tells onParams with the previous ones', async () => {
    const { scope, receive } = await runtime([], { path: '/m/messages?person=4', person: '4' })
    expect(scope.craft.route.params).toEqual({ path: '/m/messages?person=4', person: '4' })
    const heard: unknown[] = []
    scope.craft.route.onParams((params: unknown, previous: unknown) => heard.push([params, previous]))
    receive({ type: 'ROUTE_PARAMS', payload: { params: { path: '/m/messages?person=8', person: '8' } } })
    expect(scope.craft.route.params).toEqual({ path: '/m/messages?person=8', person: '8' })
    expect(scope.__stxNativeParams).toEqual({ path: '/m/messages?person=8', person: '8' })
    expect(heard).toEqual([[{ path: '/m/messages?person=8', person: '8' }, { path: '/m/messages?person=4', person: '4' }]])
    expect(Object.keys(scope.craft.route)).toEqual(['name', 'params'])
  })
})

describe('services', () => {
  it('flags only what the host offers', async () => {
    const none = await runtime([])
    expect(none.scope.craft.speech).toBeUndefined()
    expect(none.scope.craft.audio).toBeUndefined()
    expect(none.scope.craft.push).toBeUndefined()
    expect(none.scope.craft.share).toBeUndefined()
    expect(none.scope.craft.linking).toBeUndefined()
    expect(none.scope.EventSource).toBeUndefined()
    const all = await runtime()
    expect(all.scope.craft.capabilities).toMatchObject({ speech: true, audio: true, pushNotifications: true, share: true, linking: true, eventStream: true })
    expect(typeof all.scope.EventSource).toBe('function')
    expect(typeof all.scope.AbortController).toBe('function')
  })

  it('speaks untimed and answers whether the words were said', async () => {
    const { scope, requests, answer } = await runtime()
    await expect(scope.craft.speech.speak('  ')).rejects.toThrow('needs some text')
    const spoken = scope.craft.speech.speak('Breathe in', { language: 'en-GB', rate: 0.8 })
    expect(requests().at(-1)!.payload).toMatchObject({ module: 'Speech', method: 'speak', args: ['Breathe in', { language: 'en-GB', rate: 0.8 }] })
    await new Promise(resolve => setTimeout(resolve, 1100))
    answer(requests().at(-1)!, true)
    expect(await spoken).toBe(true)
    scope.craft.speech.stop().catch(() => {})
    expect(requests().at(-1)!.payload).toMatchObject({ module: 'Speech', method: 'stop', args: [] })
  })

  it('speaks with a pitch and a pause before the words when asked', async () => {
    const { scope, requests } = await runtime()
    void scope.craft.speech.speak('3', { language: 'de-DE', rate: 0.9, pitch: 0.95, preDelay: 0.3, interrupt: false })
    expect(requests().at(-1)!.payload).toMatchObject({ module: 'Speech', method: 'speak', args: ['3', { language: 'de-DE', rate: 0.9, pitch: 0.95, preDelay: 0.3, interrupt: false }] })
  })

  it('asks the host to animate the next change, before the change it animates', async () => {
    const none = await runtime()
    expect(none.scope.craft.animation).toBeUndefined()
    expect(none.scope.craft.capabilities.animation).toBe(false)
    const { scope, sent } = await runtime([...ALL, 'animation'])
    expect(scope.craft.capabilities.animation).toBe(true)
    scope.craft.animation.next({ duration: 0.35, curve: 'spring' })
    expect(sent.at(-1)).toMatchObject({ type: 'ANIMATE_NEXT', payload: { duration: 0.35, curve: 'spring' } })
    scope.craft.animation.next()
    expect(sent.at(-1)).toMatchObject({ type: 'ANIMATE_NEXT', payload: {} })
  })

  it('hands the crash reporter events, the user id and breadcrumbs when the app has one', async () => {
    const none = await runtime()
    expect(none.scope.craft.crashReporter).toBeUndefined()
    expect(none.scope.craft.capabilities.crashReporter).toBe(false)

    const { scope, requests, answer } = await runtime([...ALL, 'crashReporter'])
    expect(scope.craft.capabilities.crashReporter).toBe(true)
    const queued = scope.craft.crashReporter.capture({ type: 'TypeError', message: 'boom' })
    expect(requests().at(-1)!.payload).toMatchObject({ module: 'CrashReporter', method: 'capture', args: [{ type: 'TypeError', message: 'boom' }] })
    answer(requests().at(-1)!, true)
    expect(await queued).toBe(true)

    const named = scope.craft.crashReporter.setUser(967)
    expect(requests().at(-1)!.payload).toMatchObject({ module: 'CrashReporter', method: 'setUser', args: ['967'] })
    answer(requests().at(-1)!, true)
    expect(await named).toBe(true)

    const crumb = scope.craft.crashReporter.addBreadcrumb({ type: 'navigation', message: 'calendar' })
    expect(requests().at(-1)!.payload).toMatchObject({ module: 'CrashReporter', method: 'addBreadcrumb', args: [{ type: 'navigation', message: 'calendar' }] })
    answer(requests().at(-1)!, true)
    await crumb

    const context = scope.craft.crashReporter.context()
    expect(requests().at(-1)!.payload).toMatchObject({ module: 'CrashReporter', method: 'context', args: [] })
    answer(requests().at(-1)!, { enabled: true, release: '1.0.0+41' })
    expect(await context).toEqual({ enabled: true, release: '1.0.0+41' })
  })

  it('plays a sound and steers it by its handle', async () => {
    const { scope, requests, answer, receive } = await runtime()
    const playing = scope.craft.audio.play('https://example.com/rain.m4a', { loop: true, volume: 0.4, fadeIn: 1500 })
    const play = requests().at(-1)!
    expect(play.payload).toMatchObject({ module: 'Audio', method: 'play', args: ['sound-1', 'https://example.com/rain.m4a', { loop: true, volume: 0.4, fadeIn: 1500 }] })
    answer(play, true)
    const sound = await playing
    expect(sound.id).toBe('sound-1')
    // Left unanswered here, so their deadlines are caught.
    sound.setVolume(0.1, { fade: 800 }).catch(() => {})
    expect(requests().at(-1)!.payload.args).toEqual(['sound-1', 0.1, { fade: 800 }])
    sound.pause().catch(() => {})
    sound.resume().catch(() => {})
    sound.stop({ fadeOut: 2000 }).catch(() => {})
    expect(requests().slice(-3).map(request => request.payload.method)).toEqual(['pause', 'resume', 'stop'])
    let ended = false
    sound.onEnd(() => { ended = true })
    receive({ type: 'SOUND_EVENT', payload: { id: 'sound-1', event: 'ended' } })
    expect(ended).toBe(true)
  })

  it('registers for push in the page\'s names too, and hears new tokens', async () => {
    const { scope, requests, answer, receive } = await runtime()
    expect(scope.craft.registerPush).toBe(scope.craft.push.register)
    const status = scope.craft.permissions.check('notifications')
    answer(requests().at(-1)!, 'granted')
    expect(await status).toBe('granted')
    await expect(scope.craft.permissions.check('camera')).rejects.toMatchObject({ code: 'PERMISSION_UNSUPPORTED' })
    const token = scope.craft.push.register()
    expect(requests().at(-1)!.payload).toMatchObject({ module: 'Push', method: 'register' })
    answer(requests().at(-1)!, 'abc123')
    expect(await token).toBe('abc123')

    const heard: string[] = []
    scope.craft.push.onToken((next: string) => heard.push(`craft:${next}`))
    scope.addEventListener('craftPushToken', (event: { detail: { token: string } }) => heard.push(`event:${event.detail.token}`))
    receive({ type: 'PUSH_TOKEN', payload: { token: 'def456' } })
    expect(heard).toEqual(['craft:def456', 'event:def456'])
  })

  it('opens links and shares, the share sheet untimed', async () => {
    const { scope, requests, answer } = await runtime()
    const opened = scope.craft.linking.openURL('webcal://hq.training/calendar.ics')
    expect(requests().at(-1)!.payload).toMatchObject({ module: 'Linking', method: 'openURL', args: ['webcal://hq.training/calendar.ics'] })
    answer(requests().at(-1)!, true)
    expect(await opened).toBe(true)
    expect(scope.craft.openURL).toBe(scope.craft.linking.openURL)

    const shared = scope.craft.share({ title: 'HQ', url: 'https://hq.training/chris' })
    expect(requests().at(-1)!.payload).toMatchObject({ module: 'Share', method: 'share', args: [{ title: 'HQ', url: 'https://hq.training/chris' }] })
    await new Promise(resolve => setTimeout(resolve, 1100))
    answer(requests().at(-1)!, false)
    expect(await shared).toBe(false)
    expect(typeof scope.craft.share.share).toBe('function')
  })
})

describe('a workout player\'s services, in the page\'s names', () => {
  it('keeps the screen awake, dims it and styles the status bar', async () => {
    const { scope, requests, answer } = await runtime()
    expect(scope.craft.capabilities).toMatchObject({ keepAwake: true, brightness: true, statusBar: true, geolocation: true })
    const awake = scope.craft.setKeepAwake(true)
    expect(requests().at(-1)!.payload).toMatchObject({ module: 'KeepAwake', method: 'set', args: [true] })
    answer(requests().at(-1)!, true)
    expect(await awake).toBe(true)
    const level = scope.craft.getBrightness()
    answer(requests().at(-1)!, 0.7)
    expect(await level).toBe(0.7)
    const dimmed = scope.craft.setBrightness(0.3)
    expect(requests().at(-1)!.payload).toMatchObject({ module: 'Brightness', method: 'set', args: [0.3] })
    answer(requests().at(-1)!, 0.3)
    expect(await dimmed).toBe(0.3)
    const styled = scope.craft.statusBar.setStyle('light')
    expect(requests().at(-1)!.payload).toMatchObject({ module: 'StatusBar', method: 'setStyle', args: ['light'] })
    answer(requests().at(-1)!, true)
    expect(await styled).toBe(true)
    const none = await runtime([])
    expect(none.scope.craft.setKeepAwake).toBeUndefined()
    expect(none.scope.craft.location).toBeUndefined()
  })

  it('watches and records GPS, with fixes from the host\'s page events', async () => {
    const { scope, requests, answer, receive } = await runtime()
    const fixes: unknown[] = []
    const id = scope.craft.location.watchPosition((fix: unknown) => fixes.push(fix), { enableHighAccuracy: true })
    expect(requests().at(-1)!.payload).toMatchObject({ module: 'Location', method: 'watchPosition', args: [{ enableHighAccuracy: true }] })
    const watches = requests().length
    const second = scope.craft.location.watchPosition(() => {})
    expect(requests().length).toBe(watches)
    receive({ type: 'CRAFT_EVENT', payload: { event: 'craftLocationUpdate', detail: { latitude: 52.5, longitude: 13.4, timestamp: 1 } } })
    expect(fixes).toEqual([{ latitude: 52.5, longitude: 13.4, timestamp: 1 }])
    scope.craft.location.clearWatch(id)
    expect(requests().length).toBe(watches)
    scope.craft.location.clearWatch(second)
    expect(requests().at(-1)!.payload).toMatchObject({ module: 'Location', method: 'clearWatch' })

    const started = scope.craft.location.startRecording()
    expect(requests().at(-1)!.payload).toMatchObject({ module: 'Location', method: 'startRecording' })
    answer(requests().at(-1)!, { id: 'r1', active: true, paused: false, startedAt: 5 })
    expect(await started).toMatchObject({ id: 'r1', active: true })
    for (const method of ['pauseRecording', 'resumeRecording', 'getRecordingState', 'readRecording', 'stopRecording']) {
      const answered = scope.craft.location[method]()
      expect(requests().at(-1)!.payload).toMatchObject({ module: 'Location', method })
      answer(requests().at(-1)!, method === 'readRecording' ? [] : { id: 'r1' })
      await answered
    }

    let heard: unknown = null
    scope.addEventListener('craftLocationError', (event: { detail: unknown }) => { heard = event.detail })
    receive({ type: 'CRAFT_EVENT', payload: { event: 'craftLocationError', detail: { message: 'denied' } } })
    expect(heard).toEqual({ message: 'denied' })
  })

  it('shows and steers the Music app in the page\'s names, its changes as page events', async () => {
    const { scope, requests, answer, receive } = await runtime([...ALL, 'music'])
    expect(scope.craft.capabilities.music).toBe(true)
    const asked = scope.craft.music.requestAuthorization()
    // A question to the person: never timed out.
    expect(requests().at(-1)!.payload).toMatchObject({ module: 'Music', method: 'requestAuthorization' })
    await new Promise(resolve => setTimeout(resolve, 1100))
    answer(requests().at(-1)!, 'authorized')
    expect(await asked).toBe('authorized')
    for (const [call, payload] of [
      [() => scope.craft.music.getNowPlaying(), { method: 'getNowPlaying' }],
      [() => scope.craft.music.togglePlayPause(), { method: 'control', args: [{ command: 'togglePlayPause' }] }],
      [() => scope.craft.music.skipToPrevious({ restartAfter: 3 }), { method: 'control', args: [{ command: 'skipToPrevious', restartAfter: 3 }] }],
      [() => scope.craft.music.observe(), { method: 'observe', args: [{ enabled: true }] }],
    ] as Array<[() => Promise<unknown>, Record<string, unknown>]>) {
      const answered = call()
      expect(requests().at(-1)!.payload).toMatchObject({ module: 'Music', ...payload })
      answer(requests().at(-1)!, true)
      await answered
    }
    let heard: unknown = null
    scope.addEventListener('craftMusicChange', (event: { detail: unknown }) => { heard = event.detail })
    receive({ type: 'CRAFT_EVENT', payload: { event: 'craftMusicChange', detail: { title: 'Run', playing: true } } })
    expect(heard).toEqual({ title: 'Run', playing: true })
  })

  it('has no Music app where the host offers none', async () => {
    const { scope } = await runtime()
    expect(scope.craft.music).toBeUndefined()
  })

  it('reads a heart-rate strap in the page\'s names, its readings as page events', async () => {
    const { scope, requests, answer, receive } = await runtime([...ALL, 'heartRate'])
    expect(scope.craft.capabilities.heartRate).toBe(true)
    // Scanning and connecting can show the Bluetooth prompt: never timed out.
    for (const [call, payload] of [
      [() => scope.craft.heartRate.scan({ timeout: 10 }), { method: 'scan', args: [{ timeout: 10 }] }],
      [() => scope.craft.heartRate.connect('A1B2'), { method: 'connect', args: [{ id: 'A1B2' }] }],
      [() => scope.craft.heartRate.connect({ id: 'A1B2' }), { method: 'connect', args: [{ id: 'A1B2' }] }],
      [() => scope.craft.heartRate.requestAuthorization(), { method: 'requestAuthorization' }],
    ] as Array<[() => Promise<unknown>, Record<string, unknown>]>) {
      const asked = call()
      expect(requests().at(-1)!.payload).toMatchObject({ module: 'HeartRate', ...payload })
      await new Promise(resolve => setTimeout(resolve, 1100))
      answer(requests().at(-1)!, { connection: 'connected' })
      expect(await asked).toEqual({ connection: 'connected' })
    }
    for (const [call, payload] of [
      [() => scope.craft.heartRate.getState(), { method: 'getState', args: [{}] }],
      [() => scope.craft.heartRate.reconnect(), { method: 'reconnect' }],
      [() => scope.craft.heartRate.disconnect({ forget: true }), { method: 'disconnect', args: [{ forget: true }] }],
      [() => scope.craft.heartRate.startRecording(), { method: 'startRecording' }],
      [() => scope.craft.heartRate.pauseRecording(), { method: 'pauseRecording' }],
      [() => scope.craft.heartRate.resumeRecording(), { method: 'resumeRecording' }],
      [() => scope.craft.heartRate.readRecording({ since: 5 }), { method: 'readRecording', args: [{ since: 5 }] }],
      [() => scope.craft.heartRate.stopRecording(), { method: 'stopRecording' }],
      [() => scope.craft.heartRate.getRecordingState(), { method: 'getRecordingState' }],
      [() => scope.craft.heartRate.getDevices(), { method: 'getDevices' }],
      [() => scope.craft.heartRate.stopScan(), { method: 'stopScan' }],
    ] as Array<[() => Promise<unknown>, Record<string, unknown>]>) {
      const answered = call()
      expect(requests().at(-1)!.payload).toMatchObject({ module: 'HeartRate', ...payload })
      answer(requests().at(-1)!, true)
      await answered
    }
    let heard: unknown = null
    scope.addEventListener('craftHeartRate', (event: { detail: unknown }) => { heard = event.detail })
    receive({ type: 'CRAFT_EVENT', payload: { event: 'craftHeartRate', detail: { type: 'reading', bpm: 148, rrIntervals: [405.3] } } })
    expect(heard).toEqual({ type: 'reading', bpm: 148, rrIntervals: [405.3] })
  })

  it('has no heart-rate strap where the host offers none', async () => {
    const { scope } = await runtime()
    expect(scope.craft.heartRate).toBeUndefined()
    expect(scope.craft.capabilities.heartRate).toBe(false)
  })

  it('schedules workouts onto the Apple Watch in the page\'s names', async () => {
    const { scope, requests, answer } = await runtime([...ALL, 'scheduledWorkouts'])
    expect(scope.craft.capabilities.scheduledWorkouts).toBe(true)
    // Asking to schedule shows iOS's prompt: never timed out.
    const asked = scope.craft.scheduledWorkouts.requestAuthorization()
    expect(requests().at(-1)!.payload).toMatchObject({ module: 'ScheduledWorkouts', method: 'requestAuthorization' })
    await new Promise(resolve => setTimeout(resolve, 1100))
    answer(requests().at(-1)!, 'authorized')
    expect(await asked).toBe('authorized')
    const plan = { id: '6f1c2b8e-5a7d-4c3e-9b1a-2d4e6f8a0b1c', date: '2026-10-20', workout: { activity: 'running', location: 'outdoor', displayName: 'Easy', blocks: [] } }
    for (const [call, payload, data] of [
      [() => scope.craft.scheduledWorkouts.isSupported(), { method: 'isSupported', args: [{}] }, true],
      [() => scope.craft.scheduledWorkouts.authorization(), { method: 'authorization', args: [{}] }, 'authorized'],
      [() => scope.craft.scheduledWorkouts.list(), { method: 'list', args: [{}] }, [{ id: plan.id, date: plan.date, hour: 7, minute: 0, complete: false }]],
      [() => scope.craft.scheduledWorkouts.schedule(plan), { method: 'schedule', args: [plan] }, { id: plan.id }],
      [() => scope.craft.scheduledWorkouts.remove(plan.id), { method: 'remove', args: [{ id: plan.id }] }, true],
      [() => scope.craft.scheduledWorkouts.remove({ id: plan.id }), { method: 'remove', args: [{ id: plan.id }] }, false],
      [() => scope.craft.scheduledWorkouts.removeAll(), { method: 'removeAll', args: [{}] }, 2],
    ] as Array<[() => Promise<unknown>, Record<string, unknown>, unknown]>) {
      const answered = call()
      expect(requests().at(-1)!.payload).toMatchObject({ module: 'ScheduledWorkouts', ...payload })
      answer(requests().at(-1)!, data)
      expect(await answered).toEqual(data)
    }
    await expect(scope.craft.scheduledWorkouts.schedule(null)).rejects.toThrow('needs a plan')
  })

  it('has no watch scheduling where the host offers none', async () => {
    const { scope } = await runtime()
    expect(scope.craft.scheduledWorkouts).toBeUndefined()
    expect(scope.craft.capabilities.scheduledWorkouts).toBe(false)
  })
})

describe('media kept on the phone for offline', () => {
  it('keeps a video untimed with the screen\'s headers, and answers where it is', async () => {
    const { scope, requests, answer } = await runtime([...ALL, 'media'])
    expect(scope.craft.capabilities.media).toBe(true)
    const url = 'https://hq.training/api/exercise-videos/8eaf.mp4'
    const kept = scope.craft.media.keep(url, { headers: { Authorization: 'Bearer t' } })
    const keep = requests().at(-1)!
    // Untimed: a long video on a slow signal outlasts the bridge's deadline.
    expect(keep.payload).toEqual({ version: 1, module: 'Media', method: 'keep', args: [url, { headers: { Authorization: 'Bearer t' } }], untimed: true })
    const copy = { ok: true, url, path: '/var/mobile/Library/Application Support/craft-media/ab.mp4', size: 1338153 }
    answer(keep, copy)
    expect(await kept).toEqual(copy)

    // Wi-Fi only goes to the host as it was asked; anything else is not sent at all.
    void scope.craft.media.keep(url, { cellular: false })
    expect(requests().at(-1)!.payload.args).toEqual([url, { headers: {}, cellular: false }])
    void scope.craft.media.keep(url, { cellular: 'no' })
    expect(requests().at(-1)!.payload.args).toEqual([url, { headers: {} }])

    const where = scope.craft.media.path(url)
    expect(requests().at(-1)!.payload).toMatchObject({ module: 'Media', method: 'path', args: [url] })
    answer(requests().at(-1)!, null)
    expect(await where).toBeNull()

    const pruned = scope.craft.media.prune([url, 7])
    expect(requests().at(-1)!.payload).toMatchObject({ module: 'Media', method: 'prune', args: [[url]] })
    answer(requests().at(-1)!, 3)
    expect(await pruned).toBe(3)
    const cleared = scope.craft.media.clear()
    expect(requests().at(-1)!.payload).toMatchObject({ module: 'Media', method: 'clear', args: [] })
    answer(requests().at(-1)!, 1)
    expect(await cleared).toBe(1)
    await expect(scope.craft.media.keep('')).rejects.toThrow('media.keep needs a URL')
  })

  it('keeps the authorized URL separate from a stable account and version cache key', async () => {
    const { scope, requests, answer } = await runtime([...ALL, 'media', 'media-cache-key'])
    const url = 'https://hq.training/api/store/lessons/4/play.mp4?token=rotated'
    const source = { url, cacheKey: 'account:7:lesson:4:version:a' }
    expect(scope.craft.media.cacheKeys).toBe(true)
    const kept = scope.craft.media.keep(url, { cacheKey: source.cacheKey })
    expect(requests().at(-1)!.payload).toMatchObject({ module: 'Media', method: 'keep', args: [url, { headers: {}, cacheKey: source.cacheKey }] })
    answer(requests().at(-1)!, { ok: true })
    await kept
    const path = scope.craft.media.path(url, { cacheKey: source.cacheKey })
    expect(requests().at(-1)!.payload).toMatchObject({ method: 'path', args: [url, { cacheKey: source.cacheKey }] })
    answer(requests().at(-1)!, '/kept/movie.bin')
    expect(await path).toBe('/kept/movie.bin')
    const pruned = scope.craft.media.prune([source])
    expect(requests().at(-1)!.payload).toMatchObject({ method: 'prune', args: [[source]] })
    answer(requests().at(-1)!, 0)
    await pruned
    await expect(scope.craft.media.keep(url, { cacheKey: '' })).rejects.toThrow('cache key')
  })

  it('removes one account/version identity only when the host advertises durable removal', async () => {
    const { scope, requests, answer } = await runtime([...ALL, 'media', 'media-cache-key', 'media-remove'])
    expect(scope.craft.media.selectiveRemoval).toBe(true)
    const cacheKey = 'account:7:lesson:4:version:a'
    const removed = scope.craft.media.remove('', { cacheKey })
    expect(requests().at(-1)!.payload).toMatchObject({ module: 'Media', method: 'remove', args: ['', { cacheKey }] })
    answer(requests().at(-1)!, 1)
    expect(await removed).toBe(1)
    const count = requests().length
    await expect(scope.craft.media.remove('')).rejects.toThrow('URL or cache key')
    await expect(scope.craft.media.remove('', { cacheKey: '' })).rejects.toThrow('cache key')
    expect(requests()).toHaveLength(count)
    const old = await runtime([...ALL, 'media', 'media-cache-key'])
    expect(old.scope.craft.media.selectiveRemoval).toBe(false)
    const oldCount = old.requests().length
    await expect(old.scope.craft.media.remove('', { cacheKey })).rejects.toThrow('does not support selective')
    expect(old.requests()).toHaveLength(oldCount)
  })

  it('refuses keyed caching on hosts that only support URL identity', async () => {
    const { scope } = await runtime([...ALL, 'media'])
    expect(scope.craft.media.cacheKeys).toBe(false)
    await expect(scope.craft.media.keep('https://hq.training/lesson.mp4', { cacheKey: 'account:7' })).rejects.toThrow('does not support')
  })

  it('has no media store where the host offers none', async () => {
    const { scope } = await runtime(ALL)
    expect(scope.craft.capabilities.media).toBe(false)
    expect(scope.craft.media).toBeUndefined()
  })
})

describe('files: a picked photo, a download, a form', () => {
  const photo = { path: '/tmp/craft-files/A1/IMG_1234.jpg', name: 'IMG_1234.jpg', type: 'image/jpeg', size: 312004, width: 2048, height: 1536 }

  it('picks a photo untimed, here and at the host, and answers null when the picker was closed', async () => {
    const { scope, requests, answer } = await runtime([...ALL, 'files'])
    expect(scope.craft.capabilities.files).toBe(true)
    expect(scope.craft.capabilities.camera).toBe(false)
    const picked = scope.craft.files.pickImage({ maxPixels: 1600 })
    const ask = requests().at(-1)!
    expect(ask.payload).toEqual({ version: 1, module: 'Files', method: 'pickImage', args: [{ source: 'library', maxPixels: 1600 }], untimed: true })
    // Longer than any deadline: a person is choosing.
    await new Promise(resolve => setTimeout(resolve, 1100))
    answer(ask, photo)
    expect(await picked).toEqual(photo)

    const closed = scope.craft.files.pickImage({ source: 'camera' })
    expect(requests().at(-1)!.payload.args).toEqual([{ source: 'camera' }])
    answer(requests().at(-1)!, null)
    expect(await closed).toBeNull()
  })

  it('picks documents untimed by MIME type, UTI or extension, and answers null when the picker was closed', async () => {
    const { scope, requests, answer } = await runtime([...ALL, 'files'])
    const course = { path: '/tmp/craft-files/D4/long-run.gpx', name: 'long-run.gpx', type: 'application/gpx+xml', size: 18240 }
    const picked = scope.craft.files.pickFile({ contentTypes: ['application/gpx+xml', ' gpx '], maxSelections: 1 })
    const ask = requests().at(-1)!
    expect(ask.payload).toEqual({ version: 1, module: 'Files', method: 'pickFile', args: [{ contentTypes: ['application/gpx+xml', 'gpx'], maxSelections: 1 }], untimed: true })
    await new Promise(resolve => setTimeout(resolve, 1100))
    answer(ask, [course])
    expect(await picked).toEqual([course])

    // One type may be written alone; any file when none is named.
    void scope.craft.files.pickFile({ contentTypes: 'com.adobe.pdf' })
    expect(requests().at(-1)!.payload.args).toEqual([{ contentTypes: ['com.adobe.pdf'] }])
    const any = scope.craft.files.pickFile()
    expect(requests().at(-1)!.payload.args).toEqual([{}])
    // iOS and Android answer a closed picker with an empty list.
    answer(requests().at(-1)!, [])
    expect(await any).toBeNull()

    await expect(scope.craft.files.pickFile({ contentTypes: [42] })).rejects.toThrow('files.pickFile contentTypes')
  })

  it('downloads to a file with the screen\'s headers, and forgets it', async () => {
    const { scope, requests, answer } = await runtime([...ALL, 'files'])
    const fetched = scope.craft.files.download('https://hq.training/api/activities/9/gpx', { headers: { Authorization: 'Bearer t' } })
    expect(requests().at(-1)!.payload).toMatchObject({ module: 'Files', method: 'download', args: ['https://hq.training/api/activities/9/gpx', { headers: { Authorization: 'Bearer t' } }] })
    expect(requests().at(-1)!.payload.untimed).toBeUndefined()
    const file = { ok: true, status: 200, path: '/tmp/craft-files/B2/long-run.gpx', name: 'long-run.gpx', type: 'application/gpx+xml', size: 812 }
    answer(requests().at(-1)!, file)
    expect(await fetched).toEqual(file)

    const removed = scope.craft.files.remove(file)
    expect(requests().at(-1)!.payload).toMatchObject({ module: 'Files', method: 'remove', args: [file.path] })
    answer(requests().at(-1)!, true)
    expect(await removed).toBe(true)
    await expect(scope.craft.files.download('')).rejects.toThrow('files.download needs a URL')
  })

  it('writes what the screen made as a file, and shares it as it is', async () => {
    const { scope, requests, answer } = await runtime([...ALL, 'files'])
    const written = scope.craft.files.write('health-data.csv', 'date,steps\n2026-10-12,9120\n', { type: 'text/csv' })
    expect(requests().at(-1)!.payload).toMatchObject({ module: 'Files', method: 'write', args: ['health-data.csv', 'date,steps\n2026-10-12,9120\n', { encoding: 'utf8', type: 'text/csv' }] })
    const csv = { path: '/tmp/craft-files/C3/health-data.csv', name: 'health-data.csv', type: 'text/csv', size: 27 }
    answer(requests().at(-1)!, csv)
    expect(await written).toEqual(csv)

    void scope.craft.share({ files: [csv] })
    expect(requests().at(-1)!.payload).toMatchObject({ module: 'Share', method: 'share', args: [{ files: [csv] }], untimed: true })

    scope.craft.files.write('dot.png', 'iVBORw0KGgo=', { encoding: 'base64' }).catch(() => {})
    expect(requests().at(-1)!.payload.args[2]).toEqual({ encoding: 'base64' })
    await expect(scope.craft.files.write('', 'x')).rejects.toThrow('files.write needs a file name')
    await expect(scope.craft.files.write('x.txt', 42)).rejects.toThrow('files.write needs its contents as a string')
  })

  it('posts a FormData as parts the host sends as multipart, the file by its path', async () => {
    const { scope, requests, answer } = await runtime([...ALL, 'files'])
    const form = new scope.FormData()
    form.append('caption', 'Long run')
    form.append('photo', photo)
    form.append('photo', photo, 'cover.jpg')
    expect(form.get('caption')).toBe('Long run')
    expect(form.getAll('photo').map((file: { name: string }) => file.name)).toEqual(['IMG_1234.jpg', 'cover.jpg'])
    // A name given to append is the part's, not the picked file's.
    expect(photo.name).toBe('IMG_1234.jpg')
    form.set('photo', photo)
    expect([...form.keys()]).toEqual(['caption', 'photo'])
    expect(Object.prototype.toString.call(form)).toBe('[object FormData]')

    const sent = scope.fetch('https://hq.training/api/activities/9/photo', { method: 'POST', headers: { 'Authorization': 'Bearer t', 'Content-Type': 'application/json' }, body: form })
    const request = requests().at(-1)!
    expect(request.payload).toMatchObject({ module: 'Network', method: 'fetch' })
    expect(request.payload.args[0]).toEqual({
      url: 'https://hq.training/api/activities/9/photo',
      method: 'POST',
      // The host sets the content type, with its boundary.
      headers: { authorization: 'Bearer t' },
      body: null,
      form: [
        { name: 'caption', value: 'Long run' },
        { name: 'photo', path: photo.path, filename: 'IMG_1234.jpg', type: 'image/jpeg' },
      ],
    })
    answer(request, { status: 200, headers: { 'content-type': 'application/json' }, body: '{"ok":true}' })
    expect(await (await sent).json()).toEqual({ ok: true })
    await expect(scope.fetch('https://hq.training/api/x', { method: 'GET', body: form })).rejects.toThrow('A GET or HEAD request cannot have a body')
  })

  it("asks the host to leave its cookies out of a fetch with credentials 'omit'", async () => {
    const { scope, requests, answer } = await runtime()
    const sent = scope.fetch('https://notes.test/login', { method: 'POST', credentials: 'omit', headers: { 'content-type': 'application/json' }, body: '{}' })
    expect(requests().at(-1)!.payload.args[0]).toEqual({ url: 'https://notes.test/login', method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}', credentials: 'omit' })
    answer(requests().at(-1)!, { status: 200, headers: {}, body: '{}' })
    await sent
    // Any other mode is the host's default and is not sent: an older host reads the same request it always did.
    void scope.fetch('https://notes.test/me', { credentials: 'include' }).catch(() => {})
    expect(requests().at(-1)!.payload.args[0]).toEqual({ url: 'https://notes.test/me', method: 'GET', headers: {}, body: null })
  })

  it('collects form values without files but keeps multipart uploads capability-gated', async () => {
    const { scope, requests } = await runtime()
    expect(scope.craft.files).toBeUndefined()
    expect(scope.craft.capabilities.files).toBe(false)
    const form = new scope.FormData()
    form.append('name', 'Ada')
    expect(form.get('name')).toBe('Ada')
    await expect(scope.fetch('/profile', { method: 'POST', body: form })).rejects.toThrow('cannot send a form')
    expect(requests()).toHaveLength(0)
  })

  it('says a person-facing request is untimed, and a plain one is not', async () => {
    const { scope, requests } = await runtime()
    void scope.craft.share({ title: 'HQ' })
    expect(requests().at(-1)!.payload.untimed).toBe(true)
    scope.craft.clipboard.read().catch(() => {})
    expect(requests().at(-1)!.payload.untimed).toBeUndefined()
  })
})

describe('responses read as they arrive', () => {
  const head = { url: 'https://hq.training/api/messages/events', status: 200, statusText: 'OK', redirected: false, headers: { 'content-type': 'text/event-stream' } }

  it('streams an event-stream fetch through Network.stream, piece by piece', async () => {
    const { scope, requests, answer, receive } = await runtime()
    const pending = scope.fetch('https://hq.training/api/messages/events', { headers: { Accept: 'text/event-stream', Authorization: 'Bearer t' } })
    const open = requests().at(-1)!
    expect(open.payload).toMatchObject({ module: 'Network', method: 'stream', args: [{ id: 'stream-1', url: 'https://hq.training/api/messages/events', method: 'GET', headers: { accept: 'text/event-stream', authorization: 'Bearer t' }, body: null }] })
    receive({ type: 'NETWORK_STREAM', payload: { id: 'stream-1', chunk: 'data: {"a":1}\n' } })
    answer(open, head)
    const response = await pending
    expect(response.headers.get('Content-Type')).toBe('text/event-stream')
    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    expect(decoder.decode((await reader.read()).value)).toBe('data: {"a":1}\n')
    const next = reader.read()
    receive({ type: 'NETWORK_STREAM', payload: { id: 'stream-1', chunk: '\nđ' } })
    expect(decoder.decode((await next).value)).toBe('\nđ')
    receive({ type: 'NETWORK_STREAM', payload: { id: 'stream-1', done: true } })
    expect((await reader.read()).done).toBe(true)
  })

  it('cancels the host stream when the reader or the signal stops', async () => {
    const { scope, requests, answer } = await runtime()
    const controller = new scope.AbortController()
    const pending = scope.fetch('https://hq.training/api/messages/events', { headers: { accept: 'text/event-stream' }, signal: controller.signal })
    answer(requests().at(-1)!, head)
    const reader = (await pending).body.getReader()
    const waiting = reader.read()
    controller.abort()
    expect((await waiting).done).toBe(true)
    expect(requests().at(-1)!.payload).toMatchObject({ module: 'Network', method: 'cancelStream', args: ['stream-1'] })

    const early = new scope.AbortController()
    const second = scope.fetch('https://hq.training/api/messages/events', { headers: { accept: 'text/event-stream' }, signal: early.signal })
    early.abort()
    await expect(second).rejects.toMatchObject({ name: 'AbortError' })
  })

  it('carries useBroadcastStream on a native screen', async () => {
    const { scope, requests, answer, receive } = await runtime()
    const frames: unknown[] = []
    let connected = 0
    const stream = useBroadcastStream({
      endpoint: 'https://hq.training/api/messages/events',
      request: (url, init) => scope.fetch(url, { ...init, headers: { ...(init?.headers as Record<string, string>), Authorization: 'Bearer t' } }),
      onMessage: frame => frames.push(frame),
      onConnected: () => { connected++ },
    })
    await tick()
    const open = requests().at(-1)!
    expect(open.payload.method).toBe('stream')
    answer(open, head)
    await tick()
    receive({ type: 'NETWORK_STREAM', payload: { id: 'stream-1', chunk: 'data: {"channel":"user.7","event":"message.created","data":{"id":1}}\n\n' } })
    await tick()
    expect(connected).toBe(1)
    expect(frames).toEqual([{ channel: 'user.7', event: 'message.created', data: { id: 1 } }])
    stream.close()
    await tick()
    expect(requests().some(request => request.payload.method === 'cancelStream')).toBe(true)
  })

  it('gives EventSource with headers, events by type, and reconnects', async () => {
    const { scope, requests, answer, receive } = await runtime()
    const source = new scope.EventSource('https://hq.training/api/messages/events', { headers: { Authorization: 'Bearer t' } })
    const seen: string[] = []
    source.onopen = () => seen.push('open')
    source.onmessage = (event: { data: string, lastEventId: string }) => seen.push(`message:${event.data}:${event.lastEventId}`)
    source.addEventListener('typing', (event: { data: string }) => seen.push(`typing:${event.data}`))
    await tick()
    const open = requests().at(-1)!
    expect(open.payload.args[0].headers).toMatchObject({ authorization: 'Bearer t', accept: 'text/event-stream' })
    answer(open, head)
    await tick()
    receive({ type: 'NETWORK_STREAM', payload: { id: 'stream-1', chunk: 'retry: 5\n: ping\nid: 9\ndata: one\ndata: two\n\nevent: typing\ndata: ava\r\n\r\n' } })
    await tick()
    expect(source.readyState).toBe(1)
    expect(seen).toEqual(['open', 'message:one\ntwo:9', 'typing:ava'])

    receive({ type: 'NETWORK_STREAM', payload: { id: 'stream-1', error: 'The network connection was lost.' } })
    await tick()
    expect(source.readyState).toBe(0)
    await new Promise(resolve => setTimeout(resolve, 20))
    const again = requests().at(-1)!
    expect(again.payload.args[0]).toMatchObject({ id: 'stream-2' })
    expect(again.payload.args[0].headers['last-event-id']).toBe('9')
    source.close()
    expect(source.readyState).toBe(2)
  })
})

describe('generic Bluetooth channel', () => {
  it('gates access and carries scan, connect and correlated exchange options', async () => {
    expect((await runtime([])).scope.craft.bluetooth).toBeUndefined()
    const host = await runtime(['bluetooth'])
    expect(host.scope.craft.capabilities.bluetooth).toBe(true)
    for (const [method, options, data] of [
      ['scan', { services: ['180a'], namePrefix: 'LARQ_' }, []],
      ['write', { bytes: [0, 5, 0] }, true],
      ['read', { timeoutMs: 1000 }, [0, 6]],
      ['connect', { id: 'cap', service: 'nus', write: 'rx', notify: 'tx' }, { id: 'cap' }],
      ['exchange', { bytes: [13, 1, 0, 0, 0], responsePrefix: [13, 1, 0, 0, 0] }, [13, 1, 0, 0, 0, 16, 1]],
    ] as const) {
      const promise = host.scope.craft.bluetooth[method](options)
      const request = host.requests().at(-1)!
      expect(request.payload).toMatchObject({ module: 'Bluetooth', method, args: [options] })
      host.answer(request, data)
      expect(await promise).toEqual(data)
    }
  })
})

describe('ActivityKit on native screens', () => {
  it('advertises only a real capability and addresses update/end by id', async () => {
    const unsupported = await runtime([])
    expect(unsupported.scope.craft.liveActivity).toBeUndefined()
    expect(unsupported.scope.craft.capabilities.liveActivities).toBe(false)
    const host = await runtime(['liveActivities'])
    const service = host.scope.craft.liveActivity
    expect(host.scope.craft.capabilities.liveActivities).toBe(true)
    const options = { activityId: 'workout-42', title: 'Ride', timerStartedAt: 1000, deepLink: 'hqtraining://m/go/42' }
    const start = service.start(options)
    const startRequest = host.requests().at(-1)!
    expect(startRequest.payload).toMatchObject({ module: 'LiveActivities', method: 'start', args: [options] })
    host.answer(startRequest, { id: 'native-42' })
    expect(await start).toEqual({ id: 'native-42' })
    const update = service.update('native-42', { paused: true, timerStartedAt: null, durationSeconds: 45 })
    const updateRequest = host.requests().at(-1)!
    expect(updateRequest.payload.args).toEqual(['native-42', { paused: true, timerStartedAt: null, durationSeconds: 45 }])
    host.answer(updateRequest, { updated: true })
    await update
    const end = service.end('native-42')
    const endRequest = host.requests().at(-1)!
    expect(endRequest.payload).toMatchObject({ module: 'LiveActivities', method: 'end', args: ['native-42', {}] })
    host.answer(endRequest, { ended: true })
    await end
    const listed = service.list()
    const listRequest = host.requests().at(-1)!
    host.answer(listRequest, [{ id: 'other', activityId: 'relax' }])
    expect(await listed).toEqual([{ id: 'other', activityId: 'relax' }])
  })
})

describe('desktop preferences and quit', () => {
  it('reads and changes the app preference independently of the effective color scheme', async () => {
    const host = await runtime(['desktop'])
    const preference = host.scope.craft.desktop.appearance
    const current = preference.get()
    const read = host.requests().at(-1)!
    expect(read.payload).toMatchObject({ module: 'Desktop', method: 'getAppearance', args: [] })
    host.answer(read, 'system')
    expect(await current).toBe('system')
    for (const value of ['dark', 'light', 'system'] as const) {
      const changed = preference.set(value)
      const write = host.requests().at(-1)!
      expect(write.payload).toMatchObject({ module: 'Desktop', method: 'setAppearance', args: [value] })
      host.answer(write, value)
      expect(await changed).toBe(value)
    }
  })

  it('wires craft.desktop.quit and craft.desktop.launchAtLogin through Desktop', async () => {
    const host = await runtime(['desktop'])
    const desktop = host.scope.craft.desktop

    const getPromise = desktop.launchAtLogin.get()
    const getReq = host.requests().at(-1)!
    expect(getReq.payload).toMatchObject({ module: 'Desktop', method: 'getLaunchAtLogin', args: [] })
    host.answer(getReq, { enabled: false, status: 'notRegistered', supported: true })
    expect(await getPromise).toEqual({ enabled: false, status: 'notRegistered', supported: true })

    const setPromise = desktop.launchAtLogin.set(true)
    const setReq = host.requests().at(-1)!
    expect(setReq.payload).toMatchObject({ module: 'Desktop', method: 'setLaunchAtLogin', args: [true] })
    host.answer(setReq, { enabled: true, status: 'enabled', supported: true })
    expect(await setPromise).toEqual({ enabled: true, status: 'enabled', supported: true })

    const quitPromise = desktop.quit()
    const quitReq = host.requests().at(-1)!
    expect(quitReq.payload).toMatchObject({ module: 'Desktop', method: 'quit', args: [] })
    host.answer(quitReq, true)
    expect(await quitPromise).toBe(true)
  })
})
