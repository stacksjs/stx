/** Alert and confirm dialog helpers used by the generated client runtime. */
export function signalsDialogRuntime(opts: { alert?: boolean, confirm?: boolean } = {}): string {
  const alert = opts.alert ?? true
  const confirm = opts.confirm ?? true
  if (!alert && !confirm) return ''
  return `  // ── Alert & Confirm dialogs ─────────────────────────────────────
  // Styled replacements for window.alert() and window.confirm().
  // Both return Promises and render into a temporary modal overlay.

  var _dialogId = 0;

  // Modality - the scroll lock, the inert page behind, the one Escape and the
  // one Tab trap - comes from the overlay stack above, which these dialogs
  // share with every other overlay on the page (#1998, stacksjs/stx#2057).

  /** Dialogs animate unless the reader asked them not to (#1998 item 5). */
  function _dialogReducedMotion() {
    try {
      return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    }
    catch (_e) {
      return false;
    }
  }
  /**
   * A page can open its own window with showModal(). The browser then keeps
   * everything outside that window behind it and unclickable, whatever the
   * z-index, so a dialog opened from there has to be a modal window too.
   */
  function _dialogOverModal() {
    try {
      return typeof HTMLDialogElement !== 'undefined' && !!document.querySelector('dialog:modal');
    }
    catch (_e) {
      return false;
    }
  }
  function _dialogIcon(type) {
    var k = _uiColors[type] ? type : 'info';
    return _uiSvg(24, _uiColors[k], _uiPaths[k]);
  }

  function _dlgHover(btn, prop, a, z) {
    btn.onmouseover = function() { btn.style[prop] = a; };
    btn.onmouseout = function() { btn.style[prop] = z; };
  }
  function _dlgEl(tag, css, id, text) {
    var d = document.createElement(tag);
    if (css) d.style.cssText = css;
    if (id) d.id = id;
    if (text != null) d.textContent = text;
    return d;
  }
  function _createDialog(message, options, isConfirm) {
    isConfirm = ${alert && confirm ? 'isConfirm' : confirm ? 'true' : 'false'};
    var opts = options || {};
    var type = opts.type || (isConfirm ? 'question' : 'info');
    var title = opts.title || '';
    var confirmText = opts.confirmText || 'OK';
    var cancelText = opts.cancelText || 'Cancel';
    var id = 'stx-dialog-' + (++_dialogId);
    // Resolve dark from what the APP decided, not only from the OS. stx's own
    // color-mode boot writes a class (default 'dark') and/or an attribute
    // (e.g. data-theme) onto <html>, so an app pinned to light on a dark OS used
    // to get a dark dialog over a light page. An explicit opts.dark wins over
    // both, and the media query stays as the last resort. See #1875.
    var isDark = _resolveDark(opts.dark);
    var bg = isDark ? '#1f2937' : '#ffffff';
    var textColor = isDark ? '#f3f4f6' : '#1f2937';
    var subColor = isDark ? '#9ca3af' : '#6b7280';
    var icon = _dialogIcon(type);

    return new Promise(function(resolve) {
      // Inline transitions cannot be reached by a stylesheet media query, so the
      // preference is read here instead (#1998 item 5). One matchMedia probe
      // rather than usePreferredReducedMotion(): that returns a signal with a
      // change listener, and an imperative dialog that reads the value once at
      // open time would leak one listener per call.
      var still = _dialogReducedMotion();
      var fade = still ? '' : 'transition:opacity 0.2s ease;';
      var scale = still ? '' : 'transition:transform 0.2s ease;';

      var modal = _dialogOverModal();
      var backdrop = _dlgEl(modal ? 'dialog' : 'div', (modal ? 'width:100%;height:100%;max-width:none;max-height:none;margin:0;padding:0;border:0;outline:0;' : '') + 'position:fixed;inset:0;z-index:999999;display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,0.5);backdrop-filter:blur(2px);opacity:' + (still ? '1' : '0') + ';' + fade + 'font-family:system-ui,-apple-system,sans-serif', id);
      backdrop.setAttribute('role', 'alertdialog');
      backdrop.setAttribute('aria-modal', 'true');

      var panel = _dlgEl('div', 'max-width:24rem;width:calc(100% - 2rem);border-radius:0.75rem;padding:1.5rem;background:' + bg + ';color:' + textColor + ';box-shadow:0 20px 60px rgba(0,0,0,0.3);transform:scale(' + (still ? '1' : '0.95') + ');' + scale + 'text-align:center');

      var iconDiv = _dlgEl('div', 'display:flex;justify-content:center;margin-bottom:1rem');
      iconDiv.innerHTML = icon;
      panel.appendChild(iconDiv);

      if (title) {
        var titleEl = _dlgEl('h3', 'margin:0 0 0.5rem;font-size:1.125rem;font-weight:600', id + '-title', title);
        panel.appendChild(titleEl);
        // role=alertdialog was announced with no accessible name at all.
        backdrop.setAttribute('aria-labelledby', titleEl.id);
      }

      var msgEl = _dlgEl('p', 'margin:0 0 1.25rem;font-size:0.875rem;line-height:1.5;color:' + subColor, id + '-message', message);
      panel.appendChild(msgEl);
      backdrop.setAttribute('aria-describedby', msgEl.id);
      if (!title)
        backdrop.setAttribute('aria-label', message);

      var btnRow = _dlgEl('div', 'display:flex;gap:0.75rem;justify-content:center');
      var btnBase = 'padding:0.5rem 1.25rem;border-radius:0.5rem;font-size:0.875rem;font-weight:500;cursor:pointer;';

      // Captured before the dialog steals focus, so it can be handed back on
      // close. Without this a keyboard or screen-reader user is dropped at the
      // top of the document every time a dialog closes.
      var previouslyFocused = document.activeElement;
      var closed = false;

      function cleanup(result) {
        // Guarded: the escape handler used to be able to fire after a button had
        // already closed the dialog, because the listener outlived it.
        if (closed) return;
        closed = true;

        // The fade is 200ms and resolve() is immediate, so for those 200ms a
        // full-viewport element at z-index 999999 was still hit-testing at the
        // centre of the screen - after the caller's await had already returned
        // (#1998 item 6). Fading out is right; swallowing clicks is not.
        backdrop.style.pointerEvents = 'none';
        backdrop.style.opacity = '0';
        if (!still) panel.style.transform = 'scale(0.95)';
        // A modal window holds the rest of the page inert until it closes, so it
        // cannot stay to fade.
        if (modal) {
          backdrop.close();
          backdrop.remove();
        }
        else {
          setTimeout(function() { backdrop.remove(); }, still ? 0 : 200);
        }

        // Out of the stack BEFORE resolving, so a caller that opens another
        // dialog the moment this one answers does not land under a backdrop
        // that is still fading. That also unlocks the page and clears inert
        // when this was the last overlay, hands modality back to the one
        // underneath when it was not, and gives focus back to the opener.
        overlays.close(id);
        resolve(result);
      }

      // Declared out here rather than inside the branch: the focus decision
      // below needs to know whether a Cancel button exists at all.
      var cancelBtn = null;
      ${confirm ? `if (isConfirm) {
        cancelBtn = _dlgEl('button', btnBase + 'border:1px solid ' + (isDark ? '#374151' : '#d1d5db') + ';background:transparent;color:' + textColor + ';transition:background 0.15s', '', cancelText);
        _dlgHover(cancelBtn, 'background', isDark ? '#374151' : '#f3f4f6', 'transparent');
        cancelBtn.onclick = function() { cleanup(false); };
        btnRow.appendChild(cancelBtn);
      }` : ''}

      var btnColor = type === 'error' ? '#dc2626' : type === 'warning' ? '#d97706' : '#5672cd';
      var okBtn = _dlgEl('button', btnBase + 'border:none;background:' + btnColor + ';color:#fff;transition:opacity 0.15s', '', confirmText);
      _dlgHover(okBtn, 'opacity', '0.9', '1');
      okBtn.onclick = function() { cleanup(isConfirm ? true : undefined); };
      btnRow.appendChild(okBtn);

      panel.appendChild(btnRow);
      backdrop.appendChild(panel);
      document.body.appendChild(backdrop);
      if (modal) {
        // Escape is answered by the overlay stack below, once.
        backdrop.oncancel = function(e) { e.preventDefault(); cleanup(isConfirm ? false : undefined); };
        backdrop.showModal();
      }

      // Animate in
      if (!still) {
        void backdrop.offsetHeight;
        backdrop.style.opacity = '1';
        panel.style.transform = 'scale(1)';
      }


      /*
       * Initial focus, which was an unconditional okBtn.focus() (#1998 item 3).
       *
       * type: 'error' already paints that button red, so the API knows the
       * action is destructive - and still handed it the keyboard, where a stray
       * Enter or Space confirmed the delete. An error-type confirm now defaults
       * to Cancel, and defaultFocus overrides either way.
       *
       * An alert has only one button, so it keeps it: there is nothing
       * destructive to land on and focus has to go somewhere inside the trap.
       */
      var focusTarget = okBtn;
      if (isConfirm && cancelBtn) {
        var want = opts.defaultFocus;
        if (want === 'cancel' || (!want && type === 'error')) focusTarget = cancelBtn;
      }

      // Onto the overlay stack, which locks the page, makes it inert behind
      // this backdrop, traps Tab inside the panel and answers Escape for
      // whichever dialog is on top - so one Escape answers one dialog
      // (#1998 item 4) and a component Dialog underneath stays open.
      overlays.open(id, {
        panel: panel,
        root: backdrop,
        initialFocus: focusTarget,
        opener: previouslyFocused,
        onEscape: function() { cleanup(isConfirm ? false : undefined); }
      });
    });
  }

${alert ? `  function stxAlert(message, options) {
    return _createDialog(message, options, false);
  }` : ''}
${confirm ? `  function stxConfirm(message, options) {
    return _createDialog(message, options, true);
  }` : ''}
`;
}

export const SIGNALS_DIALOG_RUNTIME = signalsDialogRuntime()
