import { createRoot } from 'react-dom/client'
import { ThesisSupervision } from '@/components/aact/ThesisSupervision'

createRoot(document.getElementById('root')!).render(<ThesisSupervision thesisId="fixture-research" reviewerWorkspace />)
