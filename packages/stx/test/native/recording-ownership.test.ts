import { expect, test } from 'bun:test'
import { STXBridge } from '../../src/native/bridge/protocol'
import { installCraftBridge } from '../../src/native/runtime/craft-bridge'

function setup(owned: boolean, secureInsert = false) {
  const sent: any[] = []
  let receive: (raw: string) => void = () => {}
  const native = {
    capabilities: [
      'storage', 'geolocation', 'heartRate', 'crypto', 'secureStorage',
      ...(owned ? ['storageSetIfAbsent', 'storageCompareAndSet', 'locationRecordingOwnership', 'heartRateRecordingOwnership', 'locationRecordingIntentIdentity', 'heartRateRecordingIntentIdentity'] : []),
      ...(secureInsert ? ['secureStorageSetIfAbsent'] : []),
    ],
    postMessage(raw: string) { sent.push(JSON.parse(raw)) },
    onMessage(callback: (raw: string) => void) { receive = callback },
  }
  const protocol = new STXBridge()
  protocol.initialize(native)
  const craft = installCraftBridge(protocol, native, {})
  return { craft, sent, resolve(data: unknown = []) {
    const request = sent.at(-1)
    receive(JSON.stringify({ type: 'API_RESPONSE', correlationId: request.id, payload: { version: 1, requestId: request.id, data } }))
  } }
}

test('atomic secure insertion uses its own host capability and preserves the result', async () => {
  const legacy = setup(true)
  expect(legacy.craft.capabilities.secureStorageSetIfAbsent).toBe(false)
  await expect(legacy.craft.secureStorage.setIfAbsent('visitor', 'new-guest')).rejects
    .toMatchObject({ code: 'SECURE_STORAGE_SET_IF_ABSENT_UNSUPPORTED' })
  expect(legacy.sent).toEqual([])

  const host = setup(false, true)
  expect(host.craft.capabilities.secureStorageSetIfAbsent).toBe(true)
  expect(host.craft.capabilities.storageSetIfAbsent).toBe(false)
  for (const [candidate, inserted] of [['first-guest', true], ['later-guest', false]] as const) {
    const answer = host.craft.secureStorage.setIfAbsent('visitor', candidate)
    expect(host.sent.at(-1).payload).toMatchObject({ module: 'SecureStorage', method: 'setIfAbsent', args: ['visitor', candidate] })
    host.resolve(inserted)
    expect(await answer).toBe(inserted)
  }
})

test('conditional storage checkpoints require a capable host and preserve false conflicts', async () => {
  const old = setup(false)
  expect(old.craft.capabilities.storageCompareAndSet).toBe(false)
  await expect(old.craft.storage.compareAndSet('draft', { id: 'A' }, { id: 'B' })).rejects.toMatchObject({ code: 'STORAGE_COMPARE_AND_SET_UNSUPPORTED' })
  expect(old.sent).toEqual([])
  expect(old.craft.capabilities.storageSetIfAbsent).toBe(false)
  await expect(old.craft.storage.setIfAbsent('draft', null)).rejects.toMatchObject({ code: 'STORAGE_SET_IF_ABSENT_UNSUPPORTED' })
  expect(old.sent).toEqual([])
  const host = setup(true)
  expect(host.craft.capabilities.storageCompareAndSet).toBe(true)
  const answer = host.craft.storage.compareAndSet('draft', { id: 'A' }, { id: 'B' })
  expect(host.sent.at(-1).payload).toMatchObject({ module: 'Storage', method: 'compareAndSet', args: ['draft', { id: 'A' }, { id: 'B' }] })
  host.resolve(false)
  expect(await answer).toBe(false)
  const registered = host.craft.storage.setIfAbsent('draft', null)
  expect(host.sent.at(-1).payload).toMatchObject({ module: 'Storage', method: 'setIfAbsent', args: ['draft', null] })
  host.resolve(false)
  expect(await registered).toBe(false)
})

