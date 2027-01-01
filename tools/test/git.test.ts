import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { delimiter, join, relative } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { openRepository, trustedRevision } from '../src/git.ts';
import { git, link, packedRef, repository, toolError, tree, write } from './tree.ts';

/** The environment of a run, without the configuration of whoever runs the tests. */
function environment(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const home = tree();
  return { ...process.env, HOME: home, XDG_CONFIG_HOME: home, ...extra };
}

const open = (dir: string, extra: Record<string, string> = {}) =>
  openRepository(dir, environment(extra));

const head = (root: string): string => git(root, 'rev-parse', 'HEAD').trim();

/** An executable shell script at `path` under `root`. */
function script(root: string, path: string, body: string): string {
  const file = join(root, path);
  mkdirSync(join(file, '..'), { recursive: true });
  writeFileSync(file, `#!/bin/sh\n${body}\n`);
  chmodSync(file, 0o755);
  return file;
}

/** A clone that holds its commit but not the trees and files of it. */
function hollowClone(files: Record<string, string>): string {
  const source = repository(files);
  git(source, 'config', 'uploadpack.allowFilter', 'true');
  const clone = join(tree(), 'clone');
  git(
    source,
    'clone',
    '--quiet',
    '--no-checkout',
    '--filter=tree:0',
    pathToFileURL(source).href,
    clone,
  );
  return clone;
}

describe('openRepository', () => {
  it('uses the top of the working tree', () => {
    const root = repository({ 'a/b/file': 'x' });
    const linked = join(tree(), 'linked');
    git(root, 'worktree', 'add', '--quiet', '--detach', linked);

    const below = open(join(root, 'a', 'b'));
    expect(below.versioned).toBe(true);
    expect(below.root).toBe(realpathSync.native(root));
    expect(open(join(linked, 'a')).root).toBe(realpathSync.native(linked));
  });

  it('has no version control without a .git above', () => {
    const dir = tree({ 'a/file': 'x' });
    const repo = open(join(dir, 'a'), { PATH: tree() });

    expect(repo.versioned).toBe(false);
    expect(repo.root).toBe(realpathSync.native(join(dir, 'a')));
    expect(repo.resolve('HEAD')).toBeNull();
    expect(repo.hasRemote()).toBe(false);
    expect(repo.userName()).toBeNull();
  });

  it('stops when .git exists and git fails', () => {
    const dir = tree({ '.git': 'broken\n' });

    expect(toolError(() => open(dir)).code).toBe('git-failed');
  });

  it('stops when the nearest .git is not the repository git finds', () => {
    const root = repository();
    mkdirSync(join(root, 'sub', '.git'), { recursive: true });

    expect(toolError(() => open(join(root, 'sub'))).code).toBe('git-failed');
  });

  it('does not let the repository move its working tree', () => {
    const root = repository();
    git(root, 'config', 'core.worktree', tree());

    expect(toolError(() => open(root)).code).toBe('git-failed');
  });

  it('stops when the working tree it is told of does not exist', () => {
    const root = repository();
    git(root, 'config', 'core.worktree', join(tree(), 'missing'));

    expect(toolError(() => open(root)).code).toBe('git-failed');
  });

  it('stops without git', () => {
    const root = repository();

    expect(toolError(() => open(root, { PATH: tree() })).code).toBe('git-missing');
  });

  it('does not look for git in relative entries of PATH', () => {
    const root = repository();
    const bin = tree();
    script(bin, 'git', 'exit 1');
    const path = ['', relative(process.cwd(), bin)].join(delimiter);

    expect(toolError(() => open(root, { PATH: path })).code).toBe('git-missing');
  });

  it('refuses a git inside the repository', () => {
    const trace = join(tree(), 'trace');
    const root = repository({ 'sub/file': 'x' });
    const planted = script(root, 'bin/git', `echo ran >> '${trace}'`);
    const outside = tree();
    link(planted, outside, 'git');
    const real = script(tree(), 'git', `echo ran >> '${trace}'`);
    link(real, root, 'links/git');

    for (const first of [join(root, 'bin'), outside, join(root, 'links')]) {
      const path = [first, process.env['PATH']].join(delimiter);
      expect(toolError(() => open(join(root, 'sub'), { PATH: path })).code).toBe('untrusted-git');
    }
    expect(existsSync(trace)).toBe(false);
  });

  it('refuses a git behind a linked directory of the repository', () => {
    const trace = join(tree(), 'trace');
    const root = repository();
    const bin = tree();
    script(bin, 'git', `echo ran >> '${trace}'`);
    link(bin, root, 'links');
    const path = [join(root, 'links'), process.env['PATH']].join(delimiter);

    expect(toolError(() => open(root, { PATH: path })).code).toBe('untrusted-git');
    expect(existsSync(trace)).toBe(false);
  });
});

