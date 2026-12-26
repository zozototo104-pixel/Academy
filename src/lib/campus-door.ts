import type { CampusContext, CampusProgram } from './campus-context'

// The reception, door and desk reply must offer the same official next step.
export function restrictedCampusAccount(account: Pick<CampusContext, 'role' | 'name'> | null | undefined) {
  if (account?.role === 'DISABLED') return {
    intent: 'disabled', message: 'حسابك موقوف. راجع الإدارة لمعرفة السبب.',
    label: 'تواصل مع الإدارة', href: '/contact',
  } as const
  if (account?.role === 'UNVERIFIED') return {
    intent: 'verify-email', message: (account.name ? 'أهلًا ' + account.name + '، ' : '') +
      'أكّد بريد حسابك لإظهار السجلات الشخصية.',
    label: 'متابعة الحساب', href: '/dashboard',
  } as const
  return null
}

export function paymentReview(cards: CampusContext['cards'], programId: string) {
  const bills = cards.filter(c=>c.programId===programId && c.label==='مراجعة الفاتورة')
  if (!bills.some(c=>c.proofPending)) return null
  return bills.every(c=>c.proofPending)
    ? 'إثبات الدفع قيد مراجعة الإدارة. انتظر التأكيد ولا تكرر التحويل.'
    : 'يوجد إثبات قيد المراجعة وفواتير أخرى مفتوحة. راجع حالة كل فاتورة.'
}

export function campusDoor(id: string, account: CampusContext, p?: CampusProgram) {
  const allow = { access: 'enter' as const }
  const hide = { access: 'hidden' as const }
  const deny = (message: string, label: string, href: string) => ({ access: 'door' as const, message, label, href })
  const alumni = id === 'graduation' || id === 'alumni'
  const social = ['international', 'lounge', 'career'].includes(id)
  const restriction = restrictedCampusAccount(account)
  if (restriction) return restriction.intent === 'disabled' && social ? hide :
    deny(restriction.message, restriction.label, restriction.href)
  if (account.admin) return ['practice','meetings'].includes(id)
    ? deny('متابعة الإدارة متاحة من لوحة المقر.', 'متابعة المقر', '/admin?tab=campus') : allow
  if (account.role === 'SUPERVISOR') return alumni || id === 'practice'
    ? deny(account.staffFacts?.academic ?? account.staffSummary ?? 'تابع طلابك من بوابة الإشراف.', 'طلابي', '/supervisor') : allow
  if (!p) {
    if (id === 'meetings' || id === 'study-hall') return hide
    if (alumni) return deny('هذه القاعة لخريجي الأكاديمية.', 'تحقق من شهادة', '/verify')
    if (id === 'research-centre') return deny('يمكنك تصفح الأبحاث المنشورة.', 'المكتبة', '/campus')
    const description:Record<string,string> = {
      practice:'قاعة التدريب مخصصة لتطبيق دروس البرنامج.',
      'lecture-hall':'هنا لقاءات الدفعات والتسجيلات المنشورة لطلاب المحاضر البشري.',
      career:'يساعدك الإرشاد المهني في ربط تخصصك بخطواتك المهنية.',
      lounge:'هنا إعلانات الطلاب وأنشطتهم الاجتماعية.',
      international:'هنا فعاليات العلاقات الدولية والشراكات المنشورة.',
    }
    return deny([description[id],'تفتح القاعة بعد تفعيل التسجيل في البرنامج.'].filter(Boolean).join(' '), 'البرامج والقبول', '/apply')
  }
  const name = '«' + p.title + '»'
  const cards = account.cards.filter(c => c.programId === p.id)
  const progress = cards.find(c => c.label === 'تقدّمي في الوحدات')
  const dashboard = '/dashboard/program/' + encodeURIComponent(p.id)
  if (p.state === 'EXPIRED') return deny('انتهت مدة ' + name + '. راجع خيارات التجديد.', 'التجديد', dashboard)
  if (p.applicantOnly) {
    if (p.state === 'waiting' && social) return allow
    if (id === 'meetings' && p.state !== 'waiting') return hide
    const waiting = p.state === 'waiting'
    const card = cards.find(c => waiting ? c.label.startsWith('التحويل مجانًا') :
      p.state === 'unpaid' ? c.label === 'مراجعة الفاتورة' : c.label === 'تتبّع الطلب')
    const track = cards.find(c=>c.label==='تتبّع الطلب')
    if(waiting && !card) return deny(name+' · بانتظار التجهيز أو إطلاق الدفعة. لا يظهر خيار تحويل متاح الآن.',track?.label ?? 'تتبّع الطلب',track?.href ?? '/apply?tab=track')
    return deny(name + ' · ' + (p.note ?? (p.state === 'rejected' ? 'طلبك غير مقبول لهذا البرنامج. راجع حالة الطلب أو تواصل مع الإدارة.'
      : waiting ? 'المسار البشري بانتظار التجهيز أو إطلاق الدفعة، ويمكنك مراجعة التحويل المجاني للدراسة الذاتية قبل الإطلاق'
      : p.state === 'unpaid'
      ? paymentReview(cards,p.id) ?? 'استكمل الدفع والقبول أولًا' : 'طلب القبول قيد الدراسة')), card?.label ?? 'لوحتي', card?.href ?? '/dashboard')
  }
  if (social || id === 'research-centre') return allow
  if (p.state === 'GRADUATED') return alumni ? allow : deny('أنت تخرجت وتم إنهاء برنامجك ' + name +
    (id === 'study-hall' ? '، ولا يوجد نشاط لك لمتابعة قراءة الوحدات أو حل الامتحانات والواجبات.' :
      id === 'meetings' ? ' وانتهى الإشراف.' : ' ولا توجد أنشطة قادمة لهذا التسجيل.'),
    'الانتقال لقاعة الخريجين', '/campus/graduation')
  if (alumni) return deny('هاي للخريجين وانت لم ينتهِ برنامجك ' + name + ' بعد. ' +
    (progress?.detail ?? 'راجع حالة الإتمام في برنامجك.'), 'فتح البرنامج', dashboard)
  if (id === 'meetings' && !p.humanSupervisor) return deny('لا يظهر مشرف بشري معيّن لبرنامج ' + name, 'الإشراف', dashboard + '?tab=supervision')
  if (id === 'lecture-hall' && (!p.lectures || (p.studyMode !== 'HUMAN_LECTURER' && !(p.studyMode == null && p.state === 'active'))))
    return deny(name + (p.studyMode === 'AI_SELF_STUDY' ? ' بنمط الدراسة الذاتية.' : ' لا تظهر محاضرات مفعّلة لهذا التسجيل.'), 'فتح البرنامج', dashboard)
  if (id === 'study-hall' && !p.study) return deny(p.note ?? 'لا يوجد نشاط دراسة متاح في ' + name, 'فتح البرنامج', dashboard)
  return allow
}

