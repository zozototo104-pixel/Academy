// One instance per mounted desk/program. The opaque handle has no authority:
// the server rechecks identity, session, program, desk and the current record.
export function createDialogueReference() {
  const conversationId = globalThis.crypto?.randomUUID?.()
  let examReference: string | undefined
  let clarificationHint: string | undefined
  return {
    fields(): {conversationId?:string;examReference?:string;clarificationHint?:string} {
      if (!conversationId) return {}
      const oneUse=clarificationHint
      clarificationHint=undefined
      return {conversationId,...(examReference?{examReference}:{}),...(oneUse?{clarificationHint:oneUse}:{})}
    },
    accept(reply: {source?:string; examReference?:unknown; examReferenceReset?:unknown;outcome?:unknown;parts?:unknown;recordStatus?:unknown;clarificationHint?:unknown}) {
      // Only a single no-record clarification can be carried to one
      // following turn, never a mixed answer or a stale prior response.
      const hint=reply.clarificationHint
      clarificationHint=reply.outcome==='clarify'&&reply.recordStatus==='not-read'&&reply.parts===undefined&&
        typeof hint==='string'&&hint.length<=1024&&/^[-_A-Za-z0-9]+\.[-_A-Za-z0-9]+$/.test(hint)?hint:undefined
      if (reply.examReferenceReset===true&&reply.examReference===null) {examReference=undefined;return}
      if (reply.source !== 'ai' || !Object.hasOwn(reply,'examReference')) return
      const value = reply.examReference
      // Missing means an unrelated turn. Explicit null invalidates the old
      // order, as does an unusable replacement for a newly shown list.
      examReference = typeof value === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(value)
        ? value : undefined
    },
  }
}
