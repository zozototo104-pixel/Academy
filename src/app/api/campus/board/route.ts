import {classroomPeers,socialValue} from '@/lib/campus-peers'
import type {Contact,Peer} from '@/lib/campus-layout'
import {lectureOpen} from '@/lib/campus-lecture-gate'
import {pulse,leave,validTab,occupants,cutoff,digest} from '@/lib/campus-presence'
import {lectureUsesZoom} from '@/lib/lectures/zoom-room'
import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { getCurrentUser } from '@/lib/auth'
import { hash } from '@/lib/campus-access'
import { campusRateLimitResponse } from '@/lib/campus-rate-limit'
import { isExternalLectureZoomBlocked, isLecturesEnabled, isLecturesEnabledForProgram } from '@/lib/lectures/config'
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
  const receivedAt=new Date()
  try{
    if(write && (req.headers.get('sec-fetch-site')!=='same-origin'|| !req.headers.get('content-type')?.startsWith('application/json')))return denied()
    const user=await getCurrentUser()
    if(!user||!isLecturesEnabled())return denied()
    const limited=await campusRateLimitResponse(req,'board',headers,user.id)
    if(limited)return limited
    const manager=user.role==='ADMIN'||user.role==='SUPERVISOR'
    if(!manager&&(user.role!=='STUDENT'||!user.emailVerifiedAt))return denied()
    const now=new Date()
    const id=req.nextUrl.searchParams.get('id')
    const scope=user.role==='ADMIN'?{}:manager?
      {OR:[{lecturerId:user.id},{lecturerId:null,series:{supervisorId:user.id}}]}:
      {series:studentLectureAudience(user.id,await getActiveLectureProgramIds(user.id,false,true))}
    const rows=await db.lectureSession.findMany({
      where:{...scope,...(id?{id}:{}),status:{in:['LIVE','SCHEDULED']},startsAt:{lte:new Date(now.getTime()+900000)},endsAt:{gt:now}},
      select:{id:true,title:true,status:true,startsAt:true,endsAt:true,deliveryMode:true,provider:true,meetingUrl:true,lecturer:{select:{name:true}},seriesId:true,series:{select:{unitId:true,programId:true,cohortId:true,program:{select:{titleAr:true}},supervisor:{select:{name:true}}}}},
      orderBy:{startsAt:'desc'}
    })
    const sessions=rows.filter(s=>isLecturesEnabledForProgram(s.series.programId))
    const key=(s:typeof sessions[number])=>hash(JSON.stringify([s.seriesId,s.series.programId,s.series.cohortId,s.startsAt]))
    const roomKey=(s:typeof sessions[number])=>'lecture:'+s.id+':'+key(s)
    if(!id&&!write){
      const visible=await Promise.all(sessions.map(async s=>{
        const open=manager||await lectureOpen(user.id,s.series)
        const count=open?await db.campusPresence.count({where:{room:roomKey(s),role:'STUDENT',updatedAt:{gte:cutoff()}}}):0
        return {id:s.id,title:s.title,program:s.series.program.titleAr,programId:s.series.programId,
          lecturer:s.lecturer?.name||s.series.supervisor?.name,startsAt:s.startsAt,endsAt:s.endsAt,count,open}
      }))
      return result({sessions:visible})
    }
    const session=sessions.find(s=>s.id===id)
    if(!session||(!manager&&!await lectureOpen(user.id,session.series)))return denied()
    const audience=key(session)
    const base={sessionId:session.id,audience}
    const mine=hash(audience+':'+user.id)
    const table=db.campusBoardEntry
    const room=roomKey(session)
    const actor=digest('space:'+user.id)
    let people
    let contact:Contact|undefined
    let attendance:string|undefined
    let canShare=false
    const early=session.startsAt>now
    if(write){
      const raw=await req.text()
      if(raw.length>90000)return denied()
      const body=JSON.parse(raw)
      if(!manager&&!early&&(body.action==='block'||body.action==='report')&&typeof body.target==='string'){
        const current=await db.campusPresence.findUnique({where:{actor},select:{room:true,tab:true}})
        if(current?.room!==room)return denied()
        const outcome=await classroomPeers(session.id,room,actor,current.tab,{target:body.target,report:body.action==='report',user})
        return 'blocked' in outcome?result({ok:true}):denied()
      }
      if(body.action==='leave'&&validTab(body.tab)){
        const departed=await leave(actor,body.tab,room)
        if(departed&&body.platform===true)await db.campusOfficeStatus.updateMany({where:{userId:user.id,tab:body.tab},data:{seen:new Date(0)}})
        if(departed&&!manager)await table.deleteMany({where:{...base,slot:mine}})
        return result({ok:true})
      }
      if(manager && ['start','end'].includes(body.action)){
        if(early)return denied()
        const status=body.action==='start'?'LIVE':'ENDED'
        const committed=await db.$transaction(async tx=>{
          const changed=await tx.lectureSession.updateMany({
          where:{...scope,id:session.id,seriesId:session.seriesId,startsAt:session.startsAt,endsAt:session.endsAt,
            status:status==='LIVE'?'SCHEDULED':{in:['SCHEDULED','LIVE']}},
          data:status==='LIVE'?{status}:{status,endsAt:now}
        })
          if(!changed.count)return false
          await tx.auditLog.create({data:{actorId:user.id,actorName:user.name,action:'CAMPUS_'+status,
            entity:'LectureSession',entityId:session.id,details:JSON.stringify({status})}})
          if(status==='ENDED')await tx.campusPresence.deleteMany({where:{room}})
          return true
        })
        return committed?result({ok:true}):denied()
      }
      if(body.action==='pulse'&&validTab(body.tab)){
        const own=!manager?await db.lectureAttendance.findUnique({
          where:{sessionId_userId:{sessionId:session.id,userId:user.id}},select:{status:true,confirmedAt:true}
        }):null
        if(body.platform===true){
          if(!manager&&(!own||own.status==='ABSENT'))return denied()
          const prior=await db.campusPresence.findUnique({where:{actor},select:{room:true,tab:true,updatedAt:true,social:true}})
          // A live seat in the 3D room owns its peer consent and chat.
          if(prior&&prior.tab!==body.tab&&prior.updatedAt>=cutoff()&&(prior.social||prior.room===room))return result({ok:true})
          const ok=await pulse({receivedAt,actor,room,tab:body.tab,role:user.role,place:'lecture-hall',signal:'',zoom:!manager&&body.zoom===true,seated:!manager})
          if(ok){
            const stamp={tab:body.tab,place:'lecture-hall',seen:new Date()}
            await db.campusOfficeStatus.upsert({where:{userId:user.id},create:{userId:user.id,...stamp},update:stamp})
          }
          return result({ok},ok?200:409)
        }
        attendance=own?.status
        canShare=!early&&own?.status==='PRESENT'&&!!own.confirmedAt
        const social=canShare?socialValue(body.social):undefined
        const hand=!manager&&await table.findFirst({where:{...base,slot:mine,updatedAt:{gte:new Date(Date.now()-day)}},select:{slot:true}})
        if(!await pulse({receivedAt,social,actor,room,tab:body.tab,role:user.role,place:'lecture-hall',signal:hand?'hand':!manager&&['applause','writing','wave'].includes(body.signal)?body.signal:'',zoom:!manager&&body.zoom===true,seat:body.seat,preferred:body.preferred,seated:!manager}))
          return result({error:'المقعد مشغول. اختر مقعدًا آخر.'},409)
        const seated=await occupants(room,actor)
        let labels:Map<number,Peer>|undefined
        if(social){
          const peers=await classroomPeers(session.id,room,actor,body.tab)
          labels=peers.labels;contact=peers.contact
        }
        people=seated.map(p=>({...p,zoom:manager||p.mine?p.zoom:false,peer:p.seat?labels?.get(p.seat):undefined}))
      }else{
      if(early)return denied()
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
    }
    const entries=early?[]:await table.findMany({where:{...base,...(manager?{}:{slot:{in:['board',mine]}}),updatedAt:{gte:new Date(Date.now()-day)}},
      select:{content:true,slot:true,updatedAt:true},orderBy:{updatedAt:'asc'}})
    const board=entries.find(e=>e.slot==='board')
    const join=!manager&&!isExternalLectureZoomBlocked(session.provider)&&session.deliveryMode==='EXTERNAL_LINK'&&session.meetingUrl?
      (lectureUsesZoom(session.provider,session.meetingUrl)?'embedded':'external'):null
    return result({manager,early,join,people,title:session.title,attendance,contact,canShare,live:session.status==='LIVE',board:board?JSON.parse(board.content):null,raised:entries.some(e=>e.slot===mine),
      hands:manager?entries.filter(e=>e.slot!=='board').map(e=>({slot:e.slot,...JSON.parse(e.content)})):[]})
  }catch{return result({error:'تعذّر تحديث السبورة. أعد المحاولة.'},503)}
}
export async function GET(req:NextRequest){return handle(req,false)}
export async function POST(req:NextRequest){return handle(req,true)}
