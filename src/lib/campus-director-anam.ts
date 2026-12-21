export type DirectorDisplayMode = "local_3d" | "anam_free" | "anam_paid";
export type AnamMockScenario =
  | "free_available"
  | "paid_authorized"
  | "disabled_or_exhausted"
  | "paid_unverified";

export const ANAM_MOCK_SCENARIOS: readonly AnamMockScenario[] = [
  "free_available",
  "paid_authorized",
  "disabled_or_exhausted",
  "paid_unverified",
] as const;

export const DIRECTOR_DISPLAY_DEFAULT_TTL_SECONDS = 180;
export const DIRECTOR_DISPLAY_MIN_TTL_SECONDS = 60;
export const DIRECTOR_DISPLAY_MAX_TTL_SECONDS = 300;
export const DIRECTOR_SYNTHETIC_PERSONA_KEY = "director-representative-synthetic";

export const HUMAN_VS_DIGITAL_NOTICE =
  "المقابلة الكتابية تجري مع المراجع البشري المعيّن فقط. خيارات العرض أدناه تخص الواجهة الرقمية التمثيلية وحدها، ولا ترسل بيانات القضية أو التسجيلات أو الأسماء الحقيقية لأي مزوّد خارجي.";

export interface DirectorDisplayOption {
  id: DirectorDisplayMode;
  label: string;
  description: string;
  isAnam: boolean;
  available: boolean;
  isDefault: boolean;
  ownerReason: string | null;
  userReason: string | null;
  simulated: boolean;
  requiresConsent: boolean;
  maxSessionSeconds: number | null;
  autoUpgradeDisabled: true;
}

export interface DirectorDisplayEnv {
  VERCEL_ENV?: string;
  NODE_ENV?: string;
  ANAM_API_KEY?: string;
  ANAM_PLAN_TIER?: string;
  ANAM_FREE_AVAILABLE?: string;
  ANAM_FREE_REMAINING_SECONDS?: string;
  ANAM_PAID_SUBSCRIPTION_CONFIRMED?: string;
  ANAM_PAID_VIDEO_API_INCLUDED?: string;
  ANAM_OWNER_PAID_APPROVED?: string;
  ANAM_OWNER_MONTHLY_CAP?: string;
  ANAM_OWNER_MONTHLY_USED?: string;
  ANAM_LIVE_EXTERNAL_AUTHORIZED?: string;
  ANAM_MOCK_SCENARIO?: string;
}

export interface SanitizedAnamPayload {
  personaKey: typeof DIRECTOR_SYNTHETIC_PERSONA_KEY;
  ttlSeconds: number;
  syntheticOnly: true;
  mode: "anam_free" | "anam_paid";
}

export interface DirectorDisplaySession {
  id: string;
  actorId: string;
  mode: "anam_free" | "anam_paid";
  bookingId: string | null;
  preview: boolean;
  simulated: boolean;
  personaKey: typeof DIRECTOR_SYNTHETIC_PERSONA_KEY;
  startedAt: string;
  expiresAt: string;
  ttlSeconds: number;
  consentRecorded: true;
  endedAt: string | null;
}

export interface DirectorDisplayEvaluation {
  defaultMode: "local_3d";
  options: DirectorDisplayOption[];
  simulated: boolean;
  mockScenario: AnamMockScenario | null;
  humanVsDigitalNotice: string;
}

export function isAnamMockScenario(value: unknown): value is AnamMockScenario {
  return typeof value === "string" && (ANAM_MOCK_SCENARIOS as readonly string[]).includes(value);
}

export function clampSessionTtl(ttlSeconds?: number): number {
  if (typeof ttlSeconds !== "number" || !Number.isFinite(ttlSeconds)) {
    return DIRECTOR_DISPLAY_DEFAULT_TTL_SECONDS;
  }
  return Math.max(
    DIRECTOR_DISPLAY_MIN_TTL_SECONDS,
    Math.min(DIRECTOR_DISPLAY_MAX_TTL_SECONDS, Math.trunc(ttlSeconds)),
  );
}

