/** DOM-ready initialization used by the generated client runtime. */
export function signalsDomReadyRuntime(opts: { xdata?: boolean } = {}): string {
  const xdata = opts.xdata ?? true
  return `  // ==========================================================================
  // Auto-initialization
  // ==========================================================================

  // A dev runtime may be evaluated again by HMR, an embed, or a test harness.
  // Replace the previous listener so only the latest runtime closure can own
  // componentScope and reactive subscriptions.
  if (window.__stxDomReadyHandler) {
    document.removeEventListener('DOMContentLoaded', window.__stxDomReadyHandler);
  }
  const stxDomReadyHandler = () => {
    const modulesReady = window.__stxPageModulesReady;
    if (modulesReady) {
      window.__stxPageModulesReady = null;
      modulesReady.then(stxDomReadyHandler, function(error) { console.error('[stx] hydration blocked by a failed module', error); });
      return;
    }
    console.log('[stx] DOMContentLoaded fired — processing scopes');
    // Track which scoped elements have been processed
    const processedScopes = new Set();

    // Layout expansion can remove the data-stx marker from a page's first
    // element while leaving markers owned by the layout itself. The generated
    // page setup is still queued explicitly, so adopt it when its own marker
    // did not survive.
    const stxRoots = document.querySelectorAll('[data-stx]');
    const latestSetup = window.stx._latestSetup;
    const latestSetupName = typeof latestSetup === 'function' ? latestSetup.name : '';
    const hasLatestSetupMarker = latestSetupName && Array.from(stxRoots)
      .some(el => el.getAttribute('data-stx') === latestSetupName);
    if (latestSetup && !hasLatestSetupMarker) _applySetupFn(latestSetup, '[stx] initial setup error:');

    // Register page setup before mounting child components. Projected slot
    // content belongs to the caller, so child mounts need the caller's signals
    // available when they walk their own rendered roots.
    document.querySelectorAll('[data-stx]').forEach(el => {
      const setupName = el.getAttribute('data-stx');
      console.log('[DOMContentLoaded] data-stx:', setupName, 'el:', el.tagName, 'fn exists:', !!(setupName && window[setupName]));
      if (setupName && window[setupName]) {
        const result = _applySetupFn(window[setupName], '[stx] page setup "' + setupName + '" threw; this root will not hydrate:');
        console.log('[DOMContentLoaded] setup returned:', result ? Object.keys(result).slice(0, 10) : 'null');
      }
    });
    var pageScopeSnapshot = mergeTemplateScopes(componentScope);
    // A new document setup owns the page even when the host reuses its body.
    document.body.__stx_page_scope = pageScopeSnapshot;

    /*
     * Any x-data scope the reactive bridge did not reach, initialized here.
     *
     * The bridge script addresses each scope by a selector it generated, and
     * that numbering restarts per render - so a page carrying three component
     * islands emits three scripts all looking for the same scope id, and two of
     * the three scopes are never initialized at all. The symptom is the
     * quietest one available: the markup is there, every binding shows its
     * initial value, and whatever x-init was meant to start never starts.
     *
     * Registered scopes are skipped, so the bridge stays authoritative where it
     * did run and this only picks up what it missed. The init expression is
     * read from data-stx-xinit, which the server preserves for exactly this.
     *
     * No backticks in this comment, deliberately: it lives inside the runtime
     * source that is embedded as a template literal, and one would end the
     * literal and take the whole file's syntax with it.
     */
${xdata ? `    if (window.__stx_reactive && window.__stx_reactive.initScope) {
      document.querySelectorAll('[data-stx-xdata]').forEach(function(el) {
        var scopeId = el.getAttribute('data-stx-scope');
        if (scopeId && window.stx._scopes && window.stx._scopes[scopeId]) return;
        if (el.__stx_scope_initialized) return;

        var xdata = el.getAttribute('data-stx-xdata');
        if (!xdata) return;

        if (!scopeId) {
          scopeId = '__stx_scope_island_' + (++window.stx._scopeCounter);
          el.setAttribute('data-stx-scope', scopeId);
        }

        el.__stx_scope_initialized = true;

        try {
          window.__stx_reactive.initScope(el, xdata, [], {}, el.getAttribute('data-stx-xinit') || null);
        }
        catch (e) {
          console.error('[stx] island scope init error:', e);
        }
      });
    }` : ''}

    // Process mount queue (from stx.mount() calls during loading) only after
    // caller setup is available for Vue-style projected slot ownership.
    mountQueue.forEach(function(fn) { fn(); });
    mountQueue = [];

    // A queued layout mount owns a separate $refs map and merges it into the
    // compatibility scope. Page useRef accessors already captured the page's
    // map during setup; bind its DOM back into that same map before onMount.
    // Keep the layout's other exposed names available for legacy bindings.
    // Layout compatibility names remain available, but an explicit page
    // declaration always owns its own bindings (including shared names such
    // as items and loading). A queued bell mount must not replace a page list.
    componentScope = mergeTemplateScopes(componentScope, pageScopeSnapshot);
    __stxScopeGen++;

    // Bind page roots after child components have registered their local scope.
    stxRoots.forEach(el => {
      console.log('[DOMContentLoaded] processElement on:', el.tagName, 'scope keys:', Object.keys(componentScope).slice(0, 10));
      var disposeEffects = trackEffects(function() {
        // The server's list when the page shipped one, the walk otherwise.
        if (!processFromManifest(el, componentScope, window.__stx_bindings)) processElement(el);
      });
      el.__stx_disposers = disposeEffects;

      // Remove x-cloak after bindings are applied (prevents FOUC)
      revealCloak(el);

      // Refs inside a component scope (content projected into a layout shell,
      // for one) are attached when that scope hydrates, further down. A page
      // that has such scopes mounts after them, in the global flush below, so
      // an onMount reading a ref finds the element rather than null
      // (stacksjs/stx#2142). A page without any mounts here, as it always did.
      if (!el.querySelector('[data-stx-scope]')) runMountCallbacks(mountCallbacks, destroyCallbacks);
    });

    if (stxRoots.length && Object.keys(componentScope).length) {
      var rootParent = stxRoots[0].parentNode;
      if (rootParent && rootParent.children) {
        Array.prototype.slice.call(rootParent.children).forEach(function(sib) {
          if (sib.nodeType !== 1) return;
          if (sib.hasAttribute('data-stx') || sib.hasAttribute('data-stx-scope')) return;
          if (sib.tagName === 'SCRIPT' || sib.tagName === 'STYLE') return;
          if (sib.__stx_disposers) return; // already processed
          var disposeSib = trackEffects(function() { processElement(sib); });
          sib.__stx_disposers = disposeSib;
          revealCloak(sib);
        });
      }
    }

    // Process scoped components FIRST (their scripts have already registered scope variables)
    var allScopes = document.querySelectorAll('[data-stx-scope]');
    console.log('[stx] found', allScopes.length, 'data-stx-scope elements');
    allScopes.forEach(el => {
      processedScopes.add(el);
      _hydrateScopedEl(el, function() { return resolveComponentCallerScope(el, pageScopeSnapshot); }, false, false);
    });

    // Run global mount callbacks (from partial <script client> blocks that call onMount)
    // These are pushed during script execution, before DOMContentLoaded
    console.log('[stx] running global mountCallbacks:', mountCallbacks.length);
    runMountCallbacks(mountCallbacks, destroyCallbacks);
    mountCallbacks.length = 0;

    // Auto-process elements with data-stx-auto (skip already processed scoped elements)
    document.querySelectorAll('[data-stx-auto]').forEach(el => {
      // Process element but skip children that are in scoped containers
      processElementSkipScopes(el, processedScopes);

      // Remove x-cloak after bindings are applied
      revealCloak(el);
    });

    // Process head> elements (title, meta) that may contain {{ }} expressions
    // Use componentScope which now contains variables from processed components
    document.querySelectorAll('head title, head meta[content]').forEach(el => {
      const isTitle = el.tagName === 'TITLE';
      const source = isTitle ? el.textContent : el.getAttribute('content');
      if (!source || !source.includes('{{')) return;
      if (!isTitle && !source.replace(/\\{\\{\\s*__[A-Z_]+__\\s*\\}\\}/g, '').includes('{{')) return;
      effect(() => {
        try {
          let result = source;
          const matches = source.match(/\\{\\{\\s*(.+?)\\s*\\}\\}/g);
          if (matches) {
            matches.forEach(match => {
              const expr = match.replace(/^\\{\\{\\s*|\\s*\\}\\}$/g, '');
              if (!isTitle && /^__[A-Z_]+__$/.test(expr.trim())) return;
              const fn = __stxCompileScoped(componentScope, [], 'return ' + expr);
              const value = fn(...__stxArgs(fn, componentScope));
              result = result.replace(match, value != null ? value : '');
            });
          }
          if (isTitle) el.textContent = result;
          else el.setAttribute('content', result);
        }
        catch (e) {
          if (!(e instanceof ReferenceError) && !(e instanceof TypeError))
            console.warn(isTitle ? '[STX] Title expression error:' : '[STX] Meta expression error:', e);
        }
      });
    });

    // Everything that should have hydrated has now had its chance (#1773).
    bindUnclaimedSuspense(document, componentScope);
    auditHydration(document.body, 'DOMContentLoaded');
  };
  window.__stxDomReadyHandler = stxDomReadyHandler;
  console.log('[stx] registering DOMContentLoaded handler');
  document.addEventListener('DOMContentLoaded', stxDomReadyHandler);
`
}

export const SIGNALS_DOM_READY_RUNTIME = signalsDomReadyRuntime()
