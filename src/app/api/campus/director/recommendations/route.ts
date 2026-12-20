import {directorBrief} from '@/lib/campus-director-brief'
import {directorEvidence} from '@/lib/campus-director-evidence'
import {Prisma} from '@prisma/client'
import {NextRequest,NextResponse} from 'next/server'
import {getCurrentUser} from '@/lib/auth'
import {db} from '@/lib/db'
import {campusRateLimitResponse} from '@/lib/campus-rate-limit'
import {canFileDirectorRecommendation,directorRecommendationConfig,directorRecommendationId,directorRecommendationNotice} from '@/lib/campus-director-recommendations'
import {directorMayOwnCase,readDirectorCases} from '@/lib/campus-director-read'

export const dynamic='force-dynamic'
const headers={'Cache-Control':'private, no-store',Vary:'Cookie, Authorization'}
const send=(body:unknown,status=200)=>NextResponse.json(body,{headers,status})
type Tx=Prisma.TransactionClient
const applicantFields={id:true,role:true,status:true,email:true,emailVerifiedAt:true} as const
const ownerFields={rejectionReason:true,executedAt:true,id:true,caseId:true,caseType:true,programId:true,status:true,createdAt:true,decidedAt:true} as const
const adminFields={...ownerFields,executionRef:true,verifiedAt:true,caseDecidedAt:true,rationale:true,bookingId:true} as const

async function freshCase(tx:Tx,ownerId:string,record:{caseId:string;caseType:string;caseDecidedAt:Date}) {
  const owner=await tx.user.findUnique({where:{id:ownerId},select:applicantFields})
  if(!owner||!directorMayOwnCase(owner))return null
  const cases=await readDirectorCases(owner,tx)
  return cases.find(item=>item.caseId===record.caseId&&item.type===record.caseType&&item.decidedAt===record.caseDecidedAt.toISOString())??null
}

