/**
 * Declarative pre-paint appearance bootstrapping.
 *
 * Client composables apply appearance reactively after mount, but that is too
 * late for the first paint. This directive emits a compiler-owned synchronous
 * script at the directive location so persisted root attributes and the dark
 * class are present before the browser parses the application shell.
 *
 * @example
 * ```stx
 * @appearanceBootstrap({
 *   storageKey: 'app-appearance',
 *   appearance: {
 *     key: 'sidebarStyle',
 *     attribute: 'appearance',
 *     allowed: ['macos', 'arc'],
 *     default: 'macos',
 *   },
 *   colorMode: {
 *     key: 'colorMode',
 *     attribute: 'color-mode',
 *     default: 'system',
 *   },
 * })
 * ```
 */

import { safeEvaluate } from './safe-evaluator'

export interface AppearanceBootstrapValue {
  /** Property read from the persisted JSON object. */
  key: string
  /** Root data attribute name without the `data-` prefix. */
  attribute: string
  /** Persisted values accepted by the bootstrap. */
  allowed: string[]
  /** Value used when storage is absent, malformed, or outside the allowlist. */
  default: string
}

export interface ColorModeBootstrapValue {
  /** Property read from the persisted JSON object. */
  key: string
  /** Root data attribute name without the `data-` prefix. */
  attribute: string
  /** Mode used when storage is absent or malformed. */
  default: 'light' | 'dark' | 'system'
}

export interface AppearanceBootstrapFlag {
  /**
   * Name identifying this flag in `state.flags` and `setFlag(name, enabled)`.
   * Defaults to `key`, then `attribute`, then `className`.
   */
  name?: string
  /**
   * Standalone localStorage key holding this flag (for example `'postline.sidebar.collapsed'`).
   * Omit to read `key` from the top-level `storageKey` JSON object instead.
   */
  storageKey?: string
  /** Property read from a persisted JSON object. */
  key?: string
  /** CSS class toggled on `document.documentElement` when the flag is active. */
  className?: string
  /** Root `data-*` attribute name (without the `data-` prefix) set to `"true"` or `"false"`. */
  attribute?: string
  /** Exact stored string value treated as active (for example `'compact'`). */
  when?: string
  /** Fallback boolean value when storage is absent or malformed. @default false */
  default?: boolean
}

export interface AppearanceBootstrapOptions {
  /**
   * localStorage key holding the persisted preference.
   *
   * Read as a JSON object, and also as a bare `'light'` / `'dark'` /
   * `'system'` string, which is what `useColorMode` writes under its own
   * `storageKey` and the overwhelmingly common shape in existing apps.
   * Optional when `colorMode` and `choices` are omitted and every flag supplies its own `storageKey`.
   */
  storageKey?: string
  /**
   * A second axis beside colour mode, such as a sidebar style.
   *
   * Optional: colour mode is the common case and this is the specialised one,
   * so an app that themes only light/dark leaves it out rather than inventing
   * a single-valued axis to satisfy the normalizer and then carrying a
   * meaningless `data-*` attribute on every page (stacksjs/stx#2050).
   */
  appearance?: AppearanceBootstrapValue
  /** Colour-mode bootstrap axis. Optional when only `flags` or `choices` are given. */
  colorMode?: ColorModeBootstrapValue
  /**
   * Named values restored beside colour mode, each with its own attribute and
   * allowlist, such as the theme used in light mode and the one used in dark.
   * Read from the `storageKey` JSON object and changed with
   * `setChoice(key, value)`. Needs no `colorMode`, so it can sit next to
   * `app.colorMode`, which already owns light and dark.
   */
  choices?: AppearanceBootstrapValue[]
  /** Custom pre-paint boolean flags toggled as root classes and/or `data-*` attributes. */
  flags?: AppearanceBootstrapFlag[]
  /**
   * Leave an attribute alone when it already carries a concrete value, and
   * resolve to that instead of to what is stored. @default false
   *
   * For a page whose theme is not the visitor's to choose: stamped
   * server-side during render, it has to outrank whatever they stored from
   * their own browsing. Without this the bootstrap resolved purely from
   * storage and stamped unconditionally (stacksjs/stx#2050).
   *
   * `system` is not concrete: it is an instruction to resolve rather than an
   * answer, so the stored preference still wins for it. For the appearance
   * axis, concrete means a value in `allowed`.
   */
  respectExisting?: boolean
}

