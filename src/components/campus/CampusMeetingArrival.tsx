'use client'

import { useEffect, useRef, useState } from 'react'
import type { CampusSceneApi } from './campus-scene'

type Seat = { seat: string; name: string }
type Stage = 'loading' | 'walk' | 'lift' | 'hall' | 'seated'
const steps: Record<Stage, string> = {
  loading: 'جارٍ تجهيز جولة المقر',
  walk: 'من البهو إلى المصعد',
  lift: 'داخل المصعد · إلى الثاني، طابق الأنشطة',
  hall: 'الممر إلى قاعة الاجتماعات',
  seated: 'وصلت إلى طاولة الاجتماع',
}

export default function CampusMeetingArrival({ roomUrl, alreadySeated = false, inVideo = false, onSeated }: {
  roomUrl?: string; alreadySeated?: boolean; inVideo?: boolean; onSeated: () => void
}) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const finish = useRef(onSeated)
  useEffect(() => { finish.current = onSeated }, [onSeated])
  const skip = useRef<() => void>(() => {})
  const [stage, setStage] = useState<Stage>(alreadySeated ? 'seated' : 'loading')
  const [seats, setSeats] = useState<Seat[] | null>(null)
  const [selected, select] = useState<string | null>(null)
  useEffect(() => {
    if (alreadySeated) return
    let disposed = false, done = false, frame = 0, ride = 0
    let api: CampusSceneApi | undefined
    const stop = () => {
      if (done || disposed) return
      done = true
      cancelAnimationFrame(frame)
      clearTimeout(ride)
      api?.dispose(false)
      api = undefined
      setStage('seated')
      finish.current()
    }
    skip.current = stop
    let timeout = window.setTimeout(stop, 18_000)
    const element = canvas.current
    if (element && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
      const fallback = () => stop()
      element.addEventListener('webglcontextlost', fallback)
      void Promise.all([import('./campus-scene'), import('./campus-data')]).then(async ([scene, data]) => {
        if (disposed || done) return
        api = scene.createCampusScene(element, { onNear() {}, onRoom() {} })
        await api.whenReady
        if (disposed || done || !api) return
        clearTimeout(timeout)
        timeout = window.setTimeout(stop, 24_000)
        const walk = (arrive: () => void) => {
          if (!api) return stop()
          const start = api.location()
          const path = data.campusRoute(start, start.floor > 0, 'meetings', start.floor === 2)
          const lengths = path.slice(1).map((point, i) => Math.hypot(point.x - path[i].x, point.z - path[i].z))
          if (!lengths.length) return stop()
          const began = performance.now()
          const walkSpeed = 3.9
          const step = (now: number) => {
            if (!api || done || disposed) return
            let distance = (now - began) * walkSpeed / 1000
            let i = 0
            while (i < lengths.length && distance >= lengths[i]) distance -= lengths[i++]
            if (i === lengths.length) {
              const a = path[i - 1], b = path[i]
              api.followGuidePoint(b, Math.atan2(b.x - a.x, a.z - b.z))
              arrive()
              return
            }
            const a = path[i], b = path[i+1], fraction = distance / lengths[i]
            api.followGuidePoint({
              x: a.x + (b.x - a.x) * fraction,
              z: a.z + (b.z - a.z) * fraction,
            }, Math.atan2(b.x - a.x, a.z - b.z))
            frame = requestAnimationFrame(step)
          }
          frame = requestAnimationFrame(step)
        }
        setStage('walk')
        walk(() => {
          setStage('lift')
          ride = window.setTimeout(() => {
            if (done || disposed || !api) return
            api.wing()
            setStage('hall')
            walk(stop)
          }, 1350)
        })
      }).catch(stop)
      return () => {
        disposed = true
        clearTimeout(timeout)
        clearTimeout(ride)
        cancelAnimationFrame(frame)
        element.removeEventListener('webglcontextlost', fallback)
        api?.dispose(false)
      }
    }
    queueMicrotask(stop)
    return () => { disposed = true; clearTimeout(timeout) }
  }, [alreadySeated])

  useEffect(() => {
    if (stage !== 'seated' || !roomUrl) return
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    const refresh = async () => {
      try {
        const res = await fetch(roomUrl + '?view=roster', { cache: 'no-store', signal: controller.signal })
        if (!res.ok) throw new Error()
        const data = await res.json()
        if (!controller.signal.aborted) setSeats(Array.isArray(data?.people) ? data.people : null)
      } catch {
        if (!controller.signal.aborted) setSeats(null)
      } finally {
        if (!controller.signal.aborted) timer = setTimeout(refresh, 4000)
      }
    }
    void refresh()
    return () => { controller.abort(); clearTimeout(timer) }
  }, [stage, roomUrl])

  const focused = seats?.find(seat => seat.seat === selected)
  return <section aria-label="قاعة اجتماعات المقر" className="rounded-2xl border border-amber-200/30 bg-slate-950 p-3 text-white">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <p role="status" className="text-sm font-black text-amber-100">{steps[stage]}</p>
      {stage !== 'seated' && <button type="button" className="rounded-xl bg-white/15 px-3 py-2 text-sm" onClick={() => skip.current()}>تخطَّ الجولة واجلس</button>}
    </div>
    {stage !== 'seated' ? <div className="relative mt-2 overflow-hidden rounded-xl bg-slate-800">
      <canvas ref={canvas} className="pointer-events-none block aspect-video min-h-44 w-full" aria-hidden="true" />
      {stage === 'lift' && <div className="absolute inset-0 grid place-items-center bg-slate-950/75 text-amber-100" aria-hidden="true">
        <span className="rounded-xl border-2 border-amber-200 bg-slate-900 px-5 py-3 font-black">المصعد · ٢ ↑</span>
      </div>}
    </div> : <>
      <div className="my-3 rounded-xl border border-amber-400/20 bg-amber-950/50 px-3 py-4">
        <p className="text-center text-xs text-amber-100">{inVideo ? 'طاولة الاجتماع · أنت في غرفة الفيديو' : 'طاولة الاجتماع · أنت في مقعدك بانتظار الدخول'}</p>
        {seats?.length ? <div className="my-2 overflow-x-auto p-1" aria-label="المشاركون الموجودون في الاجتماع الآن">
          {[0, 1].map(side => <div key={side}>
            <ul className="flex min-h-12 min-w-max flex-wrap justify-center gap-2">
              {seats.filter((_, i) => i % 2 === side).map(({ seat, name }) => <li key={seat}>
                <button type="button" aria-label={name} aria-pressed={selected === seat} onClick={() => select(seat)}
                  className="min-h-11 min-w-11 rounded-xl border border-amber-200/60 bg-slate-800 p-1">
                  <svg aria-hidden="true" viewBox="0 0 40 40" className="mx-auto h-9 w-9 text-amber-100" fill="currentColor">
                    <circle cx="20" cy="10" r="5"/><path d="M12 27v-3a8 8 0 1 1 16 0v3h3v4H9v-4z"/>
                    <path d="M11 30h3v7h-3zm15 0h3v7h-3z"/>
                  </svg>
                </button>
              </li>)}
            </ul>
            {side === 0 && <div aria-hidden="true" className="mx-auto my-1 h-12 max-w-72 rounded-[50%] border-4 border-amber-700 bg-amber-900 shadow-lg" />}
          </div>)}
        </div> : <>
          <div aria-hidden="true" className="mx-auto my-2 h-12 max-w-72 rounded-[50%] border-4 border-amber-700 bg-amber-900 shadow-lg" />
          <p className="mt-2 text-center text-xs text-slate-200">
            {!roomUrl ? 'المزوّد الخارجي يعرض الحاضرين داخل نافذة الفيديو؛ لا نخمن من انضم.' :
              seats === null ? 'جارٍ التحقق من الحاضرين…' : 'لا يوجد مشاركون متصلون الآن.'}
          </p>
        </>}
        {focused && <p role="status" className="mt-2 text-center font-bold">{focused.name} · متصل بالاجتماع</p>}
      </div>
    </>}
  </section>
}
