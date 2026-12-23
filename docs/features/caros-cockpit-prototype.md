# CarOS Cockpit Prototype Guide (`chrome74` + Offline Static Build)

> **Status:** Early prototype guide for constrained Android automotive head units (`stacksjs/stx#2355`, companion Craft Android profile: `craft-native/craft#680`).

## Why STX for Constrained Automotive Head Units

Automotive head units such as Android 10 / DiLink 3 systems (e.g., Qualcomm QCM6125 / Adreno 610, Chrome 74 WebView floor, no Google Play Services) benefit from:

- **Instant HTML first paint:** STX pre-renders the cockpit frame, typography, layout, and SVG icons into static HTML at build time instead of shipping an empty `#root` container.
- **Zero virtual DOM & minimal runtime:** Disabling the SPA router (`router: { enabled: false }`) and letting STX's static feature analyzer tree-shake the signals runtime brings the cockpit JS runtime down to ~24 KB gzipped (vs ~75 KB gzipped for React 19 + ReactDOM).
- **Zero-R3F 3D canvas mounting:** Mounting Three.js or a minimal WebGL2 renderer directly onto `<canvas ref="stage">` inside an `.stx` component removes `@react-three/fiber` + `react-reconciler` + `zustand` (~91 KB gzipped saved immediately; down to ~30–53 KB total JS with a raw WebGL2 `KHR_mesh_quantization` GLB renderer).

## Static Build Configuration

Configure `generateStaticSite` (or `build` in `stx.config.ts`) for offline Chrome 74 WebViews:

```ts
import { generateStaticSite } from '@stacksjs/stx'

await generateStaticSite({
  pagesDir: 'pages',
  outputDir: 'dist',
  publicDir: 'public',
  baseUrl: './',
  target: 'chrome74',
  router: { enabled: false },
  sitemap: false,
  robots: false,
  generate404: false,
})
```

What these options do:

- **`target: 'chrome74'`** (or `'es2019'`): Downlevels the emitted STX signals runtime, runtime extensions, externalized JS assets, and inline `<script>` tags to ES2019 (`?.`, `??`, `??=`, `||=`, `&&=`, numeric separators, and `Object.hasOwn()`), verified with `acorn` at `ecmaVersion: 2019`.
- **`baseUrl: './'`**: Rewrites emitted `/_stx/...` and local static asset references in built HTML to page-relative paths (`./_stx/...`, `../_stx/...`) so offline hosts like Craft Android's `WebViewAssetLoader` and subpath servers resolve every asset cleanly.
- **`router: { enabled: false }`**: Omits the SPA router from single-screen cockpit builds.

## Demand-Driven 3D Canvas Pattern (`<canvas ref="...">`)

Mount Three.js (Tier 1) or a minimal raw WebGL2 renderer (Tier 2) directly in `<script client>` without a framework 3D reconciler:

```html
<script client>
  const stageRef = useRef('stage')
  const speedRef = useRef('speed')
  const gear = state('P')

  onMount(() => {
    const canvas = stageRef.current
    if (!canvas) return

    let frame = 0
    const draw = () => {
      frame = 0
      // Render only when motion or telemetry changes (<= 30fps while moving, 0fps parked)
    }

    const onContextLost = (event) => {
      event.preventDefault()
      // Schedule renderer recovery (up to MAX_RESTARTS)
    }
    canvas.addEventListener('webglcontextlost', onContextLost)

    return () => {
      if (frame) cancelAnimationFrame(frame)
      canvas.removeEventListener('webglcontextlost', onContextLost)
    }
  })
</script>

<main aria-label="Cockpit">
  <canvas ref="stage" aria-label="3D view of your car"></canvas>
  <div class="gear" :text="gear()">P</div>
  <div class="speed"><b ref="speed">--</b><span>km/h</span></div>
</main>
```

## Pairing with Craft Android (WebView Mode)

Host the generated `dist/` folder in Craft Android WebView mode (`minSdk = 29`, Google Play Services disabled, `WebViewAssetLoader` serving offline `.glb` / `.woff2` / `_stx/` assets). See `craft-native/craft#680` for the companion Android head-unit shell options (AOSP `LocationManager` GPS fallback, non-edge-to-edge dock insets, and custom Kotlin telemetry/media bridges).
