import {test,expect} from "bun:test";
import {stops,liftStop,campusRoute,floorOf, hallAt, halls, hallSolid, isBlocked} from "../../src/components/campus/campus-data";
import {findStops} from "../../src/components/campus/CampusMap";
test("each destination can be reached from the lift and all floors have a route back",()=>{
  for(const s of stops){
    const f=floorOf(s.id);
    const path=campusRoute(liftStop(f),f>0,s.id,f===2);
    expect(path.length,s.id).toBeGreaterThan(1);
    expect(campusRoute(path[path.length-1],f>0,f===0?"practice":"reception",f===2).length,s.id).toBeGreaterThan(1);
  }
  for(const h of halls){
    expect(findStops("وين "+h.role+"؟")[0]?.id).toBe(h.id);
    expect(hallAt(h.position)?.id).toBe(h.id);
    expect(isBlocked(h.position,hallSolid)).toBe(false);
  }
  expect(findStops("المكتبة").map(s=>s.id)).toContain("library");
  expect(findStops("منحة").map(s=>s.id)).toContain("finance-scholarships");
})
