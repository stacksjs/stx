// @ts-nocheck - Skip type checking due to Bun/Node.js type differences
/* eslint-disable prefer-const, style/max-statements-per-line, no-super-linear-backtracking, regexp/no-unused-capturing-group */
/**
 * Native Build System for stx
 *
 * Builds stx templates into native desktop/mobile applications using Craft.
 *
 * @example
 * ```bash
 * stx build:native app.stx --target macos
 * stx build:native app.stx --target windows --output dist/
 * stx build:native app.stx --target linux --format appimage
 * ```
 */

import { insertBeforeHeadClose } from './document-tags'
import { existsSync, mkdirSync, copyFileSync, chmodSync, rmSync } from 'node:fs'
import { join, dirname, basename, resolve } from 'node:path'
import { spawn } from 'node:child_process'
import { platform as osPlatform } from 'node:os'
import { createDiskImage, resolveCraftExecutablePath } from '@stacksjs/desktop'
import { injectCraftBridge } from './craft-bridge'
import { processCraftComponents, CRAFT_COMPONENT_STYLES } from './craft-components'
import { renderTemplate } from './render'
import { loadStxConfig } from './config'
import { createTempDir, removeTempDir } from './temp-dir'
import { signMacOSBundle, type MacOSSigningOptions } from './native-signing'
import { renderInfoPlist, type PlistValue } from './info-plist'

export type { PlistValue } from './info-plist'

export type NativeTarget = 'macos' | 'windows' | 'linux' | 'ios' | 'android'
export type NativeFormat = 'app' | 'dmg' | 'pkg' | 'msi' | 'zip' | 'deb' | 'rpm' | 'appimage' | 'ipa' | 'apk'

export type NativeWindowVibrancy =
  | 'glass'
  | 'appearance-based'
  | 'light'
  | 'dark'
  | 'titlebar'
  | 'selection'
  | 'menu'
  | 'popover'
  | 'sidebar'
  | 'header'
  | 'sheet'
  | 'window'
  | 'hud'
  | 'fullscreen-ui'
  | 'tooltip'
  | 'content'
  | 'under-window'
  | 'under-page'

const NATIVE_WINDOW_VIBRANCY_VALUES = new Set<string>([
  'glass', 'appearance-based', 'light', 'dark', 'titlebar', 'selection', 'menu', 'popover',
  'sidebar', 'header', 'sheet', 'window', 'hud', 'fullscreen-ui', 'tooltip', 'content',
  'under-window', 'under-page',
])

export interface NativeBuildConfig {
  /** Input stx file */
  input: string

  /** Output directory */
  output?: string

  /** Target platform */
  target?: NativeTarget

  /** Output format (platform-specific) */
  format?: NativeFormat

  /** Application name */
  name?: string

  /** Application version */
  version?: string

  /** Application description */
  description?: string

  /** Author/Maintainer */
  author?: string

  /** Bundle identifier (for macOS/iOS) */
  bundleId?: string

  /** macOS signing identity and capability entitlements; defaults to ad-hoc. */
  macosSigning?: MacOSSigningOptions

  /** Path to application icon */
  icon?: string

  /** Window configuration */
  window?: {
    title?: string
    width?: number
    height?: number
    resizable?: boolean
    frameless?: boolean
    transparent?: boolean
    /** Native macOS window clipping using public layer APIs. */
    cornerRadius?: number
    /** Draw a full-window native macOS material backdrop behind transparent web content. */
    webWindowMaterial?: boolean
    /** Native macOS window backdrop material (`'glass'` for Liquid Glass on macOS 26+ with HUD fallback). */
    vibrancy?: NativeWindowVibrancy
    alwaysOnTop?: boolean
    fullscreen?: boolean
    /** Create the window without showing or activating it until requested. */
    startHidden?: boolean
  }

  /** Native sidebar configuration (macOS only) */
  sidebar?: {
    /** Enable native macOS sidebar */
    enabled?: boolean
    /** Sidebar width in pixels */
    width?: number
    /** Sidebar sections and items */
    config?: {
      sections: Array<{
        id: string
        title: string
        items: Array<{
          id: string
          label: string
          icon?: string
          badge?: string | number
          tintColor?: string
        }>
      }>
      minWidth?: number
      maxWidth?: number
      canCollapse?: boolean
    }
  }

  /** Enable system tray/menubar */
  systemTray?: boolean

  /** Keep the app out of the macOS Dock and app switcher, including when its window opens. */
  hideDockIcon?: boolean

  /**
   * Run a windowless menubar app. Defaults to `systemTray`.
   * A tray app with a searchable window should use `menubarOnly: false`,
   * `hideDockIcon: true` and `window.startHidden: true` instead.
   */
  menubarOnly?: boolean

  /** A live webview attached to the status item, hidden until clicked (macOS). */
  trayPopover?: boolean

