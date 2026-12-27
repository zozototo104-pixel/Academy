import { readFileSync } from 'fs'
import { join } from 'path'

function file(path: string) {
  return readFileSync(join(process.cwd(), path), 'utf8')
}

function assert(condition: unknown, message: string) {
  if (!condition) throw new Error(message)
}

const textAi = file('src/lib/text-ai.ts')
const ocr = file('src/lib/ocr.ts')
const bookReader = file('src/lib/book-reader.ts')
const gemini = file('src/lib/gemini.ts')

assert(textAi.includes('export interface TextAiAttachment'), 'TextAiCallOpts must define attachment payloads')
assert(textAi.includes('attachments?: TextAiAttachment[]'), 'TextAiCallOpts must accept optional attachments')
assert(textAi.includes('MAX_VISION_ATTACHMENT_BYTES = 15 * 1024 * 1024'), 'vision attachments must be limited to 15MB')
assert(textAi.includes('VISION_ATTEMPT_TIMEOUT_MS = 75_000'), 'vision provider attempts must timeout after 75 seconds')

assert(textAi.includes('modelSupportsVisionAttachment') && textAi.includes('capability?.vision === true'), 'router must select only vision-capable models for attachments')
assert(textAi.includes("providerSupportsVisionAttachments(provider)"), 'router must skip providers that do not support vision attachments')
assert(textAi.includes("attachment.mimeType === 'application/pdf'"), 'router must handle PDF attachments separately from images')

assert(textAi.includes('inlineData: { mimeType: attachment.mimeType, data: attachment.base64 }'), 'Gemini must receive attachments as inlineData')
assert(textAi.includes("type: 'input_image'") && textAi.includes("type: 'input_file'"), 'OpenAI Responses must send images and files using the proper content types')
assert(textAi.includes("type: 'image_url'") && textAi.includes("type: 'file'"), 'OpenAI-compatible providers must send image_url/file payloads')
assert(textAi.includes("type: 'image'") && textAi.includes("type: 'document'"), 'Anthropic must send image/document content blocks')
assert(textAi.includes('createVision') && textAi.includes("provider === 'ZAI' && hasVisionAttachments(opts)"), 'ZAI vision calls must use createVision')

assert(textAi.includes("geminiKeys: parseKeys(env('GEMINI_API_KEY'), env('GEMINI_API_KEYS'), rows.GEMINI_API_KEY, rows.GEMINI_API_KEYS)"), 'Gemini router key order must be env first, then configured DB keys')
assert(textAi.includes('candidateKeys(provider, s)') && textAi.includes('for (const key of candidateKeys(provider, s))'), 'router must keep rotating through provider keys, including Gemini DB/env keys')
assert(textAi.includes('OPENAI_COMPAT') && textAi.includes('s.openaiCompatTier === \'PAID\''), 'paid OpenAI-compatible provider must remain last-resort governed by existing policy')
assert(textAi.includes('recordAttempt(attempt)') && textAi.includes('logRouterSummary(attempts'), 'router must keep audit diagnostics for successful and failed providers')
const recordAttemptBody = textAi.slice(textAi.indexOf('function recordAttempt'), textAi.indexOf('async function callGemini'))
assert(!recordAttemptBody.includes('attachments') && !recordAttemptBody.includes('base64'), 'router diagnostics must not log file attachment content')
assert(textAi.includes('errors.push(`${provider}/${model}/key#${keyIndex}: ${msg}`)'), 'router must record failed providers and reasons without file content')

assert(ocr.includes("import { textAiCompleteJson } from '@/lib/text-ai'") && !ocr.includes('geminiVisionJson') && !ocr.includes('getZAI()'), 'ocr.ts must route visual documents through text AI router only')
assert(ocr.includes("purpose: 'VISION'") && ocr.includes('attachments: [{ mimeType: normalized.mimeType, base64: normalized.buffer.toString'), 'ocr.ts must pass normalized visual attachments to the router')
assert(ocr.includes('لم تُقرأ الصورة آلياً') && ocr.includes('NEEDS_CLARIFICATION') === false, 'ocr.ts must keep the safe unreadable result instead of fabricating approval')

assert((bookReader.includes("import { textAiCompleteJson } from '@/lib/text-ai'") || bookReader.includes('textAiCompleteJsonWithMetadata')) && !bookReader.includes('geminiVisionJson'), 'book-reader.ts must route scanned PDF OCR through text AI router')
assert(bookReader.includes("purpose: 'VISION'") && bookReader.includes("[{ mimeType: 'application/pdf', base64: data.toString('base64') }]") && bookReader.includes('attachments,'), 'book-reader.ts must pass scanned PDF subsets to the router')
assert(bookReader.includes("mimeType: 'image/png'") && bookReader.includes('await transcribeOnce(buffer, pageNumbers, deadlineMs, imageRouting, true, preserveDbSettingsConnectionError)'), 'APINEX OCR must retry the same numbered PDF subset as rendered images before global fallback')

assert(!gemini.includes('gemini-1.5-flash') && !gemini.includes('gemini-1.5-pro'), 'deprecated hard-coded Gemini 1.5 vision fallbacks must be removed')

assert(textAi.includes('TEXT_AI_ROUTER_NO_VISION_PROVIDER') && textAi.includes('TEXT_AI_ROUTER_FAILED'), 'all-provider failure must surface as router failure so callers return the safe unreadable/clarification path')
const balanceStart = textAi.indexOf('if (status === 402 || isNoBalanceLike(e))')
const balanceEnd = textAi.indexOf('if (isHighDemandLike(e))', balanceStart)
assert(balanceStart >= 0 && balanceEnd > balanceStart, 'shared no-balance handling must remain present')
const balanceBlock = textAi.slice(balanceStart, balanceEnd)
const modelRestriction = 'if (status === 402 && (isModelSubscriptionRestriction(msg, status) || !isExplicitKeyBalanceExhaustion(msg)))'
const modelOnly = balanceBlock.indexOf(modelRestriction)
const accountOnly = balanceBlock.indexOf('markCooldown(provider, currentKey, msg, 24 * 60, status)')
assert(modelOnly >= 0 && accountOnly > modelOnly, 'no-balance handling must distinguish model-specific subscriptions from explicit key-wide exhaustion')
const scopedBlock = balanceBlock.slice(modelOnly, accountOnly)
const accountBlock = balanceBlock.slice(accountOnly)
assert(scopedBlock.includes("markModelCooldown(provider, currentKey, model, 'PAYMENT_REQUIRED', 360, status)") && scopedBlock.includes("markPersistentCooldown(provider, keyIndex, model, 'PAYMENT_REQUIRED', status, 360, currentKey)") && scopedBlock.includes('continue') && !scopedBlock.includes('markPersistentNoBalance'), 'model-specific 402 must persist only the affected model and credential, then try alternatives')
assert(accountBlock.includes('markPersistentNoBalance(provider, keyIndex, msg, status, currentKey)') && accountBlock.includes('continue'), 'explicit key-wide exhaustion must still persist and avoid that credential')
assert(textAi.includes('if (isDeadModelLike(e))') && textAi.includes('markPersistentModelDead'), 'dead-model handling must remain in router policy')

console.log('✓ vision router wiring checks passed')
