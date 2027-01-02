import { LectureScreen } from "@/components/campus/LectureScreen"
import { getCurrentUser } from '@/lib/auth'
import { shouldRequireEmailVerification } from '@/lib/email-verification'
import { getActiveLectureProgramIds } from '@/lib/lectures/access'

export default async function LectureBoard({ params, searchParams }: {
  params: Promise<{ programId: string }>
  searchParams: Promise<{ view?: string | string[] }>
}) {
  const [{ programId }, { view }] = await Promise.all([params, searchParams])
  const user = await getCurrentUser()
  if (!user) return <p dir="rtl">لم نجد جلسة نشطة. ارجع للمقر وتحقّق من حسابك.</p>
  if (user.role !== 'STUDENT') return <p dir="rtl">هذه شاشة الطالب. ارجع لقاعة المحاضرات لعرض جلسات دورك.</p>
  if (shouldRequireEmailVerification(user)) return <p dir="rtl">أكّد بريد حسابك لعرض محاضرات البرنامج.</p>
  const programs = await getActiveLectureProgramIds(user.id, false, true)
  if (!programs.includes(programId)) {
    return <p dir="rtl">لم نجد تسجيلًا نشطًا بمحاضر بشري متاحًا لهذا الحساب في البرنامج المطلوب. ارجع للمقر وراجع حالة تسجيلك.</p>
  }
  return <main dir="rtl" className="min-h-dvh bg-slate-50 p-3 text-slate-900">
    <LectureScreen user={{id:user.id,name:user.name,email:user.email,role:user.role}} programId={programId} initialView={view === "recordings" || view === "papers" ? view : "meetings"} />
  </main>
}
