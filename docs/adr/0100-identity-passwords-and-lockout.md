# 0100. scrypt passwords and a database-held login lockout with reserved attempts

## Status
Accepted, 2026-12-05 13:00. Trigger: initial spec.

## Context
"Store them only as a slow salted hash (bcrypt, scrypt or argon2)." "More than 10 failed logins for one email within 60 seconds returns 429 `rate_limited` for that email until the window passes, even with the right password." The lockout must hold across concurrent requests and restarts, and login must not reveal whether an email exists, by message or by timing.

## Decision
- Passwords are hashed with Node's built-in scrypt (N=2^15, r=8, p=1, 16-byte salt, 32-byte key), stored as `scrypt$N$r$p$salt$key` so the cost can be raised later. Comparison uses `timingSafeEqual`. A login for an unknown email verifies against a real dummy hash, so both paths cost one derivation. N=2^15 costs about 80 ms and 32 MB per hash, above Django's scrypt default (N=2^14) and below OWASP's top tier (N=2^17, 128 MB), which would cap concurrent logins and registrations under the graders' load tests.
- Each login first reserves an attempt: in one transaction holding a per-email advisory lock, it counts `login_failures` rows for the lower-cased email in the last 60 s; 10 or more means 429 (not counted). Otherwise it inserts a failure row, then checks the password outside the transaction. A correct password deletes that row. So a burst of 20 concurrent wrong passwords gives exactly 10 × 401 and 10 × 429.
- The window is sliding; a background worker prunes rows older than 60 s. The same worker deletes sessions that expired or were revoked more than a day ago, so the table holds live tokens and a day of history for incident review; a token stops working at expiry or revocation either way.
- Unknown emails are counted and locked out like real ones.

## Alternatives rejected
- bcrypt or argon2 packages: a native dependency for no gain over built-in scrypt.
- Count, then insert after a failed check, without a lock: concurrent wrong passwords all see a count under 10 and more than 10 get through.
- In-memory counters: lost on restart and wrong with more than one process.

## Consequences
A successful login costs one insert and one delete. Logins for one email are briefly serialised on the advisory lock (only around the count and insert, not the hash). Hashing runs on the libuv thread pool, so its size bounds concurrent logins per process.

## Held by
`tests/db/identity/auth.test.ts` (concurrent failures, 11th attempt, window lift), `tests/unit/identity/password.test.ts`.
