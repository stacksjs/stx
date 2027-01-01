import { WebView } from 'bun'
import { expect, it } from 'bun:test'
import { join } from 'node:path'
import { defaultConfig } from '../../stx/src/config'
import { processDirectives } from '../../stx/src/process'

const browserOptions = () => ({
  headless: true,
  backend: process.platform !== 'darwin' || process.env.STX_IMAGE_BROWSER === 'chrome'
    ? { type: 'chrome' as const, url: false as const }
    : undefined,
})

it('bounds the web viewport, reveals the final row, and fills successive short pages', async () => {
  const root = join(import.meta.dir, '..')
  const html = await processDirectives(`@import('List', '${root}/src/ui/list/List.stx')
<!doctype html><html><head><style>
.flex-1 { flex:1 1 0%; } .min-h-0 { min-height:0; } .overflow-y-auto { overflow-y:auto; }
</style></head><body>
<script client>
const rows = state([1])
const loading = state(true)
const more = state(true)
const padding = state({ paddingBottom: 120 })
let requests = 0
async function next() {
  if (loading() || !more()) return
  loading.set(true)
  requests++
  await new Promise(resolve => setTimeout(resolve, 10))
  rows.set([...rows(), rows().length + 1])
  if (requests === 3) more.set(false)
  loading.set(false)
}
window.probe = { rows, loading, more, padding, requests: () => requests }
</script>
<section style="display:flex;flex-direction:column;height:260px">
<List :contentContainerStyle="padding" :loading="loading" :hasMore="more" @end-reached="next()">
  <div :for="row in rows" :key="row" style="height:40px;flex-shrink:0" :data-row="row">Row</div>
</List></section></body></html>`, {}, join(root, 'list-browser.stx'), { ...defaultConfig, root, cache: false, debug: false }, new Set())
  const server = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => new Response(html, { headers: { 'Content-Type': 'text/html' } }) })
  const view = new WebView(browserOptions())
  async function until(expression: string) {
    for (let i = 0; i < 100; i++) {
      if (await view.evaluate(expression)) return
      await Bun.sleep(25)
    }
    expect(await view.evaluate(expression)).toBe(true)
  }
  try {
    await view.navigate(server.url.href)
    await until('!!window.probe && !!document.querySelector("[data-stx-list]")')
    await view.evaluate('window.probe.loading.set(false)')
    await until('window.probe.requests() === 3 && !window.probe.loading()')
    expect(await view.evaluate('document.querySelectorAll("[data-row]").length')).toBe(4)
    await view.evaluate('window.probe.rows.set(Array.from({length:80}, (_, i) => i + 1))')
    await until('document.querySelectorAll("[data-row]").length === 80')
    const metrics = await view.evaluate(`(() => {
      const list = document.querySelector('[data-stx-list]');
      list.scrollTop = list.scrollHeight;
      return { height:list.clientHeight, scroll:list.scrollHeight, padding:getComputedStyle(list).paddingBottom, lastBottom:list.querySelector('[data-row="80"]').getBoundingClientRect().bottom, viewportBottom:list.getBoundingClientRect().bottom };
    })()`)
    expect(metrics.height).toBe(260)
    expect(metrics.scroll).toBeGreaterThan(3000)
    expect(metrics.padding).toBe('120px')
    expect(metrics.lastBottom).toBeLessThanOrEqual(metrics.viewportBottom - 119)
    await view.evaluate('window.probe.padding.set({paddingBottom:72})')
    await until('getComputedStyle(document.querySelector("[data-stx-list]")).paddingBottom === "72px"')
    expect(await view.evaluate('window.probe.requests()')).toBe(3)
  }
  finally { view.close(); server.stop(true) }
}, 30_000)


