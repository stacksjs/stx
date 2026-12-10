/**
 * Self-updating apps.
 *
 * Craft owns the mechanics — fetch a manifest, verify the download by SHA-256
 * (and signature when one is configured), swap the app bundle. This module
 * re-exports that and adds the piece every app repeats: pointing it at GitHub
 * Releases.
 *
 * @example
 * ```typescript
 * import { createGitHubUpdater } from '@stacksjs/stx/desktop'
 *
 * const updater = createGitHubUpdater({
 *   repository: 'stacksjs/barista',
 *   currentVersion: '0.1.0',
 *   appPath: '/Applications/Barista.app',
 * })
 *
 * const update = await updater.checkForUpdates()
 * ```
 */
import type { BundleIdentity, BundleTrustPolicy, BundleTrustResult, UpdateManifest, UpdateProgress, UpdaterConfig } from 'craft-native'
import process from 'node:process'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { spawn } from 'node:child_process'
import { AutoUpdater, canReplaceBundle, clearQuarantine, extractBundle, generateUpdateManifest, readBundleIdentity, swapBundle, verifyBundleTrust } from 'craft-native'

export { AutoUpdater, generateUpdateManifest }

// The macOS bundle primitives, forwarded so an app never has to reach past
// `@stacksjs/desktop` into Craft for the half of self-updating that is file
// operations rather than HTTP.
export { canReplaceBundle, clearQuarantine, extractBundle, readBundleIdentity, swapBundle, verifyBundleTrust }
export type { BundleIdentity, BundleTrustPolicy, BundleTrustResult }
export type { PlatformUpdate, UpdateManifest, UpdaterConfig, UpdaterEvent, UpdateProgress } from 'craft-native'

/** Manifest asset name an app publishes alongside its release artifacts. */
export const UPDATE_MANIFEST_ASSET = 'update.json'

export interface GitHubUpdaterOptions extends Omit<UpdaterConfig, 'updateUrl'> {
  /** `owner/repo`, e.g. `stacksjs/barista` */
  repository: string
  /**
   * Manifest asset name in the release. Defaults to `update.json`.
   * Must match what the build attached.
   */
  manifestAsset?: string
  /**
   * Explicitly allow manifests without a PEM signature (e.g. when macOS
   * Developer ID signing, notarization and SHA-256 verification are used).
   * Defaults to `!publicKeyPem`.
   */
  allowUnsignedUpdates?: boolean
}

/**
 * URL of an asset on the repository's newest release.
 *
 * GitHub resolves `releases/latest/download/<asset>` to whichever release is
 * currently latest, so this stays correct without the app knowing any version.
 */
export function githubLatestAssetUrl(repository: string, asset: string): string {
  return `https://github.com/${repository}/releases/latest/download/${asset}`
}

/**
 * URL of an asset on a specific release tag. Used when building a manifest,
 * where the download has to point at the version being released rather than
 * at whatever is latest.
 */
export function githubReleaseAssetUrl(repository: string, tag: string, asset: string): string {
  return `https://github.com/${repository}/releases/download/${tag}/${asset}`
}

/** Point Craft's updater at a repository's latest GitHub release. */
export function createGitHubUpdater(options: GitHubUpdaterOptions): AutoUpdater {
  const { repository, manifestAsset = UPDATE_MANIFEST_ASSET, allowUnsignedUpdates, ...config } = options

  const updaterConfig = {
    // GitHub releases verify HTTPS, SHA-256 and macOS Developer ID / notarization
    // trust unless the caller also configures an explicit PEM manifest key.
    allowUnsignedUpdates: allowUnsignedUpdates ?? !config.publicKeyPem,
    ...config,
    updateUrl: githubLatestAssetUrl(repository, manifestAsset),
  } as UpdaterConfig

  return new AutoUpdater(updaterConfig)
}

