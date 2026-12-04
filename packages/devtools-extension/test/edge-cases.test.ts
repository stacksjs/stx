import type { BridgeTarget } from '../src/inject'
import type { DevtoolsRequestType, DevtoolsResponse, StxDevtoolsApi } from '../src/protocol'
import type { RelayPort } from '../src/relay'
import { describe, expect, it } from 'bun:test'
import { installDevtoolsBridge } from '../src/inject'
import { createPanelController } from '../src/panel-controller'
import { createPoller } from '../src/poller'
import { handleDevtoolsRequest, STX_DEVTOOLS_CHANNEL } from '../src/protocol'
import { createPortRelay } from '../src/relay'
import {
  escapeHtml,
  filterGraph,
  renderGraph,
  renderIfTrace,
  renderMutations,
  renderQueries,
  renderScope,
  renderStats,
  renderStores,
  renderTree,
} from '../src/render'

const XSS = '"><script>alert(1)</script><img src=x onerror=alert(2)>'

function makeDevtools(overrides: Partial<StxDevtoolsApi> = {}): StxDevtoolsApi {
  let tracking = false
  return {
    version: 2,
    tree: () => [],
    scope: (id: string) => ({ id }),
    stores: () => ({}),
    store: (id: string) => ({ id }),
    enable: () => { tracking = true },
    disable: () => { tracking = false },
    tracking: () => tracking,
    stats: () => ({ signalSets: 0, effectRuns: 0, tracking }),
    resetStats: () => {},
    graph: () => [],
    ifTrace: () => [],
    queries: () => [],
    mutations: () => [],
    ...overrides,
  }
}

interface FakePort extends RelayPort {
  received: unknown[]
  emit: (msg: unknown) => void
  disconnect: () => void
}

function makePort(name: string, tabId?: number): FakePort {
  let onMsg: ((msg: unknown) => void) | null = null
  let onDisc: (() => void) | null = null
  const received: unknown[] = []
  return {
    name,
    tabId,
    received,
    postMessage: msg => received.push(msg),
    onMessage: (h) => { onMsg = h },
    onDisconnect: (h) => { onDisc = h },
    emit: msg => onMsg?.(msg),
    disconnect: () => onDisc?.(),
  }
}

function makeFakeWindow(devtools?: unknown) {
  const listeners = new Set<(event: { data: unknown }) => void>()
  const posted: Array<{ message: unknown, targetOrigin?: string }> = []
  const target: BridgeTarget & {
    posted: Array<{ message: unknown, targetOrigin?: string }>
    emit: (data: unknown) => void
    listenerCount: () => number
  } = {
    __stxDevtools: devtools,
    posted,
    addEventListener: (_type, h) => { listeners.add(h) },
    removeEventListener: (_type, h) => { listeners.delete(h) },
    postMessage: (message, targetOrigin) => { posted.push({ message, targetOrigin }) },
    emit: (data) => {
      for (const h of listeners) h({ data })
    },
    listenerCount: () => listeners.size,
  }
  return target
}

