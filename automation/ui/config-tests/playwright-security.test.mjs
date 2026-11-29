import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, symlink, truncate, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { isDeepStrictEqual } from "node:util";
import { playwrightArtifactPolicy } from "../playwright-artifact-policy.mjs";
import { createCustomerEmail } from "../fixtures/customer-email.mjs";
import { serializeAuthDiagnostic } from "../fixtures/auth-diagnostics.mjs";
import { safeHttpFailure } from "../fixtures/safe-diagnostics.mjs";
import QASafeReporter from "../qa-safe-reporter.mjs";
import { runChild, safeReport } from "../qa-safe-runner.mjs";
import { describePermission, groupPermissions } from "../../../apps/web/src/permissions/metadata.ts";

const config = await readFile(new URL("../playwright.config.ts", import.meta.url), "utf8");
const compose = await readFile(new URL("../../../docker-compose.qa.yml", import.meta.url), "utf8");
const githubTestCompose = await readFile(new URL("../../../docker-compose.qa-github-test.yml", import.meta.url), "utf8");
const guard = await readFile(new URL("../../../infra/qa/qa-guard.sh", import.meta.url), "utf8");
const qaRunner = await readFile(new URL("../qa-safe-runner.mjs", import.meta.url), "utf8");
const pythonRunner = await readFile(new URL("../../../infra/qa/qa_pytest_runner.py", import.meta.url), "utf8");

