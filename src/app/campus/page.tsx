import type { Metadata } from "next";
import CampusPreview from "@/components/campus/CampusPreview";

/**
 * Walkable 3D headquarters preview, reached directly at /campus only.
 * No shell, no auth, no database and no student data; three.js loads lazily
 * inside the client component. Not linked from the homepage or dashboards
 * until the owner approves the look and movement.
 */
export const metadata: Metadata = {
  title: "مقر الأكاديمية الافتراضي",
  description: "معاينة تجريبية قابلة للتجول لمقر الأكاديمية الأمريكية للاستشارات والتدريب",
  robots: { index: false, follow: false },
};

export default function CampusPage() {
  return <CampusPreview />;
}
