/**
 * A browser for SPA navigation tests that drives the whole pipeline instead of
 * a hand-built fragment.
 *
 * The app's pages are rendered by processDirectives with the real router
 * script injected, the way the dev server's buildPage does it, and each page
 * is rendered once, as in production. A page loads into very-happy-dom with
 * the real signals runtime and router, and navigation goes through the real
 * router against a fake server that answers the way the stx servers do.
 *
 * very-happy-dom executes no scripts at all, so the harness runs them the
 * way a browser does with `runClientScripts` from stx/testing (what an app's
 * own tests use through `mount(..., { runScripts: true })`): the parsed
 * document's scripts in order while readyState is loading, then
 * DOMContentLoaded and load; a script made with createElement when it is
 * inserted, which is how the router and the runtime execute what they inject;
 * and nothing that arrives through innerHTML, which the router relies on.
 *
 * Two more gaps are filled: the attribute shim (very-happy-dom keeps
 * attributes in a Map, the runtime reads a NamedNodeMap) is applied to
 * everything that brings elements in, and ids are looked up as [id="..."]
 * because very-happy-dom's #id index misses an element that :if detached and
 * inserted again.
 */
import path from 'node:path'
import { rm } from 'node:fs/promises'
import { Window } from 'very-happy-dom'
import { extractContainerContent, extractLayoutMetadata } from '../../src/app-shell'
import { defaultConfig } from '../../src/config'
import { processDirectives } from '../../src/process'
import { injectRouterScript, pageShipsSignalsRuntime } from '../../src/runtime-injection'
import { createTempDir } from '../../src/temp-dir'
import { runClientScripts, shimAttributes } from '../../src/testing'

export const BASE = 'http://localhost'

// ---------------------------------------------------------------------------
// The app
// ---------------------------------------------------------------------------

export interface SpaApp {
  /** Every route's whole rendered document. */
  documents: Map<string, string>
  dispose: () => Promise<void>
}

/** A layout with the chrome around the router's container. */
export function layout(chrome: string, containerAttrs = ''): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <title>Harness</title>
</head>
<body>
  ${chrome}
  <main${containerAttrs}>
    @yield('content')
  </main>
</body>
</html>
`
}

/** A page that extends `layouts/<layoutName>` with `body` as its content. */
export function page(layoutName: string, body: string): string {
  return `@extends('layouts/${layoutName}')
