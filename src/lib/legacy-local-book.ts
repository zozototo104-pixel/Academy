// Only a rooted, same-site legacy upload path may identify a local book.
// Decode each segment in isolation, so a URL never becomes a filesystem path.
export function historicLocalBookKey(value: string | null | undefined): string | null {
  if (!value?.startsWith('/uploads/books/') || /[?#]/.test(value)) return null
  try {
    const parts = value.slice('/uploads/books/'.length).split('/').map(decodeURIComponent)
    if (parts.some(part => !part || part === '.' || part === '..' || part.includes('/') || part.includes('\\') || [...part].some(char => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127))) return null
    return ['books', ...parts].join('/')
  } catch {
    return null
  }
}
