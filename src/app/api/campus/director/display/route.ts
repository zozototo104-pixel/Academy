import { NextRequest, NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { campusRateLimitResponse } from "@/lib/campus-rate-limit";
import { directorPreviewEnabled } from "@/lib/campus-director-eligibility";
import {
  buildSanitizedAnamPayload,
  createDirectorDisplaySession,
  endDirectorDisplaySession,
  evaluateDirectorDisplayOptions,
  getActiveDirectorDisplaySession,
  isAnamMockScenario,
} from "@/lib/campus-director-anam";

export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "private, no-store", Vary: "Cookie, Authorization" };
const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers });

function previewGate() {
  return directorPreviewEnabled({
    VERCEL_ENV: process.env.VERCEL_ENV,
    AACT_CAMPUS_DIRECTOR_QA: process.env.AACT_CAMPUS_DIRECTOR_QA,
  });
}

function resolveScenario(value: unknown) {
  if (process.env.VERCEL_ENV === "production") return null;
  if (process.env.VERCEL_ENV !== "preview" && process.env.NODE_ENV !== "test") return null;
  return isAnamMockScenario(value) ? value : null;
}

export async function GET(request: NextRequest) {
  if (!previewGate()) return json({ code: "DIRECTOR_DISABLED" }, 404);
  try {
    const actor = await getCurrentUser();
    if (!actor) return json({ code: "SIGN_IN_REQUIRED" }, 401);
    if (actor.status !== "ACTIVE") return json({ code: "DIRECTOR_SCOPE_UNAVAILABLE" }, 403);

    const scenarioParam = request.nextUrl.searchParams.get("scenario");
    const mockScenario = resolveScenario(scenarioParam);
    const evaluation = evaluateDirectorDisplayOptions(process.env, { mockScenario });
    const activeSession = getActiveDirectorDisplaySession(actor.id);

    // Strip internal actorId from response; never expose API keys or raw env vars.
    // Restrict ownerReason (env var names and budget status) to ADMIN only.
    const isAdmin = actor.role === "ADMIN";
    return json({
      defaultMode: evaluation.defaultMode,
      options: evaluation.options.map((option) => ({
        ...option,
        ownerReason: isAdmin ? option.ownerReason : null,
      })),
      simulated: evaluation.simulated,
      mockScenario: evaluation.mockScenario,
      humanVsDigitalNotice: evaluation.humanVsDigitalNotice,
      activeSession: activeSession
        ? {
            id: activeSession.id,
            mode: activeSession.mode,
            simulated: activeSession.simulated,
            startedAt: activeSession.startedAt,
            expiresAt: activeSession.expiresAt,
            ttlSeconds: activeSession.ttlSeconds,
            personaKey: activeSession.personaKey,
          }
        : null,
    });
  } catch {
    return json({ code: "DIRECTOR_DISPLAY_UNAVAILABLE" }, 503);
  }
}

export async function POST(request: NextRequest) {
  if (!previewGate()) return json({ code: "DIRECTOR_DISABLED" }, 404);
  try {
    const actor = await getCurrentUser();
    if (!actor) return json({ code: "SIGN_IN_REQUIRED" }, 401);
    if (actor.status !== "ACTIVE") return json({ code: "DIRECTOR_SCOPE_UNAVAILABLE" }, 403);

    const limited = await campusRateLimitResponse(request, "office", headers, "director-display:" + actor.id);
    if (limited) return limited;

    if (!/^application\/json(?:;|$)/i.test(request.headers.get("content-type") ?? "")) {
      return json({ code: "DIRECTOR_JSON_REQUIRED" }, 415);
    }

    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    if (!body || typeof body !== "object") {
      return json({ code: "DIRECTOR_INVALID_REQUEST" }, 400);
    }

    const action = body.action;
    if (action === "end") {
      const sessionId = typeof body.sessionId === "string" ? body.sessionId : null;
      const ended = endDirectorDisplaySession(actor.id, sessionId);
      return json({ ended, fallbackMode: "local_3d" });
    }

    if (action !== "start") {
      return json({ code: "DIRECTOR_INVALID_REQUEST" }, 400);
    }

    if (body.consent !== true) {
      return json({
        code: "ANAM_CONSENT_REQUIRED",
        reason: "يتطلب بدء الصوت أو الفيديو موافقة صريحة من المستخدم قبل إنشاء الجلسة.",
      }, 400);
    }

    const mode = body.mode;
    if (mode !== "anam_free" && mode !== "anam_paid") {
      return json({ code: "ANAM_INVALID_MODE", reason: "وضع العرض المطلوب غير صالح." }, 400);
    }

    const previewMode = body.preview === true;
    const bookingId =
      typeof body.bookingId === "string" && /^[a-zA-Z0-9_-]{1,128}$/.test(body.bookingId)
        ? body.bookingId
        : null;

    if (previewMode) {
      if (actor.role !== "ADMIN") {
        return json({ code: "DIRECTOR_SCOPE_UNAVAILABLE" }, 403);
      }
    } else if (bookingId) {
      const now = new Date();
      // Read-only ownership & live session verification; never mutates booking records.
      const booking = await db.campusDirectorBooking.findFirst({
        where: {
          id: bookingId,
          ownerId: actor.id,
          state: "IN_SESSION",
          endsAt: { gt: now },
        },
        select: { id: true },
      });
      if (!booking) {
        return json({ code: "DIRECTOR_BOOKING_NOT_ACTIVE" }, 403);
      }
    } else {
      return json({ code: "DIRECTOR_BOOKING_REQUIRED" }, 400);
    }

    const mockScenario = resolveScenario(body.scenario);
    const evaluation = evaluateDirectorDisplayOptions(process.env, { mockScenario });
    const chosen = evaluation.options.find((item) => item.id === mode);

    if (!chosen || !chosen.available) {
      const reason =
        actor.role === "ADMIN"
          ? (chosen?.ownerReason ?? chosen?.userReason ?? "خيار العرض المطلوب غير متاح.")
          : (chosen?.userReason ?? "خيار العرض المطلوب غير متاح.");
      return json({
        code: "ANAM_MODE_UNAVAILABLE",
        reason,
        fallbackMode: "local_3d",
      }, 409);
    }

    // Live external calls are blocked unless explicitly enabled by separate authorization.
    if (!evaluation.simulated) {
      return json({
        code: "ANAM_LIVE_EXTERNAL_AUTH_REQUIRED",
        reason: "التشغيل الخارجي الحي مع Anam يتطلب إذنًا منفصلًا بعد التحقق. يبقى العرض المحلي 3D متاحًا.",
        fallbackMode: "local_3d",
      }, 409);
    }

    // Sanitize outbound descriptor strictly — guarantees zero PII/case fields ever enter session state.
    const outbound = buildSanitizedAnamPayload({ mode, ttlSeconds: chosen.maxSessionSeconds ?? undefined });
    const session = createDirectorDisplaySession({
      actorId: actor.id,
      mode: outbound.mode,
      bookingId,
      preview: previewMode,
      simulated: true,
      ttlSeconds: outbound.ttlSeconds,
    });

    return json({
      session: {
        id: session.id,
        mode: session.mode,
        simulated: session.simulated,
        startedAt: session.startedAt,
        expiresAt: session.expiresAt,
        ttlSeconds: session.ttlSeconds,
        personaKey: session.personaKey,
      },
      outboundDescriptor: outbound,
    }, 201);
  } catch {
    return json({ code: "DIRECTOR_DISPLAY_UNAVAILABLE" }, 503);
  }
}
