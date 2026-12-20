export function directorCaseKindLabel(caseType:string) {
  switch(caseType) {
    case 'UNIT_PROPOSAL_REJECTED': return 'مراجعة رفض مقترح المنهج المشترك'
    case 'REOPEN_REJECTED': return 'مراجعة رفض إعادة الفتح'
    case 'INSTALLMENT_REJECTED': return 'مراجعة رفض التقسيط'
    default: return 'نوع القضية غير متاح'
  }
}
