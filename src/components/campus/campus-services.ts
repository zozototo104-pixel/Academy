import { directory, faculty } from "./campus-data";
import { pathForView } from "../../lib/app-routes";

// Keep the default shortcuts short. Specific phrases take precedence over
// generic words like طلب and برنامج, while still offering other matches.
export const visits = [
  { id: "register", label: "أسجّل في برنامج", match: /تسجيل|سجل|التحاق|قبول|برنامج|تقديم|تخصص|اعتماد باحث|معادل/ },
  { id: "status", label: "أتتبّع طلبي", match: /طلب|تتبع|متابع.*قبول|مستند|مرفق|وثيق|وثائق|اوراق/ },
  { id: "pay", label: "أدفع فاتورة", match: /دفع(?!تي|ة|ات|ه)|سدد|سداد|فاتور|فواتير|رسوم/ },
  { id: "scholarship", label: "أستفسر عن منحة", match: /منح|اعفاء/ },
  { id: "contact", label: "أسأل مشرفي", match: /مشرف|اشراف/ },
  { id: "lecture", label: "أحضر محاضرة", match: /محاضر|لقاء|زوم|zoom|دفعتي/ },
  { id: "appeal", label: "امتحان أو التماس", match: /امتحان|اختبار|التماس|اعتراض/ },
  { id: "login", label: "أحتاج دعمًا", match: /دخول|حساب|مرور|دعم/ },
  { id: "research", label: "البحوث والمناقشات", match: /(?:^|\s)(?:ال)?بحث|بحوث|ابحاث|رسالتي|رسالة (ال)?(ماجستير|دكتوراه)|اطروح|مناقش|تخرج/ },
  { id: "certificates", label: "شهاداتي", match: /شهاد|وثيقة التخرج/ },
  { id: "semester-two", label: "فتح الفصل الثاني", match: /فصل.*(ثاني|تاني|٢|2|مقفل|مغلق|مسكر)|فتح الفصل/ },
  { id: "installments", label: "التقسيط والاسترداد", match: /قسط|اقساط|تقسيط|استرد|استرجاع (ال)?رسوم/ },
  { id: "progress", label: "تقدّمي وجدولي", match: /تقدمي|وصلت|جدول|وحدات/ },
  { id: "mode", label: "أنماط الدراسة", match: /نمط|انماط|دراس.*ذاتي|ذكاء اصطناعي|محاضر بشري/ },
  { id: "attempts", label: "محاولات الامتحان", match: /محاول/ },
  { id: "renew", label: "تجديد الفصل", match: /تجديد|اجدد|انتهت مدة/ },
  { id: "bug", label: "عطل تقني", match: /عطل|خلل|لا يعمل|لا تعمل|مش شغال|خطا/ },
  { id: "escalate", label: "أراجع الإدارة", match: /تصعيد|اشتك|شكوى|ادارة/ },
];

export function suggest(question: string) {
  const q = question.normalize("NFKC").toLowerCase().replace(/[أإآٱ]/g, "ا")
    .replace(/[ً-ْـٰ]/g, "").replace(/\s+/g, " ").trim();
  const matches = visits.filter(v => v.match.test(q));
  const preferred = [
    "bug", "escalate", "installments", "scholarship", "attempts", "renew",
    "semester-two", "mode", "certificates", "research", "thesis", "appeal", "contact", "lecture",
    "pay", "progress", "login",
  ];
  if (/تتبع|متابع|حال[ةه]|طلبي|مستند|مرفق|وثيق|وثائق|اوراق/.test(q)) preferred.push("status");
  preferred.push("register");
  if (!preferred.includes("status")) preferred.push("status");
  return matches.sort((a, b) => preferred.indexOf(a.id) - preferred.indexOf(b.id));
}

export function deskFor(topic: string) {
  // Some academic topics are also offered in general guidance downstairs.
  const offers = (p: (typeof directory)[number]) => p.topics.some(t => t.id === topic);
  return faculty.find(offers) ?? directory.find(offers);
}

const apply = ["ابدأ طلب الالتحاق", pathForView("apply")];
const track = ["تتبّع طلبك", pathForView("apply", { tab: "track" })];
const tab = (label: string, name: string) => [label, pathForView("dashboard", { tab: name })];
const payment = tab("افتح فواتيرك", "payments");
const message = tab("افتح الإشراف والمراسلة", "supervision");
const help = ["تواصل مع الأكاديمية", pathForView("contact")];
const dashboard = ["افتح لوحة الطالب", pathForView("dashboard")];
const programs = ["تصفّح البرامج", pathForView("programs")];

export const services: Record<string, string[][]> = {
  register: [programs, apply], mode: [programs, apply], status: [track],
  pay: [payment, track], installments: [payment, help], scholarship: [apply, help],
  contact: [message], lesson: [message], lecture: [tab("افتح المحاضرات", "lectures")],
  progress: [["جدول الدراسة", pathForView("dashboard", { section: "schedule" })]], "semester-two": [dashboard, message],
  research: [tab("بحث التخرج والمناقشة", "thesis"), tab("بوابة الباحث", "researcher")],
  certificates: [tab("شهاداتي", "certs")],
  thesis: [tab("بحث التخرج والمناقشة", "thesis"), tab("شهاداتي", "certs"), tab("بوابة الباحث", "researcher")],
  appeal: [dashboard, message], attempts: [dashboard], renew: [dashboard, help],
  escalate: [help], unknown: [help], bug: [help], login: [["تسجيل الدخول", pathForView("auth")], help],
  visitor: [programs],
};