it('caps an unbounded page collection before its end sentinel loads all history', async () => {
  const root = join(import.meta.dir, '..')
  const html = await processDirectives(`@import('List', '${root}/src/ui/list/List.stx')
<!doctype html><html><head><style>.overflow-y-auto { overflow-y:auto; }</style></head><body>
<List :hasMore="false">
  @for(let row = 0; row < 80; row++)
    <div style="height:40px">Row {{ row }}</div>
  @endfor
</List></body></html>`, {}, join(root, 'list-page-browser.stx'), { ...defaultConfig, root, cache: false, debug: false }, new Set())
  const server = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => new Response(html, { headers: { 'Content-Type': 'text/html' } }) })
  const view = new WebView(browserOptions())
  try {
    await view.navigate(server.url.href)
    let bounded = false
    for (let i = 0; i < 100; i++) {
      bounded = await view.evaluate(`(() => { const list = document.querySelector('[data-stx-list]'); return !!list && list.scrollHeight > list.clientHeight && list.clientHeight <= innerHeight; })()`)
      if (bounded) break
      await Bun.sleep(25)
    }
    expect(bounded).toBe(true)
  }
  finally { view.close(); server.stop(true) }
}, 30_000)

it('scrolls horizontal cards at their authored widths without widening the page', async () => {
  const root = join(import.meta.dir, '..')
  const html = await processDirectives(`@import('List', '${root}/src/ui/list/List.stx')
<!doctype html><html><head><meta name="viewport" content="width=device-width"><style>body{margin:0;width:360px}.cards{height:160px;gap:12px}.card{width:180px;flex-shrink:0}</style></head><body>
<List horizontal className="cards" :hasMore="false"><button :for="n in [1,2,3,4]" :key="n" class="card" :data-row="n">Card {{ n }}</button></List></body></html>`, {}, join(root, 'horizontal-list.stx'), { ...defaultConfig, root, cache: false, debug: false }, new Set())
  const server = Bun.serve({ port: 0, fetch: () => new Response(html, { headers: { 'content-type': 'text/html' } }) })
  const view = new WebView(browserOptions())
  try {
    await view.navigate(server.url.href)
    for (let i = 0; i < 100; i++) { if (await view.evaluate('document.querySelectorAll("[data-row]").length === 4')) break; await Bun.sleep(20) }
    const metrics = await view.evaluate(`(() => {const list=document.querySelector('[data-stx-list]');list.scrollLeft=10000;const last=list.querySelector('[data-row="4"]');return {width:list.clientWidth,height:list.getBoundingClientRect().height,scroll:list.scrollWidth,left:list.scrollLeft,card:last.getBoundingClientRect().width,lastRight:last.getBoundingClientRect().right,right:list.getBoundingClientRect().right,body:document.body.scrollWidth}})()`)
    expect(metrics.width).toBe(360)
    // clientHeight excludes classic scrollbars on Linux; the authored
    // viewport is its outer border box on every platform.
    expect(metrics.height).toBe(160)
    expect(metrics.card).toBe(180)
    expect(metrics.scroll).toBeGreaterThan(700)
    expect(metrics.left).toBeGreaterThan(300)
    expect(metrics.lastRight).toBeLessThanOrEqual(metrics.right)
    expect(metrics.body).toBe(360)
  }
  finally { view.close(); server.stop(true) }
}, 30_000)

