/** Optional self-identification values accepted by the public apply action. */
export const EEO_GENDERS = ["Woman", "Man", "Non-binary"] as const;
export const EEO_RACE_ETHNICITIES = [
  "American Indian or Alaska Native",
  "Asian",
  "Black or African American",
  "Hispanic or Latino",
  "Middle Eastern or North African",
  "Native Hawaiian or Other Pacific Islander",
  "White",
  "Two or more races",
] as const;

export function parseEeo(form: FormData): { gender: string | null; raceEthnicity: string | null } | null {
  const gender = form.get("eeoGender");
  const raceEthnicity = form.get("eeoRaceEthnicity");
  if (typeof gender !== "string" || typeof raceEthnicity !== "string") return null;
  if (gender && !EEO_GENDERS.some((value) => value === gender)) return null;
  if (raceEthnicity && !EEO_RACE_ETHNICITIES.some((value) => value === raceEthnicity)) return null;
  return gender || raceEthnicity ? { gender: gender || null, raceEthnicity: raceEthnicity || null } : null;
}
