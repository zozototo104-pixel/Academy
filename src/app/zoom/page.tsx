import type { Metadata } from 'next'
import type { ReactNode } from 'react'
import Link from 'next/link'
import { ACADEMY_INFO } from '@/lib/academyData'

export const metadata: Metadata = {
  title: 'دليل استخدام Zoom | الأكاديمية الأمريكية للاستشارات والتدريب',
  description:
    'دليل طلاب ومحاضري الأكاديمية الأمريكية للاستشارات والتدريب AACT لاستخدام اجتماعات Zoom المرتبطة بالمحاضرات والجلسات الأكاديمية المجدولة.',
  alternates: { canonical: '/zoom' },
  robots: { index: true, follow: true },
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="rounded-[1.75rem] border border-white/10 bg-white/[0.055] p-6 shadow-2xl shadow-black/10 backdrop-blur">
      <h2 className="text-xl font-black text-white">{title}</h2>
      <div className="mt-4 space-y-3 text-sm font-semibold leading-8 text-white/68">{children}</div>
    </section>
  )
}

const linkClass = 'font-black text-[#d8b45c] underline'

export default function ZoomGuidePage() {
  return (
    <main className="min-h-screen bg-[#0f1c35] text-white" dir="rtl" lang="ar">
      <div className="mx-auto max-w-5xl px-5 py-12 sm:px-8">
        <Link
          href="/"
          className="inline-flex rounded-full border border-[#c9a227]/40 px-4 py-2 text-sm font-black text-[#d8b45c] hover:bg-[#c9a227]/10"
        >
          العودة إلى الرئيسية
        </Link>

        <header className="mt-8 rounded-[2rem] border border-[#c9a227]/25 bg-[#172743] p-7 shadow-2xl shadow-black/20">
          <p className="text-sm font-bold text-[#d8b45c]">{ACADEMY_INFO.nameAr}</p>
          <h1 className="mt-3 text-3xl font-black sm:text-5xl">دليل استخدام Zoom</h1>
          <p className="mt-4 max-w-3xl text-sm font-semibold leading-8 text-white/68">
            يشرح هذا الدليل كيف يستخدم طلاب ومحاضرو الأكاديمية اجتماعات Zoom المرتبطة بالمحاضرات
            والمناقشات والجلسات الأكاديمية المجدولة داخل منصة الأكاديمية.
          </p>
        </header>

        <div className="mt-8 grid gap-5">
          <Section title="الوضع الحالي مقابل الاستثناء المطلوب">
            <p>
              الانضمام المدمج متاح حاليًا فقط للاجتماعات والإعدادات المدعومة. الانضمام المدمج
              المجهول لاجتماعات يستضيفها محاضرون خارجيون هو الاستثناء المطلوب، وهو بانتظار موافقة
              Zoom والتحقق منه، فلا يُعدّ قدرة معتمدة أو مختبرة حاليًا.
            </p>
            <p>
              الدخول إلى الجلسة يكون من داخل حساب الطالب الموثّق في الأكاديمية، للطالب المسجّل
              فعليًا في البرنامج/الدفعة والمخوّل لحضور تلك الجلسة تحديدًا. بيانات الانضمام التي
              ترسلها الأكاديمية إلى Zoom Meeting SDK هي الاسم المعروض ورقم الاجتماع ورمز الاجتماع؛
              ولا ترسل الأكاديمية بريد الطالب أو كلمة سر حسابه في الأكاديمية إلى Zoom لهذا الغرض.
              إلى أن يُعتمد الاستثناء المطلوب ويُختبر، قد يطلب Zoom تسجيل الدخول أو تطبّق إعدادات
              الاجتماع قيودًا إضافية.
            </p>
          </Section>

          <Section title="إضافة التطبيق">
            <p>
              الطالب لا يثبّت تطبيقًا منفصلًا لاستخدام جلسات الأكاديمية؛ تُهيَّأ الجلسة من
              إدارة/محاضر الأكاديمية داخل المنصة، ويدخل الطالب من صفحة المحاضرة في حسابه.
            </p>
            <p>
              قد يكون التطبيق في Zoom App Marketplace بصفة Unlisted (غير مدرج للبحث العام)، فلا
              نعد بالعثور عليه بالبحث العام. الإضافة مشروطة بإتاحة التطبيق فعليًا وبوجود رابط رسمي
              من الأكاديمية وبأي تفويض فعلي يطلبه Zoom. إذا أضاف مسؤول حساب Zoom التطبيق عبر
              الرابط الرسمي المتاح له، فالخطوات العامة: فتح الرابط الرسمي، مراجعة الصلاحيات
              المطلوبة، ثم Add/Allow فقط عند فهمها والموافقة عليها. لا تمنح صلاحيات لا تفهمها،
              وتواصل مع دعم الأكاديمية عند الشك.
            </p>
            <p>
              المتطلبات: حساب أكاديمية فعّال والتحاق بالبرنامج/الدفعة، جلسة مجدولة مخوّل لحضورها،
              اتصال إنترنت مستقر، ومتصفح/جهاز يسمح بالميكروفون والكاميرا عند الحاجة.
            </p>
          </Section>

          <Section title="الدخول والاستخدام للمحاضرات المجدولة">
            <ol className="list-inside list-decimal space-y-2">
              <li>سجّل الدخول إلى حسابك في الأكاديمية.</li>
              <li>افتح صفحة المحاضرة/الجلسة المجدولة من لوحة الطالب.</li>
              <li>
                اضغط زر الانضمام عند إتاحته. للمحاضرات المجدولة للطلاب، يفتح الانضمام قبل الجلسة بـ15 دقيقة ويغلق
                بانتهائها. أما الاجتماعات والمناقشات الأخرى فتخضع لشروط دعوتها.
              </li>
              <li>اسمح للمتصفح باستخدام الميكروفون/الكاميرا إذا طلب ذلك وكنت ستشارك صوتًا/صورة.</li>
              <li>
                ادخل باسمك الرسمي المسجل في الأكاديمية، وابقَ كمشارك؛ إدارة الاجتماع (بدء/إنهاء/قبول
                المشاركين) للمحاضر/المشرف.
              </li>
              <li>
                الحضور: ضغطة الانضمام تسجّل محاولة دخول؛ تأكيد الحضور النهائي إجراء منفصل بيد مشرف
                الجلسة وفق قواعد الأكاديمية.
              </li>
              <li>لا تشارك روابط الاجتماع أو رموزه خارج المنصة، ولا تنتحل اسم طالب آخر.</li>
              <li>
                طريقتا دخول مختلفتان: (أ) SDK داخل الأكاديمية — تبقى داخل صفحة المحاضرة في المنصة؛
                (ب) رابط خارجي — يفتح Zoom خارج صفحة الأكاديمية ويخضع لإعدادات ذلك الاجتماع وحساب
                Zoom عند طلبه. لا تستخدم إلا الرابط/الزر الظاهر رسميًا في جلستك.
              </li>
            </ol>
          </Section>

          <Section title="إزالة التطبيق">
            <p>
              الطالب: لا يوجد تطبيق طالب منفصل لإزالته من جهازك لهذا الاستخدام؛ إلغاء التحاقك أو
              إغلاق حساب الأكاديمية يكون عبر إدارة الأكاديمية/الدعم، وبعده لا تعود مخوّلًا لدخول
              جلسات البرنامج.
            </p>
            <p>
              مسؤول Zoom الذي أضاف التطبيق: سجّل الدخول إلى Zoom App Marketplace، ثم Manage ثم
              Added Apps، اختر AACT Academy، ثم Remove وأكّد.
            </p>
            <p>
              أثر الإزالة: إزالة التطبيق من حساب Zoom — إن كان مضافًا أصلًا — تلغي ذلك
              التفويض/الإضافة لذلك الحساب، لكنها لا تمنع بالضرورة وبشكل حتمي الانضمام المدمج عبر
              SDK داخل الأكاديمية، لأن ذلك مسار مختلف يعتمد على إعدادات الأكاديمية والاجتماع
              وموافقات Zoom. الإزالة لا تلغي حساب الأكاديمية نفسه ولا سجلاتها الأكاديمية. معالجة
              البيانات بعد الإزالة تكون وفق سياسة الخصوصية، ويمكن طلب الاستفسار/الحذف حيث ينطبق
              عبر الدعم.
            </p>
          </Section>

          <Section title="معالجة المشاكل">
            <ul className="list-inside list-disc space-y-2">
              <li>
                زر الانضمام غير ظاهر: تأكد أنك داخل الحساب الصحيح، مسجّل في البرنامج/الدفعة، وأن
                وقت الجلسة ضمن نافذة الانضمام.
              </li>
              <li>
                طلب Zoom تسجيل دخول: هذا قد يحدث قبل اعتماد الاستثناء المطلوب أو بسبب إعدادات
                الاجتماع؛ لا تنشئ حسابًا باسم غيرك، وبلّغ المشرف/الدعم بلقطة للرسالة دون أي رموز أو
                كلمات سر.
              </li>
              <li>لا صوت/كاميرا: راجع أذونات المتصفح والجهاز، جرّب سماعة، وأعد تحميل الصفحة مرة واحدة.</li>
              <li>انقطع الاتصال: أعد الدخول من صفحة المحاضرة نفسها؛ لا تستخدم رابطًا مرسلًا من مصدر غير رسمي.</li>
            </ul>
          </Section>

          <Section title="الخصوصية والدعم">
            <ul className="list-inside list-disc space-y-2">
              <li>
                سياسة الخصوصية: <Link className={linkClass} href="/privacy">/privacy</Link>
              </li>
              <li>
                الشروط: <Link className={linkClass} href="/terms">/terms</Link>
              </li>
              <li>
                طلب حذف البيانات: <Link className={linkClass} href="/data-deletion">/data-deletion</Link>
              </li>
              <li>
                الدعم/التواصل: <Link className={linkClass} href="/contact">/contact</Link>
              </li>
            </ul>
            <p>
              يعالج Zoom بيانات الجهاز والشبكة والوسائط (الصوت/الصورة/المشاركة) بحسب الاستخدام
              وسياسة خصوصية Zoom الرسمية:{' '}
              <a
                className={linkClass}
                href="https://www.zoom.com/en/trust/privacy/privacy-statement/"
                target="_blank"
                rel="noreferrer"
              >
                Zoom Privacy Statement
              </a>
              . لا ترسل كلمة سرك لأي شخص يدّعي الدعم.
            </p>
            <p>
              المساعدة بالذكاء الاصطناعي متاحة على مدار الساعة (24/7) لتقديم رد أولي. عند الحاجة إلى متابعة بشرية،
              استخدم قناة التواصل الرسمية أعلاه.
            </p>
          </Section>
        </div>

        <div className="mt-12 grid gap-5" dir="ltr" lang="en">
          <header className="rounded-[2rem] border border-[#c9a227]/25 bg-[#172743] p-7 shadow-2xl shadow-black/20">
            <p className="text-sm font-bold text-[#d8b45c]">AACT Academy</p>
            <h2 className="mt-3 text-3xl font-black sm:text-4xl">Zoom Guide</h2>
            <p className="mt-4 max-w-3xl text-sm font-semibold leading-8 text-white/68">
              This guide explains how AACT Academy students and lecturers use Zoom meetings
              connected to scheduled lectures, thesis defenses, and academic sessions inside the
              academy platform.
            </p>
          </header>

          <Section title="Current state vs. requested exception">
            <p>
              Embedded joining is currently available only for supported meetings and
              configurations. Embedded anonymous joining of meetings hosted by external lecturers
              is the requested exception, pending Zoom approval and validation.
            </p>
            <p>
              A student joins from inside their authenticated academy account, only if actively
              enrolled in the relevant program/cohort and authorized for that specific session.
              The join data the academy sends to the Zoom Meeting SDK is the display name, meeting
              number, and meeting passcode; the academy does not send the student&apos;s email or
              academy password to Zoom for this purpose. Until the requested exception is approved
              and tested, Zoom may require sign-in or meeting settings may impose additional
              restrictions.
            </p>
          </Section>

          <Section title="Adding the App">
            <p>
              Students do not install a separate app for academy sessions. Academy staff/lecturers
              configure the session in the platform, and the student joins from the lecture page in
              their academy account.
            </p>
            <p>
              The app may be Unlisted in the Zoom App Marketplace, so we do not promise it can be
              found by public search. Adding is conditional on the app actually being available, on
              an official link from the academy, and on any actual authorization Zoom requires. If a
              Zoom account admin adds the app through the official link available to them, the
              general steps are: open the official link, review the requested permissions, and
              choose Add/Allow only if you understand and accept them. Do not grant permissions you
              do not understand; contact academy support if unsure.
            </p>
            <p>
              Prerequisites: an active academy account and enrollment in the program/cohort, a
              scheduled session you are authorized to attend, a stable internet connection, and a
              browser/device that can use microphone/camera when needed.
            </p>
          </Section>

          <Section title="Joining and using scheduled lectures">
            <ol className="list-inside list-decimal space-y-2">
              <li>Sign in to your academy account.</li>
              <li>Open the scheduled lecture/session page from your student dashboard.</li>
              <li>
                Select Join when it becomes available. For scheduled student lectures, joining opens 15 minutes before the
                session and closes at its end. Other meetings and defenses follow their own invitation conditions.
              </li>
              <li>Allow browser microphone/camera access if prompted and you will speak or appear on video.</li>
              <li>
                Join under your official academy display name as a participant; meeting control
                (start/end/admitting participants) belongs to the lecturer/supervisor.
              </li>
              <li>
                Attendance: clicking Join records a join attempt; final attendance confirmation is a
                separate action by the session supervisor under academy rules.
              </li>
              <li>Do not share meeting links or passcodes outside the platform, and do not impersonate another student.</li>
              <li>
                Two different join paths: (a) SDK inside the academy — you stay on the lecture page
                in the platform; (b) external link — opens Zoom outside the academy page and is
                subject to that meeting&apos;s settings and any Zoom sign-in it requires. Use only
                the link/button officially shown for your session.
              </li>
            </ol>
          </Section>

          <Section title="Removing the App">
            <p>
              Students: there is no separate student app to remove from your device for this use.
              Ending enrollment or closing an academy account is handled by academy
              administration/support; afterwards you are no longer authorized to join program
              sessions.
            </p>
            <p>
              Zoom admins who added the app: sign in to the Zoom App Marketplace, go to Manage, then
              Added Apps, select AACT Academy, then Remove and confirm.
            </p>
            <p>
              Effect of removal: removing the app from a Zoom account — if it was added at all —
              revokes that addition/authorization for that account, but it does not necessarily or
              automatically prevent embedded SDK joining inside the academy, because that is a
              different path that depends on academy and meeting settings and Zoom approvals.
              Removal does not itself cancel the academy account or its academic records. Data
              handling after removal follows the Privacy Policy; contact support for questions or
              deletion requests where applicable.
            </p>
          </Section>

          <Section title="Troubleshooting">
            <ul className="list-inside list-disc space-y-2">
              <li>
                No Join button: confirm you are in the correct account, enrolled in the
                program/cohort, and within the session join window.
              </li>
              <li>
                Zoom asks you to sign in: this can happen before the requested exception is approved
                or because of meeting settings. Do not create an account under someone else&apos;s
                name; report the message to the supervisor/support with a screenshot that contains
                no passcodes or passwords.
              </li>
              <li>No audio/camera: check browser and device permissions, try a headset, and reload the page once.</li>
              <li>Connection dropped: rejoin from the same lecture page; do not use a link from an unofficial source.</li>
            </ul>
          </Section>

          <Section title="Privacy and Support">
            <ul className="list-inside list-disc space-y-2">
              <li>
                Privacy Policy: <Link className={linkClass} href="/privacy">/privacy</Link>
              </li>
              <li>
                Terms: <Link className={linkClass} href="/terms">/terms</Link>
              </li>
              <li>
                Data deletion: <Link className={linkClass} href="/data-deletion">/data-deletion</Link>
              </li>
              <li>
                Support/contact: <Link className={linkClass} href="/contact">/contact</Link>
              </li>
            </ul>
            <p>
              Zoom processes device, network, and media data (audio/video/sharing) according to use
              and Zoom&apos;s official Privacy Statement:{' '}
              <a
                className={linkClass}
                href="https://www.zoom.com/en/trust/privacy/privacy-statement/"
                target="_blank"
                rel="noreferrer"
              >
                Zoom Privacy Statement
              </a>
              . Never send your password to anyone claiming to be support.
            </p>
            <p>
              AI-assisted support is available around the clock (24/7) for initial responses. If human follow-up is needed,
              use the official contact channel above.
            </p>
          </Section>
        </div>
      </div>
    </main>
  )
}
