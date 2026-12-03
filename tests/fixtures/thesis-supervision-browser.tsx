import { createRoot } from 'react-dom/client'
import { ThesisSupervision } from '@/components/aact/ThesisSupervision'

const root = createRoot(document.getElementById('root')!)
if (window.location.pathname.startsWith('/defense/')) {
  void import('@/components/aact/DefenseRoom').then(({ DefenseRoom }) => {
    root.render(<DefenseRoom mode={window.location.pathname.endsWith('/chair') ? 'committee' : 'student'}
      expectedSessionId="fixture-session"
      thesis={{ id: 'fixture-research', title: 'اختبار قاعة المناقشة', abstract: '', defenseDate: new Date().toISOString() }} />)
  })
} else if (window.location.pathname === '/student') {
  void import('@/components/aact/StudentThesisTab').then(({ StudentThesisTab }) => {
    root.render(<StudentThesisTab />)
  })
} else {
  root.render(<ThesisSupervision thesisId="fixture-research" reviewerWorkspace />)
}
