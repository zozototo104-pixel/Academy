import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { getCurrentUser } from '@/lib/auth'
import { audit, notify } from '@/lib/notify'
import { createPaymentWithInvoiceNo } from '@/lib/settings'
import { storeFileBuffer } from '@/lib/storage'
import {
  ACADEMIC_RESEARCHER_SLUG,
  applyResearcherRenewalTx,
  finishResearcherRenewal,
  effectiveResearcherStatus,
  getAcademicResearchRules,
  isResearcherAccreditationActive,
  sanitizeGoogleScholarUrl,
  sanitizeOrcidId,
  validateAcademicResearchFile,
} from '@/lib/academic-research'
import { dollarsToCents } from '@/lib/money'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

function cleanText(value: unknown, max = 300): string {
  return String(value || '').replace(/\s+/g, ' ').trim().slice(0, max)
}

function cleanLongText(value: unknown, max = 5000): string {
  return String(value || '').trim().slice(0, max)
}

function extractRejectionReason(notes: string | null | undefined): string | null {
  const raw = String(notes || '').trim()
  if (!raw) return null
  const lines = raw.split('\n').map((l) => l.trim()).filter(Boolean)
  for (let i = lines.length - 1; i >= 0; i--) {
    const m = lines[i].match(/^سبب الرفض الإداري:\s*(.+)$/)
    if (m?.[1]?.trim()) return m[1].trim()
  }
  return raw.slice(0, 600)
}

function sanitizeSubmissionForResearcher(sub: {
  id: string
  track: string
  reviewSpeed?: string | null
  title: string
  titleEn?: string | null
  abstract: string
  keywords?: string | null
  specialization?: string | null
  fileName: string
  mimeType: string
  size: number
  declaredPeerReviewed: boolean
  committeeNames?: string | null
  committeeProofFileKey?: string | null
  committeeProofFileName?: string | null
  reviewFeeCents: number
  status: string
  revisionNumber: number
  decisionReason?: string | null
  paperSerial?: string | null
  pubCertFileKey?: string | null
  pubCertFileName?: string | null
  publishedAt?: Date | string | null
  createdAt: Date | string
  updatedAt?: Date | string | null
  reviewPayment?: {
    id: string
    invoiceNo: string
    status: string
    amount: number
    amountCents: number | null
    originalAmount: number | null
    waivedAmount: number
    waiverStatus: string | null
    receiptNo: string | null
    paidAt: Date | string | null
  } | null
  journalIssue?: {
    id: string
    volumeNumber: number
    issueNumber: number
    year: number
    titleAr: string
  } | null
}) {
  return {
    id: sub.id,
    track: sub.track,
    reviewSpeed: sub.reviewSpeed || 'STANDARD',
    title: sub.title,
    titleEn: sub.titleEn ?? null,
    abstract: sub.abstract,
    keywords: sub.keywords ?? null,
    specialization: sub.specialization ?? null,
    fileName: sub.fileName,
    mimeType: sub.mimeType,
    size: sub.size,
    declaredPeerReviewed: sub.declaredPeerReviewed,
    committeeNames: sub.committeeNames ?? null,
    hasCommitteeProof: Boolean(sub.committeeProofFileKey),
    committeeProofFileName: sub.committeeProofFileName ?? null,
    reviewFeeCents: sub.reviewFeeCents,
    status: sub.status,
    revisionNumber: sub.revisionNumber,
    decisionReason: ['REVISIONS_REQUIRED', 'REJECTED'].includes(sub.status) ? (sub.decisionReason ?? null) : null,
    paperSerial: sub.paperSerial ?? null,
    hasPubCert: Boolean(sub.pubCertFileKey),
    pubCertFileName: sub.pubCertFileName ?? null,
    publishedAt: sub.publishedAt ?? null,
    createdAt: sub.createdAt,
    updatedAt: sub.updatedAt ?? null,
    reviewPayment: sub.reviewPayment ?? null,
    journalIssue: sub.journalIssue ?? null,
  }
}

