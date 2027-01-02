import {describe,expect,test} from 'bun:test'
import {issueCampusClarificationHint,verifyCampusClarificationHint} from '@/lib/campus-clarification-hint'
import {validateCampusClarificationHint,selectCampusSharedUnderstanding} from '@/lib/campus-shared-understanding'
import {createDialogueReference} from '../../src/components/campus/campus-dialogue-reference'

const scope={conversationId:'96124cb6-5ea5-4f04-9ed0-19ac431a4608',actorId:'actor-private',role:'ADMIN',desk:'admissions',programId:'programme-private'}
const descriptor={dimension:'state' as const,forService:'admin.transactions' as const,options:['pendingAdmissions','documentsNeedReplacement']}
describe('single clarification context carries no record authority',()=>{
  test('signed context expires and cannot be reused across actor, role, desk, programme or conversation',()=>{
    const old=process.env.AUTH_SECRET
    process.env.AUTH_SECRET='test-only-clarification-key'
    try{
      const issued=issueCampusClarificationHint(scope,descriptor,1000)!
      expect(typeof issued).toBe('string')
      const payload=Buffer.from(issued.split('.')[0],'base64url').toString('utf8')
      expect(payload).not.toContain(scope.actorId)
      expect(payload).not.toContain(scope.programId)
      expect(payload).not.toContain(scope.conversationId)
      expect(verifyCampusClarificationHint(scope,issued,1001)).toEqual(descriptor)
      expect(verifyCampusClarificationHint(scope,issued,301000)).toBeUndefined()
      expect(verifyCampusClarificationHint(scope,issued,999)).toBeUndefined()
      expect(verifyCampusClarificationHint(scope,issued.slice(0,-2)+'xx',1001)).toBeUndefined()
      for(const changed of [
        {...scope,actorId:'different'},{...scope,role:'STUDENT'},{...scope,desk:'library'},
        {...scope,programId:'other'},{...scope,conversationId:'11624cb6-5ea5-4f04-9ed0-19ac431a4608'},
      ])expect(verifyCampusClarificationHint(changed,issued,1001)).toBeUndefined()
      expect(issueCampusClarificationHint({...scope,conversationId:'invalid'},descriptor,1000)).toBeUndefined()
    }finally{if(old===undefined)delete process.env.AUTH_SECRET;else process.env.AUTH_SECRET=old}
  })
  test('missing existing server secret fails closed without inventing a default token key',()=>{
    const keys=['AUTH_SECRET','NEXTAUTH_SECRET','AACT_UPLOAD_TOKEN_SECRET'] as const
    const backup=keys.map(k=>[k,process.env[k]] as const)
    try{
      for(const k of keys)delete process.env[k]
      expect(issueCampusClarificationHint(scope,descriptor,1000)).toBeUndefined()
      expect(verifyCampusClarificationHint(scope,'a.b',1000)).toBeUndefined()
    }finally{for(const [k,v] of backup)if(v===undefined)delete process.env[k];else process.env[k]=v}
  })
  test('current role still validates the descriptor; no historical role privilege is inherited',()=>{
    expect(validateCampusClarificationHint(descriptor,'ADMIN')).toEqual(descriptor)
    expect(validateCampusClarificationHint(descriptor,'STUDENT')).toBeUndefined()
    expect(validateCampusClarificationHint([{...descriptor}],'ADMIN')).toBeUndefined()
    expect(validateCampusClarificationHint({...descriptor,record:'private'},'ADMIN')).toBeUndefined()
  })
  test('browser consumes a single no-record hint once, never on mixed or ordinary replies',()=>{
    const ref=createDialogueReference(),other=createDialogueReference()
    ref.accept({source:'records',outcome:'clarify',recordStatus:'not-read',clarificationHint:'a.b'})
    expect(ref.fields().clarificationHint).toBe('a.b')
    expect(ref.fields().clarificationHint).toBeUndefined()
    expect(other.fields().clarificationHint).toBeUndefined()
    ref.accept({source:'records',outcome:'clarify',recordStatus:'not-read',clarificationHint:'a.b',parts:[{}]})
    expect(ref.fields().clarificationHint).toBeUndefined()
    ref.accept({source:'records',outcome:'clarify',recordStatus:'not-read',clarificationHint:'a.b'})
    ref.accept({source:'ai',outcome:'answer'})
    expect(ref.fields().clarificationHint).toBeUndefined()
  })
  test('hint may be shown while ambiguous reference and old record context stay blocked',async()=>{
    const result=await selectCampusSharedUnderstanding([{index:1,operationText:'الأول',desk:'admissions'}],'ADMIN',async opts=>{
      const data=JSON.parse(opts.history[0].text)
      expect(data.clarificationHint).toEqual(descriptor)
      expect(data.referenceContextAmbiguous).toBe(true)
      expect(data.previous).toBeUndefined()
      expect(data.recentQuestions).toBeUndefined()
      expect(data.neutralDialogue).toBeUndefined()
      const raw=JSON.stringify({mode:'tools',decisions:[{index:1,text:'الأول',polarity:'positive',owner:'self',service:'admin.transactions',scope:'account',field:'pendingAdmissions'}]})
      opts.validate?.(raw);return raw
    },Date.now()+5000,undefined,{question:'الأول',referenceContextAmbiguous:true,previous:'untrusted old target',recentQuestions:['old'],neutralDialogue:[{question:'old',answer:'old value'}],clarificationHint:descriptor})
    expect(result.fields.get(1)).toBe('pendingAdmissions')
  })
  test('bare ordinal cannot select a different field, trigger an action, or invent a choice without a valid hint',async()=>{
    for(const [hint,decision] of [
      [descriptor,{service:'admin.transactions',scope:'account',field:'documentsNeedReplacement'}],
      [descriptor,{action:{kind:'open_admin_campus',section:'requests'},scope:'account'}],
      [undefined,{service:'admin.transactions',scope:'account',field:'pendingAdmissions'}],
    ] as const){
      const result=await selectCampusSharedUnderstanding([{index:1,operationText:'الأول',desk:'admissions'}],'ADMIN',async opts=>{
        const raw=JSON.stringify({mode:'tools',decisions:[{index:1,text:'الأول',polarity:'positive',owner:'self',...decision}]})
        expect(()=>opts.validate?.(raw)).toThrow('clarification_choice')
        return raw
      },Date.now()+5000,undefined,{question:'الأول',referenceContextAmbiguous:true,clarificationHint:hint})
      expect(result.selections.size).toBe(0)
      expect(result.clauseDecisions).toHaveLength(0)
    }
  })

})
