import { expect, test, type Locator } from "@playwright/test";

// Serve a local build with WebGL. Only the visitor model is fault-injected.
test.use({ viewport: { width: 320, height: 568 }, hasTouch: true, isMobile: true });
const tapScene = (locator: Locator) => locator.tap({ timeout: 90_000 });
function assertLoopback(baseURL?: string) {
  const host = baseURL ? new URL(baseURL).hostname : "";
  if (!["localhost", "127.0.0.1"].includes(host)) throw new Error("Loopback only");
}

for (const failures of [1, 3]) {
  test(`visitor recovers from ${failures} failed requests without a page reload`, async ({ page, baseURL }) => {
    assertLoopback(baseURL);
    test.setTimeout(180_000);
    let attempts = 0;
    await page.route("**/man-suit.glb*", route => ++attempts <= failures
      ? route.fulfill({ status: 503, body: "offline" })
      : route.continue());
    await page.goto("/campus");
    const canvas = page.locator("main canvas").first();
    const visit = page.getByRole("button", { name: "ماذا تحتاج اليوم؟" });
    await expect(visit).toBeVisible({ timeout: 100_000 });
    const alert = page.getByRole("alert").filter({ hasText: "تعذّر عرض شخصيتك" });
    if (failures === 3) {
      await expect(canvas).toHaveAttribute("data-visitor", "hidden");
      expect(attempts).toBe(3);
      await tapScene(page.getByRole("button", { name: "المصعد ↕" }));
      const lift = page.getByRole("dialog", { name: "المصعد · اختر الطابق" });
      await expect(lift).toBeVisible();
      await tapScene(lift.getByRole("button", { name: "الأول · الشؤون الأكاديمية" }));
      await expect(canvas).toHaveAttribute("data-floor", "1", { timeout: 20_000 });
      await expect(canvas).toHaveAttribute("data-position", /^-?[0-9.]+,-?[0-9.]+$/);
      const original = await canvas.elementHandle();
      const position = await canvas.getAttribute("data-position");
      const bar = await alert.boundingBox();
      expect(bar!.y + bar!.height).toBeLessThanOrEqual((await visit.boundingBox())!.y);
      await tapScene(alert.getByRole("button", { name: "إعادة المحاولة" }));
      await expect(alert).toHaveCount(0, { timeout: 30_000 });
      expect(await canvas.evaluate((current, prior) => current === prior, original)).toBe(true);
      await expect(canvas).toHaveAttribute("data-floor", "1");
      await expect(canvas).toHaveAttribute("data-position", position!);
    }
    await expect(canvas).toHaveAttribute("data-visitor", "ready");
    await expect(alert).toHaveCount(0);
    expect(attempts).toBe(failures + 1);
  });
}

test("a stalled download times out without pinning the first frame", async ({ page, baseURL }) => {
  assertLoopback(baseURL);
  test.setTimeout(120_000);
  let attempts = 0;
  await page.route("**/man-suit.glb*", route => {
    // Do not send an HTTP error: leave the first network request unanswered.
    if (++attempts === 1) return;
    return route.continue();
  });
  await page.goto("/campus");
  await expect(page.locator("main canvas").first()).toHaveAttribute("data-visitor", "ready", { timeout: 90_000 });
  await expect(page.getByRole("button", { name: "ماذا تحتاج اليوم؟" })).toBeVisible();
  expect(attempts).toBe(2);
});

test("the scene uses one official seal and switches to the lightweight directory", async ({ page, baseURL }) => {
  assertLoopback(baseURL);
  test.setTimeout(120_000);
  await page.emulateMedia({ reducedMotion: "reduce" });
  let sealRequests = 0;
  page.on("request", request => { if (new URL(request.url()).pathname === "/aact-logo.png") sealRequests++; });
  await page.goto("/campus?source=qa");
  const canvas = page.locator("main canvas").first();
  await expect(canvas).toHaveAttribute("data-academy-seal", "ready", { timeout: 90_000 });
  expect(sealRequests).toBe(1);
  await tapScene(page.getByRole("button", { name: "العرض الخفيف" }));
  const directory = page.getByRole("heading", { name: "دليل مكاتب الأكاديمية" });
  await expect(directory).toBeFocused();
  await expect(page).toHaveURL(/\?source=qa#directory$/);
  await page.reload();
  await expect(directory).toBeVisible();
  await tapScene(page.getByRole("button", { name: "تشغيل التجوّل الثلاثي الأبعاد" }));
  await expect(page.getByRole("button", { name: "العرض الخفيف" })).toBeVisible({ timeout: 90_000 });
  await expect(page).toHaveURL(/\?source=qa$/);
});
