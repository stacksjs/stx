---
title: Screenshots
description: Capture pages and whole user flows with Bun's headless WebView, and use the same flows as a check that the story still works.
---

# Screenshots

stx captures screenshots with Bun's own headless `WebView`. On macOS that is the
system WebKit, so there is nothing to install. Anywhere else, or when you want
the stricter observation described below, use the Chrome backend.

There are two commands. `stx screenshot` photographs a URL. `stx screenshot:flow`
walks a user story in one browser session, which is how you reach the screens
that sit behind a sign-in, a filled form or an open drawer.

## One page

```bash
stx screenshot dist                              # every *.html in a directory
stx screenshot http://localhost:3000/pricing --full-page --out shots
```

```ts
import { captureScreenshot } from '@stacksjs/stx'

await captureScreenshot('http://localhost:3000/pricing', 'shots/pricing.png', {
  width: 1280,
  height: 800,
  fullPage: true,
  waitSelector: '[data-ready]',
})
```

## A user flow

A flow is the list of things a person does, with a `shot` wherever the screen is
worth keeping. Cookies and storage carry from step to step the way they do in a
browser, so a flow that signs in stays signed in.

```ts
// flows.ts
import { defineFlow } from '@stacksjs/stx'

export default [
  defineFlow({
    name: 'customer',
    title: 'Ordering as a customer',
    steps: [
      { goto: '/account' },
      { shot: 'sign-in', title: 'Sign in' },
      { fill: 'input[type=email]', value: 'customer@example.test' },
      { fill: 'input[type=password]', value: 'a-test-password' },
      { click: 'form button[type=submit]' },
      { waitForText: 'Alex Rivera' },
      { shot: 'account', title: 'Your account', caption: 'What a signed-in customer sees first.' },
      { goto: '/orders' },
      { waitFor: '[data-order]' },
      { shot: 'orders', fullPage: true },
    ],
  }),
]
```

```bash
stx screenshot:flow flows.ts --base-url http://localhost:3000 --out docs/public/flows
```

Each shot is written to `<out>/<flow name>/<shot>.<format>`, and
`<out>/manifest.json` lists every flow and shot with its title, caption, URL and
size, so a docs page can be generated from the run instead of maintained by hand.

### Steps

| Step | What it does |
|---|---|
| `{ goto: '/path' }` | Load a URL. Relative paths resolve against `baseUrl`. |
| `{ click: 'selector' }` | Click the element once it is visible and still. |
| `{ fill: 'selector', value: '...' }` | Replace a field's value by typing, so `input` handlers run. A `<select>` is set to the option whose value or label matches. |
| `{ press: 'Enter' }` | Press a key in the focused element. |
| `{ scrollTo: 'selector' }` | Scroll an element to the top of the viewport. |
| `{ waitFor: 'selector' }` | Wait until a matching element is visible. |
| `{ waitForGone: 'selector' }` | Wait until no matching element is visible. |
| `{ waitForText: '...' }` | Wait until the page's visible text contains the string. |
| `{ waitUntil: 'expression' }` | Wait until a JavaScript expression in the page is truthy. |
| `{ waitForIdle: true }` | Wait until the page has gone quiet: no request in flight and no change to the document for 500ms (or the number given). The wait for "this page has finished arriving" when there is no one element to name. |
| `{ wait: 300 }` | Wait a fixed time. Prefer the conditional waits. |
| `{ evaluate: 'expression' }` | Run JavaScript in the page. |
| `{ shot: 'name', title?, caption?, fullPage? }` | Capture the screen. |

Every step accepts `timeoutMs`. A click scrolls to its element first, the way
a person would.

Each flow starts as a new visitor, with no cookies and no storage, so a flow
that signs in never leaves the next one signed in. Before each shot the runner waits for fonts, for
the images in view, and for a painted frame, so a shot never catches a page
half drawn.

### A flow is a check

A step that cannot be performed fails the flow. If the button is not there, or
the text never appears, you get an error naming the step and the URL, and no
screenshot of whatever happened to be on screen instead:

```text
customer: step 6 (waitForText "Alex Rivera") failed at http://localhost:3000/account:
the page never showed "Alex Rivera" within 15000ms
  the page reported: [http] POST http://localhost:3000/api/login answered 401
```

While a flow runs, stx also collects what the page itself reported: uncaught
errors, rejected promises, `console.error` calls, and requests answered with a
4xx or 5xx. They come back on the shot they happened before, and `--strict`
(`failOnProblems`) turns any of them into a failure.

```ts
import { captureFlows } from '@stacksjs/stx'
import flows from './flows'

const results = await captureFlows(flows, 'docs/public/flows', {
  baseUrl: 'http://localhost:3000',
  backend: 'chrome',
  colorScheme: 'light',
  scale: 2,
  format: 'webp',
  quality: 82,
  failOnProblems: true,
  // A problem you have decided to live with:
  ignoreProblem: problem => !problem.message.includes('/favicon.ico'),
})
```

### WebKit or Chrome

| | WebKit (macOS default) | Chrome (`backend: 'chrome'`) |
|---|---|---|
| Install | Nothing | A Chromium-family browser |
| Problems observed | From the moment the document has loaded | From the first byte, over the DevTools protocol |
| `colorScheme` | Follows the system; asking for one is an error | Emulated |
| `scale` | The display's own ratio; asking for one is an error | Emulated |
| `fullPage` | The viewport grows to the page, so anything sized in viewport units grows with it | Captured past the viewport, laid out as it is |
| `waitForIdle` | Counts `fetch` calls made after load | Counts every request; streams and event sources are not waited on |

WebKit has no channel for watching a page before its scripts run, so a request
that fails while the page is loading is not seen there. When the flow is a check
and not only a camera, run it on Chrome. stx looks for Chrome where Bun does,
then for Chrome for Testing, Chromium, Brave and Edge; set `BUN_CHROME_PATH` to
point at any other build. A flow always starts its own browser and never
attaches to one you are using.

### Options

| Option | Default | |
|---|---|---|
| `baseUrl` | | Origin for relative `goto` paths. A flow can set its own. |
| `viewport` | `1280x800` | A flow can set its own, which is how one file covers desktop and phone. |
| `timeoutMs` | `15000` | How long any one step may take. |
| `settleMs` | `150` | Quiet time before each shot, after the page has settled. |
| `format`, `quality` | `png` | `png`, `jpeg` or `webp`. |
| `backend` | `webkit` on macOS | See above. |
| `colorScheme`, `scale` | | Chrome only. |
| `failOnProblems` | `false` | Fail when the page reports a problem. |
| `ignoreProblem` | | Return `false` to drop a problem. |
| `onShot`, `onFlow` | | Progress callbacks. |
