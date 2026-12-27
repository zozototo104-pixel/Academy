import { createRoot } from 'react-dom/client'
import { PaymentsTab } from '../../src/components/aact/DashboardExtras'

// The test supplies only an in-memory GET response; no real payment or auth.
createRoot(document.getElementById('root')!).render(<PaymentsTab campusCounter />)
