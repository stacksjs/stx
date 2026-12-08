/** SPA content rehydration used by the generated client runtime. */
export function signalsSpaLoadRuntime(opts: { xdata?: boolean } = {}): string {
  const xdata = opts.xdata ?? true
  return `  function _handleStxLoad() {
    _stxLoadTimer = null;
    console.log('[stx:load] START. mountQueue:', mountQueue.length, '_latestSetup:', !!window.stx._latestSetup);

    // Run the outgoing page's destroy callbacks before re-initializing. Taken
    // out of their queue first, so one that registers another lands in the
    // next generation instead of being cleared unrun.
    var departing = departingDestroys !== null ? departingDestroys : destroyCallbacks.splice(0);
    departingDestroys = null;
    departing.forEach(function(fn) {
      try { fn(); }
catch (e) { console.warn('[stx] destroy callback error:', e); }
    });

    // Re-process scoped components in new content
    var routerOpts = window.STX_ROUTER_OPTIONS || window.__stxRouterConfig || {};
    var container = document.querySelector('[data-stx-content]')
      || (routerOpts.container ? document.querySelector(routerOpts.container) : null)
      || document.querySelector('main')
      || document.querySelector('#main-content')
      || document.body;

    // Apply new page's SFC setup function. During SPA navigation, re-executed page
    // scripts set window.stx._latestSetup to the new setup function. This takes priority
    // over the stale data-stx attribute on body> (which has the PREVIOUS page's function name).
    var spaPageRefs = {};
    var priorHostRefs = activeHostSetupRefs;
    activeHostSetupRefs = spaPageRefs;
    componentScope.$refs = spaPageRefs;
    var usedLatestSetup = false;
    try {
      if (window.stx._latestSetup && typeof window.stx._latestSetup === 'function') {
        try {
          var setupResult = runPageSetup(window.stx._latestSetup);
          usedLatestSetup = true;
          if (typeof setupResult === 'object' && setupResult !== null) {
            console.log('[stx:load] _latestSetup keys:', Object.keys(setupResult).slice(0, 10));
            assignTemplateScope(componentScope, setupResult);
          }
        } catch (e) {
          console.error('[stx:load] _latestSetup error:', e);
          usedLatestSetup = true;
        }
      }
      console.log('[stx:load] usedLatestSetup:', usedLatestSetup, 'scope keys:', Object.keys(componentScope).slice(0, 10));

      // Only fall back to [data-stx] attribute lookup if _latestSetup wasn't available.
      // This handles the initial DOMContentLoaded-like case and pages that don't use _latestSetup.
      if (!usedLatestSetup) {
        document.querySelectorAll('[data-stx]').forEach(function(el) {
          var setupName = el.getAttribute('data-stx');
          if (setupName && window[setupName]) {
            var result = runPageSetup(window[setupName]);
            if (typeof result === 'object') assignTemplateScope(componentScope, result);
          }
        });
      }
    }
    finally {
      activeHostSetupRefs = priorHostRefs;
    }
    componentScope.$refs = spaPageRefs;
    var spaPageScopeSnapshot = mergeTemplateScopes(componentScope);
    // The container's caller changes even when its outer slot receiver persists.
    container.__stx_page_scope = spaPageScopeSnapshot;

    // Routed component mount scripts execute after DOMContentLoaded. Queue them
    // until the destination page setup is active so projected props and parent
    // event handlers resolve against the caller, matching initial hydration.
    mountQueue.forEach(function(fn) { fn(); });
    mountQueue = [];

    // Initialize x-data scopes after SPA fragment swap.
    // On full page load, the reactive bridge <script> calls initScope(). But after SPA
    // navigation, only the HTML fragment is swapped — the bridge script isn't re-executed.
    // The server renames x-data → data-stx-xdata so we can read the state expression here.
${xdata ? `    if (window.__stx_reactive && window.__stx_reactive.initScope) {
      container.querySelectorAll('[data-stx-xdata]').forEach(function(el) {
        var scopeId = el.getAttribute('data-stx-scope');
        // Skip if scope already registered (e.g. nav scope that persists across navigations)
        if (scopeId && window.stx._scopes && window.stx._scopes[scopeId]) return;
        var xdata = el.getAttribute('data-stx-xdata');
        if (!xdata) return;
        // Assign a scope ID if not already present
        if (!scopeId) {
          scopeId = '__stx_scope_spa_' + (++window.stx._scopeCounter);
          el.setAttribute('data-stx-scope', scopeId);
        }
        // The init expression, which used to be dropped here. A scope
        // re-initialized with its data and none of its setup renders every
        // binding at its initial value and starts nothing - a live region
        // showing its empty state forever, which is indistinguishable from one
        // where nothing has happened yet.
        var xinit = el.getAttribute('data-stx-xinit');
        console.log('[stx:load] initializing x-data scope:', scopeId, xdata.substring(0, 40));
        window.__stx_reactive.initScope(el, xdata, [], {}, xinit || null);
      });
    }` : ''}

    // Apply scope from [data-stx-scope] elements and process them.
    // Walk document.body (not just container) so layout-level scopes dropped
    // by a full-body-swap SPA nav (e.g. nav/header/footer when the layout
    // group changes) get bound. The __stx_disposers guard makes the walk
    // idempotent — persistent layout scopes across same-layout navs are
    // skipped instead of double-disposed. See stacksjs/stx#1697.
    document.body.querySelectorAll('[data-stx-scope]').forEach(function(el) {
      _hydrateScopedEl(el, function() { return resolveComponentCallerScope(el, spaPageScopeSnapshot); }, true, true);
    });

    // The page's own names win over its components' locals. The walk above
    // merges each component's locals into the scope the container is bound
    // with, so a component declaring a name the page also declares took it
    // over for the whole page: HQ's coach dashboard aliases store signals as
    // loading and roster, a card further down declares its own loading and
    // roster, and reached by the router the page's
    // :if="loading && !roster.length" read the card's and never cleared. A
    // full load binds the page before any component, so it never saw this.
    // A component's own bindings resolve its locals through its scope element,
    // and a name only a component declares stays reachable as before.
    assignTemplateScope(componentScope, spaPageScopeSnapshot);

    // Process the container content — bind {{ }}, :attr, @event directives.
    // Run synchronously (not in setTimeout) so componentScope is captured correctly.
    // The DOMContentLoaded path processes body> synchronously — the SPA path must match.
    console.log('[stx:load] container:', container.tagName, '__stx_scope:', !!container.__stx_scope, 'scope keys:', Object.keys(componentScope).slice(0, 10));
    if (!container.__stx_scope) {
      // Dispose previous effects on the container (from prior navigation)
      if (container.__stx_disposers && typeof container.__stx_disposers === 'function') {
        container.__stx_disposers();
      }
      console.log('[stx:load] processElement on container');
      var disposeEffects = trackEffects(function() { processElement(container, componentScope); });
      container.__stx_disposers = disposeEffects;
    } else {
      console.log('[stx:load] SKIPPED processElement — container has __stx_scope');
    }

    // Remove x-cloak
    revealCloak(container);

    // Fire mount callbacks from scoped components. Walk document.body so
    // layout-level scopes added by a full-body swap mount; __mounted guard
    // prevents persistent layout scopes from re-firing their onMount on
    // every same-layout SPA nav. See stacksjs/stx#1697.
    document.body.querySelectorAll('[data-stx-scope]').forEach(function(el) {
      var scopeId = el.getAttribute('data-stx-scope');
      var scopeVars = window.stx._scopes && window.stx._scopes[scopeId];
      if (scopeVars && scopeVars.__mountCallbacks && !scopeVars.__mounted && !isDetachedOrPendingScope(el)) {
        scopeVars.__mounted = true;
        runMountCallbacks(scopeVars.__mountCallbacks, scopeDestroySink(scopeVars));
      }
    });

    // Flush global mountCallbacks (from scripts re-executed after SPA content swap)
    runMountCallbacks(mountCallbacks, destroyCallbacks);
    mountCallbacks.length = 0;

    // Everything that should have hydrated has now had its chance (#1773).
    bindUnclaimedSuspense(document, componentScope);
    auditHydration(container, 'stx:load');
  }
`
}

export const SIGNALS_SPA_LOAD_RUNTIME = signalsSpaLoadRuntime()
