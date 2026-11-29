import { chmodSync, closeSync, constants, lstatSync, mkdtempSync, openSync, readSync, realpathSync, rmSync, fstatSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const MAX_REPORT_BYTES = 2_000_000;
const MAX_EVENTS = 5000;
const WATCHDOG_MS = 900_000;
const TERMINATION_GRACE_MS = 3000;
const phases = new Set(['test_or_fixture', 'runner']);
const outcomes = new Set(['passed', 'failed', 'skipped', 'error', 'xfailed', 'xpassed']);
const filePattern = /^tests\/[A-Za-z0-9_.\-/]+\.(?:spec|test)\.[cm]?[jt]sx?$/;
const idPattern = /^(?:test-[a-f0-9]{16}|runner)$/;

function safeEvent(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  if (Object.keys(value).some(key => !['kind', 'test_id', 'phase', 'outcome', 'failure_code', 'error_type', 'file', 'line', 'reason_code', 'operation', 'actual_status', 'attempts', 'flaky'].includes(key))) return null;
  if (!['test', 'runner'].includes(value.kind) || typeof value.test_id !== 'string' || !idPattern.test(value.test_id)) return null;
  if (!phases.has(value.phase) || !outcomes.has(value.outcome)) return null;
  if (typeof value.file !== 'string' || value.file.length > 256 || !filePattern.test(value.file) || value.file.split('/').includes('..')) return null;
  if (value.line !== null && (!Number.isInteger(value.line) || value.line < 1 || value.line > 10_000_000)) return null;
  const event = { kind: value.kind, test_id: value.test_id, phase: value.phase, outcome: value.outcome, file: value.file, line: value.line };
  if (value.kind === 'test') {
    if (value.phase !== 'test_or_fixture' || !Number.isInteger(value.attempts) || value.attempts < 1 || value.attempts > 20 || typeof value.flaky !== 'boolean') return null;
    event.attempts = value.attempts;
    event.flaky = value.flaky;
  }
  if (value.outcome === 'failed' || value.outcome === 'error' || value.outcome === 'xpassed') {
    if (!['test_failed', 'test_error', 'fixture_failed', 'hook_failed', 'step_failed', 'playwright_runner_error'].includes(value.failure_code)) return null;
    event.failure_code = value.failure_code;
  }
  if (value.error_type !== undefined) {
    if (!['failed', 'error', 'xpassed'].includes(value.outcome) || !['Error', 'TimeoutError', 'AssertionError', 'ExpectError', 'TestError'].includes(value.error_type)) return null;
    event.error_type = value.error_type;
  }
  if (value.reason_code !== undefined) {
    if (['inner_exit_not_one', 'runner_output_empty', 'synthetic_marker_visible', 'terminal_control_visible', 'summary_invalid', 'restricted_artifact_created', 'positive_control_missed', 'harness_exception'].includes(value.reason_code)) {
      if (value.operation !== undefined || value.actual_status !== undefined) return null;
      event.reason_code = value.reason_code;
    } else if (value.reason_code === 'http_status_mismatch') {
      if (!['inventory_lookup', 'inventory_setup', 'product_creation', 'api_request'].includes(value.operation)) return null;
      if (value.actual_status !== null && (!Number.isInteger(value.actual_status) || value.actual_status < 100 || value.actual_status > 599)) return null;
      event.reason_code = value.reason_code;
      event.operation = value.operation;
      event.actual_status = value.actual_status;
    } else return null;
  } else if (value.operation !== undefined || value.actual_status !== undefined) return null;
  return event;
}

export function safeReport(file, reportDirectory) {
  let fd;
  try {
    const realDirectory = realpathSync(reportDirectory);
    if (realDirectory !== reportDirectory || path.dirname(file) !== reportDirectory || path.basename(file) !== 'report.json') return null;
    const info = lstatSync(file);
    if (!info.isFile() || info.nlink !== 1 || info.size > MAX_REPORT_BYTES) return null;
    fd = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    const opened = fstatSync(fd);
    if (!opened.isFile() || opened.nlink !== 1 || opened.ino !== info.ino || opened.dev !== info.dev) return null;
    const chunks = [];
    let size = 0;
    const buffer = Buffer.alloc(64 * 1024);
    while (size <= MAX_REPORT_BYTES) {
      const read = readSync(fd, buffer, 0, Math.min(buffer.length, MAX_REPORT_BYTES + 1 - size), null);
      if (read === 0) break;
      chunks.push(Buffer.from(buffer.subarray(0, read)));
      size += read;
    }
    if (size > MAX_REPORT_BYTES) return null;
    const payload = JSON.parse(Buffer.concat(chunks, size).toString('utf8'));
    if (!payload || Object.keys(payload).sort().join(',') !== 'events,expected_test_count,run_status,version' || payload.version !== 2) return null;
    if (!['passed', 'failed', 'timedout', 'interrupted'].includes(payload.run_status) || !Number.isInteger(payload.expected_test_count) || payload.expected_test_count < 1 || payload.expected_test_count > MAX_EVENTS) return null;
    if (!Array.isArray(payload.events) || payload.events.length > MAX_EVENTS) return null;
    const events = payload.events.map(safeEvent);
    if (events.some(event => event === null)) return null;
    const finalTests = events.filter(event => event.kind === 'test');
    const runnerErrors = events.filter(event => event.kind === 'runner');
    if (finalTests.length !== payload.expected_test_count || new Set(finalTests.map(event => event.test_id)).size !== finalTests.length || runnerErrors.some(event => event.outcome !== 'error')) return null;
    const counts = { passed: 0, failed: 0, skipped: 0, errors: 0, flaky: 0, expected_failures: 0, unexpected_passes: 0 };
    for (const event of finalTests) {
      if (event.outcome === 'error') counts.errors += 1;
      else if (event.outcome === 'xfailed') counts.expected_failures += 1;
      else if (event.outcome === 'xpassed') counts.unexpected_passes += 1;
      else counts[event.outcome] += 1;
      if (event.flaky) counts.flaky += 1;
    }
    counts.errors += runnerErrors.length;
    const hasFailure = counts.failed + counts.errors + counts.unexpected_passes > 0;
    return { runStatus: payload.run_status, counts, events, consistent: payload.run_status === 'passed' ? !hasFailure : payload.run_status === 'failed' ? hasFailure : true };
  } catch {
    return null;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

function groupExists(pid) {
  try { process.kill(-pid, 0); return true; } catch (error) { return error.code === 'EPERM'; }
}

async function terminateGroup(pid, graceMs) {
  try { process.kill(-pid, 'SIGTERM'); } catch { return; }
  const deadline = Date.now() + graceMs;
  while (Date.now() < deadline && groupExists(pid)) await new Promise(resolve => setTimeout(resolve, 40));
  if (groupExists(pid)) {
    try { process.kill(-pid, 'SIGKILL'); } catch {}
  }
}

export function runChild(command, args, { timeoutMs = WATCHDOG_MS, graceMs = TERMINATION_GRACE_MS, env = process.env } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd: path.dirname(fileURLToPath(import.meta.url)), env: { ...env, PLAYWRIGHT_NO_COPY_PROMPT: '1' }, stdio: ['ignore', 'ignore', 'ignore'], detached: true });
    let reason = null;
    let termination = Promise.resolve();
    const terminate = why => {
      if (reason) return;
      reason = why;
      termination = terminateGroup(child.pid, graceMs);
    };
    const onInt = () => terminate('cancelled');
    const onTerm = () => terminate('cancelled');
    const onHup = () => terminate('cancelled');
    process.on('SIGINT', onInt);
    process.on('SIGTERM', onTerm);
    process.on('SIGHUP', onHup);
    const watchdog = setTimeout(() => terminate('timeout'), timeoutMs);
    child.once('error', error => {
      clearTimeout(watchdog);
      process.off('SIGINT', onInt); process.off('SIGTERM', onTerm); process.off('SIGHUP', onHup);
      reject(error);
    });
    child.once('close', async (code, signal) => {
      clearTimeout(watchdog);
      if (!reason && groupExists(child.pid)) {
        reason = 'cleanup';
        termination = terminateGroup(child.pid, graceMs);
      }
      await termination;
      process.off('SIGINT', onInt); process.off('SIGTERM', onTerm); process.off('SIGHUP', onHup);
      const status = Number.isInteger(code) ? code : signal === 'SIGINT' ? 130 : signal === 'SIGTERM' ? 143 : 70;
      resolve({ status, reason: reason === 'cleanup' ? null : reason });
    });
  });
}

