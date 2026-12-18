/**
 * AACT Academy 3D campus — PREVIEW data and pure movement logic.
 *
 * Scene metadata and general guidance only. CampusDesk handles session
 * cards and questions separately. No personal data is stored in this module.
 */

export type CampusRoomId =
  | "lobby"
  | "admissions"
  | "supervisors"
  | "administration"
  | "support";

export interface Vec2 {
  x: number;
  z: number;
}

/** Axis-aligned collider, centre + full size, in metres. */
export interface Collider {
  id: string;
  x: number;
  z: number;
  w: number;
  d: number;
}

export interface CampusRoom {
  id: CampusRoomId;
  name: string;
  tagline: string;
  /** Quick-access arrival, deep enough inside the room that the
   * third-person camera (3.8m) is inside the same room too. */
  arrival: Vec2;
}

export interface DialogueTopic {
  id: string;
  question: string;
  /** Preview answer: what the connected desk will read and do, never a live claim. */
  answer: string;
}

export interface CampusStaff {
  id: string;
  room: CampusRoomId;
  role: string;
  specialty: string;
  position: Vec2;
  facing: number;
  female: boolean;
  suit: string;
  accent: string;
  skin: string;
  greeting: string;
  topics: DialogueTopic[];
}

export const CAMPUS_BOUNDS = { minX: -19.4, maxX: 19.4, minZ: -12.4, maxZ: 12.4 };
export const PLAYER_SPAWN: Vec2 = { x: 0, z: 8.7 };
export const PLAYER_RADIUS = 0.35;
export const PLAYER_SPEED = 4.4;
export const TALK_RADIUS = 3.3;

export const CAMPUS_ROOMS: CampusRoom[] = [
  { id: "lobby", name: "البهو والاستقبال", tagline: "نقطة الوصول والإرشاد", arrival: { x: 0, z: 8.7 } },
  { id: "admissions", name: "القبول والتسجيل", tagline: "البرامج والتسجيل والدفع والمنح", arrival: { x: 15, z: -6 } },
  { id: "supervisors", name: "المشرفون والدكاترة", tagline: "الدراسة والامتحانات والالتماسات", arrival: { x: 5, z: -6 } },
  { id: "administration", name: "الإدارة", tagline: "القرارات والتصعيد والمتابعة", arrival: { x: -5, z: -6 } },
  { id: "support", name: "الدعم الفني", tagline: "الحساب والأعطال والوصول", arrival: { x: -15, z: -6 } },
];

/** Door centres in the z = -2 partition; each gap is 2.2m wide. */
export const DOOR_CENTRES = [-15, -5, 5, 15];

const partitionSegments: Array<[number, number]> = [
  [-20, -16.1],
  [-13.9, -6.1],
  [-3.9, 3.9],
  [6.1, 13.9],
  [16.1, 20],
];

export const WALL_COLLIDERS: Collider[] = [
  ...partitionSegments.map(([a, b], i) => ({
    id: `wall-partition-${i}`,
    x: (a + b) / 2,
    z: -2,
    w: b - a,
    d: 0.32,
  })),
  ...[-10, 0, 10].map((x) => ({ id: `wall-vertical-${x}`, x, z: -7.5, w: 0.32, d: 11 })),
];

/**
 * Furniture the player must walk around. This list is kept in sync with the
 * visible pieces in campus-scene.ts: every desk, counter, sofa, table,
 * bench, planter, console and library the visitor can see at walking height
 * is solid here. Small chairs tucked under tables are inside their table's
 * collider; wall art, lamps and screens are above or against walls.
 */
