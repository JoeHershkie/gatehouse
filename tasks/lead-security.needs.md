# lead-security: requests to the lead and lanes

1. **identity (low): delete expired and revoked sessions.** `sessions` rows are never removed, so every login adds a row forever. Suggested: the existing `loginFailurePruner` in `src/modules/identity/lockout.ts` also runs `DELETE FROM sessions WHERE expires_at <= now() - interval '1 day' OR revoked_at <= now() - interval '1 day'`, with a database test. Not done here because `src/modules/identity/` is the identity lane's and it is active.
2. **identity T3 is still open at the end of this pass**, unless the identity lane lands it: `POST /api/auth/login` with a 12 KB email is 500 (Postgres 54000 on `login_failures_email_time`). Listed in `docs/SECURITY.md` as assigned.
3. **gates T2**: `gates/auth.sh.example` still holds a literal fixture password (`gate-Passw0rd!`). Listed in `docs/SECURITY.md` as assigned.
4. **docs**: `docs/SECURITY.md` now has a "Security review" table and rows for the database role, the image and HTTP hardening. README's Security list could add one line each for the restricted database role (ADR 0004) and read-only containers.
5. **gates**: `gates/gate.sh image` is new (Trivy image scan, non-root user, read-only and no-capability services, app not the database superuser) and runs in `all` after boot. It needs the `gate-trivy-cache` volume `gate.sh pull` already fills.
