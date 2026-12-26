import * as T from "three";

type Point = readonly [number, number, number];
type Stop = "entrance" | "approach" | "seat";

export const DIRECTOR_ROOM = {width: 5.8, depth: 4.6, height: 3.2, doorWidth: 1.28} as const;
export const DIRECTOR_PLAQUES = [
  {id:"entry", label:"مكتب الدكتور محمد", position:[0,2.25,2.385], width:1.04, height:.19},
  {id:"desk", label:"الدكتور محمد", position:[.06,.921,-.295], width:.53, height:.18},
] as const;
export const DIRECTOR_FIGURE_POSITION: Point = [-1.08,0,-1.45];

// Local measurements; the Campus floor shell and elevators do not depend on them.
// The anchor is the centre of the director's seat, not a stock avatar.
export const DIRECTOR_SEAT: Point = [0, .51, -1.53];
export const DIRECTOR_OFFICE_VIEWS: Record<Stop, {eye:Point; target:Point}> = {
  entrance: {eye:[0,1.62,3.92], target:[0,1.62,-1.22]},
  approach: {eye:[-1.2,1.56,1.62], target:[.08,1.17,-1.15]},
  seat: {eye:[.48,1.28,.8], target:[0,1.18,-1.53]},
};

// The doorway slab is 14 cm deep. Turn toward the visitor seat only
// after crossing it along the centre of the opening.
const DOORWAY_INSIDE_Z = DIRECTOR_ROOM.depth / 2 - .07;
const ENTRY_WAYPOINT: Point = [0, 1.6, DIRECTOR_ROOM.depth / 2 - .25];
const ENTRY_SPLIT = .55;

export function directorCameraPath(from: Point, to: Point) {
  const throughDoor = from[2] >= DOORWAY_INSIDE_Z && to[2] < DOORWAY_INSIDE_Z;
  const lerp = (a: Point, b: Point, t: number): Point => {
    const eased = t * t * (3 - 2 * t);
    return [
      a[0] + (b[0] - a[0]) * eased,
      a[1] + (b[1] - a[1]) * eased,
      a[2] + (b[2] - a[2]) * eased,
    ];
  };
  return {
    duration: throughDoor ? 950 : 650,
    at(progress: number): Point {
      const t = Math.min(1, Math.max(0, progress));
      if (!throughDoor) return lerp(from, to, t);
      return t <= ENTRY_SPLIT
        ? lerp(from, ENTRY_WAYPOINT, t / ENTRY_SPLIT)
        : lerp(ENTRY_WAYPOINT, to, (t - ENTRY_SPLIT) / (1 - ENTRY_SPLIT));
    },
  };
}

const surfaces = {
  limestone: [0xe6d4ba, .9, 0],
  quarryJoint: [0xd4c0a3, .95, 0],
  limestoneLight: [0xf1e4d0,.8,0],
  sandFloor: [0xceb897,.94,0],
  walnut: [0x65402b,.74,0],
  walnutEdge: [0x875d40,.64,0],
  shelfBack: [0x51372a,.8,0],
  brass: [0xbd9252,.45,.37],
  ink: [0x1e2f46,.88,0],
  rug: [0x314760,.99,0],
  leather: [0x253345,.72,0],
  paper: [0xeae1d3,.85,0],
  glass: [0xa6bdc5,.35,.03],
  sky: [0xc4dce4,.99,0],
  foliage: [0x657755,.88,0],
  clay: [0xb99a75,.86,0],
} as const;
type Surface = keyof typeof surfaces;
type Shape = "box" | "round" | "leaf";
type Part = {name:string; shape:Shape; material:Surface; centre:Point; size:Point; rotation:Point};

