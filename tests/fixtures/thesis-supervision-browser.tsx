import { createRoot } from 'react-dom/client'
import { ThesisSupervision } from '@/components/aact/ThesisSupervision'

const root = createRoot(document.getElementById('root')!)
if (window.location.pathname === '/student') {
  void import('@/components/aact/StudentThesisTab').then(({ StudentThesisTab }) => {
    root.render(<StudentThesisTab />)
  })
} else {
  root.render(<ThesisSupervision thesisId="fixture-research" reviewerWorkspace />)
}