  /**
   * Extra `Info.plist` keys, merged into the generated plist (macOS).
   *
   * Any capability macOS gates behind a purpose string needs one of these —
   * `NSFocusStatusUsageDescription` for Focus, `NSMicrophoneUsageDescription`
   * for audio, and so on. Without the key the system denies the request
   * silently, so there is no way to build a working app without this hook.
   * Arrays and nested dictionaries support NSServices, URL/document types
   * and UTI declarations. Dates, binary data and null are not supported.
   */
  infoPlist?: Record<string, PlistValue>

  /** Minimum macOS version (`LSMinimumSystemVersion`). */
  minimumSystemVersion?: string

  /** `LSApplicationCategoryType`, e.g. `public.app-category.productivity`. */
  category?: string

  /** `NSHumanReadableCopyright`. */
  copyright?: string

  /**
   * How the macOS bundle is shaped.
   *
   * `executable` makes Craft itself `CFBundleExecutable` and hands it a
   * `Resources/craft.json` manifest — one program in the bundle, and the only
   * shape the Mac App Store accepts, since CFBundleExecutable must be a Mach-O
   * image. `launcher` writes a shell script that re-execs a bundled Craft with
   * flags, which is what older runtimes need.
   *
   * Defaults to `executable` when the resolved Craft can read a manifest
   * (0.0.57+) and `launcher` when it cannot.
   */
  bundleStyle?: 'executable' | 'launcher'

  /** Enable hot reload (dev mode) */
  hotReload?: boolean

  /** Enable dev tools */
  devTools?: boolean

  /** Path to Craft binary (auto-detected if not specified) */
  craftPath?: string

  /** macOS webview and native bridge without Craft's separate scripting engine. */
  runtimeProfile?: 'full' | 'webview'

  /** Privileged Craft desktop capabilities allowed for packaged apps (e.g. `['clipboard', 'fs', 'shortcuts']`). */
  capabilities?: string[]

  /** Canonical filesystem root directories allowed for Craft `fs` operations. */
  fsRoots?: string[]

  /** Additional environment variables */
  env?: Record<string, string>

  /** Optional local Bun backend. Default export handles API requests; null means 404.
   * Compiled once with the runtime; no installed Bun or development server needed.
   * Currently supported on macOS. Paths resolve from the build working directory.
   */
  backend?: { entry: string, maxRequestBodySize?: number }

  /** Template context passed to the stx renderer. */
  context?: Record<string, unknown>

  /** Verbose output */
  verbose?: boolean
}

export interface NativeBuildResult {
  success: boolean
  target: NativeTarget
  format: NativeFormat
  outputPath?: string
  error?: string
  duration?: number
}

/**
 * Build an stx template into a native application
 */
