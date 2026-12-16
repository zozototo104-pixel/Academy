// Prisma can report a connection error as a query error (code) or during
// initialization (errorCode). Prisma 6 can also omit the code on the first
// query; recognize only its typed initialization error and exact server line.
export function dbConnectionErrorCode(error: unknown) {
  if (!error || typeof error !== 'object') return null
  const { code, errorCode } = error as { code?: unknown; errorCode?: unknown }
  const value = code ?? errorCode
  if (value === 'P1001' || value === 'P1002' || value === 'P1017' || value === 'P2024') return value
  if (value == null && error instanceof Error && error.name === 'PrismaClientInitializationError' &&
      /^Can't reach database server at `[^`\r\n]+`[\t ]*$/m.test(error.message)) return 'P1001'
  return null
}

// Use only for a read with no side effects. Don't add another waiter when
// Prisma reports that its local pool queue is already timing out.
export async function retryDbReadOnce<T>(read: () => Promise<T>): Promise<T> {
  try {
    return await read()
  } catch (error) {
    const code = dbConnectionErrorCode(error)
    if (!code || code === 'P2024') throw error
    await new Promise<void>(resolve => setTimeout(resolve, 100 + Math.floor(Math.random() * 100)))
    return read()
  }
}
