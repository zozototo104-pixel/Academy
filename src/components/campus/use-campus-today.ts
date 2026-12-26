'use client'

import {useCallback,useEffect,useState} from 'react'
import {fetchTodaySnapshot,type TodaySnapshot} from './campus-today-response'

type Read = {status:'loading'|'error'}|{status:'ready';snapshot:TodaySnapshot}

/** Keep reading errors distinct from an authorized account with zero dated tasks. */
export function useCampusToday(enabled:boolean, visit:unknown) {
  const [version,bump]=useState(0)
  const [record,setRecord]=useState<{visit:unknown; version:number; read:Read}>()
  const refresh=useCallback(()=>bump(current=>current+1),[])
  useEffect(()=>{
    if (!enabled) return
    let pending:AbortController|undefined
    const clear=()=>{
      pending?.abort()
      setRecord(undefined)
    }
    const load=()=>{
      pending?.abort()
      if (document.hidden) { clear(); return }
      const controller=new AbortController()
      pending=controller
      void fetchTodaySnapshot(controller.signal).then(snapshot=>{
        if (!controller.signal.aborted) setRecord({visit,version,read:snapshot ? {status:'ready',snapshot} : {status:'error'}})
      })
    }
    load()
    const timer=window.setInterval(()=>{if(!document.hidden)load()},60_000)
    document.addEventListener('visibilitychange',load)
    window.addEventListener('pagehide',clear)
    window.addEventListener('pageshow',load)
    return ()=>{
      pending?.abort()
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange',load)
      window.removeEventListener('pagehide',clear)
      window.removeEventListener('pageshow',load)
    }
  },[enabled,visit,version])
  const read:Read=enabled&&record&&record.visit===visit&&record.version===version ? record.read : {status:'loading'}
  return {read,refresh}
}