function emit(value) { process.stdout.write(`${JSON.stringify(value)}\n`); }

export async function main() {
  let tempDir;
  try {
    tempDir = mkdtempSync(path.join(os.tmpdir(), 'nexus-qa-report-'));
    chmodSync(tempDir, 0o700);
    const reportFile = path.join(tempDir, 'report.json');
    const env = { ...process.env, NEXUS_QA_DIAGNOSTICS_FILE: reportFile };
    const result = await runChild('npx', ['playwright', 'test', '--config=/tests/playwright.config.ts'], { timeoutMs: WATCHDOG_MS, graceMs: TERMINATION_GRACE_MS, env });
    if (result.reason === 'timeout') {
      emit({ kind: 'qa_infrastructure_error', code: 'execution_timeout', exit_code: 124, suite: 'ui-regression' });
      return 124;
    }
    if (result.reason === 'cancelled') {
      const exitCode = result.status || 130;
      emit({ kind: 'qa_infrastructure_error', code: 'execution_cancelled', exit_code: exitCode, suite: 'ui-regression' });
      return exitCode;
    }
    const report = safeReport(reportFile, tempDir);
    if (!report) {
      const code = result.status === 0 ? 70 : result.status;
      emit({ kind: 'qa_infrastructure_error', code: 'diagnostic_channel_invalid', exit_code: code, suite: 'ui-regression' });
      return code;
    }
    if (!report.consistent || report.runStatus === 'timedout' || report.runStatus === 'interrupted' || (report.runStatus === 'passed' && result.status !== 0) || (report.runStatus === 'failed' && result.status === 0)) {
      const code = result.status === 0 ? 70 : result.status;
      emit({ kind: 'qa_infrastructure_error', code: 'diagnostic_evidence_inconsistent', exit_code: code, suite: 'ui-regression' });
      return code;
    }
    emit({ kind: 'qa_test_summary', suite: 'ui-regression', exit_code: result.status, counts: report.counts, failures: report.events.filter(event => event.outcome === 'failed' || event.outcome === 'error').slice(0, 500) });
    return result.status;
  } catch {
    emit({ kind: 'qa_infrastructure_error', code: 'runner_initialization_failed', exit_code: 70 });
    return 70;
  } finally {
    if (tempDir) {
      try { rmSync(tempDir, { recursive: true, force: true }); }
      catch { emit({ kind: 'qa_infrastructure_error', code: 'diagnostic_cleanup_failed', exit_code: 70 }); }
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  process.exitCode = await main();
}
