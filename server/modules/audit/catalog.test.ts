import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  actionsIn,
  AUDIT_CATALOG,
  CATEGORIES,
  catalogEntry,
  CATEGORY_SLUGS,
  isAuditAction,
} from './catalog';

/*
 * F18 §1.1: every action the app writes is in the catalog, and an unknown one falls back to the
 * plain sentence and matches no category.
 */

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) return name === 'generated' ? [] : sourceFiles(full);
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [full] : [];
  });
}

describe('the audit catalog', () => {
  it('holds every action name the server writes (the literal scan)', () => {
    const written = new Set<string>();
    for (const file of sourceFiles(path.resolve('server'))) {
      const text = readFileSync(file, 'utf8');
      for (const match of text.matchAll(/\baction:\s*'([a-z-]+\.[a-z.-]+)'/g)) {
        if (match[1]) written.add(match[1]);
      }
    }
    expect(written.size).toBeGreaterThan(40);
    const missing = [...written].filter((action) => !isAuditAction(action));
    expect(missing).toEqual([]);
  });

  it("puts every action in one of the page's categories, with words", () => {
    for (const entry of Object.values(AUDIT_CATALOG)) {
      expect(CATEGORY_SLUGS).toContain(entry.category);
      expect(entry.did.length).toBeGreaterThan(3);
    }
    expect(Object.keys(CATEGORIES)).toEqual(CATEGORY_SLUGS);
  });

  it('answers nothing for an unknown action, which no category matches', () => {
    expect(catalogEntry('legacy.thing-we-stopped-writing')).toBeNull();
    expect(isAuditAction('toString')).toBe(false);
    const all = actionsIn(CATEGORY_SLUGS);
    expect(all).not.toContain('legacy.thing-we-stopped-writing');
    expect(all).toHaveLength(Object.keys(AUDIT_CATALOG).length);
  });

  it("files F18's own entries under store settings and the audit log", () => {
    expect(actionsIn(['store-settings'])).toEqual(
      expect.arrayContaining(['settings.changed', 'orders.paused', 'orders.resumed']),
    );
    expect(actionsIn(['audit-log'])).toEqual(
      expect.arrayContaining(['audit.exported', 'audit.retention-run']),
    );
  });
});
