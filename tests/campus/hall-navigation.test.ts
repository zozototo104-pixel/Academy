import { expect, test } from "bun:test";
import { nearbyCampusHall } from "../../src/components/campus/campus-hall-navigation";

const lecture = { id: "lecture-hall", role: "قاعة المحاضرات" };
const study = { id: "study-hall", role: "قاعة المذاكرة" };
const halls = [lecture, study];

test("door and guide share the same eligible nearby hall", () => {
  expect(nearbyCampusHall(study.id, halls, [study.id])).toBeUndefined();
  expect(nearbyCampusHall("unknown-hall", halls, [])).toBeUndefined();
  expect(nearbyCampusHall(null, halls, [])).toBeUndefined();
  expect(nearbyCampusHall(lecture.id, halls, [study.id])).toBe(lecture);
});
