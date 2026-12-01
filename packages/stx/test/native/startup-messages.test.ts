import type { NativeBridgeInterface } from '../../src/native/bridge/protocol'
import { expect, test } from 'bun:test'
import { createDocument, createNode } from '../../src/native/compiler/ir'
import { prepareNativeApp, prepareSharedNativeScreen } from '../../src/native/runtime/shared-screen'
import { restoreGlobalsAfterEach } from '../../test-utils/native-globals'

restoreGlobalsAfterEach(['craft', 'localStorage', 'sessionStorage', '__stxNativeParams'])

function bridgeWithQueuedEvents(): NativeBridgeInterface {
  return {
    platform: 'android',
    initialAppState: 'inactive',
    capabilities: ['lifecycle'],
    postMessage() {},
    onMessage(listener) {
      const messages = [
        { type: 'APP_STATE', payload: { state: 'background' } },
        { type: 'ROUTE_PARAMS', payload: { params: { order: 'first' } } },
        { type: 'APP_STATE', payload: { state: 'active' } },
        { type: 'ROUTE_PARAMS', payload: { params: { order: 'current' } } },
      ]
      for (const message of messages)
        listener(JSON.stringify(message))
    },
  }
}

test('a native screen sees the latest lifecycle state and params from the host startup queue', () => {
  const document = createDocument(createNode('View'), { exports: {}, functions: [], code: '' })
  const screen = prepareSharedNativeScreen(document, { entries: [] }, bridgeWithQueuedEvents())
  try {
    const craft = (globalThis as typeof globalThis & {
      craft: { lifecycle: { getState: () => string }, route: { params: Record<string, string> } }
    }).craft
    expect(craft.lifecycle.getState()).toBe('active')
    expect(craft.route.params).toEqual({ order: 'current' })
  }
  finally {
    screen.unmount()
  }
})

test('the native app receives the latest lifecycle state before running its entrypoint', () => {
  const app = prepareNativeApp(bridgeWithQueuedEvents())
  let state: string | undefined
  try {
    app.start((craft) => { state = craft.lifecycle.getState() })
    expect(state).toBe('active')
  }
  finally {
    app.unmount()
  }
})
