# identity lane: requests to the lead

1. **ADR index rows** (`docs/adr/README.md`, lead-owned): please add
   - 0100 `0100-identity-passwords-and-lockout.md`: scrypt passwords; login lockout reserved per attempt under a per-email advisory lock.
   - 0101 `0101-identity-last-owner.md`: last-owner rule decided under `FOR NO KEY UPDATE` on the org row; role authorised on arrival.
2. **Thread pool size** (`docker-compose.yml` or `Dockerfile`, lead-owned): password hashing (scrypt, ~32 MB, tens of ms each) runs on the libuv thread pool, default 4 threads, shared with DNS lookups. Suggest `UV_THREADPOOL_SIZE: "16"` in the app service environment so a burst of logins or registrations under load does not queue behind 4 threads. Not blocking: everything works without it.
3. **Reading to confirm (no change needed unless you disagree):** `user.email` is returned as the user typed it at registration (case preserved); uniqueness and login compare lower-cased. A literal test registering `Alice@Example.com` and checking `user.email` gets `Alice@Example.com` back. Recorded here because the identity lane may not write `docs/spec/ambiguities.md`.
4. **Limits chosen where the spec is silent** (for DECISIONS.md): `name` (user and org) 1 to 200 characters and not blank; `email` at most 254 characters, shaped `local@domain.tld` with no spaces; adding a member with an email no user has is 404 whatever its shape. Login does not validate email shape: any string is a (possibly failed) login.