interface NormalizedFlag {
  name: string
  storageKey: string | null
  key: string | null
  className: string | null
  attribute: string | null
  when: string | null
  default: boolean
}

/** The normalized form, where absent optional axes are explicitly null. */
interface NormalizedOptions {
  storageKey: string | null
  appearance: AppearanceBootstrapValue | null
  colorMode: ColorModeBootstrapValue | null
  choices: AppearanceBootstrapValue[]
  flags: NormalizedFlag[]
  respectExisting: boolean
}

const DATA_ATTRIBUTE_PATTERN = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/
const CLASS_NAME_PATTERN = /^[A-Za-z_-][A-Za-z0-9_-]*$/
const PROPERTY_PATTERN = /^[A-Za-z_$][\w$]*$/
const COLOR_MODES = new Set(['light', 'dark', 'system'])

function assertString(value: unknown, label: string): asserts value is string {
  if (typeof value !== 'string' || value.length === 0)
    throw new Error(`@appearanceBootstrap ${label} must be a non-empty string`)
}

/** Validate one allow-listed value: the `appearance` axis, or one of `choices`. */
function normalizeValue(value: Record<string, unknown>, label: string): AppearanceBootstrapValue {
  assertString(value.key, `${label}.key`)
  assertString(value.attribute, `${label}.attribute`)
  assertString(value.default, `${label}.default`)

  if (!PROPERTY_PATTERN.test(value.key))
    throw new Error('@appearanceBootstrap preference keys must be JavaScript property names')
  if (!DATA_ATTRIBUTE_PATTERN.test(value.attribute))
    throw new Error('@appearanceBootstrap attributes must be lowercase data attribute names')
  if (!Array.isArray(value.allowed) || value.allowed.length === 0 || value.allowed.some(item => typeof item !== 'string' || item.length === 0))
    throw new Error(`@appearanceBootstrap ${label}.allowed must contain one or more strings`)
  if (!(value.allowed as string[]).includes(value.default))
    throw new Error(`@appearanceBootstrap ${label}.default must be in ${label}.allowed`)

  return {
    key: value.key,
    attribute: value.attribute,
    allowed: [...new Set(value.allowed as string[])],
    default: value.default,
  }
}

