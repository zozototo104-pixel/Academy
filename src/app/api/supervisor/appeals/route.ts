import { supervisorTargetFromParams, type SupervisorServiceTarget } from '@/lib/supervisor-service-target'
import { verifySupervisorServiceTarget } from '@/lib/campus-supervisor-service-target'
import { supervisorAppealScope } from '@/lib/supervisor-appeal-scope'
import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { resolveExamAppeal, type AttemptKind } from '@/lib/supervisor-grade-review'
import { requireSupervisor } from '@/lib/supervisor-scope'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

function clean(value: unknown, max = 100) {
  return String(value || '').replace(/\s+/g, ' ').trim().slice(0, max)
}

type AppealActor={id:string;role:string}
type AppealScope=Awaited<ReturnType<typeof supervisorAppealScope>>
function scopeKey(scope:AppealScope) {
  if(!scope)return 'none'
  if(!('OR'in scope)||!scope.OR)return 'admin'
  return JSON.stringify([...new Set(scope.OR.map(row=>JSON.stringify([row.userId,row.programId])))].sort())
}
async function ensureCurrentScope(actor:AppealActor,target:SupervisorServiceTarget|null,scope:AppealScope) {
  const current=await requireSupervisor().catch(()=>null)
  if(!current||current.id!==actor.id||current.role!==actor.role)return false
  if(target)return verifySupervisorServiceTarget(current,target)
  return scopeKey(await supervisorAppealScope(current))===scopeKey(scope)
}
const changedScope=(target:SupervisorServiceTarget|null)=>NextResponse.json({
  error:'تغيّر نطاق الإشراف؛ أعد تحميل الالتماسات',code:'SUPERVISOR_SCOPE_CHANGED',
},{status:target?403:503})

// Read-only reopening appeals, scoped to the student's CURRENT supervisor in
// the same programme. All decisions remain in /api/admin/reopen-appeals.
async function readReopenAppeals(actor: { id: string; role: string }, target: SupervisorServiceTarget | null = null) {
  const scope = target ? {OR:[{userId:target.studentId,programId:target.programId}]} : await supervisorAppealScope(actor)
  if(!scope)return await ensureCurrentScope(actor,target,scope)?NextResponse.json({appeals:[]}):changedScope(target)
  const appeals = await db.reopenAppeal.findMany({
    where: scope,
    orderBy: { createdAt: 'desc' },
    take: 100,
    select: {
      id: true, userId: true, programId: true, semester: true, unitId: true,
      reason: true, status: true, createdAt: true, decisionDeadline: true,
      decidedAt: true, decisionNote: true,
    },
  })
  const userIds = [...new Set(appeals.map((a) => a.userId))]
  const programIds = [...new Set(appeals.map((a) => a.programId))]
  const unitIds = [...new Set(appeals.map((a) => a.unitId).filter((id): id is string => Boolean(id)))]
  const [students, programs, units] = await Promise.all([
    userIds.length ? db.user.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true } }) : [],
    programIds.length ? db.program.findMany({ where: { id: { in: programIds } }, select: { id: true, titleAr: true, titleEn: true } }) : [],
    unitIds.length ? db.unit.findMany({ where: { id: { in: unitIds } }, select: { id: true, title: true } }) : [],
  ])
  const names = new Map<string, string>(students.map((row) => [row.id, row.name] as [string, string]))
  const titles = new Map<string, string>(programs.map((row) => [row.id, row.titleAr || row.titleEn || ''] as [string, string]))
  const unitTitles = new Map<string, string>(units.map((row) => [row.id, row.title] as [string, string]))
  if(!await ensureCurrentScope(actor,target,scope))return changedScope(target)
  return NextResponse.json({ actorId:actor.id, appeals: appeals.map((a) => ({
    ...a,
    studentName: names.get(a.userId) || 'طالب',
    programTitle: titles.get(a.programId) || 'برنامج',
    unitTitle: a.unitId ? unitTitles.get(a.unitId) || 'وحدة' : null,
  })) })
}

