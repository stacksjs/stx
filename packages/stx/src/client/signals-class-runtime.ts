/** Reactive class binding for the generated client runtime. */
export const SIGNALS_CLASS_RUNTIME = `  function bindClass(el, expr, passedScope = componentScope, isVisible) {
    const originalClasses = el.getAttribute('class') || '';
    const capturedScope = layerTemplateScopes(globalHelpers, passedScope, (findElementScope(el) || {}));
    const boundEval = typeof __stxMakeBoundEval === 'function' ? __stxMakeBoundEval(capturedScope, expr, el, '[STX] Class expression error:', '', false, false, true) : null;
    let safeKeys, fn;
    if (!boundEval) {
      safeKeys = __stxNamesIn(expr).filter(k => Object.prototype.propertyIsEnumerable.call(capturedScope, k) && /^[a-zA-Z_$][a-zA-Z0-9_$]*$/.test(k));
      try { fn = __stxCompile(safeKeys, 'return ' + expr); }
      catch (e) { console.warn('[STX] bindClass compile error:', expr, e); return; }
    }
    const joinClasses = (bound) => {
      if (!bound) return originalClasses;
      if (!originalClasses) return bound;
      const seen = Object.create(null);
      return (originalClasses + ' ' + bound).split(/\\s+/).filter(cls => cls && !seen[cls] && (seen[cls] = true)).join(' ');
    };

    effect(() => {
      if (isVisible && !isVisible()) return;
      let value;
      if (boundEval) value = boundEval();
      else {
        for (let i = 0; i < safeKeys.length; i++) {
          const v = capturedScope[safeKeys[i]];
          if (v && typeof v === 'function' && (v._isSignal || v._isDerived)) v();
        }
        try { const unwrapScope = createExpressionAutoUnwrapProxy(capturedScope, expr); value = fn.apply(null, safeKeys.map(k => unwrapScope[k])); }
        catch (e1) {
          try { value = fn.apply(null, safeKeys.map(k => capturedScope[k])); }
          catch (e2) { reportUnknownBinding(e2, expr, capturedScope, el); if (!(e2 instanceof ReferenceError) && !(e2 instanceof TypeError)) console.warn('[STX] Class expression error:', expr, e2); value = ''; }
        }
      }
      if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
        const keys = Object.keys(value);
        keys.forEach(cls => {
          if (!value[cls]) cls.split(/\\s+/).filter(Boolean).forEach(t => el.classList.remove(t));
        });
        keys.forEach(cls => {
          if (value[cls]) cls.split(/\\s+/).filter(Boolean).forEach(t => el.classList.add(t));
        });
      }
      else {
        var _cls = joinClasses(Array.isArray(value) ? value.filter(Boolean).join(' ') : (value || ''));
        if (typeof el.className === 'string') el.className = _cls; else el.setAttribute('class', _cls);
      }
    });
  }
`
