import * as T from 'three'
import { GLTFLoader, type GLTF } from 'three/addons/loaders/GLTFLoader.js'
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js'
import { clone } from 'three/addons/utils/SkeletonUtils.js'

export function release(root:T.Object3D){
  const resources=new Set<{dispose():void}>()
  root.traverse(node=>{
    if(!(node instanceof T.Mesh))return
    if(node instanceof T.SkinnedMesh)resources.add(node.skeleton)
    resources.add(node.geometry)
    for(const m of [node.material].flat()){
      resources.add(m)
      for(const item of Object.values(m))if(item instanceof T.Texture)resources.add(item)
    }
  })
  resources.forEach(item=>item.dispose())
}

export async function loadCast(){
  const loader=new GLTFLoader().setMeshoptDecoder(MeshoptDecoder)
  const files=await Promise.all(['man-suit','woman-suit','man-elder'].map(name=>
    loader.loadAsync('/campus/models/'+name+'.glb').catch(()=>null)))
  const cast=files.filter((v):v is GLTF=>!!v)
  if(!cast.length)throw Error('No campus character available')
  return {
    dispose(){cast.forEach(asset=>release(asset.scene))},
    actor(index:number,signal='',standing=false){
      const model=cast[index%cast.length]
      const body=clone(model.scene)
      const mixer=new T.AnimationMixer(body)
      const action=(n:number)=>mixer.clipAction(model.animations[n])
      const idle=action(0).play()
      mixer.update(.23+index*.013)
      const bone=(name:string)=>body.getObjectByName(name)!
      const at=(name:string)=>bone(name).getWorldPosition(new T.Vector3())
      const aim=(from:string,to:string,x:number,y:number,z:number)=>{
        const start=bone(from)
        const delta=new T.Quaternion().setFromUnitVectors(at(to).sub(at(from)).normalize(),new T.Vector3(x,y,z).normalize())
        start.quaternion.copy(start.parent!.getWorldQuaternion(new T.Quaternion()).invert()
          .multiply(delta).multiply(start.getWorldQuaternion(new T.Quaternion())))
      }
      const clap=signal==='applause'
      if(!standing||clap||signal==='diploma'){
        for(const side of ['Left','Right']){
          const right=side==='Right', s=right?-1:1
          if(!standing){
            aim(side+'UpLeg',side+'Leg',.09*s,-.15,1)
            aim(side+'Leg',side+'Foot',0,-1,.06)
            aim(side+'Foot',side+'ToeBase',0,-.36,1)
          }
          const raised=right&&['hand','help','wave'].includes(signal)
          aim(side+'Arm',side+'ForeArm',s*.25,raised?.65:-1,raised?.35:.27)
          aim(side+'ForeArm',side+'Hand',raised?0:clap?-s*.81:signal==='diploma'?-s*.18:-s*.26,raised?1:clap?.95:signal==='diploma'?.42:-.2,raised?.12:1)
        }
        if(!standing)body.position.y+=.64-at('Hips').y
      }
      const hands=['LeftForeArm','RightForeArm'].map(name=>{
        const arm=bone(name)
        return {arm,rest:arm.quaternion.clone(),axis:new T.Vector3(0,1,0).applyQuaternion(arm.parent!.getWorldQuaternion(new T.Quaternion()).invert())}
      })
      const head=bone('Head'),rest=head.quaternion.clone()
      const walk=action(1)
      let walking=false
      return {body,at,update(dt:number,t:number,move=false){
        if(standing&&!clap&&signal!=='diploma'){
          if(move!==walking){walking=move;(move?idle:walk).stop();(move?walk:idle).reset().play()}
          mixer.update(dt)
        }else{
          head.quaternion.copy(rest)
          head.rotateX(signal==='reading'?.32+.024*Math.sin(t+index):signal==='writing'?.28:.035*Math.sin(t*2+index))
          if(clap||signal==='writing'||signal==='wave')hands.forEach(({arm,axis,rest},i)=>{
            const angle=clap?(i?-1:1)*(.21+.27*Math.sin(t*15)):i?.23*Math.sin(t*9):0
            arm.quaternion.copy(rest).premultiply(new T.Quaternion().setFromAxisAngle(axis,angle))
          })
        }
      },remove(){
        body.removeFromParent()
        body.traverse(node=>{if(node instanceof T.SkinnedMesh)node.skeleton.dispose()})
        mixer.stopAllAction()
        mixer.uncacheRoot(body)
      }}
    },
  }
}
export type Cast=Awaited<ReturnType<typeof loadCast>>
export type Actor=ReturnType<Cast['actor']>
