# Security Engineering Track — S1 Findings Register

**Checkpoint:** Agentic QA Phase 3B.1
**Scope:** SEC-OBJ-001, SEC-MAIL-001, SEC-DIAG-001 and S1.3 execution-evidence verification.
**S1 scoped acceptance:** PASS for the controls and trusted-test environment listed below.
**Security certification:** This result is limited to the stated checks; it is not a claim that the application is free of security defects or that test code is sandboxed.

## Findings

| Finding | Status | Evidence | Remaining limitations |
| --- | --- | --- | --- |
| SEC-OBJ-001 — Prototype-sensitive permission lookup | Verified and closed | `groupPermissions` uses own-property-safe lookup and fallback labels. `npm run test:config` passed 17 tests. Guarded Playwright passed 36 tests, including special-property handling, fallback labels, DOM/prototype integrity, browser-error checks, authorization visibility, and the disposable-realm positive control. Frontend production build passed. | None identified within this finding's scope. |
| SEC-MAIL-001 — Credential email greeting formatting | Verified and closed | Guarded Python 3.12 unit suite passed; guarded API tests passed 113 with one intentional skip. Account creation/reset delivery and international-name formatting checks passed. Stored business names are preserved; no blanket stripping is applied. | The SMTP-failure-only API case is skipped unless `EXPECT_EMAIL_FAILURE` enables the controlled failure fixture. Bidi and invisible formatting behavior is selective and is not a complete Unicode spoofing defense. |
| SEC-DIAG-001 — Unsafe test diagnostics | Verified and closed for tested runner output | Synthetic diagnostics tests exercised assertion, setup/teardown, logging/HTTP exception, hostile parameter ID, collection, simultaneous-failure, browser console/page-error, and teardown cases. Protected outputs omitted synthetic payloads and terminal control characters while retaining failure status and safe metadata. Standard pytest/Playwright reporter positive controls showed that the probes detect leaks when unprotected. Guarded UI suite passed 36 tests. | Safe summaries omit raw assertion text, DOM, stack, request content, and exception messages. These wrappers are diagnostic boundaries for trusted, version-controlled tests, not sandboxes for malicious test code. |
| S1.3 — Execution evidence integrity and bounded lifecycle | Verified for approved fixed runners | Pytest and Playwright reports are bounded, validated, and reconciled with process outcomes. Contradictory/missing/malformed/incomplete reports fail closed. Fixed deadlines, TERM grace, process-group KILL, descendant cleanup, and safe cancellation/timeout outcomes are covered by controlled probes. Disposable MySQL migration and GitHub ingestion suite passed. | Runner guarantees assume trusted tests in the isolated containers. They do not provide a security boundary against a malicious test that shares the container identity or can tamper with its own report channel. |

## S1.3 execution evidence policy

The protected wrappers enforce runner-specific consistency rather than requiring
numeric exit-code equality:

- **Pytest success:** process and report status are zero, at least one test was
  collected, all collected tests have complete phase evidence, and there are no
  failed or unexpected-passed tests. Skips and expected failures are allowed.
- **Pytest test failure:** nonzero process/report status is paired with failure
  evidence. A failure cannot be hidden by a successful status.
- **Pytest collection failure:** status 2 is accepted only with an explicit
  collection-failure event, zero collected tests, no per-test events, and a nonzero
  child status.
- **No tests, malformed or missing reports, invalid counts, incomplete setup/call/
  teardown evidence, contradictory statuses, and unexplained interruption:** fail
  closed. They cannot be reported as successful execution.
- **Playwright:** the safe reporter emits one final result per discovered test after
  retries, records retry/flaky state, and keeps skip, expected-failure, unexpected-
  pass, and failure outcomes distinct. The runner requires complete, unique test
  evidence, consistent discovered/final counts, a valid bounded report, and a
  successful child process before accepting a successful run.
- **Timeout/cancellation:** fixed runner deadlines are independent of plan content.
  The wrapper sends TERM to the process group, waits no more than three seconds,
  then sends KILL. Timeout exits 124; cancellation remains a non-successful
  cancellation outcome. Descendants are cleaned up on normal and abnormal paths.

Reports use fixed schemas, allowlisted diagnostic metadata, bounded event counts,
and a 2 MB cap. Reads are bounded and reject unsafe paths, symlinks, unexpected
file types, and cross-execution report paths. Private per-execution directories and
exclusive mode-0600 report creation prevent ordinary concurrent overwrite or
cross-consumption. Raw child output is redirected; no raw fallback is emitted.

## Fixed lifecycle unit selector

The guarded unit service uses a fixed selector. It includes the original five unit
test files and these nine approved SQLite-compatible Agentic QA files; it excludes
MySQL-specific suites and accepts no test path or pytest argument from the caller:

