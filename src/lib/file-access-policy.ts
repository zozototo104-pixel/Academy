import { db } from '@/lib/db'
import { canReviewResearch, reviewerSelect, reviewAdmissionSelect } from '@/lib/thesis-review-access'
import { normalizeStorageKeyForPolicy } from '@/lib/prod-safety'

export type FileAccessUser = { id: string; email?: string | null; role?: string | null }

type FileAccessClient = {
  admissionDocument: { findFirst(args: any): Promise<any> }
  serviceDeliverable: { findFirst(args: any): Promise<any> }
  paymentProof: { findFirst(args: any): Promise<any> }
  assignmentSubmission: { findFirst(args: any): Promise<any> }
  thesisSubmission: { findFirst(args: any): Promise<any> }
  agentDocument: { findFirst(args: any): Promise<any> }
}

export function sameFileAccessEmail(a: unknown, b: unknown) {
  const aa = String(a || '').trim().toLowerCase()
  const bb = String(b || '').trim().toLowerCase()
  return !!aa && !!bb && aa === bb
}

export function isFileOwner(user: FileAccessUser, candidate?: { userId?: string | null; email?: string | null } | null) {
  if (!candidate) return false
  if (candidate.userId === user.id) return true
  // المطابقة بالبريد وحدها إرثٌ لمقدّمي طلبات بلا حساب صاروا طلابًا —
  // تُحصر بدور الطالب: بريد حساب زائر قد يطابق صفًا قديمًا بلا حساب
  // فيكشف ملفات ومخرجات ليست له.
  return String(user.role || 'STUDENT') === 'STUDENT' && sameFileAccessEmail(candidate.email, user.email)
}

export async function canAccessStorageKeyWithClient(client: FileAccessClient, key: string, user: FileAccessUser) {
  if (normalizeStorageKeyForPolicy(key).toLowerCase().startsWith('supervision-private/')) return false
  if (normalizeStorageKeyForPolicy(key).toLowerCase().startsWith('defense-recordings/')) return false
  if (user.role === 'ADMIN') return true
  if (normalizeStorageKeyForPolicy(key).startsWith('backups/')) return false

  const admissionDocument = await client.admissionDocument.findFirst({
    where: { storageKey: key },
    select: { admission: { select: { userId: true, email: true } } },
  })
  if (isFileOwner(user, admissionDocument?.admission)) return true

  const deliverable = await client.serviceDeliverable.findFirst({
    where: { storageKey: key, status: 'PUBLISHED', visibleToStudent: true },
    select: { admission: { select: { userId: true, email: true } } },
  })
  if (isFileOwner(user, deliverable?.admission)) return true

  const proof = await client.paymentProof.findFirst({
    where: { storageKey: key },
    select: {
      uploadedById: true,
      payment: {
        select: {
          userId: true,
          payerEmail: true,
          admission: { select: { userId: true, email: true } },
        },
      },
    },
  })
  if (proof && (proof.uploadedById === user.id || proof.payment.userId === user.id || (String(user.role || 'STUDENT') === 'STUDENT' && sameFileAccessEmail(proof.payment.payerEmail, user.email)) || isFileOwner(user, proof.payment.admission))) return true

  const assignment = await client.assignmentSubmission.findFirst({
    where: { fileStorageKey: key },
    select: { userId: true },
  })
  if (assignment?.userId === user.id) return true

  const thesis = await client.thesisSubmission.findFirst({
    where: { OR: [{ fileStorageKey: key }, { versions: { some: { storageKey: key } } }, { drafts: { some: { storageKey: key } } }] },
    select: { userId: true, admissionId: true, ...reviewerSelect, admission: { select: reviewAdmissionSelect } },
  })
  if (thesis?.userId === user.id && (!thesis.admissionId || thesis.admission?.userId === user.id)) return true
  // Research files are scoped to the exact admission. Historical recordings
  // use their dedicated authorization endpoint even under an old object key.
  if (thesis && canReviewResearch(thesis, user)) return true

  // وثائق الوكالة والاعتماد: بدون هذا الفرع كان إضافة البادئة الخاصة
  // وحدها تقفل الباب على صاحب الطلب نفسه (فحص 2026-11-18) — الملكية
  // هنا بـ userId أولاً، وبالبريد للطلبات التاريخية بلا userId فقط:
  // البريد لا يُقبل إلا إذا كان userId فارغاً — طلب جديد بـ userId
  // مختلف لا يفتحه البريد وحده (شرط 2026-11-18). وهي نفس قاعدة مسار
  // العرض /api/agent-docs/[id]، لا قيد دور الطالب في isFileOwner لأن
  // مقدم الطلب قد يكون زائراً.
  const agentDoc = await client.agentDocument.findFirst({
    where: { storageKey: key },
    select: { agent: { select: { userId: true, email: true } } },
  })
  if (agentDoc?.agent && (agentDoc.agent.userId === user.id || (agentDoc.agent.userId == null && sameFileAccessEmail(agentDoc.agent.email, user.email)))) return true

  return false
}

export async function canAccessStorageKey(key: string, user: FileAccessUser) {
  return canAccessStorageKeyWithClient(db, key, user)
}
