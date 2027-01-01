import { execFileSync } from 'node:child_process';
import { chmodSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadBaselines } from '../src/baselines.ts';
import { keepOutside, leadsInside, linksFollowed, resolveRoots } from '../src/location.ts';
import { scanProfiles, type ProfileProblem, type ProfileScan } from '../src/profiles.ts';
import { link, toolError, tree } from './tree.ts';

const ORG = 'profiles/organization';
const TEAM = 'profiles/team';
const NOTHING: ProfileScan = { profiles: [], problems: [], escapes: [] };

const scan = (files: Record<string, string>): ProfileScan => scanProfiles(tree(files), null);

const problem = (
  scope: ProfileProblem['scope'],
  reason: ProfileProblem['reason'],
  token: string,
): ProfileProblem => ({ scope, reason, token });

const names = ({ profiles }: ProfileScan): string[][] =>
  profiles.map(({ files }) => files.map(({ name }) => name));

/** Scans while `path` of the user root may not be touched. */
function closed(user: string, path: string, mode = 0o000): ProfileScan {
  chmodSync(join(user, path), mode);
  try {
    return scanProfiles(user, null);
  } finally {
    chmodSync(join(user, path), 0o700);
  }
}

describe('scanProfiles', () => {
  it('finds nothing without profiles', () => {
    expect(scan({})).toEqual(NOTHING);
    expect(scanProfiles(join(tree(), 'gone'), tree())).toEqual(NOTHING);
    for (const under of ['file/under', 'file/under/deeper']) {
      expect(scanProfiles(join(tree({ file: '' }), under), null)).toEqual(NOTHING);
    }
  });

  const misspelled = (...paths: string[]): ProfileScan => ({
    ...NOTHING,
    problems: paths.map((path) => problem(null, 'not-a-place', `user:${path}`)),
  });

  it.each([
    ['Profiles/organization/acme/REVIEW.md', 'Profiles'],
    ['PROFILES', 'PROFILES'],
    ['profile/organization/acme/REVIEW.md', 'profile'],
    ['profile/Team/web/REVIEW.md', 'profile'],
    ['profiles', 'profiles'],
    ['profiles/Team/web/REVIEW.md', 'profiles/Team'],
    ['profiles/organisation/acme/REVIEW.md', 'profiles/organisation'],
    ['profiles/acme/REVIEW.md', 'profiles/acme'],
    [ORG, ORG],
    [TEAM, TEAM],
    ['profiles/Organization', 'profiles/Organization'],
    ['organization/acme/REVIEW.md', 'organization'],
    ['Team/web/REVIEW.md', 'Team'],
    ['organization/team/REVIEW.md', 'organization'],
  ])('reports what was meant to hold profiles: %s', (file, named) => {
    expect(scan({ [file]: 'x' })).toEqual(misspelled(named));
  });

  it('reports a misspelled directory beside a right one, and keeps the right one', () => {
    const found = scan({ [`${ORG}/acme/REVIEW.md`]: '', 'profiles/org/zeta/REVIEW.md': '' });
    expect(names(found)).toEqual([['REVIEW.md']]);
    expect(found.problems).toEqual(misspelled('profiles/org').problems);
  });

  it('reports a link that leads nowhere in the place of a level', () => {
    const user = tree({ 'profiles/note.txt': '' });
    link('nowhere', user, 'profiles/organisation');
    expect(scanProfiles(user, null)).toEqual(misspelled('profiles/organisation'));
  });

  it('leaves everything else in the user root and in profiles/ alone', () => {
    expect(
      scan({
        'bin/patstack': '',
        'bin/team/tool': '',
        'lib/organization/index.js': '',
        'lib/patstack/core/README.md': '',
        'notes/team': 'a file',
        organization: 'a file',
        '.team/web/REVIEW.md': '',
        'REVIEW.md': '',
        '.old/organization/acme/REVIEW.md': '',
        'profiles/README.md': '',
        'profiles/.git/config': '',
      }),
    ).toEqual(NOTHING);
  });

  it.skipIf(process.getuid?.() === 0)(
    'leaves a directory of the user root that cannot be listed alone',
    () => {
      const user = tree({ 'profile/organization/acme/REVIEW.md': '' });
      expect(closed(user, 'profile')).toEqual(NOTHING);
    },
  );

  it.skipIf(process.getuid?.() === 0)(
    'reports a level in the user root that cannot be listed',
    () => {
      const user = tree({ 'organization/acme/REVIEW.md': '' });
      expect(closed(user, 'organization')).toEqual(misspelled('organization'));
    },
  );

  it('does not look into a directory that leads into the repository', () => {
    const repo = tree({ 'shared/organization/acme/REVIEW.md': '' });
    const user = tree({});
    link(join(repo, 'shared'), user, 'shared');
    expect(scanProfiles(user, repo)).toEqual(NOTHING);
  });

  it('reports a level in the user root by its name, without looking into it', () => {
    const repo = tree({ 'shared/acme/REVIEW.md': '' });
    const user = tree({});
    link(join(repo, 'shared'), user, 'organization');
    expect(scanProfiles(user, repo)).toEqual(misspelled('organization'));
  });

  it('gives each profile with its real path and files, organization first, by id', () => {
    const user = tree({
      [`${TEAM}/web/REVIEW.md`]: '',
      [`${ORG}/zeta/REVIEW.md`]: '',
      [`${ORG}/acme/REVIEW.md`]: '',
    });
    const found = scanProfiles(user, null);
    expect(found.profiles.map(({ scope, id }) => `${scope}/${id}`)).toEqual([
      'organization/acme',
      'organization/zeta',
      'team/web',
    ]);
    expect(found.profiles[0]).toEqual({
      scope: 'organization',
      id: 'acme',
      path: realpathSync.native(join(user, ORG, 'acme')),
      files: [
        {
          token: 'org/acme:REVIEW.md',
          path: join(user, ORG, 'acme/REVIEW.md'),
          name: 'REVIEW.md',
        },
      ],
    });
    expect(found.profiles[2]?.files[0]?.token).toBe('team/web:REVIEW.md');
  });

  it('lists baselines by the naming rule', () => {
    const found = scan(
      Object.fromEntries(
        [
          'REVIEW.md',
          'TECH-STACK.md',
          'README.md',
          '.hidden.md',
          'notes.txt',
          'OLD.md/REVIEW.md',
        ].map((name) => [`${ORG}/acme/${name}`, '']),
      ),
    );
    expect(names(found)).toEqual([['REVIEW.md', 'TECH-STACK.md']]);
    expect(found.problems).toEqual([]);
  });

  it.each([
    ['review.md', 'review.md'],
    ['TECH_STACK.md', 'TECH_STACK.md'],
    ['REVIEW.MD', 'REVIEW.MD'],
    ['REVIEW copy.md', 'REVIEW_copy.md'],
    // The Kelvin sign lower-cases to "k", and is no capital of it.
    ['\u212a.md', '_.md'],
  ])('reports misnamed files: %s', (name, written) => {
    const found = scan({ [`${ORG}/acme/${name}`]: '' });
    expect(found.problems).toEqual([problem('organization', 'misnamed', `org/acme:${written}`)]);
    expect(names(found)).toEqual([[]]);
  });

  it('takes a name of any length, and reports nothing misnamed in a team profile', () => {
    const long = `${'A'.repeat(80)}.md`;
    expect(names(scan({ [`${ORG}/acme/${long}`]: '' }))).toEqual([[long]]);
    const team = scan({ [`${TEAM}/web/review.md`]: '', [`${TEAM}/web/SECURITY.md`]: '' });
    expect(team.problems).toEqual([]);
    expect(names(team)).toEqual([['SECURITY.md']]);
  });

  it('reports misplaced files', () => {
    const found = scan({
      [`${ORG}/REVIEW.md`]: '',
      [`${ORG}/README.md`]: '',
      [`${ORG}/.REVIEW.md`]: '',
      [`${ORG}/notes.txt`]: '',
      [`${TEAM}/REVIEW.md`]: '',
    });
    expect(found).toEqual({
      ...NOTHING,
      problems: [problem('organization', 'misplaced', 'user:profiles/organization/REVIEW.md')],
    });
  });

  it.each(['organization', 'team'] as const)(
    'reports a directory that is no profile id: %s',
    (scope) => {
      const found = scan({
        [`profiles/${scope}/Acme Corp/REVIEW.md`]: '',
        [`profiles/${scope}/.git/REVIEW.md`]: '',
      });
      expect(found).toEqual({
        ...NOTHING,
        problems: [problem(scope, 'not-a-profile-id', `user:profiles/${scope}/Acme_Corp`)],
      });
    },
  );

  it.each([
    ['organization', 'organization'],
    ['team', 'team'],
    [null, ''],
  ] as const)('reports a dead link: scope %s', (scope, level) => {
    const path = level ? `profiles/${level}/acme` : 'profiles';
    for (const target of ['gone', 'acme', 'profiles']) {
      if (target === 'profiles' && path !== 'profiles') continue;
      const user = tree();
      link(target, user, path);
      expect(scanProfiles(user, null)).toEqual({
        ...NOTHING,
        problems: [problem(scope, 'dead-link', `user:${path}`)],
      });
    }
  });

  it.each(['organization', 'team'] as const)('reports a dead link at the %s level', (scope) => {
    const user = tree();
    link('gone', user, `profiles/${scope}`);
    expect(scanProfiles(user, null).problems).toEqual([
      problem(scope, 'dead-link', `user:profiles/${scope}`),
    ]);
  });

  it('writes the user root as "user:"', () => {
    const root = join(tree(), 'home');
    link('gone', root, '.');
    expect(scanProfiles(root, null).problems).toEqual([problem(null, 'dead-link', 'user:')]);
  });

  // KNOWLEDGE-RESOLUTION section 3.2 rule 9.
  it('counts a dead link with the name of a Markdown file as a file', () => {
    const user = tree();
    for (const path of [
      `${ORG}/REVIEW.md`,
      `${ORG}/notes.markdown`,
      `${ORG}/README.md`,
      `${ORG}/.old`,
      `${TEAM}/REVIEW.md`,
    ]) {
      link('gone', user, path);
    }
    expect(scanProfiles(user, null).problems).toEqual(
      ['REVIEW.md', 'notes.markdown'].map((name) =>
        problem('organization', 'misplaced', `user:${ORG}/${name}`),
      ),
    );
  });

  it.each(['organization', 'team'] as const)(
    'reports a directory with the name of a Markdown file: %s',
    (scope) => {
      const elsewhere = tree({ 'REVIEW.md': '' });
      const user = tree({
        [`profiles/${scope}/acme.md/REVIEW.md`]: '',
        [`profiles/${scope}/README.markdown/x`]: '',
      });
      link(elsewhere, user, `profiles/${scope}/linked.MD`);
      const expected = {
        ...NOTHING,
        problems: ['README.markdown', 'acme.md', 'linked.MD'].map((name) =>
          problem(scope, 'not-a-profile-id', `user:profiles/${scope}/${name}`),
        ),
      };
      expect(scanProfiles(user, null)).toEqual(expected);
      if (process.getuid?.() !== 0) {
        expect(closed(user, `profiles/${scope}/acme.md`)).toEqual(expected);
      }
    },
  );

  // Such an entry is a file, never read, so where it leads is not asked (rules 6 and 9).
  it.each(['organization', 'team'] as const)(
    'asks nothing of where a Markdown entry of the %s level leads',
    (scope) => {
      const repo = tree({ 'policy.md': '' });
      const user = tree();
      for (const [name, target] of [
        ['notes.md', 'policy.md'],
        ['DEAD.md', 'gone'],
        ['README.md', 'policy.md'],
        ['CHANGELOG.md', 'gone'],
      ] as const) {
        link(join(repo, target), user, `profiles/${scope}/${name}`);
      }
      const misplaced = ['DEAD.md', 'notes.md'].map((name) =>
        problem('organization', 'misplaced', `user:${ORG}/${name}`),
      );
      expect(scanProfiles(user, repo)).toEqual({
        ...NOTHING,
        problems: scope === 'organization' ? misplaced : [],
      });
      expect(resolveRoots({ repoRoot: repo, userRoot: user }).profiles).toEqual([]);
    },
  );

  // Only macOS gives a link a mode that keeps it from being read.
  describe.runIf(process.platform === 'darwin' && process.getuid?.() !== 0)(
    'a link that cannot be read',
    () => {
      const seal = (...paths: string[]): void => {
        for (const path of paths) execFileSync('chmod', ['-h', '000', path]);
      };

      it.each([false, true])('is unlistable, and the scan goes on: repository %s', (versioned) => {
        const repo = versioned ? tree() : null;
        const outside = tree({ 'REVIEW.md': '' });
        const user = tree({ [`${ORG}/acme/REVIEW.md`]: '' });
        link(outside, user, `${ORG}/closed`);
        link(outside, user, `${ORG}/acme/SECURITY.md`);
        link(outside, user, `${TEAM}/web`);
        seal(
          join(user, ORG, 'closed'),
          join(user, ORG, 'acme/SECURITY.md'),
          join(user, TEAM, 'web'),
        );
        const found = scanProfiles(user, repo);
        expect(found.problems).toEqual([
          problem('organization', 'unlistable', `user:${ORG}/closed`),
          problem('team', 'unlistable', `user:${TEAM}/web`),
        ]);
        expect(found.escapes).toEqual([]);
        expect(found.profiles.map(({ id }) => id)).toEqual(['acme']);
      });

      it.each([false, true])('is unlistable at a level: repository %s', (versioned) => {
        const outside = tree({ 'acme/REVIEW.md': '' });
        const user = tree();
        link(outside, user, ORG);
        seal(join(user, ORG));
        expect(scanProfiles(user, versioned ? tree() : null)).toEqual({
          ...NOTHING,
          problems: [problem('organization', 'unlistable', `user:${ORG}`)],
        });
      });

      it('is never taken for an ordinary name where containment is asked', () => {
        const repo = tree();
        const outer = tree();
        link(repo, outer, 'in');
        const path = join(outer, 'in');
        seal(path);
        expect(() => leadsInside(repo, path)).toThrow('EACCES');
        expect(() => linksFollowed(path)).toThrow('EACCES');
        expect(() => {
          keepOutside(repo, path);
        }).toThrow('EACCES');
      });
    },
  );

  it('keeps a baseline file that cannot be read, for its reader to report', () => {
    const user = tree();
    link('gone', user, `${ORG}/acme/REVIEW.md`);
    expect(names(scanProfiles(user, null))).toEqual([['REVIEW.md']]);
  });

  // Permissions do not bind the superuser.
  describe.skipIf(process.getuid?.() === 0)('a directory that is closed', () => {
    const user = () => tree({ [`${ORG}/acme/REVIEW.md`]: '' });

    it.each([
      ['organization', `${ORG}/acme`],
      ['organization', ORG],
      [null, 'profiles'],
      [null, '.'],
    ] as const)('reports what cannot be listed: scope %s, %s', (scope, path) => {
      const token = path === '.' ? 'user:' : `user:${path}`;
      // Without the right to list, and without the right to examine what is listed.
      for (const mode of [0o000, 0o400, 0o100]) {
        expect(closed(user(), path, mode)).toEqual({
          ...NOTHING,
          problems: [problem(scope, 'unlistable', token)],
        });
      }
    });
  });

  it.each(['organization', 'team'])('reports what leads into the repository: %s', (level) => {
    const repo = tree({ 'policy/REVIEW.md': '' });
    const outside = tree({ 'REVIEW.md': '' });
    link(outside, repo, 'shared');
    const user = tree();
    link(join(repo, 'policy'), user, `profiles/${level}/direct`);
    link(join(repo, 'shared'), user, `profiles/${level}/through`);
    link(join(repo, 'gone'), user, `profiles/${level}/dead`);
    expect(scanProfiles(user, repo)).toEqual({
      ...NOTHING,
      escapes: ['dead', 'direct', 'through'].map((name) => `user:profiles/${level}/${name}`),
    });
  });

  it('lists nothing below what leads into the repository', () => {
    const repo = tree({ 'home/profiles/organization/acme/REVIEW.md': '' });
    expect(scanProfiles(join(repo, 'home'), repo)).toEqual({ ...NOTHING, escapes: ['user:'] });
    const user = tree();
    link(join(repo, 'home/profiles'), user, 'profiles');
    expect(scanProfiles(user, repo)).toEqual({ ...NOTHING, escapes: ['user:profiles'] });
  });

  it('keeps a file linked into the repository, for its reader to refuse', () => {
    const repo = tree({ 'policy.md': '', 'dir/x': '' });
    const user = tree();
    link(join(repo, 'policy.md'), user, `${ORG}/acme/REVIEW.md`);
    link(join(repo, 'dir'), user, `${ORG}/acme/SECURITY.md`);
    const found = scanProfiles(user, repo);
    expect(found.escapes).toEqual([]);
    expect(names(found)).toEqual([['REVIEW.md', 'SECURITY.md']]);
  });
});

