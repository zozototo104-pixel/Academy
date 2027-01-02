'use client'

import { type ReactNode, useEffect, useRef, useState } from 'react'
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

export default function CampusMeetingArrival({ roomUrl, alreadySeated = false, inVideo = false, screen, onSeated }: {
  roomUrl?: string; alreadySeated?: boolean; inVideo?: boolean; screen?: ReactNode; onSeated: () => void
}) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const finish = useRef(onSeated)
  useEffect(() => { finish.current = onSeated }, [onSeated])
  const skip = useRef<() => void>(() => {})
  const [stage, setStage] = useState<Stage>(alreadySeated ? 'seated' : 'loading')
  const [seats, setSeats] = useState<Seat[] | null>(null)
  const [selected, select] = useState<string | null>(null)
  const changeSeat = useRef<(index:number)=>void>(()=>{})
  const [seatIndex, setSeatIndex] = useState<number | null>(null)
  const surface = useRef<HTMLDivElement>(null)
  const [fallback, setFallback] = useState(false)
  const [expanded, expand] = useState(false)
  if (!screen && expanded) expand(false)
  const initialSeat = useRef(alreadySeated)
  useEffect(() => {
    let disposed = false, done = false, frame = 0
    let api: CampusSceneApi | undefined
    const controller = new AbortController()
    const element = canvas.current
    if (!element) return
    const release = () => {
      controller.abort()
      clearTimeout(timeout)
      cancelAnimationFrame(frame)
      changeSeat.current = ()=>{}
      api?.dispose(false)
      api = undefined
    }
    const light = () => {
      if (disposed) return
      release()
      setSeatIndex(null)
      setFallback(true)
      if (!done) { done = true; setStage('seated'); finish.current() }
    }
    const projectOnce = () => {
      if (!api || disposed) return
      const rect = api.meetingScreen()
      if (rect && surface.current && rect.width > 0 && rect.height > 0) {
        const bounds = [rect.left, rect.top, rect.width, rect.height].map(v => v.toFixed(5)).join(',')
        if (surface.current.dataset.projection !== bounds) {
          surface.current.dataset.projection = bounds
          for (const key of ['left', 'top', 'width', 'height'] as const)
            surface.current.style.setProperty('--' + key, rect[key] * 100 + '%')
        }
      }
    }
    const stop = () => {
      if (disposed || done) return
      if (!api) return light()
      controller.abort()
      clearTimeout(timeout)
      cancelAnimationFrame(frame)
      try {
        api.wing('meetings')
        api.setPaused(true)
        changeSeat.current = index => {
          api?.setMeetingSeat(index)
          setSeatIndex(index)
          projectOnce()
        }
        changeSeat.current(0)
      } catch { return light() }
      done = true
      setStage('seated')
      finish.current()
      const project = () => {
        if (!api || disposed) return
        projectOnce()
        frame = requestAnimationFrame(project)
      }
      project()
    }
    let timeout = window.setTimeout(light, 24000)
    let ready = false, direct = initialSeat.current || matchMedia('(prefers-reduced-motion: reduce)').matches
    skip.current = () => { direct = true; if (!ready) return light(); stop() }
    if (typeof window.WebGL2RenderingContext === 'undefined') { light(); return () => { disposed = true; release() } }
    element.addEventListener('webglcontextlost', light)
    void Promise.all([import('./campus-scene'), import('./campus-data')]).then(async ([scene, data]) => {
      if (disposed || done) return
      if (!window.WebGL2RenderingContext) return light()
      api = scene.createCampusScene(element, { onNear() {}, onRoom() {} })
      await api.whenReady
      if (disposed || done || !api) return
      ready = true
      if (direct) return stop()
      clearTimeout(timeout)
      timeout = window.setTimeout(stop, 75000)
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
        void api?.guideMeetingLift(controller.signal).then(pressed => {
          if (done || disposed || !api) return
          if (!pressed && direct) return stop()
          api.wing()
          setStage('hall')
          walk(stop)
        }).catch(light)
      })
    }).catch(light)
    return () => {
      disposed = true
      element.removeEventListener('webglcontextlost', light)
      release()
    }
  }, [])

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
      <p role="status" className="text-sm font-black text-amber-100">{fallback?'العرض الخفيف':steps[stage]}</p>
      {stage !== 'seated' && <button type="button" className="rounded-xl bg-white/15 px-3 py-2 text-sm" onClick={() => skip.current()}>تخطَّ الجولة واجلس</button>}
    </div>
    {fallback && <p className="my-2 text-sm">تعذّر عرض القاعة ثلاثية الأبعاد. يمكنك متابعة الاجتماع هنا بالعرض الخفيف.</p>}
    <div className="relative isolate mt-2 overflow-hidden rounded-xl bg-slate-900">
      <canvas ref={canvas} className={fallback?"hidden":"pointer-events-none block aspect-video min-h-52 w-full"} aria-hidden="true" />
      <div ref={surface} aria-label="شاشة قاعة الاجتماع"
        className={fallback?"relative w-full overflow-auto":expanded && screen?"absolute inset-0 overflow-auto bg-slate-950":
          "absolute left-[var(--left,24%)] top-[var(--top,5%)] h-[var(--height,30%)] w-[var(--width,52%)] overflow-auto rounded border border-amber-200/35 bg-slate-950 shadow-lg"}
        hidden={stage!=='seated' || (fallback&&!screen)}>
        {screen || <div className="grid h-full place-items-center border border-amber-200/40 bg-gradient-to-b from-slate-800 to-slate-950 text-center">
          <span className="px-2 text-sm font-bold text-amber-100">{inVideo?'الاجتماع متصل':'شاشة الاجتماع'}</span>
        </div>}
      </div>
    </div>
    {stage==='seated' && <>
      {seatIndex!==null && !fallback && <div role="group" aria-label="اختيار مقعد المشاهدة" className="mt-2 flex flex-wrap gap-2">
        {[0,1,2].map(index=><button key={index} type="button" aria-pressed={index===seatIndex}
          className="min-h-11 rounded-lg border border-white/30 px-3 text-sm aria-pressed:bg-amber-100 aria-pressed:text-slate-950"
          onClick={()=>changeSeat.current(index)}>مقعد {index+1}</button>)}
      </div>}
      {screen && !fallback && <button type="button" aria-pressed={!!expanded} className="mt-2 min-h-11 rounded-xl bg-white/15 px-4" onClick={()=>expand(v=>!v)}>
        {expanded?'العودة إلى مقعدي':'تكبير شاشة الاجتماع'}
      </button>}
      <p className="mt-2 text-sm text-amber-100">{inVideo?'أنت في غرفة الفيديو':screen?'بانتظار تأكيد الاتصال بالفيديو.':'دخول القاعة لا يشغّل الصوت أو الكاميرا.'}</p>
      {seats?.length ? <ul className="mt-2 flex flex-wrap gap-2" aria-label="المشاركون الموجودون في الاجتماع الآن">
        {seats.map(({seat,name})=><li key={seat}><button type="button" aria-pressed={selected===seat}
          className="min-h-11 rounded-xl border border-amber-200/50 px-3" onClick={()=>select(seat)}>{name}</button></li>)}
      </ul> : roomUrl && <p className="text-xs">{seats===null?'جارٍ التحقق من الحاضرين…':'لا يوجد مشاركون متصلون الآن.'}</p>}
      {focused && <p role="status">{focused.name} · متصل بالاجتماع</p>}
    </>}
  </section>
}