it('honors authored max-height and content padding without eagerly requesting every page', async () => {
  const root = join(import.meta.dir, '..')
  const html = await processDirectives(`@import('List', '${root}/src/ui/list/List.stx')
<!doctype html><html><head><style>
body { margin:0; } .overflow-y-auto { overflow-y:auto; } .bounded { max-height:180px; }
</style></head><body>
<script client>
const rows = state(Array.from({ length:80 }, (_, index) => index + 1))
const loading = state(false)
const more = state(true)
let requests = 0
async function next() {
  if (loading() || !more()) return
  loading.set(true)
  requests++
  rows.set([...rows(), ...Array.from({ length:20 }, (_, index) => rows().length + index + 1)])
  if (requests === 2) more.set(false)
  loading.set(false)
}
window.probe = { requests: () => requests, rows, loading }
</script>
<List className="bounded" :contentContainerStyle="{ paddingTop:7, paddingBottom:23 }" :loading="loading" :hasMore="more" @end-reached="next()">
  <div :for="row in rows" :key="row" style="height:40px" :data-row="row">Row</div>
</List></body></html>`, {}, join(root, 'list-authored-bound.stx'), { ...defaultConfig, root, cache:false, debug:false }, new Set())
  const server = Bun.serve({ port:0, hostname:'127.0.0.1', fetch: () => new Response(html, { headers:{ 'Content-Type':'text/html' } }) })
  const view = new WebView(browserOptions())
  async function until(expression: string) {
    for (let attempt = 0; attempt < 100; attempt++) {
      if (await view.evaluate(expression)) return
      await Bun.sleep(25)
    }
    expect(await view.evaluate(expression)).toBe(true)
  }
  try {
    await view.navigate(server.url.href)
    await until('!!window.probe && document.querySelectorAll("[data-row]").length === 80')
    const metrics = await view.evaluate(`(() => {
      const list = document.querySelector('[data-stx-list]');
      const style = getComputedStyle(list);
      return { height:list.clientHeight, maximum:style.maxHeight, top:style.paddingTop, bottom:style.paddingBottom, overflow:style.overflowY };
    })()`)
    expect(metrics).toEqual({ height:180, maximum:'180px', top:'7px', bottom:'23px', overflow:'auto' })
    await Bun.sleep(100)
    expect(await view.evaluate('window.probe.requests()')).toBe(0)
    await view.evaluate('(() => { const list = document.querySelector("[data-stx-list]"); list.scrollTop = list.scrollHeight })()')
    await until('window.probe.requests() === 1 && document.querySelectorAll("[data-row]").length === 100')
    await Bun.sleep(100)
    expect(await view.evaluate('window.probe.requests()')).toBe(1)
    await view.evaluate('(() => { const list = document.querySelector("[data-stx-list]"); list.scrollTop = list.scrollHeight })()')
    await until('window.probe.requests() === 2 && document.querySelectorAll("[data-row]").length === 120')
  }
  finally { view.close(); server.stop(true) }
}, 30_000)

it('switches the default viewport cap with horizontal orientation without imposing it on tall cards', async () => {
  const root = join(import.meta.dir, '..')
  const html = await processDirectives(`@import('List', '${root}/src/ui/list/List.stx')
<!doctype html><html><head><style>body{margin:0;width:320px}.overflow-y-auto{overflow-y:auto}</style></head><body>
<script client>
const horizontal = state(false)
window.probe = { horizontal }
</script>
<List :horizontal="horizontal" :hasMore="false" :contentContainerStyle="{ paddingBottom:0 }">
  <div style="height:2000px;width:180px;flex-shrink:0">Tall card</div>
</List></body></html>`, {}, join(root, 'list-reactive-orientation.stx'), { ...defaultConfig, root, cache:false, debug:false }, new Set())
  const server = Bun.serve({ port:0, hostname:'127.0.0.1', fetch: () => new Response(html, { headers:{ 'Content-Type':'text/html' } }) })
  const view = new WebView(browserOptions())
  async function until(expression: string) {
    for (let attempt = 0; attempt < 100; attempt++) {
      if (await view.evaluate(expression)) return
      await Bun.sleep(25)
    }
    expect(await view.evaluate(expression)).toBe(true)
  }
  try {
    await view.navigate(server.url.href)
    await until('!!window.probe && !!document.querySelector("[data-stx-list]")')
    expect(await view.evaluate('document.querySelector("[data-stx-list]").clientHeight <= innerHeight')).toBe(true)
    await view.evaluate('window.probe.horizontal.set(true)')
    await until('getComputedStyle(document.querySelector("[data-stx-list]")).maxHeight === "none"')
    expect(await view.evaluate('document.querySelector("[data-stx-list]").clientHeight')).toBe(2000)
    await view.evaluate('window.probe.horizontal.set(false)')
    await until('document.querySelector("[data-stx-list]").clientHeight <= innerHeight')
  }
  finally { view.close(); server.stop(true) }
}, 30_000)