function normalizeOptions(value: unknown): NormalizedOptions {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('@appearanceBootstrap expects an options object')

  const input = value as Record<string, unknown>
  const appearance = input.appearance as Record<string, unknown> | undefined
  const colorMode = input.colorMode as Record<string, unknown> | undefined
  const rawFlags = input.flags

  let normalizedFlags: NormalizedFlag[] = []
  const seenFlagNames = new Set<string>()
  if (rawFlags !== undefined) {
    if (!Array.isArray(rawFlags) || rawFlags.length === 0)
      throw new Error('@appearanceBootstrap flags must be a non-empty array when given')

    normalizedFlags = rawFlags.map((item) => {
      if (!item || typeof item !== 'object' || Array.isArray(item))
        throw new Error('@appearanceBootstrap each flag must be an object')
      const flag = item as Record<string, unknown>

      if (flag.storageKey !== undefined)
        assertString(flag.storageKey, 'flag.storageKey')
      if (flag.key !== undefined) {
        assertString(flag.key, 'flag.key')
        if (!PROPERTY_PATTERN.test(flag.key))
          throw new Error('@appearanceBootstrap preference keys must be JavaScript property names')
      }
      if (flag.className !== undefined) {
        assertString(flag.className, 'flag.className')
        if (!CLASS_NAME_PATTERN.test(flag.className))
          throw new Error('@appearanceBootstrap flag.className must be a valid CSS class name')
      }
      if (flag.attribute !== undefined) {
        assertString(flag.attribute, 'flag.attribute')
        if (!DATA_ATTRIBUTE_PATTERN.test(flag.attribute))
          throw new Error('@appearanceBootstrap attributes must be lowercase data attribute names')
      }
      if (flag.className === undefined && flag.attribute === undefined)
        throw new Error('@appearanceBootstrap each flag must specify className or attribute')
      if (flag.storageKey === undefined && flag.key === undefined)
        throw new Error('@appearanceBootstrap each flag must specify storageKey or key')
      if (flag.when !== undefined)
        assertString(flag.when, 'flag.when')
      if (flag.default !== undefined && typeof flag.default !== 'boolean')
        throw new Error('@appearanceBootstrap flag.default must be a boolean')

      const resolvedName = flag.name !== undefined
        ? (assertString(flag.name, 'flag.name'), flag.name)
        : ((flag.key as string | undefined) ?? (flag.attribute as string | undefined) ?? (flag.className as string))
      if (seenFlagNames.has(resolvedName))
        throw new Error('@appearanceBootstrap flag names must be unique')
      seenFlagNames.add(resolvedName)

      return {
        name: resolvedName,
        storageKey: (flag.storageKey as string | undefined) ?? null,
        key: (flag.key as string | undefined) ?? null,
        className: (flag.className as string | undefined) ?? null,
        attribute: (flag.attribute as string | undefined) ?? null,
        when: (flag.when as string | undefined) ?? null,
        default: flag.default === true,
      }
    })
  }

  let normalizedChoices: AppearanceBootstrapValue[] = []
  if (input.choices !== undefined) {
    if (!Array.isArray(input.choices) || input.choices.length === 0)
      throw new Error('@appearanceBootstrap choices must be a non-empty array when given')
    normalizedChoices = input.choices.map((item) => {
      if (!item || typeof item !== 'object' || Array.isArray(item))
        throw new Error('@appearanceBootstrap each choice must be an object')
      return normalizeValue(item as Record<string, unknown>, 'choice')
    })
    if (new Set(normalizedChoices.map(choice => choice.key)).size !== normalizedChoices.length)
      throw new Error('@appearanceBootstrap choice keys must be unique')
  }

  const standalone = normalizedFlags.length > 0 || normalizedChoices.length > 0
  const needsSharedStorage = colorMode !== undefined
    || normalizedChoices.length > 0
    || appearance !== undefined
    || normalizedFlags.length === 0
    || normalizedFlags.some(flag => flag.storageKey === null)

  let storageKey: string | null = null
  if (input.storageKey !== undefined || needsSharedStorage) {
    assertString(input.storageKey, 'storageKey')
    storageKey = input.storageKey
  }

  // `appearance` absent is the colour-mode-only case and is allowed. Present
  // but not an object is still a mistake worth naming.
  if (appearance !== undefined && (!appearance || typeof appearance !== 'object' || Array.isArray(appearance)))
    throw new Error('@appearanceBootstrap appearance must be an object when given')

  const needsColorMode = !standalone || appearance !== undefined || colorMode !== undefined
  let normalizedColorMode: ColorModeBootstrapValue | null = null
  if (needsColorMode) {
    if (!colorMode || typeof colorMode !== 'object' || Array.isArray(colorMode))
      throw new Error('@appearanceBootstrap colorMode must be an object')

    assertString(colorMode.key, 'colorMode.key')
    assertString(colorMode.attribute, 'colorMode.attribute')
    assertString(colorMode.default, 'colorMode.default')

    if (!PROPERTY_PATTERN.test(colorMode.key))
      throw new Error('@appearanceBootstrap preference keys must be JavaScript property names')
    if (!DATA_ATTRIBUTE_PATTERN.test(colorMode.attribute))
      throw new Error('@appearanceBootstrap attributes must be lowercase data attribute names')
    if (!COLOR_MODES.has(colorMode.default))
      throw new Error('@appearanceBootstrap colorMode.default must be light, dark, or system')

    normalizedColorMode = {
      key: colorMode.key,
      attribute: colorMode.attribute,
      default: colorMode.default as ColorModeBootstrapValue['default'],
    }
  }

  const normalizedAppearance = appearance ? normalizeValue(appearance, 'appearance') : null

  return {
    storageKey,
    appearance: normalizedAppearance,
    colorMode: normalizedColorMode,
    choices: normalizedChoices,
    flags: normalizedFlags,
    respectExisting: input.respectExisting === true,
  }
}

