import { chmodSync, mkdirSync, mkdtempSync, rmSync, readdirSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { test } from "@playwright/test";

const marker = "S1_SYNTHETIC_UI_OUTPUT_43b1d8";
const activeEscape = "\u001b[31m";
const playwrightBin = "/tests/node_modules/.bin/playwright";

function failProbe(reason: string): never {
  test.info().annotations.push({ type: "qa_probe", description: reason });
  const error = new Error(JSON.stringify({ check: "qa_probe", reason_code: reason }));
  error.name = `QA_PROBE_${reason.toUpperCase()}`;
  throw error;
}

function installFakeNpx(directory: string): string {
  const bin = path.join(directory, "bin");
  const executable = path.join(bin, "npx");
  mkdirSync(bin);
  const source = [
    "#!/usr/bin/env node",
    "const { spawnSync } = require('node:child_process');",
    `const env = { ...process.env, NEXUS_QA_DIAGNOSTICS_FILE: process.env.NEXUS_QA_PROBE_REPORT };`,
    `const result = spawnSync(${JSON.stringify(playwrightBin)}, ['test', '--config=' + process.env.NEXUS_QA_PROBE_CONFIG], { stdio: 'inherit', env });`,
    "process.exit(Number.isInteger(result.status) ? result.status : 1);",
  ].join("\n");
  writeFileSync(executable, source, { mode: 0o700 });
  chmodSync(executable, 0o700);
  return executable;
}

function probeSpec(importUrl: string): string {
  return [
    `import { test as base, expect } from ${JSON.stringify(importUrl)};`,
    `const marker = ${JSON.stringify(marker)};`,
    `const hostile = ${JSON.stringify(marker + activeEscape + "\u202eS1_SYNTHETIC_RLO\u202c")};`,
    "const test = base.extend({",
    "  setupFailure: async ({}, use) => { throw new Error(hostile); await use(); },",
    "  teardownFailure: async ({}, use) => { await use(); throw new Error(hostile); },",
    "});",
    "test('synthetic dynamic title ' + marker, async ({ page }) => {",
    "  try {",
    "    page.on('console', message => process.stderr.write(message.text()));",
    "    page.on('pageerror', error => process.stdout.write(error.message));",
    "    await page.setContent('<main>synthetic probe</main>');",
    "    await page.evaluate(value => { console.error(value); setTimeout(() => { throw new Error(value); }, 0); }, hostile);",
    "    expect({ password: marker }).toEqual({ password: 'expected-safe-value' });",
    "  } catch (error) {",
    "    if (error instanceof Error && error.name.startsWith('QA_PROBE_')) throw error;",
    "    const safeError = new Error(JSON.stringify({ check: 'qa_probe', reason_code: 'harness_exception' }));",
    "    safeError.name = 'QA_PROBE_HARNESS_EXCEPTION';",
    "    throw safeError;",
    "  }",
    "});",
    "test('synthetic fixture setup failure', async ({ setupFailure }) => { void setupFailure; });",
    "test('synthetic fixture teardown failure', async ({ teardownFailure }) => { void teardownFailure; });",
    "",
  ].join("\n");
}

function restrictedArtifacts(directory: string): string[] {
  const found: string[] = [];
  const visit = (current: string) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const target = path.join(current, entry.name);
      if (entry.isDirectory()) visit(target);
      else if (/error-context\.md|trace\.zip|\.(?:png|webm|html)$/i.test(entry.name)) found.push(entry.name);
    }
  };
  try {
    visit(directory);
  } catch {
    return found;
  }
  return found;
}

