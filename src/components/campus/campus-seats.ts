import * as T from 'three'
export type Person={seat:number|null;mine:boolean;teacher:boolean;signal:string;zoom:boolean}

// A small instanced classroom, rendered only when a seat or gesture changes.
export function seating(canvas:HTMLCanvasElement,select:(n:number)=>void){
  const renderer=new T.WebGLRenderer({canvas,antialias:true,alpha:false})
  renderer.setSize(880,480,false)
  const camera=new T.OrthographicCamera(-7.1,7.1,3.87,-3.87,.1,80)
  camera.position.set(2,10.8,15)
  camera.lookAt(0,1,0)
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
  const targets=new Map<number,number>()
  const shape=(mesh:T.InstancedMesh,x:number,y:number,z:number,w:number,h:number,d:number,color:string,rx=0,rz=0)=>{
    dummy.position.set(x,y,z);dummy.scale.set(w,h,d);dummy.rotation.set(rx,0,rz);dummy.updateMatrix()
    const i=mesh.count++
    mesh.setMatrixAt(i,dummy.matrix);mesh.setColorAt(i,new T.Color(color))
    return i
  }
  function avatar(x:number,z:number,p:Person,standing=false){
    const tone=['#c58962','#e9b789','#a76c4b'][(p.seat||0)%3]
    const jacket=p.mine?'#ffbb48':p.teacher?'#515898':'#007d79'
    const height=standing?1.25:.93
    const face=standing?1:-1
    shape(cubes,x,height,z,.56,.7,.34,jacket)
    shape(rounds,x,height+.58,z,.43,.51,.43,tone)
    shape(rounds,x,height+.72,z-.04*face,.45,.31,.44,'#32222a')
    for(const side of [-1,1]){
      const raised=side===1&&['hand','wave','help','applause'].includes(p.signal)
      const armX=x+side*.37
      shape(cubes,armX,height+(raised?.54:0),z,.15,.68,.18,jacket,0,raised?-.18:0)
      shape(rounds,armX+(raised?.06:0),height+(raised?.92:-.36),z,.18,.22,.2,tone)
      const legX=x+side*.15
      if(!standing)shape(cubes,legX,.59,z-.21,.22,.2,.57,'#23324a')
      shape(cubes,legX,standing?.5:.31,z+(standing?0:-.44),.2,standing?.95:.54,.21,'#23324a')
      shape(cubes,legX,.1,z+(standing?.07:-.53),.22,.16,.35,'#171c29')
    }
    if(p.signal)shape(rounds,x+.53,height+1.25,z,.27,.27,.27,'#ffc35c')
    if(p.zoom)shape(rounds,x,height+1.04,z,.18,.18,.18,'#60caff')
  }
  const ray=new T.Raycaster()
  const tap=(event:MouseEvent)=>{
    const rect=canvas.getBoundingClientRect()
    ray.setFromCamera(new T.Vector2(2*(event.clientX-rect.left)/rect.width-1,1-2*(event.clientY-rect.top)/rect.height),camera)
    const hit=ray.intersectObject(cubes)[0]
    const seat=targets.get(hit?.instanceId??-1)
    if(seat)select(seat)
  }
  canvas.addEventListener('click',tap)
  return {
    draw(people:Person[],offset:number){
      targets.clear();cubes.count=rounds.count=0
      shape(cubes,0,-.1,0,13,.2,10,'#c6a780')
      shape(cubes,0,2,-4.6,13,4,.2,'#183c55')
      shape(cubes,0,2.3,-4.4,6.2,2.8,.12,'#bd9752')
      shape(cubes,0,2.3,-4.3,6,2.6,.12,'#10423e')
      shape(cubes,0,.43,-2.65,3.4,.86,.7,'#754733')
      const host=people.find(p=>p.teacher&&!p.seat)
      if(host)avatar(0,-3.35,host,true)
      for(let n=0;n<24&&offset+n<250;n++){
        const seat=offset+n+1
        const person=people.find(p=>p.seat===seat)
        const x=(n%6-2.5)*1.65+(n%6<3?-.48:.48), z=Math.floor(n/6)*1.65-.95
        const before=cubes.count
        shape(cubes,x,.26,z,.64,.5,.53,'#674733')
        shape(cubes,x,.52,z,.78,.1,.68,'#275875')
        shape(cubes,x,.81,z+.32,.8,.58,.09,'#275875')
        shape(cubes,x,.8,z-.64,1.42,.08,.46,'#906440')
        for(const side of [-1,1])shape(cubes,x+.6*side,.4,z-.64,.07,.8,.07,'#654539')
        if(person)avatar(x,z,person)
        else for(let k=before;k<cubes.count;k++)targets.set(k,seat)
      }
      for(const mesh of [cubes,rounds]){
        mesh.instanceMatrix.needsUpdate=true
        if(mesh.instanceColor)mesh.instanceColor.needsUpdate=true
        mesh.computeBoundingSphere()
      }
      renderer.render(scene,camera)
    },
    dispose(){
      canvas.removeEventListener('click',tap)
      for(const mesh of [cubes,rounds]){mesh.geometry.dispose();mesh.dispose()}
      material.dispose();renderer.dispose()
    }
  }
}
