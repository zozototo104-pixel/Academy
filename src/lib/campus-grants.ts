type Grant = { coverage: string; valueMode: string; value: number; startsAt?: Date | null; endsAt?: Date | null }
type SeatPrice = { price?: number | null; seats: number | null; remaining: number | null }

export function campusGrantPublicDetails(grant: Grant, snapshot: SeatPrice): string | null {
  const fees: Partial<Record<string, string>> = { REGISTRATION: 'رسوم التسجيل', TUITION: 'الرسوم الدراسية', BOTH: 'رسوم التسجيل والدراسة' }
  const fee = Object.hasOwn(fees, grant.coverage) ? fees[grant.coverage] : undefined
  if (!fee) return null
  const dollars = (cents: number) => (cents / 100).toFixed(2) + ' دولار'
  let discount: string
  if (grant.valueMode === 'FULL') discount = 'إعفاء كامل'
  else if (grant.valueMode === 'PERCENT' && Number.isInteger(grant.value) && grant.value > 0 && grant.value <= 10_000) discount = 'خصم ' + grant.value / 100 + '٪'
  else if (grant.valueMode === 'AMOUNT' && Number.isInteger(grant.value) && grant.value > 0) discount = 'خصم ' + dollars(grant.value)
  else return null
  const lines = [discount + ' من ' + fee]
  const price = snapshot.price
  if (typeof price === 'number' && Number.isFinite(price) && price > 0) {
    const before = Math.round(price * 100)
    if (grant.coverage === 'REGISTRATION') lines.push('الرسوم الدراسية لا تتغير: ' + dollars(before))
    else {
      const cut = grant.valueMode === 'FULL' ? before
        : grant.valueMode === 'PERCENT' ? Math.round(before * grant.value / 10_000)
        : Math.min(before, grant.value)
      lines.push('تقدير الرسوم الدراسية: ' + dollars(before) + ' قبل الخصم، ' + dollars(before - cut) + ' بعده')
    }
  }
  if (snapshot.seats !== null && snapshot.remaining !== null) {
    lines.push(snapshot.remaining === 0 ? 'المقاعد ممتلئة (0 من ' + snapshot.seats + ')' :
      'المتبقي وقت الفحص: ' + snapshot.remaining + ' من ' + snapshot.seats + ' مقعدًا')
  }
  const date = (value: Date) => new Intl.DateTimeFormat('ar-PS',{ timeZone: 'Asia/Gaza', dateStyle: 'medium' }).format(value)
  if (grant.startsAt) lines.push('من ' + date(grant.startsAt))
  if (grant.endsAt) lines.push('حتى ' + date(grant.endsAt))
  return lines.join(' · ')
}
