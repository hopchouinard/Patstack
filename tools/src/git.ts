// What a run reads from Git (core/KNOWLEDGE-RESOLUTION.md section 6). The only module that starts
// it. The repository is untrusted: nothing in it may choose which program runs (PS-EXE-012).

import { spawnSync } from 'node:child_process';
import { accessSync, constants, lstatSync, realpathSync, statSync } from 'node:fs';
import { delimiter, dirname, isAbsolute, join } from 'node:path';
import { ToolError } from './errors.ts';
import { ENOUGH_BYTES } from './loading.ts';
import { inside, linksFollowed } from './location.ts';

export interface Repository {
  root: string; // real path; the given directory without version control
  versioned: boolean;
  resolve(ref: string): string | null; // the commit
  hasRemote(): boolean;
  rootFile(commit: string, name: string): Uint8Array | null; // `ENOUGH_BYTES` at most; null: no such file there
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
  // On macOS Git would list two names that differ in how an accent is composed as one.
  '-c',
  'core.precomposeunicode=false',
];
const SHOW = ['show', '--no-textconv', '--no-ext-diff', '--no-color', '--no-show-signature'];
const MAX_OUTPUT = 64 * 1024 * 1024;
const OBJECT_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/iu; // SHA-1 or SHA-256

// What no name of a ref can hold is refused, a suffix such as `~1` and a range included.
const FULL_REF = /^refs\/(?!.*(?:\.\.|@\{))[^\p{Cc} ~^:?*[\\]+$/su;
const ORIGIN_HEAD = 'refs/remotes/origin/HEAD';
// What Git takes for HEAD when the current branch has no commit yet.
const STAND_IN = /^refs\/(?:(?:tags|heads|remotes|remotes\/HEAD)\/)?HEAD$/u;

/** Whether a value can mean one thing only: `HEAD`, a full object id or the full name of a ref. */
export const isFullRevision = (value: string): boolean =>
  value === 'HEAD' || OBJECT_ID.test(value) || FULL_REF.test(value);

/**
 * What a file system could take two names of refs for the same by: it can ignore letter case, the
 * way an accent is composed, and invisible characters. Lower case comes first for the capital
 * sharp s, which has no other upper case; upper case then joins the letters that share one.
 */
const folded = (name: string): string =>
  name
    .replace(/\p{Default_Ignorable_Code_Point}/gu, '')
    .normalize('NFD')
    .toLowerCase()
    .toUpperCase()
    .toLowerCase()
    .normalize('NFD');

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

/** The first `git` on `PATH`, refused when it, or a link on the way to it, is in the repository. */
function findGit(path: string, repo: string): string {
  // A relative entry would be read against a directory the repository may control.
  const found = path
    .split(delimiter)
    .filter((entry) => isAbsolute(entry))
    .map((entry) => join(entry, 'git'))
    .find(isProgram);
  if (found === undefined) throw new ToolError('git-missing', 'there is no git on PATH');
  const real = realpathSync.native(found);
  // A link of the repository decides what runs, also when it leads out again.
  if ([real, ...linksFollowed(found)].some((place) => inside(repo, place))) {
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

/** The root of the repository that `dir` is in, or `dir` itself without version control. */
export function repositoryRoot(dir: string): string {
  const start = realpathSync.native(dir);
  return holder(start) ?? start;
}

/**
 * Stops when another ref could stand in for one of `names`. Where the file system ignores letter
 * case, Git reads the pushed branch `Main` from its file when asked for a `main` that is packed.
 */
function refuseLookalikes(names: string[], refs: string[]): void {
  const isLookalike = (name: string) => {
    const form = folded(name);
    return refs.some((other) => other !== name && folded(other) === form);
  };
  if (!names.some(isLookalike)) return;
  // The value of the variable stays unsaid.
  const message =
    'the ref of the trusted revision has a look-alike: another ref whose name differs only by ' +
    'letter case, or in a way that a file system can ignore. Remove the look-alike, or set ' +
    'PATSTACK_BASE_REF to a full commit id';
  throw new ToolError('git-failed', message);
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
    // Older Git does not know that variable: no transport may be used either.
    GIT_ALLOW_PROTOCOL: '',
    // A ref under refs/replace would have Git show another commit or file than the one asked for.
    GIT_NO_REPLACE_OBJECTS: '1',
  };

  /**
   * The output of a read, or `null` for the exit status that is an answer: "no". With `enough`,
   * Git is stopped after that many bytes.
   */
  const read = (args: string[], no?: number, enough?: number): Buffer | null => {
    const { status, stdout, stderr, error } = spawnSync(program, [...ALWAYS, ...args], {
      cwd: root,
      env: clean,
      stdio: ['ignore', 'pipe', 'pipe'],
      maxBuffer: enough ?? MAX_OUTPUT,
    });
    // Node stops Git for too many error messages as well: only a full output counts.
    const isCut = error !== undefined && 'code' in error && error.code === 'ENOBUFS';
    if (isCut && enough !== undefined && stdout.length >= enough) return stdout.subarray(0, enough);
    if (error === undefined && status === 0) return stdout;
    if (error === undefined && status === no) return null;
    const why = error?.message ?? stderr.toString().trim();
    throw new ToolError('git-failed', `git ${args.join(' ')} failed: ${why}`);
  };

  const line = (output: Buffer): string => output.toString().replace(/\n$/u, '');

  function verify(name: string): string | null {
    const output = read(['rev-parse', '--verify', '--quiet', '--end-of-options', name], 1);
    return output && line(output);
  }

  /** The ref that a symbolic one leads to; any other is its own. */
  function target(ref: string): string {
    // Git would name none beside a tag that is called like the whole ref. The setting makes it
    // take the first match, which is the exact name.
    const first = ['-c', 'core.warnAmbiguousRefs=false'];
    const name = line(
      read([...first, 'rev-parse', '--symbolic-full-name', ref]) ?? Buffer.alloc(0),
    );
    if (name !== '') return name;
    throw new ToolError('git-failed', 'git did not say which ref the trusted revision is');
  }

  // Git may find another repository than the one whose .git is here, or be told by its
  // configuration that the working tree is elsewhere. Neither says anything about this one.
  const top = line(read(['rev-parse', '--show-toplevel']) ?? Buffer.alloc(0));
  let working: string | null = null;
  try {
    working = realpathSync.native(top);
  } catch {
    // A working tree that is not there is not this one.
  }
  if (working !== root) {
    throw new ToolError('git-failed', `git reads "${top}", not the repository at "${root}"`);
  }

  return {
    root,
    versioned: true,

    resolve(ref) {
      // Git takes an id for what it says, whatever refs have its name. HEAD is checked below.
      if (ref !== 'HEAD' && !OBJECT_ID.test(ref)) {
        const refs = read(['rev-parse', '--symbolic', '--all'])?.toString().split('\n') ?? [];
        // Where a full ref is absent or dangling, Git takes a tag or a branch of the same name
        // instead. The listing has the exact name.
        if (!ref.startsWith('refs/') || !refs.includes(ref)) return null;
        const leadsTo = target(ref);
        // Git makes origin/HEAD a symbolic ref to the default branch. One that is not came from
        // a pushed branch called HEAD, and says nothing about the default branch.
        if (ref === ORIGIN_HEAD && leadsTo === ref) return null;
        refuseLookalikes([ref, leadsTo], refs);
      }
      const commit = verify(`${ref}^{commit}`);
      if (commit !== null) {
        if (ref === 'HEAD' && STAND_IN.test(target(ref))) return null;
        // An id of the other length is no id to this repository: Git takes it for the name of a
        // ref, or for an abbreviation.
        const isOther = OBJECT_ID.test(ref) && ref.length !== commit.length;
        return isOther ? null : commit;
      }
      // Git also answers "no" for a commit it cannot read: the ref then names an object that
      // is not there, which is a failed read and not a revision that does not resolve.
      const object = verify(ref);
      if (object === null || object === ref.toLowerCase()) return null;
      // Peeled through annotated tags, so that what they name is read too.
      if (verify(`${object}^{}`) !== null) return null;
      throw new ToolError('git-failed', `"${ref}" names "${object}", which cannot be read`);
    },

    hasRemote: () => read(['rev-parse', '--remotes'])?.length !== 0,

    rootFile(commit, name) {
      // The listing first: `rev-parse <commit>:<path>` also says "missing" when the objects
      // are not there. A header and a blank line come before the names.
      const listing = read([...SHOW, `${commit}:`])?.toString() ?? '';
      const header = `tree ${commit}:\n\n`;
      if (!listing.startsWith(header)) {
        throw new ToolError('git-failed', `git did not list the root of "${commit}"`);
      }
      const names = listing.slice(header.length).split('\n');
      return names.includes(name)
        ? read([...SHOW, `${commit}:${name}`], undefined, ENOUGH_BYTES)
        : null;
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
        ? (['origin-head', ORIGIN_HEAD] as const)
        : (['head', 'HEAD'] as const);
  const commit = repo.resolve(ref);
  return commit === null ? { basis: 'none', commit } : { basis, commit };
}
