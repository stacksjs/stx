# Input

Text fields: `<TextInput>`, `<EmailInput>`, `<PasswordInput>`, `<NumberInput>`, `<SearchInput>`, and `<SecretField>` for showing a secret such as an API key.

## SecretField

A read-only field for a secret. It shows a recognisable prefix and suffix, `mapshq_sk_3f9a…c21d`, and keeps the middle off the page.

```stx
<SecretField :value="key.secret" label="API key" src="/api/keys/{{ key.id }}/secret" />
```

`value` is listed in `serverOnlyProps`: the server reads it to draw the mask, and the page never carries it. Revealing and copying a masked key therefore need a way to ask for it, `src` (a URL answering the key as text or `{ value }`) or `:resolve` (a client function); neither button is drawn without one. A revealed key is masked again after `revealTimeout` seconds, or on `hide()`, and dropped from memory.

### Shown once

`once` shows the whole key, with a copy button and a warning, for the moment a key is created:

```stx
<SecretField :value="created.secret" once label="API key" />
```

A key created by a request the browser makes has no server value. Bind it, and the field shows it when it arrives:

```stx
<script client>
const newKey = state(null)
async function createKey() {
  const response = await fetch('/api/keys', { method: 'POST' })
  newKey.set((await response.json()).secret)
}
</script>

<Button @click="createKey()">Create key</Button>
<SecretField :value="newKey()" once label="API key" @hide="newKey.set(null)" />
```

The field stays hidden while the value is empty, then shows the key with copy and the warning. It drops the key from the field and from memory when the page clears the state, on `hide()` (exposed on the component), and when the field goes away, as a dialog closing does; a key that was hidden is not shown again if the same value arrives once more. The bound value is held by the page's state, and a binding writes it on the component's root, so clear the state once the key is copied or the dialog closes, as above.

### Props

| Prop | Type | Default | Description |
|------|------|---------|-------------|
| `value` | `string` | - | The secret. Server-only unless bound to client state with `once` |
| `once` | `boolean` | `false` | Show the whole value, with copy and `warning`, instead of a mask |
| `label` | `string` | `''` | Visible label, and the name in the buttons' labels |
| `src` | `string` | - | URL that answers the secret, for reveal and copy |
| `resolve` | `() => string \| { value } \| Promise<...>` | - | Client function that answers the secret, bound (`:resolve="loadKey"`) |
| `visiblePrefix` | `number` | `8` | Characters kept at the start |
| `visibleSuffix` | `number` | `4` | Characters kept at the end |
| `revealable` | `boolean` | `true` | Draw the reveal button (never with `once`) |
| `copyable` | `boolean` | `true` | Draw the copy button |
| `revealTimeout` | `number` | `30` | Seconds a revealed key stays shown; `0` keeps it until hidden |
| `warning` | `string` | `'Copy this key now. It will not be shown again.'` | Shown under a `once` key |
| `id`, `className` | `string` | - | |

### Events

| Event | When |
|------|------|
| `reveal` | The key was fetched and shown |
| `hide` | The key was masked again, or a `once` key bound to client state was hidden |
| `copy` | The key was copied |
| `error` | Fetching or copying failed |