// GET /api/supervisor/appeals — التماسات مراجعة طلابه المعلّقة (وحدات + فصلي)
// ?view=reopen returns read-only reopening appeals for those same students.
export async function GET(req: NextRequest) {
  try {
    const actor = await requireSupervisor()
    const selected = supervisorTargetFromParams(req.nextUrl.searchParams)
    const target = selected.target
    if(selected.requested && (!target || !await verifySupervisorServiceTarget(actor,target))) return NextResponse.json({error:'الطالب والبرنامج غير متاحين ضمن نطاق إشرافك الحالي'}, {status:403})
    if (req?.nextUrl.searchParams.get('view') === 'reopen') return await readReopenAppeals(actor,target)
    // Administration must see pending appeals even for direct enrollments
    // without an admission application or an assigned supervisor. A
    // supervisor sees only pairs whose LATEST assignment is still theirs;
    // an older admission row must not resurrect a transferred student.
    const scope = target ? {OR:[{userId:target.studentId,programId:target.programId}]} : await supervisorAppealScope(actor)
    if(!scope)return await ensureCurrentScope(actor,target,scope)?NextResponse.json({actorId:actor.id,appeals:[]}):changedScope(target)
    const assignedPairs = actor.role === 'ADMIN' ? [] : (scope as { OR: Array<{ userId: string; programId: string }> }).OR
    const unitScope = actor.role === 'ADMIN'
      ? {}
      : { OR: assignedPairs.map((p) => ({ userId: p.userId!, exam: { unit: { programId: p.programId! } } })) }
    const programScope = actor.role === 'ADMIN'
      ? {}
      : { OR: assignedPairs.map((p) => ({ userId: p.userId!, exam: { programId: p.programId! } })) }
    const dbAny = db as any
    const [unitAppeals, programAppeals] = await Promise.all([
      dbAny.examAttempt.findMany({
        where: { ...unitScope, appealStatus: 'PENDING' },
        orderBy: { appealedAt: 'asc' },
        take: 100,
        select: {
          id: true, score: true, passed: true, appealReason: true, appealedAt: true, submittedAt: true,
          user: { select: { id: true, name: true, email: true } },
          exam: { select: { id: true, title: true, passScore: true, unit: { select: { title: true, programId:true, program: { select: { titleAr: true } } } } } },
        },
      }),
      dbAny.programExamAttempt.findMany({
        where: { ...programScope, appealStatus: 'PENDING' },
        orderBy: { appealedAt: 'asc' },
        take: 100,
        select: {
          id: true, score: true, finalScore: true, passed: true, appealReason: true, appealedAt: true, submittedAt: true,
          user: { select: { id: true, name: true, email: true } },
          exam: { select: { id: true, title: true, passScore: true, programId:true, program: { select: { titleAr: true } } } },
        },
      }),
    ])
    const appeals = [
      ...unitAppeals.map((a: any) => ({ type: 'UNIT', id: a.id, score: a.score, finalScore: null, passed: a.passed, appealReason: a.appealReason, appealedAt: a.appealedAt, student: a.user, exam: { id: a.exam.id, title: a.exam.title, passScore: a.exam.passScore, programId: a.exam.unit.programId, programTitle: a.exam.unit.program.titleAr, unitTitle: a.exam.unit.title } })),
      ...programAppeals.map((a: any) => ({ type: 'PROGRAM', id: a.id, score: a.score, finalScore: a.finalScore, passed: a.passed, appealReason: a.appealReason, appealedAt: a.appealedAt, student: a.user, exam: { id: a.exam.id, title: a.exam.title, passScore: a.exam.passScore, programId: a.exam.programId, programTitle: a.exam.program.titleAr, unitTitle: null } })),
    ].sort((a, b) => new Date(a.appealedAt || 0).getTime() - new Date(b.appealedAt || 0).getTime())
    if(!await ensureCurrentScope(actor,target,scope))return changedScope(target)
    return NextResponse.json({ actorId:actor.id, appeals })
  } catch (e: any) {
    if (e?.message === 'UNAUTHORIZED') return NextResponse.json({ error: 'هذه الصفحة مخصصة للمشرفين والإدارة' }, { status: 403 })
    console.error('supervisor appeals GET error:', e)
    return NextResponse.json({ error: 'تعذر تحميل الالتماسات' }, { status: 500 })
  }
}

// PATCH /api/supervisor/appeals — البتّ في التماس طالب معيّن عليه
export async function PATCH(req: NextRequest) {
  try {
    const actor = await requireSupervisor()
    const body = await req.json().catch(() => ({}))
    const type = clean(body?.type, 20).toUpperCase() as AttemptKind
    const attemptId = clean(body?.attemptId, 100)
    const action = clean(body?.action, 20).toUpperCase()
    if (type !== 'UNIT' && type !== 'PROGRAM') return NextResponse.json({ error: 'نوع المحاولة غير صالح' }, { status: 400 })
    if (!attemptId) return NextResponse.json({ error: 'معرف المحاولة مطلوب' }, { status: 400 })
    if (action !== 'APPROVE' && action !== 'REJECT') return NextResponse.json({ error: 'قرار الالتماس غير صالح' }, { status: 400 })

    // No separate pre-check: resolveExamAppeal re-verifies the latest
    // assignment locked inside the decision transaction itself.
    const result = await resolveExamAppeal(actor, type, attemptId, action, String(body?.response || ''), body?.finalScore)
    return NextResponse.json({ ok: true, ...result })
  } catch (e: any) {
    if (e?.message === 'UNAUTHORIZED') return NextResponse.json({ error: 'هذه الصفحة مخصصة للمشرفين والإدارة' }, { status: 403 })
    if (e?.userMessage) return NextResponse.json({ error: e.userMessage }, { status: e.status || 400 })
    console.error('supervisor appeals PATCH error:', e)
    return NextResponse.json({ error: 'تعذر البت في الالتماس' }, { status: 500 })
  }
}