test("QA mode disables traces, screenshots, and video", () => {
  assert.deepEqual(playwrightArtifactPolicy("true"), {
    trace: "off",
    screenshot: "off",
    video: "off",
  });
  assert.match(config, /playwrightArtifactPolicy\(process\.env\.NEXUS_QA_MODE\)/);
  assert.match(config, /reporter:\s*qaMode\s*\?\s*\[\['\.\/qa-safe-reporter\.mjs'\]\]/);
  assert.match(config, /PLAYWRIGHT_NO_COPY_PROMPT\s*=\s*'1'/);
  assert.match(compose, /ui-tests:[\s\S]*?NEXUS_QA_MODE:\s*["']true["']/);
  assert.match(guard, /\[ "\$\{NEXUS_QA_MODE:-\}" = "true" \]/);
});

test("GitHub MySQL integration stack is fixed, internal, and tmpfs-only", () => {
  assert.match(githubTestCompose, /^name: nexus-qa-github-test/m);
  assert.match(githubTestCompose, /tmpfs:[\s\S]*?\/var\/lib\/mysql/);
  assert.match(githubTestCompose, /github_test_internal:[\s\S]*?internal: true/);
  assert.doesNotMatch(githubTestCompose, /^\s+ports:/m);
  assert.doesNotMatch(githubTestCompose, /^volumes:\s*$/m);
  assert.doesNotMatch(githubTestCompose, /qa_mysql_data/);
  assert.match(githubTestCompose, /qa_github_migrate/);
  assert.match(githubTestCompose, /qa_github_mysql_test/);
  assert.match(guard, /expected_project=nexus-qa-github-test/);
  assert.match(guard, /\[ "\$\{QA_GITHUB_COMPOSE_PROJECT:-\}" = "\$expected_project" \]/);
  assert.match(guard, /\[ "\$\{QA_GITHUB_DB_STORAGE:-\}" = "tmpfs" \]/);
});

test("auth diagnostics serialize only sanitized status and timing fields", () => {
  const line = serializeAuthDiagnostic({
    endpoint: "login",
    status: 401,
    elapsedMs: 42.4,
    outcome: "completed",
    navigationSucceeded: false,
    workerIndex: 3,
    password: "must-not-appear",
    token: "must-not-appear",
    cookie: "must-not-appear",
    body: "must-not-appear",
    url: "https://invalid.example/path?secret=must-not-appear",
    headers: { authorization: "must-not-appear" },
  });

  assert.deepEqual(JSON.parse(line), {
    endpoint: "login",
    status: 401,
    elapsed_ms: 42,
    outcome: "completed",
    navigation_to_orders_succeeded: false,
    worker_index: 3,
  });
  assert.doesNotMatch(line, /must-not-appear|secret|cookie|authorization|body|url/i);
  assert.throws(() => serializeAuthDiagnostic({ endpoint: "https://x/login" }));
});

test("auth diagnostics represent requests without a terminal event as unmeasured", () => {
  const diagnostic = JSON.parse(serializeAuthDiagnostic({
    endpoint: "me",
    status: null,
    elapsedMs: null,
    outcome: "failed",
    navigationSucceeded: false,
    workerIndex: 0,
  }));
  assert.equal(diagnostic.elapsed_ms, null);
  assert.equal(diagnostic.outcome, "failed");
});

test("UI HTTP failure diagnostics expose only allowlisted operation and status", () => {
  const diagnostic = safeHttpFailure("product_creation", 500);
  assert.deepEqual(JSON.parse(diagnostic), {
    check: "http_status",
    operation: "product_creation",
    outcome: "failed",
    status: 500,
  });
  const hostileOperation = safeHttpFailure("secret\u001b[31m<script>", 503);
  assert.deepEqual(JSON.parse(hostileOperation), {
    check: "http_status",
    operation: "api_request",
    outcome: "failed",
    status: 503,
  });
  assert.doesNotMatch(hostileOperation, /secret|script|\u001b/);
  assert.equal(safeHttpFailure("inventory_lookup", 900), JSON.stringify({
    check: "http_status",
    operation: "inventory_lookup",
    outcome: "failed",
    status: null,
  }));
});

test("permission formatting uses own properties and preserves unknown-key fallback", () => {
  const specialKeys = [
    "constructor:read",
    "prototype:prototype",
    "__proto__:read",
    "toString:toString",
    "valueOf:valueOf",
    "hasOwnProperty:hasOwnProperty",
    "malformed",
    ":",
    "resource:action:extra",
  ];
  const prototypes = [Object.prototype, Array.prototype, Function.prototype];
  const before = prototypes.map(prototype => Object.getOwnPropertyDescriptors(prototype));
  let grouped;
  try {
    grouped = groupPermissions(specialKeys);
  } catch {
    throw new Error("Special permission identifiers caused a formatting exception");
  }
  if (grouped.length === 0 || grouped.some(group => group.permissions.length === 0)) {
    throw new Error("Special permission identifiers did not produce safe fallback groups");
  }
  const unknown = describePermission("billing:read");
  if (unknown.label !== "View billing" || unknown.description !== "Allows this person to view billing.") {
    throw new Error("Unknown permission fallback behavior changed");
  }
  const after = prototypes.map(prototype => Object.getOwnPropertyDescriptors(prototype));
  if (!isDeepStrictEqual(after, before)) {
    throw new Error("Permission formatting modified JavaScript prototypes");
  }
});

test("QA mode suppresses Playwright's automatic DOM snapshot capture", () => {
  assert.match(config, /if \(qaMode\)[\s\S]*?PLAYWRIGHT_NO_COPY_PROMPT\s*=\s*'1'/);
  assert.match(config, /playwrightArtifactPolicy\(process\.env\.NEXUS_QA_MODE\)/);
  assert.match(config, /reporter:\s*qaMode\s*\?\s*\[\['\.\/qa-safe-reporter\.mjs'\]\]/);
});

test("QA browser reporter emits only hashed test identity and safe failure metadata", async () => {
  const marker = "S1_SYNTHETIC_REPORT_MARKER_58f21a";
  const tempDir = await mkdtemp(path.join(os.tmpdir(), "nexus-safe-reporter-test-"));
  const reportFile = path.join(tempDir, "report.json");
  const previous = process.env.NEXUS_QA_DIAGNOSTICS_FILE;
  process.env.NEXUS_QA_DIAGNOSTICS_FILE = reportFile;
  try {
    const reporter = new QASafeReporter();
    const firstTest = { id: marker, title: marker, location: { file: path.resolve("tests/sample.spec.ts"), line: 9 }, annotations: [] };
    const secondTest = { id: `${marker}-http`, title: marker, location: { file: path.resolve("tests/sample.spec.ts"), line: 10 }, annotations: [] };
    reporter.onBegin({}, { allTests: () => [firstTest, secondTest] });
    reporter.onTestBegin(firstTest, { retry: 0 });
    reporter.onStepEnd(
      firstTest,
      {},
      { category: "fixture", error: { message: marker }, location: { file: path.resolve("tests/sample.spec.ts"), line: 9 } },
    );
    reporter.onTestEnd(
      firstTest,
      { status: "failed", retry: 0, errors: [{ message: marker, stack: marker }] },
    );
    reporter.onTestEnd(
      secondTest,
      { status: "failed", retry: 0, errors: [{ message: JSON.stringify({ check: "http_status", operation: "inventory_lookup", outcome: "failed", status: 503 }) }] },
    );
    await reporter.onEnd({ status: "failed" });
    const serialized = await readFile(reportFile, "utf8");
    const record = JSON.parse(serialized);
    assert.equal(record.events.length, 2);
    assert.equal(record.events[0].failure_code, "fixture_failed");
    assert.match(record.events[0].test_id, /^test-[a-f0-9]{16}$/);
    assert.equal(record.events[1].reason_code, "http_status_mismatch");
    assert.equal(record.events[1].actual_status, 503);
    assert.doesNotMatch(serialized, new RegExp(marker));
    assert.doesNotMatch(serialized, /message|stack|title/);
  } finally {
    if (previous === undefined) delete process.env.NEXUS_QA_DIAGNOSTICS_FILE;
    else process.env.NEXUS_QA_DIAGNOSTICS_FILE = previous;
    await rm(tempDir, { recursive: true, force: true });
  }
});

test("safe Playwright report validates final outcomes, retries, skips, and bounded reads", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "nexus-safe-report-validation-"));
  const file = path.join(directory, "report.json");
  const testRecord = {
    id: "trusted-test-id",
    location: { file: path.join(process.cwd(), "tests", "safe.spec.ts"), line: 4 },
    annotations: [],
  };
  try {
    process.env.NEXUS_QA_DIAGNOSTICS_FILE = file;
    const reporter = new QASafeReporter();
    reporter.onBegin({}, { allTests: () => [testRecord] });
    reporter.onTestBegin(testRecord, { retry: 0 });
    reporter.onTestEnd(testRecord, { status: "failed", retry: 0, errors: [] });
    reporter.onTestBegin(testRecord, { retry: 1 });
    reporter.onTestEnd(testRecord, { status: "passed", retry: 1, errors: [] });
    await reporter.onEnd({ status: "passed" });
    const parsed = safeReport(file, directory);
    assert.equal(parsed.consistent, true);
    assert.deepEqual(parsed.counts, { passed: 1, failed: 0, skipped: 0, errors: 0, flaky: 1, expected_failures: 0, unexpected_passes: 0 });
    assert.equal(parsed.events[0].attempts, 2);
    assert.equal(parsed.events[0].flaky, true);

    const skippedDirectory = path.join(directory, "skipped");
    await mkdir(skippedDirectory);
    const skippedFile = path.join(skippedDirectory, "report.json");
    process.env.NEXUS_QA_DIAGNOSTICS_FILE = skippedFile;
    const skippedReporter = new QASafeReporter();
    skippedReporter.onBegin({}, { allTests: () => [testRecord] });
    skippedReporter.onTestBegin(testRecord, { retry: 0 });
    skippedReporter.onTestEnd(testRecord, { status: "skipped", retry: 0, errors: [] });
    await skippedReporter.onEnd({ status: "passed" });
    assert.deepEqual(safeReport(skippedFile, skippedDirectory).counts, { passed: 0, failed: 0, skipped: 1, errors: 0, flaky: 0, expected_failures: 0, unexpected_passes: 0 });
  } finally {
    delete process.env.NEXUS_QA_DIAGNOSTICS_FILE;
    await rm(directory, { recursive: true, force: true });
  }
});

