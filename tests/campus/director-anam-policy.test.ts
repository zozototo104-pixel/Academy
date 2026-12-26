import { beforeEach, describe, expect, test } from "bun:test";
import {
  buildSanitizedAnamPayload,
  clampSessionTtl,
  clearDirectorDisplaySessionsForTest,
  createDirectorDisplaySession,
  DIRECTOR_DISPLAY_MAX_TTL_SECONDS,
  DIRECTOR_DISPLAY_MIN_TTL_SECONDS,
  endDirectorDisplaySession,
  evaluateDirectorDisplayOptions,
  getActiveDirectorDisplaySession,
} from "../../src/lib/campus-director-anam";

describe("Anam display options policy, privacy allowlist, and bounded session lifecycle", () => {
  beforeEach(() => {
    clearDirectorDisplaySessionsForTest();
  });

  test("defaults to local 3D and never leaks API key values in evaluation output", () => {
    const secret = "sk-anam-super-secret-do-not-expose-12345";
    const result = evaluateDirectorDisplayOptions({
      VERCEL_ENV: "preview",
      ANAM_API_KEY: secret,
    });
    expect(result.defaultMode).toBe("local_3d");
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain(secret);
    const local = result.options.find((o) => o.id === "local_3d")!;
    expect(local.available).toBe(true);
    expect(local.isDefault).toBe(true);
    expect(local.isAnam).toBe(false);
    expect(local.description).toContain("لا يعني تشغيل Anam");
    const free = result.options.find((o) => o.id === "anam_free")!;
    const paid = result.options.find((o) => o.id === "anam_paid")!;
    expect(free.available).toBe(false);
    expect(paid.available).toBe(false);
    expect(free.autoUpgradeDisabled).toBe(true);
    expect(paid.autoUpgradeDisabled).toBe(true);
  });

  test("scenario 1: free tier available in preview mock never enables paid automatically", () => {
    const result = evaluateDirectorDisplayOptions(
      { VERCEL_ENV: "preview" },
      { mockScenario: "free_available" },
    );
    expect(result.simulated).toBe(true);
    expect(result.options.find((o) => o.id === "anam_free")?.available).toBe(true);
    expect(result.options.find((o) => o.id === "anam_paid")?.available).toBe(false);
    expect(result.options.find((o) => o.id === "local_3d")?.available).toBe(true);
  });

  test("scenario 2: paid tier enables ONLY when all 6 proofs hold (or paid_authorized mock)", () => {
    const fullPaidEnv = {
      VERCEL_ENV: "preview",
      ANAM_API_KEY: "present",
      ANAM_PLAN_TIER: "paid",
      ANAM_PAID_SUBSCRIPTION_CONFIRMED: "true",
      ANAM_PAID_VIDEO_API_INCLUDED: "true",
      ANAM_OWNER_PAID_APPROVED: "true",
      ANAM_OWNER_MONTHLY_CAP: "100",
      ANAM_OWNER_MONTHLY_USED: "20",
      ANAM_LIVE_EXTERNAL_AUTHORIZED: "true",
    };
    expect(evaluateDirectorDisplayOptions(fullPaidEnv).options.find((o) => o.id === "anam_paid")?.available).toBe(true);

    // Removing any single proof must keep anam_paid disabled with an explicit owner reason.
    const requiredKeys: Array<keyof typeof fullPaidEnv> = [
      "ANAM_API_KEY",
      "ANAM_PLAN_TIER",
      "ANAM_PAID_SUBSCRIPTION_CONFIRMED",
      "ANAM_PAID_VIDEO_API_INCLUDED",
      "ANAM_OWNER_PAID_APPROVED",
      "ANAM_OWNER_MONTHLY_CAP",
      "ANAM_LIVE_EXTERNAL_AUTHORIZED",
    ];
    for (const key of requiredKeys) {
      const broken = { ...fullPaidEnv, [key]: key === "ANAM_OWNER_MONTHLY_CAP" ? "10" : "" };
      const paid = evaluateDirectorDisplayOptions(broken).options.find((o) => o.id === "anam_paid")!;
      expect(paid.available, `missing ${key}`).toBe(false);
      expect(paid.ownerReason?.length ?? 0).toBeGreaterThan(0);
    }

    // Paid mock scenario enables paid only.
    const mock = evaluateDirectorDisplayOptions({ VERCEL_ENV: "preview" }, { mockScenario: "paid_authorized" });
    expect(mock.options.find((o) => o.id === "anam_paid")?.available).toBe(true);
    expect(mock.options.find((o) => o.id === "anam_free")?.available).toBe(false);
  });

  test("scenario 3: disabled or exhausted quota keeps both Anam options off with no auto-upgrade", () => {
    const mock = evaluateDirectorDisplayOptions(
      { VERCEL_ENV: "preview" },
      { mockScenario: "disabled_or_exhausted" },
    );
    expect(mock.options.find((o) => o.id === "anam_free")?.available).toBe(false);
    expect(mock.options.find((o) => o.id === "anam_paid")?.available).toBe(false);
    expect(mock.options.find((o) => o.id === "local_3d")?.available).toBe(true);
    expect(mock.options.find((o) => o.id === "anam_free")?.ownerReason).toContain("التحويل التلقائي");

    // Exhausted free quota with an unapproved paid plan stays off.
    const realEnv = evaluateDirectorDisplayOptions({
      VERCEL_ENV: "preview",
      ANAM_API_KEY: "present",
      ANAM_FREE_AVAILABLE: "true",
      ANAM_FREE_REMAINING_SECONDS: "0",
      ANAM_PLAN_TIER: "paid",
      ANAM_LIVE_EXTERNAL_AUTHORIZED: "true",
    });
    expect(realEnv.options.find((o) => o.id === "anam_free")?.available).toBe(false);
    expect(realEnv.options.find((o) => o.id === "anam_paid")?.available).toBe(false);
  });

  test("production strictly ignores mock scenarios", () => {
    const prod = evaluateDirectorDisplayOptions(
      { VERCEL_ENV: "production", ANAM_MOCK_SCENARIO: "paid_authorized" },
      { mockScenario: "free_available" },
    );
    expect(prod.simulated).toBe(false);
    expect(prod.mockScenario).toBeNull();
    expect(prod.options.find((o) => o.id === "anam_free")?.available).toBe(false);
    expect(prod.options.find((o) => o.id === "anam_paid")?.available).toBe(false);
  });

  test("outbound payload allowlist strips case data, recordings, and real names", () => {
    const payload = buildSanitizedAnamPayload({
      mode: "anam_free",
      ttlSeconds: 99999,
      caseId: "secret-case-123",
      studentName: "Real Student",
      transcript: "private text",
      recordingUrl: "https://example.test/rec.webm",
    });
    expect(payload).toEqual({
      personaKey: "director-representative-synthetic",
      ttlSeconds: DIRECTOR_DISPLAY_MAX_TTL_SECONDS,
      syntheticOnly: true,
      mode: "anam_free",
    });
    expect(clampSessionTtl(5)).toBe(DIRECTOR_DISPLAY_MIN_TTL_SECONDS);
  });

  test("session lifecycle enforces actor ownership, TTL expiry, and cleanup on end", () => {
    const t0 = new Date("2026-12-21T12:00:00Z");
    const s = createDirectorDisplaySession({
      actorId: "actor-a",
      mode: "anam_free",
      bookingId: "b-1",
      preview: false,
      simulated: true,
      ttlSeconds: 120,
      now: t0,
    });
    expect(getActiveDirectorDisplaySession("actor-a", t0)?.id).toBe(s.id);
    expect(getActiveDirectorDisplaySession("actor-b", t0)).toBeNull();
    // Another actor cannot end actor-a's session.
    expect(endDirectorDisplaySession("actor-b", s.id, t0)).toBe(false);
    expect(getActiveDirectorDisplaySession("actor-a", t0)?.id).toBe(s.id);
    // Ending by owner cleans up cleanly.
    expect(endDirectorDisplaySession("actor-a", s.id, t0)).toBe(true);
    expect(getActiveDirectorDisplaySession("actor-a", t0)).toBeNull();
    // Expired session is automatically swept.
    const s2 = createDirectorDisplaySession({
      actorId: "actor-a",
      mode: "anam_paid",
      bookingId: null,
      preview: true,
      simulated: true,
      ttlSeconds: 60,
      now: t0,
    });
    expect(s2.ttlSeconds).toBe(60);
    expect(getActiveDirectorDisplaySession("actor-a", new Date(t0.getTime() + 61_000))).toBeNull();
  });

  test("GET and POST restrict ownerReason details to ADMIN role only", () => {
    const result = Bun.spawnSync([process.execPath, "-e", String.raw`
      import { mock } from "bun:test";
      import assert from "node:assert/strict";
      import { NextRequest } from "next/server";

      process.env.VERCEL_ENV = "preview";
      process.env.AACT_CAMPUS_DIRECTOR_QA = "true";

      let actor: any = { id: "stu-1", role: "STUDENT", status: "ACTIVE" };
      mock.module("@/lib/auth", () => ({ getCurrentUser: async () => actor }));
      mock.module("@/lib/campus-rate-limit", () => ({ campusRateLimitResponse: async () => null }));
      mock.module("@/lib/db", () => ({
        db: {
          campusDirectorBooking: {
            findFirst: async () => ({ id: "book-1" }),
          },
        },
      }));

      const { GET, POST } = await import("./src/app/api/campus/director/display/route.ts");

      // Student GET strips ownerReason while keeping userReason.
      const stuGet = await GET(new NextRequest("http://127.0.0.1/api/campus/director/display?scenario=paid_unverified"));
      assert.equal(stuGet.status, 200);
      const stuBody = await stuGet.json();
      assert.ok(stuBody.options.every((o: any) => o.ownerReason === null));
      assert.ok(stuBody.options.find((o: any) => o.id === "anam_paid")?.userReason?.length > 0);

      // Student POST 409 returns userReason, not ownerReason.
      const stuPost = await POST(new NextRequest("http://127.0.0.1/api/campus/director/display", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "start", mode: "anam_paid", consent: true, bookingId: "book-1", scenario: "paid_unverified" }),
      }));
      assert.equal(stuPost.status, 409);
      const stuPostBody = await stuPost.json();
      assert.ok(!stuPostBody.reason.includes("محاكاة:"));

      // Supervisor GET also strips ownerReason.
      actor = { id: "sup-1", role: "SUPERVISOR", status: "ACTIVE" };
      const supGet = await GET(new NextRequest("http://127.0.0.1/api/campus/director/display?scenario=paid_unverified"));
      const supBody = await supGet.json();
      assert.ok(supBody.options.every((o: any) => o.ownerReason === null));

      // Admin GET retains ownerReason for diagnostics.
      actor = { id: "adm-1", role: "ADMIN", status: "ACTIVE" };
      const admGet = await GET(new NextRequest("http://127.0.0.1/api/campus/director/display?scenario=paid_unverified"));
      const admBody = await admGet.json();
      assert.ok(admBody.options.find((o: any) => o.id === "anam_paid")?.ownerReason?.length > 0);
    `], { cwd: process.cwd(), stderr: "pipe" });
    expect({ exit: result.exitCode, error: result.stderr.toString() }).toEqual({ exit: 0, error: "" });
  });
});
