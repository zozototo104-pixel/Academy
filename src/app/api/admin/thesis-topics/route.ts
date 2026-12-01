import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { requireAdmin } from '@/lib/auth'
import { audit, notify } from '@/lib/notify'
import { geminiCompleteJson } from '@/lib/gemini'
import { emailThesisTopicDecision } from '@/lib/mailer'
import { enforceApiRateLimit } from '@/lib/rate-limit'

export const runtime = 'nodejs'

function clean(value: unknown, max = 3000) {
  return String(value || '').replace(/\s+/g, ' ').trim().slice(0, max)
}

function parseAiJson(text: string) {
  const raw = String(text || '').trim()
  try { return JSON.parse(raw) } catch (error) { console.warn('Failed to parse thesis topic AI JSON directly; trying extracted JSON.', error) }
  const match = raw.match(/```(?:json)?\s*([\s\S]*?)```/i) || raw.match(/(\{[\s\S]*\}|\[[\s\S]*\])/)
  if (!match) return null
  try { return JSON.parse(match[1]) } catch (error) { console.warn('Failed to parse extracted thesis topic AI JSON.', error); return null }
}

async function serializeProgram(programId: string) {
  return db.program.findUnique({
    where: { id: programId },
    select: {
      id: true,
      titleAr: true,
      titleEn: true,
      category: true,
      description: true,
      admissionRules: true,
      units: { select: { title: true, objectives: true, summary: true }, orderBy: [{ semester: 'asc' }, { order: 'asc' }], take: 30 },
      books: { select: { title: true, author: true, description: true, semester: true }, orderBy: [{ semester: 'asc' }, { createdAt: 'asc' }], take: 20 },
      knowledgeItems: { select: { title: true, summary: true, keywords: true }, orderBy: [{ importance: 'desc' }], take: 40 },
    },
  })
}

export async function GET(req: NextRequest) {
  try {
    await requireAdmin()
    const programId = req.nextUrl.searchParams.get('programId') || undefined
    const [programs, topics, requests] = await Promise.all([
      db.program.findMany({ where: { active: true }, select: { id: true, titleAr: true, category: true }, orderBy: [{ category: 'asc' }, { order: 'asc' }, { titleAr: 'asc' }] }),
      db.thesisTopic.findMany({
        where: programId ? { programId } : undefined,
        include: { program: { select: { titleAr: true } }, proposedBy: { select: { name: true, email: true } }, reviewedBy: { select: { name: true } }, _count: { select: { requests: true } } },
        orderBy: [{ createdAt: 'desc' }],
        take: 200,
      }),
      db.thesisTopicRequest.findMany({
        where: programId ? { programId } : undefined,
        include: { program: { select: { titleAr: true } }, user: { select: { name: true, email: true } }, topic: { select: { title: true } }, admission: { select: { id: true, reference: true, status: true } } },
        orderBy: [{ createdAt: 'desc' }],
        take: 100,
      }),
    ])
    const unresolved = requests.filter(request => !request.admissionId)
    const admissions = unresolved.length ? await db.admissionApplication.findMany({
      where: { OR: unresolved.map(request => ({ userId: request.userId, programId: request.programId })) },
      select: { id: true, userId: true, programId: true, reference: true, status: true, createdAt: true },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    }) : []
    return NextResponse.json({ programs, topics, requests: requests.map(request => ({
      ...request,
      linkCandidates: request.admissionId ? [] : admissions.filter(admission => admission.userId === request.userId && admission.programId === request.programId),
    })) })
  } catch (e: any) {
    if (e?.message === 'UNAUTHORIZED') return NextResponse.json({ error: 'صلاحيات الإدارة مطلوبة' }, { status: 401 })
    console.error('admin thesis topics GET error:', e)
    return NextResponse.json({ error: 'تعذر تحميل عناوين بحث التخرج' }, { status: 500 })
  }
}

