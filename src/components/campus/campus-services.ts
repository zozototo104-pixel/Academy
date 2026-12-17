import { directory } from "./campus-data";

export const visits = [
  { id: "register", label: "أسجّل في برنامج", match: /تسجيل|سجل|التحاق|قبول|برنامج|تقديم/ },
  { id: "status", label: "أتتبّع طلبي", match: /طلب|تتبع|متابع.*قبول/ },
  { id: "pay", label: "أدفع فاتورة", match: /دفع|ادفع|سدد|سداد|فاتور|رسوم/ },
  { id: "scholarship", label: "أستفسر عن منحة", match: /منح|اعفاء/ },
  { id: "contact", label: "أسأل مشرفي", match: /مشرف|اشراف/ },
  { id: "lecture", label: "أحضر محاضرة", match: /محاضر|لقاء|زوم/ },
  { id: "appeal", label: "امتحان أو التماس", match: /امتحان|اختبار|التماس/ },
  { id: "login", label: "أحتاج دعمًا", match: /دخول|حساب|مرور|دعم/ },
];
export function suggest(question: string) {
  const q = question.replace(/[أإآ]/g,"ا").replace(/[ً-ْـ]/g,"");
  return visits.filter(v => v.match.test(q));
}
export function deskFor(topic: string) {
  return directory.find(p => p.topics.some(t => t.id === topic));
}

const apply = ["ابدأ طلب الالتحاق", "/apply"];
const track = ["تتبّع طلبك", "/apply?tab=track"];
const payment = ["افتح فواتيرك", "/dashboard?tab=payments"];
const message = ["افتح الإشراف والمراسلة", "/dashboard?tab=supervision"];
const help = ["تواصل مع الأكاديمية", "/contact"];
const dashboard = ["افتح لوحة الطالب", "/dashboard"];
export const services: Record<string, string[][]> = {
  register: [["تصفّح البرامج", "/programs"], apply], mode: [apply], status: [track],
  pay: [payment, track], installments: [payment, help], scholarship: [apply, help],
  contact: [message], lesson: [message], lecture: [["افتح المحاضرات", "/dashboard?tab=lectures"]],
  progress: [["جدول الدراسة", "/dashboard?section=schedule"]], "semester-two": [dashboard, message],
  thesis: [dashboard], appeal: [dashboard, message], attempts: [dashboard], renew: [dashboard, help],
  escalate: [help], unknown: [help], bug: [help], login: [["تسجيل الدخول", "/login"], help],
  visitor: [["تصفّح البرامج", "/programs"]],
};
