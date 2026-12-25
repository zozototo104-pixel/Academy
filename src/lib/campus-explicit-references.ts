/**
 * Exact explicit reference extraction for invoices, admission applications,
 * and certificates. Never infers a record from partial name similarity: if a
 * student writes an explicit official reference code, only an exact match in
 * their own authorized records may answer it.
 */
const normalizeRef = (value: string) => value.normalize('NFKC').trim().toUpperCase()

const ARABIC_DIGITS = '٠١٢٣٤٥٦٧٨٩'
const toLatinDigits = (text: string) =>
  text.normalize('NFKC').replace(/[٠-٩]/g, ch => String(ARABIC_DIGITS.indexOf(ch)))

export function extractExplicitInvoiceReferences(question?: string): string[] {
  if (!question) return []
  const text = toLatinDigits(question)
  const refs = new Set<string>()
  for (const match of text.matchAll(/\b(?:AACT-INV|INV)-[A-Z0-9][A-Z0-9_-]{1,36}\b/gi)) {
    refs.add(normalizeRef(match[0]))
  }
  for (const match of text.matchAll(/(?:فاتور(?:ة|ه|تي)|إيصال|ايصال|invoice|receipt)\s*(?:رقم|برقم|مرجع|#|:)?\s*([A-Z]{2,8}[-_][A-Z0-9_-]*\d[A-Z0-9_-]*)/gi)) {
    const code = normalizeRef(match[1])
    if (!code.startsWith('AACT-C-') && !code.startsWith('AACT-RES-') && !code.startsWith('AACT-WV-')) {
      refs.add(code)
    }
  }
  return [...refs]
}

const NON_ADMISSION_AACT = /^AACT-(?:INV|REC|C|RES|WV|LIB|MIC|MC|AG)-/i

export function extractExplicitAdmissionReferences(question?: string): string[] {
  if (!question) return []
  const text = toLatinDigits(question)
  const refs = new Set<string>()
  for (const match of text.matchAll(/\b(?:AACT|ADM|APP)-[A-Z0-9][A-Z0-9_-]{2,36}\b/gi)) {
    const code = normalizeRef(match[0])
    if (!NON_ADMISSION_AACT.test(code)) refs.add(code)
  }
  return [...refs]
}

export function extractExplicitCertificateReferences(question?: string): string[] {
  if (!question) return []
  const text = toLatinDigits(question)
  const refs = new Set<string>()
  for (const match of text.matchAll(/\bAACT-C-[A-Z0-9][A-Z0-9_-]{2,36}\b/gi)) {
    refs.add(normalizeRef(match[0]))
  }
  return [...refs]
}