it('keeps configured spacing between the header and variable-size rows in both directions', async () => {
  const root = join(import.meta.dir, '..')
  const html = await processDirectives(`@import('List', '${root}/src/ui/list/List.stx')
<!doctype html><html><head><style>body{margin:0;width:360px}.bounded{height:160px;width:100%;max-width:240px;max-height:160px;overflow:auto;}</style></head><body>
<script client>
const spacing = state({ padding:8, gap:12 })
const horizontal = state(false)
window.probe = { spacing, horizontal }
</script>
<List class="bounded" :horizontal="horizontal" :hasMore="false" :contentContainerStyle="spacing">
  <header listRole="header" data-header style="height:44px;width:100px">Coaching accounts</header>
  <article data-row="1" style="height:80px;width:120px">First subscription</article>
  <article data-row="2" style="height:120px;width:120px">Second subscription</article>
</List></body></html>`, {}, join(root, 'list-content-gap.stx'), { ...defaultConfig, root, cache:false, debug:false }, new Set())
  const server = Bun.serve({ port:0, hostname:'127.0.0.1', fetch: () => new Response(html, { headers:{ 'Content-Type':'text/html' } }) })
  const view = new WebView(browserOptions())
  async function metrics() {
    return view.evaluate(`(() => {
      const list = document.querySelector('[data-stx-list]');
      if (!window.probe || !list) return null;
      const header = list.querySelector('[data-header]').getBoundingClientRect();
      const first = list.querySelector('[data-row="1"]').getBoundingClientRect();
      const last = list.querySelector('[data-row="2"]').getBoundingClientRect();
      return { gap:getComputedStyle(list).gap, verticalGap:first.top-header.bottom, horizontalGap:first.left-header.right, firstHeight:first.height, lastHeight:last.height, firstWidth:first.width, width:list.getBoundingClientRect().width, scrollHeight:list.scrollHeight, height:list.clientHeight };
    })()`)
  }
  try {
    await view.navigate(server.url.href)
    let initial = await metrics()
    for (let attempt = 0; !initial && attempt < 100; attempt++) { await Bun.sleep(25); initial = await metrics() }
    expect(initial?.verticalGap).toBe(12)
    expect(initial?.height).toBe(160)
    expect(initial?.width).toBe(240)
    expect(initial?.firstHeight).toBe(80)
    expect(initial?.lastHeight).toBe(120)
    expect(initial?.scrollHeight).toBeGreaterThan(initial?.height ?? 0)
    await view.evaluate('window.probe.spacing.set({padding:8,gap:20})')
    for (let attempt = 0; (await metrics())?.gap !== '20px' && attempt < 100; attempt++) await Bun.sleep(25)
    expect((await metrics())?.verticalGap).toBe(20)
    await view.evaluate('window.probe.horizontal.set(true)')
    for (let attempt = 0; (await metrics())?.horizontalGap !== 20 && attempt < 100; attempt++) await Bun.sleep(25)
    const across = await metrics()
    expect(across?.horizontalGap).toBe(20)
    expect(across?.firstWidth).toBe(120)
    expect(across?.firstHeight).toBe(80)
    expect(across?.lastHeight).toBe(120)
  }
  finally { view.close(); server.stop(true) }
}, 30_000)

// Records the root each end-reached observer measures against, before the
// runtime mounts any List.
const recordObserverRoots = `<script>(() => {
  const Native = window.IntersectionObserver;
  window.observerRoots = [];
  window.IntersectionObserver = function (callback, options) {
    window.observerRoots.push(options && 'root' in options ? options.root : 'unset');
    return new Native(callback, options);
  };
  window.IntersectionObserver.prototype = Native.prototype;
})()</script>`