@section('content')
${body}
@endsection
`
}

/**
 * Write `files` into a temp app and render every route, the way the dev
 * server's buildPage does it: processDirectives, then the router script.
 */
export async function renderApp(
  files: Record<string, string>,
  routes: Record<string, string>,
  /** Merged over the harness config, e.g. `{ buildMode: 'compile' }` for a minified build. */
  overrides: Record<string, unknown> = {},
): Promise<SpaApp> {
  const dir = createTempDir('stx-spa-harness-')
  for (const [rel, source] of Object.entries(files))
    await Bun.write(path.join(dir, rel), source)

  const config = {
    ...defaultConfig,
    autoShell: true,
    cache: false,
    componentsDir: path.join(dir, 'components'),
    layoutsDir: path.join(dir, 'layouts'),
    partialsDir: path.join(dir, 'partials'),
    ...overrides,
  } as any

  const documents = new Map<string, string>()
  for (const [route, rel] of Object.entries(routes)) {
    const file = path.join(dir, rel)
    const context = {
      __filename: file,
      __dirname: path.dirname(file),
      params: {},
      __stx_runtime_head: {},
    }
    const html = await processDirectives(await Bun.file(file).text(), context, file, config, new Set<string>())
    documents.set(route, await injectRouterScript(html, { router: config.router } as any))
  }

  return {
    documents,
    dispose: () => rm(dir, { recursive: true, force: true }),
  }
}

// ---------------------------------------------------------------------------
// The server
// ---------------------------------------------------------------------------

/**
 * How the fake server answers a router request.
 *
 *   - fragment: extractContainerContent of the whole rendered page, which is
 *     what production-builder.ts writes as the route's fragment, with the
 *     headers the servers send alongside one
 *   - document: the whole document, which is what a non-shell serveApp sends
 *     an SPA request, so the router takes its full-document path
 *
 * A request without X-STX-Router always gets the whole document.
 */
export type ServeMode = 'fragment' | 'document'

function serverFetch(app: SpaApp, requests: string[], mode: ServeMode) {
  return async (input: unknown, init: { headers?: Record<string, string> } = {}): Promise<Response> => {
    const url = new URL(String(input), BASE)
    const full = app.documents.get(url.pathname)
    const wantsFragment = new Headers(init.headers).get('X-STX-Router') === 'true'
    requests.push(`${wantsFragment ? 'fragment' : 'document'} ${url.pathname}`)
    if (!full)
      return new Response('Not Found', { status: 404 })
    if (!wantsFragment || mode === 'document')
      return new Response(full, { headers: { 'Content-Type': 'text/html' } })

    const meta = extractLayoutMetadata(full)
    const title = (/<title[^>]*>([\s\S]*?)<\/title>/i.exec(full)?.[1] ?? '').trim()
    return new Response(extractContainerContent(full, 'main'), {
      headers: {
        'Content-Type': 'text/html',
        'X-STX-Fragment': 'true',
        'X-STX-Layout': meta.layout,
        'X-STX-Layout-Group': meta.group,
        'X-STX-Runtime': pageShipsSignalsRuntime(full) ? 'true' : 'false',
        ...(title && { 'X-STX-Title': encodeURIComponent(title) }),
      },
    })
  }
}

// ---------------------------------------------------------------------------
// The browser
// ---------------------------------------------------------------------------

const GLOBAL_KEYS = [
  'window',
  'document',
  'location',
  'history',
  'navigator',
  'Node',
  'NodeFilter',
  'Event',
  'CustomEvent',
  'DOMParser',
  'MutationObserver',
  'requestAnimationFrame',
  'fetch',
] as const

export interface Browser {
  window: any
  document: any
  /** Every script that threw, the way a browser reports them: without stopping anything. */
  errors: string[]
  /** Every request the router made, in order, by what it asked for. */
  requests: string[]
  /** Navigate through the router and wait for the destination to hydrate. */
  navigate: (to: string) => Promise<void>
  teardown: () => void
}

export interface BootOptions {
  serve?: ServeMode
  /** Set on window before any script runs, e.g. counters a component bumps. */
  globals?: Record<string, unknown>
  /**
   * Give the document a history entry of its own before it loads, as a
   * browser does. very-happy-dom starts with none, so replaceState on the
   * first entry is dropped and Back from the first pushed entry goes nowhere;
   * anything that walks the history back to where the app opened needs this.
   */
  history?: boolean
}

export const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms))

/** Long enough for the debounced stx:load (5ms) and a deferred :if subtree. */
export function settle(): Promise<void> {
  return sleep(30)
}

let active: Browser | null = null

/** Undo the current browser's patches; call it from afterEach. */
export function closeBrowser(): void {
  active?.teardown()
  active = null
}

/**
 * Load `pathname` as a browser would, then hand back a way to drive it.
 *
 * `pathname` may carry a query string. The document is looked up by PATH -
 * routes are paths, and a server renders the same page for every filter - while
 * the window gets the full URL, so `location.search` is what the browser would
 * have. Without this, nothing that reads the query could be tested at all:
 * active-link matching for filter chips is exactly that (stacksjs/stx#2017).
 */
export async function boot(app: SpaApp, pathname: string, options: BootOptions = {}): Promise<Browser> {
  closeBrowser()
  const queryAt = pathname.indexOf('?')
  const routePath = queryAt === -1 ? pathname : pathname.slice(0, queryAt)
  const html = app.documents.get(routePath)
  if (!html)
    throw new Error(`no rendered document for ${routePath}`)

  const window: any = new Window({ url: `${BASE}${pathname}` })
  const document = window.document
  const requests: string[] = []

  const saved = new Map<string, PropertyDescriptor | undefined>()
  for (const key of GLOBAL_KEYS)
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key))
  const setGlobal = (key: string, value: unknown) => {
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true, enumerable: true })
  }
  setGlobal('window', window)
  setGlobal('document', document)
  setGlobal('location', window.location)
  setGlobal('history', window.history)
  setGlobal('navigator', window.navigator)
  setGlobal('Node', window.Node)
  setGlobal('NodeFilter', window.NodeFilter)
  setGlobal('Event', window.Event)
  setGlobal('CustomEvent', window.CustomEvent)
  // The full-document swap reads attributes off parsed elements
  // (newBody.attributes), so parsed documents get the same attribute shim.
  const BaseParser = window.DOMParser
  class ShimmedParser extends BaseParser {
    parseFromString(markup: string, type: string) {
      const parsed = super.parseFromString(markup, type)
      shimAttributes(parsed.documentElement)
      return parsed
    }
  }
  window.DOMParser = ShimmedParser
  setGlobal('DOMParser', ShimmedParser)
  setGlobal('MutationObserver', window.MutationObserver)
  setGlobal('requestAnimationFrame', (cb: () => void) => setTimeout(cb, 0))
  const fetchImpl = serverFetch(app, requests, options.serve ?? 'fragment')
  setGlobal('fetch', fetchImpl)
  window.fetch = fetchImpl

  for (const [key, value] of Object.entries(options.globals ?? {}))
    window[key] = value
  if (options.history)
    window.history.pushState(null, '', `${BASE}${pathname}`)

  const scripts = runClientScripts({ window, document })

  const browser: Browser = {
    window,
    document,
    errors: scripts.errors,
    requests,
    async navigate(to: string) {
      const ok = await window.stxRouter.navigate(to)
      if (ok !== true)
        throw new Error(`router did not swap to ${to} (returned ${String(ok)}); requests: ${requests.join(', ')}`)
      // stx:load is debounced 5ms inside the runtime, and :if defers its
      // subtree a macrotask.
      await sleep(60)
    },
    teardown() {
      scripts.dispose()
      for (const [key, descriptor] of saved) {
        if (descriptor)
          Object.defineProperty(globalThis, key, descriptor)
        else
          delete (globalThis as any)[key]
      }
    },
  }
  active = browser

  // Parse, then run the parsed scripts in order while the document is loading.
  document.write(html)
  shimAttributes(document.documentElement)
  document.readyState = 'loading'
  // A <template>'s content is inert at load, as a browser parses it into a
  // document of its own; runAll skips it. Otherwise a component's setup inside
  // a <template :if> ran once at load and again on insertion, and every hook
  // it registers was queued twice.
  scripts.runAll(document)
  document.readyState = 'interactive'
  document.dispatchEvent(new window.Event('DOMContentLoaded', { bubbles: true }))
  document.readyState = 'complete'
  window.dispatchEvent(new window.Event('load'))
  await sleep(60)

  return browser
}

// ---------------------------------------------------------------------------
// Reading the page
// ---------------------------------------------------------------------------

export function dispatch(browser: Browser, name: string): void {
  browser.window.dispatchEvent(new browser.window.Event(name))
}

/**
 * Ids are matched as attributes: very-happy-dom's document-level #id lookup
 * misses an element that was detached and inserted again, which is exactly
 * what :if does, while [id="..."] walks the tree like a browser would.
 */
export function find(browser: Browser, selector: string): any {
  return browser.document.querySelector(selector.replace(/#([\w-]+)/g, '[id="$1"]'))
}

export function text(browser: Browser, selector: string): string {
  return (find(browser, selector)?.textContent ?? '<missing>').trim()
}

/** :if detaches a hidden element and leaves a comment in its place. */
export function shown(browser: Browser, selector: string): boolean {
  const el = find(browser, selector)
  return !!el && el.isConnected
}

export interface Counters { setups: number, mounts: number, destroys: number }

export function counts(counters: Counters): string {
  return `setups ${counters.setups}, mounts ${counters.mounts}, destroys ${counters.destroys}`
}
