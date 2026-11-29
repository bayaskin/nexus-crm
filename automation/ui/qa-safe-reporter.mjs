import { createHash } from 'node:crypto';
import { openSync, writeFileSync, closeSync } from 'node:fs';
import path from 'node:path';

const MAX_EVENTS = 5000;
const MAX_REPORT_BYTES = 2_000_000;
const SAFE_HTTP_OPERATIONS = new Set(['inventory_lookup', 'inventory_setup', 'product_creation', 'api_request']);
const SAFE_ERROR_TYPES = new Set(['Error', 'TimeoutError', 'AssertionError', 'ExpectError', 'TestError']);

function safeErrorDetails(error) {
  try {
    const probeNames = new Map([
      ['QA_PROBE_INNER_EXIT_NOT_ONE', 'inner_exit_not_one'],
      ['QA_PROBE_RUNNER_OUTPUT_EMPTY', 'runner_output_empty'],
      ['QA_PROBE_SYNTHETIC_MARKER_VISIBLE', 'synthetic_marker_visible'],
      ['QA_PROBE_TERMINAL_CONTROL_VISIBLE', 'terminal_control_visible'],
      ['QA_PROBE_SUMMARY_INVALID', 'summary_invalid'],
      ['QA_PROBE_RESTRICTED_ARTIFACT_CREATED', 'restricted_artifact_created'],
      ['QA_PROBE_POSITIVE_CONTROL_MISSED', 'positive_control_missed'],
      ['QA_PROBE_HARNESS_EXCEPTION', 'harness_exception'],
    ]);
    const byName = probeNames.get(error?.name);
    if (byName) return { reason_code: byName };
    if (!error || typeof error.message !== 'string' || error.message.length > 256) return null;
    const value = JSON.parse(error.message);
    if (value?.check === 'qa_probe' && Object.keys(value).sort().join(',') === 'check,reason_code') {
      const reasons = new Set([...probeNames.values()]);
      if (reasons.has(value.reason_code)) return { reason_code: value.reason_code };
      return null;
    }
    if (!value || Object.keys(value).sort().join(',') !== 'check,operation,outcome,status') return null;
    if (value.check !== 'http_status' || value.outcome !== 'failed' || !SAFE_HTTP_OPERATIONS.has(value.operation)) return null;
    if (value.status !== null && (!Number.isInteger(value.status) || value.status < 100 || value.status > 599)) return null;
    return { reason_code: 'http_status_mismatch', operation: value.operation, actual_status: value.status };
  } catch {
    return null;
  }
}

function safeLocation(location) {
  if (!location || typeof location.file !== 'string') return { file: 'tests/unknown.spec.ts', line: null };
  const file = path.relative(process.cwd(), location.file).replaceAll('\\', '/');
  if (!/^tests\/[A-Za-z0-9_.\-/]+\.(?:spec|test)\.[cm]?[jt]sx?$/.test(file) || file.split('/').includes('..')) {
    return { file: 'tests/unknown.spec.ts', line: null };
  }
  const line = Number.isInteger(location.line) && location.line > 0 && location.line <= 10_000_000 ? location.line : null;
  return { file, line };
}

function safeOutcome(status) {
  if (status === 'passed') return 'passed';
  if (status === 'skipped') return 'skipped';
  if (status === 'failed') return 'failed';
  return 'error';
}

export default class QASafeReporter {
  constructor() {
    this.tests = new Map();
    this.runnerErrors = [];
    this.reportFile = process.env.NEXUS_QA_DIAGNOSTICS_FILE;
    this.expectedTestCount = 0;
  }

  onBegin(_config, suite) {
    this.expectedTestCount = suite.allTests().length;
  }

  onTestBegin(test) {
    const key = String(test.id);
    const prior = this.tests.get(key);
    this.tests.set(key, { attempts: prior?.attempts ?? 0, latest: null, stepFailure: null });
  }