export const FURNITURE_COLLIDERS: Collider[] = [
  { id: "lobby-feature-wall", x: 0, z: 1.05, w: 8.2, d: 0.3 },
  { id: "grand-staircase", x: -18.1, z: 6.4, w: 3.4, d: 9.8 },
  { id: "column-east", x: 6, z: 7.6, w: 0.92, d: 0.92 },
  { id: "column-west", x: -6, z: 7.6, w: 0.92, d: 0.92 },
  ...[-16, -8, 8, 16].map((x) => ({ id: `colonnade-${x}`, x, z: 1.2, w: 0.92, d: 0.92 })),
  { id: "reception-desk", x: 0, z: 4.6, w: 6.2, d: 2.2 },
  { id: "lobby-bench-east", x: 2.45, z: 7.7, w: 0.75, d: 2.1 },
  { id: "lobby-bench-west", x: -2.45, z: 7.7, w: 0.75, d: 2.1 },
  { id: "lobby-planter-east", x: 2.45, z: 9.9, w: 0.85, d: 0.85 },
  { id: "lobby-planter-west", x: -2.45, z: 9.9, w: 0.85, d: 0.85 },
  { id: "lobby-sofa-east", x: 12.5, z: 9.35, w: 3.6, d: 1.3 },
  { id: "lobby-sofa-west", x: -11.6, z: 9.35, w: 3.6, d: 1.3 },
  { id: "lobby-table-east", x: 12.5, z: 7.5, w: 1.9, d: 1.0 },
  { id: "lobby-table-west", x: -11.6, z: 7.5, w: 1.9, d: 1.0 },
  // Admissions: two consultation desks, a centre table, waiting salon
  { id: "admissions-desk-a", x: 12.6, z: -11.2, w: 2.7, d: 1.15 },
  { id: "admissions-desk-b", x: 17.4, z: -11.2, w: 2.7, d: 1.15 },
  { id: "admissions-centre-table", x: 15, z: -8.5, w: 1.7, d: 1.7 },
  { id: "admissions-sofa", x: 18.9, z: -4.9, w: 1.25, d: 3.2 },
  { id: "admissions-console", x: 10.65, z: -5.2, w: 0.6, d: 1.9 },
  { id: "admissions-planter-a", x: 11.2, z: -12.2, w: 0.85, d: 0.85 },
  { id: "admissions-planter-b", x: 18.8, z: -12.2, w: 0.85, d: 0.85 },
  // Supervisors: library table and shelves
  { id: "supervisors-table", x: 5, z: -9.3, w: 5.6, d: 2.5 },
  { id: "supervisors-library", x: 5, z: -12.62, w: 9.2, d: 0.65 },
  { id: "supervisors-library-side", x: 0.42, z: -9.6, w: 0.65, d: 5.4 },
  { id: "supervisors-console", x: 9.55, z: -4.6, w: 0.6, d: 1.9 },
  // Administration: executive desk, meeting cluster, shelves
  { id: "administration-desk", x: -5, z: -11.3, w: 3.6, d: 1.6 },
  { id: "administration-library", x: -5, z: -12.6, w: 9.0, d: 0.65 },
  { id: "administration-centre-table", x: -5, z: -7.7, w: 1.7, d: 1.7 },
  { id: "administration-sofa", x: -8.9, z: -4.9, w: 1.25, d: 3.2 },
  { id: "administration-console", x: -9.55, z: -10.4, w: 0.6, d: 1.9 },
  // Support: centre work island, side bench, salon
  { id: "support-island", x: -15.4, z: -9.6, w: 5.4, d: 1.7 },
  { id: "support-bench", x: -19.1, z: -6.2, w: 0.9, d: 3.4 },
  { id: "support-sofa", x: -11.0, z: -4.6, w: 1.2, d: 2.8 },
  { id: "support-centre-table", x: -15, z: -7.3, w: 1.05, d: 1.05 },
  { id: "support-console", x: -10.65, z: -10.8, w: 0.6, d: 1.9 },
  // Prominent seating and walking-height pieces (v4 audit: these were
  // walk-through). Boxes are a little smaller than the GLB footprint so
  // a desk stays reachable for dialogue, never an invisible wall.
  ...([
    // lobby salons, armchairs, plants, lamps, side tables
    ["lobby-lounge-e1",10,6.2],["lobby-lounge-e2",15,6.2],["lobby-lounge-w1",-9.1,6.2],["lobby-lounge-w2",-14.1,6.2],
    ["lobby-armchair-e",4.4,11.2],["lobby-armchair-w",-4.4,11.2],
    ["admissions-armchair-a",12.6,-10.05],["admissions-armchair-b",17.4,-10.05],
    ["admissions-lounge-a",13.35,-8.5],["admissions-lounge-b",16.65,-8.5],
    ["admissions-lounge-c",13.8,-7.15],["admissions-lounge-d",16.2,-7.15],
    ["supervisors-lounge-a",8.8,-4.2],["supervisors-lounge-b",1.3,-4.2],
    ["administration-armchair-a",-6.2,-9.95],["administration-armchair-b",-3.8,-9.95],
    ["administration-lounge-a",-6.7,-7.7],["administration-lounge-b",-3.3,-7.7],
    ["support-armchair-a",-17.2,-8.35],["support-armchair-b",-15.4,-8.35],["support-armchair-c",-13.6,-8.35],
    ["support-lounge-a",-16.6,-6.9],["support-lounge-b",-13.4,-6.9],
  ] as const).map(([id,x,z])=>({id,x,z,w:0.8,d:0.8})),
  // library dining chairs around (not under) the supervisors table
  ...[3.05,4.35,5.65,6.95].flatMap((x,i)=>[
    {id:`supervisors-chair-n${i}`,x,z:-10.85,w:0.55,d:0.55},
    {id:`supervisors-chair-s${i}`,x,z:-7.75,w:0.55,d:0.55},
  ]),
  { id: "supervisors-chair-w", x: 1.95, z: -9.3, w: 0.55, d: 0.55 },
  { id: "supervisors-chair-e", x: 8.05, z: -9.3, w: 0.55, d: 0.55 },
  { id: "admissions-coffee-table", x: 17.7, z: -4.9, w: 0.75, d: 1.4 },
  { id: "administration-coffee-table", x: -7.7, z: -4.9, w: 0.75, d: 1.4 },
  { id: "support-coffee-table", x: -12.1, z: -4.6, w: 0.75, d: 1.3 },
  { id: "support-planter-a", x: -19.1, z: -12.2, w: 0.85, d: 0.85 },
  { id: "support-planter-b", x: -10.9, z: -12.2, w: 0.85, d: 0.85 },
  ...([
    ["lobby-plant-e",4.9,2.6],["lobby-plant-w",-4.9,2.6],
    ["lobby-plant-salon-e",16.1,10.4],["lobby-plant-salon-w",-15.2,10.4],
    ["corridor-plant-e",19.1,0.2],["corridor-plant-w",-19.1,0.2],
  ] as const).map(([id,x,z])=>({id,x,z,w:0.7,d:0.7})),
  ...([
    ["lobby-lamp-e",5.2,10.6],["lobby-lamp-w",-5.2,10.6],
    ["admissions-lamp-a",10.8,-10.2],["admissions-lamp-b",19.2,-7.6],
    ["supervisors-lamp-a",0.9,-5.8],["supervisors-lamp-b",9.1,-11.9],
    ["administration-lamp-a",-9.2,-12.0],["administration-lamp-b",-0.8,-6.2],
    ["support-lamp",-10.8,-7.2],
    ["lobby-side-e",10.2,9.5],["lobby-side-w",-13.9,9.5],
  ] as const).map(([id,x,z])=>({id,x,z,w:0.42,d:0.42})),
];

const preview = (text: string) => `مسار معاينة — ${text}`;

