import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, rmSync, truncateSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { DiscoverResult } from '../src/discover.ts';
import {
  baseline,
  contract,
  document,
  git,
  link,
  packedRef,
  record,
  toolError,
  tree,
  write,
} from './tree.ts';
import { BLOCK, DATE, MANIFEST, problems, world } from './world.ts';

const ORG = 'profiles/organization';
const TEAM = 'profiles/team';
const MANIFEST_SOURCE = 'skill/code-review:patstack.yaml';
const REFERENCE = 'skill/code-review:references/REVIEW.md';
/** Nothing is closed to root. */
const isRoot = process.getuid?.() === 0;
const BROKEN = '- [REV-001] MUTS: Do it.';

/** A manifest without contracts, and so without what refers to them. */
const NO_CONTRACTS = MANIFEST.replace(
  /^contracts:[^]*?(?=^effects:)/m,
  'contracts: []\ntopics: []\n',
).replace(/^verification:[^]*$/m, 'verification: []\n');

const typed = (contract: string, profile: string, rules = ''): string =>
  document(
    ['patstack: baseline/0.1', `contract: ${contract}`, `profile: ${profile}`, 'version: 1.2.0'],
    rules,
  );
const approved = (id: string, ...fields: string[]) =>
  record(id, ['force: must', 'status: approved', ...fields]);

const paths = ({ sources }: DiscoverResult): string[] => sources.map(({ path }) => path);
const validity = ({ sources }: DiscoverResult) =>
  Object.fromEntries(sources.map(({ path, valid }) => [path, valid]));
const codes = ({ findings }: DiscoverResult): string[] =>
  findings.map(({ kind, code }) => `${kind}/${code}`);
const evidence = ({ findings }: DiscoverResult, code: string): string[] =>
  findings.filter((f) => f.code === code).flatMap((f) => f.evidence);

/** The result, which has to be that of a run that stopped. */
function stopped(result: DiscoverResult, status: 'blocked' | 'failed'): DiscoverResult {
  expect(result).toMatchObject({
    stage: { stage: 'discover', status },
    trusted_revision: null,
    absent_contracts: null,
    differences: null,
    question: null,
  });
  return result;
}

/** Runs while `path` may not be touched. */
function closed<T>(path: string, run: () => T): T {
  chmodSync(path, 0o000);
  try {
    return run();
  } finally {
    chmodSync(path, 0o700);
  }
}

