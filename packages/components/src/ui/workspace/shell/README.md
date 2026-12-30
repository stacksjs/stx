# WorkspaceShell

The window of a desktop app: a tinted window, a sidebar that sits on it, and a
rounded card that floats beside the sidebar.

```html
<WorkspaceShell :sidebarOpen="open()" :sidebarWidth="width()" @sidebar-toggle="open.set($event.open)" @sidebar-resize-end="save($event.width)">
  <button slot="sidebar-strip" @click="open.set(false)">Hide sidebar</button>
  <SidebarTree slot="sidebar" id="tables" />
  <div slot="sidebar-footer">Local</div>

  <DocumentTabs :tabs="tabs()" />
  <div class="flex-1 min-h-0 overflow-auto">The document</div>
</WorkspaceShell>
```

It fills the window. The card is a column that never scrolls: what is in it
does, so a tab strip and a status line stay where they are.

## How it works

| File | What it is |
|---|---|
| `core.ts` | How wide the sidebar may be, and what a key does to it. No DOM. |
| `view.ts` | The DOM: opens and closes the sidebar, turns a drag or a key into a width. |
| `WorkspaceShell.stx` | The template, the styles, and the props and events. |

## Props

| Prop | Default | |
|---|---|---|
| `sidebarOpen` | `true` | Bind it to open and close the sidebar. |
| `sidebarWidth` | `defaultSidebarWidth` | Pixels. Bind it to set the width. |
| `defaultSidebarWidth` | `240` | What a double click on the separator goes back to. |
| `minSidebarWidth`, `maxSidebarWidth` | `200`, `400` | |
| `step` | `16` | Pixels an arrow key moves the separator. Shift moves five times as far. |
| `sidebarLabel` | `'Sidebar'` | The accessible name of the sidebar. |
| `resizeLabel` | `'Resize sidebar'` | The accessible name of the separator. |
| `id`, `className` | | |

## Slots

| Slot | |
|---|---|
| `sidebar-strip` | The 46 pixels beside the window's own buttons. The window is dragged by it (`data-craft-drag`). |
| `sidebar-top` | Under the strip: a search button, a switcher. |
| `sidebar` | The middle, which takes the room there is. |
| `sidebar-footer` | The bottom. |
| (default) | The card. |

## Events

| Event | Payload |
|---|---|
| `@sidebar-toggle` | `{ open }`, when it was opened or closed through a method. |
| `@sidebar-resize` | `{ width, source }` on every change. `source` is `pointer`, `keyboard`, `reset` or `api`. |
| `@sidebar-resize-end` | The same, once: at the end of a drag, after a key, after a reset. The one to save. |

A change that comes through a prop is not reported back.

## Methods

From `componentApi(target)` (`@stacksjs/components/component-api`):
`isSidebarOpen()`, `openSidebar()`, `closeSidebar()`, `toggleSidebar()`,
`getSidebarWidth()`, `setSidebarWidth(pixels)`.

## Pointer and keys

| | |
|---|---|
| Drag the separator | Resize the sidebar. |
| Double click, Enter | Back to the default width. |
| Left and right arrow | Move it by `step`. With Shift, five steps. |
| Home, End | As narrow and as wide as it goes. |

The separator is a `role="separator"` with its value and limits in pixels. A
closed sidebar is `inert`, and the focus it had goes to the card.

## Theming

| Property | Falls back to |
|---|---|
| `--stx-workspace-window` | the `surface` role |
| `--stx-workspace-card` | the `content` role |
| `--stx-workspace-fg` | the `fg` role |
| `--stx-workspace-accent` | the `accent` role. It tints the window. |
| `--stx-workspace-tint` | `9%`, how much of the accent there is in the tint |
| `--stx-workspace-material` | `95%`, how much of the window is painted over a window material |
| `--stx-workspace-hairline`, `--stx-workspace-shadow` | the line and the shadow around the card |
| `--stx-workspace-gap`, `--stx-workspace-radius` | `8px`, `10px` |
| `--stx-workspace-strip-top` | centred on the window's own buttons |

Set them anywhere around the shell. For what is inside it, the shell sets
`--stx-workspace-sidebar-width` and `--stx-workspace-bar-inset`: the left
padding for a bar at the top of the card, which clears the window's buttons
while the sidebar is closed.

In a Craft window, `--craft-window-controls-width`, `-height` and `-inset-y`
say where the buttons are, and `html[data-craft-web-material]` lets the
material of the window through. In a browser there are no buttons and nothing
is kept free for them.

## Limits of this version

- **The width is not stored.** Save it from `@sidebar-resize-end`.
- **One sidebar, on the left.** The arrow keys are not mirrored in a
  right-to-left page.
