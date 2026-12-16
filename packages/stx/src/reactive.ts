/* eslint-disable prefer-const, style/max-statements-per-line, no-super-linear-backtracking, regexp/no-unused-capturing-group */
import { bodyCloseIndex } from './document-tags'
import { evaluateExpression } from './expressions'
import { scanAtElementPosition } from './html-masking'

/**
 * Reactive Directives Module
 *
 * Provides Alpine.js-style reactive state management for STX templates.
 * Transforms `x-data`, `x-model`, `x-show`, `x-text`, `x-bind` into client-side reactivity.
 *
 * ## Supported Syntax
 *
 * ### x-data - Define reactive state
 * ```html
 * <div x-data="{ count: 0, name: '' }">
 *   <p x-text="count"></p>
 *   <button @click="count++">Increment</button>
 * </div>
 * ```
 *
 * ### x-model - Two-way binding
 * ```html
 * <input x-model="name" type="text">
 * <textarea x-model="message"></textarea>
 * <select x-model="selected">...</select>
 * <input x-model="checked" type="checkbox">
 * ```
 *
 * ### x-show / x-hide - Toggle visibility
 * ```html
 * <div x-show="isOpen">Visible when isOpen is true</div>
 * <div x-hide="isLoading">Hidden when isLoading is true</div>
 * ```
 *
 * ### x-text / x-html - Bind content
 * ```html
 * <span x-text="message"></span>
 * <div x-html="htmlContent"></div>
 * ```
 *
 * ### x-bind / :attr - Bind attributes
 * ```html
 * <button x-bind:disabled="isLoading">Submit</button>
 * <div :class="{ active: isActive, hidden: !isVisible }">...</div>
 * <img :src="imageUrl" :alt="imageAlt">
 * ```
 *
 * ### x-ref - Element references
 * ```html
 * <input x-ref="input">
 * <button @click="$refs.input.focus()">Focus</button>
 * ```
 *
 * ### x-init - Run code on mount
 * ```html
 * <div x-data="{ items: [] }" x-init="fetchItems().then(next => { items = next })">
 * ```
 *
 * ### x-destroy - Dispose a scope's resources
 * ```html
 * <div x-data="{ handle: null }" x-init="handle = follow()" x-destroy="handle?.stop()">
 * ```
 *
 * Component initializers run after their own client helpers and props are ready.
 * Bare assignments write through the scope's signals, including in callbacks.
 * Standalone x-data initializes synchronously. Teardown belongs to the scope.
 *
 * @module reactive
 */

// =============================================================================
// Types
// =============================================================================

export interface ReactiveScope {
  /** Unique scope ID */
  id: string
  /** Element selector */
  selector: string
  /** Initial state expression */
  stateExpr: string
  /** x-init expression if present */
  initExpr: string | null
  /** Child bindings within this scope */
  bindings: ReactiveBinding[]
  /** Element references (x-ref) */
  refs: Map<string, string>
}

export interface ReactiveBinding {
  /** Element ID or selector */
  elementId: string
  /** Binding type */
  type: 'model' | 'show' | 'hide' | 'text' | 'html' | 'bind' | 'class' | 'style' | 'event'
  /** Expression to evaluate */
  expression: string
  /** For x-bind, the attribute name */
  attribute?: string
  /** For x-model, the input type */
  inputType?: string
  /** For x-show/x-hide, transition configuration */
  transition?: TransitionConfig
}

export interface TransitionConfig {
  /** Simple transition (uses default classes) */
  enabled: boolean
  /** Enter transition classes */
  enter?: string
  /** Enter start classes (applied before insert) */
  enterStart?: string
  /** Enter end classes (applied one frame after insert) */
  enterEnd?: string
  /** Leave transition classes */
  leave?: string
  /** Leave start classes (applied immediately when leaving) */
  leaveStart?: string
  /** Leave end classes (applied one frame after leave starts) */
  leaveEnd?: string
  /** Duration in ms (optional, defaults to CSS transition duration) */
  duration?: number
}

interface ParsedElement {
  fullMatch: string
  tagName: string
  attributes: string
  startIndex: number
  endIndex: number
}

// =============================================================================
// Constants
// =============================================================================

let scopeCounter = 0
let elementCounter = 0

/**
 * Escape special regex characters in a string
 */
