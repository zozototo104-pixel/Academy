import type { Metadata } from "next";
import {directorPreviewEnabled} from "@/lib/campus-director-eligibility";
import CampusPreview from "@/components/campus/CampusPreview";

// The entry point controls only the exit destination. APIs check the session independently.
export const metadata: Metadata = {
  title: "مقر الأكاديمية الافتراضي",
  description: "معاينة تجريبية قابلة للتجول لمقر الأكاديمية الأمريكية للاستشارات والتدريب",
  robots: { index: false, follow: false },
};

export default async function CampusPage({ searchParams }: { searchParams: Promise<{ from?: string | string[] }> }) {
  const { from } = await searchParams;
  const exitHref = from === "admin" ? "/admin" : from === "student" ? "/dashboard" : "/";
  return <CampusPreview directorEnabled={directorPreviewEnabled({VERCEL_ENV:process.env.VERCEL_ENV,AACT_CAMPUS_DIRECTOR_QA:process.env.AACT_CAMPUS_DIRECTOR_QA})} exitHref={exitHref} />;
}
