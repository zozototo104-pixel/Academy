import {expect,mock,test} from 'bun:test'

type Invite={
  id:string;claimedByUserId:string;inviteeName:string;createdAt:Date;expiresAt:Date;revokedAt:Date|null;
  meeting:{id:string;title:string;status:string;startsAt:Date;endsAt:Date}
}
type Where={claimedByUserId:string;revokedAt?:null;expiresAt?:{gt:Date};meeting?:{status:{not:string};startsAt:{lte:Date};endsAt:{gt:Date}}}
let fixtures:Invite[]=[]
const findMany=mock(async (query:{where:Where;orderBy:unknown;take:number})=>{
  const w=query.where
  return fixtures.filter(row=>row.claimedByUserId===w.claimedByUserId&&
    (!('revokedAt' in w)||row.revokedAt===null)&&(!w.expiresAt||row.expiresAt>w.expiresAt.gt)&&
    (!w.meeting||(row.meeting.status!==w.meeting.status.not&&
      row.meeting.startsAt<=w.meeting.startsAt.lte&&row.meeting.endsAt>w.meeting.endsAt.gt)))
    .sort((a,b)=>Array.isArray(query.orderBy)
      ? +a.meeting.startsAt-+b.meeting.startsAt||a.id.localeCompare(b.id)
      : +b.createdAt-+a.createdAt)
    .slice(0,query.take)
})
mock.module('../../src/lib/db',()=>({db:{adminMeetingInvite:{findMany}}}))
const {accountMeetings}=await import('../../src/lib/account-meetings')

test('private Campus reminders find a real invitation even behind 100 newer irrelevant invitations',async()=>{
  const at=new Date('2026-12-20T18:00:00Z')
  const time=(minute:number)=>new Date(+at+minute*60_000)
  const invite=(id:string,from:number,to:number,created=0):Invite=>({id,claimedByUserId:'mine',inviteeName:'Synthetic',
    createdAt:time(created),expiresAt:time(2000),revokedAt:null,
    meeting:{id:'m-'+id,title:id,status:'SCHEDULED',startsAt:time(from),endsAt:time(to)}})
  const cancelled=invite('cancelled',3,20);cancelled.meeting.status='CANCELLED'
  fixtures=[...Array.from({length:105},(_,i)=>invite('later-'+i,90,110,i+1)),
    invite('boundary',30,45,-4),invite('next',5,18,-3),invite('current',-20,10,-2),invite('outside',31,50),
    invite('ended',-20,0),cancelled,{...invite('other',3,20),claimedByUserId:'other'},
    {...invite('expired',3,20),expiresAt:at},{...invite('revoked',3,20),revokedAt:time(-1)}]
  const normal=await accountMeetings('mine',at)
  expect(normal).toHaveLength(100)
  expect(normal.every(x=>x.inviteId.startsWith('later-'))).toBe(true)
  const upcoming=await accountMeetings('mine',at,time(30))
  expect(upcoming.map(x=>x.inviteId)).toEqual(['current','next','boundary'])
  expect(upcoming.map(x=>x.meeting.effectiveStatus)).toEqual(['LIVE','SCHEDULED','SCHEDULED'])
  expect(findMany.mock.lastCall?.[0].take).toBe(100)
})
