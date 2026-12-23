import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { getCurrentUser } from '@/lib/auth'
import { getSettingNum, nextInvoiceNo } from '@/lib/settings'
import { notify, audit } from '@/lib/notify'
import { emailAdmissionSubmitted, emailServiceRequestSubmitted } from '@/lib/mailer'
import { resolvePostReplacementAdmissionStatus, resolveProgramAdmissionDocumentRequirements } from '@/lib/admission-document-requirements'
import { verifyAdmissionUploadToken } from '@/lib/admission-upload-token'
import { admissionUploadAllowed, pendingAdmissionUploadDocuments } from '@/lib/admission-upload-recovery'
import { extractAdmissionDocumentReplacement, stripAdmissionDocumentReplacement } from '@/lib/admission-document-replacement'

export async function POST(req: NextRequest) {
  try {
    const body = await req.json().catch(() => ({}))
    const applicationId = String(body.applicationId || '').trim()
    const reference = String(body.reference || '').trim()
    const uploadToken = String(body.uploadToken || '').trim()
    if (!applicationId && !reference) {
      return NextResponse.json({ error: 'معرّف الطلب أو كود التتبع مطلوب لإكمال التقديم' }, { status: 400 })
    }

    const app = await db.admissionApplication.findFirst({
      where: applicationId ? { id: applicationId } : { reference },
      include: {
        programRef: { select: { id: true, titleAr: true, category: true, slug: true, registrationStatus: true, admissionRules: true } },
        files: { select: { id: true, docType: true, fileName: true, size: true, createdAt: true } },
        payments: { select: { id: true, invoiceNo: true, purpose: true, amount: true, status: true, description: true } },
        user: { select: { id: true, name: true, email: true, role: true } },
      },
    })
    if (!app) return NextResponse.json({ error: 'لم يتم العثور على طلب الالتحاق' }, { status: 404 })

    const me = await getCurrentUser()
    const tokenAllowed = !me && verifyAdmissionUploadToken(uploadToken, app)
    if (!admissionUploadAllowed(me, app, tokenAllowed)) {
      return NextResponse.json({ error: 'رابط إكمال التقديم غير صالح أو انتهت صلاحيته. أعد فتح نموذج التقديم وأرسل الطلب من جديد.' }, { status: 403 })
    }

    const isDocumentReplacement = app.status === 'DOCUMENTS_NEED_REPLACEMENT'
    const replacementRequest = isDocumentReplacement ? extractAdmissionDocumentReplacement(app.notes) : null
    if (!isDocumentReplacement && app.programRef?.registrationStatus && app.programRef.registrationStatus !== 'OPEN') {
      return NextResponse.json({ error: 'التسجيل في هذا البرنامج غير مفتوح حالياً. لا يمكن إكمال الطلب.', code: 'REGISTRATION_CLOSED' }, { status: 403 })
    }
    if (!['UPLOADING_DOCUMENTS', 'STAGED', 'PENDING', 'AWAITING_FEE', 'UNDER_REVIEW', 'DOCUMENTS_NEED_REPLACEMENT'].includes(app.status)) {
      return NextResponse.json({ error: 'لا يمكن إكمال هذا الطلب لأنه انتقل إلى مرحلة لاحقة' }, { status: 400 })
    }
    if (isDocumentReplacement && !replacementRequest) {
      return NextResponse.json({ error: 'طلب استبدال المرفقات غير مكتمل من جهة الإدارة. تواصل مع الإدارة لتجديد الطلب.' }, { status: 400 })
    }

    const docRequirements = resolveProgramAdmissionDocumentRequirements(app.programRef, (app.files || []).map((f) => f.docType))
    const isServiceRequest = docRequirements.isServiceRequest
    const requiredDocList = docRequirements.requiredDocs
    const missing = docRequirements.missingDocs

    if (missing.length > 0) {
      return NextResponse.json({
        error: isServiceRequest ? 'لا يمكن إكمال طلب الخدمة: مرفقات الخدمة المطلوبة غير مكتملة' : 'لا يمكن إكمال الطلب: المستندات المطلوبة غير مكتملة. ارفع المستندات الناقصة أولاً',
        missing: missing.map((m) => m.label),
      }, { status: 400 })
    }

    // The recovering client may have lost the response after the official
    // submission committed. Replaying that same submission must not send
    // another receipt/notification or create a second invoice.
    if (body.resume === true && app.status === 'AWAITING_FEE' && !isServiceRequest) {
      const existing = app.payments.find(p => p.purpose === 'APPLICATION_FEE')
      if (existing) return NextResponse.json({
        message: `طلبك (${app.reference}) مكتمل ومسجل بالفعل. تابع فاتورة رسوم التقديم الحالية.`,
        reference: app.reference,
        applicationFee: existing.amount,
        documentsCount: app.files.length,
        invoice: { invoiceNo: existing.invoiceNo, amount: existing.amount, purpose: existing.purpose, description: existing.description },
      })
    }

    // طلب قيد الدراسة أصلاً (طلب خدمة مُستلم، أو طلب دراسة رسوم تقديمه مسددة): إعادة الإنهاء
    // نجاح عديم الأثر — لا إعادة كتابة للحالة إلى AWAITING_FEE ولا فواتير أو رسائل تقديم مكررة.
    // (رمز الرفع صالح 24 ساعة وغير مرتبط بالحالة، فتكرار النداء به كان يرجع بالطلب الحي للخلف.)
    if (app.status === 'UNDER_REVIEW') {
      const settledFee = (app.payments || []).find((p) => p.purpose === 'APPLICATION_FEE') || null
      const feesSettled = isServiceRequest || Boolean(settledFee && ['PAID', 'WAIVED'].includes(settledFee.status))
      if (feesSettled) {
        return NextResponse.json({
          message: `طلبك (${app.reference}) مُستلم أصلاً وهو قيد دراسة الإدارة الآن — لا حاجة لإعادة إكمال التقديم.`,
          reference: app.reference,
          applicationFee: isServiceRequest ? 0 : (settledFee?.amount ?? 0),
          documentsCount: (app.files || []).length,
          invoice: settledFee ? {
            invoiceNo: settledFee.invoiceNo,
            amount: settledFee.amount,
            purpose: settledFee.purpose,
            description: settledFee.description,
          } : null,
        })
      }
      // رسوم تقديم غير مسددة رغم حالة قيد الدراسة (نقل يدوي): يكمل المسار العادي أدناه
      // ليعيد الطلب إلى مرحلة انتظار الرسوم ويُصدر فاتورتها إن لم توجد.
    }


    if (isDocumentReplacement && replacementRequest) {
      const staleOrMissing = pendingAdmissionUploadDocuments([], docRequirements.allKnownDocs, app.files || [], replacementRequest)
        .map(doc => doc.type)
      if (staleOrMissing.length > 0) {
        return NextResponse.json({
          error: 'لم يتم رفع كل المرفقات التي طلبت الإدارة استبدالها بعد.',
          missing: staleOrMissing,
        }, { status: 400 })
      }
    }

    const owner = app.user || (app.email ? await db.user.findUnique({ where: { email: app.email.trim().toLowerCase() } }) : null)
    const selectedTitle = app.programRef?.titleAr || app.program
    const nextStatus = isDocumentReplacement
      ? resolvePostReplacementAdmissionStatus(replacementRequest?.previousStatus, isServiceRequest)
      : (isServiceRequest ? 'UNDER_REVIEW' : 'AWAITING_FEE')
    const appFee = isServiceRequest ? 0 : await getSettingNum('FEE_APPLICATION')
    if (!isServiceRequest && appFee <= 0) {
      return NextResponse.json({ error: 'رسوم التقديم غير مضبوطة بقيمة صالحة أكبر من صفر.' }, { status: 500 })
    }

    const existingFee = app.payments.find((p) => p.purpose === 'APPLICATION_FEE') || null
    const feeInvoice = isServiceRequest ? null : (existingFee || await db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "AdmissionApplication" WHERE id = ${app.id} FOR UPDATE`
      const duplicate = await tx.payment.findFirst({ where: { admissionId: app.id, purpose: 'APPLICATION_FEE' } })
      if (duplicate) return duplicate
      return tx.payment.create({
        data: {
          admissionId: app.id,
          userId: owner?.id || null,
          invoiceNo: await nextInvoiceNo(),
          purpose: 'APPLICATION_FEE',
          description: `رسوم التقديم وحجز المقعد (غير مستردة) — ${selectedTitle}`,
          amount: appFee,
          payerName: app.fullName,
          payerEmail: app.email,
          payerCountry: app.country,
        },
      })
    }))

    const updateData: any = {
      status: nextStatus,
      documents: JSON.stringify((app.files || []).map((f) => f.docType)),
      userId: owner?.id || app.userId || null,
    }
    if (isDocumentReplacement) updateData.notes = stripAdmissionDocumentReplacement(app.notes)

    await db.admissionApplication.update({
      where: { id: app.id },
      data: updateData,
    })

    if (owner?.id) {
      await notify(
        owner.id,
        'ADMISSION',
        isDocumentReplacement
          ? 'تم استلام المرفقات المعدّلة'
          : isServiceRequest ? 'تم استلام طلب الخدمة — قيد دراسة الإدارة' : `تم استلام طلب الالتحاق — سدد رسوم التقديم (${appFee}$)`,
        isDocumentReplacement
          ? `تم استلام المرفقات المعدّلة لطلبك (${app.reference}) وإعادته إلى مرحلة المتابعة مع الإدارة.`
          : isServiceRequest
            ? `طلبك (${app.reference}) لخدمة «${selectedTitle}» وصل للإدارة مع ${(app.files || []).length} ملف/مرفق. ستصلك تعليمات المتابعة أو التسعير أو الموعد بعد المراجعة.`
            : `طلبك (${app.reference}) ببرنامج «${selectedTitle}» مكتمل بالبيانات والمستندات (${(app.files || []).length}/${requiredDocList.length}) والإقرار. سدد رسوم التقديم وحجز المقعد ${appFee}$ (غير مستردة) ليُحوَّل ملفك للإدارة للدراسة.`,
        'apply'
      )
    }

    if (!isDocumentReplacement) {
      if (app.programRef?.slug === 'academic-researcher-accreditation') {
        import('@/lib/mailer')
          .then((m) => m.emailResearcherApplicationReceived?.(app.email, app.fullName, app.reference, selectedTitle))
          .catch(() => {})
      } else if (isServiceRequest) {
        emailServiceRequestSubmitted(app.email, app.fullName, app.reference, selectedTitle).catch(() => {})
      } else {
        emailAdmissionSubmitted(app.email, app.fullName, app.reference, selectedTitle, appFee).catch(() => {})
      }
    }

    await audit(
      owner ? { id: owner.id, name: owner.name } : { name: app.fullName },
      isDocumentReplacement ? 'RESUBMIT_ADMISSION_DOCUMENTS' : isServiceRequest ? 'SUBMIT_SERVICE_REQUEST' : 'SUBMIT_ADMISSION',
      'AdmissionApplication',
      app.id,
      isDocumentReplacement
        ? `${app.reference} — استبدال مرفقات: ${replacementRequest?.docTypes.join(', ') || '—'} — عادت الحالة إلى ${nextStatus}`
        : isServiceRequest
          ? `${app.reference} — طلب خدمة: ${selectedTitle} — مرفقات: ${(app.files || []).length} + إقرار`
          : `${app.reference} — ${selectedTitle} — مستندات: ${(app.files || []).length}/${requiredDocList.length} + إقرار — فاتورة رسوم تقديم ${appFee}$`
    )

    return NextResponse.json({
      message: isDocumentReplacement
        ? `تم استلام المرفقات المعدّلة لطلبك ${app.reference} وإعادتها للإدارة للمراجعة.`
        : isServiceRequest
          ? `تم استلام طلب الخدمة! كود التتبع: ${app.reference} — ستقوم الإدارة بمراجعة الطلب وتحديد الخطوة التالية`
          : `تم استلام طلبك مع البيانات الكاملة والمستندات (${(app.files || []).length}/${requiredDocList.length}) والإقرار! كود تتبع طلبك: ${app.reference} — سدد رسوم التقديم (${appFee}$) ليُحوَّل ملفك للإدارة`,
      reference: app.reference,
      applicationFee: appFee,
      documentsCount: (app.files || []).length,
      invoice: feeInvoice ? {
        invoiceNo: feeInvoice.invoiceNo,
        amount: feeInvoice.amount,
        purpose: feeInvoice.purpose,
        description: feeInvoice.description,
      } : null,
    })
  } catch (e: any) {
    console.error('admissions finalize error:', e)
    return NextResponse.json({ error: 'تعذر إكمال تقديم الطلب، حاول مرة أخرى' }, { status: 500 })
  }
}
