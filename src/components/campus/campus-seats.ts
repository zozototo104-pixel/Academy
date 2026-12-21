import * as T from 'three'
import {chair,type Location,type Peer} from '../../lib/campus-layout'
export type Person={caption?:string;peer?:Peer;seat:number|null;mine:boolean;teacher:boolean;signal:string;zoom:boolean}

import {loadCast,type Actor,type Cast} from './campus-cast'
export type SeatState='free'|'occupied'|'mine'
export const LECTURE_BOARD_CORNERS: ReadonlyArray<readonly [number, number, number]> = [
  [-3, 3.6, -4.24],
  [3, 3.6, -4.24],
  [-3, 1.0, -4.24],
  [3, 1.0, -4.24],
]
export type LectureScreenRect = { left: number; top: number; width: number; height: number }
export function projectLectureScreen(cam: T.Camera): LectureScreenRect | null {
  cam.updateMatrixWorld()
  const pts = LECTURE_BOARD_CORNERS.map(([x, y, z]) => {
    const v = new T.Vector3(x, y, z).project(cam)
    return { x: (v.x + 1) / 2, y: (1 - v.y) / 2, z: v.z }
  })
  if (pts.some(p => p.z < -1 || p.z > 1)) return null
  const clamp = (n: number) => Math.max(0, Math.min(1, n))
  const left = clamp(Math.max(pts[0].x, pts[2].x))
  const right = clamp(Math.min(pts[1].x, pts[3].x))
  const top = clamp(Math.max(pts[0].y, pts[1].y))
  const bottom = clamp(Math.min(pts[2].y, pts[3].y))
  const width = right - left
  const height = bottom - top
  if (width < 0.05 || height < 0.05) return null
  return { left, top, width, height }
}
export function seating(canvas:HTMLCanvasElement,select:(n:number,state?:SeatState)=>void,failed:()=>void,locate?:(p?:Location)=>void,study=false){
  const renderer=new T.WebGLRenderer({canvas,antialias:true,alpha:false})
  renderer.setSize(880,480,false)
  const camera=new T.OrthographicCamera(-7.1,7.1,3.87,-3.87,.1,80)
  if(study){camera.position.set(0,9,15);camera.lookAt(0,1.5,0);camera.zoom=.87}
  else{camera.position.set(0,8.8,15);camera.lookAt(0,1.45,-.4);camera.zoom=.88}
  camera.updateProjectionMatrix()
  const scene=new T.Scene()
  scene.background=new T.Color('#162c40')
  scene.add(new T.HemisphereLight(0xfff6e4,0xb4c2de,1.9))
  const key=new T.DirectionalLight(0xffedd1,2.2)
  key.position.set(-3,8,5)
  scene.add(key)
  const material=new T.MeshStandardMaterial({roughness:.68})
  const cubes=new T.InstancedMesh(new T.BoxGeometry(),material,850)
  const rounds=new T.InstancedMesh(new T.SphereGeometry(.5,12,8),material,160)
  scene.add(cubes,rounds)
  const dummy=new T.Object3D()
  const targets=new Map<number,{seat:number,state:SeatState}>()
  let highlighted=0
  const shape=(mesh:T.InstancedMesh,x:number,y:number,z:number,w:number,h:number,d:number,color:string,rx=0,rz=0)=>{
    dummy.position.set(x,y,z);dummy.scale.set(w,h,d);dummy.rotation.set(rx,0,rz);dummy.updateMatrix()
    const i=mesh.count++
    mesh.setMatrixAt(i,dummy.matrix);mesh.setColorAt(i,new T.Color(color))
    return i
  }
  let cast:Cast|undefined,closed=false,walking=false,previous=0,frame=0
  const actors=new Map<string,Actor>()
  const visible=new Set<string>()
  const labels=new Map<string,T.Sprite>()
  const seen=new Set<string>()
  function label(p:Person,x:number,y:number,z:number){
    const name=study?p.caption:p.peer?.name
    if(!name)return
    const key=(p.peer?.token||p.seat)+'-'+name
    seen.add(key)
    let sprite=labels.get(key)
    if(!sprite){
      const surface=document.createElement('canvas')
      surface.width=512;surface.height=104
      const ctx=surface.getContext('2d')!
      ctx.fillStyle=p.mine?'#805112':'#09223e'
      ctx.beginPath();ctx.roundRect(2,2,508,100,32);ctx.fill()
      ctx.strokeStyle='#f5cf86';ctx.lineWidth=4;ctx.stroke()
      ctx.font='bold 63px Arial';ctx.direction='rtl';ctx.textAlign='center';ctx.fillStyle='#ffffff'
      ctx.fillText(name,256,71,486)
      const map=new T.CanvasTexture(surface);map.colorSpace=T.SRGBColorSpace
      sprite=new T.Sprite(new T.SpriteMaterial({map,depthWrite:false}))
      sprite.userData.seat=p.seat
      labels.set(key,sprite);scene.add(sprite)
    }
    if(study&&p.seat===0)sprite.scale.set(5.6,1.05,1)
    else sprite.scale.set(1.58,.42,1)
    sprite.position.set(x,y,z)
  }
  function removeLabel(sprite:T.Sprite){
    sprite.removeFromParent();sprite.material.map?.dispose();sprite.material.dispose()
  }
  const perspective=new T.PerspectiveCamera(59,880/480,.05,50)
  const visitor=new T.Vector3(0,0,4)
  let direction=''
  let latest:Person[]=[],page=0
  function avatar(x:number,z:number,p:Person,standing=false){
    if(!cast||!study&&walking&&p.mine)return
    label(p,x,standing?2.16:1.82,z)
    const id=[p.seat,p.signal,p.teacher,standing].join('-')
    visible.add(id)
    if(!actors.has(id)){
      const person=cast.actor(p.teacher?2:(p.seat||0)%2,p.signal,standing)
      actors.set(id,person)

      person.body.rotation.y=p.teacher?0:Math.PI
      scene.add(person.body)
    }
    const person=actors.get(id)!
    person.body.position.x=x;person.body.position.z=z
    if(!study&&!p.peer&&(p.signal||p.mine))shape(rounds,x+.4,1.75,z,.18,.18,.18,'#ffbf32')
    if(p.zoom)shape(rounds,x,1.75,z,.14,.14,.14,'#60caff')
  }
  let sheet:T.Mesh<T.PlaneGeometry,T.MeshStandardMaterial>|undefined
  let turning=0, forward=true
  let walker:Actor|undefined
  function render(now:number){
    if(closed)return
    frame=requestAnimationFrame(render)
    if(now-previous<40||document.hidden)return
    const dt=Math.min(.1,(now-previous)/1000)
    previous=now
    if(walking&&walker){
      const dx=Number(direction==='right')-Number(direction==='left')
      const dz=Number(direction==='back')-Number(direction==='forward')
      const x=T.MathUtils.clamp(visitor.x+dx*dt*2,-5.9,5.9)
      const z=T.MathUtils.clamp(visitor.z+dz*dt*2,-2.02,4.6)
      const lane=(v:number)=>Math.abs(v)<.68||Math.abs(v)>5.55
      const cross=(v:number)=>v>4.45||v< -1.95||[.01,1.66,3.31].some(row=>Math.abs(v-row)<.13)
      if(lane(x)||cross(visitor.z))visitor.x=x
      if(lane(visitor.x)||cross(z))visitor.z=z
      walker.body.position.copy(visitor)
      locate?.({x:visitor.x,z:visitor.z,page:page/24})
      if(dx||dz)walker.body.rotation.y=Math.atan2(dx,dz)
      walker.update(dt,now/1000,!!direction)
      perspective.position.set(visitor.x,2.45,visitor.z+2.35)
      perspective.lookAt(visitor.x*.8,1,visitor.z-1.6)
    }
    actors.forEach(a=>a.update(dt,now/1000))
    if(sheet?.visible){
      const t=T.MathUtils.clamp((now-turning)/420,0,1)
      const ease=t*t*(3-2*t)
      sheet.rotation.z=Math.PI*(forward?ease:1-ease)
      if(t===1)sheet.visible=false
    }
    renderer.render(scene,walking?perspective:camera)
  }
  void loadCast().then(group=>{
    if(closed){group.dispose();return}
    cast=group;walker=group.actor(0,'',true);walker.body.rotation.y=Math.PI
    scene.add(walker.body);walker.body.visible=walking
    api.draw(latest,page)
    canvas.dataset.cast='ready'
    frame=requestAnimationFrame(render)
  }).catch(()=>{if(!closed)failed()})
  const ray=new T.Raycaster()
  const bodies=new Map<number,T.Box3>()
  const pick=(event:PointerEvent|MouseEvent)=>{
    const rect=canvas.getBoundingClientRect()
    ray.setFromCamera(new T.Vector2(2*(event.clientX-rect.left)/rect.width-1,1-2*(event.clientY-rect.top)/rect.height),walking?perspective:camera)
    const hit=ray.intersectObject(cubes)[0]
    if(study){
      const tag=ray.intersectObjects([...labels.values()],false)[0]
      if(tag?.object.userData.seat&&(!hit||tag.distance<hit.distance))return{seat:tag.object.userData.seat as number,state:'occupied' as SeatState}
      let picked=0,best=hit?.distance??Infinity
      const out=new T.Vector3()
      bodies.forEach((bounds,n)=>{
        if(ray.ray.intersectBox(bounds,out)){
          const distance=ray.ray.origin.distanceTo(out)
          if(distance<best){best=distance;picked=n}
        }
      })
      if(picked)return{seat:picked,state:'occupied' as SeatState}
      return undefined
    }
    return targets.get(hit?.instanceId??-1)
  }
  const setHighlight=(seat:number)=>{
    if(highlighted===seat)return
    highlighted=seat
    if(latest.length||seat)api.draw(latest,page)
  }
  const hover=(event:PointerEvent)=>{
    const found=pick(event)
    canvas.style.cursor=found?(found.state==='free'?'pointer':'not-allowed'):''
    setHighlight(found?.seat??0)
  }
  const press=(event:PointerEvent)=>{
    const found=pick(event)
    if(found)setHighlight(found.seat)
  }
  const leave=()=>{canvas.style.cursor='';setHighlight(0)}
  const tap=(event:MouseEvent)=>{
    const found=pick(event)
    if(found){setHighlight(found.seat);select(found.seat,found.state)}
  }
  const onLost=(event:Event)=>{event.preventDefault();if(!closed)failed()}
  canvas.addEventListener('webglcontextlost',onLost)
  canvas.addEventListener('click',tap)
  canvas.addEventListener('pointermove',hover)
  canvas.addEventListener('pointerdown',press)
  canvas.addEventListener('pointerleave',leave)
  const api={
    screen(){return study?null:projectLectureScreen(walking?perspective:camera)},
    flipPage(delta:number){
      if(!sheet)return
      turning=performance.now()
      forward=delta>0
      sheet.visible=true
    },
    lookAtBoard(watching:boolean){
      // Private close-up only. The live roster and attendance remain untouched.
      const {x,z}=chair(3)
      camera.position.set(x+1.45,watching?2.5:2.05,z+(watching?2.1:-2.1))
      camera.lookAt(x,1.04,z-.3)
      camera.zoom=3.5
      camera.updateProjectionMatrix()
      api.draw([{seat:3,mine:true,signal:watching?'':'reading',teacher:false,zoom:false}],0)
    },
    focusReader(){
      const {x,z}=chair(3)
      // Keep the close-up between the board and the front desk.
      const paper=new T.PlaneGeometry(.30,.35).rotateX(-Math.PI/2).translate(.15,0,0)
      sheet=new T.Mesh(paper,new T.MeshStandardMaterial({color:0xfff6d8,side:T.DoubleSide}))
      sheet.position.set(x,.899,z-.62)
      sheet.visible=false
      scene.add(sheet)
      api.lookAtBoard(false)
    },
    walk(value:boolean){
      walking=value;direction='';if(!walking)locate?.()
      if(walker)walker.body.visible=value
      api.draw(latest,page)
    },
    move(value:string){direction=value},
    highlight(seat:number){setHighlight(seat)},
    draw(people:Person[],offset:number){
      latest=people;page=offset;visible.clear();seen.clear()
      targets.clear();bodies.clear();cubes.count=rounds.count=0
      shape(cubes,0,-.1,0,13,.2,10,'#c6a780')
      shape(cubes,0,2,-4.6,13,4,.2,'#183c55')
      shape(cubes,0,2.3,-4.4,6.2,2.8,.12,'#bd9752')
      shape(cubes,0,2.3,-4.3,6,2.6,.12,'#10423e')
      if(!study)shape(cubes,0,.43,-2.65,3.4,.86,.7,'#754733')
      else {
        label({seat:0,caption:'قاعة المذاكرة',mine:false,teacher:false,signal:'',zoom:false},0,2.52,-3.89)
        for(const side of [-1,1]){
          const x=side*4.64
          shape(cubes,x,1.6,-4.25,2.67,3.2,.4,'#533224')
          for(let i=0;i<5;i++){
            shape(cubes,x,.33+i*.54,-3.97,2.6,.06,.32,'#b38754')
            for(let j=0;j<13;j++)shape(cubes,x-1.14+j*.19,.56+i*.54,-3.98,.16,.38+.035*(j%3),.26,['#334d62','#b58943','#805341','#176662'][(i+j)%4])
          }
          shape(cubes,side*1.04,.014,1,.04,.02,7,'#efc479')
        }
      }
      const host=people.find(p=>p.teacher&&!p.seat)
      if(host)avatar(0,-3.35,host,true)
      for(let n=0;n<24&&(study||offset+n<250);n++){
        const seat=offset+n+1
        const person=people.find(p=>p.seat===seat)
        const {x,z}=chair(seat)
        const before=cubes.count
        shape(cubes,x,.26,z,.64,.5,.53,'#674733')
        shape(cubes,x,.52,z,.78,.1,.68,highlighted===seat?'#ffd166':person?.mine?'#ffb830':'#275875')
        shape(cubes,x,.81,z+.32,.8,.58,.09,highlighted===seat?'#ffd166':person?.mine?'#ffb830':'#275875')
        shape(cubes,x,.8,z-.64,1.42,.08,.46,'#906440')
        for(const side of [-1,1])shape(cubes,x+.6*side,.4,z-.64,.07,.8,.07,'#654539')
        if(person){
          if(person.mine||!person.peer?.position)avatar(x,z,person)
          if(study){
            bodies.set(seat,new T.Box3(new T.Vector3(x-.39,.56,z-.33),new T.Vector3(x+.39,2.02,z+.33)))
            shape(cubes,x,.86,z-.62,.62,.024,.36,'#fcf5dd')
            shape(cubes,x,.884,z-.62,.016,.012,.36,'#aa8255')
            for(let i=0;i<3;i++)shape(cubes,x,.889,z-.53-i*.08,.48,.01,.012,'#968c83')
          }
        }
        if(!study||person)for(let k=before;k<cubes.count;k++)targets.set(k,{seat,state:person?.mine?'mine':person?'occupied':'free'})
      }
      for(const p of people){
        const pos=p.peer?.position
        if(!p.mine&&pos&&pos.page===offset/24)avatar(pos.x,pos.z,p,true)
      }
      labels.forEach((sprite,key)=>{if(!seen.has(key)){removeLabel(sprite);labels.delete(key)}})
      for(const mesh of [cubes,rounds]){
        mesh.instanceMatrix.needsUpdate=true
        if(mesh.instanceColor)mesh.instanceColor.needsUpdate=true
        mesh.computeBoundingSphere()
      }
      actors.forEach((a,key)=>{if(!visible.has(key)){a.remove();actors.delete(key)}})
      renderer.render(scene,walking?perspective:camera)
    },
    dispose(){
      closed=true;labels.forEach(removeLabel);cancelAnimationFrame(frame);actors.forEach(a=>a.remove());walker?.remove();cast?.dispose()
      canvas.removeEventListener('webglcontextlost',onLost)
      canvas.removeEventListener('click',tap);canvas.removeEventListener('pointermove',hover);canvas.removeEventListener('pointerdown',press);canvas.removeEventListener('pointerleave',leave);canvas.style.cursor=''
      for(const mesh of [cubes,rounds]){mesh.geometry.dispose();mesh.dispose()}
      sheet?.geometry.dispose();sheet?.material.dispose()
      material.dispose();renderer.dispose()
    }
  }
  return api
}
