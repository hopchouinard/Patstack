import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { DiscoverResult } from '../src/discover.ts';
import { baseline, contract, document, git, link, record, toolError, tree, write } from './tree.ts';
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
    expect(world({ repo: {} }).run()).toEqual({
      run_context: {
        interactive: true,
        assume_recommended: false,
        allow_repo_commands: false,
        operator: null,
      },
      stage: { stage: 'discover', status: 'completed' },
      trusted_revision: null,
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
