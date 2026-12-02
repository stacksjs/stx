/**
 * The `analyticshq` analytics driver (stacksjs/stx#2326): two fields instead
 * of the `tsAnalyticsStxConfig` helper, rendering the same tag.
 */
import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test'
import { analyticsRequested, generateAnalyticsScript, injectAnalytics, resetAnalyticsWarnings } from '../src/analytics'
import { layout, page, renderApp } from './router/spa-harness'

/** What `tsAnalyticsStxConfig({ appId, apiEndpoint })` from @ts-analytics/tracking/stx returns. */
function helperConfig(appId: string, apiEndpoint = 'https://analyticshq.org') {
  return { enabled: Boolean(appId), driver: 'custom' as const, custom: { scriptUrl: `${apiEndpoint.replace(/\/+$/, '')}/script.js`, attributes: { 'data-site': appId } } }
}

const tagOf = (html: string): string => (html.match(/<script[^>]*><\/script>/) || [''])[0]

let warn: ReturnType<typeof spyOn>
beforeEach(() => {
  resetAnalyticsWarnings()
  warn = spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => {
  warn.mockRestore()
})

describe('analyticshq driver', () => {
  it('renders the tracking tag in the head from driver and appId alone', () => {
    const html = injectAnalytics('<html><head><title>x</title></head><body></body></html>', { analytics: { driver: 'analyticshq', appId: 'K7MN4PQR' } } as never)
    expect(html).toContain('<script data-site="K7MN4PQR" src="https://analyticshq.org/script.js" defer></script>\n</head>')
  })

  it('renders the same tag as the helper-based custom configuration', () => {
    for (const [appId, apiEndpoint] of [['K7MN4PQR', undefined], ['abc', 'https://stats.example.com/']] as const) {
      const named = generateAnalyticsScript({ analytics: { driver: 'analyticshq', appId, ...(apiEndpoint ? { apiEndpoint } : {}) } } as never)
      const helper = generateAnalyticsScript({ analytics: helperConfig(appId, apiEndpoint) } as never)
      expect(tagOf(named)).not.toBe('')
      expect(tagOf(named)).toBe(tagOf(helper))
    }
  })

  it('takes the nested form too, and stealth', () => {
    const html = generateAnalyticsScript({ analytics: { driver: 'analyticshq', analyticshq: { appId: 'X1', stealth: true } } } as never)
    expect(tagOf(html)).toBe('<script data-site="X1" src="https://analyticshq.org/script.js?stealth=true" defer></script>')
  })

  it('escapes the appId', () => {
    const html = generateAnalyticsScript({ analytics: { driver: 'analyticshq', appId: '"><img src=x>' } } as never)
    expect(html).not.toContain('<img')
  })

  it('with honorDnt, never requests the tracker when DNT or GPC is on', () => {
    const html = generateAnalyticsScript({ analytics: { driver: 'analyticshq', appId: 'K7', honorDnt: true } } as never)
    expect(html).toContain('n.doNotTrack===\'1\'||n.globalPrivacyControl===true')
    const script = html.match(/<script>([\s\S]*)<\/script>/)![1]!
    const appended: Array<Record<string, unknown>> = []
    const document = { createElement: () => { const el: Record<string, unknown> = { setAttribute(k: string, v: string) { el[k] = v } }; return el }, head: { appendChild: (el: Record<string, unknown>) => appended.push(el) } }
    // eslint-disable-next-line no-new-func
    new Function('navigator', 'document', script)({ doNotTrack: '1' }, document)
    expect(appended).toHaveLength(0)
    // eslint-disable-next-line no-new-func
    new Function('navigator', 'document', script)({}, document)
    expect(appended).toHaveLength(1)
    expect(appended[0]).toMatchObject({ src: 'https://analyticshq.org/script.js', defer: true, 'data-site': 'K7' })
  })

  it('renders nothing without an appId, and warns once', () => {
    const options = { analytics: { driver: 'analyticshq' } } as never
    expect(generateAnalyticsScript(options)).toBe('')
    expect(generateAnalyticsScript({ analytics: { driver: 'analyticshq', appId: '  ' } } as never)).toBe('')
    expect(warn).toHaveBeenCalledTimes(1)
    expect(String(warn.mock.calls[0]![0])).toContain('needs an `appId`')
    expect(injectAnalytics('<html><head></head></html>', options)).toBe('<html><head></head></html>')
  })

  it('is on unless switched off', () => {
    expect(analyticsRequested({ driver: 'analyticshq', appId: 'x' })).toBe(true)
    expect(analyticsRequested({ driver: 'analyticshq', appId: 'x', enabled: false })).toBe(false)
    expect(generateAnalyticsScript({ analytics: { driver: 'analyticshq', appId: 'x', enabled: false } } as never)).toBe('')
    // The other drivers still need `enabled`.
    expect(analyticsRequested({ driver: 'fathom', fathom: { siteId: 'x' } })).toBe(false)
  })

  it('reaches the head of a rendered page with no `enabled` set', async () => {
    const app = await renderApp({
      'layouts/app.stx': layout(''),
      'pages/index.stx': page('app', '<p>Hi</p>'),
    }, { '/': 'pages/index.stx' }, { analytics: { driver: 'analyticshq', appId: 'K7MN4PQR' } })
    try {
      const html = app.documents.get('/')!
      const head = html.slice(0, html.indexOf('</head>'))
      expect(head).toContain('<script data-site="K7MN4PQR" src="https://analyticshq.org/script.js" defer></script>')
    }
    finally {
      await app.dispose()
    }
  }, 20_000)
})