export async function POST(req: NextRequest) {
  try {
    const admin = await requireAdmin()
    const limited = enforceApiRateLimit(req, 'admin-thesis-topics', 10, 60 * 1000, admin.id)
    if (limited) return limited
    const body = await req.json()
    const action = String(body?.action || 'create')
    const programId = clean(body?.programId, 120)
    if (!programId) return NextResponse.json({ error: 'اختر البرنامج أولًا' }, { status: 400 })

    if (action === 'generate') {
      const program = await serializeProgram(programId)
      if (!program) return NextResponse.json({ error: 'البرنامج غير موجود' }, { status: 404 })
      const count = Math.max(3, Math.min(12, Number(body?.count || 6)))
      const prompt = `أنت لجنة أكاديمية. اقترح ${count} عناوين بحث تخرج مناسبة للبرنامج التالي. أعد JSON فقط بصيغة {"topics":[{"title":"...","description":"...","objectives":["..."],"methodology":"...","keywords":["..."]}]}.
البرنامج: ${program.titleAr}
الفئة: ${program.category}
الوصف: ${program.description}
الوحدات: ${program.units.map((u) => u.title).join(' | ')}
الكتب: ${program.books.map((b) => b.title).join(' | ')}
عناصر المعرفة: ${program.knowledgeItems.map((k) => k.title).join(' | ')}
الشروط: يجب أن تكون العناوين تطبيقية، قابلة للتنفيذ خلال مدة البرنامج، وغير عامة، ومناسبة لمستوى البرنامج.`
      const text = await geminiCompleteJson({
        system: 'أنت مساعد أكاديمي متخصص في اقتراح عناوين بحوث تخرج. أعد JSON صالحاً فقط دون شرح إضافي.',
        history: [{ role: 'user', text: prompt }],
        temperature: 0.45,
        maxOutputTokens: 3000,
        // Step 7i: explicit purpose so the auto ranking for GENERATION applies.
        purpose: 'GENERATION',
        taskType: 'THESIS_TOPICS',
      })
      const parsed = parseAiJson(text)
      const topics = Array.isArray(parsed?.topics) ? parsed.topics : Array.isArray(parsed) ? parsed : []
      const created: any[] = []
      for (const t of topics.slice(0, count)) {
        const title = clean(t?.title, 260)
        if (!title) continue
        created.push(await db.thesisTopic.create({
          data: {
            programId,
            title,
            description: clean(t?.description, 2000) || null,
            objectives: Array.isArray(t?.objectives) ? JSON.stringify(t.objectives.slice(0, 8)) : clean(t?.objectives, 1500) || null,
            methodology: clean(t?.methodology, 1500) || null,
            keywords: Array.isArray(t?.keywords) ? JSON.stringify(t.keywords.slice(0, 12)) : clean(t?.keywords, 800) || null,
            source: 'AI',
            status: 'NEEDS_REVIEW',
            proposedById: admin.id,
          },
        }))
      }
      await audit({ id: admin.id, name: admin.name }, 'GENERATE_THESIS_TOPICS', 'Program', programId, `توليد ${created.length} مقترح عنوان بحث تخرج`)
      return NextResponse.json({ ok: true, created })
    }

    const title = clean(body?.title, 260)
    if (!title) return NextResponse.json({ error: 'عنوان البحث مطلوب' }, { status: 400 })
    const topic = await db.thesisTopic.create({
      data: {
        programId,
        title,
        description: clean(body?.description, 2000) || null,
        objectives: clean(body?.objectives, 2000) || null,
        methodology: clean(body?.methodology, 1500) || null,
        keywords: clean(body?.keywords, 800) || null,
        source: 'ADMIN',
        status: body?.status || 'APPROVED',
        proposedById: admin.id,
        reviewedById: admin.id,
        reviewedAt: new Date(),
      },
    })
    await audit({ id: admin.id, name: admin.name }, 'CREATE_THESIS_TOPIC', 'ThesisTopic', topic.id, `إضافة عنوان بحث تخرج: ${title}`)
    return NextResponse.json({ ok: true, topic })
  } catch (e: any) {
    if (e?.message === 'UNAUTHORIZED') return NextResponse.json({ error: 'صلاحيات الإدارة مطلوبة' }, { status: 401 })
    console.error('admin thesis topics POST error:', e)
    return NextResponse.json({ error: e?.message || 'تعذر حفظ عناوين بحث التخرج' }, { status: 500 })
  }
}

