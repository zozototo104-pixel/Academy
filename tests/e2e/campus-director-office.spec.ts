import { expect, test, type BrowserContext } from "@playwright/test";
import { PrismaClient } from "@prisma/client";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { hashPassword } from "../../src/lib/password";

const enabled = process.env.AACT_DIRECTOR_OFFICE_E2E === "1";
const shotDir = process.env.AACT_DIRECTOR_SHOT_DIR || "/tmp/director-office-shots";
const pwd = "Synthetic-director-office-qa-2026!";
const stamp = new Date("2026-12-20T09:00:00.000Z");

type Role = "STUDENT" | "SUPERVISOR" | "ADMIN";
const makeUser = (suffix: string, role: Role) => ({
  id: `dir-e2e-${suffix}`,
  email: `dir-e2e-${suffix}@example.test`,
  role,
  name: `QA ${suffix}`,
});

const eligibleStudent = makeUser("student-ok", "STUDENT");
const ineligibleStudent = makeUser("student-no", "STUDENT");
const supervisor = makeUser("supervisor", "SUPERVISOR");
const admin = makeUser("admin", "ADMIN");
const users = [eligibleStudent, ineligibleStudent, supervisor, admin];
const userIds = users.map((u) => u.id);
const programId = "dir-e2e-program";
const appealId = "dir-e2e-appeal-rejected";

async function login(context: BrowserContext, actor: typeof eligibleStudent) {
  const res = await context.request.post("/api/auth/login", {
    data: { email: actor.email, password: pwd },
  });
  expect(res.ok(), `login failed for ${actor.email}: ${res.status()}`).toBeTruthy();
}

function shotPath(name: string, engine: string) {
  mkdirSync(shotDir, { recursive: true });
  return join(shotDir, engine === "webkit" ? `${name}-webkit.png` : `${name}.png`);
}

test.use({ actionTimeout: 60_000 });

