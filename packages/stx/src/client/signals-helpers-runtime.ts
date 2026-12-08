/** Formatting helpers and object dependency tracking used by client bindings. */
export function signalsHelpersRuntime(includeFormatters = true): string {
  return `  // ==========================================================================
  // Name and word lists, remembered
  // ==========================================================================

  // The same few strings (a component's parent-binding names, a prop's name)
  // are taken apart for every row of every list. A regular expression split
  // or replace is among the slowest things an interpreted engine does, so
  // each answer is kept. Callers must not change a returned list.
  var __stxWordLists = new Map();
  function __stxWords(text) {
    var words = __stxWordLists.get(text);
    if (words === undefined) {
      words = String(text).split(/\\s+/).filter(Boolean);
      if (__stxWordLists.size >= 2000) __stxWordLists.clear();
      __stxWordLists.set(text, words);
    }
    return words;
  }
  var __stxCamelNames = new Map();
  function __stxCamel(name) {
    var camel = __stxCamelNames.get(name);
    if (camel === undefined) {
      camel = name.replace(/-([a-z0-9])/g, function(_, c) { return c.toUpperCase(); });
      if (__stxCamelNames.size >= 2000) __stxCamelNames.clear();
      __stxCamelNames.set(name, camel);
    }
    return camel;
  }
  // A component's static props, as its wrapper carries them: the same text
  // for every row of a list, parsed once. Callers only read the result.
  var __stxPropTexts = new Map();
  function __stxParsedProps(text) {
    var parsed = __stxPropTexts.get(text);
    if (parsed === undefined) {
      parsed = JSON.parse(text);
      if (__stxPropTexts.size >= 2000) __stxPropTexts.clear();
      __stxPropTexts.set(text, parsed);
    }
    return parsed;
  }
  var __stxKebabNames = new Map();
  function __stxKebab(name) {
    var kebab = __stxKebabNames.get(name);
    if (kebab === undefined) {
      kebab = name.replace(/([A-Z])/g, function(_, c) { return '-' + c.toLowerCase(); });
      if (__stxKebabNames.size >= 2000) __stxKebabNames.clear();
      __stxKebabNames.set(name, kebab);
    }
    return kebab;
  }

  // ==========================================================================
  // Global Helpers (Feature #5)
  // ==========================================================================

  const globalHelpers = ${includeFormatters ? `{
    // Number formatting
    fmt(n) {
      if (n == null) return '0';
      n = Number(n);
      if (n >= 1000000) return (n / 1000000).toFixed(1) + 'M';
      if (n >= 1000) return (n / 1000).toFixed(1) + 'K';
      return String(n);
    },

    // Date formatting
    formatDate(date, format = 'YYYY-MM-DD') {
      if (!date) return '';
      const d = date instanceof Date ? date : new Date(date);
      if (isNaN(d.getTime())) return '';
      const year = d.getFullYear();
      const month = String(d.getMonth() + 1).padStart(2, '0');
      const day = String(d.getDate()).padStart(2, '0');
      const hours = String(d.getHours()).padStart(2, '0');
      const minutes = String(d.getMinutes()).padStart(2, '0');
      const seconds = String(d.getSeconds()).padStart(2, '0');
      return format
        .replace('YYYY', year)
        .replace('MM', month)
        .replace('DD', day)
        .replace('HH', hours)
        .replace('mm', minutes)
        .replace('ss', seconds);
    },

    // Time ago formatting
    timeAgo(date) {
      if (!date) return '';
      const d = date instanceof Date ? date : new Date(date);
      const now = new Date();
      const seconds = Math.floor((now - d) / 1000);
      if (seconds < 60) return 'just now';
      if (seconds < 3600) return Math.floor(seconds / 60) + 'm ago';
      if (seconds < 86400) return Math.floor(seconds / 3600) + 'h ago';
      if (seconds < 604800) return Math.floor(seconds / 86400) + 'd ago';
      return d.toLocaleDateString();
    },

    // Debounce function
    debounce(fn, delay = 300) {
      let timeout;
      return function(...args) {
        clearTimeout(timeout);
        timeout = setTimeout(() => fn.apply(this, args), delay);
      };
    },

    // Throttle function
    throttle(fn, limit = 300) {
      let inThrottle;
      return function(...args) {
        if (!inThrottle) {
          fn.apply(this, args);
          inThrottle = true;
          setTimeout(() => inThrottle = false, limit);
        }
      };
    },

    // Capitalize first letter
    capitalize(str) {
      if (!str) return '';
      return str.charAt(0).toUpperCase() + str.slice(1);
    },

    // Truncate string
    truncate(str, length = 50, suffix = '...') {
      if (!str || str.length <= length) return str || '';
      return str.slice(0, length) + suffix;
    },

    // JSON stringify (safe)
    json(value, indent = 2) {
      try {
        return JSON.stringify(value, null, indent);
      }
catch (e) {
        return String(value);
      }
    },

    // Pluralize
    pluralize(count, singular, plural) {
      const p = plural || singular + 's';
      return count === 1 ? singular : p;
    },

    // Clamp number
    clamp(value, min, max) {
      return Math.min(Math.max(value, min), max);
    },

    // Currency formatting
    currency(value, symbol = '$', decimals = 2) {
      if (value == null) return symbol + '0.00';
      return symbol + Number(value).toFixed(decimals).replace(/\\B(?=(\\d{3})+(?!\\d))/g, ',');
    },

    // Percentage formatting
    percent(value, decimals = 0) {
      if (value == null) return '0%';
      return (Number(value) * 100).toFixed(decimals) + '%';
    },

    // Human-readable byte sizes (0 B, 1.5 KB, 42.3 MB, 3.2 GB, 1.1 TB)
    bytes(value, decimals = 1) {
      if (value == null || !isFinite(Number(value))) return '0 B';
      const n = Number(value);
      const sign = n < 0 ? '-' : '';
      const abs = Math.abs(n);
      if (abs < 1024) return sign + Math.round(abs) + ' B';
      const units = ['KB', 'MB', 'GB', 'TB', 'PB'];
      let v = abs / 1024;
      let idx = 0;
      while (v >= 1024 && idx < units.length - 1) {
        v /= 1024;
        idx++;
      }
      const d = Math.max(0, Number(decimals) || 0);
      return sign + v.toFixed(d).replace(/(\\.\\d*?[1-9])0+$|\\.0+$/, '$1') + ' ' + units[idx];
    },

    // Alias for bytes()
    formatBytes(value, decimals = 1) {
      return globalHelpers.bytes(value, decimals);
    },

    // Shorten filesystem paths by collapsing home directory prefixes to ~
    shortPath(path, home) {
      if (!path) return '';
      const s = String(path);
      if (home && typeof home === 'string') {
        const prefix = home.replace(/\\/+$/, '');
        if (s === prefix) return '~';
        if (s.startsWith(prefix + '/')) return '~' + s.slice(prefix.length);
      }
      return s.replace(/^\\/(?:Users|home)\\/[^\\/]+(?=\\/|$)/, '~');
    },

    // Format a millisecond duration into human-readable units
    duration(ms) {
      if (ms == null || !isFinite(Number(ms))) return '0ms';
      const abs = Math.max(0, Number(ms));
      if (abs < 1000) return Math.round(abs) + 'ms';
      if (abs < 60000) return (abs / 1000).toFixed(1).replace(/\\.0$/, '') + 's';
      const totalSec = Math.round(abs / 1000);
      const h = Math.floor(totalSec / 3600);
      const m = Math.floor((totalSec % 3600) / 60);
      const s = totalSec % 60;
      if (h > 0) return m > 0 ? (h + 'h ' + m + 'm') : (h + 'h');
      return s > 0 ? (m + 'm ' + s + 's') : (m + 'm');
    },

    // Locale-grouped numbers (1,234,567)
    number(value, decimals) {
      if (value == null || !isFinite(Number(value))) return '0';
      const n = Number(value);
      if (typeof decimals === 'number' && decimals >= 0) {
        return n.toLocaleString(undefined, { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
      }
      return n.toLocaleString();
    }
  };` : '{};'}

  function track(target, key) {
    if (!activeEffect) return;
    let depsMap = targetMap.get(target);
    if (!depsMap) targetMap.set(target, (depsMap = new Map()));
    let deps = depsMap.get(key);
    if (!deps) depsMap.set(key, (deps = new Set()));
    dependencyTracker.track(activeEffect, deps);
  }

  function trigger(target, key) {
    const depsMap = targetMap.get(target);
    if (!depsMap) return;
    const deps = depsMap.get(key);
    if (deps) notifySubscribers(deps);
  }
`;
}

export const SIGNALS_HELPERS_RUNTIME = signalsHelpersRuntime(true)
