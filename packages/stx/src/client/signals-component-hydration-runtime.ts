/** Component-scope hydration helpers for the generated client runtime. */
export const SIGNALS_COMPONENT_HYDRATION_RUNTIME = `  /*
   * Run a component setup for one clone. The compiled setup finds its root by
   * the template's scope id, so the clone answers to that id while it runs,
   * and the scope it registers is moved to the clone's own id afterwards.
   */
  function runClonedComponentSetup(setup, root) {
    var scopeId = root.getAttribute('data-stx-scope');
    var originalScopeId = root.getAttribute('data-stx-template-scope') || scopeId;
    if (!scopeId || !originalScopeId) return;

    // A component can have separate props and client script blocks. Each
    // compiled block shares its instance scope, including when the loop has
    // remapped that scope id. Reuse the clone's scope before the next block.
    if (originalScopeId !== scopeId && window.stx._scopes && window.stx._scopes[scopeId])
      window.stx._scopes[originalScopeId] = window.stx._scopes[scopeId];
    root.setAttribute('data-stx-scope', originalScopeId);
    // The setup finds its root by id, which a detached clone cannot answer
    // to: rows a :for builds inside a component's closed :if are set up
    // before the :if puts them in the document, and found nothing, so they
    // never read a prop. Hand the root over (utils.ts reads it).
    var previousSetupRoot = window.__STX_SETUP_ROOT__;
    window.__STX_SETUP_ROOT__ = root;
    try {
      setup();
      var registeredScope = window.stx._scopes && (window.stx._scopes[originalScopeId] || window.stx._scopes[scopeId]);
      if (registeredScope && originalScopeId !== scopeId) {
        delete window.stx._scopes[originalScopeId];
        window.stx._scopes[scopeId] = registeredScope;
      }
    }
    catch (e) {
      console.error('[stx] cloned component setup error:', e);
    }
    finally {
      window.__STX_SETUP_ROOT__ = previousSetupRoot;
      root.setAttribute('data-stx-scope', scopeId);
    }
  }

  function componentSetupMatchesScope(script, scopeId, templateScopeId) {
    var owner = script.getAttribute('data-stx-owner');
    // A deferred setup descriptor can have no inline source. Its
    // owner can name the original component or the remapped loop instance.
    if (owner && script.hasAttribute('data-stx-csp-setup')) return owner === scopeId || owner === templateScopeId;
    var text = script.textContent || '';
    return text.indexOf(scopeId) !== -1 || (templateScopeId && text.indexOf(templateScopeId) !== -1);
  }

  var STRUCTURAL_ATTRS = ['@for', ':for', 'x-for', '@if', ':if', 'x-if', '@else-if', ':else-if', 'x-else-if', '@else', ':else', 'x-else'];
  function hasStructuralAttr(el, limit) {
    for (var i = 0; i < (limit || 12); i++) if (el.hasAttribute(STRUCTURAL_ATTRS[i])) return true;
    return false;
  }

  function revealCloak(el) {
    if (el && el.removeAttribute) el.removeAttribute('x-cloak');
    if (el && el.querySelectorAll) el.querySelectorAll('[x-cloak]').forEach(function(c) { c.removeAttribute('x-cloak'); });
  }

  function hasPendingStructuralAncestor(root) {
    for (var cursor = root && root.parentElement; cursor && cursor.nodeType === Node.ELEMENT_NODE; cursor = cursor.parentElement)
      if (hasStructuralAttr(cursor)) return true;
    return false;
  }

  function isDetachedOrPendingScope(root) {
    return !root || root.isConnected === false || hasPendingStructuralAncestor(root);
  }

  /*
   * Whether a conditional branch holding this root still owes its subtree the
   * pass that binds it: hidden before it was first shown, or shown off the
   * page and waiting to be put back. That pass hydrates the root with the
   * branch's own scope when the branch shows (#2302).
   */
  function heldByPendingBranch(root) {
    for (var node = root; node; node = node.parentNode)
      if (typeof node.__stx_branch_pending === 'function' && node.__stx_branch_pending()) return true;
    return false;
  }

  /*
   * A component root this walk must leave alone. Inside a conditional or loop
   * not bound yet, the directive hydrates it if it renders at all (#2071).
   * Off the page, it waits only when a pending branch holds it: one bound
   * earlier in this same walk hid it, and that branch hydrates it with the
   * caller scope it captured (#2302). A row a :for builds while a branch that
   * already bound its subtree is hidden is off the page too, but nothing will
   * walk it again when that branch shows, so it is hydrated here, now, with
   * the row's scope; skipping it left the row without its component.
   */
  function awaitsOwningBranch(root) {
    return !root || hasPendingStructuralAncestor(root) || (root.isConnected === false && heldByPendingBranch(root));
  }

  function hydrateComponentScopes(nodes, callerScope) {
    var roots = [];
    var scripts = [];
    forEachGroupElement(nodes, function(node, insideTemplateContent) {
      // A template's content is inert source material. Remapping must traverse
      // it, but setup and event hydration belong to the live clones inserted by
      // bindIf/bindFor, where the correct iteration scope is available.
      if (insideTemplateContent) return;
      if (node.hasAttribute && node.hasAttribute('data-stx-scope')) roots.push(node);
      if (node.tagName === 'SCRIPT' && node.hasAttribute('data-stx-scoped')) scripts.push(node);
    });
    if (!roots.length) return;

    // Scripts cloned from template.content are inert in browsers. Compile each
    // distinct component setup body once, then run that cached function for
    // every loop instance. Temporarily restoring the template's original scope
    // id lets existing compiled setup code locate the correct root without
    // rewriting and reparsing the full script for every row.
    var setupRoots = new Set();
    scripts.forEach(function(old) {
      var text = old.textContent || '';
      var pendingRoots = roots.filter(function(root) {
        var scopeId = root.getAttribute('data-stx-scope');
        var templateScopeId = root.getAttribute('data-stx-template-scope');
        return scopeId
          && !awaitsOwningBranch(root)
          && componentSetupMatchesScope(old, scopeId, templateScopeId)
          && (!(window.stx._scopes && window.stx._scopes[scopeId]) || setupRoots.has(root));
      });
      if (!pendingRoots.length) return;

      var setupKey = old.getAttribute('data-stx-csp-setup') || text;
      var setup = __forComponentSetupFactories.get(setupKey);
      if (!setup) {
        try {
          if (window.__STX_CSP__) {
            setup = window.__STX_CSP__.setups[setupKey];
            if (!setup && window.__STX_CSP__.strict) throw new Error('[stx:csp] Missing precompiled component setup');
          }
          if (!setup) setup = new Function(text);
          __forComponentSetupFactories.set(setupKey, setup);
        }
        catch (e) {
          console.error('[stx] cloned component setup compile error:', e);
          return;
        }
      }

      pendingRoots.forEach(function(root) { setupRoots.add(root); runClonedComponentSetup(setup, root); });

      // A component that is itself a structural source still needs its setup
      // sibling when bindFor/bindIf turns that source into a clone template.
      // Final row instances have no structural attribute and can discard it.
      var isStructuralSource = pendingRoots.some(function(root) {
        return hasStructuralAttr(root, 6);
      });
      if (!isStructuralSource && old.parentNode) old.parentNode.removeChild(old);
    });

    /*
     * A host with no script elements. A native screen's setup scripts are
     * compiled out of the tree, so a clone a :for or :if builds carries none
     * to copy, and every row after the template rendered with no scope at
     * all: no props, no state, no handlers. The native bundle registers each
     * component's setup by its compiled scope id instead, and a clone is set
     * up from that the same way a cloned script would set it up here.
     */
    var registeredSetups = window.__stx_componentSetups;
    if (registeredSetups) {
      roots.forEach(function(root) {
        // A :for clone carries a remapped id beside the template's; an :if
        // clone keeps the template's id, whose scope the source reclaimed.
        var scopeId = root.getAttribute('data-stx-scope');
        var originalScopeId = root.getAttribute('data-stx-template-scope') || scopeId;
        if (!scopeId || awaitsOwningBranch(root) || (window.stx._scopes && window.stx._scopes[scopeId])) return;
        var setup = registeredSetups[originalScopeId];
        if (typeof setup === 'function') runClonedComponentSetup(setup, root);
      });
    }

    roots.forEach(function(root) {
      // Still inside a conditional or loop this walk has not bound: the
      // directive decides whether the component is on the page at all, and
      // hydrates it through this same function when it is. Mounting it from
      // here is what ran a hidden pane's onMount when an enclosing :if opened
      // (stacksjs/stx#2071): the walk reached the pane's root while the pane's
      // own :if was still an attribute, so its condition was never asked. The
      // setup half above already leaves these roots alone.
      // Hidden by a branch bound earlier in this same walk, or still inside
      // an unbound conditional or loop: the owning branch hydrates it with
      // its caller scope when it shows (#2071, #2302).
      if (awaitsOwningBranch(root)) return;
      var scopeId = root.getAttribute('data-stx-scope');
      var scopeVars = scopeId && window.stx._scopes && window.stx._scopes[scopeId];
      var resolvedCallerScope = resolveComponentCallerScope(root, callerScope);
      root.__stx_parent_scope = resolvedCallerScope;
      bindParentComponentProps(root, resolvedCallerScope);
      if (!scopeVars) return;
      if (root.__stx_disposers) {
        // Bound already, by the page's scope walk: a component behind a false
        // :if in a PARTIAL is in the list that walk collects, and is detached
        // by the time it is reached, so it was bound and its mount deferred
        // (stacksjs/stx#2036). Showing the branch is that mount. Without this
        // the component rendered and its onMount never ran at all.
        // Likewise, if a component was previously mounted and suspended before
        // its owning conditional ever hydrated (stacksjs/stx#2298), showing the
        // branch must resume it rather than leaving it permanently suspended.
        if (scopeVars.__mountCallbacks && !scopeVars.__mounted && root.isConnected) {
          scopeVars.__el = root;
          scopeVars.__suspended = false;
          scopeVars.__mounted = true;
          runMountCallbacks(scopeVars.__mountCallbacks, scopeDestroySink(scopeVars));
        }
        return;
      }
      scopeVars.__el = root;
      // Layered: copying the caller's scope (a view over the page's hundreds
      // of names) into every instance read each of them through the view.
      var childScope = layerTemplateScopes(resolvedCallerScope, scopeVars);
      root.__stx_disposers = trackEffects(function() {
        processElement(root, childScope);
      });
      // Off the page: a row a :for built inside a branch that is hidden now.
      // Bound with its row's scope, but not mounted while nobody can see it.
      // Suspended, it mounts when the branch shows it again (the branch
      // resumes the scopes it puts back); removed first, it is owed no
      // onDestroy (#2302).
      if (root.isConnected === false) {
        if (scopeVars.__mountCallbacks && !scopeVars.__mounted) scopeVars.__suspended = true;
        return;
      }
      if (scopeVars.__mountCallbacks && !scopeVars.__mounted) {
        scopeVars.__mounted = true;
        runMountCallbacks(scopeVars.__mountCallbacks, scopeDestroySink(scopeVars));
      }
    });
  }
`
