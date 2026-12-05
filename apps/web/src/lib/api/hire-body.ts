/** API bodies use snake_case; the hire library uses camelCase. Only keys that were sent are passed on. */
const MAP = [
  ["start_date", "startDate"],
  ["manager_user_id", "managerUserId"],
  ["hire_type", "hireType"],
  ["department", "department"],
  ["location", "location"],
  ["work_arrangement", "workArrangement"],
  ["preferred_name", "preferredName"],
  ["contact_email", "contactEmail"],
  ["job_title", "jobTitle"],
  ["time_zone", "timeZone"],
  ["work_email", "workEmail"],
  ["external_ref", "externalRef"],
] as const;

export function hireDetailsFromBody(body: Partial<Record<(typeof MAP)[number][0], string | null>>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [snake, camel] of MAP) if (body[snake] !== undefined) out[camel] = body[snake];
  return out;
}
