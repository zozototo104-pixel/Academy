import React from 'react'
import { createRoot } from 'react-dom/client'
import { AdminAiMonitoring } from '@/components/aact/AdminAiMonitoring'
import { useAppStore } from '@/lib/store'

useAppStore.setState({ user: { id:'fixture-a', name:'Fixture A', email:'a@example.invalid', role:'ADMIN' }, authChecked:true })
const root = createRoot(document.getElementById('root')!)
root.render(<AdminAiMonitoring />)
Object.assign(window, { sweepFixture: {
  switchActor: () => useAppStore.setState({ user: { id:'fixture-b', name:'Fixture B', email:'b@example.invalid', role:'ADMIN' } }),
  unmount: () => root.unmount(),
} })
