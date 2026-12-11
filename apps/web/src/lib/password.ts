import { DEFAULT_POLICY, passwordProblem, type AccountSecurityPolicy } from "./account-security";

/**
 * Shared by first-run setup, invites, password reset, and the personal password change, so the
 * workspace's password policy (#234) applies to every way of choosing a password. Load the policy
 * with `getAccountSecurityPolicy()`. `context` is the person's name and email, so a bare name or
 * email address is refused.
 */
export function readPassword(
  form: FormData,
  policy: Pick<AccountSecurityPolicy, "passwordMinLength" | "blockCommonPasswords"> = DEFAULT_POLICY,
  context: readonly string[] = [],
): { password: string } | { error: string } {
  const password = form.get("password");
  const confirm = form.get("confirm");
  if (typeof password !== "string") return { error: "Enter a password." };
  const problem = passwordProblem(password, policy, context);
  if (problem) return { error: problem };
  if (password !== confirm) return { error: "Passwords don't match." };
  return { password };
}

/** The parts of an email address and a name that a password should not simply be. */
export function passwordContext(name: string | null | undefined, email: string | null | undefined): string[] {
  const words = [name ?? "", (name ?? "").split(/\s+/).join(""), (email ?? "").split("@")[0] ?? ""];
  return words.map((w) => w.trim()).filter(Boolean);
}

/** A 32-byte base64url token from newToken(). */
export function isResetToken(value: string): boolean {
  return /^[A-Za-z0-9_-]{43}$/.test(value);
}