function serializeForScript(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029')
}

/**
 * The pre-paint script, and the runtime that shares its rules.
 *
 * The directive existed to settle appearance before the first frame, and it
 * did that and stopped there. Everything *after* the first frame — the
 * settings control that changes the mode, persisting the choice, following the
 * system while the mode is `system` — was left to each application, which then
 * wrote a second implementation of the same rules by hand.
 *
 * Two implementations of one contract do not stay in step, and the way they
 * come apart is silent. `data-theme` is the proof: this script sets it, an
 * application's own `setColorMode` usually does not, so every runtime change
 * left the attribute describing the mode the page loaded in rather than the
 * one it is in.
 *
 * So the script publishes what it already knows how to do. `apply` is the
 * body of the bootstrap, reused rather than restated; `setColorMode` and
 * `setAppearance` write the same persisted object this script reads and then
 * call it; `watchSystem` re-applies on a `prefers-color-scheme` change while —
 * and only while — the stored mode is `system`.
 *
 * Every change dispatches `stx:appearance` on `window`, carrying the resolved
 * state. Applications with something outside the document to keep in step — a
 * native window whose material AppKit resolves against the *window's*
 * appearance, say — have one event to listen to instead of a wrapper around
 * every call site.
 *
 * Kept in one synchronous script rather than split into a module: the pre-paint
 * half must not wait for a fetch, and a runtime that arrived later would be
 * missing exactly when a settings panel binds to it.
 */