export const CAMPUS_STAFF: CampusStaff[] = [
  {
    id: "reception",
    room: "lobby",
    role: "مسؤولة الاستقبال",
    specialty: "الإرشاد وتوجيهك إلى المكتب المتخصص",
    position: { x: 0, z: 3.7 },
    facing: 0,
    female: true,
    suit: "#1d2947",
    accent: "#c9a45c",
    skin: "#c68863",
    greeting: "أهلًا بك في مقر الأكاديمية. إذا أنشأت حسابًا جديدًا، تفقّد بريدك وافتح رابط التأكيد قبل الدخول. كيف أساعدك اليوم؟",
    topics: [
      { id: "where", question: "أين أذهب لسؤالي؟", answer: preview("اختر غرض زيارتك أو اكتب موضوعًا قصيرًا وسأدلّك على المكتب المناسب.") },
      { id: "tour", question: "ما أقسام المقر؟", answer: preview("في الأرضي تجد التسجيل والدفع وشؤون الدراسة والإدارة والدعم. استخدم المصعد لزيارة المشرف والمحاضِرة في الطابق الأول.") },
      { id: "visitor", question: "أنا زائر، ماذا يظهر لي؟", answer: preview("يمكنك تصفّح البرامج وتقديم طلب. تحتاج إلى حسابك لفتح خدماتك الشخصية.") },
    ],
  },
  {
    id: "admissions-officer",
    room: "admissions",
    role: "مسؤولة القبول والتسجيل",
    specialty: "البرامج والشروط والوثائق ونمط الدراسة وخطوات التسجيل",
    position: { x: 12.6, z: -12.15 },
    facing: 0,
    female: true,
    suit: "#14324f",
    accent: "#2e7fa8",
    skin: "#a96f4c",
    greeting: "للحساب الجديد تفقّد بريدك وافتح رابط تأكيد الحساب قبل الدخول. مجالي البرامج وشروطها ووثائقها ونمط الدراسة وكل خطوة في التسجيل.",
    topics: [
      { id: "register", question: "كيف أسجل في برنامج؟", answer: preview("تصفّح البرامج واختر ما يناسبك، ثم افتح طلب الالتحاق. اختر البرنامج ونمط الدراسة المتاح وأرفق الوثائق المطلوبة. بعد الإرسال احتفظ برقم الطلب للمتابعة.") },
      { id: "mode", question: "ما الفرق بين أنماط الدراسة؟", answer: preview("في الدراسة الذاتية تتابع موادك بمساعدة المشرف الذكي. مع المحاضر البشري ترتبط الدراسة بجدول الدفعة. راجع الخيارات والمواعيد المعروضة لبرنامجك قبل التقديم.") },
      { id: "status", question: "ما حالة طلب الالتحاق الخاص بي؟", answer: preview("افتح تتبّع الطلب وأدخل البيانات المطلوبة هناك لمعرفة حالته وما يلزمك لإكماله.") },
    ],
  },
  {
    id: "finance-scholarships",
    room: "admissions",
    role: "مسؤولة الدفع والمنح",
    specialty: "طرق الدفع والأقساط والمنح والإعفاءات والفواتير",
    position: { x: 17.4, z: -12.15 },
    facing: 0,
    female: true,
    suit: "#233a5e",
    accent: "#c9a45c",
    skin: "#d9a07a",
    greeting: "تفقّد بريدك لكود المنحة وتحقّق منه في الفاتورة. رسوم حجز المقعد منفصلة عن الدراسة. المنحة الكاملة للبندين تغطيهما معًا. اسألني عن طرق الدفع والأقساط والمنح والإعفاءات ومراجعة الفواتير.",
    topics: [
      { id: "pay", question: "كيف أدفع، وبكل التفاصيل؟", answer: preview("افتح فواتيرك واختر الفاتورة الخاصة ببرنامجك. راجع المبلغ وتعليمات السداد قبل الدفع، ثم تابع الحالة من نفس الصفحة. إن كنت في مرحلة التقديم فابدأ بتتبّع الطلب.") },
      { id: "scholarship", question: "هل توجد منح أو إعفاءات؟", answer: preview("راجع خيارات المنح في طلب الالتحاق. إذا لم تجد منحة تناسب حالتك، استفسر من الأكاديمية قبل التقديم.") },
      { id: "installments", question: "هل يمكنني التقسيط أو الاسترداد؟", answer: preview("راجع تفاصيل فاتورتك أولًا. للاستفسار عن التقسيط أو الاسترداد تواصل مع الإدارة واذكر رقم الطلب في القناة الرسمية.") },
    ],
  },
  {
    id: "academic-supervisor",
    room: "supervisors",
    role: "المشرفة الأكاديمية",
    specialty: "وحداتك وواجباتك ومواعيدك ومحاضراتك وتقدمك",
    position: { x: 3.5, z: -7.1 },
    facing: 0.4,
    female: true,
    suit: "#2c3e57",
    accent: "#7fb3d5",
    skin: "#c68863",
    greeting: "أنا المشرفة الأكاديمية. مجالي دراستك نفسها: الوحدات والواجبات والمواعيد والتقدم.",
    topics: [
      { id: "progress", question: "أين وصلت في دراستي؟", answer: preview("اختر برنامجك وراجع الجدول لمعرفة الوحدات والمواعيد، ثم افتح لوحة البرنامج لمتابعة إنجازك.") },
      { id: "semester-two", question: "كيف أنتقل إلى الفصل الثاني؟", answer: preview("راجع نتيجة الفصل الأول في برنامجك. إذا كانت غير مرفوعة أو غير معتمدة فاسأل المشرف عن حالة النتيجة وسبب إغلاق الفصل التالي.") },
      { id: "thesis", question: "ماذا عن المحاضرات والرسالة والشهادة؟", answer: preview("اختر البرنامج في لوحتك وراجع الأقسام المتاحة حسب مرحلتك. للمحاضرات يمكنك أيضًا زيارة مكتب المحاضِرة بالأعلى.") },
    ],
  },
  {
    id: "exams-appeals",
    room: "supervisors",
    role: "مسؤولة الامتحانات والالتماسات",
    specialty: "الامتحانات والمحاولات والالتماسات وتجديد الفصل",
    position: { x: 6.5, z: -7.1 },
    facing: -0.4,
    female: true,
    suit: "#1f4d5a",
    accent: "#c9a45c",
    skin: "#b97f57",
    greeting: "اسألني كيف تقدّم الامتحان أو تعيده، وكيف ترفع نتيجة الفصل للإدارة من هنا بعد التسليم.",
    topics: [
      { id: "appeal", question: "كيف أقدم التماسًا؟", answer: preview("افتح البرنامج وحدّد الفصل أو الامتحان المعني. راجع خيار الالتماس إذا ظهر لك، أو اسأل المشرف عن سبب عدم ظهوره.") },
      { id: "attempts", question: "كم محاولة بقيت لي؟", answer: preview("راجع تفاصيل الامتحان في برنامجك قبل بدء محاولة جديدة.") },
      { id: "renew", question: "انتهت مدة فصلي، ماذا أفعل؟", answer: preview("راجع حالة الفصل وخيارات التجديد في لوحة الطالب. إن تعذّر المتابعة تواصل مع الإدارة.") },
    ],
  },
  {
    id: "administration",
    room: "administration",
    role: "مسؤولة الإدارة",
    specialty: "التصعيد والقرارات وما تعذر على المكاتب الأخرى",
    position: { x: -5, z: -12.15 },
    facing: 0,
    female: true,
    suit: "#171d2e",
    accent: "#c9a45c",
    skin: "#a96f4c",
    greeting: "أنا مسؤولة الإدارة. أدلّك على طريقة رفع استفسارك للأكاديمية.",
    topics: [
      { id: "escalate", question: "مشكلتي لم تُحل عند المكتب", answer: preview("اذكر المكتب الذي راجعته وما حاولت فعله ورسالة الخطأ عند التواصل مع الإدارة.") },
      { id: "unknown", question: "ماذا لو لم يعرف المكتب الجواب؟", answer: preview("إذا لم تجد إجابة، أرسل استفسارك للأكاديمية عبر صفحة التواصل.") },
    ],
  },
  {
    id: "support",
    room: "support",
    role: "مسؤولة الدعم الفني",
    specialty: "الحساب والدخول والأعطال والوصول إلى المنصة",
    position: { x: -13.2, z: -8 },
    facing: 0,
    female: true,
    suit: "#14283c",
    accent: "#35b6c9",
    skin: "#d9a07a",
    greeting: "أنا مسؤولة الدعم الفني. رمز التفعيل للحساب الجديد يصلك ضمن رابط التأكيد بالبريد. تفقّد أيضًا الرسائل غير المرغوبة.",
    topics: [
      { id: "login", question: "لا أستطيع الدخول إلى حسابي", answer: preview("افتح صفحة الدخول واستخدم استعادة كلمة المرور عند الحاجة. لا تشارك رمز التحقق أو كلمة المرور.") },
      { id: "bug", question: "زر أو صفحة لا تعمل", answer: preview("جرّب تحديث الصفحة. إذا استمر العطل، اذكر اسم الصفحة والجهاز ورسالة الخطأ عند التواصل مع الدعم.") },
    ],
  },
];

