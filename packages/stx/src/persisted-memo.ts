/**
 * Render memos that outlive the process.
 *
 * `renderMemo` remembers what a pure stage of a render worked out, until the
 * server stops. The next start then read every script on every page again to
 * reach the same answers, before its first page could be sent. The answers are
 * small (a list of names, a yes or no) and depend on the text and on stx alone,
 * so they are kept in the state directory beside the bundles.
 *
 * Only for a function of the text it is keyed on. A result that also depends
 * on a file, the environment or the project belongs in a cache that checks
 * those, as the bundle cache does. That is also what lets the file move: an
 * app can ship the one its build wrote, wherever it is installed.
 *
 * @module persisted-memo
 */

import fs from 'node:fs'
import path from 'node:path'
import { cacheEngineFingerprint } from './engine-fingerprint'
import type { LRUCacheOptions } from './performance-utils'
import { LRUCache } from './performance-utils'
import { registerRenderMemo } from './render-memo'
import { stateDir } from './state-dir'

/** How a remembered value is written as JSON and read back. */
export interface MemoFormat<V> {
  write: (value: V) => unknown
  /** The value, or undefined when what was stored is not one. */
  read: (stored: unknown) => V | undefined
}

const isNames = (stored: unknown): stored is string[] =>
  Array.isArray(stored) && stored.every(name => typeof name === 'string')

export const namesFormat: MemoFormat<readonly string[]> = {
  write: names => names,
  read: stored => isNames(stored) ? stored : undefined,
}

export const nameSetFormat: MemoFormat<ReadonlySet<string>> = {
  write: names => [...names],
  read: stored => isNames(stored) ? new Set(stored) : undefined,
}

export const textFormat: MemoFormat<string> = {
  write: text => text,
  read: stored => typeof stored === 'string' ? stored : undefined,
}

export const flagFormat: MemoFormat<boolean> = {
  write: flag => flag,
  read: stored => typeof stored === 'boolean' ? stored : undefined,
}

/**
 * One memo's answers as they are written: the key and the value, each as JSON.
 * Left as text until asked for, so a start reads only what its pages use.
 */
interface Entries {
  values: Map<string, string>
  size: number
}

/** Characters kept per memo. Well above what a large app's pages need, and a bound for pages that bring new text every time. */
const MAX_STORED_SIZE = 2 * 1024 * 1024
const FIRST_SAVE_MS = 1000
const SLOWEST_SAVE_MS = 60_000

let file: string | null = null
let stored = new Map<string, Entries>()
let changed = false
let timer: ReturnType<typeof setTimeout> | null = null
let saveDelay = FIRST_SAVE_MS
let savesOnExit = false

/**
 * What the answers depend on besides the text: stx, and the parser it runs on.
 * Null when stx cannot tell which release it is, so nothing is kept.
 */
function engine(): string | null {
  const fingerprint = cacheEngineFingerprint()
  return fingerprint === 'unknown' ? null : `stx ${fingerprint} bun ${Bun.version}`
}

/** Where the answers are kept: `<state-dir>/analysis.tsv`. */
export function persistedMemoFile(): string {
  return stateDir(process.cwd(), 'analysis.tsv')
}

/** Add an entry as the newest, letting the oldest go when there is no room. */
function put(entries: Entries, key: string, value: string): void {
  remove(entries, key)
  entries.values.set(key, value)
  entries.size += key.length + value.length
  while (entries.size > MAX_STORED_SIZE)
    remove(entries, entries.values.keys().next().value!)
}

function remove(entries: Entries, key: string): void {
  const value = entries.values.get(key)
  if (value === undefined) return
  entries.values.delete(key)
  entries.size -= key.length + value.length
}

function entriesIn(memos: Map<string, Entries>, name: string): Entries {
  let entries = memos.get(name)
  if (!entries) memos.set(name, entries = { values: new Map(), size: 0 })
  return entries
}

/** A line saying which engine wrote the file, then one per answer: memo, key and value, a tab between each. JSON escapes both separators. */
function readStored(from: string): Map<string, Entries> {
  const memos = new Map<string, Entries>()
  try {
    const [writer, ...lines] = fs.readFileSync(from, 'utf8').split('\n')
    // Another stx may read the same text differently.
    if (writer !== engine()) return memos
    for (const line of lines) {
      const key = line.indexOf('\t') + 1
      const value = line.indexOf('\t', key) + 1
      if (key > 0 && value > 0)
        put(entriesIn(memos, line.slice(0, key - 1)), line.slice(key, value - 1), line.slice(value))
    }
  }
  catch {
    // Not there yet, or not readable. Everything is worked out as before.
  }
  return memos
}