export interface GitHubManifestOptions {
  /** `owner/repo` the release lives in */
  repository: string
  /** Version being released, without a leading `v` */
  version: string
  /** Release tag the assets are attached to. Defaults to `v<version>`. */
  tag?: string
  releaseNotes?: string
  /** Downloadable artifact per platform, as a local path */
  artifacts: {
    darwin?: string
    win32?: string
    linux?: string
  }
}

/**
 * Build the manifest for a GitHub release, hashing each artifact and pointing
 * its URL at the release's own tag.
 */
export function createGitHubUpdateManifest(options: GitHubManifestOptions): UpdateManifest {
  const tag = options.tag ?? `v${options.version}`
  const platforms: Record<string, { path: string, url: string }> = {}

  for (const [platform, path] of Object.entries(options.artifacts)) {
    if (!path)
      continue
    platforms[platform] = {
      path,
      url: githubReleaseAssetUrl(options.repository, tag, path.split('/').pop()!),
    }
  }

  return generateUpdateManifest({
    version: options.version,
    releaseNotes: options.releaseNotes,
    platforms,
  })
}

// =============================================================================
// The running bundle
// =============================================================================

/**
 * The `.app` the current process is running out of, or null outside one.
 *
 * Every self-updating app needs this and every one of them derives it
 * differently — usually as `../../..` from `process.execPath`, which is right
 * for `Foo.app/Contents/MacOS/Foo` and wrong for anything nested deeper.
 *
 * The *outermost* `.app` is the answer, not the nearest one. Apps embed whole
 * bundles inside themselves — XPC services, login items, a Sparkle updater —
 * and a process running from one of those is still part of the app the user
 * launched and installed. Taking the nearest bundle would have such a process
 * replace the fragment it happens to live in and leave the rest of the app at
 * the old version.
 *
 * Returns null for `bun run` in development, rather than pointing the updater
 * at a directory in the source tree.
 */
export function bundlePathForExecutable(execPath: string = process.execPath): string | null {
  const segments = execPath.split('/')
  for (let i = 0; i < segments.length; i++) {
    if (segments[i].endsWith('.app'))
      return segments.slice(0, i + 1).join('/')
  }
  return null
}

/**
 * Team ID of the bundle this process is running from, or null.
 *
 * This is what makes "only install updates from us" a default rather than a
 * configuration step: an app does not have to know or hardcode its own Team
 * ID, because the copy already on disk is signed with it.
 */
export async function runningBundleTeamId(): Promise<string | null> {
  const appPath = bundlePathForExecutable()
  if (!appPath)
    return null
  const identity = await readBundleIdentity(appPath)
  return identity.teamId
}

// =============================================================================
// Relaunching
// =============================================================================

export interface RelaunchOptions {
  /** Bundle to start. Defaults to the bundle this process is running from. */
  appPath?: string
  /**
   * How to stop the copy that is running now.
   *
   * The default ends this process, which is right when the updater runs in
   * the process the user launched. It is wrong for the shape stx desktop apps
   * actually have — a launcher that spawns an agent and a window — where
   * ending the agent leaves the window open on a dead server and the launcher
   * still running. Those apps want {@link quitLauncher}.
   */
  quit?: () => void
  /**
   * Milliseconds to wait before quitting.
   *
   * An update triggered over HTTP has a response to flush; quitting in the
   * same tick means the caller sees a dropped connection and cannot tell a
   * successful install from a crash.
   */
  quitDelayMs?: number
  /** Wait for this old host to exit before opening the replacement. */
  waitForPid?: number
}

/**
 * Quit the launcher that started this process.
 *
 * The stx desktop shape is one binary running as three processes: a launcher,
 * the agent it spawns, and the native window. Only the launcher can bring the
 * other two down, and it is this process's parent — so a `SIGTERM` there is
 * what "quit the app" means from inside the agent.
 */
