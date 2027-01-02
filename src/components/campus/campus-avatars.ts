export const CAMPUS_VISITOR_MODEL = "man-suit";
export const CAMPUS_RECEPTIONIST_MODEL = "campus-receptionist";
export const CAMPUS_STAFF_MODEL = "woman-suit";

export interface CampusCharacterLook {
  scale: number;
  tint?: string;
  hair?: string;
  blouse?: string;
  envMapIntensity?: number;
}

/**
 * Consistent heights and non-crushed office-distinct palettes for all 12 campus
 * figures (the visitor plus all 11 staffed/directory positions). Multipliers
 * stay bright enough to avoid dark silhouettes against the GLB navy cloth maps.
 */
export const CAMPUS_CHARACTER_LOOKS: Readonly<Record<string, CampusCharacterLook>> = {
  visitor: { scale: 0.99, tint: "#8ea0c4", hair: "#1e150e" },
  reception: { scale: 1.0, tint: "#6f86a8", blouse: "#f6ead6", hair: "#241913" },
  "admissions-officer": { scale: 0.99, tint: "#b8c8e2", blouse: "#f8f1e5", hair: "#2b1d13" },
  "finance-scholarships": { scale: 1.0, tint: "#8fa8c2", blouse: "#edd9b4", hair: "#3d291c" },
  "academic-supervisor": { scale: 1.01, tint: "#7a99b0", blouse: "#e7efe8", hair: "#201712" },
  "exams-appeals": { scale: 1.01, tint: "#bdd4cf", blouse: "#f2e7d5", hair: "#1a130f" },
  administration: { scale: 1.0, tint: "#b8a394", blouse: "#f5efe6", hair: "#3b3532" },
  support: { scale: 0.98, tint: "#9eb8d6", blouse: "#e8f2f5", hair: "#17120e" },
  advisor: { scale: 1.01, tint: "#6e96a2", blouse: "#f2e6cf", hair: "#261b14" },
  lecturer: { scale: 1.0, tint: "#a898b8", blouse: "#f6efe4", hair: "#2f2017" },
  "faculty-exams": { scale: 1.01, tint: "#98bdb5", blouse: "#f4ebda", hair: "#1f1712" },
  research: { scale: 0.99, tint: "#7da8a3", blouse: "#f4dfad", hair: "#5a3d2f" },
};

export function characterLook(id: string): CampusCharacterLook {
  return CAMPUS_CHARACTER_LOOKS[id] ?? { scale: 1.0, tint: "#8ea0b8", blouse: "#f4eee4" };
}

export function defaultStaffModel(id: string) {
  return id === "reception" ? CAMPUS_RECEPTIONIST_MODEL : CAMPUS_STAFF_MODEL;
}

/** An assigned advisor's name is not evidence about their appearance. */
export function showNeutralAdvisor(hasAssignedAdvisor: boolean) {
  return hasAssignedAdvisor;
}
