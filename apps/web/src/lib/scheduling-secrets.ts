import { openSecret, sealSecret } from "./secret-encryption";

const SCHEDULING_CONTEXT = { purpose: "scheduling.email_body" as const };

export function sealSchedulingBody(body: string): string {
  return sealSecret(body, SCHEDULING_CONTEXT);
}

export function openSchedulingBody(value: string): string {
  return openSecret(value, SCHEDULING_CONTEXT);
}