describe('protocol (handleDevtoolsRequest) edge cases', () => {
  it('handles both null and undefined devtools without throwing and preserves edge request ids', () => {
    for (const id of [0, -1, 999_999_999]) {
      expect(handleDevtoolsRequest(null, { id, type: 'version' })).toEqual({
        id,
        ok: false,
        error: 'stx devtools not found on this page (no signals runtime?)',
      })
      expect(handleDevtoolsRequest(undefined, { id, type: 'tree' })).toEqual({
        id,
        ok: false,
        error: 'stx devtools not found on this page (no signals runtime?)',
      })
    }
  })

  it('handles scope and store with missing, empty, falsy, and non-string payload ids', () => {
    const seenScopes: string[] = []
    const seenStores: string[] = []
    const dt = makeDevtools({
      scope: (id) => { seenScopes.push(id); return { id } },
      store: (id) => { seenStores.push(id); return { id } },
    })

    handleDevtoolsRequest(dt, { id: 1, type: 'scope' })
    handleDevtoolsRequest(dt, { id: 2, type: 'scope', payload: {} })
    handleDevtoolsRequest(dt, { id: 3, type: 'scope', payload: { scopeId: null } })
    handleDevtoolsRequest(dt, { id: 4, type: 'scope', payload: { scopeId: 0 } })
    handleDevtoolsRequest(dt, { id: 5, type: 'scope', payload: { scopeId: 42 } })

    expect(seenScopes).toEqual(['', '', '', '', '42'])

    handleDevtoolsRequest(dt, { id: 6, type: 'store' })
    handleDevtoolsRequest(dt, { id: 7, type: 'store', payload: { storeId: undefined } })
    handleDevtoolsRequest(dt, { id: 8, type: 'store', payload: { storeId: 99 } })

    expect(seenStores).toEqual(['', '', '99'])
  })

  it('handles resetStats, tracking, and stats requests', () => {
    let resetCalled = 0
    const dt = makeDevtools({ resetStats: () => { resetCalled++ } })

    expect(handleDevtoolsRequest(dt, { id: 1, type: 'tracking' })).toEqual({ id: 1, ok: true, result: false })
    expect(handleDevtoolsRequest(dt, { id: 2, type: 'enable' })).toEqual({ id: 2, ok: true, result: { tracking: true } })
    expect(handleDevtoolsRequest(dt, { id: 3, type: 'tracking' })).toEqual({ id: 3, ok: true, result: true })
    expect(handleDevtoolsRequest(dt, { id: 4, type: 'stats' })).toEqual({
      id: 4,
      ok: true,
      result: { signalSets: 0, effectRuns: 0, tracking: true },
    })
    expect(handleDevtoolsRequest(dt, { id: 5, type: 'resetStats' })).toEqual({ id: 5, ok: true, result: true })
    expect(resetCalled).toBe(1)
  })

  it('stringifies non-Error thrown values (string, number, null, object) into error responses', () => {
    const cases: Array<[unknown, string]> = [
      ['plain string failure', 'plain string failure'],
      [500, '500'],
      [null, 'null'],
      [{ code: 'E_FAIL' }, '[object Object]'],
    ]

    for (const [thrown, expected] of cases) {
      const dt = makeDevtools({
        tree: () => { throw thrown },
      })
      const res = handleDevtoolsRequest(dt, { id: 7, type: 'tree' })
      expect(res).toEqual({ id: 7, ok: false, error: expected })
    }
  })

  it('surfaces errors thrown during enable/disable or subsequent tracking() read', () => {
    const dt1 = makeDevtools({ enable: () => { throw new Error('enable failed') } })
    expect(handleDevtoolsRequest(dt1, { id: 1, type: 'enable' })).toEqual({ id: 1, ok: false, error: 'enable failed' })

    const dt2 = makeDevtools({ tracking: () => { throw new Error('tracking read failed') } })
    expect(handleDevtoolsRequest(dt2, { id: 2, type: 'disable' })).toEqual({ id: 2, ok: false, error: 'tracking read failed' })
  })
})