test("Dr. Mohammad office 3D integration, permissions, fallback, and 4 Anam scenarios", async ({
  browser,
  browserName,
}) => {
  test.skip(!enabled, "Set AACT_DIRECTOR_OFFICE_E2E=1 against isolated local QA database");
  test.setTimeout(600_000);

  const origin = process.env.E2E_BASE_URL || "http://127.0.0.1:3456";
  const dbUrl = process.env.DATABASE_URL;
  if (!dbUrl) throw new Error("DATABASE_URL required for isolated E2E");
  const parsed = new URL(dbUrl);
  if (parsed.hostname !== "127.0.0.1" && parsed.hostname !== "localhost") {
    throw new Error("Refusing to run E2E against non-local database");
  }

  const db = new PrismaClient({ datasources: { db: { url: dbUrl } } });
  const contexts: BrowserContext[] = [];
  const prefix = browserName;

  // Use unique IDs per engine so Chromium + WebKit never collide.
  const localUsers = users.map((u) => ({
    ...u,
    id: `${u.id}-${prefix}`,
    email: `${prefix}-${u.email}`,
  }));
  const [okStu, noStu, sup, adm] = localUsers;
  const localProgram = `${programId}-${prefix}`;
  const localAppeal = `${appealId}-${prefix}`;
  const localIds = localUsers.map((u) => u.id);

  try {
    // Cleanup prior run artifacts if any.
    await db.campusDirectorBooking.deleteMany({ where: { ownerId: { in: localIds } } });
    await db.reopenAppeal.deleteMany({ where: { id: localAppeal } });
    await db.enrollment.deleteMany({ where: { programId: localProgram } });
    await db.program.deleteMany({ where: { id: localProgram } });
    await db.user.deleteMany({ where: { id: { in: localIds } } });

    await db.user.createMany({
      data: localUsers.map((u) => ({
        id: u.id,
        email: u.email,
        name: u.name,
        role: u.role,
        password: hashPassword(pwd),
        status: "ACTIVE",
        emailVerifiedAt: new Date(),
      })),
    });
    await db.program.create({
      data: {
        id: localProgram,
        slug: localProgram,
        titleAr: "برنامج اصطناعي لمكتب المدير",
        category: "DIPLOMA",
        description: "Synthetic QA program",
      },
    });
    const enrollment = await db.enrollment.create({
      data: { userId: okStu.id, programId: localProgram, status: "ACTIVE" },
    });
    await db.reopenAppeal.create({
      data: {
        id: localAppeal,
        userId: okStu.id,
        programId: localProgram,
        enrollmentId: enrollment.id,
        semester: 1,
        status: "REJECTED",
        reason: "SYNTHETIC_PRIVATE_CASE_REASON_MUST_NOT_LEAK_IN_3D_HUD",
        decisionDeadline: stamp,
        decidedAt: stamp,
      },
    });

    // 1. Lightweight directory checks for Guest + all 4 authenticated roles.
    const guestCtx = await browser.newContext({ baseURL: origin, ignoreHTTPSErrors: true, viewport: { width: 1280, height: 800 } });
    contexts.push(guestCtx);
    const guestPage = await guestCtx.newPage();
    await guestPage.goto("/campus#directory", { waitUntil: "domcontentloaded" });
    await expect(guestPage.getByRole("heading", { name: "دليل مكاتب الأكاديمية" })).toBeVisible();
    const guestCard = guestPage.getByRole("button", { name: /مكتب الدكتور محمد — مدير الأكاديمية/ });
    await expect(guestCard).toBeVisible();
    await expect(guestCard).toContainText("بلا عرض ثلاثي الأبعاد");
    await guestCard.click();
    const guestPanel = guestPage.getByRole("complementary", { name: "مكتب الدكتور محمد — مدير الأكاديمية" });
    await expect(guestPanel).toBeVisible();
    await expect(guestPanel).toContainText("الدليل الخفيف (بلا عرض ثلاثي الأبعاد)");
    await expect(guestPanel.getByRole("link", { name: "تسجيل الدخول" })).toHaveAttribute("href", "/auth");
    await guestPage.screenshot({ path: shotPath("director-lightweight-fallback", browserName) });
    await guestPage.close();

    // Eligible student in directory
    const okCtx = await browser.newContext({ baseURL: origin, ignoreHTTPSErrors: true, viewport: { width: 960, height: 600 } });
    contexts.push(okCtx);
    await login(okCtx, okStu);
    const okDir = await okCtx.newPage();
    await okDir.goto("/campus#directory", { waitUntil: "domcontentloaded" });
    await okDir.getByRole("button", { name: /مكتب الدكتور محمد — مدير الأكاديمية/ }).click();
    const okPanel = okDir.getByRole("complementary", { name: "مكتب الدكتور محمد — مدير الأكاديمية" });
    await expect(okPanel).toContainText("يوجد قرار رفض موثّق مؤهل للحجز", { timeout: 20_000 });
    await expect(okPanel).not.toContainText("SYNTHETIC_PRIVATE_CASE_REASON_MUST_NOT_LEAK_IN_3D_HUD");
    await expect(okPanel.getByRole("link", { name: "فتح بوابة الحجز والمقابلة الرسمية" })).toHaveAttribute(
      "href",
      "/campus/director",
    );
    await okDir.close();

    // Ineligible student in directory
    const noCtx = await browser.newContext({ baseURL: origin, ignoreHTTPSErrors: true, viewport: { width: 1280, height: 800 } });
    contexts.push(noCtx);
    await login(noCtx, noStu);
    const noDir = await noCtx.newPage();
    await noDir.goto("/campus#directory", { waitUntil: "domcontentloaded" });
    await noDir.getByRole("button", { name: /مكتب الدكتور محمد — مدير الأكاديمية/ }).click();
    const noPanel = noDir.getByRole("complementary", { name: "مكتب الدكتور محمد — مدير الأكاديمية" });
    await expect(noPanel).toContainText("لا توجد حاليًا قضية رفض موثّقة مؤهلة لهذا الحساب", { timeout: 20_000 });
    await noDir.close();

    // Supervisor in directory
    const supCtx = await browser.newContext({ baseURL: origin, ignoreHTTPSErrors: true, viewport: { width: 1280, height: 800 } });
    contexts.push(supCtx);
    await login(supCtx, sup);
    const supDir = await supCtx.newPage();
    await supDir.goto("/campus#directory", { waitUntil: "domcontentloaded" });
    await supDir.getByRole("button", { name: /مكتب الدكتور محمد — مدير الأكاديمية/ }).click();
    const supPanel = supDir.getByRole("complementary", { name: "مكتب الدكتور محمد — مدير الأكاديمية" });
    await expect(supPanel.getByRole("link", { name: "واجهة المراجع البشري والتوصيات" })).toHaveAttribute(
      "href",
      "/campus/director/recommendations",
    );
    await supDir.close();

    // Admin in directory
    const admCtx = await browser.newContext({ baseURL: origin, ignoreHTTPSErrors: true, viewport: { width: 1280, height: 800 } });
    contexts.push(admCtx);
    await login(admCtx, adm);
    const admDir = await admCtx.newPage();
    await admDir.goto("/campus#directory", { waitUntil: "domcontentloaded" });
    await admDir.getByRole("button", { name: /مكتب الدكتور محمد — مدير الأكاديمية/ }).click();
    const admPanel = admDir.getByRole("complementary", { name: "مكتب الدكتور محمد — مدير الأكاديمية" });
    await expect(admPanel.getByRole("link", { name: "مراجعة واعتماد التوصيات" })).toHaveAttribute(
      "href",
      "/admin?tab=director-recommendations",
    );
    await expect(admPanel.getByRole("link", { name: "معاينة الإدارة وخيارات العرض" })).toHaveAttribute(
      "href",
      "/campus/director/preview",
    );
    await admDir.close();

    // 2. 3D Campus navigation: Lobby -> Map -> Cancel mid-walk -> Full auto-walk + Lift -> Floor 1 door & interior -> exit.
    const campusPage = await okCtx.newPage();
    await campusPage.goto("/campus", { waitUntil: "domcontentloaded" });
    const liveMain = campusPage.locator("main[data-campus-live]");
    await expect(liveMain).toBeVisible({ timeout: 90_000 });
    const canvas = campusPage.locator("canvas");
    await expect(canvas).toHaveAttribute("data-floor", "0", { timeout: 60_000 });

    // Open map and search for Dr. Mohammad's office
    await campusPage.getByRole("button", { name: "الخريطة" }).click();
    const mapDialog = campusPage.getByRole("dialog", { name: "خريطة المقر" });
    await expect(mapDialog).toBeVisible({ timeout: 30_000 });
    await mapDialog.getByRole("searchbox", { name: "بحث عن خدمة أو مكتب" }).fill("مكتب الدكتور محمد");
    await expect(mapDialog.getByText("مكتب الدكتور محمد — مدير الأكاديمية · الأول")).toBeVisible();

    // Start automatic walk and test Cancel mid-walk
    await mapDialog.getByRole("button", { name: "وصول تلقائي عبر الممر والمصعد" }).click();
    const walkBar = campusPage.getByRole("status", { name: "حالة الوصول إلى مكتب الدكتور محمد" });
    await expect(walkBar).toBeVisible({ timeout: 30_000 });
    const cancelBtn = walkBar.getByRole("button", { name: "إلغاء الوصول" });
    await expect(cancelBtn).toBeVisible({ timeout: 15_000 });
    await cancelBtn.click();
    await expect(walkBar).toHaveCount(0);
    await expect(canvas).toHaveAttribute("data-floor", "0");

    // Now test the full unobstructed journey from Lobby (Floor 0) -> Lift -> Floor 1 -> Interior!
    await campusPage.getByRole("button", { name: "الخريطة" }).click();
    await expect(mapDialog).toBeVisible({ timeout: 30_000 });
    await mapDialog.getByText("وصول مباشر إلى الخدمات", { exact: true }).click();
    await mapDialog.getByRole("button", { name: "مكتب الدكتور محمد", exact: true }).click();
    await expect(canvas).toHaveAttribute("data-floor", "1", { timeout: 240_000 });
    await expect(canvas).toHaveAttribute("data-director-office", "ready", { timeout: 90_000 });
    await expect(canvas).toHaveAttribute("data-director-zone", "inside", { timeout: 180_000 });
    await campusPage.waitForTimeout(1500);
    await campusPage.screenshot({ path: shotPath("director-interior-scene", browserName) });

    // Verify zero attendance recorded just from reaching doorway / interior
    const attendanceCount = await db.campusDirectorBooking.count({
      where: { ownerId: okStu.id, state: "IN_SESSION" },
    });
    expect(attendanceCount).toBe(0);

    // Exit smoothly back to corridor door and capture doorway plaque view
    const officePanel = campusPage.getByRole("complementary", { name: "مكتب الدكتور محمد — مدير الأكاديمية" });
    await expect(officePanel).toBeVisible();
    await expect(officePanel).toContainText("لا يمنح صلاحية مقابلة ولا يسجّل حضورًا");
    await officePanel.getByRole("button", { name: "الخروج إلى الممر" }).click();
    await expect(canvas).toHaveAttribute("data-director-zone", "door", { timeout: 60_000 });
    await campusPage.waitForTimeout(1500);
    await campusPage.screenshot({ path: shotPath("director-door-stage", browserName) });

    // Return to lobby
    await officePanel.getByRole("button", { name: "العودة إلى البهو" }).click();
    await expect(canvas).toHaveAttribute("data-floor", "0", { timeout: 30_000 });
    await campusPage.close();

    // 3. Independent Anam Display Options — all 4 simulated scenarios in admin preview
    const previewPage = await admCtx.newPage();

    // Scenario A: free_available + consent gate + start + end -> back to 3D
    await previewPage.goto("/campus/director/preview?anamScenario=free_available", { waitUntil: "domcontentloaded" });
    const selector = previewPage.getByRole("region", { name: "خيارات العرض الرقمي ومزوّد Anam" });
    await expect(selector).toBeVisible({ timeout: 25_000 });
    await expect(selector).toContainText("العرض النشط: شخصية 3D محلية — Anam غير مشغّل");
    await selector.getByRole("button", { name: /Anam — الباقة المجانية فقط/ }).click();
    const startBtn = selector.getByRole("button", { name: "بدء جلسة الصوت/الفيديو التجريبية" });
    await expect(startBtn).toBeDisabled();
    await selector.getByRole("checkbox").check();
    await expect(startBtn).toBeEnabled();
    await startBtn.click();
    await expect(selector).toContainText("إنهاء الجلسة والعودة إلى 3D");
    await previewPage.screenshot({ path: shotPath("director-display-options", browserName) });
    await selector.getByRole("button", { name: "إنهاء الجلسة والعودة إلى 3D" }).click();
    await expect(selector).toContainText("العرض النشط: شخصية 3D محلية — Anam غير مشغّل");

    // Scenario B: paid_authorized
    await previewPage.goto("/campus/director/preview?anamScenario=paid_authorized", { waitUntil: "domcontentloaded" });
    await expect(selector).toBeVisible();
    await selector.getByRole("button", { name: /Anam — اشتراك قائم ومؤكد/ }).click();
    await selector.getByRole("checkbox").check();
    await selector.getByRole("button", { name: "بدء جلسة الصوت/الفيديو التجريبية" }).click();
    await expect(selector).toContainText("Anam مدفوع (محاكاة)");
    await selector.getByRole("button", { name: "إنهاء الجلسة والعودة إلى 3D" }).click();
    await expect(selector).toContainText("العرض النشط: شخصية 3D محلية — Anam غير مشغّل");

    // Scenario C: disabled_or_exhausted (no auto-upgrade to paid)
    await previewPage.goto("/campus/director/preview?anamScenario=disabled_or_exhausted", { waitUntil: "domcontentloaded" });
    await expect(selector).toContainText("لن يتم التحويل التلقائي إلى مدفوع");
    await expect(selector).toContainText("العرض النشط: شخصية 3D محلية — Anam غير مشغّل");

    // Scenario D: paid_unverified
    await previewPage.goto("/campus/director/preview?anamScenario=paid_unverified", { waitUntil: "domcontentloaded" });
    await expect(selector).toContainText("موافقة المالك/السقف غير مثبتة");
    await expect(selector).toContainText("العرض النشط: شخصية 3D محلية — Anam غير مشغّل");
  } finally {
    for (const ctx of contexts) await ctx.close();
    await db.campusDirectorBooking.deleteMany({ where: { ownerId: { in: localIds } } });
    await db.reopenAppeal.deleteMany({ where: { id: localAppeal } });
    await db.enrollment.deleteMany({ where: { programId: localProgram } });
    await db.program.deleteMany({ where: { id: localProgram } });
    await db.user.deleteMany({ where: { id: { in: localIds } } });
    await db.$disconnect();
  }
});
