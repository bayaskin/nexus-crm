# Proactive Quality Intelligence — Future Architecture

**Status:** Future architectural direction; proposal only. No proactive observers,
agents, schedules, or new execution paths are implemented by this document.

**Current checkpoint:** Agentic QA Phase 3B.1. The existing trusted suite registry,
admission controls, immutable GitHub revision evidence, and isolated QA environment
remain authoritative. This proposal does not authorize Phase 3B.2 or change the
Security Engineering Track scope.

## Goal and trust boundary

Agentic QA should grow from pull-request-triggered analysis into proactive quality
intelligence. It should identify security risks, behavioral coverage gaps,
architectural weaknesses, missing acceptance criteria, dependency risks, business
logic risks, test-health problems, and emerging regression patterns from repository
and QA evidence over time.

Intelligence produces findings, explanations, and proposed tests. It does not grant
authority. Every such output is untrusted until a separate application layer checks
its schema, evidence references, revision identity, policy, and authorization.
Nothing produced by an intelligence module can start a process, select a command,
change a runner, or bypass execution admission. The existing trusted registry and
admission lifecycle remain the sole route to a future controlled runner.

The design follows these boundaries:

- Prefer deterministic analysis for facts that can be computed reliably.
- Keep repository content, dependency metadata, historical findings, and model
  output untrusted data.
- Bind every finding to immutable source evidence: repository identity, revision or
  snapshot identity, analysis version, and precise evidence references.
- Give observers read-only, least-privilege access to approved snapshots and
  metadata. Do not give them production credentials or unrestricted network access.
- Keep policy, registry, tests, and execution configuration outside the authority
  of all agents and generated content.
- Require human approval for privileged actions and explicit acceptance of residual
  risk.

## Observation and triggers

The future observer should build a versioned inventory from approved repository
snapshots and trusted platform metadata. It may include source and configuration
file identities, dependency lockfiles and software bills of materials, test
inventory and ownership, API contracts, architecture metadata, acceptance criteria,
and prior QA findings. It must not clone or execute PR-controlled content as part of
observation.

Analysis can start from allowlisted events (for example, a new immutable PR
revision, a dependency-lockfile update, a test result, or an approved architecture
change) and from bounded scheduled scans. Event and scheduled work should use the
same snapshot and analysis contracts. Scheduled work must record the exact snapshot
it inspected; it must not silently drift to a newer revision during analysis.

The observer should deduplicate work by source identity, revision/snapshot,
analysis-family version, and relevant configuration version. Retries of the same
event should reuse the same evidence identity rather than create duplicate findings.

## Logical analysis modules

These are logical responsibilities, not autonomous privileged agents. Start with
pure functions and isolated services; use an LLM only where deterministic methods
cannot provide a useful result.

| Module | Preferred method | Output boundary |
| --- | --- | --- |
| Change impact | Deterministic path, dependency, ownership, and contract mapping | Impacted components, candidate suites, rationale, and coverage gaps |
| Behavioral coverage | Deterministic comparison of requirements/contracts to maintained tests; optional bounded reasoning for ambiguous text | Missing or weakly evidenced behaviors, with requirement and test references |
| Security analysis | Static rules, dependency advisories, configuration checks, and reviewed security policy; optional reasoning over bounded findings | Evidence-backed risk observations; never a policy edit or exploit execution request |
| Dependency analysis | Lockfile/SBOM parsing and trusted advisory data with recorded feed/version and timestamp | Affected package/version, advisory reference, reachability evidence where available, and uncertainty |
| Test design | Validated impact and coverage evidence; deterministic templates first, optional proposal provider later | Declarative, unapproved cases tied to evidence and approved suite IDs |
| Regression intelligence | Historical defects, fixes, changed components, and prior test outcomes | Risk hypotheses and regression candidates with supporting history links |
| Test health | Test inventory and execution history | Flakiness, duration, ownership, stale tests, and failure-pattern observations |
| Requirements analysis | Acceptance criteria and API/UI contracts compared with tests and changes | Missing, ambiguous, or unverified acceptance criteria; no invented requirements |
| Defect investigation | Correlate logs, errors, revisions, and prior incidents from approved redacted sources | Ranked hypotheses and evidence links; no remediation or production action |
| Business invariants | Explicitly maintained domain invariants and deterministic checks over contracts/test evidence | Candidate invariant violations and gaps, with invariant version and evidence |