export async function GET() {
  try {
    const user = await getCurrentUser()
    if (!user) return NextResponse.json({ error: 'يجب تسجيل الدخول' }, { status: 401 })

    const rules = await getAcademicResearchRules(db)
    const [profile, applications, openRenewalInvoice] = await Promise.all([
      db.academicResearcherProfile.findUnique({
        where: { userId: user.id },
        select: {
          id: true,
          slug: true,
          fullName: true,
          fullNameEn: true,
          titleAr: true,
          specialization: true,
          institution: true,
          bio: true,
          orcidId: true,
          googleScholarUrl: true,
          country: true,
          status: true,
          accreditedAt: true,
          expiresAt: true,
          revokedAt: true,
          revokedReason: true,
          deletedAt: true,
          deletedReason: true,
          idCardFileKey: true,
          idCardFileName: true,
          certificate: {
            select: {
              id: true,
              serial: true,
              qrToken: true,
              valid: true,
              issuedAt: true,
              revokedAt: true,
              revokedReason: true,
              stampedFileKey: true,
            },
          },
          submissions: {
            where: { status: { not: 'DELETED' } },
            select: {
              id: true,
              track: true,
              reviewSpeed: true,
              title: true,
              titleEn: true,
              abstract: true,
              keywords: true,
              specialization: true,
              fileName: true,
              mimeType: true,
              size: true,
              declaredPeerReviewed: true,
              committeeNames: true,
              committeeProofFileKey: true,
              committeeProofFileName: true,
              reviewFeeCents: true,
              status: true,
              revisionNumber: true,
              decisionReason: true,
              paperSerial: true,
              pubCertFileKey: true,
              pubCertFileName: true,
              publishedAt: true,
              createdAt: true,
              updatedAt: true,
              reviewPayment: {
                select: {
                  id: true,
                  invoiceNo: true,
                  status: true,
                  amount: true,
                  amountCents: true,
                  originalAmount: true,
                  waivedAmount: true,
                  waiverStatus: true,
                  receiptNo: true,
                  paidAt: true,
                },
              },
              journalIssue: {
                select: { id: true, volumeNumber: true, issueNumber: true, year: true, titleAr: true },
              },
            },
            orderBy: { createdAt: 'desc' },
          },
        },
      }),
      db.admissionApplication.findMany({
        where: {
          userId: user.id,
          OR: [
            { programId: rules.program.id },
            { programRef: { slug: ACADEMIC_RESEARCHER_SLUG } },
          ],
        },
        select: {
          id: true,
          reference: true,
          status: true,
          notes: true,
          createdAt: true,
          payments: {
            select: { id: true, invoiceNo: true, purpose: true, status: true, amount: true, waivedAmount: true, waiverStatus: true, receiptNo: true, paidAt: true },
            orderBy: { createdAt: 'desc' },
          },
        },
        orderBy: { createdAt: 'desc' },
        take: 10,
      }),
      db.payment.findFirst({
        where: { userId: user.id, purpose: 'RESEARCHER_RENEWAL', status: 'UNPAID' },
        select: { id: true, invoiceNo: true, status: true, amount: true, waivedAmount: true, createdAt: true },
        orderBy: { createdAt: 'desc' },
      }),
    ])

    const now = Date.now()
    const visibleProfile = profile && profile.status !== 'DELETED'
      ? (() => {
          const eff = effectiveResearcherStatus(profile)
          const daysRemaining = Math.ceil((new Date(profile.expiresAt).getTime() - now) / (24 * 60 * 60 * 1000))
          const canRequestRenewal = eff === 'EXPIRED' || (eff === 'ACTIVE' && daysRemaining <= 60)
          return {
            id: profile.id,
            slug: profile.slug,
            fullName: profile.fullName,
            fullNameEn: profile.fullNameEn,
            titleAr: profile.titleAr,
            specialization: profile.specialization,
            institution: profile.institution,
            bio: profile.bio,
            orcidId: profile.orcidId,
            googleScholarUrl: profile.googleScholarUrl,
            country: profile.country,
            status: profile.status,
            accreditedAt: profile.accreditedAt,
            expiresAt: profile.expiresAt,
            revokedAt: profile.revokedAt,
            revokedReason: profile.revokedReason,
            idCardFileName: profile.idCardFileName,
            certificate: profile.certificate
              ? {
                  id: profile.certificate.id,
                  serial: profile.certificate.serial,
                  qrToken: profile.certificate.qrToken,
                  valid: profile.certificate.valid,
                  issuedAt: profile.certificate.issuedAt,
                  revokedAt: profile.certificate.revokedAt,
                  revokedReason: profile.certificate.revokedReason,
                }
              : null,
            submissions: profile.submissions.map(sanitizeSubmissionForResearcher),
            effectiveStatus: eff,
            isAccreditationActive: isResearcherAccreditationActive(profile),
            daysRemaining,
            canRequestRenewal,
            openRenewalInvoice: openRenewalInvoice || null,
            hasCertificatePdf: Boolean(profile.certificate?.stampedFileKey),
            hasIdCard: Boolean(profile.idCardFileKey),
          }
        })()
      : null

    const safeApplications = applications.map((app) => ({
      id: app.id,
      reference: app.reference,
      status: app.status,
      rejectionReason: app.status === 'REJECTED' ? extractRejectionReason(app.notes) : null,
      createdAt: app.createdAt,
      payments: app.payments,
    }))

    return NextResponse.json({
      program: {
        id: rules.program.id,
        slug: rules.program.slug,
        titleAr: rules.program.titleAr,
        accreditationFeeUsd: rules.accreditationFeeUsd,
        peerReviewFeeUsd: rules.peerReviewFeeUsd,
        fastTrackReviewFeeUsd: rules.fastTrackReviewFeeUsd,
        standardReviewDays: rules.standardReviewDays,
        fastTrackReviewDays: rules.fastTrackReviewDays,
        annualValidityMonths: rules.annualValidityMonths,
        minReviewersForPublish: rules.minReviewersForPublish,
      },
      profile: visibleProfile,
      deletedNotice: profile?.status === 'DELETED' ? { deletedAt: profile.deletedAt, reason: profile.deletedReason } : null,
      applications: safeApplications,
    }, { headers: { 'Cache-Control': 'no-store' } })
  } catch (error) {
    console.error('my academic-research GET error:', error)
    return NextResponse.json({ error: 'تعذر تحميل بيانات الباحث الأكاديمي' }, { status: 500 })
  }
}

