# Configuration

_This is just an example of the ts-starter docs._

The Reverse Proxy can be configured using a `reverse-proxy.config.ts` _(or `reverse-proxy.config.js`)_ file and it will be automatically loaded when running the `reverse-proxy` command.

```ts
// reverse-proxy.config.{ts,js}
import type { ReverseProxyOptions } from '@stacksjs/rpx'
import os from 'node:os'
import path from 'node:path'

const config: ReverseProxyOptions = {
  /**
   * The from URL to proxy from.
   * Default: localhost:5173
   */
  from: 'localhost:5173',

  /**
   * The to URL to proxy to.
   * Default: stacks.localhost
   */
  to: 'stacks.localhost',

  /**
   * The HTTPS settings.
   * Default: true
   * If set to false, the proxy will use HTTP.
   * If set to true, the proxy will use HTTPS.
   * If set to an object, the proxy will use HTTPS with the provided settings.
   */
  https: {
    domain: 'stacks.localhost',
    hostCertCN: 'stacks.localhost',
    caCertPath: path.join(os.homedir(), '.stacks', 'ssl', `stacks.localhost.ca.crt`),
    certPath: path.join(os.homedir(), '.stacks', 'ssl', `stacks.localhost.crt`),
    keyPath: path.join(os.homedir(), '.stacks', 'ssl', `stacks.localhost.crt.key`),
    altNameIPs: ['127.0.0.1'],
    altNameURIs: ['localhost'],
    organizationName: 'stacksjs.org',
    countryName: 'US',
    stateName: 'California',
    localityName: 'Playa Vista',
    commonName: 'stacks.localhost',
    validityDays: 180,
    verbose: false,
  },

  /**
   * The verbose setting.
   * Default: false
   * If set to true, the proxy will log more information.
   */
  verbose: false,
}

export default config
```

_Then run:_

```bash
./rpx start
```