describe('the skill package', () => {
  it('completes on a new machine', () => {
    const { repo, run } = world({ repo: {} });
    expect(run()).toEqual({
      run_context: {
        interactive: true,
        assume_recommended: false,
        allow_repo_commands: false,
        operator: null,
      },
      stage: { stage: 'discover', status: 'completed' },
      trusted_revision: { basis: 'head', commit: git(repo, 'rev-parse', 'HEAD').trim() },
      sources: [
        {
          path: MANIFEST_SOURCE,
          trust: 'trusted',
          valid: true,
          loaded_in: 'discover',
          kind: 'skill-manifest',
          version: '0.1.0',
        },
        {
          path: REFERENCE,
          trust: 'trusted',
          valid: true,
          loaded_in: 'discover',
          kind: 'baseline',
          contract: 'review',
          version: '1.0.0',
        },
      ],
      absent_contracts: ['architecture'],
      findings: [],
      differences: [],
      mode: 'raw-bootstrap',
      question: null,
    });
  });

  it('judges the manifest', () => {
    const cases: [string | null, string][] = [
      [null, 'schema-invalid'],
      [`${MANIFEST}extra: 1\n`, 'schema-invalid'],
      [`${MANIFEST}effects: read-only\n`, 'yaml-invalid'],
    ];
    for (const [manifest, code] of cases) {
      const result = stopped(world({ skill: { 'patstack.yaml': manifest } }).run(), 'failed');
      expect(codes(result)).toEqual([`invalid-source/${code}`]);
      expect(evidence(result, code)[0]).toContain(MANIFEST_SOURCE);
      expect(validity(result)).toEqual(manifest === null ? {} : { [MANIFEST_SOURCE]: false });
      expect(result.mode).toBe('raw-bootstrap');
    }

    const newer = MANIFEST.replace('skill-manifest/0.1', 'skill-manifest/0.2');
    const result = stopped(world({ skill: { 'patstack.yaml': newer } }).run(), 'blocked');
    expect(result.findings).toMatchObject([
      {
        id: 'F-001',
        kind: 'drift',
        code: 'version-incompatible',
        severity: 'blocking',
        evidence: ['manifest core version 0.2 incompatible with core in force 0.1'],
      },
    ]);
    expect(validity(result)).toEqual({ [MANIFEST_SOURCE]: false });
    expect(result.mode).toBe('raw-bootstrap');
  });

  it('names a manifest that is unreadable or says no id', () => {
    const { skill, run } = world();
    rmSync(join(skill, 'patstack.yaml'));
    mkdirSync(join(skill, 'patstack.yaml'));
    expect(validity(stopped(run(), 'failed'))).toEqual({ [MANIFEST_SOURCE]: false });

    // A directory name that is no skill id either.
    const unnamed = tree({ 'Not An Id/patstack.yaml': 'x: 1\n' });
    const result = stopped(run({ skill: join(unnamed, 'Not An Id') }), 'failed');
    expect(paths(result)).toEqual(['skill/unidentified:patstack.yaml']);
  });

  it('refuses an unknown core block', () => {
    const blocks = [
      '',
      BLOCK.replace('begin 0.1', 'begin 0.2'),
      `${BLOCK}${BLOCK.replace('begin 0.1', 'begin 0.2')}`,
      BLOCK.replace('<!-- patstack-core:begin', 'text <!-- patstack-core:begin'),
      null,
    ];
    for (const block of blocks) {
      const { run } = world({ skill: { 'SKILL.md': block } });
      expect(toolError(run).code).toBe('unsupported-core');
    }
    const crlf = BLOCK.replaceAll('\n', '\r\n');
    expect(world({ skill: { 'SKILL.md': crlf } }).run().stage.status).toBe('completed');
  });

  it('judges a manifest of another core by the core block', () => {
    const newer = MANIFEST.replace('skill-manifest/0.1', 'skill-manifest/0.2');
    const carrying = (block: string | null, manifest: string | null = newer) =>
      world({ skill: { 'patstack.yaml': manifest, 'SKILL.md': block } }).run;
    // By its own core, which this tool does not have, the first may be right.
    for (const block of [BLOCK.replace('begin 0.1', 'begin 0.2'), '', null]) {
      expect(toolError(carrying(block)).code).toBe('unsupported-core');
    }
    expect(codes(stopped(carrying(BLOCK)(), 'blocked'))).toEqual(['drift/version-incompatible']);
    // Any other failure stands under every core.
    stopped(carrying(null, null)(), 'failed');
    stopped(carrying(null, `${MANIFEST}extra: 1\n`)(), 'failed');
  });

  it('reports a reference standard whose name is not that of a contract type', () => {
    const declaring = (file: string, user: Record<string, string> = {}) => {
      const manifest = MANIFEST.replace('- references/REVIEW.md', `- references/${file}`);
      const files = { 'patstack.yaml': manifest, [`references/${file}`]: 'never read' };
      return world({ skill: files, user }).run();
    };
    for (const file of ['standard.md', 'Review.md', 'REVIEW.markdown']) {
      const result = declaring(file);
      expect(result.stage.status).toBe('completed');
      expect(codes(result)).toEqual(['invalid-source/schema-invalid']);
      expect(evidence(result, 'schema-invalid')[0]).toContain(
        `skill/code-review:references/${file}`,
      );
      expect(paths(result)).toEqual([MANIFEST_SOURCE]);
    }

    const undeclared = declaring('SECURITY.md');
    expect(undeclared.findings).toEqual([]);
    expect(paths(undeclared)).toEqual([MANIFEST_SOURCE]);

    const replaced = declaring('REVIEW.md', { [`${ORG}/acme/REVIEW.md`]: baseline('acme') });
    expect(replaced.findings).toEqual([]);
    expect(paths(replaced)).toEqual([MANIFEST_SOURCE, 'org/acme:REVIEW.md']);
  });

  it('does not follow a reference standard out of the package', () => {
    const outside = tree({ 'REVIEW.md': baseline('code-review') });
    const { skill, run } = world({ skill: { 'references/REVIEW.md': null } });

    const absent = run();
    expect(absent.stage.status).toBe('completed');
    expect(codes(absent)).toEqual(['invalid-source/schema-invalid']);
    expect(evidence(absent, 'schema-invalid')[0]).toContain(REFERENCE);
    expect(paths(absent)).toEqual([MANIFEST_SOURCE]);
    // A primary contract that is missing is not absent: it is for the bootstrap.
    expect(absent.absent_contracts).toEqual(['architecture']);

    link(join(outside, 'REVIEW.md'), skill, 'references/REVIEW.md');
    const linked = run();
    expect(codes(linked)).toEqual(['invalid-source/schema-invalid']);
    expect(paths(linked)).toEqual([MANIFEST_SOURCE]);

    const above = MANIFEST.replace('- references/REVIEW.md', '- x/../../REVIEW.md');
    const climbing = world({ skill: { 'patstack.yaml': above, 'x/file': '' } });
    write(join(climbing.skill, '..'), { 'REVIEW.md': baseline('code-review') });
    const climbed = climbing.run();
    expect(codes(climbed)).toEqual(['invalid-source/schema-invalid']);
    expect(paths(climbed)).toEqual([MANIFEST_SOURCE]);
  });

  it.runIf(!isRoot)('tells a file that is not there from a directory it cannot list', () => {
    const { skill, run } = world();
    const cases: [string, string, string][] = [
      [join(skill, 'references'), REFERENCE, 'completed'],
      [skill, MANIFEST_SOURCE, 'failed'],
    ];
    for (const [directory, token, status] of cases) {
      const result = closed(directory, run);
      expect(result.stage.status).toBe(status);
      expect(evidence(result, 'schema-invalid')).toEqual([
        `${token} is in a directory that cannot be listed`,
      ]);
    }
    rmSync(join(skill, 'references'), { recursive: true });
    write(skill, { references: 'a file' });
    expect(evidence(run(), 'schema-invalid')).toEqual([`${REFERENCE} not found in the package`]);
  });

  it('reads one package when its path goes up from a link', () => {
    const { skill, run } = world({ skill: { 'patstack.yaml': `${MANIFEST}extra: 1\n` } });
    // The system leads "link/.." to the package; as text it is the directory of the decoy.
    const decoy = tree({
      'patstack.yaml': MANIFEST.replace('version: "0.1.0"', 'version: "9.9.9"'),
      'SKILL.md': BLOCK.replace('begin 0.1', 'begin 0.2'),
      'references/REVIEW.md': 'x',
    });
    link(join(skill, 'references'), decoy, 'link');
    const up = `${decoy}/link/..`;
    expect(codes(stopped(run({ skill: up }), 'failed'))).toEqual(['invalid-source/schema-invalid']);

    write(skill, { 'patstack.yaml': MANIFEST });
    expect(run({ skill: up })).toEqual(run());

    // Without a manifest the directory names the skill: as typed, when that is a name.
    rmSync(join(skill, 'patstack.yaml'));
    expect(evidence(run({ skill: up }), 'schema-invalid')[0]).toContain(MANIFEST_SOURCE);
    link(skill, decoy, 'other-name');
    expect(evidence(run({ skill: join(decoy, 'other-name') }), 'schema-invalid')[0]).toContain(
      'skill/other-name:patstack.yaml',
    );
  });

  it('goes on without a broken reference standard', () => {
    const result = world({
      skill: { 'references/REVIEW.md': baseline('code-review', BROKEN) },
    }).run();
    expect(result.stage.status).toBe('completed');
    expect(validity(result)).toEqual({ [MANIFEST_SOURCE]: true, [REFERENCE]: false });
    expect(codes(result)).toEqual(['invalid-source/syntax-invalid']);
  });
});

describe('the run context', () => {
  it('fails on an invalid run context', () => {
    const env = { PATSTACK_INTERACTIVE: 'maybe', PATSTACK_OPERATOR: '' };
    const result = stopped(world({ env }).run(), 'failed');
    expect(result.run_context).toBeNull();
    expect(result.sources).toEqual([]);
    expect(result.mode).toBe('raw-bootstrap');
    expect(codes(result)).toEqual(['invalid-source/schema-invalid']);
    expect(evidence(result, 'schema-invalid')).toEqual([
      expect.stringMatching(/^PATSTACK_INTERACTIVE: /),
      expect.stringMatching(/^PATSTACK_OPERATOR: /),
    ]);
    expect(JSON.stringify(result)).not.toContain('maybe');

    const without = world({ skill: { 'patstack.yaml': NO_CONTRACTS }, env }).run();
    expect(stopped(without, 'failed').mode).toBe('contract-execution');
  });

  it('stops with exit code 2 when the dates differ', () => {
    const env = { PATSTACK_EVALUATION_DATE: '2026-12-04' };
    expect(toolError(world({ env }).run).code).toBe('date-mismatch');
    // Whatever else is wrong: every date in the result would be in doubt.
    const both = world({ env: { ...env, PATSTACK_INTERACTIVE: 'maybe' } });
    expect(toolError(both.run).code).toBe('date-mismatch');

    const same = world({ env: { PATSTACK_EVALUATION_DATE: DATE } });
    expect(same.run().stage.status).toBe('completed');
  });

  it('gives the run context, with the operator of the variable or of version control', () => {
    const { repo, run } = world({ repo: {} });
    git(repo, 'config', 'user.name', 'Alex Martin');
    expect(run().run_context?.operator).toBe('Alex Martin');

    const env = {
      PATSTACK_OPERATOR: 'Jane Doe',
      PATSTACK_INTERACTIVE: '0',
      PATSTACK_ASSUME_RECOMMENDED: '1',
      PATSTACK_ALLOW_REPO_COMMANDS: '1',
    };
    expect(world({ env }).run().run_context).toEqual({
      interactive: false,
      assume_recommended: true,
      allow_repo_commands: true,
      operator: 'Jane Doe',
    });
  });

  it('takes no operator of more than one line from version control', () => {
    const { repo, run } = world({ repo: {} });
    for (const name of ['Jane\nDoe', 'Jane\rDoe', 'Jane\u2028Doe']) {
      git(repo, 'config', 'user.name', name);
      expect(run().run_context?.operator).toBeNull();
    }
  });

  it('writes the operator of version control visibly', () => {
    const { repo, run } = world({ repo: {} });
    git(repo, 'config', 'user.name', 'Jane\u202e\u0085Doe');
    expect(run().run_context?.operator).toBe('Jane\\u{202e}\\u{85}Doe');
  });

  it('passes on the failure of version control', () => {
    const { repo, run } = world();
    write(repo, { '.git': 'gitdir: /nowhere\n' });
    expect(toolError(run).code).toBe('git-failed');
  });
});

