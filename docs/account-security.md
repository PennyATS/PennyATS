# Account security: sessions and two-factor sign-in

This covers the first two account-security slices of [#103](https://github.com/PennyATS/PennyATS/issues/103): active session revocation and optional authenticator-app (TOTP) two-factor sign-in with single-use recovery codes.

## Active sessions

Every signed-in person can review their active sessions under **Admin or More → Active sessions**, end one other session, or end all other sessions. An administrator can end another person's sessions on the Users page after checking the confirmation box. Revocation deletes the stored session hash (and any pending MFA challenge for that user); that browser loses access on its next request. The current browser can use the existing sign-out action.

Session cookies are HTTP-only and contain a random token; the database stores only its SHA-256 hash. The settings page shows creation and expiry in UTC, not token values. Session changes write audit events without token or candidate data. Password reset and account deactivation end all sessions for that account.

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

## Audit trail, demo mode, and remaining #103 scope

MFA enrollment (`mfa_enrolled`), disablement (`mfa_disabled`), recovery-code consumption (`mfa_recovery_code_used`), and recovery-code regeneration (`mfa_recovery_codes_regenerated`) write to the existing `audit_log` table without secrets, QR provisioning URIs, or codes. Row-level security restricts `user_mfa` and `user_recovery_codes` to the owning user or system auth flows. The public demo (`DEMO_MODE=true`) blocks all session and MFA mutations because visitors share its synthetic accounts.

Sessions still expire after 30 days. Organization-wide or role-based MFA enforcement, configurable session/inactivity timeouts, and workspace password policy settings are not built yet and are tracked in [#234](https://github.com/PennyATS/PennyATS/issues/234).
