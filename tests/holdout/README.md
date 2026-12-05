# Holdout suite

A second black-box suite, written from `docs/spec/` alone and run over HTTP, by a writer that never saw the app source. During the build it lives outside the repo so no builder can read it, and its runner reports only failing clause ids and counts to `docs/audit/holdout.md`. It is copied into this folder at feature freeze. See `HARNESS.md`.
