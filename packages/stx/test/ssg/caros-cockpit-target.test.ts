import { afterEach, describe, expect, it } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { gzipSync } from 'node:zlib'
import {
  assertEs2019Compatible,
  downlevelJsToEs2019,
  isLegacyEs2019Target,
  normalizeBrowserJsTarget,
} from '../../src/legacy-js-target'
import { generateSignalsRuntime, generateSignalsRuntimeExtension } from '../../src/signals'
import { generateStaticSite } from '../../src/ssg'

const tempDirs: string[] = []

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe('Chrome 74 / ES2019 legacy JS target (#2355)', () => {
  it('normalizes browserslist and shorthand targets consistently', () => {
    expect(normalizeBrowserJsTarget(undefined)).toBe('esnext')
    expect(normalizeBrowserJsTarget('esnext')).toBe('esnext')
    expect(normalizeBrowserJsTarget('chrome >= 90')).toBe('esnext')
    expect(normalizeBrowserJsTarget('chrome74')).toBe('chrome74')
    expect(normalizeBrowserJsTarget('chrome >= 74')).toBe('chrome74')
    expect(normalizeBrowserJsTarget('Chrome 74')).toBe('chrome74')
    expect(normalizeBrowserJsTarget('es2019')).toBe('es2019')
    expect(isLegacyEs2019Target('chrome74')).toBe(true)
    expect(isLegacyEs2019Target('es2019')).toBe(true)
    expect(isLegacyEs2019Target('esnext')).toBe(false)
  })

  it('downlevels optional chaining, nullish coalescing, logical assignment, numeric separators, and Object.hasOwn with exact runtime semantics', () => {
    const source = `
      'use strict';
      const evals = [];
      const track = (label, value) => { evals.push(label); return value; };

      const a = track('a', { b: { c: 42 }, get(x) { return this.b.c + x; } });
      const r1 = a?.b?.c;
      const r2 = a?.missing?.deep;
      const r3 = a.get?.(8);
      const r4 = a?.get?.(10);
      const fn = null;
      const r5 = fn?.(track('skipped-arg', 1));
      const directFn = (n) => n * 2;
      const r6 = directFn?.(21);

      const n1 = track('n1', 0) ?? 99;
      const n2 = track('n2', '') ?? 'fallback';
      const n3 = track('n3', false) ?? true;
      const n4 = track('n4', null) ?? 'used';
      const n5 = track('n5', undefined) ?? 1_000_000;

      let x = null;
      x ??= 7;
      x ??= 8;
      let y = 0;
      y ||= 12;
      let z = 3;
      z &&= 5;

      const bag = { slot: null, flag: 0 };
      const pickKey = () => { evals.push('key'); return 'slot'; };
      bag[pickKey()] ??= 'filled';
      bag.flag ||= 99;

      const delObj = { drop: 1 };
      const d1 = delete delObj?.drop;
      const nilObj = null;
      const d2 = delete nilObj?.drop;

      const nullProto = Object.create(null);
      nullProto.ok = true;
      const h1 = Object.hasOwn(nullProto, 'ok');
      const h2 = Object.hasOwn(nullProto, 'nope');

      const arrow = v => v?.k ?? 'none';
      const parenArrow = (fn = () => 1) => ({ value: fn?.() ?? 0 });

      return {
        r1, r2, r3, r4, r5, r6,
        n1, n2, n3, n4, n5,
        x, y, z,
        bag,
        d1, d2, hasDrop: 'drop' in delObj,
        h1, h2,
        a1: arrow({ k: 'yes' }),
        a2: arrow(null),
        p1: parenArrow(),
        p2: parenArrow(null),
        evals,
      };
    `

    const transformed = downlevelJsToEs2019(`(function() {\n${source}\n})()`, { sourceType: 'script' })
    const check = assertEs2019Compatible(transformed, { sourceType: 'script' })
    expect(check).toEqual({ ok: true, unsupportedApis: [] })

    const result = new Function(`return ${transformed}`)()
    expect(result.r1).toBe(42)
    expect(result.r2).toBeUndefined()
    expect(result.r3).toBe(50)
    expect(result.r4).toBe(52)
    expect(result.r5).toBeUndefined()
    expect(result.r6).toBe(42)
    expect(result.n1).toBe(0)
    expect(result.n2).toBe('')
    expect(result.n3).toBe(false)
    expect(result.n4).toBe('used')
    expect(result.n5).toBe(1000000)
    expect(result.x).toBe(7)
    expect(result.y).toBe(12)
    expect(result.z).toBe(5)
    expect(result.bag).toEqual({ slot: 'filled', flag: 99 })
    expect(result.d1).toBe(true)
    expect(result.d2).toBe(true)
    expect(result.hasDrop).toBe(false)
    expect(result.h1).toBe(true)
    expect(result.h2).toBe(false)
    expect(result.a1).toBe('yes')
    expect(result.a2).toBe('none')
    expect(result.p1).toEqual({ value: 1 })
    expect(result.p2).toEqual({ value: 0 })
    // Single-evaluation & short-circuit verification
    expect(result.evals).toEqual(['a', 'n1', 'n2', 'n3', 'n4', 'n5', 'key'])
  })

  it('emits Chrome 74 / ES2019 compatible full and split STX signals runtimes', () => {
    const full = generateSignalsRuntime({ target: 'chrome74' })
    expect(assertEs2019Compatible(full, { sourceType: 'script' })).toEqual({ ok: true, unsupportedApis: [] })

    const dataExt = generateSignalsRuntimeExtension('data', { target: 'chrome74' })
    expect(dataExt.length).toBeGreaterThan(0)
    expect(assertEs2019Compatible(dataExt, { sourceType: 'script' })).toEqual({ ok: true, unsupportedApis: [] })

    const overlaysExt = generateSignalsRuntimeExtension('overlays', { target: 'chrome74' })
    expect(overlaysExt.length).toBeGreaterThan(0)
    expect(assertEs2019Compatible(overlaysExt, { sourceType: 'script' })).toEqual({ ok: true, unsupportedApis: [] })

    const cockpitRuntime = generateSignalsRuntime({
      target: 'chrome74',
      features: {
        devtools: false,
        hydrationAudit: false,
        hmr: false,
        query: false,
        fetch: false,
        fetchTransport: false,
        kept: false,
        cachedQuery: false,
        outbox: false,
        stream: false,
        broadcast: false,
        websocket: false,
        optimistic: false,
        stores: false,
        toast: false,
        overlays: false,
        dialog: false,
        drawer: false,
        tooltip: false,
        suspense: false,
        transitionGroup: false,
        lazyHydration: false,
        manifest: false,
        reactive: false,
        ref: true,
        model: false,
        styleBinding: true,
        pipes: false,
        helpers: false,
        context: false,
        timers: false,
        appearance: false,
        storage: false,
        cookie: false,
        head: false,
        authoring: false,
        navigation: false,
        xdata: false,
      },
    })
    expect(assertEs2019Compatible(cockpitRuntime, { sourceType: 'script' })).toEqual({ ok: true, unsupportedApis: [] })
    const gzKb = gzipSync(Buffer.from(cockpitRuntime, 'utf8')).length / 1024
    expect(gzKb).toBeLessThan(30)

    // Verify the downleveled Chrome 74 runtime boots and executes signals cleanly
    const prevStx = (window as any).stx
    const prevGlobals: Record<string, unknown> = {}
    const globalNames = ['state', 'derived', 'effect', 'batch', 'onMount', 'onDestroy', 'useRef']
    for (const name of globalNames)
      prevGlobals[name] = (window as any)[name]

    try {
      delete (window as any).stx
      for (const name of globalNames)
        delete (window as any)[name]

      // eslint-disable-next-line no-new-func
      new Function(cockpitRuntime)()
      const stx = (window as any).stx
      expect(typeof stx?.state).toBe('function')
      expect(typeof stx?.derived).toBe('function')
      expect(typeof stx?.effect).toBe('function')

      const gear = stx.state('P')
      const driving = stx.derived(() => gear() === 'D')
      const seen: string[] = []
      stx.effect(() => { seen.push(`${gear()}:${driving()}`) })
      gear.set('D')
      expect(gear()).toBe('D')
      expect(driving()).toBe(true)
      expect(seen).toEqual(['P:false', 'D:true'])
    }
    finally {
      if (prevStx === undefined)
        delete (window as any).stx
      else
        (window as any).stx = prevStx
      for (const name of globalNames) {
        if (prevGlobals[name] === undefined)
          delete (window as any)[name]
        else
          (window as any)[name] = prevGlobals[name]
      }
    }
  })

  it('builds a static offline CarOS cockpit with Chrome 74 JS, relative ./_stx paths, zero router, and instant HTML first paint', async () => {
    const dir = makeTempDir('stx-caros-cockpit-')
    const pagesDir = path.join(dir, 'pages')
    const publicDir = path.join(dir, 'public')
    const outDir = path.join(dir, 'dist')
    fs.mkdirSync(path.join(pagesDir, 'sub', 'deep'), { recursive: true })
    fs.mkdirSync(path.join(publicDir, 'assets'), { recursive: true })
    fs.writeFileSync(path.join(publicDir, 'assets', 'car.glb'), 'mock-glb-binary')
    fs.writeFileSync(path.join(publicDir, 'assets', 'badge.svg'), '<svg></svg>')

    fs.writeFileSync(path.join(pagesDir, 'index.stx'), `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>CarOS Cockpit</title>
</head>
<body>
  <script client>
    const gear = state('P')
    const energy = state(null)
    const showRanges = state(false)
    const stageRef = useRef('stage')
    const speedRef = useRef('speed')

    window.__carosReceive = (payload) => {
      const nextGear = payload?.gear?.value ?? 'P'
      gear.set(nextGear)
      energy.set(payload?.batteryPercent?.value ?? null)
      const speedEl = speedRef.current
      if (speedEl) {
        const kmh = payload?.speedKmh?.value ?? null
        speedEl.textContent = kmh != null ? String(Math.round(kmh)) : '--'
      }
      if (payload && Object.hasOwn(payload, 'showRanges'))
        showRanges.set(Boolean(payload.showRanges))
    }

    onMount(() => {
      const canvas = stageRef.current
      if (!canvas) return
      let restarts = 0
      canvas.addEventListener('webglcontextlost', (e) => {
        e.preventDefault()
        restarts += 1
      })
    })
  </script>
  <main aria-label="Cockpit">
    <img src="/assets/badge.svg" alt="CarOS">
    <canvas ref="stage" data-car-model="/assets/car.glb" aria-label="3D view of your car"></canvas>
    <div class="hud">
      <div class="gear" :text="gear()">P</div>
      <div class="speed"><b ref="speed">--</b><span>km/h</span></div>
      <button type="button" @click="showRanges.set(!showRanges())" :text="(energy() ?? '--') + '%'">--%</button>
      <div :show="showRanges()">Battery / Fuel range</div>
    </div>
  </main>
</body>
</html>`)

    fs.writeFileSync(path.join(pagesDir, 'sub', 'deep', 'about.stx'), `<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><title>Diagnostics</title></head>
<body>
  <script client>
    const status = state('ok')
    window.__diag = () => ({ status: status() ?? 'unknown' })
  </script>
  <p :text="status()">ok</p>
</body>
</html>`)

    const buildResult = await generateStaticSite({
      pagesDir,
      outputDir: outDir,
      publicDir,
      baseUrl: './',
      target: 'chrome74',
      router: { enabled: false },
      sitemap: false,
      robots: false,
      generate404: false,
      cache: false,
      fingerprintAssets: false,
      shareCss: false,
    })

    expect(buildResult.failedCount).toBe(0)
    expect(buildResult.successCount).toBe(2)

    const indexHtml = fs.readFileSync(path.join(outDir, 'index.html'), 'utf8')
    const subHtml = fs.readFileSync(path.join(outDir, 'sub', 'deep', 'about.html'), 'utf8')

    // Instant first paint: static cockpit HUD markup is pre-rendered in HTML
    expect(indexHtml).toContain('aria-label="Cockpit"')
    expect(indexHtml).toContain('km/h')
    expect(indexHtml).toContain('src="./assets/badge.svg"')
    expect(indexHtml).toContain('data-car-model="/assets/car.glb"')

    // Zero SPA router emitted when router.enabled is false
    expect(indexHtml).not.toContain('data-stx-router')

    // Relative paths for offline WebViewAssetLoader / subpath serving
    expect(indexHtml).toMatch(/src="\.\/_stx\/runtime\.[0-9a-f]+\.js"/i)
    expect(indexHtml).not.toMatch(/(?:src|href)="\/_stx\//i)
    expect(subHtml).toMatch(/src="\.\.\/\.\.\/_stx\/runtime\.[0-9a-f]+\.js"/i)
    expect(subHtml).not.toMatch(/(?:src|href)="\/_stx\//i)

    // Every emitted JS asset and inline script parses cleanly under ES2019 (Chrome 74)
    const stxDir = path.join(outDir, '_stx')
    const jsFiles = fs.readdirSync(stxDir).filter(file => file.endsWith('.js'))
    expect(jsFiles.length).toBeGreaterThan(0)

    let totalJsGzipBytes = 0
    for (const file of jsFiles) {
      const code = fs.readFileSync(path.join(stxDir, file), 'utf8')
      const check = assertEs2019Compatible(code, { sourceType: 'script' })
      expect(check).toEqual({ ok: true, unsupportedApis: [] })
      totalJsGzipBytes += gzipSync(Buffer.from(code, 'utf8')).length
    }

    for (const html of [indexHtml, subHtml]) {
      for (const m of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
        if (/\bsrc\s*=/.test(m[1] ?? '') || !m[2]?.trim())
          continue
        const check = assertEs2019Compatible(m[2], { sourceType: 'script' })
        expect(check).toEqual({ ok: true, unsupportedApis: [] })
        totalJsGzipBytes += gzipSync(Buffer.from(m[2], 'utf8')).length
      }
    }

    // Total cockpit JS (runtime + app script, excluding 3D engine) is well under 35 KB gz
    expect(totalJsGzipBytes / 1024).toBeLessThan(35)
  })
})