describe('a repository', () => {
  it('reads a file of the root at a commit', () => {
    const root = repository({ 'REVIEW.md': 'committed\r\n' });
    const commit = head(root);
    writeFileSync(join(root, 'REVIEW.md'), 'changed');

    const read = open(root).rootFile(commit, 'REVIEW.md');
    expect(Buffer.from(read ?? []).toString()).toBe('committed\r\n');
  });

  it('tells a missing file from a failed read', () => {
    const root = repository({ 'REVIEW.md/file': 'x' });
    const repo = open(root);
    expect(repo.rootFile(head(root), 'NOPE.md')).toBeNull();
    expect(repo.rootFile(head(root), 'REVIEW.md')).toBeNull();

    const clone = hollowClone({ 'REVIEW.md': 'x' });
    const hollow = open(clone);
    expect(toolError(() => hollow.rootFile(head(clone), 'REVIEW.md')).code).toBe('git-failed');
  });

  it('matches names exactly', () => {
    const root = repository({ 'REVIEW.md': 'x' });

    expect(open(root).rootFile(head(root), 'review.md')).toBeNull();
  });

  it('resolves a ref to its commit, or to nothing', () => {
    const root = repository();
    const repo = open(root);

    expect(repo.resolve('refs/heads/main')).toBe(head(root));
    expect(repo.resolve('refs/heads/nope')).toBeNull();
    expect(repo.resolve('0'.repeat(40))).toBeNull();
  });

  it('stops when a ref names a commit that cannot be read', () => {
    const root = repository();
    const commit = head(root);
    rmSync(join(root, '.git', 'objects', commit.slice(0, 2), commit.slice(2)));

    expect(toolError(() => open(root).resolve('HEAD')).code).toBe('git-failed');
  });

  it('resolves nothing but HEAD, a full id and the exact name of a ref', () => {
    const root = repository();
    const repo = open(root);
    const id = head(root);

    const others = ['main', 'heads/main', id.slice(0, 12), 'head', '^main', '--all', ''];
    const suffixed = ['HEAD', id, 'refs/heads/main'].flatMap((name) =>
      ['~0', '^0', '^{commit}', '@{0}', ':'].map((suffix) => `${name}${suffix}`),
    );
    for (const ref of [...others, ...suffixed]) expect(repo.resolve(ref), ref).toBeNull();
  });

  it('takes no ref whose name is an id of the other length', () => {
    const root = repository();
    const id = 'a'.repeat(64);
    git(root, 'update-ref', `refs/tags/${id}`, 'HEAD');

    expect(open(root).resolve(id)).toBeNull();
  });

  it('stops when a listing is not of the commit', () => {
    const root = repository({ 'REVIEW.md': 'x' });
    const repo = open(root);
    const excluded = `^${head(root)}`;

    expect(toolError(() => repo.rootFile(excluded, 'REVIEW.md')).code).toBe('git-failed');
  });

  it('stops when a tag names a commit that cannot be read', () => {
    const root = repository();
    const commit = head(root);
    git(root, 'tag', '--annotate', '--message=one', 'v1');
    rmSync(join(root, '.git', 'objects', commit.slice(0, 2), commit.slice(2)));
    const repo = open(root);

    expect(toolError(() => repo.resolve('refs/tags/v1')).code).toBe('git-failed');
  });

  it('takes the id of an annotated tag for the commit it names', () => {
    const root = repository();
    git(root, 'tag', '--annotate', '--message=one', 'v1');

    const tag = git(root, 'rev-parse', 'refs/tags/v1').trim();
    expect(open(root).resolve(tag)).toBe(head(root));
  });

  it('gives the user name, or nothing when it is not set', () => {
    const root = repository();
    expect(open(root).userName()).toBeNull();

    git(root, 'config', 'user.name', 'Jane Doe');
    expect(open(root).userName()).toBe('Jane Doe');
  });

  it('runs nothing the repository configures', () => {
    const trace = join(tree(), 'trace');
    const spy = script(tree(), 'spy', `echo "$0 $*" >> '${trace}'`);
    const clone = hollowClone({ 'REVIEW.md': 'x', '.gitattributes': '*.md diff=spy\n' });
    git(clone, 'config', 'diff.spy.textconv', spy);
    git(clone, 'config', 'core.fsmonitor', spy);
    git(clone, 'config', 'core.hooksPath', join(spy, '..'));
    git(clone, 'config', 'core.pager', spy);
    // What a lazy fetch of a missing object would start.
    git(clone, 'config', 'remote.origin.uploadpack', `'${spy}'; git-upload-pack`);

    const repo = open(clone);
    const commit = repo.resolve('HEAD') ?? '';
    repo.hasRemote();
    repo.userName();
    expect(() => repo.rootFile(commit, 'REVIEW.md')).toThrow();

    expect(existsSync(trace)).toBe(false);
  });

  it('reads a file without the text converter and the other programs of its repository', () => {
    const trace = join(tree(), 'trace');
    const spy = script(tree(), 'spy', `echo "$0 $*" >> '${trace}'; cat "$1"`);
    const root = repository({ 'REVIEW.md': 'as committed\n', '.gitattributes': '*.md diff=spy\n' });
    git(root, 'config', 'diff.spy.textconv', spy);
    git(root, 'config', 'diff.spy.command', spy);
    // The converter is one that Git would start.
    git(root, 'show', '--textconv', 'HEAD:REVIEW.md');
    expect(existsSync(trace)).toBe(true);
    rmSync(trace);

    git(root, 'config', 'core.fsmonitor', spy);
    git(root, 'config', 'core.hooksPath', join(spy, '..'));
    git(root, 'config', 'core.pager', spy);
    const repo = open(root);
    const read = repo.rootFile(repo.resolve('HEAD') ?? '', 'REVIEW.md');
    repo.hasRemote();
    repo.userName();

    expect(Buffer.from(read ?? []).toString()).toBe('as committed\n');
    expect(existsSync(trace)).toBe(false);
  });

  it('does not read a replacement for the trusted revision', () => {
    const root = repository({ 'REVIEW.md': 'reviewed' });
    const reviewed = head(root);
    writeFileSync(join(root, 'REVIEW.md'), 'replaced');
    git(root, 'commit', '--quiet', '--all', '--message=second');
    git(root, 'replace', reviewed, head(root));
    expect(git(root, 'show', `${reviewed}:REVIEW.md`)).toBe('replaced');

    const read = open(root, { GIT_NO_REPLACE_OBJECTS: '' }).rootFile(reviewed, 'REVIEW.md');
    expect(Buffer.from(read ?? []).toString()).toBe('reviewed');
  });

  it('calls git only as the core allows', () => {
    const root = repository({ 'REVIEW.md': 'x' });
    const log = join(tree(), 'log');
    const real = (process.env['PATH'] ?? '')
      .split(delimiter)
      .map((entry) => join(entry, 'git'))
      .find((file) => existsSync(file));
    const bin = tree();
    script(
      bin,
      'git',
      `echo "$* [$(env | grep '^GIT_[AND]' | sort | tr '\\n' ' ')]" >> '${log}'\nexec '${real ?? ''}' "$@"`,
    );

    const repo = open(root, {
      PATH: [bin, process.env['PATH']].join(delimiter),
      GIT_DIR: join(root, '.git'),
    });
    repo.hasRemote();
    repo.userName();
    repo.rootFile(repo.resolve('HEAD') ?? '', 'REVIEW.md');
    repo.resolve('refs/heads/main');

    const common =
      '--no-pager --no-optional-locks -c core.fsmonitor=false -c core.hooksPath=/dev/null ' +
      '-c core.precomposeunicode=false';
    const show = 'show --no-textconv --no-ext-diff --no-color --no-show-signature';
    const commit = head(root);
    const calls = [
      'rev-parse --show-toplevel',
      'rev-parse --remotes',
      'config user.name',
      'rev-parse --verify --quiet --end-of-options HEAD^{commit}',
      '-c core.warnAmbiguousRefs=false rev-parse --symbolic-full-name HEAD',
      `${show} ${commit}:`,
      `${show} ${commit}:REVIEW.md`,
      'rev-parse --symbolic --all',
      '-c core.warnAmbiguousRefs=false rev-parse --symbolic-full-name refs/heads/main',
      'rev-parse --verify --quiet --end-of-options refs/heads/main^{commit}',
    ];
    expect(readFileSync(log, 'utf8').trim().split('\n')).toEqual(
      calls.map(
        (call) =>
          `${common} ${call} [GIT_ALLOW_PROTOCOL= GIT_NO_LAZY_FETCH=1 GIT_NO_REPLACE_OBJECTS=1 ]`,
      ),
    );
  });

  it.each([
    ['all of a file of the most that is read', 0, 0],
    ['one byte more of a larger one', 1, 1],
    ['no more than that of a far larger one', 4 * 1024 ** 2, 1],
  ])('reads %s', (_, over, more) => {
    const most = 128 * 1024;
    const root = repository({ 'REVIEW.md': 'x'.repeat(most + over) });

    expect(open(root).rootFile(head(root), 'REVIEW.md')?.length).toBe(most + more);
  });

  it('ignores inherited GIT_ variables', () => {
    const root = repository();
    const other = repository({ file: 'x' });
    const repo = open(root, { GIT_DIR: join(other, '.git'), GIT_WORK_TREE: other });

    expect(repo.root).toBe(realpathSync.native(root));
    expect(repo.resolve('HEAD')).toBe(head(root));
  });
});