export async function GET(req:NextRequest){
  const config=directorRecommendationConfig(process.env)
  if(!config)return send({code:'DIRECTOR_DISABLED'},404)
  try {
    const actor=await getCurrentUser()
    if(!actor)return send({code:'SIGN_IN_REQUIRED'},401)
    if(actor.status!=='ACTIVE')return send({code:'DIRECTOR_SCOPE_UNAVAILABLE'},403)
    const key=req.nextUrl.searchParams.get('id')
    if(key&&!directorRecommendationId.test(key))return send({code:'DIRECTOR_INVALID_REQUEST'},400)
    const cursor=req.nextUrl.searchParams.get('cursor')
    const filter=req.nextUrl.searchParams.get('status')||'ALL'
    if((cursor&&!directorRecommendationId.test(cursor))||
      !['ALL','PENDING','APPROVED_NOT_EXECUTED','EXECUTED','REJECTED'].includes(filter))return send({code:'DIRECTOR_INVALID_REQUEST'},400)
    const approver=actor.role==='ADMIN'&&actor.id===config.approver
    const author=actor.role==='ADMIN'&&actor.id===config.author
    if(!approver&&!author&&!directorMayOwnCase(actor))return send({code:'DIRECTOR_SCOPE_UNAVAILABLE'},403)
    if(req.nextUrl.searchParams.get('cap')==='1')
      return approver||author?send({access:approver?'approver':'author'}):send({code:'DIRECTOR_SCOPE_UNAVAILABLE'},403)
    const limited=await campusRateLimitResponse(req,'office',headers,'director-rec:'+actor.id)
    if(limited)return limited
    if(approver||author){
      const scope=approver?{approverId:actor.id}:{authorId:actor.id}
      if(key){
        if(approver&&req.nextUrl.searchParams.get('proof')==='1'){
          const evidence=await db.$transaction(async tx=>{
            const item=await tx.campusDirectorRecommendation.findFirst({where:{...scope,id:key}})
            return item ? directorEvidence(tx,item,new Date()) : null
          })
          return send({evidence:evidence?{ref:evidence.executionRef,at:evidence.executedAt}:null})
        }
        const record=await db.campusDirectorRecommendation.findFirst({where:{...scope,id:key},select:{...adminFields,ownerId:true}})
        if(!record)return send({code:'DIRECTOR_RECOMMENDATION_NOT_FOUND'},404)
        const {ownerId,...details}=record
        const [brief,visit]=await Promise.all([directorBrief(record),db.campusDirectorBooking.findFirst({
          where:{id:record.bookingId,ownerId,caseId:record.caseId},select:{summary:true}})])
        return send({recommendations:[{...details,brief,summary:visit?.summary}],nextCursor:null})
      }
      // No recommendation can claim execution without an official execution record.

      const anchor=cursor?await db.campusDirectorRecommendation.findFirst({
        where:{...scope,id:cursor},select:{id:true,createdAt:true},
      }):null
      if(cursor&&!anchor)return send({code:'DIRECTOR_INVALID_CURSOR'},400)
      const rows=await db.campusDirectorRecommendation.findMany({
        where:{...scope,...(filter==='ALL'?{}:{status:filter}),...(anchor?{
          OR:[{createdAt:{lt:anchor.createdAt}},{createdAt:anchor.createdAt,id:{lt:anchor.id}}],
        }:{})},
        select:{...ownerFields,bookingId:true},orderBy:[{createdAt:'desc'},{id:'desc'}],take:26,
      })
      const page=rows.slice(0,25)
      return send({recommendations:page,nextCursor:rows.length>25?page[24].id:null,executionEvidenceEnabled:true})
    }

    const scope={ownerId:actor.id}
    if(key&&cursor)return send({code:'DIRECTOR_INVALID_REQUEST'},400)
    const anchor=cursor?await db.campusDirectorRecommendation.findFirst({
      where:{...scope,id:cursor},select:{id:true,createdAt:true},
    }):null
    if(cursor&&!anchor)return send({code:'DIRECTOR_INVALID_CURSOR'},400)
    const [items,current]=await Promise.all([
      db.campusDirectorRecommendation.findMany({where:{...scope,...(key?{id:key}:{}),...(anchor?{
        OR:[{createdAt:{lt:anchor.createdAt}},{createdAt:anchor.createdAt,id:{lt:anchor.id}}],
      }:{})},select:{...ownerFields,caseDecidedAt:true},orderBy:[{createdAt:'desc'},{id:'desc'}],take:key?1:26}),
      readDirectorCases(actor),
    ])
    const rows=items.slice(0,25)
    if(key&&!rows.length)return send({code:'DIRECTOR_RECOMMENDATION_NOT_FOUND'},404)
    const approved=rows.filter(r=>r.caseType==='INSTALLMENT_REJECTED'&&r.status==='APPROVED_NOT_EXECUTED')
    const plans=approved.length?await db.tuitionInstallmentAppeal.findMany({where:{userId:actor.id,id:{in:approved.map(r=>r.caseId)}},select:{id:true,admissionId:true}}):[]
    const sourceIsCurrent=(row: (typeof rows)[number])=>current.some(item=>item.caseId===row.caseId&&
      item.type===row.caseType&&item.programId===row.programId&&item.decidedAt===row.caseDecidedAt.toISOString())
    const reopen=rows.filter(r=>r.caseType==='REOPEN_REJECTED'&&r.status==='APPROVED_NOT_EXECUTED'&&sourceIsCurrent(r))
    const reopenScopes=reopen.length?await db.reopenAppeal.findMany({
      where:{userId:actor.id,id:{in:reopen.map(r=>r.caseId)},status:'REJECTED'},
      select:{id:true,programId:true,unitId:true,semester:true,decidedAt:true},
    }):[]
    return send({recommendations:rows.map(row=>{
      const {caseDecidedAt,...publicRow}=row
      const isCurrent=sourceIsCurrent(row)
      const scope=reopenScopes.find(s=>s.id===row.caseId&&s.programId===row.programId&&
        s.decidedAt?.getTime()===caseDecidedAt.getTime())
      return {...publicRow,
        planId:row.caseType==='INSTALLMENT_REJECTED'?plans.find(plan=>plan.id===row.caseId)?.admissionId:undefined,
        reopenScope:scope?{programId:scope.programId,unitId:scope.unitId,semester:scope.semester}:undefined,
        officialDecision:isCurrent?'ORIGINAL_REJECTION':'CHANGED_OR_UNAVAILABLE',
      }
    }),nextCursor:!key&&items.length>25?rows[24].id:null})
  }catch{return send({code:'DIRECTOR_CHECK_UNAVAILABLE'},503)}
}

