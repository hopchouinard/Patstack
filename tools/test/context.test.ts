import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { readRunContext, type Machine } from '../src/context.ts';
import { link, toolError, tree } from './tree.ts';

const HOME = '/home/jane';

const machine = (env: NodeJS.ProcessEnv, platform = process.platform): Machine => ({
  env,
  platform,
  home: HOME,
});

const MAIN = 'refs/remotes/origin/main';
const resolves = (ref: string): boolean => ref === MAIN;

const context = (env: NodeJS.ProcessEnv, platform?: NodeJS.Platform) => {
  const read = readRunContext(machine(env, platform), resolves);
  expect(read.failures).toEqual([]);
  return read.context;
};

const failures = (env: NodeJS.ProcessEnv): string[] => {
  const read = readRunContext(machine(env), resolves);
  expect(read.context === null).toBe(read.failures.length > 0);
  return read.failures;
};

const VARIABLES = [
  'PATSTACK_HOME',
  'PATSTACK_INTERACTIVE',
  'PATSTACK_EVALUATION_DATE',
  'PATSTACK_BASE_REF',
  'PATSTACK_RUN_REPORT',
  'PATSTACK_OPERATOR',
  'PATSTACK_ASSUME_RECOMMENDED',
  'PATSTACK_ALLOW_REPO_COMMANDS',
];
// A malformed base revision is no failure of the run context but the end of the tool.
const OTHERS = VARIABLES.filter((name) => name !== 'PATSTACK_BASE_REF');

