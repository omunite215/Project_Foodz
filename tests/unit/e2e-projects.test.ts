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
}));
const grouped = Object.values(FEATURE_GROUPS).flat();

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
});
