import { inArray } from "drizzle-orm";
import { settings } from "@pennyats/db";
import { db } from "./db";
import { can, type Actor } from "./permissions";
import { saveAuditedSetting } from "./privacy";
import { flatReasons, ORG_LIST_KEYS, readDefaultStages, readReasonGroups, readStringList, type ReasonGroup } from "./org-lists";

export type OrgLists = {
  rejectionReasons: ReasonGroup[];
  departments: string[];
  locations: string[];
  defaultStages: string[];
};

/** The workspace's lists, with built-in defaults for any never saved. */
export async function getOrgLists(): Promise<OrgLists> {
  const rows = await db().select().from(settings).where(inArray(settings.key, Object.values(ORG_LIST_KEYS)));
  const v = (key: string) => rows.find((r) => r.key === key)?.value;
  return {
    rejectionReasons: readReasonGroups(v(ORG_LIST_KEYS.rejectionReasons)),
    departments: readStringList(v(ORG_LIST_KEYS.departments)),
    locations: readStringList(v(ORG_LIST_KEYS.locations)),
    defaultStages: readDefaultStages(v(ORG_LIST_KEYS.defaultStages)),
  };
}

/** The standard rejection reasons as a flat list, for validating a rejection. */
export async function getRejectionReasons(): Promise<string[]> {
  return flatReasons((await getOrgLists()).rejectionReasons);
}

/** Needs `settings.manage`. Audited with before and after. */
export async function saveOrgList<K extends keyof OrgLists>(user: Actor & { id: string }, list: K, value: OrgLists[K]): Promise<{ ok: true } | { ok: false; error: string }> {
  if (!can(user, "settings.manage")) return { ok: false, error: "You do not have access to change organization settings." };
  await saveAuditedSetting(ORG_LIST_KEYS[list], value, user.id);
  return { ok: true };
}
