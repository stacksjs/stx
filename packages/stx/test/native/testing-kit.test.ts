/**
 * The native screen test kit (`@stacksjs/stx/native/testing`): a compiled
 * screen in a vm phone, the API it reads, the host it asks, and a screen that
 * stops completely when it is unmounted.
 */
import { describe, expect, it } from 'bun:test'
import type { NativeScreen } from '../../src/native/testing'
import { compileNativeScreen, mountNativeScreen, status } from '../../src/native/testing'

const SCREEN = `<script client>
const items = state([])
const typed = state('')
const problem = state('')
const kept = state('')
async function load() {
  try {
    const response = await fetch('https://fixture.invalid/api/items?page=1', { headers: { Authorization: 'Bearer ' + (craft.secureStorage.getSync('auth.token') || '') } })
    const body = await response.json()
    if (!response.ok) { problem.set('status ' + response.status); return }
    problem.set('')
    items.set(body.items)
  }
  catch (error) { problem.set('offline') }
}
async function keep() {
  await craft.secureStorage.set('note', typed())
  kept.set('kept')
}
onMount(() => {
  load()
  setInterval(() => { globalThis.__ticks = (globalThis.__ticks || 0) + 1 }, 5)
})
</script>
<View>
  <Text testID="count" :text="'items ' + items().length" />
  <Text testID="problem" :text="problem()" />
  <TextInput testID="field" :value="typed" @input="typed.set($event.text)" />
  <Text testID="typed" :text="typed()" />
  <Text testID="kept" :text="kept()" />
  <View testID="reload" @click="load()" />
  <View testID="keep" @click="keep()" />
</View>`

let compiled: Promise<{ code: string }> | null = null
const screen = () => (compiled ||= compileNativeScreen(SCREEN, { name: 'Kit' }))

const text = (phone: NativeScreen, id: string) =>
  (phone.byTestID(id)?.children.filter(child => typeof child === 'string') ?? []).join('')

