import { expect, test } from 'bun:test'
import { campusCalendarDay } from '../../src/lib/campus-calendar-day'

const saturday = Date.parse('2026-01-17T21:59:59.999Z')
const sunday = saturday + 1
const row = (ms:number) => ({
  startsAt:new Date(ms).toISOString(), endsAt:new Date(ms+60000).toISOString(),
  title:'synthetic', programTitle:'course', lecturerName:'fixture', status:'SCHEDULED' as const,
  state:'confirmed' as const,
})

test('Gaza Saturday to Sunday: use start day even when end is tomorrow', () => {
  const sessions = [row(saturday),row(sunday)]
  for (const ms of [saturday,sunday]) {
    const day = campusCalendarDay('محاضراتي اليَوْم فقط؟',ms)!
    const facts = day.lectures({status:'ok',scope:'program',sessions,truncated:false},read=>{
      if (read.status !== 'ok') throw Error('unexpected read')
      return read.sessions.map(s=>({type:'lecture_schedule',source:'fixture',value:s.startsAt}))
    })
    expect(facts.map(f=>f.value)).toEqual([row(ms).startsAt])
  }
  expect(sessions.length).toBe(2)
})

test('separate personal invitations and advisor slots without widening empty day',()=>{
  const day=campusCalendarDay('لقاءاتي اليوم',saturday)!
  const result=day.meetings({status:'ok',
    personal:{meetings:[],truncated:false},
    advisor:{appointments:[row(sunday)],truncated:false}},()=>[])
  expect(result[0].outcome).toBe('empty')
  expect(result[0].value).toContain('اليوم')
  day.meetings({status:'ok',personal:{meetings:[{...row(saturday),state:'SCHEDULED'}],truncated:false},
    advisor:{appointments:[row(sunday)],truncated:false}},read=>{
    if(read.status!=='ok')throw Error('unexpected read')
    expect(read.personal?.meetings).toHaveLength(1)
    expect(read.advisor).toBeUndefined()
    return [{type:'meeting_schedule',source:'fixture',value:'invitation'}]
  })
})

test('truncation remains explicit and unrestricted next and Sunday are not scoped to today',()=>{
  const day=campusCalendarDay('محاضراتي اليوم',saturday)!
  const facts=day.lectures({status:'ok',scope:'program',sessions:[row(sunday)],truncated:true},read=>{
    if(read.status!=='ok'||!read.truncated||read.sessions.length)throw Error('lost truncation')
    return [{type:'lecture_schedule',source:'fixture',value:'partial'}]
  })
  expect(facts[0].value).toBe('partial')
  expect(campusCalendarDay('متى أقرب موعد؟',saturday)).toBeUndefined()
  expect(campusCalendarDay('محاضرتي الأحد القادم',saturday)).toBeUndefined()
})
