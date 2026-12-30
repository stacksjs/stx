import { hasTopLevelAwait } from './client-parameter-bindings'
import { flagFormat, persistedMemo } from './persisted-memo'
import { contentKey } from './render-memo'

// A page can contain more than a hundred module bodies, and a page module
// registry can be megabytes. Deciding one means scope analysis and a parser
// pass, all of it synchronous, so the decision is kept, over a restart too. The
// key is the source's length and hash (contentKey), never the source: keyed
// and sized by the text, a 3.5MB registry took 7MB of a 16MB budget, two
// heavy pages evicted each other, and every render analysed the registry
// again. Edits change the key, so they invalidate naturally. Parser failures
// are never cached.
const decisions = persistedMemo('async-body', 4096, flagFormat)
let jsParser: Bun.Transpiler | undefined

/** Ask the compiler parser whether a valid, import-free body needs async scope. */
export function requiresAsyncBody(code: string): boolean {
  const key = contentKey(code)
  const cached = decisions.get(key)
  if (cached !== undefined) return cached
  const asynchronous = parseAsyncBody(code)
  decisions.set(key, asynchronous)
  return asynchronous
}

/**
 * Record the decision for code whose shape already gives it: a body this
 * module decided, wrapped in an IIFE that is awaited exactly when the body
 * needed it. Its caller would otherwise analyse the wrapped text again.
 */
export function rememberAsyncBody(code: string, asynchronous: boolean): void {
  decisions.set(contentKey(code), asynchronous)
}

function parseAsyncBody(code: string): boolean {
  // Reuse one native JS transpiler across calls instead of allocating a fresh
  // native Bun.Transpiler instance on every cache miss (#1945).
  const parser = (jsParser ??= new Bun.Transpiler({ loader: 'js' }))
  if (hasTopLevelAwait(code)) {
    parser.transformSync(`(async function(){\n${code}\n})()`);
    return true
  }
  try { parser.transformSync(`(function(){\n${code}\n})()`); return false }
  catch {
    // Only accept the async alternative when it parses; malformed source must
    // still fail rather than being relabelled as an asynchronous module.
    parser.transformSync(`(async function(){\n${code}\n})()`)
    return true
  }
}