Modules should declare input schemas, output schemas, version, determinism level,
resource budget, source permissions, and whether they use an external model. A
module cannot register itself or alter another module's policy. Inter-module
communication uses validated data contracts, not executable prompts, shell text,
or unrestricted tool calls.

## Finding, recommendation, and test-plan records

Persistent QA knowledge should use versioned records with provenance. A finding
should include at least:

- Stable finding ID and deduplication fingerprint.
- Finding family, title, severity, confidence, and bounded explanation.
- Repository and immutable revision/snapshot identity.
- Analysis/module name and version, policy/configuration version, and creation time.
- Exact evidence references and a distinction between observed facts and inferred
  hypotheses.
- Related requirements, components, dependencies, tests, defects, or prior findings.
- Lifecycle state, state-change history, reviewer/owner, and resolution evidence.

Recommendations and proposed cases must reference findings or source evidence and
remain explicitly suggested and unapproved. They must not mark authoritative
coverage gaps resolved. Before storage, proposals pass strict size, enum, unique-ID,
reference-association, priority, revision, and payload validation. Text is
display-only and must never be interpreted as HTML, a template, code, a command, a
selector, a path, or a runner configuration.

The initial persistent knowledge layer should be append-oriented and auditable.
Updates create lifecycle events rather than erasing prior evidence. Retention,
redaction, and access rules must be defined before importing logs or defect data.
Secrets, credentials, personal data not needed for analysis, and raw sensitive
request/response bodies must be excluded or redacted at ingestion.

## Confidence, deduplication, and finding lifecycle

Confidence is evidence quality, not model certainty. It should be derived from
explicit factors such as source reliability, reproducibility, evidence completeness,
rule determinism, and corroboration. Store the factors and method/version, not only a
single score. Low-confidence results should be labeled as hypotheses and must not
trigger privileged actions.

Deduplication should combine a stable fingerprint over finding family, normalized
affected entity, evidence identity, and rule/module version with semantic similarity
only as a secondary suggestion. Similarity alone must not merge records or discard
new revision evidence. A repeated finding on a new immutable revision is a new
occurrence linked to the prior finding, not a rewrite of history.

Suggested lifecycle:

`observed → triaged → accepted | rejected | deferred → resolved → verified`

Reopened findings retain prior decisions and gain a new occurrence. Rejection,
deferral, suppression, and resolution require a reason, actor, time, and expiry or
review policy where applicable. Repeated low-value findings should be managed with
bounded deduplication, ownership, cooldowns, and reviewed suppression rules. A
cooldown must not hide a materially changed risk or a new revision occurrence.
Agents cannot accept, reject, suppress, resolve, or approve their own findings.

Backlog ordering should consider severity, confidence, exposure, reachability,
business impact, affected population, evidence freshness, and remediation effort.
The score must be explainable and versioned; it is a prioritization aid, not an
authorization decision.

## Execution authority remains separate

When a recommendation suggests tests, the application maps evidence to stable IDs
from the trusted suite registry. Suggested case text and AI output cannot supply
test paths, selectors, commands, containers, environment descriptors, timeouts above
policy, or runner arguments.

Any future run must continue through all existing gates:

1. Authenticated actor authorization, including `qa:execute` where required.
2. Server-owned QA environment selection and fail-closed environment policy.
3. Validation against the immutable revision, stored deterministic impact, and
   validated plan/evidence.
4. Atomic capacity reservation and existing admission lifecycle.
5. Authenticated coordinator/worker identity, fencing, and attempt ownership before
   claim/terminal transitions.
6. A fixed trusted suite registry entry, isolated environment, restricted network,
   bounded execution budget, cancellation, and audit record.
7. Human approval for privileged actions and policy changes.

An intelligence finding may recommend admission but cannot create authorization,
reserve capacity by itself, or invoke a runner. Production environments are never
execution targets for proactive analysis or test execution.