export function quitLauncher(): void {
  const parent = process.ppid
  // ppid 1 means the parent already exited and launchd adopted us; there is
  // nothing above to signal, so ending this process is the whole app.
  if (parent > 1) {
    try {
      process.kill(parent, 'SIGTERM')
      return
    }
    catch {
      // Parent is gone, or not ours to signal. Fall through.
    }
  }
  process.exit(0)
}

/**
 * Start a fresh copy of the bundle, then stand the current one down.
 *
 * `open -n` rather than executing the binary directly: it goes through
 * LaunchServices, which registers the newly swapped bundle, gives it its own
 * activation and Dock entry, and starts it detached from this process — so
 * the new copy is not a child of the one that is about to exit.
 */
export function relaunchBundle(options: RelaunchOptions = {}): void {
  const appPath = options.appPath ?? bundlePathForExecutable()
  const quit = options.quit ?? (() => process.exit(0))

  if (appPath) {
    // No shell: a bundle path is user-controlled enough (`~/Applications`, a
    // renamed app) that quoting it into `sh -c` is a needless risk.
    // A detached waiter survives shutdown of the backend. Opening first lets
    // the replacement race the old host for global shortcuts and model files.
    const waiting = options.waitForPid && Number.isSafeInteger(options.waitForPid) && options.waitForPid > 1
    const child = waiting
      ? spawn('/bin/sh', ['-c', 'attempt=0; while kill -0 "$1" 2>/dev/null; do attempt=$((attempt + 1)); [ "$attempt" -lt 200 ] || exit 1; sleep 0.1; done; exec /usr/bin/open -n "$2"', 'stx-relaunch', String(options.waitForPid), appPath], { detached: true, stdio: 'ignore' })
      : spawn('/usr/bin/open', ['-n', appPath], { detached: true, stdio: 'ignore' })
    child.unref()
  }

  const delay = options.quitDelayMs ?? 0
  if (delay > 0) {
    const timer = setTimeout(quit, delay)
    // Do not hold the event loop open for it; if the process is otherwise
    // finished, quitting early is the same outcome.
    timer.unref?.()
    return
  }

  quit()
}

// =============================================================================
// Self-updater
// =============================================================================

export interface SelfUpdaterOptions extends Omit<GitHubUpdaterOptions, 'appPath'> {
  /**
   * Bundle to replace. Defaults to the one this process is running from.
   */
  appPath?: string
  /**
   * Require the update to be signed by the same Apple Developer team as the
   * running copy. Defaults to true.
   *
   * Turning this off is only correct when a build genuinely changes teams, and
   * it should be a deliberate, temporary decision: without it the updater will
   * install any notarized bundle, and notarization is available to every Apple
   * developer account there is.
   */
  requireSameTeam?: boolean
}

/**
 * A GitHub-Releases updater for the app that is running, wired to the checks
 * macOS itself performs.
 *
 * Two things it does that a bare {@link AutoUpdater} cannot: it finds its own
 * bundle, and it pins the signing team to whatever signed that bundle. Both
 * are facts about the running app, so neither has to be configured, and an app
 * cannot get them subtly wrong by copying an example.
 */
export async function createSelfUpdater(options: SelfUpdaterOptions): Promise<AutoUpdater> {
  const { appPath, requireSameTeam = true, macos, ...rest } = options

  const bundle = appPath ?? bundlePathForExecutable()
  if (!bundle) {
    throw new Error(
      'createSelfUpdater: this process is not running from an .app bundle, so there is '
      + 'nothing to update. Pass `appPath` explicitly, or skip the updater in development.',
    )
  }

  // An explicit policy wins; otherwise pin to whoever signed the copy on disk.
  const identity = await readBundleIdentity(bundle)
  const teamId = macos?.teamId ?? (requireSameTeam ? identity.teamId ?? undefined : undefined)
  const bundleIdentifier = macos?.bundleIdentifier ?? identity.identifier ?? undefined

  return createGitHubUpdater({
    ...rest,
    appPath: bundle,
    macos: { ...macos, teamId, bundleIdentifier },
    relaunch: options.relaunch ?? (target => relaunchBundle({ appPath: target, quit: quitLauncher, quitDelayMs: 250, waitForPid: process.ppid })),
  })
}

