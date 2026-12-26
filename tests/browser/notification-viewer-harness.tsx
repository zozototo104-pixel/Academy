import React from 'react'
import {createRoot} from 'react-dom/client'
import {DashboardView} from '@/components/aact/DashboardView'
import {Header} from '@/components/aact/Shell'
import {useAppStore,type AppUser} from '@/lib/store'
const a:AppUser={id:'fixture-a',role:'STUDENT',name:'Fixture A',email:'a@example.invalid'}
const b:AppUser={id:'fixture-b',role:'STUDENT',name:'Fixture B',email:'b@example.invalid'}
let hold=true,release!:()=>void
const gate=new Promise<void>(r=>release=r)
let stalePageCalls=0
const items=(id:string)=>Array.from({length:25},(_,i)=>({id:id+'-'+i,title:(id===a.id?'Race A ':'Race B ')+i,body:'Synthetic fixture',type:'GENERAL',read:true,createdAt:new Date().toISOString(),link:null}))
window.fetch=(async(input:any)=>{
 const url=new URL(typeof input==='string'?input:input.url,location.origin)
 if(url.origin!==location.origin)return new Response('{}',{status:403})
 if(url.pathname==='/api/notifications'){
  const actor=useAppStore.getState().user,skip=Number(url.searchParams.get('skip')||0)
  if(actor?.id===b.id&&hold){if(skip===0)await gate;else stalePageCalls++}
  const data=items(actor?.id||a.id)
  return new Response(JSON.stringify({notifications:data.slice(skip,skip+20),unread:0,total:data.length}),{headers:{'content-type':'application/json'}})
 }
 return new Response('{}',{status:404})
}) as unknown as typeof fetch
useAppStore.setState({user:a,authChecked:true,view:'dashboard'})
const root=document.getElementById('root')!
createRoot(root).render(<><Header/><DashboardView/></>)
Object.assign(window,{qaNotificationFixture:{
 switchViewer:()=>useAppStore.setState({user:b}),
 openHistory:()=>window.dispatchEvent(new CustomEvent('aact:dashboard-tab',{detail:{tab:'notifications'}})),
 release:()=>{hold=false;release()},
 stale:()=>stalePageCalls,
}})
