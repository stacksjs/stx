/** Toast notification helpers used by the generated client runtime. */
export const SIGNALS_TOAST_RUNTIME = `  // ==========================================================================
  // Toast notification system
  // ==========================================================================

  var _toastId = 0;
  var _toastIcons = {
    success: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#16a34a" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="M9 12l2 2 4-4"/></svg>',
    error: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#dc2626" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="15" y1="9" x2="9" y2="15"/><line x1="9" y1="9" x2="15" y2="15"/></svg>',
    info: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#2563eb" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/></svg>',
    warning: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#d97706" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>'
  };
  var _toastColors = {
    success: '#16a34a',
    error: '#dc2626',
    info: '#2563eb',
    warning: '#d97706'
  };

  /*
   * The outlet, moved to document.body the first time it is used. A <ToastOutlet>
   * written inside page content would otherwise be replaced, with every toast
   * in it, by the next router fragment swap (stacksjs/stx#2328). A second
   * outlet arriving with a new page defers to the one already on document.body.
   */
  var _toastOutlet = null;
  function _getToastContainer() {
    var all = document.querySelectorAll('#stx-toast-container');
    var container = _toastOutlet && _toastOutlet.isConnected ? _toastOutlet : null;
    for (var i = 0; !container && i < all.length; i++) {
      if (all[i].parentNode === document.body) container = all[i];
    }
    if (!container) container = all[0] || null;
    if (!container) return null;
    for (var j = 0; j < all.length; j++) {
      if (all[j] !== container) {
        var nextLabel = all[j].getAttribute('data-stx-toast-dismiss-label');
        if (nextLabel) container.setAttribute('data-stx-toast-dismiss-label', nextLabel);
        if (all[j].parentNode) all[j].parentNode.removeChild(all[j]);
      }
    }
    if (container.parentNode !== document.body && document.body) document.body.appendChild(container);
    _toastOutlet = container;
    return container;
  }

  function _getToastAnimClass(container) {
    if (!container) return { inAnim: 'stx-toast-in', outAnim: 'stx-toast-out' };
    var pos = container.getAttribute('data-stx-toast-position') || 'top-right';
    if (pos.indexOf('left') !== -1) return { inAnim: 'stx-toast-in-left', outAnim: 'stx-toast-out-left' };
    if (pos.indexOf('center') !== -1) return { inAnim: 'stx-toast-in-center', outAnim: 'stx-toast-out-center' };
    return { inAnim: 'stx-toast-in', outAnim: 'stx-toast-out' };
  }

  function removeToast(id) {
    var el = document.getElementById('stx-toast-' + id);
    if (!el || el.__stxToastRemoving) return;
    el.__stxToastRemoving = true;
    el.setAttribute('data-stx-toast-exiting', '');
    if (el.__stxToastDispose) el.__stxToastDispose();
    var hadFocus = el.contains(document.activeElement);
    var opener = el.__stxToastOpener;
    el.inert = true;
    if (hadFocus && opener && opener.isConnected && typeof opener.focus === 'function') opener.focus();
    var container = _getToastContainer();
    var anims = _getToastAnimClass(container);
    el.style.animation = anims.outAnim + ' 0.3s ease forwards';
    setTimeout(function() {
      if (el.parentNode) el.parentNode.removeChild(el);
    }, 300);
  }

  /*
   * Is the APP in dark mode, not just the OS?
   *
   * stx's own color-mode boot writes a class (default 'dark') and/or an
   * attribute (data-theme / data-color-mode) onto <html>, so an app pinned to
   * light on a dark OS must not get a dark overlay over a light page. An
   * explicit override wins over both, and the media query is the last resort.
   *
   * One function rather than the resolution inlined per surface. #1875 fixed
   * this at the two dialog call sites, and toast kept the OS-only version and
   * shipped the exact bug #1875 describes; that is what a per-call-site fix
   * costs. See #1912.
   */
  function _resolveDark(override) {
    if (override != null)
      return !!override;

    var root = document.documentElement;
    if (root.classList.contains('dark'))
      return true;

    var attr = root.getAttribute('data-theme') || root.getAttribute('data-color-mode');
    if (attr === 'dark')
      return true;
    if (attr === 'light')
      return false;

    return !!(window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
  }

  function addToast(type, message, options) {
    var container = _getToastContainer();
    if (!container) {
      console.warn('[stx:toast] No toast outlet found. Add <ToastOutlet /> (or <StxToast />) to your layout.');
      return -1;
    }
    var opts = options || {};
    var duration = opts.duration !== undefined ? opts.duration : 3000;
    var id = ++_toastId;
    var maxToasts = parseInt(container.getAttribute('data-stx-toast-max') || '5', 10);

    /*
     * A semantic id replaces its own toast in place (stacksjs/stx#1913).
     *
     * Without it, a persistent 'Publishing...' toast and the call that clears
     * it on completion have to thread the numeric return value between two
     * different functions by hand, which is the state management the primitive
     * exists to remove. With an id of 'publish' the second call simply replaces
     * the first, and toast.dismiss('publish') ends it.
     */
    var key = opts.id != null ? String(opts.id) : '';
    if (key) {
      var prior = container.querySelector('[data-stx-toast-key="' + key.replace(/\"/g, '') + '"]');
      // Removed outright rather than through removeToast, which animates for
      // 300ms first. This is a REPLACEMENT, not a dismissal: animating the old
      // one out while the new one animates in shows both at once, in the same
      // slot, which is exactly the flicker a keyed toast exists to avoid.
      if (prior && prior.parentNode) {
        if (prior.__stxToastDispose) prior.__stxToastDispose();
        prior.parentNode.removeChild(prior);
      }
    }

    // Enforce max toasts — remove oldest
    var existing = container.querySelectorAll('[data-stx-toast]:not([data-stx-toast-exiting])');
    while (existing.length >= maxToasts && existing.length > 0) {
      var oldId = existing[0].getAttribute('data-stx-toast');
      removeToast(oldId);
      existing = container.querySelectorAll('[data-stx-toast]:not([data-stx-toast-exiting])');
    }

    var anims = _getToastAnimClass(container);
    var borderColor = _toastColors[type] || _toastColors.info;
    var icon = _toastIcons[type] || _toastIcons.info;
    var isDark = _resolveDark(opts.dark);
    var bg = isDark ? '#1f2937' : '#ffffff';
    var textColor = isDark ? '#f3f4f6' : '#1f2937';
    var shadow = isDark ? '0 4px 12px rgba(0,0,0,0.4)' : '0 4px 12px rgba(0,0,0,0.15)';

    var el = document.createElement('div');
    el.id = 'stx-toast-' + id;
    el.setAttribute('data-stx-toast', String(id));
    if (key)
      el.setAttribute('data-stx-toast-key', key);
    el.setAttribute('role', type === 'error' || type === 'warning' ? 'alert' : 'status');
    el.__stxToastOpener = document.activeElement;
    el.style.cssText = 'pointer-events:auto;display:flex;align-items:flex-start;gap:0.75rem;padding:0.875rem 1rem;border-radius:0.5rem;border-left:4px solid ' + borderColor + ';background:' + bg + ';color:' + textColor + ';box-shadow:' + shadow + ';animation:' + anims.inAnim + ' 0.3s ease;font-family:system-ui,-apple-system,sans-serif;font-size:0.875rem;line-height:1.4;max-width:100%';

    var iconSpan = document.createElement('span');
    iconSpan.style.cssText = 'flex-shrink:0;display:flex;align-items:center;margin-top:1px';
    iconSpan.setAttribute('aria-hidden', 'true');
    if (opts.loading) {
      iconSpan.setAttribute('data-stx-toast-loading', '');
      iconSpan.style.cssText += ';width:1.25rem;height:1.25rem;box-sizing:border-box;border:2px solid ' + borderColor + ';border-inline-end-color:transparent;border-radius:50%;animation:stx-toast-spin .75s linear infinite';
    }
    else iconSpan.innerHTML = icon;

    /*
     * Title above message, when one is given (#1913).
     *
     * Collapsing the two into one string loses the hierarchy that makes a toast
     * scannable, and every one of the 16 call sites in the reporting app passed
     * a title. A wrapper is used only when there IS a title, so the untitled
     * shape renders exactly as it did.
     */
    var msgSpan = document.createElement(opts.title || opts.actions ? 'div' : 'span');
    msgSpan.style.cssText = 'flex:1;word-wrap:break-word';

    if (opts.title) {
      var titleEl = document.createElement('div');
      titleEl.setAttribute('data-stx-toast-title', '');
      titleEl.style.cssText = 'font-weight:600;margin-bottom:0.125rem';
      titleEl.textContent = opts.title;
      msgSpan.appendChild(titleEl);

      var bodyEl = document.createElement('div');
      bodyEl.style.cssText = 'opacity:0.9';
      bodyEl.textContent = message;
      msgSpan.appendChild(bodyEl);
    }
    else {
      msgSpan.textContent = message;
    }

    if (Array.isArray(opts.actions) && opts.actions.length) {
      var actions = document.createElement('div');
      actions.style.cssText = 'display:flex;flex-wrap:wrap;gap:0.5rem;margin-top:0.5rem';
      opts.actions.forEach(function(action) {
        if (!action || typeof action.label !== 'string' || !action.label.trim()) return;
        var control;
        if (typeof action.href === 'string') {
          var url;
          try { url = new URL(action.href, document.baseURI); } catch (_) { return; }
          if (url.protocol !== 'https:' && url.protocol !== 'http:') return;
          control = document.createElement('a');
          control.href = url.href;
          if (action.target === '_blank') {
            control.target = '_blank';
            control.rel = 'noopener noreferrer';
          }
        }
        else if (typeof action.onClick === 'function') {
          control = document.createElement('button');
          control.type = 'button';
          control.addEventListener('click', function() {
            if (el.__stxToastRemoving) return;
            if (action.dismiss !== false) removeToast(id);
            action.onClick();
          });
        }
        else return;
        control.setAttribute('data-stx-toast-action', '');
        control.textContent = action.label;
        control.style.cssText = 'padding:0.25rem 0.5rem;border:1px solid currentColor;border-radius:0.3rem;background:none;color:inherit;cursor:pointer;font:inherit;font-weight:600;text-decoration:none';
        actions.appendChild(control);
      });
      if (actions.childElementCount) msgSpan.appendChild(actions);
    }

    var closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    var dismissLabel = (container.getAttribute('data-stx-toast-dismiss-label') || container.getAttribute('dismiss-label') || '').trim() || 'Dismiss notification';
    closeBtn.setAttribute('aria-label', dismissLabel);
    closeBtn.style.cssText = 'flex-shrink:0;background:none;border:none;cursor:pointer;padding:0;color:' + (isDark ? '#9ca3af' : '#6b7280') + ';font-size:1.125rem;line-height:1;display:flex;align-items:center';
    closeBtn.innerHTML = '<svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor"><path d="M4.646 4.646a.5.5 0 01.708 0L8 7.293l2.646-2.647a.5.5 0 01.708.708L8.707 8l2.647 2.646a.5.5 0 01-.708.708L8 8.707l-2.646 2.647a.5.5 0 01-.708-.708L7.293 8 4.646 5.354a.5.5 0 010-.708z"/></svg>';
    closeBtn.addEventListener('click', function() { removeToast(id); });

    el.appendChild(iconSpan);
    el.appendChild(msgSpan);
    el.appendChild(closeBtn);
    container.appendChild(el);

    if (duration > 0) {
      var remaining = duration;
      var startedAt = 0;
      var expiry = null;
      var hovered = false;
      var focused = false;
      var disposed = false;
      function pauseExpiry() {
        if (expiry === null) return;
        clearTimeout(expiry);
        expiry = null;
        remaining = Math.max(0, remaining - (performance.now() - startedAt));
      }
      function resumeExpiry() {
        if (disposed || hovered || focused || expiry !== null) return;
        startedAt = performance.now();
        expiry = setTimeout(function() { expiry = null; removeToast(id); }, remaining);
      }
      function enterToast() { hovered = true; pauseExpiry(); }
      function leaveToast() { hovered = false; resumeExpiry(); }
      function focusToast() { focused = true; pauseExpiry(); }
      function blurToast(event) {
        focused = !!(event.relatedTarget && el.contains(event.relatedTarget));
        if (!focused) resumeExpiry();
      }
      el.addEventListener('mouseenter', enterToast);
      el.addEventListener('mouseleave', leaveToast);
      el.addEventListener('focusin', focusToast);
      el.addEventListener('focusout', blurToast);
      el.__stxToastDispose = function() {
        disposed = true;
        if (expiry !== null) clearTimeout(expiry);
        expiry = null;
        el.removeEventListener('mouseenter', enterToast);
        el.removeEventListener('mouseleave', leaveToast);
        el.removeEventListener('focusin', focusToast);
        el.removeEventListener('focusout', blurToast);
        el.__stxToastDispose = null;
      };
      resumeExpiry();
    }

    return id;
  }

  var toast = {
    success: function(message, options) { return addToast('success', message, options); },
    error: function(message, options) { return addToast('error', message, options); },
    info: function(message, options) { return addToast('info', message, options); },
    warning: function(message, options) { return addToast('warning', message, options); },
    dismiss: function(id) {
      if (id !== undefined) {
        // A string id is the semantic key the caller passed; a number is the
        // handle addToast returned. Both dismiss, so a caller does not have to
        // know which kind it is holding (#1913).
        if (typeof id === 'string') {
          var c = _getToastContainer();
          var match = c && c.querySelector('[data-stx-toast-key="' + id.replace(/\"/g, '') + '"]');
          if (match)
            removeToast(match.getAttribute('data-stx-toast'));
          return;
        }
        removeToast(id);
        return;
      }
      var container = _getToastContainer();
      if (!container) return;
      var all = container.querySelectorAll('[data-stx-toast]');
      for (var i = 0; i < all.length; i++) {
        var tid = all[i].getAttribute('data-stx-toast');
        removeToast(tid);
      }
    }
  };

  /*
   * useToast(): the toast API for a component or page, reaching the one
   * outlet from any scope (stacksjs/stx#2328).
   *
   *   const toasts = useToast()
   *   toasts.show({ title: 'Saved', message: 'Your key was created', type: 'success' })
   *
   * \`show\` returns the toast's handle (its \`id\` when one was given), which
   * \`dismiss\` takes; \`dismiss()\` with nothing clears them all.
   */
  function useToast() {
    function show(input) {
      var opts = input && typeof input === 'object' ? input : { message: String(input == null ? '' : input) };
      var type = toast[opts.type] && opts.type !== 'dismiss' ? opts.type : 'info';
      var options = {};
      for (var k in opts) if (k !== 'type' && k !== 'message') options[k] = opts[k];
      var handle = addToast(type, opts.message == null ? '' : String(opts.message), options);
      return opts.id != null ? String(opts.id) : handle;
    }
    return {
      show: show,
      success: function(message, options) { return toast.success(message, options); },
      error: function(message, options) { return toast.error(message, options); },
      info: function(message, options) { return toast.info(message, options); },
      warning: function(message, options) { return toast.warning(message, options); },
      dismiss: function(id) { toast.dismiss(id); }
    };
  }

  /*
   * A flash: toasts the server queued for the next page (\`flashToast\` in
   * @stacksjs/stx sets the \`stx-toast\` cookie on a redirect). Shown once,
   * then the cookie is cleared. Only the plain fields are taken from it, and
   * they are drawn as text, so a cookie cannot carry markup or handlers.
   */
  var FLASH_COOKIE = 'stx-toast';
  function _readFlash() {
    if (typeof document === 'undefined' || !document.cookie) return [];
    var parts = document.cookie.split('; ');
    for (var i = 0; i < parts.length; i++) {
      var eq = parts[i].indexOf('=');
      if (eq < 0 || parts[i].slice(0, eq) !== FLASH_COOKIE) continue;
      document.cookie = FLASH_COOKIE + '=; Max-Age=0; Path=/; SameSite=Lax';
      try {
        var value = JSON.parse(decodeURIComponent(parts[i].slice(eq + 1)));
        return Array.isArray(value) ? value : [value];
      }
      catch (e) { return []; }
    }
    return [];
  }
  function showFlashedToasts() {
    var queued = _readFlash();
    if (!queued.length || !_getToastContainer()) return;
    var api = useToast();
    for (var i = 0; i < queued.length; i++) {
      var item = queued[i];
      if (!item || typeof item !== 'object') continue;
      api.show({
        type: typeof item.type === 'string' ? item.type : 'info',
        title: typeof item.title === 'string' ? item.title : undefined,
        message: typeof item.message === 'string' ? item.message : '',
        duration: typeof item.duration === 'number' ? item.duration : undefined,
        id: typeof item.id === 'string' ? item.id : undefined
      });
    }
  }
  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', showFlashedToasts);
    else Promise.resolve().then(showFlashedToasts);
    // A page the router fetched may have set one too.
    window.addEventListener('stx:load', showFlashedToasts);
  }`