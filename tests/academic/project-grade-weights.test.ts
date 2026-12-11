import { describe, expect, mock, test } from 'bun:test'
mock.module('@/lib/db', () => ({ db: {} }))
const { resolveGradeWeights } = await import('../../src/lib/final-grade')
const { declaredRequirements } = await import('../../src/lib/rules-snapshot')
const { gradingFormulaSignature } = await import('../../src/lib/program-tracks')

// The project (thesis + defense) weight comes from the admission rules when
// an approved formula exists, and from the category default otherwise.
// Haris's rule, 2026-12-07: no new weight is created — this test pins the
// rule that is already in effect so a later change cannot silently move it.
const approved = (formula: Array<{ key: string; label: string; weight: number }>) => ({
  academicProfile: {
    finalEvaluationFormula: formula,
    approvedFormulaSignature: gradingFormulaSignature(formula),
    approvedFormulaAt: '2026-01-01T00:00:00Z',
  },
})
const masters = (thesis: number, defense: number) => [
  { key: 'semester1_quizzes', label: 'اختبارات الفصل الأول القصيرة', weight: 10 },
  { key: 'semester1_exam', label: 'امتحان الفصل الأول', weight: 20 },
  { key: 'semester2_quizzes', label: 'اختبارات الفصل الثاني القصيرة', weight: 10 },
  { key: 'semester2_exam', label: 'امتحان الفصل الثاني', weight: 20 },
  { key: 'thesis', label: 'بحث التخرج المهني', weight: thesis },
  { key: 'defense', label: 'المناقشة النهائية', weight: defense },
]

describe('project weight comes from the admission rules (or the category default)', () => {
  test('MASTERS default: thesis 30, defense 20', () => {
    const r = resolveGradeWeights('MASTERS', null)
    expect(r.source).toBe('category_default')
    expect(r.weights.thesis).toBe(30)
    expect(r.weights.defense).toBe(20)
  })

  test('DOCTORATE default: thesis 40, defense 20', () => {
    const r = resolveGradeWeights('DOCTORATE', null)
    expect(r.source).toBe('category_default')
    expect(r.weights.thesis).toBe(40)
    expect(r.weights.defense).toBe(20)
  })

  test('DIPLOMA default has no project component at all', () => {
    const r = resolveGradeWeights('DIPLOMA', null)
    expect(r.source).toBe('category_default')
    expect(r.weights).toEqual({ quizzes: 20, assignments: 20, final_exam: 60 })
    expect('thesis' in r.weights).toBe(false)
    expect('defense' in r.weights).toBe(false)
  })

  test('an approved admission formula overrides the default (thesis 25, defense 15)', () => {
    const r = resolveGradeWeights('MASTERS', approved(masters(25, 15)))
    expect(r.source).toBe('academic_profile')
    expect(r.weights.thesis).toBe(25)
    expect(r.weights.defense).toBe(15)
    expect(r.weights.semester1_exam).toBe(20)
  })

  test('an approved formula may omit research: no thesis weight, no thesis requirement', () => {
    const formula = masters(0, 0).filter(f => f.key !== 'thesis' && f.key !== 'defense')
    // Rebalance the four exam/quiz keys to 100 so the formula is valid.
    formula[0].weight = 25; formula[1].weight = 25; formula[2].weight = 25; formula[3].weight = 25
    const r = resolveGradeWeights('MASTERS', approved(formula))
    expect(r.source).toBe('academic_profile')
    expect('thesis' in r.weights).toBe(false)
    expect(declaredRequirements('MASTERS', r.weights, 2).requiredComponents)
      .toEqual(['semester1_exam', 'semester2_exam'])
  })

  test('an unapproved formula falls back to the category default with a warning', () => {
    const rules: any = approved(masters(25, 15))
    rules.academicProfile.approvedFormulaSignature = 'tampered'
    const r = resolveGradeWeights('MASTERS', rules)
    expect(r.source).toBe('category_default')
    expect(r.warning).toBe('ASSESSMENT_FORMULA_AWAITING_APPROVAL')
    expect(r.weights.thesis).toBe(30)
    expect(r.weights.defense).toBe(20)
  })

  test('a formula that does not sum to 100 falls back with a warning', () => {
    const r = resolveGradeWeights('MASTERS', approved(masters(20, 15)))
    expect(r.source).toBe('category_default')
    expect(r.warning).toBe('ASSESSMENT_FORMULA_INVALID')
    expect(r.weights.thesis).toBe(30)
  })

  test('defense without thesis is invalid and falls back', () => {
    const formula = masters(0, 20).filter(f => f.key !== 'thesis')
    formula[0].weight = 20; formula[1].weight = 20; formula[2].weight = 20; formula[3].weight = 20
    const r = resolveGradeWeights('MASTERS', approved(formula))
    expect(r.source).toBe('category_default')
    expect(r.warning).toBe('ASSESSMENT_FORMULA_INVALID')
  })

  test('an unknown component key needs mapping and falls back', () => {
    const formula = [...masters(25, 15), { key: 'participation', label: 'مشاركة', weight: 5 }]
    const r = resolveGradeWeights('MASTERS', approved(formula))
    expect(r.source).toBe('category_default')
    expect(r.warning).toBe('ASSESSMENT_FORMULA_MAPPING_REQUIRED')
  })

  test('declared requirements list thesis and defense exactly when their weight is positive', () => {
    const mastersDefault = resolveGradeWeights('MASTERS', null).weights
    expect(declaredRequirements('MASTERS', mastersDefault, 2).requiredComponents)
      .toEqual(['semester1_exam', 'semester2_exam', 'thesis', 'defense'])
    const diplomaDefault = resolveGradeWeights('DIPLOMA', null).weights
    expect(declaredRequirements('DIPLOMA', diplomaDefault, 1).requiredComponents)
      .toEqual(['final_exam'])
  })
})
