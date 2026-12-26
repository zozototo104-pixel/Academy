/// <reference types="bun-types" />
import {afterEach,beforeEach,expect,test} from 'bun:test'
import {api,useAppStore,type AppUser} from '@/lib/store'
import {notificationRequest, notificationReset} from '@/lib/notification-client'
const a:AppUser={id:'fixture-a',role:'STUDENT',email:'a@example.invalid',name:'A'}
const b:AppUser={id:'fixture-b',role:'STUDENT',email:'b@example.invalid',name:'B'}
const originalFetch=globalThis.fetch, originalWindow=globalThis.window
let host:EventTarget,resets=0
beforeEach(()=>{
 host=new EventTarget();resets=0;host.addEventListener(notificationReset,()=>resets++)
 Object.defineProperty(globalThis,'window',{configurable:true,value:host})
 useAppStore.setState({user:a})
})
afterEach(()=>{
 globalThis.fetch=originalFetch
 Object.defineProperty(globalThis,'window',{configurable:true,value:originalWindow})
 useAppStore.setState({user:null})
})
function delayed(){
 let release!:(r:Response)=>void
 const promise=new Promise<Response>(r=>release=r)
 globalThis.fetch=(()=>promise) as unknown as typeof fetch
 return release
}
test('old notification 401 must not clear the newly signed-in account',async()=>{
 const release=delayed();const pending=notificationRequest(a,'/api/notifications').catch(e=>e)
 useAppStore.setState({user:b});release(new Response('{}',{status:401}))
 await pending
 expect(useAppStore.getState().user?.id).toBe(b.id)
 expect(resets).toBe(0)
})
test('old notification 409 must not reset current B account',async()=>{
 const release=delayed();const pending=notificationRequest(a,'/api/notifications').catch(e=>e)
 useAppStore.setState({user:b});release(new Response('{}',{status:409}))
 await pending;expect(useAppStore.getState().user?.id).toBe(b.id);expect(resets).toBe(0)
})
test('GET that was sent before reset must not hydrate cleared notification state',async()=>{
 const release=delayed();const pending=notificationRequest(a,'/api/notifications')
 const observed=pending.then(()=>true,()=>false)
 window.dispatchEvent(new Event(notificationReset));release(new Response(JSON.stringify({notifications:[{id:'stale'}],unread:1})))
 expect(await observed).toBe(false)
})
test('control: a current notification 401 still clears the expired viewer',async()=>{
 const release=delayed();const pending=notificationRequest(a,'/api/notifications').catch(e=>e)
 release(new Response('{}',{status:401}));await pending
 expect(useAppStore.getState().user).toBeNull()
})
test('same account id after A→B→A does not revive the old request',async()=>{
 const release=delayed();const pending=notificationRequest(a,'/api/notifications').then(()=>true,()=>false)
 useAppStore.setState({user:b});useAppStore.setState({user:a});release(new Response(JSON.stringify({notifications:[{id:'old'}]})))
 expect(await pending).toBe(false);expect(useAppStore.getState().user?.id).toBe(a.id)
})
test('control: current notification 409 clears only its scoped UI, not the logged-in user',async()=>{
 const release=delayed();const pending=notificationRequest(a,'/api/notifications').catch(e=>e)
 release(new Response('{}',{status:409}));await pending
 expect(useAppStore.getState().user?.id).toBe(a.id);expect(resets).toBe(1)
})
test('control: ordinary API calls preserve the normal current-session 401 behavior',async()=>{
 const release=delayed();const pending=api('/api/ordinary').catch(e=>e)
 release(new Response('{}',{status:401}));await pending
 expect(useAppStore.getState().user).toBeNull();expect(resets).toBe(0)
})
