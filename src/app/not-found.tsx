import Link from 'next/link'

export default function NotFound() {
  return (
    <main dir="rtl" className="mx-auto flex min-h-[65vh] max-w-xl flex-col items-center justify-center gap-5 px-6 text-center">
      <p className="text-sm font-semibold text-slate-500">404</p>
      <h1 className="text-3xl font-bold text-slate-900">الصفحة غير موجودة</h1>
      <p className="leading-8 text-slate-600">تعذر العثور على الصفحة المطلوبة. تحقق من الرابط أو انتقل إلى الصفحة الرئيسية.</p>
      <Link href="/" className="rounded-lg bg-[#1d2947] px-6 py-3 font-semibold text-white">العودة إلى الرئيسية</Link>
    </main>
  )
}
