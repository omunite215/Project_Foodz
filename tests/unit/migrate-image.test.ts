import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * The migrate image holds only what its stage copies, so a file the seed reaches outside those
 * paths is missing there, and the one-shot job fails at boot even though the seed runs fine from a
 * checkout.
 */

const root = process.cwd();

/** The source paths the Dockerfile's `migrate` stage copies, plus what it takes from `deps`. */
function migrateStageCopies(): string[] {
  const dockerfile = readFileSync(path.join(root, 'Dockerfile'), 'utf8');
  const stage = dockerfile.split(/^FROM /m).find((part) => /^base AS migrate\b/.test(part));
  if (!stage) throw new Error('No migrate stage in the Dockerfile.');
  const copies: string[] = [];
  for (const line of stage.split(/\r?\n/)) {
    const match = line.match(/^COPY\s+(.+)$/);
    if (!match) continue;
    const args = (match[1] ?? '').split(/\s+/);
    const fromStage = args.some((arg) => arg.startsWith('--from='));
    const paths = args.filter((arg) => !arg.startsWith('--'));
    // From another stage: the destination is what lands here (node_modules, the generated client).
    if (fromStage) copies.push(paths.at(-1)!.replace(/^\.\//, ''));
    else copies.push(...paths.slice(0, -1).map((source) => source.replace(/^\.\//, '')));
  }
  return copies;
}

/** The files the job's command runs. */
function migrateEntryPoints(): string[] {
  const dockerfile = readFileSync(path.join(root, 'Dockerfile'), 'utf8');
  const stage = dockerfile.split(/^FROM /m).find((part) => /^base AS migrate\b/.test(part))!;
  const command = stage.match(/^CMD (.+)$/m)?.[1] ?? '';
  return [...command.matchAll(/\b((?:prisma|scripts)\/[\w./-]+\.(?:ts|mjs))\b/g)].flatMap((m) =>
    m[1] ? [m[1]] : [],
  );
}

const RUNTIME_IMPORT =
  /(?:^|\n)\s*(?:import|export)\s+(?!type\s)(?:[^'";]*?\s+from\s+)?['"]([^'"]+)['"]|\bimport\(\s*['"]([^'"]+)['"]\s*\)/g;

function resolveLocal(fromFile: string, specifier: string): string | null {
  const base = path.resolve(path.dirname(fromFile), specifier);
  for (const candidate of [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    `${base}.mjs`,
    `${base}.js`,
    path.join(base, 'index.ts'),
  ]) {
    if (existsSync(candidate) && !candidate.endsWith(path.sep) && path.extname(candidate)) {
      return candidate;
    }
  }
  return null;
}

/** Every repository file reachable from the entry points through runtime imports. */
function reachableFiles(entries: string[]): string[] {
  const seen = new Set<string>();
  const queue = entries.map((entry) => path.join(root, entry));
  while (queue.length > 0) {
    const file = queue.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    const source = readFileSync(file, 'utf8');
    for (const match of source.matchAll(RUNTIME_IMPORT)) {
      const specifier = match[1] ?? match[2];
      if (!specifier?.startsWith('.')) continue;
      const resolved = resolveLocal(file, specifier);
      if (resolved) queue.push(resolved);
    }
  }
  return [...seen].map((file) => path.relative(root, file).split(path.sep).join('/'));
}

describe('the migrate image', () => {
  it('runs a seed whose every local file is copied into the image', () => {
    const copies = migrateStageCopies();
    const entries = migrateEntryPoints();
    expect(entries).toEqual(
      expect.arrayContaining([
        'prisma/bootstrap.ts',
        'prisma/seed.ts',
        'scripts/storage-setup.mjs',
      ]),
    );
    const covered = (file: string) =>
      copies.some((copy) => file === copy || file.startsWith(`${copy.replace(/\/$/, '')}/`));
    expect(reachableFiles(entries).filter((file) => !covered(file))).toEqual([]);
  });
});