export async function PATCH(req: NextRequest) {
  try {
    const admin = await requireAdmin()
    const body = await req.json()
    if (body?.action === 'LINK_ADMISSION') {
      const requestId = clean(body.requestId, 120)
      const admissionId = clean(body.admissionId, 120)
      const reason = clean(body.reason, 1500)
      if (!requestId || !admissionId || reason.length < 10) return NextResponse.json({ error: 'حدد التسجيل وأدخل سببًا موثقًا للربط' }, { status: 400 })
      const linked = await db.$transaction(async tx => {
        const locked = await tx.$queryRaw<Array<{ id: string }>>`SELECT "id" FROM "AdmissionApplication" WHERE "id" = ${admissionId} FOR UPDATE`
        if (locked.length !== 1) return false
        const [request, admission] = await Promise.all([
          tx.thesisTopicRequest.findUnique({ where: { id: requestId } }),
          tx.admissionApplication.findUnique({ where: { id: admissionId }, select: { id: true, userId: true, programId: true, reference: true } }),
        ])
        if (!request || request.admissionId !== null || !admission || admission.userId !== request.userId || admission.programId !== request.programId) return false
        const changed = await tx.thesisTopicRequest.updateMany({ where: { id: requestId, admissionId: null, userId: request.userId, programId: request.programId }, data: { admissionId } })
        if (changed.count !== 1) return false
        // The scope correction and audit must commit together. No previous
        // title, decision, score or file is edited by this operation.
        await tx.auditLog.create({ data: { actorId: admin.id, actorName: admin.name || 'الإدارة',
          action: 'LINK_THESIS_TOPIC_ADMISSION', entity: 'ThesisTopicRequest', entityId: requestId,
          details: 'التسجيل ' + admission.reference + ' (' + admissionId + '): ' + reason,
        } })
        return true
      })
      return linked ? NextResponse.json({ ok: true }) : NextResponse.json({ error: 'تعذر الربط: تحقق من تطابق الطالب والبرنامج وأن الطلب غير مربوط' }, { status: 409 })
    }
    if (body?.requestId) {
      const requestId = clean(body.requestId, 120)
      const status = clean(body.status, 40)
      const adminNote = clean(body.adminNote, 1500)
      const approvedTitle = clean(body.approvedTitle, 260)
      if (!['APPROVED', 'NEEDS_REVISION', 'REJECTED'].includes(status) ||
          (status !== 'APPROVED' && !adminNote) || (approvedTitle && (status !== 'APPROVED' || !adminNote))) {
        return NextResponse.json({ error: 'قرار العنوان غير صالح؛ يلزم سبب التعديل أو الرفض' }, { status: 400 })
      }
      const candidate = await db.thesisTopicRequest.findUnique({ where: { id: requestId } })
      if (!candidate) return NextResponse.json({ error: 'طلب العنوان غير موجود' }, { status: 404 })
      const outcome = await db.$transaction(async tx => {
        const admissions = await tx.admissionApplication.findMany({
          where: { userId: candidate.userId, programId: candidate.programId, status: { not: 'REJECTED' } },
          select: { id: true, status: true },
        })
        if (!candidate.admissionId || admissions.length !== 1 || admissions[0].id !== candidate.admissionId || !['SUPERVISOR_ASSIGNED', 'THESIS'].includes(admissions[0].status)) {
          return { error: 'لا يمكن مراجعة عنوان غير مربوط بتسجيل نشط وغير ملتبس' } as const
        }
        const admissionId = candidate.admissionId
        const locked = await tx.$queryRaw<Array<{ id: string }>>`SELECT "id" FROM "AdmissionApplication" WHERE "id" = ${admissionId} AND "userId" = ${candidate.userId} FOR UPDATE`
        if (locked.length !== 1) return { error: 'تغيّر التسجيل؛ أعد تحميل الطلب' } as const
        const currentAdmission = await tx.admissionApplication.findUnique({ where: { id: admissionId }, select: { userId: true, programId: true, status: true } })
        if (!currentAdmission || currentAdmission.userId !== candidate.userId || currentAdmission.programId !== candidate.programId || !['SUPERVISOR_ASSIGNED', 'THESIS'].includes(currentAdmission.status)) return { error: 'تغيّر نطاق التسجيل؛ أعد تحميل الطلب' } as const
        const enrollment = await tx.enrollment.findUnique({
          where: { userId_programId: { userId: candidate.userId, programId: candidate.programId } },
          select: { status: true },
        })
        if (enrollment?.status !== 'ACTIVE') return { error: 'التسجيل غير نشط' } as const
        const thesis = await tx.thesisSubmission.findFirst({
          where: { userId: candidate.userId, admissionId }, orderBy: { createdAt: 'desc' }, select: { id: true, status: true, title: true, fileStorageKey: true },
        })
        const titleChangeable = thesis && ['PLAN_SUBMITTED', 'PLAN_APPROVED', 'PLAN_NEEDS_REVISION', 'NEEDS_REVISION'].includes(thesis.status) && !thesis.fileStorageKey
        if (status === 'APPROVED' && thesis && !titleChangeable) {
          return { error: 'لا يمكن اعتماد تغيير العنوان بعد رفع الملف النهائي أو جدولة المناقشة' } as const
        }
        const unresolved = await tx.thesisTopicRequest.findFirst({ where: { userId: candidate.userId, programId: candidate.programId, admissionId: null }, select: { id: true } })
        if (unresolved) return { error: 'يجب ربط طلبات العنوان التاريخية أولًا' } as const
        const latest = await tx.thesisTopicRequest.findFirst({
          where: { userId: candidate.userId, programId: candidate.programId, admissionId },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        })
        if (!latest || latest.id !== requestId ||
            (latest.status !== 'PENDING' && !(latest.status === 'APPROVED' && status === 'NEEDS_REVISION'))) {
          return { error: 'لا يمكن تعديل طلب قديم أو محسوم؛ أعد تحميل الطلبات' } as const
        }
        if (latest.status === 'APPROVED' && thesis && !['PLAN_NEEDS_REVISION', 'NEEDS_REVISION'].includes(thesis.status)) {
          return { error: 'العنوان معتمد ضمن الخطة؛ افتح مراجعة الخطة أو انتظر طلب تغيير رسميًا' } as const
        }
        const now = new Date()
        const correction = status === 'APPROVED' && approvedTitle && approvedTitle !== latest.proposedTitle
        // Keep the student's original title in its original row. An admin
        // correction creates a new approved request with a documented reason.
        const updated = await tx.thesisTopicRequest.updateMany({
          where: { id: latest.id, admissionId, status: latest.status },
          data: { status: correction ? 'NEEDS_REVISION' : status, adminNote: adminNote || null, reviewedById: admin.id, reviewedAt: now },
        })
        if (updated.count !== 1) return { error: 'حُسم الطلب بالتزامن؛ أعد التحميل' } as const
        const reqItem = correction
          ? await tx.thesisTopicRequest.create({
              data: { userId: latest.userId, programId: latest.programId, admissionId, proposedTitle: approvedTitle, rationale: latest.rationale,
                status: 'APPROVED', adminNote, reviewedById: admin.id, reviewedAt: now },
              include: { user: { select: { name: true, email: true } } },
            })
          : await tx.thesisTopicRequest.findUniqueOrThrow({
              where: { id: latest.id }, include: { user: { select: { name: true, email: true } } },
            })
        if (status === 'APPROVED' && thesis && thesis.title !== reqItem.proposedTitle) {
          // Approval changes the authoritative title only after the request
          // decision. Reopen the plan so its methodology is approved again.
          const note = 'اعتماد تغيير عنوان البحث من «' + thesis.title + '» إلى «' + reqItem.proposedTitle + '». يجب إعادة تقديم الخطة.' + (adminNote ? ' ' + adminNote : '')
          const changed = await tx.thesisSubmission.updateMany({
            where: { id: thesis.id, userId: candidate.userId, admissionId, status: thesis.status, title: thesis.title, fileStorageKey: null },
            data: { title: reqItem.proposedTitle, status: 'PLAN_NEEDS_REVISION', reviewNote: note, reviewedAt: now },
          })
          if (changed.count !== 1) throw new Error('THESIS_TITLE_SCOPE_CONFLICT')
          await tx.thesisReviewNote.create({ data: {
            thesisId: thesis.id, stage: 'PLAN', action: 'APPROVE_TITLE_CHANGE', note,
            authorId: admin.id, authorName: admin.name || 'الإدارة', visibleToStudent: true,
          } })
        }
        return { request: reqItem, oldTitle: latest.proposedTitle } as const
      })
      if ('error' in outcome) return NextResponse.json({ error: outcome.error }, { status: 409 })
      const reqItem = outcome.request
      await audit({ id: admin.id, name: admin.name }, 'REVIEW_THESIS_TOPIC', 'ThesisTopicRequest', reqItem.id,
        `${status}: ${outcome.oldTitle} → ${reqItem.proposedTitle}. ${adminNote}`)
      await notify(reqItem.userId, 'THESIS', 'قرار عنوان بحث التخرج', `${reqItem.proposedTitle} — ${status === 'APPROVED' ? 'معتمد' : status === 'REJECTED' ? 'مرفوض' : 'يحتاج تعديلًا'}${adminNote ? ': ' + adminNote : ''}`, '/dashboard')
      if (reqItem.user?.email) {
        await emailThesisTopicDecision(reqItem.user.email, reqItem.user.name || 'الطالب',
          reqItem.proposedTitle, reqItem.status, reqItem.adminNote || undefined).catch(error => console.warn('Thesis topic decision email failed', error))
      }
      return NextResponse.json({ ok: true, request: reqItem })
    }
    const id = String(body?.id || '')
    if (!id) return NextResponse.json({ error: 'معرف العنوان مطلوب' }, { status: 400 })
    const topic = await db.thesisTopic.update({
      where: { id },
      data: {
        ...(body.title !== undefined ? { title: clean(body.title, 260) } : {}),
        ...(body.description !== undefined ? { description: clean(body.description, 2000) || null } : {}),
        ...(body.objectives !== undefined ? { objectives: clean(body.objectives, 2000) || null } : {}),
        ...(body.methodology !== undefined ? { methodology: clean(body.methodology, 1500) || null } : {}),
        ...(body.keywords !== undefined ? { keywords: clean(body.keywords, 800) || null } : {}),
        ...(body.status !== undefined ? { status: clean(body.status, 40), reviewedById: admin.id, reviewedAt: new Date() } : {}),
      },
    })
    return NextResponse.json({ ok: true, topic })
  } catch (e: any) {
    if (e?.message === 'UNAUTHORIZED') return NextResponse.json({ error: 'صلاحيات الإدارة مطلوبة' }, { status: 401 })
    if (e?.message === 'THESIS_TITLE_SCOPE_CONFLICT') return NextResponse.json({ error: 'تغيّرت الخطة أو رُفع الملف بالتزامن؛ أعد تحميل الطلب' }, { status: 409 })
    console.error('admin thesis topics PATCH error:', e)
    return NextResponse.json({ error: 'تعذر تحديث عنوان بحث التخرج' }, { status: 500 })
  }
}
