import {afterAll,expect,mock,test} from 'bun:test'
import {PrismaClient,type Prisma} from '@prisma/client'
import {NextRequest} from 'next/server'

const enabled=process.env.AACT_SEMESTER_APPEAL_PG_PROOF==='1'
const url=process.env.FLEXIBLE_LEARNING_TEST_DB
if (enabled) {
  if (process.env.CI!=='true' || !url || process.env.DATABASE_URL!==url || process.env.DIRECT_URL!==url) {
    throw Error('Use only the disposable Flexible learning CI database')
  }
  const target=new URL(url)
  if (target.protocol!=='postgresql:' || target.hostname!=='127.0.0.1' || target.port!=='5432' ||
      target.pathname!=='/flexible_ci' || target.username!=='flexible_ci') {
    throw Error('This test accepts only the loopback flexible_ci database')
  }
}

const id='semester-appeal-pg-'+crypto.randomUUID()
const student=id+'-student',resolver=id+'-admin',program=id+'-program',exam=id+'-exam',attempt=id+'-attempt'
const pg=enabled&&url ? new PrismaClient({datasources:{db:{url}}}) : null
let verified=false
let injectInsertFailure=true
let afterSaveReads=0
type Tx=Pick<Prisma.TransactionClient,'programExamAttempt'|'user'> & {
  notification:{create:(args:Prisma.NotificationCreateArgs)=>Promise<unknown>}
}

if (pg) {
  const client=pg
  mock.module('@/lib/auth',()=>({requireUser:async()=>({id:resolver,role:'ADMIN',name:'Synthetic resolver'})}))
  mock.module('@/lib/enrollment-completion',()=>({registerGraduationRequest:async()=>{throw Error('No graduation operation in this test')}}))
  mock.module('@/lib/semester-raise-hooks',()=>({matureSemesterRaisesAfterGrading:async()=>{throw Error('No raise operation in this test')}}))
  mock.module('@/lib/db',()=>({db:{
    programExamAttempt:client.programExamAttempt,
    enrollment:{findUnique:async()=>{afterSaveReads++;throw Error('Synthetic follow-up read failure')}},
    $transaction:<T,>(run:(tx:Tx)=>Promise<T>)=>client.$transaction(tx=>run({
      programExamAttempt:tx.programExamAttempt,
      user:tx.user,
      notification:{create:(args:Prisma.NotificationCreateArgs)=>
        // Make PostgreSQL reject only this test insert via its real foreign key.
        tx.notification.create(injectInsertFailure
          ? {...args,data:{...(args.data as Prisma.NotificationUncheckedCreateInput),userId:id+'-missing'}}
          : args),
      },
    })),
  }}))
}

afterAll(async()=>{
  if (!pg) return
  try {
    if (verified) {
      await pg.notification.deleteMany({where:{userId:student}})
      await pg.programExamAttempt.deleteMany({where:{id:attempt}})
      await pg.programExam.deleteMany({where:{id:exam}})
      await pg.program.deleteMany({where:{id:program}})
      await pg.user.deleteMany({where:{id:{in:[student,resolver]}}})
    }
  } finally {await pg.$disconnect()}
})

const pgTest=enabled ? test : test.skip
pgTest('semester appeal rolls back on failed PostgreSQL notification insert, then saves once and survives follow-up failure',async()=>{
  if (!pg) throw Error('Missing isolated database')
  const client=pg
  const [target]=await client.$queryRaw<{name:string;role:string}[]>`SELECT current_database() AS name, current_user AS role`
  if (target?.name!=='flexible_ci' || target.role!=='flexible_ci') throw Error('Unexpected database identity')
  verified=true
  const {PATCH}=await import('../../src/app/api/program-exam/appeal/route')
  await client.user.createMany({data:[{id:student,role:'STUDENT'},{id:resolver,role:'ADMIN'}].map(row=>({
    ...row,email:row.id+'@example.invalid',name:'Synthetic test only',password:'fixture-never-login',status:'ACTIVE',emailVerifiedAt:new Date(),
  }))})
  await client.program.create({data:{id:program,slug:program,titleAr:'برنامج اختبار فقط',description:'Disposable test',category:'DIPLOMA'}})
  await client.programExam.create({data:{id:exam,programId:program,title:'امتحان فصل اصطناعي',semester:1,passScore:50}})
  await client.programExamAttempt.create({data:{id:attempt,examId:exam,userId:student,status:'GRADED',appealStatus:'PENDING',score:48,passed:false}})

  const decide=()=>PATCH(new NextRequest('http://127.0.0.1/api/program-exam/appeal',{
    method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({attemptId:attempt,action:'APPROVE',finalScore:65}),
  }))
  const result=()=>client.programExamAttempt.findUniqueOrThrow({where:{id:attempt},select:{appealStatus:true,finalScore:true,passed:true}})
  const notes=()=>client.notification.findMany({where:{userId:student},select:{title:true,userId:true}})

  expect((await decide()).status).toBe(500)
  expect(await result()).toEqual({appealStatus:'PENDING',finalScore:null,passed:false})
  expect(await notes()).toHaveLength(0)
  expect(afterSaveReads).toBe(0)

  injectInsertFailure=false
  const response=await decide()
  expect(response.status).toBe(200)
  expect(await response.json()).toMatchObject({ok:true,finalScore:65,passed:true,followUpFailed:true})
  expect(await result()).toEqual({appealStatus:'REVIEWED',finalScore:65,passed:true})
  expect(await notes()).toEqual([{title:'تمت مراجعة اعتراضك',userId:student}])
  expect(afterSaveReads).toBe(1)
  expect((await decide()).status).toBe(409)
  expect(await notes()).toHaveLength(1)
  expect(afterSaveReads).toBe(1)
})
