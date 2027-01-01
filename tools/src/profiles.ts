// The installed profiles as facts (core/KNOWLEDGE-RESOLUTION.md sections 3.2 and 4). Nothing here
// throws for a state of the user root: every problem is listed, and the caller says what it means.

import { accessSync, constants, lstatSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { join, parse } from 'node:path';
import { isMarkdown } from './grammar.ts';
import { leadsInside, location, type Profile } from './location.ts';
import { hasForm, KEBAB_PATTERN, RESERVED_CONTRACT_TYPES } from './schemas.ts';

export interface ProfileFile {
  token: string;
  path: string; // where it is installed, wherever a link leads
  name: string;
}

export interface InstalledProfile extends Profile {
  files: ProfileFile[]; // baseline names only
}

export interface ProfileProblem {
  scope: 'organization' | 'team' | null; // null: the user root or profiles/ itself
  // 'unlistable' also for a listed name at which nothing is found: it was removed since, or it is
  // not UTF-8, and then Node gives another name than the one on disk.
  // 'not-a-place': by its name or content an attempt at a directory of profiles, which is not one.
  reason:
    'misnamed' | 'misplaced' | 'not-a-profile-id' | 'not-a-place' | 'dead-link' | 'unlistable';
  token: string;
}

export interface ProfileScan {
  profiles: InstalledProfile[]; // sorted: organization, then team; by id
  problems: ProfileProblem[];
  escapes: string[]; // tokens of what leads into the repository (PS-KNR-014)
}

type Kind = 'absent' | 'file' | 'directory' | 'dead-link' | 'unlistable';

const codeOf = (error: unknown): string => (error as NodeJS.ErrnoException).code ?? '';

/** What is at a path, links followed. */
export function examine(path: string): Kind {
  try {
    if (!lstatSync(path, { throwIfNoEntry: false })) return 'absent';
  } catch (error) {
    // Below a file there is nothing, not even a link.
    if (codeOf(error) === 'ENOTDIR') return 'absent';
    return codeOf(error) === 'ELOOP' ? 'dead-link' : 'unlistable';
  }
  try {
    return statSync(path).isDirectory() ? 'directory' : 'file';
  } catch (error) {
    return ['ENOENT', 'ENOTDIR', 'ELOOP'].includes(codeOf(error)) ? 'dead-link' : 'unlistable';
  }
}

interface Listing {
  real: string;
  names: string[];
}

/** A directory's real path and names, or `null` when either cannot be had, nor its entries. */
export function list(dir: string): Listing | null {
  try {
    accessSync(dir, constants.X_OK);
    // A link may be followed to a directory and still not be readable as a link.
    return { real: realpathSync.native(dir), names: readdirSync(dir).sort() };
  } catch {
    return null;
  }
}

const LEVELS = ['organization', 'team'] as const;

// Where the tool itself is installed: what they hold is its own.
const INSTALLATION = ['bin', 'lib'];

const isLevelName = (name: string): boolean =>
  (LEVELS as readonly string[]).includes(name.toLowerCase());

/** A Markdown file that a profile directory or its level is read for, whatever its name is worth. */
const isDocument = (name: string): boolean =>
  !name.startsWith('.') &&
  isMarkdown(name) &&
  !RESERVED_CONTRACT_TYPES.has(parse(name).name.toLowerCase());

/** `<CONTRACT>.md`: the form of `kebab-id` in capitals (section 3.2 rule 4). */
export function isBaselineName(name: string): boolean {
  const { name: stem, ext } = parse(name);
  const kind = stem.toLowerCase();
  return ext === '.md' && stem === kind.toUpperCase() && KEBAB_PATTERN.test(kind);
}

/**
 * Of the names a profile directory lists, those of its Markdown files, misnamed ones included.
 * One linked into the repository stays, whatever it leads to, for its reader to refuse.
 */
export function documentNames(dir: string, listed: string[], repo: string | null): string[] {
  return listed.filter((name) => {
    const path = join(dir, name);
    if (!isDocument(name)) return false;
    if (examine(path) !== 'directory') return true;
    try {
      return repo !== null && leadsInside(repo, path);
    } catch {
      return true; // where it leads cannot be told: for the reader to refuse, too
    }
  });
}

/** `scanProfiles`, with the paths behind the escapes, in their order. */
export function surveyProfiles(
  user: string,
  repo: string | null,
): ProfileScan & { escaped: string[] } {
  const profiles: InstalledProfile[] = [];
  const problems: ProfileProblem[] = [];
  const escapes: string[] = [];
  const escaped: string[] = [];

  const report = (
    scope: ProfileProblem['scope'],
    reason: ProfileProblem['reason'],
    token: string,
  ): void => {
    problems.push({ scope, reason, token });
  };

  /**
   * Containment comes before reading (PS-KNR-014): whether `path` is not to be looked into,
   * because it leads into the repository or a link on the way cannot be read.
   */
  const barred = (path: string, scope: ProfileProblem['scope'], token: string): boolean => {
    if (repo === null) return false;
    try {
      if (!leadsInside(repo, path)) return false;
      escapes.push(token);
      escaped.push(path);
    } catch {
      report(scope, 'unlistable', token);
    }
    return true;
  };

  /** The names of a directory; a file in its place holds nothing, nor does an absent user root. */
  const open = (path: string, scope: ProfileProblem['scope'], token: string): string[] => {
    if (barred(path, scope, token)) return [];
    const kind = examine(path);
    if (kind === 'file' || (kind === 'absent' && path === user)) return [];
    const listing = kind === 'directory' ? list(path) : null;
    if (listing === null) report(scope, kind === 'dead-link' ? kind : 'unlistable', token);
    return listing?.names ?? [];
  };

  const profile = (scope: Profile['scope'], id: string, dir: string, listing: Listing): void => {
    const files: ProfileFile[] = [];
    const isGone = (name: string) => !name.startsWith('.') && examine(join(dir, name)) === 'absent';
    const gone = new Set(listing.names.filter(isGone));
    for (const name of gone) report(scope, 'unlistable', location(scope, id, name).token);
    const present = listing.names.filter((name) => !gone.has(name));
    for (const name of documentNames(dir, present, repo)) {
      const { token } = location(scope, id, name);
      if (isBaselineName(name)) files.push({ token, path: join(dir, name), name });
      // A team profile is read for the declared types alone (section 3.2 rule 3).
      else if (scope === 'organization') report(scope, 'misnamed', token);
    }
    profiles.push({ scope, id, path: listing.real, files });
  };

  /** An entry of `profiles/organization/` or `profiles/team/`. */
  const entry = (scope: Profile['scope'], level: string, name: string): void => {
    const path = join(level, name);
    const { token } = location('user', null, `profiles/${scope}/${name}`);
    const kind = examine(path);
    if (kind === 'absent') {
      report(scope, 'unlistable', token);
      return;
    }
    // With the name of a Markdown file, a directory is no profile (section 3.2 rule 2), and
    // anything else is a file that is never read, wherever it leads (rules 6 and 9).
    if (isMarkdown(name)) {
      if (kind === 'directory') report(scope, 'not-a-profile-id', token);
      else if (scope === 'organization' && isDocument(name)) report(scope, 'misplaced', token);
      return;
    }
    if (barred(path, scope, token)) return;
    if (kind === 'dead-link' || kind === 'unlistable') {
      report(scope, kind, token);
    } else if (kind === 'directory') {
      if (!hasForm('kebab-id', name)) {
        report(scope, 'not-a-profile-id', token);
        return;
      }
      const listing = list(path);
      if (listing === null) report(scope, 'unlistable', token);
      else profile(scope, name, path, listing);
    }
  };

  /** Whether an entry of the user root, other than `profiles/`, was meant to be it. */
  const resemblesProfiles = (name: string): boolean => {
    const path = join(user, name);
    if (name.toLowerCase() === 'profiles') return name !== 'profiles' || examine(path) === 'file';
    if (examine(path) !== 'directory') return false;
    if (isLevelName(name)) return true; // the level `profiles/` was forgotten
    if (INSTALLATION.includes(name)) return false;
    try {
      // What leads into the repository is not looked into (PS-KNR-014).
      if (repo !== null && leadsInside(repo, path)) return false;
    } catch {
      return false;
    }
    const names = list(path)?.names ?? [];
    return names.some((inner) => isLevelName(inner) && examine(join(path, inner)) === 'directory');
  };

  const misspelled = (relative: string): void => {
    report(null, 'not-a-place', location('user', null, relative).token);
  };

  const visible = open(user, null, location('user', null, '').token).filter(
    (name) => !name.startsWith('.'),
  );
  // A misspelled or misplaced directory would take its mandates along unseen (section 3.2 rule 10).
  visible.filter(resemblesProfiles).forEach(misspelled);
  // Each directory is found in the listing of the one above, so that letter case counts.
  if (visible.includes('profiles')) {
    const root = join(user, 'profiles');
    const levels = open(root, null, location('user', null, 'profiles').token);
    for (const name of levels.filter((entry) => !entry.startsWith('.'))) {
      const isFile = examine(join(root, name)) === 'file';
      const isLevel = (LEVELS as readonly string[]).includes(name);
      if (isLevel ? isFile : !isFile || isLevelName(name)) misspelled(`profiles/${name}`);
    }
    for (const scope of LEVELS) {
      if (!levels.includes(scope)) continue;
      const level = join(root, scope);
      const { token } = location('user', null, `profiles/${scope}`);
      for (const name of open(level, scope, token)) {
        if (!name.startsWith('.')) entry(scope, level, name);
      }
    }
  }

  return { profiles, problems, escapes, escaped };
}

export function scanProfiles(user: string, repo: string | null): ProfileScan {
  const { profiles, problems, escapes } = surveyProfiles(user, repo);
  return { profiles, problems, escapes };
}
