import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'

const read = (path: string) => readFileSync(path, 'utf8')

describe('Stage 2 — Interactive Assignment Notebook & Submitted-vs-Pending Distinction', () => {
  test('StudyWorkspace distinguishes submitted vs pending assignments in the list and mounts NotebookDeskHeader', () => {
    const workspace = read('src/components/campus/StudyWorkspace.tsx')
    expect(workspace).toContain('assignmentStatusMeta')
    expect(workspace).toContain('NotebookDeskHeader')
    expect(workspace).toContain('data-assignment-status=')
    // NotebookDeskHeader already renders the single authoritative submission status pill
    // (تم التسليم / تم التقييم / مطلوب تعديل); the submission region must not duplicate it.
    expect(workspace).not.toContain(':"تم التسليم"')
  })

  test('assignmentStatusMeta classifies official assignment states strictly from server record', async () => {
    const { assignmentStatusMeta } = await import('../../src/components/campus/StudyNotebookDecor')
    const now = Date.parse('2027-01-15T12:00:00Z')

    expect(assignmentStatusMeta({ submission: { status: 'GRADED', score: 92, submittedAt: '2027-01-10T10:00:00Z' } }, now)).toMatchObject({
      code: 'graded',
      label: 'تم التقييم · 92',
    })
    expect(assignmentStatusMeta({ submission: { status: 'NEEDS_REVISION', submittedAt: '2027-01-10T10:00:00Z' } }, now)).toMatchObject({
      code: 'revision',
      label: 'مطلوب تعديل',
    })
    expect(assignmentStatusMeta({ submission: { status: 'SUBMITTED', fileName: 'hw.pdf', submittedAt: '2027-01-10T10:00:00Z' } }, now)).toMatchObject({
      code: 'submitted',
      label: 'تم التسليم',
    })
    expect(assignmentStatusMeta({ dueAt: '2027-01-10T10:00:00Z', status: 'PUBLISHED', draft: { scope: 's1' } }, now)).toMatchObject({
      code: 'pending',
      label: 'معلّق · لم يُسلَّم بعد',
    })
    expect(assignmentStatusMeta({ opensAt: '2027-01-20T10:00:00Z', dueAt: '2027-01-25T10:00:00Z', status: 'PUBLISHED', draft: { scope: 's2' } }, now)).toMatchObject({
      code: 'pending',
      label: 'معلّق · لم يُسلَّم بعد',
    })
    expect(assignmentStatusMeta({ opensAt: '2027-01-01T10:00:00Z', dueAt: '2027-01-25T10:00:00Z', status: 'DRAFT' }, now)).toMatchObject({
      code: 'unavailable',
      label: 'معلّق · راجع الإتاحة الرسمية',
    })
  })
})