export async function buildNative(config: NativeBuildConfig): Promise<NativeBuildResult> {
  if (config.window?.cornerRadius !== undefined && (!Number.isFinite(config.window.cornerRadius) || config.window.cornerRadius < 0 || config.window.cornerRadius > 128))
    throw new Error('Native window cornerRadius must be between 0 and 128')
  if (config.window?.vibrancy !== undefined && !NATIVE_WINDOW_VIBRANCY_VALUES.has(config.window.vibrancy))
    throw new Error(`Unsupported native window vibrancy: ${String(config.window.vibrancy)}`)
  if (config.capabilities !== undefined && (!Array.isArray(config.capabilities) || config.capabilities.some(cap => typeof cap !== 'string' || !cap.trim())))
    throw new Error('Native capabilities must be an array of non-empty strings')
  if (config.fsRoots !== undefined && (!Array.isArray(config.fsRoots) || config.fsRoots.some(root => typeof root !== 'string' || !root || root.includes('\0'))))
    throw new Error('Native fsRoots must be an array of valid paths')
  const startTime = Date.now()

  try {
    // Validate input
    if (!await Bun.file(config.input).exists()) {
      return {
        success: false,
        target: config.target || detectPlatform(),
        format: config.format || 'app',
        error: `Input file not found: ${config.input}`,
      }
    }

    // Determine target platform
    const target = config.target || detectPlatform()
    const format = config.format || getDefaultFormat(target)

    if (config.backend && target !== 'macos')
      throw new Error('Native backend bundles currently support macOS only.')
    if (config.backend && !existsSync(resolve(config.backend.entry)))
      throw new Error(`Native backend not found: ${config.backend.entry}`)

    // Setup output directory
    const outputDir = config.output || join(process.cwd(), 'dist', 'native')
    if (!existsSync(outputDir)) {
      mkdirSync(outputDir, { recursive: true })
    }

    // Compile the stx template. This used to read the file as raw text and
    // hand it straight to Craft, so every directive, component and
    // `<script server>` block shipped verbatim into the app — `build:native`
    // only ever worked for templates that were already plain HTML.
    // Native builds use the same project component packages, directives and
    // directory resolution as serve. Rendering with defaults drops installed
    // controls before the client bundler ever loads the project config.
    const projectConfig = await loadStxConfig(process.cwd())
    let html = await renderTemplate(config.input, {
      context: config.context,
      options: { ...projectConfig, isDev: false },
      injectCSS: true,
    })

    // Inject Craft bridge
    html = injectCraftBridge(html, { debug: config.verbose })

    // Process Craft components
    html = processCraftComponents(html)

    // Inject component styles if not present
    if (!html.includes('craft-component-styles')) {
      if (html.includes('</head>')) {
        html = insertBeforeHeadClose(html, CRAFT_COMPONENT_STYLES)
      }
    }

    // Extract app name from config or filename
    const appName = config.name || basename(config.input, '.stx')
    const appVersion = config.version || '1.0.0'

    // Find Craft binary
    let craftPath = config.craftPath || findCraftBinary(config.runtimeProfile)
    if (!craftPath) {
      return {
        success: false,
        target,
        format,
        error: 'Craft native binary not found on PATH. Run pantry install craft, or specify craftPath for framework development.',
      }
    }

    if (config.runtimeProfile === 'webview') {
      if (target !== 'macos')
        throw new Error('The webview runtime profile is currently available on macOS only.')
      const probe = Bun.spawnSync([craftPath, '--runtime-profile'], { stdout: 'pipe', stderr: 'pipe', timeout: 10_000 })
      if (probe.exitCode !== 0 || probe.stdout.toString().trim() !== 'webview')
        throw new Error('The requested Craft webview runtime is unavailable. Upgrade Craft with Pantry before building.')
    }

    // A PATH command can be a Pantry activation launcher. Resolve its provider
    // before relocation: a launcher keeps installation-relative paths and is
    // not a native payload that can be copied into a standalone app.
    craftPath = resolveCraftExecutablePath(config.craftPath, config.runtimeProfile)

    if (config.verbose) {
      console.log(`📦 Building native app for ${target}...`)
      console.log(`   Input: ${config.input}`)
      console.log(`   Output: ${outputDir}`)
      console.log(`   Craft: ${craftPath}`)
    }

    // Build based on target platform
    let result: NativeBuildResult

    switch (target) {
      case 'macos':
        result = await buildMacOS(html, appName, appVersion, outputDir, format, config, craftPath)
        break
      case 'windows':
        result = await buildWindows(html, appName, appVersion, outputDir, format, config, craftPath)
        break
      case 'linux':
        result = await buildLinux(html, appName, appVersion, outputDir, format, config, craftPath)
        break
      case 'ios':
        result = await buildIOS(html, appName, appVersion, outputDir, config, craftPath)
        break
      case 'android':
        result = await buildAndroid(html, appName, appVersion, outputDir, config, craftPath)
        break
      default:
        result = {
          success: false,
          target,
          format,
          error: `Unsupported target: ${target}`,
        }
    }

    result.duration = Date.now() - startTime
    return result
  }
  catch (error) {
    return {
      success: false,
      target: config.target || detectPlatform(),
      format: config.format || 'app',
      error: (error as Error).message,
      duration: Date.now() - startTime,
    }
  }
}

/**
 * Build for macOS
 */
