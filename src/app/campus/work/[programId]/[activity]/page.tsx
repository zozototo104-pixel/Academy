import {notFound} from 'next/navigation'
import {getCurrentUser} from '@/lib/auth'
import {db} from '@/lib/db'
import {isVerifiedStudent} from '@/lib/student-record-ownership'
import {canModifyEnrollmentStudy,studyPeriodFields} from '@/lib/enrollment-status'
import {StudyWorkspace} from '@/components/campus/StudyWorkspace'

export default async function Work({params,searchParams}:{searchParams:Promise<{item?:string}>;params:Promise<{programId:string;activity:string}>}){
  const {programId,activity}=await params
  if(activity!=='assignments'&&activity!=='exams')notFound()
  const user=await getCurrentUser()
  if(!user||!isVerifiedStudent(user))
    return <p dir="rtl">تعذّر التحقق من جلسة طالب مؤكّدة. ارجع إلى مكتب الاستقبال لمراجعة حسابك.</p>
  const enrollment=await db.enrollment.findUnique({
    where:{userId_programId:{userId:user.id,programId}},
    include:{program:{select:{...studyPeriodFields,titleAr:true}}},
  })
  if(!enrollment||!canModifyEnrollmentStudy(enrollment))
    return <p dir="rtl">لا يظهر تسجيل متاح للدراسة في هذا البرنامج. ارجع للمقر لمراجعة حالة التسجيل.</p>
  const {item}=await searchParams
  return <StudyWorkspace item={item} key={enrollment.id+activity} actor={{id:user.id,name:user.name,email:user.email,role:user.role}}
    title={enrollment.program.titleAr} programId={programId} activity={activity}/>
}
