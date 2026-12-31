/** Color mode, media, visibility, and scroll-lock helpers for the client runtime. */
export function signalsAppearanceRuntime(include?: ReadonlySet<string>): string {
  const has = (name: string): boolean => !include || include.has(name)
  const hasDark = has('useDark')
  const hasColorMode = has('useColorMode') || hasDark
  const hasPreferredDark = has('usePreferredDark')
  const hasPreferredLight = has('usePreferredLight')
  const hasPreferredReducedMotion = has('usePreferredReducedMotion')
  const hasPreferredContrast = has('usePreferredContrast')
  const hasMediaQuery = has('useMediaQuery') || hasPreferredDark || hasPreferredLight || hasPreferredReducedMotion || hasPreferredContrast
  const hasDocVis = has('useDocumentVisibility')
  const hasScrollLock = has('useScrollLock')
  return `  function _onEv(t, ev, fn, reg) {
    if (t.addEventListener) {
      t.addEventListener(ev, fn);
      reg(function() { t.removeEventListener(ev, fn); });
    } else if (t.addListener) {
      t.addListener(fn);
      reg(function() { t.removeListener(fn); });
    }
  }
${hasColorMode ? `  function useColorMode(options) {
    options = options || {};
    // The pre-paint boot script (stacksjs/stx#1794) publishes the app's
    // configured options here. Reading them makes a bare useColorMode() agree
    // with whatever already landed on <html> before first paint — without this
    // the composable would fall back to its own defaults, read a different
    // storage key, and undo the theme on hydration, reintroducing the very
    // flash the boot script exists to prevent.
    var boot;
    try { boot = window.__STX_COLOR_MODE__; } catch (e) {}
    if (!boot || typeof boot !== 'object') boot = null;
    function opt(k, fb) { return options[k] !== undefined ? options[k] : (boot && boot[k] !== undefined) ? boot[k] : fb; }
    var storageKey = opt('storageKey', 'stx-color-mode');
    var initialMode = opt('initialMode', 'auto');
    var darkClass = opt('darkClass', 'dark');
    var attribute = opt('attribute', null);
    var autoValueOption = opt('autoValue');
    var disableTransitions = options.disableTransitions !== false;
    var respectExisting = options.respectExisting === true || (boot && boot.respectExisting === true);
    var bootForced = boot && boot.forced;
    var forcedMode = (respectExisting && (bootForced === 'light' || bootForced === 'dark')) ? bootForced : null;
    var resolved = 'light';
    var listeners = [];
    var cleanups = [];
    var darkMq = '(prefers-color-scheme: dark)';

    function isAutoTok(v) { return v === 'auto' || v === 'system'; }
    function normalizeMode(v) { return (v === 'light' || v === 'dark') ? v : isAutoTok(v) ? 'auto' : null; }
    var preference = normalizeMode(initialMode) || 'auto';

    function getSystem() { return window.matchMedia(darkMq).matches ? 'dark' : 'light'; }
    function effective(pref) { return forcedMode || (pref === 'auto' ? getSystem() : pref); }
    function applyDOM(mode) {
      var el = document.documentElement;
      if ((!attribute || el.getAttribute(attribute) === mode)
        && (!darkClass || el.classList.contains(darkClass) === (mode === 'dark'))) return;
      if (disableTransitions) el.style.setProperty('transition', 'none', 'important');
      if (attribute) el.setAttribute(attribute, mode);
      if (darkClass) el.classList[mode === 'dark' ? 'add' : 'remove'](darkClass);
      if (disableTransitions) { el.offsetHeight; el.style.removeProperty('transition'); }
    }
    var storedRaw = null;
    try { storedRaw = localStorage.getItem(storageKey); } catch (e) {}
    var autoValue = autoValueOption !== undefined ? autoValueOption : (isAutoTok(storedRaw) ? storedRaw : 'auto');

    function emit() { listeners.forEach(function(fn) { fn(resolved, preference); }); }
    function trackCleanup(fn) { cleanups.push(fn); }
    var bootSync = boot && boot.sync;
    var bootWatches = typeof bootSync === 'function' && boot.watching === true
      && boot.storageKey === storageKey && boot.darkClass === darkClass && boot.attribute === attribute;

    function update(pref, persistChoice) {
      preference = normalizeMode(pref) || 'auto';
      resolved = effective(preference);
      applyDOM(resolved);
      if (persistChoice !== false) {
        try { localStorage.setItem(storageKey, preference === 'auto' ? autoValue : preference); } catch (e) {}
      }
      emit();
      // Announce explicit choices to every sibling instance sharing storageKey (#2392).
      if (persistChoice !== false) {
        if (bootWatches) bootSync();
        else try { window.dispatchEvent(new CustomEvent('stx:color-mode', { detail: { storageKey: storageKey, mode: resolved, preference: preference, autoValue: autoValue } })); } catch (e) {}
      }
    }

    update(normalizeMode(storedRaw) || initialMode, false);

    _onEv(window, 'stx:color-mode', function(e) {
      var d = (e && e.detail) || {};
      if (d.storageKey !== undefined ? d.storageKey !== storageKey : !bootWatches && (!boot || boot.storageKey !== storageKey)) return;
      if (isAutoTok(d.autoValue)) autoValue = d.autoValue;
      var pref = normalizeMode(d.preference) || preference;
      var mode = forcedMode || (d.mode === 'dark' || d.mode === 'light' ? d.mode : effective(pref));
      if (pref === preference && mode === resolved) return;
      preference = pref;
      resolved = mode;
      if (!bootWatches) applyDOM(resolved);
      emit();
    }, trackCleanup);

    if (!bootWatches) {
      _onEv(window.matchMedia(darkMq), 'change', function() {
        if (preference === 'auto') {
          resolved = forcedMode || getSystem();
          applyDOM(resolved);
          emit();
        }
      }, trackCleanup);

      _onEv(window, 'storage', function(e) {
        if (e.key !== storageKey) return;
        var v = normalizeMode(e.newValue);
        if (v) {
          if (v === 'auto' && isAutoTok(e.newValue)) autoValue = e.newValue;
          preference = v; resolved = effective(v); applyDOM(resolved);
          emit();
        }
      }, trackCleanup);
    }

    onDestroy(function() { cleanups.forEach(function(fn) { fn(); }); listeners = []; });

    return {
      get mode() { return resolved; },
      get preference() { return preference; },
      get isDark() { return resolved === 'dark'; },
      set: function(mode) { update(mode); },
      toggle: function() { update(resolved === 'dark' ? 'light' : 'dark'); },
      subscribe: function(fn) {
        listeners.push(fn);
        return function() { listeners = listeners.filter(function(f) { return f !== fn; }); };
      }
    };
  }` : ''}
${hasDark ? `
  function useDark(options) {
    var cm = useColorMode(options);
    var dark = state(cm.isDark);
    var setSignal = dark.set;
    cm.subscribe(function(mode) { setSignal(mode === 'dark'); });
    dark.toggle = function() { cm.toggle(); };
    dark.set = function(value) { cm.set(value ? 'dark' : 'light'); };
    Object.defineProperty(dark, 'isDark', { get: function() { return dark(); } });
    return dark;
  }` : ''}
${hasMediaQuery ? `
  function useMediaQuery(query) {
    var mql = window.matchMedia(query);
    var matches = state(mql.matches);
    _onEv(mql, 'change', function(event) { matches.set(event.matches); }, onDestroy);
    var read = { get: function() { return matches(); } };
    Object.defineProperty(matches, 'matches', read);
    Object.defineProperty(matches, 'value', read);
    return matches;
  }` : ''}
${hasDocVis ? `
  function useDocumentVisibility() {
    var visibility = state(typeof document !== 'undefined' ? document.visibilityState : 'visible');
    if (typeof document === 'undefined') return visibility;
    _onEv(document, 'visibilitychange', function() { visibility.set(document.visibilityState); }, onDestroy);
    return visibility;
  }` : ''}
${hasScrollLock ? `
  var scrollLockStates = new WeakMap();

  function useScrollLock(target) {
    var locked = state(false);
    var lockedElement = null;
    function unlock() {
      if (!lockedElement) return;
      var existing = scrollLockStates.get(lockedElement);
      if (existing && --existing.count <= 0) {
        lockedElement.style.overflow = existing.overflow;
        scrollLockStates.delete(lockedElement);
      }
      lockedElement = null;
    }
    var unsubscribe = locked.subscribe(function(value) {
      if (!value) return unlock();
      if (lockedElement) return;
      var el = typeof target === 'function' ? target() : target;
      if (el && typeof el === 'object') {
        if ('current' in el) el = el.current;
        if (el && typeof el === 'object' && !el.nodeType && 'value' in el) el = el.value;
      }
      lockedElement = el || document.body || document.documentElement;
      if (!lockedElement) return;
      var existing = scrollLockStates.get(lockedElement);
      if (existing) existing.count += 1;
      else {
        scrollLockStates.set(lockedElement, { count: 1, overflow: lockedElement.style.overflow });
        lockedElement.style.overflow = 'hidden';
      }
    });
    onDestroy(function() { unsubscribe(); unlock(); });
    return locked;
  }` : ''}
${hasPreferredDark ? `  function usePreferredDark() { return useMediaQuery('(prefers-color-scheme: dark)'); }` : ''}
${hasPreferredLight ? `  function usePreferredLight() { return useMediaQuery('(prefers-color-scheme: light)'); }` : ''}
${hasPreferredReducedMotion ? `  function usePreferredReducedMotion() { return useMediaQuery('(prefers-reduced-motion: reduce)'); }` : ''}
${hasPreferredContrast ? `  function usePreferredContrast() { return useMediaQuery('(prefers-contrast: more)'); }` : ''}
`;
}

export const SIGNALS_APPEARANCE_RUNTIME = signalsAppearanceRuntime()
