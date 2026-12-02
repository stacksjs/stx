/**
 * useSuggestions - remote typeahead for a combobox, search box or address field.
 *
 * The WHEN of asking a server for suggestions as someone types, and nothing
 * about how the suggestions are drawn. `<Combobox :source="fn">` in
 * @stacksjs/components is the component that does it for you.
 *
 * ```ts
 * const suggestions = useSuggestions({
 *   source: async (query, { signal }) => {
 *     const res = await fetch(`/api/places?q=${encodeURIComponent(query)}`, { signal })
 *     return res.json()
 *   },
 * })
 *
 * // on every input:
 * suggestions.search(input.value)
 * // render suggestions.results(), suggestions.loading(), suggestions.error()
 * ```
 *
 * What it guarantees:
 *   - Debounced: a burst of keystrokes asks once, `debounceMs` after the last.
 *   - One request at a time: a newer query aborts the previous request through
 *     its AbortSignal.
 *   - Out-of-order answers are discarded: a slow response for an earlier query
 *     never overwrites a faster one for a later query, whether or not the
 *     source honoured the abort.
 *   - Below `minLength` characters (trimmed) nothing is asked and the results
 *     are cleared.
 *   - At most `limit` results are kept when a limit is given.
 *
 * Delivery: demand-bundled into `<script client>` blocks like `useCompletion`
 * (framework-composables.ts takes this file whole and strips the import below,
 * since `state` is a runtime global by then), so keep it free of other imports.
 */
import type { Signal } from '../signals-api'
import { state } from '../signals-api'

/** What a source receives besides the query. */
export interface SuggestionContext {
  /** Fires when a newer query makes this answer pointless. */
  signal: AbortSignal
}

export type SuggestionSource<T> = (query: string, context: SuggestionContext) => Promise<T[] | null | undefined> | T[] | null | undefined

export interface UseSuggestionsOptions<T> {
  /** Fetch the suggestions for a query. Resolve an array; `null` means none. */
  source: SuggestionSource<T>
  /** Quiet time after the last keystroke before asking. Default 150. */
  debounceMs?: number
  /** Fewest characters (trimmed) that earn a request. Default 1. */
  minLength?: number
  /** Keep at most this many results. Default: all of them. */
  limit?: number
  /** Called when a request starts, with the query. */
  onSearch?: (query: string) => void
  /** Called when results for the CURRENT query arrive. */
  onResults?: (query: string, results: T[]) => void
  /** Called when a request for the current query fails. Aborts are not failures. */
  onError?: (error: Error, query: string) => void
}

export interface Suggestions<T> {
  /** The results for the query last answered. */
  results: Signal<T[]>
  /** True while a request (or its debounce window) is pending. */
  loading: Signal<boolean>
  /** The last request failure for the current query, or null. */
  error: Signal<Error | null>
  /** The query those results answer (`''` before any). */
  query: Signal<string>
  /** True once a request for the current query settled with no results. */
  empty: Signal<boolean>
  /** Tell it the query changed. */
  search: (query: string) => void
  /** Drop the pending request and the debounce timer, keeping the results. */
  cancel: () => void
  /** Clear results, errors and any request. */
  reset: () => void
  /** Stop timers and requests for good. */
  destroy: () => void
}

function isAbort(failure: unknown): boolean {
  return !!failure && typeof failure === 'object' && (failure as { name?: unknown }).name === 'AbortError'
}

export function useSuggestions<T = unknown>(options: UseSuggestionsOptions<T>): Suggestions<T> {
  const debounceMs = Math.max(0, Number(options.debounceMs ?? 150) || 0)
  const minLength = Math.max(0, Number(options.minLength ?? 1) || 0)
  const limit = options.limit == null ? 0 : Math.max(0, Number(options.limit) || 0)

  const results = state<T[]>([])
  const loading = state(false)
  const error = state<Error | null>(null)
  const query = state('')
  const empty = state(false)

  let timer: ReturnType<typeof setTimeout> | undefined
  let controller: AbortController | undefined
  let token = 0
  let latest = ''
  let destroyed = false

  function cancel(): void {
    if (timer !== undefined) {
      clearTimeout(timer)
      timer = undefined
    }
    token++
    if (controller) {
      controller.abort()
      controller = undefined
    }
    if (loading())
      loading.set(false)
  }

  function reset(): void {
    cancel()
    if (results().length)
      results.set([])
    if (error())
      error.set(null)
    if (empty())
      empty.set(false)
  }

  function search(value: string): void {
    if (destroyed)
      return
    const next = value == null ? '' : String(value)
    latest = next
    cancel()
    if (next.trim().length < minLength) {
      reset()
      query.set(next)
      return
    }
    const mine = ++token
    // Busy from the first keystroke, so aria-busy covers the debounce window
    // too and an "empty" message from the last query is not shown meanwhile.
    loading.set(true)
    empty.set(false)
    timer = setTimeout(() => {
      timer = undefined
      if (destroyed || mine !== token)
        return
      const source = options.source
      const abort = new AbortController()
      controller = abort
      error.set(null)
      options.onSearch?.(next)

      Promise.resolve()
        .then(() => source(next, { signal: abort.signal }))
        .then((answer) => {
          // A newer query got here first: this answer is for text that is gone.
          if (destroyed || mine !== token || latest !== next)
            return
          controller = undefined
          let list = Array.isArray(answer) ? answer.slice() : []
          if (limit > 0 && list.length > limit)
            list = list.slice(0, limit)
          query.set(next)
          results.set(list)
          empty.set(list.length === 0)
          loading.set(false)
          options.onResults?.(next, list)
        })
        .catch((failure: unknown) => {
          if (destroyed || mine !== token || latest !== next)
            return
          controller = undefined
          loading.set(false)
          if (isAbort(failure))
            return
          const err = failure instanceof Error ? failure : new Error(String(failure))
          query.set(next)
          results.set([])
          empty.set(false)
          error.set(err)
          options.onError?.(err, next)
        })
    }, debounceMs)
  }

  function destroy(): void {
    cancel()
    destroyed = true
  }

  return { results, loading, error, query, empty, search, cancel, reset, destroy }
}
