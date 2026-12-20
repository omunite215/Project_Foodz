import { readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { CORE_PROJECTS, FEATURE_GROUPS } from '../../scripts/e2e-projects.mjs';

/*
 * F19 V2: every Playwright project runs somewhere. verify and CI's main job run the core
 * projects; the nightly feature workflow runs the groups. A new project left out of both would
 * never run, so this fails until it is added to one of them (scripts/e2e-projects.mjs).
 */

vi.stubEnv('E2E_ADMIN', '1');
vi.stubEnv('E2E_PARTNER', '1');
const { default: config } = await import('../../playwright.config');
afterAll(() => {
  vi.unstubAllEnvs();
});

const projects = (config.projects ?? []).map((project) => ({
  name: project.name ?? '',
  dependencies: project.dependencies ?? [],
  testMatch: patterns(project.testMatch),
  testIgnore: patterns(project.testIgnore),
}));
const grouped = Object.values(FEATURE_GROUPS).flat();

/** The config writes every match as a regular expression; a glob here needs this test updated. */
function patterns(value: unknown): RegExp[] {
  const list = (Array.isArray(value) ? value : [value]).filter((item) => item !== undefined);
  for (const item of list) {
    if (!(item instanceof RegExp)) throw new Error(`Expected a RegExp, got ${String(item)}.`);
  }
  return list as RegExp[];
}

/** Where a project runs: verify's core list, or its nightly group. */
const placeOf = (name: string) =>
  CORE_PROJECTS.includes(name)
    ? 'core'
    : (Object.entries(FEATURE_GROUPS).find(([, members]) => members.includes(name))?.[0] ?? name);

// Playwright tests a project's patterns against each file's absolute path.
const e2eDir = resolve(import.meta.dirname, '../e2e');
const testFiles = (readdirSync(e2eDir, { recursive: true }) as string[])
  .map((file) => resolve(e2eDir, file).replaceAll('\\', '/'))
  .filter((file) => /(\.spec|\/setup)\.ts$/.test(file));
const runsFile = (project: (typeof projects)[number], file: string) =>
  project.testMatch.some((pattern) => pattern.test(file)) &&
  !project.testIgnore.some((pattern) => pattern.test(file));
const short = (file: string) => file.slice(file.indexOf('tests/e2e/'));

describe('where each browser test project runs', () => {
  it('puts every project in the core list or in exactly one nightly group', () => {
    const places = projects.map(({ name }) => ({
      name,
      places: Number(CORE_PROJECTS.includes(name)) + grouped.filter((p) => p === name).length,
    }));
    expect(places.filter((project) => project.places !== 1)).toEqual([]);
  });

  it('names only projects that exist', () => {
    const names = new Set(projects.map((project) => project.name));
    expect([...CORE_PROJECTS, ...grouped].filter((name) => !names.has(name))).toEqual([]);
  });

  it("keeps each project's dependencies in its own group, so a group runs on its own", () => {
    const missing = Object.entries(FEATURE_GROUPS).flatMap(([group, members]) =>
      members.flatMap((name) =>
        (projects.find((candidate) => candidate.name === name)?.dependencies ?? [])
          .filter((dependency) => !members.includes(dependency))
          .map((dependency) => `${group}: ${name} needs ${dependency}`),
      ),
    );
    expect(missing).toEqual([]);
  });

  it('runs each spec file in one place only, so no group runs another group without its setup', () => {
    // An unanchored /admin\// also took menu-admin's specs into the admin group, where the menu
    // fixtures were never written.
    const shared = testFiles.flatMap((file) => {
      const places = new Set(projects.filter((p) => runsFile(p, file)).map((p) => placeOf(p.name)));
      return places.size > 1 ? [`${short(file)}: ${[...places].join(', ')}`] : [];
    });
    expect(shared).toEqual([]);
  });

  it('runs every spec file somewhere', () => {
    const unrun = testFiles.filter((file) => !projects.some((project) => runsFile(project, file)));
    expect(unrun.map(short)).toEqual([]);
  });
});
