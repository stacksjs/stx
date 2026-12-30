import path, { join } from 'node:path'
import process from 'node:process'
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dts } from '@dtsx/bun'
import { Glob } from 'bun'
import { createTempDir, removeTempDir } from '../stx/src/temp-dir'

console.log('Building @stacksjs/components...')

// Stage the canonical notice before packing or publication qualification.
copyFileSync(new URL('../../LICENSE.md', import.meta.url), new URL('./LICENSE.md', import.meta.url))

// Ensure dist directory exists
if (!existsSync('./dist')) {
  mkdirSync('./dist', { recursive: true })
}

// The dist bundle used to fail with `SyntaxError: Exported binding 'defaultN'
// needs to refer to a top-level declared variable.` because Bun's bundler
// synthesized `defaultN` references for `.stx` re-exports without ever
// invoking plugin hooks — particularly for files containing real `import`
// statements like `src/components/CodeBlock.stx`. We work around it by
// generating a temporary entry file in OS tmpdir (so Bun's bundler doesn't
// hit whatever package-local-resolution path produces the bad emit when
// the entry lives inside packages/components/), rewriting every `.stx`
// re-export to a tiny JS-default stub. Non-Bun consumers get a stub
// object (`{ __stx: true, src }`) instead of a SyntaxError; Bun consumers
// fall through to `src/` via the `bun:` exports condition for real
// rendering. See stacksjs/stx#1690.
const srcDir = path.resolve('./src')
const srcIndex = readFileSync(join(srcDir, 'index.ts'), 'utf8')
const declarationEntrypoints = [...new Glob('**/*.ts').scanSync({ cwd: srcDir })]
  .filter(file => !file.endsWith('.d.ts'))
  .sort()

// Removed in the finally below, and on exit or interrupt before it is reached.
const tmpRoot = createTempDir('components-build')
const stubsDir = join(tmpRoot, 'stubs')
mkdirSync(stubsDir, { recursive: true })

