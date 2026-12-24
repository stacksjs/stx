/**
 * Setup scripts a render wrote from authored source alone, kept with the call
 * that runs the same code out of a shared file (stacksjs/stx, `externalizePageSetup`).
 *
 * The code and the values it reads are parted where the script is generated,
 * the one place that knows which is which: `code` is what the author wrote and
 * the compiler wrapped, and everything a request supplied is in `call`. Whether
 * a script is replaced is decided at the end of the render, by its exact text
 * (serve-shared-client.ts). Until then the page holds the full script, because
 * the passes in between read it to size the page's stores and modules, and one
 * that any of them changed no longer matches and stays as it is.
 *
 * Imports nothing from the renderer: utils.ts reads the context key below as
 * it loads, and an import back into that cycle leaves it undefined.
 *
 * @module shared-client-scripts
 */

import { createHash } from 'node:crypto'
import { LIFTED_SCRIPT_VALUES } from './script-emit'

export const SHARED_CLIENT_SCRIPTS_CONTEXT_KEY = '__stx_shared_client_scripts'

/** A setup factory: authored code, taking a scope id and that instance's values. */
export interface SharedClientFactory {
  /** The function expression. */
  code: string
  /** The template file it was written in. */
  file: string
}

export interface SharedClientScript {
  factories: SharedClientFactory[]
  /** What stays in the page: the calls, holding this request's values. Empty when the script only defined factories. */
  call: string
}

export type SharedClientScripts = Map<string, SharedClientScript>

/** The scripts this render may share, or undefined when it shares none. */
export function sharedClientScripts(context: Record<string, unknown>): SharedClientScripts | undefined {
  const scripts = context[SHARED_CLIENT_SCRIPTS_CONTEXT_KEY]
  return scripts instanceof Map ? scripts as SharedClientScripts : undefined
}

/** The id a factory is registered and called under. */
export function componentFactoryId(body: string): string {
  return createHash('sha256').update(body).digest('hex').slice(0, 16)
}

/** `window.__stxComponentFactories["id"]("scope", values)`, the call every shared factory is run with. */
export function clientFactoryCall(code: string, scopeId: string, values: readonly string[]): string {
  return `window.__stxComponentFactories[${JSON.stringify(componentFactoryId(code))}](${JSON.stringify(scopeId)}${values.length ? `, /*stx-values*/[${values.join(',')}]` : ''});`
}

/**
 * Whether code can run from a file. A script that asks for its own element
 * would find the shared file's, and one holding a lowered event handler is
 * read for its expressions, which it has to stay in the page for.
 */
export function canShareClientCode(code: string): boolean {
  return !/\bcurrentScript\b|__stx_runHandler|__stx_execute|\binitScope\b|\bimport\s*\.\s*meta\b|\x00/.test(code)
}

/**
 * The factory for a partial's setup, from the script the partial emits: its
 * scope id becomes the argument, and the bridged declarations read the values
 * passed with it. Null when either is anywhere this does not account for.
 */
export function partialClientFactory(script: string, scopeId: string, bridge: string, names: readonly string[]): string | null {
  if (!canShareClientCode(script) || script.includes(LIFTED_SCRIPT_VALUES) || script.includes('__scopeId'))
    return null
  let code = script
  if (bridge) {
    const at = code.indexOf(bridge)
    if (at === -1) return null
    const lifted = names.map((name, index) => `  var ${name} = ${LIFTED_SCRIPT_VALUES}[${index}];\n`).join('')
    code = code.slice(0, at) + lifted + code.slice(at + bridge.length)
  }
  code = code
    .split(`'[data-stx-scope="${scopeId}"]'`).join(`'[data-stx-scope="' + __scopeId + '"]'`)
    .split(`'${scopeId}'`).join('__scopeId')
  if (code.includes(scopeId)) return null
  return `function(__scopeId) {\n${bridge ? `var ${LIFTED_SCRIPT_VALUES} = arguments[1];\n` : ''}${code}\n}`
}
