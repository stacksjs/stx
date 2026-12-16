/** Source ranges for slot-local bindings, shared by rendering and typechecking. */
export interface SlotScope {
  start: number
  end: number
  binding: string
}

const SLOT_SCOPE_TAGS_RE = /<!--[\s\S]*?-->|<script\b(?:"[^"]*"|'[^']*'|[^'">])*>[\s\S]*?<\/script\s*>|<style\b(?:"[^"]*"|'[^']*'|[^'">])*>[\s\S]*?<\/style\s*>|<\/?[a-z][\w:-]*\b(?:"[^"]*"|'[^']*'|[^'">])*>/gi
const TEMPLATE_OPEN_RE = /<template\b/i
const TEMPLATE_CLOSE_TAG_RE = /^<\/template\s*>$/i
const TEMPLATE_OPEN_TAG_RE = /^<template\b/i
const SELF_CLOSING_END_RE = /\/\s*>$/
const SLOT_ATTR_RE = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g
const SLOT_BINDING_NAME_RE = /^(?:#[\w-]+|v-slot:[\w-]+|data-stx-slot-binding)$/i

export function collectSlotScopes(source: string): SlotScope[] {
  if ((!source.includes('<template') && !TEMPLATE_OPEN_RE.test(source))
    || (!source.includes('#') && !source.includes('v-slot:') && !source.includes('data-stx-slot-binding'))) {
    return []
  }
  const scopes: SlotScope[] = []
  const stack: Array<SlotScope | undefined> = []
  // Consume complete tags and raw regions: quoted tag text and script strings
  // must not introduce scopes.
  SLOT_SCOPE_TAGS_RE.lastIndex = 0
  let match = SLOT_SCOPE_TAGS_RE.exec(source)
  while (match !== null) {
    const tag = match[0]
    if (TEMPLATE_CLOSE_TAG_RE.test(tag)) {
      const scope = stack.pop()
      if (scope)
        scope.end = match.index
    }
    else if (TEMPLATE_OPEN_TAG_RE.test(tag) && !SELF_CLOSING_END_RE.test(tag)) {
      const attrs = tag.slice('<template'.length)
      let binding: RegExpExecArray | null = null
      SLOT_ATTR_RE.lastIndex = 0
      let attrMatch = SLOT_ATTR_RE.exec(attrs)
      while (attrMatch !== null) {
        if (SLOT_BINDING_NAME_RE.test(attrMatch[1])) {
          binding = attrMatch
          break
        }
        attrMatch = SLOT_ATTR_RE.exec(attrs)
      }
      let value = (binding?.[2] ?? binding?.[3])?.trim()
      if (value && binding?.[1] === 'data-stx-slot-binding') {
        try { value = decodeURIComponent(value) }
        catch { value = undefined }
      }
      const scope = value ? { start: match.index + tag.length, end: source.length, binding: value } : undefined
      stack.push(scope)
      if (scope)
        scopes.push(scope)
    }
    match = SLOT_SCOPE_TAGS_RE.exec(source)
  }
  return scopes
}