describe('render.ts XSS escaping and malformed/huge/circular edge cases', () => {
  it('escapeHtml handles primitives, null, undefined, and all escaped entities', () => {
    expect(escapeHtml(null)).toBe('null')
    expect(escapeHtml(undefined)).toBe('undefined')
    expect(escapeHtml(12345)).toBe('12345')
    expect(escapeHtml(false)).toBe('false')
    expect(escapeHtml('&<>"')).toBe('&amp;&lt;&gt;&quot;')
  })

  it('renderTree escapes XSS in scopeId, tag, and deeply nested children and handles non-array/missing fields', () => {
    // eslint-disable-next-line ts/no-explicit-any
    expect(renderTree(null as any)).toContain('No component scopes')
    // eslint-disable-next-line ts/no-explicit-any
    expect(renderTree(undefined as any)).toContain('No component scopes')
    // eslint-disable-next-line ts/no-explicit-any
    expect(renderTree('not-an-array' as any)).toContain('No component scopes')

    const html = renderTree([
      {
        scopeId: XSS,
        tag: XSS,
        children: [{ scopeId: `child-${XSS}` }],
      },
    ])
    expect(html).not.toContain('<script>')
    expect(html).not.toContain('<img')
    expect(html).toContain('&lt;script&gt;')
    // Child without tag should not emit empty tag span
    expect(html).toContain(`data-scope="child-${escapeHtml(XSS)}"`)

    // Deeply nested 25-level tree renders cleanly without stack issues
    interface Node { scopeId: string, tag?: string, children?: Node[] }
    let deep: Node = { scopeId: 'leaf', tag: 'span' }
    for (let i = 24; i >= 0; i--) {
      deep = { scopeId: `lvl-${i}`, tag: 'div', children: [deep] }
    }
    const deepHtml = renderTree([deep])
    expect(deepHtml).toContain('lvl-0')
    expect(deepHtml).toContain('leaf')
  })

  it('renderGraph escapes XSS in every field, handles circular/BigInt/huge values, and caps subscriber bars', () => {
    // eslint-disable-next-line ts/no-explicit-any
    expect(renderGraph(null as any)).toContain('No reactive signals')
    // eslint-disable-next-line ts/no-explicit-any
    expect(renderGraph({} as any)).toContain('No reactive signals')

    const circular: Record<string, unknown> = { a: 1 }
    circular.self = circular

    const hugeString = 'x'.repeat(50_000)

    const html = renderGraph([
      {
        scopeId: XSS,
        nodes: [
          { name: XSS, type: XSS, value: XSS, setCount: 1, subscribers: 0 },
          { name: 'circ', type: 'signal', value: circular, setCount: 2, subscribers: 12 },
          { name: 'big', type: 'derived', value: BigInt(999), setCount: 3, subscribers: 500 },
          { name: 'obj', type: 'signal', value: { k: XSS }, setCount: 4, subscribers: Number.NaN },
          { name: 'nil', type: 'signal', value: null, setCount: 0, subscribers: 1 },
          { name: 'undef', type: 'signal', value: undefined, setCount: 0, subscribers: 1 },
          { name: 'huge', type: 'signal', value: hugeString, setCount: 99999, subscribers: 2 },
        ],
      },
      {
        scopeId: 'EmptyScope',
        nodes: [],
      },
    ])

    expect(html).not.toContain('<script>')
    expect(html).not.toContain('<img')
    expect(html).toContain('[unserializable]')
    expect(html).toContain('class="pill signal"')
    expect(html).toContain('class="pill derived"')
    // 12 subscribers -> 84px, 500 subscribers -> capped at 12 * 7 = 84px, NaN -> 0px
    expect(html).toContain('width:84px')
    expect(html).toContain('width:0px')
    expect(html).toContain('null')
    expect(html).toContain('undefined')
    expect(html).toContain(hugeString)
    // Negative subscribers clamp to 0px instead of emitting negative CSS width
    const negHtml = renderGraph([{
      scopeId: 'Neg',
      nodes: [{ name: 'bad', type: 'signal', value: 0, setCount: 0, subscribers: -5 }],
    }])
    expect(negHtml).toContain('width:0px')
    expect(negHtml).not.toContain('width:-')
  })

  it('filterGraph handles empty/whitespace/null queries, non-array input, regex metacharacters, and immutability', () => {
    const graph = [
      {
        scopeId: 'Cart[0]',
        nodes: [
          { name: 'items.count', type: 'signal', value: 1, setCount: 0, subscribers: 0 },
          { name: 'total$usd', type: 'derived', value: 10, setCount: 0, subscribers: 0 },
        ],
      },
      {
        scopeId: 'Nav',
        nodes: [{ name: 'open', type: 'signal', value: false, setCount: 0, subscribers: 0 }],
      },
    ]

    expect(filterGraph(graph, '   ')).toBe(graph)
    // eslint-disable-next-line ts/no-explicit-any
    expect(filterGraph(graph, undefined as any)).toBe(graph)
    // eslint-disable-next-line ts/no-explicit-any
    expect(filterGraph(null as any, 'foo')).toBeNull()

    // Regex metacharacters matched literally without throwing
    expect(filterGraph(graph, '[0]')).toHaveLength(1)
    expect(filterGraph(graph, '[0]')[0].nodes).toHaveLength(2)

    const partial = filterGraph(graph, '$USD')
    expect(partial).toHaveLength(1)
    expect(partial[0].nodes.map(n => n.name)).toEqual(['total$usd'])
    // Original graph must not be mutated
    expect(graph[0].nodes).toHaveLength(2)
  })

  it('renderQueries escapes XSS in all columns, handles ok/error/status combinations and ms rounding', () => {
    // eslint-disable-next-line ts/no-explicit-any
    expect(renderQueries(null as any)).toContain('No queries recorded')

    const html = renderQueries([
      { source: XSS, url: XSS, method: XSS, status: 200, ok: true, ms: 0.4, error: 'ignored-when-ok' },
      { source: 'useQuery', url: '/fail-no-err', method: 'POST', status: 503, ok: false, ms: 0.5 },
      { source: 'useFetch', url: '/fail-with-err', method: 'GET', status: 0, ok: false, ms: 123.6, error: XSS },
    ])

    expect(html).not.toContain('<script>')
    expect(html).not.toContain('<img')
    expect(html).not.toContain('ignored-when-ok')
    expect(html).toContain('>200<')
    expect(html).toContain('>503<')
    expect(html).toContain('>0<')
    expect(html).toContain('>1<')
    expect(html).toContain('>124<')
  })

  it('renderIfTrace escapes XSS and handles missing scopeId, missing branches, negative picked, and missing pickedAttr', () => {
    // eslint-disable-next-line ts/no-explicit-any
    expect(renderIfTrace(null as any)).toContain('No conditional evaluations')

    const html = renderIfTrace([
      { scopeId: XSS, branches: [XSS, ':else'], picked: 0, pickedAttr: XSS },
      // eslint-disable-next-line ts/no-explicit-any
      { scopeId: '', branches: undefined as any, picked: -5 },
      { scopeId: null, branches: [':if'], picked: 1, pickedAttr: null },
    ])

    expect(html).not.toContain('<script>')
    expect(html).not.toContain('<img')
    expect(html).toContain('—')
    expect(html).toContain('<span class="bad pill">none</span>')
    expect(html).toContain('<span class="ok pill">#1 </span>')
  })

  it('renderScope escapes XSS across all 5 sections, handles circular values, and treats all-empty sections as Empty scope', () => {
    // eslint-disable-next-line ts/no-explicit-any
    expect(renderScope(undefined as any)).toContain('Scope not found.')
    expect(renderScope({ signals: {}, derived: {}, stores: {}, values: {}, methods: [] })).toContain('Empty scope.')

    const circ: Record<string, unknown> = {}
    circ.self = circ

    const html = renderScope({
      signals: { [XSS]: XSS },
      derived: { d: circ },
      stores: { [XSS]: { x: XSS } },
      values: { v: 42 },
      methods: [XSS],
    })

    expect(html).not.toContain('<script>')
    expect(html).not.toContain('<img')
    expect(html).toContain('<h3>signals</h3>')
    expect(html).toContain('<h3>derived</h3>')
    expect(html).toContain('<h3>stores</h3>')
    expect(html).toContain('<h3>values</h3>')
    expect(html).toContain('<h3>methods</h3>')
    expect(html).toContain('[unserializable]')
  })

  it('renderStores escapes XSS in store ids and handles null/undefined/empty', () => {
    // eslint-disable-next-line ts/no-explicit-any
    expect(renderStores(undefined as any)).toContain('No stores registered')
    const html = renderStores({ [XSS]: true })
    expect(html).not.toContain('<script>')
    expect(html).not.toContain('<img')
    expect(html).toContain(`data-store="${escapeHtml(XSS)}"`)
  })

  it('renderMutations escapes XSS, handles circular prev/next, null scope, and non-array input', () => {
    // eslint-disable-next-line ts/no-explicit-any
    expect(renderMutations(null as any)).toContain('No mutations recorded')

    const circ: Record<string, unknown> = {}
    circ.loop = circ

    const html = renderMutations([
      { name: XSS, scope: XSS, prev: XSS, next: { a: XSS } },
      { name: 'c', scope: null, prev: circ, next: undefined },
      { name: 'empty', scope: '', prev: null, next: 0 },
    ])

    expect(html).not.toContain('<script>')
    expect(html).not.toContain('<img')
    expect(html).toContain('[unserializable]')
    expect(html).toContain('—')
    expect(html).toContain('undefined')
    expect(html).toContain('null')
  })

  it('renderStats renders tracking off/on and escapes non-numeric hostile fields', () => {
    const off = renderStats({ signalSets: 0, effectRuns: 0, tracking: false })
    expect(off).toContain('<dd>off</dd>')
    expect(off).toContain('<dd>0</dd>')

    // eslint-disable-next-line ts/no-explicit-any
    const hostile = renderStats({ signalSets: XSS as any, effectRuns: XSS as any, tracking: true })
    expect(hostile).toContain('<dd>on</dd>')
    expect(hostile).not.toContain('<script>')
    expect(hostile).toContain('&lt;script&gt;')
  })
})