async function buildMacOS(
  html: string,
  appName: string,
  appVersion: string,
  outputDir: string,
  format: NativeFormat,
  config: NativeBuildConfig,
  craftPath: string,
): Promise<NativeBuildResult> {
  const bundleId = config.bundleId || `com.stx.${appName.toLowerCase().replace(/[^a-z0-9]/g, '')}`

  // Create app bundle
  const appBundlePath = join(outputDir, `${appName}.app`)
  const contentsDir = join(appBundlePath, 'Contents')
  const macOSDir = join(contentsDir, 'MacOS')
  const resourcesDir = join(contentsDir, 'Resources')

  // Never retain a launcher, manifest or signature from an earlier bundle shape.
  rmSync(appBundlePath, { recursive: true, force: true })
  mkdirSync(macOSDir, { recursive: true })
  mkdirSync(resourcesDir, { recursive: true })

  // Write HTML to resources
  const htmlPath = join(resourcesDir, 'index.html')
  await Bun.write(htmlPath, html)

  // Write sidebar config to resources if enabled
  let sidebarConfigPath = ''
  if (config.sidebar?.enabled && config.sidebar?.config) {
    sidebarConfigPath = join(resourcesDir, 'sidebar-config.json')
    await Bun.write(sidebarConfigPath, JSON.stringify(config.sidebar.config))
  }

  // Create launcher script that uses Craft
  const sidebarFlags = config.sidebar?.enabled
    ? `--native-sidebar --sidebar-width ${config.sidebar?.width || 240} --sidebar-config "$(cat "$RESOURCES/sidebar-config.json")"`
    : ''

  const menubarOnly = config.menubarOnly ?? config.systemTray
  const style = config.bundleStyle || (await supportsBundleManifest(craftPath) ? 'executable' : 'launcher')

  if (config.backend) {
    if (!await supportsNativeBackendHost(craftPath))
      throw new Error('This Craft runtime does not support bundled backends. Upgrade Craft before building this app.')
    copyFileSync(craftPath, join(macOSDir, appName))
    chmodSync(join(macOSDir, appName), 0o755)
    const scratch = createTempDir('native-backend')
    try {
      const entry = join(scratch, 'launcher.ts')
      const runtime = join(import.meta.dir, 'native-backend' + (import.meta.path.endsWith('.ts') ? '.ts' : '.js'))
      await Bun.write(entry, `import { runNativeBackend } from ${JSON.stringify(runtime)}
import * as backend from ${JSON.stringify(resolve(config.backend.entry))}
await runNativeBackend({ html: ${JSON.stringify(html)}, fetch: backend.default, shutdown: Reflect.get(backend, "shutdown"),
  maxRequestBodySize: ${config.backend.maxRequestBodySize ?? 32 * 1024 * 1024} })
`)
      const compiled = Bun.spawn([process.execPath, 'build', entry, '--compile', '--minify',
        '--no-compile-autoload-bunfig', '--no-compile-autoload-dotenv',
        '--outfile', join(macOSDir, 'stx-backend')], { stdout: 'pipe', stderr: 'pipe' })
      const [stdout, stderr, code] = await Promise.all([
        new Response(compiled.stdout).text(), new Response(compiled.stderr).text(), compiled.exited,
      ])
      if (code !== 0) throw new Error(`Native backend compilation failed: ${stdout}\n${stderr}`)
    }
    finally { removeTempDir(scratch) }
    await Bun.write(join(resourcesDir, 'craft.json'), `${JSON.stringify({
      backend: { executable: 'stx-backend' },
      runtimeProfile: config.runtimeProfile || 'full',
      title: config.window?.title || appName,
      appName,
      width: config.window?.width || 1200,
      height: config.window?.height || 800,
      devTools: Boolean(config.devTools),
      frameless: Boolean(config.window?.frameless),
      transparent: Boolean(config.window?.transparent),
      cornerRadius: config.window?.cornerRadius ?? 0,
      ...(config.window?.webWindowMaterial ? { webWindowMaterial: true } : {}),
      ...(config.window?.vibrancy ? { vibrancy: config.window.vibrancy } : {}),
      alwaysOnTop: Boolean(config.window?.alwaysOnTop),
      resizable: config.window?.resizable !== false,
      hideDockIcon: Boolean(config.hideDockIcon),
      headless: Boolean(config.window?.startHidden),
      ...(config.capabilities?.length ? { capabilities: config.capabilities } : {}),
      ...(config.fsRoots?.length ? { fsRoots: config.fsRoots } : {}),
      ...(config.trayPopover ? { trayPopover: true } : menubarOnly ? { menubarOnly: true } : config.systemTray ? { systemTray: true } : {}),
    }, null, 2)}\n`)
  }
  else if (style === 'executable') {
    // Craft *is* the executable. It reads `Resources/craft.json` beside it and
    // configures itself, so the bundle contains exactly one program.
    //
    // The alternative — a shell script as CFBundleExecutable that re-execs
    // craft with flags — costs a process on every launch and is rejected by
    // the Mac App Store outright, because CFBundleExecutable has to be a
    // Mach-O image. It is kept only for older runtimes that cannot read a
    // manifest.
    const executablePath = join(macOSDir, appName)
    copyFileSync(craftPath, executablePath)
    chmodSync(executablePath, 0o755)

    const manifest: Record<string, unknown> = {
      html: 'index.html',
      title: config.window?.title || appName,
      width: config.window?.width || 1200,
      height: config.window?.height || 800,
      devTools: Boolean(config.devTools),
    }
    if (config.trayPopover) manifest.trayPopover = true
    else if (menubarOnly) manifest.menubarOnly = true
    else if (config.systemTray) manifest.systemTray = true
    if (config.window?.frameless) manifest.frameless = true
    if (config.window?.transparent) manifest.transparent = true
    if (config.window?.cornerRadius) manifest.cornerRadius = config.window.cornerRadius
    if (config.window?.webWindowMaterial) manifest.webWindowMaterial = true
    if (config.window?.vibrancy) manifest.vibrancy = config.window.vibrancy
    if (config.window?.alwaysOnTop) manifest.alwaysOnTop = true
    if (config.window?.resizable === false) manifest.resizable = false
    if (config.hideDockIcon) manifest.hideDockIcon = true
    if (config.window?.startHidden) manifest.headless = true
    if (config.capabilities?.length) manifest.capabilities = config.capabilities
    if (config.fsRoots?.length) manifest.fsRoots = config.fsRoots

    await Bun.write(join(resourcesDir, 'craft.json'), `${JSON.stringify(manifest, null, 2)}\n`)
  }
  else {
    // Legacy shape: a launcher script next to a bundled runtime.
    const craftBinaryDest = join(macOSDir, 'craft')
    copyFileSync(craftPath, craftBinaryDest)
    chmodSync(craftBinaryDest, 0o755)

    const sidebarFlags = config.sidebar?.enabled
      ? `--native-sidebar --sidebar-width ${config.sidebar?.width || 240} --sidebar-config "$(cat "$RESOURCES/sidebar-config.json")"`
      : ''

    const launcherFlags = [
      `--title "${config.window?.title || appName}"`,
      `--width ${config.window?.width || 1200}`,
      `--height ${config.window?.height || 800}`,
      config.trayPopover ? '--tray-popover' : menubarOnly ? '--menubar-only' : (config.systemTray ? '--system-tray' : ''),
      config.devTools ? '' : '--no-devtools',
      config.window?.frameless ? '--frameless' : '',
      config.window?.transparent ? '--transparent' : '',
      config.window?.cornerRadius ? `--corner-radius ${config.window.cornerRadius}` : '',
      config.window?.vibrancy ? `--vibrancy ${config.window.vibrancy}` : (config.window?.webWindowMaterial ? '--web-window-material' : ''),
      config.window?.alwaysOnTop ? '--always-on-top' : '',
      config.window?.resizable === false ? '--no-resize' : '',
      config.hideDockIcon ? '--hide-dock-icon' : '',
      config.window?.startHidden ? '--headless' : '',
      config.capabilities?.length ? `--capabilities "${config.capabilities.join(',')}"` : '',
      ...(config.fsRoots?.length ? config.fsRoots.map(root => `--fs-root "${root}"`) : []),
      sidebarFlags,
    ].filter(Boolean)

    const launcherScript = `#!/bin/bash
set -euo pipefail
DIR="$( cd "$( dirname "\${BASH_SOURCE[0]}" )" && pwd )"
RESOURCES="$DIR/../Resources"
exec "$DIR/craft" --html-file "$RESOURCES/index.html" \\
  ${launcherFlags.join(' \\\n  ')}
`
    const launcherPath = join(macOSDir, appName)
    await Bun.write(launcherPath, launcherScript)
    chmodSync(launcherPath, 0o755)
  }

  // Copy icon if provided. Must precede the plist so `CFBundleIconFile` is
  // only declared when the file is actually there — a dangling reference
  // makes Finder fall back to the generic icon with no diagnostic.
  const hasIcon = Boolean(config.icon && await Bun.file(config.icon).exists())
  if (hasIcon) {
    copyFileSync(config.icon!, join(resourcesDir, 'AppIcon.icns'))
  }

  const plistEntries: Record<string, PlistValue> = {
    CFBundleInfoDictionaryVersion: '6.0',
    CFBundleExecutable: appName,
    CFBundleIdentifier: bundleId,
    CFBundleName: appName,
    CFBundleDisplayName: appName,
    CFBundleShortVersionString: appVersion,
    CFBundleVersion: appVersion,
    CFBundlePackageType: 'APPL',
    CFBundleSignature: '????',
    LSMinimumSystemVersion: config.minimumSystemVersion || '13.0',
    NSHighResolutionCapable: true,
    NSSupportsAutomaticGraphicsSwitching: true,
    LSUIElement: config.hideDockIcon || config.trayPopover || (config.menubarOnly ?? Boolean(config.systemTray)),
    ...(hasIcon ? { CFBundleIconFile: 'AppIcon' } : {}),
    ...(config.category ? { LSApplicationCategoryType: config.category } : {}),
    ...(config.copyright ? { NSHumanReadableCopyright: config.copyright } : {}),
    // Last, so an app can override any of the above — including the usage
    // description strings macOS requires for permission-gated APIs.
    ...(config.infoPlist || {}),
  }

  await Bun.write(join(contentsDir, 'Info.plist'), renderInfoPlist(plistEntries))

  // The copied runtime's linker signature identifies Craft and does not bind
  // this app's Info.plist. Sign after assembly so macOS permission services
  // see the application identity. Release tooling can replace this development
  // signature with the developer's distribution identity afterward.
  await signMacOSBundle(appBundlePath, config.backend
    ? [join(macOSDir, 'stx-backend')]
    : style === 'launcher' ? [join(macOSDir, 'craft')] : [], config.macosSigning)

  // Create DMG if requested
  if (format === 'dmg') {
    const dmgPath = join(outputDir, `${appName}-${appVersion}.dmg`)
    const dmgResult = await createDMG(appBundlePath, dmgPath, appName)
    if (!dmgResult.success) {
      return { success: false, target: 'macos', format: 'dmg', error: dmgResult.error }
    }
    return { success: true, target: 'macos', format: 'dmg', outputPath: dmgPath }
  }

  return { success: true, target: 'macos', format: 'app', outputPath: appBundlePath }
}