```text
tests/test_reset_qa_admin.py
tests/test_migrate_qa_admin_email.py
tests/test_auth_login.py
tests/test_user_delivery.py
tests/test_qa_execution_admissions.py
tests/test_qa_foundation.py
tests/test_qa_orchestrator.py
tests/test_qa_api.py
tests/test_qa_github.py
tests/test_qa_change_impact.py
tests/test_qa_suite_registry.py
tests/test_qa_test_planning_provider.py
tests/test_qa_test_planning_stage.py
tests/test_test_plan_contract.py
tests/test_qa_diagnostic_runner.py
```

It runs in the dedicated unit-test image with `network_mode: none`, test settings,
in-memory SQLite, and no MySQL connection variables. The expanded fixed runner
selection completed with **210 passed, 0 skipped**.

## Runtime validation record

Environment: Python **3.12.16** in `./.venv`; `pip check` reported no broken
requirements. Docker validations ran through the existing guarded QA project and
the dedicated disposable projects described below. No development database was
accessed; no persistent QA migration was run; no Docker socket was mounted into a
test service.

| Validation | Command / environment | Result |
| --- | --- | --- |
| Python dependency consistency | `./.venv/bin/python -m pip check` | Passed; no broken requirements. |
| Diagnostic and output-boundary unit tests | Python 3.12, temporary SQLite / synthetic settings | 10 passed during focused security validation; later runner regression file: 22 passed. |
| Guarded unit suite | `docker compose --project-name nexus-qa --env-file .env.qa -f docker-compose.qa.yml --profile test run --rm qa-unit-tests` | 210 passed, 0 skipped. |
| Guarded API suite | `docker compose --project-name nexus-qa --env-file .env.qa -f docker-compose.qa.yml --profile test run --rm api-tests` | 113 passed, 1 skipped. The skip is the intentional SMTP failure scenario requiring `EXPECT_EMAIL_FAILURE=1`. |
| Guarded browser suite | `docker compose --project-name nexus-qa --env-file .env.qa -f docker-compose.qa.yml --profile test run --rm ui-tests` | Final run: 36 passed, 0 skipped, 0 flaky. An earlier run had one order-flow failure and one safe-runner classification failure; the classification defect was fixed and two subsequent complete runs passed. |
| Frontend production build | `docker compose --project-name nexus-qa --env-file .env.qa -f docker-compose.qa.yml run --rm --no-deps web npm run build` | TypeScript and Vite production build passed. |
| QA configuration guard | Guarded `qa-config-check` service | Passed. |
| GitHub disposable migration and MySQL suite | Project `nexus-qa-github-test`, dedicated `.env.qa-github-test`, `docker-compose.qa-github-test.yml`, `github` profile; fixed `qa-github-migrate` then `qa-github-mysql-tests` services | Migration passed; 12 passed. The database used tmpfs, a dedicated internal network and synthetic account; no persistent QA/development volume was used. |
| Admission disposable migration and MySQL suite | Project `nexus-qa-admission-test`, fixed admission guard and disposable Compose stack | Migration passed; 3 passed. |
| UI configuration/security tests | `cd automation/ui && npm run test:config` | 17 passed. |
| Static checks | Python compilation, `sh -n infra/qa/qa-guard.sh`, Node `--check`, and `git diff --check` | Passed. |

The guarded service invocations used for the main suites were:

```text
docker compose --project-name nexus-qa --env-file .env.qa -f docker-compose.qa.yml --profile test run --rm qa-unit-tests
docker compose --project-name nexus-qa --env-file .env.qa -f docker-compose.qa.yml --profile test run --rm api-tests
docker compose --project-name nexus-qa --env-file .env.qa -f docker-compose.qa.yml --profile test run --rm ui-tests
docker compose --project-name nexus-qa --env-file .env.qa -f docker-compose.qa.yml --profile tools run --rm qa-config-check
docker compose --project-name nexus-qa --env-file .env.qa -f docker-compose.qa.yml run --rm --no-deps web npm run build
```

The focused Python 3.12 diagnostic contract command used synthetic settings and
in-memory SQLite (the JWT value is intentionally omitted):

```text
env APP_ENV=test DATABASE_URL=sqlite+pysqlite:///:memory: JWT_SECRET_KEY=<synthetic-only> MYSQL_TEST_DATABASE_URL= MYSQL_TEST_DATABASE_KIND= .venv/bin/python -m pytest apps/api/tests/test_qa_diagnostic_runner.py -q -p no:cacheprovider
```

