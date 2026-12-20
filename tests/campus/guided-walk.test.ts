import { expect, test } from 'bun:test'
import { campusRoute, liftStop, type Vec2 } from '../../src/components/campus/campus-data'
import { campusTaskDestination, walkCampusTask } from '../../src/components/campus/campus-guided-walk'

function harness(start: Vec2 & { floor: number }) {
  let position = { ...start }, now = 0, serial = 0
  const frames = new Map<number, (tick: number) => void>()
  const events: Array<[string, unknown]> = []
  const controller = new AbortController()
  const clock = {
    request(fn: (tick: number) => void) { frames.set(++serial, fn); return serial },
    cancel(id: number) { frames.delete(id) },
  }
  const scene = {
    location: () => ({ ...position }),
    guide: (id: string | null) => events.push(['guide', id]),
    followGuidePoint: (point: Vec2) => {
      position = { ...point, floor: position.floor }
      events.push(['point', position])
    },
    rideLift: async (floor: number, signal: AbortSignal) => {
      if (signal.aborted) return false
      events.push(['lift', { from: position, floor }])
      position = { ...liftStop(floor), floor }
      return true
    },
  }
  const frame = async (advance = 40) => {
    now += advance
    const queued = [...frames.values()]
    frames.clear()
    queued.forEach(cb => cb(now))
    await Promise.resolve()
  }
  async function drain<T>(work: Promise<T>) {
    let done = false
    void work.then(() => { done = true })
    for (let i = 0; !done && i < 1200; i++) await frame()
    if (!done) throw Error('journey did not finish')
    return work
  }
  return { scene, clock, controller, events, frame, drain, frames }
}

test('same-floor payment uses incremental walking and never enters the lift', async () => {
  const h = harness({ ...liftStop(0), floor: 0 })
  const goal = campusTaskDestination('payment')
  const path = campusRoute(h.scene.location(), false, goal)
  const end = path.at(-1)
  if (!end) throw Error('the fixture needs a reachable cashier')
  const expected = { x: end.x, z: end.z, floor: 0 }
  const work = walkCampusTask(h.scene, goal, { clock: h.clock, signal: h.controller.signal })
  expect(h.events.map(([event]) => event)).toEqual(['guide'])
  await h.frame()
  await h.frame(15_000)
  expect(h.scene.location()).not.toEqual(expected)
  expect(await h.drain(work)).toBe('arrived')
  expect(h.scene.location()).toEqual(expected)
  expect(h.events.some(([event])=>event==='lift')).toBe(false)
  expect(h.events.at(-1)).toEqual(['guide', null])
})

test('cross-floor task rides only from the real lift landing, then walks to the exam desk', async () => {
  const h = harness({ ...liftStop(2), x: -3, floor: 2 })
  const stages: string[] = []
  const result = await h.drain(walkCampusTask(h.scene, campusTaskDestination('exam'), {
    clock: h.clock, signal: h.controller.signal, onStage: s => stages.push(s),
  }))
  expect(result).toBe('arrived')
  expect(h.events.find(([event])=>event==='lift')).toEqual(['lift', { from: { ...liftStop(2), floor: 2 }, floor: 1 }])
  expect(stages).toEqual(['walk', 'lift', 'walk', 'arrival'])
  expect(h.scene.location().floor).toBe(1)
})

test('cancelled, unknown and reduced-motion travel never claim arrival', async () => {
  const h = harness({ ...liftStop(0), x: liftStop(0).x - 1, floor: 0 })
  const work = walkCampusTask(h.scene, campusTaskDestination('lecture'), { clock: h.clock, signal: h.controller.signal })
  await h.frame()
  h.controller.abort()
  expect(await work).toBe('cancelled')
  expect(h.frames.size).toBe(0)
  expect(h.events.some(([event])=>event==='lift')).toBe(false)
  const a = harness({ ...liftStop(0), floor: 0 })
  expect(await walkCampusTask(a.scene, '/payment', { clock: a.clock, signal: a.controller.signal })).toBe('unavailable')
  expect(await walkCampusTask(a.scene, campusTaskDestination('reading'), {
    clock: a.clock, signal: a.controller.signal, reducedMotion: true,
  })).toBe('unavailable')
  expect(a.events).toEqual([])
})


test('cancel during an ongoing lift does not wait for it or start another route', async () => {
  const h = harness({ ...liftStop(0), floor: 0 })
  let completeLift!: (ok: boolean) => void
  let riding = false
  h.scene.rideLift = async () => {
    riding = true
    return new Promise<boolean>(resolve => { completeLift = resolve })
  }
  const stages: string[] = []
  const result = walkCampusTask(h.scene, campusTaskDestination('reading'), {
    clock: h.clock, signal: h.controller.signal, onStage: stage => stages.push(stage),
  })
  for (let i = 0; !riding && i < 10; i++) await h.frame()
  expect(riding).toBe(true)
  h.controller.abort()
  expect(await result).toBe('cancelled')
  expect(stages).toEqual(['walk', 'lift'])
  completeLift(true)
  await h.frame()
  expect(h.frames.size).toBe(0)
  expect(stages).toEqual(['walk', 'lift'])
})

test('appeals is a separate ground-floor desk, not the expired exam destination', async () => {
  const h = harness({ ...liftStop(1), floor: 1 })
  const dest = 'exams-appeals'
  const walk = h.drain(walkCampusTask(h.scene,dest, { clock:h.clock, signal:h.controller.signal }))
  expect(await walk).toBe('arrived')
  const endpoint = campusRoute(liftStop(0), false, dest).at(-1)
  if (!endpoint) throw Error('missing appeals desk path')
  expect(h.scene.location()).toEqual({ ...endpoint, floor: 0 })
  expect(h.events.some(([event]) => event === 'lift')).toBe(true)
  expect(h.events).not.toContainEqual(['guide','faculty-exams'])
})

test('study and lecture trips from ground and first use their actual lift, then reach the guide endpoint',async()=>{
  for(const floor of [0,1]){
    for(const kind of ['assignment','reading','lecture'] as const){
      const h=harness({...liftStop(floor),x:liftStop(floor).x-1,floor})
      const destination=campusTaskDestination(kind)
      const result=await h.drain(walkCampusTask(h.scene,destination,{clock:h.clock,signal:h.controller.signal}))
      expect(result).toBe('arrived')
      expect(h.events.filter(([event])=>event==='lift')).toEqual([['lift',{from:{...liftStop(floor),floor},floor:2}]])
      const last=campusRoute(liftStop(2),true,destination,true).at(-1)!
      expect(h.scene.location().x).toBeCloseTo(last.x)
      expect(h.scene.location().z).toBeCloseTo(last.z)
      expect(h.events.at(-1)).toEqual(['guide',null])
    }
  }
})