/** People are solid too, derived from the staff list so they cannot drift. */
export const STAFF_COLLIDERS: Collider[] = CAMPUS_STAFF.map((p) => ({
  id: `staff-${p.id}`, x: p.position.x, z: p.position.z, w: 0.5, d: 0.5,
}));
export const CAMPUS_COLLIDERS: Collider[] = [...WALL_COLLIDERS, ...FURNITURE_COLLIDERS, ...STAFF_COLLIDERS];

/** Deduplicated asset-failure list (one entry per file, however many repeats). */
export function recordAssetFailure(failures: string[], name: string): string[] {
  const clean = name.split("/").pop() ?? name;
  return failures.includes(clean) ? failures : [...failures, clean];
}

export function isBlocked(pos: Vec2, colliders: Collider[] = CAMPUS_COLLIDERS, radius = PLAYER_RADIUS): boolean {
  return colliders.some(
    (c) =>
      Math.abs(pos.x - c.x) < c.w / 2 + radius &&
      Math.abs(pos.z - c.z) < c.d / 2 + radius,
  );
}

/**
 * One movement step. Axes resolve separately so the player slides along a
 * wall instead of sticking, and the delta is clamped so a stalled frame can
 * never tunnel through a partition.
 */
export function stepPosition(
  pos: Vec2,
  input: Vec2,
  dtSeconds: number,
  colliders: Collider[] = CAMPUS_COLLIDERS,
): Vec2 {
  const length = Math.hypot(input.x, input.z);
  if (!Number.isFinite(length) || length < 0.001) return { ...pos };
  const scale = Math.min(1, length) / length;
  const dt = Math.min(Math.max(dtSeconds, 0), 0.05);
  const dx = input.x * scale * PLAYER_SPEED * dt;
  const dz = input.z * scale * PLAYER_SPEED * dt;
  const next = { ...pos };
  const tryX = {
    x: Math.min(CAMPUS_BOUNDS.maxX, Math.max(CAMPUS_BOUNDS.minX, next.x + dx)),
    z: next.z,
  };
  if (!isBlocked(tryX, colliders)) next.x = tryX.x;
  const tryZ = {
    x: next.x,
    z: Math.min(CAMPUS_BOUNDS.maxZ, Math.max(CAMPUS_BOUNDS.minZ, next.z + dz)),
  };
  if (!isBlocked(tryZ, colliders)) next.z = tryZ.z;
  return next;
}