function generateBootstrap(options: NormalizedOptions): string {
  const config = serializeForScript(options)

  // Three things the emitted script does that are worth reading slowly, all
  // from stacksjs/stx#2050:
  //
  // `read` accepts a bare "dark" as well as a JSON object. A theme key holding
  // a bare string is the common shape in existing apps and is what
  // useColorMode writes under its own storageKey. JSON.parse throws on it, the
  // old catch swallowed the throw by design, and the resolver then fell to the
  // default -- so migrating a hand-written guard to this directive silently
  // discarded the stored preference of every existing user, with nothing to
  // warn that the formats disagreed.
  //
  // `write` puts back the shape it found. Reading a bare string and writing an
  // object would convert the app's storage out from under its own other
  // readers, which is the silent data loss #1788 was about. Only safe without
  // an appearance axis, since a bare string cannot carry one.
  //
  // `config.appearance` may be null, the colour-mode-only case, in which case
  // no second attribute is stamped and setAppearance is a no-op.
  //
  const sharedStorage = `
let pendingPreferences = {};
function read() {
  let stored = {};
  if (config.storageKey) {
    try {
      const raw = localStorage.getItem(config.storageKey);
      if (raw) {
        let parsed;
        try { parsed = JSON.parse(raw); } catch { parsed = raw; }
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          stored = parsed;
          format = "json";
        } else if (config.colorMode && typeof parsed === "string" && MODES.includes(parsed)) {
          stored[config.colorMode.key] = parsed;
          format = "string";
        }
      }
    } catch {}
  }
  return { ...stored, ...pendingPreferences };
}
function writePreference(key, value) {
  const stored = { ...read(), [key]: value };
  try {
    const bareMode = format === "string" && config.colorMode && !config.appearance && !hasSharedFlags;
    localStorage.setItem(config.storageKey, bareMode ? stored[config.colorMode.key] : JSON.stringify(stored));
    pendingPreferences = {};
  } catch {
    pendingPreferences = { ...pendingPreferences, [key]: value };
  }
}
`
  // Run again with the same settings (a client navigation between two layouts
  // that both carry it) it re-applies instead of adding a second set of
  // listeners.
  //
  // `forced` is captured ONCE, before the first apply, and never re-read.
  // apply() stamps both attributes, so a later call -- from watchSystem or
  // from a settings control -- would otherwise read this script's own stamp
  // back as a server-forced value and pin the theme permanently.
  return `<script data-stx-scoped data-stx-appearance-bootstrap>(function(){"use strict";const config=${config};const running=window.__stxAppearance;if(running&&JSON.stringify(running.config)===JSON.stringify(config)){running.apply();return}const root=document.documentElement;const MODES=["light","dark","system"];const hasSharedFlags=config.choices.length>0||config.flags.some(function(f){return !f.storageKey});const watchedKeys=[];if(config.storageKey)watchedKeys.push(config.storageKey);config.flags.forEach(function(f){if(f.storageKey&&!watchedKeys.includes(f.storageKey))watchedKeys.push(f.storageKey)});let format="json";let watching=false;let lastNativeMode=null;let rawAccent="";const forced=(function(){const found={colorMode:null,appearance:null};if(config.flags.length)found.flags={};if(config.choices.length)found.choices={};if(!config.respectExisting)return found;try{if(config.colorMode){const mode=root.getAttribute("data-"+config.colorMode.attribute);if(mode==="light"||mode==="dark")found.colorMode=mode}if(config.appearance){const name=root.getAttribute("data-"+config.appearance.attribute);if(config.appearance.allowed.includes(name))found.appearance=name}config.choices.forEach(function(c){const v=root.getAttribute("data-"+c.attribute);if(c.allowed.includes(v))found.choices[c.key]=v});config.flags.forEach(function(f){if(f.attribute){const v=root.getAttribute("data-"+f.attribute);if(v==="true"||v==="false")found.flags[f.name]=v==="true"}})}catch{}return found}());${sharedStorage}function readFlag(f,stored){if(forced.flags&&Object.prototype.hasOwnProperty.call(forced.flags,f.name))return forced.flags[f.name];if(f.storageKey){try{const raw=localStorage.getItem(f.storageKey);if(raw===null)return f.default;if(f.key){const parsed=JSON.parse(raw);if(parsed&&typeof parsed==="object"&&!Array.isArray(parsed)){const v=parsed[f.key];if(f.when!==null)return typeof v==="string"?v===f.when:f.default;if(typeof v==="boolean")return v}return f.default}if(f.when!==null){if(raw===f.when)return true;try{const parsed=JSON.parse(raw);if(typeof parsed==="string")return parsed===f.when}catch{}return false}if(raw==="true")return true;if(raw==="false")return false;try{const parsed=JSON.parse(raw);if(typeof parsed==="boolean")return parsed}catch{}return f.default}catch{return f.default}}const v=stored[f.key];if(f.when!==null)return typeof v==="string"?v===f.when:f.default;return typeof v==="boolean"?v:f.default}function resolve(){const stored=read();const state={};if(config.colorMode)state.colorMode=forced.colorMode||(MODES.includes(stored[config.colorMode.key])?stored[config.colorMode.key]:config.colorMode.default);if(config.appearance)state.appearance=forced.appearance||(config.appearance.allowed.includes(stored[config.appearance.key])?stored[config.appearance.key]:config.appearance.default);if(config.choices.length){const choices={};config.choices.forEach(function(c){choices[c.key]=(forced.choices&&forced.choices[c.key])||(c.allowed.includes(stored[c.key])?stored[c.key]:c.default)});state.choices=choices}if(config.flags.length){const flags={};config.flags.forEach(function(f){flags[f.name]=readFlag(f,stored)});state.flags=flags}return state}function prefersDark(){try{return matchMedia("(prefers-color-scheme: dark)").matches}catch{return false}}function adaptAccent(hex,dark){if(typeof hex!=="string")return"";const m=/^#([0-9a-f]{6})$/i.exec(hex.trim());if(!m)return"";const n=parseInt(m[1],16);let r=(n>>16)&255,g=(n>>8)&255,b=n&255;function ch(v){const c=v/255;return c<=0.03928?c/12.92:Math.pow((c+0.055)/1.055,2.4)}const lum=0.2126*ch(r)+0.7152*ch(g)+0.0722*ch(b);if(dark&&lum<0.18){const t=0.28;r=Math.round(r+(255-r)*t);g=Math.round(g+(255-g)*t);b=Math.round(b+(255-b)*t)}else if(!dark&&lum>0.42){const t=0.25;r=Math.round(r*(1-t));g=Math.round(g*(1-t));b=Math.round(b*(1-t))}return"#"+((1<<24)+(r<<16)+(g<<8)+b).toString(16).slice(1)}function applyAccent(hex,dark){if(!hex)return;const fill=adaptAccent(hex,dark)||hex;try{root.setAttribute("data-native-accent",fill);if(root.style&&typeof root.style.setProperty==="function"){root.style.setProperty("--native-accent",fill);root.style.setProperty("--native-accent-fill",fill)}}catch{}}function syncNativeTraits(dark){try{const sys=window.craft&&window.craft.system;if(!sys)return;if(typeof sys.reduceTransparency==="function"){Promise.resolve(sys.reduceTransparency()).then(function(v){if(typeof v==="boolean")root.setAttribute("data-reduce-transparency",v?"true":"false")}).catch(function(){})}if(typeof sys.increaseContrast==="function"){Promise.resolve(sys.increaseContrast()).then(function(v){if(typeof v==="boolean")root.setAttribute("data-increase-contrast",v?"true":"false")}).catch(function(){})}if(typeof sys.accentColor==="function"){Promise.resolve(sys.accentColor()).then(function(hex){if(typeof hex==="string"&&/^#[0-9a-f]{6}$/i.test(hex.trim())){rawAccent=hex.trim();applyAccent(rawAccent,dark)}}).catch(function(){})}}catch{}}function syncNativeWindow(mode){if(mode===lastNativeMode)return;try{const win=window.craft&&window.craft.window;if(win&&typeof win.setAppearance==="function"){lastNativeMode=mode;Promise.resolve(win.setAppearance(mode)).catch(function(){})}}catch{}}function apply(){const state=resolve();if(config.colorMode){const dark=state.colorMode==="dark"||(state.colorMode==="system"&&prefersDark());if(config.appearance)root.setAttribute("data-"+config.appearance.attribute,state.appearance);root.setAttribute("data-"+config.colorMode.attribute,state.colorMode);root.classList.toggle("dark",dark);root.dataset.theme=dark?"dark":"light";state.dark=dark;syncNativeWindow(state.colorMode);if(rawAccent)applyAccent(rawAccent,dark);syncNativeTraits(dark)}config.choices.forEach(function(c){root.setAttribute("data-"+c.attribute,state.choices[c.key])});if(config.flags.length){config.flags.forEach(function(f){const on=Boolean(state.flags[f.name]);if(f.className)root.classList.toggle(f.className,on);if(f.attribute)root.setAttribute("data-"+f.attribute,on?"true":"false")})}try{window.dispatchEvent(new CustomEvent("stx:appearance",{detail:state}))}catch{}return state}function store(key,allowed,value){if(allowed.includes(value))writePreference(key,value);return apply()}function setFlag(name,enabled){const f=config.flags.find(function(item){return item.name===name});if(!f)return apply();const on=Boolean(enabled);if(f.storageKey){try{if(f.key){let obj={};try{const parsed=JSON.parse(localStorage.getItem(f.storageKey)||"{}");if(parsed&&typeof parsed==="object"&&!Array.isArray(parsed))obj=parsed}catch{}obj[f.key]=f.when!==null?(on?f.when:""):on;localStorage.setItem(f.storageKey,JSON.stringify(obj))}else if(f.when!==null){if(on)localStorage.setItem(f.storageKey,f.when);else if(typeof localStorage.removeItem==="function")localStorage.removeItem(f.storageKey);else localStorage.setItem(f.storageKey,"")}else localStorage.setItem(f.storageKey,on?"true":"false")}catch{}}else writePreference(f.key,f.when!==null?(on?f.when:""):on);return apply()}function watchSystem(){if(watching)return;watching=true;if(config.colorMode){try{const mql=matchMedia("(prefers-color-scheme: dark)");if(mql&&typeof mql.addEventListener==="function")mql.addEventListener("change",function(){if(resolve().colorMode==="system")apply()})}catch{}}try{if(typeof window.addEventListener==="function"){window.addEventListener("storage",function(e){if(!e||e.key===null||watchedKeys.includes(e.key))apply()});if(config.colorMode){const refresh=function(){if(resolve().colorMode==="system")apply();else syncNativeTraits(root.dataset.theme==="dark")};window.addEventListener("focus",refresh);window.addEventListener("pageshow",refresh);window.addEventListener("craft:window:focus",refresh);window.addEventListener("craft:theme",refresh)}}if(config.colorMode&&typeof document.addEventListener==="function"){document.addEventListener("visibilitychange",function(){if(!document.hidden){if(resolve().colorMode==="system")apply();else syncNativeTraits(root.dataset.theme==="dark")}})}}catch{}}window.__stxAppearance={config:config,forced:forced,read:read,resolve:resolve,apply:apply,syncNativeTraits:syncNativeTraits,setColorMode:function(mode){return config.colorMode?store(config.colorMode.key,MODES,mode):apply()},setAppearance:function(name){return config.appearance?store(config.appearance.key,config.appearance.allowed,name):apply()},setChoice:function(key,value){const c=config.choices.find(function(item){return item.key===key});return c?store(c.key,c.allowed,value):apply()},setFlag:setFlag,watchSystem:watchSystem};apply();watchSystem()}());</script>`
}