describe('mountNativeScreen', () => {
  it('settles a deferred media mutation after its API answer even when the event loop was busy', async () => {
    const { code } = await compileNativeScreen(`<script client>
const loaded = state(false)
onMount(async () => {
  setTimeout(() => { globalThis.__future = true }, 60_000)
  setInterval(() => { globalThis.__ticks = (globalThis.__ticks || 0) + 1 }, 5)
  const reply = await fetch('https://fixture.invalid/api/card')
  const card = await reply.json()
  loaded.set(true)
  await craft.snapshots.set('card', card)
})
</script>
<View><View :if="loaded"><Image source="https://fixture.invalid/logo.png" testID="card-logo" /><Text testID="card-name">Member</Text></View></View>`, { name: 'MediaSettlement' })
    const phone = mountNativeScreen(code, 'MediaSettlement', {
      apiBase: 'https://fixture.invalid/api',
      api: () => ({ name: 'Member' }),
      snapshotWrite: () => {
        // Real synchronous host work can outlast settle's network quiet window.
        const until = performance.now() + 80
        while (performance.now() < until) { /* host is busy */ }
      },
    })
    await phone.settle()
    expect(phone.snapshots.card).toEqual({ name: 'Member' })
    expect(phone.byTestID('card-logo')).toBeDefined()
    expect(phone.byTestID('card-name')?.children).toContain('Member')
    expect(phone.context.__future).toBeUndefined()
    expect(phone.context.__ticks).toBeGreaterThan(0)
  })

  it('delivers modal completion after dismissal and cancels a pending completion on reopen', async () => {
    const { code } = await compileNativeScreen(`<script client>
const open = state(true)
const completed = state(0)
window.setOpen = (value) => open.set(value)
window.completed = completed
</script><View><Modal testID="sheet" :visible="open" @dismiss-complete="completed.set(completed() + 1)"><Text>Sheet</Text></Modal></View>`)
    const immediate = mountNativeScreen(code, 'Screen')
    await immediate.settle()
    immediate.context.setOpen(false)
    await immediate.waitFor(() => immediate.context.completed() === 1, 'modal completion')
    expect(immediate.byTestID('sheet')?.props.visible).toBe(false)
    immediate.unmount()

    const delayed = mountNativeScreen(code, 'Screen', { modalDismissDelayMs: 200 })
    await delayed.settle()
    delayed.context.setOpen(false)
    await delayed.waitFor(() => delayed.byTestID('sheet')?.props.visible === false, 'dismissed modal')
    expect(delayed.context.completed()).toBe(0)
    delayed.context.setOpen(true)
    await delayed.waitFor(() => delayed.byTestID('sheet')?.props.visible === true, 'reopened modal')
    await Bun.sleep(220)
    expect(delayed.context.completed()).toBe(0)

    delayed.context.setOpen(false)
    await delayed.waitFor(() => delayed.context.completed() === 1, 'new modal completion')
    expect(delayed.byTestID('sheet')?.props.visible).toBe(false)
  })

  it('leaves explicit fake timers under the caller’s control', async () => {
    const scheduled: Array<() => void> = []
    const phone = mountNativeScreen('setTimeout(() => { globalThis.__fired = true }, 0)', 'FakeTimers', {
      globals: { setTimeout: (run: () => void) => { scheduled.push(run); return scheduled.length } },
    })
    await phone.settle(0)
    expect(phone.context.__fired).toBeUndefined()
    expect(scheduled).toHaveLength(1)
    scheduled[0]!()
    expect(phone.context.__fired).toBe(true)
  })

  it('native host contract: keeps navigation buttons across partial option updates', () => {
    const phone = mountNativeScreen('', 'Navigation')
    const navigation = phone.context.craft.navigation
    navigation.setOptions({ rightButtons: [{ id: 'done', title: 'Done' }] })
    navigation.setOptions({ title: 'Workout' })
    expect(phone.barButtons()).toEqual(['done'])
    expect(() => phone.tapBar('done')).not.toThrow()
    navigation.setOptions({ rightButtons: [] })
    expect(phone.barButtons()).toEqual([])
    expect(() => phone.tapBar('done')).toThrow('no bar button done')
  })

  it('native host contract: taps a choice in a bar button\'s menu, never the button that opens it', () => {
    const phone = mountNativeScreen('', 'Navigation')
    const navigation = phone.context.craft.navigation
    navigation.setOptions({ rightButtons: [{ id: 'more', symbol: 'ellipsis', menu: [
      { id: 'share', title: 'Share' },
      { id: 'locked', title: 'Locked', disabled: true },
    ] }] })
    expect(phone.barButtons()).toEqual(['more'])
    expect(() => phone.tapBar('share')).not.toThrow()
    expect(() => phone.tapBar('more')).toThrow('bar button more opens a menu: tap one of share, locked')
    expect(() => phone.tapBar('locked')).toThrow('bar menu choice locked is disabled')
    expect(() => phone.tapBar('gone')).toThrow('no bar button gone')
  })

  it('native host contract: observes synchronous reads without changing their values', () => {
    const reads: Array<[string, string]> = []
    const phone = mountNativeScreen('', 'HostReads', {
      secureStorage: { token: 'signed-in' }, storage: { setting: 'metric' }, snapshots: { profile: { name: 'Athlete' } },
      onHostRead: (namespace, key) => reads.push([namespace, key]),
    })
    const host = phone.context.craft
    expect(host.secureStorage.getSync('token')).toBe('signed-in')
    expect(host.storage.getSync('setting')).toBe('metric')
    expect(host.snapshots.get('profile')).toEqual({ name: 'Athlete' })
    expect(reads).toEqual([['secureStorage', 'token'], ['storage', 'setting'], ['snapshots', 'profile']])
  })

  it('native host contract: ignores a native write finishing after unmount', async () => {
    const entered = Promise.withResolvers<void>()
    const finish = Promise.withResolvers<boolean>()
    const phone = mountNativeScreen('', 'DelayedWrite', {
      native: () => { entered.resolve(); return finish.promise },
    })
    phone.context.__stxNativeBridge.postMessage(JSON.stringify({
      id: 'late-write', type: 'API_REQUEST', payload: { module: 'SecureStorage', method: 'set', args: ['note', 'late result'] },
    }))
    await entered.promise
    phone.unmount()
    finish.resolve(true)
    await Bun.sleep(10)
    expect(phone.secureStorage.note).toBeUndefined()
  })

  it('answers the API by path below apiBase and records each request', async () => {
    const phone = mountNativeScreen((await screen()).code, 'Kit', {
      apiBase: 'https://fixture.invalid/api',
      api: path => path === '/items?page=1' ? { items: [1, 2, 3] } : undefined,
      secureStorage: { 'auth.token': 'fixture-token' },
    })
    await phone.waitFor(() => text(phone, 'count') === 'items 3', 'the items')
    expect(phone.requests).toEqual(['GET /items?page=1'])
    expect(phone.headers[0]).toEqual({ Authorization: 'Bearer fixture-token' })
    expect(phone.messages.some(message => message.type === 'RENDER')).toBe(true)
  })

  it('exposes response headers to native fetch without changing request headers', async () => {
    const code = (await compileNativeScreen(`<script client>
const result = state('')
onMount(async () => {
  const reply = await fetch('https://fixture.invalid/session')
  const cookie = reply.headers.get('set-cookie')
  result.set([reply.status, cookie, reply.headers.has('SET-COOKIE'), reply.headers.get('Content-Type')].join('|'))
})
</script>
<View><Text testID="response" :text="result()" /></View>`, { name: 'HeadersFixture' })).code
    const phone = mountNativeScreen(code, 'HeadersFixture', {
      api: () => status(204, null, { 'Set-Cookie': 'token=fixture', 'Content-Type': 'text/plain' }),
    })
    await phone.waitFor(() => Boolean(text(phone, 'response')), 'the response')
    expect(text(phone, 'response')).toBe('204|token=fixture|true|text/plain')
    expect(phone.headers).toEqual([{}])
  })

  it('answers with another status, and fails every request while offline', async () => {
    let answer: unknown = status(403, { error: 'no' })
    const phone = mountNativeScreen((await screen()).code, 'Kit', { apiBase: 'https://fixture.invalid/api', api: () => answer })
    await phone.waitFor(() => text(phone, 'problem') === 'status 403', 'the refusal')
    phone.setOnline(false)
    answer = { items: [1] }
    phone.press(phone.byTestID('reload')!)
    await phone.waitFor(() => text(phone, 'problem') === 'offline', 'no network')
    phone.setOnline(true)
    phone.press(phone.byTestID('reload')!)
    await phone.waitFor(() => text(phone, 'count') === 'items 1', 'back online')
  })

  it('types into a text input', async () => {
    const phone = mountNativeScreen((await screen()).code, 'Kit')
    await phone.settle()
    phone.type(phone.byTestID('field')!, 'hello')
    await phone.waitFor(() => text(phone, 'typed') === 'hello', 'the typed text')
  })

  it('keeps what the screen stores in the keychain through the host', async () => {
    const phone = mountNativeScreen((await screen()).code, 'Kit', { capabilities: ['secureStorage'] })
    await phone.settle()
    phone.type(phone.byTestID('field')!, 'remember me')
    await phone.settle(10)
    phone.press(phone.byTestID('keep')!)
    await phone.waitFor(() => text(phone, 'kept') === 'kept', 'the keychain write')
    expect(phone.secureStorage.note).toBe('remember me')
    expect(phone.natives).toContain('SecureStorage.set')
  })

  it('stops the screen completely on unmount: no timer, no request, no message', async () => {
    const phone = mountNativeScreen((await screen()).code, 'Kit', { api: () => ({ items: [] }) })
    await phone.waitFor(() => (phone.context.__ticks || 0) > 1, 'the interval')
    phone.unmount()
    expect(phone.ended).toBe(true)
    const ticks = phone.context.__ticks
    const requests = phone.requests.length
    await Bun.sleep(30)
    expect(phone.context.__ticks).toBe(ticks)
    // A press after the end reaches nothing.
    phone.press(phone.byTestID('reload')!)
    await Bun.sleep(20)
    expect(phone.requests.length).toBe(requests)
  })

  it('tells the screen what the host would: app state, focus, params, snapshots', async () => {
    const phone = mountNativeScreen((await screen()).code, 'Kit', { snapshots: { header: { name: 'A' } } })
    await phone.settle()
    expect(() => {
      phone.background()
      phone.resume()
      phone.disappear()
      phone.appear()
      phone.newParams({ id: 1 })
      phone.keepSnapshot('header', { name: 'B' })
      phone.craftEvent('craftPushToken', { token: 't' })
    }).not.toThrow()
    expect(phone.snapshots.header).toEqual({ name: 'B' })
    phone.keepSnapshot('header', null)
    expect(phone.snapshots.header).toBeUndefined()
  })
})