function plan() {
  const parts:Part[] = [];
  const object=(name:string, material:Surface, centre:Point, size:Point, shape:Shape="box", rotation:Point=[0,0,0])=>
    parts.push({name,shape,material,centre,size,rotation});
  const {width,depth,height,doorWidth}=DIRECTOR_ROOM;
  const x=width/2, z=depth/2, opening=(width-doorWidth)/2;
  object("limestone floor","sandFloor",[0,-.09,0],[width,.18,depth]);
  object("warm ceiling","limestoneLight",[0,height+.06,0],[width,.12,depth]);
  object("rear masonry","limestone",[0,height/2,-z],[width,height,.14]);
  object("right masonry","limestone",[x,height/2,0],[.14,height,depth]);
  for(const side of [-1,1]){
    object("entry masonry","limestone",[side*(doorWidth/2+opening/2),height/2,z],[opening,height,.14]);
    object("door jamb","walnutEdge",[side*doorWidth/2,1.05,z-.045],[.045,2.12,.16]);
  }
  object("entry lintel","limestone",[0,2.66,z],[doorWidth,1.08,.14]);
  object("door lintel","walnutEdge",[0,2.12,z-.045],[doorWidth,.045,.16]);
  object("entry plaque mount","walnut",[0,2.25,2.375],[1.08,.22,.016]);

  // Window sits in a real opening along the left wall, not on top of a solid wall.
  const front=.66, back=-1.54, sill=.88, head=2.74, span=front-back, mid=(front+back)/2;
  object("window masonry rear","limestone",[-x,height/2,(-z+back)/2],[.14,height,back+z]);
  object("window masonry front","limestone",[-x,height/2,(front+z)/2],[.14,height,z-front]);
  object("window sill wall","limestone",[-x,sill/2,mid],[.14,sill,span]);
  object("window header","limestone",[-x,(head+height)/2,mid],[.14,height-head,span]);
  object("window sill","limestoneLight",[-x+.095,sill,mid],[.32,.055,span+.08]);
  object("daylight backdrop","sky",[-x-.13,(head+sill)/2,mid],[.025,head-sill,span]);
  for(const p of [back,mid,front]) object("window mullion","shelfBack",[-x+.06,(head+sill)/2,p],[.06,head-sill,.042]);
  for(const y of [sill,1.82,head]) object("window transom","shelfBack",[-x+.06,y,mid],[.06,.042,span]);

  for(let row=1;row<=6;row++){
    const y=row*.48;
    object("rear stone course","quarryJoint",[0,y,-z+.071],[width,.009,.004]);
    object("right stone course","quarryJoint",[x-.071,y,0],[.004,.009,depth]);
    for(let joint=-2; joint<=2; joint++){
      const offset=joint*1.12+(row%2?.3:-.22);
      object("rear stone joint","quarryJoint",[offset,y-.24,-z+.073],[.008,.47,.005]);
    }
  }
  for(let i=1;i<=7;i++){
    const gx=-x+i*width/8;
    object("floor joint","quarryJoint",[gx,.001,0],[.009,.003,depth-.14]);
  }
  for(let i=1;i<=5;i++){
    const gz=-z+i*depth/6;
    object("floor joint","quarryJoint",[0,.001,gz],[width-.14,.003,.009]);
  }

  object("navy rug","rug",[0,.011,.29],[3.31,.02,2.66]);
  object("rug border left","brass",[-1.54,.023,.29],[.015,.003,2.38]);
  object("rug border right","brass",[1.54,.023,.29],[.015,.003,2.38]);
  for(const side of [-1,1]) object("rug border end","brass",[0,.023,.29+side*1.19],[3.09,.003,.015]);
  // This paired mark is weave, not a crest or a generated Academy logo.
  for(const gx of [-1.36,-1.25,1.25,1.36])
    for(const gz of [-.72,-.63,1.21,1.3]) object("rug weave","limestoneLight",[gx,.023,gz],[.035,.003,.035]);

  const deskZ=-.64;
  object("walnut desktop","walnutEdge",[0,.78,deskZ],[1.85,.071,.8]);
  object("desktop shadowline","walnut",[0,.726,deskZ],[1.77,.03,.73]);
  object("desk front","walnut",[0,.41,deskZ+.33],[1.71,.6,.075]);
  for(const side of [-1,1]){
    object("desk pedestal","walnut",[side*.74,.39,deskZ],[.27,.72,.65]);
    object("front panel trim","brass",[side*.79,.41,deskZ+.37],[.012,.53,.013]);
  }
  for(const y of [.145,.675])object("front panel trim","brass",[0,y,deskZ+.37],[1.59,.012,.013]);
  object("desk writing mat","ink",[.13,.821,deskZ+.015],[.83,.011,.4]);
  object("desk plaque mount","walnut",[.06,.915,-.311],[.56,.201,.027]);
  object("closed folio","walnutEdge",[.51,.851,deskZ-.18],[.24,.04,.15]);
  object("folio paper","paper",[.51,.845,deskZ-.18],[.229,.021,.145]);
  object("reading lamp base","brass",[-.65,.825,deskZ-.22],[.19,.027,.19],"round");
  object("reading lamp stem","brass",[-.65,.967,deskZ-.22],[.026,.274,.026],"round");
  object("reading lamp shade","brass",[-.65,1.106,deskZ-.22],[.232,.086,.235],"round");
  object("reading lamp shade insert","paper",[-.65,1.059,deskZ-.22],[.18,.011,.18],"round");

  function armchair(name:string, cx:number, cz:number, facesFront:boolean){
    const sign=facesFront?-1:1;
    object(name+" plinth","shelfBack",[cx,.095,cz],[.64,.15,.64]);
    object(name+" frame","walnutEdge",[cx,.215,cz],[.74,.15,.72]);
    object(name+" cushion","leather",[cx,.427,cz],[.635,.155,.575]);
    object(name+" back","leather",[cx,.778,cz+sign*.255],[.73,.688,.15],"box",[sign*.104,0,0]);
    object(name+" headrest","leather",[cx,1.122,cz+sign*.285],[.623,.114,.157]);
    for(const side of [-1,1]){
      object(name+" arm","walnutEdge",[cx+side*.316,.55,cz],[.093,.158,.61]);
      object(name+" arm pad","leather",[cx+side*.316,.636,cz],[.095,.044,.57]);
      object(name+" brass detail","brass",[cx+side*.357,.25,cz+sign*.2],[.012,.028,.12]);
    }
  }
  armchair("empty director chair",DIRECTOR_SEAT[0],DIRECTOR_SEAT[2],true);
  // The entry-to-desk view corridor along x=-1.2 never crosses either chair.
  armchair("visitor chair",.48,.81,false);

  for(const side of [-1,1]){
    const cx=side*2.07;
    object("bookcase back","shelfBack",[cx,1.42,-2.204],[1.24,2.72,.048]);
    for(const edge of [-1,1])object("bookcase upright","walnutEdge",[cx+edge*.62,1.42,-2.01],[.05,2.72,.39]);
    for(const y of [.24,.85,1.46,2.07,2.78]){
      object("bookcase shelf","walnut",[cx,y,-2.015],[1.23,.056,.42]);
      object("shelf reveal","brass",[cx,y,-1.798],[1.16,.009,.009]);
    }
    for(const [row,y] of [.88,1.49,2.1].entries()) for(let i=0;i<8;i++){
      const h=.22+((i*17+row*13)%5)*.034;
      const color:Surface=(["ink","paper","walnutEdge","foliage"] as const)[(row+i+(side===1?1:0))%4] ?? "ink";
      object("book spine",color,[cx-.42+i*.119,y+h/2,-1.974],[.078,h,.18],"box",[0,0,i===7?side*.07:0]);
      object("book spine mark","brass",[cx-.42+i*.119,y+h*.69,-1.882],[.039,.009,.005]);
    }
    object("base cabinet","walnut",[cx,.415,-1.993],[1.16,.31,.42]);
    object("cabinet pull","brass",[cx,.458,-1.777],[.29,.012,.028]);
  }

  // A shallow faceted arch in limestone; no stock signage/identity.
  for(const side of [-1,1]) object("arch pier","limestoneLight",[side*.72,1.26,-2.184],[.095,1.97,.074]);
  const seg=12;
  for(let n=0;n<seg;n++){
    const a=Math.PI*(n+.5)/seg;
    object("arch moulding","limestoneLight",[.72*Math.cos(a),2.24+.59*Math.sin(a),-2.183],[.19,.092,.075],"box",[0,0,a-Math.PI/2]);
  }
  object("niche back panel","limestoneLight",[0,1.16,-2.226],[1.28,1.76,.022]);
  for(let row=0;row<5;row++) for(let col=0;col<5;col++) {
    const y=1.07+row*.205;
    const gx=-.48+col*.24;
    if((row+col)%2===0){
      object("carved stone diagonal","quarryJoint",[gx,y,-2.204],[.22,.011,.012],"box",[0,0,.74]);
      object("carved stone diagonal","quarryJoint",[gx,y,-2.204],[.22,.011,.012],"box",[0,0,-.74]);
    }
  }

  const plantX=1.99, plantZ=.08;
  object("plant pot","clay",[plantX,.18,plantZ],[.42,.35,.42],"round");
  object("plant soil","shelfBack",[plantX,.351,plantZ],[.33,.025,.33],"round");
  for(let stem=0;stem<5;stem++){
    const offset=(stem-2)*.035;
    object("plant stem","walnutEdge",[plantX+offset,.626,plantZ],[.024,.61,.024],"round",[0,0,offset*3.2]);
  }
  for(let i=0;i<23;i++){
    const a=i*2.39996323, radius=.055+(i%6)*.032;
    object("olive leaf","foliage",[plantX+Math.cos(a)*radius,.69+(i%9)*.049,plantZ+Math.sin(a)*radius],[.033,.152,.059],"leaf",[.9,a,.5]);
  }
  return parts;
}

