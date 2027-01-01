/**
 * Page plans, kept: in memory while the server runs and in the state directory
 * for the next one, so a page is compiled once for as long as its files stay
 * as they are. An app can ship the plans its build wrote.
 *
 * @module page-plan-cache
 */

import fs from 'node:fs'
import path from 'node:path'
import { getServeModuleBundle } from './caching'
import { generateCss, getCssConfigFingerprint, getCssEngineStamp } from './dev-server/ts-css'
import { getCssServeAsset, registerCssServeAsset } from './dev-server/serve-css-assets'
import { cacheEngineFingerprint } from './engine-fingerprint'
import { isProduction } from './env'
import { compilePagePlan, componentKey, findHeadBlocks, type HeadBlocks, type PagePlan, PlanBailout, type PlannedParts, planMarkup, renderPagePlan, renderPlanComponents, replacePlanAsset, SEO_VALUES, settleHeadBlocks, UnplannablePage } from './page-plan'
import { LRUCache } from './performance-utils'
import { flagFormat, persistedMemo } from './persisted-memo'
import { type DepSnapshot, depsUnchanged, registerRenderMemo, renderMemo, snapshotDeps } from './render-memo'
import { stateDir } from './state-dir'
import type { StxOptions } from './types'

type Context = Record<string, any>

interface KeptPlan {
  plan: PagePlan | null
  /** The state directory its stylesheet and scripts were written to. */
  state: string
  files: DepSnapshot[]
  /** What those files held, or null when stx cannot tell which release it is. */
  version: string | null
  classes: Set<string>
  /** The last stylesheet being made, for the next to wait on. */
  styling: Promise<unknown>
  parts: LRUCache<string, PlannedParts>
}

/** A plan on disk. Files are kept by content, so it holds wherever an app is installed. */
interface StoredPlan {
  engine: string
  css: string
  files: Array<[file: string, hash: string]>
  plan: PagePlan
}

/** What a page's components rendered, on disk, and the data they did it from. */
interface StoredParts {
  engine: string
  version: string
  data: string
  parts: Omit<PlannedParts, 'styles'> & { styles: Array<[string, string]> }
}

/** Pages times the shapes of data they are given. Each holds about the page's own size. */
const MAX_PLANS = 64
const MAX_PARTS = 32
/** An edited page is another plan, so what is on disk is kept to those read or written last. */
const MAX_STORED_PLANS = 128
/** One page is often given a few kinds of data in turn, such as with and without something open. */
const MAX_STORED_PARTS = 4
/** Data that keeps bringing new styled classes would keep the stylesheet growing. */
const MAX_ADDED_CLASSES = 1024

const plans = renderMemo<Promise<KeptPlan>>(MAX_PLANS)
/** What decides each page's scripts and head tags. */
const headBlocks = renderMemo<{ blocks: HeadBlocks | null }>(256)
/** Whether a class has any CSS, by what compiles the project's stylesheet. Kept, or each start would load the engine to ask again. */
const styled = persistedMemo('styled-classes', 4096, flagFormat)
/** The same, for answers that hold only until the next start. */
const styledForNow = registerRenderMemo(new Map<string, boolean>())
/** A class every engine has a rule for, to tell its answers from none. */
const PROBE_CLASS = 'block'

const hashOf = (text: string | Uint8Array): string => Bun.hash(text).toString(36)

/** What a plan depends on besides its files. Callbacks report on a render and do not change it. */
function planKey(templateKey: string, context: Context, filePath: string, options: StxOptions): string {
  const names = Object.keys(context).sort().map(name => typeof context[name] === 'function' ? `${name}()` : name)
  const payload = context.__stxClientPayload as Context | undefined
  const published = payload ? Object.keys(payload).sort().map(name => typeof payload[name] === 'function' ? `${name}()` : name) : []
  // Neither where the app is installed nor where it keeps its state is part of
  // a page, so plans made by an app's build are found wherever it runs.
  const root = process.cwd()
  const settings = JSON.stringify(options, (name, value) => {
    if (typeof value === 'function') return name.startsWith('on') ? undefined : String(value)
    if (name === 'stateDir') return undefined
    return typeof value === 'string' && value.startsWith(root + path.sep) ? path.relative(root, value) : value
  })
  return hashOf([templateKey, SEO_VALUES.map(name => Boolean(context[name])), path.relative(root, filePath), isProduction(), names, published, settings].join('\0'))
}

