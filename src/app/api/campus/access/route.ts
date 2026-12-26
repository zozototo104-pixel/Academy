import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { planRestriction, automaticVoice, accessUser, bookKey, edition, entitlement, hash, invoicePrefix, plans, price, save, sourceSelect, value, voiceKey, type Plan } from '@/lib/campus-access'
import { fingerprint, materialKey, modeOf } from '@/lib/campus-materials'
import { catalogModes, catalogPage, type CatalogMode } from '@/lib/campus-catalog-page'
import { books, units, guides } from '@/lib/campus-publications'
import { campusRateLimitResponse } from '@/lib/campus-rate-limit'
import { getGatewayConfig } from '@/lib/payments'
import { campusLiveConfiguration } from '@/lib/campus-gemini-live-access'
import { campusLiveEntitlement } from '@/lib/campus-gemini-live-policy'

export const dynamic = 'force-dynamic'
const headers = { 'Cache-Control':'private, no-store', Vary:'Cookie, Authorization' }
const reply = (data:unknown,status=200) => NextResponse.json(data,{headers,status})
const deny = (error='غير مصرح بهذا الإجراء.',status=403) => reply({error},status)
const unavailable = () => deny('تعذّر التحقق الآن. حدّث الحالة قبل تكرار أي إجراء.',503)
const isPlan = (s:unknown):s is Plan => s === 'library' || s === 'voice'

export async function GET(req:NextRequest) {
  try {
    const limited = await campusRateLimitResponse(req,'access',headers)
    if (limited) return limited
    const user = await accessUser()
    const p = req.nextUrl.searchParams
    const plan = p.get('plan')
    if (isPlan(plan)) {
      const liveConfigured=plan==='voice' && !!await campusLiveConfiguration().catch(()=>null)
      if(plan==='voice' && automaticVoice(user))return reply({signedIn:true,canBuy:false,price:null,active:true,automatic:true,until:null,waiting:false,geminiLive:liveConfigured,geminiLiveConfigured:liveConfigured})
      const restriction = user ? await planRestriction(user,plan) : null
      const state = user && !restriction ? await entitlement(user.id,plan) : null
      // A separate failure in provider configuration must never disable the
      // already-authorized local speech or the library subscription.
      const geminiLive = liveConfigured && !!campusLiveEntitlement(user,restriction,state,Date.now())
      return reply({ signedIn:!!user, restriction, canBuy:!restriction && user?.role === 'STUDENT' && !!user.emailVerifiedAt,
        price:await price(plan), annual:plan==="library"?await price(plan,true):null, active:!!state?.enabled, until:state?.until, waiting:!!state?.waiting, ...(plan==='voice'?{geminiLive,geminiLiveConfigured:liveConfigured}:{}) })
    }
    if (user?.role !== 'ADMIN') return deny()
    const q = (p.get('q') || '').trim().slice(0,100)
    if (p.has('email')) {
      const account = await db.user.findUnique({where:{email:p.get('email')!.trim().toLowerCase()},select:{id:true,name:true,email:true,role:true,status:true}})
      if (!account) return deny('لم نجد حسابًا بهذا البريد.',404)
      return reply({account,voice:automaticVoice(account)?{enabled:true,automatic:true}:await entitlement(account.id,'voice')})
    }
    const skip = Math.min(100000,Math.max(0,parseInt(p.get('skip') || '0',10)||0))
    const kind=p.get('kind')||'book'
    if (!['book','unit','guide'].includes(kind)) return deny('نوع المادة غير معروف.',400)
    const mode = p.get('mode') ?? 'all'
    if (!(catalogModes as readonly string[]).includes(mode)) return deny('إتاحة المادة غير معروفة.',400)
    const after = p.get('after') ?? ''
    if (after.length > 160 || (after && !/^[a-zA-Z0-9_-]+$/.test(after))) return deny('مؤشر الصفحة غير صالح.',400)
    const term={contains:q,mode:'insensitive' as const}
    const query={OR:[{title:term},{program:{titleAr:term}}]}
    async function rowsWithModes(cursor: string, take: number, offset = 0) {
      const args={orderBy:{id:'asc' as const},skip:offset,take,select:{id:true,title:true,program:{select:{titleAr:true}}}}
      const scope = cursor ? { id: { gt: cursor } } : {}
      const rows=kind==='unit'?await db.unit.findMany({...args,where:{AND:[units,query,scope]}}):
        kind==='guide'?await db.programStudyGuide.findMany({...args,where:{AND:[guides,query,scope]}}):
        await db.book.findMany({...args,where:{AND:[books,query,scope]}})
      if (!rows.length) return []
      const flags=await db.setting.findMany({where:{key:{in:rows.map(b=>materialKey(kind,b.id))}},select:{key:true,value:true}})
      const byKey = new Map(flags.map(f => [f.key, f.value]))
      return rows.map(b=>({...b,mode:modeOf(byKey.get(materialKey(kind,b.id)))}))
    }
    const offers = {kind,library:await price('library'),annual:await price('library',true),voice:await price('voice')}
    if (p.has('after') || p.has('mode')) {
      const result = await catalogPage(after, mode as CatalogMode, rowsWithModes)
      return reply({...offers,...result,mode,more:result.nextAfter !== null})
    }
    const rows = await rowsWithModes('',21,skip)
    return reply({...offers,more:rows.length>20,items:rows.slice(0,20)})

  } catch { return unavailable() }
}