describe('poller edge cases', () => {
  it('supports rapid start/stop cycling, passes exact intervalMs, and handles timer id 0', () => {
    const active = new Map<number, () => void>()
    const clearedIds: number[] = []
    const seenIntervals: number[] = []
    let nextId = 0 // intentionally start at 0 (falsy timer id)
    let ticks = 0

    const poller = createPoller({
      tick: () => { ticks++ },
      intervalMs: 250,
      setInterval: (fn, ms) => {
        seenIntervals.push(ms)
        const id = nextId++
        active.set(id, fn)
        return id
      },
      clearInterval: (id) => {
        clearedIds.push(id)
        active.delete(id)
      },
    })

    // stop() before start() is a no-op
    poller.stop()
    expect(clearedIds).toEqual([])
    expect(poller.running()).toBe(false)

    // Cycle 1 with timer id 0
    poller.start()
    expect(poller.running()).toBe(true)
    poller.start() // idempotent even when id === 0
    expect(seenIntervals).toEqual([250])

    active.get(0)?.()
    expect(ticks).toBe(1)

    poller.stop()
    poller.stop() // double stop is a no-op
    expect(poller.running()).toBe(false)
    expect(clearedIds).toEqual([0])

    // Rapid cycles 2 & 3
    poller.start()
    poller.stop()
    poller.start()
    expect(poller.running()).toBe(true)
    expect(seenIntervals).toEqual([250, 250, 250])
    expect(clearedIds).toEqual([0, 1])

    active.get(2)?.()
    expect(ticks).toBe(2)
    poller.stop()
    expect(clearedIds).toEqual([0, 1, 2])
  })

  it('handles overlapping slow async ticks without dropping or crashing', async () => {
    let tickFn: (() => void) | null = null
    const resolvers: Array<() => void> = []
    let started = 0
    let finished = 0

    const poller = createPoller({
      tick: async () => {
        started++
        await new Promise<void>(resolve => resolvers.push(resolve))
        finished++
      },
      intervalMs: 50,
      setInterval: (fn) => { tickFn = fn; return 1 },
      clearInterval: () => { tickFn = null },
    })

    poller.start()
    tickFn?.()
    tickFn?.()
    tickFn?.()
    expect(started).toBe(3)
    expect(finished).toBe(0)

    while (resolvers.length > 0) resolvers.shift()!()
    await Promise.resolve()
    expect(finished).toBe(3)
    poller.stop()
  })

  it('works with real default global timers and cleans up cleanly on stop', async () => {
    let ticks = 0
    const poller = createPoller({ tick: () => { ticks++ }, intervalMs: 10 })
    try {
      poller.start()
      expect(poller.running()).toBe(true)
      await new Promise(resolve => setTimeout(resolve, 45))
      poller.stop()
      expect(poller.running()).toBe(false)
      const countAtStop = ticks
      expect(countAtStop).toBeGreaterThanOrEqual(1)
      await new Promise(resolve => setTimeout(resolve, 30))
      expect(ticks).toBe(countAtStop)
    }
    finally {
      poller.stop()
    }
  })
})

