/** API bodies use snake_case; the hire library uses camelCase. Only keys that were sent are passed on. */
export function hireDetailsFromBody(body: {
  start_date?: string | null;
  manager_id?: string | null;
  hire_type?: string | null;
  department?: string | null;
  location?: string | null;
  work_arrangement?: string | null;
}): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (body.start_date !== undefined) out.startDate = body.start_date;
  if (body.manager_id !== undefined) out.managerId = body.manager_id;
  if (body.hire_type !== undefined) out.hireType = body.hire_type;
  if (body.department !== undefined) out.department = body.department;
  if (body.location !== undefined) out.location = body.location;
  if (body.work_arrangement !== undefined) out.workArrangement = body.work_arrangement;
  return out;
}