const planFile = (key: string): string => stateDir(process.cwd(), 'page-plans', `${key}.json`)

const partsFile = (key: string, data: string): string => stateDir(process.cwd(), 'page-components', `${key}.${hashOf(data)}.json`)

const engine = (): string => `${cacheEngineFingerprint()} bun ${Bun.version}`

/** What decides the CSS a class compiles to: the engine and the project's configuration. */
const stylesheetVersion = async (): Promise<string> => hashOf(`${await getCssConfigFingerprint()}\0${getCssEngineStamp()}`)

function assetsExist(assets: readonly string[]): boolean {
  // Reading one also keeps it from being swept as unused.
  return assets.every((asset) => {
    const [, kind, hash] = /(modules|css)\.([0-9a-f]+)/.exec(asset)!
    return (kind === 'css' ? getCssServeAsset(hash!) : getServeModuleBundle(hash!)) !== undefined
  })
}

function keep(plan: PagePlan | null, files: Iterable<string>): KeptPlan {
  return {
    plan,
    state: stateDir(),
    files: snapshotDeps(files),
    version: null,
    classes: new Set(plan?.classes),
    styling: Promise.resolve(),
    parts: new LRUCache(MAX_PARTS),
  }
}

const versionOf = ({ css, files }: Pick<StoredPlan, 'css' | 'files'>): string => hashOf(JSON.stringify([css, files]))

async function readPlan(key: string): Promise<KeptPlan | null> {
  if (cacheEngineFingerprint() === 'unknown') return null
  try {
    const stored = JSON.parse(fs.readFileSync(planFile(key), 'utf8')) as StoredPlan
    if (stored.engine !== engine() || stored.css !== await stylesheetVersion()) return null
    const files = stored.files.map(([file, hash]) => [path.resolve(file), hash] as const)
    if (!files.every(([file, hash]) => hashOf(fs.readFileSync(file)) === hash) || !assetsExist(stored.plan.assets)) return null
    markUsed(planFile(key))
    return { ...keep(stored.plan, files.map(([file]) => file)), version: versionOf(stored) }
  }
  catch {
    // Not there yet, or not readable. It is compiled as before.
    return null
  }
}

/** Keep a file that was read from being swept as one of those used longest ago. */
function markUsed(file: string): void {
  const now = new Date()
  // An install that cannot be written to is never swept either.
  try { fs.utimesSync(file, now, now) }
  catch { /* read-only */ }
}

/** Write a file whole or not at all. Its owner alone can read it. */
function store(file: string, value: unknown): void {
  const temporary = `${file}.${process.pid}.${crypto.randomUUID()}.tmp`
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(temporary, JSON.stringify(value), { mode: 0o600 })
    fs.renameSync(temporary, file)
    sweep(path.dirname(file), MAX_STORED_PLANS)
  }
  catch {
    // Best effort: the next start works it out again.
    fs.rmSync(temporary, { force: true })
  }
}

/** Remove the files no start has used for longest. What is still wanted is worked out again. */
function sweep(directory: string, max: number, prefix = ''): void {
  const stored = fs.readdirSync(directory).filter(name => name.startsWith(prefix) && name.endsWith('.json'))
  if (stored.length <= max) return
  stored.map(name => path.join(directory, name))
    .map(file => ({ file, used: fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? 0 }))
    .sort((a, b) => b.used - a.used)
    .slice(max)
    .forEach(({ file }) => fs.rmSync(file, { force: true }))
}

async function writePlan(key: string, kept: KeptPlan): Promise<void> {
  if (!kept.plan || cacheEngineFingerprint() === 'unknown') return
  // Before waiting: loading the project's configuration can name another state directory.
  const file = planFile(key)
  try {
    const css = await stylesheetVersion()
    const files = kept.files.map(({ path: name }): [string, string] => [path.relative(process.cwd(), name), hashOf(fs.readFileSync(name))])
    kept.version = versionOf({ css, files })
    store(file, { engine: engine(), css, files, plan: kept.plan } satisfies StoredPlan)
  }
  catch {
    // A file that is gone again. The next start compiles the page.
  }
}