export function roomAt(pos: Vec2): CampusRoomId | "corridor" {
  if (pos.z >= 1) return "lobby";
  if (pos.z > -2) return "corridor";
  if (pos.x < -10) return "support";
  if (pos.x < 0) return "administration";
  if (pos.x < 10) return "supervisors";
  return "admissions";
}

export function roomLabel(id: CampusRoomId | "corridor"): string {
  if (id === "corridor") return "الممر الرئيسي";
  return CAMPUS_ROOMS.find((r) => r.id === id)?.name ?? id;
}

/** Every wall the camera must never cross: partitions and the feature wall. */
export const CAMERA_COLLIDERS: Collider[] = [
  ...WALL_COLLIDERS,
  { id: "lobby-feature-wall", x: 0, z: 1.05, w: 8.2, d: 0.3 },
];

/** Interior faces of the outer walls, for the camera only. */
export const CAMERA_BOUNDS = { minX: -19.7, maxX: 19.7, minZ: -12.75, maxZ: 12.8 };

/**
 * Earliest t in [0, 1] where segment a->b enters a collider expanded by
 * `margin`, or null. Slab method, exact for axis-aligned walls, so a door
 * gap is a real gap and a wall corner is a real corner.
 */
export function segmentEntry(a: Vec2, b: Vec2, c: Collider, margin = 0): number | null {
  let tMin = 0;
  let tMax = 1;
  const axes: Array<[number, number, number, number]> = [
    [a.x, b.x - a.x, c.x - c.w / 2 - margin, c.x + c.w / 2 + margin],
    [a.z, b.z - a.z, c.z - c.d / 2 - margin, c.z + c.d / 2 + margin],
  ];
  for (const [start, delta, lo, hi] of axes) {
    if (Math.abs(delta) < 1e-9) {
      if (start < lo || start > hi) return null;
      continue;
    }
    let t1 = (lo - start) / delta;
    let t2 = (hi - start) / delta;
    if (t1 > t2) [t1, t2] = [t2, t1];
    tMin = Math.max(tMin, t1);
    tMax = Math.min(tMax, t2);
    if (tMin > tMax) return null;
  }
  return tMin;
}

export function hasLineOfSight(a: Vec2, b: Vec2, colliders: Collider[] = CAMERA_COLLIDERS): boolean {
  return colliders.every((c) => {
    const t = segmentEntry(a, b, c);
    return t === null || t >= 1;
  });
}

/**
 * Camera collision against every wall: the eye is pulled in along the ray
 * from the visitor to the desired eye until it is `margin` clear of the
 * first wall it would cross, then kept inside the outer walls. No wall is
 * ever faded or stepped through; a doorway the ray truly passes through
 * stays passable.
 */
export function resolveCamera(visitor: Vec2, desired: Vec2, margin = 0.18, walls = CAMERA_COLLIDERS): Vec2 {
  let t = 1;
  for (const c of walls) {
    const entry = segmentEntry(visitor, desired, c, margin);
    if (entry !== null) t = Math.min(t, entry);
  }
  // Outer walls limit the same ray parameter (never an independent clamp,
  // which could swing the eye sideways across a partition).
  const dx = desired.x - visitor.x;
  const dz = desired.z - visitor.z;
  if (dx > 1e-9) t = Math.min(t, (CAMERA_BOUNDS.maxX - visitor.x) / dx);
  if (dx < -1e-9) t = Math.min(t, (CAMERA_BOUNDS.minX - visitor.x) / dx);
  if (dz > 1e-9) t = Math.min(t, (CAMERA_BOUNDS.maxZ - visitor.z) / dz);
  if (dz < -1e-9) t = Math.min(t, (CAMERA_BOUNDS.minZ - visitor.z) / dz);
  // No minimum-distance override: the v4 audit proved raising t to keep
  // 0.55m pushed the eye through nearby walls. Very close to a wall the
  // eye honestly sits at the visitor and the scene hides the avatar
  // (first-person fallback, see isCloseCamera).
  t = Math.min(1, Math.max(0, t));
  return { x: visitor.x + dx * t, z: visitor.z + dz * t };
}

/**
 * Shoulder camera with a lateral fallback: the preferred shoulder wins
 * whenever it has real room; when a wall cuts it short (looking west along
 * the corridor, the shoulder points into the partition) the longest clear
 * candidate wins instead. Every candidate is wall-resolved, so none of
 * them can cross a wall either.
 */
export function bestCamera(visitor: Vec2, preferred: Vec2, fallbacks: Vec2[]): Vec2 {
  const clear = resolveCamera(visitor, preferred);
  const length = (e: Vec2) => Math.hypot(e.x - visitor.x, e.z - visitor.z);
  if (length(clear) >= 1.7) return clear;
  return [clear, ...fallbacks.map((f) => resolveCamera(visitor, f))]
    .reduce((a, b) => (length(b) > length(a) ? b : a));
}

/** True when wall collision pulled the eye so close the avatar must hide. */
export function isCloseCamera(visitor: Vec2, eye: Vec2): boolean {
  return Math.hypot(eye.x - visitor.x, eye.z - visitor.z) < 0.85;
}

export type CampusZone = CampusRoomId | "corridor";
const DOOR_ROOMS: CampusRoomId[] = ["support", "administration", "supervisors", "admissions"];

