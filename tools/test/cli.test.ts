import { spawn as spawnProcess, spawnSync } from 'node:child_process';
import {
  chmodSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { delimiter, dirname, join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { fixturesDir } from './expectations.ts';
import { baseline, contract, link, tree, write } from './tree.ts';
import { DATE as WORLD_DATE, world, type World } from './world.ts';

const toolsDir = resolve(import.meta.dirname, '..');
const repoDir = resolve(toolsDir, '..');
const cli = join(toolsDir, 'src/cli.ts');

const DATE = ['--evaluation-date', '2026-12-28'];
const VALID = join(fixturesDir, 'valid/contract/001-approved-review.md');
const INVALID = join(fixturesDir, 'invalid/contract/009-bad-rule-line.md');
const NO_TAG = join(fixturesDir, 'invalid/contract/001-no-front-matter.md');
const RUN_REPORT = join(fixturesDir, 'valid/run-report/001-contract-execution-no-questions.json');
const MANIFEST = join(fixturesDir, 'valid/skill-manifest/002-code-review.yaml');

interface Output {
  tool: string;
  core?: string;
  evaluation_date?: string;
  documents?: {
    path: string;
    source: string | null;
    kind: string;
    schema_valid: boolean | null;
    checks: {
      check: string;
      status: string;
      violations: { assertion: string; message: string; line: number | null }[];
      not_checked: string[];
    }[];
  }[];
  not_implemented?: string[];
  summary?: { documents: number; failed: number };
  error?: { code: string; message: string };
}

function spawn(args: string[], cwd = toolsDir, script = cli) {
  const { status, stdout, stderr } = spawnSync(process.execPath, [script, ...args], {
    cwd,
    encoding: 'utf8',
  });
  expect(stderr).toBe('');
  return { status, stdout, output: JSON.parse(stdout) as Output };
}

const validate = (...args: string[]) => spawn(['validate', ...args]);

const failing = (output: Output, index = 0): string[] =>
  (output.documents?.[index]?.checks ?? []).filter((c) => c.status === 'fail').map((c) => c.check);

const result = (output: Output, check: string) =>
  output.documents?.[0]?.checks.find((c) => c.check === check);

const DOCUMENT_GAPS = ['CHK-029', 'CHK-031', 'CHK-033'];
const MANIFEST_GAPS = ['001', '003', '007', '008', '010', '012', '015'].map((n) => `CHK-${n}`);

describe('patstack validate', () => {
  it('exits 0 for a valid contract', () => {
    const { status, stdout, output } = validate(VALID, ...DATE);
    expect(status).toBe(0);
    expect(output).toMatchObject({
      tool: 'patstack validate',
      core: '0.1',
      evaluation_date: '2026-12-28',
      documents: [{ path: VALID, source: null, kind: 'contract', schema_valid: true }],
      not_implemented: DOCUMENT_GAPS,
      summary: { documents: 1, failed: 0 },
    });
    expect(stdout).toBe(`${JSON.stringify(output, null, 2)}\n`);
  });

  it('exits 1 with the documents in argument order', () => {
    const { status, output } = validate(INVALID, VALID, ...DATE);
    expect(status).toBe(1);
    expect(output.documents?.map((d) => d.path)).toEqual([INVALID, VALID]);
    expect(output.summary).toEqual({ documents: 2, failed: 1 });
  });

  it('names what is not implemented for the kinds it checked', () => {
    expect(validate(MANIFEST, ...DATE).output.not_implemented).toEqual(MANIFEST_GAPS);
    expect(validate(MANIFEST, VALID, ...DATE).output.not_implemented).toEqual(
      [...MANIFEST_GAPS, ...DOCUMENT_GAPS].sort(),
    );
  });

  it('gives the place of a file under a root', () => {
    const repo = tree({ 'REVIEW.md': contract() });
    const { output } = validate(join(repo, 'REVIEW.md'), '--repo-root', repo, ...DATE);
    expect(output.documents?.[0]?.source).toBe('repo:REVIEW.md');
  });

  it.each([
    ['no evaluation date', [VALID]],
    ['a date that does not exist', [VALID, '--evaluation-date', '2026-02-30']],
    ['a month that does not exist', [VALID, '--evaluation-date', '2026-13-01']],
    ['a word for a date', [VALID, '--evaluation-date', 'today']],
    ['a date without a value', [VALID, '--evaluation-date']],
    ['an unknown option', [VALID, ...DATE, '--fix']],
    ['an unknown kind', [VALID, ...DATE, '--kind', 'skill']],
    ['no files', DATE],
  ])('exits 2 for %s', (_, args) => {
    const { status, output } = validate(...args);
    expect(status).toBe(2);
    expect(output).toEqual({
      tool: 'patstack validate',
      error: { code: 'usage', message: expect.any(String) as string },
    });
  });

  it.each(['--evaluation-date', '--kind', '--repo-root', '--user-root', '--manifest'])(
    'refuses %s given twice, and names it',
    (option) => {
      const value = { '--evaluation-date': '2026-12-28', '--kind': 'contract' }[option] ?? tree();
      const base = option === '--evaluation-date' ? [] : DATE;
      const { status, output } = validate(VALID, ...base, option, value, `${option}=${value}`);
      expect(status).toBe(2);
      expect(output.error?.code).toBe('usage');
      expect(output.error?.message).toContain(`${option} is given more than once`);
    },
  );

  it('exits 2 without a word when its output is closed', async () => {
    const child = spawnProcess(process.execPath, [cli, 'validate', INVALID, ...DATE]);
    child.stdout.destroy();
    let stderr = '';
    child.stderr.on('data', (chunk) => (stderr += String(chunk)));
    const status = await new Promise((done) => child.on('close', done));
    expect({ status, stderr }).toEqual({ status: 2, stderr: '' });
  });

  it('accepts 29 February of a leap year only', () => {
    expect(validate(VALID, '--evaluation-date', '2028-02-29').status).toBe(0);
    expect(validate(VALID, '--evaluation-date', '2027-02-29').status).toBe(2);
  });

  it.each([[[]], [['check', VALID, ...DATE]]])('shows the usage line for %j', (args) => {
    const { status, output } = spawn(args);
    expect(status).toBe(2);
    expect(output.error?.code).toBe('usage');
    expect(output.error?.message).toContain('patstack validate <file>...');
  });

  it.each([
    ['a directory', fixturesDir],
    ['a missing file', join(fixturesDir, 'missing.md')],
  ])('names %s', (_, path) => {
    const { status, output } = validate(VALID, path, ...DATE);
    expect(status).toBe(2);
    expect(output.error?.code).toBe('usage');
    expect(output.error?.message).toContain(path);
    expect(output.documents).toBeUndefined();
  });

  it('refuses a file that does not say what it is, never skipping it', () => {
    const readme = join(repoDir, 'README.md');
    const { status, output } = validate(readme, VALID, ...DATE);
    expect(status).toBe(2);
    expect(output.error?.code).toBe('unknown-kind');
    expect(output.error?.message).toContain('README.md');
    expect(output.documents).toBeUndefined();
  });

  it('takes --kind for such a file', () => {
    expect(validate(NO_TAG, ...DATE)).toMatchObject({
      status: 2,
      output: { error: { code: 'unknown-kind' } },
    });
    expect(validate(NO_TAG, ...DATE, '--kind', 'contract').status).toBe(1);
  });

  it('says that it does not handle another kind', () => {
    const dir = tree({ 'x.yaml': 'patstack: scenario/0.1\n' });
    const { status, output } = validate(join(dir, 'x.yaml'), ...DATE);
    expect(status).toBe(2);
    expect(output.error?.code).toBe('unsupported-kind');
    expect(output.error?.message).toContain('"scenario"');
  });

  it('names every file it cannot take', () => {
    const missing = join(fixturesDir, 'missing.md');
    const other = join(tree({ 'x.yaml': 'patstack: scenario/0.1\n' }), 'x.yaml');
    const { output } = validate(NO_TAG, VALID, other, missing, ...DATE);
    for (const path of [NO_TAG, other, missing]) {
      expect(output.error?.message).toContain(path);
    }
  });

  it('lets --kind overrule the tag', () => {
    const { status, output } = validate(VALID, ...DATE, '--kind', 'baseline');
    expect(status).toBe(1);
    expect(output.documents?.[0]).toMatchObject({ kind: 'baseline', schema_valid: false });
    expect(failing(output)).toContain('CHK-020');
    const chk020 = output.documents?.[0]?.checks.find((c) => c.check === 'CHK-020');
    expect(chk020?.violations.map((v) => v.assertion)).toContain('schema');
  });

  it.each([
    ['contract', 'REVIEW.md', 'CHK-020'],
    ['skill-manifest', 'patstack.yaml', 'CHK-002'],
    ['decision-record', 'record.yaml', 'CHK-025'],
    ['decision-record', 'record.md', 'CHK-025'],
  ])('reports bytes that are not UTF-8 in a %s named %s', (kind, name, check) => {
    const dir = tree();
    const path = join(dir, name);
    // Latin-1 writes the one byte 0xFF, which no UTF-8 text holds.
    writeFileSync(path, '\u00ff', 'latin1');
    const { status, output } = validate(path, '--kind', kind, ...DATE);
    expect(status).toBe(1);
    expect(output.documents?.[0]?.schema_valid).toBe(false);
    expect(failing(output)).toContain(check);
  });

  it.each([
    ['null without YAML violations', 'patstack: skill-manifest/0.2\n', null],
    ['false with one', 'patstack: skill-manifest/0.2\nx-a: &a 1\n', false],
  ])('gives a schema_valid of %s for another core version', (_, text, expected) => {
    const dir = tree({ 'patstack.yaml': text });
    const { output } = validate(join(dir, 'patstack.yaml'), ...DATE);
    expect(output.documents?.[0]?.schema_valid).toBe(expected);
  });

  it.each(['.MD', '.markdown', '.Markdown'])(
    'reads a record named *%s by its front matter',
    (ext) => {
      const source = readFileSync(join(repoDir, 'docs/adr/0001-licence.md'), 'utf8');
      const dir = tree({ [`record${ext}`]: source });
      const { status, output } = validate(join(dir, `record${ext}`), ...DATE);
      expect(status).toBe(0);
      expect(output.documents?.[0]?.kind).toBe('decision-record');
    },
  );

  it('shows what is wrong with a broken baseline, and compares nothing with it', () => {
    const user = tree({
      'profiles/organization/acme/REVIEW.md': baseline('acme', '- [SEC-1] MUST: x'),
    });
    const broken = join(user, 'profiles/organization/acme/REVIEW.md');
    const own = validate(broken, '--user-root', user, ...DATE);
    expect(own.status).toBe(1);
    expect(own.output.documents?.[0]?.source).toBe('org/acme:REVIEW.md');
    expect(failing(own.output)).toEqual(['CHK-023']);

    const repo = tree({ 'REVIEW.md': contract() });
    const other = validate(join(repo, 'REVIEW.md'), '--user-root', user, ...DATE);
    expect(other.status).toBe(2);
    expect(other.output.error?.code).toBe('invalid-baseline');
    expect(other.output.error?.message).toContain('CHK-023');
  });

  it('validates a broken baseline that is tagged a contract', () => {
    const user = tree({ 'profiles/organization/acme/REVIEW.md': contract('- [SEC-1] MUST: x') });
    const broken = join(user, 'profiles/organization/acme/REVIEW.md');
    const { status, output } = validate(broken, '--user-root', user, ...DATE);
    expect(status).toBe(1);
    expect(failing(output)).toEqual(['CHK-021', 'CHK-023']);
  });

  // Permissions do not bind the superuser.
  it.skipIf(process.getuid?.() === 0)('names a directory that cannot be listed', () => {
    const user = tree({ 'profiles/organization/acme/REVIEW.md': '' });
    const level = join(user, 'profiles/organization');
    chmodSync(level, 0o000);
    try {
      const { status, output } = validate(VALID, '--user-root', user, ...DATE);
      expect(status).toBe(2);
      expect(output.error?.code).toBe('usage');
      expect(output.error?.message).toContain('profiles/organization');
    } finally {
      chmodSync(level, 0o700);
    }
  });

  const COPIED = join(fixturesDir, 'invalid/contract/010-copied-mandatory.md');

  it('fails a copied mandatory rule against its context', () => {
    const user = join(fixturesDir, 'context/org-acme-eng/user');
    const { status, output } = validate(COPIED, '--user-root', user, ...DATE);
    expect(status).toBe(1);
    expect(failing(output)).toEqual(['CHK-030']);
  });

  it('does not pass a comparison with no organization baseline', () => {
    const { status, output } = validate(COPIED, '--user-root', tree(), ...DATE);
    expect(status).toBe(0);
    const found = output.documents?.[0]?.checks.find((c) => c.check === 'CHK-030');
    expect(found?.status).toBe('not-applicable');
  });

  it('stops at a baseline outside every profile directory', () => {
    const user = tree({ 'profiles/organization/REVIEW.md': baseline('acme') });
    const { status, output } = validate(COPIED, '--user-root', user, ...DATE);
    expect(status).toBe(2);
    expect(output.error?.code).toBe('invalid-baseline');
    expect(output.error?.message).toContain('user:profiles/organization/REVIEW.md');
  });

  it('gives the same output from another working directory', () => {
    const args = ['validate', VALID, INVALID, ...DATE];
    expect(spawn(args, '/').stdout).toBe(spawn(args).stdout);
  });

  it('gives byte-identical output for the same command', () => {
    expect(validate(INVALID, ...DATE).stdout).toBe(validate(INVALID, ...DATE).stdout);
  });

  it('exits 2 with code internal when the tool itself fails', () => {
    // A copy with no schemas beside it cannot load them.
    const dir = tree();
    cpSync(join(toolsDir, 'src'), join(dir, 'tools/src'), { recursive: true });
    const { status, output } = spawn(
      ['validate', VALID, ...DATE],
      dir,
      join(dir, 'tools/src/cli.ts'),
    );
    expect(status).toBe(2);
    expect(output.error?.code).toBe('internal');
  });

  it('is executable', () => {
    expect(readFileSync(cli, 'utf8').startsWith('#!/usr/bin/env node\n')).toBe(true);
    expect(statSync(cli).mode & 0o111).not.toBe(0);
  });
});

describe('patstack validate, for a run report', () => {
  const REFUSED = join(fixturesDir, 'invalid/run-report/006-asked-resolved-topic.json');
  const report = readFileSync(RUN_REPORT, 'utf8');
  const written = (text: string, name = 'report.json') => join(tree({ [name]: text }), name);

  it('exits 0 for a valid one', () => {
    const { status, output } = validate(RUN_REPORT, '--manifest', MANIFEST, ...DATE);
    expect(status).toBe(0);
    expect(output.documents?.[0]).toMatchObject({ kind: 'run-report', schema_valid: true });
    expect(output.documents?.[0]?.checks).toHaveLength(14);
    expect(output.not_implemented).toEqual([]);
    expect(result(output, 'CHK-041')?.not_checked).toEqual([]);
  });

  it('exits 1 for one that contradicts itself', () => {
    const { status, output } = validate(REFUSED, '--manifest', MANIFEST, ...DATE);
    expect(status).toBe(1);
    expect(failing(output)).toEqual(['CHK-042']);
  });

  it('exits 1 for one of another core version, which it cannot judge', () => {
    const other = written(report.replace('run-report/0.1', 'run-report/0.2'));
    const { status, output } = validate(other, '--manifest', MANIFEST, ...DATE);
    expect(status).toBe(1);
    expect(output.documents?.[0]?.schema_valid).toBeNull();
    expect(failing(output)).toEqual(['CHK-053']);
  });

  it('says what it cannot check without a manifest', () => {
    const { status, output } = validate(RUN_REPORT, ...DATE, '--kind', 'run-report');
    expect(status).toBe(0);
    const gaps = ['CHK-041', 'CHK-047', 'CHK-048'].map((id) => result(output, id)?.not_checked);
    expect(gaps).toEqual([['mode-table'], ['declared-checks'], ['declared-effects']]);
  });

  it.each([
    ['a trailing comma', report.replace(/\}\s*$/, ',}'), report.trimEnd().split('\n').length],
    ['a key without quotes', report.replace('"mode"', 'mode'), 11],
    ['a comment', report.replace('{', '{ # x'), 1],
    ['a key given twice', report.replace('"mode"', '"interactive": false, "mode"'), 11],
  ])('reports %s, which YAML would accept or hide, with its line', (_, text, line) => {
    const { status, output } = validate(written(text), '--manifest', MANIFEST, ...DATE);
    expect(status).toBe(1);
    expect(output.documents?.[0]).toMatchObject({ kind: 'run-report', schema_valid: false });
    const [first] = result(output, 'CHK-053')?.violations ?? [];
    expect(first).toMatchObject({ assertion: 'schema', line });
  });

  it('reports a file that is not JSON at all', () => {
    const { status, output } = validate(written(''), '--kind', 'run-report', ...DATE);
    expect(status).toBe(1);
    expect(failing(output)).toEqual(['CHK-053']);
  });

  it('refuses a manifest that cannot be read', () => {
    const missing = join(fixturesDir, 'missing.yaml');
    const { status, output } = validate(RUN_REPORT, '--manifest', missing, ...DATE);
    expect(status).toBe(2);
    expect(output.error?.code).toBe('usage');
    expect(output.error?.message).toContain(missing);
  });

  it('refuses an invalid manifest, and says which checks it fails', () => {
    const invalid = join(fixturesDir, 'invalid/skill-manifest/003-patstack-tag-number.yaml');
    const { status, output } = validate(RUN_REPORT, '--manifest', invalid, ...DATE);
    expect(status).toBe(2);
    expect(output.error?.code).toBe('invalid-manifest');
    expect(output.error?.message).toContain('CHK-002');
  });

  it('refuses the manifest of another skill or version, naming every report', () => {
    const skill = written(report.replace('"id": "code-review"', '"id": "code-audit"'));
    const version = written(report.replace('"version": "0.1.0"', '"version": "0.2.0"'));
    const { status, output } = validate(
      skill,
      version,
      RUN_REPORT,
      '--manifest',
      MANIFEST,
      ...DATE,
    );
    expect(status).toBe(2);
    expect(output.error?.code).toBe('manifest-mismatch');
    for (const part of [skill, 'code-audit', version, '0.2.0']) {
      expect(output.error?.message).toContain(part);
    }
    expect(output.error?.message).not.toContain(RUN_REPORT);
  });

  it('checks a report that does not name its skill', () => {
    const unnamed = written(report.replace('"skill"', '"x-skill"'));
    const { status, output } = validate(unnamed, '--manifest', MANIFEST, ...DATE);
    expect(status).toBe(1);
    expect(failing(output)).toEqual(['CHK-053']);
  });
});

describe('patstack discover', () => {
  interface Discovered extends Output {
    stage: { status: string };
    mode: string;
  }
  const ON = ['--evaluation-date', WORLD_DATE];

  function start(command: string, args: string[], env: NodeJS.ProcessEnv, cwd: string) {
    const { status, stdout, stderr } = spawnSync(command, args, { cwd, env, encoding: 'utf8' });
    expect(stderr).toBe('');
    return { status, stdout, output: JSON.parse(stdout) as Discovered };
  }
  /** Runs the command in the repository of a world, as an agent does. */
  const discover = ({ repo, env }: World, args: string[], extra: NodeJS.ProcessEnv = {}) =>
    start(process.execPath, [cli, 'discover', ...args], { ...env, ...extra }, repo);

  /** The path, size and time of everything under the directories. */
  const snapshot = (...roots: string[]): string[] =>
    roots.flatMap((root) =>
      ['', ...readdirSync(root, { recursive: true, encoding: 'utf8' })].map((path) => {
        const { size, mtimeMs } = lstatSync(join(root, path));
        return [root, path, size, mtimeMs].join(' ');
      }),
    );

  it('answers in JSON, and exits 0 for a run that can go on', () => {
    const made = world({ repo: {} });
    const { status, stdout, output } = discover(made, ['--skill', made.skill, ...ON]);
    expect(status).toBe(0);
    expect(Object.keys(output).slice(0, 3)).toEqual(['tool', 'core', 'evaluation_date']);
    expect(output).toEqual({
      tool: 'patstack discover',
      core: '0.1',
      evaluation_date: WORLD_DATE,
      ...made.run(),
    });
    expect(stdout).toBe(`${JSON.stringify(output, null, 2)}\n`);
  });

  it('exits 1 for a run that is blocked or failed', () => {
    const made = world({ user: { 'profiles/organization/acme/REVIEW.md': 'x' } });
    const args = ['--skill', made.skill, ...ON];
    const blocked = discover(made, args);
    expect(blocked.status).toBe(1);
    expect(blocked.output.stage.status).toBe('blocked');

    const failed = discover(made, args, { PATSTACK_INTERACTIVE: 'maybe' });
    expect(failed.status).toBe(1);
    expect(failed.output.stage.status).toBe('failed');
  });

  it('takes --repo, relative paths, and options before the command', () => {
    const made = world({ repo: { 'sub/file': 'x' } });
    const at = (cwd: string, args: string[]) => start(process.execPath, args, made.env, cwd);
    const expected = discover(made, ['--skill', made.skill, ...ON]).stdout;
    const parent = join(made.skill, '..');
    const args = ['--skill', 'code-review', '--repo', join(made.repo, 'sub'), ...ON];
    expect(at(parent, [cli, 'discover', ...args]).stdout).toBe(expected);
    expect(at(parent, [cli, ...args, 'discover']).stdout).toBe(expected);
    // The system follows the link before it goes up.
    const elsewhere = tree();
    link(join(made.repo, 'sub'), elsewhere, 'link');
    const up = [cli, 'discover', '--skill', made.skill, '--repo', 'link/..', ...ON];
    expect(at(elsewhere, up).stdout).toBe(expected);
    write(elsewhere, { 'patstack.yaml': 'a decoy', 'SKILL.md': 'a decoy' });
    link(join(made.skill, 'references'), elsewhere, 'in-skill');
    const upSkill = [cli, 'discover', '--skill', 'in-skill/..', '--repo', made.repo, ...ON];
    expect(at(elsewhere, upSkill).stdout).toBe(expected);
    // The id of a skill without a manifest is the name of its directory.
    rmSync(join(made.skill, 'patstack.yaml'));
    const { output } = at(made.skill, [cli, 'discover', '--skill', '.', ...ON]);
    expect(JSON.stringify(output)).toContain('skill/code-review:patstack.yaml');
  });

  it.each<[string, (skill: string, repo: string) => string[], string]>([
    ['no skill', () => ON, '--skill is required'],
    ['no date', (skill) => ['--skill', skill], '--evaluation-date is required'],
    [
      'an impossible date',
      (skill) => ['--skill', skill, '--evaluation-date', '2026-02-30'],
      'is not a date',
    ],
    ['a loose argument', (skill) => ['--skill', skill, ...ON, 'extra'], '"extra"'],
    ['an unknown option', (skill) => ['--skill', skill, ...ON, '--kind', 'contract'], '--kind'],
    [
      'an option given twice',
      (skill) => ['--skill', skill, '--skill', skill, ...ON],
      '--skill is given more than once',
    ],
    ['an empty skill', () => ['--skill', '', ...ON], 'is not a directory'],
    [
      'an empty repository',
      (skill) => ['--skill', skill, '--repo', '', ...ON],
      'is not a directory',
    ],
    ['an absent skill', (skill) => ['--skill', join(skill, 'missing'), ...ON], 'missing'],
    ['a file as skill', (skill) => ['--skill', join(skill, 'SKILL.md'), ...ON], 'SKILL.md'],
    [
      'an absent repository',
      (skill, repo) => ['--skill', skill, '--repo', join(repo, 'missing'), ...ON],
      'missing',
    ],
    [
      'a file as repository',
      (skill, repo) => ['--skill', skill, '--repo', join(repo, 'file'), ...ON],
      'file',
    ],
  ])('exits 2 for wrong usage: %s', (_, args, message) => {
    const made = world();
    write(made.repo, { file: 'x' });
    const { status, output } = discover(made, args(made.skill, made.repo));
    expect(status).toBe(2);
    expect(output).toEqual({
      tool: 'patstack discover',
      error: { code: 'usage', message: expect.stringContaining(message) as string },
    });
  });

  it('shows the usage with a usage error', () => {
    const { output } = discover(world(), ON);
    expect(output.error?.message).toContain('usage: patstack discover --skill <dir>');
  });

  it('refuses to judge a repository that holds its own code', () => {
    const made = world();
    // Before anything of the run is read: this one would fail.
    const extra = { PATSTACK_INTERACTIVE: 'maybe' };
    for (const repo of [repoDir, toolsDir]) {
      const args = ['--skill', made.skill, '--repo', repo, ...ON];
      const { status, output } = discover(made, args, extra);
      expect(status).toBe(2);
      expect(output.tool).toBe('patstack discover');
      expect(output.error?.code).toBe('tool-in-repository');
    }
  });

  it('starts from the launcher of the README, whatever "node" is first on PATH', () => {
    const made = world({ repo: {}, user: {} });
    const planted = tree();
    const trace = join(planted, 'trace');
    const bin = join(made.user, 'bin');
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(planted, 'node'), `#!/bin/sh\necho ran >> '${trace}'\n`);
    // The block of the README that writes the launcher, for the user root and the code of this test.
    const readme = readFileSync(join(toolsDir, 'README.md'), 'utf8').replace(/^ {3}/gm, '');
    const block = /^cat > "\$root\/bin\/patstack"[^]*?(?=^```)/m.exec(readme)?.[0] ?? '';
    const lib = join(made.user, 'lib');
    mkdirSync(lib);
    symlinkSync(repoDir, join(lib, 'patstack'));
    spawnSync('/bin/sh', ['-c', block], {
      env: { root: made.user, PATH: [dirname(process.execPath), '/bin'].join(delimiter) },
    });
    chmodSync(join(planted, 'node'), 0o755);

    const env = { ...made.env, PATH: [planted, made.env['PATH']].join(delimiter) };
    const args = ['discover', '--skill', made.skill, ...ON];
    const { status, output } = start(join(bin, 'patstack'), args, env, made.repo);
    expect(status).toBe(0);
    expect(output.stage.status).toBe('completed');
    expect(existsSync(trace)).toBe(false);
    // The trap works.
    spawnSync('node', [], { env });
    expect(existsSync(trace)).toBe(true);
  });

  it('writes nothing', () => {
    const made = world({
      user: { 'REVIEW.md': contract(), 'profiles/organization/acme/REVIEW.md': baseline('acme') },
      repo: { 'REVIEW.md': contract() },
      working: { 'REVIEW.md': contract('- [REV-001] MUST: x') },
    });
    const roots = [made.skill, made.user, made.repo];
    const before = snapshot(...roots);
    expect(discover(made, ['--skill', made.skill, ...ON]).status).toBe(0);
    expect(snapshot(...roots)).toEqual(before);
  });

  it('is named in an error of a tool that cannot load', () => {
    const dir = tree();
    cpSync(join(toolsDir, 'src'), join(dir, 'tools/src'), { recursive: true });
    const script = join(dir, 'tools/src/cli.ts');
    const { status, output } = spawn(['discover', ...ON], dir, script);
    expect(status).toBe(2);
    expect(output).toMatchObject({ tool: 'patstack discover', error: { code: 'internal' } });
  });
});
