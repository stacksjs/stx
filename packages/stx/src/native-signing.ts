import { chmodSync, copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/** Bind a bundle's resources and identity to its macOS signature. */
export interface MacOSSigningOptions {
  /** Defaults to ad-hoc signing for local development. */
  identity?: string
  /** App entitlements plist, applied to the main executable only. */
  entitlements?: string
  /** Apple-issued profile authorizing restricted app capabilities. */
  provisioningProfile?: string
  hardenedRuntime?: boolean
}

/** Isolate the plist dictionary before converting its JSON-compatible values. */
export function parseMacOSProfileEntitlements(decoded: Uint8Array): Record<string, unknown> {
  // Profiles also contain certificate data and dates. macOS 15's plutil
  // rejects those JSON-incompatible siblings when extracting directly as JSON.
  const dictionary = Bun.spawnSync(['/usr/bin/plutil', '-extract', 'Entitlements', 'xml1', '-o', '-', '-'], { stdin: decoded })
  if (dictionary.exitCode !== 0) throw new Error(`Could not extract the macOS profile entitlements: ${dictionary.stderr.toString().trim() || dictionary.stdout.toString().trim()}`)
  const json = Bun.spawnSync(['/usr/bin/plutil', '-convert', 'json', '-o', '-', '-'], { stdin: dictionary.stdout })
  if (json.exitCode !== 0) throw new Error(`Could not convert the macOS profile entitlements: ${json.stderr.toString().trim() || json.stdout.toString().trim()}`)
  const entitlements = JSON.parse(json.stdout.toString())
  if (!entitlements || typeof entitlements !== 'object' || Array.isArray(entitlements)) throw new Error('The macOS profile entitlements must be a dictionary.')
  return entitlements
}

/** The embedded profile is a public bundle resource, unlike the private signing input. */
export function embedMacOSProvisioningProfile(source: string, bundle: string): void {
  const embedded = join(bundle, 'Contents', 'embedded.provisionprofile')
  copyFileSync(source, embedded)
  chmodSync(embedded, 0o644)
}

/** An entitlements plist as an object. */
function readEntitlements(path: string): Record<string, unknown> {
  const read = Bun.spawnSync(['/usr/bin/plutil', '-convert', 'json', '-o', '-', path])
  if (read.exitCode !== 0) throw new Error('Could not read the app entitlements plist.')
  return JSON.parse(read.stdout.toString())
}

/** Write an entitlements plist where codesign can read it. */
function writeEntitlements(path: string, entitlements: Record<string, unknown>): string {
  writeFileSync(path, JSON.stringify(entitlements))
  if (Bun.spawnSync(['/usr/bin/plutil', '-convert', 'xml1', path]).exitCode !== 0) throw new Error('Could not generate the app entitlements.')
  return path
}

export async function signMacOSBundle(bundle: string, nestedExecutables: string[] = [], options: MacOSSigningOptions = {}): Promise<void> {
  if (process.platform !== 'darwin') return
  let signingEntitlements = options.entitlements
  let temporary: string | undefined
  try {
    if (options.hardenedRuntime) {
      // The app runs its screens in JavaScriptCore, which the hardened runtime
      // leaves interpreting every line, about three times slower, without this.
      temporary = mkdtempSync(join(tmpdir(), 'stx-entitlements-'))
      const requested = options.entitlements ? readEntitlements(options.entitlements) : {}
      signingEntitlements = writeEntitlements(join(temporary, 'app.plist'), { 'com.apple.security.cs.allow-jit': true, ...requested })
    }
    if (options.provisioningProfile) {
      if (!options.identity || options.identity === '-') throw new Error('A provisioning profile requires a signing identity.')
      const decoded = Bun.spawnSync(['/usr/bin/security', 'cms', '-D', '-i', options.provisioningProfile])
      if (decoded.exitCode !== 0) throw new Error('Could not decode the macOS provisioning profile.')
      const profileEntitlements = parseMacOSProfileEntitlements(decoded.stdout)
      const entitlements = signingEntitlements ? readEntitlements(signingEntitlements) : {}
      // These bind the main executable to the profile. Do not copy unrelated
      // permissions (such as wildcard keychain groups) into the application.
      for (const key of ['com.apple.application-identifier', 'com.apple.developer.team-identifier']) {
        if (profileEntitlements[key]) entitlements[key] = profileEntitlements[key]
      }
      temporary ??= mkdtempSync(join(tmpdir(), 'stx-entitlements-'))
      signingEntitlements = writeEntitlements(join(temporary, 'entitlements.plist'), entitlements)
      embedMacOSProvisioningProfile(options.provisioningProfile, bundle)
    }
    let helperEntitlements: string | undefined
    if (nestedExecutables.length) {
      let sandboxed = false
      if (signingEntitlements) {
        const parent = Bun.spawnSync(['/usr/bin/plutil', '-convert', 'json', '-o', '-', signingEntitlements])
        if (parent.exitCode !== 0) throw new Error('Could not read native parent entitlements.')
        sandboxed = JSON.parse(parent.stdout.toString())['com.apple.security.app-sandbox'] === true
      }
      temporary ??= mkdtempSync(join(tmpdir(), 'stx-entitlements-'))
      helperEntitlements = join(temporary, 'helper.entitlements.plist')
      writeFileSync(helperEntitlements, JSON.stringify({
        // The compiled backend embeds Bun/JSC, including in webview-only apps.
        'com.apple.security.cs.allow-jit': true,
        ...(sandboxed ? { 'com.apple.security.app-sandbox': true, 'com.apple.security.inherit': true } : {}),
      }))
      if (Bun.spawnSync(['/usr/bin/plutil', '-convert', 'xml1', helperEntitlements]).exitCode !== 0)
        throw new Error('Could not generate native helper entitlements.')
    }
    for (const target of [...nestedExecutables, bundle]) {
      const flags = options.hardenedRuntime ? ['--options', 'runtime'] : []
      if (target === bundle && signingEntitlements) flags.push('--entitlements', signingEntitlements)
      if (target !== bundle && helperEntitlements) flags.push('--entitlements', helperEntitlements)
      const timestamp = options.identity && options.identity !== '-' ? '--timestamp' : '--timestamp=none'
      const proc = Bun.spawn(['/usr/bin/codesign', '--force', '--sign', options.identity || '-', timestamp, ...flags, target], { stdout: 'pipe', stderr: 'pipe' })
      const [stderr, code] = await Promise.all([new Response(proc.stderr).text(), proc.exited])
      if (code !== 0) throw new Error(`Could not sign native bundle ${target}: ${stderr.trim()}`)
    }
    const verification = Bun.spawn(['/usr/bin/codesign', '--verify', '--strict', bundle], { stdout: 'pipe', stderr: 'pipe' })
    const [stderr, code] = await Promise.all([new Response(verification.stderr).text(), verification.exited])
    if (code !== 0) throw new Error(`Invalid native bundle signature: ${stderr.trim()}`)
  }
  finally {
    if (temporary) rmSync(temporary, { recursive: true, force: true })
  }
}
