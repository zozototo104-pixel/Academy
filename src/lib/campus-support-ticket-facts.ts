import { campusBoundActorMatches, type CampusBoundScope } from './campus-read-binding'
import { accessUser } from '@/lib/campus-access'
import { shouldRequireEmailVerification } from '@/lib/email-verification'
import { db } from '@/lib/db'
import type { CampusTypedFact } from './campus-agent'
import type { CampusSupportTarget } from './campus-support-target'

type Ticket = {id:string;status:string;createdAt:Date;campusReply:{ticketId:string}|null}
type Result = {status:'ok';rows:Ticket[];references:string[]} | {status:'not_accessible'|'unavailable'|'clarify'}

/** Same requester/source scope as the official CAMPUS hub. No text, email,
 * subject, or administrative reply body is loaded for a status question. */
export async function readCampusSupportTicketFacts(target:Extract<CampusSupportTarget,{kind:'specific'}>,boundScope?:CampusBoundScope):Promise<Result>{
  try{
    const user=await accessUser()
    if(!user||user.status!=='ACTIVE'||shouldRequireEmailVerification(user)||
      (boundScope&&(boundScope.kind!=='account'||!campusBoundActorMatches(boundScope,user))))return {status:'not_accessible'}
    const references=target.references
    if(references.length>3||references.some(ref=>!/^c[a-z0-9]{24}$/i.test(ref)))return {status:'clarify'}
    const rows=await db.humanHandoffRequest.findMany({
      where:{requesterId:user.id,source:'CAMPUS',...(references.length?{id:{in:references}}:{})},
      select:{id:true,status:true,createdAt:true,campusReply:{select:{ticketId:true}}},
      orderBy:{createdAt:'desc'},take:references.length||2,
    })
    if(!references.length&&rows.length>1)return {status:'clarify'}
    return {status:'ok',rows,references}
  }catch{return {status:'unavailable'}}
}
export function supportTicketFactsToTypedFacts(read:Result):CampusTypedFact[]{
  const fact=(value:string,outcome?:CampusTypedFact['outcome'],ref?:string):CampusTypedFact=>({type:'support_status',source:'official-support-ticket',tool:{name:'support.status'},value,...(outcome?{outcome}:{}),...(ref?{ref}:{})})
  if(read.status==='not_accessible')return [fact('حالة طلب الدعم غير متاحة من جلستك الحالية.','denied')]
  if(read.status==='unavailable')return [fact('تعذّرت قراءة حالة طلب الدعم الآن؛ أعد المحاولة.','unavailable')]
  if(read.status==='clarify')return [fact('حدّد رقم طلب الدعم من «متابعة طلباتي» حتى أقرأ حالته الصحيحة.','clarify')]
  if(read.status!=='ok')return []
  const labels:Record<string,string>={NEW:'جديد',IN_PROGRESS:'قيد المعالجة',CONTACTED:'تم التواصل',CLOSED:'مغلق'}
  const format=(row:Ticket)=>{
    const date=new Intl.DateTimeFormat('ar',{dateStyle:'medium',timeZone:'Asia/Gaza'}).format(row.createdAt)
    return fact('طلب الدعم «'+row.id+'» بتاريخ '+date+'؛ حالته '+(labels[row.status]??'حالة مسجلة غير مصنفة')+'؛ '+(row.campusReply?'له رد مكتوب في متابعة طلباتي.':'لا يظهر له رد مكتوب في السجل حتى الآن.'),'answer')
  }
  if(read.references.length)return read.references.map(reference=>{
    const matched=read.rows.find(row=>row.id===reference)
    return matched?format(matched):fact('لا يظهر طلب بهذا المرجع في سجلك المصرح به.','empty')
  })
  return read.rows.length?read.rows.map(format):[fact('لا يظهر لك طلب دعم مسجل في المقر.','empty')]
}