/**
 * Whether this Craft build reads `Resources/craft.json`.
 *
 * Support arrived in 0.0.57. An older runtime handed the manifest shape would
 * open a default window with no content and no error, so the shape is chosen
 * from what the binary can actually do rather than assumed.
 */
async function supportsNativeBackendHost(craftPath: string): Promise<boolean> {
  const child = Bun.spawn([craftPath, '--capabilities'], { stdout: 'pipe', stderr: 'pipe' })
  const timer = setTimeout(() => child.kill(), 5000)
  try {
    const [stdout, stderr, code] = await Promise.all([
      new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited,
    ])
    if (code !== 0) return false
    return JSON.parse(`${stdout}${stderr}`.trim()).bundleBackend === true
  }
  catch { return false }
  finally { clearTimeout(timer) }
}

async function supportsBundleManifest(craftPath: string): Promise<boolean> {
  try {
    // Both streams: Craft prints `--version` through its log facility, which
    // goes to stderr. A version probe should not care which stream a tool
    // picked, and reading only stdout silently reported "no manifest support"
    // for every Craft that has it.
    const proc = Bun.spawn([craftPath, '--version'], { stdout: 'pipe', stderr: 'pipe' })
    const [stdout, stderr] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
    ])
    await proc.exited
    const out = `${stdout}\n${stderr}`

    const version = out.match(/(\d+)\.(\d+)\.(\d+)/)
    if (!version) return false
    const [major, minor, patch] = version.slice(1).map(Number)
    if (major > 0 || minor > 0) return true
    return patch >= 57
  }
  catch {
    return false
  }
}