function escapeRegex(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

// =============================================================================
// Parser
// =============================================================================

/**
 * Extract attribute value handling both quote types
 */
function extractAttributeValue(attributesStr: string, attrName: string): string | null {
  const attributes = /(?:^|\s)([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g
  for (const match of attributesStr.matchAll(attributes)) {
    if (match[1].toLowerCase() === attrName.toLowerCase())
      return match[2] ?? match[3] ?? match[4] ?? null
  }

  return null
}

function hasAttributeName(attributesStr: string, attrName: string): boolean {
  const attributes = /(?:^|\s)([^\s=/>]+)(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?/g
  for (const match of attributesStr.matchAll(attributes)) {
    if (match[1].toLowerCase() === attrName.toLowerCase())
      return true
  }
  return false
}

/** Opening elements with x-data, ignoring tag-like text and quoted greater-than signs. */
function reactiveOpeningTags(template: string): ParsedElement[] {
  const tags: ParsedElement[] = []
  const opening = /<([a-z][a-z0-9-]*)\b((?:"[^"]*"|'[^']*'|[^>"'])*)>/iy
  scanAtElementPosition(template, (html, index) => {
    opening.lastIndex = index
    const match = opening.exec(html)
    if (!match || !hasAttributeName(match[2], 'x-data')) return -1
    tags.push({ fullMatch: match[0], tagName: match[1], attributes: match[2], startIndex: index, endIndex: opening.lastIndex })
    return opening.lastIndex
  })
  return tags
}

/**
 * Find elements with x-data attribute (reactive scopes)
 */
function findReactiveScopes(template: string): ReactiveScope[] {
  const scopes: ReactiveScope[] = []

  for (const { fullMatch, tagName, attributes: attributesStr, startIndex } of reactiveOpeningTags(template)) {
    // Extract x-data value (bare `x-data` or `x-data=""` defaults to '{}')
    const rawStateExpr = extractAttributeValue(attributesStr, 'x-data')
    const stateExpr = rawStateExpr && rawStateExpr.trim() ? rawStateExpr : '{}'

    const scopeId = `__stx_scope_${scopeCounter++}`

    // Extract x-init if present
    const initExpr = extractAttributeValue(attributesStr, 'x-init')

    // Find the closing tag to determine scope boundaries
    const closingTag = findClosingTag(template, tagName, startIndex + fullMatch.length)
    const scopeContent = template.slice(startIndex, closingTag.endIndex)

    // Find refs within this scope (for $refs support)
    const refs = findRefsInScope(scopeContent)

    // No need to find bindings — the signals runtime handles all directives
    scopes.push({
      id: scopeId,
      selector: `[data-stx-scope="${scopeId}"]`,
      stateExpr,
      initExpr,
      bindings: [],
      refs,
    })
  }

  return scopes
}

/**
 * Find the closing tag for an element
 */
function findClosingTag(template: string, tagName: string, startFrom: number): { endIndex: number } {
  let depth = 1
  let pos = startFrom
  const openPattern = new RegExp(`<${tagName}(?:\\s|>)`, 'gi')
  const closePattern = new RegExp(`</${tagName}>`, 'gi')
  const selfClosePattern = new RegExp(`<${tagName}[^>]*/\\s*>`, 'gi')

  while (depth > 0 && pos < template.length) {
    openPattern.lastIndex = pos
    closePattern.lastIndex = pos
    selfClosePattern.lastIndex = pos

    const openMatch = openPattern.exec(template)
    const closeMatch = closePattern.exec(template)

    // Check for self-closing tags
    const selfCloseMatch = selfClosePattern.exec(template)
    if (selfCloseMatch && selfCloseMatch.index < (openMatch?.index ?? Infinity)) {
      // Self-closing tag, skip it
      pos = selfCloseMatch.index + selfCloseMatch[0].length
      continue
    }

    if (!closeMatch) {
      // No closing tag found, return end of template
      return { endIndex: template.length }
    }

    if (openMatch && openMatch.index < closeMatch.index) {
      depth++
      pos = openMatch.index + openMatch[0].length
    }
    else {
      depth--
      if (depth === 0) {
        return { endIndex: closeMatch.index + closeMatch[0].length }
      }
      pos = closeMatch.index + closeMatch[0].length
    }
  }

  return { endIndex: template.length }
}

/**
 * Find all reactive bindings within a scope
 */
function findBindingsInScope(scopeContent: string, _scopeStart: number): ReactiveBinding[] {
  const bindings: ReactiveBinding[] = []

  // Strip x-data attribute values to prevent HTML strings inside JS methods
  // from being matched as real DOM elements by the tag-matching regexes
  let content = scopeContent
    .replace(/x-data\s*=\s*"[^"]*"/gi, 'x-data="__stripped__"')
    .replace(/x-data\s*=\s*'[^']*'/gi, "x-data='__stripped__'")

  // Helper to find bindings with a specific attribute
  function findBindings(attrName: string, type: ReactiveBinding['type']) {
    // Double-quoted version
    const doubleRegex = new RegExp(`<([a-z][a-z0-9-]*)\\s+([^>]*${attrName}\\s*=\\s*"([^"]*)"[^>]*)>`, 'gi')
    let match
    while ((match = doubleRegex.exec(content)) !== null) {
      const [, tagName, attributesStr, expression] = match
      const elementId = extractOrGenerateId(attributesStr)
      const inputType = type === 'model' ? extractInputType(attributesStr, tagName) : undefined
      // Extract transition config for show/hide bindings
      const transition = (type === 'show' || type === 'hide') ? extractTransitionConfig(attributesStr) : undefined

      bindings.push({ elementId, type, expression, inputType, transition })
    }

    // Single-quoted version
    const singleRegex = new RegExp(`<([a-z][a-z0-9-]*)\\s+([^>]*${attrName}\\s*=\\s*'([^']*)'[^>]*)>`, 'gi')
    while ((match = singleRegex.exec(content)) !== null) {
      const [, tagName, attributesStr, expression] = match
      const elementId = extractOrGenerateId(attributesStr)
      const inputType = type === 'model' ? extractInputType(attributesStr, tagName) : undefined
      // Extract transition config for show/hide bindings
      const transition = (type === 'show' || type === 'hide') ? extractTransitionConfig(attributesStr) : undefined

      bindings.push({ elementId, type, expression, inputType, transition })
    }
  }

  // Find all binding types
  findBindings('x-model', 'model')
  findBindings('x-show', 'show')
  findBindings('x-hide', 'hide')
  findBindings('x-text', 'text')
  findBindings('x-html', 'html')

  // Find x-bind and :attr bindings (double quotes)
  const bindDoubleRegex = /<[a-z][a-z0-9-]*\s+([^>]*(?:x-bind:|:)([a-z][a-z0-9-]*)\s*=\s*"([^"]*)"[^>]*)>/gi
  let match
  while ((match = bindDoubleRegex.exec(content)) !== null) {
    const [, attributesStr, attribute, expression] = match
    const elementId = extractOrGenerateId(attributesStr)
    bindings.push({
      elementId,
      type: attribute === 'class' ? 'class' : attribute === 'style' ? 'style' : 'bind',
      expression,
      attribute,
    })
  }

  // Find x-bind and :attr bindings (single quotes)
  const bindSingleRegex = /<[a-z][a-z0-9-]*\s+([^>]*(?:x-bind:|:)([a-z][a-z0-9-]*)\s*=\s*'([^']*)'[^>]*)>/gi
  while ((match = bindSingleRegex.exec(content)) !== null) {
    const [, attributesStr, attribute, expression] = match
    const elementId = extractOrGenerateId(attributesStr)
    bindings.push({
      elementId,
      type: attribute === 'class' ? 'class' : attribute === 'style' ? 'style' : 'bind',
      expression,
      attribute,
    })
  }

  // Find event bindings (@click, @submit.prevent, etc.)
  // Use a tag-by-tag approach to handle multiline attribute values
  const tagRegex = /<([a-z][a-z0-9-]*)((?:\s+(?:[^>"']|"[^"]*"|'[^']*')*)*)>/gis
  let tagMatch
  while ((tagMatch = tagRegex.exec(content)) !== null) {
    const attrsStr = tagMatch[2]
    if (!attrsStr) continue

    // Find @event attributes in this tag's attributes
    const eventAttrRegex = /@([a-z]+(?:\.[a-z]+)*)\s*=\s*"([\s\S]*?)"/gi
    let evtMatch
    while ((evtMatch = eventAttrRegex.exec(attrsStr)) !== null) {
      const [, eventAttr, expression] = evtMatch
      const elementId = extractOrGenerateId(attrsStr)
      bindings.push({
        elementId,
        type: 'event',
        expression: expression.replace(/\s+/g, ' ').trim(),
        attribute: eventAttr,
      })
    }

    // Single-quoted version
    const eventAttrSingleRegex = /@([a-z]+(?:\.[a-z]+)*)\s*=\s*'([\s\S]*?)'/gi
    while ((evtMatch = eventAttrSingleRegex.exec(attrsStr)) !== null) {
      const [, eventAttr, expression] = evtMatch
      const elementId = extractOrGenerateId(attrsStr)
      bindings.push({
        elementId,
        type: 'event',
        expression: expression.replace(/\s+/g, ' ').trim(),
        attribute: eventAttr,
      })
    }
  }

  return bindings
}

/**
 * Find all x-ref elements in scope
 */
function findRefsInScope(scopeContent: string): Map<string, string> {
  const refs = new Map<string, string>()
  // Strip x-data values to prevent matching HTML inside JS strings
  const content = scopeContent
    .replace(/x-data\s*=\s*"[^"]*"/gi, 'x-data="__stripped__"')
    .replace(/x-data\s*=\s*'[^']*'/gi, "x-data='__stripped__'")
  const refRegex = /<[a-z][a-z0-9-]*\s+([^>]*x-ref\s*=\s*["']([^"']*)["'][^>]*)>/gi
  let match

  while ((match = refRegex.exec(content)) !== null) {
    const [, attributesStr, refName] = match
    const elementId = extractOrGenerateId(attributesStr)
    refs.set(refName, elementId)
  }

  return refs
}

/**
 * Extract existing ID or generate a new one
 */
function extractOrGenerateId(attributesStr: string): string {
  const idMatch = attributesStr.match(/\bid\s*=\s*["']([^"']*)["']/)
  if (idMatch) {
    return idMatch[1]
  }
  return `__stx_el_${elementCounter++}`
}

/**
 * Extract input type from attributes
 */
function extractInputType(attributesStr: string, tagName: string): string {
  if (tagName.toLowerCase() === 'select') return 'select'
  if (tagName.toLowerCase() === 'textarea') return 'textarea'

  const typeMatch = attributesStr.match(/\btype\s*=\s*["']([^"']*)["']/)
  return typeMatch ? typeMatch[1].toLowerCase() : 'text'
}

/**
 * Extract transition configuration from element attributes
 */
function extractTransitionConfig(attributesStr: string): TransitionConfig | undefined {
  // Check for simple x-transition (no value)
  if (/\bx-transition(?:\s|>|$|=)/.test(attributesStr)) {
    const config: TransitionConfig = { enabled: true }

    // Check for x-transition with no value (simple transition)
    const simpleMatch = /\bx-transition(?:\s|>|$)/.test(attributesStr)
    if (simpleMatch && !/\bx-transition\s*=/.test(attributesStr)) {
      // Simple transition - use default classes
      return config
    }

    // Check for x-transition:enter, x-transition:leave, etc.
    const enterMatch = attributesStr.match(/x-transition:enter\s*=\s*["']([^"']*)["']/)
    if (enterMatch) config.enter = enterMatch[1]

    const enterStartMatch = attributesStr.match(/x-transition:enter-start\s*=\s*["']([^"']*)["']/)
    if (enterStartMatch) config.enterStart = enterStartMatch[1]

    const enterEndMatch = attributesStr.match(/x-transition:enter-end\s*=\s*["']([^"']*)["']/)
    if (enterEndMatch) config.enterEnd = enterEndMatch[1]

    const leaveMatch = attributesStr.match(/x-transition:leave\s*=\s*["']([^"']*)["']/)
    if (leaveMatch) config.leave = leaveMatch[1]

    const leaveStartMatch = attributesStr.match(/x-transition:leave-start\s*=\s*["']([^"']*)["']/)
    if (leaveStartMatch) config.leaveStart = leaveStartMatch[1]

    const leaveEndMatch = attributesStr.match(/x-transition:leave-end\s*=\s*["']([^"']*)["']/)
    if (leaveEndMatch) config.leaveEnd = leaveEndMatch[1]

    // Check for duration modifier x-transition.duration.500ms
    const durationMatch = attributesStr.match(/x-transition\.duration\.(\d+)(?:ms)?/)
    if (durationMatch) config.duration = parseInt(durationMatch[1], 10)

    return config
  }

  return undefined
}

// =============================================================================
// Code Generator
// =============================================================================

/**
 * Generate the reactive runtime script
 */
function generateReactiveRuntime(): string {
  return `
// STX Reactive Runtime - x-cloak and transition CSS
(function() {
  var style = document.createElement('style');
  style.textContent = [
    '[x-cloak] { display: none !important; }',
    // Default transition classes
    '.stx-enter { opacity: 0; transform: scale(0.95); }',
    '.stx-enter-start { opacity: 0; transform: scale(0.95); }',
    '.stx-enter-active { transition: opacity 150ms ease-out, transform 150ms ease-out; }',
    '.stx-enter-to { opacity: 1; transform: scale(1); }',
    '.stx-leave { opacity: 1; transform: scale(1); }',
    '.stx-leave-start { opacity: 1; transform: scale(1); }',
    '.stx-leave-active { transition: opacity 100ms ease-in, transform 100ms ease-in; }',
    '.stx-leave-to { opacity: 0; transform: scale(0.95); }'
  ].join('\\n');
  document.head.appendChild(style);
})();

// STX Reactive Runtime
/* eslint-disable pickier/no-unused-vars, no-console, prefer-const */
window.__stx_reactive = (function() {
  'use strict';

  // Deep reactive proxy that triggers onChange for any mutation
  function reactive(obj, onChange) {
    if (!obj || typeof obj !== 'object') return obj;
    return new Proxy(obj, {
      get(target, prop) {
        const value = target[prop];
        if (value && typeof value === 'object' && !Array.isArray(value) && !(value instanceof Promise)) {
          return reactive(value, onChange);
        }
        return value;
      },
      set(target, prop, value) {
        target[prop] = value;
        onChange(prop, value);
        return true;
      }
    });
  }

  // Initialize an x-data scope: parse state, run init(), register into window.stx._scopes,
  // then let the signals runtime handle all directive processing (x-for, x-text, :bind, etc.)
  function initScope(scopeEl, initialState, bindings, refs, initExpr, deferInit) {
    // Parse initial state (may contain methods including async init(), and may reference $el)
    var exprSource = (initialState && String(initialState).trim()) ? initialState : '{}';
    var state;
    try {
      state = window.__STX_CSP__
        ? window.__STX_CSP__.run('return (' + exprSource + ')', { $el: scopeEl }, [scopeEl], scopeEl)
        : new Function('$el', 'return (' + exprSource + ')').call(scopeEl, scopeEl);
    } catch (e) {
      console.error('[stx-reactive] Invalid x-data:', initialState, e);
      return;
    }
    if (!state || typeof state !== 'object') state = {};

    // Build mutable $refs object pre-populated from DOM x-ref attributes within this scope
    var $refs = {};
    if (scopeEl.getAttribute) {
      var selfRef = scopeEl.getAttribute('x-ref') || scopeEl.getAttribute(':ref') || scopeEl.getAttribute('data-stx-ref');
      if (selfRef) $refs[selfRef] = scopeEl;
    }
    if (scopeEl.querySelectorAll) {
      scopeEl.querySelectorAll('[x-ref], [data-stx-ref]').forEach(function(refEl) {
        var rName = refEl.getAttribute('x-ref') || refEl.getAttribute('data-stx-ref');
        if (rName && !(rName in $refs)) $refs[rName] = refEl;
      });
    }
    for (var name in refs) {
      if (Object.prototype.hasOwnProperty.call(refs, name) && !(name in $refs)) {
        var found = document.getElementById(refs[name]);
        if (found) $refs[name] = found;
      }
    }

    var $dispatch = function(eventName, detail, opts) {
      var init = Object.assign({ bubbles: true, composed: true, cancelable: true, detail: detail }, opts || {});
      return scopeEl.dispatchEvent(new CustomEvent(eventName, init));
    };

    // Extract init and destroy methods from state if present (Alpine.js convention)
    var initMethod = state.init;
    if (typeof initMethod === 'function') {
      delete state.init;
    }
    var destroyMethod = state.destroy;
    if (typeof destroyMethod === 'function') {
      delete state.destroy;
    }

    // Make state reactive — mutations trigger re-render via signals
    var scopeId = scopeEl.getAttribute('data-stx-scope');
    var stx = window.stx;

    // Create signals for each state property so the signals runtime can track dependencies
    var signalState = {};
    var rawState = {};
    var derivedState = {};
    var accessors = {};
    // A getter must NOT be read here. Reading one calls it, and the old loop did
    // exactly that: the returned value is not a function, so it was wrapped as a
    // plain state() -- a snapshot of the answer at construction time, frozen
    // forever while plain properties beside it updated (#2053). A getter is a
    // derived value, so it is registered as one below, once ctxProxy exists for
    // it to read through.
    var ownDescriptors = Object.getOwnPropertyDescriptors ? Object.getOwnPropertyDescriptors(state) : {};
    for (var key in state) {
      if (Object.prototype.hasOwnProperty.call(state, key)) {
        var descriptor = ownDescriptors[key];
        if (descriptor && typeof descriptor.get === 'function') {
          accessors[key] = descriptor;
          continue;
        }
        if (typeof state[key] === 'function') {
          // Methods — bind to a proxy so 'this.prop = val' triggers signal updates
          signalState[key] = state[key];
        } else {
          // Data properties — wrap in signals for reactivity
          signalState[key] = stx.state(state[key]);
          rawState[key] = true;
        }
      }
    }

    // Create a proxy context that auto-unwraps signals and writes back through them.
    // Methods get 'this' bound to this proxy so this.foo = bar triggers reactivity.
    var ctx = {};
    var $watch = function(propPath, cb) {
      var getter = function() {
        var parts = String(propPath).split('.');
        var cur = ctxProxy;
        for (var pi = 0; pi < parts.length; pi++) {
          if (cur == null) return undefined;
          cur = cur[parts[pi]];
        }
        return cur;
      };
      return stx.watch(getter, function(next, prev) {
        cb.call(ctxProxy, next, prev);
      }, { flush: 'sync' });
    };
    // Track in-place mutations on arrays and plain objects stored in x-data signals
    // (e.g. this.selected.push(id), this.cleaning[p] = true, delete this.cleaning[p])
    // by lazily returning a cached proxy that notifies signal.trigger() once per mutation.
    var MUTATING_ARRAY_METHODS = { push: 1, pop: 1, shift: 1, unshift: 1, splice: 1, sort: 1, reverse: 1, fill: 1, copyWithin: 1 };
    var proxyCache = typeof WeakMap === 'function' ? new WeakMap() : null;
    function isPlainObject(v) {
      if (!v || typeof v !== 'object') return false;
      var proto = Object.getPrototypeOf(v);
      return proto === Object.prototype || proto === null;
    }
    function unwrapRaw(v) {
      return (v && typeof v === 'object' && v.__stx_raw) ? v.__stx_raw : v;
    }
    function wrapMutable(val, sig) {
      if (!val || typeof val !== 'object' || !sig || typeof sig.trigger !== 'function') return val;
      if (val.__stx_raw) return val;
      if (!Array.isArray(val) && !isPlainObject(val)) return val;
      var bySig = proxyCache ? proxyCache.get(sig) : null;
      if (bySig && bySig.has(val)) return bySig.get(val);
      var proxy = new Proxy(val, {
        get: function(target, prop, receiver) {
          if (prop === '__stx_raw') return target;
          if (Array.isArray(target) && typeof prop === 'string' && MUTATING_ARRAY_METHODS[prop]) {
            return function() {
              var args = [];
              for (var i = 0; i < arguments.length; i++) args.push(unwrapRaw(arguments[i]));
              var res = Array.prototype[prop].apply(target, args);
              sig.trigger();
              return res;
            };
          }
          var child = Reflect.get(target, prop, target);
          if (typeof child === 'function') return child.bind(receiver);
          return wrapMutable(child, sig);
        },
        set: function(target, prop, value) {
          var next = unwrapRaw(value);
          var had = Object.prototype.hasOwnProperty.call(target, prop);
          var prev = target[prop];
          var prevLen = Array.isArray(target) ? target.length : 0;
          target[prop] = next;
          if (!had || !Object.is(prev, next) || (Array.isArray(target) && target.length !== prevLen)) {
            sig.trigger();
          }
          return true;
        },
        deleteProperty: function(target, prop) {
          var had = Object.prototype.hasOwnProperty.call(target, prop);
          var ok = delete target[prop];
          if (ok && had) sig.trigger();
          return ok;
        }
      });
      if (proxyCache) {
        if (!bySig) { bySig = new WeakMap(); proxyCache.set(sig, bySig); }
        bySig.set(val, proxy);
      }
      return proxy;
    }

    var ctxProxy = new Proxy(ctx, {
      get: function(target, prop) {
        if (prop === '$refs') return $refs;
        if (prop === '$el') return scopeEl;
        if (prop === '$nextTick') return function(fn) { return typeof requestAnimationFrame === 'function' ? requestAnimationFrame(fn) : setTimeout(fn, 0); };
        if (prop === '$dispatch') return $dispatch;
        if (prop === '$watch') return $watch;
        if (prop === Symbol.unscopables) return undefined;
        if (!(prop in signalState)) {
          var owner = stx._scopeForBinding(scopeEl, prop);
          var ownerVal = owner ? owner[prop] : undefined;
          if (ownerVal && typeof ownerVal === 'function' && (ownerVal._isSignal || ownerVal._isDerived)) {
            return ownerVal();
          }
          return ownerVal;
        }
        var s = signalState[prop];
        if (!s) return undefined;
        if (rawState[prop] && s && typeof s === 'function' && typeof s.value !== 'undefined') {
          var unwrapped = s.value; // unwrap signal
          return derivedState[prop] ? unwrapped : wrapMutable(unwrapped, s);
        }
        if (typeof s === 'function' && !rawState[prop]) {
          return s.bind(ctxProxy); // bind methods to proxy
        }
        return s;
      },
      set: function(target, prop, value) {
        var accessor = derivedState[prop];
        if (accessor) {
          // A getter/setter pair writes through its setter. A getter alone has
          // nowhere to put the value: a derived has no .value setter, so the
          // assignment would be a silent no-op, which is the same class of
          // failure as the stale read this replaces.
          if (typeof accessor.set === 'function') {
            accessor.set.call(ctxProxy, value);
            return true;
          }
          console.warn('[stx-reactive] cannot assign to ' + String(prop) + ': it is a getter in x-data, so its value comes from what it reads. Give it a setter, or make it a plain property.');
          return true;
        }
        if (!(prop in signalState)) {
          var owner = stx._scopeForBinding(scopeEl, prop);
          if (owner && owner[prop] && typeof owner[prop] === 'function' && owner[prop]._isSignal) {
            owner[prop].set(unwrapRaw(value));
            return true;
          }
        }
        var s = signalState[prop];
        if (rawState[prop] && s && typeof s === 'function') {
          s.value = unwrapRaw(value); // write through signal — triggers effects
        } else {
          signalState[prop] = value;
        }
        return true;
      },
      has: function(target, prop) {
        return prop in signalState || prop === '$refs' || prop === '$el' || prop === '$nextTick' || prop === '$dispatch' || prop === '$watch' || !!stx._scopeForBinding(scopeEl, prop);
      },
      ownKeys: function() {
        return Object.keys(signalState).concat(['$refs', '$el', '$nextTick', '$dispatch', '$watch']);
      },
      getOwnPropertyDescriptor: function(target, prop) {
        if (prop in signalState || prop === '$refs' || prop === '$el' || prop === '$nextTick' || prop === '$dispatch' || prop === '$watch') {
          return { configurable: true, enumerable: true, writable: true, value: ctxProxy[prop] };
        }
        return undefined;
      }
    });

    // Now that ctxProxy exists, a getter becomes a derived that reads through it,
    // so it tracks whatever it touches and recomputes when that changes. derived()
    // is lazy, so nothing is evaluated until a binding actually reads it.
    //
    // Marked rawState as well: that is what makes the proxy unwrap it and what
    // exposes the signal itself to the runtime below, which is where dependency
    // tracking comes from. A getter needs both, exactly like a data property.
    for (var accessorKey in accessors) {
      if (Object.prototype.hasOwnProperty.call(accessors, accessorKey)) {
        (function(name, descriptor) {
          signalState[name] = stx.derived(function() {
            return descriptor.get.call(ctxProxy);
          });
          rawState[name] = true;
          derivedState[name] = descriptor;
        })(accessorKey, accessors[accessorKey]);
      }
    }

    // Build scope vars for the signals runtime — it reads these for expression evaluation.
    // We need to provide getter/setter descriptors so signals track properly.
    var scopeVars = {};
    for (var k in signalState) {
      if (Object.prototype.hasOwnProperty.call(signalState, k)) {
        if (rawState[k]) {
          // Data: expose the signal directly so expressions trigger dependency tracking
          scopeVars[k] = signalState[k];
        } else {
          // Method: bind to ctxProxy so 'this' works
          scopeVars[k] = (typeof signalState[k] === 'function') ? signalState[k].bind(ctxProxy) : signalState[k];
        }
      }
    }
    scopeVars.$refs = $refs;
    scopeVars.$el = scopeEl;
    scopeVars.$nextTick = function(fn) { return typeof requestAnimationFrame === 'function' ? requestAnimationFrame(fn) : setTimeout(fn, 0); };
    scopeVars.$dispatch = $dispatch;
    scopeVars.$watch = $watch;

    // Register scope — merge with any existing vars from partial signal scripts
    if (!stx._scopes) stx._scopes = {};
    var registered = stx._scopes[scopeId] = Object.assign(stx._scopes[scopeId] || {}, scopeVars);
    registered.__el = scopeEl;

    // Store on element for findElementScope
    scopeEl.__stx_scope = scopeVars;

    // Run init() if present (supports async)
    function runInit() {
      var maybePromise;
      if (initMethod) {
        maybePromise = initMethod.call(ctxProxy);
      }
      if (initExpr && initExpr.trim()) {
        try {
          var result;
          if (window.__STX_CSP__) result = window.__STX_CSP__.run('reactive:' + initExpr, ctxProxy, [], ctxProxy);
          else { var fn = new Function('with(this){' + initExpr + ';}'); result = fn.call(ctxProxy); }
          if (result && typeof result.then === 'function') maybePromise = result;
        } catch (e) {
          console.warn('[stx-reactive] init expression error:', e);
        }
      }
      // If init is async, signal updates will trigger effects automatically
      // when init() resolves and sets this.prop = value (writes through signal)
      if (maybePromise && typeof maybePromise.then === 'function') {
        maybePromise.catch(function(e) {
          console.error('[stx-reactive] async init() error:', e);
        });
      }
    }

    // A component's helper setup follows its markup. Its own mount queue
    // starts the initializer after all component factories have registered.
    // Standalone x-data retains synchronous initialization.
    if (deferInit) {
      registered.__mountCallbacks = registered.__mountCallbacks || [];
      registered.__mountCallbacks.push(runInit);
    } else {
      runInit();
    }
    var destroyExpr = scopeEl.getAttribute('data-stx-xdestroy') || scopeEl.getAttribute('x-destroy');
    if (destroyMethod || destroyExpr) {
      registered.__destroyCallbacks = registered.__destroyCallbacks || [];
      registered.__destroyHooks = registered.__destroyHooks || [];
      var teardown = function() {
        if (destroyMethod) {
          try { destroyMethod.call(ctxProxy); } catch (e) { console.warn('[stx-reactive] destroy() error:', e); }
        }
        if (destroyExpr) scopeEl.__stx_execute(destroyExpr);
      };
      registered.__destroyCallbacks.push(teardown);
      registered.__destroyHooks.push(teardown);
    }

    // Expose live reactive proxy for debugging and imperative interop (el.$data / stx.getScope)
    scopeEl.__stx_state = ctxProxy;
    scopeEl.$data = ctxProxy;
    if (stx && typeof stx.getScope !== 'function') {
      stx.getScope = function(target) {
        var el = typeof target === 'string' ? document.querySelector(target) : target;
        if (!el) return null;
        if (el.$data) return el.$data;
        if (el.__stx_state) return el.__stx_state;
        if (el.closest) {
          var host = el.closest('[data-stx-scope], [data-stx-xdata], [x-data]');
          if (host) return host.$data || host.__stx_state || null;
        }
        return null;
      };
    }
    scopeEl.__stx_execute = function(stmt, $event, $el) {
      try {
        // Run the statement with the reactive proxy as the lexical scope.
        // Wrapping in a with-block on the proxy makes bare reads/writes go
        // through it (so foo = bar triggers signal.set()) instead of treating
        // each state key as a local function parameter — bare assignments
        // would otherwise just rebind the local and never reach the signal.
        // Shadow $el/$event/$dispatch per event target so $el points to the
        // current element rather than the enclosing x-data root.
        var targetEl = $el || scopeEl;
        var execScope = new Proxy(ctxProxy, {
          has: function(target, key) { return key === '$event' || key === '$el' || key === '$dispatch' || key in target; },
          get: function(target, key) {
            if (key === '$event') return $event;
            if (key === '$el') return targetEl;
            if (key === '$dispatch') {
              return function(evtName, detail, opts) {
                var init = Object.assign({ bubbles: true, composed: true, cancelable: true, detail: detail }, opts || {});
                return targetEl.dispatchEvent(new CustomEvent(evtName, init));
              };
            }
            return target[key];
          },
          set: function(target, key, value) { target[key] = value; return true; }
        });
        if (window.__STX_CSP__) {
          window.__STX_CSP__.run('reactive:' + stmt, execScope, [$event, targetEl], execScope);
        }
        else { var fn = new Function('$event', '$el', 'with(this){' + stmt + ';}'); fn.call(execScope, $event, targetEl); }
      } catch (e) {
        console.warn('[stx-reactive] execute error:', e);
      }
    };
  }

  return { initScope: initScope, reactive: reactive };
})();
`
}

/**
 * Substitute `{{ expr }}` and `{!! expr !!}` patterns inside an expression
 * string (an x-data or x-init JavaScript snippet) using the server-side
 * context.
 *
 * Why: Reactive directives are processed BEFORE `processExpressions` runs, so
 * the raw `stateExpr` we capture here still contains `{{ }}` placeholders.
 * The outer attribute is fixed up later by `processExpressions`, but the
 * value we embed into the runtime `__stx_reactive.initScope(...)` script is
 * a JS string literal — `processExpressions` won't reach inside it. Without
 * this pass, a line like `disabledItems: {{ ids }}` ends up in the runtime
 * as the literal `disabledItems: {{ ids }}` and crashes the reactivity
 * engine with a syntax error on the `{`.
 *
 * Substitution rules mirror script-body interpolation, with one addition that
 * the regex form could not express: **where the placeholder sits matters.**
 *
 *   - `{{ expr }}` **outside** a string literal emits `JSON.stringify(value)`,
 *     so the result is a valid JS literal (string→quoted, array/object→JSON
 *     literal, number→bare). `disabledItems: {{ ids }}` needs this.
 *   - `{{ expr }}` **inside** a string literal emits the raw value, escaped for
 *     the quote it is sitting in. `url: '{{ cloneUrl }}'` needs this, and used
 *     to get `'"http://…"'` — quoted twice, so every consumer of that scope
 *     property saw a string with literal quote characters in it. Nothing
 *     throws: the page renders, the binding updates, and the value is silently
 *     wrong. It surfaces as a copy button that copies `"https://…"`.
 *   - `{!! expr !!}` emits raw `String(value)` for callers that want to splice
 *     a pre-formatted JS expression.
 *   - Unresolved expressions are left as-is so client-side signal handling can
 *     pick them up later if applicable.
 */
function substituteExpressionsInExpr(expr: string, context: Record<string, any>): string {
  // {!! expr !!} — raw splice
  const source = expr.replace(/\{!!([\s\S]*?)!!\}/g, (match, inner) => {
    try {
      const value = evaluateExpression(inner, context, true)
      if (value === undefined) return match
      return String(value)
    }
    catch {
      return match
    }
  })

  // {{ expr }} — spliced according to where it sits, which needs a scan rather
  // than a regex: only a pass that tracks string literals can tell the two
  // cases apart, and it has to respect escapes so that a quote inside a string
  // does not read as the end of it.
  let out = ''
  let index = 0
  let quote: string | null = null

  while (index < source.length) {
    const character = source[index]!

    if (quote && character === '\\') {
      out += character + (source[index + 1] ?? '')
      index += 2
      continue
    }

    if (character === '{' && source[index + 1] === '{') {
      const end = source.indexOf('}}', index + 2)

      if (end !== -1) {
        const match = source.slice(index, end + 2)
        out += splice(source.slice(index + 2, end), match, quote)
        index = end + 2
        continue
      }
    }

    if (quote) {
      if (character === quote)
        quote = null
    }
    else if (character === '\'' || character === '"' || character === '`') {
      quote = character
    }

    out += character
    index++
  }

  return out

  function splice(inner: string, match: string, insideQuote: string | null): string {
    let value: unknown

    try {
      value = evaluateExpression(inner, context, true)
    }
    catch {
      return match
    }

    if (value === undefined)
      return match

    // Inside a string literal the quotes are already written down, so the value
    // goes in raw - escaped for the quote it is sitting in, and for a template
    // literal also for the interpolation it would otherwise open.
    if (insideQuote) {
      const text = String(value)
        .replace(/\\/g, '\\\\')
        .replace(new RegExp(insideQuote === '`' ? '`' : insideQuote, 'g'), `\\${insideQuote}`)
        .replace(/\r/g, '\\r')
        .replace(/\n/g, '\\n')

      return insideQuote === '`' ? text.replace(/\$\{/g, '\\${') : text
    }

    // A string that is itself a JSON object/array literal (the server passed
    // JSON.stringify output, e.g. `meta: {{ metaJson }}`) must splice as the
    // literal it encodes — JSON.stringify-ing it again would double-encode and
    // leave the scope property a plain string. This also keeps the runtime
    // scope consistent with how the same `{{ }}` renders as raw text inside the
    // element's attribute.
    if (typeof value === 'string') {
      const trimmed = value.trim()

      if ((trimmed.startsWith('{') && trimmed.endsWith('}')) || (trimmed.startsWith('[') && trimmed.endsWith(']'))) {
        try {
          JSON.parse(trimmed)
          return trimmed
        }
        catch {
          // Not valid JSON after all — fall through to the quoted splice.
        }
      }
    }

    return JSON.stringify(value)
  }
}

/**
 * Generate initialization code for all scopes
 */
/**
 * Strip JS single-line (`// ...`) comments while respecting string literals,
 * template literals, block comments, and regex literals.
 *
 * Why: HTML minifiers and proxy layers collapse attribute whitespace onto one
 * line. A `//` comment inside `x-data="{ ... }"` then swallows the rest of the
 * object literal and breaks the scope silently. Removing line comments before
 * emitting `data-stx-xdata` / `initScope(...)` makes comments safe everywhere.
 */
export function stripJsLineComments(source: string): string {
  if (!source.includes('//')) return source
  let out = ''
  let i = 0
  let quote: string | null = null
  let inRegex = false
  let inCharClass = false
  let prevToken = ''

  while (i < source.length) {
    const ch = source[i]!
    const next = source[i + 1]

    if (quote) {
      if (ch === '\\') {
        out += ch + (next ?? '')
        i += 2
        continue
      }
      if (ch === quote) quote = null
      out += ch
      i++
      continue
    }

    if (inRegex) {
      if (ch === '\\') {
        out += ch + (next ?? '')
        i += 2
        continue
      }
      if (ch === '[') inCharClass = true
      else if (ch === ']') inCharClass = false
      else if (ch === '/' && !inCharClass) inRegex = false
      out += ch
      i++
      continue
    }

    if (ch === '/' && next === '/') {
      const nl = source.indexOf('\n', i + 2)
      if (nl === -1) break
      out += '\n'
      i = nl + 1
      continue
    }

    if (ch === '/' && next === '*') {
      const end = source.indexOf('*/', i + 2)
      if (end === -1) {
        out += source.slice(i)
        break
      }
      out += source.slice(i, end + 2)
      i = end + 2
      continue
    }

    if (ch === '\'' || ch === '"' || ch === '`') {
      quote = ch
      prevToken = ch
      out += ch
      i++
      continue
    }

    if (ch === '/' && (!prevToken || '([{:;,=!?&|+-*%^~<>'.includes(prevToken))) {
      inRegex = true
      inCharClass = false
      prevToken = '/'
      out += ch
      i++
      continue
    }

    if (!/\s/.test(ch)) prevToken = ch
    out += ch
    i++
  }

  return out
}

function generateScopeInitializers(scopes: ReactiveScope[], context: Record<string, any>, deferInit: boolean): string {
  if (scopes.length === 0) return ''

  const initializers = scopes.map((scope) => {
    const refsJson = JSON.stringify(Object.fromEntries(scope.refs))
    const resolvedStateExpr = stripJsLineComments(substituteExpressionsInExpr(scope.stateExpr, context))
    const resolvedInitExpr = scope.initExpr ? stripJsLineComments(substituteExpressionsInExpr(scope.initExpr, context)) : null
    const stateExprJson = JSON.stringify(resolvedStateExpr)
    const initExprJson = resolvedInitExpr ? JSON.stringify(resolvedInitExpr) : 'null'

    return `
  (function() {
    var scopeEl = document.querySelector('${scope.selector}');
    if (!scopeEl) return;
    var refs = ${refsJson};
    window.__stx_reactive.initScope(scopeEl, ${stateExprJson}, [], refs, ${initExprJson}${deferInit ? ', true' : ''});
  })();`
  }).join('\n')

  // data-stx-run="always": the initializers below call initScope, which
  // registers each x-data scope into window.stx._scopes, and cleanupContainer
  // deletes those on the way out of every SPA navigation.
  //
  // Defence in depth rather than a live fix. The router's fallback sniff reads
  // the first character of the body, which here is the 'S' of a leading
  // "// STX Reactive Runtime" comment, so this classified as run-once — but the
  // script never reaches that code today: the fragment builder drops it
  // (serve.ts skips data-stx-reactive scripts), and the full-document path
  // hardcodes runAlways. The mark means a change to either path cannot quietly
  // turn the misclassification into a real one (#1828).
  return `
<script data-stx-scoped data-stx-reactive data-stx-run="always">
${generateReactiveRuntime()}
${initializers}
</script>`
}

// =============================================================================
// Template Transformation
// =============================================================================

/**
 * Add IDs to elements matching a pattern that don't already have IDs
 */
function addIdsToElements(template: string, pattern: RegExp): string {
  const tagRegex = new RegExp(`<([a-z][a-z0-9-]*)\\s+([^>]*${pattern.source}[^>]*)>`, 'gi')

  return template.replace(tagRegex, (match, tagName, attrs) => {
    // Check if already has an ID
    if (/\bid\s*=\s*["']/.test(attrs)) {
      return match
    }
    const newId = `__stx_el_${elementCounter++}`
    return `<${tagName} id="${newId}" ${attrs}>`
  })
}

/**
 * Remove reactive attributes from the output (x-data, x-model, etc.)
 */
function removeReactiveAttributes(template: string): string {
  let output = template

  // Remove x-data, x-init, x-model, x-show, x-hide, x-text, x-html, x-ref
  // Handle both double and single quoted values separately
  const attrsToRemove = [
    // Double-quoted versions
    /\s*x-data\s*=\s*"[^"]*"/g,
    /\s*x-init\s*=\s*"[^"]*"/g,
    /\s*x-model\s*=\s*"[^"]*"/g,
    /\s*x-show\s*=\s*"[^"]*"/g,
    /\s*x-hide\s*=\s*"[^"]*"/g,
    /\s*x-text\s*=\s*"[^"]*"/g,
    /\s*x-html\s*=\s*"[^"]*"/g,
    /\s*x-ref\s*=\s*"[^"]*"/g,
    /\s*x-bind:[a-z][a-z0-9-]*\s*=\s*"[^"]*"/g,
    /\s*:(?!click|dblclick|submit|input|change|keydown|keyup|keypress|focus|blur|mousedown|mouseup|mousemove|mouseenter|mouseleave|scroll|resize|touchstart|touchend|touchmove|contextmenu|wheel|pointerdown|pointerup|pointermove|if|for|show|model|class|text|html|ref|style)[a-z][a-z0-9-]*\s*=\s*"[^"]*"/g,
    // x-transition variants (double quotes)
    /\s*x-transition:enter\s*=\s*"[^"]*"/g,
    /\s*x-transition:enter-start\s*=\s*"[^"]*"/g,
    /\s*x-transition:enter-end\s*=\s*"[^"]*"/g,
    /\s*x-transition:leave\s*=\s*"[^"]*"/g,
    /\s*x-transition:leave-start\s*=\s*"[^"]*"/g,
    /\s*x-transition:leave-end\s*=\s*"[^"]*"/g,
    /\s*x-transition\s*=\s*"[^"]*"/g,
    // Single-quoted versions
    /\s*x-data\s*=\s*'[^']*'/g,
    /\s*x-init\s*=\s*'[^']*'/g,
    /\s*x-model\s*=\s*'[^']*'/g,
    /\s*x-show\s*=\s*'[^']*'/g,
    /\s*x-hide\s*=\s*'[^']*'/g,
    /\s*x-text\s*=\s*'[^']*'/g,
    /\s*x-html\s*=\s*'[^']*'/g,
    /\s*x-ref\s*=\s*'[^']*'/g,
    /\s*x-bind:[a-z][a-z0-9-]*\s*=\s*'[^']*'/g,
    /\s*:(?!click|dblclick|submit|input|change|keydown|keyup|keypress|focus|blur|mousedown|mouseup|mousemove|mouseenter|mouseleave|scroll|resize|touchstart|touchend|touchmove|contextmenu|wheel|pointerdown|pointerup|pointermove|if|for|show|model|class|text|html|ref|style)[a-z][a-z0-9-]*\s*=\s*'[^']*'/g,
    // x-transition variants (single quotes)
    /\s*x-transition:enter\s*=\s*'[^']*'/g,
    /\s*x-transition:enter-start\s*=\s*'[^']*'/g,
    /\s*x-transition:enter-end\s*=\s*'[^']*'/g,
    /\s*x-transition:leave\s*=\s*'[^']*'/g,
    /\s*x-transition:leave-start\s*=\s*'[^']*'/g,
    /\s*x-transition:leave-end\s*=\s*'[^']*'/g,
    /\s*x-transition\s*=\s*'[^']*'/g,
    // Simple x-transition (no value) and duration modifiers
    /\s*x-transition\.duration\.\d+(?:ms)?/g,
    /\s*x-transition(?=[\s>\/])/g,
    // Event directives (@click, @submit.prevent, etc.) - may span multiple lines
    // Exclude @for, @if, @show, @model — those are reactive directives handled by the signals runtime
    /\s*@(?!for\b|if\b|show\b|model\b|class\b|style\b)[a-z]+(?:\.[a-z]+)*\s*=\s*"[^"]*"/gs,
    /\s*@(?!for\b|if\b|show\b|model\b|class\b|style\b)[a-z]+(?:\.[a-z]+)*\s*=\s*'[^']*'/gs,
  ]

  for (const regex of attrsToRemove) {
    output = output.replace(regex, '')
  }

  return output
}