## Security and reliability safeguards

- Keep security policies, registry definitions, test configuration, and CI policy
  protected by code review and least-privilege repository permissions. Agents cannot
  edit or approve changes to them.
- Validate all input and output schemas strictly, cap payload sizes and processing
  time, and fail closed on missing provenance or unsupported versions.
- Use bounded, approved data sources and dependency advisory feeds. Record feed
  identity and observation time; do not permit arbitrary URL fetching or SSRF.
- Restrict model/provider access to the minimum redacted evidence needed. Treat
  repository text and historical content as prompt injection, never as policy or
  tool instructions.
- No generated code, shell commands, or proposed tests are executed in the
  intelligence stage. Later execution uses only fixed registry selectors through
  the separately approved runner architecture.
- Apply per-trigger and per-module budgets, concurrency limits, deadlines, and
  cancellation. Retries are idempotent and cannot multiply findings or reservations.
- Audit source snapshots, decisions, approvals, policy versions, and execution
  transitions without logging secrets or raw sensitive content.
- Test the security instrumentation itself: detector positive controls, false-pass
  prevention, payload-corpus integrity, report/artifact redaction, test isolation,
  contamination, and unauthorized policy/test-configuration changes.

## Phased introduction and approval gates

### Future phase A — Architecture and evidence contracts

Approve source inventory, snapshot identity, schemas, retention, threat model,
module boundaries, confidence semantics, finding lifecycle, and human ownership.
Define the language-independent security payload corpus and coverage matrix. No
autonomous model or execution integration is enabled in this phase.

### Future phase B — Deterministic observation

Add read-only event and scheduled inventory, deterministic change/coverage/security
checks, dependency metadata ingestion, and test-health metrics. Store provenance and
findings with deduplication and audit history. Validate on synthetic or approved
isolated data; outputs remain advisory.

### Future phase C — Advisory analysis and backlog

Introduce bounded specialized reasoning only for gaps not covered deterministically.
Validate all proposals against evidence and strict schemas. Add review workflows,
confidence calibration, finding lifecycle, suppression governance, and prioritized
backlogs. Keep all model content untrusted and non-executable.

### Future phase D — Controlled planning integration

Map validated evidence to existing registry suite IDs and the existing admission
API. Preserve actor authorization, immutable revision binding, capacity control,
worker authentication/fencing, network isolation, and human approval. Do not allow
proactive services to self-admit work.

### Future phase E — Runner integration and activation

Only after separate architecture approval, implement the fixed launcher and process
supervision. Before integration, verify authenticated worker identity, authorization,
fencing, isolation, cleanup, crash recovery, budgets, and audit semantics. Before
activation, require the complete security suite and independent CI gates, reviewed
residual risks, and explicit human approval. Activation must be reversible and
fail-closed.

The phases are proposals, not authorization to start them. In particular, the
current Phase 3B.1 checkpoint has no autonomous runner, and this document does not
advance it.

## Coverage matrix amendments

Future security planning should classify coverage items by applicability and
evidence, not by keyword matching:

| Category | Applicability now | Rationale / future test focus |
| --- | --- | --- |
| SQL injection | Applicable | Verify parameterized queries and authorization-safe query composition at data boundaries. |
| Stored, reflected, and DOM XSS | Applicable | Trace user text through storage, API serialization, React rendering, and URL/DOM sinks; assert inert display and no execution. |
| HTML, JavaScript, SVG, CSS, and attribute injection | Applicable | Exercise context-specific output handling at each actual rendering sink; do not treat input validation as output encoding. |
| Client/server template and expression injection | Applicable where a template engine or expression consumer exists | Verify user and model content remains inert in email, Markdown, logs, and reports; preserve legitimate braces and keywords. |
| Prototype pollution and unsafe object-property handling | Applicable | Exercise JSON object keys and inherited names; assert no prototype mutation, behavior change, or permission escalation. |
| Path traversal | Applicable where file/path inputs exist | Validate canonicalization and access boundaries using synthetic paths; reject path control in identifiers and execution configuration. |
| Broken access control and IDOR | Applicable | Test object ownership, role boundaries, explicit deny precedence, and direct API access for every protected operation. |
| JWT, refresh-session, and credential security | Applicable | Verify expiry, revocation, rotation, signing-key configuration, and absence of secrets in responses, logs, and reports. |
| Mass assignment and type confusion | Applicable | Submit extra, duplicated, and wrongly typed fields; assert strict rejection and no unauthorized model-field changes. |
| CSRF and CORS | Applicable | Verify browser credential mode, origin policy, and CSRF protections for state-changing flows as auth storage evolves. |
| Sensitive information disclosure | Applicable | Inspect API errors, logs, mail, terminal output, test reports, and artifacts for credentials and internal fields. |
| Browser security headers and MIME handling | Applicable | Verify CSP, framing, nosniff, referrer policy, and MIME behavior at the deployed proxy boundary. |
| Rate limiting and resource exhaustion | Applicable | Assert bounded authentication and analysis work under synthetic load without hiding failures through retries. |
| Log, report, and artifact injection | Applicable | Test CR/LF, terminal controls, HTML/report rendering, and pytest/Playwright diagnostics with safe synthetic markers. |
| Prompt injection and unsafe AI output | Applicable to advisory model use | Treat repository text and model output as untrusted; assert no policy changes, tool execution, or authority escalation. |
| Execution boundary bypass | Future-feature-dependent for runner invocation | No runner exists at Phase 3B.1; future tests must prove registry and admission cannot be bypassed. |
| CI/CD and software supply-chain security | Applicable | Review lockfiles, package sources, permissions, reproducible builds, dependency updates, and independent security gates. |
| HTTP parameter pollution | Applicable | Query/form values can be duplicated; assert deterministic rejection or documented handling. |
| Duplicate JSON keys | Applicable | Parser ambiguity can affect authorization and validation; test parser behavior at API boundaries. |
| Type confusion | Applicable | Strict schema boundaries; test booleans, arrays, objects, nulls, and numeric/string coercion. |
| ReDoS | Applicable | User-controlled search and validation inputs; assert bounded completion and no worker starvation. |
| SSRF | Applicable | GitHub and future advisory/source integrations; enforce fixed hosts, allowlists, bounded redirects, and egress controls. |
| Open redirects | Applicable | Login and navigation URL handling; allow only approved relative or configured destinations. |
| CSV/formula injection | Applicable when exports are enabled | Treat exported business text as spreadsheet content; test formula-leading values and safe export behavior. |
| HTTP header injection | Applicable | Email and response header formatting; reject CR/LF in header values while preserving body text. |
| HTTP request smuggling | Applicable at deployment boundaries | Validate proxy/backend framing behavior in isolated infrastructure using reviewed test cases. |
| Business logic abuse | Applicable | Exercise role/override interactions, lifecycle transitions, replay, and concurrent state changes. |
| Security-related race conditions | Applicable | Test concurrent login, admission, revocation, and terminal transitions against the supported database. |
| Fail-open behavior | Applicable | Missing, malformed, stale, or unavailable policy/evidence must deny privileged behavior. |
| Dependency confusion | Applicable | Verify package source configuration, lockfiles, namespaces, and CI install provenance. |
| Secret rotation and revocation | Applicable | Verify key rotation, session revocation, log/report redaction, and stale credential rejection. |
| Template and expression injection | Applicable | Keep user and model text inert across HTML, Markdown, email, logs, and reports; test legitimate braces/keywords too. |
| Autonomous worker identity/fencing | Future-feature-dependent | Required before any worker integration or execution activation; caller-supplied identity is insufficient. |
| Prompt injection | Applicable to advisory model use; deeper tool risks future-feature-dependent | Treat all repository content as untrusted; assert output cannot alter policy or invoke tools. |
| Autonomous execution boundary bypass | Future-feature-dependent | No runner exists at Phase 3B.1; enforce registry, admission, worker identity, and isolation before activation. |
| Production execution access | Not applicable and prohibited | Proactive test execution must never target production; verify this as a permanent policy invariant. |

The matrix is a planning inventory, not proof that a control or test currently
exists. Each future item needs a named owner, evidence source, test layer, expected
assertion, and explicit status before it can be marked covered.
