# Workspace

The window of a desktop app, in four parts that also work on their own:

| | |
|---|---|
| [`<WorkspaceShell>`](./shell/README.md) | A tinted window, a sidebar to drag wider, and a rounded card that floats beside it. |
| [`<SidebarTree>`](./sidebar-tree/README.md) | Groups of rows for the sidebar: live, filtered, and thousands of them if need be. |
| [`<DocumentTabs>`](./document-tabs/README.md) | Tabs that close, move and scroll, with previews and unsaved marks. |
| [`<QuickPalette>`](./quick-palette/README.md) | Type a few letters, pick a result, also when results are looked up somewhere slow. |

```html
<script client>
import { componentApi } from '@stacksjs/components/component-api'

const tabs = state([])
const active = state('')

function open({ item }) {
  if (!tabs().some(tab => tab.id === item.id)) tabs.set([...tabs(), { id: item.id, title: item.label }])
  active.set(item.id)
}
onMount(() => componentApi('tables').setGroups([{ id: 'tables', label: 'Tables', items: [{ id: 'orders', label: 'orders', count: 128377 }] }]))
</script>

<WorkspaceShell>
  <button slot="sidebar-strip" @click="componentApi('find').open()">Search</button>
  <SidebarTree slot="sidebar" id="tables" :selected="active()" @open="open($event)" />
  <DocumentTabs :tabs="tabs()" :active="active()" @select="active.set($event.id)" />
  <div class="flex-1 min-h-0">The document</div>
</WorkspaceShell>
<QuickPalette id="find" />
```

The host keeps the state: which tabs there are, which one is active, which row
is selected. The parts draw it and say what a person asked for.

`<AppShell>` (`ui/app-frame`) is the frame for native views and `<Sidebar>`
(`ui/sidebar`) a fixed list of links. These are for a window drawn in HTML
whose lists change while it is open.

## How it works

Each part is a model with no DOM (`core.ts`), a view that draws it
(`view.ts`), and a template with the styles, the props and the events.
`@stacksjs/components/workspace` exports the models and the views without the
templates. Importing it touches no DOM, so a worker or a server can use the
ranking of the palette:

```ts
import { rankItems } from '@stacksjs/components/workspace'

rankItems('ordit', tables, { text: table => table.name, limit: 50 })
```

Everything a host hands over is written as text. A label with a tag or a pair
of braces in it is shown as it is.
