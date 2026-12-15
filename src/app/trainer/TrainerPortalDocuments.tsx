'use client'

import { useState } from 'react'
import { CertificateDialog, type CertificateData } from '@/components/aact/CertificateDialog'

type TrainerCertificate = CertificateData & { id: string; hasConsultantCard: boolean }

export function TrainerPortalDocuments({ certificates }: { certificates: TrainerCertificate[] }) {
  const [active, setActive] = useState<CertificateData | null>(null)
  const visible = certificates.filter((cert) => cert.valid && !cert.revokedAt)
  if (!visible.length) return null
  return <section className="space-y-3 rounded-xl bg-white p-5 shadow-sm">
    <h2 className="text-lg font-black">شهادة وكارنيه المدرّب</h2>
    {visible.map((cert) => {
      const card = `/api/agent-portal/consultant-card?trainer=1&certificateId=${encodeURIComponent(cert.id)}`
      const key = encodeURIComponent(cert.qrToken || cert.serial)
      return <div key={cert.id} className="space-y-2 rounded-lg border p-4">
        <p className="font-bold">{cert.program}</p>
        <div className="flex flex-wrap gap-4 text-sm font-semibold">
          <button type="button" className="underline" onClick={() => setActive(cert)}>عرض الشهادة</button>
          <a className="underline" href={`/api/pdf/certificates/${key}`} target="_blank" rel="noreferrer">شهادة PDF</a>
          <a className="underline" href={`/verify/certificates/${key}`}>التحقق من الشهادة</a>
          {cert.hasConsultantCard ? <>
            <a className="underline" href={card} target="_blank" rel="noreferrer">معاينة كارنيه المدرّب</a>
            <a className="underline" href={`${card}&download=1`}>تنزيل كارنيه المدرّب</a>
          </> : <span className="text-slate-500">كارنيه المدرّب بانتظار الرفع</span>}
        </div>
      </div>
    })}
    <CertificateDialog certificate={active} open={Boolean(active)} onClose={() => setActive(null)} />
  </section>
}
