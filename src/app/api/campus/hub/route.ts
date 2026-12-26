import {NextRequest,NextResponse} from 'next/server'
import {db} from '@/lib/db'
import {visits} from '@/lib/campus-intents'
import {directory,halls} from '@/components/campus/campus-data'
import {accessUser,save} from '@/lib/campus-access'
import {countCampus,month,prefix,type Profile} from '@/lib/campus-hub'
import {campusRateLimitResponse} from '@/lib/campus-rate-limit'
import {createHumanHandoffRequest} from '@/lib/human-handoff'
import {makeBasicEmailHtml,sendMail} from '@/lib/mail'
import {getSessionUserForStatus} from '@/lib/auth'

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
      // Outcome counters need a real account; guests may only count visits.
      if(['submitted','payment','positive','negative'].includes(body.event)&&!await accessUser())return deny()
      const topic=visits.find(v=>v.id===body.intent)?.id||'other'
      const reason=['incomplete','accuracy','broken'].includes(body.reason)?body.reason:'negative'
      await countCampus(desk.id,body.event==='negative'?reason+'_'+topic:body.event)
      return result({ok:true})
    }
    const user=await accessUser()
    if(!user){
      const sessionUser=await getSessionUserForStatus().catch(()=>null)
      if(sessionUser&&sessionUser.status!=='ACTIVE')
        return result({error:'حسابك موقوف. راجع الإدارة لمعرفة السبب عبر صفحة التواصل.'},403)
      return result({error:'سجّل الدخول لتتبّع الطلب أو استخدم صفحة التواصل.'},401)
    }
    if(action==='ticket'&&location){
      const message=clean(body.message,1200)
      if(!message)return result({error:'اكتب تفاصيل الطلب.'},400)
      if(!user.emailVerifiedAt&&user.role!=='ADMIN'&&user.role!=='SUPERVISOR')return result({error:'أكّد بريدك أولًا حتى يصل الطلب للإدارة.'},400)
      const subject=(body.complaint?'شكوى · ':desk?'مراجعة · ':'طلب · ')+location.role
      // One platform service owns creation, per-requester dedupe, the admin
      // bell + email, the contact inbox and the audit record.
      const ticket=await createHumanHandoffRequest({user,message,source,sourceRef:location.id,subject,
        title:'طلب مراجعة بشرية من المقر',link:'/admin?tab=campus',event:'CAMPUS_TICKET_REQUEST',excludeAdminId:user.id})
      if('full' in ticket && ticket.full)return result({error:'بلغ الطلب المفتوح حد النص. لم تُحفظ الإضافة. راجع الإدارة برقم الطلب '+ticket.id},409)
      if(!ticket.ok||!ticket.id)return failed()
      return result({id:ticket.id,duplicate:!ticket.created})
    }
    if(user.role!=='ADMIN')return deny()
    if(action==='news'&&[...halls,...directory].some(d=>d.id===body.desk)){
      await save(notice+body.desk,clean(body.text,1000))
    }else if(action==='reply'&&typeof body.id==='string'){
      const message=clean(body.message,1800)
      if(!message)return deny()
      const data={body:message,authorId:user.id}
      const updated=await db.$transaction(async tx=>{
        const open=await tx.$queryRaw<{id:string}[]>`SELECT id FROM "HumanHandoffRequest" WHERE id=${body.id} AND source=${source} AND status<>'CLOSED' FOR UPDATE`
        if(!open.length)return false
        const prior=await tx.campusTicketReply.findUnique({where:{ticketId:body.id},select:{body:true,authorId:true}})
        if(prior?.authorId===user.id && (prior.body===message || prior.body.endsWith('\n\n'+message)))return 'duplicate'
        const replyBody=prior?prior.body+'\n\n'+message:message
        if(replyBody.length>6000)return 'full'
        const ticket=await tx.humanHandoffRequest.findFirst({where:{id:body.id,source},select:{requesterId:true,subject:true}})
        if(!ticket)return false
        const changed=await tx.humanHandoffRequest.updateMany({where:{id:body.id,source,status:{not:'CLOSED'}},
          data:{status:'CONTACTED',contactedAt:new Date(),assignedToId:user.id,assignedAt:new Date()}})
        if(!changed.count)return false
        await tx.campusTicketReply.upsert({where:{ticketId:body.id},create:{ticketId:body.id,...data},update:{...data,body:replyBody}})
        // A retry of a saved reply must not silently skip a lost in-app notice.
        if(ticket.requesterId&&ticket.requesterId!==user.id)await tx.notification.create({data:{
          userId:ticket.requesterId,type:'AGENT',title:'رد الإدارة على طلبك بالمقر',
          body:(ticket.subject+'\n\n'+message).slice(0,1800),link:'/campus',
        }})
        return {ticket}
      })
      if(!updated)return deny()
      if(updated==='duplicate')return result({ok:true,duplicate:true})
      if(updated==='full')return result({error:'لم يُحفظ الرد. بلغ سجل الردود حد النص.'},409)
      const {ticket}=updated
      // The saved ticket may hold a former address. Resolve only the
      // current verified account destination after committing the in-app reply.
      const recipient=ticket.requesterId&&ticket.requesterId!==user.id
        ? await db.user.findUnique({where:{id:ticket.requesterId},
          select:{status:true,email:true,emailVerifiedAt:true,notificationEmail:true}}).catch(()=>null)
        : null
      const to=recipient?.status==='ACTIVE'&&recipient.emailVerifiedAt
        ? (recipient.notificationEmail?.trim()||recipient.email.trim()) : ''
      if(to){
        const appUrl=(process.env.NEXT_PUBLIC_APP_URL||process.env.APP_URL||process.env.NEXTAUTH_URL||'').replace(/\/$/,'')
        const text='في تحديث على طلبك بالمقر. سجّل الدخول إلى الأكاديمية للاطّلاع عليه.'
        const sent=await sendMail({to,subject:'رد الإدارة على طلبك بالمقر',text,
          html:makeBasicEmailHtml('رد الإدارة على طلبك بالمقر',text,appUrl?appUrl+'/campus':'/campus')}).catch(()=>({ok:false,error:'mail failed'}))
        await db.emailLog.create({data:{to,subject:'رد الإدارة على طلبك بالمقر',event:'CAMPUS_TICKET_REPLY',
          status:sent.ok?('skipped' in sent&&sent.skipped?'SKIPPED':'SENT'):'FAILED',
          error:sent.ok?null:('error' in sent?sent.error||'mail failed':'mail failed')}}).catch(()=>{})
      }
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
