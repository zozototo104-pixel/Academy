"use client"
import {useEffect,useRef,useState,type Dispatch,type SetStateAction} from 'react'
import type {Contact,Exchange,Social,Peer,Description} from '../../lib/campus-layout'
import type {Person} from './campus-seats'

type Share=Dispatch<SetStateAction<Social|undefined>>
const button='rounded-xl bg-teal-800 px-3 py-2 text-white disabled:opacity-60'
const fresh=():Social=>({key:crypto.randomUUID()})
type VoiceLink={ice?:Contact['ice'];channel:string;initiator:boolean;description?:Description;share:Share;stopWhenHidden?:boolean}
type VoiceFailure='mic'|'signal'|'ice'|'timeout'
export function directVoiceFailureMessage(kind:VoiceFailure,error?:unknown){
  if(kind==='mic'){
    const name=error&&typeof error==='object'&&'name' in error?String((error as {name?:unknown}).name||''):''
    if(['NotAllowedError','SecurityError'].includes(name))return 'لم يُمنح إذن الميكروفون. اسمح به من المتصفح، ثم أنهِ الصوت واطلب الاتصال مجددًا.'
    if(['NotFoundError','OverconstrainedError'].includes(name))return 'لا يوجد ميكروفون متاح على هذا الجهاز. وصّل ميكروفونًا ثم أعد طلب الاتصال أو تابع بالكتابة.'
    if(['NotReadableError','AbortError'].includes(name))return 'الميكروفون مشغول أو تعذّر تشغيله. أغلق التطبيق الذي يستخدمه ثم أعد طلب الاتصال.'
    return 'تعذّر تشغيل الميكروفون. تحقّق من إذنه ثم أنهِ الصوت واطلب الاتصال مجددًا.'
  }
  if(kind==='signal')return 'تعذّر تبادل إشارة الاتصال مع الطرف الآخر. أنهِ الصوت واطلب الاتصال مجددًا أو تابع بالكتابة.'
  if(kind==='timeout')return 'انتهت مهلة إنشاء الاتصال الصوتي. أنهِ الصوت واطلب الاتصال مجددًا أو تابع بالكتابة.'
  return 'تعذّر إنشاء مسار صوتي مباشر بين الجهازين. تحقّق من الشبكة، ثم أنهِ الصوت واطلب الاتصال مجددًا أو تابع بالكتابة.'
}

