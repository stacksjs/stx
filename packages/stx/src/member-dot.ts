/**
 * Whether the character at `index` is the dot of a property access (`user.name`), not the last of a
 * spread's three (`{ ...user }`). The name after a spread is read from the scope like any other.
 */
export function isMemberDot(source: string, index: number): boolean {
  return source.charCodeAt(index) === 46
    && !(source.charCodeAt(index - 1) === 46 && source.charCodeAt(index - 2) === 46)
}
