import {campusIce} from './campus-ice'
import {timingSafeEqual,createHmac,createCipheriv,createDecipheriv,randomBytes} from 'node:crypto'
import {db} from '@/lib/db'
import {digest,validTab} from './campus-presence'
import {adjacent,chair,type Social,type Peer,type Contact,type Exchange} from './campus-layout'

// Only short-lived, tab-bound aliases leave the server. No user or attendance IDs.
const token=(v:unknown):v is string=>typeof v==='string'&&/^[0-9a-f]{64}$/.test(v)
export function socialValue(value:unknown):string|undefined{
  if(!value||typeof value!=='object')return
  const {key,target,link,position,exchange}=value as Social
  if(!validTab(key))return
  const safe:Social={key}
  if(position){
    const {page,x,z}=position
    if(!Number.isInteger(page)||page<0||page>10||!Number.isFinite(x)||!Number.isFinite(z)||Math.abs(x)>5.91||z< -2.03||z>4.61)return
    safe.position={page,x,z}
  }
  if(token(target)&&validTab(link)){
    safe.target=target;safe.link=link
    if(exchange&&token(exchange.id)&&Array.isArray(exchange.lines)){
      const lines:Exchange['lines']=[]
      for(const item of exchange.lines.slice(-10)){
        if(typeof item?.text==='string'&&item.text.trim()&&item.text.length<=360&&Number.isSafeInteger(item.at))
          lines.push({text:item.text,at:item.at})
      }
      safe.exchange={id:exchange.id,lines}
      const clip=exchange.clip
      if(clip&&typeof clip.src==='string'&&clip.src.length<=60000&&
        /^data:audio\/(webm|ogg|mp4);base64,[A-Za-z0-9+/]+=*$/.test(clip.src)&&
        Number.isSafeInteger(clip.until)&&clip.until>Date.now()&&clip.until<Date.now()+90000)
        safe.exchange.clip={src:clip.src,until:clip.until}
      if(validTab(exchange.voice)){
        safe.exchange.voice=exchange.voice
        const d=exchange.description
        if(token(exchange.channel)&&d&&['offer','answer'].includes(d.type)&&typeof d.sdp==='string'&&d.sdp.length<16000&&d.sdp.startsWith('v=0')){
          safe.exchange.channel=exchange.channel
          safe.exchange.description={type:d.type,sdp:d.sdp}
        }
      }
    }
  }
  const secret=process.env.NEXTAUTH_SECRET
  if(!secret)return
  const iv=randomBytes(12)
  const cipher=createCipheriv('aes-256-gcm',Buffer.from(digest('classroom-v1:'+secret),'hex'),iv)
  const payload=Buffer.concat([cipher.update(JSON.stringify(safe),'utf8'),cipher.final()])
  return Buffer.concat([iv,cipher.getAuthTag(),payload]).toString('base64')
}

function readSocial(data:string){
  const secret=process.env.NEXTAUTH_SECRET
  if(!secret)return
  try{
    const raw=Buffer.from(data,'base64')
    const cipher=createDecipheriv('aes-256-gcm',Buffer.from(digest('classroom-v1:'+secret),'hex'),raw.subarray(0,12))
    cipher.setAuthTag(raw.subarray(12,28))
    return JSON.parse(Buffer.concat([cipher.update(raw.subarray(28)),cipher.final()]).toString('utf8')) as Social
  }catch{return}
}

function blockKey(a:string,b:string){
  return 'CAMPUS_PEER_BLOCK_'+digest([a,b].sort().join(':'))

}

// A short-lived proof of proximity lets the recipient report after a disconnect.
// Bound to the reporter, session and target without exposing account IDs.
function proof(room:string,actor:string,other:string,alias:string,seat:number,until:number){
  const secret=process.env.NEXTAUTH_SECRET
  if(!secret)return ''
  const signature=createHmac('sha256',secret).update(JSON.stringify(['report-v1',room,actor,other,alias,seat,until])).digest('hex')
  return [alias,seat,until,signature].join('.')
}

