// One instance per mounted desk/program. The opaque handle has no authority:
// the server rechecks identity, session, program, desk and the current record.
export function createDialogueReference() {
  const conversationId = globalThis.crypto?.randomUUID?.()
  let examReference: string | undefined
  return {
    fields() {
      if (!conversationId) return {}
      return examReference ? {conversationId, examReference} : {conversationId}
    },
    accept(reply: {source?:string; examReference?:unknown; examReferenceReset?:unknown}) {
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