export interface DirectorOfficeGroupOptions {
  entryLabel?: string;
  deskLabel?: string;
}

/** Reusable batched room geometry (local coords); mounts standalone or inside Campus Floor 1. */
export function createDirectorOfficeGroup(
  nameTexture?: (label: string, id: "entry" | "desk") => T.Texture | null,
  options?: DirectorOfficeGroupOptions,
) {
  const group = new T.Group();
  group.name = "director-office-group";
  const geometry = {
    box: new T.BoxGeometry(1,1,1),
    round: new T.CylinderGeometry(.5,.46,1,20),
    leaf: new T.OctahedronGeometry(.5,0),
  };
  const materials=new Map<Surface,T.Material>();
  const byMaterial=new Map<string,Part[]>();
  for(const part of plan()){
    const key=part.shape+":"+part.material;
    const batch=byMaterial.get(key);
    if(batch)batch.push(part); else byMaterial.set(key,[part]);
  }
  const batchesList: T.InstancedMesh[] = [];
  const matrix=new T.Matrix4(), position=new T.Vector3(), scale=new T.Vector3(), quaternion=new T.Quaternion(), euler=new T.Euler();
  for(const [name,parts] of byMaterial){
    const first=parts[0];
    if(!first)continue;
    let material=materials.get(first.material);
    if(!material){
      const [color,roughness,metalness]=surfaces[first.material];
      material=first.material==="sky"?new T.MeshBasicMaterial({color}):new T.MeshStandardMaterial({color,roughness,metalness});
      materials.set(first.material,material);
    }
    const batch=new T.InstancedMesh(geometry[first.shape],material,parts.length);
    batch.name=name;
    parts.forEach((part,i)=>{
      matrix.compose(position.set(...part.centre),quaternion.setFromEuler(euler.set(...part.rotation)),scale.set(...part.size));
      batch.setMatrixAt(i,matrix);
    });
    batch.computeBoundingSphere();
    batchesList.push(batch);
    group.add(batch);
  }
  const directorSeat=new T.Group();
  directorSeat.name="director-seat-anchor";
  directorSeat.position.set(...DIRECTOR_SEAT);
  directorSeat.rotation.y=Math.PI;
  group.add(directorSeat);
  const plaques = DIRECTOR_PLAQUES.flatMap(({id,label,position,width,height})=>{
    const text = id === "entry" ? (options?.entryLabel ?? label) : (options?.deskLabel ?? label);
    const texture = nameTexture?.(text, id);
    if(!texture)return [];
    const plaque = new T.Mesh(new T.PlaneGeometry(width,height),new T.MeshBasicMaterial({map:texture,toneMapped:false}));
    plaque.name="director-plaque-"+id;
    plaque.position.set(position[0],position[1],position[2]);
    group.add(plaque);
    return [plaque];
  });
  let disposed=false;
  return {
    group,
    directorSeat,
    batches: byMaterial.size,
    parts: [...byMaterial.values()].reduce((total,batch)=>total+batch.length,0),
    dispose(){
      if(disposed)return;
      disposed=true;
      for(const plaque of plaques){
        plaque.geometry.dispose();
        plaque.material.map?.dispose();
        plaque.material.dispose();
      }
      for(const mesh of batchesList) mesh.dispose();
      for(const g of Object.values(geometry)) g.dispose();
      for(const material of materials.values()) material.dispose();
      group.clear();
    },
  };
}

/** Room geometry is batched; only the browser supplies the two small name textures. */
export function createDirectorOfficeScene(nameTexture?: (label:string)=>T.Texture|null) {
  const scene=new T.Scene();
  scene.name="director-office-preview";
  scene.background=new T.Color(0xbeb3a2);
  scene.add(new T.HemisphereLight(0xfdebd3,0xb2bbc3,1.9));
  const windowLight=new T.DirectionalLight(0xffe5bb,2.3);
  windowLight.position.set(-3,4,1.4);
  scene.add(windowLight);
  const fill=new T.DirectionalLight(0xfff8ee,.65);
  fill.position.set(2.3,2.8,3.9);
  scene.add(fill);

  const built = createDirectorOfficeGroup(nameTexture ? (label) => nameTexture(label) : undefined);
  // Keep direct children of scene identical to standalone expectations (InstancedMesh, directorSeat, plaques).
  while (built.group.children.length > 0) {
    const child = built.group.children[0]!;
    scene.add(child);
  }
  let disposed=false;
  return {
    scene,
    directorSeat: built.directorSeat,
    batches: built.batches,
    parts: built.parts,
    dispose(){
      if(disposed)return;
      disposed=true;
      built.dispose();
      scene.clear();
    },
  };
}
