export type CronStageResult<T> = {
  ok: boolean
  errors: number
  lastSuccessAt: string | null
  result: T | null
}

/** Persist stage health separately from a zero activity count. */
export async function runCronStage<T>(
  client: any,
  name: string,
  work: () => Promise<T>,
  errorsOf: (result: T) => number = () => 0,
): Promise<CronStageResult<T>> {
  const key = `CRON_STATUS:${name}`
  const now = new Date().toISOString()
  let lastSuccessAt: string | null = null
  let result: T | null = null
  let errors = 0
  try {
    const previous = await client.setting.findUnique({ where: { key } })
    if (previous) lastSuccessAt = JSON.parse(previous.value).lastSuccessAt ?? null
    result = await work()
    errors = errorsOf(result)
    const value = JSON.stringify({ ok: errors === 0, errors, lastRunAt: now, lastSuccessAt: errors ? lastSuccessAt : now })
    await client.setting.upsert({ where: { key }, create: { key, value }, update: { value } })
    if (!errors) lastSuccessAt = now
  } catch (error) {
    errors = Math.max(1, errors)
    console.error('cron stage failed', name, error)
    const value = JSON.stringify({ ok: false, errors, lastRunAt: now, lastSuccessAt })
    await client.setting.upsert({ where: { key }, create: { key, value }, update: { value } }).catch(() => {})
  }
  return { ok: errors === 0, errors, lastSuccessAt, result }
}
