import { expect, test } from "bun:test";
import { directory } from "../../src/components/campus/campus-data";
import { CAMPUS_RECEPTIONIST_MODEL, CAMPUS_STAFF_MODEL, CAMPUS_VISITOR_MODEL, defaultStaffModel, showNeutralAdvisor } from "../../src/components/campus/campus-avatars";

test("the reception avatar is distinct and every generic staff desk has a female model", () => {
  expect(defaultStaffModel("reception")).toBe(CAMPUS_RECEPTIONIST_MODEL);
  expect(CAMPUS_VISITOR_MODEL).not.toBe(CAMPUS_RECEPTIONIST_MODEL);
  for (const staff of directory.filter(p => p.id !== "reception")) {
    expect(defaultStaffModel(staff.id)).toBe(CAMPUS_STAFF_MODEL);
  }
});

test("a real advisor's name alone shows a neutral representation", () => {
  expect(showNeutralAdvisor(false)).toBe(false);
  expect(showNeutralAdvisor(true)).toBe(true);
});


test("research is independently presented as a female office, not inherited administration", () => {
  const research = directory.find(staff => staff.id === "research");
  const admin = directory.find(staff => staff.id === "administration");
  expect(research?.role).toBe("مسؤولة البحوث والشهادات");
  expect(research?.female).toBe(true);
  expect(research?.suit).not.toBe(admin?.suit);
  expect(directory.every(staff => staff.female)).toBe(true);
});
