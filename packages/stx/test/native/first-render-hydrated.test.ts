/**
 * The first RENDER a native screen sends is its hydrated tree
 * (stacksjs/stx#2384).
 *
 * It used to be the compiled template, sent before any binding ran and
 * corrected by the next MUTATE. A subtree behind a false `:if` went to the
 * host in full, was decoded and laid out, and was then removed again, so a
 * `:if` could not keep anything out of the first frame. A desktop Settings
 * window that gated seven of its eight panes still drew about 990 nodes.
 */
import { afterEach, describe, expect, it } from 'bun:test'
import { compileNativeScreen, mountNativeScreen, unmountAllNativeScreens } from '../../src/native/testing'

afterEach(unmountAllNativeScreens)

const source = `<script client>
const open = state(false)
const label = state('Ready')
function reveal() { open.set(true) }
</script>
<section>
  <span testID="label" :text="label()"></span>
  <button testID="reveal" @click="reveal()">Reveal</button>
  <div testID="gated" :if="open()">
    <span testID="inside-a">One</span>
    <span testID="inside-b">Two</span>
  </div>
</section>`

/** Every testID in a node tree, as the host was sent it. */
function testIDs(node: any): string[] {
  if (!node || typeof node !== 'object')
    return []
  const own = typeof node.props?.testID === 'string' ? [node.props.testID] : []
  return [...own, ...(node.children ?? []).flatMap(testIDs)]
}

describe.each(['ios', 'android', 'macos'] as const)('the first render on %s', (platform) => {
  it('leaves out what a false :if hides, and draws it once it opens', async () => {
    const { code } = await compileNativeScreen(source)
    const screen = mountNativeScreen(code, 'Screen', { platform })
    await screen.settle()

    const first = screen.messages.find(message => message.type === 'RENDER') as any
    expect(first).toBeDefined()
    const sent = testIDs(first.payload.document)
    expect(sent).toContain('label')
    expect(sent).toContain('reveal')
    expect(sent).not.toContain('gated')
    expect(sent).not.toContain('inside-a')
    expect(screen.byTestID('inside-a')).toBeUndefined()

    screen.press(screen.byTestID('reveal')!)
    await screen.settle()
    expect(screen.byTestID('inside-a')).toBeDefined()
    expect(screen.byTestID('inside-b')).toBeDefined()
    expect(screen.mutationErrors).toEqual([])
  }, 30_000)

  it('already holds bound values and handler ids, so nothing is corrected straight after', async () => {
    const { code } = await compileNativeScreen(source)
    const screen = mountNativeScreen(code, 'Screen', { platform })
    await screen.settle()

    const first = screen.messages.find(message => message.type === 'RENDER') as any
    const find = (node: any, id: string): any => node?.props?.testID === id ? node : (node?.children ?? []).map((child: any) => find(child, id)).find(Boolean)
    const label = find(first.payload.document, 'label')
    expect(label.children).toEqual(['Ready'])
    const button = find(first.payload.document, 'reveal')
    for (const handler of Object.values(button.events ?? {}))
      expect(String(handler)).not.toContain('reveal()')
    // No removal of a node the first render should never have carried.
    const removed = screen.messages
      .filter(message => message.type === 'MUTATE')
      .flatMap((message: any) => message.payload?.operations ?? [])
      .filter((op: any) => op.op === 'removeNode')
    expect(removed).toEqual([])
  }, 30_000)
})
