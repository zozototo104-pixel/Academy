import { expect, test } from 'bun:test'
import { campusReplyActionScopeUnchanged, campusPublicReplyAction } from '../../src/components/campus/campus-reply-action-scope'
import type { CampusContext } from '../../src/lib/campus-context'
const program = { id:'a', title:'Course A', supervisor:'QA', state:'active' as const, study:true, lectures:false }
const original: CampusContext = { role:'STUDENT', name:'QA', programs:[program,{...program,id:'b'}], cards:[] }
test('exact programme link survives an unchanged fresh record without narrowing a different programme question',()=>{
 expect(campusReplyActionScopeUnchanged('/dashboard/program/b?section=exams',original,{...original,name:'New display name'})).toBe(true)
 expect(campusReplyActionScopeUnchanged('/dashboard/program/b?section=exams',original,{...original,programs:[program]})).toBe(false)
 expect(campusReplyActionScopeUnchanged('/dashboard/program/a?section=exams',original,{...original,programs:[{...program,state:'EXPIRED'}]})).toBe(false)
 expect(campusReplyActionScopeUnchanged('/dashboard?tab=transcript&programId=a&enrollmentId=e',original,{...original,programs:[]})).toBe(false)
})
test('same viewer account-wide actions are not narrowed to arbitrary selected programme; role change denied',()=>{
 expect(campusReplyActionScopeUnchanged('/dashboard?tab=payments',original,{...original,programs:[]})).toBe(true)
 expect(campusReplyActionScopeUnchanged('/dashboard?tab=payments',original,{...original,role:'ADMIN'})).toBe(false)
 expect(campusReplyActionScopeUnchanged('https://foreign.invalid/dashboard',original,original)).toBe(false)
})
test('only public links can bypass an unavailable authenticated viewer',()=>{
 for(const href of ['/apply?program=a','/apply?tab=track','/forgot-password','/contact','/verify','/campus#review'])expect(campusPublicReplyAction(href)).toBe(true)
 for(const href of ['/dashboard?tab=payments','/exam/abc','/admin','/campus/director'])expect(campusPublicReplyAction(href)).toBe(false)
})
