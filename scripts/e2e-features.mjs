#!/usr/bin/env node
// Runs the feature browser tests that verify leaves out (F19 V2), one group after another, and
// prints how long each group and each project took. The nightly workflow runs one group per job;
// locally, run them all after a production build.
//   node scripts/e2e-features.mjs [group ...]
// Needs the base seed with SEED_SAMPLE_ACCOUNTS=1 (its output named in E2E_SEED_OUTPUT), then
// `seed:board`, `seed:partners` and `seed:earnings -- --at=2026-11-20T19:46:00-05:00`. Server
// output goes to E2E_SERVER_LOG when it is set. Each group keeps its traces and screenshots in
// test-results/<group>, so a later group never empties an earlier one's.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { FEATURE_GROUPS } from './e2e-projects.mjs';

const groups = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(FEATURE_GROUPS);
const outDir = process.env.E2E_FEATURES_OUT ?? path.join('test-results', 'e2e-features');
mkdirSync(outDir, { recursive: true });

/** Each project's wall time, from its first test's start to its last test's end, and its tests. */
function projectTimes(reportFile) {
  if (!existsSync(reportFile)) return new Map();
  const report = JSON.parse(readFileSync(reportFile, 'utf8'));
  const times = new Map();
  const walk = (suite) => {
    for (const spec of suite.specs ?? []) {
      for (const test of spec.tests ?? []) {
        for (const result of test.results ?? []) {
          const start = Date.parse(result.startTime);
          const entry = times.get(test.projectName) ?? { start, end: start, tests: 0, failed: 0 };
          entry.start = Math.min(entry.start, start);
          entry.end = Math.max(entry.end, start + result.duration);
          entry.tests += 1;
          if (!['passed', 'skipped'].includes(result.status)) entry.failed += 1;
          times.set(test.projectName, entry);
        }
      }
    }
    for (const child of suite.suites ?? []) walk(child);
  };
  for (const suite of report.suites ?? []) walk(suite);
  return times;
}

const minutes = (ms) => `${(ms / 60_000).toFixed(1)} min`;
const summary = [];
let failed = false;

for (const group of groups) {
  const projects = FEATURE_GROUPS[group];
  if (!projects) {
    console.error(`No group "${group}". Groups: ${Object.keys(FEATURE_GROUPS).join(', ')}`);
    process.exit(2);
  }
  const reportFile = path.join(outDir, `${group}.json`);
  const reporters = process.env.CI ? 'github,html,json' : 'list,json';
  const started = Date.now();
  // One quoted command string: Windows needs a shell to run npx, and every argument is static.
  const result = spawnSync(
    `npx playwright test ${projects.map((project) => `--project=${project}`).join(' ')} --reporter=${reporters} --output=${path.join('test-results', group)}`,
    {
      stdio: 'inherit',
      shell: true,
      env: {
        ...process.env,
        E2E_ADMIN: '1',
        E2E_PARTNER: '1',
        PLAYWRIGHT_JSON_OUTPUT_NAME: reportFile,
        PLAYWRIGHT_HTML_OUTPUT_DIR: path.join('playwright-report', group),
        PLAYWRIGHT_HTML_OPEN: 'never',
      },
    },
  );
  const wall = Date.now() - started;
  if (result.status !== 0) failed = true;
  summary.push(`${group}: ${result.status === 0 ? 'passed' : 'FAILED'} in ${minutes(wall)}`);
  for (const [project, time] of projectTimes(reportFile)) {
    summary.push(
      `  ${project}: ${minutes(time.end - time.start)}, ${time.tests} tests${time.failed ? `, ${time.failed} failed` : ''}`,
    );
  }
}

process.stderr.write(`\nFeature browser tests\n${summary.join('\n')}\n`);
process.exit(failed ? 1 : 0);
