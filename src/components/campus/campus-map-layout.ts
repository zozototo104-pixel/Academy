import type {Stop, Vec2} from './campus-data'

export const mapX=(p:Vec2)=>420+p.x*20
export const mapY=(p:Vec2)=>280+p.z*20
export const floorPlans=[[0,0,840,560],[80,114,680,405],[0,72,840,416]] as const

// Keep the route and actual destination in world coordinates. Only displace
// the numbered touch targets, drawing a leader back to the true point.
export function placeMapPins(stops:Stop[],floor:number,width:number) {
  const [left,top,w,h]=floorPlans[floor]
  const height=width*h/w, radius=22, gap=46
  const positions:{x:number;y:number}[]=[]
  const clamp=(n:number,size:number)=>Math.max(radius,Math.min(size-radius,n))
  return stops.map(stop=>{
    const cx=(mapX(stop.position)-left)*width/w
    const cy=(mapY(stop.position)-top)*width/w
    // The activity floor has two rows and side entrances on the centreline.
    // Reserve the middle lane for those entrances even on a narrow phone.
    const row=floor===2 && stop.position.z!==0
      ? height/2+Math.sign(stop.position.z)*Math.max(gap,Math.abs(cy-height/2)) : cy
    const target={x:clamp(cx,width),y:clamp(row,height)}
    const free=(x:number,y:number)=>positions.every(p=>Math.abs(x-p.x)>=gap-.01||Math.abs(y-p.y)>=gap-.01)
    if(!free(target.x,target.y)){
      // The nearest free centre lies on a target edge or its projection.
      const xs=[target.x,...positions.flatMap(p=>[p.x-gap,p.x+gap])]
      const ys=[target.y,...positions.flatMap(p=>[p.y-gap,p.y+gap])]
      let best=Infinity
      for(const x of xs)for(const y of ys){
        if(x<radius||x>width-radius||y<radius||y>height-radius||!free(x,y))continue
        const d=(cx-x)**2+(cy-y)**2
        if(d<best){best=d;target.x=x;target.y=y}
      }
    }
    positions.push(target)
    return {stop,left:target.x*100/width,top:target.y*100/height,
      x:left+target.x*w/width,y:top+target.y*w/width}
  })
}