export async function POST(req: NextRequest) {
  try {
    const user = await getCurrentUser()
    if (!user) return NextResponse.json({ error: 'يجب تسجيل الدخول' }, { status: 401 })

    const contentType = String(req.headers.get('content-type') || '').toLowerCase()

    // JSON actions (UPDATE_PROFILE / REQUEST_RENEWAL)
    if (contentType.includes('application/json')) {
      const body = await req.json().catch(() => ({}))
      const action = cleanText(body.action, 40).toUpperCase()
      if (action === 'UPDATE_PROFILE') {
        const profile = await db.academicResearcherProfile.findUnique({ where: { userId: user.id } })
        if (!profile || profile.status === 'DELETED') {
          return NextResponse.json({ error: 'ملف الباحث الأكاديمي غير متاح' }, { status: 404 })
        }
        const rawOrcid = String(body.orcidId ?? '').trim()
        const cleanOrcid = rawOrcid ? sanitizeOrcidId(rawOrcid) : null
        if (rawOrcid && !cleanOrcid) {
          return NextResponse.json({ error: 'صيغة معرّف ORCID غير صحيحة (مثال: 0000-0002-1825-0097)' }, { status: 400 })
        }
        const rawScholar = String(body.googleScholarUrl ?? '').trim()
        const cleanScholar = rawScholar ? sanitizeGoogleScholarUrl(rawScholar) : null
        if (rawScholar && !cleanScholar) {
          return NextResponse.json({ error: 'رابط Google Scholar غير صالح (يجب أن يبدأ بـ https://scholar.google.com/...)' }, { status: 400 })
        }
        const updated = await db.academicResearcherProfile.update({
          where: { id: profile.id },
          data: {
            titleAr: cleanText(body.titleAr, 80) || null,
            specialization: cleanText(body.specialization, 180) || null,
            institution: cleanText(body.institution, 180) || null,
            bio: cleanLongText(body.bio, 2000) || null,
            fullNameEn: cleanText(body.fullNameEn, 140) || profile.fullNameEn,
            orcidId: body.orcidId !== undefined ? cleanOrcid : profile.orcidId,
            googleScholarUrl: body.googleScholarUrl !== undefined ? cleanScholar : profile.googleScholarUrl,
          },
        })
        await audit({ id: user.id, name: user.name }, 'RESEARCHER_PROFILE_UPDATED', 'AcademicResearcherProfile', profile.id, 'تحديث الملف التعريفي للباحث')
        return NextResponse.json({ ok: true, profile: updated })
      }

      // طلب تجديد الاعتماد السنوي ذاتياً وإصدار فاتورة RESEARCHER_RENEWAL
      if (action === 'REQUEST_RENEWAL') {
        const rules = await getAcademicResearchRules(db)
        const feeUsd = rules.accreditationFeeUsd
        const feeCents = dollarsToCents(feeUsd)

        const renewalResult = await db.$transaction(async (tx) => {
          const profile = await tx.academicResearcherProfile.findUnique({ where: { userId: user.id } })
          if (!profile || profile.status === 'DELETED') {
            return { error: 'لا يوجد ملف باحث أكاديمي قابل للتجديد', status: 404 as const }
          }
          await tx.$queryRaw`SELECT id FROM "AcademicResearcherProfile" WHERE id = ${profile.id} FOR UPDATE`
          const fresh = await tx.academicResearcherProfile.findUnique({ where: { id: profile.id } })
          if (!fresh || fresh.status === 'DELETED') {
            return { error: 'ملف الباحث غير متاح', status: 404 as const }
          }
          if (fresh.expiresAt.getTime() !== profile.expiresAt.getTime()) {
            return { error: 'تغيّرت صلاحية الاعتماد أثناء الطلب. حدّث الصفحة.', status: 409 as const }
          }
          const eff = effectiveResearcherStatus(fresh)
          if (eff === 'REVOKED') {
            return { error: 'تم إلغاء اعتمادك من الإدارة ولا يمكن تجديده ذاتياً', status: 403 as const }
          }
          const daysRemaining = Math.ceil((new Date(fresh.expiresAt).getTime() - Date.now()) / (24 * 60 * 60 * 1000))
          if (eff === 'ACTIVE' && daysRemaining > 60) {
            return { error: `اعتمادك السنوي سارٍ لفترة طويلة (يتبقى ${daysRemaining} يوماً)؛ يتاح التجديد الذاتي خلال آخر 60 يوماً أو بعد انتهاء الصلاحية`, status: 409 as const }
          }

          // إعادة استخدام فاتورة التجديد المفتوحة لمنع التكرار
          const existingInv = await tx.payment.findFirst({
            where: { userId: user.id, purpose: 'RESEARCHER_RENEWAL', status: 'UNPAID' },
            orderBy: { createdAt: 'desc' },
          })
          if (existingInv) {
            return { ok: true as const, invoice: existingInv, reused: true, freeRenewed: false, profileId: fresh.id }
          }

          if (feeCents === 0) {
            const createdFree = await createPaymentWithInvoiceNo({
              userId: user.id,
              admissionId: fresh.admissionId || null,
              purpose: 'RESEARCHER_RENEWAL',
              description: `تجديد اعتماد الباحث الأكاديمي السنوي (${rules.annualValidityMonths} شهراً)`,
              amount: 0,
              amountCents: 0,
              originalAmount: 0,
              originalAmountCents: 0,
              status: 'WAIVED',
              payerName: fresh.fullName,
              payerEmail: user.email,
              payerCountry: fresh.country || null,
            }, tx, 1)
            await tx.academicResearcherProfile.update({
              where: { id: fresh.id },
              data: { renewalPaymentId: createdFree.id },
            })
            const renewal = await applyResearcherRenewalTx(tx, createdFree.id, rules.annualValidityMonths, { id: user.id, name: user.name || 'Researcher' })
            if (!renewal?.newlyRenewed) throw new Error('RENEWAL_NOT_APPLIED')
            return { ok: true as const, invoice: createdFree, reused: false, freeRenewed: true as const, profileId: fresh.id, renewal }
          }

          const createdInv = await createPaymentWithInvoiceNo({
            userId: user.id,
            admissionId: fresh.admissionId || null,
            purpose: 'RESEARCHER_RENEWAL',
            description: `تجديد اعتماد الباحث الأكاديمي السنوي (${rules.annualValidityMonths} شهراً)`,
            amount: feeUsd,
            amountCents: feeCents,
            originalAmount: feeUsd,
            originalAmountCents: feeCents,
            status: 'UNPAID',
            payerName: fresh.fullName,
            payerEmail: user.email,
            payerCountry: fresh.country || null,
          }, tx, 1)
          await tx.academicResearcherProfile.update({
            where: { id: fresh.id },
            data: { renewalPaymentId: createdInv.id },
          })
          return { ok: true as const, invoice: createdInv, reused: false, freeRenewed: false, profileId: fresh.id }
        })

        if ('error' in renewalResult) {
          return NextResponse.json({ error: renewalResult.error }, { status: renewalResult.status })
        }

        if ('renewal' in renewalResult && renewalResult.renewal) {
          await finishResearcherRenewal(renewalResult.renewal)
        }
        if (!renewalResult.reused) {
          await audit({ id: user.id, name: user.name }, 'RESEARCHER_RENEWAL_REQUESTED', 'AcademicResearcherProfile', renewalResult.profileId, `فاتورة ${renewalResult.invoice.invoiceNo} (${renewalResult.invoice.amount}$)`)
        }
        return NextResponse.json({
          ok: true,
          invoice: renewalResult.invoice,
          reused: renewalResult.reused,
          freeRenewed: renewalResult.freeRenewed,
        }, { status: renewalResult.reused ? 200 : 201 })
      }

      return NextResponse.json({ error: 'إجراء غير معروف' }, { status: 400 })
    }

    // Multipart actions (SUBMIT_RESEARCH / REVISE_SUBMISSION)
    const form = await req.formData()
    const action = cleanText(form.get('action') || 'SUBMIT_RESEARCH', 40).toUpperCase()

    const profile = await db.academicResearcherProfile.findUnique({ where: { userId: user.id } })
    if (!profile || profile.status === 'DELETED') {
      return NextResponse.json({ error: 'لا تملك اعتماد باحث أكاديمي مفعّل حالياً' }, { status: 403 })
    }
    if (!isResearcherAccreditationActive(profile)) {
      const eff = effectiveResearcherStatus(profile)
      return NextResponse.json({
        error: eff === 'REVOKED'
          ? 'تم إلغاء اعتمادك كباحث أكاديمي — لا يمكن رفع بحوث جديدة'
          : 'انتهت صلاحية اعتمادك السنوي كباحث أكاديمي — يرجى تجديد الاعتماد السنوي قبل رفع بحوث جديدة',
      }, { status: 403 })
    }

    if (action === 'REVISE_SUBMISSION') {
      const submissionId = cleanText(form.get('submissionId'), 80)
      const file = form.get('file')
      if (!submissionId) return NextResponse.json({ error: 'معرّف البحث مطلوب' }, { status: 400 })
      if (!(file instanceof File)) return NextResponse.json({ error: 'يرجى إرفاق النسخة المعدّلة من البحث' }, { status: 400 })

      const existing = await db.academicResearchSubmission.findUnique({ where: { id: submissionId } })
      if (!existing || existing.userId !== user.id || existing.status === 'DELETED') {
        return NextResponse.json({ error: 'البحث غير موجود' }, { status: 404 })
      }
      if (existing.status !== 'REVISIONS_REQUIRED') {
        return NextResponse.json({ error: 'رفع نسخة معدّلة متاح فقط للبحوث التي طلبت الإدارة تعديلها' }, { status: 409 })
      }

      const rawTitle = form.get('title')
      const nextTitle = rawTitle !== null ? cleanText(rawTitle, 260) : existing.title
      if (nextTitle.length < 5) return NextResponse.json({ error: 'عنوان البحث مطلوب (5 أحرف على الأقل)' }, { status: 400 })
      const rawTitleEn = form.get('titleEn')
      const nextTitleEn = rawTitleEn !== null ? (cleanText(rawTitleEn, 260) || null) : existing.titleEn
      const rawAbstract = form.get('abstract')
      const nextAbstract = rawAbstract !== null ? cleanLongText(rawAbstract, 4000) : existing.abstract
      if (nextAbstract.length < 20) return NextResponse.json({ error: 'ملخص البحث مطلوب (20 حرفاً على الأقل)' }, { status: 400 })
      const rawKeywords = form.get('keywords')
      const nextKeywords = rawKeywords !== null ? (cleanText(rawKeywords, 300) || null) : existing.keywords
      const rawSpec = form.get('specialization')
      const nextSpec = rawSpec !== null ? (cleanText(rawSpec, 180) || null) : existing.specialization
      const rawCommittee = form.get('committeeNames')
      const nextCommitteeNames = existing.track === 'PUBLICATION' && rawCommittee !== null
        ? cleanLongText(rawCommittee, 1500)
        : existing.committeeNames
      if (existing.track === 'PUBLICATION' && (!nextCommitteeNames || nextCommitteeNames.length < 4)) {
        return NextResponse.json({ error: 'يجب ذكر أسماء لجنة التحكيم التي حكّمت البحث' }, { status: 400 })
      }

      const buffer = Buffer.from(await file.arrayBuffer())
      const validFile = validateAcademicResearchFile(file.name, file.type, buffer)
      if (!validFile.ok) return NextResponse.json({ error: validFile.error }, { status: 400 })

      const stored = await storeFileBuffer({
        buffer,
        fileName: validFile.safeName,
        mimeType: validFile.mimeType,
        namespace: 'private/academic-research/submissions',
      })
      const nextStatus = existing.track === 'PEER_REVIEW' ? 'IN_REVIEW' : 'SUBMITTED'
      const updated = await db.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM "AcademicResearchSubmission" WHERE id = ${existing.id} FOR UPDATE`
        const fresh = await tx.academicResearchSubmission.findUnique({ where: { id: existing.id } })
        if (!fresh || fresh.userId !== user.id || fresh.status !== 'REVISIONS_REQUIRED') {
          return null
        }
        const nextRev = fresh.revisionNumber + 1
        // إلغاء أي دعوات تحكيم معلّقة مرتبطة بنسخة سابقة حتى لا يصدر قرار تحكيم على نسخة قديمة بعد رفع النسخة المعدّلة
        await tx.academicResearchReviewAssignment.updateMany({
          where: { submissionId: fresh.id, status: 'PENDING' },
          data: { status: 'SUPERSEDED' },
        })
        return tx.academicResearchSubmission.update({
          where: { id: fresh.id },
          data: {
            title: nextTitle,
            titleEn: nextTitleEn,
            abstract: nextAbstract,
            keywords: nextKeywords,
            specialization: nextSpec,
            committeeNames: nextCommitteeNames,
            fileKey: stored.key,
            fileName: validFile.safeName,
            mimeType: validFile.mimeType,
            size: stored.size,
            storageProvider: stored.provider,
            revisionNumber: nextRev,
            status: nextStatus,
          },
        })
      })
      if (!updated) {
        return NextResponse.json({ error: 'تغيّرت حالة البحث قبل حفظ النسخة المعدّلة' }, { status: 409 })
      }
      const admins = await db.user.findMany({ where: { role: 'ADMIN' }, select: { id: true } })
      for (const admin of admins) {
        await notify(admin.id, 'ACADEMIC_RESEARCH', 'تم رفع نسخة معدّلة من بحث علمي', `رفع الباحث ${profile.fullName} النسخة المعدّلة (#${updated.revisionNumber}) للبحث «${updated.title}» — يلزم تعيين/إعادة التحكيم للنسخة الجديدة.`, '/?view=admin&tab=academic-research').catch(() => {})
      }
      await audit({ id: user.id, name: user.name }, 'RESEARCH_SUBMISSION_REVISED', 'AcademicResearchSubmission', existing.id, `النسخة #${updated.revisionNumber} — ${updated.title}`)
      return NextResponse.json({ ok: true, submission: sanitizeSubmissionForResearcher(updated) })
    }

    if (action === 'SUBMIT_RESEARCH') {
      const track = cleanText(form.get('track'), 30).toUpperCase()
      if (track !== 'PUBLICATION' && track !== 'PEER_REVIEW') {
        return NextResponse.json({ error: 'اختر مسار البحث: طلب نشر أو طلب تحكيم علمي' }, { status: 400 })
      }
      const title = cleanText(form.get('title'), 260)
      const titleEn = cleanText(form.get('titleEn'), 260) || null
      const abstract = cleanLongText(form.get('abstract'), 4000)
      const keywords = cleanText(form.get('keywords'), 300) || null
      const specialization = cleanText(form.get('specialization') || profile.specialization, 180) || null
      if (title.length < 5) return NextResponse.json({ error: 'عنوان البحث مطلوب (5 أحرف على الأقل)' }, { status: 400 })
      if (abstract.length < 20) return NextResponse.json({ error: 'ملخص البحث مطلوب (20 حرفاً على الأقل)' }, { status: 400 })

      const file = form.get('file')
      if (!(file instanceof File)) return NextResponse.json({ error: 'يرجى إرفاق ملف البحث العلمي' }, { status: 400 })
      const buffer = Buffer.from(await file.arrayBuffer())
      const validFile = validateAcademicResearchFile(file.name, file.type, buffer)
      if (!validFile.ok) return NextResponse.json({ error: validFile.error }, { status: 400 })

      // منع تكرار الطلب والفاتورة عند انقطاع الشبكة وإعادة النقر خلال 90 ثانية لنفس البحث ونفس الملف
      const recentCutoff = new Date(Date.now() - 90 * 1000)
      const existingRecent = await db.academicResearchSubmission.findFirst({
        where: {
          researcherId: profile.id,
          userId: user.id,
          track,
          title,
          fileName: validFile.safeName,
          size: buffer.byteLength,
          status: { not: 'DELETED' },
          createdAt: { gte: recentCutoff },
        },
        include: {
          reviewPayment: {
            select: {
              id: true,
              invoiceNo: true,
              status: true,
              amount: true,
              amountCents: true,
              originalAmount: true,
              waivedAmount: true,
              waiverStatus: true,
              receiptNo: true,
              paidAt: true,
            },
          },
          journalIssue: { select: { id: true, volumeNumber: true, issueNumber: true, year: true, titleAr: true } },
        },
        orderBy: { createdAt: 'desc' },
      })
      if (existingRecent) {
        return NextResponse.json({
          ok: true,
          duplicate: true,
          submission: sanitizeSubmissionForResearcher(existingRecent),
          invoice: existingRecent.reviewPayment
            ? { id: existingRecent.reviewPayment.id, invoiceNo: existingRecent.reviewPayment.invoiceNo, amount: existingRecent.reviewPayment.amount }
            : null,
        }, { status: 200 })
      }

      let declaredPeerReviewed = false
      let committeeNames: string | null = null
      let committeeProofStored: { key: string; safeName: string; mimeType: string; provider: string } | null = null

      if (track === 'PUBLICATION') {
        const declaredRaw = String(form.get('declaredPeerReviewed') || '').toLowerCase()
        declaredPeerReviewed = declaredRaw === 'true' || declaredRaw === '1' || declaredRaw === 'on'
        committeeNames = cleanLongText(form.get('committeeNames'), 1500)
        if (!declaredPeerReviewed) {
          return NextResponse.json({ error: 'لطلب النشر المباشر، يجب الإقرار بأن البحث محكّم علمياً مسبقاً' }, { status: 400 })
        }
        if (committeeNames.length < 4) {
          return NextResponse.json({ error: 'يجب ذكر أسماء لجنة التحكيم التي حكّمت البحث' }, { status: 400 })
        }
        const proofFile = form.get('committeeProof')
        if (proofFile instanceof File && proofFile.size > 0) {
          const proofBuf = Buffer.from(await proofFile.arrayBuffer())
          const validProof = validateAcademicResearchFile(proofFile.name, proofFile.type, proofBuf)
          if (!validProof.ok) return NextResponse.json({ error: `ملف إثبات لجنة التحكيم: ${validProof.error}` }, { status: 400 })
          const storedProof = await storeFileBuffer({
            buffer: proofBuf,
            fileName: validProof.safeName,
            mimeType: validProof.mimeType,
            namespace: 'private/academic-research/committee-proofs',
          })
          committeeProofStored = {
            key: storedProof.key,
            safeName: validProof.safeName,
            mimeType: validProof.mimeType,
            provider: storedProof.provider,
          }
        }
      }

      const stored = await storeFileBuffer({
        buffer,
        fileName: validFile.safeName,
        mimeType: validFile.mimeType,
        namespace: 'private/academic-research/submissions',
      })

      if (track === 'PUBLICATION') {
        const created = await db.academicResearchSubmission.create({
          data: {
            researcherId: profile.id,
            userId: user.id,
            track: 'PUBLICATION',
            title,
            titleEn,
            abstract,
            keywords,
            specialization,
            fileKey: stored.key,
            fileName: validFile.safeName,
            mimeType: validFile.mimeType,
            size: stored.size,
            storageProvider: stored.provider,
            declaredPeerReviewed: true,
            committeeNames,
            committeeProofFileKey: committeeProofStored?.key || null,
            committeeProofFileName: committeeProofStored?.safeName || null,
            committeeProofMime: committeeProofStored?.mimeType || null,
            committeeProofProvider: committeeProofStored?.provider || null,
            reviewFeeCents: 0,
            status: 'SUBMITTED',
          },
        })
        const admins = await db.user.findMany({ where: { role: 'ADMIN' }, select: { id: true } })
        for (const admin of admins) {
          await notify(admin.id, 'ACADEMIC_RESEARCH', 'طلب نشر بحث علمي محكّم جديد', `قدم الباحث ${profile.fullName} طلب نشر للبحث «${title}» مرفقاً بإقرار التحكيم وأسماء اللجنة.`, '/?view=admin&tab=academic-research').catch(() => {})
        }
        await audit({ id: user.id, name: user.name }, 'RESEARCH_PUBLICATION_SUBMITTED', 'AcademicResearchSubmission', created.id, `${title} — لجنة: ${committeeNames}`)
        return NextResponse.json({ ok: true, submission: sanitizeSubmissionForResearcher(created) }, { status: 201 })
      }

      // track === 'PEER_REVIEW' (يدعم التحكيم العادي STANDARD والمستعجل FAST_TRACK)
      const requestedSpeed = cleanText(form.get('reviewSpeed'), 20).toUpperCase()
      const reviewSpeed = requestedSpeed === 'FAST_TRACK' ? 'FAST_TRACK' : 'STANDARD'
      const rules = await getAcademicResearchRules(db)
      const feeUsd = reviewSpeed === 'FAST_TRACK' ? rules.fastTrackReviewFeeUsd : rules.peerReviewFeeUsd
      const feeCents = reviewSpeed === 'FAST_TRACK' ? rules.fastTrackReviewFeeCents : rules.peerReviewFeeCents
      const speedLabelAr = reviewSpeed === 'FAST_TRACK' ? 'التحكيم المستعجل (Fast-Track)' : 'التحكيم العلمي العادي'

      const { submission, invoice } = await db.$transaction(async (tx) => {
        let createdInvoice: { id: string; invoiceNo: string; amount: number } | null = null
        if (feeCents > 0) {
          createdInvoice = await createPaymentWithInvoiceNo({
            userId: user.id,
            admissionId: profile.admissionId || null,
            purpose: 'RESEARCH_PEER_REVIEW',
            description: `رسوم ${speedLabelAr} للبحث — ${title.slice(0, 110)}`,
            amount: feeUsd,
            amountCents: feeCents,
            originalAmount: feeUsd,
            originalAmountCents: feeCents,
            status: 'UNPAID',
            payerName: profile.fullName,
            payerEmail: user.email,
            payerCountry: profile.country || null,
          }, tx, 1)
        }
        const createdSub = await tx.academicResearchSubmission.create({
          data: {
            researcherId: profile.id,
            userId: user.id,
            track: 'PEER_REVIEW',
            reviewSpeed,
            title,
            titleEn,
            abstract,
            keywords,
            specialization,
            fileKey: stored.key,
            fileName: validFile.safeName,
            mimeType: validFile.mimeType,
            size: stored.size,
            storageProvider: stored.provider,
            reviewFeeCents: feeCents,
            reviewPaymentId: createdInvoice?.id || null,
            status: feeCents > 0 ? 'AWAITING_REVIEW_FEE' : 'IN_REVIEW',
          },
        })
        return { submission: createdSub, invoice: createdInvoice }
      })

      if (feeCents === 0) {
        const admins = await db.user.findMany({ where: { role: 'ADMIN' }, select: { id: true } })
        for (const admin of admins) {
          await notify(admin.id, 'ACADEMIC_RESEARCH', 'طلب تحكيم بحث علمي جديد', `قدم الباحث ${profile.fullName} بحثاً جديداً (${speedLabelAr}): «${title}».`, '/?view=admin&tab=academic-research').catch(() => {})
        }
      }
      await audit({ id: user.id, name: user.name }, 'RESEARCH_PEER_REVIEW_SUBMITTED', 'AcademicResearchSubmission', submission.id, `${title} — ${reviewSpeed} — رسوم: ${feeUsd}$`)
      return NextResponse.json({ ok: true, submission: sanitizeSubmissionForResearcher(submission), invoice }, { status: 201 })
    }

    return NextResponse.json({ error: 'إجراء غير معروف' }, { status: 400 })
  } catch (error) {
    console.error('my academic-research POST error:', error)
    return NextResponse.json({ error: 'تعذر حفظ الطلب البحثي' }, { status: 500 })
  }
}
