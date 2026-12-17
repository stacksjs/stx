/**
 * Regression tests for `extractParenthesizedExpressionDetailed` — the
 * structured-result sibling of `extractParenthesizedExpression`. Exposes
 * why a parse failed (missing open paren vs. unclosed paren) so callers
 * can emit user-facing error messages pointing at the real problem.
 */

import { describe, expect, it } from 'bun:test'
import {
  extractParenthesizedExpression,
  extractParenthesizedExpressionDetailed,
  findIfBlocks,
  isInsideTag,
} from '../../src/parser/directive-parser'

describe('extractParenthesizedExpressionDetailed', () => {
  it('returns { ok:true, … } for a well-formed parenthesized expression', () => {
    const r = extractParenthesizedExpressionDetailed('foo(a, b)bar', 3)
    expect(r.ok).toBe(true)
    if (r.ok) {
      expect(r.expression).toBe('a, b')
      expect(r.endPos).toBe(9)
    }
  })

  it('distinguishes "missing open paren" from "unclosed paren"', () => {
    // Leading chars aren't `(` — a directive like `@if x > 0` instead of
    // `@if(x > 0)`.
    const missing = extractParenthesizedExpressionDetailed('@if x > 0', 3)
    expect(missing.ok).toBe(false)
    if (!missing.ok) expect(missing.reason).toBe('missing-open-paren')

    // Open paren present but no matching close — typo'd directive.
    const unclosed = extractParenthesizedExpressionDetailed('@if(x > 0', 3)
    expect(unclosed.ok).toBe(false)
    if (!unclosed.ok) expect(unclosed.reason).toBe('unclosed-paren')
  })

  it('supports nested parens (findMatchingDelimiter under the hood)', () => {
    const r = extractParenthesizedExpressionDetailed('wrapper(fn(a, b), c)tail', 7)
    expect(r.ok).toBe(true)
    if (r.ok) {
      expect(r.expression).toBe('fn(a, b), c')
    }
  })

  it('legacy extractParenthesizedExpression still returns null on failure', () => {
    // Callers that only care about "did it parse?" keep working unchanged.
    expect(extractParenthesizedExpression('@if x', 3)).toBeNull()
    expect(extractParenthesizedExpression('@if(x', 3)).toBeNull()
    expect(extractParenthesizedExpression('@if(x)', 3)).toEqual({ expression: 'x', endPos: 6 })
  })
})

describe('nested @if/@else branch parsing with comparison operators and tag conditionals', () => {
  it('does not leak outer @else when an inner @if condition uses < or <= before plain text', () => {
    const src = `@if (run)
  <p>
    @if (count <= limit)
      Within limit
    @else
      Over limit
    @endif
  </p>
@else
  Missing run
@endif`
    const blocks = findIfBlocks(src)
    expect(blocks).toHaveLength(1)
    expect(blocks[0]!.branches.map(b => b.type)).toEqual(['if', 'else'])
    expect(blocks[0]!.branches[0]!.content).not.toContain('Missing run')
    expect(blocks[0]!.branches[1]!.content.trim()).toBe('Missing run')
  })

  it('does not corrupt nesting depth when an inline tag @if condition contains >', () => {
    const src = `@if (run)
  <option value="1" @if (score > 90) selected @endif>Top</option>
  <div class="badge @if (ok) active @else idle @endif">Status</div>
@else
  Fallback
@endif`
    const blocks = findIfBlocks(src)
    expect(blocks).toHaveLength(1)
    expect(blocks[0]!.branches.map(b => b.type)).toEqual(['if', 'else'])
    expect(blocks[0]!.branches[0]!.content).not.toContain('Fallback')
    expect(blocks[0]!.branches[1]!.content.trim()).toBe('Fallback')
  })

  it('still ignores bare reactive HTML attributes like <template @else> and <template @else-if>', () => {
    const src = `@if (serverFlag)
  <template @if="isPro()">Pro</template><template @else-if="isTrial()">Trial</template><template @else>Free</template>
@else
  Hidden
@endif`
    const blocks = findIfBlocks(src)
    expect(blocks).toHaveLength(1)
    expect(blocks[0]!.branches.map(b => b.type)).toEqual(['if', 'else'])
    expect(blocks[0]!.branches[0]!.content).toContain('<template @else>Free</template>')
    expect(blocks[0]!.branches[1]!.content.trim()).toBe('Hidden')
  })

  it('isInsideTag distinguishes bare HTML tag attributes from quoted attribute values and comparison operators', () => {
    const reactiveTag = '<template @else>B</template>'
    expect(isInsideTag(reactiveTag, reactiveTag.indexOf('@else'))).toBe(true)

    const quotedAttr = '<div class="@if (a) x @else y @endif">hi</div>'
    expect(isInsideTag(quotedAttr, quotedAttr.indexOf('@else'))).toBe(false)

    const comparison = '@if (a <= b) text @else other @endif'
    expect(isInsideTag(comparison, comparison.indexOf('@else'))).toBe(false)
  })
})