export async function POST(req:NextRequest) {
  if (req.headers.get('sec-fetch-site') !== 'same-origin' || !req.headers.get('content-type')?.startsWith('application/json')) return deny()
  try {
    const limited = await campusRateLimitResponse(req,'access',headers)
    if (limited) return limited
    const user = await accessUser()
    if (!user) return deny('سجّل الدخول أولًا.',401)
    const body = await req.json().catch(()=>null)
    if (!body) return deny()
    const {action,id,enabled,cents,days} = body
    const plan:unknown = body.plan
    if (action === 'buy' && isPlan(plan)) {
      if (user.role !== 'STUDENT' || !user.emailVerifiedAt) return deny('يلزم حساب طالب ببريد مؤكّد للدفع.')
      const restriction = await planRestriction(user,plan)
      if (restriction) return deny(restriction)
      const offer = await price(plan,plan==='library' && body.annual===true)
      if (!offer || offer.cents !== cents || offer.days !== days) return deny('تغيّر العرض، حدّث الصفحة.',409)
      const state = await entitlement(user.id,plan)
      if (state.enabled || state.waiting) return deny('لديك اشتراك نشط أو بانتظار التفعيل.',409)
      if ((await getGatewayConfig()).mode !== 'LIVE') return deny('الدفع الحقيقي غير مفعّل حاليًا.',409)
      const prefix = invoicePrefix(user.id,plan)
      const existing = await db.payment.findFirst({where:{userId:user.id,purpose:plans[plan],status:'UNPAID',invoiceNo:{startsWith:prefix}},select:{invoiceNo:true}})
      const invoiceNo = existing?.invoiceNo || prefix + days + '-' + hash(state.receipt || 'first').slice(0,20)
      const bill = await db.payment.upsert({where:{invoiceNo},update:{},create:{
        invoiceNo,userId:user.id,payerEmail:user.email.trim().toLowerCase(),payerName:user.name,purpose:plans[plan],
        description:(plan==='voice'?'الصوت الحي في المقر بعد تفعيل الإدارة':'اشتراك مكتبة المقر')+' · '+days+' يوم',
        amount:cents/100,amountCents:cents,currency:'USD',
      },select:{userId:true,invoiceNo:true,status:true,amountCents:true}})
      if (bill.userId!==user.id || bill.status!=='UNPAID') return deny('تحقق من حالة الفاتورة.',409)
      return reply({invoice:bill.invoiceNo,existing:!!existing,cents:bill.amountCents,days:Number(bill.invoiceNo.slice(prefix.length).split('-')[0])})
    }
    if (user.role !== 'ADMIN') return deny()
    if (action === 'price' && isPlan(plan) && Number.isInteger(cents) && cents>=0 && cents<=10000000 && Number.isInteger(days) && days>0 && days<=366) {
      const annual=body.annual===true && plan==='library'
      if (annual && days!==365) return deny()
      await save(plans[plan]+(annual?'_ANNUAL_PRICE':'_PRICE'),cents+':'+days)
    } else if (action==='material' && typeof id==='string' && ['unit','guide','book'].includes(body.kind) && ['private','members','read','download'].includes(body.mode)) {
      const digest=await fingerprint(body.kind,id)
      if(!digest) return deny()
      await save(materialKey(body.kind,id),body.mode==='private'?'':body.mode+':'+digest)
    } else if (action === 'book' && typeof id==='string' && typeof enabled==='boolean') {
      const book = await db.book.findFirst({where:{...books,id},select:sourceSelect})
      if (!book) return deny()
      await save(bookKey(id), enabled ? edition(book) : '')
    } else if (action === 'voice' && typeof id==='string' && typeof enabled==='boolean') {
      const account=await db.user.findUnique({where:{id},select:{role:true,status:true}})
      if(!account || automaticVoice(account))return deny()
      const state = await entitlement(id,'voice')
      if (enabled && state.enabled) return deny('الصوت مفعّل بالفعل.',409)
      const stored = await value(voiceKey(id))
      if (!enabled && state.enabled && !state.manual && stored) await save(voiceKey(id),stored+':paused')
      else if (enabled && state.suspended && state.receipt === body.receipt && stored) await save(voiceKey(id),stored.split(':').slice(0,2).join(':'))
      else if (enabled && state.waiting && state.receipt && body.receipt === state.receipt) {
        await save(voiceKey(id),hash(state.receipt)+':'+Date.now())
      } else if (enabled && !state.waiting && body.manual === true) await save(voiceKey(id),'manual')
      else if (!enabled && state.manual) await save(voiceKey(id),'')
      else return deny('حدّث حالة الحساب قبل التفعيل.',409)
    } else return deny()
    return reply({ok:true})
  } catch { return unavailable() }
}
