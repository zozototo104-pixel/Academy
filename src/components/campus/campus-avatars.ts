export const CAMPUS_VISITOR_MODEL = "man-suit";
export const CAMPUS_RECEPTIONIST_MODEL = "campus-receptionist";
export const CAMPUS_STAFF_MODEL = "woman-suit";

export function defaultStaffModel(id: string) {
  return id === "reception" ? CAMPUS_RECEPTIONIST_MODEL : CAMPUS_STAFF_MODEL;
}

/** An assigned advisor's name is not evidence about their appearance. */
export function showNeutralAdvisor(hasAssignedAdvisor: boolean) {
  return hasAssignedAdvisor;
}
