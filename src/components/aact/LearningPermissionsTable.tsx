'use client'

import { LEARNING_PERMISSIONS_MATRIX } from '@/lib/learning-permissions-matrix'

export function LearningPermissionsTable() {
  return (
    <details
      dir="rtl"
      className="min-w-0 rounded-xl border border-slate-200 bg-white p-3 text-sm"
    >
      <summary className="cursor-pointer break-words font-bold text-[#0f2b46]">
        جدول الصلاحيات الثلاثي (الإدارة / المشرف الأكاديمي / المحاضر) — مرجع قراءة فقط
      </summary>
      <div className="mt-3 min-w-0 space-y-2">
        <p className="text-xs leading-6 text-slate-600">
          مرجع مشتق قراءةً فقط من قواعد التحقق الفعلية في الخادم؛ لا يغيّر الصلاحيات أو الأوزان أو المحرك الأكاديمي.
        </p>

        {/* Stacked cards on narrow screens so every cell fits within 320px–430px viewports cleanly. */}
        <ul className="space-y-2 md:hidden">
          {LEARNING_PERMISSIONS_MATRIX.map((row) => (
            <li key={row.id} className="min-w-0 space-y-1.5 break-words rounded-lg border border-slate-200 bg-slate-50/50 p-2.5 text-xs">
              <p className="text-[11px] font-bold text-slate-500">{row.domain}</p>
              <p className="font-bold text-[#0f2b46]">{row.capability}</p>
              <dl className="space-y-1 text-slate-700">
                <div><dt className="inline font-bold text-slate-900">الإدارة: </dt><dd className="inline">{row.admin}</dd></div>
                <div><dt className="inline font-bold text-slate-900">المشرف الأكاديمي: </dt><dd className="inline">{row.supervisor}</dd></div>
                <div><dt className="inline font-bold text-slate-900">المحاضر: </dt><dd className="inline">{row.lecturer}</dd></div>
              </dl>
            </li>
          ))}
        </ul>

        {/* Full three-role table on desktop widths. */}
        <div className="hidden w-full min-w-0 rounded-lg border border-slate-200 md:block">
          <table className="w-full table-fixed border-collapse text-right text-xs">
            <thead className="bg-slate-50 text-[#0f2b46]">
              <tr>
                <th scope="col" className="w-1/4 border-b border-slate-200 p-2 font-bold">المحور والإجراء</th>
                <th scope="col" className="w-1/4 border-b border-slate-200 p-2 font-bold">الإدارة</th>
                <th scope="col" className="w-1/4 border-b border-slate-200 p-2 font-bold">المشرف الأكاديمي</th>
                <th scope="col" className="w-1/4 border-b border-slate-200 p-2 font-bold">المحاضر</th>
              </tr>
            </thead>
            <tbody>
              {LEARNING_PERMISSIONS_MATRIX.map((row) => (
                <tr key={row.id} className="align-top odd:bg-white even:bg-slate-50/50">
                  <th scope="row" className="break-words border-b border-slate-200 p-2 font-bold text-slate-800">
                    <span className="block text-[11px] text-slate-500">{row.domain}</span>
                    <span>{row.capability}</span>
                  </th>
                  <td className="break-words border-b border-slate-200 p-2 leading-5 text-slate-700">{row.admin}</td>
                  <td className="break-words border-b border-slate-200 p-2 leading-5 text-slate-700">{row.supervisor}</td>
                  <td className="break-words border-b border-slate-200 p-2 leading-5 text-slate-700">{row.lecturer}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </details>
  )
}
