import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { getCurrentUser } from '@/lib/auth'
import { hash } from '@/lib/campus-access'
import { campusRateLimitResponse } from '@/lib/campus-rate-limit'
import { isLecturesEnabled, isLecturesEnabledForProgram } from '@/lib/lectures/config'
import { studentLectureAudience } from '@/lib/lectures/cohort-audience'
import { getActiveLectureProgramIds } from '@/lib/lectures/access'

export const dynamic='force-dynamic'
const headers={'Cache-Control':'private, no-store',Vary:'Cookie, Authorization'}
const result=(data:unknown,status=200)=>NextResponse.json(data,{headers,status})
const denied=()=>result({error:'هذا اللقاء مغلق أو غير متاح لحسابك.'},403)
const day=86400000
function validInk(ink:unknown){
  return Array.isArray(ink)&&ink.length<=100&&ink.every(line=>typeof line==='string'&&line.length<=3000&&/^(?:[0-9]{1,3},[0-9]{1,3} )*[0-9]{1,3},[0-9]{1,3}$/.test(line))
}
async function handle(req:NextRequest,write:boolean){
  try{
    if(write && (req.headers.get('sec-fetch-site')!=='same-origin'|| !req.headers.get('content-type')?.startsWith('application/json')))return denied()
    const user=await getCurrentUser()
    if(!user||!isLecturesEnabled())return denied()
    const limited=await campusRateLimitResponse(req,'board',headers,user.id)
    if(limited)return limited
    const manager=user.role==='ADMIN'||user.role==='SUPERVISOR'
    if(!manager&&user.role!=='STUDENT')return denied()
    const now=new Date()
    const id=req.nextUrl.searchParams.get('id')
    const scope=user.role==='ADMIN'?{}:manager?
      {OR:[{lecturerId:user.id},{lecturerId:null,series:{supervisorId:user.id}}]}:
      {series:studentLectureAudience(user.id,await getActiveLectureProgramIds(user.id))}
    const rows=await db.lectureSession.findMany({
      where:{...scope,...(id?{id}:{}),status:{in:['LIVE','SCHEDULED']},startsAt:{lte:now},endsAt:{gt:now}},
      select:{id:true,title:true,startsAt:true,seriesId:true,series:{select:{programId:true,cohortId:true}}},
      orderBy:{startsAt:'desc'}
    })
    const sessions=rows.filter(s=>isLecturesEnabledForProgram(s.series.programId))
    if(!id&&!write)return result({sessions:sessions.map(s=>({id:s.id,title:s.title}))})
    const session=sessions.find(s=>s.id===id)
    if(!session)return denied()
    const audience=hash(JSON.stringify([session.seriesId,session.series.programId,session.series.cohortId,session.startsAt]))
    const base={sessionId:session.id,audience}
    const mine=hash(audience+':'+user.id)
    const table=db.campusBoardEntry
    if(write){
      const raw=await req.text()
      if(raw.length>42000)return denied()
      const body=JSON.parse(raw)
      if((!manager&&body.action==='lower')||(manager&&body.action==='resolve'&&/^[a-f0-9]{64}$/.test(body.slot))){
        await table.deleteMany({where:{...base,slot:manager?body.slot:mine}})
        return result({ok:true})
      }
      const slot=manager?'board':mine
      if(typeof body.text!=='string'||body.text.length>(manager?2200:400))return denied()
      if(manager?(body.action!=='publish'||!validInk(body.ink)):body.action!=='raise')return denied()
      const content=JSON.stringify(manager?{text:body.text,ink:body.ink}:{text:body.text,name:user.name})
      await table.upsert({where:{sessionId_audience_slot:{...base,slot}},create:{...base,slot,content},update:{content}})
      if(Math.random()<.05)await table.deleteMany({where:{updatedAt:{lt:new Date(Date.now()-day)}}}).catch(()=>null)
      return result({ok:true})
    }
    const entries=await table.findMany({where:{...base,...(manager?{}:{slot:{in:['board',mine]}}),updatedAt:{gte:new Date(Date.now()-day)}},
      select:{content:true,slot:true,updatedAt:true},orderBy:{updatedAt:'asc'}})
    const board=entries.find(e=>e.slot==='board')
    return result({manager,board:board?JSON.parse(board.content):null,raised:entries.some(e=>e.slot===mine),
      hands:manager?entries.filter(e=>e.slot!=='board').map(e=>({slot:e.slot,...JSON.parse(e.content)})):[]})
  }catch{return result({error:'تعذّر تحديث السبورة. أعد المحاولة.'},503)}
}
export async function GET(req:NextRequest){return handle(req,false)}
export async function POST(req:NextRequest){return handle(req,true)}
