/** Dynamic subtree hydration used by the generated client runtime. */
export const SIGNALS_HYDRATION_RUNTIME = `  // Hydrate a subtree inserted AFTER initial load — e.g. a streamed suspense
  // boundary (#1746 Phase 3). Mirrors the SPA re-init pass, scoped to the
  // container: (1) executes the subtree's scoped setup scripts (inert when
  // inserted via innerHTML, so they're cloned into fresh script elements to
  // run), (2) processes any data-stx-scope islands the scripts registered,
  // (3) binds directives across the subtree (content using already-live page
  // signals works too), (4) flushes onMount. Idempotent via the usual guards.
  async function hydrateSubtree(container) {
    if (!container || !container.querySelectorAll) return;
    // 0. Load any split optional runtime extensions (data / overlays) needed by
    // this fragment before executing its scoped scripts or hydrating scopes (#2316).
    var extScripts = container.querySelectorAll('script[data-stx-runtime-ext][src]');
    if (extScripts.length) {
      var loaded = (window.stx && window.stx._extLoaded) || (window.stx && (window.stx._extLoaded = {})) || {};
      var extPending = (window.stx && window.stx._extPending) || (window.stx && (window.stx._extPending = {})) || {};
      for (var eIdx = 0; eIdx < extScripts.length; eIdx++) {
        var extOld = extScripts[eIdx];
        var extKind = extOld.getAttribute('data-stx-runtime-ext') || '';
        var extSrc = extOld.getAttribute('src') || '';
        if (extKind && loaded[extKind]) {
          if (extOld.parentNode) extOld.parentNode.removeChild(extOld);
          continue;
        }
        var extKey = extKind || extSrc;
        var extPromise = extPending[extKey];
        if (!extPromise) {
          var extFresh = document.createElement('script');
          for (var ea = 0; ea < extOld.attributes.length; ea++) extFresh.setAttribute(extOld.attributes[ea].name, extOld.attributes[ea].value);
          extFresh.removeAttribute('defer');
          if (window.__STX_CSP__) {
            var extNonce = document.querySelector('script[nonce]');
            if (extNonce) extFresh.nonce = extNonce.nonce;
          }
          extPromise = new Promise(function(resolve, reject) {
            extFresh.addEventListener('load', resolve, { once: true });
            extFresh.addEventListener('error', function() {
              delete extPending[extKey];
              reject(new Error('STX runtime extension could not load: ' + extFresh.src));
            }, { once: true });
          });
          extPending[extKey] = extPromise;
          (document.head || document.documentElement).appendChild(extFresh);
        }
        if (extOld.parentNode) extOld.parentNode.removeChild(extOld);
        await extPromise;
        if (!container.isConnected) return;
      }
    }
    // 1. Run scoped setup scripts so their scopes register.
    var scoped = container.querySelectorAll('script[data-stx-scoped]:not([type="stx/island"])');
    var hasPendingSetup = false;
    for (var i = 0; i < scoped.length; i++) {
      var old = scoped[i];
      if (old.__stx_ran) continue;
      if (old.type === 'application/stx-pending') {
        hasPendingSetup = true;
        continue;
      }
      if (!old.parentNode) continue;
      var fresh = document.createElement('script');
      for (var a = 0; a < old.attributes.length; a++) fresh.setAttribute(old.attributes[a].name, old.attributes[a].value);
      if (window.__STX_CSP__) {
        var nonceScript = document.querySelector('script[nonce]');
        if (nonceScript) fresh.nonce = nonceScript.nonce;
      }
      fresh.textContent = old.textContent;
      fresh.__stx_ran = true;
      if (fresh.src) {
        // Parser-time defer has no effect once inserted by the fragment loader.
        // The following scopes must see this setup before they bind props.
        var ready = new Promise(function(resolve, reject) {
          fresh.addEventListener('load', resolve, { once: true });
          fresh.addEventListener('error', function() { reject(new Error('STX fragment setup could not load: ' + fresh.src)); }, { once: true });
        });
        old.parentNode.replaceChild(fresh, old);
        await ready;
        if (!container.isConnected) return;
      }
      else old.parentNode.replaceChild(fresh, old);
    }
    var callerRefs = componentScope.$refs;
    if (hasPendingSetup) hydrateComponentScopes([container], componentScope);
    // 2. Process scopes registered in this subtree (incl. the container itself).
    var scopeEls = [];
    if (container.matches && container.matches('[data-stx-scope]')) scopeEls.push(container);
    container.querySelectorAll('[data-stx-scope]').forEach(function(el) { scopeEls.push(el); });
    scopeEls.forEach(function(el) {
      if (el.__stx_disposers || isDetachedOrPendingScope(el) || insideDeferredIsland(el)) return;
      // The ordinary child walk skips scoped roots. An island has no
      // registered scope until it wakes, but still needs its trigger armed.
      if (el.hasAttribute('stx-hydrate') && !el.__stx_hydrated) {
        processElement(el, resolveComponentCallerScope(el, componentScope));
        return;
      }
      var scopeId = el.getAttribute('data-stx-scope');
      var scopeVars = window.stx._scopes && window.stx._scopes[scopeId];
      if (!scopeVars) return;
      el.__stx_parent_scope = el.__stx_parent_scope
        || resolveComponentCallerScope(el, componentScope);
      bindParentComponentProps(el, el.__stx_parent_scope);
      assignTemplateScope(componentScope, scopeVars);
      el.__stx_disposers = trackEffects(function() { processElement(el, componentScope); });
      if (scopeVars.__mountCallbacks && !scopeVars.__mounted) {
        scopeVars.__mounted = true;
        runMountCallbacks(scopeVars.__mountCallbacks, scopeDestroySink(scopeVars));
      }
    });
    if (callerRefs) componentScope.$refs = callerRefs;
    // 3. Bind directives across the subtree.
    processElement(container);
    revealCloak(container);
    // 4. Flush any global mount callbacks the scripts queued.
    if (mountCallbacks.length) {
      var cbs = mountCallbacks.slice();
      mountCallbacks.length = 0;
      runMountCallbacks(cbs, destroyCallbacks);
    }
    window.dispatchEvent(new CustomEvent('stx:hydrated', { detail: { el: container, trigger: 'stream' } }));
  }
  function _mountWithSetup(root, fn, checkWrapper) {
    var prevProps = window.__STX_CURRENT_PROPS__;
    var prevEl = window.__STX_CURRENT_ELEMENT__;
    var propsAttr = root.getAttribute && root.getAttribute('data-stx-props');
    window.__STX_CURRENT_PROPS__ = root.__stx_props || (propsAttr ? JSON.parse(propsAttr) : {});
    window.__STX_CURRENT_ELEMENT__ = root;

    var mountStart = mountCallbacks.length;
    var destroyStart = destroyCallbacks.length;
    var outerSink = activeDestroySink;
    activeDestroySink = null;
    var scope;
    var endSetupEffects = beginEffects();
    var disposeSetupEffects;
    try { scope = fn(); }
    finally {
      activeDestroySink = outerSink;
      disposeSetupEffects = endSetupEffects();
    }
    window.__STX_CURRENT_PROPS__ = prevProps;
    window.__STX_CURRENT_ELEMENT__ = prevEl;

    var localMountHooks = mountCallbacks.splice(mountStart);
    var localDestroyHooks = destroyCallbacks.splice(destroyStart);
    if (typeof scope === 'object' && scope !== null) {
      scope.$el = root;
      scope.$refs = scope.$refs || {};
      if (checkWrapper) {
        if (root.hasAttribute('data-stx-component-wrapper')) root.__stx_parent_scope = scope;
        else root.__stx_scope = scope;
        assignTemplateScope(componentScope, scope);
      } else {
        root.__stx_scope = scope;
      }
    }
    var disposeEffects = trackEffects(function() {
      processElement(root, mergeTemplateScopes(componentScope, (scope || {})));
    });
    root.__stx_disposers = function() { disposeEffects(); disposeSetupEffects(); };
    revealCloak(root);
    runMountCallbacks(localMountHooks, localDestroyHooks);
    root.__stx_destroy = localDestroyHooks;
  }
  function _hydrateScopedEl(el, getCallerScope, isSpa, skipMountFlush) {
    var scopeId = el.getAttribute('data-stx-scope');
    var scopeVars = window.stx._scopes && window.stx._scopes[scopeId];
    if (scopeVars) scopeVars.__el = el;
    if (!scopeVars && el.hasAttribute && el.hasAttribute('stx-hydrate')
      && (!isSpa || !el.__stx_hydration_scheduled)
      && document.querySelector('script[data-stx-island="' + scopeId + '"]')) {
      processElement(el, componentScope);
      revealCloak(el);
      return;
    }
    if (!scopeVars) return;
    if ((isSpa ? isDetachedOrPendingScope(el) : hasPendingStructuralAncestor(el)) || insideDeferredIsland(el)) return;
    if (!isSpa && el.isConnected === false && !el.__stx_parent_scope) return;
    el.__stx_parent_scope = el.__stx_parent_scope || getCallerScope();
    bindParentComponentProps(el, el.__stx_parent_scope);
    if (isSpa) {
      if (el.__stx_disposers) return;
      assignTemplateScope(componentScope, scopeVars);
    }
    else componentScope = mergeTemplateScopes(componentScope, scopeVars);
    el.__stx_disposers = trackEffects(function() { processElement(el, componentScope); });
    revealCloak(el);
    if (!skipMountFlush && scopeVars.__mountCallbacks && !scopeVars.__mounted) {
      var deferred = el.hasAttribute && el.hasAttribute('stx-hydrate') && !el.__stx_hydrated;
      if (!deferred && el.isConnected !== false) {
        scopeVars.__mounted = true;
        runMountCallbacks(scopeVars.__mountCallbacks, scopeDestroySink(scopeVars));
      }
    }
  }
  function _applySetupFn(fn, warnLabel) {
    try {
      var result = runPageSetup(fn);
      if (typeof result === 'object' && result !== null) assignTemplateScope(componentScope, result);
      return result;
    }
    catch (e) {
      console.error(warnLabel, e);
    }
  }
`
