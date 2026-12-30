import { describe, expect, it } from 'bun:test'
import { compileNativeScreen, mountNativeScreen } from '../../src/native/testing'

async function runBundle(source: string) {
  const { code } = await compileNativeScreen(source, { minify: true })
  const phone = mountNativeScreen(code, 'main', { globals: { setTimeout, clearTimeout } })
  const settle = async () => {
    for (let i = 0; i < 6; i++)
      await new Promise(resolve => setTimeout(resolve, 0))
  }
  await settle()
  return { messages: phone.messages, scope: phone.context, settle, operations: phone.operations }
}

function findNode(document: any, predicate: (node: any) => boolean): any | null {
  if (!document || typeof document !== 'object') return null
  if (predicate(document)) return document
  for (const child of document.children ?? []) {
    const found = findNode(child, predicate)
    if (found) return found
  }
  return null
}

describe('native issue regressions', () => {
  it('applies :if visibility to standalone nodes and rows in the production bundle', async () => {
    const { messages, operations } = await runBundle(`<script>
const rows = state([{ id: 1, show: true }, { id: 2, show: false }])
const flag = state(false)
</script>
<View>
  <Text :if="flag()" testID="outside-if">if-false</Text>
  <Text :show="flag()" testID="outside-show">show-false</Text>
  <Text :show="!flag()" testID="outside-show-true">show-true</Text>
  <View :for="row in rows()" :key="row.id">
    <Text :if="row.show" testID="inside-if">inside-if</Text>
    <Text :show="row.show" testID="inside-show">inside-show</Text>
  </View>
</View>`)

    // The first render is the hydrated tree (stacksjs/stx#2384): a false :if
    // is not drawn at all, a false :show is drawn hidden, and nothing has to
    // be corrected after it.
    const document = messages.find(message => message.type === 'RENDER')?.payload.document
    const withTestID = (id: string) => {
      const found: any[] = []
      const visit = (node: any) => {
        if (!node || typeof node !== 'object') return
        if (node.props?.testID === id) found.push(node)
        for (const child of node.children ?? []) visit(child)
      }
      visit(document)
      return found
    }
    expect(withTestID('outside-if')).toEqual([])
    expect(withTestID('outside-show')[0]?.style.display).toBe('none')
    expect(withTestID('outside-show-true')[0]?.style.display).toBeUndefined()
    // Each row decides its own :if: the shown row draws it, the hidden row does not.
    expect(withTestID('inside-if')).toHaveLength(1)
    expect(withTestID('inside-show').map(node => node.style.display ?? 'shown')).toEqual(['shown', 'none'])
    expect(operations()).toEqual([])
  })

  it('sends dynamic MapPolyline geometry on mount and when the route changes', async () => {
    const { messages, scope, settle, operations } = await runBundle(`<script>
const route = state([47, 11, 47.1, 11.2])
globalThis.__replaceRoute = () => route.set([48, 12, 48.1, 12.2])
</script>
<Map fitToBounds="true">
  <MapPolyline id="route" :geometry="route()" strokeColor="#111111" />
</Map>`)

    const polyline = findNode(messages.find(message => message.type === 'RENDER')?.payload.document, node => node.type === 'MapPolyline')
    expect(polyline?.props.geometry).toEqual([47, 11, 47.1, 11.2])

    scope.__replaceRoute()
    await settle()
    const updates = operations().filter(operation => operation.op === 'updateNode' && operation.patch?.props?.geometry)
    expect(updates.at(-1)?.patch.props.geometry).toEqual([48, 12, 48.1, 12.2])
  })
})