function parseNonNegativeNumber(raw: string | undefined): number {
  if (!raw) return 0;
  const value = Number(raw.trim());
  return Number.isFinite(value) && value >= 0 ? value : 0;
}

function allowsMockScenario(env: DirectorDisplayEnv): boolean {
  if (env.VERCEL_ENV === "production") return false;
  return env.VERCEL_ENV === "preview" || env.NODE_ENV === "test";
}

/**
 * Resolve effective display options strictly on the server.
 * Never reads/exposes key values — checks presence only.
 * Never switches automatically from free tier to paid tier.
 */
export function evaluateDirectorDisplayOptions(
  env: DirectorDisplayEnv,
  input?: { mockScenario?: AnamMockScenario | string | null },
): DirectorDisplayEvaluation {
  const canMock = allowsMockScenario(env);
  const candidate = input?.mockScenario ?? env.ANAM_MOCK_SCENARIO ?? null;
  const mockScenario = canMock && isAnamMockScenario(candidate) ? candidate : null;
  const simulated = mockScenario !== null;

  const hasApiKey = Boolean(env.ANAM_API_KEY && env.ANAM_API_KEY.trim().length > 0);
  const liveAuthorized = env.ANAM_LIVE_EXTERNAL_AUTHORIZED === "true";

  const localOption: DirectorDisplayOption = {
    id: "local_3d",
    label: "شخصية 3D محلية (الافتراضية)",
    description:
      "عرض محلي ثلاثي الأبعاد داخل الأكاديمية دون أي مزوّد فيديو خارجي. اختيار هذا الوضع لا يعني تشغيل Anam.",
    isAnam: false,
    available: true,
    isDefault: true,
    ownerReason: null,
    userReason: null,
    simulated: false,
    requiresConsent: false,
    maxSessionSeconds: null,
    autoUpgradeDisabled: true,
  };

  // --- Option (b): Anam Free Tier ---
  let freeAvailable = false;
  let freeOwnerReason: string | null = null;
  let freeUserReason: string | null = null;

  if (mockScenario === "free_available") {
    freeAvailable = true;
  } else if (mockScenario === "disabled_or_exhausted") {
    freeAvailable = false;
    freeOwnerReason = "محاكاة: خدمة Anam معطّلة أو انتهت حصة الباقة المجانية. لن يتم التحويل التلقائي إلى مدفوع.";
    freeUserReason = "خيار Anam المجاني غير متاح حاليًا. يبقى العرض المحلي 3D متاحًا دون أي تكلفة.";
  } else if (mockScenario === "paid_authorized" || mockScenario === "paid_unverified") {
    freeAvailable = false;
    freeOwnerReason = "محاكاة: الباقة المجانية غير مفعّلة في هذا السيناريو.";
    freeUserReason = "خيار Anam المجاني غير متاح حاليًا. يبقى العرض المحلي 3D متاحًا.";
  } else {
    const missing: string[] = [];
    if (!hasApiKey) missing.push("مفتاح الخادم ANAM_API_KEY غير مضبوط");
    if (env.ANAM_FREE_AVAILABLE !== "true") missing.push("توفر الباقة المجانية غير مؤكد للحساب");
    const freeSeconds = parseNonNegativeNumber(env.ANAM_FREE_REMAINING_SECONDS);
    if (freeSeconds <= 0) missing.push("حصة الدقائق المجانية منتهية أو غير مثبتة");
    if (!liveAuthorized) missing.push("إذن التجربة الخارجية الحية المنفصل غير مفعّل");
    if (missing.length === 0) {
      freeAvailable = true;
    } else {
      freeOwnerReason = `غير مفعّل: ${missing.join("، ")}. لا يوجد تحويل تلقائي إلى مدفوع.`;
      freeUserReason = "خيار Anam المجاني غير متاح حاليًا. يبقى العرض المحلي 3D متاحًا.";
    }
  }

  const freeOption: DirectorDisplayOption = {
    id: "anam_free",
    label: "Anam — الباقة المجانية فقط",
    description:
      "تجربة فيديو اصطناعية مقيدة زمنيًا ضمن الحصة المجانية المتاحة فقط، دون اشتراك جديد أو تحويل تلقائي إلى مدفوع.",
    isAnam: true,
    available: freeAvailable,
    isDefault: false,
    ownerReason: freeOwnerReason,
    userReason: freeUserReason,
    simulated,
    requiresConsent: true,
    maxSessionSeconds: DIRECTOR_DISPLAY_DEFAULT_TTL_SECONDS,
    autoUpgradeDisabled: true,
  };

  // --- Option (c): Anam Existing Confirmed Paid Subscription ---
  let paidAvailable = false;
  let paidOwnerReason: string | null = null;
  let paidUserReason: string | null = null;

  if (mockScenario === "paid_authorized") {
    paidAvailable = true;
  } else if (mockScenario === "disabled_or_exhausted") {
    paidAvailable = false;
    paidOwnerReason = "محاكاة: الخدمة معطّلة أو استُنفد السقف الشهري. تم منع أي صرف تلقائي.";
    paidUserReason = "الخيار المدفوع غير مفعّل حاليًا. يبقى العرض المحلي 3D متاحًا.";
  } else if (mockScenario === "paid_unverified") {
    paidAvailable = false;
    paidOwnerReason =
      "محاكاة: الاشتراك المدفوع أو شمول واجهة الفيديو أو موافقة المالك/السقف غير مثبتة.";
    paidUserReason = "الخيار المدفوع غير مفعّل حاليًا. يبقى العرض المحلي 3D متاحًا.";
  } else if (mockScenario === "free_available") {
    paidAvailable = false;
    paidOwnerReason = "محاكاة: لم يُثبت تصريح تشغيل اشتراك مدفوع؛ المتاح المجاني فقط.";
    paidUserReason = "الخيار المدفوع غير مفعّل حاليًا. يمكنك استخدام المجاني أو 3D المحلي.";
  } else {
    const missing: string[] = [];
    if (!hasApiKey) missing.push("مفتاح الخادم ANAM_API_KEY غير مضبوط");
    if (env.ANAM_PLAN_TIER !== "paid") missing.push("نوع الخطة ليس paid");
    if (env.ANAM_PAID_SUBSCRIPTION_CONFIRMED !== "true") missing.push("الاشتراك القائم غير مؤكد");
    if (env.ANAM_PAID_VIDEO_API_INCLUDED !== "true") missing.push("شمول واجهة الفيديو غير مؤكد");
    if (env.ANAM_OWNER_PAID_APPROVED !== "true") missing.push("موافقة المالك على التشغيل المدفوع غير مسجّلة");
    const cap = parseNonNegativeNumber(env.ANAM_OWNER_MONTHLY_CAP);
    const used = parseNonNegativeNumber(env.ANAM_OWNER_MONTHLY_USED);
    if (cap <= 0) missing.push("السقف الشهري للمالك غير محدد");
    else if (used >= cap) missing.push("السقف الشهري للمالك مستنفد");
    if (!liveAuthorized) missing.push("إذن التجربة الخارجية الحية المنفصل غير مفعّل");
    if (missing.length === 0) {
      paidAvailable = true;
    } else {
      paidOwnerReason = `غير مفعّل: ${missing.join("، ")}. لن يُنشأ اشتراك جديد أو صرف تلقائي.`;
      paidUserReason = "الخيار المدفوع غير مفعّل حاليًا. يبقى العرض المحلي 3D متاحًا.";
    }
  }

  const paidOption: DirectorDisplayOption = {
    id: "anam_paid",
    label: "Anam — اشتراك قائم ومؤكد",
    description:
      "يعمل فقط باشتراك قائم يشمل واجهة الفيديو مع موافقة صريحة من المالك وسقف شهري محدّد. لا اشتراك جديد تلقائيًا.",
    isAnam: true,
    available: paidAvailable,
    isDefault: false,
    ownerReason: paidOwnerReason,
    userReason: paidUserReason,
    simulated,
    requiresConsent: true,
    maxSessionSeconds: DIRECTOR_DISPLAY_DEFAULT_TTL_SECONDS,
    autoUpgradeDisabled: true,
  };

  return {
    defaultMode: "local_3d",
    options: [localOption, freeOption, paidOption],
    simulated,
    mockScenario,
    humanVsDigitalNotice: HUMAN_VS_DIGITAL_NOTICE,
  };
}

