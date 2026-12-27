export interface KineticCameraOptions {
  /** Initial camera X offset. Defaults to 0. */
  x?: number
  /** Initial camera Y offset. Defaults to 0. */
  y?: number
  /** Initial zoom factor. Defaults to 1. */
  zoom?: number
  /** Minimum allowed zoom factor. Defaults to 0.35. */
  minZoom?: number
  /** Maximum allowed zoom factor. Defaults to 3. */
  maxZoom?: number
  /** Exponential friction per second (higher stops faster). Defaults to 6.5. */
  friction?: number
  /** Velocity floor in px/s below which momentum halts. Defaults to 8. */
  stopThreshold?: number
  /** Optional world bounds for clamping pan offsets. */
  bounds?: { minX: number, maxX: number, minY: number, maxY: number }
}

export interface KineticPanEvent {
  dx?: number
  dy?: number
  vx?: number
  vy?: number
  phase?: 'began' | 'changed' | 'ended' | 'cancelled' | string
}

export interface KineticPinchEvent {
  x?: number
  y?: number
  deltaScale?: number
  pinchScale?: number
  phase?: string
}

export interface KineticCameraState {
  x: number
  y: number
  zoom: number
  vx: number
  vy: number
  coasting: boolean
}

export interface KineticCameraControls {
  readonly state: KineticCameraState
  /** Apply a continuous pan gesture event (web pointer or Craft RenderSurface `@pan`). */
  onPan: (event: KineticPanEvent, reduceMotion?: boolean) => KineticCameraState
  /** Apply a focal pinch-zoom gesture event (web wheel or Craft RenderSurface `@pinch`). */
  onPinch: (event: KineticPinchEvent) => KineticCameraState
  /** Advance kinetic momentum by `dtSeconds` (typically from `requestAnimationFrame`). Returns true while still moving. */
  step: (dtSeconds: number) => boolean
  /** Immediately move camera and cancel any active momentum. */
  jumpTo: (x: number, y: number, zoom?: number) => KineticCameraState
  /** Stop any active momentum coasting immediately. */
  halt: () => void
}

/**
 * Cross-platform kinetic 2D camera composable with momentum inertia and focal pinch-zoom.
 * Designed to pair identically with HTML5 `<canvas>` and Craft native `<RenderSurface>`.
 */
export function useKineticCamera(options: KineticCameraOptions = {}): KineticCameraControls {
  const minZoom = options.minZoom ?? 0.35
  const maxZoom = options.maxZoom ?? 3
  const friction = Math.max(0.5, options.friction ?? 6.5)
  const stopThreshold = Math.max(1, options.stopThreshold ?? 8)
  const bounds = options.bounds

  const state: KineticCameraState = {
    x: options.x ?? 0,
    y: options.y ?? 0,
    zoom: Math.min(maxZoom, Math.max(minZoom, options.zoom ?? 1)),
    vx: 0,
    vy: 0,
    coasting: false,
  }

  function clampPosition(): void {
    if (!bounds) return
    if (state.x < bounds.minX) { state.x = bounds.minX; state.vx = 0 }
    else if (state.x > bounds.maxX) { state.x = bounds.maxX; state.vx = 0 }
    if (state.y < bounds.minY) { state.y = bounds.minY; state.vy = 0 }
    else if (state.y > bounds.maxY) { state.y = bounds.maxY; state.vy = 0 }
  }

  function halt(): void {
    state.vx = 0
    state.vy = 0
    state.coasting = false
  }

  function onPan(event: KineticPanEvent, reduceMotion = false): KineticCameraState {
    const phase = event.phase ?? 'changed'
    if (phase === 'began') {
      halt()
    }
    const dx = Number.isFinite(event.dx) ? event.dx! : 0
    const dy = Number.isFinite(event.dy) ? event.dy! : 0
    if (dx !== 0 || dy !== 0) {
      state.x += dx
      state.y += dy
      clampPosition()
    }
    if (phase === 'ended' && !reduceMotion) {
      const vx = Number.isFinite(event.vx) ? event.vx! : 0
      const vy = Number.isFinite(event.vy) ? event.vy! : 0
      const speed = Math.hypot(vx, vy)
      if (speed >= stopThreshold) {
        state.vx = Math.max(-2400, Math.min(2400, vx))
        state.vy = Math.max(-2400, Math.min(2400, vy))
        state.coasting = true
      }
      else {
        halt()
      }
    }
    else if (phase === 'cancelled') {
      halt()
    }
    return state
  }

  function onPinch(event: KineticPinchEvent): KineticCameraState {
    const rawScale = Number.isFinite(event.deltaScale) ? event.deltaScale! : 1
    if (rawScale <= 0 || rawScale === 1) return state
    halt()
    const nextZoom = Math.min(maxZoom, Math.max(minZoom, state.zoom * rawScale))
    const ratio = nextZoom / state.zoom
    if (ratio !== 1) {
      const fx = Number.isFinite(event.x) ? event.x! : 0
      const fy = Number.isFinite(event.y) ? event.y! : 0
      state.x = fx - (fx - state.x) * ratio
      state.y = fy - (fy - state.y) * ratio
      state.zoom = nextZoom
      clampPosition()
    }
    return state
  }

  function step(dtSeconds: number): boolean {
    if (!state.coasting || !Number.isFinite(dtSeconds) || dtSeconds <= 0) return false
    const dt = Math.min(0.05, dtSeconds)
    state.x += state.vx * dt
    state.y += state.vy * dt
    clampPosition()
    const decay = Math.exp(-friction * dt)
    state.vx *= decay
    state.vy *= decay
    if (Math.hypot(state.vx, state.vy) < stopThreshold) {
      halt()
      return false
    }
    return true
  }

  function jumpTo(x: number, y: number, zoom?: number): KineticCameraState {
    halt()
    state.x = x
    state.y = y
    if (zoom !== undefined && Number.isFinite(zoom)) {
      state.zoom = Math.min(maxZoom, Math.max(minZoom, zoom))
    }
    clampPosition()
    return state
  }

  return { state, onPan, onPinch, step, jumpTo, halt }
}
