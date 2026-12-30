import { persistedMemo, textFormat } from './persisted-memo'
import { contentKey } from './render-memo'
import { stripCommentsAndLiterals } from './strip-literals'

// The same client setup can serve many pages with different server data. Its
// declarations depend only on the source, and the cached value holds names.
const clientScopeNames = persistedMemo('scope-names', 64, textFormat)

const DECL_RE = /(const|let|var)\s+([a-zA-Z_$][a-zA-Z0-9_$]*)\s*(?:[!:;,\n]|=(?!=)|$)/y
const DESTRUCT_RE = /(const|let|var)\s+\{([^}]+)\}\s*=/y
const ARRAY_DESTRUCT_RE = /(const|let|var)\s+\[([^\]]+)\]\s*=/y
const FUNC_RE = /function\s+([a-zA-Z_$][a-zA-Z0-9_$]*)\s*\(/y
const ASYNC_FUNC_RE = /async\s+function\s+([a-zA-Z_$][a-zA-Z0-9_$]*)\s*\(/y
const SPLIT_SPACE_EQ_RE = /[\s=]/

function isWordBoundaryBefore(code: string, idx: number): boolean {
  if (idx === 0) return true
  const c = code.charCodeAt(idx - 1)
  return c === 32 || c === 9 || c === 10 || c === 13 || c === 12 || c === 11
    || c === 59 || c === 123 || c === 125 || c === 40 || c === 41 // ; { } ( )
    || (c > 127 && /\s/.test(code[idx - 1]))
}

export function extractExports(setupContent: string, mutableOnly = false): string {
  const key = contentKey(setupContent, mutableOnly)
  const cached = clientScopeNames.get(key)
  if (cached !== undefined) return cached

  // Share the lexer used by bundle binding discovery. In particular, a regex
  // after `return` is an expression, not division: counting its braces can
  // expose private bundle helpers and put undefined names in the setup return.
  // Positions remain intact for declaration and destructuring recognition.
  const code = stripCommentsAndLiterals(setupContent)
  const names: string[] = []
  const seen = new Set<string>()
  let depth = 0
  let i = 0
  const len = code.length

  // Check for variable/function declaration at current position (only at depth 0)
  const checkDeclaration = (ch: number): void => {
    /*
     * A declaration, with or without an initializer (stacksjs/stx#1919).
     *
     * Matching the terminator rather than trying to consume the type is what
     * makes `let x!: () => string[]` work: an annotation can contain `=`, so
     * any attempt to scan past it stops on the arrow.
     */
    if (ch === 99 || ch === 108 || ch === 118) { // 'c' (const) | 'l' (let) | 'v' (var)
      DECL_RE.lastIndex = i
      const declMatch = DECL_RE.exec(code)
      if (declMatch) {
        if (mutableOnly && declMatch[1] === 'const') return
        const varName = declMatch[2]
        if (!seen.has(varName)) {
          names.push(varName)
          seen.add(varName)
        }
        return
      }

      // Object destructuring: const { a, b: alias, c = default } = ...
      DESTRUCT_RE.lastIndex = i
      const destructMatch = DESTRUCT_RE.exec(code)
      if (destructMatch) {
        if (mutableOnly && destructMatch[1] === 'const') return
        for (const s of destructMatch[2].split(',')) {
          const trimmed = s.trim()
          if (!trimmed) continue
          const colonIdx = trimmed.indexOf(':')
          const namePart = colonIdx >= 0 ? trimmed.slice(colonIdx + 1).trim() : trimmed
          const name = namePart.split(SPLIT_SPACE_EQ_RE)[0]
          if (name && !seen.has(name)) {
            names.push(name)
            seen.add(name)
          }
        }
        return
      }

      // Array destructuring: const [a, b, ...rest] = ...
      ARRAY_DESTRUCT_RE.lastIndex = i
      const arrayDestructMatch = ARRAY_DESTRUCT_RE.exec(code)
      if (arrayDestructMatch) {
        if (mutableOnly && arrayDestructMatch[1] === 'const') return
        for (const s of arrayDestructMatch[2].split(',')) {
          const raw = s.trim()
          const trimmed = raw.startsWith('...') ? raw.slice(3) : raw
          if (!trimmed) continue
          const name = trimmed.split(SPLIT_SPACE_EQ_RE)[0]
          if (name && !seen.has(name)) {
            names.push(name)
            seen.add(name)
          }
        }
        return
      }
      return
    }

    if (mutableOnly) return

    // Check for function declarations
    if (ch === 102) { // 'f'
      FUNC_RE.lastIndex = i
      const funcMatch = FUNC_RE.exec(code)
      if (funcMatch) {
        const funcName = funcMatch[1]
        if (!seen.has(funcName)) {
          names.push(funcName)
          seen.add(funcName)
        }
      }
      return
    }

    // Check for async function declarations
    if (ch === 97) { // 'a'
      ASYNC_FUNC_RE.lastIndex = i
      const asyncMatch = ASYNC_FUNC_RE.exec(code)
      if (asyncMatch) {
        const funcName = asyncMatch[1]
        if (!seen.has(funcName)) {
          names.push(funcName)
          seen.add(funcName)
        }
      }
    }
  }

  while (i < len) {
    const ch = code.charCodeAt(i)
    // Track brace depth
    if (ch === 123) { // '{'
      depth++
      i++
      continue
    }
    if (ch === 125) { // '}'
      depth--
      i++
      continue
    }

    // Check for declarations at word boundaries (only at depth 0)
    if (depth === 0 && (ch === 99 || ch === 108 || ch === 118 || ch === 102 || ch === 97) && isWordBoundaryBefore(code, i)) {
      checkDeclaration(ch)
    }

    i++
  }

  const exports = names.join(', ')
  clientScopeNames.set(key, exports)
  return exports
}

/** Mutable lexical bindings stay live after setup, including onMount assignments. */
export function scopePropertyDescriptor(name: string): string {
  return `{ enumerable: true, configurable: true, get() { return ${name} }, set(__stxValue_${name}) { ${name} = __stxValue_${name} } }`
}

export function scopeProperties(source: string, names = extractExports(source).split(',').map(name => name.trim()).filter(Boolean)): string {
  if (names.length === 0) return ''
  const mutableRaw = extractExports(source, true)
  if (!mutableRaw) return names.join(', ')
  const mutable = new Set(mutableRaw.split(',').map(name => name.trim()))
  return names.map(name => mutable.has(name)
    ? `get ${name}() { return ${name} }, set ${name}(__stxValue_${name}) { ${name} = __stxValue_${name} }`
    : name).join(', ')
}


/**
 * `scope` with the server-data bridge's names added. The bridge declares
 * `var name = <json>` in the setup closure for values the client script does
 * not declare, so they are missing from `scope`, which lists the script's own
 * declarations; without them a template expression could not read a value
 * sent with `defineClientPayload` (or scraped from the server scope).
 */
export function withBridgedNames(scope: string, names: readonly string[]): string {
  if (names.length === 0)
    return scope
  return `Object.defineProperties(${scope}, { ${names.map(name => `${name}: ${scopePropertyDescriptor(name)}`).join(', ')} })`
}

/** A bundle's public namespace retains its module's live export descriptors. */
export function scopeObject(source: string, names?: string[]): string {
  const object = `{ ${scopeProperties(source, names)} }`
  return extractExports(source).split(',').some(name => name.trim() === '__stxLiveBindings')
    ? `Object.defineProperties(${object}, Object.getOwnPropertyDescriptors(__stxLiveBindings))`
    : object
}
