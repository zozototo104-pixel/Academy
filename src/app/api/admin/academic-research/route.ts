import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { requireAdmin } from '@/lib/auth'
import { audit, notify } from '@/lib/notify'
import { dollarsToCents } from '@/lib/money'
import { createPaymentWithInvoiceNo } from '@/lib/settings'
import { getStorageDownloadPathForKey } from '@/lib/storage'
import {
  ACADEMIC_RESEARCHER_SLUG,
  activateAcademicResearcherFromAdmission,
  addMonthsSafe,
  effectiveResearcherStatus,
  evaluatePeerReviewReadiness,
  generateReviewToken,
  generateUniqueResearchPaperSerial,
  getAcademicResearchRules,
  isAiPreScreenForCurrentVersion,
  isAssignmentForCurrentSubmissionVersion,
  isReviewerConflictedWithAuthor,
  parseStoredRubricScores,
  retryResearcherPaymentSettlement,
  runResearchAiPreScreen,
} from '@/lib/academic-research'
import {
  emailResearcherApplicationApproved,
  emailResearchReviewerInvited,
  emailResearchSubmissionUpdate,
} from '@/lib/mailer'

export const dynamic = 'force-dynamic'

function cleanText(value: unknown, max = 500): string {
  return String(value || '').replace(/\s+/g, ' ').trim().slice(0, max)
}

function cleanLongText(value: unknown, max = 3000): string {
  return String(value || '').trim().slice(0, max)
}

function safeParseJson<T>(raw: string | null | undefined): T | null {
  if (!raw) return null
  try {
    return JSON.parse(raw) as T
  } catch {
    return null
  }
}

