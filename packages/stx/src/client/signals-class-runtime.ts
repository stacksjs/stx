/** Reactive class binding for the generated client runtime. */
export const SIGNALS_CLASS_RUNTIME = `  function bindClass(el, expr, passedScope = componentScope, isVisible) {
    const originalClasses = el.getAttribute('class') || '';
    const capturedScope = layerTemplateScopes(globalHelpers, passedScope, (findElementScope(el) || {}));

    // Pre-compile — only the names the expression mentions (see
    // __stxCompileScoped: reading every signal subscribed the class binding to
    // every signal on the page), and only valid JS identifiers. The names come
    // from the expression, never from enumerating the scope: a page scope holds
    // hundreds, and listing them cost more than the rest of the row.
    const safeKeys = __stxNamesIn(expr).filter(k => Object.prototype.propertyIsEnumerable.call(capturedScope, k) && /^[a-zA-Z_$][a-zA-Z0-9_$]*$/.test(k));
    let fn;
    try {
      fn = __stxCompile(safeKeys, 'return ' + expr);
    } catch (e) {
      console.warn('[STX] bindClass compile error:', expr, e);
      return;
    }

    effect(() => {
      if (isVisible && !isVisible()) return;
      // Subscribe to signals by reading them, establishing reactive deps.
      // But pass RAW scope values to the fn so call-expressions like
      // activeTab() === 'overview' work — if we passed unwrapped values,
      // the fn would try to invoke a primitive and throw.
      for (let i = 0; i < safeKeys.length; i++) {
        const v = capturedScope[safeKeys[i]];
        if (v && typeof v === 'function' && (v._isSignal || v._isDerived)) {
          v();
        }
      }

      let value;
      try {
        // First pass: auto-unwrap proxy — handles expressions that read
        // signals as primitives (e.g. { 'active': count > 5 } where count
        // is a signal).
        const unwrapScope = createExpressionAutoUnwrapProxy(capturedScope, expr);
        value = fn.apply(null, safeKeys.map(k => unwrapScope[k]));
      } catch (e1) {
        // Retry with raw scope — handles call-expressions like activeTab()
        // that need the signal function to remain callable.
        try {
          value = fn.apply(null, safeKeys.map(k => capturedScope[k]));
        } catch (e2) {
          reportUnknownBinding(e2, expr, capturedScope, el);
          if (!(e2 instanceof ReferenceError) && !(e2 instanceof TypeError)) console.warn('[STX] Class expression error:', expr, e2);
          value = '';
        }
      }
      // The static list and the bound value, each class once: a bound class
      // that is also static was written twice (class="flex hidden hidden").
      const joinClasses = (bound) => {
        const seen = Object.create(null);
        return (originalClasses + ' ' + bound).split(/\\s+/).filter(cls => cls && !seen[cls] && (seen[cls] = true)).join(' ');
      };
      if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
        // Object form { "cls-a cls-b": cond } — keys may contain multiple
        // whitespace-separated classes; classList.add/remove can't accept
        // those as a single token (throws DOMException), so split each key.
        // Remove falsy classes BEFORE adding truthy classes so overlapping keys
        // (e.g. { 'foo bar a': true, 'foo bar b': false }) keep shared truthy tokens.
        const keys = Object.keys(value);
        keys.forEach(cls => {
          if (!value[cls]) cls.split(/\\s+/).filter(Boolean).forEach(t => el.classList.remove(t));
        });
        keys.forEach(cls => {
          if (value[cls]) cls.split(/\\s+/).filter(Boolean).forEach(t => el.classList.add(t));
        });
      }
else if (Array.isArray(value)) {
        var _clsArr = joinClasses(value.filter(Boolean).join(' '));
        if (typeof el.className === 'string') el.className = _clsArr; else el.setAttribute('class', _clsArr);
      }
else {
        var _clsStr = joinClasses(value || '');
        if (typeof el.className === 'string') el.className = _clsStr; else el.setAttribute('class', _clsStr);
      }
    });
  }
`
