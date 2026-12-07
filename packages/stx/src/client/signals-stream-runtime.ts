/** Streaming (NDJSON/text fetch) and SSE (EventSource) composables for the client runtime. */
export const SIGNALS_STREAM_RUNTIME = `  // ==========================================================================
  // Streaming (NDJSON / Text) & Server-Sent Events Composables
  // ==========================================================================

  function useStream(url, options) {
    options = options || {};
    var data = state(null);
    var items = state([]);
    var streaming = state(false);
    var done = state(false);
    var error = state(null);
    var controller = null;
    var activeRunId = 0;

    function stop() {
      activeRunId++;
      if (controller) {
        try { controller.abort(); } catch (e) {}
        controller = null;
      }
      streaming.set(false);
    }

    function reset() {
      stop();
      data.set(null);
      items.set([]);
      done.set(false);
      error.set(null);
    }

    async function start(overrideBody) {
      stop();
      var runId = ++activeRunId;
      controller = typeof AbortController === 'function' ? new AbortController() : null;
      streaming.set(true);
      done.set(false);
      error.set(null);
      if (options.clearOnStart !== false) {
        items.set([]);
        data.set(null);
      }

      var targetUrl = typeof url === 'function' ? url() : String(url);
      var method = String(options.method || (overrideBody !== undefined || options.body !== undefined ? 'POST' : 'GET')).toUpperCase();
      var format = options.format === 'text' ? 'text' : 'ndjson';
      var headers = Object.assign({}, __stxHeaders(options.headers));
      var body = overrideBody !== undefined ? overrideBody : options.body;
      var fetchOpts = {
        method: method,
        headers: headers,
        cache: options.cache || 'no-store',
        credentials: options.credentials,
        signal: controller ? controller.signal : undefined,
      };
      if (body !== undefined && method !== 'GET' && method !== 'HEAD') {
        if (typeof body === 'string' || __stxRawBody(body)) {
          fetchOpts.body = body;
        }
        else {
          if (!headers['Content-Type'] && !headers['content-type']) headers['Content-Type'] = 'application/json';
          fetchOpts.body = JSON.stringify(body);
        }
      }

      var collected = [];
      var maxItems = typeof options.maxItems === 'number' && options.maxItems > 0 ? options.maxItems : 0;

      function pushItem(item) {
        if (runId !== activeRunId) return;
        collected.push(item);
        if (maxItems && collected.length > maxItems) collected = collected.slice(-maxItems);
        data.set(item);
        items.set(collected.slice());
        if (typeof options.onChunk === 'function') options.onChunk(item, collected);
      }

      try {
        var res = await __stxFetch('useStream', targetUrl, fetchOpts);
        if (runId !== activeRunId) return collected;
        if (!res.ok) throw await __stxHttpError(res);
        if (!res.body || typeof res.body.getReader !== 'function') {
          var fallbackText = await res.text();
          if (format === 'text') {
            if (fallbackText) pushItem(fallbackText);
          }
          else {
            var lines = fallbackText.split('\\n');
            for (var i = 0; i < lines.length; i++) {
              var trimmed = lines[i].trim();
              if (!trimmed) continue;
              pushItem(JSON.parse(trimmed));
            }
          }
          if (runId === activeRunId) {
            done.set(true);
            streaming.set(false);
            if (typeof options.onComplete === 'function') options.onComplete(collected);
          }
          return collected;
        }

        var reader = res.body.getReader();
        var decoder = typeof TextDecoder === 'function' ? new TextDecoder() : null;
        var pending = '';
        try {
          while (true) {
            var chunk = await reader.read();
            if (runId !== activeRunId) break;
            var decoded = chunk.value
              ? (decoder ? decoder.decode(chunk.value, { stream: !chunk.done }) : String(chunk.value))
              : (decoder && chunk.done ? decoder.decode() : '');
            if (format === 'text') {
              if (decoded) pushItem(decoded);
            }
            else {
              pending += decoded;
              var nl;
              while ((nl = pending.indexOf('\\n')) >= 0) {
                var line = pending.slice(0, nl).trim();
                pending = pending.slice(nl + 1);
                if (!line) continue;
                pushItem(JSON.parse(line));
              }
            }
            if (chunk.done) break;
          }
          if (format !== 'text' && pending.trim() && runId === activeRunId) {
            pushItem(JSON.parse(pending.trim()));
          }
        }
        finally {
          try { reader.releaseLock(); } catch (e) {}
        }

        if (runId === activeRunId) {
          done.set(true);
          streaming.set(false);
          if (typeof options.onComplete === 'function') options.onComplete(collected);
        }
        return collected;
      }
      catch (e) {
        if (runId !== activeRunId || (e && e.name === 'AbortError')) return collected;
        error.set(e);
        streaming.set(false);
        if (typeof options.onError === 'function') options.onError(e);
        return collected;
      }
    }

    var shouldAutoStart = options.immediate !== undefined
      ? !!options.immediate
      : (String(options.method || (options.body !== undefined ? 'POST' : 'GET')).toUpperCase() === 'GET');
    if (shouldAutoStart) start();

    onDestroy(stop);

    return {
      data: data,
      items: items,
      streaming: streaming,
      done: done,
      error: error,
      start: start,
      stop: stop,
      reset: reset,
    };
  }

  function useEventSource(url, options) {
    options = options || {};
    var data = state(null);
    var status = state('CLOSED');
    var error = state(null);
    var lastEventId = state(null);
    var source = null;
    var manualClose = false;
    var retries = 0;
    var reconnectTimer = null;
    var maxRetries = options.reconnect === false ? 0 : (typeof options.maxRetries === 'number' ? options.maxRetries : 10);
    var baseDelay = typeof options.retryDelay === 'number' && options.retryDelay > 0 ? options.retryDelay : 1000;
    var pauseWhenHidden = options.pauseWhenHidden !== false;
    var autoParse = options.parse !== false;

    function clearTimer() {
      if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
    }

    function teardown() {
      clearTimer();
      if (source) {
        try { source.close(); } catch (e) {}
        source = null;
      }
    }

    function handleMessage(event) {
      var payload = event && event.data;
      if (autoParse && typeof payload === 'string') {
        try { payload = JSON.parse(payload); } catch (e) {}
      }
      if (event && event.lastEventId) lastEventId.set(event.lastEventId);
      data.set(payload);
      if (typeof options.onMessage === 'function') options.onMessage(payload, event);
    }

    function open() {
      if (typeof EventSource !== 'function') {
        status.set('CLOSED');
        return;
      }
      teardown();
      manualClose = false;
      status.set('CONNECTING');
      error.set(null);

      var targetUrl = typeof url === 'function' ? url() : String(url);
      var init = options.withCredentials ? { withCredentials: true } : undefined;
      var es = init ? new EventSource(targetUrl, init) : new EventSource(targetUrl);
      source = es;

      es.onopen = function(ev) {
        if (source !== es) return;
        retries = 0;
        status.set('OPEN');
        if (typeof options.onOpen === 'function') options.onOpen(ev);
      };

      es.onmessage = function(ev) {
        if (source !== es) return;
        handleMessage(ev);
      };

      if (Array.isArray(options.events)) {
        for (var i = 0; i < options.events.length; i++) {
          (function(name) {
            es.addEventListener(name, function(ev) {
              if (source !== es) return;
              handleMessage(ev);
            });
          })(options.events[i]);
        }
      }

      es.onerror = function(ev) {
        if (source !== es) return;
        error.set(ev);
        status.set('ERROR');
        if (typeof options.onError === 'function') options.onError(ev);
        if (!manualClose && retries < maxRetries) {
          teardown();
          retries++;
          var delay = Math.min(30000, baseDelay * Math.pow(2, Math.min(retries - 1, 5)));
          reconnectTimer = setTimeout(function() {
            if (!manualClose && (!pauseWhenHidden || typeof document === 'undefined' || !document.hidden)) open();
          }, delay);
        }
        else if (manualClose || retries >= maxRetries) {
          teardown();
          status.set('CLOSED');
        }
      };
    }

    function close() {
      manualClose = true;
      teardown();
      status.set('CLOSED');
    }

    var onVisibility = null;
    if (pauseWhenHidden && typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
      onVisibility = function() {
        if (manualClose) return;
        if (document.hidden) {
          teardown();
          status.set('CLOSED');
        }
        else if (!source) {
          retries = 0;
          open();
        }
      };
      document.addEventListener('visibilitychange', onVisibility);
    }

    if (options.immediate !== false) {
      if (!pauseWhenHidden || typeof document === 'undefined' || !document.hidden) open();
    }

    onDestroy(function() {
      close();
      if (onVisibility && typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
        document.removeEventListener('visibilitychange', onVisibility);
      }
    });

    return {
      data: data,
      status: status,
      error: error,
      lastEventId: lastEventId,
      open: open,
      close: close,
    };
  }
`