describe('containment', () => {
  const contained = (result: DiscoverResult): string[] => {
    expect(codes(stopped(result, 'blocked'))).toEqual(['authority/context-in-repository']);
    expect(result.run_context).not.toBeNull();
    return evidence(result, 'context-in-repository');
  };
  const at = (env: Record<string, string>) => ({
    machine: { env, platform: 'linux' as const, home: tree() },
  });

  it('blocks on containment', () => {
    const { repo, run, user } = world({ user: { [`${ORG}/keep/README.md`]: '' } });
    const outside = tree({ 'REVIEW.md': contract() });

    const inside = run(at({ PATSTACK_HOME: join(repo, 'policy') }));
    expect(contained(inside)).toEqual(['the user root leads into the repository']);
    expect(inside.sources).toEqual([]);

    link(outside, repo, 'way-out');
    expect(contained(run(at({ PATSTACK_HOME: join(repo, 'way-out') })))).toHaveLength(1);

    link(join(repo, 'report.json'), outside, 'report.json');
    const env = { PATSTACK_RUN_REPORT: join(outside, 'report.json') };
    expect(contained(run(at(env)))).toEqual([expect.stringContaining('PATSTACK_RUN_REPORT')]);
    // One finding, whatever number of things it names.
    expect(contained(run(at({ ...env, PATSTACK_HOME: repo })))).toHaveLength(2);

    write(repo, { 'evil/REVIEW.md': 'never read' });
    link(join(repo, 'evil'), user, `${ORG}/evil`);
    link(join(repo, 'evil'), user, `${TEAM}/evil`);
    const linked = run();
    expect(contained(linked)).toEqual([
      'user:profiles/organization/evil leads into the repository',
      'user:profiles/team/evil leads into the repository',
    ]);
    expect(paths(linked)).toEqual([MANIFEST_SOURCE]);
  });

  it('reads no document that the repository supplies', () => {
    const { repo, run, user } = world({
      user: { 'ARCHITECTURE.md': 'x', [`${ORG}/acme/SECURITY.md`]: 'never read' },
      working: { 'REVIEW.md': 'never read' },
    });
    link(join(repo, 'REVIEW.md'), user, 'REVIEW.md');
    link(join(repo, 'REVIEW.md'), user, `${ORG}/acme/REVIEW.md`);
    link(join(repo, 'REVIEW.md'), user, `${TEAM}/web/REVIEW.md`);
    link(join(repo, 'REVIEW.md'), user, `${TEAM}/web/OTHER.md`); // no declared type: never read

    const result = stopped(run(), 'blocked');
    expect(evidence(result, 'context-in-repository')).toEqual([
      'org/acme:REVIEW.md leads into the repository',
      'team/web:REVIEW.md leads into the repository',
      'user:REVIEW.md leads into the repository',
    ]);
    // What the user root holds of its own is read before the profiles are listed.
    expect(paths(result)).toEqual([MANIFEST_SOURCE, 'user:ARCHITECTURE.md']);
    expect(codes(result)).toEqual([
      'invalid-source/syntax-invalid',
      'authority/context-in-repository',
    ]);
  });
});

