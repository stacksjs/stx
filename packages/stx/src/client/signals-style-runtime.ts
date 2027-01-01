/** Reactive style binding for the generated client runtime. */
export const SIGNALS_STYLE_RUNTIME = `  function bindStyle(el, expr, passedScope = componentScope, isVisible) {
    const capturedScope = layerTemplateScopes(globalHelpers, passedScope, (findElementScope(el) || {}));
    const boundEval = __stxMakeBoundEval(capturedScope, expr, el, '[STX] Style expression error:', {});
    effect(() => {
      if (isVisible && !isVisible()) return;
      let value;
      if (boundEval) value = boundEval();
      else {
        try {
          const unwrapScope = createExpressionAutoUnwrapProxy(capturedScope, expr);
          const fn = __stxCompileScoped(unwrapScope, [], 'return ' + expr);
          value = fn(...__stxArgs(fn, unwrapScope));
        }
        catch (e1) {
          try {
            const fn2 = __stxCompileScoped(capturedScope, [], 'return ' + expr);
            value = fn2(...__stxArgs(fn2, capturedScope));
          }
          catch (e2) {
            reportUnknownBinding(e2, expr, capturedScope, el);
            if (!(e2 instanceof ReferenceError) && !(e2 instanceof TypeError)) console.warn('[STX] Style expression error:', expr, e2);
            value = {};
          }
        }
      }
      stxHost.setStyle(el, value, true);
    });
  }
`
