#!/usr/bin/env bun
/*
 * Point every package of the stx release family's npm `latest` tag at its
 * newest stable version, and check the family agrees (stacksjs/stx#2295).
 *
 * Two release runs can publish at once. Each publish moves `latest` to its own
 * version, so the older run finishing last moved it back: 0.2.972's
 * bun-plugin-stx went out at 01:01:13 and 0.2.971's at 01:01:33, leaving
 * `latest` at 0.2.971 for the plugin while stx and components said 0.2.972. An
 * app resolving the common range then installed two stx engines, because the
 * plugin pins its engine exactly.
 *
 * Run after every publish stage, by every release run. Whichever finishes
 * last sees every version either published, so the tag ends at the newest;
 * and it only ever moves `latest` forward, so a run that reads the registry
 * before a newer upload is visible cannot pull the tag back.
 *
 *   bun scripts/npm-latest.ts           # reconcile, then verify (NPM_TOKEN)
 *   bun scripts/npm-latest.ts --check   # verify only, change nothing
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import process from 'node:process'

export interface RegistryDocument {
  'dist-tags'?: Record<string, string>
  'versions'?: Record<string, unknown>
}

/**
 * The newest stable (no prerelease) version in a release line (`0.2.`), or
 * null when there is none. Kept to the line because two of these packages
 * carry stray versions from long ago that sort above it (components 0.70.23,
 * desktop 0.70.232): newest by semver alone would have made those `latest`.
 */
export function newestStable(versions: Iterable<string>, line = ''): string | null {
  let newest: string | null = null
  for (const version of versions) {
    if (version.includes('-') || !version.startsWith(line)) continue
    if (newest === null || Bun.semver.order(version, newest) > 0) newest = version
  }
  return newest
}

/**
 * The version `latest` should move to, or null to leave it. Never backwards:
 * a `latest` newer than every version this document lists means the document
 * is older than the tag, and the tag stays.
 */
export function latestTarget(document: RegistryDocument, line: string): string | null {
  const newest = newestStable(Object.keys(document.versions ?? {}), line)
  const latest = document['dist-tags']?.latest
  if (!newest || newest === latest) return null
  if (latest && latest.startsWith(line) && !latest.includes('-') && Bun.semver.order(newest, latest) <= 0) return null
  return newest
}

/** The release line of a version: `0.2.974` is `0.2.`. */
export function releaseLine(version: string): string {
  const [major, minor] = version.split('.')
  return `${major}.${minor}.`
}

/** The packages a release publishes from `packages/` (icon collections are separate). */
export function releaseFamily(root: string): string[] {
  const names: string[] = []
  for (const entry of readdirSync(join(root, 'packages'), { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name === 'collections') continue
    try {
      const manifest = JSON.parse(readFileSync(join(root, 'packages', entry.name, 'package.json'), 'utf8'))
      if (!manifest.private && typeof manifest.name === 'string') names.push(manifest.name)
    }
    catch { /* No manifest: not a package. */ }
  }
  return names.sort()
}

const REGISTRY = 'https://registry.npmjs.org'
const escaped = (name: string) => name.replace('/', '%2f')

async function readDocument(name: string): Promise<RegistryDocument | null> {
  // Abbreviated metadata carries versions and dist-tags; the query busts any
  // edge that cached the document before the newest upload.
  const response = await fetch(`${REGISTRY}/${escaped(name)}?cb=${Date.now()}`, { headers: { Accept: 'application/vnd.npm.install-v1+json' } })
  if (response.status === 404) return null
  if (!response.ok) throw new Error(`${name}: registry answered ${response.status}`)
  return await response.json() as RegistryDocument
}

async function setLatest(name: string, version: string, token: string): Promise<void> {
  const response = await fetch(`${REGISTRY}/-/package/${escaped(name)}/dist-tags/latest`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
    body: JSON.stringify(version),
  })
  if (!response.ok) throw new Error(`${name}: setting latest to ${version} answered ${response.status} ${await response.text()}`)
}

async function main(): Promise<number> {
  const check = process.argv.includes('--check')
  const token = process.env.NPM_TOKEN
  const root = join(import.meta.dir, '..')
  const family = releaseFamily(root)
  const line = releaseLine(JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version)
  let failed = false
  const rows: string[] = []
  for (const name of family) {
    const document = await readDocument(name)
    if (!document) {
      rows.push(`${name}: not published`)
      continue
    }
    const target = latestTarget(document, line)
    const newest = newestStable(Object.keys(document.versions ?? {}), line)
    if (target && !check) {
      if (!token) {
        console.error(`::error::${name}: latest is ${document['dist-tags']?.latest} but ${target} is published; set it with \`npm dist-tag add ${name}@${target} latest\` (NPM_TOKEN is not set here)`)
        failed = true
        continue
      }
      await setLatest(name, target, token)
      rows.push(`${name}: latest ${document['dist-tags']?.latest} -> ${target}`)
    }
    else if (target) {
      rows.push(`${name}: latest ${document['dist-tags']?.latest}, newest ${newest} (behind)`)
      failed = true
    }
    else {
      rows.push(`${name}: latest ${document['dist-tags']?.latest}`)
    }
  }
  console.log(rows.join('\n'))
  if (failed) console.error('::error::npm latest is behind the newest published version for at least one package of the release family')
  return failed ? 1 : 0
}

if (import.meta.main)
  process.exit(await main())
