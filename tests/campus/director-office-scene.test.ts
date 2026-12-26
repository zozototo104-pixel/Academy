import {expect,test} from "bun:test";
import {readFileSync} from "node:fs";
import * as T from "three";
import {DIRECTOR_FALLBACK} from "../../src/components/campus/director-office-fallback";
import {createDirectorOfficeScene,directorCameraPath,DIRECTOR_FIGURE_POSITION,DIRECTOR_OFFICE_VIEWS,DIRECTOR_PLAQUES,DIRECTOR_ROOM,DIRECTOR_SEAT} from "../../src/components/campus/director-office-scene";

test("director room batches furniture without inserting someone else's avatar",()=>{
  const room=createDirectorOfficeScene();
  try{
    const meshes=room.scene.children.filter((entry):entry is T.InstancedMesh=>entry instanceof T.InstancedMesh);
    expect(meshes.length).toBe(room.batches);
    expect(room.batches).toBeLessThanOrEqual(24);
    expect(meshes.reduce((sum,mesh)=>sum+mesh.count,0)).toBe(room.parts);
    expect(room.parts).toBeGreaterThan(100);
    expect(room.directorSeat.position.toArray()).toEqual([...DIRECTOR_SEAT]);
    expect(room.directorSeat.children).toHaveLength(0);
    expect(meshes.every(mesh=>mesh.boundingSphere && Number.isFinite(mesh.boundingSphere.radius))).toBe(true);
  }finally{room.dispose()}
});

test("each office waypoint has a distinct lightweight same-origin image when WebGL is unavailable",()=>{
  expect(Object.keys(DIRECTOR_FALLBACK)).toEqual(Object.keys(DIRECTOR_OFFICE_VIEWS));
  const files=new Set<string>();
  let bytes=0;
  for(const {src,alt} of Object.values(DIRECTOR_FALLBACK)){
    expect(src).toMatch(/^\/campus\/director\/(entrance|approach|seat)\.webp$/);
    expect(alt).toContain("الدكتور محمد");
    const image=readFileSync(new URL("../../public"+src,import.meta.url));
    expect(image.toString("ascii",8,12)).toBe("WEBP");
    files.add(image.toString("base64"));
    bytes+=image.length;
  }
  expect(files.size).toBe(3);
  expect(bytes).toBeLessThan(180*1024);
});

test("the camera starts outside an unobstructed doorway and the seated view frames the director on mobile",()=>{
  expect(DIRECTOR_OFFICE_VIEWS.entrance.eye[2]).toBeGreaterThan(DIRECTOR_ROOM.depth/2);
  const room=createDirectorOfficeScene();
  try{
    const door=new T.Raycaster(new T.Vector3(...DIRECTOR_OFFICE_VIEWS.entrance.eye),new T.Vector3(0,0,-1),0,2);
    room.scene.updateMatrixWorld(true);
    expect(door.intersectObjects(room.scene.children,false)).toHaveLength(0);
    const aspect=4/3;
    const camera=new T.PerspectiveCamera(57,aspect,.065,25);
    camera.position.set(...DIRECTOR_OFFICE_VIEWS.seat.eye);
    camera.lookAt(...DIRECTOR_OFFICE_VIEWS.seat.target);
    camera.updateMatrixWorld(true);
    for(const [x,y] of [[0,1.5],[-.62,1.15],[.62,1.15]]){
      const point=new T.Vector3(x,y,DIRECTOR_SEAT[2]).project(camera);
      expect(Math.abs(point.x)).toBeLessThan(.85);
      expect(Math.abs(point.y)).toBeLessThan(.85);
      expect(point.z).toBeLessThan(1);
    }
  }finally{room.dispose()}
});

test("closing the preview releases owned mesh, geometry, and material resources once",()=>{
  const room=createDirectorOfficeScene();
  const geometries=new Set<T.BufferGeometry>(), materials=new Set<T.Material>();
  let meshes=0,disposed=0;
  const count=()=>{disposed++};
  room.scene.traverse(entry=>{
    if(!(entry instanceof T.InstancedMesh))return;
    meshes++;
    geometries.add(entry.geometry);
    if(!Array.isArray(entry.material))materials.add(entry.material);
    entry.addEventListener("dispose",count);
  });
  for(const geometry of geometries)geometry.addEventListener("dispose",count);
  for(const material of materials)material.addEventListener("dispose",count);
  room.dispose();
  room.dispose();
  expect(room.scene.children).toHaveLength(0);
  expect(disposed).toBe(meshes+geometries.size+materials.size);
});


test("every moving entry segment clears the actual doorway, even if redirected mid-entry",()=>{
  const room=createDirectorOfficeScene();
  try{
    room.scene.updateMatrixWorld(true);
    const entry=DIRECTOR_OFFICE_VIEWS.entrance.eye;
    const approach=DIRECTOR_OFFICE_VIEWS.approach.eye;
    const seat=DIRECTOR_OFFICE_VIEWS.seat.eye;
    const entrance=directorCameraPath(entry,approach);
    for(const [start,end] of [[entry,approach],[entry,seat],[entrance.at(.2),seat],[approach,seat]] as const){
      const path=directorCameraPath(start,end);
      expect(path.at(0)).toEqual(start);
      path.at(1).forEach((value,axis)=>expect(value).toBeCloseTo(end[axis],8));
      const wall=room.scene.children.filter(mesh=>mesh.name==='box:limestone'||mesh.name==='box:walnutEdge');
      for(let step=1;step<=160;step++){
        const a=new T.Vector3(...path.at((step-1)/160));
        const b=new T.Vector3(...path.at(step/160));
        const delta=b.sub(a), length=delta.length();
        if(length===0)continue;
        expect(new T.Raycaster(a,delta.normalize(),0,length).intersectObjects(wall,false)).toHaveLength(0);
      }
    }
  }finally{room.dispose()}
});

test("Arabic nameplates and representative figure fit the mobile camera, and the plates release their textures",()=>{
  const labels:string[]=[];
  let released=0;
  const room=createDirectorOfficeScene(label=>{
    labels.push(label);
    const texture=new T.Texture();
    texture.addEventListener("dispose",()=>released++);
    return texture;
  });
  try{
    expect(labels).toEqual(["مكتب الدكتور محمد","الدكتور محمد"]);
    const camera=new T.PerspectiveCamera(57,4/3,.065,25);
    for(const [i,view] of (["entrance","seat"] as const).entries()){
      camera.position.set(...DIRECTOR_OFFICE_VIEWS[view].eye);
      camera.lookAt(...DIRECTOR_OFFICE_VIEWS[view].target);
      camera.updateMatrixWorld(true);
      const plaque=DIRECTOR_PLAQUES[i]!;
      const mesh=room.scene.getObjectByName("director-plaque-"+plaque.id);
      expect(mesh?.position.toArray()).toEqual([...plaque.position]);
      for(const dx of [-1,1])for(const dy of [-1,1]){
        const corner=new T.Vector3(plaque.position[0]+dx*plaque.width/2,plaque.position[1]+dy*plaque.height/2,plaque.position[2]).project(camera);
        expect(Math.abs(corner.x)).toBeLessThan(1);
        expect(Math.abs(corner.y)).toBeLessThan(1);
      }
    }
    const face=new T.Vector3(DIRECTOR_FIGURE_POSITION[0],1.6,DIRECTOR_FIGURE_POSITION[2]).project(camera);
    expect(Math.abs(face.x)).toBeLessThan(1);
    expect(Math.abs(face.y)).toBeLessThan(1);
  }finally{room.dispose();room.dispose()}
  expect(released).toBe(2);
});
