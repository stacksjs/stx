/**
 * A server script can stop a build on purpose (stacksjs/stx#2324): an error
 * thrown with `stxBuildFailure: true` is reported to `onServerScriptError` as
 * kind `build`, from a page's script and from a component's, where an
 * ordinary thrown error stays the quiet fallback it has always been.
 */
import { describe, expect, it } from 'bun:test'
import { isDeclaredBuildFailure } from '../src/variable-extractor'
import { layout, page, renderApp } from './router/spa-harness'

const THROW = `<script server>
const error = new Error('Invalid input at paths./a')
error.stxBuildFailure = true
throw error
</script>`

async function failuresFor(files: Record<string, string>) {
  const failures: Array<{ kind: string, message: string, sourcePath: string }> = []
  const app = await renderApp({ 'layouts/app.stx': layout(''), ...files }, { '/': 'pages/index.stx' }, { onServerScriptError: (f: never) => failures.push(f) })
  await app.dispose()
  return failures
}

describe('declared build failures', () => {
  it('recognises the flag', () => {
    expect(isDeclaredBuildFailure(Object.assign(new Error('x'), { stxBuildFailure: true }))).toBe(true)
    expect(isDeclaredBuildFailure(new Error('x'))).toBe(false)
  })

  it('are reported from a component', async () => {
    const failures = await failuresFor({
      'components/Strict.stx': `${THROW}\n<p>never</p>`,
      'pages/index.stx': page('app', '<Strict />'),
    })
    expect(failures).toEqual([{ kind: 'build', message: 'Invalid input at paths./a', sourcePath: expect.stringContaining('Strict.stx') } as never])
  }, 20_000)

  it('are reported from a page', async () => {
    const failures = await failuresFor({ 'pages/index.stx': page('app', `${THROW}\n<p>page</p>`) })
    expect(failures.map(f => [f.kind, f.message])).toEqual([['build', 'Invalid input at paths./a']])
  }, 20_000)

  it('leave an ordinary thrown error in a component quiet', async () => {
    const failures = await failuresFor({
      'components/Loose.stx': `<script server>\nthrow new Error('plain')\n</script>\n<p>x</p>`,
      'pages/index.stx': page('app', '<Loose />'),
    })
    expect(failures).toEqual([])
  }, 20_000)
})