// =============================================================================
// High-level self-update controller (feeds <SettingsUpdateRow> directly)
// =============================================================================

export type SelfUpdateState =
| 'unavailable'
| 'idle'
| 'checking'
| 'current'
| 'available'
| 'downloading'
| 'installing'
| 'installed'
| 'error'

/**
 * Status object directly compatible with `<SettingsUpdateRow :status="..." />`
 * in `@stacksjs/components`.
 */
export interface SelfUpdateStatus {
  currentVersion: string
  state: SelfUpdateState
  selfUpdating: boolean
  reason?: string
  version?: string
  notes?: string
  publishedAt?: string
  progress?: number
  error?: string
  lastCheckedAt?: string
  repository?: string
  teamId?: string | null
}

export interface SelfUpdateControllerOptions {
  /** GitHub `owner/repo`, e.g. `stacksjs/remote-desk`. */
  repository: string
  /** Fallback version when running outside a packaged `.app` bundle. */
  currentVersion: string
  /** Optional display name for diagnostics. */
  appName?: string
  /** Optional custom bundle path (defaults to `bundlePathForExecutable()`). */
  appPath?: string | null
  /** Optional manifest asset name (defaults to `update.json`). */
  manifestAsset?: string
  /** Optional custom fetch implementation (handy in tests). */
  fetchFn?: typeof fetch
}

export interface SelfUpdateController {
  getStatus: () => Promise<SelfUpdateStatus>
  check: () => Promise<SelfUpdateStatus>
  downloadAndInstall: () => Promise<SelfUpdateStatus>
  relaunch: () => Promise<SelfUpdateStatus>
}

/** Compare two semver-like strings (`"0.3.7"` vs `"0.3.6"`). Returns >0 if `a > b`. */
export function compareVersions(a: string, b: string): number {
  const clean = (v: string) => v.trim().replace(/^v/i, '').split('-')[0].split('.').map(n => Number.parseInt(n, 10) || 0)
  const pa = clean(a)
  const pb = clean(b)
  const len = Math.max(pa.length, pb.length, 3)
  for (let i = 0; i < len; i++) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0)
    if (diff !== 0)
      return diff
  }
  return 0
}

function readBundleShortVersion(bundle: string | null, fallback: string): string {
  if (bundle) {
    try {
      const plist = fs.readFileSync(path.join(bundle, 'Contents/Info.plist'), 'utf8')
      const match = plist.match(/<key>CFBundleShortVersionString<\/key>\s*<string>([^<]+)<\/string>/)
      if (match?.[1])
        return match[1].trim()
    }
    catch {}
  }
  return fallback.trim().replace(/^v/i, '') || '0.0.0'
}

/**
 * Stateful self-update controller backed by `@stacksjs/desktop`'s
 * `createSelfUpdater` (Craft AutoUpdater + SHA-256 + Apple Team ID check +
 * atomic bundle swap) when running from a packaged `.app`, and live GitHub
 * release version checking when running from source.
 */
