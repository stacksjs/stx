import type { Expression, Options, Program } from 'acorn'
import type { analyze } from 'eslint-scope'

type Acorn = typeof import('acorn')

let acorn: Acorn | undefined

/**
 * The parser builds its Unicode tables when it loads. A server whose pages have
 * been analysed before may never ask for one, so it loads with the first parse.
 */
function parser(): Acorn {
  return acorn ??= require('acorn') as Acorn
}

/** Parse a whole script or module. */
export function parse(source: string, options: Options): Program {
  return parser().parse(source, options)
}

/** Parse the one expression that starts at `position`. */
export function parseExpressionAt(source: string, position: number, options: Options): Expression {
  return parser().parseExpressionAt(source, position, options)
}

/** Find the scopes and the variables of a parsed script. */
export function analyzeScopes(...[tree, options]: Parameters<typeof analyze>): ReturnType<typeof analyze> {
  return (require('eslint-scope') as { analyze: typeof analyze }).analyze(tree, options)
}
