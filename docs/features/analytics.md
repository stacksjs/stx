# Analytics

stx puts an analytics tag before `</head>` on every page, from the `analytics` block of `stx.config.ts` (or `config/ui.ts` in Stacks). `@analytics` places it somewhere else.

## AnalyticsHQ

```ts
export default {
  analytics: {
    driver: 'analyticshq',
    appId: process.env.ANALYTICSHQ_APP_ID,
  },
}
```

That renders the shared tracker, the same tag `tsAnalyticsStxConfig({ appId })` from `@ts-analytics/tracking/stx` produces through the `custom` driver, so moving from the helper to the named driver changes nothing on the page:

```html
<script data-site="K7MN4PQR" src="https://analyticshq.org/script.js" defer></script>
```

| Field | Default | |
|---|---|---|
| `appId` | - | Your App ID. Without one nothing is rendered, and development logs one warning |
| `apiEndpoint` | `https://analyticshq.org` | The origin that serves `/script.js` and collects events |
| `honorDnt` | `false` | Never request the tracker when Do Not Track or Global Privacy Control is on |
| `stealth` | `false` | Load the tracker in stealth mode |
| `enabled` | `true` | Set `false` to switch it off with an App ID present |

The same fields can be nested as `analyticshq: { appId, apiEndpoint, honorDnt, stealth, scriptPath }`, like the other drivers.

## Other drivers

Every other driver needs `enabled: true` and its own block:

| `driver` | Block | Required |
|---|---|---|
| `fathom` | `fathom` | `siteId` |
| `google-analytics` | `googleAnalytics` | `measurementId` |
| `plausible` | `plausible` | `domain` |
| `self-hosted` | `selfHosted` | `siteId`, `apiEndpoint` |
| `custom` | `custom` | `scriptUrl` or `inlineScript` |
