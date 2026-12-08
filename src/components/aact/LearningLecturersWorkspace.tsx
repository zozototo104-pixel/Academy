'use client'

import { useCallback, useEffect, useState } from 'react'
import { api } from '@/lib/store'
import { Card, CardContent } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { CohortLecturerAssignments, OwnCohortLectures } from './CohortLecturersWorkspace'
import {OwnCohortMaterialIntake} from './CohortMaterialIntake'
import { LearningMaterialsWorkspace } from './LearningMaterialsWorkspace'

type Candidate={id:string;name:string}
type Assignment={lecturerId:string;lecturer:{name:string;role:string;status:string}}
type Data={assignments:Assignment[];candidates:Candidate[];academicSupervisorId?:string}
type Own={programId:string;title:string}

export function LearningLecturersWorkspace({programId,admin}:{programId:string;admin:boolean}){
  const [data,setData]=useState<Data>({assignments:[],candidates:[]})
  const [selected,setSelected]=useState('')
  const [loading,setLoading]=useState(true)
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  const load=useCallback(async()=>{
    setLoading(true)
    try{setData(await api<Data>('/api/learning-lecturers?programId='+encodeURIComponent(programId)));setError('')}
    catch(e){setData({assignments:[],candidates:[]});setError(e instanceof Error?e.message:'تعذر تحميل المحاضرين')}
    finally{setLoading(false)}
  },[programId])
  useEffect(()=>{
    const timer=window.setTimeout(()=>{void load()},0)
    return ()=>window.clearTimeout(timer)
  },[load])
  async function change(lecturerId:string,active:boolean){
    setBusy(true);setError('')
    try{await api('/api/learning-lecturers',{method:'PATCH',body:JSON.stringify({programId,lecturerId,active})});setSelected('');await load()}
    catch(e){setError(e instanceof Error?e.message:'تعذر تعديل التعيين')}
    finally{setBusy(false)}
  }
  const available=data.candidates.filter(c=>!data.assignments.some(a=>a.lecturerId===c.id))
  return <Card><CardContent className="min-w-0 space-y-3 p-4">
    <div className="flex flex-wrap justify-between gap-2"><div><h3 className="font-black">محاضرو البرنامج</h3><p className="text-xs leading-6 text-slate-600">يمكن للإدارة تكليف المشرف الأكاديمي نفسه بالتدريس أو اختيار محاضر آخر. تكليف التدريس وحده لا يمنح صلاحيات الإشراف أو الإدارة؛ وتبقى إدارة اللقاءات وفق آليتها الحالية.</p></div><Button type="button" variant="outline" disabled={busy||loading} onClick={load}>تحديث</Button></div>
    {error&&<p role="alert" className="text-sm text-red-700">{error}</p>}
    {loading?<p role="status" className="text-xs">جارٍ التحميل…</p>:<>
      {!data.assignments.length&&<p className="text-xs text-slate-500">لا يوجد محاضر إضافي معيّن.</p>}
      {data.assignments.map(a=><div key={a.lecturerId} className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-slate-50 p-3"><span className="break-words text-sm font-bold">{a.lecturer.name}{a.lecturerId===data.academicSupervisorId?' (مشرف أكاديمي ومحاضر)':''}{a.lecturer.status!=='ACTIVE'||a.lecturer.role!=='SUPERVISOR'?' (غير مؤهل حاليًا)':''}</span>{admin&&<Button type="button" variant="outline" disabled={busy} onClick={()=>change(a.lecturerId,false)}>إلغاء التعيين</Button>}</div>)}
      {admin&&<form className="flex flex-wrap items-end gap-2" onSubmit={e=>{e.preventDefault();if(selected)void change(selected,true)}}><label className="min-w-0 flex-1 space-y-1 text-xs font-bold">تعيين محاضر<select className="h-10 w-full min-w-0 rounded-md border bg-white px-2" required value={selected} onChange={e=>setSelected(e.target.value)} disabled={busy}><option value="">اختر حساب المحاضر</option>{available.map(c=><option key={c.id} value={c.id}>{c.name}{c.id===data.academicSupervisorId?' — المشرف الأكاديمي نفسه':''}</option>)}</select></label><Button type="submit" disabled={busy||!selected}>تعيين</Button></form>}
    </>}
    <CohortLecturerAssignments key={programId} programId={programId} admin={admin}/>
  </CardContent></Card>
}

export function OwnLecturerWorkspace(){
  return <><OwnProgramLecturerWorkspace/><OwnCohortLectures/><OwnCohortMaterialIntake/></>
}

function OwnProgramLecturerWorkspace(){
  const [rows,setRows]=useState<Own[]>([])
  const [selected,setSelected]=useState('')
  const [error,setError]=useState('')
  const [loading,setLoading]=useState(true)
  const load=useCallback(async()=>{
    setLoading(true)
    try{
      const result=await api<{own:Own[]}>('/api/learning-lecturers')
      setRows(result.own);setSelected(s=>result.own.some(r=>r.programId===s)?s:'');setError('')
    }catch(e){setRows([]);setSelected('');setError(e instanceof Error?e.message:'تعذر تحميل التكليفات')}
    finally{setLoading(false)}
  },[])
  useEffect(()=>{
    const timer=window.setTimeout(()=>{void load()},0)
    return ()=>window.clearTimeout(timer)
  },[load])
  if(loading&&rows.length===0)return null
  if(!error&&!rows.length)return null
  return <section className="space-y-3">
    <Card><CardContent className="space-y-3 p-4">
      <div className="flex flex-wrap justify-between gap-2"><div><h3 className="font-black">تكليفاتي كمحاضر</h3><p className="text-xs text-slate-600">تسجيل استلام المواد في البرامج المكلّف بها فقط.</p></div><Button type="button" variant="outline" disabled={loading} onClick={load}>تحديث</Button></div>
      {error&&<p role="alert" className="text-sm text-red-700">{error}</p>}
      <div className="flex flex-wrap gap-2">{rows.map(r=><Button key={r.programId} type="button" disabled={loading} className="h-auto max-w-full whitespace-normal" variant={selected===r.programId?'default':'outline'} onClick={()=>setSelected(r.programId)}>{r.title}</Button>)}</div>
    </CardContent></Card>
    {selected&&!loading&&rows.some(r=>r.programId===selected)&&<LearningMaterialsWorkspace key={selected} programId={selected} admin={false}/>}
  </section>
}
