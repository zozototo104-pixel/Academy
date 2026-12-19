import {NextRequest,NextResponse} from 'next/server'
import {db} from '@/lib/db'
import {visits} from '@/lib/campus-intents'
import {directory,halls} from '@/components/campus/campus-data'
import {accessUser,save} from '@/lib/campus-access'
import {countCampus,month,prefix,type Profile} from '@/lib/campus-hub'
import {campusRateLimitResponse} from '@/lib/campus-rate-limit'

export const dynamic='force-dynamic'
const headers={'Cache-Control':'private, no-store',Vary:'Cookie, Authorization'}
const result=(data:unknown,status=200)=>NextResponse.json(data,{status,headers})
const deny=()=>result({error:'راجع البيانات وصلاحية الحساب.'},403)
const failed=()=>result({error:'تعذّر الاتصال بالمقر. حدّث الحالة قبل تكرار الطلب.'},503)
const clean=(value:unknown,max:number)=>typeof value==='string'?value.trim().slice(0,max):''
const source='CAMPUS'
const notice='CAMPUS_NEWS_'
export async function GET(req:NextRequest){
  try{
    const limited=await campusRateLimitResponse(req,'hub',headers)
    if(limited)return limited
    const user=await accessUser()
    const admin=req.nextUrl.searchParams.has('admin')
    if(admin&&user?.role!=='ADMIN')return deny()
    const start='CAMPUS_TOTAL_'+month()+'_'
    const rows=await db.setting.findMany({where:{OR:[{key:{startsWith:prefix}},{key:{startsWith:notice}},...(admin?[{key:{startsWith:start}}]:[])]}})
    const profiles:Record<string,Profile>={},news:Record<string,string>={},totals:Record<string,string>={}
    for(const row of rows){
      if(row.key.startsWith(prefix)){
        const p:Profile=JSON.parse(row.value)
        profiles[row.key.slice(prefix.length)]={...p,instructions:admin?p.instructions:''}
      }else if(row.key.startsWith(notice))news[row.key.slice(notice.length)]=row.value
      else if(admin)totals[row.key.slice(start.length)]=row.value
    }
    const tickets=user?await db.humanHandoffRequest.findMany({where:{source,...(admin?{status:{not:'CLOSED'}}:{requesterId:user.id})},
      select:{id:true,subject:true,status:true,createdAt:true,campusReply:{select:{body:true}},...(admin?{message:true,email:true}:{})},orderBy:{createdAt:admin?'asc':'desc'},take:admin?80:8}):[]
    return result({profiles,news,totals,tickets,month:month()})
  }catch{return failed()}
}
export async function POST(req:NextRequest){
  if(req.headers.get('sec-fetch-site')!=='same-origin'||!req.headers.get('content-type')?.startsWith('application/json'))return deny()
  try{
    const limited=await campusRateLimitResponse(req,'hub',headers)
    if(limited)return limited
    const body=await req.json().catch(()=>null)
    if(!body)return deny()
    const desk=directory.find(d=>d.id===body.desk)
    const location=desk||halls.find(d=>d.id===body.desk)
    const {action}=body
    if(action==='event'&&desk&&['submitted','visit','positive','negative','apply','service','payment'].includes(body.event)){
      const topic=visits.find(v=>v.id===body.intent)?.id||'other'
      const reason=['incomplete','accuracy','broken'].includes(body.reason)?body.reason:'negative'
      await countCampus(desk.id,body.event==='negative'?reason+'_'+topic:body.event)
      return result({ok:true})
    }
    const user=await accessUser()
    if(!user)return result({error:'سجّل الدخول لتتبّع الطلب أو استخدم صفحة التواصل.'},401)
    if(action==='ticket'&&location){
      const message=clean(body.message,1200)
      if(!message||!user.emailVerifiedAt)return result({error:'أكّد البريد واكتب تفاصيل الطلب.'},400)
      const subject=(body.complaint?'شكوى · ':desk?'مراجعة · ':'طلب · ')+location.role
      const ticket=await db.humanHandoffRequest.create({data:{source,requesterId:user.id,name:user.name,email:user.email,subject,message,sourceRef:location.id},select:{id:true}})
      return result(ticket)
    }
    if(user.role!=='ADMIN')return deny()
    if(action==='news'&&[...halls,...directory].some(d=>d.id===body.desk)){
      await save(notice+body.desk,clean(body.text,1000))
    }else if(action==='reply'&&typeof body.id==='string'){
      const message=clean(body.message,1800)
      if(!message)return deny()
      const data={body:message,authorId:user.id}
      const updated=await db.$transaction(async tx=>{
        const changed=await tx.humanHandoffRequest.updateMany({where:{id:body.id,source,status:{not:'CLOSED'}},
          data:{status:'CONTACTED',contactedAt:new Date(),assignedToId:user.id,assignedAt:new Date()}})
        if(!changed.count)return false
        await tx.campusTicketReply.upsert({where:{ticketId:body.id},create:{ticketId:body.id,...data},update:data})
        return true
      })
      if(!updated)return deny()
    }else if(action==='status'&&typeof body.id==='string'&&['IN_PROGRESS','CONTACTED','CLOSED'].includes(body.status)){
      const changed=await db.humanHandoffRequest.updateMany({where:{id:body.id,source,status:{not:'CLOSED'}},
        data:{status:body.status,assignedToId:user.id,assignedAt:new Date(),...(body.status==='CLOSED'?{closedAt:new Date()}:{})}})
      if(!changed.count)return deny()
    }else if(action==='profile'&&desk&&Array.isArray(body.faq)){
      const p:Profile={name:clean(body.name,60),tint:/^#[a-f0-9]{6}$/i.test(clean(body.tint,8))?body.tint:'',
        voiceGender:body.voiceGender==="male"||body.voiceGender==="female"?body.voiceGender:undefined,
        pitch:[0.85,1,1.15].includes(body.pitch)?body.pitch:1,voice:body.voice===true,ai:body.ai===true,instructions:clean(body.instructions,600),
        faq:body.faq.slice(0,10).map((pair:{q:string;a:string})=>({q:clean(pair?.q,200),a:clean(pair?.a,1000)})).filter((pair:{q:string;a:string})=>pair.q&&pair.a)}
      await save(prefix+desk.id,JSON.stringify(p))
    }else return deny()
    return result({ok:true})
  }catch{return failed()}
}
