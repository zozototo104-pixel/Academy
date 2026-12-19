import * as T from 'three'
import {loadCast,release} from './campus-cast'

export async function counterScene(canvas:HTMLCanvasElement) {
  const renderer=new T.WebGLRenderer({canvas,antialias:true})
  renderer.setSize(840,360,false)
  const cast=await loadCast().catch(e=>{renderer.dispose();throw e})
  const scene=new T.Scene()
  scene.background=new T.Color('#14334a')
  const camera=new T.PerspectiveCamera(33,840/360,.05,24)
  camera.position.set(1.55,1.72,2.62)
  camera.lookAt(0,1.19,0)
  scene.add(new T.HemisphereLight(0xfff7eb,0xafa9b4,2))
  const light=new T.DirectionalLight(0xffe8cc,2.3)
  light.position.set(-2,4,3)
  scene.add(light)
  const box=(x:number,y:number,z:number,w:number,h:number,d:number,color:string)=>{
    const mesh=new T.Mesh(new T.BoxGeometry(w,h,d),new T.MeshStandardMaterial({color}))
    mesh.position.set(x,y,z)
    scene.add(mesh)
    return mesh
  }
  box(0,.5,0,3.5,1,.58,'#563624')
  box(0,1,0,3.65,.09,.8,'#925933')
  box(0,.95,.3,3.5,.025,.025,'#e9bb6a')
  for(const side of [-1,1]) {
    box(side*1.85,1,-1.9,.08,3,.05,'#b39558')
    const lamp=new T.Mesh(new T.SphereGeometry(.11,24,16),new T.MeshStandardMaterial({color:0xffdf95,emissive:0xffbc62,emissiveIntensity:1.3}))
    lamp.position.set(side*1.34,1.18,0)
    scene.add(lamp)
  }
  const paper=box(0,1.055,0,.32,.012,.42,'#fff8dc')
  const employee=cast.actor(1,'',true), visitor=cast.actor(0,'',true)
  employee.body.position.set(.28,0,-.63)
  employee.body.rotation.y=-.36
  visitor.body.position.set(-.42,0,.72)
  visitor.body.rotation.y=Math.PI-.42
  scene.add(employee.body,visitor.body)
  let frame=0,last=0
  const began=performance.now()
  function render(now:number){
    frame=requestAnimationFrame(render)
    if(now-last<65||document.hidden)return
    const dt=Math.min(.1,(now-last)/1000)
    last=now
    employee.update(dt,now/1000)
    visitor.update(dt,now/1000)
    paper.position.z=.12-.29*Math.exp(-(now-began)/350)
    renderer.render(scene,camera)
  }
  frame=requestAnimationFrame(render)
  return ()=>{
    cancelAnimationFrame(frame)
    employee.remove();visitor.remove();cast.dispose()
    release(scene);renderer.dispose()
  }
}
