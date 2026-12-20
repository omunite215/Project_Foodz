#!/usr/bin/env node
// Which Playwright projects run where (F19 V2). verify and CI's main job run the core projects;
// everything else runs in the nightly feature workflow (.github/workflows/e2e-features.yml), one
// group per job, each on a fresh database. tests/unit/e2e-projects.test.ts fails when a project
// in playwright.config.ts is in neither list, so a new suite can't be left out by accident.
//   node scripts/e2e-projects.mjs groups [name]   the group names as a JSON array ('all' or one)
//   node scripts/e2e-projects.mjs args <group>    that group's projects as --project arguments
import { fileURLToPath } from 'node:url';

/** The projects verify (scripts/verify.mjs) and CI's main job run on every push. */
export const CORE_PROJECTS = [
  'smoke',
  'smoke-mobile',
  'storefront-375',
  'storefront-1440',
  'account-375',
  'account-1440',
];

/**
 * The nightly groups. A group lists every project it runs, its setup and dependency projects
 * included, so each job is complete on its own database. They need the seeded staff, partners and
 * board (`seed:board`, `seed:partners`) and run with E2E_ADMIN=1 and E2E_PARTNER=1.
 */
export const FEATURE_GROUPS = {
  admin: [
    'admin-375',
    'admin-1024',
    'admin-1440',
    'admin-flows-1440',
    'admin-flows-375',
    'admin-timing-1440',
    'rating-flows-1440',
    'rating-flows-375',
  ],
  support: ['support-setup', 'support-375', 'support-1024', 'support-1440', 'support-decisions'],
  users: ['users-setup', 'users-375', 'users-1024', 'users-1440', 'users-flows'],
  promotions: [
    'promotions-setup',
    'promotions-375',
    'promotions-1024',
    'promotions-1440',
    'promotions-flows-1440',
    'promotions-flows-375',
  ],
  menu: ['menu-setup', 'menu-375', 'menu-1024', 'menu-1440', 'menu-flows-1440'],
  notifications: ['notifications-1440', 'notifications-375'],
  partner: ['partner-360', 'partner-375', 'partner-1440', 'partner-flows-375'],
  hardening: ['hardening-375', 'hardening-1440'],
  blog: ['blog-375', 'blog-1440', 'blog-flows-1440'],
  contact: ['contact-375', 'contact-1440'],
  content: ['content-375', 'content-1440'],
};

function main([command, name = 'all']) {
  if (command === 'groups') {
    const names = Object.keys(FEATURE_GROUPS);
    if (name !== 'all' && !names.includes(name)) throw new Error(`No group "${name}".`);
    process.stdout.write(JSON.stringify(name === 'all' ? names : [name]));
    return;
  }
  if (command === 'args') {
    const projects = FEATURE_GROUPS[name];
    if (!projects) throw new Error(`No group "${name}".`);
    process.stdout.write(projects.map((project) => `--project=${project}`).join(' '));
    return;
  }
  throw new Error('Usage: node scripts/e2e-projects.mjs groups [name] | args <group>');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main(process.argv.slice(2));
