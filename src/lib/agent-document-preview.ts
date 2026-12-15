export function agentDocumentMime(bytes: Uint8Array): 'image/png' | 'image/jpeg' | 'application/pdf' | null {
  const starts = (signature: number[]) => bytes.length >= signature.length && signature.every((n, i) => bytes[i] === n)
  if (starts([137, 80, 78, 71, 13, 10, 26, 10])) return 'image/png'
  if (starts([255, 216, 255])) return 'image/jpeg'
  if (starts([37, 80, 68, 70, 45])) return 'application/pdf'
  return null
}

export function agentDocumentFilename(name: string) {
  return name.trim().replace(/[\x00-\x1f\x7f"\\/]+/g, '-').slice(0, 180).toWellFormed() || 'document'
}

export async function loadAgentDocumentBlob(response: Response) {
  if (!response.ok) {
    const failure = await response.json().catch(() => null)
    throw new Error(typeof failure?.error === 'string' ? failure.error : 'تعذر تحميل المستند. حاول مجددًا.')
  }
  const mime = response.headers.get('Content-Type')?.split(';')[0].trim()
  if (mime !== 'image/jpeg' && mime !== 'image/png' && mime !== 'application/pdf') {
    throw new Error('تعذر معاينة صيغة هذا المستند.')
  }
  const size = Number(response.headers.get('X-Document-Bytes'))
  const blob = await response.blob()
  if (!Number.isSafeInteger(size) || size <= 0 || blob.size !== size) {
    throw new Error('انقطع تحميل المستند قبل اكتماله. أعد المحاولة.')
  }
  return { blob, mime }
}
