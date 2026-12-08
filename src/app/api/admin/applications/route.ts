import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { requireAdmin } from '@/lib/auth'
import { audit, notify } from '@/lib/notify'
import { nextCertSerial, nextContractNo, nextInvoiceNo, getSettings, getSettingNum } from '@/lib/settings'
import { adminPaginationMeta, cleanAdminQuery, parseAdminPagination } from '@/lib/admin-query'
import { randomBytes } from 'crypto'
import { createRepresentativeQrToken, hashRepresentativeVerifier, normalizeRepresentativeSlug } from '@/lib/academy-representatives'
import { emailAgentInvoice, emailRepresentativeOnboardingInvitation } from '@/lib/mailer'
import { accreditationHolderName } from '@/lib/accreditation-certificate'

const ACC_TYPE_LABEL: Record<string, string> = {
  COMPANY: 'اعتماد هيئة تدريبية (شركة/مؤسسة/مركز)',
  CONSULTANT: 'اعتماد مستشار دولي',
  TRAINER: 'اعتماد مدرب دولي معتمد',
  QUALITY: 'اعتماد الجودة',
}

async function uniqueRepresentativeSlug(base: string, existingId?: string) {
  const clean = normalizeRepresentativeSlug(base, 'academy-representative')
  for (let i = 0; i < 20; i += 1) {
    const slug = i === 0 ? clean : `${clean}-${i + 1}`
    const existing = await db.academyRepresentative.findUnique({ where: { slug }, select: { id: true } }).catch(() => null)
    if (!existing || existing.id === existingId) return slug
  }
  return `${clean}-${Date.now().toString(36)}`
}

function representativeOnboardingUrl(token: string) {
  const base = String(process.env.NEXT_PUBLIC_APP_URL || 'https://aactacademy.com').replace(/\/+$/, '')
  return `${base}/representatives/onboarding/${encodeURIComponent(token)}`
}

// GET /api/admin/applications — قائمة طلبات الوكالة والاعتماد
export async function GET(req: NextRequest) {
  try {
    await requireAdmin()
    const sp = req.nextUrl.searchParams
    const { page, pageSize, skip, take } = parseAdminPagination(sp, { pageSize: 10, maxPageSize: 100 })
    const search = cleanAdminQuery(sp.get('search'))
    const status = cleanAdminQuery(sp.get('status'))
    const kind = cleanAdminQuery(sp.get('kind'))
    const andFilters: any[] = []
    if (status && status !== 'ALL') {
      if (status === 'ACTIVE') andFilters.push({ status: { notIn: ['REJECTED', 'REVOKED'] } })
      else andFilters.push({ status })
    }
    if (kind && kind !== 'ALL') andFilters.push({ kind })
    if (search) {
      andFilters.push({
        OR: [
          { orgName: { contains: search, mode: 'insensitive' } },
          { repName: { contains: search, mode: 'insensitive' } },
          { email: { contains: search, mode: 'insensitive' } },
          { phone: { contains: search, mode: 'insensitive' } },
          { country: { contains: search, mode: 'insensitive' } },
          { territory: { contains: search, mode: 'insensitive' } },
          { contractNo: { contains: search, mode: 'insensitive' } },
        ],
      })
    }
    const where: any = andFilters.length ? { AND: andFilters } : {}

    const applications = await db.agentApplication.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      skip,
      take,
      include: {
        user: { select: { id: true, name: true, email: true, role: true } },
        revenueShares: { orderBy: { createdAt: 'desc' }, take: 20 },
        certificates: { orderBy: { issuedAt: 'desc' } },
        documents: { select: { id: true, docType: true, fileName: true, size: true, mimeType: true } },
      },
    })
    const total = await db.agentApplication.count({ where })
    // فواتير رسوم تقديم الاعتماد المرتبطة (ACCREDITATION_FEE)
    const agentIds = applications.map((a) => a.id)
    const fees = agentIds.length
      ? await db.payment.findMany({
          where: { agentId: { in: agentIds }, purpose: { in: ['ACCREDITATION_FEE', 'AGENCY_FEE'] } },
          select: { agentId: true, invoiceNo: true, amount: true, status: true },
        })
      : []
    // معالجة السجلات القديمة قبل إضافة userId: إذا كان بريد الطلب يطابق حساب إدارة/مشرف نعلّمه كطلب إداري/تجريبي.
    const emails = [...new Set(applications.map((a) => a.email).filter(Boolean))]
    const usersByEmail = emails.length
      ? await db.user.findMany({ where: { email: { in: emails } }, select: { id: true, name: true, email: true, role: true } })
      : []
    const userMap = new Map(usersByEmail.map((u) => [u.email, u]))
    const submitAudits = agentIds.length
      ? await db.auditLog.findMany({
          where: { entity: 'AgentApplication', entityId: { in: agentIds }, action: { in: ['AGENCY_SUBMITTED', 'ACCREDITATION_SUBMITTED'] } },
          orderBy: { createdAt: 'asc' },
          select: { entityId: true, actor: { select: { id: true, name: true, email: true, role: true } } },
        })
      : []
    const auditSubmitterMap = new Map(submitAudits.filter((a) => a.entityId && a.actor).map((a) => [a.entityId as string, a.actor!]))
    return NextResponse.json({
      total,
      pagination: adminPaginationMeta(page, pageSize, total),
      applications: applications.map((a) => {
        const submitter = a.user || userMap.get(a.email) || auditSubmitterMap.get(a.id) || null
        const submittedByStaff = !!submitter && ['ADMIN', 'SUPERVISOR'].includes(submitter.role)
        return {
          ...a,
          user: submitter,
          submittedByStaff,
          applicationFee: fees.find((f) => f.agentId === a.id) || null,
        }
      }),
    })
  } catch (e: any) {
    if (e?.message === 'UNAUTHORIZED') {
      return NextResponse.json({ error: 'صلاحيات الإدارة مطلوبة' }, { status: 403 })
    }
    return NextResponse.json({ error: 'خطأ في تحميل الطلبات' }, { status: 500 })
  }
}