it('measures end-reached against the browser viewport only for a page-scroll list', async () => {
  const root = join(import.meta.dir, '..')
  const html = (await processDirectives(`@import('List', '${root}/src/ui/list/List.stx')
<!doctype html><html><head><style>body{margin:0}.flex-1{flex:1 1 0%}.min-h-0{min-height:0}.overflow-y-auto{overflow-y:auto}.bounded{height:200px}</style></head><body>
<List pageScroll :hasMore="false" testID="page"><div :for="n in [1,2]" :key="n">Row</div></List>
<List className="bounded" :hasMore="false" testID="own"><div :for="n in [1,2]" :key="n">Row</div></List>
<List horizontal pageScroll :hasMore="false" testID="across"><div :for="n in [1,2]" :key="n" style="width:200px">Card</div></List>
</body></html>`, {}, join(root, 'list-observer-root.stx'), { ...defaultConfig, root, cache: false, debug: false }, new Set())).replace('<head>', `<head>${recordObserverRoots}`)
  const server = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => new Response(html, { headers: { 'Content-Type': 'text/html' } }) })
  const view = new WebView(browserOptions())
  try {
    await view.navigate(server.url.href)
    let roots: Array<string | null> | undefined
    for (let attempt = 0; attempt < 100; attempt++) {
      roots = await view.evaluate(`window.observerRoots && window.observerRoots.length === 3 ? window.observerRoots.map(root => root === null ? null : root === 'unset' ? 'unset' : root.getAttribute('data-stx-list-scroll') + ':' + root.getAttribute('data-stx-list-direction')) : undefined`)
      if (roots) break
      await Bun.sleep(25)
    }
    expect(roots?.sort()).toEqual([null, 'list:horizontal', 'list:vertical'].sort())
  }
  finally { view.close(); server.stop(true) }
}, 30_000)

it('lets a page-scroll list grow with the document and asks for the next page once, near the bottom', async () => {
  const root = join(import.meta.dir, '..')
  const html = await processDirectives(`@import('List', '${root}/src/ui/list/List.stx')
<!doctype html><html><head><style>
body { margin:0; } .flex-1 { flex:1 1 0%; } .min-h-0 { min-height:0; } .overflow-y-auto { overflow-y:auto; }
</style></head><body>
<script client>
const rows = state(Array.from({ length:60 }, (_, index) => index + 1))
const loading = state(false)
const more = state(true)
let requests = 0
async function next() {
  if (loading() || !more()) return
  loading.set(true)
  requests++
  await new Promise(resolve => setTimeout(resolve, 10))
  rows.set([...rows(), ...Array.from({ length:20 }, (_, index) => rows().length + index + 1)])
  loading.set(false)
}
window.probe = { requests: () => requests, rows, loading }
</script>
<List pageScroll className="flex-1" :contentContainerStyle="{ paddingBottom:40 }" :loading="loading" :hasMore="more" @end-reached="next()">
  <header listRole="header" key="header" data-header style="height:60px">Library</header>
  <div :for="row in rows" :key="row" style="height:40px" :data-row="row">Row</div>
  <footer listRole="footer" key="footer" data-footer style="height:30px">End</footer>
</List></body></html>`, {}, join(root, 'list-page-scroll-browser.stx'), { ...defaultConfig, root, cache: false, debug: false }, new Set())
  const server = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => new Response(html, { headers: { 'Content-Type': 'text/html' } }) })
  const view = new WebView(browserOptions())
  async function until(expression: string) {
    for (let attempt = 0; attempt < 100; attempt++) {
      if (await view.evaluate(expression)) return
      await Bun.sleep(25)
    }
    expect(await view.evaluate(expression)).toBe(true)
  }
  try {
    await view.navigate(server.url.href)
    await until('!!window.probe && document.querySelectorAll("[data-row]").length === 60')
    const metrics = await view.evaluate(`(() => {
      const list = document.querySelector('[data-stx-list]');
      const style = getComputedStyle(list);
      const children = [...list.children];
      return {
        maximum: style.maxHeight, overflow: style.overflowY,
        clipped: list.scrollHeight > list.clientHeight,
        documentScrolls: document.scrollingElement.scrollHeight > innerHeight + 1000,
        listHeight: list.getBoundingClientRect().height,
        header: children[0].hasAttribute('data-header'),
        footerAfterRows: children.indexOf(list.querySelector('[data-footer]')) > children.indexOf(list.querySelector('[data-row="60"]')),
      };
    })()`)
    expect(metrics).toEqual({ maximum: 'none', overflow: 'visible', clipped: false, documentScrolls: true, listHeight: 60 + 60 * 40 + 30 + 40 + 1, header: true, footerAfterRows: true })
    // Rows below the fold do not load the next page on their own.
    await Bun.sleep(150)
    expect(await view.evaluate('window.probe.requests()')).toBe(0)
    // Halfway down the end is still far off the page.
    await view.evaluate('scrollTo(0, document.scrollingElement.scrollHeight / 2 - innerHeight)')
    await Bun.sleep(150)
    expect(await view.evaluate('window.probe.requests()')).toBe(0)
    // Near the bottom of the document it asks once, and the new rows push
    // the end out of view again rather than chaining requests.
    await view.evaluate('scrollTo(0, document.scrollingElement.scrollHeight - innerHeight - 100)')
    await until('window.probe.requests() === 1 && document.querySelectorAll("[data-row]").length === 80 && !window.probe.loading()')
    await Bun.sleep(200)
    expect(await view.evaluate('window.probe.requests()')).toBe(1)
    expect(await view.evaluate('document.querySelector("[data-stx-list]").scrollTop')).toBe(0)
  }
  finally { view.close(); server.stop(true) }
}, 30_000)