/** The entries of one memo, from the state directory in use now. */
function entriesOf(name: string): Entries {
  const current = persistedMemoFile()
  if (current !== file) {
    savePersistedMemos()
    file = current
    stored = readStored(current)
    saveDelay = FIRST_SAVE_MS
  }
  return entriesIn(stored, name)
}

function scheduleSave(): void {
  changed = true
  if (!savesOnExit) {
    savesOnExit = true
    process.once('exit', savePersistedMemos)
  }
  if (timer) return
  timer = setTimeout(() => {
    timer = null
    savePersistedMemos()
  }, saveDelay)
  timer.unref?.()
  // The first pages bring nearly everything there is to learn. A page that
  // carries new script text every time should not have the file rewritten at
  // the pace it is requested.
  saveDelay = Math.min(saveDelay * 2, SLOWEST_SAVE_MS)
}

function stopTimer(): void {
  if (timer) clearTimeout(timer)
  timer = null
}

/**
 * Write what has been learned since the last save. Does nothing when that is
 * nothing. Rendering does this by itself, a little later and on exit. A build
 * that copies the state directory calls it first.
 */
export function savePersistedMemos(): void {
  stopTimer()
  const writer = engine()
  if (!changed || file === null || writer === null) return
  changed = false
  try {
    // Another process on the same project may have saved since this one read.
    const merged = readStored(file)
    for (const [name, { values }] of stored) {
      const entries = entriesIn(merged, name)
      for (const [key, value] of values) put(entries, key, value)
    }
    const lines = [writer]
    for (const [name, { values }] of merged) {
      for (const [key, value] of values) lines.push(`${name}\t${key}\t${value}`)
    }
    fs.mkdirSync(path.dirname(file), { recursive: true })
    // Written aside and moved, so a reader never sees half a file.
    const partial = `${file}.${process.pid}.tmp`
    fs.writeFileSync(partial, lines.join('\n'))
    fs.renameSync(partial, file)
  }
  catch {
    // A read-only project keeps working, and works things out at each start.
  }
}

/** Forget what was read and learned without saving it, as a new process would. */
export function dropPersistedMemos(): void {
  stopTimer()
  file = null
  stored = new Map()
  changed = false
  saveDelay = FIRST_SAVE_MS
}

class PersistedMemo<V> extends LRUCache<string, V> {
  constructor(
    private readonly name: string,
    maxSize: number,
    private readonly format: MemoFormat<V>,
    options?: LRUCacheOptions<V>,
  ) {
    super(maxSize, options)
  }

  override get(key: string): V | undefined {
    const remembered = super.get(key)
    if (remembered !== undefined) return remembered
    const entries = entriesOf(this.name)
    const storedKey = JSON.stringify(key)
    const saved = entries.values.get(storedKey)
    if (saved === undefined) return undefined
    let value: V | undefined
    try { value = this.format.read(JSON.parse(saved)) }
    catch {}
    if (value === undefined) {
      remove(entries, storedKey)
      return undefined
    }
    // In use, so not among the first to be let go.
    put(entries, storedKey, saved)
    super.set(key, value)
    return value
  }

  override set(key: string, value: V): void {
    super.set(key, value)
    const entries = entriesOf(this.name)
    const storedKey = JSON.stringify(key)
    if (entries.values.has(storedKey)) return
    put(entries, storedKey, JSON.stringify(this.format.write(value)))
    scheduleSave()
  }
}

/**
 * A `renderMemo` whose answers are still there after a restart.
 *
 * `name` identifies the function in the file. `format` must give back an equal
 * value. Clearing render memos forgets what is in memory and keeps the file:
 * its keys are the text itself, so an edit simply asks for a different one.
 */
export function persistedMemo<V>(
  name: string,
  maxSize: number,
  format: MemoFormat<V>,
  options?: LRUCacheOptions<V>,
): LRUCache<string, V> {
  return registerRenderMemo(new PersistedMemo(name, maxSize, format, options))
}
