import {NextRequest,NextResponse} from 'next/server'
import {getCurrentUser} from '@/lib/auth'
import {campusRateLimitResponse} from '@/lib/campus-rate-limit'
import {db} from '@/lib/db'
import {shouldRequireEmailVerification} from '@/lib/email-verification'
import {visibleStudyBooks} from '@/lib/learning-material-policy'
import {getActiveLectureProgramIds} from '@/lib/lectures/access'

export const dynamic='force-dynamic'
const headers={'Cache-Control':'private, no-store',Vary:'Cookie, Authorization'}
const result=(body:unknown,status=200)=>NextResponse.json(body,{status,headers})
const pageSize=24

export async function GET(request:NextRequest) {
  try {
    const actor=await getCurrentUser()
    if(!actor)return result({error:'سجّل الدخول لعرض المحاضرات.'},401)
    if(actor.role!=='STUDENT'||shouldRequireEmailVerification(actor))return result({error:'ملفات المحاضرات غير متاحة لهذا الحساب.'},403)
    const programId=request.nextUrl.searchParams.get('programId')||''
    const page=Number(request.nextUrl.searchParams.get('page')||'1')
    if(!/^[a-zA-Z0-9_-]{1,128}$/.test(programId)||!Number.isSafeInteger(page)||page<1||page>1000)return result({error:'الطلب غير صالح.'},400)
    const limited=await campusRateLimitResponse(request,'library',headers,'lecture-papers:'+actor.id)
    if(limited)return limited
    if(!(await getActiveLectureProgramIds(actor.id,false,true)).includes(programId))return result({error:'لا يوجد تسجيل نشط يسمح بفتح هذه القاعة.'},404)

    // Book is the source of the original upload. Never publish or sign a new file here.
    const papers=await db.book.findMany({
      where:{programId,AND:[visibleStudyBooks(actor.id),{fileName:{not:null},OR:[
        {mimeType:'application/pdf'},
        {mimeType:null,fileName:{endsWith:'.pdf',mode:'insensitive'}},
      ]}]},
      select:{id:true,title:true},
      orderBy:[{title:'asc'},{id:'asc'}],
      skip:(page-1)*pageSize,take:pageSize+1,
    })
    return result({papers:papers.slice(0,pageSize),more:papers.length>pageSize})
  } catch {
    return result({error:'تعذّر التحقق من إتاحة الملفات مؤقتًا.'},503)
  }
}
