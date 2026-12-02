/* eslint-disable prefer-const, style/max-statements-per-line, no-super-linear-backtracking, regexp/no-unused-capturing-group */
import { bodyCloseIndex, insertBeforeHeadClose } from './document-tags'
import type { AnalyticsConfig, CustomDirective, StxOptions } from './types'

/**
 * Analytics Module
 *
 * Provides automatic analytics script injection for various providers:
 * - Fathom Analytics (privacy-focused)
 * - Google Analytics (GA4)
 * - Plausible Analytics (privacy-focused, open source)
 * - Self-hosted analytics (using dynamodb-tooling)
 * - AnalyticsHQ (`driver: 'analyticshq'`, `appId`)
 * - Custom analytics scripts
 *
 * ## Configuration
 *
 * Analytics can be configured in `stx.config.ts`:
 * ```typescript
 * export default {
 *   analytics: {
 *     enabled: true,
 *     driver: 'fathom',
 *     fathom: {
 *       siteId: 'ABCDEFGH',
 *       honorDnt: true,
 *     }
 *   }
 * }
 * ```
 */

/** Whether the config asks for a tag at all: `enabled`, or an AnalyticsHQ driver not switched off. */
export function analyticsRequested(analytics: Partial<AnalyticsConfig> | undefined): boolean {
  if (!analytics)
    return false
  return analytics.driver === 'analyticshq' ? analytics.enabled !== false : analytics.enabled === true
}

/**
 * Generate analytics tracking script based on configuration
 */
export function generateAnalyticsScript(options: StxOptions): string {
  const analytics = options.analytics
  // AnalyticsHQ is two fields, `driver` and `appId`: it is on unless switched off.
  if (!analytics || !analyticsRequested(analytics)) {
    return ''
  }

  switch (analytics.driver) {
    case 'fathom':
      return generateFathomScript(analytics)
    case 'google-analytics':
      return generateGoogleAnalyticsScript(analytics)
    case 'plausible':
      return generatePlausibleScript(analytics)
    case 'self-hosted':
      return generateSelfHostedScript(analytics)
    case 'analyticshq':
      return generateAnalyticsHqScript(analytics)
    case 'custom':
      return generateCustomScript(analytics)
    default:
      return ''
  }
}

/**
 * Generate Fathom Analytics script
 * https://usefathom.com/
 */
function generateFathomScript(config: Partial<AnalyticsConfig>): string {
  const fathom = config.fathom
  if (!fathom?.siteId) {
    return ''
  }

  const scriptUrl = fathom.scriptUrl || 'https://cdn.usefathom.com/script.js'
  const defer = fathom.defer !== false ? ' defer' : ''

  const dataAttrs: string[] = [`data-site="${escapeAttr(fathom.siteId)}"`]

  if (fathom.honorDnt) {
    dataAttrs.push('data-honor-dnt="true"')
  }

  if (fathom.spa) {
    dataAttrs.push('data-spa="auto"')
  }

  if (fathom.canonical) {
    dataAttrs.push(`data-canonical="${escapeAttr(fathom.canonical)}"`)
  }

  if (fathom.auto === false) {
    dataAttrs.push('data-auto="false"')
  }

  return `
<!-- Fathom Analytics -->
<script src="${escapeAttr(scriptUrl)}" ${dataAttrs.join(' ')}${defer}></script>
`
}

/**
 * Generate Google Analytics 4 script
 */
function generateGoogleAnalyticsScript(config: Partial<AnalyticsConfig>): string {
  const ga = config.googleAnalytics
  if (!ga?.measurementId) {
    return ''
  }

  const measurementId = escapeAttr(ga.measurementId)
  const debugMode = ga.debug ? `gtag('config', '${measurementId}', { 'debug_mode': true });` : ''

  return `
<!-- Google Analytics -->
<script async src="https://www.googletagmanager.com/gtag/js?id=${measurementId}"></script>
<script>
  window.dataLayer = window.dataLayer || [];
  function gtag(){dataLayer.push(arguments);}
  gtag('js', new Date());
  gtag('config', '${measurementId}');
  ${debugMode}
</script>
`
}

