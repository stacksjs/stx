/* eslint-disable prefer-const, style/max-statements-per-line, no-super-linear-backtracking, regexp/no-unused-capturing-group */
/**
 * Unified Component Renderer
 *
 * Replaces all existing component processing with a single `processComponents()`
 * entry point. Handles:
 *
 * 1. Built-in components (StxLink, StxImage, StxLoadingIndicator) — resolved
 *    via the component registry and rendered directly to HTML.
 * 2. File-based user components — resolved from the filesystem and rendered
 *    via `renderComponentWithSlot()`.
 * 3. `@component` directives — `@component('name', { props })...@endcomponent`.
 * 4. `@import` directives — `@import('ComponentName', './path/to/component')`.
 *
 * Props are categorized into static, serverDynamic, clientReactive, and events
 * through `parseComponentProps()` before being passed to the appropriate renderer.
 *
 * @module component-renderer
 */
import { buildStxIndex, componentImportCandidates, resolvePackageDir } from './component-resolution'
import { usesSharedImageApi } from './component-image-usage'
import type { StxOptions } from './types'
import type { ResolvedProps, RenderContext } from './component-registry'
import { registry } from './component-registry'
import { processConditionals } from './conditionals'
import { registerBuiltins } from './builtins'
import { forwardResolvedAttrs, forwardStaticAttrs, isFallthroughAttribute } from './builtins/attrs'
import { escapeAttr } from './builtins/escape'
import { decodeAttributeEntities, decodeStxProp, findComponentTags, parseMultilineAttributes, pascalToKebab, readBracedValue, restoreStashedScripts, stashScriptElements, unwrapBracedExpression, uppercaseHtmlTagSkip } from './component-processing'
import { maskAtElementPosition, matchHtmlComment, matchScriptElement, matchStyleElement, scanHtmlScriptElements } from './html-masking'
import { renderComponentWithSlot, userComponentFileExists } from './utils'
import { createSafeFunction, isExpressionSafe, safeEvaluateObject, freeIdentifiers } from './safe-evaluator'
import { BOOLEAN_ATTRIBUTE_SENTINEL } from './prop-sentinels'
import { COMPONENT_PASSTHROUGH_X_ATTRS } from './runtime-globals'
import { reactiveLoopScopes, siblingMarginChildren } from './server-bindings'
import { inheritedClientLoopNames, loopBoundNames, readsAnyName } from './loop-binding'
import { stripCommentsAndLiterals } from './strip-literals'
import { clientScriptNames } from './stx-virtual-ts'
import fs from 'node:fs'
import path from 'node:path'

/** Guard flag to ensure builtins are registered exactly once. */
let builtinsRegistered = false
// Shared with the builtins via a leaf module — importing it back from here
// would be a cycle (this file imports ./builtins).

/**
 * Standard HTML tags to exclude from component processing.
 * Any tag whose lowercase name appears here is treated as a native HTML element.
 */
import { htmlTags } from './component-tags'
export { rendersAsElement } from './component-tags'