// =============================================================================
// Main Processing Function
// =============================================================================

/**
 * Process reactive directives in a template.
 *
 * Transforms `x-data`, `x-model`, `x-show`, etc. into client-side reactivity.
 *
 * @param template - The HTML template string
 * @param context - Template context
 * @param filePath - Source file path for error messages
 * @param deferInit - Wait for component helper registration before initialization
 * @returns Processed template with reactive runtime script
 */
export function processReactiveDirectives(
  template: string,
  context: Record<string, unknown>,
  _filePath: string,
  deferInit = false,
): string {
  /*
   * The counter is *not* reset here, and that is the point.
   *
   * A page and each of its component islands are separate calls, and resetting
   * per call meant every one of them started at `__stx_scope_0`. Two islands on
   * one page then carried the same id: the bridge addresses a scope with
   * `querySelector`, so the second script found the first element, and the
   * second component's bindings resolved against the first component's signals
   * - reporting "summary is not defined" for a scope that was right there.
   *
   * Ids only have to be unique within one document, and a counter that only
   * goes up gives that for free across every call that composes one. It grows
   * for the life of the process, which costs nothing: it is a number.
   */

  // Check if template has any reactive directives
  if (!hasReactiveDirectives(template)) {
    return template
  }

  // Find all x-data scopes (we only need the state expression and init expression)
  // No need to add IDs or collect bindings — the signals runtime handles all directives
  const scopes = findReactiveScopes(template)

  if (scopes.length === 0) {
    return template
  }

  // Add scope markers (data-stx-scope) and remove consumed attributes (x-data, x-init)
  // All other attributes (x-for, x-text, :bind, x-show, @click, etc.) are preserved
  // for the signals runtime to process
  let output = finalizeTemplate(template, scopes)

  // Generate and inject the reactive bridge runtime script. Pass context so
  // server-side {{ expr }} placeholders inside x-data / x-init expressions
  // get substituted before being embedded in the runtime script — otherwise
  // the unsubstituted `{{ }}` ends up inside a string literal that
  // `processExpressions` (which runs later, on attribute values) never
  // reaches.
  const script = generateScopeInitializers(scopes, context as Record<string, any>, deferInit)

  // Inject before the LAST </body> — earlier occurrences may be inside <script> tags
  const bodyCloseIdx = bodyCloseIndex(output)
  if (bodyCloseIdx !== -1) {
    output = output.slice(0, bodyCloseIdx) + script + '\n' + output.slice(bodyCloseIdx)
  }
  else {
    output += script
  }

  return output
}

