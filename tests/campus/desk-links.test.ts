import { expect, test } from "bun:test";
import { campusDeskFromHash, campusDeskLink } from "../../src/components/campus/campus-desk-links";
import { directory } from "../../src/components/campus/campus-data";

test("all public campus desk links round-trip without a student or programme identifier", () => {
  for (const { id } of directory) {
    const path = campusDeskLink(id);
    expect(path).toBe(`/campus#desk=${id}`);
    expect(campusDeskFromHash(new URL(path!, "https://fixture.invalid").hash)?.id).toBe(id);
  }
});

test("unknown desks and extra hash parameters cannot choose an office", () => {
  for (const value of ["", "#desk=no-such-office", "#desk=advisor&program=example",
    "#desk=advisor#notes", "#desk=%61dvisor", "#desk=advisor\n", "#desk=advisor/other"]) {
    expect(campusDeskFromHash(value)).toBeUndefined();
  }
  expect(campusDeskLink("unknown")).toBeNull();
});
