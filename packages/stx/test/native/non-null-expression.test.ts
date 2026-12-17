import { describe, expect, it } from 'bun:test'
import { stripNativeTsNonNull } from '../../src/native/compiler/html-to-ir'

describe('stripNativeTsNonNull', () => {
  it('strips postfix TypeScript non-null assertions in native binding expressions', () => {
    expect(stripNativeTsNonNull('selectedCard()!.card_key')).toBe('selectedCard().card_key')
    expect(stripNativeTsNonNull('workspace()!.team!.name')).toBe('workspace().team.name')
    expect(stripNativeTsNonNull('handleStartSprint(activeSprint()!)')).toBe('handleStartSprint(activeSprint())')
    expect(stripNativeTsNonNull('items[0]!.title')).toBe('items[0].title')
    expect(stripNativeTsNonNull("selectedCard()!.github_issue_number ? 'Sync' : 'Post'")).toBe("selectedCard().github_issue_number ? 'Sync' : 'Post'")
  })

  it('preserves unary negation, inequality operators, and string literals', () => {
    expect(stripNativeTsNonNull('!profile()')).toBe('!profile()')
    expect(stripNativeTsNonNull('a !== b && c != d')).toBe('a !== b && c != d')
    expect(stripNativeTsNonNull("isOver ? 'WIP!' : 'OK'")).toBe("isOver ? 'WIP!' : 'OK'")
    expect(stripNativeTsNonNull('"hello!.world" + !flag')).toBe('"hello!.world" + !flag')
  })
})