const linkedFiles = (scripts: string): string[] => [...scripts.matchAll(/\/_stx\/(?:modules|css)\.[0-9a-f]+/g)].map(([file]) => file)

/** What the components rendered for this data before the server last stopped. */
function readParts(key: string, kept: KeptPlan, data: string): PlannedParts | null {
  if (!kept.version) return null
  try {
    const stored = JSON.parse(fs.readFileSync(partsFile(key, data), 'utf8')) as StoredParts
    // The data itself is compared, not a hash of it: this may be one reader's.
    if (stored.engine !== engine() || stored.version !== kept.version || stored.data !== data || !assetsExist(linkedFiles(stored.parts.scripts))) return null
    markUsed(partsFile(key, data))
    return { ...stored.parts, styles: new Map(stored.parts.styles) }
  }
  catch { return null }
}

function writeParts(key: string, kept: KeptPlan, data: string, parts: PlannedParts): void {
  if (!kept.version) return
  const file = partsFile(key, data)
  store(file, { engine: engine(), version: kept.version, data, parts: { ...parts, styles: [...parts.styles] } } satisfies StoredParts)
  sweep(path.dirname(file), MAX_STORED_PARTS, `${key}.`)
}

async function compile(key: string, template: string, context: Context, filePath: string, options: StxOptions): Promise<KeptPlan> {
  const files = new Set([filePath])
  try {
    const plan = await compilePagePlan(template, context, filePath, options, files)
    const kept = keep(plan, files)
    await writePlan(key, kept)
    return kept
  }
  catch (error) {
    if (!(error instanceof UnplannablePage)) throw error
    if (options.debug) console.warn(`[stx] ${filePath} has no page plan: ${error.message}`)
    return keep(null, files)
  }
}

/** Whether a stylesheet has a rule for a class, and not only for one whose name starts the same. */
function hasRule(css: string, name: string): boolean {
  const escaped = name.replace(/[^\w-]/g, char => `\\${char}`)
  const selector = `.${/^\d/.test(name) ? `\\3${escaped[0]} ${escaped.slice(1)}` : escaped}`
  for (let at = css.indexOf(selector); at !== -1; at = css.indexOf(selector, at + 1)) {
    if (!/[\w\-\\]/.test(css.charAt(at + selector.length))) return true
  }
  return false
}

/** The classes among these that the page's stylesheet should have had a rule for. */
async function missingStyles(classes: Iterable<string>, kept: KeptPlan): Promise<string[]> {
  let unknown = Array.from(new Set(classes)).filter(name => !kept.classes.has(name))
  if (unknown.length === 0) return []

  // A class a script assigns has its rule already, though no element is written with it.
  const stylesheet = kept.plan!.assets.map(asset => asset.endsWith('.css') ? getCssServeAsset(asset.slice(-20, -4)) ?? '' : '').join('')
  unknown = unknown.filter((name) => {
    if (!hasRule(stylesheet, name)) return true
    kept.classes.add(name)
    return false
  })

  // All of them at once: a stylesheet costs about the same for one class as for many.
  const config = await stylesheetVersion()
  const keyOf = (name: string): string => `${config}\0${name}`
  const answerFor = (name: string): boolean | undefined => styled.get(keyOf(name)) ?? styledForNow.get(keyOf(name))
  const untried = unknown.filter(name => answerFor(name) === undefined)
  if (untried.length > 0) {
    const css = await generateCss('', undefined, undefined, [...untried, PROBE_CLASS])
    const isAnswered = hasRule(css, PROBE_CLASS)
    // An icon has a rule once its set is installed, which the key does not say.
    for (const name of untried) (isAnswered && !/(?:^|:)i-/.test(name) ? styled : styledForNow).set(keyOf(name), hasRule(css, name))
  }
  return unknown.filter((name) => {
    if (answerFor(name)) return true
    kept.classes.add(name)
    return false
  })
}

