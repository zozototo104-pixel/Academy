import {expect,test} from "bun:test"
import {stops,floorOf} from "../../src/components/campus/campus-data"
import {floorPlans,placeMapPins} from "../../src/components/campus/campus-map-layout"

test("floor targets have disjoint 44px hit areas and stay inside the plan after a resize",()=>{
  for (const [floor,[,,w,h]] of floorPlans.entries()) {
    const all=stops.filter(s=>floorOf(s.id)===floor)
    for (const pins of [all,all.filter(s=>!["meetings","study-hall"].includes(s.id))]) {
      for (const width of [280,283.1875,295,308,317,343,370,402,432,493,560,620,880]) {
        const height=width*h/w
        const labels=placeMapPins(pins,floor,width)
        expect(labels.map(l=>l.stop.id)).toEqual(pins.map(s=>s.id))
        for(const [i,p] of labels.entries()){
          const x=p.left*width/100,y=p.top*height/100
          expect(Math.min(x,width-x,y,height-y)).toBeGreaterThanOrEqual(21.99)
          for(const q of labels.slice(i+1)){
            const dx=Math.abs(x-q.left*width/100),dy=Math.abs(y-q.top*height/100)
            expect(Math.max(dx,dy),[floor,width,p.stop.id,q.stop.id].join(" ")).toBeGreaterThanOrEqual(44)
          }
        }
      }
    }
  }
})

test("any visible subset of current destinations has nonoverlapping hit targets",()=>{
  let combinations=0
  for(const [floor,[,,w,h]] of floorPlans.entries()){
    const all=stops.filter(s=>floorOf(s.id)===floor)
    for(let mask=1;mask<2**all.length;mask++){
      const pins=all.filter((_,i)=>Boolean(mask & (1<<i)))
      for(const width of [280,281,287,300,320,360,390,420,480,600,880]){
        const height=width*h/w
        const rows=placeMapPins(pins,floor,width)
        combinations++
        for(const [i,p] of rows.entries()){
          for(const q of rows.slice(i+1)){
            if(Math.max(Math.abs(p.left-q.left)*width/100,Math.abs(p.top-q.top)*height/100)<43.999){
              throw Error(`Overlapping targets: floor=${floor}, width=${width}, ${p.stop.id}/${q.stop.id}`)
            }
          }
        }
      }
    }
  }
  expect(combinations).toBeGreaterThan(13000)
})