/**
 * Generate Plausible Analytics script
 * https://plausible.io/
 */
function generatePlausibleScript(config: Partial<AnalyticsConfig>): string {
  const plausible = config.plausible
  if (!plausible?.domain) {
    return ''
  }

  const scriptUrl = plausible.scriptUrl || 'https://plausible.io/js/script.js'
  const _dataAttrs: string[] = [`data-domain="${escapeAttr(plausible.domain)}"`]

  // Build script URL with extensions
  let finalScriptUrl = scriptUrl
  const extensions: string[] = []

  if (plausible.trackLocalhost) {
    extensions.push('local')
  }

  if (plausible.hashMode) {
    extensions.push('hash')
  }

  if (extensions.length > 0 && scriptUrl === 'https://plausible.io/js/script.js') {
    finalScriptUrl = `https://plausible.io/js/script.${extensions.join('.')}.js`
  }

  return `
<!-- Plausible Analytics -->
<script defer data-domain="${escapeAttr(plausible.domain)}" src="${escapeAttr(finalScriptUrl)}"></script>
`
}

/**
 * Generate self-hosted analytics script (using dynamodb-tooling analytics)
 * This creates a minimal, privacy-focused tracking script similar to Fathom
 */
function generateSelfHostedScript(config: Partial<AnalyticsConfig>): string {
  const selfHosted = config.selfHosted
  if (!selfHosted?.siteId || !selfHosted?.apiEndpoint) {
    return ''
  }

  const siteId = escapeAttr(selfHosted.siteId)
  const apiEndpoint = escapeAttr(selfHosted.apiEndpoint)
  const honorDnt = selfHosted.honorDnt ? `if(n.doNotTrack==="1")return;` : ''
  const hashTracking = selfHosted.trackHashChanges ? `w.addEventListener('hashchange',pv);` : ''
  const outboundTracking = selfHosted.trackOutboundLinks
    ? `
  d.addEventListener('click',function(e){
    var a=e.target.closest('a');
    if(a&&a.hostname!==location.hostname){
      t('outbound',{url:a.href});
    }
  });`
    : ''

  return `
<!-- Self-Hosted Analytics -->
<script data-site="${siteId}" data-api="${apiEndpoint}" defer>
(function(){
  'use strict';
  var d=document,w=window,n=navigator,s=d.currentScript;
  var site=s.dataset.site,api=s.dataset.api;
  ${honorDnt}
  var q=[],sid=Math.random().toString(36).slice(2);
  function t(e,p){
    var x=new XMLHttpRequest();
    x.open('POST',api+'/collect',true);
    x.setRequestHeader('Content-Type','application/json');
    x.send(JSON.stringify({
      s:site,sid:sid,e:e,p:p||{},
      u:location.href,r:d.referrer,t:d.title,
      sw:screen.width,sh:screen.height
    }));
  }
  function pv(){t('pageview');}
  ${hashTracking}
  ${outboundTracking}
  if(d.readyState==='complete')pv();
  else w.addEventListener('load',pv);
  w.stxAnalytics={track:function(n,v){t('event',{name:n,value:v});}};
})();
</script>
`
}

/** Where AnalyticsHQ serves its shared tracker and collects events. */
export const ANALYTICSHQ_ENDPOINT = 'https://analyticshq.org'

let warnedMissingAppId = false

/** Forget that the missing-`appId` warning was given (tests). */
export function resetAnalyticsWarnings(): void {
  warnedMissingAppId = false
}

/**
 * Generate the AnalyticsHQ tag (stacksjs/stx#2326).
 *
 * The same `<script>` the `custom` driver renders for the config
 * `tsAnalyticsStxConfig({ appId, apiEndpoint })` returns, so switching from
 * the helper to the named driver changes nothing on the page:
 *
 *     <script data-site="APP_ID" src="https://analyticshq.org/script.js" defer></script>
 *
 * `honorDnt` is the one addition: the shared tracker cannot be told per site,
 * so the tag is then added by a few lines that first check Do Not Track and
 * Global Privacy Control, and is never requested when either is on.
 */
