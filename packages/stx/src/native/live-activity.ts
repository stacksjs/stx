/** ActivityKit presentation data. Times are Unix epoch milliseconds. */
export interface NativeLiveActivityState {
  status?: string
  staleStatus?: string
  detail?: string
  distanceMeters?: number
  showsDistance?: boolean
  heartRate?: number | null
  durationSeconds?: number
  remainingSeconds?: number | null
  progress?: number
  timerStartedAt?: number | null
  timerEndsAt?: number | null
  paused?: boolean
  staleAt?: number | null
  /**
   * Staged progress, for an order, a delivery or a booking: the number of
   * segments in the bar, from 2 to 12. With it the activity shows `status`
   * over `detail`, the segmented bar and `actions`, in place of the timer.
   */
  steps?: number | null
  /** The stage reached, 1-based. 0 fills no segment. */
  step?: number | null
  /** How much of the current stage's segment is filled, 0 to 1. Left out, it is full. */
  stepProgress?: number | null
  /** The compact island's trailing text, at most 16 characters. */
  trailingText?: string | null
  /** At most two buttons. A widget runs no app code, so each opens the app at its link. */
  actions?: NativeLiveActivityAction[] | null
  /** A few words before `detail` in a tone of their own: "On-time" before "Arriving now". */
  detailAccent?: string | null
  detailAccentTone?: 'positive' | 'warning' | null
  /** A row of `max` stars (1 to 5) in place of the bar, `value` of them filled. */
  rating?: { max: number, value?: number } | null
}

export interface NativeLiveActivityAction {
  label: string
  deepLink: string
}

/** The last state an activity shows, and for how long it stays once ended. */
export interface NativeLiveActivityFinalState extends NativeLiveActivityState {
  /**
   * Keep the final state on the Lock Screen for this many seconds. The system
   * allows four hours at most. Left out or 0, the activity leaves at once.
   */
  dismissAfterSeconds?: number
}

export interface NativeLiveActivityOptions extends NativeLiveActivityState {
  /** Stable application identifier; starting it again reattaches to the activity. */
  activityId: string
  title: string
  symbol?: string
  deepLink?: string
  tint?: string
  /** Ask for a push token, so a server can update the activity while the app is suspended. */
  remoteUpdates?: boolean
}

export interface NativeLiveActivities {
  isAvailable: () => Promise<boolean>
  list: () => Promise<Array<{ id: string, activityId: string, title: string }>>
  start: (options: NativeLiveActivityOptions) => Promise<{ id: string }>
  update: (id: string, state: NativeLiveActivityState) => Promise<unknown>
  end: (id: string, state?: NativeLiveActivityFinalState) => Promise<unknown>
  /** The activity's APNs token as hex, or null. Absent on hosts that predate remote updates. */
  pushToken?: (id: string) => Promise<string | null>
}

export interface NativeLiveActivityController {
  update: (next: NativeLiveActivityOptions | null) => Promise<void>
  /**
   * End the activity this controller owns. With a final state it ends on that
   * state, and `dismissAfterSeconds` leaves it on the Lock Screen to be read.
   * The final state belongs to this one ending: an update that starts the
   * activity again discards it.
   */
  end: (finalState?: NativeLiveActivityFinalState) => Promise<void>
}

/**
 * One declarative activity. Updates serialize and coalesce while native work is
 * pending. A stop or replacement during start waits for its id, then ends that
 * exact activity. Disposing a screen need not end a session running off-screen.
 */
export function createLiveActivity(bridge: NativeLiveActivities | null | undefined, onError?: (error: unknown) => void): NativeLiveActivityController {
  let desired: NativeLiveActivityOptions | null = null
  let desiredJSON = 'null'
  let revision = 0
  let applied = 0
  let current: { id: string, activityId: string } | null = null
  let shown = ''
  let farewell: NativeLiveActivityFinalState | undefined
  let pending: Promise<void> | null = null

  async function drain() {
    while (applied !== revision) {
      const mine = revision
      const next = desired
      const json = desiredJSON
      try {
        if (current && current.activityId !== next?.activityId) {
          // Only an ending says goodbye: a replacement leaves at once.
          const last = next ? undefined : farewell
          farewell = undefined
          if (last) await bridge!.end(current.id, last)
          else await bridge!.end(current.id)
          current = null
          shown = ''
        }
        if (next && !current) {
          if (await bridge!.isAvailable()) {
            const result = await bridge!.start(next)
            if (!result?.id) throw new Error('Live Activities returned no activity id')
            current = { id: result.id, activityId: next.activityId }
            shown = json
          }
        }
        else if (next && current && json !== shown) {
          await bridge!.update(current.id, next)
          shown = json
        }
      }
      catch (error) {
        onError?.(error)
      }
      applied = mine
    }
  }

  function update(next: NativeLiveActivityOptions | null): Promise<void> {
    if (!bridge) return Promise.resolve()
    const json = JSON.stringify(next)
    if (next) farewell = undefined
    if (json !== desiredJSON) {
      desiredJSON = json
      desired = next ? JSON.parse(json) : null
      revision++
    }
    if (!pending && applied !== revision)
      pending = drain().finally(() => {
        pending = null
        // A native callback can queue a new state after drain's last loop,
        // before this finalizer runs. Deliver it before resolving callers.
        if (applied !== revision) return update(desired)
      })
    return pending ?? Promise.resolve()
  }

  function end(finalState?: NativeLiveActivityFinalState): Promise<void> {
    farewell = finalState ? JSON.parse(JSON.stringify(finalState)) : undefined
    return update(null)
  }

  return { update, end }
}