describe('relay (createPortRelay) edge cases', () => {
  it('supports multi-tab routing and full disconnect/reconnect lifecycles for both page and panel', () => {
    const relay = createPortRelay()
    const page1 = makePort(STX_DEVTOOLS_CHANNEL, 1)
    const panel1 = makePort(`${STX_DEVTOOLS_CHANNEL}:panel:1`)
    const page2 = makePort(STX_DEVTOOLS_CHANNEL, 2)
    const panel2 = makePort(`${STX_DEVTOOLS_CHANNEL}:panel:2`)
    const page0 = makePort(STX_DEVTOOLS_CHANNEL, 0)
    const panel0 = makePort(`${STX_DEVTOOLS_CHANNEL}:panel:0`)

    for (const p of [page1, panel1, page2, panel2, page0, panel0]) relay.register(p)

    // Tab 0 (falsy tabId) works properly
    panel0.emit({ id: 10 })
    expect(page0.received).toEqual([{ id: 10 }])
    page0.emit({ id: 10, ok: true })
    expect(panel0.received).toEqual([{ id: 10, ok: true }])

    // Disconnect page 1 -> panel 1 messages dropped, tab 2 unaffected
    page1.disconnect()
    panel1.emit({ id: 11 })
    expect(page1.received).toEqual([])
    panel2.emit({ id: 20 })
    expect(page2.received).toEqual([{ id: 20 }])

    // Reconnect page 1 -> panel 1 messages resume to the new page
    const page1Reconnected = makePort(STX_DEVTOOLS_CHANNEL, 1)
    relay.register(page1Reconnected)
    panel1.emit({ id: 12 })
    expect(page1Reconnected.received).toEqual([{ id: 12 }])
    page1Reconnected.emit({ id: 12, ok: true })
    expect(panel1.received).toEqual([{ id: 12, ok: true }])

    // Disconnect panel 1 -> page 1 responses dropped without throwing
    panel1.disconnect()
    expect(() => page1Reconnected.emit({ id: 13, ok: true })).not.toThrow()
    expect(panel1.received).toHaveLength(1)

    // Reconnect panel 1 -> responses resume to the new panel
    const panel1Reconnected = makePort(`${STX_DEVTOOLS_CHANNEL}:panel:1`)
    relay.register(panel1Reconnected)
    page1Reconnected.emit({ id: 14, ok: true })
    expect(panel1Reconnected.received).toEqual([{ id: 14, ok: true }])
  })

  it('ignores malformed panel names and content-script ports missing numeric tabId', () => {
    const relay = createPortRelay()

    relay.register(makePort(`${STX_DEVTOOLS_CHANNEL}:panel:`))
    relay.register(makePort(`${STX_DEVTOOLS_CHANNEL}:panel:abc`))
    relay.register(makePort(`${STX_DEVTOOLS_CHANNEL}:panel:-5`))
    relay.register(makePort(`${STX_DEVTOOLS_CHANNEL}:panel:1:extra`))
    relay.register(makePort(STX_DEVTOOLS_CHANNEL)) // tabId undefined
    // eslint-disable-next-line ts/no-explicit-any
    relay.register(makePort(STX_DEVTOOLS_CHANNEL, '7' as any))

    expect(relay.panels.size).toBe(0)
    expect(relay.pages.size).toBe(0)
  })

  it('does not evict a newer replacement port when an older port disconnects on the same tabId', () => {
    const relay = createPortRelay()
    const oldPanel = makePort(`${STX_DEVTOOLS_CHANNEL}:panel:4`)
    const newPanel = makePort(`${STX_DEVTOOLS_CHANNEL}:panel:4`)
    const oldPage = makePort(STX_DEVTOOLS_CHANNEL, 4)
    const newPage = makePort(STX_DEVTOOLS_CHANNEL, 4)

    relay.register(oldPanel)
    relay.register(newPanel)
    relay.register(oldPage)
    relay.register(newPage)
    expect(relay.panels.get(4)).toBe(newPanel)
    expect(relay.pages.get(4)).toBe(newPage)

    oldPanel.disconnect()
    oldPage.disconnect()
    expect(relay.panels.get(4)).toBe(newPanel)
    expect(relay.pages.get(4)).toBe(newPage)

    newPanel.disconnect()
    newPage.disconnect()
    expect(relay.panels.has(4)).toBe(false)
    expect(relay.pages.has(4)).toBe(false)
  })
})

