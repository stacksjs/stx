import { expect, it } from 'bun:test'
import { compileNativeScreen, mountNativeScreen } from '../../src/native/testing'

it('delivers a TextInput\'s suggestions, their status props and events to the host (craft-native/craft#623)', async () => {
  const compiled = await compileNativeScreen(`<script client>
const query = state('')
const results = state([{ id: 'a1', title: '1 Main Street', subtitle: 'Springfield' }, { id: 7, title: '1 Main Avenue' }])
const searching = state(true)
const picked = state('')
const closed = state(0)
window.probe = { results, searching, picked, closed }
function pick(event) { picked.set(event.id) }
</script>
<View><TextInput x-model="query" :suggestions="results()" :suggestionsLoading="searching()" suggestionsEmptyText="No matches" :suggestionsMaxHeight="240"
  @suggestion-select="pick($event)" @suggestion-highlight="pick($event)" @suggestions-dismiss="closed.set(closed() + 1)" testID="address" /></View>`, { name: 'Suggestions', minify: false })
  const phone = mountNativeScreen(compiled.code, 'Suggestions')
  try {
    await phone.settle()
    const field = phone.byTestID('address')!
    expect(field.props.suggestions).toEqual([{ id: 'a1', title: '1 Main Street', subtitle: 'Springfield' }, { id: 7, title: '1 Main Avenue' }])
    expect(field.props.suggestionsLoading).toBe(true)
    expect(field.props.suggestionsEmptyText).toBe('No matches')
    expect(field.props.suggestionsMaxHeight).toBe(240)
    expect(field.events.onSuggestionSelect).toBeDefined()
    expect(field.events.onSuggestionHighlight).toBeDefined()
    expect(field.events.onSuggestionsDismiss).toBeDefined()
    // New rows reach the host as an update of the same prop.
    phone.context.probe.results.set([{ id: 'b2', title: '2 Oak Lane' }])
    phone.context.probe.searching.set(false)
    await phone.settle()
    expect(phone.byTestID('address')!.props.suggestions).toEqual([{ id: 'b2', title: '2 Oak Lane' }])
    expect(phone.byTestID('address')!.props.suggestionsLoading).toBe(false)
  }
  finally { phone.unmount() }
})

it('knows the Map source props of craft-native/craft#621 and the suggestion event names', async () => {
  const { nativePropName } = await import('../../src/native/prop-names')
  const { NATIVE_EVENT_NAMES } = await import('../../src/native/event-names')
  expect(nativePropName('styleurl')).toBe('styleUrl')
  expect(nativePropName('vector-tiles')).toBe('vectorTiles')
  expect(nativePropName('requestheaders')).toBe('requestHeaders')
  expect(nativePropName('suggestions-empty-text')).toBe('suggestionsEmptyText')
  expect(NATIVE_EVENT_NAMES.suggestionselect).toBe('onSuggestionSelect')
  expect(NATIVE_EVENT_NAMES['suggestions-dismiss']).toBe('onSuggestionsDismiss')
})
