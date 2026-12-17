import { directory, faculty } from "./campus-data";
import { pathForView } from "../../lib/app-routes";

export { suggest, visits } from "../../lib/campus-intents";

export function deskFor(topic: string) {
  // Some academic topics are also offered in general guidance downstairs.
  const offers = (p: (typeof directory)[number]) => p.topics.some(t => t.id === topic);
  return faculty.find(offers) ?? directory.find(offers);
}

const apply = ["ابدأ طلب الالتحاق", pathForView("apply")];
const track = ["تتبّع طلبك", pathForView("apply", { tab: "track" })];
const tab = (label: string, name: string) => [label, pathForView("dashboard", { tab: name })];
const admin = tab("مراسلة الإدارة", "messages");
const payment = tab("افتح فواتيرك", "payments");
const message = tab("افتح الإشراف والمراسلة", "supervision");
const help = ["تواصل مع الأكاديمية", pathForView("contact")];
const dashboard = ["افتح لوحة الطالب", pathForView("dashboard")];
const programs = ["تصفّح البرامج", pathForView("programs")];

export const services: Record<string, string[][]> = {
  register: [apply, track, programs], mode: [programs, apply], status: [track],
  pay: [payment, track, help], installments: [payment, help], scholarship: [apply, payment, track, help],
  contact: [message], lesson: [message], lecture: [tab("افتح المحاضرات", "lectures")],
  progress: [["جدول الدراسة", pathForView("dashboard", { section: "schedule" })]], "semester-two": [dashboard, message],
  research: [tab("بحث التخرج والمناقشة", "thesis"), tab("بوابة الباحث", "researcher")],
  certificates: [tab("شهاداتي", "certs"), ["تحقّق من شهادة", pathForView("verify")]],
  thesis: [tab("بحث التخرج والمناقشة", "thesis"), tab("شهاداتي", "certs"), tab("بوابة الباحث", "researcher")],
  appeal: [dashboard, message, admin], attempts: [dashboard, admin], renew: [dashboard, admin, help],
  escalate: [help], unknown: [help], bug: [help], login: [["تسجيل الدخول", pathForView("auth")], help],
  visitor: [programs],
};
