/** Reactive visibility binding for the generated client runtime. */
export const SIGNALS_SHOW_RUNTIME = `  function bindShow(el, expr, passedScope = componentScope, attrName = '@show') {
    if (el.__stx_show_bound) return;
    el.__stx_show_bound = true;
    const capturedScope = layerTemplateScopes(globalHelpers, passedScope, (findElementScope(el) || {}));
    const directSignal = capturedScope[expr];
    if (directSignal && directSignal._isSignal) {
      effect(() => { stxHost.setVisible(el, !!directSignal()); });
    } else {
      const boundEval = __stxMakeBoundEval(capturedScope, expr, el, '[STX] Show expression error:', false);
      effect(() => {
        var value;
        if (boundEval) value = boundEval();
        else {
          try {
            var fn = __stxCompileScoped(capturedScope, [], 'return ' + expr);
            value = fn(...__stxArgs(fn, createExpressionAutoUnwrapProxy(capturedScope, expr)));
          } catch (e1) {
            try {
              var fn2 = __stxCompileScoped(capturedScope, [], 'return ' + expr);
              value = fn2(...__stxArgs(fn2, capturedScope));
            } catch (e2) {
              reportUnknownBinding(e2, expr, capturedScope, el);
              if (!(e2 instanceof ReferenceError) && !(e2 instanceof TypeError)) console.warn('[STX] Show expression error:', expr, e2);
              value = false;
            }
          }
        }
        var wasVisible = stxHost.setVisible(el, !!value);
        if (value && !wasVisible) el.__stx_shown_at = performance.now();
      });
    }
    el.removeAttribute(attrName);
  }
`