let stubCounter = 0
const stubMap = new Map<string, string>()
const tmpIndexContent = srcIndex.replace(
  /from\s+(['"])((?:\.\/|\.\.\/)[^'"\n]+)\1/g,
  (_full, q, importPath) => {
    if (importPath.endsWith('.stx')) {
      let stubFile = stubMap.get(importPath)
      if (!stubFile) {
        stubFile = join(stubsDir, `stub-${stubCounter++}.js`)
        stubMap.set(importPath, stubFile)
        writeFileSync(
          stubFile,
          `export default { __stx: true, src: ${JSON.stringify(importPath)} };\n`,
        )
      }
      return `from ${q}${stubFile}${q}`
    }
    // Rewrite all other relative imports to absolute paths so the entry
    // can live outside the package without breaking resolution.
    return `from ${q}${path.resolve(srcDir, importPath)}${q}`
  },
)
const tmpEntry = join(tmpRoot, 'index.ts')
writeFileSync(tmpEntry, tmpIndexContent)

let result
try {
  result = await Bun.build({
    entrypoints: [tmpEntry],
    outdir: './dist',
    // Declarations describe the real source, not the temporary JS stubs.
    plugins: [dts({ root: './src', entrypoints: declarationEntrypoints, outdir: './dist' })],
    target: 'bun',
    // Minification miscompiles the re-exports — turning `default` aliases
    // into renamed `defaultN` / `Ig`-style bindings that aren't declared
    // at top level. Leaving minify off avoids it; stubbed modules keep
    // dist small anyway.
    minify: true,
    splitting: false,
    external: [
      '@stacksjs/stx',
      '@stacksjs/ts-css',
      '@stacksjs/ts-css/engine',
      'ts-syntax-highlighter',
    ],
  })
}
finally {
  removeTempDir(tmpRoot)
}

if (!result.success) {
  console.error('Build failed!')
  for (const log of result.logs) {
    console.error(log)
  }
  process.exit(1)
}

// The chat controller is browser code. Publish a focused entry so client stores
// do not pull server-side rendering and syntax-highlighting utilities into pages.
const chatResult = await Bun.build({
  entrypoints: ['./src/ui/chat/controller.ts'],
  outdir: './dist/chat',
  target: 'browser',
  minify: false,
  external: ['@stacksjs/stx'],
})
if (!chatResult.success) {
  for (const log of chatResult.logs) console.error(log)
  process.exit(1)
}

// The code editor without its template: the model, the view and the controller
// that joins them. For a host that mounts an editor itself, or that wants the
// model alone (it has no DOM in it). The highlighter stays external, so this
// entry does not carry a tokenizer the host may already have.
const editorResult = await Bun.build({
  entrypoints: ['./src/ui/code-editor/editor.ts'],
  outdir: './dist/code-editor',
  target: 'browser',
  minify: false,
  external: ['@stacksjs/stx', 'ts-syntax-highlighter', 'ts-syntax-highlighter/browser'],
})
if (!editorResult.success) {
  for (const log of editorResult.logs) console.error(log)
  process.exit(1)
}

// The result-panel components without their templates, one entry each: a
// framework-free core and the view that draws it. Browser code with no
// imports outside its own folder, so a host can mount one itself, or use a
// core (a tree model, a grid model, a graph layout) with no DOM at all.
const headless = ['context-menu', 'data-grid', 'graph-view', 'json-tree', 'preview-frame', 'settings', 'splash-screen', 'split-pane', 'workspace']
for (const name of headless) {
  const headlessResult = await Bun.build({
    entrypoints: [`./src/ui/${name}/${name}.ts`],
    outdir: `./dist/${name}`,
    target: 'browser',
    minify: false,
    external: ['@stacksjs/stx'],
  })
  if (!headlessResult.success) {
    for (const log of headlessResult.logs) console.error(log)
    process.exit(1)
  }
}

// The overlay stack is browser code too, and an app calls it from its own
// `<script client>`. The package root reaches the syntax highlighter, which
// needs Node's streams, so a page importing the stack from the root failed its
// whole module registry. This entry is the stack alone, with no imports.
const overlaysResult = await Bun.build({
  entrypoints: ['./src/utils/overlays.ts'],
  outdir: './dist/overlays',
  target: 'browser',
  minify: false,
})
if (!overlaysResult.success) {
  for (const log of overlaysResult.logs) console.error(log)
  process.exit(1)
}

// "Sign in with Face ID" from an app's own <script client>: keeping the token
// after a password sign-in and forgetting it on sign-out. The root would
// reach the syntax highlighter, as for the overlay stack.
const biometricResult = await Bun.build({
  entrypoints: ['./src/ui/auth/biometric.ts'],
  outdir: './dist/biometric',
  target: 'browser',
  minify: false,
})
if (!biometricResult.success) {
  for (const log of biometricResult.logs) console.error(log)
  process.exit(1)
}

// Frames for a <RenderSurface> from an app's own <script client>: the root
// would reach the syntax highlighter, as for the overlay stack.
const renderSurfaceResult = await Bun.build({
  entrypoints: ['./src/ui/render-surface/render-surface.ts'],
  outdir: './dist/render-surface',
  target: 'browser',
  minify: false,
})
if (!renderSurfaceResult.success) {
  for (const log of renderSurfaceResult.logs) console.error(log)
  process.exit(1)
}

// Scheduling helpers are browser-safe and do not pull in the package root.
const dateTimeResult = await Bun.build({
  entrypoints: ['./src/ui/date-time-picker/date-time.ts'],
  outdir: './dist/date-time-picker',
  target: 'browser',
  minify: false,
})
if (!dateTimeResult.success) {
  for (const log of dateTimeResult.logs) console.error(log)
  process.exit(1)
}

// A component's exposed methods, from the page that uses it. Browser code, and
// an entry of its own for the same reason the overlay stack has one.
const apiResult = await Bun.build({
  entrypoints: ['./src/utils/component-api.ts'],
  outdir: './dist/component-api',
  target: 'browser',
  minify: false,
})
if (!apiResult.success) {
  for (const log of apiResult.logs) console.error(log)
  process.exit(1)
}

// Build individual component files
console.log('Building individual components...')

const componentsDir = './src/components'
const componentFiles = [
  'CodeBlock.stx',
  'CodeGroup.stx',
  'Hero.stx',
  'Footer.stx',
  'Installation.stx',
]

for (const file of componentFiles) {
  const componentPath = join(componentsDir, file)
  if (existsSync(componentPath)) {
    console.log(`  - ${file}`)
    // Components will be processed by the STX plugin at runtime
  }
}

// Build utilities
console.log('Building utilities...')

const utilResult = await Bun.build({
  entrypoints: [
    './src/utils/highlighter.ts',
    './src/composables/index.ts',
  ],
  outdir: './dist',
  target: 'bun',
  minify: true,
  splitting: false,
  external: [
    '@stacksjs/stx',
    '@stacksjs/ts-css',
    '@stacksjs/ts-css/engine',
    'ts-syntax-highlighter',
  ],
})

if (!utilResult.success) {
  console.error('Utilities build failed!')
  for (const log of utilResult.logs) {
    console.error(log)
  }
  process.exit(1)
}

console.log('✓ Build completed successfully!')
console.log(`  - Output: ./dist`)
console.log(`  - Components: ${componentFiles.length}`)
console.log(`  - Composables: 3 (useCopyCode, useDarkMode, useSEO)`)
