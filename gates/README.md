# Gates

One command reproduces what the judges do: clone, `docker compose up`, attack, load.

    gates/gate.sh pull   # once, on good wifi: tool images (about 6 GB), Semgrep rules, Trivy DB
    gates/gate.sh fast   # static scans on the working tree
    gates/gate.sh image  # build the app image from the working tree and check it
    gates/gate.sh all    # everything, against a clean clone of committed HEAD
    gates/gate.sh suites # boot, then the conformance suite on the bare boot and on the graders' boot
    gates/gate.sh graders  # only the graders' boot and its suites, from a fresh clone of HEAD
    gates/gate.sh selftest # the gitleaks step on throwaway repos
    gates/gate.sh load-local "$BASE_URL"   # k6 against your own running stack (a worktree's)

| Gate | Tool | Fails when |
|---|---|---|
| semgrep | Semgrep CE, packs default + owasp-top-ten + secrets | any WARNING or ERROR finding |
| selftest-gitleaks | Gitleaks on three throwaway repos: a token only on a side branch, the same token in HEAD's history, no commits | the side branch fails, or HEAD's token or the empty history passes |
| gitleaks | Gitleaks over the full history of HEAD (`--log-opts=HEAD`), not other branches or stashes in the shared git dir | any secret ever committed to HEAD's history, or 0 commits scanned |
| trivy | Trivy fs: dependency CVEs and Dockerfile/compose misconfig | any HIGH or CRITICAL |
| boot | `git clone` of HEAD, `docker compose up -d --build --wait`, health URL, then down and up again on the same volumes | compose invalid, no healthcheck, a service unhealthy, health URL not 2xx, second start fails |
| image-build, image-user, image-trivy, image-hardening | `docker build` of the app image; Trivy image scan; `docker compose config` | the build fails, the image runs as root, any HIGH or CRITICAL in the image, a built service is not read-only, keeps capabilities or lacks no-new-privileges, or the app connects as the database superuser |
| conformance | `npm run test:conformance` (`GATE_CONFORMANCE_CMD`) against the bare boot, with only the base URL set | any failing test |
| graders-boot | Same clone, project and port on fresh volumes, with `GATE_GRADER_ENV` from `gates.env` added (`WEBHOOK_ALLOWED_HOSTS=localhost,host.docker.internal ORDER_HOLD_SECONDS=5 WEBHOOK_RETRY_BASE_SECONDS=1`) | a service unhealthy, health URL not 2xx, or the app container lacks one of those variables (the compose file must read `${VAR:-default}`) |
| conformance-graders | The conformance command against that boot, with the same variables set for the suite, so webhook delivery, expiry, waitlist promotion and retry tests run instead of skipping | any failing test |
| conformance-restart | `CONFORMANCE_RESTART=1 node --test tests/conformance/expiry/restart.test.ts` alone against that boot (it restarts the app container) | any failing test; PASS with a note when the file is absent |
| fuzz | Schemathesis, all checks, all phases including stateful, triaged by `fuzz_triage.py` | fails on 5xx, crash or unloadable schema; schema violations, ignored auth, accepted invalid input and use-after-delete are WARN unless listed in `fuzz-known-fp.txt` (`GATE_FUZZ_STRICT=1` fails on all) |
| load-* | k6, every script in `gates/load/` | any threshold crossed (k6 exit 99): errors, failed checks, slow p95, broken invariant |
| zap | OWASP ZAP API scan (baseline scan if no OpenAPI URL) | FAIL rules; warnings are reported as WARN and do not block |

`all` runs, in order: selftest, static scans, boot, image, conformance, fuzz, load, ZAP, then the graders' boot with its two suites. The first boot stays an empty-environment boot because it proves zero setup; only the second gets the graders' variables. Webhook delivery in that run goes to a receiver the suite starts on the host, which the app reaches as `host.docker.internal`; the private-address block is never widened, the exemption comes only from `WEBHOOK_ALLOWED_HOSTS`.

From a worktree, `boot`, `suites`, `graders` and `all` take their own compose project, clone path and port from `scripts/wt-env.sh`, so several can run at once; the main checkout uses project `gateclone` and the spec's port. `GATE_PORT` overrides the port. Requirements: bash, git, curl, Docker. Nothing else is installed on the host. Config in `gates/gates.env`. Tool versions are pinned at the top of `gate.sh`. `GATE_NO_CACHE=1 gates/gate.sh boot` rebuilds without the Docker cache, which is the closest match to a judge's machine.

`gates/out/` and `gates/.cache/` are gitignored. The Semgrep registry rules are cached locally and not committed because their licence does not allow redistribution.