export function DirectVoice({channel,initiator,description,share,ice,stopWhenHidden=false}:VoiceLink){
  const [configuration]=useState(ice)
  const output=useRef<HTMLAudioElement>(null)
  const incoming=useRef<(d:Description)=>void>(()=>{})
  const [status,say]=useState('بانتظار إذن الميكروفون والاتصال…')
  useEffect(()=>{
    let closed=false,stream:MediaStream|undefined,pc:RTCPeerConnection|undefined
    let deadline=0,disconnectTimer=0,gatheringTimer=0,shared=false
    const audio=output.current
    function clearTimers(){
      window.clearTimeout(deadline);window.clearTimeout(disconnectTimer);window.clearTimeout(gatheringTimer)
      deadline=0;disconnectTimer=0;gatheringTimer=0
    }
    function stop(){
      closed=true
      clearTimers()
      stream?.getTracks().forEach(track=>track.stop())
      pc?.close()
      if(audio)audio.srcObject=null
    }
    function fail(kind:VoiceFailure='ice',error?:unknown){
      if(closed)return
      stop()
      say(directVoiceFailureMessage(kind,error))
    }
    deadline=window.setTimeout(()=>fail('timeout'),30000)
    async function start(){
      let mic:MediaStream
      try{
        mic=await navigator.mediaDevices.getUserMedia({audio:{echoCancellation:true,noiseSuppression:true},video:false})
      }catch(error){fail('mic',error);return}
      if(closed){mic.getTracks().forEach(t=>t.stop());return}
      stream=mic
      const connection=new RTCPeerConnection(configuration)
      pc=connection
      mic.getAudioTracks().forEach(track=>connection.addTrack(track,mic))
      connection.ontrack=e=>{
        if(!closed&&audio){
          audio.srcObject=new MediaStream([e.track])
          void audio.play().catch(()=>{if(!closed)say('اضغط تشغيل لسماع الطرف الآخر.')})
        }
      }
      function connected(){
        window.clearTimeout(deadline);deadline=0
        window.clearTimeout(disconnectTimer);disconnectTimer=0
        say('متصل · الميكروفون مفتوح')
      }
      function disconnected(){
        if(disconnectTimer)return
        say('انقطع المسار الصوتي مؤقتًا… نحاول استعادته.')
        disconnectTimer=window.setTimeout(()=>fail('ice'),8000)
      }
      connection.onconnectionstatechange=()=>{
        if(closed)return
        if(connection.connectionState==='connected'&&!['disconnected','failed','closed'].includes(connection.iceConnectionState))connected()
        else if(connection.connectionState==='disconnected')disconnected()
        else if(['closed','failed'].includes(connection.connectionState))fail('ice')
      }
      connection.oniceconnectionstatechange=()=>{
        if(closed)return
        if(['connected','completed'].includes(connection.iceConnectionState)){
          // ICE alone is not a usable peer connection; DTLS can still fail.
          if(connection.connectionState===undefined||connection.connectionState==='connected')connected()
        }
        else if(connection.iceConnectionState==='disconnected')disconnected()
        else if(['closed','failed'].includes(connection.iceConnectionState))fail('ice')
      }
      function shareDescription(){
        if(closed||shared)return
        const d=connection.localDescription
        if(!d||(d.type!=='offer'&&d.type!=='answer'))return
        shared=true
        window.clearTimeout(gatheringTimer);gatheringTimer=0
        const signal:Description={type:d.type,sdp:d.sdp}
        share(prev=>prev?.exchange?.voice?{...prev,exchange:{...prev.exchange,channel,description:signal}}:prev)
      }
      function armGatheringFallback(){
        if(closed||gatheringTimer||shared)return
        if(connection.iceGatheringState==='complete'){shareDescription();return}
        // STUN can leave gathering incomplete on restrictive networks. After a
        // bounded wait, publish the candidates gathered so far instead of
        // withholding the only offer/answer until the overall deadline.
        gatheringTimer=window.setTimeout(()=>{gatheringTimer=0;shareDescription()},8000)
      }
      connection.onicegatheringstatechange=()=>{
        if(connection.iceGatheringState==='complete')shareDescription()
      }
      let applied=false
      async function apply(d:Description){
        if(applied||closed)return
        applied=true
        await connection.setRemoteDescription(d)
        if(!initiator&&!closed){
          await connection.setLocalDescription(await connection.createAnswer())
          armGatheringFallback()
        }
      }
      if(initiator){
        await connection.setLocalDescription(await connection.createOffer())
        armGatheringFallback()
      }
      incoming.current=d=>{void apply(d).catch(error=>fail('signal',error))}
      if(pending)incoming.current(pending)
    }
    let pending:Description|undefined
    incoming.current=d=>{pending=d}
    function leaveVisibleRoom(){
      if(closed)return
      window.clearTimeout(deadline)
      stop()
      say('توقّف الصوت عند مغادرة الصفحة. ابدأ اتصالًا جديدًا عند العودة.')
    }
    function checkVisibility(){if(document.hidden)leaveVisibleRoom()}
    if(stopWhenHidden){
      document.addEventListener('visibilitychange',checkVisibility)
      window.addEventListener('pagehide',leaveVisibleRoom)
    }
    if(stopWhenHidden&&document.hidden)leaveVisibleRoom()
    else void start().catch(error=>fail('signal',error))
    return ()=>{
      if(stopWhenHidden){
        document.removeEventListener('visibilitychange',checkVisibility)
        window.removeEventListener('pagehide',leaveVisibleRoom)
      }
      window.clearTimeout(deadline)
      if(!closed)stop()
    }
  },[channel,initiator,share,configuration,stopWhenHidden])
  useEffect(()=>{if(description)incoming.current(description)},[description])
  return <div><p role="status">{status}</p><audio ref={output} autoPlay controls className="max-w-full" aria-label="صوت الزميل"/></div>
}