export function createSelfUpdateController(options: SelfUpdateControllerOptions): SelfUpdateController {
  const bundle = options.appPath !== undefined ? options.appPath : bundlePathForExecutable()
  const manifestAsset = options.manifestAsset ?? UPDATE_MANIFEST_ASSET
  const fetchImpl = options.fetchFn ?? fetch

  function nonBundleReason(): string | undefined {
    if (process.platform !== 'darwin')
      return 'In-app bundle replacement is currently available on macOS.'
    if (!bundle)
      return 'Running from source. Install the packaged .app to self-update automatically.'
    if (!canReplaceBundle(bundle))
      return `${path.dirname(bundle)} is not writable by this user, so the app cannot replace itself.`
    return undefined
  }

  let state: SelfUpdateStatus = {
    currentVersion: readBundleShortVersion(bundle, options.currentVersion),
    state: 'idle',
    selfUpdating: !nonBundleReason(),
    reason: nonBundleReason(),
    repository: options.repository,
    teamId: null,
  }

  let updater: AutoUpdater | null = null
  let updaterPromise: Promise<AutoUpdater> | null = null

  async function ensureUpdater(): Promise<AutoUpdater> {
    if (updater)
      return updater
    if (updaterPromise)
      return updaterPromise

    updaterPromise = createSelfUpdater({
      repository: options.repository,
      manifestAsset,
      currentVersion: readBundleShortVersion(bundle, options.currentVersion),
      appPath: bundle ?? undefined,
      autoDownload: false,
      autoInstall: false,
    }).then((instance) => {
      instance.on('download-progress', (progress: UpdateProgress) => {
        if (progress.phase === 'downloading') {
          state = {
            ...state,
            state: 'downloading',
            progress: Math.max(0, Math.min(1, (progress.percent ?? 0) / 100)),
          }
        }
      })
      instance.on('update-downloaded', () => {
        state = { ...state, state: 'installing', progress: 1 }
      })
      instance.on('error', (error: unknown) => {
        state = {
          ...state,
          state: 'error',
          error: error instanceof Error ? error.message : String(error),
        }
      })
      updater = instance
      return instance
    }).catch((error) => {
      updaterPromise = null
      throw error
    })

    return updaterPromise
  }

  async function checkGitHubFallback(currentVersion: string): Promise<SelfUpdateStatus> {
    const checkedAt = new Date().toISOString()
    const reason = nonBundleReason()

    // 1. Try the release update.json manifest first
    try {
      const manifestRes = await fetchImpl(githubLatestAssetUrl(options.repository, manifestAsset), {
        headers: { Accept: 'application/json' },
      })
      if (manifestRes.ok) {
        const manifest = await manifestRes.json() as Partial<UpdateManifest>
        const latest = String(manifest.version || '').trim().replace(/^v/i, '')
        if (latest && compareVersions(latest, currentVersion) > 0) {
          return {
            currentVersion,
            state: 'available',
            selfUpdating: !reason,
            reason,
            version: latest,
            notes: typeof manifest.releaseNotes === 'string' ? manifest.releaseNotes : undefined,
            lastCheckedAt: checkedAt,
            repository: options.repository,
            teamId: state.teamId,
          }
        }
        return {
          currentVersion,
          state: 'current',
          selfUpdating: !reason,
          reason,
          lastCheckedAt: checkedAt,
          repository: options.repository,
          teamId: state.teamId,
        }
      }
    }
    catch {}

    // 2. Fall back to GitHub Releases API for latest tag
    try {
      const apiRes = await fetchImpl(`https://api.github.com/repos/${options.repository}/releases/latest`, {
        headers: {
          'Accept': 'application/vnd.github+json',
          'User-Agent': `${options.appName || options.repository}-updater`,
        },
      })
      if (apiRes.status === 404) {
        return {
          currentVersion,
          state: 'current',
          selfUpdating: !reason,
          reason,
          lastCheckedAt: checkedAt,
          repository: options.repository,
          teamId: state.teamId,
        }
      }
      if (!apiRes.ok) {
        return {
          currentVersion,
          state: 'error',
          selfUpdating: !reason,
          reason,
          error: `GitHub Releases returned HTTP ${apiRes.status}.`,
          lastCheckedAt: checkedAt,
          repository: options.repository,
          teamId: state.teamId,
        }
      }
      const release = await apiRes.json() as { tag_name?: string, body?: string, published_at?: string }
      const latest = String(release.tag_name || '').trim().replace(/^v/i, '')
      if (latest && compareVersions(latest, currentVersion) > 0) {
        return {
          currentVersion,
          state: 'available',
          selfUpdating: !reason,
          reason,
          version: latest,
          notes: typeof release.body === 'string' ? release.body.slice(0, 1200) : undefined,
          publishedAt: release.published_at,
          lastCheckedAt: checkedAt,
          repository: options.repository,
          teamId: state.teamId,
        }
      }
      return {
        currentVersion,
        state: 'current',
        selfUpdating: !reason,
        reason,
        lastCheckedAt: checkedAt,
        repository: options.repository,
        teamId: state.teamId,
      }
    }
    catch (error) {
      return {
        currentVersion,
        state: 'error',
        selfUpdating: !reason,
        reason,
        error: error instanceof Error ? error.message : 'Could not reach GitHub Releases.',
        lastCheckedAt: checkedAt,
        repository: options.repository,
        teamId: state.teamId,
      }
    }
  }

  return {
    async getStatus(): Promise<SelfUpdateStatus> {
      const currentVersion = readBundleShortVersion(bundle, options.currentVersion)
      const reason = nonBundleReason()
      if (bundle && state.teamId === null) {
        try {
          const id = await readBundleIdentity(bundle)
          state = { ...state, teamId: id.teamId }
        }
        catch {}
      }
      state = { ...state, currentVersion, selfUpdating: !reason, reason }
      return { ...state }
    },

    async check(): Promise<SelfUpdateStatus> {
      if (state.state === 'checking' || state.state === 'downloading' || state.state === 'installing')
        return { ...state }

      const currentVersion = readBundleShortVersion(bundle, options.currentVersion)
      const reason = nonBundleReason()
      state = { ...state, currentVersion, state: 'checking', selfUpdating: !reason, reason, error: undefined }

      if (!reason && bundle) {
        try {
          const instance = await ensureUpdater()
          const info = await instance.checkForUpdates()
          const failure = instance.getLastError()
          const checkedAt = new Date().toISOString()
          if (!info && failure) {
            // Fall back to GitHub Releases API if update.json isn't published yet
            state = await checkGitHubFallback(currentVersion)
            return { ...state }
          }
          if (info && compareVersions(info.version, currentVersion) > 0) {
            state = {
              ...state,
              currentVersion,
              state: 'available',
              selfUpdating: true,
              version: info.version,
              notes: info.releaseNotes ?? undefined,
              progress: 0,
              error: undefined,
              lastCheckedAt: checkedAt,
            }
            return { ...state }
          }
          state = {
            ...state,
            currentVersion,
            state: 'current',
            selfUpdating: true,
            error: undefined,
            lastCheckedAt: checkedAt,
          }
          return { ...state }
        }
        catch (error) {
          state = {
            ...state,
            state: 'error',
            error: error instanceof Error ? error.message : String(error),
            lastCheckedAt: new Date().toISOString(),
          }
          return { ...state }
        }
      }

      state = await checkGitHubFallback(currentVersion)
      return { ...state }
    },

    async downloadAndInstall(): Promise<SelfUpdateStatus> {
      const reason = nonBundleReason()
      if (reason || !bundle) {
        state = {
          ...state,
          selfUpdating: false,
          reason: reason ?? 'Not running from a packaged .app bundle.',
          state: 'unavailable',
        }
        return { ...state }
      }

      if (state.state === 'downloading' || state.state === 'installing' || state.state === 'installed')
        return { ...state }

      state = { ...state, state: 'downloading', progress: 0, error: undefined }
      void ensureUpdater().then(async (instance) => {
        await instance.downloadUpdate()
        state = { ...state, state: 'installing', progress: 1 }
        await instance.installUpdate(false)
        state = { ...state, state: 'installed', progress: 1 }
      }).catch((error) => {
        state = {
          ...state,
          state: 'error',
          error: error instanceof Error ? error.message : String(error),
        }
      })

      return { ...state }
    },

    async relaunch(): Promise<SelfUpdateStatus> {
      if (bundle) {
        relaunchBundle({
          appPath: bundle,
          quit: quitLauncher,
          quitDelayMs: 600,
          waitForPid: process.ppid,
        })
      }
      return { ...state }
    },
  }
}
