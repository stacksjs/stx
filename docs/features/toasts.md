# Toasts

One outlet in the layout, and any page, component or action can push to it.

```html
<!-- layouts/dashboard.stx -->
<body>
  <main><slot /></main>
  <ToastOutlet position="bottom-right" />
</body>
```

```html
<script client>
const toasts = useToast()

async function save() {
  await api.post('/keys', form())
  toasts.show({ title: 'Key created', message: 'Copy it now; it will not be shown again.', type: 'success' })
}
</script>
```

## The outlet

`<ToastOutlet>` is the built-in `<StxToast>` under the name an app shell reaches for; use either. `position` is `top-right` (default), `top-left`, `top-center`, `bottom-right`, `bottom-left` or `bottom-center`, and `max` (default 5) caps how many show at once, the oldest leaving first. Toasts stack in it rather than overlapping.

It is a polite live region, so each toast is announced; an `error` or `warning` toast is `role="alert"`, which is assertive. Toasts pause while hovered or focused, can be dismissed by their close button, and do not animate under `prefers-reduced-motion`.

The outlet is moved to `<body>` the first time it is used, so router fragment swaps never take it, or the toasts in it, away, even when it was written inside page content.

## `useToast()`

Available in every client script, with no import, and the same outlet from every scope.

| | |
|---|---|
| `show({ title, message, type, duration, id, actions })` | `type` is `info` (default), `success`, `warning` or `error`; `duration` in ms (3000 by default, `0` keeps it); a toast with the same `id` replaces the previous one. Returns the handle (the `id` when given) |
| `success(message, options)`, `error(...)`, `info(...)`, `warning(...)` | Shorthands |
| `dismiss(id?)` | Dismiss one toast by handle or `id`, or all of them |

`toast.success(...)` and the rest of the global `toast` API are the same thing.

## Flash toasts

A form post that redirects can confirm on the next page. `withToast(response, toast)` (or `flashToast(toast)` for the raw `Set-Cookie` value) queues it in a short-lived `stx-toast` cookie; the next page shows it once in its outlet and clears the cookie, including a page the router fetched.

```ts
import { withToast } from '@stacksjs/stx'

export async function handle(request: Request) {
  await createKey(await request.formData())
  return withToast(Response.redirect('/keys', 303), { type: 'success', title: 'Key created' })
}
```

Only `type`, `title`, `message`, `duration` and `id` travel in a flash, and they are drawn as text.