describe('panel-controller edge cases', () => {
  it('renders every dedicated view and escapes JSON fallback views', async () => {
    let html = ''
    const fixtures: Partial<Record<DevtoolsRequestType, unknown>> = {
      tree: [{ scopeId: 'Root', tag: 'main', children: [] }],
      graph: [{ scopeId: 'Root', nodes: [{ name: 'x', type: 'signal', value: 1, setCount: 0, subscribers: 1 }] }],
      queries: [{ source: 'useFetch', url: '/x', method: 'GET', status: 200, ok: true, ms: 4 }],
      ifTrace: [{ scopeId: 'Root', branches: [':if'], picked: 0, pickedAttr: ':if' }],
      stats: { signalSets: 2, effectRuns: 5, tracking: true },
      stores: { auth: true },
      mutations: [{ name: 'x', scope: 'Root', prev: 1, next: 2 }],
      version: { v: 2, note: XSS },
    }

    const controller = createPanelController({
      request: async view => ({ id: 1, ok: true, result: fixtures[view] }),
      setHtml: (h) => { html = h },
    })

    for (const view of ['tree', 'graph', 'queries', 'ifTrace', 'stats', 'stores', 'mutations'] as const) {
      await controller.show(view)
      expect(controller.current()).toBe(view)
      expect(html.length).toBeGreaterThan(0)
    }

    // Fallback JSON view escapes XSS inside serialized JSON
    await controller.show('version')
    expect(html).toContain('<pre>')
    expect(html).not.toContain('<script>')
    expect(html).toContain('&lt;script&gt;')
  })

  it('setGraphFilter does not overwrite non-graph views and persists across view switches and refresh', async () => {
    let html = ''
    let graphFetches = 0
    const graphData = [
      {
        scopeId: 'Cart',
        nodes: [
          { name: 'items', type: 'signal', value: 1, setCount: 0, subscribers: 0 },
          { name: 'total', type: 'derived', value: 2, setCount: 0, subscribers: 0 },
        ],
      },
    ]

    const controller = createPanelController({
      request: async (view) => {
        if (view === 'graph') {
          graphFetches++
          return { id: graphFetches, ok: true, result: graphData }
        }
        return { id: 99, ok: true, result: [{ scopeId: 'TreeRoot', tag: 'div', children: [] }] }
      },
      setHtml: (h) => { html = h },
    })

    // Calling setGraphFilter before graph is ever fetched is a no-op on HTML
    controller.setGraphFilter('tot')
    expect(html).toBe('')

    // Switching to graph applies the previously stored filter
    await controller.show('graph')
    expect(graphFetches).toBe(1)
    expect(html).toContain('total')
    expect(html).not.toContain('items')

    // Switching to tree then changing filter must NOT overwrite tree HTML
    await controller.show('tree')
    expect(html).toContain('TreeRoot')
    controller.setGraphFilter('items')
    expect(html).toContain('TreeRoot')

    // Returning to graph and refreshing re-applies the updated filter
    await controller.show('graph')
    expect(html).toContain('items')
    expect(html).not.toContain('total')

    await controller.refresh()
    expect(graphFetches).toBe(3)
    expect(html).toContain('items')
    expect(html).not.toContain('total')

    // Clearing filter restores all nodes without re-fetching
    controller.setGraphFilter('')
    expect(graphFetches).toBe(3)
    expect(html).toContain('items')
    expect(html).toContain('total')
  })

  it('inspectScope and inspectStore handle ok:false, transport rejections, null results, and preserve current()', async () => {
    let html = ''
    let nextResponse: () => Promise<DevtoolsResponse> = async () => ({ id: 1, ok: true, result: [] })

    const controller = createPanelController({
      request: () => nextResponse(),
      setHtml: (h) => { html = h },
    })

    await controller.show('tree')
    expect(controller.current()).toBe('tree')

    // ok: false with XSS error
    nextResponse = async () => ({ id: 2, ok: false, error: XSS })
    await controller.inspectScope('BadScope')
    expect(html).toContain('error: ')
    expect(html).not.toContain('<script>')
    expect(controller.current()).toBe('tree')

    // Transport throws non-Error value with XSS
    nextResponse = async () => { throw XSS }
    await controller.inspectStore('BadStore')
    expect(html).toContain('error: ')
    expect(html).not.toContain('<script>')
    expect(controller.current()).toBe('tree')

    // Transport throws Error instance
    nextResponse = async () => { throw new Error('disconnected') }
    await controller.inspectScope('X')
    expect(html).toContain('error: disconnected')

    // ok: true with null result renders Scope not found
    nextResponse = async () => ({ id: 3, ok: true, result: null })
    await controller.inspectScope('Missing')
    expect(html).toContain('Scope not found.')
  })

  it('ignores stale out-of-order async responses when show() calls overlap', async () => {
    let html = ''
    let resolveSlow!: (res: DevtoolsResponse) => void
    let resolveFast!: (res: DevtoolsResponse) => void

    const controller = createPanelController({
      request: (view) => {
        if (view === 'tree') {
          return new Promise(resolve => { resolveSlow = resolve })
        }
        return new Promise(resolve => { resolveFast = resolve })
      },
      setHtml: (h) => { html = h },
    })

    const slowPromise = controller.show('tree')
    const fastPromise = controller.show('stats')

    expect(controller.current()).toBe('stats')

    resolveFast({ id: 2, ok: true, result: { signalSets: 9, effectRuns: 4, tracking: true } })
    await fastPromise
    expect(html).toContain('<dl class="stats">')

    resolveSlow({ id: 1, ok: true, result: [{ scopeId: 'StaleTree', tag: 'div', children: [] }] })
    await slowPromise
    expect(controller.current()).toBe('stats')
    expect(html).toContain('<dl class="stats">')
    expect(html).not.toContain('StaleTree')
  })

  it('handles non-Error rejection and undefined error text in show()', async () => {
    let html = ''
    const c1 = createPanelController({
      request: async () => { throw '<img src=x>' },
      setHtml: (h) => { html = h },
    })
    await c1.show('tree')
    expect(html).toBe('<p class="empty">error: &lt;img src=x&gt;</p>')

    const c2 = createPanelController({
      request: async () => ({ id: 1, ok: false }),
      setHtml: (h) => { html = h },
    })
    await c2.show('tree')
    expect(html).toBe('<p class="empty">error: undefined</p>')
  })
})