export async function classroomPeers(sessionId:string,room:string,actor:string,tab:string,moderation?:{target:string;report:boolean;user:{id:string;name:string;email:string}}){
  const empty={labels:new Map<number,Peer>(),contact:undefined}
  const active=await db.campusPresence.findMany({
    where:{room,role:'STUDENT',seat:{not:null},social:{not:null},updatedAt:{gte:new Date(Date.now()-12000)}},
    select:{seat:true,actor:true,tab:true,social:true},
  })
  if(!active.some(p=>p.actor===actor&&p.tab===tab))return empty
  const confirmed=await db.lectureAttendance.findMany({
    where:{sessionId,status:'PRESENT',confirmedAt:{not:null},user:{status:'ACTIVE',role:'STUDENT',emailVerifiedAt:{not:null}}},
    select:{userId:true,user:{select:{name:true}}},
  })
  const names=new Map(confirmed.map(row=>[digest('space:'+row.userId),row.user.name]))
  const keys=active.filter(r=>r.actor!==actor).map(r=>blockKey(actor,r.actor))
  const blocks=new Set(keys.length?(await db.setting.findMany({where:{key:{in:keys}},select:{key:true}})).map(r=>r.key):[])
  const peers=active.flatMap(row=>{
    const name=names.get(row.actor)
    if(!name||!row.social||!row.seat)return []
    if(blocks.has(blockKey(actor,row.actor)))return []
    const state=readSocial(row.social)
    if(!state)return []
    return [{actor:row.actor,name,seat:row.seat,state,token:digest(JSON.stringify([room,row.actor,row.tab,state.key])),
      location:state.position??chair(row.seat),mine:row.actor===actor&&row.tab===tab}]
  })
  const self=peers.find(p=>p.mine)
  if(!self)return empty
  if(moderation){
    const [alias,place,expiry]=moderation.target.split('.')
    const until=Number(expiry),seat=Number(place)
    if(!token(alias)||!Number.isSafeInteger(until)||until<Date.now()||!Number.isInteger(seat)||seat<1||seat>250)return empty
    const provided=Buffer.from(moderation.target)
    const target=confirmed.find(row=>{
      const other=digest('space:'+row.userId)
      const signed=Buffer.from(proof(room,actor,other,alias,seat,until))
      return other!==actor&&signed.length===provided.length&&timingSafeEqual(signed,provided)
    })
    if(!target)return empty
    const other=digest('space:'+target.userId)
    const key=blockKey(actor,other)
    const {user,report}=moderation
    await db.$transaction(async tx=>{
      await tx.setting.upsert({where:{key},create:{key,value:actor},update:{}})
      if(!report)return
      const once=await tx.setting.createMany({data:[{key:'CAMPUS_REPORT_'+digest(JSON.stringify([sessionId,actor,other])),value:'1'}],skipDuplicates:true})
      if(!once.count)return
      const reported=await tx.humanHandoffRequest.create({data:{source:'CAMPUS',requesterId:user.id,
        name:user.name,email:user.email,subject:'بلاغ تواصل في المحاضرة',sourceRef:'lecture-hall',
        message:'جلسة '+sessionId+' · الطالب المبلّغ عنه '+target.user.name+' · معرّف الحساب '+target.userId+' · مقعد '+seat},
        select:{id:true}})
      // Keep identifying report details only in the authenticated review queue.
      // There is no lecture-moderation mailing list; notify reviewers in-app.
      // The dedupe marker, report, generic alert and audit commit together:
      // a failed alert rolls the report back so the same retry can recover it
      // once, instead of dedupe swallowing the retry after a lost alert.
      const admins=(await tx.user.findMany({where:{role:'ADMIN',status:'ACTIVE'},select:{id:true}}))
        .filter(admin=>admin.id!==user.id)
      if(admins.length)await tx.notification.createMany({data:admins.map(admin=>({
        userId:admin.id,type:'AGENT',title:'بلاغ تواصل في المحاضرة',
        body:'يوجد بلاغ يحتاج مراجعة داخل لوحة الإدارة.',link:'/admin?tab=campus',
      }))})
      await tx.auditLog.create({data:{actorId:user.id,actorName:user.name,action:'CAMPUS_LECTURE_REPORT_SUBMITTED',
        entity:'HumanHandoff',entityId:reported.id,details:JSON.stringify({sessionId,seat}).slice(0,3000)}})
    })
    return {...empty,blocked:true}
  }
  const labels=new Map<number,Peer>()
  let contact:Contact|undefined
  for(const p of peers){
    const near=!p.mine&&adjacent(self.location,p.location)
    const inviting=near&&p.state.target===self.token
    const reportProof=near?proof(room,actor,p.actor,p.token,p.seat,Date.now()+1800000):undefined
    labels.set(p.seat,{reportProof,name:p.name,token:p.token,position:p.state.position,near,inviting})
    if(!inviting||self.state.target!==p.token)continue
    const pair=[self,p].sort((a,b)=>a.token<b.token?-1:1)
    const id=digest(JSON.stringify(pair.map(person=>[person.token,person.state.link])))
    const remote=p.state.exchange?.id===id?p.state.exchange:undefined
    const local=self.state.exchange?.id===id?self.state.exchange:undefined
    contact={id,initiator:pair[0]===self,lines:remote?.lines??[],voice:remote?.voice}
    if(remote?.clip&&remote.clip.until>Date.now())contact.clip=remote.clip
    if(local?.voice&&remote?.voice){
      const channel=digest(JSON.stringify([id,...pair.map(person=>person.state.exchange?.voice)]))
      contact.channel=channel
      contact.ice=await campusIce(self.token)
      if(remote.channel===channel&&remote.description?.type===(contact.initiator?'answer':'offer'))
        contact.description=remote.description
    }
  }
  return {labels,contact}
}
