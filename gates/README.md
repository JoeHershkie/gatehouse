# Gates

One command reproduces what the judges do: clone, `docker compose up`, attack, load.

    gates/gate.sh pull   # once, on good wifi: tool images (about 6 GB), Semgrep rules, Trivy DB
    gates/gate.sh fast   # static scans on the working tree
    gates/gate.sh all    # everything, against a clean clone of committed HEAD
    gates/gate.sh load-local "$BASE_URL"   # k6 against your own running stack (a worktree's)

| Gate | Tool | Fails when |
|---|---|---|
| semgrep | Semgrep CE, packs default + owasp-top-ten + secrets | any WARNING or ERROR finding |
| gitleaks | Gitleaks over full git history | any secret ever committed |
| trivy | Trivy fs: dependency CVEs and Dockerfile/compose misconfig | any HIGH or CRITICAL |
| boot | `git clone` of HEAD, `docker compose up -d --build --wait`, health URL, then down and up again on the same volumes | compose invalid, no healthcheck, a service unhealthy, health URL not 2xx, second start fails |
| fuzz | Schemathesis, all checks, all phases including stateful, triaged by `fuzz_triage.py` | fails on 5xx, crash or unloadable schema; schema violations, ignored auth, accepted invalid input and use-after-delete are WARN unless listed in `fuzz-known-fp.txt` (`GATE_FUZZ_STRICT=1` fails on all) |
| load-* | k6, every script in `gates/load/` | any threshold crossed (k6 exit 99): errors, failed checks, slow p95, broken invariant |
| zap | OWASP ZAP API scan (baseline scan if no OpenAPI URL) | FAIL rules; warnings are reported as WARN and do not block |

From a worktree, `boot`, `suites` and `all` take their own compose project, clone path and port from `scripts/wt-env.sh`, so several can run at once; the main checkout uses project `gateclone` and the spec's port. `GATE_PORT` overrides the port. Requirements: bash, git, curl, Docker. Nothing else is installed on the host. Config in `gates/gates.env`. Tool versions are pinned at the top of `gate.sh`. `GATE_NO_CACHE=1 gates/gate.sh boot` rebuilds without the Docker cache, which is the closest match to a judge's machine.

`gates/out/` and `gates/.cache/` are gitignored. The Semgrep registry rules are cached locally and not committed because their licence does not allow redistribution.