/**
 * Doorway-based zone visibility with hysteresis. From the lobby or corridor
 * every room whose doorway (centre or either edge) lies inside a generous
 * view cone is shown, so no door in frame opens onto a void; a room already
 * shown stays until its door is well outside the cone, so rooms do not pop
 * at a boundary. The same rule runs inside a room, so looking back out
 * at a neighbouring doorway never frames a void either.
 * Angles are measured from the camera eye, not the visitor.
 * Yaw convention matches the scene: forward = (sin yaw, -cos yaw).
 */
export function visibleZones(
  pos: Vec2, yaw: number, previous: ReadonlySet<CampusZone> = new Set(), eye: Vec2 = pos, halfAngle = 0.65,
): Set<CampusZone> {
  const room = roomAt(pos);
  const visible = new Set<CampusZone>();
  const forward = { x: Math.sin(yaw), z: -Math.cos(yaw) };
  const doorAngle = (cx: number) => Math.min(...[cx - 1.1, cx, cx + 1.1].map((x) => {
    const vx = x - eye.x; const vz = -2 - eye.z;
    const len = Math.hypot(vx, vz);
    if (len < 1e-6) return 0;
    return Math.acos(Math.min(1, Math.max(-1, (vx * forward.x + vz * forward.z) / len)));
  }));
  const doorDistance = (cx: number) => Math.hypot(cx - pos.x, -2 - pos.z); // visitor, not eye: arrivals sit near their door
  // Same door rule everywhere: from inside a room, looking back out can
  // frame a neighbouring doorway too, and it must not open onto a void.
  visible.add(room); visible.add("corridor");
  if (room === "lobby" || room === "corridor") visible.add("lobby");
  DOOR_CENTRES.forEach((cx, i) => {
    const id = DOOR_ROOMS[i];
    const limit = halfAngle + (previous.has(id) ? 0.62 : 0.18);
    if (doorAngle(cx) <= limit || doorDistance(cx) < 2.4) {
      visible.add(id);
      if (room !== "lobby" && room !== "corridor") visible.add("lobby");
    }
  });
  return visible;
}

/**
 * A desk can be talked to only from its own room, in range, with a clear
 * line of sight — never through a partition or from the corridor.
 */
export function nearestStaff(pos: Vec2, staff: CampusStaff[] = CAMPUS_STAFF): CampusStaff | null {
  const room = roomAt(pos);
  let best: CampusStaff | null = null;
  let bestDistance = TALK_RADIUS;
  for (const person of staff) {
    if (person.room !== room) continue;
    const distance = Math.hypot(pos.x - person.position.x, pos.z - person.position.z);
    if (distance <= bestDistance && hasLineOfSight(pos, person.position)) {
      best = person;
      bestDistance = distance;
    }
  }
  return best;
}

// The lift swaps levels. Both use local metre coordinates and the same walking controls.
export const faculty: CampusStaff[] = [
  {
    ...CAMPUS_STAFF.find(p => p.id === "academic-supervisor")!,
    id: "advisor", position: { x: 4, z: -5.4 },
    role: "مكتب مشرف البرنامج", specialty: "تعيين المشرف والمراسلة واللقاءات ومتابعة تقييمات الإشراف",
    greeting: "أهلًا بك. اختر برنامجك في صفحة الإشراف لتعرف من يتابعك وترسل سؤالك إذا كان لديك مشرف بشري.",
    topics: [
      { id: "contact", question: "كيف أسأل مشرفي؟", answer: preview("اختر البرنامج المقصود وافتح مراسلة المشرف البشري. اذكر الوحدة والسؤال وحدّد النقطة التي توقفت عندها. إذا كان إشرافك ذكيًا فقط فلن تظهر المراسلة البشرية.") },
      { id: "progress", question: "أين أجد مواعيدي؟", answer: preview("اختر برنامجك وراجع الجدول لمعرفة الوحدات والمواعيد، ثم افتح لوحة البرنامج لمتابعة إنجازك.") },
    ],
  },
  {
    ...CAMPUS_STAFF.find(p => p.id === "admissions-officer")!,
    id: "lecturer", room: "supervisors", position: { x: -4, z: -5.4 },
    role: "مكتب المحاضِرة", specialty: "مواعيد الدفعة وحضور المحاضرات وشرح الدروس والمفاهيم",
    greeting: "أهلًا بك. هل تبحث عن محاضرة أم تريد طرح سؤال عن المادة؟",
    topics: [
      { id: "lecture", question: "كيف أحضر محاضرتي؟", answer: preview("اختر برنامجك وافتح المحاضرات إذا كانت متاحة له. راجع الموعد وتعليمات الدخول في تفاصيل اللقاء.") },
      { id: "lesson", question: "عندي سؤال عن الدرس", answer: preview("حدّد اسم المحاضرة والجزء الذي لم يتضح لك. يمكنك متابعة السؤال مع مشرف البرنامج عند توفر المراسلة البشرية.") },
    ],
  },
  {
    ...CAMPUS_STAFF.find(p => p.id === "exams-appeals")!,
    id: "faculty-exams", position: { x: 12, z: -5.4 },
    role: "الامتحانات والالتماسات",
  },
  {
    id: "research", room: "supervisors", position: { x: -12, z: -5.4 },
    role: "مسؤولة البحوث والشهادات", specialty: "الرسالة والمناقشة ووثائق التخرج",
    facing: 0, female: true,
    suit: "#315e5c", accent: "#e2c685", skin: "#b48a6c",
    greeting: "أهلًا بك. هل تريد متابعة بحثك أو الاطّلاع على شهاداتك؟",
    topics: [
      { id: "research", question: "كيف أتابع رسالتي؟", answer: preview("اختر برنامجك في لوحة الطالب وراجع قسم الرسالة لمعرفة حالة التقديم أو المناقشة عند إتاحته.") },
      { id: "certificates", question: "أين أجد شهاداتي؟", answer: preview("افتح شهاداتك من لوحة الطالب. إذا لم تظهر شهادة تتوقعها فتواصل مع الإدارة للتحقق من حالة إصدارها.") },
    ],
  },
];
export const directory = [...CAMPUS_STAFF, ...faculty];
export const libraryArrival = { x: 14.1, z: 3.1 };
export function insideLibrary(pos: Vec2) {
  return pos.x > 12.9 && pos.x < 16 && pos.z > .5 && pos.z < 5.7;
}
export const upperWalls: Collider[] = [
  { id: "library-north", x: 14.4, z: .5, w: 3.2, d: .2 },
  { id: "library-south", x: 14.4, z: 5.7, w: 3.2, d: .2 },
  { id: "library-jamb-a", x: 12.9, z: 1.25, w: .2, d: 1.5 },
  { id: "library-jamb-b", x: 12.9, z: 4.95, w: .2, d: 1.5 },
  { id: "north", x: 0, z: -7, w: 32, d: .2 },
  { id: "south", x: 0, z: 6, w: 32, d: .2 },
  ...[-16, 16].map(x => ({ id: "side"+x, x, z: -.5, w: .2, d: 13 })),
  ...[-8, 0, 8].map(x => ({ id: "divider"+x, x, z: -3.5, w: .2, d: 7 })),
  ...[-14.5, -8, 0, 8, 14.5].map(x => ({ id: "hall"+x, x, z: 0, w: Math.abs(x) > 8 ? 3 : 6, d: .2 })),
];
export const upperDesks = faculty.map(p => ({ id: p.id, x: p.position.x, z: -4.35, w: 3, d: 1 }));
export const upperSolid = [...upperWalls, ...upperDesks,
  { id: "library-shelves", x: 15.54, z: 3.1, w: .52, d: 4.85 },
  { id: "library-table", x: 14, z: 4.98, w: 1.95, d: 1 },
  ...faculty.map(p => ({ id: p.id+"-person", ...p.position, w: .5, d: .5 }))];
