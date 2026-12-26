import { savePdfPosition } from '@/lib/pdf-bookmark'
import { readerKey } from '@/lib/book-edition'
import { readingMark } from '@/lib/reading-mark'
import { readWork, saveWork, workScope } from '@/lib/private-study-work'
import { NextRequest, NextResponse } from 'next/server'
import { excerpts } from '@/lib/campus-reader'
import { accessUser,allowed, edition, sourceSelect, value } from '@/lib/campus-access'
import { fingerprint, materialKey, modeOf, rights, textEdition, guideFields, unitFields } from '@/lib/campus-materials'
import { db } from '@/lib/db'
import { active, books, units, guides, sections } from '@/lib/campus-publications'
import { historicLocalBookKey } from '@/lib/legacy-local-book'
import { getFileStreamFromStorageOrBase64 } from '@/lib/storage'
import { campusRateLimitResponse } from '@/lib/campus-rate-limit'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'
const headers = { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' }
const unavailable = () => new NextResponse('المادة غير متاحة للنشر في المكتبة حاليًا.', { status: 404, headers })
const failure = () => new NextResponse('تعذّر تحميل المادة الآن. ارجع للمكتبة وحاول مرة أخرى.', { status: 503, headers })
const program = { select: { titleAr: true } }
const base = { id: true, title: true, semester: true, programId: true, program } as const

export async function GET(request: NextRequest) {
  const limited = await campusRateLimitResponse(request, 'library', headers)
  if (limited) return limited
  try {
    const params = request.nextUrl.searchParams
    const kind = params.get('kind') || 'book'
    const q = (params.get('q') || '').trim().slice(0, 100)
    const page = Math.max(1, Math.min(10000, Math.floor(Number(params.get('page')) || 1)))
    const programId = params.get('program')?.slice(0, 128)
    const semester = Number(params.get('semester'))
    const keyword = { contains: q, mode: 'insensitive' as const }
    if(!['book','unit','guide'].includes(kind))return unavailable()
    const keyPrefix=kind==='book'?'CAMPUS_READ_':'CAMPUS_'+kind.toUpperCase()+'_'
    const flags=await db.setting.findMany({where:{key:{startsWith:keyPrefix},value:{not:''}},select:{key:true,value:true}})
    const permissions=new Map<string,string>()
    for(const row of flags)if(modeOf(row.value)!=='private')permissions.set(row.key,row.value)
    // The original book keys are hashed. Resolve IDs only, before paginating.
    const fields={id:true,programId:true}
    const candidates=!permissions.size?[]:kind==='book'?await db.book.findMany({where:books,select:fields}):
      kind==='unit'?await db.unit.findMany({where:units,select:fields}):await db.programStudyGuide.findMany({where:guides,select:fields})
    const permitted=candidates.filter(r=>permissions.has(materialKey(kind,r.id)))
    const filter = { id:{in:permitted.map(r=>r.id)}, ...(programId ? { programId } : {}), ...(Number.isInteger(semester) && semester > 0 ? { semester } : {}) }
    const paging = { skip: (page - 1) * 18, take: 19 }
    const search = [{ title: keyword }, { program: { titleAr: keyword } }]
    const orderBy = [{ createdAt: 'desc' as const }, { id: 'asc' as const }]
    const items = kind === 'book' ? await db.book.findMany({
      where: { ...filter, AND: [books, { OR: [...search, { author: keyword }, { titleEn: keyword }] }] },
      select: { ...base, author: true, year: true }, orderBy, ...paging,
    }) : kind === 'unit' ? await db.unit.findMany({
      where: { ...filter, ...units, OR: search, ...(params.get('book') ? { sourceBookId: params.get('book') } : {}) },
      select: base, orderBy: [{ programId: 'asc' }, { semester: 'asc' }, { order: 'asc' }, { id: 'asc' }], ...paging,
    }) : kind === 'guide' ? await db.programStudyGuide.findMany({
      where: { ...filter, AND: [guides, { OR: search }] }, select: base, orderBy, ...paging,
    }) : null
    if (!items) return unavailable()
    const programs = await db.program.findMany({
      where: { ...active, id:{in:[...new Set(permitted.map(r=>r.programId))]} },
      select: { id: true, titleAr: true }, orderBy: { titleAr: 'asc' },
    })
    const pageItems = items.slice(0,18)
    const paid = await allowed('library')
    const user=await accessUser()
    return NextResponse.json({programs,items:pageItems.flatMap(b=>{
      const flag=permissions.get(materialKey(kind,b.id))
      return flag?[{...b,...rights(flag,paid),readerKey:user?readerKey(user.id,b.id,flag):undefined}]:[]
    }),more:items.length>18},{headers})
  } catch { return failure() }
}

// No reusable public file URL and no change to /api/books/:id/download.
// The library form submits an identifier only; re-check publication on every read.
export async function POST(request: NextRequest) {
  if (request.headers.get('sec-fetch-site') !== 'same-origin' ||
      !request.headers.get('content-type')?.startsWith('application/x-www-form-urlencoded'))
    return new NextResponse('افتح المادة من المكتبة العامة.', { status: 403, headers })
  const limited = await campusRateLimitResponse(request, 'library', headers)
  if (limited) return limited
  try {
    const data = await request.formData()
    const id = String(data.get('id') || '')
    if (!id || id.length > 128) return unavailable()
    const kind = data.get('kind')
    const download = data.get('action') === 'download'
    if (kind!=='book' && kind!=='guide' && kind!=='unit') return unavailable()
    const flag=await value(materialKey(kind,id))
    const access=rights(flag,await allowed('library'))
    const locked=()=>new NextResponse('المادة غير متاحة بهذه الصلاحية. حدّث المكتبة.',{status:403,headers})
    if (!flag || !(download?access.downloadable:data.get('action')==='read'&&access.readable)) return locked()
    const reader=data.get('reader')==='1'
    const user=reader?await accessUser():null
    const scope=user?readerKey(user.id,id,flag):''
    const stillPermitted=async()=>{
      if(await value(materialKey(kind,id))!==flag)return false
      const currentRights=rights(flag,await allowed('library'))
      if(!(download?currentRights.downloadable:currentRights.readable))return false
      if(reader&&(await accessUser())?.id!==user?.id)return false
      if(await fingerprint(kind,id)!==flag.split(':').pop())return false
      // A withdrawal during a potentially slow fingerprint read also counts.
      return await value(materialKey(kind,id))===flag
    }
    const writingBook=kind==='book' && user && reader && !download && data.get('bookmark') && data.get('bookmark')!=='get'
    if(!writingBook && user && reader && !download && data.get('bookmark')){
      if(await fingerprint(kind,id)!==flag.split(':').pop())return locked()
      const key=workScope(user.id,'library',kind+':'+id,scope)
      if(data.get('bookmark')==='get'){
        const mark=await readWork(user.id,key)
        return await stillPermitted()?NextResponse.json(mark,{headers}):failure()
      }
      const body=JSON.parse(String(data.get('bookmark')))
      if(!await stillPermitted())return failure()
      return await saveWork(user.id,key,body,value=>readingMark(value)!==null)
    }
    if(data.get('bookmark')&&!writingBook)return locked()
    const readerHeaders=reader?{'X-Reader-Key':scope}:{'X-Reader-Key':''}
    const fileHeaders = (name: string, type: string, allowInline: boolean) => ({
      ...headers, ...readerHeaders, 'Content-Type': type, 'Content-Security-Policy': "default-src 'none'; frame-ancestors 'self'",
      'Content-Disposition': (download || !allowInline ? 'attachment' : 'inline') +
        "; filename*=UTF-8''" + encodeURIComponent(name.replace(/[\\/\r\n]/g, '-')).replace(/'/g, '%27'),
    })
    const expected=flag.split(':').pop()
    if (kind === 'book') {
      const book = await db.book.findFirst({ where: { ...books, id }, select: {
        title: true, ...sourceSelect,
      } })
      if (!book) return unavailable()
      if (expected !== edition(book)) return locked()
      const legacy = !book.storageKey && (historicLocalBookKey(book.fileUrl) || historicLocalBookKey(book.link))
      const key = book.storageKey || legacy || null
      if (key && (key.startsWith('/') || key.includes('..') || key.includes('\\'))) return unavailable()
      const openFile=async()=>{
        let file = await getFileStreamFromStorageOrBase64({ provider: legacy ? 'local' : book.storageProvider,
        key, url: book.fileUrl, data: book.data, mimeType: book.mimeType })
        if (!file && book.data) file = await getFileStreamFromStorageOrBase64({ data: book.data, mimeType: book.mimeType })
        return file
      }
      if(writingBook && user){
        if(!await stillPermitted())return failure()
        return await savePdfPosition(user.id,workScope(user.id,'library','book:'+id,scope),
          JSON.parse(String(data.get('bookmark'))),edition(book),async()=>{
            const file=await openFile()
            if(!await stillPermitted().catch(()=>false)){await file?.stream.cancel();return null}
            return file
          })
      }
      const file=await openFile()
      if(!await stillPermitted().catch(()=>false)){await file?.stream.cancel();return failure()}
      if (!file) {
        if (book.link && /^https:\/\//i.test(book.link)) return NextResponse.redirect(book.link, { status: 303, headers })
        return unavailable()
      }
      const pdf = (file.mimeType || book.mimeType)?.split(';')[0] === 'application/pdf'
      if(reader && data.has('query')){
        const page=Math.max(1,Math.min(10000,parseInt(String(data.get('page')),10)||1))
        const q=String(data.get('query')||'').trim().slice(0,160)
        const max=12*1024*1024
        if(!pdf||!q||!file.size||file.size>max){await file.stream.cancel();return unavailable()}
        const stream=file.stream.getReader()
        const chunks:Uint8Array[]=[]
        let size=0
        for(;;){
          const part=await stream.read()
          if(part.done)break
          size+=part.value.byteLength
          if(size>max){await stream.cancel();return unavailable()}
          chunks.push(part.value)
        }
        const {PDFParse}=await import('pdf-parse')
        const options={data:new Uint8Array(Buffer.concat(chunks)),isEvalSupported:false}
        const parser=new PDFParse(options)
        try{
          const report=await parser.getText({partial:Array.from({length:10},(_,i)=>page+i)})
          if(!await stillPermitted())return failure()
          return NextResponse.json({hits:excerpts(report.pages.map(p=>({text:p.text,page:p.num})),q)},{headers})
        }finally{await parser.destroy()}
      }
      return new NextResponse(file.stream, { headers: fileHeaders(book.fileName || book.title + (pdf ? '.pdf' : ''), pdf ? 'application/pdf' : 'application/octet-stream', pdf) })
    }
    if (kind === 'unit') {
      const unit = await db.unit.findFirst({ where: { ...units, id }, select:unitFields })
      if (!unit) return unavailable()
      if (expected!==textEdition(unit)) return locked()
      const lines = [unit.title, unit.summary, ...sections(unit.objectives), ...sections(unit.content)].filter(Boolean)
      if (lines.length < 2) return unavailable()
      if(!await stillPermitted())return failure()
      return new NextResponse(lines.join('\n\n'), { headers: fileHeaders(unit.title + '.txt', 'text/plain; charset=utf-8', true) })
    }
    if (kind === 'guide') {
      const guide = await db.programStudyGuide.findFirst({ where: { ...guides, id }, select:guideFields })
      if (!guide) return unavailable()
      if (expected!==textEdition(guide)) return locked()
      const lines = [guide.title, guide.overview, ...sections(guide.objectives), ...sections(guide.keyTerms),
        ...sections(guide.sections), ...sections(guide.activities), ...sections(guide.discussionQuestions)]
      if(!await stillPermitted())return failure()
      return new NextResponse(lines.join('\n\n'), { headers: fileHeaders(guide.title + '.txt', 'text/plain; charset=utf-8', true) })
    }
    return unavailable()
  } catch { return failure() }
}
