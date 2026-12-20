import {expect,test} from "bun:test";
import * as T from "three";
import {createDirectorOfficeScene,directorCameraPath,DIRECTOR_OFFICE_VIEWS,DIRECTOR_ROOM,DIRECTOR_SEAT} from "../../src/components/campus/director-office-scene";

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