export async function POST(req:NextRequest){
  const config=directorRecommendationConfig(process.env)
  if(!config)return send({code:'DIRECTOR_DISABLED'},404)
  try {
    const actor=await getCurrentUser()
    if(!actor)return send({code:'SIGN_IN_REQUIRED'},401)
    if(actor.status!=='ACTIVE'||actor.role!=='ADMIN'||![config.author,config.approver].includes(actor.id))
      return send({code:'DIRECTOR_SCOPE_UNAVAILABLE'},403)
    const limited=await campusRateLimitResponse(req,'office',headers,'director-rec:'+actor.id)
    if(limited)return limited
    if(!/^application\/json(?:;|$)/i.test(req.headers.get('content-type')??''))return send({code:'DIRECTOR_JSON_REQUIRED'},415)
    const input:unknown=await req.json().catch(()=>null)
    if(!input||typeof input!=='object')return send({code:'DIRECTOR_INVALID_REQUEST'},400)
    const body=input as Record<string,unknown>
    const action=body.action
    const id=body.id
    if(typeof id!=='string'||!directorRecommendationId.test(id))return send({code:'DIRECTOR_INVALID_REQUEST'},400)
    if(action!=='recommend'&&action!=='approve'&&action!=='reject'&&action!=='verify')return send({code:'DIRECTOR_INVALID_REQUEST'},400)
    if((action==='recommend'?config.author:config.approver)!==actor.id)return send({code:'DIRECTOR_SCOPE_UNAVAILABLE'},403)
    const rejectionReason=typeof body.reason==='string'?body.reason.trim():''
    if(action==='reject'&&(!rejectionReason||rejectionReason.length>1000))return send({code:'DIRECTOR_REASON_REQUIRED'},400)
    const rationale=typeof body.rationale==='string'?body.rationale.trim():''
    if(action==='recommend'&&(rationale.length<10||rationale.length>1200))return send({code:'DIRECTOR_INVALID_RATIONALE'},400)
    const outcome=await db.$transaction(async tx=>{
      const now=new Date()
      if(action==='recommend'){
        const booking=await tx.campusDirectorBooking.findUnique({where:{id},select:{
          id:true,ownerId:true,caseId:true,caseType:true,caseDecidedAt:true,state:true,startsAt:true,enteredAt:true,endsAt:true,closedAt:true}})
        if(!booking)return {status:404,code:'DIRECTOR_BOOKING_NOT_FOUND'}
        const existing=await tx.campusDirectorRecommendation.findUnique({where:{bookingId:id},select:{...adminFields,authorId:true}})
        if(existing)return existing.authorId===actor.id?{status:200,code:'DIRECTOR_RECOMMENDATION_EXISTS',recommendation:existing}:{status:409,code:'DIRECTOR_RECOMMENDATION_EXISTS'}
        if(!canFileDirectorRecommendation(booking,now))return {status:409,code:'DIRECTOR_BOOKING_CLOSED'}
        const selected=await freshCase(tx,booking.ownerId,booking)
        if(!selected)return {status:409,code:'DIRECTOR_CASE_CHANGED'}
        const approver=await tx.user.findFirst({where:{id:config.approver,status:'ACTIVE',role:'ADMIN'},select:{id:true}})
        if(!approver)return {status:503,code:'DIRECTOR_APPROVER_UNAVAILABLE'}
        const recommendation=await tx.campusDirectorRecommendation.create({data:{
          bookingId:booking.id,ownerId:booking.ownerId,programId:selected.programId,caseId:selected.caseId,caseType:selected.type,
          caseDecidedAt:booking.caseDecidedAt,authorId:actor.id,approverId:approver.id,rationale,
        },select:adminFields})
        // The notice commits with the recommendation; replays hit the unique booking, not another notice.
        await tx.notification.create({data:{userId:approver.id,...directorRecommendationNotice(recommendation.id)}})
        return {status:201,code:'DIRECTOR_RECOMMENDATION_PENDING',recommendation}
      }
      const recommendation=await tx.campusDirectorRecommendation.findFirst({
        where:{id,approverId:actor.id},select:{...adminFields,ownerId:true,authorId:true},
      })
      if(!recommendation||recommendation.authorId===actor.id)return {status:404,code:'DIRECTOR_RECOMMENDATION_NOT_FOUND'}
      const notice={userId:recommendation.ownerId,type:'GENERAL',title:'قرار مكتب الدكتور محمد',link:'/campus/director?decision='+id}
      if(action==='verify'){
        if(recommendation.status==='EXECUTED' && recommendation.executionRef===body.ref)return {status:200,code:'EXECUTED'}
        const proof=await directorEvidence(tx,recommendation,now)
        if(!proof||proof.executionRef!==body.ref)return {status:409,code:'DIRECTOR_EVIDENCE_REQUIRED'}
        const changed=await tx.campusDirectorRecommendation.updateMany({
          where:{id,approverId:actor.id,status:'APPROVED_NOT_EXECUTED'},
          data:{...proof,status:'EXECUTED',verifiedAt:now},
        })
        if(changed.count!==1)return {status:409,code:'DIRECTOR_RECOMMENDATION_CHANGED_RETRY'}
        await tx.notification.create({data:{...notice,body:'تم توثيق التنفيذ بالقرار الرسمي. افتح المكتب لمراجعة النتيجة.'}})
        return {status:200,code:'EXECUTED'}
      }
      const status=action==='approve'?'APPROVED_NOT_EXECUTED':'REJECTED'
      if(recommendation.status!=='PENDING')return recommendation.status===status&&(action!=='reject'||recommendation.rejectionReason===rejectionReason)?
        {status:200,code:status}:{status:409,code:'DIRECTOR_RECOMMENDATION_ALREADY_DECIDED'}
      const selected=await freshCase(tx,recommendation.ownerId,recommendation)
      if(!selected||selected.programId!==recommendation.programId)return {status:409,code:'DIRECTOR_CASE_CHANGED'}
      const mark=await tx.campusDirectorRecommendation.updateMany({
        where:{id,approverId:actor.id,status:'PENDING'},data:{status,decidedAt:now,rejectionReason:action==='reject'?rejectionReason:null},
      })
      if(mark.count!==1)return {status:409,code:'DIRECTOR_RECOMMENDATION_ALREADY_DECIDED'}
      await tx.notification.create({data:{...notice,body:action==='reject'
        ?'رُفضت التوصية. راجع سبب القرار داخل مكتبك الخاص.'
        :recommendation.caseType==='UNIT_PROPOSAL_REJECTED'
          ?'اعتُمدت مراجعة مقترح المنهج ولم تُنفّذ. قرار المقترح الرسمي لم يتغيّر.'
          :'اعتُمدت التوصية ولم تُنفّذ. راجع خطوات إعادة النظر داخل المكتب.'}})
      // A decision about the recommendation is not an academic/financial execution.
      return {status:200,code:status}
    },{isolationLevel:Prisma.TransactionIsolationLevel.Serializable})
    return send(outcome,outcome.status)
  }catch(e){
    if(e instanceof Prisma.PrismaClientKnownRequestError&&['P2002','P2034'].includes(e.code))
      return send({code:'DIRECTOR_RECOMMENDATION_CHANGED_RETRY'},409)
    return send({code:'DIRECTOR_CHECK_UNAVAILABLE'},503)
  }
}