/**
 * Add IDs to all elements with reactive attributes (first pass)
 */
function addAllReactiveIds(template: string): string {
  let output = template
  elementCounter = 0

  // Protect x-data attribute values from being parsed as HTML.
  // x-data values can contain HTML string literals (e.g. in methods that return HTML).
  // Without this, addIdsToElements would match <tags> inside those JS strings
  // because its [^>]* pattern can't handle > inside quoted attribute values.
  const xDataPlaceholders: string[] = []
  output = output.replace(
    /x-data\s*=\s*"[^"]*"/gi,
    (match) => {
      const idx = xDataPlaceholders.length
      xDataPlaceholders.push(match)
      return `__XDATA_PLACEHOLDER_${idx}__`
    },
  )
  output = output.replace(
    /x-data\s*=\s*'[^']*'/gi,
    (match) => {
      const idx = xDataPlaceholders.length
      xDataPlaceholders.push(match)
      return `__XDATA_PLACEHOLDER_${idx}__`
    },
  )

  // Add IDs to all elements that need them
  output = addIdsToElements(output, /x-model\s*=\s*["']/)
  output = addIdsToElements(output, /x-show\s*=\s*["']/)
  output = addIdsToElements(output, /x-hide\s*=\s*["']/)
  output = addIdsToElements(output, /x-text\s*=\s*["']/)
  output = addIdsToElements(output, /x-html\s*=\s*["']/)
  output = addIdsToElements(output, /(?:x-bind:|:)[a-z]/)
  output = addIdsToElements(output, /x-ref\s*=\s*["']/)
  output = addIdsToElements(output, /@[a-z]+(?:\.[a-z]+)*\s*=\s*["']/)

  // Restore x-data values
  for (let i = 0; i < xDataPlaceholders.length; i++) {
    output = output.replace(`__XDATA_PLACEHOLDER_${i}__`, xDataPlaceholders[i])
  }

  return output
}

/**
 * Finalize template - add scope markers and remove attributes (third pass)
 */
function finalizeTemplate(template: string, scopes: ReactiveScope[]): string {
  // Walked in order and matched positionally, not by looking each scope's
  // state expression back up in the text.
  //
  // Matching on the expression looked equivalent and was not: two elements
  // with the *same* `x-data` - `x-data="{ open: false }"` twice on a page, which
  // is what two of the same widget looks like - both matched the first scope's
  // regex, so both were tagged with the first scope's id. They then shared one
  // set of signals: opening one dropdown opened the other, and `querySelector`
  // meant only the first was ever initialised.
  //
  // Both passes use the same element-position scan, so their scope order agrees.
  const parts: string[] = []
  let end = 0
  for (const [index, tag] of reactiveOpeningTags(template).entries()) {
    const scope = scopes[index]
    if (!scope) break
    parts.push(template.slice(end, tag.startIndex))
    const existing = extractAttributeValue(tag.attributes, 'data-stx-scope')
    if (existing) {
      scope.id = existing
      scope.selector = `[data-stx-scope="${scope.id}"]`
      parts.push(tag.fullMatch)
    }
    else {
      parts.push(`<${tag.tagName} data-stx-scope="${scope.id}"${tag.attributes}>`)
    }
    end = tag.endIndex
  }
  parts.push(template.slice(end))
  let output = parts.join('')

  /*
   * Renamed, both of them, rather than one renamed and one deleted.
   *
   * `x-data` became `data-stx-xdata` so the SPA handler can re-initialize a
   * scope after a fragment swap - the bridge `<script>` only runs on a full
   * page load. `x-init` was *removed* on the reasoning that the bridge carries
   * it, which is true only where the bridge runs.
   *
   * It does not run for a component rendered as an island, and it does not run
   * again after an SPA navigation. In both cases the element arrived with its
   * state expression and no init expression at all, so the hydrator called
   * `initScope(el, xdata, [], {}, null)` - a scope with its data and none of
   * its setup. Nothing errored. The component simply sat there: every binding
   * rendered its initial value, and whatever `x-init` was supposed to start -
   * a poll, a subscription, a fetch - never started.
   *
   * That is the worst shape a bug can take here, because the page looks
   * finished. A live region shows its empty state forever, which is exactly
   * what it would show if nothing had happened yet.
   */
  output = output.replace(/\s*x-data\s*=\s*"([^"]*)"/g, (_m, expr) => ` data-stx-xdata="${stripJsLineComments(expr)}"`)
  output = output.replace(/\s*x-data\s*=\s*'([^']*)'/g, (_m, expr) => ` data-stx-xdata='${stripJsLineComments(expr)}'`)
  output = output.replace(/(\s)x-data(?=[\s>\/])/g, '$1data-stx-xdata="{}"')
  output = output.replace(/\s*x-init\s*=\s*"([^"]*)"/g, (_m, expr) => ` data-stx-xinit="${stripJsLineComments(expr)}"`)
  output = output.replace(/\s*x-init\s*=\s*'([^']*)'/g, (_m, expr) => ` data-stx-xinit='${stripJsLineComments(expr)}'`)

  output = output.replace(/\s*x-destroy\s*=\s*"([^"]*)"/g, (_m, expr) => ` data-stx-xdestroy="${stripJsLineComments(expr)}"`)
  output = output.replace(/\s*x-destroy\s*=\s*'([^']*)'/g, (_m, expr) => ` data-stx-xdestroy='${stripJsLineComments(expr)}'`)

  return output
}

/**
 * Check if a template contains reactive directives
 */
export function hasReactiveDirectives(template: string): boolean {
  return template.includes('x-data') && /\bx-data(?:\s*=\s*["']|[\s>\/])/.test(template)
}
