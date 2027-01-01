import { expect, it } from 'bun:test'
import { getCssEngineStamp, loadCssEngine } from '../src/dev-server/ts-css'

it('names the CSS engine before loading it as it does after', async () => {
  const before = getCssEngineStamp()
  expect(before).not.toBe('')
  expect(await loadCssEngine()).not.toBeNull()
  expect(getCssEngineStamp()).toBe(before)
})
