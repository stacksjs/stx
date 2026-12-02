# Combobox Component

A searchable select component that combines an input with a listbox.

## Installation

```bash
bun add @stacksjs/components
```

## Usage

```stx
<script server>
const people = [
  { id: 1, name: 'Wade Cooper' },
  { id: 2, name: 'Arlene Mccoy' },
  { id: 3, name: 'Devon Webb' }
]

let selected = people[0]
let query = ''

const filtered = query === ''
  ? people
  : people.filter(person =>
      person.name.toLowerCase().includes(query.toLowerCase())
    )

function handleChange(person) {
  selected = person
  query = ''
}

function handleQueryChange(value) {
  query = value
}
</script>

<Combobox :value="selected" :onChange="handleChange">
  <div class="relative mt-1">
    <ComboboxInput
      :displayValue="selected.name"
      :onChange="handleQueryChange"
      placeholder="Search people..."
    />

    <ComboboxButton />

    <ComboboxOptions>
      @if(filtered.length === 0 && query !== '')
        <div class="relative cursor-default select-none py-2 px-4 text-neutral-700 dark:text-neutral-300">
          Nothing found.
        </div>
      @else
        @foreach(person in filtered)
          <ComboboxOption :value="person" :currentValue="selected" :onChange="handleChange">
            {{ person.name }}
          </ComboboxOption>
        @endforeach
      @endif
    </ComboboxOptions>
  </div>
</Combobox>
```

## Props

### Combobox
| Prop | Type | Default | Description |
|------|------|---------|-------------|
| `value` | `any` | - | Currently selected value |
| `onChange` | `(value: any) => void` | - | Change handler |
| `className` | `string` | `''` | Additional CSS classes |
| `as` | `string` | `'div'` | HTML element to render |
| `source` | `(query, { signal }) => Promise<Option[]>` | - | Fetch suggestions as the user types (bind a client function) |
| `debounce` | `number` | `150` | Quiet time in ms after the last keystroke before `source` is asked |
| `minLength` | `number` | `1` | Fewest characters (trimmed) that ask `source` |
| `limit` | `number` | - | Keep at most this many suggestions |

Events: `change` (value), `query` (text), and with a `source`: `search` (query), `results` (query, options) and `error` (error, query).

### ComboboxInput
| Prop | Type | Default | Description |
|------|------|---------|-------------|
| `displayValue` | `any` | - | Value to display in input |
| `onChange` | `(value: string) => void` | - | Input change handler |
| `className` | `string` | `''` | Additional CSS classes |
| `placeholder` | `string` | `''` | Input placeholder |
| `disabled` | `boolean` | `false` | Disable the input |

### ComboboxButton
| Prop | Type | Default | Description |
|------|------|---------|-------------|
| `className` | `string` | `''` | Additional CSS classes |
| `as` | `string` | `'button'` | HTML element to render |

### ComboboxOptions
| Prop | Type | Default | Description |
|------|------|---------|-------------|
| `className` | `string` | `''` | Additional CSS classes |
| `as` | `string` | `'ul'` | HTML element to render |
| `static` | `boolean` | `false` | Keep visible regardless of state |

### ComboboxOption
| Prop | Type | Default | Description |
|------|------|---------|-------------|
| `value` | `any` | - | Option value |
| `disabled` | `boolean` | `false` | Disable the option |
| `className` | `string` | `''` | Additional CSS classes |
| `as` | `string` | `'li'` | HTML element to render |
| `currentValue` | `any` | - | Current selected value |
| `onChange` | `(value: any) => void` | - | Change handler |

## Remote suggestions

Give the combobox a `source` and it asks it as the user types: debounced, with the previous request aborted through `signal`, and a slow answer for an earlier query never overwriting a faster one for a later query. Options are drawn into `<ComboboxOptions>` after any static options.

```stx
<script client>
async function searchPlaces(query, { signal }) {
  const res = await fetch(`/api/places?q=${encodeURIComponent(query)}`, { signal })
  if (!res.ok) throw new Error(`Search failed (${res.status})`)
  const places = await res.json()
  // Strings, or { label, value, description, disabled }. An object without
  // `value` is selected whole, so a result keeps its coordinates.
  return places.map(p => ({ label: p.name, description: p.region, value: p }))
}

function pick(place) { console.log(place.lat, place.lng) }
function failed(error, query) { console.warn(query, error) }
</script>

<Combobox :source="searchPlaces" :debounce="200" :minLength="2" :limit="8" @change="pick" @error="failed">
  <ComboboxInput placeholder="Search for a place" />
  <ComboboxOptions>
    <p slot="loading">Looking…</p>
    <p slot="empty">No places match</p>
    <p slot="error">Search is unavailable. Keep typing to retry.</p>
  </ComboboxOptions>
</Combobox>
```

- The `loading`, `empty` and `error` slots have defaults ("Searching…", "No results", and an error line), so they are optional.
- While a request is pending the listbox has `aria-busy="true"`; when it settles a polite live region announces "3 results available.", "No results." or the failure. The status rows are `aria-hidden` so the listbox holds only options.
- Arrow keys, Home/End, Enter and Escape behave exactly as with static options. Selecting a remote option fills the input with its label.
- Suggestions are written as text, never parsed as HTML.
- The timing rules live in `useSuggestions` (`@stacksjs/stx/composables`), usable on its own for a search box that is not a combobox.

## Examples

### With Empty State

```stx
<ComboboxOptions>
  @if(filtered.length === 0)
    <div class="py-2 px-4 text-neutral-500 dark:text-neutral-400">
      No results found for "{{ query }}"
    </div>
  @else
    @foreach(item in filtered)
      <ComboboxOption :value="item">
        {{ item.name }}
      </ComboboxOption>
    @endforeach
  @endif
</ComboboxOptions>
```

### With Avatars

```stx
<ComboboxOption :value="person">
  <div class="flex items-center gap-2">
    <img src="{{ person.avatar }}" alt="" class="h-6 w-6 rounded-full" />
    <span>{{ person.name }}</span>
  </div>
</ComboboxOption>
```

## Features

- Searchable/filterable
- Keyboard navigation
- Empty state support
- Dark mode support
- Accessible (WAI-ARIA)
- Disabled state
- Active state on hover
- Check icon for selected item
- Customizable styling
