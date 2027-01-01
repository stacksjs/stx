/** Manifest-driven browser and native hydration for the generated client runtime. */
export const SIGNALS_MANIFEST_HYDRATION_RUNTIME = `  /**
   * Bind what the server said carries a binding, instead of looking for it.
   *
   * The walk exists because the runtime does not know where the bindings are.
   * The server does -- it rendered them -- so when it ships that list the
   * runtime stops searching: resolve each id, bind that element, never touch
   * its children. An element with no bindings is never visited at all.
   *
   * This is the piece a native host needs. A view hierarchy has no attributes
   * to read and no selector to match, so discovery cannot happen there; handed
   * the list, it does not have to. On the DOM the ids resolve by attribute,
   * which is one query per entry rather than a full traversal.
   *
   * Absent a manifest nothing changes: the walk is still the default, and a
   * page that ships no list hydrates exactly as it did.
   */
  function processFromManifest(root, scope, manifest, resolvedNodes) {
    // Arrays have an entries() method too. Prefer the array itself before
    // accepting the compiled document shape { entries: [...] }.
    var entries = Array.isArray(manifest)
      ? manifest
      : (manifest && Array.isArray(manifest.entries) ? manifest.entries : null);
    if (!entries || !entries.length || (!root && !resolvedNodes)) return false;
    for (var i = 0; i < entries.length; i++) {
      var entry = entries[i];
      var id = entry && entry.id;
      if (id === undefined || id === null) continue;
      // Native compilation already has stable handles for every manifest id.
      // Accept those handles directly so a non-DOM host never needs selectors
      // or an attribute walk. The browser keeps its existing lookup fallback.
      var node = resolvedNodes
        ? (typeof resolvedNodes.get === 'function' ? resolvedNodes.get(id) : resolvedNodes[id])
        : null;
      if (!node && !resolvedNodes && root) {
        node = root.getAttribute && root.getAttribute('data-stx-b') === String(id)
          ? root
          : (root.querySelector ? root.querySelector('[data-stx-b="' + id + '"]') : null);
      }
      if (!node) continue;
      // A structural binding can detach its source before a later manifest
      // entry reaches one of that source's children. Native handles expose
      // this state directly; do not register effects or handlers for a view
      // that no longer exists in the host tree. Browser hydration keeps its
      // existing behaviour because it does not pass resolvedNodes here.
      if (resolvedNodes && node.__stxId !== undefined && node.isConnected === false) continue;
      if (resolvedNodes && node.hasAttribute && node.hasAttribute('data-stx-scope')
        && !hasPendingLoopBoundary(node)) {
        node.__stx_parent_scope = resolveComponentCallerScope(node, scope);
        bindParentComponentProps(node, node.__stx_parent_scope);
      }
      // A structural directive on a component belongs to its caller. Unlike
      // the recursive DOM walk, the manifest reaches this node directly and
      // has not inherited the enclosing component's lexical scope.
      processElement(node, node.__stx_parent_scope || scope, true);
    }
    return true;
  }

  // Bind a precompiled host tree without waiting for DOMContentLoaded. Native
  // passes its manifest id to node-handle table; browser hydration continues
  // through the document-ready path below. The same state, effect, expression,
  // event and host implementations are used by both.
  function hydrateHost(root, setup, manifest, resolvedNodes) {
    var mountStart = mountCallbacks.length;
    var destroyStart = destroyCallbacks.length;
    var outerSink = activeDestroySink;
    activeDestroySink = null;
    // The screen's setup and manifest bindings share one page-owned ref map.
    // Component setup continues to use the ref map of its own element scope.
    var hostRefs = {};
    var priorHostRefs = activeHostSetupRefs;
    activeHostSetupRefs = hostRefs;
    var values;
    // The setup's own effects end with the host, as its bindings do.
    var endSetupEffects = beginEffects();
    var disposeSetupEffects;
    try { values = typeof setup === 'function' ? setup() : setup; }
    finally {
      activeDestroySink = outerSink;
      activeHostSetupRefs = priorHostRefs;
      disposeSetupEffects = endSetupEffects();
    }
    var localMountHooks = mountCallbacks.splice(mountStart);
    var localDestroyHooks = destroyCallbacks.splice(destroyStart);
    var scope = mergeTemplateScopes({ $refs: hostRefs }, values);
    if (root) root.__stx_page_scope = scope;
    var disposeEffects = trackEffects(function() {
      processFromManifest(root, scope, manifest, resolvedNodes);
    });
    // The manifest visits bindings, not every component. Static component
    // roots still own lifecycle hooks, and those hooks must see fully bound
    // props/refs. Detached conditional and loop sources must not mount.
    [root].concat(stxHost.descendants(root)).forEach(function(node) {
      if (!node || node.isConnected === false || !node.getAttribute || hasPendingLoopBoundary(node)) return;
      var scopeId = node.getAttribute('data-stx-scope');
      var local = scopeId && window.stx._scopes && window.stx._scopes[scopeId];
      if (!local || local.__mounted || local.__suspended) return;
      if (node.hasAttribute('stx-hydrate') && !node.__stx_hydrated) return;
      local.__el = node;
      local.__mounted = true;
      runMountCallbacks(local.__mountCallbacks || [], scopeDestroySink(local));
    });
    runMountCallbacks(localMountHooks, localDestroyHooks);
    var mounted = true;
    return function disposeHost() {
      if (!mounted) return;
      mounted = false;
      disposeEffects();
      disposeSetupEffects();
      disposeSubtreeEffects(root);
      disposeSubtreeScopes(root);
      if (root && root.__stx_page_scope === scope) delete root.__stx_page_scope;
      var hooks = localDestroyHooks.splice(0, localDestroyHooks.length);
      for (var i = 0; i < hooks.length; i++) {
        try { hooks[i](); }
        catch (e) { console.warn('[stx] native destroy error:', e); }
      }
    };
  }
`