  onTestEnd(test, result) {
    if (this.tests.size >= MAX_EVENTS && !this.tests.has(String(test.id))) throw new Error('safe diagnostic event limit exceeded');
    const key = String(test.id);
    const attempt = this.tests.get(key) ?? { attempts: 0, latest: null, stepFailure: null };
    const digest = createHash('sha256').update(key).digest('hex').slice(0, 16);
    const location = safeLocation(test.location);
    let outcome = safeOutcome(result.status);
    if (test.expectedStatus === 'failed' && result.status === 'failed') outcome = 'xfailed';
    else if (test.expectedStatus === 'failed' && result.status === 'passed') outcome = 'xpassed';
    const retries = Number.isInteger(result.retry) && result.retry >= 0 && result.retry < 20 ? result.retry : 0;
    const event = {
      kind: 'test',
      test_id: `test-${digest}`,
      phase: 'test_or_fixture',
      outcome,
      file: location.file,
      line: location.line,
      attempts: retries + 1,
      flaky: outcome === 'passed' && retries > 0,
    };
    if (outcome === 'failed' || outcome === 'error' || outcome === 'xpassed') {
      event.failure_code = outcome === 'failed' ? 'test_failed' : 'test_error';
      Object.assign(event, attempt.stepFailure ?? {});
      const errorType = result.errors?.map(error => SAFE_ERROR_TYPES.has(error?.name) ? error.name : null).find(Boolean);
      if (errorType) event.error_type = errorType;
    }
    const probeNames = new Set(['inner_exit_not_one', 'runner_output_empty', 'synthetic_marker_visible', 'terminal_control_visible', 'summary_invalid', 'restricted_artifact_created', 'positive_control_missed', 'harness_exception']);
    const probeAnnotation = test.annotations?.find(annotation => annotation.type === 'qa_probe' && probeNames.has(annotation.description));
    if (probeAnnotation) event.reason_code = probeAnnotation.description;
    const safeDetails = result.errors?.map(safeErrorDetails).find(Boolean);
    if (safeDetails) Object.assign(event, safeDetails);
    attempt.attempts = retries + 1;
    attempt.latest = event;
    this.tests.set(key, attempt);
  }

  onStepEnd(test, _result, step) {
    if (!step.error) return;
    const categories = new Map([
      ['fixture', ['fixture_failed']],
      ['hook', ['hook_failed']],
      ['test.step', ['step_failed']],
      ['expect', ['step_failed']],
      ['pw:api', ['step_failed']],
    ]);
    const classification = categories.get(step.category);
    if (!classification) return;
    const attempt = this.tests.get(String(test.id)) ?? { attempts: 0, latest: null, stepFailure: null };
    attempt.stepFailure = { failure_code: classification[0] };
    this.tests.set(String(test.id), attempt);
  }

  onError(_error) {
    if (this.runnerErrors.length >= MAX_EVENTS) throw new Error('safe diagnostic event limit exceeded');
    this.runnerErrors.push({ kind: 'runner', test_id: 'runner', phase: 'runner', outcome: 'error', failure_code: 'playwright_runner_error', file: 'tests/unknown.spec.ts', line: null });
  }

  async onEnd(result) {
    if (!this.reportFile) return;
    const events = [...this.tests.values()].map(value => value.latest).filter(Boolean);
    events.push(...this.runnerErrors);
    const payload = {
      version: 2,
      run_status: ['passed', 'failed', 'timedout', 'interrupted'].includes(result.status) ? result.status : 'interrupted',
      expected_test_count: this.expectedTestCount,
      events,
    };
    const raw = JSON.stringify(payload);
    if (Buffer.byteLength(raw, 'utf8') > MAX_REPORT_BYTES) return;
    let fd;
    try {
      fd = openSync(this.reportFile, 'wx', 0o600);
      writeFileSync(fd, raw, { encoding: 'utf8' });
    } finally {
      if (fd !== undefined) closeSync(fd);
    }
  }
}