/**
 * Build for Windows
 */
async function buildWindows(
  html: string,
  appName: string,
  appVersion: string,
  outputDir: string,
  format: NativeFormat,
  config: NativeBuildConfig,
  craftPath: string,
): Promise<NativeBuildResult> {
  const appDir = join(outputDir, appName)
  mkdirSync(appDir, { recursive: true })

  // Write HTML
  const htmlPath = join(appDir, 'index.html')
  await Bun.write(htmlPath, html)

  // Ship the runtime alongside the app, and launch that copy — the build
  // machine's Craft path means nothing on the user's machine.
  copyFileSync(craftPath, join(appDir, 'craft.exe'))

  // Create batch launcher
  const launcherBat = `@echo off
set DIR=%~dp0
"%DIR%craft.exe" --html-file "%DIR%index.html" ^
  --title "${config.window?.title || appName}" ^
  --width ${config.window?.width || 1200} ^
  --height ${config.window?.height || 800} ^
  ${config.systemTray ? '--system-tray' : ''} ^
  ${config.devTools ? '' : '--no-devtools'}
`
  await Bun.write(join(appDir, `${appName}.bat`), launcherBat)

  // Create ZIP if requested
  if (format === 'zip') {
    const zipPath = join(outputDir, `${appName}-${appVersion}-windows.zip`)
    const zipResult = await createZip(appDir, zipPath)
    if (!zipResult.success) {
      return { success: false, target: 'windows', format: 'zip', error: zipResult.error }
    }
    return { success: true, target: 'windows', format: 'zip', outputPath: zipPath }
  }

  return { success: true, target: 'windows', format: 'app', outputPath: appDir }
}

/**
 * Build for Linux
 */
async function buildLinux(
  html: string,
  appName: string,
  appVersion: string,
  outputDir: string,
  format: NativeFormat,
  config: NativeBuildConfig,
  craftPath: string,
): Promise<NativeBuildResult> {
  const appDir = join(outputDir, appName)
  mkdirSync(appDir, { recursive: true })

  // Write HTML
  const htmlPath = join(appDir, 'index.html')
  await Bun.write(htmlPath, html)

  // Ship the runtime alongside the app, and launch that copy — the build
  // machine's Craft path means nothing on the user's machine.
  const craftDest = join(appDir, 'craft')
  copyFileSync(craftPath, craftDest)
  chmodSync(craftDest, 0o755)

  // Create launcher script
  const launcherScript = `#!/bin/bash
set -euo pipefail
DIR="$( cd "$( dirname "\${BASH_SOURCE[0]}" )" && pwd )"
exec "$DIR/craft" --html-file "$DIR/index.html" \\
  --title "${config.window?.title || appName}" \\
  --width ${config.window?.width || 1200} \\
  --height ${config.window?.height || 800} \\
  ${config.systemTray ? '--system-tray' : ''} \\
  ${config.devTools ? '' : '--no-devtools'}
`
  const launcherPath = join(appDir, appName.toLowerCase())
  await Bun.write(launcherPath, launcherScript)
  chmodSync(launcherPath, 0o755)

  // Create .desktop file
  const desktopFile = `[Desktop Entry]
Type=Application
Name=${appName}
Exec=${launcherPath}
Terminal=false
Categories=Utility;
`
  await Bun.write(join(appDir, `${appName.toLowerCase()}.desktop`), desktopFile)

  // Create DEB if requested
  if (format === 'deb') {
    const debPath = join(outputDir, `${appName.toLowerCase()}_${appVersion}_amd64.deb`)
    const debResult = await createDEB(appDir, debPath, appName, appVersion, config)
    if (!debResult.success) {
      return { success: false, target: 'linux', format: 'deb', error: debResult.error }
    }
    return { success: true, target: 'linux', format: 'deb', outputPath: debPath }
  }

  // Create AppImage if requested
  if (format === 'appimage') {
    const appImagePath = join(outputDir, `${appName}-${appVersion}-x86_64.AppImage`)
    const appImageResult = await createAppImage(appDir, appImagePath, appName, config)
    if (!appImageResult.success) {
      return { success: false, target: 'linux', format: 'appimage', error: appImageResult.error }
    }
    return { success: true, target: 'linux', format: 'appimage', outputPath: appImagePath }
  }

  return { success: true, target: 'linux', format: 'app', outputPath: appDir }
}

