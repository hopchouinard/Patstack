// What a run reads from Git (core/KNOWLEDGE-RESOLUTION.md section 6). The only module that starts
// it. The repository is untrusted: nothing in it may choose which program runs (PS-EXE-012).

import { spawnSync } from 'node:child_process';
import { accessSync, constants, lstatSync, realpathSync, statSync } from 'node:fs';
import { delimiter, dirname, isAbsolute, join } from 'node:path';
import { ToolError } from './errors.ts';
import { inside } from './location.ts';

export interface Repository {
  root: string; // real path; the given directory without version control
  versioned: boolean;
  resolve(ref: string): string | null; // the commit
  hasRemote(): boolean;
  rootFile(commit: string, name: string): Uint8Array | null; // null: no such file there
  userName(): string | null;
}

export interface TrustedRevision {
  basis: 'base-ref' | 'origin-head' | 'head' | 'working-tree' | 'none';
  commit: string | null;
}

const ALWAYS = [
  '--no-pager',
  '--no-optional-locks',
  '-c',
  'core.fsmonitor=false',
  '-c',
  'core.hooksPath=/dev/null',
];
const SHOW = ['show', '--no-textconv', '--no-ext-diff', '--no-color', '--no-show-signature'];
const MAX_OUTPUT = 64 * 1024 * 1024;

/** The nearest directory at or above `dir` that holds version-control metadata. */
function holder(dir: string): string | null {
  for (let at = dir; ; at = dirname(at)) {
    if (lstatSync(join(at, '.git'), { throwIfNoEntry: false })) return at;
    if (dirname(at) === at) return null;
  }
}

function isProgram(file: string): boolean {
  try {
    accessSync(file, constants.X_OK);
    return statSync(file).isFile();
  } catch {
    return false;
  }
}

/** The first `git` on `PATH`, refused when it or what it links to is in the repository. */
function findGit(path: string, repo: string): string {
  // A relative entry would be read against a directory the repository may control.
  const found = path
    .split(delimiter)
    .filter((entry) => isAbsolute(entry))
    .map((entry) => join(entry, 'git'))
    .find(isProgram);
  if (found === undefined) throw new ToolError('git-missing', 'there is no git on PATH');
  // As found, with the directories above it resolved so that the two can be compared.
  const listed = join(realpathSync.native(dirname(found)), 'git');
  const real = realpathSync.native(found);
  if (inside(repo, listed) || inside(repo, real)) {
    throw new ToolError('untrusted-git', `"${found}" leads into the repository "${repo}"`);
  }
  return real;
}

function unversioned(dir: string): Repository {
  return {
    root: dir,
    versioned: false,
    resolve: () => null,
    hasRemote: () => false,
    rootFile: () => null,
    userName: () => null,
  };
}

export function openRepository(dir: string, env: NodeJS.ProcessEnv): Repository {
  const start = realpathSync.native(dir);
  const root = holder(start);
  if (root === null) return unversioned(start);

  const program = findGit(env['PATH'] ?? '', root);
  const clean = {
    // An inherited GIT_DIR and its kind would have Git read something else.
    ...Object.fromEntries(Object.entries(env).filter(([name]) => !name.startsWith('GIT_'))),
    // A partial clone would otherwise fetch, with a program its configuration names.
    GIT_NO_LAZY_FETCH: '1',
  };

  /** The output of a read, or `null` for the exit status that is an answer: "no". */
  function read(args: string[], no?: number): Buffer | null {
    const { status, stdout, stderr, error } = spawnSync(program, [...ALWAYS, ...args], {
      cwd: root ?? start,
      env: clean,
      stdio: ['ignore', 'pipe', 'pipe'],
      maxBuffer: MAX_OUTPUT,
    });
    if (error === undefined && status === 0) return stdout;
    if (error === undefined && status === no) return null;
    const why = error?.message ?? stderr.toString().trim();
    throw new ToolError('git-failed', `git ${args.join(' ')} failed: ${why}`);
  }

  const line = (output: Buffer): string => output.toString().replace(/\n$/u, '');

  function verify(name: string): string | null {
    const output = read(['rev-parse', '--verify', '--quiet', '--end-of-options', name], 1);
    return output && line(output);
  }

  // Git may find another repository than the one whose .git is here, or be told by its
  // configuration that the working tree is elsewhere. Neither says anything about this one.
  const top = line(read(['rev-parse', '--show-toplevel']) ?? Buffer.alloc(0));
  if (realpathSync.native(top) !== root) {
    throw new ToolError('git-failed', `git reads "${top}", not the repository at "${root}"`);
  }

  return {
    root,
    versioned: true,

    resolve(ref) {
      const commit = verify(`${ref}^{commit}`);
      if (commit !== null) return commit;
      // Git also answers "no" for a commit it cannot read: the ref then names an object that
      // is not there, which is a failed read and not a revision that does not resolve.
      const object = verify(ref);
      if (object === null || object === ref.toLowerCase()) return null;
      if (verify(`${object}^{object}`) !== null) return null;
      throw new ToolError('git-failed', `"${ref}" names "${object}", which cannot be read`);
    },

    hasRemote: () => read(['rev-parse', '--remotes'])?.length !== 0,

    rootFile(commit, name) {
      // The listing first: `rev-parse <commit>:<path>` also says "missing" when the objects
      // are not there. A header and a blank line come before the names.
      const listing = read([...SHOW, `${commit}:`]);
      const names = listing?.toString().split('\n').slice(2) ?? [];
      return names.includes(name) ? read([...SHOW, `${commit}:${name}`]) : null;
    },

    userName() {
      const output = read(['config', 'user.name'], 1);
      return (output && line(output)) || null;
    },
  };
}

/** Which commit holds the reviewed state of the repository (PS-KNR-011). */
export function trustedRevision(repo: Repository, baseRef: string | null): TrustedRevision {
  if (!repo.versioned) return { basis: 'working-tree', commit: null };
  const [basis, ref] =
    baseRef !== null
      ? (['base-ref', baseRef] as const)
      : repo.hasRemote()
        ? (['origin-head', 'refs/remotes/origin/HEAD'] as const)
        : (['head', 'HEAD'] as const);
  const commit = repo.resolve(ref);
  return commit === null ? { basis: 'none', commit } : { basis, commit };
}
