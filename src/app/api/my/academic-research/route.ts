import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { getCurrentUser } from '@/lib/auth'
import { audit, notify } from '@/lib/notify'
import { createPaymentWithInvoiceNo } from '@/lib/settings'
import { createHash } from 'crypto'
import type { AcademicResearchSubmission } from '@prisma/client'
import { deleteStoredFile, readStoredFile, storeFileBuffer } from '@/lib/storage'
import { extractAdmissionDocumentReplacement } from '@/lib/admission-document-replacement'
import {
  ACADEMIC_RESEARCHER_SLUG,
  applyResearcherRenewalTx,
  finishResearcherRenewal,
  effectiveResearcherStatus,
  extractResearcherRejectionReason,
  getAcademicResearchRules,
  isResearcherAccreditationActive,
  sanitizeGoogleScholarUrl,
  sanitizeOrcidId,
  validateAcademicResearchFile,
} from '@/lib/academic-research'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

function cleanText(value: unknown, max = 300): string {
  return String(value || '').replace(/\s+/g, ' ').trim().slice(0, max)
}

function cleanLongText(value: unknown, max = 5000): string {
  return String(value || '').trim().slice(0, max)
}

function sanitizeOwnInvoice(invoice: {
  id: string; invoiceNo: string; status: string; purpose: string; amount: number
  amountCents?: number | null; waivedAmount?: number; receiptNo?: string | null; paidAt?: Date | string | null
}) {
  return {
    id: invoice.id,
    invoiceNo: invoice.invoiceNo,
    status: invoice.status,
    purpose: invoice.purpose,
    amount: invoice.amount,
    amountCents: invoice.amountCents ?? null,
    waivedAmount: invoice.waivedAmount ?? 0,
    receiptNo: invoice.receiptNo ?? null,
    paidAt: invoice.paidAt ?? null,
  }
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
  viewsCount?: number
  downloadsCount?: number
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
    status?: string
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
    // Also the unpublish reason: a paper that was published and is back in
    // review must tell its researcher why.
    decisionReason: ['REVISIONS_REQUIRED', 'REJECTED'].includes(sub.status) || (sub.publishedAt && sub.status !== 'PUBLISHED')
      ? (sub.decisionReason ?? null)
      : null,
    paperSerial: sub.paperSerial ?? null,
    hasPubCert: Boolean(sub.pubCertFileKey),
    pubCertFileName: sub.pubCertFileName ?? null,
    publishedAt: sub.publishedAt ?? null,
    viewsCount: sub.viewsCount ?? 0,
    downloadsCount: sub.downloadsCount ?? 0,
    createdAt: sub.createdAt,
    updatedAt: sub.updatedAt ?? null,
    reviewPayment: sub.reviewPayment ?? null,
    journalIssue: sub.journalIssue && (sub.journalIssue.status === undefined || sub.journalIssue.status === 'PUBLISHED')
      ? {
          id: sub.journalIssue.id,
          volumeNumber: sub.journalIssue.volumeNumber,
          issueNumber: sub.journalIssue.issueNumber,
          year: sub.journalIssue.year,
          titleAr: sub.journalIssue.titleAr,
        }
      : null,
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
              viewsCount: true,
              downloadsCount: true,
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
                select: { id: true, volumeNumber: true, issueNumber: true, year: true, titleAr: true, status: true },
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
      rejectionReason: app.status === 'REJECTED' ? extractResearcherRejectionReason(app.notes) : null,
      documentReplacement: app.status === 'DOCUMENTS_NEED_REPLACEMENT'
        ? (() => {
            const request = extractAdmissionDocumentReplacement(app.notes)
            return request ? { note: request.note, docTypes: request.docTypes } : null
          })()
        : null,
      createdAt: app.createdAt,
      payments: app.payments,
    }))

    return NextResponse.json({
      program: {
        id: rules.program.id,
        slug: rules.program.slug,
        titleAr: rules.program.titleAr,
        intakeOpen: rules.intakeOpen,
        accreditationFeeUsd: rules.accreditationFeeUsd,
        peerReviewFeeUsd: rules.peerReviewFeeUsd,
        fastTrackReviewFeeUsd: rules.fastTrackReviewFeeUsd,
        standardReviewDays: rules.standardReviewDays,
        fastTrackReviewDays: rules.fastTrackReviewDays,
        annualValidityMonths: rules.annualValidityMonths,
        minReviewersForPublish: rules.minReviewersForPublish,
        renewalFeeUsd: rules.renewalFeeUsd,
        reviewAcceptanceThreshold: rules.reviewAcceptanceThreshold,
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
          select: {
            id: true, slug: true, fullName: true, fullNameEn: true, titleAr: true,
            specialization: true, institution: true, bio: true, orcidId: true,
            googleScholarUrl: true, country: true, status: true,
            accreditedAt: true, expiresAt: true, idCardFileName: true,
          },
        })
        await audit({ id: user.id, name: user.name }, 'RESEARCHER_PROFILE_UPDATED', 'AcademicResearcherProfile', profile.id, 'تحديث الملف التعريفي للباحث')
        return NextResponse.json({ ok: true, profile: updated })
      }

      // طلب تجديد الاعتماد السنوي ذاتياً وإصدار فاتورة RESEARCHER_RENEWAL
      if (action === 'REQUEST_RENEWAL') {
        const rules = await getAcademicResearchRules(db)
        const feeUsd = rules.renewalFeeUsd
        const feeCents = rules.renewalFeeCents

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
          invoice: sanitizeOwnInvoice(renewalResult.invoice),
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

      // Same server rule as a rejected paper's resubmission: a revision must
      // be different bytes from the file currently on the submission, not
      // the identical manuscript sent again under a new name. Checked
      // before storing anything, so a refusal leaves no orphan file; the
      // row lock below re-checks that this is still the current file.
      const sha256 = (value: Buffer) => createHash('sha256').update(value).digest('hex')
      const currentRead = await readStoredFile({
        provider: existing.storageProvider,
        key: existing.fileKey,
        mimeType: existing.mimeType,
      }).catch(() => null)
      if (!currentRead) {
        return NextResponse.json({ error: 'تعذر قراءة ملف البحث الحالي للتحقق من اختلاف النسخة المعدّلة؛ تواصل مع الإدارة.' }, { status: 409 })
      }
      if (sha256(currentRead.buffer) === sha256(buffer)) {
        return NextResponse.json({
          error: 'هذا هو ملف البحث الحالي نفسه حرفياً؛ طبّق التعديلات المطلوبة على الملف ثم ارفع النسخة المعدّلة.',
          code: 'RESEARCH_REVISION_SAME_FILE',
        }, { status: 400 })
      }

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
        if (!fresh || fresh.userId !== user.id || fresh.status !== 'REVISIONS_REQUIRED' || fresh.fileKey !== existing.fileKey) {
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
            // The old AI report read the old file; its scores and nominated
            // reviewers must never be shown for this new version.
            aiPreScreenJson: null,
            aiPreScreenedAt: null,
          },
        })
      })
      if (!updated) {
        await deleteStoredFile(stored.key).catch(() => false)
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
      const rules = await getAcademicResearchRules(db)
      if (!rules.intakeOpen) {
        return NextResponse.json({ error: 'استقبال الأبحاث الجديدة مغلق حتى اعتماد الإدارة للإعدادات وفتح التقديم.', code: 'RESEARCH_INTAKE_CLOSED' }, { status: 403 })
      }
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

      let declaredPeerReviewed = false
      let committeeNames: string | null = null
      let proofBuffer: Buffer | null = null
      let proofValid: { safeName: string; mimeType: string } | null = null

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
          proofBuffer = Buffer.from(await proofFile.arrayBuffer())
          const validProof = validateAcademicResearchFile(proofFile.name, proofFile.type, proofBuffer)
          if (!validProof.ok) return NextResponse.json({ error: `ملف إثبات لجنة التحكيم: ${validProof.error}` }, { status: 400 })
          proofValid = validProof
        }
      }

      const reviewSpeed = track === 'PEER_REVIEW'
        ? (cleanText(form.get('reviewSpeed'), 20).toUpperCase() === 'FAST_TRACK' ? 'FAST_TRACK' : 'STANDARD')
        : null
      const feeUsd = track === 'PEER_REVIEW' ? (reviewSpeed === 'FAST_TRACK' ? rules.fastTrackReviewFeeUsd : rules.peerReviewFeeUsd) : 0
      const feeCents = track === 'PEER_REVIEW' ? (reviewSpeed === 'FAST_TRACK' ? rules.fastTrackReviewFeeCents : rules.peerReviewFeeCents) : 0
      const speedLabelAr = reviewSpeed === 'FAST_TRACK' ? 'التحكيم المستعجل (Fast-Track)' : 'التحكيم العلمي العادي'

      // Idempotency by content, not by a 90-second guess: the identity is a
      // hash of the researcher, track, speed, every submitted field and the
      // exact file bytes (and committee proof). A different file that merely
      // shares a name and size, a faster speed, or an edited abstract is a
      // different submission; the same request retried at any time, or sent
      // from two tabs at once, is one submission and one invoice. A rejected
      // or deleted submission releases the identity so it can be sent again.
      const sha256 = (value: Buffer | string) => createHash('sha256').update(value).digest('hex')
      const identityKey = `RESEARCH_SUBMISSION_IDEMPOTENCY:${sha256(JSON.stringify([
        user.id, profile.id, track, reviewSpeed, title, titleEn, abstract, keywords,
        specialization, sha256(buffer), declaredPeerReviewed, committeeNames,
        proofBuffer ? sha256(proofBuffer) : null,
      ]))}`

      // Resubmission conditions, enforced here and not by the form: an
      // explicit resubmission of a REJECTED paper needs a change statement
      // and file bytes whose SHA-256 differs from the rejected stored file,
      // and the exact rejected bytes are refused even with no link at all
      // (same-size rejected files of this researcher are hashed). A changed
      // file sent with no link is indistinguishable from a new paper, so the
      // statement binds the resubmission flow itself. No schema column
      // exists: the link/statement/hashes are claimed in Setting inside the
      // creation transaction, the same durable pattern as the identity.
      const fileSha256 = sha256(buffer)
      const resubmissionOfId = cleanText(form.get('resubmissionOfId'), 80) || null
      const changeStatement = cleanLongText(form.get('changeStatement'), 2000)
      const storedSha256 = async (sub: { fileKey: string; storageProvider: string; mimeType: string }) => {
        const read = await readStoredFile({ provider: sub.storageProvider, key: sub.fileKey, mimeType: sub.mimeType }).catch(() => null)
        return read ? sha256(read.buffer) : null
      }
      let resubmission: { ofId: string; ofTitle: string; rejectedFileSha256: string } | null = null
      if (resubmissionOfId) {
        const rejected = await db.academicResearchSubmission.findUnique({ where: { id: resubmissionOfId } })
        if (!rejected || rejected.userId !== user.id || rejected.status !== 'REJECTED') {
          return NextResponse.json({ error: 'البحث المرفوض المرتبط بإعادة التقديم غير موجود أو لم يعد مرفوضاً؛ حدّث الصفحة.' }, { status: 409 })
        }
        if (changeStatement.length < 20) {
          return NextResponse.json({
            error: 'اكتب بيان تعديلات (20 حرفاً على الأقل) يوضح ما عدّلته بناءً على سبب الرفض قبل إعادة التقديم.',
            code: 'RESEARCH_RESUBMISSION_STATEMENT_REQUIRED',
          }, { status: 400 })
        }
        const rejectedSha = await storedSha256(rejected)
        if (!rejectedSha) {
          return NextResponse.json({ error: 'تعذر قراءة ملف البحث المرفوض للتحقق من اختلاف النسخة؛ تواصل مع الإدارة قبل إعادة التقديم.' }, { status: 409 })
        }
        if (rejectedSha === fileSha256) {
          return NextResponse.json({
            error: 'هذا هو ملف البحث المرفوض نفسه حرفياً؛ عدّل الملف بناءً على سبب الرفض ثم أعد التقديم.',
            code: 'RESEARCH_RESUBMISSION_SAME_FILE',
          }, { status: 400 })
        }
        resubmission = { ofId: rejected.id, ofTitle: rejected.title, rejectedFileSha256: rejectedSha }
      } else {
        const sameSizeRejected = await db.academicResearchSubmission.findMany({
          where: { userId: user.id, status: 'REJECTED', size: buffer.byteLength },
          orderBy: { createdAt: 'desc' },
          take: 100,
        })
        for (const rejected of sameSizeRejected) {
          if (await storedSha256(rejected) === fileSha256) {
            return NextResponse.json({
              error: 'هذا هو ملف بحث مرفوض نفسه حرفياً؛ عدّله وقدّمه من زر «إعادة التقديم كبحث محدّث» مع بيان التعديلات.',
              code: 'RESEARCH_RESUBMISSION_SAME_FILE',
            }, { status: 400 })
          }
        }
      }

      const stored = await storeFileBuffer({
        buffer,
        fileName: validFile.safeName,
        mimeType: validFile.mimeType,
        namespace: 'private/academic-research/submissions',
      })
      let committeeProofStored: { key: string; safeName: string; mimeType: string; provider: string } | null = null
      if (proofBuffer && proofValid) {
        const storedProof = await storeFileBuffer({
          buffer: proofBuffer,
          fileName: proofValid.safeName,
          mimeType: proofValid.mimeType,
          namespace: 'private/academic-research/committee-proofs',
        })
        committeeProofStored = {
          key: storedProof.key,
          safeName: proofValid.safeName,
          mimeType: proofValid.mimeType,
          provider: storedProof.provider,
        }
      }

      const paymentSelect = {
        id: true, invoiceNo: true, status: true, amount: true, amountCents: true,
        originalAmount: true, waivedAmount: true, waiverStatus: true, receiptNo: true, paidAt: true,
      } as const
      let outcome: {
        duplicate: boolean
        submission: AcademicResearchSubmission
        invoice: { id: string; invoiceNo: string; amount: number } | null
        reviewPayment: Record<string, unknown> | null
      }
      try {
        outcome = await db.$transaction(async (tx) => {
          // Serialize identical requests only; unrelated submissions keep
          // running in parallel.
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${identityKey}))`
          const claim = await tx.setting.findUnique({ where: { key: identityKey } })
          if (claim) {
            let claimedId = ''
            try { claimedId = String(JSON.parse(claim.value)?.submissionId || '') } catch { claimedId = '' }
            const existing = claimedId
              ? await tx.academicResearchSubmission.findUnique({
                  where: { id: claimedId },
                  include: {
                    reviewPayment: { select: paymentSelect },
                    journalIssue: { select: { id: true, volumeNumber: true, issueNumber: true, year: true, titleAr: true, status: true } },
                  },
                })
              : null
            if (existing && existing.userId === user.id && !['REJECTED', 'DELETED'].includes(existing.status)) {
              return {
                duplicate: true,
                submission: existing,
                invoice: existing.reviewPayment
                  ? { id: existing.reviewPayment.id, invoiceNo: existing.reviewPayment.invoiceNo, amount: existing.reviewPayment.amount }
                  : null,
                reviewPayment: existing.reviewPayment as Record<string, unknown> | null,
              }
            }
          }

          if (resubmission) {
            const fresh = await tx.academicResearchSubmission.findUnique({
              where: { id: resubmission.ofId }, select: { userId: true, status: true },
            })
            if (!fresh || fresh.userId !== user.id || fresh.status !== 'REJECTED') {
              throw Object.assign(new Error('RESEARCH_RESUBMISSION_STALE'), { status: 409 })
            }
          }
          let createdInvoice: { id: string; invoiceNo: string; amount: number } | null = null
          if (track === 'PEER_REVIEW' && feeCents > 0) {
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
          const created = await tx.academicResearchSubmission.create({
            data: {
              researcherId: profile.id,
              userId: user.id,
              track,
              ...(reviewSpeed ? { reviewSpeed } : {}),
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
              ...(track === 'PUBLICATION'
                ? {
                    declaredPeerReviewed: true,
                    committeeNames,
                    committeeProofFileKey: committeeProofStored?.key || null,
                    committeeProofFileName: committeeProofStored?.safeName || null,
                    committeeProofMime: committeeProofStored?.mimeType || null,
                    committeeProofProvider: committeeProofStored?.provider || null,
                    reviewFeeCents: 0,
                    status: 'SUBMITTED',
                  }
                : {
                    reviewFeeCents: feeCents,
                    reviewPaymentId: createdInvoice?.id || null,
                    status: feeCents > 0 ? 'AWAITING_REVIEW_FEE' : 'IN_REVIEW',
                  }),
            },
          })
          if (resubmission) {
            await tx.setting.create({
              data: {
                key: `RESEARCH_RESUBMISSION:${created.id}`,
                value: JSON.stringify({
                  resubmissionOfId: resubmission.ofId,
                  resubmissionOfTitle: resubmission.ofTitle,
                  changeStatement,
                  fileSha256,
                  rejectedFileSha256: resubmission.rejectedFileSha256,
                }),
              },
            })
          }
          await tx.setting.upsert({
            where: { key: identityKey },
            create: { key: identityKey, value: JSON.stringify({ submissionId: created.id, userId: user.id }) },
            update: { value: JSON.stringify({ submissionId: created.id, userId: user.id }) },
          })
          return { duplicate: false, submission: created, invoice: createdInvoice, reviewPayment: null }
        })
      } catch (error) {
        // Nothing was saved, so this attempt's uploads must not linger.
        await deleteStoredFile(stored.key).catch(() => false)
        if (committeeProofStored) await deleteStoredFile(committeeProofStored.key).catch(() => false)
        if ((error as { message?: string })?.message === 'RESEARCH_RESUBMISSION_STALE') {
          return NextResponse.json({ error: 'تغيّرت حالة البحث المرفوض أثناء الإرسال؛ حدّث الصفحة قبل إعادة التقديم.' }, { status: 409 })
        }
        throw error
      }

      if (outcome.duplicate) {
        // The kept submission owns its own files; drop this retry's copies.
        await deleteStoredFile(stored.key).catch(() => false)
        if (committeeProofStored) await deleteStoredFile(committeeProofStored.key).catch(() => false)
        return NextResponse.json({
          ok: true,
          duplicate: true,
          message: 'هذا البحث نفسه بملفه وبياناته مقدّم مسبقاً؛ لم ننشئ بحثاً أو فاتورة ثانية.',
          submission: sanitizeSubmissionForResearcher({
            ...outcome.submission,
            reviewPayment: outcome.reviewPayment as never,
          }),
          invoice: outcome.invoice,
        }, { status: 200 })
      }

      const { submission, invoice } = outcome
      if (track === 'PUBLICATION' || feeCents === 0) {
        const admins = await db.user.findMany({ where: { role: 'ADMIN' }, select: { id: true } })
        for (const admin of admins) {
          await notify(
            admin.id,
            'ACADEMIC_RESEARCH',
            track === 'PUBLICATION' ? 'طلب نشر بحث علمي محكّم جديد' : 'طلب تحكيم بحث علمي جديد',
            track === 'PUBLICATION'
              ? `قدم الباحث ${profile.fullName} طلب نشر للبحث «${title}» مرفقاً بإقرار التحكيم وأسماء اللجنة.`
              : `قدم الباحث ${profile.fullName} بحثاً جديداً (${speedLabelAr}): «${title}».`,
            '/?view=admin&tab=academic-research',
          ).catch(() => {})
        }
      }
      await audit(
        { id: user.id, name: user.name },
        track === 'PUBLICATION' ? 'RESEARCH_PUBLICATION_SUBMITTED' : 'RESEARCH_PEER_REVIEW_SUBMITTED',
        'AcademicResearchSubmission',
        submission.id,
        track === 'PUBLICATION' ? `${title} — لجنة: ${committeeNames}` : `${title} — ${reviewSpeed} — رسوم: ${feeUsd}$`,
      )
      return NextResponse.json(
        { ok: true, submission: sanitizeSubmissionForResearcher(submission), ...(track === 'PEER_REVIEW' ? { invoice } : {}) },
        { status: 201 },
      )
    }

    return NextResponse.json({ error: 'إجراء غير معروف' }, { status: 400 })
  } catch (error) {
    console.error('my academic-research POST error:', error)
    return NextResponse.json({ error: 'تعذر حفظ الطلب البحثي' }, { status: 500 })
  }
}