for (const [namespace, module] of [['location', 'Location'], ['heartRate', 'HeartRate']] as const) {
  test(`${namespace} preserves native ownership capability and each operation's identity`, async () => {
    const host = setup(true)
    expect(host.craft.capabilities[`${namespace}RecordingOwnership`]).toBe(true)
    for (const method of ['pauseRecording', 'resumeRecording', 'stopRecording', 'readRecording', 'getRecordingState', 'acknowledgeRecording']) {
      const options = method === 'readRecording' && namespace === 'heartRate' ? { expectedId: 'recording-B', since: 125 } : { expectedId: 'recording-B' }
      const answer = host.craft[namespace][method](options)
      expect(host.sent.at(-1).payload).toMatchObject({ module, method, args: [options] })
      host.resolve()
      await answer
    }
  })

  test(`${namespace} rejects guarded operations on older hosts without issuing native calls`, async () => {
    const host = setup(false)
    expect(host.craft.capabilities[`${namespace}RecordingOwnership`]).toBe(false)
    for (const method of ['pauseRecording', 'resumeRecording', 'stopRecording', 'readRecording', 'getRecordingState', 'acknowledgeRecording'])
      await expect(host.craft[namespace][method]({ expectedId: 'recording-B' })).rejects.toMatchObject({ code: 'RECORDING_OWNERSHIP_UNSUPPORTED' })
    expect(host.sent).toEqual([])
  })
}

for (const [namespace, module] of [['location', 'Location'], ['heartRate', 'HeartRate']] as const) {
  test(`${namespace} starts the exact persisted intent and rejects response mismatches`, async () => {
    const old = setup(false)
    await expect(old.craft[namespace].startRecording({ recordingId: 'planned' })).rejects.toMatchObject({ code: 'RECORDING_INTENT_IDENTITY_UNSUPPORTED' })
    expect(old.sent).toEqual([])
    const host = setup(true)
    expect(host.craft.capabilities[`${namespace}RecordingIntentIdentity`]).toBe(true)
    const answer = host.craft[namespace].startRecording({ recordingId: 'planned' })
    expect(host.sent.at(-1).payload).toMatchObject({ module, method: 'startRecording', args: [{ recordingId: 'planned' }] })
    host.resolve({ id: 'planned' })
    expect(await answer).toMatchObject({ id: 'planned' })
    const mismatch = host.craft[namespace].startRecording({ recordingId: 'next' })
    host.resolve({ id: 'foreign' })
    await expect(mismatch).rejects.toMatchObject({ code: 'RECORDING_CONFLICT' })
    const before = host.sent.length
    for (const recordingId of ['', '  ', null, undefined, 42])
      await expect(host.craft[namespace].startRecording({ recordingId })).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' })
    expect(host.sent.length).toBe(before)
  })
}

test('secure UUIDs cross the public native capability boundary', async () => {
  const host = setup(true)
  expect(host.craft.capabilities.crypto).toBe(true)
  const answer = host.craft.crypto.randomUUID()
  expect(host.sent.at(-1).payload).toMatchObject({ module: 'Crypto', method: 'randomUUID', args: [] })
  host.resolve('c4847342-93ce-4b80-bdc1-d26075fbc1d3')
  expect(await answer).toBe('c4847342-93ce-4b80-bdc1-d26075fbc1d3')
})

test('location changes a running recording\'s power mode only on a host that has it', async () => {
  const old = setup(true)
  await expect(old.craft.location.setRecordingPowerMode({ expectedId: 'recording-B', powerMode: 'saver' }))
    .rejects.toMatchObject({ code: 'RECORDING_POWER_MODE_UNSUPPORTED' })
  expect(old.sent).toEqual([])

  const sent: any[] = []
  let receive: (raw: string) => void = () => {}
  const native = {
    capabilities: ['storage', 'geolocation', 'locationRecordingOwnership', 'locationRecordingIntentIdentity', 'locationRecordingPowerMode'],
    postMessage(raw: string) { sent.push(JSON.parse(raw)) },
    onMessage(callback: (raw: string) => void) { receive = callback },
  }
  const protocol = new STXBridge()
  protocol.initialize(native)
  const craft = installCraftBridge(protocol, native, {}) as any
  for (const invalid of [{ powerMode: 'saver' }, { expectedId: 'recording-B', powerMode: 'battery' }])
    await expect(craft.location.setRecordingPowerMode(invalid)).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' })
  expect(sent).toEqual([])
  const answer = craft.location.setRecordingPowerMode({ expectedId: 'recording-B', powerMode: 'auto' })
  const request = sent.at(-1)
  expect(request.payload).toMatchObject({ module: 'Location', method: 'setRecordingPowerMode', args: [{ expectedId: 'recording-B', powerMode: 'auto' }] })
  receive(JSON.stringify({ type: 'API_RESPONSE', correlationId: request.id, payload: { version: 1, requestId: request.id, data: { id: 'recording-B', active: true, powerMode: 'auto', effectivePowerMode: 'default' } } }))
  expect(await answer).toMatchObject({ powerMode: 'auto', effectivePowerMode: 'default' })
})