describe('inject (installDevtoolsBridge) edge cases', () => {
  it('defaults target to globalThis.window when omitted', () => {
    const g = globalThis as Record<string, unknown>
    const prevWindowDesc = Object.getOwnPropertyDescriptor(globalThis, 'window')
    const win = makeFakeWindow(makeDevtools({ version: 7 }))

    try {
      g.window = win
      const dispose = installDevtoolsBridge()
      expect(win.listenerCount()).toBe(1)

      win.emit({ channel: STX_DEVTOOLS_CHANNEL, direction: 'request', request: { id: 1, type: 'version' } })
      expect(win.posted).toHaveLength(1)
      expect(win.posted[0]).toEqual({
        message: {
          channel: STX_DEVTOOLS_CHANNEL,
          direction: 'response',
          response: { id: 1, ok: true, result: 7 },
        },
        targetOrigin: '*',
      })

      dispose()
      expect(win.listenerCount()).toBe(0)
    }
    finally {
      if (prevWindowDesc === undefined)
        delete g.window
      else
        Object.defineProperty(globalThis, 'window', prevWindowDesc)
    }
  })

  it('handles lazy __stxDevtools attachment and subsequent removal dynamically', () => {
    const win = makeFakeWindow(undefined)
    const dispose = installDevtoolsBridge(win)

    // Before runtime attaches -> error response
    win.emit({ channel: STX_DEVTOOLS_CHANNEL, direction: 'request', request: { id: 1, type: 'version' } })
    expect((win.posted[0].message as { response: DevtoolsResponse }).response.ok).toBe(false)

    // After runtime attaches -> succeeds
    win.__stxDevtools = makeDevtools({ version: 2 })
    win.emit({ channel: STX_DEVTOOLS_CHANNEL, direction: 'request', request: { id: 2, type: 'version' } })
    expect((win.posted[1].message as { response: DevtoolsResponse }).response).toEqual({ id: 2, ok: true, result: 2 })

    // After runtime is removed -> error response again
    win.__stxDevtools = null
    win.emit({ channel: STX_DEVTOOLS_CHANNEL, direction: 'request', request: { id: 3, type: 'version' } })
    expect((win.posted[2].message as { response: DevtoolsResponse }).response.ok).toBe(false)

    dispose()
  })

  it('ignores all malformed and non-matching postMessage payloads', () => {
    const win = makeFakeWindow(makeDevtools())
    const dispose = installDevtoolsBridge(win)

    const ignoredPayloads: unknown[] = [
      undefined,
      null,
      0,
      false,
      '',
      'stx-devtools',
      {},
      { channel: STX_DEVTOOLS_CHANNEL },
      { channel: STX_DEVTOOLS_CHANNEL, direction: 'request' },
      { channel: STX_DEVTOOLS_CHANNEL, direction: 'response', request: { id: 1, type: 'version' } },
      { channel: STX_DEVTOOLS_CHANNEL, direction: 'other', request: { id: 1, type: 'version' } },
      { channel: 'wrong-channel', direction: 'request', request: { id: 1, type: 'version' } },
    ]

    for (const payload of ignoredPayloads) {
      win.emit(payload)
    }

    expect(win.posted).toHaveLength(0)
    dispose()
  })

  it('allows calling disposer twice safely and isolates multiple bridges on the same window', () => {
    const win = makeFakeWindow(makeDevtools({ version: 2 }))
    const dispose1 = installDevtoolsBridge(win)
    const dispose2 = installDevtoolsBridge(win)
    expect(win.listenerCount()).toBe(2)

    dispose1()
    dispose1() // second call is safe no-op
    expect(win.listenerCount()).toBe(1)

    // Bridge 2 still responds
    win.emit({ channel: STX_DEVTOOLS_CHANNEL, direction: 'request', request: { id: 1, type: 'version' } })
    expect(win.posted).toHaveLength(1)

    dispose2()
    expect(win.listenerCount()).toBe(0)
  })
})
