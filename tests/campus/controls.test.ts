import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { campusMotionKey, hasNativeKeyChord, isCampusTalkKey } from "../../src/components/campus/campus-controls";

const key = (key: string, code = "") => ({
  key, code, altKey: false, ctrlKey: false, metaKey: false,
  isComposing: false, defaultPrevented: false,
});

test("only movement or camera keys are taken by the campus scene", () => {
  for (const name of ["W", "a", "s", "d", "q", "e", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"]) {
    expect(campusMotionKey(key(name))).toBe(name.toLowerCase());
  }
  expect(campusMotionKey(key("ض", "KeyQ"))).toBe("q");
  for (const name of [" ", "Spacebar", "Tab", "Escape", "Enter", "f"]) {
    expect(campusMotionKey(key(name))).toBeUndefined();
  }
  expect(campusMotionKey(key("constructor", "constructor"))).toBeUndefined();
});

test("talk shortcuts preserve native chords, input composition and cancelled events", () => {
  expect(isCampusTalkKey(key("Enter"))).toBe(true);
  expect(isCampusTalkKey(key("F", "KeyF"))).toBe(true);
  expect(isCampusTalkKey(key("ب", "KeyF"))).toBe(true);
  expect(isCampusTalkKey(key(" ", "Space"))).toBe(false);
  for (const flag of ["ctrlKey", "altKey", "metaKey", "isComposing", "defaultPrevented"] as const) {
    const event = { ...key("Enter"), [flag]: true };
    expect(hasNativeKeyChord(event)).toBe(true);
    expect(isCampusTalkKey(event)).toBe(false);
  }
});

test("global typing is not intercepted and keyboard input is cleared when the scene loses focus", () => {
  const scene = readFileSync(new URL("../../src/components/campus/campus-scene.ts", import.meta.url), "utf8");
  const view = readFileSync(new URL("../../src/components/campus/CampusPreview.tsx", import.meta.url), "utf8");
  expect(scene).toContain('canvas.addEventListener("keydown", onKeyDown)');
  expect(scene).not.toContain('window.addEventListener("keydown"');
  expect(scene).toContain('canvas.addEventListener("blur", clearKeys)');
  expect(scene).toContain('window.addEventListener("blur", clearKeys)');
  expect(scene).toContain('canvas.removeEventListener("blur", clearKeys)');
  expect(view).not.toContain('window.addEventListener("keydown"');
  expect(view).toContain('tabIndex={status === "ready" && !talkingTo && !showMap ? 0 : -1}');
  expect(view).toContain("apiRef.current?.guide(person.id)");
  expect(view).toContain("apiRef.current?.visit(person.id)");
});

test("transient graphics context loss recovers; only an unrestored loss releases the scene", () => {
  const scene = readFileSync(new URL("../../src/components/campus/campus-scene.ts", import.meta.url), "utf8");
  const view = readFileSync(new URL("../../src/components/campus/CampusPreview.tsx", import.meta.url), "utf8");
  expect(view).toContain('canvas.addEventListener("webglcontextlost", onContextLost)');
  expect(view).toContain('canvas.removeEventListener("webglcontextlost", onContextLost)');
  expect(view).toContain('canvas.addEventListener("webglcontextrestored", onContextRestored)');
  expect(view).toContain("createContextRecovery({");
  expect(view).not.toContain("queueMicrotask(useFallback)");
  expect(view).toContain('key={sceneAttempt}');
  expect(scene).toContain('roomEnvironment.dispose()');
  expect(scene).toContain('environmentTarget.dispose()');
});

test("night mode recomputes warm lights from their original intensities", () => {
  const scene = readFileSync(new URL("../../src/components/campus/campus-scene.ts", import.meta.url), "utf8");
  const formula = scene.match(/light\.intensity = (dayIntensity \* \(night \? 1\.7 : 1\))/)?.[1];
  expect(formula).toBe('dayIntensity * (night ? 1.7 : 1)');
  expect(scene).not.toContain('intensity *=');
});
