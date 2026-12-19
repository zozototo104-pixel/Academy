import {test,expect} from "bun:test";
import {stops,liftStop,campusRoute,floorOf, hallAt, halls, hallSolid, isBlocked} from "../../src/components/campus/campus-data";
import {findStops,nextDirection,mapSelection} from "../../src/components/campus/CampusMap";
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

test("visitor phrases route to the right room or service",()=>{
  for(const [question,id] of [
    ["بدي كتاب","library"],["كتب","library"],["المحاضرات الورقية","library"],
    ["وين المحاضرات؟","lecture-hall"],["بدي امتحن","faculty-exams"],["بدي أرفع درجتي","faculty-exams"],
    ["اختبار تجريبي","practice"],["وين أروح؟","reception"],["مكتب مشرف البرنامج","advisor"],
    ["موعد المحاضرة","lecturer"],["بدي ادفع","finance-scholarships"],
  ]) expect(findStops(question)[0]?.id,question).toBe(id);
});
test("directions are relative to the visitor and follow the first turn, not the end of the route",()=>{
  const p={floor:2,x:0,z:0,yaw:0};
  const east={x:2,z:0},west={x:-2,z:0};
  expect(nextDirection(p,[p,east,west])).toBe("اتجه يمينًا");
  expect(nextDirection(p,[p,west])).toBe("اتجه يسارًا");
  expect(nextDirection({...p,yaw:Math.PI*4.5},[p,east])).toBe("تابع للأمام");
  expect(nextDirection({...p,yaw:Math.PI/2},[p,west])).toBe("استدر للخلف");
  expect(nextDirection(p,[p,p])).toBe("");
  expect(nextDirection(p,[])).toBe("");
});

test("study hall is a walkable west wing on the second floor",()=>{
  const hall=findStops("قاعة المذاكرة")[0];
  expect(hall.id).toBe("study-hall");
  expect(floorOf(hall.id)).toBe(2);
  expect(hall.position.x).toBeLessThan(-16);
  expect(campusRoute(liftStop(2),true,hall.id,true).length).toBeGreaterThan(1);
})

test("search waits for the requested hall instead of choosing a related desk",()=>{
  const results=findStops("قاعة المحاضرات");
  const pending=halls.map(h=>h.id);
  const desk=results.find(s=>!pending.includes(s.id));
  expect(desk).toBeDefined();
  expect(mapSelection(results,undefined,pending)).toBeUndefined();
  expect(mapSelection(results,undefined,[])?.id).toBe("lecture-hall");
  expect(mapSelection(results,desk,[])).toBe(desk);
});

test("a hidden study hall is never selected, even from a previous selection",()=>{
  const results=findStops("قاعة المذاكرة");
  expect(results[0]?.id).toBe("study-hall");
  expect(mapSelection(results,undefined,["study-hall"])).toBeUndefined();
  expect(mapSelection([],results[0],["study-hall"])).toBeUndefined();
});
