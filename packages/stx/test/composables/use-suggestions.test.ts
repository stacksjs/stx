/**
 * useSuggestions: the debounce, cancellation and stale-answer rules behind
 * `<Combobox :source>` (stacksjs/stx#2319), on a fake clock so "one request per
 * debounce window" is a count rather than a race.
 */
import { afterEach, beforeEach, describe, expect, it, jest } from 'bun:test'
import { useSuggestions } from '../../src/composables/use-suggestions'

interface Call {
  query: string
  signal: AbortSignal
  resolve: (results: unknown[] | null) => void
  reject: (error: unknown) => void
}

function harness(options: { debounceMs?: number, minLength?: number, limit?: number } = {}) {
  const calls: Call[] = []
  const events: string[] = []
  const suggestions = useSuggestions<unknown>({
    debounceMs: 150,
    ...options,
    source: (query, { signal }) => new Promise((resolve, reject) => {
      calls.push({ query, signal, resolve, reject })
    }),
    onSearch: q => events.push(`search:${q}`),
    onResults: (q, r) => events.push(`results:${q}:${r.length}`),
    onError: (e, q) => events.push(`error:${q}:${e.message}`),
  })
  return { calls, events, suggestions }
}

/** Let settled promises run their callbacks. */
async function flush(): Promise<void> {
  for (let i = 0; i < 5; i++)
    await Promise.resolve()
}

beforeEach(() => {
  jest.useFakeTimers()
})

afterEach(() => {
  jest.useRealTimers()
})

describe('useSuggestions', () => {
  it('asks once per debounce window, for the last query typed', () => {
    const { calls, suggestions } = harness()
    for (const q of ['b', 'be', 'ber', 'berl'])
      suggestions.search(q)
    jest.advanceTimersByTime(149)
    expect(calls).toHaveLength(0)
    jest.advanceTimersByTime(1)
    expect(calls.map(c => c.query)).toEqual(['berl'])
    suggestions.destroy()
  })

  it('is loading from the first keystroke, through the debounce window', () => {
    const { suggestions } = harness()
    suggestions.search('par')
    expect(suggestions.loading()).toBe(true)
    suggestions.destroy()
  })

  it('aborts the in-flight request when the query changes', () => {
    const { calls, suggestions } = harness()
    suggestions.search('lon')
    jest.advanceTimersByTime(150)
    suggestions.search('lond')
    expect(calls[0]!.signal.aborted).toBe(true)
    jest.advanceTimersByTime(150)
    expect(calls).toHaveLength(2)
    expect(calls[1]!.signal.aborted).toBe(false)
    suggestions.destroy()
  })

  it('never lets a slow first answer overwrite a faster later one', async () => {
    const { calls, suggestions } = harness()
    suggestions.search('ma')
    jest.advanceTimersByTime(150)
    suggestions.search('mad')
    jest.advanceTimersByTime(150)
    calls[1]!.resolve(['Madrid'])
    await flush()
    // The first source ignored its abort and answers late.
    calls[0]!.resolve(['Manchester', 'Marseille'])
    await flush()
    expect(suggestions.results()).toEqual(['Madrid'])
    expect(suggestions.query()).toBe('mad')
    suggestions.destroy()
  })

  it('reports results, empty and error states and fires the callbacks', async () => {
    const { calls, events, suggestions } = harness()
    suggestions.search('ro')
    jest.advanceTimersByTime(150)
    calls[0]!.resolve(['Rome'])
    await flush()
    expect(suggestions.loading()).toBe(false)
    expect(suggestions.empty()).toBe(false)

    suggestions.search('rox')
    jest.advanceTimersByTime(150)
    calls[1]!.resolve([])
    await flush()
    expect(suggestions.empty()).toBe(true)

    suggestions.search('roxy')
    jest.advanceTimersByTime(150)
    calls[2]!.reject(new Error('503'))
    await flush()
    expect(suggestions.error()?.message).toBe('503')
    expect(suggestions.empty()).toBe(false)
    expect(suggestions.results()).toEqual([])
    expect(events).toEqual(['search:ro', 'results:ro:1', 'search:rox', 'results:rox:0', 'search:roxy', 'error:roxy:503'])
    suggestions.destroy()
  })

  it('treats an abort rejection as no failure', async () => {
    const { calls, suggestions } = harness()
    suggestions.search('ab')
    jest.advanceTimersByTime(150)
    const abort = new Error('aborted')
    abort.name = 'AbortError'
    calls[0]!.reject(abort)
    await flush()
    expect(suggestions.error()).toBeNull()
    suggestions.destroy()
  })

  it('asks nothing below minLength and clears what was there', async () => {
    const { calls, suggestions } = harness({ minLength: 3 })
    suggestions.search('osl')
    jest.advanceTimersByTime(150)
    calls[0]!.resolve(['Oslo'])
    await flush()
    suggestions.search('os')
    jest.advanceTimersByTime(500)
    expect(calls).toHaveLength(1)
    expect(suggestions.results()).toEqual([])
    expect(suggestions.loading()).toBe(false)
    suggestions.destroy()
  })

  it('keeps at most limit results', async () => {
    const { calls, suggestions } = harness({ limit: 2 })
    suggestions.search('s')
    jest.advanceTimersByTime(150)
    calls[0]!.resolve(['Sofia', 'Split', 'Seville'])
    await flush()
    expect(suggestions.results()).toEqual(['Sofia', 'Split'])
    suggestions.destroy()
  })

  it('stops for good on destroy', () => {
    const { calls, suggestions } = harness()
    suggestions.search('wi')
    suggestions.destroy()
    jest.advanceTimersByTime(1000)
    suggestions.search('wien')
    jest.advanceTimersByTime(1000)
    expect(calls).toHaveLength(0)
  })
})