test("Playwright expected failures and unexpected passes remain distinct", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "nexus-safe-expected-outcome-"));
  const file = path.join(directory, "report.json");
  const testRecord = { id: "expected-failure", expectedStatus: "failed", location: { file: path.join(process.cwd(), "tests", "expected.spec.ts"), line: 8 }, annotations: [] };
  try {
    process.env.NEXUS_QA_DIAGNOSTICS_FILE = file;
    const reporter = new QASafeReporter();
    reporter.onBegin({}, { allTests: () => [testRecord] });
    reporter.onTestBegin(testRecord);
    reporter.onTestEnd(testRecord, { status: "failed", retry: 0, errors: [] });
    await reporter.onEnd({ status: "passed" });
    let report = safeReport(file, directory);
    assert.equal(report.consistent, true);
    assert.equal(report.events[0].outcome, "xfailed");
    assert.equal(report.counts.expected_failures, 1);

    await rm(file);
    process.env.NEXUS_QA_DIAGNOSTICS_FILE = file;
    const unexpectedPass = new QASafeReporter();
    unexpectedPass.onBegin({}, { allTests: () => [testRecord] });
    unexpectedPass.onTestBegin(testRecord);
    unexpectedPass.onTestEnd(testRecord, { status: "passed", retry: 0, errors: [] });
    await unexpectedPass.onEnd({ status: "passed" });
    report = safeReport(file, directory);
    assert.equal(report.events[0].outcome, "xpassed");
    assert.equal(report.consistent, false);
    assert.equal(report.counts.unexpected_passes, 1);
  } finally {
    delete process.env.NEXUS_QA_DIAGNOSTICS_FILE;
    await rm(directory, { recursive: true, force: true });
  }
});