/**
 * Strict outbound allowlist for any Anam session creation request.
 * Guarantees zero case details, recordings, or real user names leave the Academy.
 */
export function buildSanitizedAnamPayload(input: {
  mode: "anam_free" | "anam_paid";
  ttlSeconds?: number;
  [extra: string]: unknown;
}): SanitizedAnamPayload {
  const mode = input.mode;
  if (mode !== "anam_free" && mode !== "anam_paid") {
    throw new Error("ANAM_INVALID_MODE");
  }
  return {
    personaKey: DIRECTOR_SYNTHETIC_PERSONA_KEY,
    ttlSeconds: clampSessionTtl(input.ttlSeconds),
    syntheticOnly: true,
    mode,
  };
}

const activeSessions = new Map<string, DirectorDisplaySession>();

function sweepExpired(nowMs: number) {
  for (const [id, session] of activeSessions.entries()) {
    if (session.endedAt || Date.parse(session.expiresAt) <= nowMs) {
      activeSessions.delete(id);
    }
  }
}

export function createDirectorDisplaySession(input: {
  actorId: string;
  mode: "anam_free" | "anam_paid";
  bookingId: string | null;
  preview: boolean;
  simulated: boolean;
  ttlSeconds?: number;
  now?: Date;
}): DirectorDisplaySession {
  const now = input.now ?? new Date();
  const nowMs = now.getTime();
  sweepExpired(nowMs);

  // Close any prior active session owned by the same actor so sessions never stack.
  for (const [id, session] of activeSessions.entries()) {
    if (session.actorId === input.actorId) {
      activeSessions.delete(id);
    }
  }

  const sanitized = buildSanitizedAnamPayload({ mode: input.mode, ttlSeconds: input.ttlSeconds });
  const id = `dir_disp_${crypto.randomUUID()}`;
  const session: DirectorDisplaySession = {
    id,
    actorId: input.actorId,
    mode: sanitized.mode,
    bookingId: input.bookingId,
    preview: input.preview,
    simulated: input.simulated,
    personaKey: sanitized.personaKey,
    startedAt: new Date(nowMs).toISOString(),
    expiresAt: new Date(nowMs + sanitized.ttlSeconds * 1000).toISOString(),
    ttlSeconds: sanitized.ttlSeconds,
    consentRecorded: true,
    endedAt: null,
  };
  activeSessions.set(id, session);
  return session;
}

export function getActiveDirectorDisplaySession(actorId: string, now = new Date()): DirectorDisplaySession | null {
  sweepExpired(now.getTime());
  for (const session of activeSessions.values()) {
    if (session.actorId === actorId && !session.endedAt && Date.parse(session.expiresAt) > now.getTime()) {
      return session;
    }
  }
  return null;
}

export function endDirectorDisplaySession(actorId: string, sessionId?: string | null, now = new Date()): boolean {
  sweepExpired(now.getTime());
  let ended = false;
  for (const [id, session] of activeSessions.entries()) {
    if (session.actorId !== actorId) continue;
    if (sessionId && id !== sessionId) continue;
    activeSessions.delete(id);
    ended = true;
  }
  return ended;
}

export function clearDirectorDisplaySessionsForTest() {
  activeSessions.clear();
}
