/** Component authoring composables used by the generated client runtime. */
export function signalsAuthoringRuntime(createModelSignalSource: string, include?: ReadonlySet<string>): string {
  const has = (name: string): boolean => !include || include.has(name)
  const hasUseId = has('useId')
  const hasUseModel = has('useModel')
  const hasUseReactiveProp = has('useReactiveProp') || hasUseModel
  const hasUseEventListener = has('useEventListener')
  return `${hasUseId ? `  var __stxGeneratedIdCounter = 0;

  // Stable, scope-aware DOM ids for component authoring. A component setup
  // runs with window.__STX_CURRENT_ELEMENT__ pointing at its compiled root, so
  // scope id identifies the owner, but a repeated component can still carry
  // its template id during setup. A runtime counter separates those instances
  // as well as multiple useId() calls within the same component.
  function useId(prefix) {
    var normalizedPrefix = String(prefix || 'stx')
      .trim()
      .replace(/[^a-zA-Z0-9_-]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'stx';
    var root = window.__STX_CURRENT_ELEMENT__;
    var id = ++__stxGeneratedIdCounter;
    if (root && root.getAttribute) {
      var scopeId = root.getAttribute('data-stx-scope') || root.getAttribute('data-stx') || '';
      if (scopeId) {
        return normalizedPrefix + '-' + String(scopeId).replace(/[^a-zA-Z0-9_-]+/g, '-') + '-' + id;
      }
    }
    return normalizedPrefix + '-' + id;
  }` : ''}
${hasUseModel ? `
  var createModelSignal = ${createModelSignalSource};
  function useModel(name, options) {
    if (typeof name !== 'string') { options = name || {}; name = 'modelValue'; }
    options = options || {};
    var source = useReactiveProp(name, options.default, { parse: options.parse });
    var modifierName = name === 'modelValue' ? 'modelModifiers' : name + 'Modifiers';
    var modifiers = useReactiveProp(modifierName, {});
    var emit = window.stx.defineEmits(['update:' + name]);
    return createModelSignal(source, function() { return modifiers() || {}; },
      function(value) { emit('update:' + name, value); }, options, onDestroy, onMount);
  }` : ''}
${hasUseReactiveProp ? `
  // Reactive prop binding. Bridges the gap between a parent's clientReactive
  // attribute (e.g. :open="modalOpen()" on a component) and the component's
  // internal state. Returns a signal whose value tracks the named attribute
  // on the component's root element — when the parent's expression changes
  // and bindAttr updates the attribute, a MutationObserver on the root
  // forwards the change into this signal. See stacksjs/stx#1704.
  //
  // Parse heuristic (override via opts.parse for typed props):
  //   - empty string or "true" → true
  //   - "false" → false
  //   - numeric-looking → Number
  //   - otherwise → original string
  //
  // The signal is one-way (parent → child). For two-way binding, components
  // still emit events (@input / @change / @close) and the parent
  // updates its source signal. The signal's own .set() won't propagate back
  // through the attribute by design; that prevents observer feedback loops.
  var __stxPM = Object.create(null);
  function _stxPropMeta(name) {
    var e = __stxPM[name];
    if (!e) {
      var k = __stxKebab(name), l = name.toLowerCase(), a = [name];
      if (k !== name) a.push(k);
      if (l !== name && l !== k) a.push(l);
      e = __stxPM[name] = { k: k, l: l, c: __stxCamel(name), a: a };
    }
    return e;
  }
  function _stxParseProp(v, defaultValue) {
    if (typeof defaultValue === 'string') return v == null ? '' : String(v);
    if (typeof defaultValue === 'boolean') return v === '' || v === 'true' ? true : (v === 'false' || v == null ? false : Boolean(v));
    if (v === '' || v === 'true') return true;
    if (v === 'false') return false;
    if (typeof v === 'string' && (v.charCodeAt(0) === 91 || v.charCodeAt(0) === 123)) { try { return JSON.parse(v); } catch (e) {} }
    return v != null && v !== '' && !isNaN(Number(v)) ? Number(v) : (typeof defaultValue === 'number' ? defaultValue : v);
  }
  function _stxReadAttr(root, attributeNames) {
    if (root && root.hasAttribute) {
      for (var i = 0; i < attributeNames.length; i++) {
        var candidate = attributeNames[i];
        if (root.hasAttribute(candidate)) return { has: true, raw: root.getAttribute(candidate) };
      }
    }
    return { has: false, raw: null };
  }
  function _stxTakeDirect(d, target, fb) { for (var k in d) if (d[k] === target) delete d[k]; return target.missing ? fb : target.value; }

  function useReactiveProp(name, defaultValue, opts) {
    opts = opts || {};
    var parse = opts.parse || function(v) { return _stxParseProp(v, defaultValue); };
    var root = window.__STX_CURRENT_ELEMENT__, meta = _stxPropMeta(name), attributeNames = meta.a, sv = defaultValue;
    if (root && root.getAttribute) {
      var sp = root.getAttribute('data-stx-props');
      if (sp) {
        try {
          var cached = root.__stx_pp, pp = cached && cached[0] === sp ? cached[1] : (root.__stx_pp = [sp, __stxParsedProps(sp)])[1];
          if (Object.prototype.hasOwnProperty.call(pp, name)) sv = pp[name];
          else if (Object.prototype.hasOwnProperty.call(pp, meta.c)) sv = pp[meta.c];
          if (sv && typeof sv === 'object' && sv !== defaultValue) sv = JSON.parse(JSON.stringify(sv));
        } catch (e) {}
      }
    }
    var fb = typeof sv === 'string' && (opts.parse || typeof defaultValue !== 'string') ? parse(sv) : sv;
    var init, lastRaw = null, ia = _stxReadAttr(root, attributeNames), idv = root && root.__stx_direct_prop_values, id = idv && (idv[name] || idv[meta.k] || idv[meta.l]);
    if (id && id.raw === ia.raw) { lastRaw = ia.raw; init = _stxTakeDirect(idv, id, fb); }
    else if (ia.has) { lastRaw = ia.raw; init = parse(lastRaw); }
    else init = fb;
    var s = state(init);
    s.__stx_resetProp = function() { lastRaw = _stxReadAttr(root, attributeNames).raw; s.set(fb); };
    s.__stx_syncAttr = function(raw) { lastRaw = raw; };
    if (!root) return s;
    var ps = root.__stx_reactive_prop_signals || (root.__stx_reactive_prop_signals = {});
    function reg() { ps[name] = ps[meta.k] = ps[meta.l] = s; }
    reg();
    function sync() {
      var a = _stxReadAttr(root, attributeNames), raw = a.raw, dv = root.__stx_direct_prop_values, d = dv && (dv[name] || dv[meta.k] || dv[meta.l]);
      if (raw === lastRaw && !(d && d.raw === raw)) return;
      lastRaw = raw;
      var next = d && d.raw === raw ? _stxTakeDirect(dv, d, fb) : a.has ? parse(raw) : fb;
      if (next !== s()) s.set(next);
    }
    var connected = true, stopObserving = stxHost.observeAttributes(root, attributeNames, sync);
    onMount(function() { if (connected) return; connected = true; reg(); stopObserving = stxHost.observeAttributes(root, attributeNames, sync); sync(); });
    onDestroy(function() { connected = false; stopObserving(); for (var i = 0; i < attributeNames.length; i++) if (ps[attributeNames[i]] === s) delete ps[attributeNames[i]]; });
    return s;
  }` : ''}
${hasUseEventListener ? `
  function useEventListener(event, handler, options) {
    var target = (options && options.target) || window;
    if (typeof target === 'string') target = document.querySelector(target);
    if (!target) return;
    var opts = { capture: options && options.capture, passive: options && options.passive, once: options && options.once };
    target.addEventListener(event, handler, opts);
    onDestroy(function() { target.removeEventListener(event, handler, opts); });
  }` : ''}
`
}
