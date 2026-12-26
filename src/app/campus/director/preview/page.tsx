import Link from "next/link";
import {notFound} from "next/navigation";
import {DirectorRoomPreview} from "@/components/campus/DirectorRoomPreview";
import {getCurrentUser} from "@/lib/auth";

export const dynamic="force-dynamic";
export const metadata={
  title:"معاينة مكتب الدكتور محمد",
  robots:{index:false,follow:false},
};

// A visual-only isolated Preview route. It never opens a booking or reads a student record.
export default async function DirectorVisualPreview(){
  if(process.env.VERCEL_ENV!=="preview")notFound();
  const user=await getCurrentUser();
  if(!user||user.status!=="ACTIVE"||user.role!=="ADMIN")return <main dir="rtl" className="mx-auto max-w-lg space-y-4 px-4 py-10 text-slate-900">
    <h1 className="text-2xl font-black">مكتب الدكتور محمد · معاينة الإدارة</h1>
    <p>{user?"هالمعاينة لحساب إدارة نشط فقط. بدّل لحساب إدارة المعاينة، ثم افتح رابط المكتب مرة ثانية.":"سجّل دخول بحساب الإدارة على نفس المعاينة. تسجيل دخولك على الموقع الرئيسي ما بينتقل لهذه المعاينة."}</p>
    <Link href="/" className="inline-flex min-h-11 items-center rounded-lg bg-[#102824] px-4 font-bold text-white">افتح رئيسية المعاينة</Link>
  </main>;
  return <main dir="rtl" className="mx-auto min-h-screen max-w-5xl space-y-5 bg-[#f6f3eb] p-4 text-slate-900 sm:p-6">
    <header className="rounded-2xl bg-[#102824] p-5 text-white">
      <p className="text-sm">معاينة مرئية فقط</p>
      <h1 className="text-3xl font-black">مكتب الدكتور محمد</h1>
      <p>شاهد المدخل، ثم اضغط «ادخل المكتب» لترى لوحة الطاولة والشخصية التجريبية. الحجز والمقابلة ليسا جزءًا من هذه الجولة.</p>
    </header>
    <DirectorRoomPreview/>
  </main>;
}
