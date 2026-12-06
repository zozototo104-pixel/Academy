// ربط المشرف الفردي بالطلب من مشرف الخطة المعتمدة — إصلاح الجذر (أ).
// القاعدة: مشرف الخطة هو المشرف البشري للطالب عند التفعيل، ما لم يكن
// للطلب مشرف مسمّى أصلًا أو قرار إداري صريح بالإشراف الذكي فقط
// (supervisorAt مضبوط + mode AI). مشرف الدفعة لا يُكتب على الطلب أبدًا:
// إضافي ومختلف بالقاعدة، ولا يمنح صلاحيات تصحيح أو ملفات طالب.

export const ADMISSION_SUPERVISOR_PLAN_DERIVED = 'ADMISSION_SUPERVISOR_PLAN_DERIVED'

type LinkingClient = {
  // قد يكون العميل مُحاكى بلا programLearningPlan (اختبارات التسوية)؛
  // غياب المندوب يعني لا اشتقاق، لا خطأ — والتفعيل يمضي كما اليوم.
  programLearningPlan?: {
    findUnique: (args: any) => Promise<{ status: string; supervisorId: string; supervisor: { role: string; status: string } | null } | null>
  }
  auditLog: {
    findFirst: (args: any) => Promise<{ action: string } | null>
  }
}

/** مشرف الخطة المعتمدة والنشط، أو null — لا تخمين أبدًا. */
export async function derivePlanSupervisorId(client: LinkingClient, programId: string | null | undefined): Promise<string | null> {
  if (!programId) return null
  const plan = await client.programLearningPlan?.findUnique({
    where: { programId },
    select: { status: true, supervisorId: true, supervisor: { select: { role: true, status: true } } },
  })
  if (!plan || plan.status !== 'APPROVED') return null
  if (plan.supervisor?.role !== 'SUPERVISOR' || plan.supervisor?.status !== 'ACTIVE') return null
  return plan.supervisorId
}

export type SupervisorProvenance = 'PLAN_DERIVED' | 'ADMIN_ASSIGNED' | null

/** أحدث مصدر لإشراف الطلب: اشتقاق من الخطة أم تعيين إداري صريح أم لا شيء. */
export async function latestSupervisorProvenance(client: LinkingClient, admissionId: string): Promise<SupervisorProvenance> {
  const row = await client.auditLog.findFirst({
    where: { entity: 'AdmissionApplication', entityId: admissionId, action: { in: [ADMISSION_SUPERVISOR_PLAN_DERIVED, 'ASSIGN_SUPERVISOR'] } },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    select: { action: true },
  })
  if (!row) return null
  return row.action === ADMISSION_SUPERVISOR_PLAN_DERIVED ? 'PLAN_DERIVED' : 'ADMIN_ASSIGNED'
}