/**
 * Build for iOS (placeholder - requires Xcode)
 */
async function buildIOS(
  _html: string,
  appName: string,
  _appVersion: string,
  _outputDir: string,
  _config: NativeBuildConfig,
  _craftPath: string,
): Promise<NativeBuildResult> {
  return {
    success: false,
    target: 'ios',
    format: 'ipa',
    error: `iOS build requires Xcode and additional setup. Use 'stx init:ios ${appName}' to create an iOS project.`,
  }
}

/**
 * Build for Android (placeholder - requires Android SDK)
 */
async function buildAndroid(
  _html: string,
  appName: string,
  _appVersion: string,
  _outputDir: string,
  _config: NativeBuildConfig,
  _craftPath: string,
): Promise<NativeBuildResult> {
  return {
    success: false,
    target: 'android',
    format: 'apk',
    error: `Android build requires Android SDK and additional setup. Use 'stx init:android ${appName}' to create an Android project.`,
  }
}

/**
 * Use the Pantry runtime on PATH, with an explicit development override.
 * A nearby source checkout must never silently replace an installed release.
 */
export function findCraftBinary(profile: 'full' | 'webview' = 'full'): string | null {
  const explicit = process.env.CRAFT_BIN
  if (explicit) {
    if (!existsSync(explicit)) throw new Error(`CRAFT_BIN points to a missing file: ${explicit}`)
    return explicit
  }
  return Bun.which(profile === 'webview' ? 'craft-webview' : 'craft', { PATH: process.env.PATH ?? '', cwd: process.cwd() })
}

/**
 * Detect current platform
 */
function detectPlatform(): NativeTarget {
  switch (osPlatform()) {
    case 'darwin':
      return 'macos'
    case 'win32':
      return 'windows'
    default:
      return 'linux'
  }
}

/**
 * Get default format for platform
 */
function getDefaultFormat(target: NativeTarget): NativeFormat {
  switch (target) {
    case 'macos':
      return 'app'
    case 'windows':
      return 'zip'
    case 'linux':
      return 'appimage'
    case 'ios':
      return 'ipa'
    case 'android':
      return 'apk'
    default:
      return 'app'
  }
}

/**
 * Create macOS DMG
 */
async function createDMG(
  appBundlePath: string,
  outputPath: string,
  volumeName: string,
): Promise<{ success: boolean; error?: string }> {
  return createDiskImage({ appBundlePath, outputPath, volumeName })
}

/**
 * Create ZIP archive
 */
async function createZip(
  sourceDir: string,
  outputPath: string,
): Promise<{ success: boolean; error?: string }> {
  return new Promise((resolve) => {
    const proc = spawn('zip', ['-r', outputPath, '.'], { cwd: sourceDir })

    proc.on('close', (code) => {
      if (code === 0) {
        resolve({ success: true })
      }
      else {
        resolve({ success: false, error: `zip exited with code ${code}` })
      }
    })

    proc.on('error', (err) => {
      resolve({ success: false, error: err.message })
    })
  })
}

/**
 * Create Linux DEB package
 */
async function createDEB(
  appDir: string,
  outputPath: string,
  appName: string,
  appVersion: string,
  config: NativeBuildConfig,
): Promise<{ success: boolean; error?: string }> {
  return new Promise((resolve) => {
    // Removed on every path out, and on exit or interrupt if none is reached.
    // The package root is a subdirectory: mkdtemp's 0700 is not a mode
    // dpkg-deb should copy into the package.
    const scratch = createTempDir('deb')
    try {
      const tempDir = join(scratch, 'pkg')
      const debianDir = join(tempDir, 'DEBIAN')
      const binDir = join(tempDir, 'usr', 'bin')
      const shareDir = join(tempDir, 'usr', 'share', 'applications')
      const dataDir = join(tempDir, 'usr', 'share', appName.toLowerCase())

      mkdirSync(debianDir, { recursive: true })
      mkdirSync(binDir, { recursive: true })
      mkdirSync(shareDir, { recursive: true })
      mkdirSync(dataDir, { recursive: true })

      // Copy app files
      const files = require('fs').readdirSync(appDir)
      for (const file of files) {
        copyFileSync(join(appDir, file), join(dataDir, file))
      }

      // Create launcher
      const launcherScript = `#!/bin/bash\nexec /usr/share/${appName.toLowerCase()}/${appName.toLowerCase()} "$@"`
      require('fs').writeFileSync(join(binDir, appName.toLowerCase()), launcherScript)
      chmodSync(join(binDir, appName.toLowerCase()), 0o755)

      // Create control file
      const control = `Package: ${appName.toLowerCase()}
Version: ${appVersion}
Section: utils
Priority: optional
Architecture: amd64
Depends: libgtk-3-0, libwebkit2gtk-4.0-37
Maintainer: ${config.author || 'Unknown'}
Description: ${config.description || appName}
`
      require('fs').writeFileSync(join(debianDir, 'control'), control)

      // Build DEB
      const proc = spawn('dpkg-deb', ['--build', tempDir, outputPath])

      proc.on('close', (code) => {
        removeTempDir(scratch)

        if (code === 0) {
          resolve({ success: true })
        }
        else {
          resolve({ success: false, error: `dpkg-deb exited with code ${code}` })
        }
      })

      proc.on('error', (err) => {
        removeTempDir(scratch)
        resolve({ success: false, error: err.message })
      })
    }
    catch (error) {
      removeTempDir(scratch)
      resolve({ success: false, error: (error as Error).message })
    }
  })
}

