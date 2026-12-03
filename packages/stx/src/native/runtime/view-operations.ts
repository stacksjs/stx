import type { STXBridge } from '../bridge/protocol'

export interface NativeFocusOptions { mode?: 'keyboard' | 'accessibility', signal?: AbortSignal }
export interface NativeViewBounds {
  x: number
  y: number
  width: number
  height: number
  viewportWidth: number
  viewportHeight: number
  unit: 'points' | 'dp'
  coordinateSpace: 'screenViewport'
}
/** A point as `{ latitude, longitude }`, or `[longitude, latitude]` as GeoJSON writes one. */
export type NativeMapCoordinate = { latitude: number, longitude: number } | readonly [number, number]
/** `{ north, south, east, west }`, or `[[west, south], [east, north]]`. */
export type NativeMapBounds = { north: number, south: number, east: number, west: number } | readonly [readonly [number, number], readonly [number, number]]
export interface NativeMapFlyToOptions {
  center?: NativeMapCoordinate
  /** Web map zoom level: 0 shows the world in 256 points. */
  zoom?: number
  span?: { latitudeDelta: number, longitudeDelta: number }
  pitch?: number
  heading?: number
  /** Milliseconds; the host's own pace when left out, a jump at 0. */
  duration?: number
}
export interface NativeMapCamera {
  center?: NativeMapCoordinate
  /** Metres from the camera to the centre. */
  distance?: number
  pitch?: number
  heading?: number
}
/** The `Map` module's moves, by node id: what a `<Map>` ref's `flyTo`, `fitBounds` and `animateCamera` send. */
export type NativeMapCameraMethod = 'flyTo' | 'fitBounds' | 'animateCamera'

export interface NativeViewOperations {
  readonly capabilities: { focus: boolean, measure: boolean, nonModalPresentation: boolean, mapCamera: boolean }
  focus: (nodeId: string, options?: NativeFocusOptions) => Promise<true>
  measure: (nodeId: string) => Promise<NativeViewBounds>
  mapCamera: (nodeId: string, method: NativeMapCameraMethod, options: Record<string, unknown>) => Promise<true>
}

export function nativeViewError(code: string, message: string): Error & { code: string } {
  return Object.assign(new Error(message), { code })
}

/** Craft #373: stable node ids and logical viewport coordinates, not DOM geometry. */
export function createNativeViewOperations(
  protocol: Pick<STXBridge, 'callNativeAPI'>,
  capabilities: readonly string[],
  beforeRequest: () => void,
): NativeViewOperations {
  const supported = new Set(capabilities)
  function prepare(capability: string): void {
    if (!supported.has(capability))
      throw nativeViewError('UNSUPPORTED', `This Craft host does not advertise ${capability}`)
    beforeRequest()
  }
  return {
    capabilities: {
      focus: supported.has('viewFocus'),
      measure: supported.has('viewMeasure'),
      nonModalPresentation: supported.has('viewNonModalPresentation'),
      mapCamera: supported.has('mapCamera'),
    },
    async focus(nodeId, options = {}) {
      if (options.signal?.aborted) throw nativeViewError('CANCELLED', 'Native focus was cancelled')
      const mode = options.mode ?? 'keyboard'
      if (mode !== 'keyboard' && mode !== 'accessibility')
        throw nativeViewError('INVALID_ARGUMENT', 'View.focus mode must be keyboard or accessibility')
      prepare('viewFocus')
      const result = await protocol.callNativeAPI('View', 'focus', { nodeId, mode })
      if (options.signal?.aborted) throw nativeViewError('CANCELLED', 'Native focus was cancelled')
      if (result !== true) throw nativeViewError('INVALID_RESPONSE', 'View.focus did not confirm focus')
      return true
    },
    async measure(nodeId) {
      prepare('viewMeasure')
      const box = await protocol.callNativeAPI<NativeViewBounds>('View', 'measure', { nodeId })
      if (!box || !['x', 'y', 'width', 'height', 'viewportWidth', 'viewportHeight'].every(key => typeof box[key as keyof NativeViewBounds] === 'number' && Number.isFinite(box[key as keyof NativeViewBounds]))
        || box.width < 0 || box.height < 0 || box.viewportWidth < 0 || box.viewportHeight < 0
        || !['points', 'dp'].includes(box.unit) || box.coordinateSpace !== 'screenViewport')
        throw nativeViewError('INVALID_RESPONSE', 'View.measure returned invalid viewport bounds')
      return box
    },
    async mapCamera(nodeId, method, options) {
      checkMapCamera(method, options)
      prepare('mapCamera')
      const result = await protocol.callNativeAPI('Map', method, { ...options, nodeId })
      if (result !== true) throw nativeViewError('INVALID_RESPONSE', `Map.${method} did not confirm the move`)
      return true
    },
  }
}

function finite(value: unknown): value is number { return typeof value === 'number' && Number.isFinite(value) }

function checkCoordinate(name: string, value: unknown): void {
  if (value === undefined) return
  const [longitude, latitude] = Array.isArray(value) ? value : [(value as { longitude?: unknown })?.longitude, (value as { latitude?: unknown })?.latitude]
  if (!finite(latitude) || !finite(longitude) || Math.abs(latitude) > 90 || Math.abs(longitude) > 180)
    throw nativeViewError('INVALID_ARGUMENT', `${name} is { latitude, longitude } or [longitude, latitude], inside the world`)
}

/** Refused here, before the bridge, with the codes the hosts use. */
function checkMapCamera(method: string, options: Record<string, unknown>): void {
  if (method !== 'flyTo' && method !== 'fitBounds' && method !== 'animateCamera')
    throw nativeViewError('INVALID_ARGUMENT', `Unknown map move ${method}`)
  if (options.duration !== undefined && (!finite(options.duration) || options.duration < 0))
    throw nativeViewError('INVALID_ARGUMENT', `Map.${method} duration is milliseconds, 0 or more`)
  for (const key of ['zoom', 'pitch', 'heading', 'padding'] as const) {
    if (options[key] !== undefined && !finite(options[key]))
      throw nativeViewError('INVALID_ARGUMENT', `Map.${method} ${key} must be a number`)
  }
  if (method === 'flyTo') checkCoordinate('flyTo center', options.center)
  if (method === 'animateCamera') {
    const camera = options.camera as Record<string, unknown> | undefined
    if (!camera || typeof camera !== 'object') throw nativeViewError('INVALID_ARGUMENT', 'animateCamera needs a camera')
    checkCoordinate('animateCamera center', camera.center)
    for (const key of ['distance', 'pitch', 'heading'] as const) {
      if (camera[key] !== undefined && !finite(camera[key])) throw nativeViewError('INVALID_ARGUMENT', `animateCamera ${key} must be a number`)
    }
  }
  if (method === 'fitBounds') {
    const bounds = options.bounds as any
    const [west, south, east, north] = Array.isArray(bounds)
      ? [bounds[0]?.[0], bounds[0]?.[1], bounds[1]?.[0], bounds[1]?.[1]]
      : [bounds?.west, bounds?.south, bounds?.east, bounds?.north]
    if (![west, south, east, north].every(finite) || north <= south || Math.abs(north) > 90 || Math.abs(south) > 90 || Math.abs(east) > 180 || Math.abs(west) > 180)
      throw nativeViewError('INVALID_ARGUMENT', 'fitBounds needs { north, south, east, west } or [[west, south], [east, north]]')
  }
}
