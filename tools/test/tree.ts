import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach } from 'vitest';
import { ToolError } from '../src/errors.ts';

const made: string[] = [];

afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A fresh temporary directory holding the given files, removed after the test. */
export function tree(files: Record<string, string> = {}): string {
  const root = mkdtempSync(join(tmpdir(), 'patstack-'));
  made.push(root);
  write(root, files);
  return root;
}

/** Writes files under `root`, with the directories above them. */
export function write(root: string, files: Record<string, string>): void {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
}

/** A symbolic link at `path` under `root`, with the directories above it. */
export function link(target: string, root: string, path: string): void {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  symlinkSync(target, join(root, path));
}

/** Runs Git with a fixed identity and without the user's configuration. */
export function git(root: string, ...args: string[]): string {
  // Also without an inherited GIT_DIR, which would point a test at a real repository.
  const inherited = Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_'));
  return execFileSync('git', args, {
    cwd: root,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...Object.fromEntries(inherited),
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_AUTHOR_NAME: 'Jane Doe',
      GIT_AUTHOR_EMAIL: 'jane@example.com',
      GIT_COMMITTER_NAME: 'Jane Doe',
      GIT_COMMITTER_EMAIL: 'jane@example.com',
    },
  });
}

/** A tree that is a repository with one commit on `main`. */
export function repository(files: Record<string, string> = {}): string {
  const root = tree(files);
  git(root, 'init', '--quiet', '--initial-branch=main');
  git(root, 'add', '--all');
  git(root, 'commit', '--quiet', '--allow-empty', '--message=first');
  return root;
}

/** A ref that is only in packed-refs, where a name can differ from another by letter case alone. */
export function packedRef(root: string, name: string, commit: string): void {
  git(root, 'pack-refs', '--all');
  const file = join(root, '.git', 'packed-refs');
  // Without the header, which promises an order, and the peeled values it announces.
  const lines = readFileSync(file, 'utf8')
    .split('\n')
    .filter((line) => /^[0-9a-f]/u.test(line));
  writeFileSync(file, [...lines, `${commit} ${name}`, ''].join('\n'));
}

export function toolError(run: () => unknown): ToolError {
  try {
    run();
  } catch (error) {
    if (error instanceof ToolError) return error;
    throw error;
  }
  throw new Error('no ToolError was thrown');
}

export const document = (front: string[], rules = '', decisions = ''): string =>
  ['---', ...front, '---', '## Applicability', '## Rules', rules, '## Decisions', decisions].join(
    '\n',
  );

export const contract = (rules = '', decisions = ''): string =>
  document(['patstack: contract/0.1', 'contract: review', 'status: proposed'], rules, decisions);

export const baseline = (profile: string, rules = '', decisions = ''): string =>
  document(
    ['patstack: baseline/0.1', 'contract: review', `profile: ${profile}`, 'version: 1.0.0'],
    rules,
    decisions,
  );

export const record = (id: string, fields: string[]): string =>
  [
    '```patstack-decision',
    `id: ${id}`,
    'kind: choice',
    'origin: authored',
    'topic: review.style',
    'statement: s',
    'value: v',
    'approved_by: Jane Doe',
    'approved_on: "2026-11-20"',
    ...fields,
    '```',
    '',
  ].join('\n');
