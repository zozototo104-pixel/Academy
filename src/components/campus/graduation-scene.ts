import * as T from 'three'
import { loadCast, release, type Actor } from './campus-cast'

export function ceremony(canvas:HTMLCanvasElement,name:string,program:string,near:(value:boolean)=>void,fail:()=>void,restorePhoto?:(url:string)=>void){
  const renderer=new T.WebGLRenderer({canvas,antialias:true})
  const scene=new T.Scene()
  scene.background=new T.Color('#101c37')
  const camera=new T.PerspectiveCamera(55,1,.05,60)
  const sky=new T.HemisphereLight(0xfff5e6,0xa6b4d4,1.85)
  const light=new T.DirectionalLight(0xffecce,2.3)
  light.position.set(4,7,6)
  scene.add(sky,light)
  const gold=new T.MeshStandardMaterial({color:0xe6ae4a,metalness:.48,roughness:.32})
  const trim=new T.MeshBasicMaterial({color:0xffdc86})
  const navy=new T.MeshStandardMaterial({color:0x172e52})
  const blue=new T.MeshStandardMaterial({color:0x214572})
  const red=new T.MeshStandardMaterial({color:0x9f163f})
  const cube=new T.BoxGeometry(),sphere=new T.SphereGeometry(.5,16,12)
  function part(parent:T.Object3D,material:T.Material,x:number,y:number,z:number,w:number,h:number,d:number,geometry:T.BufferGeometry=cube){
    const m=new T.Mesh(geometry,material)
    m.position.set(x,y,z);m.scale.set(w,h,d);parent.add(m)
    return m
  }
  const box=(m:T.Material,x:number,y:number,z:number,w:number,h:number,d:number)=>part(scene,m,x,y,z,w,h,d)
  const parquet=new T.TextureLoader().load('/campus/tex/parquet.webp')
  parquet.wrapS=parquet.wrapT=T.RepeatWrapping;parquet.repeat.set(5,6);parquet.colorSpace=T.SRGBColorSpace
  const floor=new T.MeshStandardMaterial({map:parquet,color:0xb98661})
  box(floor,0,-.1,2,18,.2,24)
  box(red,0,.01,5,2.4,.03,15)
  box(navy,0,.4,-5,17,.8,5)
  box(floor,0,.8,-5,17,.04,5)
  box(gold,0,.74,-2.49,17,.08,.03)
  box(navy,0,4,-7.4,18,9,.2)
  for(let i=0;i<4;i++){
    box(red,0,.1*(i+1),-1.1-i*.4,2.8,.2*(i+1),.42)
    box(gold,0,.2*(i+1),-.89-i*.4,2.8,.035,.04)
  }
  for(let i=-24;i<=24;i++)box(i%2?navy:blue,i*.36,4,-7,.4,8,.45).rotation.y=i%2?.47:-.47
  for(const side of [-1,1]){
    box(trim,side*1.16,.04,5,.035,.02,15)
    box(navy,side*8.2,4,2,.2,9,24)
    for(let i=0;i<8;i++){
      box(gold,side*8,3.5,i*2-6,.3,7,.22)
      box(trim,side*7.86,3.6,i*2-6,.04,4,.05)
    }
    for(let i=0;i<29;i++){
      const x=side*(3.68+.28*Math.sin(i*2.3)+Math.min(0,21-i)*.36)
      part(scene,[gold,blue,trim,navy][i%4],x,1+i*.2,-6.05+.25*Math.cos(i*2.3),.46,.53,.46,sphere)
    }
    const lamp=new T.PointLight(0xffce76,6,4)
    lamp.position.set(3*side,4.8,-5);scene.add(lamp)
    for(let i=0;i<4;i++){
      box(gold,side*(4.8+i*.74),3,-6.44,.13,4+i*.57,.13)
    }
  }
  const board=document.createElement('canvas')
  board.width=1536;board.height=512
  const ctx=board.getContext('2d')!
  ctx.fillStyle='#091933';ctx.fillRect(0,0,1536,512)
  ctx.strokeStyle='#d7ae61';ctx.lineWidth=5;ctx.strokeRect(18,18,1500,476)
  ctx.direction='rtl';ctx.textAlign='center'
  function line(text:string,y:number,size:number,color:string){
    ctx.fillStyle=color;ctx.font='bold '+size+'px Arial';ctx.fillText(text,768,y,1400)
  }
  line('✦   حفل التخرّج   ✦',123,70,'#ffda91')
  line(name,292,122,'#ffffff')
  line('تخرّج في برنامج  «'+program+'»',423,72,'#ffda91')
  const map=new T.CanvasTexture(board);map.colorSpace=T.SRGBColorSpace
  box(gold,0,4.14,-6.48,6.6,2.26,.14)
  part(scene,new T.MeshBasicMaterial({map}),0,4.14,-6.39,6.5,2.16,1,new T.PlaneGeometry())
  const crowd=new T.Group();scene.add(crowd)
  const guests:Actor[]=[]
  const committee:Actor[]=[]
  const cap=new T.Group()
  part(cap,navy,0,0,0,.29,.16,.29,sphere)
  part(cap,navy,0,.07,0,.4,.035,.4).rotation.y=.78
  part(cap,gold,-.24,-.04,0,.017,.23,.017)
  part(cap,gold,-.24,-.16,0,.045,.09,.045)
  scene.add(cap)
  const diploma=new T.Group()
  part(diploma,gold,0,0,0,.5,.35,.04)
  part(diploma,new T.MeshBasicMaterial({color:0xfff1d4}),0,0,.023,.46,.31,.01)
  for(let i=0;i<3;i++)part(diploma,gold,0,.09-i*.045,.033,.3-i*.045,.012,.01)
  part(diploma,red,0,-.082,.035,.08,.08,.02,sphere)
  scene.add(diploma);diploma.visible=false
  const confetti=Array.from({length:135},(_,i)=>box([gold,trim,red,blue][i%4],Math.sin(i*89)*4,8,-5.8+(i%17)*.16,.054,.1,.012))
  const shadowMaterial=new T.MeshBasicMaterial({color:0x150d14,transparent:true,opacity:.38,depthWrite:false})
  const shadow=part(scene,shadowMaterial,0,.05,0,.96,.012,.53,sphere)
  const position=new T.Vector3(0,0,8.5)
  let student:Actor,portrait:Actor
  let heading=0,previous=0,frame=0,closed=false,close=false,posing=false,elapsed=0
  let snapshot:((url:string)=>void)|undefined
  const size=()=>{
    if(!canvas.clientHeight||!canvas.clientWidth)return
    const aspect=canvas.clientWidth/Math.max(1,canvas.clientHeight)
    const height=Math.min(980,Math.max(480,canvas.clientHeight*1.5))
    renderer.setSize(Math.round(height*aspect),height,false)
    camera.aspect=aspect;camera.updateProjectionMatrix()
  }
  const observer=new ResizeObserver(size)
  observer.observe(canvas);size()
  function hat(a:Actor){
    const top=a.at('HeadTop_End')
    cap.position.copy(top);cap.position.y+=.025
  }
  const draw=(now:number)=>{
    if(closed)return
    frame=requestAnimationFrame(draw)
    if(now-previous<33||document.hidden)return
    const dt=Math.min(.12,(now-previous)/1000)
    previous=now
    const t=now/1000
    const wide=Math.max(1,1/camera.aspect)
    if(!posing){
      position.z=T.MathUtils.clamp(position.z-heading*dt*2.65,-4.2,8.5)
      position.y=T.MathUtils.clamp((-.82-position.z)*.5,0,.82)
      student.body.position.copy(position)
      student.update(dt,t,!!heading)
      hat(student);shadow.position.set(0,position.y+.05,position.z)
      if(close!==(position.z<=-3.3)){close=!close;near(close)}
      camera.position.set(0,2.23+position.y,Math.max(position.z+3.5,-4+3.2*wide))
      camera.lookAt(0,1.7+position.y*.6,position.z-1)
    }else{
      elapsed+=dt
      portrait.body.position.lerp(new T.Vector3(0,.82,-4.64),Math.min(1,dt*6))
      portrait.body.rotation.y=Math.PI*Math.max(0,1-elapsed*1.4)
      hat(portrait);shadow.position.set(0,.83,portrait.body.position.z)
      diploma.visible=elapsed>.7;diploma.position.set(0,2.11,-4.29)
      camera.position.lerp(new T.Vector3(0,2.6,-5+Math.max(5,6.4/camera.aspect)),Math.min(1,dt*5))
      camera.lookAt(0,2.87,-5)
    }
    if(!posing)guests.forEach(a=>a.update(dt,t))
    committee.forEach(a=>a.update(dt,t))
    confetti.forEach((m,i)=>{
      m.position.y=6.5-((t*(posing?1.4:.55)+i*.64)%6)
      m.rotation.set(i+t*3,i+t*4,i+t)
      m.visible=!posing||Math.abs(m.position.x)>2.1||m.position.y>5.3
    })
    if(snapshot&&elapsed>1.65){
      const done=snapshot;snapshot=undefined
      camera.aspect=1.5;camera.position.set(0,2.95,.22);camera.lookAt(0,2.95,-5)
      camera.updateProjectionMatrix();renderer.setSize(1500,1000,false)
      renderer.render(scene,camera)
      try{done(canvas.toDataURL('image/jpeg',.94))}catch{done('')}
      cancelAnimationFrame(frame);observer.disconnect();return
    }
    renderer.render(scene,camera)
  }
  const models=loadCast()
  void models.then(cast=>{
    if(closed)return
    for(let row=0;row<6;row++)for(const side of [-1,1])for(let j=0;j<3;j++){
      const x=side*(1.78+j*1.16),z=.3+row*1.57
      const guest=cast.actor((row*5+j+(side+1))%3,'applause')
      guest.body.position.x=x;guest.body.position.z=z;guest.body.rotation.y=Math.PI+side*.16
      crowd.add(guest.body);guests.push(guest)
      part(crowd,navy,x,.27,z,.73,.54,.68)
      part(crowd,blue,x,.79,z+.3,.73,.65,.12)
      part(crowd,gold,x,1.12,z+.3,.73,.025,.12)
    }
    for(const [i,x] of [-1.69,-.84,.84,1.69].entries()){
      const member=cast.actor([0,1,2,1][i],'applause',true)
      member.body.position.set(x,.82,-4.8)
      member.body.rotation.y=-x*.12
      part(scene,shadowMaterial,x,.83,-4.8,.94,.012,.46,sphere)
      committee.push(member);scene.add(member.body)
    }
    student=cast.actor(0,'',true);portrait=cast.actor(0,'diploma',true)
    student.body.rotation.y=Math.PI;scene.add(student.body,portrait.body);portrait.body.visible=false
    if(restorePhoto){
      posing=true;student.body.visible=false;crowd.visible=false
      portrait.body.visible=true;portrait.body.position.set(0,.82,-4.64)
      snapshot=restorePhoto
    }
    frame=requestAnimationFrame(draw);canvas.dataset.cast='ready'
  }).catch(()=>{if(!closed)fail()})
  return {
    move(value:number){heading=value},
    pose(done:(photo:string)=>void){
      posing=true;snapshot=done;student.body.visible=false;crowd.visible=false
      portrait.body.visible=true;portrait.body.position.copy(position)
    },
    dispose(){
      closed=true;observer.disconnect();cancelAnimationFrame(frame)
      release(scene);void models.then(c=>c.dispose()).catch(()=>{});renderer.dispose()
    }
  }
}