test("QA output boundary hides real Playwright failures and preserves failure status", () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), "nexus-qa-ui-output-"));
  try {
  const specDir = path.join(directory, "tests");
  mkdirSync(specDir);
  const testFile = path.join(specDir, "synthetic.spec.ts");
  const importUrl = pathToFileURL("/tests/node_modules/@playwright/test/index.mjs").href;
  writeFileSync(testFile, probeSpec(importUrl));
  const reporterPath = path.resolve("qa-safe-reporter.mjs");
  const configPath = path.join(directory, "restricted.config.mjs");
  const positiveConfigPath = path.join(directory, "positive.config.mjs");
  const probeReportPath = path.join(directory, "probe-report.json");
  const common = `import { defineConfig } from ${JSON.stringify(pathToFileURL("/tests/node_modules/@playwright/test/index.mjs").href)};\n`;
  writeFileSync(configPath, `${common}export default defineConfig({ testDir: ${JSON.stringify(specDir)}, fullyParallel: false, workers: 1, retries: 0, reporter: [${JSON.stringify(reporterPath)}], outputDir: ${JSON.stringify(path.join(directory, "restricted-output"))}, use: { trace: 'off', screenshot: 'off', video: 'off' } });\n`);
  writeFileSync(positiveConfigPath, `${common}export default defineConfig({ testDir: ${JSON.stringify(specDir)}, fullyParallel: false, workers: 1, retries: 0, reporter: [['list']], outputDir: ${JSON.stringify(path.join(directory, "positive-output"))}, use: { trace: 'off', screenshot: 'off', video: 'off' } });\n`);
    installFakeNpx(directory);
    const runner = path.resolve("qa-safe-runner.mjs");
    const result = spawnSync(process.execPath, [runner], {
      encoding: "utf8",
      env: {
        ...process.env,
        PATH: `${path.join(directory, "bin")}${path.delimiter}${process.env.PATH}`,
        NEXUS_QA_PROBE_CONFIG: configPath,
        NEXUS_QA_PROBE_REPORT: probeReportPath,
        NEXUS_QA_MODE: "true",
        PLAYWRIGHT_NO_COPY_PROMPT: "1",
      },
    });
    const output = result.stdout + result.stderr;
    if (result.status !== 1) failProbe("inner_exit_not_one");
    if (!result.stdout.trim()) failProbe("runner_output_empty");
    if (output.includes(marker)) failProbe("synthetic_marker_visible");
    if (output.includes("\u001b") || output.includes("\u202e")) failProbe("terminal_control_visible");
    let summary;
    try {
      summary = JSON.parse(result.stdout.trim());
    } catch {
      failProbe("summary_invalid");
    }
    if (!summary || typeof summary !== "object" || summary.exit_code !== 1 || summary.counts?.failed < 3 || summary.failures?.length < 3) failProbe("summary_invalid");
    if (restrictedArtifacts(path.join(directory, "restricted-output")).length !== 0) failProbe("restricted_artifact_created");

    const positive = spawnSync(playwrightBin, ["test", `--config=${positiveConfigPath}`], {
      cwd: "/tests",
      encoding: "utf8",
      env: { ...process.env, NEXUS_QA_MODE: "false" },
    });
    if (positive.status === 0 || !(positive.stdout + positive.stderr).includes(marker)) failProbe("positive_control_missed");
  } catch (error) {
    if (error instanceof Error && error.name.startsWith("QA_PROBE_")) throw error;
    failProbe("harness_exception");
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("QA output boundary fails closed when a runner provides no structured report", () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), "nexus-qa-ui-init-"));
  try {
    const bin = path.join(directory, "bin");
    mkdirSync(bin);
    const executable = path.join(bin, "npx");
    writeFileSync(executable, "#!/bin/sh\nexit 0\n", { mode: 0o700 });
    chmodSync(executable, 0o700);
    const result = spawnSync(process.execPath, [path.resolve("qa-safe-runner.mjs")], {
      encoding: "utf8",
      env: { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}` },
    });
    if (result.status !== 70 || !result.stdout.includes('"code":"diagnostic_channel_invalid"')) {
      throw new Error("Missing safe diagnostics did not fail the QA runner closed");
    }
    if (result.stdout.includes(marker) || result.stderr.includes(marker)) {
      throw new Error("The safe infrastructure error exposed synthetic output");
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
