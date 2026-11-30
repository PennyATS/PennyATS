# Account sessions

This is the first account-security slice of [#103](https://github.com/PennyATS/PennyATS/issues/103). Every signed-in person can review their active sessions under **Admin or More → Active sessions**, end one other session, or end all other sessions. An administrator can end another person's sessions on the Users page after checking the confirmation box. Revocation deletes the stored session hash; that browser loses access on its next request. The current browser can use the existing sign-out action.

Session cookies are HTTP-only and contain a random token; the database stores only its SHA-256 hash. The settings page shows creation and expiry in UTC, not token values. Session changes write audit events without token or candidate data. Password reset and account deactivation already end all sessions for that account. The public demo disables session management because visitors share its synthetic accounts.

Sessions still expire after 30 days. Configurable expiration and inactivity timeout, MFA enrollment and enforcement, recovery codes, reauthentication for sensitive actions, and password policy settings remain open in #103. Do not describe this slice as MFA protection.
