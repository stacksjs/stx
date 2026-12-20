/**
 * Default browser host used by the generated signals runtime.
 *
 * Keeping this as source text lets the same binding runtime swap in a native
 * host through `window.__stx_host` without coupling reactive primitives to the
 * DOM. The leading indentation and trailing blank line are intentional: this
 * fragment is interpolated directly into the generated runtime.
 */
export function signalsHostRuntime(opts: { replaceStyle?: boolean } = {}): string {
  const replaceStyle = opts.replaceStyle ?? true
  return `  // ── Host ──
  //
  // The tree this runtime mutates. Every write the binding layer makes to a
  // node goes through here, so the same runtime can drive something that is not
  // the document -- native views over a bridge (stacksjs/stx#1984).
  //
  // Signals never touch a node, so nothing above this line needs to change; the
  // coupling is entirely in the bind layer. A host is swapped in by assigning
  // window.__stx_host before the runtime executes. The name is stxHost, not
  // host, because the runtime already calls two local DOM nodes host -- a
  // shadowed adapter fails as node.anchor is not a function, deep inside a
  // branch swap, and nowhere near the line that caused it, which keeps the web path
  // exactly as it was: same calls, one property lookup earlier.
  var stxHost = window.__stx_host || {
    parent: function(node) { return node ? node.parentElement : null; },
    getAttribute: function(node, name) { return node && node.getAttribute ? node.getAttribute(name) : null; },
    observeChildren: function(node, callback) {
      var active = true;
      var observer = new MutationObserver(function() { if (active) callback(); });
      observer.observe(node, { childList: true, subtree: true });
      return function() { active = false; observer.disconnect(); };
    },
    setText: function(node, value) { node.textContent = value == null ? '' : String(value); },
    setMarkup: function(node, value) { node.innerHTML = value == null ? '' : value; },
    setAttribute: function(node, name, value) {
      if (value === false) { node.removeAttribute(name); return; }
      if (value === true) { node.setAttribute(name, ''); return; }
      var next = value;
      if (typeof value === 'object' && value !== null) {
        try { next = JSON.stringify(value); }
        catch (e) { next = String(value); }
      }
      node.setAttribute(name, next);
    },
    removeAttribute: function(node, name) { node.removeAttribute(name); },
    observeAttributes: function(node, names, callback) {
      var observer = new MutationObserver(callback);
      observer.observe(node, { attributes: true, attributeFilter: names });
      return function() { observer.disconnect(); };
    },
    setStyle: function(node, value, replaceBinding) {
${replaceStyle ? `      // A binding owns its current keys, not the element's entire inline style.
      // Keep the original value and priority so removing a key restores them.
      if (replaceBinding) {
        var next = Object.create(null);
        var priorities = Object.create(null);
        var pendingShorthands = Object.create(null);
        if (typeof value === 'string') {
          var parsed = document.createElement('div').style;
          parsed.cssText = value;
          for (var i = 0; i < parsed.length; i++) {
            var property = parsed.item(i);
            var declaration = parsed.getPropertyValue(property);
            if (!declaration) continue;
            next[property] = declaration;
            priorities[property] = parsed.getPropertyPriority(property);
          }
          // CSSOM enumerates longhands, but their values are empty when a
          // shorthand contains var()/env(). Keep the authored declaration in
          // that case. Scan the browser's normalized cssText, respecting quoted
          // strings and nested tokens (custom properties may contain semicolons).
          var css = parsed.cssText, start = 0, quote = '', depth = 0, name = '';
          for (var c = 0; c <= css.length; c++) {
            var ch = css[c] || ';';
            if (quote) {
              if (ch === String.fromCharCode(92)) c++;
              else if (ch === quote) quote = '';
              continue;
            }
            if (ch === '"' || ch === "'") { quote = ch; continue; }
            if (ch === '(' || ch === '[' || ch === '{') { depth++; continue; }
            if (ch === ')' || ch === ']' || ch === '}') { depth--; continue; }
            if (depth) continue;
            if (ch === ':' && !name) name = css.slice(start, c).trim();
            if (ch !== ';') continue;
            if (name && !Object.prototype.hasOwnProperty.call(next, name)) {
              var authored = parsed.getPropertyValue(name);
              if (authored) {
                next[name] = authored;
                priorities[name] = parsed.getPropertyPriority(name);
                pendingShorthands[name] = true;
              }
            }
            start = c + 1;
            name = '';
          }
        }
        else if (value && typeof value === 'object' && !Array.isArray(value)) {
          Object.keys(value).forEach(function(key) {
            if (value[key] == null || value[key] === '') return;
            var name = key.indexOf('--') === 0 ? key : key.replace(/[A-Z]/g, function(c) { return '-' + c.toLowerCase(); });
            next[name] = value[key];
          });
        }
        var baseline = node.__stx_bound_style_baseline || (node.__stx_bound_style_baseline = Object.create(null));
        Object.keys(baseline).forEach(function(name) {
          if (Object.prototype.hasOwnProperty.call(next, name)) return;
          var prior = baseline[name];
          if (prior.value) node.style.setProperty(name, prior.value, prior.priority);
          else node.style.removeProperty(name);
          if (prior.overlaps) prior.overlaps.forEach(function(item) {
            node.style.setProperty(item.name, item.value, item.priority);
          });
          if (name === 'display') node.__stx_display = prior.value;
          delete baseline[name];
        });
        Object.keys(next).forEach(function(name) {
          if (!Object.prototype.hasOwnProperty.call(baseline, name)) {
            baseline[name] = {
              value: name === 'display' && node.__stx_visible === false ? node.__stx_display || '' : node.style.getPropertyValue(name),
              priority: node.style.getPropertyPriority(name)
            };
            // A variable-valued shorthand may replace distinct original
            // longhands, including !important ones. Restore those declarations
            // when this binding releases the shorthand.
            if (pendingShorthands[name] && !baseline[name].value) {
              var affected = document.createElement('div').style;
              affected.setProperty(name, 'initial');
              var overlaps = [];
              for (var n = 0; n < affected.length; n++) {
                var key = affected.item(n);
                var previous = node.style.getPropertyValue(key);
                if (previous) overlaps.push({ name: key, value: previous, priority: node.style.getPropertyPriority(key) });
              }
              baseline[name].overlaps = overlaps;
            }
          }
          node.style.setProperty(name, next[name], priorities[name] || '');
          if (name === 'display') node.__stx_display = next[name];
        });
        if (node.__stx_visible === false) node.style.display = 'none';
        return;
      }` : ''}
      if (typeof value === 'object' && value !== null) {
        Object.assign(node.style, value);
        if (Object.prototype.hasOwnProperty.call(value, 'display')) node.__stx_display = value.display || '';
      }
      else if (typeof value === 'string') {
        node.style.cssText = value;
        node.__stx_display = node.style.display || '';
      }
      // Reactive style updates must not clear the display:none owned by :show.
      // This also keeps the latest explicit display for when the gate opens.
      if (node.__stx_visible === false) node.style.display = 'none';
    },

    // Structural operations, for the bindings that build rows rather than
    // update one node (#1984).
    //
    // anchor() is a position in the child list that survives the nodes around
    // it moving -- a comment node here, since the document has one; a native
    // host keeps an index or a zero-size sentinel.
    //
    // clone() is the one that does not carry over as-is: a DOM subtree can be
    // deep-copied, a native view hierarchy cannot. A native host materialises a
    // fresh subtree from the template it was given instead of copying views,
    // which is why the row template is passed rather than a node to duplicate.
    // A native host registers the handler against the view and has the platform
    // call it; nothing about the binding layer changes, which is the point.
    // The options argument carries passive/capture/once. A native host has no use for
    // passive -- there is no scroll thread to block -- but dropping the
    // parameter silently makes every touch listener blocking again, so it stays
    // in the signature and each host decides what to do with it.
    listen: function(node, event, handler, options) { node.addEventListener(event, handler, options); },
    emitComponentEvent: function(node, event) { return node.dispatchEvent(event); },
    onFormReset: function(node, callback) {
      var active = true;
      var document = node.ownerDocument;
      var listener = function(event) {
        if (event.target !== node.form) return;
        // The reset event precedes the browser default action and may be
        // canceled by a later listener. Synchronize models only afterward.
        queueMicrotask(function() {
          if (active && !event.defaultPrevented) callback();
        });
      };
      document.addEventListener('reset', listener, true);
      return function() { active = false; document.removeEventListener('reset', listener, true); };
    },

    // Returns the PREVIOUS visibility. bindShow needs to know whether it just
    // revealed something, and asking the node afterwards is the one read-back
    // in the binding layer -- a native host cannot answer what a UIView's
    // display value was, because it has none. A write that reports what it
    // replaced removes the question: the DOM host reads its own style, a native
    // host reads isHidden, and the binder reads neither.
    //
    // Restoring an explicit display (a flex row, an inline-block) is the host's
    // business too; it records it the first time it hides the node.
    // The scope root a node belongs to: nearest ancestor-or-self that owns a
    // scope, or null. Three binding paths need it -- ref ownership, and an
    // if-chain finding the scope its branch belongs to.
    //
    // Not a query method. A host is never handed a selector, because a native
    // view tree has nothing to match one against: the DOM host walks with
    // closest(), a native host reads the node-to-scope map it maintains as it
    // creates views. The from flag skips the node itself, which the ref path needs
    // when it walks outward past a receiver it has already rejected.
    scopeOf: function(node, from) {
      var start = from ? (node && node.parentElement) : node;
      return (start && start.closest) ? start.closest('[data-stx-scope]') : null;
    },

    setVisible: function(node, visible) {
      if (node.__stx_display === undefined) {
        var d = node.style.display;
        node.__stx_display = (d && d !== 'none') ? d : '';
      }
      var was = node.style.display !== 'none';
      node.__stx_visible = visible;
      if (visible) {
        if (node.__stx_display) {
          if (node.style.display !== node.__stx_display) node.style.display = node.__stx_display;
        }
        else if (node.style.display) {
          if (typeof node.style.removeProperty === 'function') node.style.removeProperty('display');
          else node.style.display = '';
        }
      } else {
        node.style.display = 'none';
      }
      return was;
    },

    anchor: function(label) { return document.createComment(label); },
    clone: function(node) { return node.cloneNode(true); },
    insert: function(parent, node, before) {
      // Reordering a connected row with insertBefore blurs its focused control.
      // New nodes and fragments still need ordinary insertion.
      if (node.parentNode === parent && typeof parent.moveBefore === 'function')
        parent.moveBefore(node, before);
      else
        parent.insertBefore(node, before);
    },
    remove: function(node) { if (node.parentNode) node.parentNode.removeChild(node); },

    // Teardown needs to reach a subtree, and both ways of reaching one were
    // selector queries -- the last DOM assumption left in the binding layer
    // (#1984). A view hierarchy has no selectors, and a native host already
    // knows what it built, so being asked is cheaper for it than searching is
    // for the document.
    //
    // descendants() is every node under this one, for the per-node teardown
    // state the runtime hangs off elements. scopesIn() is the scope IDS in the
    // subtree, this node included -- ids and not nodes, because the only thing
    // done with them is a lookup in window.stx._scopes.
    descendants: function(node) {
      var out = [];
      if (!node || !node.querySelectorAll) return out;
      var all = node.querySelectorAll('*');
      for (var i = 0; i < all.length; i++) out.push(all[i]);
      return out;
    },
    scopesIn: function(node) {
      var ids = [];
      if (!node) return ids;
      var own = node.getAttribute && node.getAttribute('data-stx-scope');
      if (own) ids.push(own);
      if (node.querySelectorAll) {
        var matches = node.querySelectorAll('[data-stx-scope]');
        for (var i = 0; i < matches.length; i++) {
          var id = matches[i].getAttribute('data-stx-scope');
          if (id) ids.push(id);
        }
      }
      return ids;
    }
  };
`
}

export const SIGNALS_HOST_RUNTIME = signalsHostRuntime()
