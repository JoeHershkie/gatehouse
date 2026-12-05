# Transfers lane: requests for the lead

1. `docs/adr/README.md`: add a "transfers" table row for `0700-transfers-one-conditional-update.md` ("Transfers: one conditional UPDATE decides every race"). docs_check warns until it is listed.
2. Note, no change needed unless you disagree: the lane imports `EMAIL_PATTERN` and `EMAIL_MAX` from `src/modules/identity/schemas.ts` (the registration email rule). The task file points at `src/shared/validate.ts` for the email rule, but it lives only in identity. If you want it in `src/shared/`, move it and the transfers import is a one-line change.
