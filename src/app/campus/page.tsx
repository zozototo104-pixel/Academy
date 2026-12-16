import type { Metadata } from "next";
import CampusPreview from "@/components/campus/CampusPreview";

/**
 * Walkable 3D headquarters preview, reached directly at /campus only.
 * Campus code itself reads no auth, database or student data, and three.js
 * loads lazily inside the client component. The shared root layout still
 * mounts its cached site announcements (hidden here) and performance
 * monitor, as on every route — the documented isolation decision is in
 * docs/campus-preview.md. Not linked from the homepage or dashboards until
 * the owner approves the look and movement.
 */
export const metadata: Metadata = {
  title: "مقر الأكاديمية الافتراضي",
  description: "معاينة تجريبية قابلة للتجول لمقر الأكاديمية الأمريكية للاستشارات والتدريب",
  robots: { index: false, follow: false },
};

export default function CampusPage() {
  return <CampusPreview />;
}
