import {notFound} from "next/navigation";
import {getCurrentUser} from "@/lib/auth";
import {directorPreviewEnabled} from "@/lib/campus-director-eligibility";
import {DirectorRoomPreview} from "@/components/campus/DirectorRoomPreview";

export const dynamic="force-dynamic";

export default async function DirectorScenePreviewPage(){
  if(!directorPreviewEnabled({VERCEL_ENV:process.env.VERCEL_ENV,AACT_CAMPUS_DIRECTOR_QA:process.env.AACT_CAMPUS_DIRECTOR_QA}))notFound();
  const user=await getCurrentUser();
  if(!user || user.role!=="ADMIN" || user.status!=="ACTIVE")notFound();
  return <main dir="rtl" className="mx-auto max-w-5xl space-y-3 px-3 py-6 text-slate-900">
    <h1 className="text-2xl font-black">مكتب الدكتور محمد</h1>
    <p className="text-sm text-slate-700">معاينة تصميم للإدارة فقط. لا حجز فعلي، ولا شخصية بديلة، ولا تشغيل للكاميرا أو الميكروفون.</p>
    <DirectorRoomPreview/>
  </main>;
}
