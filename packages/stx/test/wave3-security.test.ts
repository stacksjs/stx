import { describe, expect, test } from 'bun:test'
import { sanitize } from '../../sanitizer/src/sanitizer'
import { useOutbox } from '../src/composables/use-outbox'
import { configureSafeEvaluator, createSafeFunction } from '../src/safe-evaluator'
import { buildSuspenseResolveScript } from '../src/streaming'

describe('stx Wave-3 security & offline hardening', () => {
  test('safeEvaluate blocks template-literal string-brace breakout and escaped bracket keys', () => {
    expect(() => createSafeFunction('`${"}" + process.exit()}`', [])).toThrow()
    expect(() => createSafeFunction('`${"}" + eval("1+1")}`', [])).toThrow()
    configureSafeEvaluator({ allowBracketNotation: true })
    try {
      expect(() => createSafeFunction('obj["\\x63onstructor"]', ['obj'])).toThrow()
      expect(() => createSafeFunction('obj["\\u0063onstructor"]', ['obj'])).toThrow()
    }
    finally {
      configureSafeEvaluator({ allowBracketNotation: false })
    }
  })

  test('buildSuspenseResolveScript escapes ${...}, trailing backslash-backtick, and </script>', async () => {
    const script = await buildSuspenseResolveScript('box', Promise.resolve('hello ${alert(1)} \\` </script ><script>x</script>'))
    expect(script).toContain('\\${alert(1)}')
    expect(script).toContain('\\\\\\`')
    expect(script).not.toContain('</script >')
    expect(script).toContain('<\\/script >')
    const errScript = await buildSuspenseResolveScript('box', Promise.reject(new Error("bad');alert(1)//</script>")))
    expect(errScript).not.toContain("');alert(1)")
    expect(errScript).not.toContain('</script></script>')
  })

  test('sanitizer strips all tags when allowedTags: [] and blocks form/svg by default', () => {
    expect(sanitize('<p>hello</p><svg></svg>', { allowedTags: [] })).toBe('hello')
    const def = sanitize('<p>ok</p><form><input name="pw"></form><svg></svg>')
    expect(def).toContain('<p>ok</p>')
    expect(def).not.toContain('<form')
    expect(def).not.toContain('<input')
    expect(def).not.toContain('<svg')
  })

  test('useOutbox serializes concurrent same-lane foreground sends in order', async () => {
    const order: string[] = []
    let releaseFirst!: () => void
    const firstGate = new Promise<void>(resolve => { releaseFirst = resolve })
    const outbox = useOutbox(`wave3-order-${Date.now()}`, {
      storage: null,
      orderKey: () => 'lane-1',
      fetch: async (_url, init) => {
        const body = String(init?.body ?? '')
        order.push(`start:${body}`)
        if (body === 'first') await firstGate
        order.push(`end:${body}`)
        return new Response('ok', { status: 200 })
      },
    })
    const p1 = outbox.send('/api/test', { method: 'POST', body: 'first' })
    const p2 = outbox.send('/api/test', { method: 'POST', body: 'second' })
    const r2 = await p2
    expect(r2.status).toBe('queued')
    releaseFirst()
    await p1
    await outbox.flush(true)
    expect(order).toEqual(['start:first', 'end:first', 'start:second', 'end:second'])
    outbox.stop()
  })
})
