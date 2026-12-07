import { describe, expect, it } from 'bun:test'
import { SIGNALS_HELPERS_RUNTIME } from '../../src/client/signals-helpers-runtime'
import { SIGNALS_PIPE_RUNTIME } from '../../src/client/signals-pipe-runtime'
import { generateSignalsRuntimeDev } from '../../src/signals'

function loadPipeRuntime(): Record<string, any> {
  const prelude = `
    let activeEffect = null;
    const targetMap = new WeakMap();
    const dependencyTracker = { track() {} };
    function notifySubscribers() {}
    ${SIGNALS_HELPERS_RUNTIME}
    globalHelpers.upper = value => String(value).toUpperCase();
    function __stxCompileScoped(scope, extra, body) {
      const names = Object.keys(scope);
      const fn = new Function(...names, body);
      fn.__stxNames = names;
      return fn;
    }
    function __stxArgs(fn, scope) { return fn.__stxNames.map(name => scope[name]); }
  `
  return new Function(`${prelude}\n${SIGNALS_PIPE_RUNTIME}\nreturn { parsePipeExpression, executePipeExpression, globalHelpers }`)() as any
}

describe('signals pipe runtime boundary', () => {
  it('assembles the pipe fragment exactly once', () => {
    const runtime = generateSignalsRuntimeDev()
    const first = runtime.indexOf(SIGNALS_PIPE_RUNTIME)

    expect(first).toBeGreaterThan(-1)
    expect(runtime.indexOf(SIGNALS_PIPE_RUNTIME, first + 1)).toBe(-1)
  })

  it('parses and executes chained pipes without mistaking logical OR', () => {
    const { parsePipeExpression, executePipeExpression } = loadPipeRuntime()
    const parsed = parsePipeExpression('(name || fallback) | upper', {})

    expect(parsed.pipes).toEqual([{ name: 'upper', args: [] }])
    expect(executePipeExpression(parsed.valueExpr, parsed.pipes, { name: '', fallback: 'ada' })).toBe('ADA')
  })

  it('provides built-in bytes, shortPath, duration, and number formatting pipes', () => {
    const { parsePipeExpression, executePipeExpression } = loadPipeRuntime()
    const run = (expr: string, scope: Record<string, unknown>) => {
      const parsed = parsePipeExpression(expr, scope)
      return executePipeExpression(parsed.valueExpr, parsed.pipes, scope)
    }

    expect(run('size | bytes', { size: 0 })).toBe('0 B')
    expect(run('size | bytes', { size: 512 })).toBe('512 B')
    expect(run('size | bytes', { size: 1536 })).toBe('1.5 KB')
    expect(run('size | bytes:2', { size: 1024 * 1024 * 2.5 })).toBe('2.5 MB')
    expect(run('size | formatBytes', { size: 3 * 1024 ** 3 })).toBe('3 GB')

    expect(run('p | shortPath', { p: '/Users/chris/Library/Caches' })).toBe('~/Library/Caches')
    expect(run('p | shortPath', { p: '/home/ada/projects' })).toBe('~/projects')
    expect(run('p | shortPath:"/custom/home"', { p: '/custom/home/docs' })).toBe('~/docs')

    expect(run('ms | duration', { ms: 250 })).toBe('250ms')
    expect(run('ms | duration', { ms: 3400 })).toBe('3.4s')
    expect(run('ms | duration', { ms: 135000 })).toBe('2m 15s')
    expect(run('ms | duration', { ms: 4320000 })).toBe('1h 12m')

    expect(run('n | number', { n: 1234567 })).toContain('234')
  })
})
