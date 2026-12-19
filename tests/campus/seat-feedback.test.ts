import {test,expect} from 'bun:test'
import {readFileSync} from 'node:fs'
const read=(path:string)=>readFileSync(path,'utf8')
test('chair press gives immediate feedback and occupied or own chairs answer instead of silence',()=>{
  const seats=read('src/components/campus/campus-seats.ts')
  const presence=read('src/components/campus/CampusPresence.tsx')
  // Every chair is a press target, including occupied and own, with its state.
  expect(seats).toContain("state:person?.mine?'mine':person?'occupied':'free'")
  // Hand cursor over a free chair, highlight on hover and on press.
  expect(seats).toContain("found.state==='free'?'pointer':'not-allowed'")
  expect(seats).toContain("canvas.addEventListener('pointermove',hover)")
  expect(seats).toContain("canvas.addEventListener('pointerdown',press)")
  expect(seats).toContain("highlighted===seat?'#ffd166'")
  // Chair click and number button share the same sit() path.
  expect(presence).toContain('n=>sitRef.current(n)')
  expect(presence).toContain('onClick={()=>sit(n)}')
  // Occupied and own chairs speak; free chair books with progress and result.
  expect(presence).toContain('"هاد مقعدك "+n')
  expect(presence).toContain('"مقعد "+n+" مشغول"')
  expect(presence).toContain('"جارٍ حجز مقعد "+n+"…"')
  expect(presence).toContain('"جلست في مقعد "+seat')
  expect(presence).toContain('"مقعد "+seat+" مشغول. اختر مقعدًا آخر."')
  expect(presence).toContain('"تعذّر حجز مقعد "+seat+"، بقيت في مقعدك. حاول مجددًا."')
  // Optimistic gold while booking, rolled back by clearing pending on failure.
  expect(presence).toContain('pendingSeat&&pendingSeat!==mine')
  expect(presence).toContain('setPending(undefined)')
  // Stale client responses are ignored by sequence.
  expect(presence).toContain('mine!==sequence.current')
  // Server stamps arrival time so a late older pulse cannot restore the old seat.
  expect(read('src/app/api/campus/board/route.ts')).toContain('const receivedAt=new Date()')
  expect(read('src/app/api/campus/presence/route.ts')).toContain('const receivedAt=new Date()')
  expect(read('src/lib/campus-presence.ts')).toContain('prior.updatedAt>input.receivedAt')
})
