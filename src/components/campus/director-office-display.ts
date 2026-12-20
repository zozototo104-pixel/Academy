import * as T from "three";
import {GLTFLoader, type GLTF} from "three/addons/loaders/GLTFLoader.js";
import {MeshoptDecoder} from "three/addons/libs/meshopt_decoder.module.js";
import {loadCampusCharacterAsset} from "./campus-visitor-asset";
import {DIRECTOR_FIGURE_POSITION} from "./director-office-scene";

// Existing licensed campus model. This is not a reproduction of anyone's face.
export const DIRECTOR_FIGURE_ASSET = "man-elder";

export function drawDirectorPlaque(label:string) {
  const canvas=document.createElement("canvas");
  canvas.width=768;
  canvas.height=240;
  const ctx=canvas.getContext("2d");
  if(!ctx)return null;
  ctx.fillStyle="#182f2a";
  ctx.fillRect(0,0,768,240);
  ctx.strokeStyle="#c8a96c";
  ctx.lineWidth=8;
  ctx.strokeRect(14,14,740,212);
  ctx.font="bold 108px Arial, sans-serif";
  ctx.direction="rtl";
  ctx.textAlign="center";
  ctx.textBaseline="middle";
  ctx.fillStyle="#fff3d2";
  ctx.fillText(label,384,125,665);
  const texture=new T.CanvasTexture(canvas);
  texture.colorSpace=T.SRGBColorSpace;
  return texture;
}

function release(asset:GLTF) {
  const geometries=new Set<T.BufferGeometry>(), materials=new Set<T.Material>(), textures=new Set<T.Texture>();
  const skeletons=new Set<T.Skeleton>();
  for(const frame of new Set([asset.scene,...asset.scenes]))frame.traverse(part=>{
    if(!(part instanceof T.Mesh))return;
    geometries.add(part.geometry);
    if(part instanceof T.SkinnedMesh)skeletons.add(part.skeleton);
    for(const material of Array.isArray(part.material)?part.material:[part.material]){
      materials.add(material);
      for(const value of Object.values(material))if(value instanceof T.Texture)textures.add(value);
    }
  });
  for(const geometry of geometries)geometry.dispose();
  for(const material of materials)material.dispose();
  for(const skeleton of skeletons)skeleton.dispose();
  const images=new Set<ImageBitmap>();
  for(const texture of textures){
    if(typeof ImageBitmap!=="undefined"&&texture.image instanceof ImageBitmap)images.add(texture.image);
    texture.dispose();
  }
  for(const img of images)img.close();
}

export async function loadDirectorFigure(signal:AbortSignal) {
  const loader=new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
  const asset=await loadCampusCharacterAsset("/campus",DIRECTOR_FIGURE_ASSET,0,
    (data,folder)=>loader.parseAsync(data,folder), release,{signal});
  const root=asset.scene;
  const dispose=()=>{root.removeFromParent();release(asset)};
  try{
    if(signal.aborted)throw new DOMException("Director model released","AbortError");
    const mixer=new T.AnimationMixer(root);
    const idle=T.AnimationClip.findByName(asset.animations,"Idle");
    if(idle){
      mixer.clipAction(idle).play();
      mixer.setTime(.25);
    }
    root.updateMatrixWorld(true);
    const bounds=new T.Box3().setFromObject(root,true);
    const height=bounds.max.y-bounds.min.y;
    if(!Number.isFinite(height)||height<=0)throw Error("Invalid director asset bounds");
    const scale=1.71/height;
    root.scale.multiplyScalar(scale);
    root.position.set(DIRECTOR_FIGURE_POSITION[0],-.002-bounds.min.y*scale,DIRECTOR_FIGURE_POSITION[2]);
    root.rotateY(.24);
    root.name="director-representative-male-figure";
    return {root,dispose};
  }catch(error){
    dispose();
    throw error;
  }
}
