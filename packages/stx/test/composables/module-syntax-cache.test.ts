import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test'
import { hasTopLevelAwait } from '../../src/client-parameter-bindings'
import { rememberAsyncBody, requiresAsyncBody } from '../../src/module-syntax'
import { dropPersistedMemos } from '../../src/persisted-memo'
import { freshState } from '../fresh-state'

let restore: () => void
beforeEach(() => { restore = freshState() })
afterEach(() => restore())

// The parser still runs for new source. This checks reuse across the working
// set of a rendered page, rather than imposing a machine-dependent deadline.
test('reuses syntax decisions across a page of unchanged client modules', () => {
  const parser = spyOn(Bun.Transpiler.prototype, 'transformSync')
  try {
    const sources = Array.from({ length: 126 }, (_, index) =>
      `const syntaxReuseFixture${index} = ${index};${index === 0 ? `/*${'x'.repeat(860_000)}*/` : ''}`)
    for (const source of sources) expect(requiresAsyncBody(source)).toBe(false)
    const initialParses = parser.mock.calls.length
    expect(initialParses).toBe(126)
    for (const source of sources) expect(requiresAsyncBody(source)).toBe(false)
    expect(parser.mock.calls.length).toBe(initialParses)

    expect(requiresAsyncBody('const syntaxReuseEdited = await Promise.resolve(1)')).toBe(true)
    expect(requiresAsyncBody('const syntaxReuseEdited = Promise.resolve(1)')).toBe(false)
    expect(() => requiresAsyncBody('const syntaxReuseMalformed = ;')).toThrow()
    expect(() => requiresAsyncBody('const syntaxReuseMalformed = ;')).toThrow()
  }
  finally { parser.mockRestore() }
}, 60_000)

// Keyed and sized by their text, three 3.5MB registries took 7MB each of a
// 16MB budget, so serving their pages in turn evicted each decision before it
// was asked for again, and every render analysed a registry from scratch.
test('keeps the decisions for several multi-megabyte registries served in turn', () => {
  const parser = spyOn(Bun.Transpiler.prototype, 'transformSync')
  try {
    const registries = [0, 1, 2].map(index => `/*${'x'.repeat(3_500_000)}*/const syntaxLargeRegistry${index} = async () => await ${index}`)
    for (const registry of registries) expect(requiresAsyncBody(registry)).toBe(false)
    expect(parser.mock.calls.length).toBe(3)
    for (let round = 0; round < 3; round++)
      for (const registry of registries) expect(requiresAsyncBody(registry)).toBe(false)
    expect(parser.mock.calls.length).toBe(3)
  }
  finally { parser.mockRestore() }
}, 60_000)

test('takes a recorded decision for wrapped code without parsing it', () => {
  const parser = spyOn(Bun.Transpiler.prototype, 'transformSync')
  try {
    const wrapped = ';await (async function() {\nconst syntaxWrapped = await 1\n})();'
    rememberAsyncBody(wrapped, true)
    expect(requiresAsyncBody(wrapped)).toBe(true)
    expect(parser.mock.calls.length).toBe(0)
  }
  finally { parser.mockRestore() }
})

test('finds no top-level await in text that never says await', () => {
  expect(hasTopLevelAwait('const a = 1; function b() { return a }')).toBe(false)
  expect(hasTopLevelAwait('async function b() { return await 1 }')).toBe(false)
  expect(hasTopLevelAwait('const a = await 1')).toBe(true)
})

test('bounds retained syntax decisions by entry count', () => {
  const parser = spyOn(Bun.Transpiler.prototype, 'transformSync')
  try {
    const retained = 'const syntaxBudgetRetained = 1'
    expect(requiresAsyncBody(retained)).toBe(false)
    expect(parser.mock.calls.length).toBe(1)
    expect(requiresAsyncBody(retained)).toBe(false)
    expect(parser.mock.calls.length).toBe(1)

    for (let index = 0; index < 4096; index++) requiresAsyncBody(`const syntaxBudgetEviction${index} = 1`)
    const before = parser.mock.calls.length
    // Let go of in memory, where it is answered from the saved decisions.
    expect(requiresAsyncBody(retained)).toBe(false)
    expect(parser.mock.calls.length).toBe(before)

    for (let index = 0; index < 4096; index++) requiresAsyncBody(`const syntaxBudgetEviction${index} = 1`)
    dropPersistedMemos()
    expect(requiresAsyncBody(retained)).toBe(false)
    expect(parser.mock.calls.length).toBe(before + 1)
  }
  finally { parser.mockRestore() }
}, 60_000)
