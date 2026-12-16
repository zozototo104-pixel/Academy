/**
 * AACT Academy 3D campus — PREVIEW data and pure movement logic.
 *
 * Preview boundary (deliberate): no student data, no database, no auth,
 * no AI, no money and no copied academic rules. The dialogue topics below
 * are labelled preview paths that describe WHAT the connected version will
 * check live; they never state prices, dates, eligibility or a personal
 * status. See docs/campus-preview.md for the connection contract.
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
  /** Safe, unblocked arrival point for quick access. */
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
export const TALK_RADIUS = 2.9;

export const CAMPUS_ROOMS: CampusRoom[] = [
  { id: "lobby", name: "البهو والاستقبال", tagline: "نقطة الوصول والإرشاد", arrival: { x: 0, z: 8.7 } },
  { id: "admissions", name: "القبول والتسجيل", tagline: "البرامج والتسجيل والدفع والمنح", arrival: { x: 15, z: -3.8 } },
  { id: "supervisors", name: "المشرفون والدكاترة", tagline: "الدراسة والامتحانات والالتماسات", arrival: { x: 5, z: -3.8 } },
  { id: "administration", name: "الإدارة", tagline: "القرارات والتصعيد والمتابعة", arrival: { x: -5, z: -3.8 } },
  { id: "support", name: "الدعم الفني", tagline: "الحساب والأعطال والوصول", arrival: { x: -15, z: -3.8 } },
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

/** Furniture the player must walk around. The scene draws these same pieces. */
export const FURNITURE_COLLIDERS: Collider[] = [
  { id: "lobby-feature-wall", x: 0, z: 1.05, w: 7.6, d: 0.24 },
  { id: "lobby-sofa-east-side", x: 17.6, z: 5.6, w: 1.4, d: 3.4 },
  { id: "grand-staircase", x: -18.1, z: 6.4, w: 3.2, d: 9.6 },
  { id: "column-east", x: 6, z: 7.6, w: 0.85, d: 0.85 },
  { id: "column-west", x: -6, z: 7.6, w: 0.85, d: 0.85 },
  // Colonnade between the lobby and the corridor, and the library's side wall
  ...[-16, -8, 8, 16].map((x) => ({ id: `colonnade-${x}`, x, z: 1.2, w: 0.85, d: 0.85 })),
  { id: "supervisors-library-side", x: 0.42, z: -9.6, w: 0.7, d: 5.4 },
  { id: "reception-desk", x: 0, z: 5, w: 6.4, d: 1.3 },
  { id: "lobby-sofa-east", x: 12.5, z: 8.6, w: 4.4, d: 1.4 },
  { id: "lobby-sofa-west", x: -12.5, z: 8.6, w: 4.4, d: 1.4 },
  { id: "lobby-table-east", x: 12.5, z: 6.4, w: 2.2, d: 1.1 },
  { id: "lobby-table-west", x: -12.5, z: 6.4, w: 2.2, d: 1.1 },
  { id: "admissions-desk", x: 15, z: -9.6, w: 5.6, d: 1.3 },
  { id: "admissions-sofa", x: 18.4, z: -4.6, w: 1.4, d: 3.6 },
  { id: "supervisors-table", x: 5, z: -8.2, w: 5.4, d: 2.2 },
  { id: "supervisors-library", x: 5, z: -12.5, w: 8.6, d: 0.7 },
  { id: "administration-desk", x: -5, z: -10, w: 4.6, d: 1.7 },
  { id: "administration-library", x: -5, z: -12.5, w: 8.6, d: 0.7 },
  { id: "administration-sofa", x: -8.6, z: -4.6, w: 1.4, d: 3.6 },
  { id: "support-desk-a", x: -16.4, z: -8, w: 4.6, d: 1.3 },
  { id: "support-desk-b", x: -12.2, z: -11, w: 1.3, d: 3.6 },
  { id: "support-screens", x: -15, z: -12.6, w: 8.4, d: 0.5 },
];

export const CAMPUS_COLLIDERS: Collider[] = [...WALL_COLLIDERS, ...FURNITURE_COLLIDERS];

const preview = (text: string) => `مسار معاينة — ${text}`;

export const CAMPUS_STAFF: CampusStaff[] = [
  {
    id: "reception",
    room: "lobby",
    role: "مسؤول الاستقبال",
    specialty: "الإرشاد وتوجيهك إلى المكتب المتخصص",
    position: { x: 0, z: 3.7 },
    facing: 0,
    female: false,
    suit: "#1d2947",
    accent: "#c9a45c",
    skin: "#c68863",
    greeting: "أهلًا بك في مقر الأكاديمية. قل لي ما تحتاجه وأدلك إلى المكتب المتخصص مباشرة، لا إلى رد عام.",
    topics: [
      { id: "where", question: "أين أذهب لسؤالي؟", answer: preview("في النسخة المتصلة يفهم الاستقبال موضوعك ويحوّلك داخليًا إلى المتخصص، أو يرسم لك خطًا مضيئًا إلى مكتبه ويفتح حواره، بدل أن يجيب خارج تخصصه.") },
      { id: "tour", question: "ما أقسام المقر؟", answer: preview("القبول والتسجيل، والمشرفون والدكاترة، والإدارة، والدعم الفني، وكلها تفتح من الممر الرئيسي خلفي. استخدم «الوصول السريع» أعلى الشاشة إن أردت الانتقال فورًا.") },
      { id: "visitor", question: "أنا زائر، ماذا يظهر لي؟", answer: preview("الزائر يرى المعلومات العامة فقط. الطالب المسجل يرى بياناته هو وحده، والمشرف البشري يرى طلابه فقط؛ حدود الخصوصية هذه جزء من عقد الربط قبل أي اتصال.") },
    ],
  },
  {
    id: "admissions-officer",
    room: "admissions",
    role: "مسؤول القبول والتسجيل",
    specialty: "البرامج والشروط والوثائق ونمط الدراسة وخطوات التسجيل",
    position: { x: 13.4, z: -11 },
    facing: 0,
    female: false,
    suit: "#14324f",
    accent: "#2e7fa8",
    skin: "#a96f4c",
    greeting: "أنا مسؤول القبول والتسجيل. مجالي البرامج وشروطها ووثائقها ونمط الدراسة وكل خطوة في التسجيل.",
    topics: [
      { id: "register", question: "كيف أسجل في برنامج؟", answer: preview("في النسخة المتصلة أقرأ البرامج المفتوحة وشروطها ووثائقها من بيانات المنصة الحية، وأمشي معك خطوة خطوة: اختيار البرنامج ونمط الدراسة، ما ينقصك من وثائق، ثم زر الفعل الحقيقي الذي يبدأ طلبك. لا أسعار ولا شروط منسوخة هنا قد تتقادم.") },
      { id: "mode", question: "ما الفرق بين أنماط الدراسة؟", answer: preview("المكتب المتصل يشرح الأنماط المتاحة فعلًا للبرنامج الذي اخترته من إعداداته الحية، وما يعنيه كل نمط لك قبل أن تقدم، لا شرحًا عامًا قد لا ينطبق على برنامجك.") },
      { id: "status", question: "ما حالة طلب الالتحاق الخاص بي؟", answer: preview("بعد الربط وتسجيل دخولك أقرأ طلبك أنت فقط: أين وصل، ما المانع إن وجد، وما خطوتك التالية بالضبط مع زرها. في هذه المعاينة لا توجد بيانات شخصية أصلًا.") },
    ],
  },
  {
    id: "finance-scholarships",
    room: "admissions",
    role: "مسؤولة الدفع والمنح",
    specialty: "طرق الدفع والأقساط والمنح والإعفاءات والفواتير",
    position: { x: 16.6, z: -11 },
    facing: 0,
    female: true,
    suit: "#233a5e",
    accent: "#c9a45c",
    skin: "#d9a07a",
    greeting: "أنا مسؤولة الدفع والمنح. اسألني عن طرق الدفع والأقساط والمنح والإعفاءات وفواتيرك.",
    topics: [
      { id: "pay", question: "كيف أدفع، وبكل التفاصيل؟", answer: preview("في النسخة المتصلة تأتي طرق الدفع والمبالغ والفواتير من البيانات الحية لبرنامجك وحسابك، وأشرح ترتيب الخطوات وما يحدث بعد كل خطوة. أنا لا أؤكد دفعًا بنفسي أبدًا؛ التأكيد يبقى بيد الإدارة كما هو اليوم.") },
      { id: "scholarship", question: "هل توجد منح أو إعفاءات؟", answer: preview("المكتب المتصل يقرأ المنح المفتوحة فعلًا وشروطها الحية ويقول لك ما ينطبق عليك وكيف تقدم، من دون وعد بمنحة أو مقعد. لا نسب ولا أرقام ثابتة مكتوبة في المشهد ثلاثي الأبعاد.") },
      { id: "installments", question: "هل يمكنني التقسيط أو الاسترداد؟", answer: preview("الجواب المتصل يبنى على إعدادات المنصة وحالة التحاقك أنت ضمن المسموح، ويفرّق بين ما هو متاح لك الآن وما يحتاج قرار إدارة، ويحوّلك للبشري عند أي تعارض بدل التخمين.") },
    ],
  },
  {
    id: "academic-supervisor",
    room: "supervisors",
    role: "المشرف الأكاديمي",
    specialty: "وحداتك وواجباتك ومواعيدك ومحاضراتك وتقدمك",
    position: { x: 2.2, z: -4.6 },
    facing: 0.4,
    female: false,
    suit: "#2c3e57",
    accent: "#7fb3d5",
    skin: "#c68863",
    greeting: "أنا المشرف الأكاديمي. مجالي دراستك نفسها: الوحدات والواجبات والمواعيد والتقدم.",
    topics: [
      { id: "progress", question: "أين وصلت في دراستي؟", answer: preview("بعد الربط أقرأ حالتك الفعلية: وحداتك وواجباتك ومواعيدك ومحاولاتك، وأقول لك ما التالي بالضبط مع زر يفتحه، لا نصيحة عامة.") },
      { id: "semester-two", question: "كيف أنتقل إلى الفصل الثاني؟", answer: preview("الجواب المتصل يسمي حالتك أنت: هل نتيجتك مرفوعة ومعتمدة، وهل شرط فتح الفصل التالي متحقق، وإن لم يكن فما المانع بالاسم وما الخطوة التي تفتحه. مثال العقد: إن كان الفصل الثاني مقفلًا لأن نتيجة الأول غير مرفوعة أو غير معتمدة، أقول ذلك صراحة بدل «قدم التماسًا» عمومًا.") },
      { id: "thesis", question: "ماذا عن المحاضرات والرسالة والشهادة؟", answer: preview("كل موضوع عند مكتبه المختص بحسب مرحلتك الفعلية في البيانات، مع تحويل داخلي إن سألت المكتب الخطأ، وزر فعل حقيقي عند وجوده فقط.") },
    ],
  },
  {
    id: "exams-appeals",
    room: "supervisors",
    role: "مسؤولة الامتحانات والالتماسات",
    specialty: "الامتحانات والمحاولات والالتماسات وتجديد الفصل",
    position: { x: 7.8, z: -4.6 },
    facing: -0.4,
    female: true,
    suit: "#1f4d5a",
    accent: "#c9a45c",
    skin: "#b97f57",
    greeting: "أنا مسؤولة الامتحانات والالتماسات. اسألني عن امتحان أو محاولة أو التماس أو تجديد فصل.",
    topics: [
      { id: "appeal", question: "كيف أقدم التماسًا؟", answer: preview("في النسخة المتصلة أحدد أولًا أي التماس ينطبق على حالتك من الأنواع الموجودة فعلًا في المنصة، وهل أنت مؤهل الآن ولماذا، وأين الزر بالضبط. إن كان المانع شيئًا آخر، كنتيجة غير معتمدة، أسميه وأدلك على خطوته بدل التماس لا يفيدك.") },
      { id: "attempts", question: "كم محاولة بقيت لي؟", answer: preview("المحاولات والمواعيد والدرجات تأتي من سجلك الحي وحده، لا من أرقام مكتوبة هنا. إن نقصت معلومة أو تعارضت، أقول ما لا أعرفه وأحوّلك للإدارة أو المشرف البشري.") },
      { id: "renew", question: "انتهت مدة فصلي، ماذا أفعل؟", answer: preview("المكتب المتصل يفحص حالتك ويدلك على مسار التجديد أو التمديد المتاح لك فعلًا وزرّه، ويفرّق بين ما تستطيع فعله بنفسك وما يحتاج قرارًا بشريًا.") },
    ],
  },
  {
    id: "administration",
    room: "administration",
    role: "مسؤول الإدارة",
    specialty: "التصعيد والقرارات وما تعذر على المكاتب الأخرى",
    position: { x: -5, z: -11.4 },
    facing: 0,
    female: false,
    suit: "#171d2e",
    accent: "#c9a45c",
    skin: "#a96f4c",
    greeting: "أنا مسؤول الإدارة. ما تعذر على مكتب متخصص، أو احتاج قرارًا بشريًا، يصل إلى هنا بسياقه.",
    topics: [
      { id: "escalate", question: "مشكلتي لم تُحل عند المكتب", answer: preview("في النسخة المتصلة يصل التصعيد بسياقه الكامل: من أنت، ماذا فُحص، وأين التعارض، فلا تعيد شرح قصتك من الصفر. القرارات البشرية تبقى بشرية؛ المقر يرتب ويوصل ولا يخترع قرارًا.") },
      { id: "unknown", question: "ماذا لو لم يعرف المكتب الجواب؟", answer: preview("القاعدة في عقد الربط: يقول ما لا يعرفه صراحة ويحوّل للإدارة أو البشري. لا تخمين نموذج، ولا زر مخترع، ولا رقم من الذاكرة.") },
    ],
  },
  {
    id: "support",
    room: "support",
    role: "مسؤول الدعم الفني",
    specialty: "الحساب والدخول والأعطال والوصول إلى المنصة",
    position: { x: -15, z: -4.8 },
    facing: 0,
    female: false,
    suit: "#14283c",
    accent: "#35b6c9",
    skin: "#d9a07a",
    greeting: "أنا مسؤول الدعم الفني. الحساب والدخول والأعطال والوصول مجالي.",
    topics: [
      { id: "login", question: "لا أستطيع الدخول إلى حسابي", answer: preview("في النسخة المتصلة أفحص ما يسمح به حسابك وصلاحياتك وأمشي معك في خطوات الاستعادة الحقيقية بأزرارها، من دون طلب كلمة مرورك أو رؤيتها أبدًا.") },
      { id: "bug", question: "زر أو صفحة لا تعمل", answer: preview("المكتب المتصل يجمع السياق الدقيق: أين كنت وماذا ضغطت وماذا ظهر، ويحوّله بلاغًا مرتبًا بدل وصف عام، ويقول لك ما تستطيع تجربته الآن بأمان.") },
    ],
  },
];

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

export function nearestStaff(pos: Vec2, staff: CampusStaff[] = CAMPUS_STAFF): CampusStaff | null {
  let best: CampusStaff | null = null;
  let bestDistance = TALK_RADIUS;
  for (const person of staff) {
    const distance = Math.hypot(pos.x - person.position.x, pos.z - person.position.z);
    if (distance <= bestDistance) {
      best = person;
      bestDistance = distance;
    }
  }
  return best;
}