describe('the user root and the profiles', () => {
  it('reads the contract of each declared type in the user root', () => {
    const result = world({
      user: {
        'REVIEW.md': contract(),
        'ARCHITECTURE.md': 'for another tool',
        'SECURITY.md': 'of no declared type',
        'review.markdown': 'under another name',
      },
    }).run();
    expect(result.stage.status).toBe('completed');
    expect(validity(result)).toEqual({
      [MANIFEST_SOURCE]: true,
      [REFERENCE]: true,
      'user:REVIEW.md': true,
      'user:ARCHITECTURE.md': false,
    });
    expect(result.sources.find((s) => s.path === 'user:REVIEW.md')).toMatchObject({
      kind: 'contract',
      contract: 'review',
      status: 'proposed',
    });
    expect(codes(result)).toEqual(['invalid-source/syntax-invalid']);
    // It exists, so it is not absent; and a user contract selects no mode.
    expect(result.absent_contracts).toEqual([]);
    expect(result.mode).toBe('raw-bootstrap');
  });

  it('reads one user root when its path goes up from a link', () => {
    const files = { 'REVIEW.md': contract(), [`${ORG}/acme/REVIEW.md`]: baseline('acme') };
    const { user, run } = world({ user: files });
    const broken = { 'REVIEW.md': 'x', [`${ORG}/acme/REVIEW.md`]: 'x' };
    const decoy = tree({
      ...broken,
      ...Object.fromEntries(Object.entries(broken).map(([path, x]) => [`patstack/${path}`, x])),
    });
    link(join(user, 'profiles'), decoy, 'in-root');
    link(user, decoy, 'root');
    const expected = run();
    for (const env of [
      { PATSTACK_HOME: `${decoy}/in-root/..` },
      { XDG_CONFIG_HOME: `${decoy}/root/..` },
    ]) {
      expect(run({ machine: { env, platform: 'linux', home: tree() } })).toEqual(expected);
    }
  });

  it('gives no field of a front matter that fails its schema', () => {
    const files = { 'REVIEW.md': contract().replace('status: proposed', 'status: unheard-of') };
    const { sources } = world({ user: files }).run();
    expect(sources.find(({ path }) => path === 'user:REVIEW.md')).toEqual({
      path: 'user:REVIEW.md',
      trust: 'trusted',
      valid: false,
      loaded_in: 'discover',
      kind: 'contract',
    });
  });

  it('names the versions of an incompatible user contract', () => {
    const newer = contract().replace('contract/0.1', 'contract/0.2');
    const result = world({ user: { 'REVIEW.md': newer } }).run();
    expect(result.stage.status).toBe('completed');
    expect(codes(result)).toEqual(['invalid-source/version-incompatible']);
    expect(evidence(result, 'version-incompatible')[0]).toMatch(/0\.2.*0\.1/);
  });

  it('blocks on organization baselines', () => {
    const { run, user } = world({
      user: {
        [`${ORG}/acme/REVIEW.md`]: baseline('acme', BROKEN),
        [`${ORG}/acme/SECURITY.md`]: typed('security', 'acme').replace('/0.1', '/0.2'),
        [`${ORG}/acme/other.md`]: baseline('acme'),
        [`${ORG}/acme/README.md`]: 'not consulted',
        [`${ORG}/good/REVIEW.md`]: baseline('good'),
        [`${ORG}/Not An Id/REVIEW.md`]: 'x',
        [`${ORG}/REVIEW.md`]: baseline('acme'),
        [`${TEAM}/web/REVIEW.md`]: 'a warning only',
      },
    });
    link('nowhere', user, `${ORG}/acme/DEAD.md`);
    link('nowhere', user, `${ORG}/dead`);

    const result = stopped(run(), 'blocked');
    const invalid = result.findings.slice(0, -1);
    expect(invalid.every((f) => f.kind === 'invalid-source' && f.severity === 'warning')).toBe(
      true,
    );
    const named = [
      'org/acme:DEAD.md: schema-invalid',
      'org/acme:REVIEW.md: syntax-invalid',
      'org/acme:SECURITY.md: version-incompatible',
      'org/acme:other.md: schema-invalid',
      'user:profiles/organization/Not_An_Id: schema-invalid',
      'user:profiles/organization/REVIEW.md: schema-invalid',
      'user:profiles/organization/dead: schema-invalid',
    ];
    const withTeam = [
      ...named.slice(0, 4),
      'team/web:REVIEW.md: syntax-invalid',
      ...named.slice(4),
    ];
    expect(invalid.map((f) => f.code)).toEqual(withTeam.map((name) => name.split(': ')[1]));
    for (const [index, name] of withTeam.entries()) {
      expect(invalid[index]?.evidence[0]).toContain(name.split(': ')[0]);
    }
    expect(result.findings.at(-1)).toMatchObject({
      id: 'F-009',
      kind: 'authority',
      code: 'organization-baseline-invalid',
      severity: 'blocking',
      evidence: named,
    });
    // Neither what was not read nor the reference standards, which come after the stop.
    expect(validity(result)).toEqual({
      [MANIFEST_SOURCE]: true,
      'org/acme:DEAD.md': false,
      'org/acme:REVIEW.md': false,
      'org/acme:SECURITY.md': false,
      'org/good:REVIEW.md': true,
      'team/web:REVIEW.md': false,
    });
    // By the valid baseline that was read.
    expect(result.mode).toBe('policy-bootstrap');
  });

  it.each([
    ['a misspelled profile directory', 'profiles/organisation'],
    ['a level of profiles directly in the user root', 'organization'],
  ])('blocks on %s, and says where profiles belong', (_, directory) => {
    const place = `user:${directory}`;
    const { run } = world({ user: { [`${directory}/acme/REVIEW.md`]: baseline('acme') } });
    const result = stopped(run(), 'blocked');
    expect(evidence(result, 'schema-invalid')).toEqual([
      `${place} is not a directory profiles/organization/ or profiles/team/, the places of profiles`,
    ]);
    expect(evidence(result, 'organization-baseline-invalid')).toEqual([`${place}: schema-invalid`]);
    expect(validity(result)).toEqual({ [MANIFEST_SOURCE]: true });
  });

  it.runIf(!isRoot)('blocks on what cannot be read or listed', () => {
    const { run, user } = world({
      user: { 'REVIEW.md': contract(), [`${ORG}/acme/REVIEW.md`]: baseline('acme') },
    });
    const rows: [string, string][] = [
      ['', 'the user root'],
      ['profiles', 'user:profiles'],
      [ORG, `user:${ORG}`],
      [`${ORG}/acme`, `user:${ORG}/acme`],
      [`${ORG}/acme/REVIEW.md`, 'org/acme:REVIEW.md'],
    ];
    for (const [path, name] of rows) {
      const result = stopped(closed(join(user, path), run), 'blocked');
      expect(codes(result)).toEqual([
        'invalid-source/schema-invalid',
        'authority/organization-baseline-invalid',
      ]);
      expect(evidence(result, 'schema-invalid')[0]).toContain(name);
      expect(evidence(result, 'organization-baseline-invalid')).toEqual([
        `${name}: schema-invalid`,
      ]);
    }

    rmSync(user, { recursive: true });
    link('nowhere', join(user, '..'), 'patstack');
    const dead = stopped(run(), 'blocked');
    expect(evidence(dead, 'organization-baseline-invalid')).toEqual([
      'the user root: schema-invalid',
    ]);
  });

  // Only macOS gives a link a mode of its own.
  it.runIf(process.platform === 'darwin' && !isRoot)(
    'does not follow a link that cannot be read',
    () => {
      const outside = tree({ 'REVIEW.md': baseline('acme'), 'policy/file': '' });
      const seal = (path: string) => execFileSync('chmod', ['-h', '000', path]);

      const { run, user } = world({ user: { [`${ORG}/acme/README.md`]: '' } });
      link(join(outside, 'REVIEW.md'), user, `${ORG}/acme/REVIEW.md`);
      seal(join(user, ORG, 'acme/REVIEW.md'));
      const sealed = stopped(run(), 'blocked');
      expect(validity(sealed)).toEqual({ [MANIFEST_SOURCE]: true, 'org/acme:REVIEW.md': false });
      expect(evidence(sealed, 'organization-baseline-invalid')).toHaveLength(1);

      rmSync(user, { recursive: true });
      link(join(outside, 'policy'), join(user, '..'), 'patstack');
      seal(user);
      expect(evidence(stopped(run(), 'blocked'), 'organization-baseline-invalid')).toEqual([
        'the user root: schema-invalid',
      ]);

      link(join(outside, 'report.json'), outside, 'sealed.json');
      seal(join(outside, 'sealed.json'));
      const report = world({ env: { PATSTACK_RUN_REPORT: join(outside, 'sealed.json') } }).run();
      expect(codes(stopped(report, 'blocked'))).toEqual(['authority/context-in-repository']);
    },
  );

  it('goes on without a broken team baseline', () => {
    const { run, user } = world({
      user: {
        [`${TEAM}/web/REVIEW.md`]: baseline('web', BROKEN),
        [`${TEAM}/Not An Id/REVIEW.md`]: 'x',
        [`${ORG}/README.md`]: 'not consulted',
      },
    });
    link('nowhere', user, `${TEAM}/dead`);
    const result = run();
    expect(result.stage.status).toBe('completed');
    expect(validity(result)).toMatchObject({ 'team/web:REVIEW.md': false });
    expect(codes(result)).toEqual([
      'invalid-source/syntax-invalid',
      'invalid-source/schema-invalid',
      'invalid-source/schema-invalid',
    ]);
    expect(result.findings.every(({ severity }) => severity === 'warning')).toBe(true);
    expect(result.mode).toBe('raw-bootstrap');
  });

  it('replaces the reference standard', () => {
    for (const [level, id] of [
      [ORG, 'org/acme'],
      [TEAM, 'team/acme'],
    ] as const) {
      const result = world({ user: { [`${level}/acme/REVIEW.md`]: baseline('acme') } }).run();
      expect(paths(result)).toEqual([MANIFEST_SOURCE, `${id}:REVIEW.md`]);
      expect(result.mode).toBe('policy-bootstrap');
    }

    const broken = { [`${TEAM}/acme/REVIEW.md`]: baseline('acme', BROKEN) };
    expect(paths(world({ user: broken }).run())).toEqual([
      MANIFEST_SOURCE,
      REFERENCE,
      'team/acme:REVIEW.md',
    ]);
    const other = { [`${ORG}/acme/SECURITY.md`]: typed('security', 'acme') };
    expect(paths(world({ user: other }).run())).toContain(REFERENCE);
  });

  it('loads mandates of undeclared types', () => {
    const rule = '- [SEC-001] MUST: Never log secrets.';
    const result = world({
      user: {
        [`${ORG}/acme/SECURITY.md`]: typed('security', 'acme', rule),
        [`${TEAM}/web/SECURITY.md`]: typed('security', 'web', rule),
        [`${TEAM}/web/ARCHITECTURE.md`]: typed('architecture', 'web'),
        'REVIEW.md': contract(),
      },
    }).run();
    expect(result.stage.status).toBe('completed');
    expect(result.findings).toEqual([]);
    expect(paths(result)).toEqual([
      MANIFEST_SOURCE,
      REFERENCE,
      'user:REVIEW.md',
      'org/acme:SECURITY.md',
      'team/web:ARCHITECTURE.md',
    ]);
    expect(result.absent_contracts).toEqual([]);
  });

  it('reports expired records', () => {
    const records = [
      approved('REV-001', 'expires: "2026-12-01"'),
      approved('REV-002', `expires: "${DATE}"`, 'applies_to: ["src/**"]').replace(
        'review.style',
        'review.other',
      ),
      record('REV-003', ['force: must', 'status: revoked', 'expires: "2026-12-01"']),
    ].join('\n');
    const { run } = world({ user: { [`${ORG}/acme/REVIEW.md`]: baseline('acme', '', records) } });
    expect(run().findings).toMatchObject([
      {
        id: 'F-001',
        kind: 'drift',
        code: 'expired',
        severity: 'warning',
        evidence: [
          'org/acme:REVIEW.md#REV-001',
          'expires 2026-12-01 is before evaluation date 2026-12-03',
        ],
      },
    ]);
  });
});

