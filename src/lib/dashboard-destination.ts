const tabs = ['programs','supervision','lectures','guide','payments','deliverables','notifications','messages','thesis','transcript','certs','researcher']
const content = ['books','guides','units','assignments','exams']

export function dashboardDestination(search: string, pathname = "") {
  const query = new URLSearchParams(search)
  const tab = query.get('tab') || 'programs'
  const section = query.get('section') || ''
  if (!tabs.includes(tab)) return null
  if (tab !== 'programs') return {tab, section:'', content:''}
  if (content.includes(section)) return {tab, section:'content', content:section}
  if (section === 'schedule' || section === 'appeals') return {tab, section, content:''}
  return query.has('tab') || pathname.startsWith('/dashboard/program/') ? {tab, section:'', content:''} : null
}

// Re-align only during initial layout changes. Manual navigation always wins.
export function revealDashboardDestination(root: HTMLElement, section: string) {
  const panel = root.querySelector<HTMLElement>('[role="tabpanel"][data-state="active"]')
  if (!panel) return
  const target = (section === 'content' ? panel.querySelector<HTMLElement>('[role="tabpanel"][data-state="active"], [data-pending-study]') :
    section === 'schedule' ? panel.querySelector<HTMLElement>('[data-study-schedule]') :
    section === 'appeals' ? panel.querySelector<HTMLElement>('[data-grade-appeals]') : null) ?? panel
  let frame = 0
  const align = () => {
    cancelAnimationFrame(frame)
    frame = requestAnimationFrame(() => {
      if (!target.isConnected) return
      const header = document.querySelector<HTMLElement>('header.sticky')
      const offset = (header?.getBoundingClientRect().height ?? 0) + 12
      const top = target.getBoundingClientRect().top - offset
      if (Math.abs(top)>2) window.scrollBy({top,behavior:'instant'})
    })
  }
  const observer = new ResizeObserver(align)
  observer.observe(document.body)
  observer.observe(target)
  const events = ['pointerdown','wheel','keydown','touchstart']
  const stop = () => {
    cancelAnimationFrame(frame)
    observer.disconnect()
    window.clearTimeout(timer)
    events.forEach(event=>window.removeEventListener(event,stop))
  }
  const timer = window.setTimeout(stop,4000)
  events.forEach(event=>window.addEventListener(event,stop,{passive:true}))
  align()
  return stop
}