export function VoiceNote({send,persistent=false}:{send:(src:string)=>void;persistent?:boolean}){
  const [status,say]=useState('')
  const [sample,preview]=useState('')
  const [recording,mark]=useState(false)
  const finish=useRef<()=>void>(()=>{})
  const abort=useRef<()=>void>(()=>{})
  useEffect(()=>()=>abort.current(),[])
  async function record(){
    let active=true,timer=0,stream:MediaStream|undefined,recorder:MediaRecorder|undefined
    function release(){clearTimeout(timer);stream?.getTracks().forEach(t=>t.stop())}
    abort.current=()=>{active=false;release()}
    function failed(){
      release()
      if(active){mark(false);say('تعذّر التسجيل. راجع إذن الميكروفون أو أرسل مقطعًا أقصر.')}
    }
    try{
      say('بانتظار إذن الميكروفون…');mark(true)
      finish.current=()=>{abort.current();mark(false);say('')}
      stream=await navigator.mediaDevices.getUserMedia({audio:true,video:false})
      if(!active){release();return}
      const mimeType=['audio/webm','audio/mp4','audio/ogg'].find(t=>MediaRecorder.isTypeSupported(t))
      if(!mimeType)throw Error()
      const mic=new MediaRecorder(stream,{mimeType,audioBitsPerSecond:24000})
      recorder=mic
      const pieces:Blob[]=[]
      mic.ondataavailable=e=>{if(e.data.size)pieces.push(e.data)}
      mic.onerror=failed
      mic.onstop=()=>{
        release()
        if(!active)return
        mark(false)
        const blob=new Blob(pieces,{type:mimeType})
        if(!blob.size||blob.size>44500){failed();return}
        const reader=new FileReader()
        reader.onerror=failed
        reader.onload=()=>{if(active){preview(String(reader.result));say(persistent?"استمع قبل الإرسال. سيُحفظ المقطع في المحادثة.":'استمع قبل الإرسال. يُتاح المقطع لزميلك لمدة دقيقة داخل المحادثة.')}}
        reader.readAsDataURL(blob)
      }
      mic.start();say('جارٍ التسجيل · خمس ثوانٍ كحد أقصى')
      finish.current=()=>{if(recorder?.state==='recording')recorder.stop()}
      timer=window.setTimeout(finish.current,5000)
    }catch{failed()}
  }
  return <div className="space-y-2">
    {sample?<><audio className="max-w-full" controls src={sample}/>
      <button className={button} onClick={()=>{send(sample);preview('');say('')}}>إرسال المقطع</button>{' '}
      <button onClick={()=>{preview('');say('')}}>حذف المقطع</button>
    </>:<button className="underline" onClick={()=>recording?finish.current():void record()}>{recording?'إيقاف التسجيل':'تسجيل رسالة صوتية'}</button>}
    <p role="status">{status}</p>
  </div>
}

function Conversation({peer,contact,social,share}:{peer:Peer;contact:Contact;social:Social;share:Share}){
  const [draft,write]=useState('')
  const current:Exchange=social.exchange?.id===contact.id?social.exchange:{id:contact.id,lines:[]}
  const wasConnected=useRef(false)
  useEffect(()=>{
    const ended=wasConnected.current&&!contact.channel
    wasConnected.current=!!contact.channel
    if(ended)share(prev=>prev?.exchange?.voice?{...prev,exchange:{id:contact.id,lines:prev.exchange.lines}}:prev)
  },[contact.channel,contact.id,share])
  const lines=[...current.lines.map(l=>({...l,from:'أنت'})),...contact.lines.map(l=>({...l,from:peer.name}))].sort((a,b)=>a.at-b.at)
  function send(){
    if(!draft.trim())return
    share({...social,exchange:{...current,lines:[...current.lines,{text:draft.trim(),at:Date.now()}].slice(-10)}})
    write('')
  }
  function voice(){
    share({...social,exchange:{id:contact.id,lines:current.lines,voice:current.voice?undefined:crypto.randomUUID()}})
  }
  return <div className="space-y-2">
    <strong>حديث خاص مع {peer.name}</strong>
    <p>تظهر آخر عشر رسائل لكل طرف أثناء التواصل فقط. لا تشارك معلومات حسّاسة.</p>
    <div role="log" className="max-h-52 space-y-1 overflow-auto">
      {lines.map((l,i)=><p key={i} className="break-words rounded-lg bg-white p-2"><b>{l.from} </b>{l.text}</p>)}
    </div>
    <div className="flex gap-2">
      <input className="min-w-0 flex-1 rounded-lg border p-2" maxLength={360} value={draft} placeholder="اكتب لزميلك" aria-label="رسالة خاصة" onChange={e=>write(e.target.value)} onKeyDown={e=>{if(e.key==='Enter'&&!e.nativeEvent.isComposing){e.preventDefault();send()}}}/>
      <button type="button" className={button} disabled={!draft.trim()} onClick={send}>إرسال</button>
    </div>
    {contact.clip&&<div>رسالة صوتية من {peer.name}<audio className="max-w-full" controls src={contact.clip.src}/></div>}
    {!current.voice&&<VoiceNote send={src=>share({...social,exchange:{...current,clip:{src,until:Date.now()+60000}}})}/>}
    {current.clip&&<p>اخترت مشاركة مقطع صوتي مؤقت.</p>}
    <p className="text-xs">الاتصال الصوتي مباشر بعد موافقة الطرفين. قد يكشف عنوان الشبكة للطرف الآخر. أوقف ميكروفون المحاضرة أولًا.</p>
    <button type="button" className={button} onClick={voice}>{current.voice?'إنهاء الصوت':contact.voice?'قبول الاتصال الصوتي':'طلب اتصال صوتي'}</button>
    {current.voice&&(contact.channel?<DirectVoice stopWhenHidden ice={contact.ice} key={contact.channel} channel={contact.channel} initiator={contact.initiator} description={contact.description} share={share}/>:<p>بانتظار موافقة زميلك على الصوت…</p>)}
  </div>
}