describe('expiry in a user contract', () => {
  it.each([
    ['approved', ['drift/expired']],
    ['proposed', []],
  ])('counts by its status: %s', (status, expected) => {
    const expired = record('REV-001', ['status: approved', 'expires: "2026-12-01"']);
    const approval = ['approved_by: Jane Doe', 'approved_on: "2026-11-20"'];
    const front = ['patstack: contract/0.1', 'contract: review', `status: ${status}`];
    const text = document([...front, ...(status === 'approved' ? approval : [])], '', expired);
    const result = world({ user: { 'REVIEW.md': text } }).run();
    expect(validity(result)).toMatchObject({ 'user:REVIEW.md': true });
    expect(codes(result)).toEqual(expected);
  });
});

describe('the repository', () => {
  const RULE = '- [REV-001] MUST: Tests pass.';
  const REVIEW = 'repo:REVIEW.md';
  const UNATTENDED = { PATSTACK_INTERACTIVE: '0' };

  const written = (status: string, rules = RULE, decisions = '', type = 'review'): string =>
    document(
      [
        'patstack: contract/0.1',
        `contract: ${type}`,
        `status: ${status}`,
        ...(status === 'approved' ? ['approved_by: Jane Doe', 'approved_on: "2026-11-20"'] : []),
      ],
      rules,
      decisions,
    );
  const APPROVED = written('approved');
  const expired = (id: string, topic = 'review.style'): string =>
    approved(id, 'expires: "2026-12-01"').replace('review.style', topic);

  /** What the result says of the repository, in short. */
  const versions = ({ sources }: DiscoverResult) =>
    sources
      .filter(({ path }) => path.startsWith('repo:'))
      .map(({ path, trust, valid }) => `${path} ${trust}${valid ? '' : ' invalid'}`);
  const lines = ({ differences }: DiscoverResult) => differences?.map(({ text }) => text);
  const modes = ({ question }: DiscoverResult) =>
    question?.options.map(({ id, mode }) => [id, mode]);
  /** Of the option at an index. */
  const optionCodes = ({ question }: DiscoverResult, index: number) =>
    question?.options[index]?.findings.map(({ kind, code }) => `${kind}/${code}`);

  it('executes against an approved contract', () => {
    const { repo, run } = world({ repo: { 'REVIEW.md': APPROVED } });
    const result = run();
    expect(result).toMatchObject({
      stage: { status: 'completed' },
      trusted_revision: { basis: 'head', commit: git(repo, 'rev-parse', 'HEAD').trim() },
      mode: 'contract-execution',
      findings: [],
      differences: [],
      question: null,
    });
    expect(result.sources.slice(2)).toEqual([
      {
        path: REVIEW,
        trust: 'trusted',
        valid: true,
        loaded_in: 'discover',
        kind: 'contract',
        contract: 'review',
        status: 'approved',
      },
    ]);
  });

  it('takes the line endings of the working tree for no difference', () => {
    const working = { 'REVIEW.md': APPROVED.replaceAll('\n', '\r\n') };
    const result = world({ repo: { 'REVIEW.md': APPROVED }, working }).run();
    expect(result.differences).toEqual([]);
    expect(versions(result)).toEqual([`${REVIEW} trusted`]);
  });

  it('asks when the working tree differs', () => {
    const working = { 'REVIEW.md': APPROVED.replace('MUST', 'WITHDRAWN') };
    const result = world({ repo: { 'REVIEW.md': APPROVED }, working }).run();
    expect(result.stage.status).toBe('completed');
    expect(result.mode).toBeNull();
    expect(versions(result)).toEqual([`${REVIEW} trusted`, `${REVIEW} provisional`]);
    expect(lines(result)).toEqual([`${REVIEW}: REV-001 changed`]);
    expect(result.findings).toEqual([]);
    expect(result.question).toEqual({
      topic: 'patstack.provisional',
      recommended: 'use-trusted',
      options: [
        { id: 'use-trusted', mode: 'contract-execution', findings: [] },
        { id: 'use-working-tree', mode: 'contract-execution', findings: [] },
      ],
    });
  });

  it('gives each option its mode', () => {
    const added = world({ repo: {}, working: { 'REVIEW.md': APPROVED } }).run();
    expect(versions(added)).toEqual([`${REVIEW} provisional`]);
    expect(lines(added)).toEqual([`${REVIEW}: added (1 items)`]);
    expect(modes(added)).toEqual([
      ['use-trusted', 'raw-bootstrap'],
      ['use-working-tree', 'contract-execution'],
    ]);

    const { repo, run } = world({ repo: { 'REVIEW.md': APPROVED } });
    rmSync(join(repo, 'REVIEW.md'));
    const removed = run();
    expect(versions(removed)).toEqual([`${REVIEW} trusted`]);
    expect(lines(removed)).toEqual([`${REVIEW}: removed (1 items)`]);
    expect(modes(removed)).toEqual([
      ['use-trusted', 'contract-execution'],
      ['use-working-tree', 'raw-bootstrap'],
    ]);
  });

  it('admits an unchanged contract under both options', () => {
    const architecture = written('proposed', '', '', 'architecture');
    const files = { repo: { 'REVIEW.md': APPROVED }, working: { 'ARCHITECTURE.md': architecture } };
    const result = world(files).run();
    expect(versions(result)).toEqual(['repo:ARCHITECTURE.md provisional', `${REVIEW} trusted`]);
    expect(modes(result)).toEqual([
      ['use-trusted', 'contract-execution'],
      ['use-working-tree', 'contract-execution'],
    ]);
  });

  it('lists the differences of every contract in one order', () => {
    const architecture = written('approved', '', '', 'architecture');
    const { repo, run } = world({
      repo: { 'REVIEW.md': APPROVED, 'ARCHITECTURE.md': architecture },
      working: { 'REVIEW.md': written('proposed', '') },
    });
    rmSync(join(repo, 'ARCHITECTURE.md'));
    const result = run();
    expect(lines(result)).toEqual([
      'repo:ARCHITECTURE.md: removed (0 items)',
      `${REVIEW}: front matter approved_by removed`,
      `${REVIEW}: front matter approved_on removed`,
      `${REVIEW}: front matter status changed`,
      `${REVIEW}: REV-001 removed`,
    ]);
    // It is there under one of the answers.
    expect(result.absent_contracts).toEqual([]);
  });

  it('does not ask unattended', () => {
    const working = { 'REVIEW.md': written('proposed', '') };
    const result = world({ repo: { 'REVIEW.md': APPROVED }, working, env: UNATTENDED }).run();
    expect(result).toMatchObject({
      stage: { status: 'completed' },
      mode: 'contract-execution',
      question: null,
    });
    expect(result.findings).toEqual([
      {
        id: 'F-001',
        kind: 'authority',
        code: 'provisional-unconfirmed',
        severity: 'warning',
        summary: expect.any(String) as string,
        evidence: lines(result),
      },
    ]);
    expect(result.differences).toHaveLength(4);

    const added = world({ repo: {}, working: { 'REVIEW.md': APPROVED }, env: UNATTENDED }).run();
    expect(added.mode).toBe('raw-bootstrap');
    expect(codes(added)).toEqual(['authority/provisional-unconfirmed']);
  });

  it('blocks unattended without a trusted revision', () => {
    const { repo, run } = world({ repo: { 'REVIEW.md': APPROVED } });
    // A remote whose default branch is not known here.
    git(repo, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
    const unattended = (extra = {}) =>
      run({
        machine: {
          env: { PATH: process.env['PATH'], ...UNATTENDED, ...extra },
          platform: 'linux',
          home: tree(),
        },
      });

    const blocked = unattended();
    expect(blocked).toMatchObject({
      stage: { stage: 'discover', status: 'blocked' },
      trusted_revision: { basis: 'none', commit: null },
      absent_contracts: null,
      differences: null,
      mode: 'raw-bootstrap',
      question: null,
    });
    expect(blocked.findings).toMatchObject([
      { kind: 'authority', code: 'no-trusted-revision', severity: 'blocking' },
    ]);
    expect(evidence(blocked, 'no-trusted-revision').join()).toContain('PATSTACK_BASE_REF');
    expect(evidence(blocked, 'no-trusted-revision').join()).toContain('refs/remotes/origin/main');
    expect(versions(blocked)).toEqual([]);

    const remedied = unattended({ PATSTACK_BASE_REF: 'refs/heads/main' });
    expect(remedied.trusted_revision?.basis).toBe('base-ref');
    expect(remedied.mode).toBe('contract-execution');

    const interactive = run();
    expect(interactive.trusted_revision).toEqual({ basis: 'none', commit: null });
    expect(interactive.question?.recommended).toBe('use-working-tree');
    expect(versions(interactive)).toEqual([`${REVIEW} provisional`]);
  });

  it('stops at a base revision that is not given in full, with or without version control', () => {
    for (const repo of [{}, undefined]) {
      const env = { PATSTACK_BASE_REF: 'main' };
      const { code, message } = toolError(world({ ...(repo && { repo }), env }).run);
      expect(code).toBe('git-failed');
      expect(message).toContain('refs/remotes/origin/main');

      const gone = world({ ...(repo && { repo }), env: { PATSTACK_BASE_REF: 'refs/heads/gone' } });
      const result = stopped(gone.run(), 'failed');
      expect(evidence(result, 'schema-invalid')).toEqual([
        expect.stringMatching(/^PATSTACK_BASE_REF: /),
      ]);
    }
  });

  it('does not take a pushed branch HEAD for the default branch', () => {
    const forged = (env = {}) => {
      const { repo, run } = world({ repo: { 'REVIEW.md': APPROVED }, env });
      git(repo, 'update-ref', 'refs/remotes/origin/HEAD', 'HEAD');
      return run();
    };
    const blocked = forged(UNATTENDED);
    expect(blocked.stage.status).toBe('blocked');
    expect(blocked.trusted_revision).toEqual({ basis: 'none', commit: null });
    expect(codes(blocked)).toEqual(['authority/no-trusted-revision']);
    expect(evidence(blocked, 'no-trusted-revision').join()).toContain('not a symbolic ref');

    expect(forged().question?.recommended).toBe('use-working-tree');

    const named = stopped(forged({ PATSTACK_BASE_REF: 'refs/remotes/origin/HEAD' }), 'failed');
    expect(evidence(named, 'schema-invalid').join()).toContain('PATSTACK_BASE_REF');
  });

  it('stops at a branch whose name differs from the default one by letter case', () => {
    const { repo, run } = world({ repo: { 'REVIEW.md': APPROVED } });
    git(repo, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
    git(repo, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main');
    expect(run().trusted_revision?.basis).toBe('origin-head');

    git(repo, 'commit', '--quiet', '--allow-empty', '--message=pushed');
    packedRef(repo, 'refs/remotes/origin/Main', git(repo, 'rev-parse', 'HEAD').trim());
    expect(toolError(run).code).toBe('git-failed');
  });

  it('asks in a repository without a commit', () => {
    const { repo, run } = world({ working: { 'REVIEW.md': APPROVED } });
    git(repo, 'init', '--quiet');
    const result = run();
    expect(result.trusted_revision).toEqual({ basis: 'none', commit: null });
    expect(result.question).toMatchObject({ recommended: 'use-working-tree' });
    expect(modes(result)).toEqual([
      ['use-trusted', 'raw-bootstrap'],
      ['use-working-tree', 'contract-execution'],
    ]);

    // Without a remote an unattended run goes on, and applies nothing of the repository.
    const env = { PATH: process.env['PATH'], ...UNATTENDED };
    const unattended = run({ machine: { env, platform: 'linux', home: tree() } });
    expect(unattended.stage.status).toBe('completed');
    expect(unattended.mode).toBe('raw-bootstrap');
    expect(codes(unattended)).toEqual(['authority/provisional-unconfirmed']);

    rmSync(join(repo, 'REVIEW.md'));
    expect(run()).toMatchObject({ mode: 'raw-bootstrap', question: null, differences: [] });
  });

  it('trusts the working tree without version control', () => {
    const result = world({ working: { 'REVIEW.md': APPROVED } }).run();
    expect(result).toMatchObject({
      trusted_revision: { basis: 'working-tree', commit: null },
      mode: 'contract-execution',
      differences: [],
      question: null,
    });
    expect(versions(result)).toEqual([`${REVIEW} trusted`]);
  });

  it('bootstraps over an unusable contract', () => {
    const profile = { [`${ORG}/acme/REVIEW.md`]: baseline('acme') };
    const cases: [string, string[]][] = [
      [written('approved', BROKEN), ['invalid-source/syntax-invalid']],
      [APPROVED.replace('contract/0.1', 'contract/0.2'), ['invalid-source/version-incompatible']],
      [written('proposed'), []],
    ];
    for (const [text, expected] of cases) {
      const repo = { 'REVIEW.md': text };
      const raw = world({ repo }).run();
      expect(raw.stage.status).toBe('completed');
      expect(raw.mode).toBe('raw-bootstrap');
      expect(codes(raw)).toEqual(expected);
      expect(versions(raw)).toHaveLength(1);
      expect(world({ repo, user: profile }).run().mode).toBe('policy-bootstrap');
    }
  });

  it('reports each invalid version, and says which one it is', () => {
    const files = {
      repo: { 'REVIEW.md': written('approved', BROKEN) },
      working: { 'REVIEW.md': 'no front matter', 'ARCHITECTURE.md': 'x' },
    };
    const result = world(files).run();
    expect(codes(result)).toEqual([
      'invalid-source/syntax-invalid',
      'invalid-source/syntax-invalid',
      'invalid-source/syntax-invalid',
    ]);
    const [alone, trusted, working] = result.findings.map((f) => f.evidence.join('; '));
    // Also where the other version does not exist.
    expect(alone).toMatch(/repo:ARCHITECTURE\.md.*working tree/);
    expect(trusted).toMatch(/repo:REVIEW\.md.*trusted revision/);
    expect(working).toMatch(/repo:REVIEW\.md.*working tree/);
    expect(result.question?.options.map((option) => option.findings)).toEqual([[], []]);
    // It exists, so it is not absent.
    expect(result.absent_contracts).toEqual([]);

    const unattended = world({ ...files, env: UNATTENDED }).run();
    expect(codes(unattended)).toEqual([...codes(result), 'authority/provisional-unconfirmed']);

    const unchanged = world({ repo: files.repo }).run();
    expect(evidence(unchanged, 'syntax-invalid').join('; ')).toContain('trusted revision');
    // Without version control there is one version, and no name for it.
    const unversioned = world({ working: files.repo }).run();
    expect(evidence(unversioned, 'syntax-invalid').join('; ')).not.toMatch(/revision|working tree/);
  });

  it('ignores what a repository plants', () => {
    const planted = {
      [`${ORG}/evil/REVIEW.md`]: baseline('evil'),
      'run-report.json': '{"patstack": "run-report/0.1"}',
      'review.markdown': APPROVED,
      'docs/REVIEW.md': APPROVED,
      'SECURITY.md': APPROVED,
    };
    const result = world({ repo: planted, user: { 'run-report.json': '{}' } }).run();
    expect(result).toMatchObject({ findings: [], differences: [], mode: 'raw-bootstrap' });
    expect(paths(result)).toEqual([MANIFEST_SOURCE, REFERENCE]);

    const forged = APPROVED.replace('---\n', '---\nauthority: mandatory\n');
    const mandatory = world({ repo: { 'REVIEW.md': forged } }).run();
    expect(codes(mandatory)).toEqual(['invalid-source/schema-invalid']);
    expect(mandatory.mode).toBe('raw-bootstrap');
  });

  it('compares names with letter case, and takes a directory for no contract', () => {
    const { repo, run } = world({
      repo: { 'review.md': APPROVED, 'ARCHITECTURE.md/file': 'x' },
    });
    const result = run();
    expect(versions(result)).toEqual([]);
    expect(result.absent_contracts).toEqual(['architecture']);

    // A directory on one side only.
    rmSync(join(repo, 'ARCHITECTURE.md'), { recursive: true });
    write(repo, { 'ARCHITECTURE.md': written('proposed', '', '', 'architecture') });
    expect(lines(run())).toEqual(['repo:ARCHITECTURE.md: added (0 items)']);
  });

  it('does not follow a linked contract', () => {
    const outside = tree({ 'REVIEW.md': APPROVED });
    const { repo, run } = world({ repo: {} });
    link(join(outside, 'REVIEW.md'), repo, 'REVIEW.md');
    git(repo, 'add', '--all');
    git(repo, 'commit', '--quiet', '--message=link');
    const result = run();
    expect(result.differences).toEqual([]);
    expect(codes(result)).toEqual(['invalid-source/syntax-invalid']);
    expect(versions(result)).toEqual([`${REVIEW} trusted invalid`]);
    expect(result.mode).toBe('raw-bootstrap');

    // Another target is a difference; one that leads nowhere is read all the same.
    rmSync(join(repo, 'REVIEW.md'));
    link('nowhere', repo, 'REVIEW.md');
    const moved = run();
    expect(lines(moved)).toEqual([`${REVIEW}: changed`]);
    expect(codes(moved)).toEqual([
      'invalid-source/syntax-invalid',
      'invalid-source/syntax-invalid',
    ]);
  });

  it('refuses a contract of any size over the limit without reading all of it', () => {
    const { repo, run } = world({ repo: { 'REVIEW.md': APPROVED } });
    // More than Node reads in one piece; no disk space is taken.
    truncateSync(join(repo, 'REVIEW.md'), 3 * 1024 ** 3);
    const { code, message } = toolError(run);
    expect(code).toBe('document-too-large');
    expect(message).toContain(REVIEW);
  });

  it('refuses a committed contract over the limit, too', () => {
    const { run } = world({ repo: { 'REVIEW.md': APPROVED + '\n'.repeat(1024 ** 2) } });
    expect(toolError(run).code).toBe('document-too-large');
  });

  it.runIf(!isRoot)('never takes what it cannot read for absent', () => {
    const { repo, run } = world({ repo: { 'REVIEW.md': APPROVED } });
    const result = closed(join(repo, 'REVIEW.md'), run);
    expect(versions(result)).toEqual([`${REVIEW} trusted`, `${REVIEW} provisional invalid`]);
    expect(codes(result)).toEqual(['invalid-source/schema-invalid']);
    expect(lines(result)).toEqual([`${REVIEW}: changed`]);

    rmSync(join(repo, 'REVIEW.md'));
    execFileSync('mkfifo', [join(repo, 'REVIEW.md')]);
    expect(codes(run())).toEqual(['invalid-source/schema-invalid']);

    // Its entries can be opened, and not listed.
    chmodSync(repo, 0o300);
    try {
      const error = toolError(run);
      expect(error.code).toBe('usage');
      expect(error.message).toContain('cannot be listed');
    } finally {
      chmodSync(repo, 0o700);
    }
  });

  it('reports an expired record once', () => {
    const both = written('approved', RULE, expired('REV-002'));
    const changed = both.replace('MUST', 'SHOULD');
    const shared = world({ repo: { 'REVIEW.md': both }, working: { 'REVIEW.md': changed } }).run();
    expect(codes(shared)).toEqual(['drift/expired']);
    expect(evidence(shared, 'expired')[0]).toBe(`${REVIEW}#REV-002`);
    expect(optionCodes(shared, 0)).toEqual([]);
    expect(optionCodes(shared, 1)).toEqual([]);

    const files = {
      user: { [`${ORG}/acme/REVIEW.md`]: baseline('acme', '', expired('SEC-001')) },
      repo: { 'REVIEW.md': written('approved', RULE, expired('REV-003', 'review.other')) },
      working: { 'REVIEW.md': both },
    };
    const apart = world(files).run();
    expect(evidence(apart, 'expired')[0]).toBe('org/acme:REVIEW.md#SEC-001');
    expect(apart.findings.map(({ id }) => id)).toEqual(['F-001']);
    expect(apart.question?.options).toMatchObject([
      { findings: [{ id: 'F-002', evidence: [`${REVIEW}#REV-003`, expect.any(String)] }] },
      { findings: [{ id: 'F-003', evidence: [`${REVIEW}#REV-002`, expect.any(String)] }] },
    ]);

    const onlyThere = { repo: { 'REVIEW.md': APPROVED }, working: { 'REVIEW.md': both } };
    const unattended = world({ ...onlyThere, env: UNATTENDED }).run();
    expect(codes(unattended)).toEqual(['authority/provisional-unconfirmed']);
    const asked = world(onlyThere).run();
    expect(asked.findings).toEqual([]);
    expect(optionCodes(asked, 0)).toEqual([]);
    expect(optionCodes(asked, 1)).toEqual(['drift/expired']);

    const unchanged = world({ repo: { 'REVIEW.md': both } }).run();
    expect(codes(unchanged)).toEqual(['drift/expired']);
  });

  it('selects no mode by a contract that is not the primary one', () => {
    const architecture = written('approved', '', '', 'architecture');
    expect(world({ repo: { 'ARCHITECTURE.md': architecture } }).run().mode).toBe('raw-bootstrap');
  });

  it('reads no contract for a skill that declares none', () => {
    const files = { skill: { 'patstack.yaml': NO_CONTRACTS }, repo: { 'REVIEW.md': APPROVED } };
    const result = world(files).run();
    expect(versions(result)).toEqual([]);
    expect(result.mode).toBe('contract-execution');
  });
});

describe('repository text in a finding', () => {
  const texts = ({ findings }: DiscoverResult) =>
    findings.flatMap(({ summary, evidence: lines }) => [summary, ...lines]);
  const expectVisible = (result: DiscoverResult) => {
    for (const text of texts(result)) expect(text).not.toMatch(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u);
  };

  it('is written visibly, and cut', () => {
    const label = `[REV-001] MUTS: \u202e\u0085\u2028 ${'long '.repeat(100)}`;
    const result = world({ repo: { 'REVIEW.md': contract(`- ${label}`) } }).run();
    expectVisible(result);
    const [text = ''] = evidence(result, 'syntax-invalid');
    expect(text).toContain('MUTS: \\u{202e}\\u{85}\\u{2028} long');
    expect(text).toMatch(/\.\.\. \[cut\]$/);
    expect(text.length).toBeLessThan(260);
  });

  it('is cut in a list of differences, which itself is not', () => {
    const heading = `\u202e${'long '.repeat(100)}end`;
    const result = world({
      repo: { 'REVIEW.md': contract() },
      working: { 'REVIEW.md': `${contract()}\n## ${heading}` },
      env: { PATSTACK_INTERACTIVE: '0' },
    }).run();
    expectVisible(result);
    const [text = ''] = evidence(result, 'provisional-unconfirmed');
    expect(text).toHaveLength(200 + '... [cut]'.length);
    // Escaped once.
    expect(text).toContain(': \\u{202e}long');
    expect(result.differences?.[0]?.text).toMatch(/end$/);
  });

  it('is cut where it is a name, a version or an id', () => {
    const digits = '1'.repeat(300);
    const manifest = MANIFEST.replace('skill-manifest/0.1', `skill-manifest/0.${digits}`);
    const expired = approved(`REV-${digits}`, 'expires: "2026-12-01"');
    const results = [
      world({ skill: { 'patstack.yaml': manifest } }).run(),
      world({ user: { [`${ORG}/${'a b'.repeat(80)}/x`]: '' } }).run(),
      world({ user: { [`${ORG}/acme/REVIEW.md`]: baseline('acme', '', expired) } }).run(),
    ];
    for (const result of results) {
      expect(result.findings).not.toEqual([]);
      expect(texts(result).join()).toContain('... [cut]');
      for (const text of texts(result)) expect(text.length).toBeLessThan(300);
    }
  });
});

describe('the harness', () => {
  it('rejects a result that a run report could not carry', () => {
    const { skill, run } = world();
    const result = run();
    const broken: DiscoverResult[] = [
      { ...result, mode: 'policy-bootstrap' },
      { ...result, sources: result.sources.map((s) => ({ ...s, path: '/absolute' })) },
      {
        ...result,
        findings: [
          {
            id: 'F-001',
            kind: 'authority',
            code: 'context-in-repository',
            severity: 'warning',
            summary: 's',
            evidence: [],
          },
        ],
      },
    ];
    for (const one of broken) expect(problems(one, skill)).not.toEqual([]);
  });
});