describe('readRunContext', () => {
  it('takes every default', () => {
    expect(context({}, 'linux')).toEqual({
      userRoot: '/home/jane/.config/patstack',
      interactive: true,
      assumeRecommended: false,
      allowRepoCommands: false,
      evaluationDate: null,
      baseRef: null,
      runReport: null,
      operator: null,
    });
  });

  it('finds the default user root', () => {
    const root = (env: NodeJS.ProcessEnv, platform: NodeJS.Platform) =>
      context(env, platform)?.userRoot;
    expect(root({ XDG_CONFIG_HOME: '/x' }, 'linux')).toBe('/x/patstack');
    expect(root({ XDG_CONFIG_HOME: '' }, 'linux')).toBe('/home/jane/.config/patstack');
    expect(root({ XDG_CONFIG_HOME: 'x' }, 'darwin')).toBe('/home/jane/.config/patstack');
    expect(root({ APPDATA: 'C:\\Users\\jane\\AppData' }, 'win32')).toBe(
      'C:\\Users\\jane\\AppData\\patstack',
    );
    expect(root({ XDG_CONFIG_HOME: 'D:\\x', APPDATA: 'C:\\a' }, 'win32')).toBe('D:\\x\\patstack');
    expect(
      readRunContext({ env: {}, platform: 'win32', home: 'C:\\Users\\jane' }, resolves).context
        ?.userRoot,
    ).toBe('C:\\Users\\jane\\AppData\\Roaming\\patstack');
  });

  it('takes every value that is set', () => {
    const dir = tree();
    const report = join(dir, 'report.json');
    expect(
      context({
        PATSTACK_HOME: dir,
        PATSTACK_INTERACTIVE: '0',
        PATSTACK_EVALUATION_DATE: '2028-02-29',
        PATSTACK_BASE_REF: MAIN,
        PATSTACK_RUN_REPORT: report,
        PATSTACK_OPERATOR: 'Jane Doe',
        PATSTACK_ASSUME_RECOMMENDED: '1',
        PATSTACK_ALLOW_REPO_COMMANDS: '1',
      }),
    ).toEqual({
      userRoot: dir,
      interactive: false,
      assumeRecommended: true,
      allowRepoCommands: true,
      evaluationDate: '2028-02-29',
      baseRef: MAIN,
      runReport: report,
      operator: 'Jane Doe',
    });
  });

  it('takes a user root that is absent, or a link to a directory or to nothing', () => {
    const dir = tree({ 'real/file': '' });
    link('real', dir, 'to-directory');
    link('nowhere', dir, 'dead');
    for (const name of ['absent', 'to-directory', 'dead']) {
      expect(context({ PATSTACK_HOME: join(dir, name) })?.userRoot).toBe(join(dir, name));
    }
  });

  it('rejects', () => {
    const dir = tree({ file: '' });
    link('file', dir, 'to-file');
    const cases: [string, string][] = [
      ['PATSTACK_HOME', 'relative'],
      ['PATSTACK_HOME', join(dir, 'file')],
      ['PATSTACK_HOME', join(dir, 'to-file')],
      ['PATSTACK_INTERACTIVE', 'yes'],
      ['PATSTACK_ASSUME_RECOMMENDED', 'yes'],
      ['PATSTACK_ALLOW_REPO_COMMANDS', 'yes'],
      ['PATSTACK_EVALUATION_DATE', '2026-02-30'],
      ['PATSTACK_EVALUATION_DATE', '2026-2-3'],
      ['PATSTACK_BASE_REF', 'refs/heads/gone'],
      ['PATSTACK_BASE_REF', '0'.repeat(40)],
      ['PATSTACK_RUN_REPORT', 'report.json'],
      ['PATSTACK_RUN_REPORT', join(dir, 'missing', 'report.json')],
      ['PATSTACK_RUN_REPORT', join(dir, 'file', 'report.json')],
      ['PATSTACK_RUN_REPORT', dir],
      ['PATSTACK_RUN_REPORT', `${join(dir, 'report')}/`],
      ['PATSTACK_OPERATOR', 'Jane\nDoe'],
      ['PATSTACK_OPERATOR', 'Jane\rDoe'],
      ...OTHERS.map((name): [string, string] => [name, '']),
    ];
    for (const [name, value] of cases) {
      expect(failures({ [name]: value }), `${name}=${JSON.stringify(value)}`).toEqual([
        expect.stringMatching(new RegExp(`^${name}: .`, 'u')),
      ]);
    }
  });

  it('takes HEAD, a full id or a full ref name as the base revision', () => {
    const accepted = [
      'HEAD',
      'a1'.repeat(20),
      'A1'.repeat(32),
      MAIN,
      'refs/heads/\u00e9t\u00e9@v1.0',
    ];
    for (const value of accepted) {
      const { context } = readRunContext(machine({ PATSTACK_BASE_REF: value }), () => true);
      expect(context?.baseRef).toBe(value);
    }
  });

  it('stops at any other base revision, without asking about it or repeating it', () => {
    const id = 'a1'.repeat(20);
    const suffixes = [
      '~1',
      '^',
      '^{commit}',
      '@{1}',
      ':path',
      '..HEAD',
      '\u2028..HEAD',
      '\u2029@{1}',
      ' ',
      '\n',
    ];
    const values = [
      ...['', 'main', 'origin/main', 'head', 'FETCH_HEAD', '@', '--all', '^HEAD', ' HEAD'],
      ...[id.slice(1), `${id}0`, 'g'.repeat(40), 'refs', 'refs/', 'Refs/heads/main', 'sk-secret'],
      ...['HEAD', id, MAIN].flatMap((name) => suffixes.map((suffix) => name + suffix)),
    ];
    for (const value of values) {
      const asked = () => {
        throw new Error('asked');
      };
      const error = toolError(() => readRunContext(machine({ PATSTACK_BASE_REF: value }), asked));
      expect(error.code, JSON.stringify(value)).toBe('git-failed');
      // One message for all of them, so no value is in it.
      expect(error.message).toBe(
        'PATSTACK_BASE_REF has to be HEAD, a full commit id, or the full name of a ref, ' +
          'such as refs/remotes/origin/main, with nothing after it',
      );
    }
  });

  it('names every failure at once', () => {
    expect(failures({ PATSTACK_ASSUME_RECOMMENDED: 'yes', PATSTACK_INTERACTIVE: 'no' })).toEqual([
      'PATSTACK_INTERACTIVE: 0 or 1',
      'PATSTACK_ASSUME_RECOMMENDED: 0 or 1',
    ]);
  });

  it('does not repeat a value', () => {
    const env = Object.fromEntries(OTHERS.map((name) => [name, 'sk-secret\n']));
    const found = failures(env);
    expect(found).toHaveLength(OTHERS.length);
    expect(found.join()).not.toContain('secret');
  });

  it('ignores an unknown PATSTACK_ variable', () => {
    expect(context({ PATSTACK_COLOUR: '' }, 'linux')).toEqual(context({}, 'linux'));
  });
});
