import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import * as T from 'three'
import { LECTURE_BOARD_CORNERS, projectLectureScreen } from '../../src/components/campus/campus-seats'
import { Participation, lectureJoinMode } from '../../src/components/campus/CampusJoin'

const read = (path: string) => readFileSync(path, 'utf8')

test('projectLectureScreen maps the front lecture board cleanly above the desks', () => {
  const cam = new T.OrthographicCamera(-7.1, 7.1, 3.87, -3.87, 0.1, 80)
  cam.position.set(0, 8.8, 15)
  cam.lookAt(0, 1.45, -0.4)
  cam.zoom = 0.88
  cam.updateProjectionMatrix()

  const rect = projectLectureScreen(cam)
  expect(rect).not.toBeNull()
  expect(rect!.left).toBeGreaterThan(0.2)
  expect(rect!.top).toBeGreaterThan(0.05)
  expect(rect!.width).toBeGreaterThan(0.3)
  expect(rect!.height).toBeGreaterThan(0.22)
  expect(rect!.left + rect!.width).toBeLessThan(0.8)
  expect(rect!.top + rect!.height).toBeLessThan(0.45)

  // Symmetric camera produces a horizontally centered board rectangle.
  expect(Math.abs(rect!.left + rect!.width / 2 - 0.5)).toBeLessThan(0.001)
  expect(LECTURE_BOARD_CORNERS).toHaveLength(4)
})

test('projectLectureScreen returns null when the camera faces away from the board', () => {
  const cam = new T.PerspectiveCamera(59, 880 / 480, 0.05, 50)
  cam.position.set(0, 2.4, 2)
  cam.lookAt(0, 1.5, 10)
  expect(projectLectureScreen(cam)).toBeNull()
})

test('campus-seats registers and removes webglcontextlost and disables screen in study mode', () => {
  const seats = read('src/components/campus/campus-seats.ts')
  expect(seats).toContain("const onLost=(event:Event)=>{event.preventDefault();if(!closed)failed()}")
  expect(seats).toContain("canvas.addEventListener('webglcontextlost',onLost)")
  expect(seats).toContain("canvas.removeEventListener('webglcontextlost',onLost)")
  expect(seats).toContain('screen(){return study?null:projectLectureScreen(walking?perspective:camera)}')
})

test('Seats keeps the projected lecture screen mounted with expand/return and simple fallback', () => {
  const presence = read('src/components/campus/CampusPresence.tsx')
  expect(presence).toContain('key="lecture-screen"')
  expect(presence).toContain('aria-label="شاشة قاعة المحاضرة"')
  expect(presence).toContain('تكبير شاشة المحاضرة')
  expect(presence).toContain('العودة إلى المقاعد')
  expect(presence).toContain('stage.current?.screen()')
  expect(presence).toContain('surface.current.style.visibility="hidden"')
  expect(presence).toContain('relative h-[62dvh] w-full overflow-hidden rounded-xl border border-amber-200/35 bg-slate-950')
  expect(presence).toContain('if(walking){')
})

test('lectureJoinMode and CampusBoard strictly separate embedded Zoom from external providers', () => {
  expect(lectureJoinMode('embedded')).toBe('embedded')
  expect(lectureJoinMode('external')).toBe('external')
  expect(lectureJoinMode('mock')).toBe('external')
  expect(lectureJoinMode('')).toBe('external')

  const board = read('src/components/campus/CampusBoard.tsx')
  expect(board).toContain('const embeddedAvailable=room?.join==="embedded";')
  expect(board).toContain('const showScreen=embeddedAvailable&&zoomOpen;')
  expect(board).toContain('if(!embeddedAvailable&&zoomOpen){')
  expect(board).toContain('<EmbeddedZoomScreen id={id} connected={connected} onStatus={setZoomStatus}/>')
  expect(board).toContain('inRoom open={showScreen}')
})

test('Participation in room mode never auto-mounts an iframe and isolates external links', () => {
  const closed = renderToStaticMarkup(
    createElement(Participation, { id: 'lec-1', join: 'embedded', connected: () => {}, inRoom: true, open: false }),
  )
  expect(closed).toContain('بدء المشاركة عبر Zoom')
  expect(closed).toContain('يُعرض البث على شاشة القاعة بعد البدء دون تشغيل تلقائي للصوت أو الكاميرا.')
  expect(closed).not.toContain('<iframe')

  const openedInRoom = renderToStaticMarkup(
    createElement(Participation, { id: 'lec-1', join: 'embedded', connected: () => {}, inRoom: true, open: true }),
  )
  // In-room mode renders the single iframe inside Seats rather than duplicating it here.
  expect(openedInRoom).not.toContain('<iframe')
  expect(openedInRoom).toContain('إغلاق Zoom والعودة للمقاعد')
  expect(openedInRoom).toContain('فتح القاعة في تبويب مستقل')

  const external = renderToStaticMarkup(
    createElement(Participation, { id: 'lec-1', join: 'external', connected: () => {}, inRoom: true, open: true }),
  )
  expect(external).toContain('خيارات الانضمام خارج المقر')
  expect(external).toContain('اعتماد الحضور بيد المحاضر')
  expect(external).not.toContain('<iframe')
})
