'use client'

import { LEARNING_PERMISSIONS_MATRIX } from '@/lib/learning-permissions-matrix'

export function LearningPermissionsTable() {
  return (
    <details
      dir="rtl"
      className="min-w-0 rounded-xl border border-slate-200 bg-white p-3 text-sm"
    >
      <summary className="cursor-pointer font-bold text-[#0f2b46]">
        جدول الصلاحيات الثلاثي (الإدارة / المشرف الأكاديمي / المحاضر) — مرجع قراءة فقط
      </summary>
      <div className="mt-3 space-y-2">
        <p className="text-xs leading-6 text-slate-600">
          مرجع مشتق قراءةً فقط من قواعد التحقق الفعلية في الخادم؛ لا يغيّر الصلاحيات أو الأوزان أو المحرك الأكاديمي.
        </p>
        <div className="w-full overflow-x-auto rounded-lg border border-slate-200">
          <table className="w-full min-w-[640px] border-collapse text-right text-xs">
            <thead className="bg-slate-50 text-[#0f2b46]">
              <tr>
                <th scope="col" className="border-b border-slate-200 p-2 font-bold">المحور والإجراء</th>
                <th scope="col" className="border-b border-slate-200 p-2 font-bold">الإدارة</th>
                <th scope="col" className="border-b border-slate-200 p-2 font-bold">المشرف الأكاديمي</th>
                <th scope="col" className="border-b border-slate-200 p-2 font-bold">المحاضر</th>
              </tr>
            </thead>
            <tbody>
              {LEARNING_PERMISSIONS_MATRIX.map((row) => (
                <tr key={row.id} className="align-top odd:bg-white even:bg-slate-50/50">
                  <th scope="row" className="border-b border-slate-200 p-2 font-bold text-slate-800">
                    <span className="block text-[11px] text-slate-500">{row.domain}</span>
                    <span>{row.capability}</span>
                  </th>
                  <td className="border-b border-slate-200 p-2 leading-5 text-slate-700">{row.admin}</td>
                  <td className="border-b border-slate-200 p-2 leading-5 text-slate-700">{row.supervisor}</td>
                  <td className="border-b border-slate-200 p-2 leading-5 text-slate-700">{row.lecturer}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </details>
  )
}
