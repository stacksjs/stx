/** Cached expression compilation helpers for the generated client runtime. */
export const SIGNALS_EXPRESSION_COMPILER_RUNTIME = `  // Compiled expression functions, by parameter list and body. A binding was
  // compiled with new Function on every evaluation: a page with a few hundred
  // names in scope rebuilt a function of a few hundred parameters for every
  // binding of every row, every time a row re-rendered. Opening a 386-message
  // conversation took seven seconds in WebKit, the window frozen meanwhile.
  // A Function built this way closes over nothing, so one can be reused.
  const __stxCompiled = new Map();
  function __stxRunCompiled(entry, scope, args, receiver) {
    if (!entry) throw new Error('[stx:csp] Missing precompiled expression; compile the template before hydration');
    var frame = new Proxy(scope, {
      get: function(target, name) { return name in target ? target[name] : entry.globals[name].get(); },
      set: function(target, name, value) {
        if (name in target) target[name] = value;
        else entry.globals[name].set(value);
        return true;
      }
    });
    return entry.run.call(receiver, frame, args, function(name) {
      return name in scope ? typeof scope[name] : entry.globals[name].type();
    });
  }
  function __stxCompiledHandler(expression, scope, event, names, assignment) {
    var values = Object.create(null);
    names.forEach(function(name) {
      var value = scope[name];
      values[name] = isSigFn(value)
        && (assignment || value._isStxLoopItem || (!expressionCallsSignal(expression, name) && !expressionUsesSignalApi(expression, name))) ? value() : value;
    });
    values.$event = event;
    var compiledHandler = window.__STX_CSP__.expressions[expression];
    var result = compiledHandler || window.__STX_CSP__.strict
      ? __stxRunCompiled(compiledHandler, values, [scope, event], window)
      : (new Function('__v__', 'with(__v__){' + expression + '}'))(values);
    if (assignment) names.forEach(function(name) {
      var signal = scope[name];
      if (signal && signal._isSignal && values[name] !== signal()) signal.set(values[name]);
    });
    return result;
  }
  function __stxRunCspEntry(key, scope, args, receiver) {
    var entry = window.__STX_CSP__ && window.__STX_CSP__.expressions[key];
    if (!entry && (!window.__STX_CSP__ || !window.__STX_CSP__.strict)) {
      if (key.indexOf('event:') === 0) return (new Function('$event', '$el', key.slice(6))).apply(receiver, args || []);
      if (key.indexOf('reactive:') === 0) return (new Function('$event', '$el', 'with(this){' + key.slice(9) + ';}')).apply(receiver, args || []);
      return (new Function('$el', key)).apply(receiver, args || []);
    }
    return __stxRunCompiled(entry, scope, args || [], receiver);
  }
  window.__STX_CSP_RUN__ = __stxRunCspEntry;
  if (window.__STX_CSP__) window.__STX_CSP__.run = __stxRunCspEntry;
  function reportUnknownBinding(error, expression, scope, node) {
    // Native setup names are final by hydration. Undefined values and async
    // object paths are not missing identifiers; the host distinguishes them.
    try {
      if (stxHost.reportBindingError) stxHost.reportBindingError(error, expression, scope, node);
    }
    catch (diagnosticError) { /* Diagnostics must never break a binding. */ }
  }
  function __stxCompile(params, body) {
    const csp = window.__STX_CSP__;
    const key = (csp ? 'csp:' : '') + params.join(',') + '\\x01' + body;
    let fn = __stxCompiled.get(key);
    if (!fn) {
      if (csp) {
        const entry = csp.expressions[body];
        if (entry) {
          fn = function() {
            'use strict';
            var values = Object.create(null);
            for (var i = 0; i < params.length; i++) values[params[i]] = arguments[i];
            return __stxRunCompiled(entry, values, arguments, this);
          };
        }
        else if (csp.strict) throw new Error('[stx:csp] Uncompiled binding: ' + body);
        else fn = new Function(...params, body);
      }
      else fn = new Function(...params, body);
      // Bounded: expressions are finite per page, but SPA navigation adds more.
      if (__stxCompiled.size >= 5000) __stxCompiled.clear();
      __stxCompiled.set(key, fn);
    }
    return fn;
  }

  // The names an expression mentions, by its text.
  const __stxIdentifiers = new Map();
  function __stxNamesIn(body) {
    let names = __stxIdentifiers.get(body);
    if (!names) {
      names = Array.from(new Set(body.match(/[A-Za-z_$][\\w$]*/g) || []));
      if (__stxIdentifiers.size >= 5000) __stxIdentifiers.clear();
      __stxIdentifiers.set(body, names);
    }
    return names;
  }

  // Compile an expression over just the names in scope it mentions.
  //
  // It was compiled over every name in scope and called with every value,
  // read through the auto-unwrap proxy. Reading a signal subscribes the
  // running effect, so every binding depended on every signal on the page:
  // changing one unrelated value re-ran every binding of every row. The proxy
  // also tested each signal against the expression with fresh regexes. Now an
  // expression sees, reads and subscribes to what it names; a mention inside
  // a string only widens that, never narrows it.
  function __stxCompileScoped(scope, extraParams, body) {
    const keys = [];
    const names = __stxNamesIn(body);
    // A layered view answers from its layers directly: through the proxy,
    // each name cost a trap and a fresh property descriptor.
    const own = __stxOwnOf.get(__stxUnwrapTargetOf.get(scope) || scope);
    for (let i = 0; i < names.length; i++) {
      if (own !== undefined ? __stxLayerOf(own, names[i]) !== null : Object.prototype.propertyIsEnumerable.call(scope, names[i])) keys.push(names[i]);
    }
    const fn = __stxCompile(extraParams.length ? keys.concat(extraParams) : keys, body);
    // The cache keys on the parameter list, so a function always has these keys.
    fn.__stxKeys = keys;
    return fn;
  }

  function __stxArgs(fn, scope) {
    const keys = fn.__stxKeys;
    const args = new Array(keys.length);
    for (let i = 0; i < keys.length; i++) args[i] = scope[keys[i]];
    return args;
  }

  function isSigFn(v) { return v && typeof v === 'function' && (v._isSignal || v._isDerived); }
  function _stxReportErr(e, expr, scope, el, label, audit) {
    reportUnknownBinding(e, expr, scope, el);
    if (!(e instanceof ReferenceError) && !(e instanceof TypeError)) console.warn(label, expr, e);
    else if (audit) noteExprFailure(expr, e);
  }
  var __STX_DIRECT_SIG_RE = /^(!?)\\s*([A-Za-z_$][\\w$]*)\\s*(?:\\(\\s*\\))?$/;
  function __stxMakeBoundEval(scope, expr, el, label, fallback, audit, unwrapResult, subscribeAll) {
    var m = !subscribeAll && typeof expr === 'string' && __STX_DIRECT_SIG_RE.exec(expr.trim()), s = m && scope[m[2]], run;
    if (isSigFn(s) && !s._isStxLoopItem) {
      run = m[1] ? function() { return !s(); } : s;
    } else {
      var own = !window.__STX_CSP__ && __stxOwnOf.get(scope);
      if (!own || own[__STX_HIDDEN] !== undefined) return null;
      var body = 'return (' + expr + ')', names = __stxNamesIn(body), keys = [], layers = [], uses = [], fn;
      for (var i = 0; i < names.length; i++) {
        var l = __stxLayerOf(own, names[i]);
        if (l !== null) { keys.push(names[i]); layers.push(l); uses.push(expressionSignalUse(expr, names[i])); }
      }
      try { fn = __stxCompile(keys, body); } catch (e) { return null; }
      var len = keys.length, sh = null;
      run = function() {
        var args = new Array(len);
        for (var i = 0; i < len; i++) {
          var v = layers[i][keys[i]];
          if (isSigFn(v)) {
            if (subscribeAll) v();
            args[i] = v._isStxLoopItem || uses[i] === 0 ? v() : uses[i] === 1 || expressionKeepsSignal(expr, keys[i], v) ? v : v();
          } else args[i] = v && typeof v === 'object' && v._isStxStore ? new Proxy(v, sh || (sh = new StxAutoUnwrapHandler(null, expr))) : v;
        }
        try { return fn.apply(null, args); }
        catch (e1) {
          for (var j = 0; j < len; j++) args[j] = layers[j][keys[j]];
          return fn.apply(null, args);
        }
      };
    }
    return function() {
      try {
        var v = run();
        if (unwrapResult && isSigFn(v)) v = v();
        if (audit) noteExprSuccess(expr);
        return v;
      } catch (e) { _stxReportErr(e, expr, scope, el, label, audit); return fallback; }
    };
  }
`