The UI configuration checks ran as `cd automation/ui && npm run test:config`.
The isolated GitHub MySQL commands were run only after preparing a private,
temporary synthetic `.env.qa-github-test` file; the file and disposable project
were removed after the run:

```text
docker compose --project-name nexus-qa-github-test --env-file .env.qa-github-test -f docker-compose.qa-github-test.yml --profile github run --rm qa-github-migrate
docker compose --project-name nexus-qa-github-test --env-file .env.qa-github-test -f docker-compose.qa-github-test.yml --profile github run --rm qa-github-mysql-tests
QA_ADMISSION_TEST_PROJECT=nexus-qa-admission-test COMPOSE_PROJECT_NAME=nexus-qa-admission-test docker compose --project-name nexus-qa-admission-test --env-file .env.qa -f docker-compose.qa-admission-test.yml --profile admission run --rm qa-admission-migrate
QA_ADMISSION_TEST_PROJECT=nexus-qa-admission-test COMPOSE_PROJECT_NAME=nexus-qa-admission-test docker compose --project-name nexus-qa-admission-test --env-file .env.qa -f docker-compose.qa-admission-test.yml --profile admission run --rm qa-admission-mysql-tests
```

The GitHub disposable stack uses the fixed project `nexus-qa-github-test`, an
internal network, no published ports or persistent volumes, and a tmpfs MySQL data
directory. Its guard verifies project identity and disposable-storage configuration
in addition to host/database/URL/marker checks. The disposable GitHub and admission
projects were removed after validation without deleting or modifying persistent
volumes. The generated private GitHub test environment file was removed. Final
inventory showed no task-created disposable containers, networks, or volumes.

## Lifecycle and environment notes

- `test_cancellation_resistant_planner_delays_deadline_until_cooperative_exit`
  failed in the local Python 3.12 environment because its cancellation-resistant
  test double waits through `asyncio.to_thread`; `asyncio.run()` then waited for
  the default executor during shutdown. A minimal asyncio/threading reproduction
  confirmed that runtime behavior. The unchanged test passed in the guarded
  Python 3.12 unit suite. No production or test assertion was altered.
- The GitHub `TestClient` permission/webhook test stalled locally at Starlette
  `TestClient.__enter__()` before request or database work; a minimal FastAPI /
  TestClient reproduction also stalled. It passed in the guarded unit suite. The
  precise local dependency/runtime cause remains unverified.
- The initial UI failure noted above was transient: two complete final UI runs
  passed 36/36 with no retry instability.
- One Compose configuration check initially lacked the required admission-project
  identity variables; it failed closed, and the rerun with the exact disposable
  identity passed. This was not a migration or database operation.

The above local anomalies are not evidence of a production lifecycle defect: the
specified tests passed under the supported guarded container environment. They are
retained here for reproducibility. No test timeouts, retry policy, authentication,
authorization, migration dependencies, or application lifecycle behavior were
weakened to obtain these results.

## Final S1.3 acceptance

- **Scoped security remediation:** PASS.
- **Lifecycle regression verification:** PASS in the guarded supported environment;
  local asyncio/TestClient anomalies are documented above.
- **Trusted diagnostic boundary:** PASS for trusted, version-controlled test
  execution and the fixed QA runners. It is explicitly not a sandbox for
  malicious tests.
- **Overall S1 acceptance:** PASS for the defined S1 scope and validations in this
  register. This is not a general security certification.

No S2 work, proactive execution capability, new worker authentication, trusted
registry changes, CSP/rate-limiting changes, token-storage changes, dependency
changes, or autonomous execution was introduced. Phase 3B.1 remains the current
Agentic QA checkpoint.

## Deferred security work and architectural direction

S1 acceptance closes only the findings and controls named in this register. It
does not mark the broader security audit inventory as resolved. Future security
phases must plan and track the still-applicable coverage areas in
`docs/proactive-quality-intelligence.md`, including browser security headers and
MIME handling, rate limiting/resource exhaustion, CSRF/CORS, remaining injection
surfaces, supply-chain controls, and security race conditions. This is a deferred
coverage inventory, not a claim that each item is a confirmed vulnerability or an
accepted S1 defect.

Phase 3B.1's persisted worker/attempt identifiers are fencing data, not proof of
worker identity. Any future worker integration or runner activation requires
authenticated worker identity, attempt ownership, and authorization independent of
caller-supplied identifiers. No such authenticated worker integration or autonomous
runner exists at this checkpoint; Phase 3B.2 remains outside this S1 closure.

Proactive quality intelligence is documented only as a future architectural
direction in `docs/proactive-quality-intelligence.md`. No observer, schedule,
proactive agent, execution authority, or self-modifying security policy is
implemented or authorized by S1.