const SESSION_SCREEN = `<script client>
const heard = state([])
onMount(() => craft.session.onChange((token, previous) => heard.set([...heard(), (token || '-') + '<' + (previous || '-')])))
async function signOut() { await craft.secureStorage.remove('auth.token') }
</script>
<View>
  <Text testID="heard" :text="heard().join(' ')" />
  <View testID="out" @click="signOut()" />
</View>`

describe('the signed-in account', () => {
  it('advertises session events only on the host that can deliver them', async () => {
    const { code } = await compileNativeScreen(SESSION_SCREEN, { name: 'Session' })
    const current = mountNativeScreen(code, 'Session')
    const old = mountNativeScreen(code, 'Session', { sessionEvents: false })
    expect(current.context.craft.session.supportsEvents).toBe(true)
    expect(old.context.craft.session.supportsEvents).toBe(false)
    current.unmount()
    old.unmount()
  })

  it('reports token changes as craft.session events, from the host or from a write on the screen', async () => {
    const { code } = await compileNativeScreen(SESSION_SCREEN, { name: 'Session' })
    const phone = mountNativeScreen(code, 'Session', { secureStorage: { 'auth.token': 'a' } })
    await phone.settle()
    phone.setSessionToken('b')
    phone.setSessionToken('b')
    phone.press(phone.byTestID('out')!)
    await phone.waitFor(() => text(phone, 'heard') === 'b<a -<b', 'both changes heard')
    expect(phone.secureStorage['auth.token']).toBeUndefined()
    phone.unmount()
  })

  it('is silent on a host older than Craft 0.0.245', async () => {
    const { code } = await compileNativeScreen(SESSION_SCREEN, { name: 'Session' })
    const phone = mountNativeScreen(code, 'Session', { secureStorage: { 'auth.token': 'a' }, sessionEvents: false })
    await phone.settle()
    phone.setSessionToken('b')
    await phone.settle()
    expect(text(phone, 'heard')).toBe('')
    expect(phone.secureStorage['auth.token']).toBe('b')
    phone.unmount()
  })
})