describe('leadsInside', () => {
  it('takes a missing file under a link into the repository as inside', () => {
    const repo = tree({ 'docs/x': '' });
    const outer = tree();
    link(join(repo, 'docs'), outer, 'reports');
    expect(leadsInside(repo, join(outer, 'reports/run.yaml'))).toBe(true);
    expect(leadsInside(repo, join(outer, 'reports/new/run.yaml'))).toBe(true);
    expect(leadsInside(repo, join(repo, 'run.yaml'))).toBe(true);
    expect(leadsInside(repo, join(outer, 'run.yaml'))).toBe(false);
  });

  it('follows a dead link to where it points', () => {
    const repo = tree();
    const outer = tree();
    link(join(repo, 'gone'), outer, 'in');
    link(join(outer, 'gone'), outer, 'out');
    link('loop', outer, 'loop');
    expect(leadsInside(repo, join(outer, 'in'))).toBe(true);
    expect(leadsInside(repo, join(outer, 'out'))).toBe(false);
    expect(leadsInside(repo, join(outer, 'loop'))).toBe(false);
  });
});

describe('what validate makes of the facts', () => {
  const load = (user: string) =>
    loadBaselines(resolveRoots({ repoRoot: null, userRoot: user }), '2026-12-03');

  it('rejects an organization directory that is no profile id, and no team one', () => {
    const { code, message } = toolError(() => load(tree({ [`${ORG}/Acme Corp/x`]: '' })));
    expect(code).toBe('invalid-baseline');
    expect(message).toContain('user:profiles/organization/Acme_Corp');
    expect(load(tree({ [`${TEAM}/Web Team/REVIEW.md`]: '' }))).toBeNull();
  });

  it.skipIf(process.getuid?.() === 0).each([
    ['organization', 'usage'],
    ['team', null],
  ])('keeps the code for a closed %s profile', (level, code) => {
    const user = tree({ [`profiles/${level}/acme/REVIEW.md`]: '' });
    const dir = join(user, `profiles/${level}/acme`);
    chmodSync(dir, 0o000);
    try {
      if (code === null) expect(load(user)).toBeNull();
      else expect(toolError(() => load(user)).code).toBe(code);
    } finally {
      chmodSync(dir, 0o700);
    }
  });
});
