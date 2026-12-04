# Account security: sessions and two-factor sign-in

This covers account security: active session revocation and optional authenticator-app (TOTP) two-factor sign-in with single-use recovery codes ([#103](https://github.com/PennyATS/PennyATS/issues/103)), and the workspace policy for password rules, session timeouts, and required two-factor sign-in ([#234](https://github.com/PennyATS/PennyATS/issues/234)).

## Active sessions

Every signed-in person can review their active sessions under **Admin or More → Active sessions**, end one other session, or end all other sessions. An administrator can end another person's sessions on the Users page after checking the confirmation box. Revocation deletes the stored session hash (and any pending MFA challenge for that user); that browser loses access on its next request. The current browser can use the existing sign-out action.

Session cookies are HTTP-only and contain a random token; the database stores only its SHA-256 hash. The settings page shows creation and expiry in UTC, not token values. How long a session lasts is set by the [security policy](#workspace-security-policy-234). Session changes write audit events without token or candidate data. Password reset and account deactivation end all sessions for that account.

## Optional TOTP two-factor sign-in

Every signed-in person can enroll an authenticator app under **Admin or More → Account security**:

1. Click **Start two-factor setup**. PennyATS generates a 160-bit TOTP secret (6 digits, SHA-1, 30-second interval), encrypts it on the server, and renders a QR code plus the manual Base32 setup key.
2. Scan the QR code or enter the setup key in an authenticator app, then submit a live 6-digit code. Two-factor sign-in stays inactive until a valid code is confirmed, so abandoning setup cannot lock an account out.
3. On confirmation, PennyATS generates **10 single-use recovery codes** and shows them **once**. Only domain-separated SHA-256 hashes bound to the user ID are stored in `user_recovery_codes`. Reloading or leaving the page permanently hides both the setup key and the plaintext recovery codes.

### Sign-in, password reset, and abuse protections

- **Unenrolled accounts** continue to sign in normally with email and password.
- **Enrolled accounts** receive a short-lived (5-minute), HTTP-only `pennyats_challenge` cookie after verifying their password on `/login` or resetting their password via `/reset/<token>`. That challenge cannot access protected pages, server actions, or API routes. A normal `pennyats_session` is created only after verifying a valid 6-digit TOTP code or an unused recovery code at `/login/mfa`.
- **Replay and brute-force protection**: accepted TOTP time steps are recorded monotonically (`last_used_step`) so a code cannot be replayed in the same or trailing 30-second window. Challenges are invalidated after 5 failed attempts, and verification endpoints enforce per-account and per-IP rate limits.

### Recovery and sensitive settings changes

- Entering a recovery code on `/login/mfa` consumes it atomically (`used_at IS NULL`) so concurrent submissions cannot reuse the same code.
- **Regenerating recovery codes** or **turning off two-factor sign-in** in **Account security** requires:
  1. **Recent password reauthentication** on the current session (within the last 10 minutes, refreshable via **Confirm your password** on the page), and
  2. **A current second factor** (a valid 6-digit authenticator code or an unused recovery code).
- **Lost authenticator device**: keep at least two recovery codes saved. Sign in with one recovery code, then open **Account security** within 10 minutes and enter a second recovery code to turn off two-factor sign-in before enrolling a replacement device. If both the authenticator device and all recovery codes are lost, an operator with database owner access must verify the person's identity out of band and delete their `user_mfa` row so they can sign in and re-enroll.

## Encryption keys and effect of losing a key

TOTP secrets in `user_mfa` are sealed with versioned AES-256-GCM (`pam1.<keyId>.<nonce>.<tag>.<ciphertext>`) with the user ID bound as authenticated context, following the keyring pattern introduced in [#182](https://github.com/PennyATS/PennyATS/pull/182) without requiring that PR at runtime:

- **Default key (`auth1`)**: derived with domain separation from `AUTH_SECRET`. Keep `AUTH_SECRET` backed up alongside database backups.
- **Optional dedicated keyring**: self-hosters who want independent key custody or rotation for MFA secrets can configure:

```text
PENNYATS_MFA_KEYS=mfa2026=<32 random bytes encoded as base64url>
PENNYATS_MFA_ACTIVE_KEY=mfa2026
```

Keep previous key IDs in `PENNYATS_MFA_KEYS` while rotating `PENNYATS_MFA_ACTIVE_KEY`; verified TOTP sign-ins opportunistically re-encrypt older secrets under the active key.

**Effect of losing the encryption key**: if `AUTH_SECRET` (when using `auth1`) or a key in `PENNYATS_MFA_KEYS` is lost and cannot be restored from key backups, PennyATS cannot decrypt TOTP secrets sealed with that key, so 6-digit authenticator codes will fail closed. Because recovery codes are stored as SHA-256 hashes rather than encrypted with the MFA key, enrolled users who still have unused recovery codes can sign in with a recovery code and use a second recovery code in **Account security** to turn off and re-enroll MFA under the new key. Users without recovery codes will need an operator to clear their `user_mfa` row after identity verification.

## Audit trail and demo mode

MFA enrollment (`mfa_enrolled`), disablement (`mfa_disabled`), recovery-code consumption (`mfa_recovery_code_used`), and recovery-code regeneration (`mfa_recovery_codes_regenerated`) write to the existing `audit_log` table without secrets, QR provisioning URIs, or codes. Row-level security restricts `user_mfa` and `user_recovery_codes` to the owning user or system auth flows. The public demo (`DEMO_MODE=true`) blocks all session and MFA mutations because visitors share its synthetic accounts.

## Workspace security policy (#234)

Admins with the `settings.manage` permission set the policy under **Settings, Security policy**. It is stored in the `settings` table under `account_security`, holds no secrets, and every change is written to the audit log with before and after values. Defaults match how PennyATS behaved before the page existed: 30-day sessions, no idle timeout, optional MFA, and a 10-character minimum password. API keys are not affected by session timeouts or MFA requirements, because they authenticate with their own scoped key, not a browser session. The public demo (`DEMO_MODE=true`) blocks changes and never enforces MFA, because visitors share its accounts.

### Password policy

- **Minimum length** (8 to 64, default 10) and **refuse common passwords** (on by default).
- Applied to every way of choosing a password: first-run setup, accepting an invite, resetting with a link, and changing it on Account security. They all go through `readPassword` (`lib/password.ts`).
- The common-password check is a floor, not a breach database. It refuses a short built-in list of the most used passwords and their usual variations (`Password123!`, `p@ssw0rd`), runs and repeats (`12345678`, `abcabcabc`, a keyboard row), and a bare name or email name for the person setting the password. It never requires symbols, digits, or capitals: composition rules push people toward predictable passwords, so only length and guessability are checked. Self-hosters who want a larger list can replace `lib/common-passwords.ts`.
- Existing passwords are not checked and signing in never asks for a new one, so tightening the policy locks nobody out. It applies the next time a password is set.
- Errors say what to do ("Use at least 12 characters", "That password is too easy to guess") and never echo the password.

### Session timeouts

- **Absolute lifetime** (1 hour to 90 days, default 30 days): a session ends this long after sign-in however active the person is. **Idle timeout** (5 minutes to 30 days, default off): a session ends after this long without a request.
- Both are checked on every request in `getCurrentUser` (`lib/auth.ts`), which every page, server action, and browser-facing route handler uses, against the policy as it is now. Shortening a limit therefore signs out sessions that are already open. Lengthening the lifetime applies to new sessions only; an open session never lasts longer than the expiry stored when it started.
- When a session is past a limit, its row and the person's pending MFA challenge are deleted and the request is treated as signed out.
- `sessions.last_seen_at` is written at most once a minute, so reading a page is not a database write every time. The idle timeout is therefore accurate to about a minute.
- Any request that reaches `getCurrentUser` counts as activity, including prefetches and background fetches from an open tab, so an unattended tab can stay signed in longer than the idle timeout suggests.
- Ending a timed-out session deletes all of that person's pending MFA challenges, so a sign-in in progress in another browser has to start again.
- A timed-out person is sent to the sign-in page without an explanation of why. Active sessions lists only sessions that are still valid and shows both limits.

### Required two-factor sign-in

- Modes: optional for everyone (default), required for everyone, or required for chosen roles (presets and custom roles). A **grace period** (0 to 90 days, default 14) counts from the moment the requirement last changed. Changing the mode, the roles, or the grace period restarts it; saving unrelated settings does not.
- **During the grace period** people without MFA keep working. Signing in sends them to Account security with an explanation, and every page shows a reminder with the days left.
- **After it**, every page and server action sends them to Account security (`/settings/security?mfa=required`) until they enroll; browser-facing downloads and exports answer as signed out. Nobody is locked out: they can always reach enrollment, and a few minutes later they are working normally. Sign out also stays reachable.
- Changing the mode, the roles, or the grace period restarts the grace period for everyone covered, including people who were already past it.
- Small actions the page layout triggers (marking notifications read, the first-sign-in tour) also redirect an overdue person to enrollment, so the tour does not record as seen until they enroll.
- **API keys** act as their user without a browser session and are not prompted.
- **Admins see who has not enrolled** on the same settings page, with the grace period remaining.
- **An admin cannot switch on a requirement that covers themselves until they have enrolled.** That is a deliberate check so enforcement is never turned on by someone who has not seen what it asks of people.
- **Operator recovery**: if enrollment cannot work for anyone (for example `AUTH_SECRET` was lost, see above) or the only admin is stuck, set `PENNYATS_MFA_ENFORCEMENT=off` in the server environment and restart. Nobody is then prompted or redirected, whatever is saved. As a last resort, delete the policy with `DELETE FROM settings WHERE key = 'account_security';`. Neither touches any person's enrolled MFA.

### What is and is not verified

- **Unit tests** (`account-security.test.ts`, `password.test.ts`): password rules and mutations, timeout boundaries, shortening and lengthening lifetimes, grace-period math, the settings form, and the operator switch.
- **Integration tests** (`tests/integration/account-security-policy.spec.ts`): an admin saves and audits the policy and a recruiter is refused; weak passwords are refused in the personal change, reset, and invite flows; idle and absolute expiry on pages and route handlers, including removal of the MFA challenge; the grace-period reminder, the redirect after it, enrollment ending it, a role-based requirement, the admin's list of people who have not enrolled, API keys unaffected, and an admin refused when requiring MFA before enrolling.
- **Not verified**: server actions after expiry or after the grace period are covered by the shared `getCurrentUser`/`requireUser` code path, not by their own test; behavior behind a reverse proxy that rewrites cookies; multi-instance deployments (sessions are in the database, so they are shared, but rate limits stay per process); the public demo's blocking of these settings is by code review only, with no browser test; and no independent security assessment has been done ([#196](https://github.com/PennyATS/PennyATS/issues/196)).
- **Not built**: single sign-on ([#104](https://github.com/PennyATS/PennyATS/issues/104)), notifying people by email when their grace period is ending (email is not required to run PennyATS), and breached-password lookups against an external service.