export async function GET(req: NextRequest) {
  try {
    await requireAdmin()
    const includeDeleted = req.nextUrl.searchParams.get('includeDeleted') === '1'
    const rules = await getAcademicResearchRules(db)
    const program = rules.program

    const page = Math.max(0, Math.min(100000, Math.trunc(Number(req.nextUrl.searchParams.get('page')) || 0)))
    const limit = 100
    const paging = { skip: page * limit, take: limit }
    const [applications, researchers, submissions, reviewers, journalIssues] = await Promise.all([
      db.admissionApplication.findMany({
        where: {
          OR: [
            { programId: program.id },
            { programRef: { slug: ACADEMIC_RESEARCHER_SLUG } },
          ],
        },
        include: {
          user: { select: { id: true, name: true, email: true, role: true } },
          files: { select: { id: true, docType: true, fileName: true, size: true, mimeType: true, storageKey: true } },
          payments: {
            select: {
              id: true, invoiceNo: true, purpose: true, status: true, amount: true, amountCents: true,
              waivedAmount: true, waiverStatus: true, receiptNo: true, paidAt: true, createdAt: true,
            },
            orderBy: { createdAt: 'desc' },
          },
          academicResearcherProfile: { select: { id: true, status: true, expiresAt: true, slug: true } },
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
        ...paging,
      }),
      db.academicResearcherProfile.findMany({
        where: includeDeleted ? {} : { status: { not: 'DELETED' } },
        include: {
          user: { select: { id: true, name: true, email: true, phone: true } },
          admission: { select: { id: true, reference: true, status: true } },
          certificate: {
            select: {
              id: true, serial: true, qrToken: true, valid: true, issuedAt: true,
              revokedAt: true, revokedReason: true, uploadedFileKey: true, uploadedFileName: true,
              stampedFileKey: true, qrPosition: true, qrSize: true,
            },
          },
          _count: { select: { submissions: true } },
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
        ...paging,
      }),
      db.academicResearchSubmission.findMany({
        where: includeDeleted ? {} : { status: { not: 'DELETED' } },
        include: {
          researcher: {
            select: { id: true, fullName: true, fullNameEn: true, slug: true, titleAr: true, specialization: true, status: true, expiresAt: true },
          },
          user: { select: { id: true, name: true, email: true } },
          reviewPayment: {
            select: { id: true, invoiceNo: true, status: true, amount: true, amountCents: true, waivedAmount: true, waiverStatus: true, receiptNo: true, paidAt: true },
          },
          journalIssue: {
            select: { id: true, volumeNumber: true, issueNumber: true, year: true, titleAr: true, status: true },
          },
          assignments: {
            include: { reviewer: { select: { id: true, name: true, email: true, specialty: true } } },
            orderBy: { invitedAt: 'desc' },
          },
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
        ...paging,
      }),
      db.academicResearchReviewer.findMany({
        include: { _count: { select: { assignments: true } } },
        orderBy: [{ active: 'desc' }, { name: 'asc' }, { id: 'asc' }],
        ...paging,
      }),
      db.academicJournalIssue.findMany({
        include: { _count: { select: { submissions: { where: { status: 'PUBLISHED' } } } } },
        orderBy: [{ year: 'desc' }, { volumeNumber: 'desc' }, { issueNumber: 'desc' }, { id: 'asc' }],
        ...paging,
      }),
    ])

    const enrichedApplications = applications.map((app) => ({
      ...app,
      files: app.files.map((f) => ({
        ...f,
        downloadUrl: f.storageKey ? getStorageDownloadPathForKey(f.storageKey) : null,
      })),
    }))

    const enrichedResearchers = researchers.map((r) => ({
      ...r,
      effectiveStatus: effectiveResearcherStatus(r),
      hasStampedCertificate: Boolean(r.certificate?.stampedFileKey),
      hasUploadedCertificate: Boolean(r.certificate?.uploadedFileKey),
      hasIdCard: Boolean(r.idCardFileKey),
    }))

    const resubmissionClaims = submissions.length
      ? await db.setting.findMany({
          where: { key: { in: submissions.map((s) => `RESEARCH_RESUBMISSION:${s.id}`) } },
          select: { key: true, value: true },
        }).catch(() => [])
      : []
    const resubmissionById = new Map(resubmissionClaims.map((c) => [
      c.key.slice('RESEARCH_RESUBMISSION:'.length),
      safeParseJson<{ resubmissionOfId: string; resubmissionOfTitle: string; changeStatement: string }>(c.value),
    ]))
    const enrichedSubmissions = submissions.map((s) => ({
      ...s,
      resubmission: resubmissionById.get(s.id) || null,
      peerReviewReadiness: evaluatePeerReviewReadiness(s, s.assignments, rules.minReviewersForPublish, rules.reviewAcceptanceThreshold),
      // A report that read another file (or an unbound legacy one) is never
      // shown for this version, and its nominees are never offered.
      aiPreScreen: (() => {
        const report = safeParseJson<Record<string, unknown>>(s.aiPreScreenJson)
        return isAiPreScreenForCurrentVersion(s, report) ? report : null
      })(),
      assignments: s.assignments.map((a) => ({
        ...a,
        isCurrentVersion: isAssignmentForCurrentSubmissionVersion(s, a),
        parsedRubricScores: parseStoredRubricScores(a.rubricScores),
        hasAppreciationCert: Boolean(a.appreciationCertFileKey),
      })),
    }))

    const now = new Date()
    const [pendingApplications, awaitingPaymentApplications, activeResearchers, expiredResearchers,
      pendingPublications, pendingPeerReviews, publishedResearch, activeReviewers, publishedIssues] = await Promise.all([
      db.admissionApplication.count({ where: { programId: program.id, status: { in: pendingApplicationStates } } }),
      db.admissionApplication.count({ where: { programId: program.id, status: 'AWAITING_TUITION' } }),
      db.academicResearcherProfile.count({ where: { status: 'ACTIVE', expiresAt: { gt: now }, revokedAt: null, deletedAt: null } }),
      db.academicResearcherProfile.count({ where: { revokedAt: null, deletedAt: null, OR: [{ status: 'EXPIRED' }, { status: 'ACTIVE', expiresAt: { lte: now } }] } }),
      db.academicResearchSubmission.count({ where: { track: 'PUBLICATION', status: 'SUBMITTED' } }),
      db.academicResearchSubmission.count({ where: { track: 'PEER_REVIEW', status: { in: ['AWAITING_REVIEW_FEE', 'IN_REVIEW', 'REVISIONS_REQUIRED'] } } }),
      db.academicResearchSubmission.count({ where: { status: 'PUBLISHED' } }),
      db.academicResearchReviewer.count({ where: { active: true } }),
      db.academicJournalIssue.count({ where: { status: 'PUBLISHED' } }),
    ])
    const stats = { pendingApplications, awaitingPaymentApplications, activeResearchers, expiredResearchers,
      pendingPublications, pendingPeerReviews, publishedResearch, activeReviewers, publishedIssues }
    const hasMore = [applications, researchers, submissions, reviewers, journalIssues].some(rows => rows.length === limit)

    return NextResponse.json({
      program: {
        id: program.id,
        slug: program.slug,
        titleAr: program.titleAr,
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
      stats, page, hasMore,
      applications: enrichedApplications,
      researchers: enrichedResearchers,
      submissions: enrichedSubmissions,
      reviewers,
      journalIssues,
    }, { headers: { 'Cache-Control': 'no-store' } })
  } catch (error: any) {
    if (error?.message === 'UNAUTHORIZED') {
      return NextResponse.json({ error: 'صلاحيات الإدارة مطلوبة' }, { status: 403 })
    }
    console.error('admin academic-research GET error:', error)
    return NextResponse.json({ error: 'تعذر تحميل بيانات البحوث الأكاديمية والتحكيم' }, { status: 500 })
  }
}

const pendingApplicationStates = ['UNDER_REVIEW', 'PENDING', 'DOCUMENTS_NEED_REPLACEMENT']
const decisionConflict = () => NextResponse.json({ error: 'تغيرت الحالة أو النسخة. حدّث القائمة قبل اتخاذ القرار.' }, { status: 409 })

export async function POST(req: NextRequest) {
  try {
    const admin = await requireAdmin()
    const actor = { id: admin.id, name: admin.name || admin.email || 'Admin' }
    const body = await req.json().catch(() => ({}))
    const action = cleanText(body.action, 60).toUpperCase()

    // 1) الموافقة على طلب الباحث الأكاديمي وإصدار فاتورة رسوم الاعتماد السنوي + إرسال بريد
    if (action === 'APPROVE_APPLICATION') {
      const admissionId = cleanText(body.admissionId, 80)
      if (!admissionId) return NextResponse.json({ error: 'معرّف الطلب مطلوب' }, { status: 400 })
      const app = await db.admissionApplication.findUnique({
        where: { id: admissionId },
        include: { programRef: { select: { id: true, slug: true, titleAr: true, price: true } } },
      })
      if (app?.programRef?.slug !== ACADEMIC_RESEARCHER_SLUG) return NextResponse.json({ error: 'طلب الباحث غير موجود' }, { status: 404 })
      const rules = await getAcademicResearchRules(db)
      const feeUsd = body.customFeeUsd !== undefined && body.customFeeUsd !== null && Number.isFinite(Number(body.customFeeUsd)) && Number(body.customFeeUsd) >= 0 && Number(body.customFeeUsd) <= 100000
        ? Math.round(Number(body.customFeeUsd) * 100) / 100
        : rules.accreditationFeeUsd
      const feeCents = dollarsToCents(feeUsd)

      let linkedUserId = app.userId
      if (!linkedUserId && app.email) {
        const userByEmail = await db.user.findUnique({ where: { email: app.email.trim().toLowerCase() }, select: { id: true } }).catch(() => null)
        if (userByEmail) linkedUserId = userByEmail.id
      }

      const invoice = await db.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM "AdmissionApplication" WHERE id = ${app.id} FOR UPDATE`
        const current = await tx.admissionApplication.findFirst({
          where: { id: app.id, programId: rules.program.id, status: { in: pendingApplicationStates }, userId: app.userId, scholarshipFull: app.scholarshipFull },
          select: { id: true },
        })
        if (!current) return null
        const existingInv = await tx.payment.findFirst({
          where: { admissionId: app.id, purpose: 'SERVICE_FEE' },
          orderBy: { createdAt: 'asc' },
        })
        if (existingInv) {
          await tx.admissionApplication.update({
            where: { id: app.id },
            data: { status: existingInv.status === 'PAID' || existingInv.status === 'WAIVED' ? 'CERTIFIED' : 'AWAITING_TUITION', approvedAt: app.approvedAt || new Date(), userId: linkedUserId },
          })
          return existingInv
        }
        const isFree = feeCents === 0 || app.scholarshipFull === true
        const createdInv = await createPaymentWithInvoiceNo({
          admissionId: app.id,
          userId: linkedUserId,
          purpose: 'SERVICE_FEE',
          description: `رسوم اعتماد الباحث الأكاديمي السنوي — ${app.program}`,
          amount: isFree ? 0 : feeUsd,
          amountCents: isFree ? 0 : feeCents,
          originalAmount: feeUsd,
          originalAmountCents: feeCents,
          waivedAmount: isFree ? feeUsd : 0,
          waivedAmountCents: isFree ? feeCents : 0,
          status: isFree ? 'WAIVED' : 'UNPAID',
          waiverType: app.scholarshipFull ? 'FULL_SCHOLARSHIP' : null,
          waiverStatus: app.scholarshipFull ? 'APPROVED' : null,
          payerName: app.fullName,
          payerEmail: app.email,
          payerCountry: app.country,
        }, tx, 1)
        await tx.admissionApplication.update({
          where: { id: app.id },
          data: { status: isFree ? 'CERTIFIED' : 'AWAITING_TUITION', approvedAt: new Date(), userId: linkedUserId },
        })
        return createdInv
      })

      if (!invoice) return decisionConflict()
      if (invoice.status === 'WAIVED' || invoice.status === 'PAID') {
        await activateAcademicResearcherFromAdmission(db, app.id, actor)
      } else {
        if (linkedUserId) {
          await notify(
            linkedUserId,
            'ACADEMIC_RESEARCH',
            'تمت الموافقة على طلب الباحث الأكاديمي — يرجى إتمام السداد',
            `وافقت الإدارة على طلبك (${app.reference}). يرجى سداد فاتورة رسوم الاعتماد السنوي (${invoice.invoiceNo}) بمبلغ ${invoice.amount}$ لتفعيل صفحة الباحث الأكاديمي.`,
            '/?view=dashboard&tab=payments',
          ).catch(() => {})
        }
        if (app.email) {
          await emailResearcherApplicationApproved(app.email, app.fullName, app.reference, invoice.invoiceNo, invoice.amount).catch(() => {})
        }
      }
      await audit(actor, 'RESEARCHER_APPLICATION_APPROVED', 'AdmissionApplication', app.id, `${app.reference} — ${app.fullName} — فاتورة ${invoice.invoiceNo} (${invoice.amount}$)`)
      return NextResponse.json({ ok: true, invoice })
    }

    // 2) رفض طلب باحث أكاديمي مع سبب إلزامي
    if (action === 'REJECT_APPLICATION') {
      const admissionId = cleanText(body.admissionId, 80)
      const reason = cleanLongText(body.reason, 1000)
      if (!admissionId) return NextResponse.json({ error: 'معرّف الطلب مطلوب' }, { status: 400 })
      if (reason.length < 6) return NextResponse.json({ error: 'يجب ذكر سبب الرفض (6 أحرف على الأقل)' }, { status: 400 })
      const app = await db.admissionApplication.findUnique({ where: { id: admissionId } })
      if (!app) return NextResponse.json({ error: 'الطلب غير موجود' }, { status: 404 })
      const rejected = await db.admissionApplication.updateMany({
        where: { id: app.id, programRef: { slug: ACADEMIC_RESEARCHER_SLUG }, status: { in: pendingApplicationStates }, userId: app.userId, scholarshipFull: app.scholarshipFull },
        data: { status: 'REJECTED', notes: [app.notes, `سبب الرفض الإداري: ${reason}`].filter(Boolean).join('\n') },
      })
      if (!rejected.count) return decisionConflict()
      if (app.userId) {
        // The researcher tab is unconditional in the dashboard and shows the
        // reason plus the resubmission button even with no profile yet; the
        // old 'apply' link overrode the ACADEMIC_RESEARCH routing.
        await notify(app.userId, 'ACADEMIC_RESEARCH', 'تحديث بشأن طلب الباحث الأكاديمي', `تعذر قبول طلب الباحث الأكاديمي (${app.reference}). السبب: ${reason}`, '/?view=dashboard&tab=researcher').catch(() => {})
      }
      if (app.email) {
        await emailResearchSubmissionUpdate({
          to: app.email,
          name: app.fullName,
          paperTitle: app.program,
          statusLabel: 'لم تتم الموافقة على طلب الباحث الأكاديمي',
          note: reason,
        }).catch(() => {})
      }
      await audit(actor, 'RESEARCHER_APPLICATION_REJECTED', 'AdmissionApplication', app.id, `${app.reference} — السبب: ${reason}`)
      return NextResponse.json({ ok: true })
    }

    // 3) تجديد الاعتماد السنوي للباحث (+12 شهراً أو حسب القواعد) — يتطلب سبباً موثّقاً
    if (action === 'RENEW_RESEARCHER') {
      const researcherId = cleanText(body.researcherId, 80)
      const reason = cleanLongText(body.reason, 1000)
      const allowReactivateRevoked = body.allowReactivateRevoked === true
      if (!researcherId) return NextResponse.json({ error: 'معرّف الباحث مطلوب' }, { status: 400 })
      if (reason.length < 6) {
        return NextResponse.json({ error: 'يجب توثيق سبب التجديد الإداري اليدوي (6 أحرف على الأقل)' }, { status: 400 })
      }
      const profile = await db.academicResearcherProfile.findUnique({ where: { id: researcherId }, include: { certificate: true } })
      if (!profile) return NextResponse.json({ error: 'ملف الباحث غير موجود' }, { status: 404 })
      if (profile.status === 'DELETED') return NextResponse.json({ error: 'لا يمكن تجديد ملف باحث محذوف' }, { status: 409 })
      if (profile.status === 'REVOKED' && !allowReactivateRevoked) {
        return NextResponse.json({
          error: 'هذا الباحث تم إلغاء اعتماده مسبقاً — لا يمكن تجديده إلا عبر تأكيد صريح لاستعادة الاعتماد الملغى مع سبب موثّق',
          code: 'REVOKED_REQUIRES_EXPLICIT_REINSTATE',
        }, { status: 409 })
      }
      const rules = await getAcademicResearchRules(db)
      const now = new Date()
      const baseDate = profile.status === 'ACTIVE' && profile.expiresAt > now ? profile.expiresAt : now
      const nextExpiry = addMonthsSafe(baseDate, rules.annualValidityMonths)

      const updated = await db.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM "AcademicResearcherProfile" WHERE id = ${profile.id} FOR UPDATE`
        const fresh = await tx.academicResearcherProfile.findUnique({ where: { id: profile.id } })
        if (!fresh || fresh.status !== profile.status || fresh.expiresAt.getTime() !== profile.expiresAt.getTime() || fresh.deletedAt) return null
        const res = await tx.academicResearcherProfile.update({
          where: { id: profile.id },
          data: {
            status: 'ACTIVE',
            expiresAt: nextExpiry,
            renewalReminder30dSentAt: null,
            renewalReminder7dSentAt: null,
            ...(profile.status === 'REVOKED' ? { revokedAt: null, revokedReason: null, revokedById: null } : {}),
          },
        })
        if (profile.certificateId) {
          await tx.certificate.update({
            where: { id: profile.certificateId },
            data: { valid: true, revokedAt: null, revokedReason: null, revokedById: null },
          })
        }
        return res
      })
      if (!updated) return decisionConflict()
      const wasRevoked = profile.status === 'REVOKED'
      await notify(
        profile.userId,
        'ACADEMIC_RESEARCH',
        wasRevoked ? 'تمت استعادة وتجديد اعتمادك كباحث أكاديمي' : 'تم تجديد اعتمادك السنوي كباحث أكاديمي',
        `تم تجديد اعتمادك كباحث أكاديمي حتى تاريخ ${nextExpiry.toISOString().slice(0, 10)}. السبب الموثّق: ${reason}`,
        '/?view=dashboard&tab=researcher',
      ).catch(() => {})
      await audit(
        actor,
        wasRevoked ? 'RESEARCHER_REINSTATED_AND_RENEWED' : 'RESEARCHER_ACCREDITATION_RENEWED',
        'AcademicResearcherProfile',
        profile.id,
        `${profile.fullName} — تجديد حتى ${nextExpiry.toISOString().slice(0, 10)} — السبب: ${reason}`,
      )
      return NextResponse.json({ ok: true, researcher: updated })
    }

    // 4) إلغاء اعتماد الباحث الأكاديمي مع سبب إلزامي
    if (action === 'REVOKE_RESEARCHER') {
      const researcherId = cleanText(body.researcherId, 80)
      const reason = cleanLongText(body.reason, 1000)
      if (!researcherId) return NextResponse.json({ error: 'معرّف الباحث مطلوب' }, { status: 400 })
      if (reason.length < 6) return NextResponse.json({ error: 'يجب ذكر سبب إلغاء الاعتماد (6 أحرف على الأقل)' }, { status: 400 })
      const profile = await db.academicResearcherProfile.findUnique({ where: { id: researcherId } })
      if (!profile) return NextResponse.json({ error: 'ملف الباحث غير موجود' }, { status: 404 })
      if (profile.status === 'DELETED') return NextResponse.json({ error: 'ملف الباحث محذوف بالفعل' }, { status: 409 })

      const now = new Date()
      const updated = await db.$transaction(async (tx) => {
        const res = await tx.academicResearcherProfile.update({
          where: { id: profile.id },
          data: { status: 'REVOKED', revokedAt: now, revokedReason: reason, revokedById: admin.id },
        })
        if (profile.certificateId) {
          await tx.certificate.update({
            where: { id: profile.certificateId },
            data: { valid: false, revokedAt: now, revokedReason: reason, revokedById: admin.id },
          })
        }
        return res
      })
      await notify(profile.userId, 'ACADEMIC_RESEARCH', 'تم إلغاء اعتمادك كباحث أكاديمي', `قررت الإدارة إلغاء اعتمادك كباحث أكاديمي. السبب: ${reason}`, '/?view=dashboard&tab=researcher').catch(() => {})
      await audit(actor, 'RESEARCHER_ACCREDITATION_REVOKED', 'AcademicResearcherProfile', profile.id, `${profile.fullName} — السبب: ${reason}`)
      return NextResponse.json({ ok: true, researcher: updated })
    }

    // 5) حذف ملف الباحث الأكاديمي مع سبب إلزامي (حذف آمن يحفظ سجل التدقيق والمدفوعات)
    if (action === 'DELETE_RESEARCHER') {
      const researcherId = cleanText(body.researcherId, 80)
      const reason = cleanLongText(body.reason, 1000)
      if (!researcherId) return NextResponse.json({ error: 'معرّف الباحث مطلوب' }, { status: 400 })
      if (reason.length < 6) return NextResponse.json({ error: 'يجب ذكر سبب الحذف (6 أحرف على الأقل)' }, { status: 400 })
      const profile = await db.academicResearcherProfile.findUnique({ where: { id: researcherId } })
      if (!profile) return NextResponse.json({ error: 'ملف الباحث غير موجود' }, { status: 404 })

      const now = new Date()
      const updated = await db.$transaction(async (tx) => {
        const res = await tx.academicResearcherProfile.update({
          where: { id: profile.id },
          data: {
            status: 'DELETED',
            deletedAt: now,
            deletedReason: reason,
            deletedById: admin.id,
            revokedAt: profile.revokedAt || now,
            revokedReason: profile.revokedReason || reason,
            revokedById: profile.revokedById || admin.id,
          },
        })
        if (profile.certificateId) {
          await tx.certificate.update({
            where: { id: profile.certificateId },
            data: { valid: false, revokedAt: now, revokedReason: `حُذف ملف الباحث: ${reason}`, revokedById: admin.id },
          })
        }
        // إخفاء البحوث المنشورة المرتبطة بهذا الملف المحذوف من الواجهة العامة مع حفظ السجلات
        await tx.academicResearchSubmission.updateMany({
          where: { researcherId: profile.id, status: { not: 'DELETED' } },
          data: { status: 'DELETED', deletedAt: now, deletedReason: `حُذف ملف الباحث: ${reason}`, deletedById: admin.id },
        })
        return res
      })
      await notify(profile.userId, 'ACADEMIC_RESEARCH', 'تم حذف ملف الباحث الأكاديمي', `حذفت الإدارة ملف الباحث الأكاديمي وأوقفت الاعتماد. السبب: ${reason}`, '/?view=dashboard&tab=researcher').catch(() => {})
      await audit(actor, 'RESEARCHER_PROFILE_DELETED', 'AcademicResearcherProfile', profile.id, `${profile.fullName} — السبب: ${reason}`)
      return NextResponse.json({ ok: true, researcher: updated })
    }

    // 6) اعتماد ونشر بحث علمي (سواء من مسار النشر المباشر أو بعد اكتمال تحكيم النسخة الحالية)
    if (action === 'APPROVE_PUBLISH_SUBMISSION') {
      const submissionId = cleanText(body.submissionId, 80)
      const adminNote = cleanLongText(body.adminNote, 1500)
      if (!submissionId) return NextResponse.json({ error: 'معرّف البحث مطلوب' }, { status: 400 })
      const rules = await getAcademicResearchRules(db)

      const publishResult = await db.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM "AcademicResearchSubmission" WHERE id = ${submissionId} FOR UPDATE`
        const submission = await tx.academicResearchSubmission.findUnique({
          where: { id: submissionId },
          include: {
            researcher: { select: { id: true, slug: true, fullName: true, status: true } },
            user: { select: { email: true, name: true } },
            reviewPayment: { select: { status: true } },
            assignments: {
              select: {
                id: true,
                status: true,
                verdict: true,
                reviewerId: true,
                rubricTotal: true,
                submissionRevision: true,
                reviewedFileKey: true,
              },
            },
          },
        })
        if (!submission || submission.status === 'DELETED') {
          return { error: 'البحث غير موجود', status: 404 as const }
        }
        if (submission.researcher.status === 'DELETED' || submission.researcher.status === 'REVOKED') {
          return { error: 'لا يمكن نشر بحث لباحث تم إلغاء اعتماده أو حذفه', status: 409 as const }
        }
        if ((body.revisionNumber != null && Number(body.revisionNumber) !== submission.revisionNumber) ||
            !['PUBLICATION', 'PEER_REVIEW'].includes(submission.track) ||
            (submission.track === 'PUBLICATION' && submission.status !== 'SUBMITTED')) {
          return { error: 'الحالة أو النسخة الحالية لا تسمح بالنشر', status: 409 as const }
        }
        if (submission.track === 'PUBLICATION' && (!submission.declaredPeerReviewed || !submission.committeeNames?.trim())) {
          return { error: 'يلزم إقرار التحكيم وأسماء لجنة التحكيم قبل نشر البحث', status: 400 as const }
        }
        if (submission.track === 'PEER_REVIEW') {
          const readiness = evaluatePeerReviewReadiness(submission, submission.assignments, rules.minReviewersForPublish, rules.reviewAcceptanceThreshold)
          if (!readiness.canPublish) {
            return {
              error: readiness.reason,
              code: readiness.code,
              peerReviewReadiness: readiness,
              status: 409 as const,
            }
          }
        }
        const now = new Date()
        const paperSerial = submission.paperSerial || await generateUniqueResearchPaperSerial(tx, now)
        const requestedIssueId = cleanText(body.journalIssueId, 80) || null
        let validIssueId: string | null | undefined = undefined
        if (requestedIssueId) {
          const existsIssue = await tx.academicJournalIssue.findUnique({ where: { id: requestedIssueId }, select: { id: true } })
          if (existsIssue) validIssueId = existsIssue.id
        }
        const updated = await tx.academicResearchSubmission.update({
          where: { id: submission.id },
          data: {
            status: 'PUBLISHED',
            publishedAt: submission.publishedAt || now,
            paperSerial,
            ...(validIssueId !== undefined ? { journalIssueId: validIssueId } : {}),
            adminNote: adminNote || submission.adminNote,
            decisionReason: adminNote || null,
          },
        })
        return { ok: true as const, submission, updated }
      })

      if ('error' in publishResult) {
        return NextResponse.json(
          {
            error: publishResult.error,
            ...('code' in publishResult ? { code: publishResult.code, peerReviewReadiness: publishResult.peerReviewReadiness } : {}),
          },
          { status: publishResult.status },
        )
      }

      const { submission, updated } = publishResult
      const publicPath = `/research/${encodeURIComponent(updated.paperSerial || submission.id)}`
      await notify(submission.userId, 'ACADEMIC_RESEARCH', 'تم اعتماد ونشر بحثك العلمي 🎉', `تم نشر بحثك «${submission.title}» برقم بحثي موثّق (${updated.paperSerial}) في قسم البحوث الأكاديمية وزاويتك البحثية العامة.`, '/?view=dashboard&tab=researcher').catch(() => {})
      if (submission.user.email) {
        await emailResearchSubmissionUpdate({
          to: submission.user.email,
          name: submission.researcher.fullName,
          paperTitle: submission.title,
          statusLabel: `معتمد ومنشور (${updated.paperSerial}) في قسم البحوث الأكاديمية`,
          note: adminNote || null,
          publicPath,
        }).catch(() => {})
      }
      await audit(actor, 'RESEARCH_SUBMISSION_PUBLISHED', 'AcademicResearchSubmission', submission.id, `${submission.title} (${submission.track} — النسخة #${submission.revisionNumber} — ${updated.paperSerial})`)
      return NextResponse.json({ ok: true, submission: updated })
    }

    // 6b) سحب نشر بحث علمي من العرض العام مع سبب إلزامي (دون حذف السجل أو التحكيم)
    if (action === 'UNPUBLISH_SUBMISSION') {
      const submissionId = cleanText(body.submissionId, 80)
      const reason = cleanLongText(body.reason, 1500)
      if (!submissionId) return NextResponse.json({ error: 'معرّف البحث مطلوب' }, { status: 400 })
      if (reason.length < 6) return NextResponse.json({ error: 'يجب ذكر سبب سحب النشر (6 أحرف على الأقل)' }, { status: 400 })
      const submission = await db.academicResearchSubmission.findUnique({
        where: { id: submissionId },
        include: { researcher: { select: { fullName: true } }, user: { select: { email: true } } },
      })
      if (!submission || submission.status === 'DELETED') return NextResponse.json({ error: 'البحث غير موجود' }, { status: 404 })
      if (submission.status !== 'PUBLISHED') {
        return NextResponse.json({ error: 'سحب النشر متاح فقط للبحوث المنشورة حالياً' }, { status: 409 })
      }
      const nextStatus = submission.track === 'PEER_REVIEW' ? 'IN_REVIEW' : 'SUBMITTED'
      const changed = await db.academicResearchSubmission.updateMany({
        where: { id: submission.id, status: 'PUBLISHED', revisionNumber: submission.revisionNumber, deletedAt: null },
        data: { status: nextStatus, decisionReason: reason, adminNote: reason },
      })
      if (!changed.count) return decisionConflict()
      const updated = await db.academicResearchSubmission.findUnique({ where: { id: submission.id } })
      if (!updated) return decisionConflict()
      await notify(
        submission.userId,
        'ACADEMIC_RESEARCH',
        'تم سحب نشر بحث علمي مؤقتاً للمراجعة',
        `سحبت الإدارة نشر البحث «${submission.title}» من العرض العام. السبب: ${reason}`,
        '/?view=dashboard&tab=researcher',
      ).catch(() => {})
      if (submission.user.email) {
        await emailResearchSubmissionUpdate({
          to: submission.user.email,
          name: submission.researcher.fullName,
          paperTitle: submission.title,
          statusLabel: 'تم سحب النشر مؤقتاً من العرض العام للمراجعة',
          note: reason,
        }).catch(() => {})
      }
      await audit(actor, 'RESEARCH_SUBMISSION_UNPUBLISHED', 'AcademicResearchSubmission', submission.id, `${submission.title} — السبب: ${reason}`)
      return NextResponse.json({ ok: true, submission: updated })
    }

    // 7) طلب تعديلات على البحث أو رفضه
    if (action === 'REQUEST_REVISIONS_SUBMISSION' || action === 'REJECT_SUBMISSION') {
      const submissionId = cleanText(body.submissionId, 80)
      const reason = cleanLongText(body.reason, 2000)
      if (!submissionId) return NextResponse.json({ error: 'معرّف البحث مطلوب' }, { status: 400 })
      if (reason.length < 6) return NextResponse.json({ error: 'يجب كتابة الملاحظات أو السبب بوضوح (6 أحرف على الأقل)' }, { status: 400 })
      const submission = await db.academicResearchSubmission.findUnique({
        where: { id: submissionId },
        include: { researcher: { select: { fullName: true } }, user: { select: { email: true } } },
      })
      if (!submission || submission.status === 'DELETED') return NextResponse.json({ error: 'البحث غير موجود' }, { status: 404 })

      const nextStatus = action === 'REQUEST_REVISIONS_SUBMISSION' ? 'REVISIONS_REQUIRED' : 'REJECTED'
      const statusLabel = nextStatus === 'REVISIONS_REQUIRED' ? 'مطلوب تعديلات على البحث' : 'تم رفض البحث'
      if (!['SUBMITTED', 'IN_REVIEW'].includes(submission.status) ||
          (body.revisionNumber != null && Number(body.revisionNumber) !== submission.revisionNumber)) return decisionConflict()
      const updated = await db.$transaction(async tx => {
        const changed = await tx.academicResearchSubmission.updateMany({
          where: { id: submission.id, status: submission.status, revisionNumber: submission.revisionNumber },
          data: { status: nextStatus, decisionReason: reason, adminNote: reason },
        })
        if (!changed.count) return null
        if (nextStatus === 'REJECTED') {
          await tx.academicResearchReviewAssignment.updateMany({
            where: { submissionId: submission.id, status: 'PENDING' }, data: { status: 'REVOKED' },
          })
        }
        return tx.academicResearchSubmission.findUnique({ where: { id: submission.id } })
      })
      if (!updated) return decisionConflict()
      await notify(submission.userId, 'ACADEMIC_RESEARCH', statusLabel, `البحث «${submission.title}»: ${reason}`, '/?view=dashboard&tab=researcher').catch(() => {})
      if (submission.user.email) {
        await emailResearchSubmissionUpdate({
          to: submission.user.email,
          name: submission.researcher.fullName,
          paperTitle: submission.title,
          statusLabel,
          note: reason,
        }).catch(() => {})
      }
      await audit(actor, `RESEARCH_SUBMISSION_${nextStatus}`, 'AcademicResearchSubmission', submission.id, `${submission.title} — ${reason}`)
      return NextResponse.json({ ok: true, submission: updated })
    }

    // 8) حذف بحث علمي بسبب إلزامي
    if (action === 'DELETE_SUBMISSION') {
      const submissionId = cleanText(body.submissionId, 80)
      const reason = cleanLongText(body.reason, 1000)
      if (!submissionId) return NextResponse.json({ error: 'معرّف البحث مطلوب' }, { status: 400 })
      if (reason.length < 6) return NextResponse.json({ error: 'يجب ذكر سبب حذف البحث (6 أحرف على الأقل)' }, { status: 400 })
      const submission = await db.academicResearchSubmission.findUnique({ where: { id: submissionId } })
      if (!submission) return NextResponse.json({ error: 'البحث غير موجود' }, { status: 404 })
      const updated = await db.academicResearchSubmission.update({
        where: { id: submission.id },
        data: { status: 'DELETED', deletedAt: new Date(), deletedReason: reason, deletedById: admin.id },
      })
      await audit(actor, 'RESEARCH_SUBMISSION_DELETED', 'AcademicResearchSubmission', submission.id, `${submission.title} — السبب: ${reason}`)
      return NextResponse.json({ ok: true, submission: updated })
    }

    // 9) إدارة دليل المحكّمين (إضافة / تعديل / تفعيل-إيقاف)
    if (action === 'CREATE_REVIEWER') {
      const name = cleanText(body.name, 140)
      const email = cleanText(body.email, 180).toLowerCase()
      const specialty = cleanText(body.specialty, 160) || null
      const institution = cleanText(body.institution, 180) || null
      const phone = cleanText(body.phone, 40) || null
      if (name.length < 2) return NextResponse.json({ error: 'اسم المحكّم مطلوب' }, { status: 400 })
      if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return NextResponse.json({ error: 'البريد الإلكتروني للمحكّم غير صالح' }, { status: 400 })

      const existing = await db.academicResearchReviewer.findUnique({ where: { email } })
      if (existing) return NextResponse.json({ error: 'يوجد محكّم مسجل بهذا البريد الإلكتروني مسبقاً' }, { status: 409 })
      const linkedUser = await db.user.findUnique({ where: { email }, select: { id: true } }).catch(() => null)
      const created = await db.academicResearchReviewer.create({
        data: { name, email, specialty, institution, phone, userId: linkedUser?.id || null, active: true },
      })
      await audit(actor, 'RESEARCH_REVIEWER_CREATED', 'AcademicResearchReviewer', created.id, `${name} <${email}>`)
      return NextResponse.json({ ok: true, reviewer: created }, { status: 201 })
    }

    if (action === 'TOGGLE_REVIEWER') {
      const reviewerId = cleanText(body.reviewerId, 80)
      const reviewer = await db.academicResearchReviewer.findUnique({ where: { id: reviewerId } })
      if (!reviewer) return NextResponse.json({ error: 'المحكّم غير موجود' }, { status: 404 })
      const updated = await db.academicResearchReviewer.update({
        where: { id: reviewer.id },
        data: { active: !reviewer.active },
      })
      await audit(actor, 'RESEARCH_REVIEWER_TOGGLED', 'AcademicResearchReviewer', reviewer.id, `${reviewer.name} — ${updated.active ? 'نشط' : 'موقوف'}`)
      return NextResponse.json({ ok: true, reviewer: updated })
    }

    // 10) تعيين محكّم أو أكثر للنسخة الحالية من البحث وإرسال رابط التحكيم بالبريد الإلكتروني فوراً
    if (action === 'ASSIGN_REVIEWERS') {
      const submissionId = cleanText(body.submissionId, 80)
      const reviewerIds: string[] = Array.isArray(body.reviewerIds)
        ? Array.from(new Set(body.reviewerIds.map((v: unknown) => cleanText(v, 80)).filter(Boolean)))
        : []
      const explicitExpiresDays = body.expiresDays !== undefined && body.expiresDays !== null && Number.isFinite(Number(body.expiresDays))
        ? Math.max(1, Math.min(90, Math.round(Number(body.expiresDays))))
        : null
      if (!submissionId) return NextResponse.json({ error: 'معرّف البحث مطلوب' }, { status: 400 })
      if (reviewerIds.length === 0) return NextResponse.json({ error: 'اختر محكّماً واحداً على الأقل' }, { status: 400 })

      const [reviewers, rules] = await Promise.all([
        db.academicResearchReviewer.findMany({ where: { id: { in: reviewerIds }, active: true } }),
        getAcademicResearchRules(db),
      ])
      if (reviewers.length !== reviewerIds.length) {
        return NextResponse.json({ error: 'أحد المحكّمين المختارين غير موجود أو موقوف؛ حدّث القائمة واختر محكّمين نشطين فقط', code: 'REVIEWER_NOT_ACTIVE' }, { status: 409 })
      }

      const txResult = await db.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM "AcademicResearchSubmission" WHERE id = ${submissionId} FOR UPDATE`
        const submission = await tx.academicResearchSubmission.findUnique({
          where: { id: submissionId },
          include: {
            reviewPayment: { select: { status: true } },
            user: { select: { id: true, email: true } },
            researcher: { select: { userId: true, admission: { select: { email: true } } } },
          },
        })
        if (!submission || submission.status === 'DELETED') {
          return { error: 'البحث غير موجود', status: 404 as const }
        }
        if (submission.track !== 'PEER_REVIEW') {
          return { error: 'تعيين المحكّمين مخصص لبحوث مسار التحكيم العلمي', status: 400 as const }
        }
        if (submission.status === 'PUBLISHED' || submission.status === 'REJECTED') {
          return { error: 'لا يمكن تعيين محكّمين لبحث منشور أو مرفوض', status: 409 as const }
        }
        if (submission.status === 'REVISIONS_REQUIRED') {
          return { error: 'البحث بانتظار رفع النسخة المعدّلة من الباحث أولاً قبل إرساله للتحكيم', status: 409 as const }
        }
        if (submission.reviewFeeCents > 0 && (!submission.reviewPayment || !['PAID', 'WAIVED'].includes(submission.reviewPayment.status))) {
          return { error: 'لا يمكن إرسال البحث للمحكّمين قبل سداد أو إعفاء رسوم التحكيم', status: 409 as const }
        }

        // منع تضارب المصالح: لا يجوز تعيين مؤلف البحث نفسه محكّماً على بحثه
        const authorEmails = [submission.user?.email, submission.researcher?.admission?.email]
        const conflicted = reviewers.find((rev) =>
          isReviewerConflictedWithAuthor(rev, { userId: submission.userId, emails: authorEmails }),
        )
        if (conflicted) {
          return {
            error: `تضارب مصالح: لا يمكن تعيين المحكّم «${conflicted.name}» لتحكيم بحث يخصه شخصياً`,
            code: 'CONFLICT_OF_INTEREST',
            status: 409 as const,
          }
        }

        // One person, one voice per version: a reviewer who already
        // submitted on this exact file is never re-assigned to it.
        const alreadySubmitted = await tx.academicResearchReviewAssignment.findFirst({
          where: {
            submissionId: submission.id,
            reviewerId: { in: reviewers.map((r) => r.id) },
            status: 'SUBMITTED',
            submissionRevision: submission.revisionNumber,
            reviewedFileKey: submission.fileKey,
          },
          select: { reviewerId: true },
        })
        if (alreadySubmitted) {
          const who = reviewers.find((r) => r.id === alreadySubmitted.reviewerId)
          return {
            error: `المحكّم «${who?.name || ''}» سلّم قراره على النسخة الحالية مسبقاً؛ لا يُعيَّن عليها ثانية ولا يُحسب مرتين`,
            code: 'ALREADY_REVIEWED_CURRENT_VERSION',
            status: 409 as const,
          }
        }

        const effectiveDays = explicitExpiresDays ?? (submission.reviewSpeed === 'FAST_TRACK' ? rules.fastTrackReviewDays : rules.standardReviewDays)
        const expiresAt = new Date(Date.now() + effectiveDays * 24 * 60 * 60 * 1000)

        const pendingCreated: Array<{
          id: string
          reviewerId: string
          reviewerName: string
          reviewerEmail: string
          reviewPath: string
          submissionRevision: number
        }> = []

        for (const reviewer of reviewers) {
          // إلغاء أي دعوة معلّقة سابقة لنفس المحكّم على نفس البحث لمنع تكرار الدعوات النشطة
          await tx.academicResearchReviewAssignment.updateMany({
            where: { submissionId: submission.id, reviewerId: reviewer.id, status: 'PENDING' },
            data: { status: 'SUPERSEDED' },
          })
          const { rawToken, tokenHash } = generateReviewToken()
          const reviewPath = `/research-review/${rawToken}`
          const assignment = await tx.academicResearchReviewAssignment.create({
            data: {
              submissionId: submission.id,
              reviewerId: reviewer.id,
              submissionRevision: submission.revisionNumber,
              reviewedFileKey: submission.fileKey,
              tokenHash,
              status: 'PENDING',
              expiresAt,
            },
          })
          pendingCreated.push({
            id: assignment.id,
            reviewerId: reviewer.id,
            reviewerName: reviewer.name,
            reviewerEmail: reviewer.email,
            reviewPath,
            submissionRevision: submission.revisionNumber,
          })
        }

        if (submission.status === 'SUBMITTED') {
          await tx.academicResearchSubmission.update({ where: { id: submission.id }, data: { status: 'IN_REVIEW' } })
        }

        return { ok: true as const, submission, pendingCreated, expiresAt }
      })

      if ('error' in txResult) {
        return NextResponse.json(
          { error: txResult.error, ...('code' in txResult && txResult.code ? { code: txResult.code } : {}) },
          { status: txResult.status },
        )
      }

      const { submission, pendingCreated, expiresAt } = txResult
      const createdAssignments: Array<{ id: string; reviewerId: string; reviewerName: string; reviewerEmail: string; reviewPath: string; submissionRevision: number; emailSent: boolean }> = []

      for (const item of pendingCreated) {
        let emailSent = false
        try {
          const res = await emailResearchReviewerInvited({
            to: item.reviewerEmail,
            reviewerName: item.reviewerName,
            paperTitle: submission.title,
            abstractText: submission.abstract,
            specialization: submission.specialization,
            reviewPath: item.reviewPath,
            expiresAt,
          })
          emailSent = Boolean(res)
        } catch (mailError) {
          console.warn('Reviewer invitation email failed:', mailError)
        }
        createdAssignments.push({ ...item, emailSent })
      }

      await audit(
        actor,
        'RESEARCH_REVIEWERS_ASSIGNED',
        'AcademicResearchSubmission',
        submission.id,
        `${submission.title} (النسخة #${submission.revisionNumber}) — تم تعيين ${createdAssignments.map((a) => a.reviewerName).join('، ')}`,
      )

      return NextResponse.json({ ok: true, assignments: createdAssignments, expiresAt }, { status: 201 })
    }

    if (action === 'REVOKE_REVIEW_ASSIGNMENT') {
      const assignmentId = cleanText(body.assignmentId, 80)
      if (!assignmentId) return NextResponse.json({ error: 'معرّف التكليف مطلوب' }, { status: 400 })
      const updated = await db.academicResearchReviewAssignment.updateMany({
        where: { id: assignmentId, status: 'PENDING' },
        data: { status: 'REVOKED' },
      })
      if (updated.count === 0) return NextResponse.json({ error: 'لا يمكن سحب هذا التكليف (مكتمل أو مسحوب مسبقاً)' }, { status: 409 })
      await audit(actor, 'RESEARCH_REVIEW_ASSIGNMENT_REVOKED', 'AcademicResearchReviewAssignment', assignmentId, 'سحب دعوة التحكيم')
      return NextResponse.json({ ok: true })
    }

    // 11) إدارة أعداد المجلة العلمية (المجلد / العدد) وربط البحوث المنشورة بها
    if (action === 'CREATE_JOURNAL_ISSUE') {
      const volumeNumber = Math.max(1, Math.min(999, Math.round(Number(body.volumeNumber || 0))))
      const issueNumber = Math.max(1, Math.min(999, Math.round(Number(body.issueNumber || 0))))
      const year = Math.max(2000, Math.min(2100, Math.round(Number(body.year || new Date().getUTCFullYear()))))
      const titleAr = cleanText(body.titleAr, 200)
      const titleEn = cleanText(body.titleEn, 200) || null
      const description = cleanLongText(body.description, 1500) || null
      const publishNow = body.publishNow === true || String(body.status || '').toUpperCase() === 'PUBLISHED'
      if (!volumeNumber || !issueNumber || titleAr.length < 3) {
        return NextResponse.json({ error: 'يرجى إدخال رقم المجلد، رقم العدد، وعنوان العدد' }, { status: 400 })
      }
      const dup = await db.academicJournalIssue.findUnique({ where: { volumeNumber_issueNumber: { volumeNumber, issueNumber } } })
      if (dup) return NextResponse.json({ error: `المجلد ${volumeNumber} — العدد ${issueNumber} موجود مسبقاً` }, { status: 409 })
      const created = await db.academicJournalIssue.create({
        data: {
          volumeNumber,
          issueNumber,
          year,
          titleAr,
          titleEn,
          description,
          status: publishNow ? 'PUBLISHED' : 'DRAFT',
          publishedAt: publishNow ? new Date() : null,
        },
      })
      await audit(actor, 'RESEARCH_JOURNAL_ISSUE_CREATED', 'AcademicJournalIssue', created.id, `المجلد ${volumeNumber} العدد ${issueNumber} (${year}) — ${titleAr}`)
      return NextResponse.json({ ok: true, issue: created }, { status: 201 })
    }

    if (action === 'TOGGLE_JOURNAL_ISSUE_STATUS') {
      const issueId = cleanText(body.issueId, 80)
      const issue = await db.academicJournalIssue.findUnique({ where: { id: issueId } })
      if (!issue) return NextResponse.json({ error: 'العدد غير موجود' }, { status: 404 })
      const nextStatus = issue.status === 'PUBLISHED' ? 'DRAFT' : 'PUBLISHED'
      const updated = await db.academicJournalIssue.update({
        where: { id: issue.id },
        data: { status: nextStatus, publishedAt: nextStatus === 'PUBLISHED' ? (issue.publishedAt || new Date()) : issue.publishedAt },
      })
      await audit(actor, 'RESEARCH_JOURNAL_ISSUE_UPDATED', 'AcademicJournalIssue', issue.id, `الحالة: ${nextStatus}`)
      return NextResponse.json({ ok: true, issue: updated })
    }

    if (action === 'ASSIGN_SUBMISSION_ISSUE') {
      const submissionId = cleanText(body.submissionId, 80)
      const journalIssueId = cleanText(body.journalIssueId, 80) || null
      if (!submissionId) return NextResponse.json({ error: 'معرّف البحث مطلوب' }, { status: 400 })
      const sub = await db.academicResearchSubmission.findUnique({ where: { id: submissionId } })
      if (!sub || sub.status === 'DELETED') return NextResponse.json({ error: 'البحث غير موجود' }, { status: 404 })
      if (journalIssueId) {
        const issue = await db.academicJournalIssue.findUnique({ where: { id: journalIssueId } })
        if (!issue) return NextResponse.json({ error: 'العدد المحدد غير موجود' }, { status: 404 })
      }
      const updated = await db.academicResearchSubmission.update({
        where: { id: sub.id },
        data: { journalIssueId },
      })
      await audit(actor, 'RESEARCH_SUBMISSION_ISSUE_ASSIGNED', 'AcademicResearchSubmission', sub.id, journalIssueId ? `ربط بالعدد ${journalIssueId}` : 'فك الربط عن العدد')
      return NextResponse.json({ ok: true, submission: updated })
    }

    // 12) الفحص المبدئي الذكي الحقيقي لمتن البحث عند الطلب فقط (يرفض حفظ نتائج مزيّفة عند تعذر القراءة أو استجابة الذكاء)
    if (action === 'AI_PRESCREEN_SUBMISSION') {
      const submissionId = cleanText(body.submissionId, 80)
      if (!submissionId) return NextResponse.json({ error: 'معرّف البحث مطلوب' }, { status: 400 })
      const [submission, activeReviewers] = await Promise.all([
        db.academicResearchSubmission.findUnique({
          where: { id: submissionId },
          include: {
            user: { select: { email: true } },
            researcher: { select: { admission: { select: { email: true } } } },
          },
        }),
        db.academicResearchReviewer.findMany({
          where: { active: true },
          select: { id: true, name: true, email: true, userId: true, specialty: true, institution: true },
          take: 50,
        }),
      ])
      if (!submission || submission.status === 'DELETED') return NextResponse.json({ error: 'البحث غير موجود' }, { status: 404 })
      if (!['SUBMITTED', 'IN_REVIEW', 'AWAITING_REVIEW_FEE'].includes(submission.status)) {
        return NextResponse.json({ error: 'الفحص الذكي متاح لبحث قيد المراجعة أو التحكيم فقط، لا لبحث منشور أو مرفوض أو بانتظار نسخة معدّلة', code: 'AI_SCREEN_STATE_CLOSED' }, { status: 409 })
      }
      const rules = await getAcademicResearchRules(db)
      const outcome = await runResearchAiPreScreen(submission, activeReviewers, {
        authorUserId: submission.userId,
        authorEmails: [submission.user?.email, submission.researcher?.admission?.email],
        acceptanceThreshold: rules.reviewAcceptanceThreshold,
      })
      if (!outcome.ok) {
        return NextResponse.json({ error: outcome.error, code: outcome.code }, { status: 422 })
      }
      // Conditional save under the row lock: if a newer version landed while
      // the provider was reading, this report is discarded, never attached
      // to a file it did not read.
      const saved = await db.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM "AcademicResearchSubmission" WHERE id = ${submission.id} FOR UPDATE`
        const changed = await tx.academicResearchSubmission.updateMany({
          where: {
            id: submission.id,
            revisionNumber: outcome.result.submissionRevision,
            fileKey: outcome.result.reviewedFileKey,
            status: { in: ['SUBMITTED', 'IN_REVIEW', 'AWAITING_REVIEW_FEE'] },
          },
          data: { aiPreScreenJson: JSON.stringify(outcome.result), aiPreScreenedAt: new Date() },
        })
        return changed.count > 0
      })
      if (!saved) {
        return NextResponse.json({ error: 'تغيّرت نسخة البحث أو حالته أثناء الفحص الذكي؛ رُمي التقرير حتى لا يُربط بملف لم يقرأه. أعد الفحص على النسخة الحالية.', code: 'AI_SCREEN_VERSION_CHANGED' }, { status: 409 })
      }
      await audit(
        actor,
        'RESEARCH_AI_PRESCREENED',
        'AcademicResearchSubmission',
        submission.id,
        `${submission.title} — درجة الجاهزية ${outcome.result.score}/100 (${outcome.result.manuscriptReader}: ${outcome.result.manuscriptWordCount} كلمة)`,
      )
      return NextResponse.json({ ok: true, aiPreScreen: outcome.result })
    }

    // 13) إعادة تفعيل / إصلاح الأثر بعد تسوية فاتورة باحث أو تحكيم أو تجديد (إجراء إصلاح آمن ومتكرر)
    if (action === 'RETRY_SETTLEMENT_ACTIVATION') {
      const paymentId = cleanText(body.paymentId, 80)
      if (!paymentId) return NextResponse.json({ error: 'معرّف الفاتورة مطلوب' }, { status: 400 })
      const retried = await retryResearcherPaymentSettlement(db, paymentId, actor)
      if (!retried.ok) {
        return NextResponse.json({ error: retried.error }, { status: retried.status })
      }
      await audit(actor, 'RESEARCHER_SETTLEMENT_RETRIED', 'Payment', paymentId, `${retried.kind} — ${retried.message}`)
      return NextResponse.json({ ok: true, kind: retried.kind, entityId: retried.entityId, changed: retried.changed, message: retried.message })
    }

    return NextResponse.json({ error: 'إجراء غير معروف' }, { status: 400 })
  } catch (error: any) {
    if (error?.message === 'UNAUTHORIZED') {
      return NextResponse.json({ error: 'صلاحيات الإدارة مطلوبة' }, { status: 403 })
    }
    console.error('admin academic-research POST error:', error)
    return NextResponse.json({ error: 'تعذر تنفيذ الإجراء المطلوب' }, { status: 500 })
  }
}
