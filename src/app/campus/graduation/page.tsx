import { Invitations } from '@/components/campus/Graduation'

export const metadata = { title: 'حفلات تخرّجي | الأكاديمية', robots: { index: false, follow: false } }

export default function AlumniCelebrations() {
  return <main dir="rtl" className="grid min-h-dvh place-items-center bg-[#080f22] p-5 text-center text-white">
    <section className="grid w-full max-w-xl gap-5 rounded-3xl border border-amber-300/40 bg-[#10233f] p-6">
      <h1 className="text-3xl font-bold text-amber-200">✦ حفلات تخرّجي ✦</h1>
      <p>أهلًا بخرّيجي الأكاديمية من كل الدفعات. اختر البرنامج للمشاركة في احتفالك والتقاط صورة مع اللجنة. لكل شهادة حفل واحد. إذا انقطعت قبل الاستلام يمكنك استكماله.</p>
      <Invitations standalone/>
      <a className="underline" href="/dashboard?tab=certs">العودة إلى شهاداتي</a>
    </section>
  </main>
}
