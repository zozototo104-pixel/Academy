// حساب مرجعي للفحص فقط. الإصدار الفعلي يحجز الرقم من تسلسل PostgreSQL المشترك.
// العدد + 1 كان يتعارض مع رقم موجود بعد حذف شهادة أو وجود فجوة بالأرقام
// (Unique constraint failed on serial)، فلا يُستخدم العدد أبدًا هنا.
export function nextCertSerialFromExisting(existingSerials: Iterable<string>, year: number): string {
  const pattern = new RegExp(`^AACT-C-${year}-(\\d{5,})$`)
  let max = BigInt(0)
  for (const serial of existingSerials) {
    const match = pattern.exec(serial)
    if (!match) continue
    const value = BigInt(match[1])
    if (value > max) max = value
  }
  return `AACT-C-${year}-${String(max + BigInt(1)).padStart(5, '0')}`
}