export function generateAnalyticsHqScript(config: Partial<AnalyticsConfig>): string {
  const nested = config.analyticshq || {}
  const appId = String(config.appId ?? nested.appId ?? '').trim()
  if (!appId) {
    if (!warnedMissingAppId && process.env.NODE_ENV !== 'production') {
      warnedMissingAppId = true
      console.warn('[stx] analytics: driver \'analyticshq\' needs an `appId`; no tracking tag was rendered.')
    }
    return ''
  }
  const origin = String(config.apiEndpoint ?? nested.apiEndpoint ?? ANALYTICSHQ_ENDPOINT).trim().replace(/\/+$/, '') || ANALYTICSHQ_ENDPOINT
  const rawPath = nested.scriptPath ?? '/script.js'
  const scriptPath = rawPath.startsWith('/') ? rawPath : `/${rawPath}`
  const stealth = (config.stealth ?? nested.stealth) === true
  const src = `${origin}${scriptPath}${stealth ? '?stealth=true' : ''}`

  if ((config.honorDnt ?? nested.honorDnt) === true) {
    return `
<!-- AnalyticsHQ -->
<script>
(function(n,d){
  if(n.doNotTrack==='1'||n.globalPrivacyControl===true)return;
  var s=d.createElement('script');s.defer=true;s.src=${JSON.stringify(src).replace(/</g, '\\u003c')};s.setAttribute('data-site',${JSON.stringify(appId).replace(/</g, '\\u003c')});
  d.head.appendChild(s);
})(navigator,document);
</script>
`
  }

  return `
<!-- AnalyticsHQ -->
<script data-site="${escapeAttr(appId)}" src="${escapeAttr(src)}" defer></script>
`
}

/**
 * Generate custom analytics script
 */
function generateCustomScript(config: Partial<AnalyticsConfig>): string {
  const custom = config.custom
  if (!custom) {
    return ''
  }

  // Inline script takes precedence
  if (custom.inlineScript) {
    return `
<!-- Custom Analytics -->
<script>
${custom.inlineScript}
</script>
`
  }

  if (!custom.scriptUrl) {
    return ''
  }

  const attrs: string[] = []
  if (custom.scriptId) {
    attrs.push(`id="${escapeAttr(custom.scriptId)}"`)
  }

  if (custom.attributes) {
    for (const [key, value] of Object.entries(custom.attributes)) {
      attrs.push(`${escapeAttr(key)}="${escapeAttr(value)}"`)
    }
  }

  const attrsStr = attrs.length > 0 ? ` ${attrs.join(' ')}` : ''

  return `
<!-- Custom Analytics -->
<script${attrsStr} src="${escapeAttr(custom.scriptUrl)}" defer></script>
`
}

/**
 * Inject analytics script into HTML
 * Scripts are injected just before </head> for optimal loading
 */
export function injectAnalytics(html: string, options: StxOptions): string {
  const analyticsScript = generateAnalyticsScript(options)

  if (!analyticsScript) {
    return html
  }

  // Check if document has a head tag
  if (!html.includes('</head>')) {
    // Try to inject before the LAST </body> as fallback
    const anBodyIdx = bodyCloseIndex(html)
    if (anBodyIdx !== -1) {
      return html.slice(0, anBodyIdx) + analyticsScript + html.slice(anBodyIdx)
    }
    // Append to end as last resort
    return html + analyticsScript
  }

  // Inject just before closing </head> tag
  return insertBeforeHeadClose(html, analyticsScript, '')
}

/**
 * Escape attribute value for safe HTML insertion
 */
function escapeAttr(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

/**
 * Custom @analytics directive for explicit placement
 */
export const analyticsDirective: CustomDirective = {
  name: 'analytics',
  hasEndTag: false,
  handler: async (
    _content: string,
    _params: string[],
    context: Record<string, any>,
    _filePath: string,
  ): Promise<string> => {
    const options = context.__stx_config as StxOptions || {}
    return generateAnalyticsScript(options)
  },
}
