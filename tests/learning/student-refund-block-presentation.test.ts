import { expect, test } from 'bun:test'
import type { Prisma } from '@prisma/client'
import { cohortRefundBlockedPrograms } from '@/lib/learning-cohort-refund-claims'

test('program-level refund presentation reads only the current viewer and active statuses in one batch',async()=>{
  const calls:unknown[]=[]
  const query={learningCohortRefundRequest:{findMany:async(args:unknown)=>{
    calls.push(args);return [{programId:'a'},{programId:'b'},{programId:'a'}]
  }}} as unknown as Pick<Prisma.TransactionClient,'learningCohortRefundRequest'>
  expect([...await cohortRefundBlockedPrograms(query,'qa')]).toEqual(['a','b'])
  expect(calls).toEqual([{
    where:{userId:'qa',status:{in:['REQUESTED','APPROVED']}},
    select:{programId:true},distinct:['programId'],
  }])
  const unavailable={learningCohortRefundRequest:{findMany:async()=>{throw Error('fixture unavailable')}}} as unknown as typeof query
  await expect(cohortRefundBlockedPrograms(unavailable,'qa')).rejects.toThrow('fixture unavailable')
})
