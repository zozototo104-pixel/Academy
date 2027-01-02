import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  CAMPUS_CHARACTER_LOOKS,
  CAMPUS_RECEPTIONIST_MODEL,
  CAMPUS_STAFF_MODEL,
  CAMPUS_VISITOR_MODEL,
  characterLook,
  defaultStaffModel,
  showNeutralAdvisor,
} from "../../src/components/campus/campus-avatars";
import { directory, faculty } from "../../src/components/campus/campus-data";

const root = join(import.meta.dir, "..", "..");

function relativeLuminance(hex: string): number {
  const clean = hex.replace("#", "");
  const r = parseInt(clean.slice(0, 2), 16) / 255;
  const g = parseInt(clean.slice(2, 4), 16) / 255;
  const b = parseInt(clean.slice(4, 6), 16) / 255;
  const ch = (v: number) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  return 0.2126 * ch(r) + 0.7152 * ch(g) + 0.0722 * ch(b);
}

describe("12-character consistency and presentation rules", () => {
  test("all 12 campus figures have balanced scales and non-crushed tints", () => {
    const expectedIds = ["visitor", ...directory.map((p) => p.id)];
    expect(expectedIds).toHaveLength(12);
    for (const id of expectedIds) {
      const look = CAMPUS_CHARACTER_LOOKS[id];
      expect(look).toBeDefined();
      expect(characterLook(id)).toEqual(look);
      expect(look.scale).toBeGreaterThanOrEqual(0.96);
      expect(look.scale).toBeLessThanOrEqual(1.03);
      if (look.tint) {
        expect(relativeLuminance(look.tint)).toBeGreaterThan(0.18);
      }
    }
  });

  test("no two staffed desks on the same floor share the same suit/blouse/hair tuple", () => {
    for (const up of [false, true]) {
      const floorStaff = directory.filter((p) => faculty.includes(p) === up);
      const tuples = new Set<string>();
      for (const person of floorStaff) {
        const look = CAMPUS_CHARACTER_LOOKS[person.id];
        const key = `${look.tint ?? ""}|${look.blouse ?? ""}|${look.hair ?? ""}`;
        expect(tuples.has(key)).toBe(false);
        tuples.add(key);
      }
    }
  });

  test("female generic staff, distinct receptionist, and neutral advisor policy hold", () => {
    expect(CAMPUS_VISITOR_MODEL).toBe("man-suit");
    expect(defaultStaffModel("reception")).toBe(CAMPUS_RECEPTIONIST_MODEL);
    for (const person of directory.filter((p) => p.id !== "reception")) {
      expect(defaultStaffModel(person.id)).toBe(CAMPUS_STAFF_MODEL);
    }
    expect(showNeutralAdvisor(true)).toBe(true);
    expect(showNeutralAdvisor(false)).toBe(false);
  });
});

describe("scene render budget, lazy loading, and disposal invariants", () => {
  const scene = readFileSync(join(root, "src/components/campus/campus-scene.ts"), "utf8");
  const cast = readFileSync(join(root, "src/components/campus/campus-cast.ts"), "utf8");

  test("updates only active-floor visible mixers and merges Floor 1 static geometry", () => {
    expect(scene).not.toContain("mixers.forEach((m) => m.update");
    expect(scene).toContain("mergeStatic(upper");
    expect(scene).toContain("if (!sharedGeometries.has(mesh.geometry)) mesh.geometry.dispose();");
    expect(scene).toContain("for (const g of bucket.geometries) g.dispose();");
    expect(scene).toContain("canvas.dataset.activeMixers =");
    expect(scene).toContain("canvas.dataset.gpuGeometries =");
    expect(scene).toContain("canvas.dataset.gpuTextures =");
  });

  test("defers non-entrance staff, furniture, and night garden textures", () => {
    expect(scene).toContain("loadSharedTexture(`${base}/tex/garden-night.webp`");
    const gardenMatSection = scene.slice(scene.indexOf("const gardenMat ="), scene.indexOf("let gardenVariant ="));
    expect(gardenMatSection).not.toContain("garden-night");

    const whenReadySection = scene.slice(scene.indexOf("const whenReady ="), scene.indexOf("drawReady = true;"));
    expect(whenReadySection).not.toContain("attachStaff(CAMPUS_STAFF_MODEL)");
    expect(scene).toContain("loadDeferredStaff()");
  });

  test("handles WebGL context loss/restore and disposes standalone resources", () => {
    expect(scene).toContain('canvas.addEventListener("webglcontextlost", onContextLost)');
    expect(scene).toContain('canvas.addEventListener("webglcontextrestored", onContextRestored)');
    expect(scene).toContain('canvas.removeEventListener("webglcontextlost", onContextLost)');
    expect(scene).toContain('canvas.removeEventListener("webglcontextrestored", onContextRestored)');
    expect(scene).toContain("textureCache.clear()");
    expect(scene).toContain("for (const g of gardenMats)");
    expect(scene).toContain("for (const m of materialCache.values()) release(m);");
    expect(cast).toContain("mixer.uncacheRoot(body)");
  });

  test("scene stays strictly preview-only with no forbidden backend or AI strings", () => {
    expect(scene).not.toMatch(/fetch\(|\/api\/|prisma|getSession|openai|gemini/i);
  });
});