// Resolve the destination against the same enrollment that triggered the door.
export function alternateHall(id:string, account:CampusContext, program:CampusProgram) {
  const gate=campusDoor(id,account,program)
  if(gate.access!=='door')return
  if(gate.href==='/campus/graduation' && campusDoor('graduation',account,program).access==='enter')
    return {id:'graduation',label:gate.label}
  if(['lecture-hall','alumni','graduation'].includes(id) && program.study &&
    campusDoor('study-hall',account,program).access==='enter')
    return {id:'study-hall',label:'افتح خطة المذاكرة · '+program.title}
}

export function campusProgramLabel(p: CampusProgram) {
  const status = p.state === 'active'
    ? p.studyMode === 'AI_SELF_STUDY' ? 'نشط · دراسة ذاتية' : p.studyMode === 'HUMAN_LECTURER' ? 'نشط · محاضر بشري' : 'نشط'
    : p.state && { waiting: 'بانتظار الدفعة البشرية', GRADUATED: 'خريج', EXPIRED: 'منتهي',
        unpaid: 'بانتظار السداد', pending: p.uploadingDocuments ? 'جاري رفع المستندات' : 'قيد المراجعة', rejected: 'غير مقبول' }[p.state]
  return status ? p.title + ' · ' + status : p.title
}

export function guidedHallProgram(account: CampusContext, destination: {id:string; guidedProgram?:string}, hall:string) {
  if (destination.id !== hall || !destination.guidedProgram) return
  const selected = account.programs.find(p => p.id === destination.guidedProgram)
  if (selected && campusDoor(hall, account, selected).access === 'enter') return selected
}
