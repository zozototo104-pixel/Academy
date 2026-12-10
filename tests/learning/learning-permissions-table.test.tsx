import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { renderToStaticMarkup } from 'react-dom/server'
import { LEARNING_PERMISSIONS_MATRIX } from '@/lib/learning-permissions-matrix'
import { LearningPermissionsTable } from '@/components/aact/LearningPermissionsTable'
import { canActOnLearningPlan } from '@/lib/learning-plan-policy'
import { canActOnCohort } from '@/lib/learning-cohort-policy'
import { canManageMaterial } from '@/lib/learning-material-policy'
import { canReceiveAsLecturer } from '@/lib/learning-lecturer-policy'
import { canManageSession } from '@/lib/lectures/manage'

describe('three-role permissions reference table (axis 2.2)', () => {
  test('renders all three role columns and core role boundaries in read-only UI', () => {
    const html = renderToStaticMarkup(<LearningPermissionsTable />)
    expect(html).toContain('الإدارة')
    expect(html).toContain('المشرف الأكاديمي')
    expect(html).toContain('المحاضر')
    expect(html).toContain('مرجع قراءة فقط')
    expect(html).toContain('بلا مستندات دفع وبلا اعتماد مالي')
    expect(html).toContain('حالة الرسوم والمنحة وطلب التقسيط ضمن تكليفه')
    expect(html).toContain('بلا نشر تلقائي وبلا اعتماد كتب')
    expect(html).toContain('سحب التكليف ينهي الوصول فورًا')
    expect(html).toContain('لا يؤكّد محاضر في الدفعة حضور لقاء محاضر آخر')
    expect(html).toContain('md:hidden')
    expect(html).toContain('table-fixed')
    expect(html).not.toContain('min-w-[640px]')
  })

  test('stays aligned with docs/learning-permissions.md and workspace mount', () => {
    const doc = readFileSync('docs/learning-permissions.md', 'utf8')
    const workspace = readFileSync('src/components/aact/LearningPlansWorkspace.tsx', 'utf8')
    expect(workspace).toContain('<LearningPermissionsTable />')
    for (const row of LEARNING_PERMISSIONS_MATRIX) {
      expect(doc).toContain(row.capability)
      expect(doc).toContain(row.source)
    }
  })

  test('matches enforced server policy functions for key supervisor, admin, and lecturer gates', () => {
    const admin = { id: 'a1', name: 'Admin', role: 'ADMIN' }
    const supervisor = { id: 's1', name: 'Sup', role: 'SUPERVISOR' }
    const lecturer = { id: 'l1', name: 'Lec 1', role: 'SUPERVISOR' }
    const otherLecturer = { id: 'l2', name: 'Lec 2', role: 'SUPERVISOR' }
    const plan = {
      supervisorId: supervisor.id,
      status: 'SUBMITTED' as const,
      teachingMode: 'HYBRID' as const,
      contentPolicy: 'PROGRESSIVE' as const,
      startPolicy: 'MINIMUM' as const,
      minimumStudents: 5,
      maximumStudents: 20,
      plannedStartAt: null,
      outline: 'Plan',
      assessmentPlan: 'Existing engine',
    }
    expect(canActOnLearningPlan(admin, plan, 'approve')).toBe(true)
    expect(canActOnLearningPlan(supervisor, plan, 'approve')).toBe(false)
    expect(canActOnCohort(supervisor, supervisor.id, 'COLLECTING', 'recommend')).toBe(true)
    expect(canActOnCohort(supervisor, supervisor.id, 'RECOMMENDED', 'approve')).toBe(false)
    expect(canActOnCohort(admin, supervisor.id, 'RECOMMENDED', 'approve')).toBe(true)
    expect(canManageMaterial(supervisor, supervisor.id, 'CONFIRMED', 'release')).toBe(false)
    expect(canManageMaterial(admin, supervisor.id, 'CONFIRMED', 'release')).toBe(true)
    expect(canReceiveAsLecturer(lecturer, true, 'EXPECTED', 'receive')).toBe(true)
    expect(canReceiveAsLecturer(lecturer, false, 'EXPECTED', 'receive')).toBe(false)
    expect(canReceiveAsLecturer(lecturer, true, 'RECEIVED', 'confirm')).toBe(false)
    // Session attendance management follows the specific session lecturer (or series supervisor when unset).
    const series = { supervisorId: supervisor.id }
    expect(canManageSession(admin, { lecturerId: lecturer.id }, series)).toBe(true)
    expect(canManageSession(lecturer, { lecturerId: lecturer.id }, series)).toBe(true)
    expect(canManageSession(otherLecturer, { lecturerId: lecturer.id }, series)).toBe(false)
    expect(canManageSession(supervisor, { lecturerId: lecturer.id }, series)).toBe(false)
    expect(canManageSession(supervisor, { lecturerId: null }, series)).toBe(true)
  })
})
