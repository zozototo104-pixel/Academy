import {test} from 'bun:test'
import fs from 'node:fs'
import assert from 'node:assert/strict'
const source=fs.readFileSync('src/components/aact/SupervisorView.tsx','utf8')
const snippet=source.slice(source.indexOf('  const refreshRosterQuietly ='),source.indexOf('  const startRecording ='))
const compiled=new Bun.Transpiler({loader:'ts'}).transformSync(snippet)
type Fixture = {post:()=>unknown;verify:()=>unknown;roster:()=>unknown}
function deferred<T>() {
 let resolve!: (value:T)=>void
 const promise=new Promise<T>(r=>{resolve=r})
 return {promise,resolve}
}
function harness({post,verify,roster}:Fixture){
 const state={draft:'original',calls:[] as Array<[string, any]>,students:null as any,refreshes:0,toasts:[] as any[]}
 const currentConversation={current:{rosterScope:'target-a',admissionId:'a',revision:0}}
 const fn=new Function('currentConversation','draftRevision','rosterScope','rosterRequestRef','api','target','supervisorTargetQuery','setStudents','setSelectedId','setLoading','selected','sendingRef','chatText','channelMessageAttempt','SUPERVISION_MESSAGE_ACTION','sendAttemptRef','setChatText','thread','setSending','toast',compiled+';return sendMessage')
 const draftRevision={current:0}
 const send=fn(currentConversation,draftRevision,'target-a',{current:0},async(url,opt)=>{state.calls.push([url,opt]);if(opt?.method==='POST')return post();if(url.includes('/messages?'))return verify();return roster()},null,()=>'',x=>state.students=x,()=>{},()=>{},{id:'a'},{current:false},'original',(_,inp)=>({payload:JSON.stringify(inp),key:'key'}),'SUPERVISION_MESSAGE', {current:new Map()},f=>state.draft=f(state.draft),{refresh:()=>state.refreshes++},()=>{},x=>state.toasts.push(x))
 return {state,currentConversation,draftRevision,send}
}
test('supervisor send: exact delayed acknowledgement, draft epoch, and explicit temporary rejection',async()=>{
 const delayed=deferred<unknown>(); let h=harness({post:()=>delayed.promise,verify:()=>null,roster:()=>({students:[]})})
 const first=h.send();await h.send();assert.equal(h.state.calls.length,1);h.currentConversation.current={rosterScope:'target-b',admissionId:'b',revision:1};h.state.draft='new';delayed.resolve({ok:true,message:{id:'m'}});await first;assert.equal(h.state.draft,'new');assert.equal(h.state.refreshes,0);assert.equal(h.state.calls.length,1)
 h=harness({post:()=>Promise.reject(Error('network')),verify:()=>({verifiedMessageId:'m',matchedMessage:{id:'m'}}),roster:()=>({students:[{id:'a'}]})});await h.send();assert.equal(h.state.draft,'');assert.equal(h.state.refreshes,1);assert.equal(h.state.calls.length,3)
 h=harness({post:()=>Promise.reject(Error('network')),verify:()=>({verifiedMessageId:'m',matchedMessage:null}),roster:()=>({students:[]})});await h.send();assert.equal(h.state.draft,'original');assert.equal(h.state.toasts[0].title,'نتيجة إرسال الرسالة غير مؤكدة');assert.equal(h.state.refreshes,0);assert.equal(h.state.calls.length,2)
 const edited=deferred<unknown>();h=harness({post:()=>edited.promise,verify:()=>null,roster:()=>({students:[]})});const editPending=h.send();h.state.draft='edited';edited.resolve({ok:true,message:{id:'m'}});await editPending;assert.equal(h.state.draft,'edited');assert.equal(h.state.refreshes,1)
 h=harness({post:()=>({ok:true}),verify:()=>({verifiedMessageId:'m',matchedMessage:null}),roster:()=>({students:[]})});await h.send();assert.equal(h.state.draft,'original');assert.equal(h.state.toasts[0].title,'نتيجة إرسال الرسالة غير مؤكدة')
 const aba=deferred<unknown>();h=harness({post:()=>aba.promise,verify:()=>null,roster:()=>({students:[]})});const abaPending=h.send();h.currentConversation.current={rosterScope:'target-b',admissionId:'b',revision:1};h.currentConversation.current={rosterScope:'target-a',admissionId:'a',revision:2};h.draftRevision.current++;h.state.draft='original';aba.resolve({ok:true,message:{id:'m'}});await abaPending;assert.equal(h.state.draft,'original');assert.equal(h.state.refreshes,0)
 const checked=deferred<unknown>();h=harness({post:()=>Promise.reject(Error('network')),verify:()=>checked.promise,roster:()=>({students:[]})});const checkPending=h.send();await Promise.resolve();h.currentConversation.current={rosterScope:'target-b',admissionId:'b',revision:1};checked.resolve({verifiedMessageId:'m',matchedMessage:{id:'m'}});await checkPending;assert.equal(h.state.toasts.length,0);assert.equal(h.state.refreshes,0)
 h=harness({post:()=>Promise.reject(Object.assign(Error('timeout'),{status:408})),verify:()=>({verifiedMessageId:'m',matchedMessage:null}),roster:()=>({students:[]})});await h.send();assert.equal(h.state.draft,'original');assert.equal(h.state.calls.filter(c=>c[1]?.method==='POST').length,1);assert.equal(h.state.calls.length,2);assert.equal(h.state.toasts[0].title,'نتيجة إرسال الرسالة غير مؤكدة')
 for(const status of [425,429]){h=harness({post:()=>Promise.reject(Object.assign(Error('rejected'),{status})),verify:()=>{throw Error('unexpected verification')},roster:()=>{throw Error('unexpected refresh')}});await h.send();assert.equal(h.state.draft,'original');assert.equal(h.state.calls.length,1);assert.equal(h.state.calls[0][1].retry,false);assert.equal(h.state.toasts[0].title,'رفض الخادم طلب الإرسال مؤقتًا')}
})