function findClosingParenthesis(source: string, openIndex: number): number {
  let depth = 1
  let quote: string | null = null
  let escaped = false

  for (let index = openIndex + 1; index < source.length; index++) {
    const character = source[index]

    if (escaped) {
      escaped = false
      continue
    }
    if (quote) {
      if (character === '\\')
        escaped = true
      else if (character === quote)
        quote = null
      continue
    }
    if (character === '"' || character === '\'' || character === '`') {
      quote = character
      continue
    }
    if (character === '(')
      depth++
    else if (character === ')' && --depth === 0)
      return index
  }

  return -1
}

const OWNS_COLOR_MODE = /<script\b[^>]*\bdata-stx-appearance-bootstrap\b[^>]*>\(function\(\)\{"use strict";const config=\{[^<]*?"colorMode":\{/

/**
 * Whether the page's own `@appearanceBootstrap` handles light and dark.
 *
 * Such a page takes no `app.colorMode` boot script. Both write `data-theme`
 * and the `dark` class, from different storage keys, and the site-wide one
 * writes again on `pageshow` and whenever the tab comes back into view, so an
 * admin panel set to dark turned light under a site that follows the system.
 */
export function pageOwnsColorMode(html: string): boolean {
  return html.includes('data-stx-appearance-bootstrap') && OWNS_COLOR_MODE.test(html)
}

/**
 * Transform every `@appearanceBootstrap({...})` directive in a template.
 */
export function processAppearanceBootstrapDirective(
  template: string,
  context: Record<string, unknown>,
): string {
  if (!template.includes('@appearanceBootstrap'))
    return template
  let output = template
  const pattern = /@appearanceBootstrap\s*\(/g
  let match: RegExpExecArray | null

  while ((match = pattern.exec(output)) !== null) {
    const openIndex = match.index + match[0].length - 1
    const closeIndex = findClosingParenthesis(output, openIndex)
    if (closeIndex === -1)
      throw new Error('@appearanceBootstrap has an unclosed options object')

    const expression = output.slice(openIndex + 1, closeIndex).trim()
    const evaluated = safeEvaluate(`(${expression})`, context)
    const replacement = generateBootstrap(normalizeOptions(evaluated))

    output = output.slice(0, match.index) + replacement + output.slice(closeIndex + 1)
    pattern.lastIndex = match.index + replacement.length
  }

  return output
}