// Scroll anchoring keeps the first visible box in place while content changes.
// At the bottom of a page-scroll list that box can be its footer or what the
// page puts after the list; rows inserted above it then scroll the page down
// by their own height, the end stays in view, and every page loads at once.
// WebKit has no scroll anchoring; CI runs this in Chrome.
it('loads one page at the bottom of a page-scroll list whose footer and page content stay in view', async () => {
  const root = join(import.meta.dir, '..')
  const html = await processDirectives(`@import('List', '${root}/src/ui/list/List.stx')
<!doctype html><html><head><style>body { margin:0; }</style></head><body>
<script client>
const rows = state(Array.from({ length:12 }, (_, index) => index + 1))
const loading = state(false)
const more = state(true)
let requests = 0
function next() {
  if (loading() || !more()) return
  requests++
  rows.set([...rows(), ...Array.from({ length:12 }, (_, index) => rows().length + index + 1)])
  if (rows().length >= 48) more.set(false)
}
window.probe = { requests: () => requests, rows }
</script>
<header style="height:120px">Library</header>
<List pageScroll :contentContainerStyle="{ paddingBottom:120 }" :loading="loading" :hasMore="more" @end-reached="next()">
  <div :for="row in rows" :key="row" style="height:80px" :data-row="row">Row</div>
  <div listRole="footer" key="footer" style="height:60px"><button type="button">Show more</button></div>
</List>
<footer style="height:700px">Page footer</footer></body></html>`, {}, join(root, 'list-page-scroll-anchor.stx'), { ...defaultConfig, root, cache: false, debug: false }, new Set())
  const server = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => new Response(html, { headers: { 'Content-Type': 'text/html' } }) })
  const view = new WebView(browserOptions())
  async function until(expression: string) {
    for (let attempt = 0; attempt < 100; attempt++) {
      if (await view.evaluate(expression)) return
      await Bun.sleep(25)
    }
    expect(await view.evaluate(expression)).toBe(true)
  }
  try {
    await view.navigate(server.url.href)
    await until('!!window.probe && document.querySelectorAll("[data-row]").length === 12')
    await Bun.sleep(150)
    expect(await view.evaluate('window.probe.requests()')).toBe(0)
    // The list's footer is the first box in view, with the end below it.
    await view.evaluate('scrollTo(0, document.querySelector("[listrole=footer]").getBoundingClientRect().top + scrollY + 10)')
    await until('window.probe.requests() >= 1')
    await Bun.sleep(400)
    expect(await view.evaluate('window.probe.requests()')).toBe(1)
    expect(await view.evaluate('document.querySelectorAll("[data-row]").length')).toBe(24)
    // Anchoring is back on for everything else on the page.
    await until("!document.documentElement.style.overflowAnchor")
  }
  finally { view.close(); server.stop(true) }
}, 30_000)