/** Make the page's stylesheet again with rules for these classes too. */
async function addStyles(key: string, kept: KeptPlan, classes: readonly string[], parts: PlannedParts, options: StxOptions): Promise<void> {
  const plan = kept.plan!
  const added = classes.filter(name => !kept.classes.has(name))
  if (added.length === 0) return
  const stylesheets = plan.assets.filter(asset => asset.endsWith('.css'))
  plan.addedClasses += added.length
  if (stylesheets.length !== 1 || plan.addedClasses > MAX_ADDED_CLASSES) throw new PlanBailout('styles its stylesheet cannot take')
  const all = [...options._extraCssClasses ?? [], ...plan.classes, ...added]
  const hash = registerCssServeAsset(await generateCss(planMarkup(plan.nodes) + parts.html.join(''), undefined, undefined, all))
  if (!hash) throw new PlanBailout('its stylesheet cannot be written')
  replacePlanAsset(plan, stylesheets[0]!, `/_stx/css.${hash}.css`)
  plan.classes.push(...added)
  for (const name of added) kept.classes.add(name)
  await writePlan(key, kept)
}

async function fill(key: string, kept: KeptPlan, template: string, context: Context, filePath: string, options: StxOptions, isRestyled = false): Promise<string> {
  const plan = kept.plan!
  const partsKey = componentKey(plan, context)
  let parts = kept.parts.get(partsKey)
  if (!parts) {
    const isKept = options.keepRenderedComponents === true && plan.components !== null
    parts = (isKept && readParts(key, kept, partsKey)) || undefined
    if (!parts) {
      parts = await renderPlanComponents(plan, context, filePath, options)
      if (isKept) writeParts(key, kept, partsKey, parts)
    }
    kept.parts.set(partsKey, parts)
  }

  const page = renderPagePlan(plan, context, options, parts)
  const missing = await missingStyles([...page.classes, ...parts.classes], kept)
  if (missing.length === 0) return page.html

  if (!plan.assets.some(asset => asset.endsWith('.css'))) {
    // Nothing on the page had a style until now, so it has no stylesheet to add to.
    if (isRestyled) throw new PlanBailout('styles of its own')
    const extra = [...options._extraCssClasses ?? [], ...missing]
    const restyled = compile(key, template, context, filePath, { ...options, _extraCssClasses: extra })
    plans.set(key, restyled)
    restyled.catch(() => plans.delete(key))
    const next = await restyled
    if (!next.plan) throw new PlanBailout('styles of its own')
    return fill(key, next, template, context, filePath, options, true)
  }

  // One at a time, or each would leave out what the other added.
  const styling = kept.styling.then(() => addStyles(key, kept, missing, parts, options))
  kept.styling = styling.catch(() => {})
  await styling
  return renderPagePlan(plan, context, options, parts).html
}

/**
 * Render a page from its plan, compiling it first when there is none. Null when
 * this page, or this request's data, needs the full render.
 */
export async function renderPlannedPage(templateKey: string, template: string, context: Context, filePath: string, options: StxOptions): Promise<string | null> {
  if (context.__stx_runtime_head) return null
  const pageKey = `${templateKey}\0${filePath}\0${options.partialsDir ?? ''}`
  let head = headBlocks.get(pageKey)
  if (!head) headBlocks.set(pageKey, head = { blocks: findHeadBlocks(template, filePath, options) })
  const settled = head.blocks && settleHeadBlocks(head.blocks, context)
  if (settled) {
    template = settled.template
    templateKey += `\0${settled.choices}`
  }
  const key = planKey(templateKey, context, filePath, options)
  const current = plans.get(key)
  let kept = await current
  if (kept && (kept.state !== stateDir() || !depsUnchanged(kept.files))) {
    // Another request may have started on the new version while this one waited.
    const newer = plans.get(key)
    kept = newer === current ? undefined : await newer
  }
  if (!kept) {
    const pending = readPlan(key).then(stored => stored ?? compile(key, template, context, filePath, options))
    plans.set(key, pending)
    pending.catch(() => plans.delete(key))
    kept = await pending
  }

  if (!kept.plan) return null
  try { return await fill(key, kept, template, context, filePath, options) }
  catch (error) {
    if (!(error instanceof PlanBailout)) throw error
    if (options.debug) console.warn(`[stx] ${filePath} is rendered without its plan: ${error.message}`)
    return null
  }
}