test("safe Playwright report rejects incomplete, contradictory, malformed, oversized, and unsafe files", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "nexus-safe-report-reject-"));
  const file = path.join(directory, "report.json");
  const event = { kind: "test", test_id: "test-0123456789abcdef", phase: "test_or_fixture", outcome: "passed", file: "tests/a.spec.ts", line: 1, attempts: 1, flaky: false };
  const payload = { version: 2, run_status: "passed", expected_test_count: 1, events: [event] };
  try {
    await writeFile(file, JSON.stringify({ ...payload, expected_test_count: 2 }));
    assert.equal(safeReport(file, directory), null);
    await writeFile(file, JSON.stringify({ ...payload, run_status: "passed", events: [{ ...event, outcome: "failed", failure_code: "test_failed" }] }));
    assert.equal(safeReport(file, directory).consistent, false);
    await writeFile(file, JSON.stringify({ ...payload, events: [{ ...event, error_type: "AssertionError" }] }));
    assert.equal(safeReport(file, directory), null);
    await writeFile(file, "{");
    assert.equal(safeReport(file, directory), null);
    await writeFile(file, "");
    await truncate(file, 2_000_001);
    assert.equal(safeReport(file, directory), null);
    await rm(file);
    await symlink(path.join(directory, "missing"), file);
    assert.equal(safeReport(file, directory), null);
    assert.equal(safeReport(path.join(directory, "../report.json"), directory), null);
    assert.equal(safeReport(path.join(directory, "missing.json"), directory), null);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("fixed UI child watchdog distinguishes timeout and reaps descendants", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "nexus-safe-watchdog-"));
  const pidFile = path.join(directory, "child.pid");
  try {
    const script = [
      "const fs = require('node:fs');",
      "const { spawn } = require('node:child_process');",
      "const child = spawn(process.execPath, ['-e', \"process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)\"], { stdio: 'ignore' });",
      `fs.writeFileSync(${JSON.stringify(pidFile)}, String(child.pid));`,
      "setInterval(() => {}, 1000);",
    ].join("\n");
    const result = await runChild(process.execPath, ["-e", script], { timeoutMs: 200, graceMs: 100 });
    assert.equal(result.reason, "timeout");
    assert.notEqual(result.status, 0);
    const childPid = Number((await readFile(pidFile, "utf8")).trim());
    let alive = true;
    try { process.kill(childPid, 0); } catch { alive = false; }
    if (alive && process.platform === "linux") {
      try { alive = !(await readFile(`/proc/${childPid}/stat`, "utf8")).split(" ")[2].includes("Z"); } catch { alive = false; }
    }
    assert.equal(alive, false, "watchdog left a child process running");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("QA runners redirect raw streams and keep fixed guarded selectors", () => {
  assert.match(guard, /exec python \/qa\/qa_pytest_runner\.py api/);
  assert.match(guard, /exec python \/qa\/qa_pytest_runner\.py unit/);
  assert.match(guard, /exec node \/tests\/qa-safe-runner\.mjs/);
  assert.match(qaRunner, /stdio:\s*\['ignore',\s*'ignore',\s*'ignore'\]/);
  assert.match(pythonRunner, /stdout=subprocess\.DEVNULL,\s*stderr=subprocess\.DEVNULL/);
  assert.match(pythonRunner, /diagnostic_channel_invalid/);
});

test("missing or false QA mode preserves local artifact behavior", () => {
  const localPolicy = { trace: "retain-on-failure", screenshot: "only-on-failure" };
  assert.deepEqual(playwrightArtifactPolicy(undefined), localPolicy);
  assert.deepEqual(playwrightArtifactPolicy("false"), localPolicy);
});

test("unrecognized QA mode fails closed instead of enabling failure traces", () => {
  for (const mode of ["1", "yes", "TRUE", "enabled"]) {
    assert.throws(() => playwrightArtifactPolicy(mode), /NEXUS_QA_MODE/);
  }
});

test("customer fixture emails include the worker index and a unique UUID", () => {
  const emailPattern = /^playwright-(\d+)-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})@example\.com$/;
  const firstWorkerEmails = Array.from({ length: 10 }, () => createCustomerEmail(0));
  const secondWorkerEmail = createCustomerEmail(1);

  assert.equal(new Set(firstWorkerEmails).size, firstWorkerEmails.length);
  assert.notEqual(firstWorkerEmails[0], secondWorkerEmail);
  for (const email of [...firstWorkerEmails, secondWorkerEmail]) {
    assert.match(email, emailPattern);
  }
  assert.throws(() => createCustomerEmail(-1), /worker index/);
});

test("QA bootstrap always enters through its guarded fixed command", () => {
  assert.match(compose, /qa-bootstrap:[\s\S]*?entrypoint:\s*\["\/bin\/sh",\s*"\/qa\/qa-guard\.sh",\s*"bootstrap"\]/);
  assert.match(guard, /bootstrap\)[\s\S]*?exec python -m app\.commands\.bootstrap_admin/);
  const targetValidation = guard.indexOf("validate_database_target\n\ncase \"$mode\" in");
  const bootstrapMode = guard.indexOf("    bootstrap)");
  assert.ok(targetValidation >= 0 && bootstrapMode > targetValidation);
});
