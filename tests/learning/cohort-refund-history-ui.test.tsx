import { expect, test } from 'bun:test'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { CohortEditor } from '@/components/aact/LearningCohortsWorkspace'
const activatedAt='2026-12-24T10:00:00Z',releasedAt='2026-12-23T10:00:00Z'
const render=(admin:boolean)=>renderToStaticMarkup(<CohortEditor programId="programme" cohort={{id:'cohort',title:'دفعة تجريبية',revision:1,planRevision:1,status:'SCHEDULE_APPROVED',startPolicy:'MINIMUM',minimumStudents:1,maximumStudents:10,plannedStartAt:null,scheduledStartAt:activatedAt,stalePlan:false,eligibleCount:1,activatedAt,members:[{enrollmentId:'started',name:'طالب بدأ الدراسة',eligible:true,canRequestRefund:true}],waiting:[],releasedMembers:[{enrollmentId:'released',name:'تسجيل محرر مؤهل',releasedAt,canRequestRefund:true},{enrollmentId:'denied',name:'تسجيل محرر غير مؤهل',releasedAt,canRequestRefund:false}],releasedWaiting:[{admissionId:'waiting',name:'انتظار محرر مؤهل',releasedAt,canRequestRefund:true}],waitingHistoryPage:{page:1,pageSize:50,total:1}}} otherMemberCohorts={[{id:'other',title:'أخرى'}]} otherWaitingCohorts={[{id:'other',title:'أخرى'}]} admin={admin} planApproved={true} candidates={[]} waitingCandidates={[]} deferred={true} busy={false} save={async()=>true} launch={async()=>true}/>)
test('launched cohort admin can see released history and request only eligible individual refunds',()=>{
  const html=render(true)
  expect(html).toContain('أعضاء وحجوزات أُزيلت')
  expect(html).toContain('تسجيل محرر مؤهل');expect(html).toContain('انتظار محرر مؤهل');expect(html).toContain('تسجيل محرر غير مؤهل')
  expect(html.match(/طلب استرداد/g)?.length).toBe(2)
  for(const operation of ['نقل دفعة (30$)','>تأجيل<','إلغاء الدفعة</button>','إعادة إلى التجميع</button>','إطلاق الدراسة</button>','إزالة من الدفعة</button>']) expect(html).not.toContain(operation)
})
test('supervisor cannot see financial release history or action even if payload includes it',()=>{
  const html=render(false)
  expect(html).not.toContain('أعضاء وحجوزات أُزيلت');expect(html).not.toContain('تسجيل محرر مؤهل');expect(html).not.toContain('طلب استرداد')
})
