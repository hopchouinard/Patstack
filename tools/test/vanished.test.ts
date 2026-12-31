// Names that a directory lists and that name nothing: what Node makes of a name that is not UTF-8
// on Linux, and what is left of an entry removed during the scan.

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, expect, it, vi } from 'vitest';
import { loadBaselines } from '../src/baselines.ts';
import { resolveRoots } from '../src/location.ts';
import { scanProfiles, type ProfileProblem } from '../src/profiles.ts';
import { toolError, tree } from './tree.ts';
import { world } from './world.ts';

const ORG = 'profiles/organization';
const TEAM = 'profiles/team';

/** Names to add to the listing of each directory whose path ends as the key says. */
const ghosts = vi.hoisted(() => new Map<string, string[]>());

vi.mock('node:fs', async (original) => {
  const fs = await original<typeof import('node:fs')>();
  const readdirSync = (path: string): string[] => [
    ...fs.readdirSync(path),
    ...[...ghosts].flatMap(([end, names]) => (path.endsWith(end) ? names : [])),
  ];
  return { ...fs, readdirSync };
});

beforeEach(() => {
  ghosts.clear();
});

const problem = (scope: ProfileProblem['scope'], token: string): ProfileProblem => ({
  scope,
  reason: 'unlistable',
  token,
});

it.each([
  ['organization', 'org/acme'],
  ['team', 'team/acme'],
] as const)('reports every listed name that names nothing: %s', (scope, profile) => {
  const level = `profiles/${scope}`;
  const user = tree({ [`${level}/acme/README.md`]: '' });
  ghosts.set(level, ['.gone', 'ac\ufffdme', 'gone', 'gone.md']);
  ghosts.set(`${level}/acme`, ['.gone.md', 'REVIEW.md', 'REVIEW.m\ufffd', 'SEC\ufffd.md']);
  for (const repo of [null, tree()]) {
    const found = scanProfiles(user, repo);
    expect(found.problems).toEqual([
      problem(scope, `${profile}:REVIEW.md`),
      problem(scope, `${profile}:REVIEW.m_`),
      problem(scope, `${profile}:SEC_.md`),
      problem(scope, `user:${level}/ac_me`),
      problem(scope, `user:${level}/gone`),
      problem(scope, `user:${level}/gone.md`),
    ]);
    expect(found.profiles.map(({ id, files }) => [id, files])).toEqual([['acme', []]]);
  }
});

it('reports a level or the profiles directory itself', () => {
  const user = tree({ 'profiles/x': '' });
  ghosts.set('/profiles', ['organization', 'team']);
  expect(scanProfiles(user, null).problems).toEqual([
    problem('organization', `user:${ORG}`),
    problem('team', `user:${TEAM}`),
  ]);

  const bare = tree();
  ghosts.clear();
  ghosts.set(bare.slice(bare.lastIndexOf('/')), ['profiles']);
  expect(scanProfiles(bare, null).problems).toEqual([problem(null, 'user:profiles')]);
});

it('blocks a run for an organization, and warns for a team and the user root', () => {
  const { run } = world({ user: { [`${ORG}/README.md`]: '', [`${TEAM}/web/x`]: '' } });
  ghosts.set('/patstack', ['REVIEW.md', 'SEC\ufffd.md', 'README.md', 'notes.txt']);
  ghosts.set(TEAM, ['we\ufffdb']);
  const warned = run();
  expect(warned.stage.status).toBe('completed');
  expect(warned.findings.map(({ severity, evidence }) => [severity, evidence[0]])).toEqual([
    ['warning', 'user:REVIEW.md: the file cannot be read'],
    ['warning', 'user:SEC_.md is listed and cannot be found'],
    ['warning', `user:${TEAM}/we_b cannot be listed`],
  ]);

  ghosts.set(ORG, ['ac\ufffdme']);
  const blocked = run();
  expect(blocked.stage.status).toBe('blocked');
  expect(blocked.findings.at(-1)).toMatchObject({
    code: 'organization-baseline-invalid',
    evidence: [`user:${ORG}/ac_me: schema-invalid`],
  });
});

it('stops validate for an organization file only', () => {
  const load = (user: string) =>
    loadBaselines(resolveRoots({ repoRoot: null, userRoot: user }), '2026-12-03');
  ghosts.set('/acme', ['REVIEW.md']);
  expect(load(tree({ [`${TEAM}/acme/x`]: '' }))).toBeNull();
  const { code, message } = toolError(() => load(tree({ [`${ORG}/acme/x`]: '' })));
  expect(code).toBe('usage');
  expect(message).toContain('org/acme:REVIEW.md');
});

// Only there does the file system take such a name.
it.runIf(process.platform === 'linux')('reports a real name that is not UTF-8', () => {
  const user = tree({ [`${ORG}/README.md`]: '' });
  const raw = Buffer.concat([
    Buffer.from(join(user, ORG, 'ac')),
    Buffer.of(0xff),
    Buffer.from('me'),
  ]);
  mkdirSync(raw);
  writeFileSync(Buffer.concat([raw, Buffer.from('/REVIEW.md')]), 'x');
  expect(scanProfiles(user, null).problems).toEqual([problem('organization', `user:${ORG}/ac_me`)]);
});