// PATCH /api/admin/applications — تحديث حالة الطلب
// عند القبول: وكالة → بعد سداد رسوم التقديم، عقد سنة بعمولة من الإعدادات |
// اعتماد → بعد سداد رسوم التقديم، فاتورة رسوم فئة من الإعدادات فقط،
// والشهادة لا تُصدر إلا عند سداد فاتورة الفئة (إصدار تلقائي في تسوية
// الدفع) — إلا فئة الجودة بمبلغ 0 فشهادتها فورية لعدم وجود فاتورة.
export async function PATCH(req: NextRequest) {
  try {
    const admin = await requireAdmin()
    const { id, status, exclusive, revokedReason, revocationAcknowledged } = await req.json()
    if (!id || !['PENDING', 'APPROVED', 'REJECTED', 'REVOKED'].includes(status)) {
      return NextResponse.json({ error: 'بيانات غير صحيحة' }, { status: 400 })
    }
    const app = await db.agentApplication.findUnique({
      where: { id },
      include: { certificates: true }, // ضروري لحارس التكرار وتعطيل شهادة الاعتماد عند السحب
    })
    if (!app) return NextResponse.json({ error: 'الطلب غير موجود' }, { status: 404 })
    const submitter = app.userId
      ? await db.user.findUnique({ where: { id: app.userId }, select: { id: true, role: true, email: true } })
      : await db.user.findUnique({ where: { email: app.email }, select: { id: true, role: true, email: true } }).catch(() => null)
    const submitAudit = !submitter
      ? await db.auditLog.findFirst({
          where: { entity: 'AgentApplication', entityId: app.id, action: { in: ['AGENCY_SUBMITTED', 'ACCREDITATION_SUBMITTED'] } },
          orderBy: { createdAt: 'asc' },
          select: { actor: { select: { id: true, role: true, email: true } } },
        }).catch(() => null)
      : null
    const effectiveSubmitter = submitter || submitAudit?.actor || null
    const submittedByStaff = !!effectiveSubmitter && ['ADMIN', 'SUPERVISOR'].includes(effectiveSubmitter.role)
    if (submittedByStaff && status === 'APPROVED') {
      return NextResponse.json(
        { error: 'هذا الطلب مرتبط بحساب إدارة/مشرف، لذلك لا يمكن اعتماده كوكالة أو اعتماد رسمي. أنشئ حساب جهة/وكيل منفصل أو اطلب تقديمه كزائر، ثم أغلق هذا الطلب كتجريبي.' },
        { status: 400 }
      )
    }

    const data: any = { status }
    let contractNo: string | null = null
    let certSerial: string | null = null
    let categoryInvoice: { invoiceNo: string; amount: number } | null = null
    let revokedCertificates = 0
    let representativeOnboardingLink: string | null = null

    if (status === 'REVOKED') {
      if (app.status !== 'APPROVED') {
        return NextResponse.json({ error: 'لا يمكن سحب الاعتماد إلا من طلب مقبول/معتمد فعلياً' }, { status: 400 })
      }
      const reason = String(revokedReason || '').replace(/\s+/g, ' ').trim()
      if (reason.length < 25) {
        return NextResponse.json({ error: 'سبب إلغاء الاعتماد مطلوب ويجب أن يكون واضحاً ومفصلاً' }, { status: 400 })
      }
      if (!revocationAcknowledged) {
        return NextResponse.json({ error: 'يجب تأكيد أن الإلغاء مبني على مخالفة عقدية/مهنية موثقة وأن القرار قابل للمراجعة إدارياً' }, { status: 400 })
      }
      data.revokedAt = new Date()
      data.revokedReason = reason.slice(0, 1200)
      data.revokedById = admin.id
      revokedCertificates = await db.certificate.updateMany({
        where: { agentId: app.id, valid: true },
        data: { valid: false },
      }).then((r) => r.count)
    }

    if (status === 'APPROVED' && !app.contractNo && !app.certificates?.length) {
      if (app.kind === 'AGENCY') {
        // قاعدة رسمية: لا عقد وكالة قبل سداد رسوم تقديم الوكالة (من الإعدادات)
        const agencyFeePaid = await db.payment.findFirst({
          where: { agentId: app.id, purpose: 'AGENCY_FEE', status: 'PAID' },
        })
        if (!agencyFeePaid) {
          const agencyFee = await getSettingNum('FEE_AGENCY_APPLICATION')
          return NextResponse.json(
            { error: `لا يمكن إصدار عقد الوكالة قبل سداد صاحب الطلب رسوم التقديم (${agencyFee}$) — راجع تبويب الطلبات للحالة` },
            { status: 400 }
          )
        }
        // وفق عقد التمثيل والتفويض الدولي: مدة سنة قابلة للتجديد + عمولة من الإعدادات
        const settings = await getSettings()
        const start = new Date()
        const end = new Date(start)
        end.setFullYear(end.getFullYear() + 1)
        contractNo = await nextContractNo()
        data.contractNo = contractNo
        data.commissionRate = parseFloat(settings.AGENT_COMMISSION_RATE || '25')
        data.committeeFee = parseFloat(settings.COMMITTEE_MEMBER_FEE || '100')
        data.exclusive = exclusive ?? true
        data.startDate = start
        data.endDate = end
      } else {
        // قاعدة رسمية: لا قبول اعتماد قبل سداد رسوم تقديم الاعتماد (من الإعدادات)
        // أو إعفائها المعتمد — كما في بوابة قبول الطالب (PAID أو WAIVED).
        const feeSettled = await db.payment.findFirst({
          where: { agentId: app.id, purpose: 'ACCREDITATION_FEE', status: { in: ['PAID', 'WAIVED'] } },
        })
        if (!feeSettled) {
          const applicationFee = await getSettingNum('FEE_ACC_APPLICATION')
          return NextResponse.json(
            { error: `لا يمكن إصدار الاعتماد قبل سداد صاحب الطلب رسوم التقديم (${applicationFee}$) — راجع تبويب «طلبات الاعتماد» للحالة` },
            { status: 400 }
          )
        }
        // اعتماد: فاتورة رسوم الفئة من الإعدادات فقط — الشهادة لا تُصدر هنا،
        // بل تلقائياً عند سداد فاتورة الفئة (تسوية الدفع). فئة بمبلغ 0
        // (جودة افتراضياً) لا فاتورة لها فشهادتها فورية.
        const settings = await getSettings()
        const feeMap: Record<string, string> = {
          COMPANY: settings.FEE_ACC_COMPANY || '1000',
          CONSULTANT: settings.FEE_ACC_CONSULTANT || '350',
          TRAINER: settings.FEE_ACC_TRAINER || '200',
          QUALITY: settings.FEE_ACC_QUALITY || '0',
        }
        const amount = parseFloat(feeMap[app.accreditationType || ''] || '0')
        if (amount > 0) {
          const owner = await db.user.findUnique({ where: { email: app.email }, select: { id: true } })
          const categoryPayment = await db.payment.create({
            data: {
              agentId: app.id,
              userId: owner?.id || null,
              invoiceNo: await nextInvoiceNo(),
              purpose: 'ACCREDITATION',
              description: `رسوم ${ACC_TYPE_LABEL[app.accreditationType || '']} — ${app.orgName}`,
              amount,
              payerName: app.repName,
              payerEmail: app.email,
              payerCountry: app.country,
            },
          })
          categoryInvoice = { invoiceNo: categoryPayment.invoiceNo, amount }
          // إيميل فاتورة الفئة برابط الدفع — القبول وحده لا يكفي بلا تبليغ.
          await emailAgentInvoice(app.email, {
            name: app.repName,
            kind: 'ACCREDITATION',
            invoiceNo: categoryInvoice.invoiceNo,
            amount: categoryInvoice.amount,
            description: categoryPayment.description,
          }).catch(() => false)
        } else {
          certSerial = await nextCertSerial()
          await db.certificate.create({
            data: {
              serial: certSerial,
              qrToken: randomBytes(16).toString('hex'),
              type: 'ACCREDITATION',
              holderName: accreditationHolderName(app),
              program: ACC_TYPE_LABEL[app.accreditationType || ''] || 'اعتماد دولي',
              country: app.country,
              agentId: app.id,
            },
          })
        }
      }
    }

    const updated = await db.agentApplication.update({ where: { id }, data })

    if (status === 'APPROVED' && app.kind === 'AGENCY') {
      const existingRep = await db.academyRepresentative.findFirst({
        where: { sourceAgentApplicationId: app.id, deletedAt: null },
        orderBy: { createdAt: 'asc' },
        select: { id: true, slug: true, status: true, onboardingToken: true },
      }).catch(() => null)
      const onboardingToken = existingRep?.onboardingToken || `repr_on_${randomBytes(24).toString('base64url')}`
      const slug = existingRep?.slug || await uniqueRepresentativeSlug(`${app.repName}-${app.country}`, existingRep?.id)
      const representativeBaseData = {
        sourceAgentApplicationId: app.id,
        sourceUserId: effectiveSubmitter?.id || app.userId || null,
        status: existingRep?.status === 'ACTIVE' ? 'ACTIVE' : 'DRAFT',
        onboardingStatus: existingRep?.status === 'ACTIVE' ? 'APPROVED' : 'WAITING_PROFILE',
        onboardingToken,
        fullName: app.repName,
        displayTitle: `ممثل الأكاديمية في ${app.territory || app.country}`,
        country: app.country,
        region: app.territory || app.country,
        territory: app.territory,
        representativeRole: 'COUNTRY_REPRESENTATIVE',
        shortBio: app.experience ? String(app.experience).replace(/\s+/g, ' ').trim().slice(0, 650) : null,
        rawBio: app.experience || null,
        phone: app.phone,
        email: app.email,
        whatsapp: app.phone,
        verifyPhoneLast4Hash: hashRepresentativeVerifier(app.phone),
        verifyEmailLast4Hash: hashRepresentativeVerifier(app.email),
        updatedById: admin.id,
      }
      const representative = existingRep
        ? await db.academyRepresentative.update({
            where: { id: existingRep.id },
            data: { ...representativeBaseData, slug },
            select: { id: true, onboardingToken: true },
          })
        : await db.academyRepresentative.create({
            data: { ...representativeBaseData, slug, qrToken: createRepresentativeQrToken(), createdById: admin.id },
            select: { id: true, onboardingToken: true },
          })
      if (representative.onboardingToken && existingRep?.status !== 'ACTIVE') {
        representativeOnboardingLink = representativeOnboardingUrl(representative.onboardingToken)
        await emailRepresentativeOnboardingInvitation(app.email, {
          name: app.repName,
          country: app.country,
          territory: app.territory,
          contractNo: contractNo || app.contractNo,
          onboardingUrl: representativeOnboardingLink,
        }).catch(() => {})
      }
      await audit(admin, existingRep ? 'UPDATE_REPRESENTATIVE_FROM_AGENCY' : 'CREATE_REPRESENTATIVE_FROM_AGENCY', 'AcademyRepresentative', representative.id, `${app.repName} — ${app.country} — ${app.id}`)
    }

    if (status === 'REVOKED' && app.kind === 'AGENCY') {
      await db.academyRepresentative.updateMany({
        where: { sourceAgentApplicationId: app.id, deletedAt: null },
        data: { status: 'HIDDEN', onboardingStatus: 'ADMIN_CREATED', updatedById: admin.id },
      }).catch(() => {})
    }

    // إشعار صاحب الطلب إن كان مستخدماً مسجلاً بنفس البريد
    const owner = await db.user.findUnique({ where: { email: app.email } })
    if (owner) {
      if (status === 'APPROVED') {
        await notify(
          owner.id,
          'AGENT',
          app.kind === 'AGENCY' ? 'تم اعتماد وكالتك الدولية' : categoryInvoice ? 'تم قبول اعتمادك — بانتظار سداد رسوم الفئة' : 'تم إصدار شهادة اعتمادك',
          app.kind === 'AGENCY'
            ? `تم اعتماد وكالتك بنطاق ${app.territory || app.country}. رقم العقد ${contractNo} — العمولة ${updated.commissionRate ?? app.commissionRate}% ومستحقات اللجان ${updated.committeeFee ?? app.committeeFee}$ لكل بحث. ${representativeOnboardingLink ? `يرجى استكمال ملف ممثل الأكاديمية ورفع السيرة والصورة والملفات عبر الرابط: ${representativeOnboardingLink}` : 'راجع بوابة الوكيل.'}`
            : categoryInvoice
              ? `تم قبول اعتماد ${app.orgName}. سدد رسوم الفئة (${categoryInvoice.amount}$) — فاتورة ${categoryInvoice.invoiceNo} — لتُصدر شهادة الاعتماد تلقائياً بعد السداد.`
              : `تم إصدار شهادة الاعتماد رقم ${certSerial} باسم ${app.orgName}. راجع تبويب بوابتك أو صفحة التحقق.`,
          'agent'
        )
      } else if (status === 'REJECTED') {
        await notify(owner.id, 'AGENT', 'نتيجة طلبك', `نأسف — لم يُعتمد طلب ${app.kind === 'AGENCY' ? 'الوكالة' : 'الاعتماد'} المقدم باسم ${app.orgName}.`)
      } else if (status === 'REVOKED') {
        await notify(
          owner.id,
          'AGENT',
          app.kind === 'AGENCY' ? 'تم إلغاء الوكالة الدولية' : 'تم سحب الاعتماد',
          `تم إلغاء ${app.kind === 'AGENCY' ? 'الوكالة' : 'الاعتماد'} باسم ${app.orgName} وفق مراجعة إدارية بسبب: ${String(revokedReason || '').slice(0, 260)}. يمكنكم التواصل مع الإدارة لطلب مراجعة القرار.`,
          'agent'
        )
      }
    }

    const auditAction = status === 'APPROVED' ? 'APPROVE_AGENT' : status === 'REVOKED' ? 'REVOKE_AGENT_ACCREDITATION' : 'REJECT_AGENT'
    const auditDetails = status === 'REVOKED'
      ? `${app.orgName} — سحب اعتماد/وكالة — سبب: ${String(revokedReason || '').slice(0, 500)} — شهادات معطلة: ${revokedCertificates}`
      : `${app.orgName} — ${app.kind === 'AGENCY' ? `عقد ${contractNo}` : categoryInvoice ? `فاتورة فئة ${categoryInvoice.invoiceNo} (${categoryInvoice.amount}$)` : `شهادة ${certSerial}`}`
    await audit(admin, auditAction, 'AgentApplication', id, auditDetails)

    return NextResponse.json({ ok: true, application: updated, contractNo, certSerial, categoryInvoice, revokedCertificates })
  } catch (e: any) {
    if (e?.message === 'UNAUTHORIZED') {
      return NextResponse.json({ error: 'صلاحيات الإدارة مطلوبة' }, { status: 403 })
    }
    console.error('admin applications PATCH error:', e)
    return NextResponse.json({ error: 'خطأ في التحديث' }, { status: 500 })
  }
}