/**
 * Create Linux AppImage
 */
async function createAppImage(
  appDir: string,
  outputPath: string,
  appName: string,
  config: NativeBuildConfig,
): Promise<{ success: boolean; error?: string }> {
  return new Promise((resolve) => {
    // Removed on every path out, and on exit or interrupt if none is reached.
    const tempDir = createTempDir('appimage')
    try {
      const appDirPath = join(tempDir, `${appName}.AppDir`)
      const usrDir = join(appDirPath, 'usr')
      const binDir = join(usrDir, 'bin')
      const shareDir = join(usrDir, 'share')

      mkdirSync(binDir, { recursive: true })
      mkdirSync(shareDir, { recursive: true })

      // Copy app files
      const dataDir = join(shareDir, appName.toLowerCase())
      mkdirSync(dataDir, { recursive: true })
      const files = require('fs').readdirSync(appDir)
      for (const file of files) {
        copyFileSync(join(appDir, file), join(dataDir, file))
      }

      // Create AppRun
      const appRun = `#!/bin/bash
SELF=$(readlink -f "$0")
HERE=\${SELF%/*}
export PATH="\${HERE}/usr/bin:\${PATH}"
exec "\${HERE}/usr/share/${appName.toLowerCase()}/${appName.toLowerCase()}" "$@"
`
      require('fs').writeFileSync(join(appDirPath, 'AppRun'), appRun)
      chmodSync(join(appDirPath, 'AppRun'), 0o755)

      // Create .desktop file
      const desktop = `[Desktop Entry]
Type=Application
Name=${appName}
Exec=${appName.toLowerCase()}
Terminal=false
Categories=Utility;
Icon=${appName.toLowerCase()}
`
      require('fs').writeFileSync(join(appDirPath, `${appName.toLowerCase()}.desktop`), desktop)

      // Create placeholder icon
      const placeholderPng = Buffer.from([
        0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
        0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
        0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53, 0xde, 0x00, 0x00, 0x00,
        0x0c, 0x49, 0x44, 0x41, 0x54, 0x08, 0xd7, 0x63, 0xf8, 0xff, 0xff, 0x3f,
        0x00, 0x05, 0xfe, 0x02, 0xfe, 0xdc, 0xcc, 0x59, 0xe7, 0x00, 0x00, 0x00,
        0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
      ])
      require('fs').writeFileSync(join(appDirPath, `${appName.toLowerCase()}.png`), placeholderPng)

      // Copy icon if provided
      if (config.icon && existsSync(config.icon)) {
        copyFileSync(config.icon, join(appDirPath, `${appName.toLowerCase()}.png`))
      }

      // Build AppImage
      const proc = spawn('appimagetool', [appDirPath, outputPath], {
        env: { ...process.env, ARCH: 'x86_64' },
      })

      proc.on('close', (code) => {
        removeTempDir(tempDir)

        if (code === 0) {
          chmodSync(outputPath, 0o755)
          resolve({ success: true })
        }
        else {
          resolve({
            success: false,
            error: `appimagetool exited with code ${code}. Install from https://appimage.github.io/appimagetool/`,
          })
        }
      })

      proc.on('error', (err) => {
        removeTempDir(tempDir)
        resolve({ success: false, error: `appimagetool not found: ${err.message}` })
      })
    }
    catch (error) {
      removeTempDir(tempDir)
      resolve({ success: false, error: (error as Error).message })
    }
  })
}

/**
 * Get available targets for current platform
 */
export function getAvailableTargets(): NativeTarget[] {
  const current = detectPlatform()
  // Can only build for current platform without cross-compilation tools
  return [current]
}

/**
 * Get available formats for a target
 */
export function getAvailableFormats(target: NativeTarget): NativeFormat[] {
  switch (target) {
    case 'macos':
      return ['app', 'dmg', 'pkg']
    case 'windows':
      return ['app', 'zip', 'msi']
    case 'linux':
      return ['app', 'deb', 'rpm', 'appimage']
    case 'ios':
      return ['ipa']
    case 'android':
      return ['apk']
    default:
      return ['app']
  }
}

const nativeBuild: {
  buildNative: typeof buildNative
  getAvailableTargets: typeof getAvailableTargets
  getAvailableFormats: typeof getAvailableFormats
  detectPlatform: typeof detectPlatform
} = {
  buildNative,
  getAvailableTargets,
  getAvailableFormats,
  detectPlatform,
}

export default nativeBuild
