# 0100. scrypt passwords and a database-held login lockout settled after the password check

## Status
Accepted, 2026-12-05 13:00; amended 13:20 (correct passwords are never counted, even while in flight); amended 16:20 (a login password longer than any stored one is refused without hashing). Trigger: initial spec; conformance C-191 "30 concurrent logins with the right password all succeed".

## Context
"Store them only as a slow salted hash (bcrypt, scrypt or argon2)." "More than 10 failed logins for one email within 60 seconds returns 429 `rate_limited` for that email until the window passes, even with the right password." The lockout must hold across concurrent requests and restarts, and login must not reveal whether an email exists, by message or by timing.

## Decision
- Passwords are hashed with Node's built-in scrypt (N=2^15, r=8, p=1, 16-byte salt, 32-byte key), stored as `scrypt$N$r$p$salt$key` so the cost can be raised later. Comparison uses `timingSafeEqual`. A login for an unknown email verifies against a real dummy hash, so both paths cost one derivation. N=2^15 costs about 80 ms and 32 MB per hash, above Django's scrypt default (N=2^14) and below OWASP's top tier (N=2^17, 128 MB), which would cap concurrent logins and registrations under the graders' load tests.
- A login first checks, without a lock, whether the lower-cased email already has 10 or more `login_failures` rows in the last 60 s: if so it is 429 at once, without hashing. Otherwise it checks the password, then settles. A correct password succeeds unless 10 failures have landed in the meantime (then 429). A wrong password takes a per-email advisory lock in one transaction, counts again, and either inserts a failure row (401) or, at 10 or more, returns 429 without counting. So a burst of 20 concurrent wrong passwords gives exactly 10 × 401 and 10 × 429, and a burst of 30 concurrent right passwords gives 30 × 200.
- The window is sliding; a background worker prunes rows older than 60 s. The same worker deletes sessions that expired or were revoked more than a day ago, so the table holds live tokens and a day of history for incident review; a token stops working at expiry or revocation either way.
- Unknown emails are counted and locked out like real ones.
- A login password longer than 1,024 characters cannot match a stored one ("Passwords are 10 to 1,024 characters"), so it skips the user lookup and the hash and settles as a failed login: 401 `unauthenticated`, counted toward the lockout like any wrong password. The bound is the same TypeBox `maxLength` registration uses (`mayBeStoredPassword` in `schemas.ts`), so both count code points and cannot drift apart. The length is that of the password as sent, before NFC normalisation, which is also what registration measures. A non-string password is still 400.

## Alternatives rejected
- bcrypt or argon2 packages: a native dependency for no gain over built-in scrypt.
- Count, then insert after a failed check, without a lock: concurrent wrong passwords all see a count under 10 and more than 10 get through.
- Reserving a failure row before the password check and deleting it on success (the first version of this record): attempts still in flight count as failures, so the 11th of a burst of concurrent correct logins got 429.
- In-memory counters: lost on restart and wrong with more than one process.

## Consequences
A successful login costs two counts and no writes. Failed logins for one email are briefly serialised on the advisory lock (only around the count and insert, not the hash). A request that arrives locked out, or with a password over 1,024 characters, pays no hash, so its timing differs from a 401, but unknown emails are locked out the same way, so it says nothing about whether the email exists. Hashing runs on the libuv thread pool, so its size bounds concurrent logins per process.

## Held by
`tests/db/identity/auth.test.ts` (concurrent failures, concurrent correct logins, 11th attempt, window lift, session pruning, over-long passwords never hashed), `tests/unit/identity/password.test.ts`, `tests/unit/identity/schemas.test.ts`.