To learn more, head over to the [documentation](https://reverse-proxy.sh/).

stx can be configured using a `stx.config.ts` file in your project root. This guide covers all available configuration options and their usage.

## Basic Configuration

A minimal configuration file looks like this:

```ts
// stx.config.ts
import { defineConfig } from '@stacksjs/stx'

export default defineConfig({
  // Project name
  name: 'my-stx-app',

  // Project root directory
  root: '.',

  // Build output directory
  outDir: 'dist',

  // Development server options
  server: {
    port: 3000,
    host: 'localhost'
  }
})
```

## Full Configuration Reference

Here's a complete configuration file with all available options:

```ts
import { defineConfig } from '@stacksjs/stx'

export default defineConfig({
  // Project name
  name: 'my-stx-app',

  // Project root directory
  root: '.',

  // Build output directory
  outDir: 'dist',

  // Source directory
  srcDir: 'src',

  // Public assets directory
  publicDir: 'public',

  // Base public path
  base: '/',

  // Development server configuration
  server: {
    port: 3000,
    host: 'localhost',
    https: false,
    open: true, // Open browser on server start
    cors: true, // Enable CORS
    hmr: true,  // Hot Module Replacement
  },

  // Build configuration
  build: {
    target: 'esnext',
    minify: true,
    sourcemap: true,
    // Custom build options
    rollupOptions: {
      // Rollup-specific options
    }
  },

  // Feature flags
  features: {
    typescript: true,   // Enable TypeScript support
    streaming: true,    // Enable streaming rendering
    components: true,   // Enable component system
    devtools: true,     // Enable DevTools in development
  },

  // Template configuration
  template: {
    // Default template engine options
    engine: 'stx',
    // Template file extension
    extension: '.stx',
    // Global template data
    data: {
      site: {
        title: 'My stx App',
        description: 'Built with stx'
      }
    }
  },

  // Plugin system
  plugins: [
    // Add your plugins here
  ],

  // Optimization options
  optimize: {
    minify: true,
    treeshake: true,
    splitting: true
  },

  // Development tools
  devtools: {
    enabled: true,
    port: 9090
  },

  // TypeScript configuration
  typescript: {
    // TypeScript compiler options
    compilerOptions: {
      strict: true,
      target: 'esnext',
      module: 'esnext'
    }
  }
})
```

## Configuration Options

### Project Options

| Option | Type | Default | Description |
|--------|------|---------|-------------|
| `name` | `string` | `package.json name` | Project name |
| `root` | `string` | `.` | Project root directory |
| `srcDir` | `string` | `src` | Source directory |
| `outDir` | `string` | `dist` | Build output directory |
| `publicDir` | `string` | `public` | Public assets directory. Files are mounted at the URL root — `public/images/hero.jpg` is reachable at `/images/hero.jpg`. Matches the Nuxt/Vite/Next/Astro convention. |
| `fingerprintAssets` | `boolean` | `true` | Fingerprint public assets referenced directly in production HTML using their file contents. |
| `shareCss` | `boolean` | `true` | In a static build, split the generated utility CSS into one sheet shared by every page (the rules present on every page) and a small sheet per page, so a navigation downloads only the next page's remainder. Cascade order is kept: a page re-states any shared rule that must still beat one of its own. Pages declaring the same `<meta name="stx-css-group" content="workspace">` share their full generated stylesheet. |
| `base` | `string` | `/` | Public base path |

Add `data-stx-bundle-styles` to each page's `stx-css-group` meta tag to bundle styles for that named group. The static build combines generated utilities, the cloak style, and styles marked `data-stx-shared-style` into one content-hashed stylesheet. It follows the base with a stylesheet for each page's remaining head styles, in source order. Mark a style as shared only when its rules can apply on every page in the group. The build uses ordinary generated CSS sharing when a group has a partial opt-in or head CSS that cannot move safely, such as a stylesheet with document-relative URLs.

Set `serveCssGroups` to a project-relative artifact path outside the public directory to reuse these groups in the production request renderer. Run the static build before starting the server and deploy the artifact alongside the matching application source. The server reuses fingerprinted build styles and keeps additional request CSS in the response. A separate static build can pass `serveCssGroups: false` to leave the server artifact untouched.

Set `serveDeferredFragments: true` for request-rendered views that use named regions, such as `data-stx-defer-fragment="notification-settings"`. Use a unique lowercase name per page and call `loadStaticFragment` when the region becomes visible. A fragment request runs the owning page's request hook and middleware. The same browser session can briefly reuse markup from its original document. When that markup is unavailable, the server renders the owning page again at the original URL. Fragment responses and documents with saved markup use `Cache-Control: private, no-store`. Keep GET page scripts safe to run again. Unnamed regions still defer in static builds.

When `deferScripts` prepares a served document, it also moves `<style data-stx-public-style>` declarations to immutable stylesheet URLs. Use this marker for CSS that can be served publicly and contains no request-specific data. Use root-relative URLs for local CSS dependencies. Each stylesheet stays at its original position in the cascade. Styles with document-relative URLs or attributes that affect their scope stay inline.

### Server Options

| Option | Type | Default | Description |
|--------|------|---------|-------------|
| `server.port` | `number` | `3000` | Development server port |
| `server.host` | `string` | `localhost` | Development server host |
| `server.https` | `boolean` | `false` | Enable HTTPS |
| `server.open` | `boolean` | `true` | Open browser on start |
| `server.cors` | `boolean` | `true` | Enable CORS |
| `server.hmr` | `boolean` | `true` | Hot Module Replacement |

### Build Options

| Option | Type | Default | Description |
|--------|------|---------|-------------|
| `build.target` | `string` | `esnext` | Build target |
| `build.minify` | `boolean` | `true` | Minify output |
| `build.sourcemap` | `boolean` | `true` | Generate sourcemaps |

### Feature Flags

| Option | Type | Default | Description |
|--------|------|---------|-------------|
| `features.typescript` | `boolean` | `true` | TypeScript support |
| `features.streaming` | `boolean` | `true` | Streaming rendering |
| `features.components` | `boolean` | `true` | Component system |
| `features.devtools` | `boolean` | `true` | DevTools support |

## Static Files

Anything you place under `publicDir` (default: `public/`) is served at the
URL root by the dev server. This matches the Nuxt/Vite/Next/Astro convention:

```
my-app/
├── pages/
│   └── index.stx          → /
├── public/
│   ├── favicon.ico        → /favicon.ico
│   ├── robots.txt         → /robots.txt
│   ├── images/
│   │   └── hero.jpg       → /images/hero.jpg
│   └── fonts/
│       └── inter.woff2    → /fonts/inter.woff2
└── stx.config.ts
```

In your templates, reference them with absolute paths:

```html
<img src="/images/hero.jpg" alt="Hero">
<link rel="icon" href="/favicon.ico">
```

In production, stx changes direct root-relative asset references to URLs such
as `/images/hero.stx-<hash>.jpg`. Changing the file changes its URL, even when
the page template comes from the build cache. This covers images, responsive
image sources and preloads, stylesheets, scripts, favicons and touch icons in
rendered HTML. It also covers the image a link preview shows (`og:image` and
`twitter:image`): those tags carry a full address, so one is versioned when it
names the host the page was requested on, and a redesigned image reaches
crawlers and chat apps that keep their copy under its URL.
The original public URLs remain available. External URLs, manually versioned
URLs, and URLs inside stylesheet or script files retain their own cache policy.

Static builds write the fingerprinted files alongside the originals. Deploy
them together with the HTML and configure your static host to cache the
fingerprinted files as immutable. The stx production server sets that header
automatically for fingerprinted files. Set `fingerprintAssets: false` to disable
the feature in your configuration, or add `data-stx-no-fingerprint` to an
individual HTML element that needs its original URL.

**Notes:**

- Files are served with appropriate `Content-Type` headers — `.jpg` →
  `image/jpeg`, `.svg` → `image/svg+xml`, `.woff2` → `font/woff2`, etc.
  Common types covered: images (png, jpg, gif, webp, avif, svg, ico, bmp),
  fonts (woff, woff2, ttf, otf, eot), media (mp4, webm, mp3, wav, ogg),
  text (txt, xml, html, json), and `pdf`.
- Pages take precedence — if you have both `pages/about.stx` and
  `public/about.html`, the page wins. Public files are only served when
  no page route matches.
- Path traversal is blocked: requests like `/../package.json` or
  `/images/../../secret.json` are rejected, never read.
- The favicon at `public/favicon.ico` is served automatically. If no
  favicon exists, `/favicon.ico` returns a 204 to stop the browser nagging.

To override the directory name, set `publicDir` in `stx.config.ts`:

```ts
export default defineConfig({
  publicDir: 'static',  // serve from static/ instead of public/
})
```

Or override per-server when calling `serve()` programmatically:

```ts
import { serve } from 'bun-plugin-stx/serve'

await serve({
  patterns: ['pages/'],
  publicDir: 'public',  // explicit override
  port: 3000,
})
```

## Environment Variables

stx also supports environment variables for configuration. Create a `.env` file in your project root:

```bash
# .env
stx_PORT=3000
stx_HOST=localhost
stx_PUBLIC_DIR=public
```

Environment variables take precedence over configuration file values.

## TypeScript Configuration

stx works best with TypeScript. Here's a recommended `tsconfig.json`:

```json
{
  "compilerOptions": {
    "target": "esnext",
    "module": "esnext",
    "moduleResolution": "bundler",
    "strict": true,
    "jsx": "preserve",
    "skipLibCheck": true,
    "isolatedModules": true,
    "types": ["@stacksjs/stx/types"]
  },
  "include": ["src/**/*.ts", "src/**/*.stx"],
  "exclude": ["node_modules", "dist"]
}
```

## Plugin System

stx supports plugins for extending functionality:

```ts
import { defineConfig } from '@stacksjs/stx'
import markdown from '@stacksjs/stx-markdown'

// Note: CSS is generated separately using Headwind
// Run: bun run build:css to generate utility CSS
// See headwind.config.ts for CSS configuration

export default defineConfig({
  plugins: [
    markdown({
      // Plugin options
    })
  ]
})
```

## Next Steps

- Learn about [Template Syntax](/features/templates)
- Explore [Component Configuration](/features/components)
- Check out [Plugin Development](/advanced/plugins)
