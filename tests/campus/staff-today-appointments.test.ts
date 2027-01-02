import {expect,test} from 'bun:test'
import {readSupervisorTodayMeetings} from '../../src/lib/campus-today-meetings'
import {labelStaffTodayPrograms,staffTodayLectureScope} from '../../src/lib/campus-today-staff'

type Readers=NonNullable<Parameters<typeof readSupervisorTodayMeetings>[2]>
const now=new Date('2026-12-20T15:00:00.000Z')
const at=(minutes:number)=>new Date(+now+minutes*60_000)
const supervisor={id:'supervisor-1',role:'SUPERVISOR'} as const
const other={id:'supervisor-2',role:'SUPERVISOR'} as const
const activeStudent=(id:string)=>({id,email:id+'@example.test',status:'ACTIVE',role:'STUDENT',emailVerifiedAt:now} as const)
const appointment=(id:string,visitor='a',minutes=5,reference='current-a')=>({
  id,visitor,host:supervisor.id,reference,appointment:at(minutes),scope:'advisor',booking:'confirmed',
})
const admission=(id:string,programId:string,host:string=supervisor.id)=>({
  id,programId,program:'نفس الاسم',supervisionMode:'HUMAN',status:'SUPERVISOR_ASSIGNED',
  supervisor:{id:host,role:'SUPERVISOR',status:'ACTIVE'},
} as const)

test('staff Today uses the confirmed official slot only for the current assigned supervisor and enrollment',async()=>{
  const lookups:string[]=[]
  const readers:Readers={
    slots:async(host)=>{lookups.push(host);return [
      appointment('valid'),appointment('live','a',-4),appointment('expired','a',-15),
      appointment('outside-window','a',31),{...appointment('requested'),booking:'requested'},
      {...appointment('cancelled'),booking:null},
      {...appointment('wrong-host'),host:other.id},
      {...appointment('wrong-scope'),scope:'admin'},
      appointment('old-reference','a',5,'old-a'),
      appointment('other-program','a',6,'other-a'),
      appointment('lost-membership','b',8,'current-b'),
      appointment('unverified','c',9,'current-c'),appointment('inactive','d',9,'current-d'),
    ]},
    students:async(ids)=>{expect(ids).toEqual(['a','b','c','d']);return [
      activeStudent('a'),activeStudent('b'),{...activeStudent('c'),emailVerifiedAt:null},
      {...activeStudent('d'),status:'DISABLED'},
    ]},
    applications:async(student)=>{
      lookups.push(student.id)
      return student.id==='a'
        ? [admission('current-a','p1'),admission('old-a','p1'),admission('other-a','p2',other.id)]
        : [admission('current-b','p1')]
    },
    allowed:async(link)=>{
      lookups.push([link.userId,link.programId,link.supervisorId].join('/'))
      return link.userId==='a'
    },
  }
  expect(await readSupervisorTodayMeetings({id:'admin',role:'ADMIN'},now,readers)).toEqual([])
  expect(lookups).toEqual([])
  const result=await readSupervisorTodayMeetings(supervisor,now,readers)
  expect(result.map(({resourceId,programId})=>[resourceId,programId])).toEqual([['valid','p1'],['live','p1']])
  expect(result[0]).toMatchObject({title:'موعد إشراف مؤكّد',kind:'meeting',dueAt:at(5).toISOString(),
    endsAt:at(20).toISOString(),joinOpensAt:at(5).toISOString()})
  expect(JSON.stringify(result)).not.toContain('@example.test')
  expect(lookups).toEqual(['supervisor-1','a','a/p1/supervisor-1','a/p1/supervisor-1','b','b/p1/supervisor-1'])
  expect(await readSupervisorTodayMeetings(other,now,{...readers,slots:async(host)=>{
    lookups.push(host)
    return [appointment('valid')]
  }})).toEqual([])
  expect(lookups.at(-1)).toBe(other.id)
})

test('staff appointment badges use the current exact program name rather than the admission snapshot',()=>{
  const task={kind:'meeting',programTitle:'الاسم وقت التسجيل',resourceId:'same',dueAt:at(5).toISOString()}
  const labels=labelStaffTodayPrograms([
    {...task,programId:'p2'},{...task,programId:'p1'},{...task,programId:'removed'},
  ],[{id:'p1',titleAr:'اسم البرنامج الجديد'},{id:'p2',titleAr:'برنامج آخر'}])
  expect(labels.map(row=>[row.programId,row.programTitle,row.resourceId])).toEqual([
    ['p2','برنامج آخر','same'],['p1','اسم البرنامج الجديد','same'],
  ])
})

test('staff lecture reminder filters enabled pilot programs before the bounded query without widening scope',()=>{
  expect(staffTodayLectureScope(supervisor,{})).toBeNull()
  const admins={id:'admin',role:'ADMIN'} as const
  expect(staffTodayLectureScope(admins,{LECTURES_ENABLED:'true'})).toEqual({})
  expect(staffTodayLectureScope(admins,{LECTURES_ENABLED:'true',LECTURES_PILOT_PROGRAM_IDS:'live'}))
    .toEqual({series:{programId:{in:['live']}}})
  expect(staffTodayLectureScope(supervisor,{LECTURES_ENABLED:'true',LECTURES_PILOT_PROGRAM_IDS:' live, live, another'}))
    .toEqual({series:{programId:{in:['live','another']}},OR:[
      {lecturerId:supervisor.id},{lecturerId:null,series:{supervisorId:supervisor.id}},
    ]})
})