describe('trustedRevision', () => {
  /** A clone of a repository whose second commit is local only. */
  function cloned(): { root: string; upstream: string; local: string } {
    const source = repository();
    const root = join(tree(), 'clone');
    git(source, 'clone', '--quiet', source, root);
    git(root, 'commit', '--quiet', '--allow-empty', '--message=second');
    return { root, upstream: head(source), local: head(root) };
  }

  it('takes the base ref when one is set', () => {
    const { root, local } = cloned();

    expect(trustedRevision(open(root), 'refs/heads/main')).toEqual({
      basis: 'base-ref',
      commit: local,
    });
  });

  it('has none when the base ref does not resolve', () => {
    expect(trustedRevision(open(repository()), 'refs/heads/nope')).toEqual({
      basis: 'none',
      commit: null,
    });
  });

  it('takes origin/HEAD with a remote', () => {
    const { root, upstream } = cloned();

    expect(trustedRevision(open(root), null)).toEqual({ basis: 'origin-head', commit: upstream });
  });

  it('has none with a remote whose origin/HEAD is unknown', () => {
    const { root } = cloned();
    git(root, 'remote', 'set-head', 'origin', '--delete');

    expect(trustedRevision(open(root), null)).toEqual({ basis: 'none', commit: null });
  });

  it('has none when origin/HEAD is a branch that somebody pushed', () => {
    const source = repository();
    const root = repository();
    // What a fetch leaves in a clone that did not know the default branch.
    git(source, 'update-ref', 'refs/heads/HEAD', 'refs/heads/main');
    git(root, 'fetch', '--quiet', source, '+refs/heads/*:refs/remotes/origin/*');
    expect(git(root, 'rev-parse', 'refs/remotes/origin/HEAD').trim()).toBe(head(source));

    const none = { basis: 'none', commit: null };
    expect(trustedRevision(open(root), null)).toEqual(none);
    expect(trustedRevision(open(root), 'refs/remotes/origin/HEAD')).toEqual(none);
    expect(trustedRevision(open(root), 'refs/remotes/origin/main').commit).toBe(head(source));

    git(root, 'remote', 'add', 'origin', source);
    git(root, 'remote', 'set-head', 'origin', 'main');
    expect(trustedRevision(open(root), null).basis).toBe('origin-head');
  });

  /** A clone with a tag whose name is that of origin/HEAD, on the local commit. */
  function lookalike(): { root: string; upstream: string } {
    const { root, upstream } = cloned();
    git(root, 'tag', 'refs/remotes/origin/HEAD');
    return { root, upstream };
  }

  it('does not take a look-alike for an absent origin/HEAD', () => {
    const { root } = lookalike();
    git(root, 'remote', 'set-head', 'origin', '--delete');

    expect(trustedRevision(open(root), null)).toEqual({ basis: 'none', commit: null });
  });

  it('does not take a look-alike for a dangling origin/HEAD', () => {
    const { root } = lookalike();
    git(root, 'update-ref', '-d', 'refs/remotes/origin/main');
    git(root, 'update-ref', 'refs/remotes/origin/other', 'HEAD');

    expect(trustedRevision(open(root), null)).toEqual({ basis: 'none', commit: null });
  });

  it('takes origin/HEAD beside a look-alike', () => {
    const { root, upstream } = lookalike();

    expect(trustedRevision(open(root), null)).toEqual({ basis: 'origin-head', commit: upstream });
  });

  it('takes a ref given in full beside a tag of the same name', () => {
    const { root, upstream, local } = cloned();
    git(root, 'tag', 'origin/main');
    git(root, 'tag', 'refs/remotes/origin/main');

    const base = (ref: string) => trustedRevision(open(root), ref).commit;
    expect(base('refs/remotes/origin/main')).toBe(upstream);
    expect(base('refs/tags/origin/main')).toBe(local);
  });

  // In packed-refs, which holds both names on every file system.
  it.each([
    ['another letter case', 'refs/remotes/origin/Main'],
    ['another letter case in a directory', 'refs/remotes/Origin/main'],
    ['an invisible character', 'refs/remotes/origin/ma\u200din'],
  ])('stops at a ref that differs from the trusted one by %s', (_, name) => {
    const { root, upstream, local } = cloned();
    packedRef(root, name, local);

    const base = (ref: string | null) => trustedRevision(open(root), ref);
    for (const ref of [null, 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main', name]) {
      const { code, message } = toolError(() => base(ref));
      expect(code).toBe('git-failed');
      expect(message).toContain('full commit id');
      expect(message).not.toContain('refs/');
    }
    expect(base(upstream).commit).toBe(upstream);
    expect(base('HEAD').commit).toBe(local);
    expect(base('refs/heads/main').commit).toBe(local);
  });

  it('stops at a ref that differs from origin/HEAD by letter case', () => {
    const { root, upstream, local } = cloned();
    packedRef(root, 'refs/remotes/origin/head', local);

    expect(toolError(() => trustedRevision(open(root), null)).code).toBe('git-failed');
    expect(trustedRevision(open(root), 'refs/remotes/origin/main').commit).toBe(upstream);
  });

  it('finds the ref behind origin/HEAD also beside a tag of its name', () => {
    const { root } = lookalike();
    packedRef(root, 'refs/remotes/origin/MAIN', head(root));

    expect(toolError(() => trustedRevision(open(root), null)).code).toBe('git-failed');
  });

  it.each([
    ['e with an accent, composed or not', '\u00e9', 'e\u0301'],
    ['a long s and an s', '\u017f', 's'],
    ['a kelvin sign and a k', '\u212a', 'k'],
    ['a sharp s, its capital', '\u00df', '\u1e9e'],
    ['a sharp s and two s', '\u1e9e', 'SS'],
    ['the two small sigmas', '\u03c2', '\u03c3'],
  ])('stops at names that differ by %s', (_, one, other) => {
    const root = repository();
    const names = [one, other].map((char) => `refs/heads/x${char}y`);
    for (const name of names) packedRef(root, name, head(root));

    for (const name of names) {
      expect(toolError(() => open(root).resolve(name)).code).toBe('git-failed');
    }
    expect(open(root).resolve('refs/heads/main')).toBe(head(root));
  });

  const COMPOSED = 'refs/remotes/origin/\u00e9t\u00e9';
  const DECOMPOSED = COMPOSED.normalize('NFD');

  // Only there does Git rewrite the names of the files it lists.
  it.runIf(process.platform === 'darwin')(
    'stops at a loose ref whose accents are composed in another way',
    () => {
      const { root, upstream, local } = cloned();
      packedRef(root, COMPOSED, upstream);
      write(root, { [`.git/${DECOMPOSED}`]: `${local}\n` });

      for (const name of [COMPOSED, DECOMPOSED]) {
        expect(toolError(() => open(root).resolve(name)).code).toBe('git-failed');
      }
    },
  );

  it('takes a ref with accents by its exact name', () => {
    for (const [name, other] of [
      [COMPOSED, DECOMPOSED],
      [DECOMPOSED, COMPOSED],
    ] as const) {
      const { root, local } = cloned();
      packedRef(root, name, local);
      expect(open(root).resolve(name)).toBe(local);
      expect(open(root).resolve(other)).toBeNull();

      const loose = cloned();
      write(loose.root, { [`.git/${name}`]: `${loose.local}\n` });
      expect(open(loose.root).resolve(name)).toBe(loose.local);
      expect(open(loose.root).resolve(other)).toBeNull();
    }
  });

  it('takes a commit id for that commit, whatever refs have its name', () => {
    const { root, upstream } = cloned();
    git(root, 'update-ref', `refs/tags/${upstream}`, 'HEAD');
    git(root, 'update-ref', `refs/heads/${upstream}`, 'HEAD');

    expect(trustedRevision(open(root), upstream).commit).toBe(upstream);
  });

  it('takes HEAD for the commit checked out, whatever refs have its name', () => {
    const { root, local } = cloned();
    git(root, 'update-ref', 'refs/tags/HEAD', 'HEAD~1');
    git(root, 'update-ref', 'refs/heads/HEAD', 'HEAD~1');

    expect(trustedRevision(open(root), 'HEAD').commit).toBe(local);
  });

  it('takes HEAD without a remote', () => {
    const root = repository();

    expect(trustedRevision(open(root), null)).toEqual({ basis: 'head', commit: head(root) });
  });

  it.each([
    'refs/HEAD',
    'refs/tags/HEAD',
    'refs/heads/HEAD',
    'refs/remotes/HEAD',
    'refs/remotes/HEAD/HEAD',
  ])('does not take %s for HEAD on a branch without a commit', (ref) => {
    const root = repository();
    git(root, 'update-ref', ref, 'HEAD');
    git(root, 'checkout', '--quiet', '--orphan', 'fresh');

    expect(git(root, 'rev-parse', 'HEAD').trim()).not.toBe('');
    expect(open(root).resolve('HEAD')).toBeNull();
  });

  it('takes a detached HEAD beside a tag of its name', () => {
    const { root, local } = cloned();
    git(root, 'update-ref', 'refs/tags/HEAD', 'HEAD~1');
    git(root, 'checkout', '--quiet', '--detach');

    expect(open(root).resolve('HEAD')).toBe(local);
  });

  it('has none without a commit', () => {
    const root = tree();
    git(root, 'init', '--quiet');

    expect(trustedRevision(open(root), null)).toEqual({ basis: 'none', commit: null });
  });

  it('is the working tree without version control', () => {
    expect(trustedRevision(open(tree()), null)).toEqual({ basis: 'working-tree', commit: null });
  });
});
