#!/usr/bin/env node
/**
 * Local-only campus weak-mobile performance & visual baseline script.
 * NOT wired into CI. Uses Chromium software WebGL (SwiftShader) emulation
 * with 390x844 mobile viewport, 4x CPU throttle, and Fast 3G network profile.
 * This is emulation — NOT real iPhone/Safari hardware measurement.
 *
 * Usage:
 *   node scripts/campus-perf-baseline.mjs --url http://127.0.0.1:3199 --out /tmp/campus-samples/before
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright";

function parseArgs(argv) {
  const args = { url: "http://127.0.0.1:3199", out: null, label: "run" };
  for (let i = 2; i < argv.length; i++) {
    if (argv[i] === "--url" && argv[i + 1]) args.url = argv[++i];
    else if (argv[i] === "--out" && argv[i + 1]) args.out = argv[++i];
    else if (argv[i] === "--label" && argv[i + 1]) args.label = argv[++i];
  }
  return args;
}

const args = parseArgs(process.argv);
if (args.out) mkdirSync(args.out, { recursive: true });

const FAST_3G = {
  offline: false,
  downloadThroughput: (1.6 * 1024 * 1024) / 8, // 1.6 Mbps
  uploadThroughput: (750 * 1024) / 8,          // 750 Kbps
  latency: 150,                                // 150 ms RTT
};

function summarizeRequests(entries, cutoffMs = Infinity) {
  const slice = entries.filter((e) => e.endMs <= cutoffMs);
  const urlCounts = new Map();
  let bytes = 0;
  for (const e of slice) {
    const key = e.path;
    urlCounts.set(key, (urlCounts.get(key) ?? 0) + 1);
    bytes += e.bytes;
  }
  let duplicateAssetRequests = 0;
  const duplicates = {};
  for (const [path, count] of urlCounts.entries()) {
    if (count > 1) {
      duplicateAssetRequests += count - 1;
      duplicates[path] = count;
    }
  }
  return {
    requests: slice.length,
    uniqueUrls: urlCounts.size,
    duplicateAssetRequests,
    duplicates,
    bytes,
    bytesKB: +(bytes / 1024).toFixed(1),
  };
}

async function readTelemetry(canvas) {
  return canvas.evaluate((el) => ({
    floor: el.dataset.floor ?? null,
    room: el.dataset.room ?? null,
    visitor: el.dataset.visitor ?? null,
    characters: el.dataset.characters ?? "",
    characterCount: (el.dataset.characters ?? "").split(",").filter(Boolean).length,
    drawCalls: el.dataset.drawCalls ? Number(el.dataset.drawCalls) : null,
    triangles: el.dataset.triangles ? Number(el.dataset.triangles) : null,
    pixelRatio: el.dataset.pixelRatio ? Number(el.dataset.pixelRatio) : null,
    activeMixers: el.dataset.activeMixers ? Number(el.dataset.activeMixers) : null,
    gpuGeometries: el.dataset.gpuGeometries ? Number(el.dataset.gpuGeometries) : null,
    gpuTextures: el.dataset.gpuTextures ? Number(el.dataset.gpuTextures) : null,
    zones: el.dataset.zones ?? null,
    webglContext: el.dataset.webglContext ?? null,
    speaker: el.dataset.speaker ?? "",
    position: el.dataset.position ?? null,
    camera: el.dataset.camera ?? null,
    cameraTarget: el.dataset.cameraTarget ?? null,
    academySeal: el.dataset.academySeal ?? null,
  }));
}

async function installRafPauseHook(context) {
  await context.addInitScript(() => {
    const nativeRaf = window.requestAnimationFrame.bind(window);
    let paused = false;
    const queued = [];
    window.__campusSetRafPaused = (next) => {
      paused = !!next;
      if (!paused) {
        const list = queued.splice(0, queued.length);
        for (const cb of list) nativeRaf(cb);
      }
    };
    window.requestAnimationFrame = (cb) => {
      if (paused) {
        queued.push(cb);
        return -queued.length;
      }
      return nativeRaf(cb);
    };
  });
}

async function waitFrames(page, count = 4) {
  await page.evaluate(
    (n) =>
      new Promise((resolve) => {
        let i = 0;
        const step = () => {
          if (++i >= n) resolve();
          else requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
      }),
    count,
  );
}

async function snap(page, cdp, name) {
  if (!args.out) return;
  await waitFrames(page, 2);
  await page.evaluate(() => window.__campusSetRafPaused?.(true));
  try {
    await page.waitForTimeout(100);
    const { data } = await cdp.send("Page.captureScreenshot", { format: "png" });
    writeFileSync(join(args.out, `${name}.png`), Buffer.from(data, "base64"));
  } finally {
    await page.evaluate(() => window.__campusSetRafPaused?.(false)).catch(() => {});
  }
}

async function mockSyntheticGuestApis(context) {
  await context.route("**/api/campus/**", (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith("/context")) {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ role: "GUEST", name: null, programs: [], cards: [] }),
      });
    }
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ tasks: [], items: [], counts: {} }),
    });
  });
}

async function run() {
  const browser = await chromium.launch({
    headless: true,
    args: [
      "--use-gl=angle",
      "--use-angle=swiftshader",
      "--enable-webgl",
      "--enable-unsafe-swiftshader",
      "--ignore-gpu-blocklist",
      "--disable-dev-shm-usage",
    ],
  });

  const report = {
    label: args.label,
    environment: {
      url: args.url,
      viewport: "390x844",
      deviceScaleFactor: 2,
      cpuThrottle: 4,
      network: "Fast 3G (1.6Mbps down / 750Kbps up / 150ms RTT)",
      rendererNote: "Headless Chromium SwiftShader software WebGL emulation — NOT real iPhone/Safari",
    },
    measuredAt: new Date().toISOString(),
  };
  const flushReport = () => {
    if (args.out) writeFileSync(join(args.out, "metrics.json"), JSON.stringify(report, null, 2));
  };

  try {
    // ---------------------------------------------------------------
    // Pass 0: Crisp loading overlay sample (unthrottled CPU)
    // ---------------------------------------------------------------
    if (args.out) {
      const loadCtx = await browser.newContext({
        viewport: { width: 390, height: 844 },
        deviceScaleFactor: 2,
        isMobile: true,
        hasTouch: true,
      });
      await mockSyntheticGuestApis(loadCtx);
      const loadPage = await loadCtx.newPage();
      let holdDone = false;
      await loadPage.route("**/man-suit.glb*", async (route) => {
        if (!holdDone) {
          holdDone = true;
          await new Promise((r) => setTimeout(r, 1500));
        }
        return route.continue().catch(() => {});
      });
      await loadPage.goto(`${args.url}/campus`, { waitUntil: "domcontentloaded" });
      try {
        await loadPage.waitForSelector('[role="progressbar"]', { timeout: 10_000 });
        await loadPage.screenshot({ path: join(args.out, "01-loading.png"), fullPage: false, animations: "disabled", timeout: 45_000 });
      } catch {
        // Skip if loading finished immediately
      }
      await loadCtx.close();
    }

    // ---------------------------------------------------------------
    // Pass 1: Cold weak-mobile load, timing, floor switch (4x CPU + Fast 3G)
    // ---------------------------------------------------------------
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      deviceScaleFactor: 2,
      isMobile: true,
      hasTouch: true,
    });
    await mockSyntheticGuestApis(context);
    await installRafPauseHook(context);
    const page = await context.newPage();
    page.setDefaultTimeout(120_000);

    const cdp = await context.newCDPSession(page);
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
    await cdp.send("Network.enable");
    await cdp.send("Network.setCacheDisabled", { cacheDisabled: true });
    await cdp.send("Network.emulateNetworkConditions", FAST_3G);

    const navStart = Date.now();
    const assets = [];
    const reqStarts = new Map();
    const errors = [];

    page.on("pageerror", (err) => errors.push(`pageerror: ${err.message}`));
    page.on("console", (msg) => {
      if (msg.type() === "error") errors.push(`console.error: ${msg.text()}`);
    });

    cdp.on("Network.requestWillBeSent", (ev) => {
      if (ev.request.url.includes("/campus/")) {
        reqStarts.set(ev.requestId, { url: ev.request.url, startMs: Date.now() - navStart });
      }
    });
    cdp.on("Network.responseReceived", (ev) => {
      const rec = reqStarts.get(ev.requestId);
      if (rec) {
        rec.status = ev.response.status;
        rec.contentLength = Number(ev.response.headers["content-length"] ?? ev.response.headers["Content-Length"] ?? 0);
      }
    });
    cdp.on("Network.loadingFinished", (ev) => {
      const rec = reqStarts.get(ev.requestId);
      if (!rec) return;
      const u = new URL(rec.url);
      assets.push({
        path: u.pathname,
        query: u.search,
        status: rec.status ?? 0,
        bytes: ev.encodedDataLength || rec.contentLength || 0,
        startMs: rec.startMs,
        endMs: Date.now() - navStart,
      });
      reqStarts.delete(ev.requestId);
    });

    await page.goto(`${args.url}/campus`, { waitUntil: "domcontentloaded" });

    const canvas = page.locator("main canvas").first();
    await canvas.waitFor({ state: "attached", timeout: 120_000 });

    let firstCharacterMs = null;
    let lobbyCharactersMs = null;
    let allCoreCharactersMs = null;
    let msToReady = null;
    let beforeInteractive = null;

    const visitBtn = page.getByRole("button", { name: "ماذا تحتاج اليوم؟" });
    const deadline = Date.now() + 240_000;
    while (Date.now() < deadline) {
      const elapsed = Date.now() - navStart;
      const t = await readTelemetry(canvas).catch(() => null);
      if (t) {
        const ids = t.characters.split(",").filter(Boolean);
        if (firstCharacterMs === null && (t.visitor === "ready" || ids.length > 0)) {
          firstCharacterMs = elapsed;
        }
        if (lobbyCharactersMs === null && ids.includes("visitor") && ids.includes("reception")) {
          lobbyCharactersMs = elapsed;
        }
        if (allCoreCharactersMs === null && ids.includes("visitor") && ids.includes("reception") && ids.includes("research")) {
          allCoreCharactersMs = elapsed;
        }
      }
      if (msToReady === null && (await visitBtn.isVisible().catch(() => false))) {
        msToReady = elapsed;
        beforeInteractive = {
          msToReady,
          ...summarizeRequests(assets, msToReady),
        };
      }
      if (msToReady !== null && allCoreCharactersMs !== null) break;
      await page.waitForTimeout(150);
    }

    // Settle to let background deferred staff / furniture complete
    await page.waitForTimeout(4_000);
    await waitFrames(page, 6);

    const floor0Telemetry = await readTelemetry(canvas);
    const totalSettled = summarizeRequests(assets);

    // Measure floor switch: Ground -> Floor 1 via lift dialog (still under 4x CPU)
    const liftStart = Date.now();
    await page.getByRole("button", { name: /^المصعد ↕$/ }).tap();
    await page.getByRole("dialog").waitFor({ state: "visible", timeout: 20_000 });
    await page.getByRole("dialog").getByRole("button", { name: /الأول/ }).tap();
    await page.waitForFunction(
      () => document.querySelector("main canvas")?.dataset.floor === "1",
      null,
      { timeout: 30_000 },
    );
    await waitFrames(page, 4);
    const groundToFloor1Ms = Date.now() - liftStart;
    const floor1Telemetry = await readTelemetry(canvas);

    // Measure floor switch: Floor 1 -> Ground via lift dialog
    const downStart = Date.now();
    await page.getByRole("button", { name: /^المصعد ↕$/ }).tap();
    await page.getByRole("dialog").waitFor({ state: "visible", timeout: 20_000 });
    await page.getByRole("dialog").getByRole("button", { name: /الأرضي/ }).tap();
    await page.waitForFunction(
      () => document.querySelector("main canvas")?.dataset.floor === "0",
      null,
      { timeout: 30_000 },
    );
    await waitFrames(page, 4);
    const floor1ToGroundMs = Date.now() - downStart;

    // Drop CPU/network throttle before capturing visual samples across both floors
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });
    await cdp.send("Network.emulateNetworkConditions", {
      offline: false,
      downloadThroughput: -1,
      uploadThroughput: -1,
      latency: 0,
    });

    const nightLoadedBeforeToggle = assets.some((a) => a.path.includes("garden-night"));
    report.coldLoad = {
      msToReady,
      firstCharacterMs,
      lobbyCharactersMs,
      allCoreCharactersMs,
      beforeInteractive,
      totalSettled,
      nightTextureLoadedOnDayInit: nightLoadedBeforeToggle,
      floorSwitch: {
        groundToFloor1Ms,
        floor1ToGroundMs,
      },
      telemetry: {
        floor0Lobby: floor0Telemetry,
        floor1Corridor: floor1Telemetry,
      },
      officeSamples: [],
      assetsBreakdown: assets.map((a) => ({ path: a.path, status: a.status, bytes: a.bytes, startMs: a.startMs, endMs: a.endMs })),
      errors,
    };
    flushReport();

    await snap(page, cdp, "02-ground-lobby");

    // Switch to Floor 1 for upper corridor sample
    await page.getByRole("button", { name: /^المصعد ↕$/ }).tap();
    await page.getByRole("dialog").waitFor({ state: "visible", timeout: 20_000 });
    await page.getByRole("dialog").getByRole("button", { name: /الأول/ }).tap();
    await page.waitForFunction(
      () => document.querySelector("main canvas")?.dataset.floor === "1",
      null,
      { timeout: 30_000 },
    );
    await snap(page, cdp, "03-upper-corridor");

    async function visitDeskViaMap(label, floorTab, roleName, file) {
      await page.getByRole("button", { name: "الخريطة", exact: true }).tap();
      const mapDialog = page.locator("dialog#campus-map");
      await mapDialog.waitFor({ state: "visible", timeout: 15_000 });
      if (floorTab) {
        await mapDialog.getByRole("button", { name: floorTab, exact: true }).tap();
      }
      await mapDialog.getByRole("button", { name: `حدّد على الخريطة · ${roleName}`, exact: true }).tap();
      await mapDialog.getByRole("button", { name: "انتقل الآن", exact: true }).tap();
      await page.waitForTimeout(250);
      await waitFrames(page, 1);
      const t = await readTelemetry(canvas).catch(() => null);
      await snap(page, cdp, file);
      const closeBtn = page.getByRole("button", { name: /إغلاق والعودة للمشي/ });
      if (await closeBtn.isVisible().catch(() => false)) {
        await closeBtn.tap();
        await page.waitForTimeout(200);
      }
      return { label, floor: t?.floor ?? null, speaker: t?.speaker ?? null, drawCalls: t?.drawCalls ?? null, triangles: t?.triangles ?? null };
    }

    const officeSamples = [];
    // Ground floor offices
    officeSamples.push(await visitDeskViaMap("reception", "الأرضي", "مسؤولة الاستقبال", "04-g0-reception"));
    officeSamples.push(await visitDeskViaMap("admissions", "الأرضي", "مسؤولة القبول والتسجيل", "05-g0-admissions"));
    officeSamples.push(await visitDeskViaMap("finance", "الأرضي", "مسؤولة الدفع والمنح", "06-g0-finance"));
    officeSamples.push(await visitDeskViaMap("supervisor", "الأرضي", "المشرفة الأكاديمية", "07-g0-supervisors"));
    officeSamples.push(await visitDeskViaMap("exams-g0", "الأرضي", "مسؤولة الامتحانات والالتماسات", "08-g0-exams"));
    officeSamples.push(await visitDeskViaMap("admin", "الأرضي", "مسؤولة الإدارة", "09-g0-administration"));
    officeSamples.push(await visitDeskViaMap("support", "الأرضي", "مسؤولة الدعم الفني", "10-g0-support"));
    // Upper floor offices
    officeSamples.push(await visitDeskViaMap("advisor", "الأول", "مكتب مشرف البرنامج", "11-f1-advisor"));
    officeSamples.push(await visitDeskViaMap("lecturer", "الأول", "مكتب المحاضِرة", "12-f1-lecturer"));
    officeSamples.push(await visitDeskViaMap("faculty-exams", "الأول", "الامتحانات والالتماسات", "13-f1-exams"));
    officeSamples.push(await visitDeskViaMap("research", "الأول", "مسؤولة البحوث والشهادات", "14-f1-research"));

    report.coldLoad.officeSamples = officeSamples;
    flushReport();

    await context.close();

    // ---------------------------------------------------------------
    // Pass 2: Failure & recovery probe (single 503 on woman-suit.glb)
    // ---------------------------------------------------------------
    const failCtx = await browser.newContext({
      viewport: { width: 390, height: 844 },
      deviceScaleFactor: 2,
      isMobile: true,
      hasTouch: true,
    });
    await mockSyntheticGuestApis(failCtx);
    await installRafPauseHook(failCtx);
    const failPage = await failCtx.newPage();
    const failCdp = await failCtx.newCDPSession(failPage);
    failPage.setDefaultTimeout(120_000);
    let womanSuitAttempts = 0;
    await failPage.route("**/woman-suit.glb*", (route) => {
      womanSuitAttempts++;
      if (womanSuitAttempts === 1) return route.fulfill({ status: 503, body: "simulated offline" });
      return route.continue();
    });
    await failPage.goto(`${args.url}/campus`, { waitUntil: "domcontentloaded" });
    await failPage.getByRole("button", { name: "ماذا تحتاج اليوم؟" }).waitFor({ state: "visible", timeout: 120_000 });
    const failCanvas = failPage.locator("main canvas").first();
    await failPage.waitForFunction(
      () => (document.querySelector("main canvas")?.dataset.characters ?? "").includes("research"),
      null,
      { timeout: 60_000 },
    );
    const retryProbe = {
      injected503On: "woman-suit.glb",
      attempts: womanSuitAttempts,
      recoveredWithoutReload: true,
      characters: await failCanvas.getAttribute("data-characters"),
    };
    await snap(failPage, failCdp, "15-after-asset-retry");
    await failCtx.close();

    report.resilience = { retryProbe };
    flushReport();

    // ---------------------------------------------------------------
    // Pass 3: WebGL context-loss fallback & fresh retry probe
    // ---------------------------------------------------------------
    const glCtx = await browser.newContext({
      viewport: { width: 390, height: 844 },
      deviceScaleFactor: 2,
      isMobile: true,
      hasTouch: true,
    });
    await mockSyntheticGuestApis(glCtx);
    await installRafPauseHook(glCtx);
    const glPage = await glCtx.newPage();
    const glCdp = await glCtx.newCDPSession(glPage);
    glPage.setDefaultTimeout(120_000);
    await glPage.goto(`${args.url}/campus`, { waitUntil: "domcontentloaded" });
    await glPage.getByRole("button", { name: "ماذا تحتاج اليوم؟" }).waitFor({ state: "visible", timeout: 120_000 });
    await glPage.evaluate(() => {
      const c = document.querySelector("main canvas");
      if (c) c.dispatchEvent(new Event("webglcontextlost", { cancelable: true }));
    });
    const retryBtn = glPage.getByRole("button", { name: /إعادة تشغيل التجوّل|تشغيل التجوّل الثلاثي الأبعاد/ });
    await retryBtn.waitFor({ state: "visible", timeout: 20_000 });
    await snap(glPage, glCdp, "16-webgl-lost-fallback");
    await retryBtn.tap();
    await glPage.getByRole("button", { name: "ماذا تحتاج اليوم؟" }).waitFor({ state: "visible", timeout: 120_000 });
    await waitFrames(glPage, 3);
    const glCanvas = glPage.locator("main canvas").first();
    const webglRecoveryProbe = {
      fallbackShown: true,
      recoveredOnRetry: true,
      telemetryAfterRetry: await readTelemetry(glCanvas),
    };
    await snap(glPage, glCdp, "17-webgl-recovered");
    await glCtx.close();

    report.resilience = { retryProbe, webglRecoveryProbe };
    flushReport();
  } finally {
    await browser.close();
  }

  console.log(JSON.stringify(report, null, 2));
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