export function facultyNear(pos: Vec2) {
  return faculty.find(p => Math.hypot(p.position.x-pos.x, p.position.z-pos.z) <= TALK_RADIUS &&
    hasLineOfSight(pos, p.position, upperWalls));
}
export function deskStop(p: CampusStaff): Vec2 {
  const offset: Record<string, number> = { reception: 2.8, administration: 2.3, support: 2.6,
    "admissions-officer": 3.12, "finance-scholarships": 3.12,
    "academic-supervisor": 1.7, "exams-appeals": 1.7 };
  return { x: p.position.x, z: p.position.z + (offset[p.id] ?? 2.5) };
}

// These are the walkable landings immediately in front of the staircases.
export function stairLanding(up: boolean): Vec2 {
  return up ? { x: -13, z: 4.5 } : { x: -17.5, z: 12 };
}

export function atStairs(pos: Vec2, up: boolean) {
  const landing = stairLanding(up);
  return Math.hypot(pos.x - landing.x, pos.z - landing.z) < 1.7;
}

// Subdivide at every obstacle edge, including narrow gaps between chairs.
// Each cell has uniform occupancy. Open neighbours share a walkable edge.
function gridFor(colliders: Collider[]) {
  function axis(min: number, max: number, key: "x" | "z", dimension: "w" | "d") {
    const edges = new Set([min, max]);
    for (const c of colliders) {
      const extent = c[dimension] / 2 + PLAYER_RADIUS;
      for (const value of [c[key] - extent, c[key] + extent]) {
        if (value > min && value < max) edges.add(Math.round(value * 1e6) / 1e6);
      }
    }
    const sorted = [...edges].sort((a, b) => a - b);
    return sorted.slice(1).map((value, i) => (sorted[i] + value) / 2);
  }
  const xs = axis(CAMPUS_BOUNDS.minX, CAMPUS_BOUNDS.maxX, "x", "w");
  const zs = axis(CAMPUS_BOUNDS.minZ, CAMPUS_BOUNDS.maxZ, "z", "d");
  const stride = xs.length;
  const at = (i: number): Vec2 => ({ x: xs[i % stride], z: zs[Math.floor(i / stride)] });
  const open = Uint8Array.from({ length: zs.length * stride }, (_, i) => isBlocked(at(i), colliders) ? 0 : 1);
  return { stride, xs, zs, at, open };
}
let groundGrid: ReturnType<typeof gridFor> | undefined;
let upperGrid: ReturnType<typeof gridFor> | undefined;

/** A route to a desk or the landing for a cross-floor journey, in local metres. */

