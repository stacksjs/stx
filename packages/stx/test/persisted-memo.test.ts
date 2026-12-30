import { afterAll, afterEach, beforeEach, describe, expect, it } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { clientDeclaredIdentifiers } from '../src/client-declarations'
import { topLevelDeclarationSites, topLevelDeclaredNames } from '../src/client-parameter-bindings'
import { extractExports } from '../src/client-scope-bindings'
import { injectBrowserCoreAutoImports } from '../src/client-script'
import { compileCspExpressionPartsCached } from '../src/csp-expression'
import { requiresAsyncBody } from '../src/module-syntax'
import { dropPersistedMemos, flagFormat, nameSetFormat, namesFormat, persistedMemo, persistedMemoFile, savePersistedMemos, textFormat } from '../src/persisted-memo'
import { clearRenderMemos } from '../src/render-memo'
import { prepareClientSetup } from '../src/signal-processing'
import { setStateDir } from '../src/state-dir'
import { transpileTypeScript } from '../src/utils'

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'stx-persisted-memo-'))
let count = 0

/** Everything a new process would start without. */
function restart(): void {
  savePersistedMemos()
  dropPersistedMemos()
  clearRenderMemos()
}

describe('persisted memos', () => {
  beforeEach(() => {
    dropPersistedMemos()
    clearRenderMemos()
    setStateDir(path.join(root, `state-${count++}`))
  })
  afterEach(() => {
    dropPersistedMemos()
    setStateDir(null)
  })
  afterAll(() => {
    clearRenderMemos()
    fs.rmSync(root, { recursive: true, force: true })
  })

  it('answers after a restart, for every format', () => {
    const names = persistedMemo('test-names', 4, namesFormat)
    const set = persistedMemo('test-set', 4, nameSetFormat)
    const text = persistedMemo('test-text', 4, textFormat)
    const flag = persistedMemo('test-flag', 4, flagFormat)
    names.set('a\0key', ['one', 'two'])
    set.set('k', new Set(['x']))
    text.set('k', '')
    flag.set('k', false)
    restart()
    expect(names.get('a\0key')).toEqual(['one', 'two'])
    expect(set.get('k')).toEqual(new Set(['x']))
    expect(text.get('k')).toBe('')
    expect(flag.get('k')).toBe(false)
    expect(flag.get('other')).toBeUndefined()
  })

  it('gives the analysis of a script the same answer it gave before the restart', () => {
    const script = 'const { a, b: c } = setup()\nlet d = 1\nfunction e() { const inner = 2 }\nawait load()'
    const answers = () => [requiresAsyncBody(script), extractExports(script), extractExports(script, true), clientDeclaredIdentifiers(script), topLevelDeclaredNames(script), topLevelDeclarationSites(script)]
    const before = answers()
    restart()
    const saved = fs.readFileSync(persistedMemoFile(), 'utf8')
    expect(answers()).toEqual(before)
    // Nothing was worked out again, so there is nothing new to write.
    fs.rmSync(persistedMemoFile())
    savePersistedMemos()
    expect(fs.existsSync(persistedMemoFile())).toBe(false)
    expect(saved).toContain('async-body')
  })

  it('still answers from a file that was moved', () => {
    const memo = persistedMemo('test-moved', 4, textFormat)
    memo.set('k', 'v')
    savePersistedMemos()
    const moved = path.join(root, 'moved')
    fs.cpSync(path.dirname(persistedMemoFile()), moved, { recursive: true })
    clearRenderMemos()
    setStateDir(moved)
    expect(memo.get('k')).toBe('v')
  })

  it('ignores what another stx wrote, and a damaged file', () => {
    const memo = persistedMemo('test-engine', 4, textFormat)
    memo.set('k', 'v')
    restart()
    const file = persistedMemoFile()
    const saved = fs.readFileSync(file, 'utf8')
    const [writer] = saved.split('\n')
    fs.writeFileSync(file, saved.replace(writer!, 'another'))
    expect(memo.get('k')).toBeUndefined()
    for (const damaged of ['', '\n\n', `${writer}\ntest-engine\t"k"`, `${writer}\ntest-engine\t"k"\t"v`, `${writer}\ntest-engine\t"k"\t5`]) {
      dropPersistedMemos()
      fs.writeFileSync(file, damaged)
      expect(memo.get('k')).toBeUndefined()
    }
    // And replaces it with a sound one.
    memo.set('k', 'again')
    restart()
    expect(memo.get('k')).toBe('again')
  })

  it('keeps what another process saved meanwhile', () => {
    const memo = persistedMemo('test-shared', 4, textFormat)
    memo.set('mine', '1')
    const file = persistedMemoFile()
    savePersistedMemos()
    fs.appendFileSync(file, '\ntest-shared\t"theirs"\t"2"')
    memo.set('later', '3')
    restart()
    expect([memo.get('mine'), memo.get('theirs'), memo.get('later')]).toEqual(['1', '2', '3'])
  })

  it('lets the oldest go when a memo outgrows its room', () => {
    const memo = persistedMemo('test-room', 4, textFormat)
    const half = 'x'.repeat(512 * 1024)
    for (let i = 0; i < 6; i++) memo.set(`k${i}`, `${i}${half}`)
    restart()
    expect(Array.from({ length: 6 }, (_, i) => memo.get(`k${i}`)?.[0])).toEqual([undefined, undefined, undefined, '3', '4', '5'])
  })

  it('compiles, transpiles and dedupes to the same text after a restart', () => {
    const script = 'const a = 1 as number;\nconst b = debounce(() => {{ later }}, 5);\nconst a = 2;\nlet done = a < b'
    const answers = () => [transpileTypeScript(script), prepareClientSetup(script), injectBrowserCoreAutoImports(script), compileCspExpressionPartsCached('open = !open && items.length')]
    const before = answers()
    expect(before[1]).toMatchObject({ source: expect.stringContaining('deduped const a') })
    restart()
    expect(answers()).toEqual(before)
    fs.rmSync(persistedMemoFile())
    savePersistedMemos()
    expect(fs.existsSync(persistedMemoFile())).toBe(false)
  })

  it('works without a place to write', () => {
    const blocked = path.join(root, 'blocked')
    fs.writeFileSync(blocked, '')
    setStateDir(path.join(blocked, 'state'))
    const memo = persistedMemo('test-blocked', 4, textFormat)
    memo.set('k', 'v')
    expect(() => savePersistedMemos()).not.toThrow()
    expect(memo.get('k')).toBe('v')
  })
})