export function CampusPeers({url,people,social,contact,share}:{url:string;people:Person[];social?:Social;contact?:Contact;share:Share}){
  const visible=people.filter(p=>p.peer&&!p.mine)
  const nearby=visible.flatMap(p=>p.peer?.near?[p.peer]:[])
  const selected=nearby.find(p=>p.token===social?.target)
  const [blocked,block]=useState<string[]>([])
  const [notice,notify]=useState('')
  const [saving,lock]=useState(false)
  const [recent,remember]=useState<Peer[]>([])
  const [reported,markReported]=useState<string[]>([])
  useEffect(()=>{
    const current=people.flatMap(p=>p.peer?.near&&p.peer.reportProof?[p.peer]:[])
    if(!current.length)return
    const timer=window.setTimeout(()=>remember(prev=>[...current,...prev.filter(p=>!current.some(c=>c.token===p.token))].slice(0,24)),0)
    return ()=>clearTimeout(timer)
  },[people])
  async function restrict(peer:Peer,report:boolean){
    const target=peer.reportProof
    if(!target)return
    if(saving)return
    lock(true)
    try{
      const r=await fetch(url,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({action:report?'report':'block',target})})
      if(!r.ok)throw Error()
      block(list=>[...list,peer.token]);share(fresh())
      if(report)markReported(list=>[...list,peer.token])
      notify(report?'تم الحظر وإحالة البلاغ للإدارة دون نسخ المحادثة.':'تم حظر التواصل بين الحسابين.')
    }catch{notify('تعذّر تأكيد الحظر. أوقف التواصل وأعد المحاولة.')}
    finally{lock(false)}
  }
  const controls=(peer:Peer)=><>
    <button disabled={saving} className="underline" onClick={()=>void restrict(peer,false)}>حظر التواصل</button>
    <button disabled={saving} className="font-bold text-red-800" onClick={()=>void restrict(peer,true)}>حظر وإبلاغ الإدارة</button>
  </>
  const active=!!(selected&&contact)
  useEffect(()=>{
    // End a previous pairing on either withdrawal, distance or loss of the server lease.
    if(!social?.target)return
    const lease=window.setTimeout(()=>share(fresh()),!selected||(!active&&social.exchange)?0:10000)
    return ()=>clearTimeout(lease)
  },[active,selected,social,share,people])
  return <section className="space-y-2 rounded-xl border border-teal-300 bg-teal-50 p-3 text-sm text-slate-900">
    <h5 className="font-bold">زملاء المحاضرة · حضور معتمد</h5>
    {notice&&<p role="status">{notice}</p>}
    {!social?<><p>عند التفعيل يظهر اسم حسابك وموقع شخصيتك لزملائك المشاركين المعتمد حضورهم في هذا اللقاء فقط. المحادثة اختيارية.</p>
      <button className={button} onClick={()=>share(fresh())}>إظهار اسمي والتواصل مع الزملاء</button></>:<>
      <button className="underline" onClick={()=>share(undefined)}>إخفاء اسمي وإيقاف التواصل</button>
      {recent.filter(p=>!reported.includes(p.token)&&!nearby.some(c=>c.token===p.token)).map(p=>
        <button key={p.token} disabled={saving} className="block text-red-800" onClick={()=>void restrict(p,true)}>
          حظر وإبلاغ الإدارة عن تواصل سابق مع {p.name} (خلال ٣٠ دقيقة)
        </button>)}
      {selected?<div className="space-y-2">
        {controls(selected)}
        {contact?<Conversation key={contact.id} peer={selected} contact={contact} social={social} share={share}/>:<p>بانتظار موافقة {selected.name}…</p>}
        <button className="font-bold text-red-800" onClick={()=>share(fresh())}>إنهاء المحادثة</button>
      </div>:<>
        <p>اقترب أثناء التجوّل أو اجلس بجوار زميل. ينتهي الحديث عند الابتعاد أو المغادرة.</p>
        {visible.map(p=>p.peer&&<div key={p.peer.token} className="flex flex-wrap items-center gap-2">
          <span>مقعد {p.seat} · <bdi>{p.peer.name}</bdi></span>
          {p.peer.near&&!blocked.includes(p.peer.token)&&<>
            <button className={button} onClick={()=>share({...social,target:p.peer!.token,link:crypto.randomUUID()})}>{p.peer.inviting?'قبول المحادثة':'طلب محادثة'}</button>
            {controls(p.peer)}
            <button className="underline" onClick={()=>block([...blocked,p.peer!.token])}>تجاهل</button>
          </>}
        </div>)}
        {!visible.length&&<p>لا يوجد زملاء فعّلوا التواصل معك حاليًا.</p>}
      </>}
    </>}
  </section>
}