const CALLED_NAME = /([\w$\u0080-\uFFFF]+)\s*\(/g

/**
 * Whether code calls one of these names, and not a member of that name. The
 * code is read once: a pattern per name made a page with hundreds of signals
 * read every attribute of every component hundreds of times.
 */
export function callsOneOf(code: string, names: ReadonlySet<string>): boolean {
  if (names.size === 0 || !code.includes('('))
    return false
  for (const call of code.matchAll(CALLED_NAME)) {
    if (names.has(call[1]!) && (code[call.index - 1] !== '.' || code.startsWith('...', call.index - 3)))
      return true
  }
  return false
}

const NO_SIGNALS: ReadonlySet<string> = new Set()
const signalNameSets = new WeakMap<string[], { length: number, names: ReadonlySet<string> }>()

/** A page hands one list to each of its components, and none of them changes it. */
function clientSignalNamesOf(list: unknown): ReadonlySet<string> {
  if (!Array.isArray(list) || list.length === 0)
    return NO_SIGNALS
  const known = signalNameSets.get(list)
  if (known?.length === list.length)
    return known.names
  const names = new Set<string>(list)
  signalNameSets.set(list, { length: list.length, names })
  return names
}

/**
 * Parse raw attribute key/value pairs into categorized `ResolvedProps`.
 *
 * Categories:
 * - `events` — attributes starting with `@` (event handlers)
 * - `serverDynamic` — `:prop` bindings that can be evaluated in the current context,
 *   or `__stx_` prefixed pre-evaluated values from loop processing
 * - `clientReactive` — `:prop` bindings that cannot be evaluated server-side
 *   (e.g., signal expressions or variables not in context)
 * - `static` — plain attributes and `{{ }}` interpolated values
 */
function parseComponentProps(
  rawProps: Record<string, string>,
  context: Record<string, any>,
  options: StxOptions,
  deferDynamicToClient = false,
  /**
   * Variables of the client loops this tag stands in, wherever those loops
   * were written. They shadow the server context and every global.
   */
  clientLoopNames: ReadonlySet<string> = new Set(),
): ResolvedProps {
  const resolved: ResolvedProps = {
    static: {},
    staticNames: {},
    serverDynamic: {},
    serverDynamicNames: {},
    clientReactive: {},
    events: {},
  }
  const clientSignalNames = clientSignalNamesOf(context.__stx_client_signal_names)

  const referencesClientSignal = (expression: string): boolean => {
    if (clientSignalNames.size === 0)
      return false

    const code = stripCommentsAndLiterals(expression)
    const leadingIdentifier = code.match(/^\s*[!+~(-]*\s*([a-zA-Z_$][\w$]*)/)?.[1]
    if (leadingIdentifier && clientSignalNames.has(leadingIdentifier))
      return true

    return callsOneOf(code, clientSignalNames)
  }

  // Alpine-style element directives that must remain passthrough so the
  // client-side signals runtime can bind them on the rendered DOM element,
  // rather than being captured as component prop bindings here.
  // Derived, not restated. This was a hand-kept list beside the runtime's own
  // X_HANDLED, and the two disagreed about exactly the pair the runtime added
  // last: x-tooltip and x-tooltip-position. Anything missing here is rewritten
  // to a `:` prop binding, so `x-tooltip="Settings"` on a component became
  // `:tooltip="Settings"` — a binding over an identifier that does not exist,
  // which loses the tooltip AND fails hydration for the whole page (#1830).
  const ALPINE_PASSTHROUGH = new Set(COMPONENT_PASSTHROUGH_X_ATTRS)

  // Vue-aligned: `<MyComp :nav-html="…" />` should arrive as `props.navHtml`
  // inside the component (and `const { navHtml } = defineProps()` must work).
  // HTML normalizes attribute names to lowercase, so authors writing
  // PascalCase / camelCase props on a kebab-cased element get kebab-case keys
  // back. Without this normalization the kebab key is unreachable from a JS
  // destructure (you can't write `const { nav-html } = …`) and silently
  // becomes undefined — which used to force userland workarounds like
  // pre-rendering the component's HTML and dropping it via `{{{ raw }}}`.
  //
  // `aria-*` and `data-*` are excluded. Those are not component props under any
  // reading — they are DOM attributes by specification, and the author who
  // wrote `aria-label` means the attribute of that exact name. Camelizing them
  // makes the value unreachable under the name it was written with AND, when a
  // builtin forwards unconsumed attributes onto real markup, emits the
  // nonexistent attribute `ariaLabel`.
  const kebabToCamel = (key: string): string => {
    if (!key.includes('-') || key.startsWith('@') || key.startsWith(':') || key.startsWith('x-') || key.startsWith('__'))
      return key
    if (key.startsWith('aria-') || key.startsWith('data-'))
      return key
    return key.replace(/-([a-z0-9])/g, (_, c) => c.toUpperCase())
  }

  /**
   * Record a static prop under its camelized name, remembering the spelling the
   * author used so a builtin forwarding it as an HTML attribute can restore it.
   */
  const setStatic = (attrName: string, value: string | boolean): void => {
    const propName = kebabToCamel(attrName)
    resolved.static[propName] = value
    if (propName !== attrName)
      resolved.staticNames[propName] = attrName
  }

  // Projected slot content can reach the recursive component renderer before
  // the page's Vue syntax pass. Expand models at the component boundary too;
  // otherwise v-model:value becomes a static vModel:value string and the
  // child receives neither its value nor its update event.
  const expandedProps = { ...rawProps }
  for (const [name, expression] of Object.entries(rawProps)) {
    const model = /^v-model(?::([a-zA-Z_][a-zA-Z0-9_]*))?((?:\.[a-zA-Z]+)*)$/.exec(name)
    if (!model) continue
    delete expandedProps[name]
    const prop = model[1] || 'modelValue'
    expandedProps[`:${prop}`] = expression
    expandedProps[`@update:${prop}`] = `${expression} = $event`
    if (model[2]) {
      const modifiers = model[2].slice(1).split('.').map(modifier => `${modifier}: true`).join(', ')
      expandedProps[`:${model[1] ? `${prop}Modifiers` : 'modelModifiers'}`] = `{ ${modifiers} }`
    }
  }

  for (const [rawAttrName, attrValue] of Object.entries(expandedProps)) {
    // Normalize x-propName to :propName for component prop bindings.
    // Alpine element-level directives stay passthrough.
    const attrName = (rawAttrName.startsWith('x-')
      && !ALPINE_PASSTHROUGH.has(rawAttrName)
      && !rawAttrName.startsWith('x-bind:')
      && !rawAttrName.startsWith('x-on:'))
      ? `:${rawAttrName.slice(2)}`
      : rawAttrName

    // --- Event attributes: @click, @submit.prevent, etc. ---
    if (attrName.startsWith('@')) {
      resolved.events[attrName] = attrValue
      continue
    }

    // --- Pre-evaluated props from loop processing: __stx_propName ---
    if (attrName.startsWith('__stx_')) {
      const propName = kebabToCamel(attrName.slice(6)) // Remove __stx_ prefix
      resolved.serverDynamic[propName] = decodeStxProp(attrValue as string, options)
      continue
    }

    // --- Dynamic binding: :prop="expression" or :prop (shorthand) ---
    if (attrName.startsWith(':')) {
      const propName = kebabToCamel(attrName.slice(1))
      // Shorthand: :propName with no value is equivalent to
      // :propName="propName". Keep an explicitly bound boolean
      // (`:propName="true"`) distinct so it is evaluated to a literal instead
      // of being rewritten to a same-named parent variable.
      const expression = attrValue === BOOLEAN_ATTRIBUTE_SENTINEL ? propName : attrValue

      // Colon-prefixed structural directives are client-owned by definition.
      // Evaluating them as ordinary props is incorrect for expressions such as
      // `typeof page === 'number'`: a loop variable absent from the server
      // context evaluates to false instead of throwing, which used to erase the
      // directive and render every component branch.
      if (propName === 'if' || propName === 'for' || propName === 'show') {
        resolved.clientReactive[propName] = expression
        continue
      }

      // A reactive loop owns the scope of every descendant binding. The
      // server context may contain a same-named placeholder object, which can
      // make expressions appear to evaluate successfully while baking broken
      // values such as `undefined logo` into component output. Native element
      // bindings already receive this protection in server-bindings; component
      // props need the same boundary.
      if (deferDynamicToClient) {
        resolved.clientReactive[propName] = expression
        continue
      }

      // The same boundary when the loop is not in this markup: a component's
      // slot is rendered on its own, away from the `:for` on the component
      // tag, and its names arrive in the context. A loop variable that shares
      // its name with an app global (an auto-imported `tile`) passed the
      // free-identifier check below as resolvable, was evaluated to undefined
      // and the binding was dropped.
      if (readsAnyName(expression, clientLoopNames)) {
        resolved.clientReactive[propName] = expression
        continue
      }

      // A client signal may deliberately shadow a static server prop with the
      // same name, then forward itself into a nested component. Evaluating the
      // expression against the server context sees the static value instead,
      // so `:title="title()"` becomes undefined and silently disappears. The
      // component script's recorded signal names are authoritative here.
      if (referencesClientSignal(expression)) {
        resolved.clientReactive[propName] = expression
        continue
      }

      try {
        if (!isExpressionSafe(expression)) {
          if (options.debug) {
            console.error(`Unsafe expression in :${propName} binding: ${expression}`)
          }
          resolved.clientReactive[propName] = expression
          continue
        }

        const contextKeys = Object.keys(context)
        // An expression naming something the server does not have is the
        // client's (loop variables from :for, signals from <script client>).
        // Checked before evaluating, not only when the result is undefined:
        // `remainingLabel + ' left'` evaluates on the server to the string
        // 'undefined left', which was then baked in and never bound.
        //
        // A global is the server's only when the client script does not
        // declare that name itself. An app's auto-imported helpers are
        // globals on the server, so a page whose client script had its own
        // `weekPercent()` saw `:style="{ flexGrow: weekPercent() }"` evaluated
        // against the app's `weekPercent(totals)`: the TypeError came back as
        // undefined and the binding vanished, so the bar never filled.
        //
        // The same holds for the render context. The serve path puts the
        // request's `query` object in it, and a slot is rendered in the
        // context of the component around it, whose props (a Modal's `title`)
        // are in it too. A client signal named `query` bound as
        // `<Input v-model:value="query" />` was evaluated against the context:
        // every dashboard search box opened holding "[object Object]". A name
        // the client script declares is the client's, as it already is for
        // bindings on plain elements (server-bindings.ts).
        const jsKeywords = new Set(['true', 'false', 'null', 'undefined', 'typeof', 'instanceof', 'in', 'of', 'new', 'this', 'return', 'void', 'delete', 'throw', 'if', 'else'])
        //
        // In a component's own template, inherited names leave out its props
        // and server names (utils.ts, renderComponentWithSlot), so a prop it
        // forwards stays its own. A binding its caller wrote in the slot, and
        // that reads the caller's client names, is recorded by expression and
        // stays the caller's.
        const declaredOnClient = new Set(Array.isArray(context.__stx_client_declared_names) ? context.__stx_client_declared_names as string[] : [])
        const callerClientBindings = Array.isArray(context.__stx_caller_client_bindings) ? context.__stx_caller_client_bindings as string[] : []
        const hasUnresolved = callerClientBindings.includes(expression.trim())
          || freeIdentifiers(expression).some(v => !jsKeywords.has(v) && (declaredOnClient.has(v) || (!contextKeys.includes(v) && !(v in globalThis))))
        if (hasUnresolved) {
          resolved.clientReactive[propName] = expression
          continue
        }

        const valueFn = createSafeFunction(expression, contextKeys)
        const evaluated = valueFn(...Object.values(context))

        resolved.serverDynamic[propName] = evaluated
        // Same round-trip as setStatic: a builtin forwarding this onto real
        // markup has to spell it the way the author wrote it.
        if (propName !== attrName.slice(1) && resolved.serverDynamicNames)
          resolved.serverDynamicNames[propName] = attrName.slice(1)
      }
      catch {
        // Evaluation failed — preserve for client
        resolved.clientReactive[propName] = expression
      }
      continue
    }

    // --- {{ }} interpolation ---
    if (typeof attrValue === 'string' && attrValue.includes('{{') && attrValue.includes('}}')) {
      // An interpolation over a client loop variable has no server value; it
      // is the same binding as `:prop`, so it becomes one for the browser to
      // evaluate per row rather than being baked in as the server's guess.
      const loopBinding = clientLoopInterpolation(attrValue, clientLoopNames)
      if (loopBinding !== null) {
        resolved.clientReactive[kebabToCamel(attrName)] = loopBinding
        continue
      }
      const singleExprMatch = attrValue.match(/^\{\{\s*([\s\S]+?)\s*\}\}$/)
      if (singleExprMatch) {
        // Entire value is a single expression
        try {
          const expression = singleExprMatch[1]
          if (isExpressionSafe(expression)) {
            const valueFn = createSafeFunction(expression, Object.keys(context))
            const evaluated = valueFn(...Object.values(context))
            setStatic(attrName, evaluated != null ? String(evaluated) : '')
          }
          else {
            if (options.debug) {
              console.error(`Unsafe expression in ${attrName}: ${expression}`)
            }
            setStatic(attrName, attrValue)
          }
        }
        catch (error) {
          if (options.debug) {
            console.error(`Error evaluating expression for ${attrName}:`, error)
          }
          setStatic(attrName, attrValue)
        }
      }
      else {
        // Mixed content — interpolate expressions within the string
        let result = attrValue
        const exprPattern = /\{\{\s*([\s\S]+?)\s*\}\}/g
        let match
        while ((match = exprPattern.exec(attrValue)) !== null) {
          try {
            const expression = match[1]
            if (!isExpressionSafe(expression)) {
              if (options.debug) {
                console.error(`Unsafe expression in ${attrName}: ${expression}`)
              }
              continue
            }
            const valueFn = createSafeFunction(expression, Object.keys(context))
            const evaluated = valueFn(...Object.values(context))
            result = result.replace(match[0], String(evaluated ?? ''))
          }
          catch (error) {
            if (options.debug) {
              console.error(`Error evaluating expression in ${attrName}:`, error)
            }
          }
        }
        setStatic(attrName, result)
      }
      continue
    }

    // --- Plain static attribute ---
    // Its value is HTML source, so `title="Tom &amp; Jerry"` names the string
    // `Tom & Jerry`. Only here: a value that arrived from an expression or from
    // the component's own script was never encoded, and decoding it would undo
    // escaping the application meant.
    setStatic(
      attrName,
      attrValue === BOOLEAN_ATTRIBUTE_SENTINEL ? 'true' : decodeAttributeEntities(attrValue),
    )
  }

  return resolved
}

/**
 * `value` as a client expression when one of its `{{ }}` reads a client loop
 * variable, otherwise null. A lone interpolation is its own expression; text
 * around interpolations becomes a template literal.
 */
/**
 * A component in a `space-y-*` stack loses its gap, silently.
 *
 * A component with a client scope is wrapped in `<div
 * data-stx-component-wrapper>`, which generates no box so that it stays out of
 * grid tracks and `.parent > .child` selectors. It is still an element to a
 * selector, though, and `space-y-*` / `space-x-*` put their margin on the
 * parent's direct children after the first -- so the margin lands on the
 * wrapper and is dropped, and the component renders flush against the sibling
 * before it. One dashboard had 81 such stacks across 61 templates, every gap 0,
 * and nothing said so (stacksjs/stx#2178).
 *
 * The wrapper cannot go (the native host identifies component boundaries by
 * it), so the useful thing is to name the stack: `gap` reaches through the
 * wrapper, because flex and grid items are the wrapper's children.
 */
const reportedMarginStacks = new Set<string>()

export function resetMarginStackWarnings(): void {
  reportedMarginStacks.clear()
}

/** Whether rendered component markup starts with the boxless scope wrapper. */
function rendersBoxlessWrapper(rendered: string): boolean {
  const opening = /^\s*(?:<!--[\s\S]*?-->\s*)*<(?:div|span)\b((?:[^>"']|"[^"]*"|'[^']*')*)>/.exec(rendered)
  // A deferred island keeps its box: the wrapper rule excludes `stx-hydrate`.
  return !!opening && /\sdata-stx-component-wrapper(?=[\s=]|$)/.test(opening[1]) && !/\sstx-hydrate(?=[\s=]|$)/.test(opening[1])
}

function warnComponentInMarginStack(tagName: string, utility: string, filePath: string): void {
  const key = `${filePath}\u0000${tagName}\u0000${utility}`
  if (reportedMarginStacks.has(key))
    return
  reportedMarginStacks.add(key)
  const axis = /space-x-/.test(utility) ? 'flex' : 'flex flex-col'
  const gap = utility.replace(/space-[xy]-/, 'gap-')
  console.warn(
    `[stx] <${tagName}> in ${filePath} is a later child of a "${utility}" stack, so it gets no spacing: `
    + `the utility puts its margin on the component's scope wrapper, which generates no box. `
    + `Use "${axis} ${gap}" on the parent instead -- gap reaches through the wrapper.`,
  )
}

/**
 * A component inside `<template :for>` loses the loop's bindings, silently.
 *
 * stx strips `<template>` wrappers during server processing, and a component
 * tag inside one renders its slot in a separate pass that no longer sees the
 * loop. The rows still appear and plain elements inside them still bind, so the
 * only visible symptom is a component whose props and slot expressions resolve
 * to nothing -- in one dashboard, every row's action buttons were invisible,
 * unlabelled squares (stacksjs/stx#2179).
 *
 * Put the directive on the element the loop repeats (`<tr :for>`, `<span :for
 * class="contents">`) and it binds. Saying so here is the difference between a
 * one-line change and a day spent reading the renderer.
 */
const reportedTemplateLoops = new Set<string>()

export function resetTemplateLoopWarnings(): void {
  reportedTemplateLoops.clear()
}

function warnComponentInTemplateLoop(tagName: string, filePath: string): void {
  const key = `${filePath}\u0000${tagName}`
  if (reportedTemplateLoops.has(key))
    return
  reportedTemplateLoops.add(key)
  console.warn(
    `[stx] <${tagName}> in ${filePath} is inside a <template :for>, so its props and slot expressions `
    + `will not see the loop variables and render empty. Put the directive on the element the loop `
    + `repeats instead -- <tr :for="..."> or <span :for="..." class="contents"> -- which binds correctly.`,
  )
}

function clientLoopInterpolation(value: string, clientLoopNames: ReadonlySet<string>): string | null {
  if (clientLoopNames.size === 0)
    return null
  const pattern = /\{\{\s*([\s\S]+?)\s*\}\}/g
  const parts = [...value.matchAll(pattern)]
  if (!parts.some(part => readsAnyName(part[1], clientLoopNames)))
    return null

  const single = value.match(/^\{\{\s*([\s\S]+?)\s*\}\}$/)
  if (single && parts.length === 1)
    return single[1]

  let literal = ''
  let cursor = 0
  for (const part of parts) {
    literal += value.slice(cursor, part.index).replace(/[`\\$]/g, ch => `\\${ch}`)
    literal += `\${${part[1]}}`
    cursor = part.index! + part[0].length
  }
  literal += value.slice(cursor).replace(/[`\\$]/g, ch => `\\${ch}`)
  return `\`${literal}\``
}

/**
 * Openers of an inline conditional group, and the token that closes each.
 *
 * A pair rather than a list, because the guard below needs both ends: a `@if(`
 * with no `@endif` is not a group, it is a mention.
 */
const TAG_CONDITIONAL_PAIRS: ReadonlyArray<readonly [RegExp, string]> = [
  [/@if\s*\(/, '@endif'],
  [/@unless\s*\(/, '@endunless'],
]

/**
 * Resolve an inline `@if(…)…@endif` group inside a component tag's attributes.
 *
 * On a plain element this needs no help: directives run after component
 * processing, so the group is still intact in the raw markup when
 * `processConditionals` reaches it. A component tag is consumed first, and
 * attribute parsing splits the group — `@if(active)data-active="true"` parses as
 * one `@`-prefixed attribute whose name happens to carry the condition, while
 * `aria-current="page"` parses as an ordinary static attribute. The first was
 * re-emitted onto the root element still spelled `@if(…)…` and handled later;
 * the second was separated from the group and forwarded unconditionally
 * (stacksjs/stx#1931).
 *
 * That failure is silent and it fails OPEN, which is the wrong direction:
 * `aria-current="page"` on every row tells a screen reader that every page is
 * the current one, and a leaked `tabindex="-1"` takes a whole nav out of tab
 * order. Conditional attributes are precisely what these groups hold.
 *
 * Resolved with the same `processConditionals` a plain element goes through, so
 * `@else` / `@elseif` behave identically and the two cannot drift.
 *
 * The well-formed check is a FAST PATH, not the safety property: it keeps the
 * conditional processor off the attribute string of every component tag in a
 * codebase, when almost none of them carry a group. Correctness for an
 * attribute value that merely mentions the text — `@click="say('@if(x)')"` —
 * comes from `processConditionals` itself, which needs a closing token before it
 * will touch anything; that is also exactly how the same string behaves on a
 * plain element, which is the point.
 *
 * Evaluation failure returns the attributes untouched: a broken condition should
 * cost the condition, not the whole tag.
 */
function resolveTagConditionals(
  attributesStr: string,
  context: Record<string, any>,
  filePath: string,
): string {
  if (!attributesStr.includes('@'))
    return attributesStr

  const wellFormed = TAG_CONDITIONAL_PAIRS.some(
    ([open, close]) => open.test(attributesStr) && attributesStr.includes(close),
  )
  if (!wellFormed)
    return attributesStr

  try {
    return processConditionals(attributesStr, context, filePath)
  }
  catch {
    return attributesStr
  }
}

/**
 * Parse ALL attributes from an attribute string, including @event and :dynamic
 * attributes. Unlike `parseMultilineAttributes()` (which skips @ and : attrs),
 * this captures everything so that `parseComponentProps` can categorize them.
 */
function parseAllAttributes(attributesStr: string): Record<string, string> {
  const props: Record<string, string> = {}
  let pos = 0
  const len = attributesStr.length

  while (pos < len) {
    // Skip whitespace (including newlines)
    while (pos < len && /\s/.test(attributesStr[pos])) {
      pos++
    }

    if (pos >= len)
      break

    // Read attribute name
    let name = ''
    while (pos < len && !/[\s=]/.test(attributesStr[pos])) {
      name += attributesStr[pos]
      pos++
    }

    if (!name)
      break

    // Skip whitespace
    while (pos < len && /\s/.test(attributesStr[pos])) {
      pos++
    }

    // Check for = sign
    if (pos < len && attributesStr[pos] === '=') {
      pos++ // Skip =

      // Skip whitespace after =
      while (pos < len && /\s/.test(attributesStr[pos])) {
        pos++
      }

      // Read value
      let value = ''
      if (pos < len && (attributesStr[pos] === '"' || attributesStr[pos] === '\'')) {
        const quote = attributesStr[pos]
        pos++ // Skip opening quote

        // Read until closing quote, handling escapes
        while (pos < len) {
          const char = attributesStr[pos]

          if (char === '\\' && pos + 1 < len) {
            pos++
            value += attributesStr[pos]
            pos++
            continue
          }

          if (char === quote) {
            pos++ // Skip closing quote
            break
          }

          value += char
          pos++
        }
      }
      else if (attributesStr[pos] === '{') {
        // JSX-style `prop={expr}`: consumed whole so the rest of an object
        // literal cannot become attribute names, and recorded as the colon
        // form so it evaluates exactly like `:prop="expr"` (stacksjs/stx#1956).
        //
        // The rewrite belongs HERE, not after parsing: only the parser knows
        // the braces were unquoted. Rewriting any fully-braced value later also
        // caught `prop="{{ expr }}"` -- ordinary interpolation -- and turned it
        // into an object literal, which rendered href="[object Object]".
        value = readBracedValue(attributesStr, pos)
        pos += value.length
        const expression = unwrapBracedExpression(value)
        if (expression !== null) {
          props[`:${name}`] = expression
          continue
        }
      }
      else {
        // Unquoted value (read until whitespace)
        while (pos < len && !/\s/.test(attributesStr[pos])) {
          value += attributesStr[pos]
          pos++
        }
      }

      props[name] = value
    }
    else {
      // Boolean attribute
      props[name] = BOOLEAN_ATTRIBUTE_SENTINEL
    }
  }

  return props
}

/**
 * Serialise forwarded `@`-attributes onto a component's root element.
 *
 * Every `@`-prefixed attribute is classified as an event, but structural
 * directives share the prefix — a signal-driven `@if`/`@else` chain is rewritten
 * into element attributes, so `@else` arrives here as a BARE attribute whose
 * value is the boolean sentinel. Emitting that verbatim wrote a NUL byte into
 * the response, which makes the document invalid UTF-8 and, worse, makes `grep`
 * treat it as binary and go silent — a verification step that greps rendered
 * HTML then returns nothing and reads as a pass (stacksjs/stx#1816).
 */
function serialiseForwardedEvents(events: Record<string, string>): string {
  return Object.entries(events)
    .map(([event, handler]) => (
      handler === BOOLEAN_ATTRIBUTE_SENTINEL
        ? event
        : `${event}="${escapeAttribute(handler)}"`
    ))
    .join(' ')
}

function escapeAttribute(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

function findUnresolvedBuiltinTags(template: string): string[] {
  const unresolved = new Set<string>()
  const tagRegex = /<([A-Z][A-Za-z0-9]*|stx-[a-z0-9-]+)\b[^>]*>/g
  let match: RegExpExecArray | null

  while ((match = tagRegex.exec(template)) !== null) {
    const name = match[1]
    if (registry.isBuiltin(name))
      unresolved.add(name)
  }

  return [...unresolved].sort()
}

/**
 * Process ES `import { A, B } from '<spec>'` statements inside `<script>` tags
 * for component tag registration. Registers each named import as a tag pointing
 * at the matching `.stx` file (resolved by component name within the package or
 * relative directory) and strips the import line from the script body so it
 * doesn't run as JS at template runtime.
 *
 * - `<spec>` may be a bare module specifier (resolved via node_modules walk) or
 *   a relative path to a directory or a single `.stx` file.
 * - Default imports (`import Foo from '...'`) are also supported when `<spec>`
 *   resolves to a single `.stx` file.
 * - Named imports referencing non-`.stx` exports are left untouched in the script.
 */
// Re-exported from its previous home. It moved to `safe-evaluator`, where the
// loop processor can reach it too, and this keeps the path it shipped under
// in 0.2.211 working.
export { freeIdentifiers }

export async function processESImports(
  template: string,
  context: Record<string, any>,
  filePath: string,
  options: StxOptions,
  dependencies: Set<string>,
): Promise<string> {
  // The import parser below requires whitespace after the keyword. A broad
  // substring check also sent ordinary CSS such as `!important` through a
  // document-wide script replacement whose callbacks changed nothing (#1945).
  if (!/import\s/.test(template)) return template

  if (!context.__importedComponents) {
    context.__importedComponents = new Map<string, string>()
  }
  const registered = context.__importedComponents as Map<string, string>

  const fromDir = path.dirname(filePath)
  const replacements: Array<{ start: number, end: number, value: string }> = []

  // Find all <script ...>...</script> blocks
  const scriptRe = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi
  for (const scriptMatch of template.matchAll(scriptRe)) {
    const [full, attrs, body] = scriptMatch
    // import { A, B as C } from 'spec'
    // import Default from 'spec'
    // (also matches multi-line forms)
    const importRe = /import\s+(?:(\{[^}]*\})|([A-Za-z_$][\w$]*))\s+from\s+['"]([^'"]+)['"]\s*;?\s*\n?/g
    let newBody = body
    let m: RegExpExecArray | null
    const removals: Array<{ start: number; end: number }> = []

    while ((m = importRe.exec(body)) !== null) {
      const [matchStr, namedBlock, defaultName, spec] = m

      // Resolve the spec to a directory or single file
      let pkgDir: string | null = null
      let singleFile: string | null = null

      if (spec.startsWith('.') || spec.startsWith('/')) {
        const abs = path.resolve(fromDir, spec)
        if (abs.endsWith('.stx')) {
          singleFile = abs
        }
        else {
          // Try as a single .stx file with extension
          const withExt = `${abs}.stx`
          try {
            if (fs.statSync(withExt).isFile()) singleFile = withExt
          }
          catch {
            // Not a file — try as directory
            try {
              if (fs.statSync(abs).isDirectory()) pkgDir = abs
            }
            catch {
              // Skip
            }
          }
        }
      }
      else {
        pkgDir = resolvePackageDir(spec, fromDir)
      }

      if (!pkgDir && !singleFile) continue // Leave as-is (regular JS import)

      let consumedAny = false

      const register = (name: string, file: string) => {
        registered.set(name, file)
        registered.set(name.toLowerCase(), file)
        const kebab = name.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase()
        registered.set(kebab, file)
        dependencies.add(file)
      }

      if (defaultName && singleFile) {
        register(defaultName, singleFile)
        consumedAny = true
      }
      else if (namedBlock) {
        // Parse "{ A, B as C, D }" — capture identifier and optional alias
        const names = namedBlock
          .slice(1, -1)
          .split(',')
          .map(n => n.trim())
          .filter(Boolean)
          .map((n) => {
            const asMatch = n.match(/^([A-Za-z_$][\w$]*)\s+as\s+([A-Za-z_$][\w$]*)$/)
            if (asMatch) return { source: asMatch[1], local: asMatch[2] }
            return { source: n, local: n }
          })

        const index = pkgDir ? buildStxIndex(pkgDir) : null
        for (const { source, local } of names) {
          let file: string | null = null
          if (singleFile) {
            file = singleFile
          }
          else if (index) {
            file = index.get(source)
              ?? index.get(source.toLowerCase())
              ?? index.get(source.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase())
              ?? null
          }
          if (file) {
            register(local, file)
            consumedAny = true
          }
        }
      }

      if (consumedAny) {
        removals.push({ start: m.index, end: m.index + matchStr.length })
      }
    }

    // Remove consumed imports from script body (in reverse to preserve indices)
    if (removals.length === 0) continue
    for (let i = removals.length - 1; i >= 0; i--) {
      newBody = newBody.slice(0, removals[i].start) + newBody.slice(removals[i].end)
    }
    replacements.push({
      start: scriptMatch.index,
      end: scriptMatch.index + full.length,
      value: `<script${attrs}>${newBody}</script>`,
    })
  }

  // Scanning is still required for component registration and dependency
  // tracking, but unchanged scripts should not force a new page-sized string.
  if (replacements.length === 0) return template

  const chunks: string[] = []
  let cursor = 0
  for (const replacement of replacements) {
    chunks.push(template.slice(cursor, replacement.start), replacement.value)
    cursor = replacement.end
  }
  chunks.push(template.slice(cursor))

  return chunks.join('')
}

/**
 * Process @import directives.
 *
 * Extracts `@import('path')` or `@import('path1', 'path2', ...)` directives,
 * resolves each component path to an absolute file path, registers them in
 * `context.__importedComponents`, tracks dependencies, and removes the
 * directives from the template.
 */
async function processImports(
  template: string,
  context: Record<string, any>,
  filePath: string,
  options: StxOptions,
  dependencies: Set<string>,
): Promise<string> {
  let output = template

  // Initialize imported components registry in context
  if (!context.__importedComponents) {
    context.__importedComponents = new Map<string, string>()
  }
  const importedComponents = context.__importedComponents as Map<string, string>

  // Match @import('path') or @import('path1', 'path2', ...)
  const importRegex = /@import\s*\(\s*([^)]+)\s*\)/g
  let match

  while ((match = importRegex.exec(output)) !== null) {
    const [fullMatch, pathsString] = match

    // Parse the paths (handle quoted strings separated by commas)
    const paths = pathsString
      .split(',')
      .map(p => p.trim().replace(/^['"]|['"]$/g, ''))
      .filter(p => p.length > 0)

    for (const componentPath of paths) {
      // Get the component name from the path (last segment)
      const segments = componentPath.split('/')
      const fileName = segments[segments.length - 1]
      // Remove .stx extension if present, convert to PascalCase for matching
      const baseName = fileName.replace(/\.stx$/, '')
      const componentName = baseName.includes('-')
        ? baseName.split('-').map(p => p.charAt(0).toUpperCase() + p.slice(1)).join('')
        : baseName.charAt(0).toUpperCase() + baseName.slice(1)

      // Resolve the full path
      let resolvedPath: string | null = null

      // Try different resolution strategies
      const possiblePaths = componentImportCandidates(componentPath, filePath, options)

      for (const tryPath of possiblePaths) {
        try {
          const stat = await Bun.file(tryPath).exists()
          if (stat) {
            resolvedPath = tryPath
            break
          }
        }
        catch {
          // Continue trying
        }
      }

      if (resolvedPath) {
        // Register the component for both PascalCase and kebab-case usage
        importedComponents.set(componentName, resolvedPath)
        importedComponents.set(baseName, resolvedPath)
        importedComponents.set(baseName.toLowerCase(), resolvedPath)
        // Also register kebab-case version
        const kebabCase = componentName.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase()
        importedComponents.set(kebabCase, resolvedPath)

        // Track as dependency
        dependencies.add(resolvedPath)

        if (options.debug) {
          console.log(`Imported component: ${componentName} -> ${resolvedPath}`)
        }
      }
      else if (options.debug) {
        console.warn(`Could not resolve imported component: ${componentPath}`)
      }
    }

    // Remove the @import directive from output
    output = output.replace(fullMatch, '')
    importRegex.lastIndex = 0
  }

  return output
}

/**
 * Process @component directives.
 *
 * Syntax: `@component('componentPath', { prop: value })...@endcomponent`
 *
 * Uses balanced parenthesis matching to support nested objects in the props
 * argument, then resolves the component and renders it via
 * `renderComponentWithSlot()`.
 */
async function processComponentDirectives(
  template: string,
  context: Record<string, any>,
  filePath: string,
  options: StxOptions,
  dependencies: Set<string>,
): Promise<string> {
  let output = template
  const componentsDir = options.componentsDir || 'components'

  // Use shared processedComponents set from context to prevent infinite recursion
  if (!context.__processedComponents) {
    context.__processedComponents = new Set<string>()
  }
  const processedComponents = context.__processedComponents as Set<string>

  // Find all component directives with balanced paren matching for nested objects
  const componentPat = /@component\s*\(/g
  let match: RegExpExecArray | null

  while ((match = componentPat.exec(output)) !== null) {
    const cStart = match.index
    const openP = cStart + match[0].length - 1
    let d = 1
    let p = openP + 1
    while (p < output.length && d > 0) {
      if (output[p] === '(') d++
      else if (output[p] === ')') {
        d--
        if (d === 0) break
      }
      p++
    }
    if (d !== 0) break
    const innerArgs = output.substring(openP + 1, p)
    const directiveEnd = p + 1 // position after closing paren

    // Parse: 'componentPath', optional { props }
    const pathMatch = innerArgs.match(/^\s*['"]([^'"]+)['"]/)
    if (!pathMatch) {
      // This directive stays literal. Restarting at zero would find the same
      // invalid call forever, blocking every request in the page process.
      componentPat.lastIndex = directiveEnd
      continue
    }
    const componentPath = pathMatch[1]
    let propsString: string | undefined
    const afterPath = innerArgs.slice(pathMatch[0].length)
    const propsMatch = afterPath.match(/^\s*,\s*/)
    if (propsMatch) {
      propsString = afterPath.slice(propsMatch[0].length).trim()
    }
    let props = {}

    // Parse props if provided — use safe evaluation to prevent code injection
    if (propsString) {
      try {
        props = safeEvaluateObject(propsString, context)
      }
      catch (error: unknown) {
        const msg = error instanceof Error ? error.message : String(error)
        output = output.replace(output.substring(cStart, directiveEnd), `[Error parsing component props: ${msg}]`)
        continue
      }
    }

    // Check for @endcomponent to extract slot content
    let slotContent = ''
    let fullMatchEnd = directiveEnd
    const afterDirective = output.substring(directiveEnd)
    const endComponentMatch = afterDirective.match(/^([\s\S]*?)@endcomponent/)
    if (endComponentMatch) {
      slotContent = endComponentMatch[1].trim()
      fullMatchEnd = directiveEnd + endComponentMatch[0].length
    }

    // Process the component
    const processedContent = await renderComponentWithSlot(
      componentPath,
      props,
      slotContent,
      componentsDir,
      context,
      filePath,
      options,
      processedComponents,
      dependencies,
    )

    // Replace in the output
    output = output.substring(0, cStart) + processedContent + output.substring(fullMatchEnd)

    // Reset regex index to start from the beginning
    componentPat.lastIndex = 0
  }

  return output
}

/**
 * Process custom element tags (kebab-case, PascalCase, and single-word lowercase).
 *
 * For each matched tag:
 * 1. Parse all attributes via `parseAllAttributes()`
 * 2. Categorize props via `parseComponentProps()`
 * 3. If the tag is a builtin → call its `render()` function directly
 * 4. Otherwise → resolve as a file component and call `renderComponentWithSlot()`
 *
 * Tags are processed in reverse document order to preserve source indices.
 */
const KEBAB_TAG_PATTERN = /[a-z][a-z0-9]*-[a-z0-9-]*/
const PASCAL_TAG_PATTERN = /[A-Z][a-zA-Z0-9]*/
const LOWERCASE_TAG_PATTERN = /[a-z][a-z0-9]*/
const UPPERCASE_HTML_SKIP = uppercaseHtmlTagSkip(htmlTags)

function isCommonLowerHtmlTag(html: string, start: number, len: number): boolean {
  const c0 = html.charCodeAt(start)
  switch (len) {
    case 1:
      return c0 === 112 || c0 === 97 || c0 === 98 || c0 === 105 || c0 === 115 || c0 === 117
    case 2: {
      const c1 = html.charCodeAt(start + 1)
      if (c0 === 108 && c1 === 105) return true // li
      if (c0 === 117 && c1 === 108) return true // ul
      if (c0 === 111 && c1 === 108) return true // ol
      if (c0 === 104 && c1 >= 49 && c1 <= 54) return true // h1..h6
      if (c0 === 116 && (c1 === 114 || c1 === 100 || c1 === 104)) return true // tr, td, th
      if ((c0 === 98 || c0 === 104) && c1 === 114) return true // br, hr
      return c0 === 101 && c1 === 109 // em
    }
    case 3:
      if (c0 === 100) return html.startsWith('iv', start + 1) // div
      if (c0 === 115) return html.startsWith('vg', start + 1) // svg
      if (c0 === 105) return html.startsWith('mg', start + 1) // img
      if (c0 === 110) return html.startsWith('av', start + 1) // nav
      if (c0 === 112) return html.startsWith('re', start + 1) // pre
      return false
    case 4:
      if (c0 === 115) return html.startsWith('pan', start + 1) // span
      if (c0 === 112) return html.startsWith('ath', start + 1) // path
      if (c0 === 102) return html.startsWith('orm', start + 1) // form
      if (c0 === 109) return html.startsWith('ain', start + 1) || html.startsWith('eta', start + 1) // main, meta
      if (c0 === 108) return html.startsWith('ink', start + 1) || html.startsWith('ine', start + 1) // link, line
      if (c0 === 99) return html.startsWith('ode', start + 1) // code
      if (c0 === 114) return html.startsWith('ect', start + 1) // rect
      if (c0 === 104) return html.startsWith('ead', start + 1) || html.startsWith('tml', start + 1) // head, html
      if (c0 === 98) return html.startsWith('ody', start + 1) // body
      return false
    case 5:
      if (c0 === 105) return html.startsWith('nput', start + 1) // input
      if (c0 === 108) return html.startsWith('abel', start + 1) // label
      if (c0 === 115) return html.startsWith('tyle', start + 1) // style
      if (c0 === 116) return html.startsWith('able', start + 1) || html.startsWith('head', start + 1) || html.startsWith('body', start + 1) || html.startsWith('itle', start + 1) // table, thead, tbody, title
      return false
    case 6:
      if (c0 === 98) return html.startsWith('utton', start + 1) // button
      if (c0 === 115) return html.startsWith('cript', start + 1) || html.startsWith('elect', start + 1) || html.startsWith('trong', start + 1) // script, select, strong
      if (c0 === 111) return html.startsWith('ption', start + 1) // option
      if (c0 === 104) return html.startsWith('eader', start + 1) // header
      if (c0 === 102) return html.startsWith('ooter', start + 1) // footer
      if (c0 === 99) return html.startsWith('ircle', start + 1) // circle
      return false
    case 7:
      return c0 === 115 && html.startsWith('ection', start + 1) // section
    case 8:
      return c0 === 116 && (html.startsWith('emplate', start + 1) || html.startsWith('extarea', start + 1)) // template, textarea
    default:
      return false
  }
}

/**
 * Fast linear pre-scan proving an HTML string contains no custom component
 * tags (PascalCase, kebab-case, or unknown lowercase tags). Returns `false`
 * only when every opening `<tag` token is a standard lowercase or all-caps
 * HTML tag in `htmlTags`.
 */
export function hasPotentialComponentTag(html: string): boolean {
  const len = html.length
  let pos = html.indexOf('<')
  while (pos !== -1) {
    const start = pos + 1
    if (start >= len)
      return false
    const first = html.charCodeAt(start)
    const isLowerStart = first >= 97 && first <= 122
    const isUpperStart = first >= 65 && first <= 90
    if (isLowerStart || isUpperStart) {
      let end = start + 1
      let hasUpper = isUpperStart
      let hasLower = isLowerStart
      let hasHyphen = false
      while (end < len) {
        const c = html.charCodeAt(end)
        if (c >= 97 && c <= 122) {
          hasLower = true
          end++
        }
        else if (c >= 65 && c <= 90) {
          hasUpper = true
          end++
        }
        else if (c >= 48 && c <= 57) {
          end++
        }
        else if (c === 45) {
          hasHyphen = true
          end++
        }
        else {
          break
        }
      }
      if (hasHyphen || (hasUpper && hasLower))
        return true
      if (isLowerStart && isCommonLowerHtmlTag(html, start, end - start)) {
        pos = html.indexOf('<', end)
        continue
      }
      const name = html.slice(start, end)
      if (isUpperStart ? !htmlTags.has(name.toLowerCase()) : !htmlTags.has(name))
        return true
      pos = html.indexOf('<', end)
      continue
    }
    pos = html.indexOf('<', start)
  }
  return false
}

function recordClientDeclaredNames(
  html: string,
  context: Record<string, any>,
  alreadyCommentMasked = false,
): void {
  if (!(html.includes('<s') || html.includes('<S')) || !/<script\b/i.test(html))
    return
  const source = !alreadyCommentMasked && html.includes('<!--')
    ? maskAtElementPosition(
        html,
        matchHtmlComment,
        (_token, index) => `\x00STX_CLIENT_COMMENT_${index}\x00`,
        'STX_CLIENT_COMMENT:0',
      ).output
    : html
  const declaredOnClient = clientScriptNames(source)
  if (declaredOnClient.size > 0) {
    const inherited = Array.isArray(context.__stx_client_declared_names) ? context.__stx_client_declared_names as string[] : []
    context.__stx_client_declared_names = [...new Set([...inherited, ...declaredOnClient])]
  }
}

async function processCustomElementTags(
  template: string,
  context: Record<string, any>,
  filePath: string,
  options: StxOptions,
  dependencies: Set<string>,
): Promise<string> {
  if (!template) return template
  let output = template
  const componentsDir = options.componentsDir || 'components'

  // Use shared processedComponents set from context to prevent infinite recursion
  if (!context.__processedComponents) {
    context.__processedComponents = new Set<string>()
  }
  const processedComponents = context.__processedComponents as Set<string>

  // Stash <script> bodies behind sentinel markers before the three-pass
  // scan so JS string literals like Leaflet's `div.innerHTML = '<v:shape ...>'`
  // aren't mis-resolved as component references. Pre-fix
  // (stacksjs/stx#1730) the lowercase pass below caught the `v` inside
  // `<v:shape>` (the regex charset doesn't include `:`), couldn't find a
  // `v.stx`, and injected the ENOENT error string verbatim into the
  // emitted JS — producing an unbalanced quote chain that crashed the
  // browser parser with a misleading "Unexpected identifier 'v'" pointing
  // into Leaflet's internals. Markers use NUL bytes so they can't appear
  // in legitimate input. The same shape is mirrored in
  // component-processing.ts for defense.
  // What the page's own client script declares or imports, for the props of
  // the components below it (and, through the context, in their slots).
  recordClientDeclaredNames(output, context, true)
  // Skip `<script>` ranges directly inside `findComponentTags` rather than
  // rebuilding the whole document to stash/restore scripts on every pass (#1945).
  // Only fall back to stashing when a matched component tag actually encloses a
  // `<script>` inside its slot content.
  let scriptRangesSource: string | undefined
  let scriptRanges: ReturnType<typeof scanHtmlScriptElements> = []
  // Client loop variables this markup inherits from a loop it was cut out of
  // (it is a component's slot; see renderComponentWithSlot).
  const inheritedLoopNames = inheritedClientLoopNames(context)
  let loopScopeSource: string | undefined
  let loopScopes: ReturnType<typeof reactiveLoopScopes> = []

  // Process kebab-case components (e.g., <my-component />)
  if (output.includes('-')) {
    output = await processTagsWithParser(output, KEBAB_TAG_PATTERN, false)
  }

  // Process PascalCase components (e.g., <MyComponent />) - skip HTML tags
  // SHOUTED in caps (<STYLE>, <DIV>), which are elements, not components.
  output = await processTagsWithParser(output, PASCAL_TAG_PATTERN, true, UPPERCASE_HTML_SKIP)

  // Process single-word lowercase components (e.g., <card />) - skip HTML tags
  output = await processTagsWithParser(output, LOWERCASE_TAG_PATTERN, false, htmlTags)

  return output

  /**
   * Find and process all component tags matching the given pattern.
   */
  async function processTagsWithParser(
    html: string,
    tagPattern: RegExp,
    isPascalCase: boolean,
    skipTags?: Set<string> | ((tagName: string) => boolean),
  ): Promise<string> {
    if (!html) return html
    let result = html

    if (scriptRangesSource !== result) {
      scriptRangesSource = result
      scriptRanges = /<script\b/i.test(result) ? scanHtmlScriptElements(result) : []
    }

    // Find all matching component tags outside `<script>` elements
    let tags = findComponentTags(result, tagPattern, skipTags, scriptRanges)
    if (tags.length === 0) return result

    // If a matched component tag wraps a `<script>` inside its slot, stash
    // scripts for this pass so slot rendering sees the same NUL sentinels.
    let stashed: ReturnType<typeof stashScriptElements> | null = null
    if (scriptRanges.length > 0) {
      let si = 0
      for (let ti = 0; ti < tags.length; ti++) {
        const tag = tags[ti]
        while (si < scriptRanges.length && scriptRanges[si].end <= tag.startIndex)
          si++
        if (si < scriptRanges.length && scriptRanges[si].start < tag.endIndex) {
          stashed = stashScriptElements(result)
          result = stashed.output
          tags = findComponentTags(result, tagPattern, skipTags)
          if (tags.length === 0)
            return stashed.restore(result)
          break
        }
      }
    }
    // Scanned per pass, over the string the tag offsets index into: an earlier
    // pass has already replaced tags and moved everything after them.
    if (loopScopeSource !== result) {
      loopScopeSource = result
      loopScopes = reactiveLoopScopes(result)
    }
    const clientLoopScopes = loopScopes
    // Later children of a `space-y-*` / `space-x-*` stack, scanned only when the
    // markup names such a utility at all and only once a wrapped component
    // actually turns up inside it (stacksjs/stx#2178).
    const mayStackSiblings = !options._nativeHostAttrs && /space-[xy]-/.test(result)
    let marginChildren: Map<number, string> | undefined

    // What each tag is replaced by, if anything. Collected rather than spliced
    // in one at a time: a splice rebuilds the whole document, so N component
    // tags used to mean N rebuilds of the page -- 540KB per render on a
    // component-dense page, for a document that only needed assembling once
    // (#1945). A tag with no entry here keeps its original text.
    const replacements = new Map<number, string>()

    // Still processed from end to start. The order is not about indices any
    // more -- those all refer to the pre-loop scan of `result` -- but rendering
    // a component consumes scope ids from a per-render sequence, so the order
    // in which they are rendered is observable in the output.
    for (let i = tags.length - 1; i >= 0; i--) {
      const tag = tags[i]

      const componentPath = isPascalCase ? pascalToKebab(tag.tagName) : tag.tagName

      // Parse ALL attributes (including @ and : prefixed ones). Inline
      // conditional groups are resolved first — attribute parsing would split
      // one apart and leak everything after its first attribute (#1931).
      const rawProps = parseAllAttributes(resolveTagConditionals(tag.attributes, context, filePath))

      // Categorize into ResolvedProps
      const enclosingLoops = clientLoopScopes.filter(({ start, end }) => tag.startIndex >= start && tag.startIndex < end)
      if (enclosingLoops.some(loop => loop.tag === 'template'))
        warnComponentInTemplateLoop(tag.tagName, filePath)
      const inClientLoop = enclosingLoops.length > 0
      // Every loop variable in scope at this tag -- including those of a
      // `:for` on the tag itself, which its other attributes and its slot
      // both see.
      const loopNames = new Set(inheritedLoopNames)
      for (const loop of enclosingLoops) {
        for (const name of loop.names)
          loopNames.add(name)
      }
      const resolvedProps = parseComponentProps(rawProps, context, options, inClientLoop, loopNames)
      if (typeof resolvedProps.clientReactive.for === 'string') {
        for (const name of loopBoundNames(resolvedProps.clientReactive.for))
          loopNames.add(name)
      }

      // --- Check if this is a builtin component ---
      // A project-authored component file of the same name takes precedence so
      // users can override built-ins (e.g. a custom `components/Icon.stx`
      // shadowing the built-in Lucide `Icon`).
      //
      // The native primitives are components of last resort and nobody's
      // override: a built-in is the web's own implementation of its name.
      // Counted as a user file, the primitive `Icon` took every `<Icon>` on a
      // web page from the built-in's SVG and drew an empty
      // `<span data-native="Icon">`. A render target that owns the name (a
      // native screen's `_targetComponentDirs`) still takes it.
      const builtinDef = registry.getBuiltin(tag.tagName)
      const overriddenByUser = builtinDef
        ? await userComponentFileExists(tag.tagName, componentsDir, context, filePath, { ...options, _nativePrimitivesFallback: undefined })
        : false
      const sharedImage = tag.tagName === 'Image'
        && usesSharedImageApi([
          ...Object.keys(resolvedProps.static), ...Object.keys(resolvedProps.serverDynamic), ...Object.keys(resolvedProps.clientReactive),
        ], Object.keys(resolvedProps.events), { ...resolvedProps.static, ...resolvedProps.serverDynamic })
        && ((options as StxOptions & { _pluginComponentDirs?: string[] })._pluginComponentDirs ?? []).some(dir => buildStxIndex(dir).has('Image'))

      if (builtinDef && !overriddenByUser && !sharedImage) {
        // Build the render context
        const renderCtx: RenderContext = {
          context,
          filePath,
          options,
          dependencies,
        }

        // Render the builtin directly
        let rendered = builtinDef.render(resolvedProps, tag.content, renderCtx)

        // Forward parent events to the builtin's concrete root before a
        // structural client binding wraps it in <template>. Events placed on
        // that inert wrapper never reach the rendered anchor/button.
        if (Object.keys(resolvedProps.events).length > 0) {
          const eventAttrs = serialiseForwardedEvents(resolvedProps.events)
          rendered = rendered.replace(/^(\s*<[a-zA-Z][a-zA-Z0-9-]*)/, `$1 ${eventAttrs}`)
        }

        // Emit clientReactive bindings on the rendered output (same as file components)
        // This preserves :for, :to, :text etc. that couldn't be evaluated server-side
        if (Object.keys(resolvedProps.clientReactive).length > 0) {
          rendered = emitClientReactiveAttrs(rendered, resolvedProps.clientReactive)
        }

        replacements.set(i, rendered)
        continue
      }

      // Preserve standards-compliant Custom Elements when no file component
      // exists. This lets libraries register elements such as <video-player>
      // without requiring an empty proxy .stx component for every tag.
      if (!isPascalCase && tag.tagName.includes('-') && !await userComponentFileExists(componentPath, componentsDir, context, filePath, options)) {
        continue
      }

      // --- File-based component ---

      // Merge static + serverDynamic into a single props object for renderComponentWithSlot
      const mergedProps: Record<string, unknown> = {}

      for (const [key, value] of Object.entries(resolvedProps.static)) {
        mergedProps[key] = value
      }

      for (const [key, value] of Object.entries(resolvedProps.serverDynamic)) {
        mergedProps[key] = value
      }

      // Render the file component
      const renderMetadata = {
        declaredProps: new Set<string>(),
        consumedProps: new Set<string>(),
        reactiveProps: Object.keys(resolvedProps.clientReactive),
        events: Object.keys(resolvedProps.events),
      }
      const processedContent = await renderComponentWithSlot(
        componentPath,
        mergedProps,
        // Scripts are stashed while component tags are scanned so tag-like
        // JavaScript cannot be mistaken for markup. Restore sentinels in the
        // caller-owned slot before rendering the component; otherwise the
        // slot pipeline never sees the script and cannot hoist it back into
        // the caller's page scope.
        stashed ? stashed.restore(tag.content) : tag.content,
        componentsDir,
        context,
        filePath,
        options,
        processedComponents,
        dependencies,
        [...loopNames],
        renderMetadata,
        tag.tagName,
      )

      if (mayStackSiblings && rendersBoxlessWrapper(processedContent)) {
        marginChildren ??= siblingMarginChildren(result)
        const utility = marginChildren.get(tag.startIndex)
        if (utility)
          warnComponentInMarginStack(tag.tagName, utility, filePath)
      }

      let finalContent = processedContent

      // Native primitives are ordinary file components, but their concrete
      // host root must retain caller-owned props such as testID, source and
      // accessibilityLabel. Individual primitive templates should only need
      // to declare props they consume; forward every other resolved prop once.
      finalContent = forwardHostAttrs(finalContent, resolvedProps, renderMetadata.declaredProps, renderMetadata.consumedProps, options._nativeHostAttrs)

      if (options._nativeHostAttrs) {
        const names = renderMetadata.reactiveProps
          .filter(name => !renderMetadata.consumedProps.has(name) && !['if', 'for', 'show', 'key', 'ref'].includes(name))
          .map(pascalToKebab)
        const hostRoot = findRenderedComponentHostRoot(finalContent, true)
        if (names.length && hostRoot) {
          // Parent expressions still evaluate on the scope wrapper. Mark the
          // concrete control so the native host can deliver unconsumed attrs
          // there without evaluating caller expressions in the child scope.
          if (!Object.hasOwn(parseAllAttributes(finalContent.slice(hostRoot.insertPos, hostRoot.tagEnd)), 'data-stx-native-host-root')) {
            finalContent = finalContent.slice(0, hostRoot.insertPos)
              + ' data-stx-native-host-root="true"' + finalContent.slice(hostRoot.insertPos)
          }
          const scopeRoot = findRenderedComponentRoot(finalContent)!
          finalContent = finalContent.slice(0, scopeRoot.insertPos)
            + ` data-stx-native-forward="${names.join(' ')}"` + finalContent.slice(scopeRoot.insertPos)
        }
        // Stateless child components have no scope wrapper. Stamp a resolved
        // target so an enclosing component cannot claim the child's marker.
        const ownedRoot = findRenderedComponentHostRoot(finalContent, true)
        if (ownedRoot) {
          const attrs = parseAllAttributes(finalContent.slice(ownedRoot.insertPos, ownedRoot.tagEnd))
          const componentRoot = findRenderedComponentRoot(finalContent)!
          const rootAttrs = parseAllAttributes(finalContent.slice(componentRoot.insertPos, componentRoot.tagEnd))
          if (Object.hasOwn(attrs, 'data-stx-native-host-root') && !Object.hasOwn(rootAttrs, 'data-stx-native-host-owner')) {
            finalContent = finalContent.slice(0, componentRoot.insertPos)
              + ' data-stx-native-host-owner' + finalContent.slice(componentRoot.insertPos)
          }
        }
      }

      // Forward @event attributes from parent to component's root element.
      // This connects parent handlers to child defineEmits() — the child emits
      // a CustomEvent that bubbles up, and the root element's @event listener catches it.
      if (Object.keys(resolvedProps.events).length > 0) {
        const root = findRenderedComponentRoot(finalContent)
        if (root) {
          const eventAttrs = serialiseForwardedEvents(resolvedProps.events)
          const parentEvents = Object.keys(resolvedProps.events)
            .map(event => event.replace(/^@/, '').split('.')[0])
            .join(' ')
          finalContent = finalContent.substring(0, root.insertPos)
            + ` data-stx-parent-events="${parentEvents}" ${eventAttrs}`
            + finalContent.substring(root.insertPos)
        }
      }

      // Apply structural client bindings after event forwarding. :if/:for may
      // wrap the component in an inert <template>; the listener belongs on the
      // concrete component root inside that wrapper.
      if (Object.keys(resolvedProps.clientReactive).length > 0) {
        finalContent = emitClientReactiveAttrs(finalContent, resolvedProps.clientReactive, renderMetadata.consumedProps)
      }

      // Replace the tag with processed content
      replacements.set(i, finalContent)
    }

    if (replacements.size === 0)
      return stashed ? stashed.restore(result) : result

    // The one rebuild. Forward this time, because the offsets index into the
    // string the scan ran over and nothing in the loop above modified it.
    const chunks: string[] = []
    let cursor = 0
    for (let i = 0; i < tags.length; i++) {
      const replacement = replacements.get(i)
      if (replacement === undefined)
        continue
      if (tags[i].startIndex > cursor)
        chunks.push(result.slice(cursor, tags[i].startIndex))
      chunks.push(replacement)
      cursor = tags[i].endIndex
    }
    if (cursor < result.length)
      chunks.push(result.slice(cursor))

    const assembled = chunks.join('')
    return stashed ? stashed.restore(assembled) : assembled
  }
}

/**
 * Emit caller-owned client-reactive bindings on rendered component output.
 *
 * Reactive props and `:show` bind to the rendered root. Structural `:if` and
 * `:for` directives wrap the whole expansion so a parent controls the complete
 * component, including setup scripts and children with their own root
 * conditionals.
 */
// eslint-disable-next-line pickier/no-unused-vars
function emitClientReactiveAttrs(html: string, clientReactive: Record<string, string>, consumedProps: Set<string> = new Set()): string {
  const componentControlBindings = new Set(['if', 'for'])
  /*
   * `:show` hides the rendered root, unless the component reads `show` as a
   * prop of its own (`useReactiveProp('show')`, as Notification and Tooltip
   * do): then the parent's binding is that prop and the component decides
   * what showing means. Bound as the root's display instead, the prop never
   * arrived and `<Notification :show="saved()">` stayed hidden
   * (stacksjs/stx#2327).
   */
  const rootStructuralBindings = new Set(consumedProps.has('show') ? [] : ['show'])
  const rootBindings = Object.entries(clientReactive)
    .filter(([key]) => !componentControlBindings.has(key))
  const parentBindings = rootBindings
    .filter(([key]) => !rootStructuralBindings.has(key))
    .map(([key]) => pascalToKebab(key))
    .join(' ')

  let output = html
  const root = rootBindings.length > 0
    ? findRenderedComponentRoot(output)
    : null

  if (root) {
    const reactiveAttrs = rootBindings
    .map(([key, expr]) => `:${pascalToKebab(key)}="${expr.replace(/"/g, '&quot;')}"`)
    .join(' ')
    const parentBindingAttr = parentBindings
      ? ` data-stx-parent-bindings="${parentBindings}"`
      : ''

    output = output.substring(0, root.insertPos)
      + `${parentBindingAttr} ${reactiveAttrs}`
      + output.substring(root.insertPos)
  }

  const ifExpression = clientReactive.if
  if (ifExpression) {
    output = `<template :if="${ifExpression.replace(/"/g, '&quot;')}">${output}</template>`
  }

  const forExpression = clientReactive.for
  if (forExpression) {
    const key = clientReactive.key
    const keyAttribute = key ? ` :key="${key.replace(/"/g, '&quot;')}"` : ''
    output = `<template :for="${forExpression.replace(/"/g, '&quot;')}"${keyAttribute}>${output}</template>`
  }

  return output
}

/**
 * Forward DOM attributes onto a file component's concrete root.
 *
 * Native primitives accept unknown host props, but a shared component's
 * consumed API props stay private even when its root targets a native type.
 * Ordinary file components only receive DOM fallthrough attrs;
 * component API props such as `variant` remain private unless the component
 * explicitly renders them.
 */
function forwardHostAttrs(html: string, props: ResolvedProps, declaredProps = new Set<string>(), consumedProps = new Set<string>(), nativeTarget = false): string {
  // `slot="name"` names a slot of the component around this one, which reads it
  // off its direct children. A self-closing tag is rendered before the component
  // it is written in, and with signals it comes out inside a scope wrapper: the
  // wrapper is the direct child then, and the name on the root inside it was
  // read by nobody, so the component landed in the default slot.
  const slotName = props.static.slot
  if (typeof slotName === 'string' && !declaredProps.has('slot') && !consumedProps.has('slot')) {
    const wrapper = findRenderedComponentRoot(html)
    if (wrapper && hasOpeningAttrToken(html, wrapper.insertPos, wrapper.tagEnd, 'data-stx-component-wrapper')) {
      html = `${html.slice(0, wrapper.insertPos)} slot="${escapeAttr(slotName)}"${html.slice(wrapper.insertPos)}`
      const { slot: _slot, ...rest } = props.static
      props = { ...props, static: rest }
    }
  }

  const root = findRenderedComponentHostRoot(html, nativeTarget)
  if (!root)
    return html

  // A component that draws a different control per host (a push button on a
  // Mac, a pressable row on a phone) marks each as a host root and keeps one
  // on the device. What the caller wrote belongs on whichever is kept, so it
  // goes on all of them. Last first, so an earlier one's offsets still hold.
  // The search starts at the component's outermost element, since the
  // alternates are siblings and the first of them is `root` itself.
  const outer = nativeTarget ? findRenderedComponentRoot(html) : null
  if (outer) {
    const alternates = findOwnedNativeHostRoots(html, outer).filter(other => other.insertPos > root.insertPos)
    for (let index = alternates.length - 1; index >= 0; index--)
      html = forwardHostAttrsTo(html, alternates[index]!, props, declaredProps, consumedProps, nativeTarget)
  }
  return forwardHostAttrsTo(html, root, props, declaredProps, consumedProps, nativeTarget)
}

function isAttrWordChar(code: number): boolean {
  return (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 95
}

/**
 * Case-insensitive token check inside an opening tag slice `[start, end)`
 * without allocating a substring (#1945). Matches `\b<token>(?:\s|=|>|$)`.
 */
function hasOpeningAttrToken(
  html: string,
  start: number,
  end: number,
  token: string,
  allowTagClose = true,
): boolean {
  const len = token.length
  const limit = end - len
  if (limit < start)
    return false
  const firstLower = token.charCodeAt(0)
  for (let i = start; i <= limit; i++) {
    const first = html.charCodeAt(i)
    if (first !== firstLower && (first | 32) !== firstLower)
      continue
    if (i > start && isAttrWordChar(html.charCodeAt(i - 1)))
      continue
    let matched = true
    for (let j = 1; j < len; j++) {
      const c = html.charCodeAt(i + j)
      const t = token.charCodeAt(j)
      if (c !== t && !(t >= 97 && t <= 122 && (c | 32) === t)) {
        matched = false
        break
      }
    }
    if (!matched)
      continue
    const afterPos = i + len
    if (afterPos === end)
      return allowTagClose
    const after = html.charCodeAt(afterPos)
    if (after === 61 || after === 32 || after === 9 || after === 10 || after === 13 || after === 12 || (allowTagClose && after === 62))
      return true
  }
  return false
}

function forwardHostAttrsTo(html: string, root: { insertPos: number, tagEnd: number }, props: ResolvedProps, declaredProps: Set<string>, consumedProps: Set<string>, nativeTarget: boolean): string {
  const callerClass = props.serverDynamic.class ?? props.static.class
  const needsNativeCallerClass = nativeTarget && typeof callerClass === 'string' && Boolean(callerClass) && !consumedProps.has('class')
  const isNativeHost = nativeTarget || hasOpeningAttrToken(html, root.insertPos, root.tagEnd, 'data-native', false)
  // Native primitives may mention host props in documentation without reading
  // them. Only explicit prop reads opt out of their unrestricted forwarding.
  const privateProps = isNativeHost ? consumedProps : declaredProps

  // Bail out before slicing `openingTag` or running `parseAllAttributes` when
  // no caller prop can possibly be forwarded onto this host root (#1945).
  let hasForwardCandidate = needsNativeCallerClass
  if (!hasForwardCandidate) {
    for (const key in props.static) {
      if (key === 'class' || key === 'className' || privateProps.has(key))
        continue
      const name = props.staticNames[key] ?? key
      if (isNativeHost || isFallthroughAttribute(name)) {
        hasForwardCandidate = true
        break
      }
    }
  }
  if (!hasForwardCandidate) {
    for (const key in props.serverDynamic) {
      if (key === 'class' || key === 'className' || privateProps.has(key))
        continue
      const name = props.serverDynamicNames?.[key] ?? key
      if (isNativeHost || isFallthroughAttribute(name)) {
        hasForwardCandidate = true
        break
      }
    }
  }
  if (!hasForwardCandidate)
    return html

  let openingTag = html.slice(root.insertPos, root.tagEnd)
  // A native caller's utility classes must survive switching from a primitive
  // that explicitly reads $props.class to an ordinary shared host root.
  if (needsNativeCallerClass) {
    const classAttr = /(^|\s)class\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i
    const next = classAttr.test(openingTag)
      ? openingTag.replace(classAttr, (_, space: string, double: string, single: string, bare: string) => `${space}class="${escapeAttr(`${decodeAttributeEntities(double ?? single ?? bare)} ${callerClass}`)}"`)
      : ` class="${escapeAttr(callerClass)}"${openingTag}`
    html = html.slice(0, root.insertPos) + next + html.slice(root.tagEnd)
    root.tagEnd += next.length - openingTag.length
    openingTag = next
  }

  const existing = new Set(Object.keys(parseAllAttributes(openingTag)))
  const consumed = new Set<string>(['class', 'className'])
  for (const key of Object.keys(props.static)) {
    const name = props.staticNames[key] ?? key
    if (existing.has(name) || privateProps.has(key) || (!isNativeHost && !isFallthroughAttribute(name)))
      consumed.add(key)
  }
  for (const key of Object.keys(props.serverDynamic)) {
    const name = props.serverDynamicNames?.[key] ?? key
    if (existing.has(name) || privateProps.has(key) || (!isNativeHost && !isFallthroughAttribute(name)))
      consumed.add(key)
  }

  // A true prop goes as the word, as false does below. HTML writes true as a
  // bare attribute, which reads back as an empty string: `:multiline="true"`
  // reached the host as "" and drew a one-line field.
  const forwardedTrue: string[] = []
  if (isNativeHost) {
    for (const [key, value] of Object.entries(props.static)) {
      if (consumed.has(key) || (value !== true && value !== BOOLEAN_ATTRIBUTE_SENTINEL))
        continue
      consumed.add(key)
      forwardedTrue.push(`${escapeAttr(props.staticNames?.[key] ?? key)}="true"`)
    }
    for (const [key, value] of Object.entries(props.serverDynamic)) {
      if (consumed.has(key) || value !== true)
        continue
      consumed.add(key)
      forwardedTrue.push(`${escapeAttr(props.serverDynamicNames?.[key] ?? key)}="true"`)
    }
  }
  const forwarded = [
    ...forwardStaticAttrs(props, consumed),
    ...forwardResolvedAttrs(props, consumed),
    ...forwardedTrue,
  ]
  // HTML drops a server-resolved false binding, but native component props use
  // false as data (for example TextInput editable and ActivityIndicator
  // animating). Preserve it only on a declared native host root; the HTML
  // translator parses the JSON literal back to a boolean.
  if (isNativeHost) {
    for (const [key, value] of Object.entries(props.serverDynamic)) {
      if (consumed.has(key) || value !== false)
        continue
      const name = props.serverDynamicNames?.[key] ?? key
      forwarded.push(`${escapeAttr(name)}="false"`)
    }
    for (const [key, value] of Object.entries(props.serverDynamic)) {
      if (consumed.has(key) || value === null || typeof value !== 'object')
        continue

      const encoded = JSON.stringify(value)
      if (encoded !== undefined) {
        const name = props.serverDynamicNames?.[key] ?? key
        forwarded.push(`${escapeAttr(name)}="${escapeAttr(encoded)}"`)
      }
    }
  }
  if (forwarded.length === 0)
    return html

  return `${html.slice(0, root.insertPos)} ${forwarded.join(' ')}${html.slice(root.insertPos)}`
}

/**
 * Find the actual rendered component root, not a leading setup script or
 * preserved style tag. Signal components emit their scoped setup script before
 * a `data-stx-scope` wrapper, so forwarding props to the first textual tag
 * incorrectly attached them to `<script>` and made useReactiveProp unreadable.
 */
function findRenderedComponentRoot(html: string): { insertPos: number, tagEnd: number } | null {
  // The component's own first element is its root. A scope further in belongs
  // to a component in its slot: forwarding there gave a `<View testID>` around
  // a library `<Card>` the card's attributes to filter, and the View lost its
  // testID and accessibilityLabel (the host found no `root`).
  const first = findFirstRenderedElement(html, 0)
  if (first)
    return first

  const scopedRoot = /<([a-zA-Z][a-zA-Z0-9-]*)\b[^>]*\bdata-stx-scope(?:\s|=|>)/i.exec(html)
  if (scopedRoot) {
    return {
      insertPos: scopedRoot.index + 1 + scopedRoot[1].length,
      tagEnd: findOpeningTagEnd(html, scopedRoot.index + 1 + scopedRoot[1].length),
    }
  }

  return null
}

/**
 * Find the component's actual DOM root. Signal-bearing file components are
 * wrapped in a generated scope container so setup can find its props. DOM
 * attributes belong on the wrapped element, not that implementation detail.
 */
function findRenderedComponentHostRoot(html: string, nativeTarget = false): { insertPos: number, tagEnd: number } | null {
  const wrapper = findRenderedComponentRoot(html)
  if (!wrapper)
    return null

  const root = hasOpeningAttrToken(html, wrapper.insertPos, wrapper.tagEnd, 'data-stx-component-wrapper')
    ? findFirstRenderedElement(html, wrapper.tagEnd + 1)
    : wrapper

  return root && nativeTarget ? findOwnedNativeHostRoot(html, root) ?? root : root
}

/**
 * A composite control can designate its physical native attribute target.
 * Only search this component's tree: a nested component's target belongs to
 * that component, never to its parent. Quotes, comments and raw scripts are
 * not element boundaries.
 */
function findOwnedNativeHostRoot(html: string, root: { insertPos: number, tagEnd: number }): { insertPos: number, tagEnd: number } | null {
  return findOwnedNativeHostRoots(html, root)[0] ?? null
}

/**
 * Every host root the component marked, in document order. More than one is a
 * component that draws a different control per host and keeps one of them on
 * the device (Button: the system's push button on a Mac, a pressable on a
 * phone); nested ones are skipped, since a marked root does not hold another.
 */
function findOwnedNativeHostRoots(html: string, root: { insertPos: number, tagEnd: number }): Array<{ insertPos: number, tagEnd: number }> {
  const found: Array<{ insertPos: number, tagEnd: number }> = []
  if (!html.includes('data-stx-native-host-root')) return found
  const voidTags = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr'])
  let cursor = html.lastIndexOf('<', root.insertPos)
  let depth = 0
  let foreignDepth: number | undefined
  while (cursor >= 0 && cursor < html.length) {
    if (html.startsWith('<!--', cursor)) {
      const end = html.indexOf('-->', cursor + 4)
      if (end < 0) return found
      cursor = html.indexOf('<', end + 3)
      continue
    }
    const tag = /^<(\/?)([a-z][\w-]*)\b/i.exec(html.slice(cursor))
    if (!tag) { cursor = html.indexOf('<', cursor + 1); continue }
    const name = tag[2].toLowerCase()
    const insertPos = cursor + tag[0].length
    const tagEnd = findOpeningTagEnd(html, insertPos)
    if (tag[1]) {
      depth--
      if (foreignDepth !== undefined && depth < foreignDepth) foreignDepth = undefined
      if (depth <= 0) return found
    }
    else if (name === 'script' || name === 'style') {
      const close = new RegExp(`</${name}\\s*>`, 'gi')
      close.lastIndex = tagEnd + 1
      if (!close.exec(html)) return found
      cursor = html.indexOf('<', close.lastIndex)
      continue
    }
    else {
      const attributes = parseAllAttributes(html.slice(insertPos, tagEnd))
      const foreign = depth > 0 && (Object.hasOwn(attributes, 'data-stx-component-wrapper') || Object.hasOwn(attributes, 'data-stx-native-host-owner'))
      const marked = foreignDepth === undefined && !foreign && Object.hasOwn(attributes, 'data-stx-native-host-root')
      if (marked)
        found.push({ insertPos, tagEnd })
      if (!voidTags.has(name) && html[tagEnd - 1] !== '/') {
        depth++
        // What a marked root holds is its own: nothing inside it is another root of this component.
        if (foreignDepth === undefined && (foreign || marked)) foreignDepth = depth
      }
      else if (depth === 0) return found
    }
    cursor = html.indexOf('<', tagEnd + 1)
  }
  return found
}

const ROOT_WHITESPACE = /\s+/y
const ROOT_OPENING = /<([a-zA-Z][a-zA-Z0-9-]*)(?=\s|>|\/)/y

/** Find the first real element at or after an offset, skipping raw text. */
function findFirstRenderedElement(html: string, start: number): { insertPos: number, tagEnd: number } | null {
  let cursor = start
  while (cursor < html.length) {
    ROOT_WHITESPACE.lastIndex = cursor
    if (ROOT_WHITESPACE.test(html)) {
      cursor = ROOT_WHITESPACE.lastIndex
      continue
    }

    if (html.startsWith('<!--', cursor)) {
      cursor = matchHtmlComment(html, cursor)
      if (cursor === -1) return null
      continue
    }

    ROOT_OPENING.lastIndex = cursor
    const root = ROOT_OPENING.exec(html)
    if (!root) return null

    const name = root[1].toLowerCase()
    if (name === 'script' || name === 'style') {
      cursor = name === 'script' ? matchScriptElement(html, cursor) : matchStyleElement(html, cursor)
      if (cursor === -1) return null
      continue
    }

    const insertPos = ROOT_OPENING.lastIndex
    return { insertPos, tagEnd: findOpeningTagEnd(html, insertPos) }
  }
  return null
}

/** Locate an opening tag's end without mistaking a quoted `>` for the end. */
function findOpeningTagEnd(html: string, cursor: number): number {
  let quote = ''
  for (let i = cursor; i < html.length; i++) {
    const char = html[i]
    if (quote) {
      if (char === '\\') i++
      else if (char === quote) quote = ''
    }
    else if (char === '"' || char === '\'') quote = char
    else if (char === '>') return i
  }
  return html.length
}


/**
 * Unified component processing entry point.
 *
 * Processes all component-related syntax in the template in the correct order:
 * 1. Register builtin components (once)
 * 2. Process `@import` directives
 * 3. Process `@component` directives
 * 4. Process custom element tags (builtins and file-based)
 *
 * @param template - The template string to process
 * @param context - Template variable context
 * @param filePath - Absolute path of the template being processed
 * @param options - Compiler options
 * @param dependencies - Set to track file dependencies for cache invalidation
 * @returns The processed template with all components rendered
 */
export async function processComponents(
  template: string,
  context: Record<string, any>,
  filePath: string,
  options: StxOptions,
  dependencies: Set<string>,
): Promise<string> {
  // Step 1: Register builtins once
  if (!builtinsRegistered) {
    // Register into the exact registry this renderer queries. A source checkout
    // can coexist with an installed stx package in the same build, giving the
    // builtin barrel and renderer different module realms (#1951).
    registerBuiltins(registry)
    builtinsRegistered = true
  }

  // Step 2: Process ES `import { X } from 'pkg'` statements in <script> blocks
  // and register matching .stx files as component tags.
  let output = (template.includes('<s') || template.includes('<S')) && template.includes('import') && /<script\b/i.test(template)
    ? await processESImports(template, context, filePath, options, dependencies)
    : template

  // Step 3: Process @import directives
  if (output.includes('@import'))
    output = await processImports(output, context, filePath, options, dependencies)

  // Step 3: Process @component directives
  if (output.includes('@component'))
    output = await processComponentDirectives(output, context, filePath, options, dependencies)

  // Step 4: Process custom element tags (builtins + file-based)
  // Run multiple passes — builtins nested inside other builtins (e.g., <Icon>
  // inside <StxLink>) aren't resolved in a single pass because the outer
  // builtin's children are raw HTML during the first pass. Re-scan until
  // no more unresolved builtins remain (max 3 passes to prevent infinite loops).
  // Components may contain documentation comments with usage examples such
  // as `<Card>...</Card>`. Those comments are restored when the nested
  // component finishes rendering. Without masking them again here, the next
  // recursive pass treats the example as live markup and renders it into
  // every component instance.
  const nestedComments: string[] = []
  if (output.includes('<')) {
    for (let pass = 0; pass < 3; pass++) {
      if (!hasPotentialComponentTag(output)) {
        // Still record `<script client>` declarations so downstream server-binding
        // resolution knows which names belong to the client even on pages with only
        // standard HTML elements.
        recordClientDeclaredNames(output, context)
        break
      }
      // The key names everything the placeholder depends on: the prefix, which is
      // fixed here, and the offset it counts from. Two masks sharing it produce
      // the same placeholders for the same input, which is what makes the result
      // interchangeable.
      const before = output
      let passInput = output
      if (output.includes('<!--')) {
        const commentOffset = nestedComments.length
        const masked = maskAtElementPosition(
          output,
          matchHtmlComment,
          (_token, index) => `\x00STX_COMPONENT_COMMENT_${commentOffset + index}\x00`,
          `STX_COMPONENT_COMMENT:${commentOffset}`,
        )
        nestedComments.push(...masked.tokens)
        passInput = masked.output
      }

      output = await processCustomElementTags(passInput, context, filePath, options, dependencies)
      if (output === passInput || output === before) break // No more changes — all builtins resolved
    }
  }

  if (nestedComments.length > 0) {
    output = output.replace(
      /\x00STX_COMPONENT_COMMENT_(\d+)\x00/g,
      (_match, index) => nestedComments[Number(index)] ?? '',
    )
  }

  if (options.debug) {
    const unresolved = findUnresolvedBuiltinTags(output)
    if (unresolved.length > 0) {
      console.warn(
        `[stx] ${filePath}: unresolved component tag(s) after render passes: ${unresolved.join(', ')}. `
        + 'Check nested component output for malformed root tags or recursive component markup.',
      )
    }
  }

  return output
}
