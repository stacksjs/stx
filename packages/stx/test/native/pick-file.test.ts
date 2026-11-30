/**
 * `craft.files.pickFile` reaches a screen under the `files` capability, and a
 * test answers it with `native('Files', 'pickFile')`: HQ gated a message's
 * attachment and a route's .gpx import on it, and stayed hidden on the phone
 * because the bridge built craft.files without it.
 */
import { afterEach, expect, it } from 'bun:test'
import { compileNativeScreen, mountNativeScreen, unmountAllNativeScreens } from '../../src/native/testing'

afterEach(() => unmountAllNativeScreens())

const SCREEN = `<script client>
const name = state('')
const offered = !!(window.craft && window.craft.files && window.craft.files.pickFile)
async function choose() {
  const files = await craft.files.pickFile({ contentTypes: ['gpx', 'application/gpx+xml'] })
  name.set(files ? files.map(file => file.name).join(', ') : 'closed')
}
window.probe = { offered, choose }
</script>
<section>
  <p testID="name">{{ name() }}</p>
</section>`

const course = { path: '/tmp/craft-files/E5/tempo.gpx', name: 'tempo.gpx', type: 'application/gpx+xml', size: 9100 }

it.each(['ios', 'android'] as const)('answers pickFile from native() under the files capability on %s', async (platform) => {
  const { code } = await compileNativeScreen(SCREEN)
  const asked: unknown[][] = []
  let answer: unknown = [course]
  const phone = mountNativeScreen(code, 'Screen', {
    platform,
    capabilities: ['files'],
    native: (module, method, args) => {
      if (module === 'Files' && method === 'pickFile') {
        asked.push(args)
        return answer
      }
      return null
    },
  })
  await phone.settle()
  expect(phone.context.probe.offered).toBe(true)

  await phone.context.probe.choose()
  await phone.settle()
  expect(asked).toEqual([[{ contentTypes: ['gpx', 'application/gpx+xml'] }]])
  expect(phone.natives).toContain('Files.pickFile')
  expect(phone.byTestID('name')!.children.join('')).toContain('tempo.gpx')

  answer = []
  await phone.context.probe.choose()
  await phone.settle()
  expect(phone.byTestID('name')!.children.join('')).toContain('closed')
}, 30_000)

it('is not offered without the files capability', async () => {
  const { code } = await compileNativeScreen(SCREEN)
  const phone = mountNativeScreen(code, 'Screen', { capabilities: [] })
  await phone.settle()
  expect(phone.context.probe.offered).toBe(false)
}, 30_000)

it('answers from the files option, recording what was asked', async () => {
  const { code } = await compileNativeScreen(SCREEN)
  const phone = mountNativeScreen(code, 'Screen', { files: { pickFile: [course] } })
  await phone.settle()
  expect(phone.context.probe.offered).toBe(true)
  await phone.context.probe.choose()
  await phone.settle()
  expect(phone.picks).toEqual([{ method: 'pickFile', contentTypes: ['gpx', 'application/gpx+xml'] }])
  expect(phone.byTestID('name')!.children.join('')).toContain('tempo.gpx')
}, 30_000)
