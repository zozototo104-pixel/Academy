import { campusRoute, floorOf, liftStop, type Vec2 } from './campus-data'

export type CampusTaskKind = 'assignment' | 'reading' | 'exam' | 'meeting' | 'lecture' | 'payment'
const destinationByKind: Record<CampusTaskKind, string> = {
  assignment: 'study-hall',
  reading: 'study-hall',
  exam: 'faculty-exams',
  meeting: 'meetings',
  lecture: 'lecture-hall',
  payment: 'finance-scholarships',
}
export function campusTaskDestination(kind: CampusTaskKind) {
  return destinationByKind[kind]
}

type Location = Vec2 & { floor: number }
type Stage = 'walk' | 'lift' | 'arrival'
export type GuidedWalkResult = 'arrived' | 'cancelled' | 'unavailable'
type Scene = {
  location: () => Location;
  guide: (id: string | null) => void;
  followGuidePoint: (point: Vec2, heading: number) => void;
  // Only called at a lift landing. No implementation should visit the final stop.
  rideLift: (floor: number, signal: AbortSignal) => Promise<boolean>;
}
type FrameClock = {
  request: (fn: (tick: number) => void) => number;
  cancel: (id: number) => void;
}
const browserClock = {
  request: (fn: (tick: number) => void) => requestAnimationFrame(fn),
  cancel: (id: number) => cancelAnimationFrame(id),
}
const separation = (a: Vec2, b: Vec2) => Math.hypot(a.x - b.x, a.z - b.z)
// The badge can direct a closed task to the separate appeals desk; the map can auto-walk to Dr. Mohammad's office.
const STOPS = new Set([...Object.values(destinationByKind), 'exams-appeals', 'lecturer', 'director-office'])
const validFloor = (value: number) => Number.isInteger(value) && value >= 0 && value <= 2

// Same pathfinder and movement API as the invitation arrival. A paused
// frame clock cannot fast-forward the avatar through the whole journey.
function walkLeg(scene: Scene, path: Vec2[], signal: AbortSignal, clock: FrameClock): Promise<boolean> {
  if (signal.aborted || !path.length || path.some(p => !Number.isFinite(p.x) || !Number.isFinite(p.z))) {
    return Promise.resolve(false)
  }
  const points = path.filter((point, i) => i === 0 || separation(point, path[i - 1]) > 0)
  if (points.length === 1) return Promise.resolve(true)
  return new Promise(resolve => {
    let frame: number | undefined
    let last: number | undefined
    let at = 0, distance = 0
    let complete = false
    const finish = (ok: boolean) => {
      if (complete) return
      complete = true
      if (frame !== undefined) clock.cancel(frame)
      signal.removeEventListener('abort', abort)
      resolve(ok)
    }
    const abort = () => finish(false)
    signal.addEventListener('abort', abort, { once: true })
    const step = (now: number) => {
      if (complete || signal.aborted) return finish(false)
      if (!Number.isFinite(now)) return finish(false)
      const delta = last === undefined ? 0 : Math.min(80, Math.max(0, now - last))
      last = now
      distance += delta * 3.9 / 1000
      while (at < points.length - 1) {
        const a = points[at], b = points[at + 1]
        const length = separation(a, b)
        const heading = Math.atan2(b.x - a.x, a.z - b.z)
        if (distance < length) {
          const ratio = distance / length
          scene.followGuidePoint({ x: a.x + (b.x - a.x) * ratio, z: a.z + (b.z - a.z) * ratio }, heading)
          if (!complete) frame = clock.request(tick)
          return
        }
        scene.followGuidePoint(b, heading)
        if (complete || signal.aborted) return finish(false)
        distance -= length
        at++
      }
      finish(true)
    }
    const tick = (now: number) => {
      try { step(now) } catch { finish(false) }
    }
    frame = clock.request(tick)
  })
}

function rideUntilCancelled(scene: Scene, floor: number, signal: AbortSignal) {
  if (signal.aborted) return Promise.resolve(false)
  return new Promise<boolean>(resolve => {
    const done = (ok: boolean) => {
      signal.removeEventListener('abort', cancel)
      resolve(ok)
    }
    const cancel = () => done(false)
    signal.addEventListener('abort', cancel, { once: true })
    void Promise.resolve().then(() => signal.aborted ? false : scene.rideLift(floor, signal))
      .then(done, cancel)
  })
}

/** Navigation only. The caller must re-check the task/account and open a destination only on 'arrived'. */
export async function walkCampusTask(
  scene: Scene,
  destination: string,
  { signal, reducedMotion = false, onStage, clock = browserClock }: {
    signal: AbortSignal;
    reducedMotion?: boolean;
    onStage?: (stage: Stage) => void;
    clock?: FrameClock;
  },
): Promise<GuidedWalkResult> {
  if (signal.aborted) return 'cancelled'
  if (reducedMotion || !STOPS.has(destination)) return 'unavailable'
  const unavailable = () => signal.aborted ? 'cancelled' : 'unavailable'
  const floor = floorOf(destination)
  try {
    const first = scene.location()
    if (!validFloor(first.floor)) return 'unavailable'
    // For travel to a different floor: from 0/1 the meetings route leads
    // to that floor's lift; from 2 any lower destination leads to its lift.
    if (first.floor !== floor) {
      const toLift = first.floor < 2 ? 'meetings' : destination
      const path = campusRoute(first, first.floor > 0, toLift, first.floor === 2)
      if (!path.length || separation(path[path.length - 1], liftStop(first.floor)) > 0.01) return 'unavailable'
      onStage?.('walk')
      scene.guide(toLift)
      if (!await walkLeg(scene, path, signal, clock) || signal.aborted) return unavailable()
      if (separation(scene.location(), liftStop(first.floor)) > .08) return 'unavailable'
      onStage?.('lift')
      if (signal.aborted || !await rideUntilCancelled(scene, floor, signal) || signal.aborted) return unavailable()
    }
    const landing = scene.location()
    if (landing.floor !== floor) return 'unavailable'
    const last = campusRoute(landing, floor > 0, destination, floor === 2)
    if (!last.length) return 'unavailable'
    onStage?.('walk')
    scene.guide(destination)
    if (!await walkLeg(scene, last, signal, clock) || signal.aborted) return unavailable()
    const position = scene.location()
    if (position.floor !== floor || separation(position, last[last.length - 1]) > .08) return 'unavailable'
    onStage?.('arrival')
    return signal.aborted ? 'cancelled' : 'arrived'
  } catch {
    return unavailable()
  } finally {
    // Cancellation/finish removes the guide. A caller replacing an active
    // journey should await its cancelled result before starting the next one.
    scene.guide(null)
  }
}