// Activity floor: eight rooms facing one shared, accessible central aisle.
export const halls = [
  ["lecture-hall","قاعة المحاضرات","بث مباشر، سبورة وشرائح ورفع اليد"],
  ["practice","قاعة التدريب","اختبار تجريبي ومراجعة بلا درجات رسمية"],
  ["research-centre","مركز الأبحاث","البحوث والمناقشة وخطة الرسالة"],
  ["meetings","مكتب الاجتماعات","لقاء خاص مع المشرف أو الإدارة"],
  ["career","الإرشاد المهني","مؤهلي واهتماماتي واختيار تخصص"],
  ["graduation","قاعة التخرج","حفل التخرج والتحقق من الشهادات"],
  ["alumni","شؤون الخريجين","فرص مهنية ومتابعة الخريج"],
  ["international","العلاقات الدولية","الوكالات والاعتماد والشراكات"],
  ["lounge","استراحة الطلاب","حديقة واستراحة وأنشطة بإشراف الإدارة"],
  ["study-hall","قاعة المذاكرة","غرفة الدراسة ومتابعة الوحدات والواجبات والامتحانات"],
].map(([id,role,specialty],i)=>({id,role,specialty,position:id==="study-hall"?{x:-17.5,z:0}:i===8 ? {x:17.7,z:0} : {x:(i%4)*8-12,z:i<4?-5:5}}));
export const hallWalls: Collider[] = [
  ...[-1,1].flatMap(side=>[
    {id:"end"+side,x:1,z:side*9,w:35,d:.2},
    {id:"garden"+side,x:17.7,z:side*2,w:3.6,d:.2},
    ...[-16,-8,0,8,16].map(x=>({id:"side"+side+x,x,z:side*5.5,w:.18,d:7})),
    ...[-16,-8,0,8,16].map(x=>({id:"entry"+side+x,x:Math.abs(x)===16?x-Math.sign(x)*1.4:x,z:side*2,w:Math.abs(x)===16?2.8:5.6,d:.18})),
  ]),
  {id:"west",x:-19.35,z:0,w:.2,d:4},
  ...[-1,1].flatMap(s=>[
    {id:"study-side"+s,x:-17.65,z:2*s,w:3.5,d:.18},
    {id:"study-entry"+s,x:-16,z:1.57*s,w:.18,d:.86},
  ]),{id:"east",x:19,z:0,w:.2,d:4},
];
export const hallSolid = [...hallWalls,...halls.slice(0,8).flatMap(({position:p,id})=>[
  {id:id+"desk",x:p.x,z:Math.sign(p.z)*7.55,w:4,d:1.15},
  ...[-1,1].map(s=>({id:id+s,x:p.x+2.7*s,z:p.z,w:1.35,d:3.1})),
])];
export function hallAt(p:Vec2) {
  return halls.find(h=>h.id==="study-hall"?p.x< -16.2:h.id==="lounge"?p.x>16:Math.abs(p.x-h.position.x)<4 && p.z*Math.sign(h.position.z)>2.3);
}
export const libraryStop = {id:"library",role:"المكتبة العامة",specialty:"كتب ومحاضرات ورقية وشروح وأبحاث واشتراكات",position:libraryArrival};
export const stops: Stop[] = [...directory,libraryStop,...halls];
export type Stop = CampusStaff | typeof libraryStop;
export function floorOf(id:string) {
  return halls.some(h=>h.id===id)?2:id==="library" || faculty.some(f=>f.id===id)?1:0;
}
// Position on the wall, outward rotation, and the clear space in front of each door.
export const liftLandings = [
  { x:19.9, z:4.4, rotation:-Math.PI/2, stop:{x:17.5,z:4.4}, label:"الأرضي · البهو" },
  { x:0, z:5.9, rotation:Math.PI, stop:{x:0,z:3.4}, label:"الأول · الشؤون الأكاديمية" },
  { x:0, z:-1.91, rotation:0, stop:{x:0,z:0}, label:"الثاني · الأنشطة" },
];
export const liftStop = (floor:number):Vec2 => liftLandings[floor].stop;
let hallGrid: ReturnType<typeof gridFor> | undefined;

export function campusRoute(start: Vec2, up: boolean, id: string, wing=false): Vec2[] {
  const stop = stops.find(p => p.id === id);
  if (!stop) return [];
  const floor = wing ? 2 : up ? 1 : 0;
  const target = floorOf(id);
  const goal = floor === target ? ("room" in stop ? deskStop(stop) : stop.position) :
    wing || target === 2 ? liftStop(floor) : stairLanding(up);
  const solids = wing ? hallSolid : up ? upperSolid : CAMPUS_COLLIDERS;
  const clear = (a: Vec2, b: Vec2) =>
    solids.every(c => segmentEntry(a, b, c, PLAYER_RADIUS - 1e-6) === null);
  if (clear(start, goal)) return [start, goal];
  const { open, stride, xs, zs, at } = wing ? (hallGrid ??= gridFor(hallSolid)) : up ? (upperGrid ??= gridFor(upperSolid)) : (groundGrid ??= gridFor(CAMPUS_COLLIDERS));
  const parent = new Int32Array(open.length).fill(-1);
  const queue: number[] = [];
  const x = xs.filter(v => v <= start.x).length;
  const z = zs.filter(v => v <= start.z).length;
  const goalX = xs.filter(v => v <= goal.x).length;
  const goalZ = zs.filter(v => v <= goal.z).length;
  for (let i = Math.max(0, x-2); i <= Math.min(stride-1, x+2); i++) {
    for (let j = Math.max(0, z-2); j <= Math.min(zs.length-1, z+2); j++) {
      const cell = j * stride + i;
      if (open[cell] && clear(start, at(cell))) {
        queue.push(cell);
        parent[cell] = cell;
      }
    }
  }
  for (let n = 0; n < queue.length; n++) {
    const cell = queue[n];
    const p = at(cell);
    if (Math.abs(cell % stride - goalX) <= 2 && Math.abs(Math.floor(cell / stride) - goalZ) <= 2 && clear(p, goal)) {
      // Collapse straight runs and smooth unnecessary turns, retaining clearance.
      const path = [goal];
      let prev = p;
      for (let k = cell; ; k = parent[k]) {
        const next = at(k);
        if (!clear(path[path.length - 1], next)) path.push(prev);
        prev = next;
        if (parent[k] === k) break;
      }
      if (!clear(path[path.length - 1], start)) path.push(prev);
      return [...path, start].reverse();
    }
    for (const k of [cell - stride, cell + stride, cell - 1, cell + 1]) {
      if (!open[k] || parent[k] !== -1 || Math.abs(k % stride - cell % stride) > 1) continue;
      parent[k] = cell;
      queue.push(k);
    }
  }
  return []; // Never draw a shortcut through a wall.
}
