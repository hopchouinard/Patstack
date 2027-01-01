// Reads the contracts of the repository, at its trusted revision and in the working tree
// (core/KNOWLEDGE-RESOLUTION.md section 6).

import { lstatSync, readFileSync, readlinkSync } from 'node:fs';
import { join } from 'node:path';
import { compareVersions, type Difference, type Version } from './differences.ts';
import { ToolError } from './errors.ts';
import type { Repository, TrustedRevision } from './git.ts';
import { loadDocument, type Loaded } from './loading.ts';
import { location } from './location.ts';
import { list } from './profiles.ts';

/** The versions of one contract that exist. */
export interface RepositoryContract {
  name: string;
  trusted: Loaded | null;
  provisional: Loaded | null; // only where the working tree differs
  differences: Difference[];
}

/** What a listed name of the working tree holds; `null` for a directory, which is no document. */
function readWorking(path: string): { bytes: Uint8Array | null } | null {
  try {
    const stats = lstatSync(path);
    if (stats.isDirectory()) return null;
    // Not followed: the text of a link is its target, as Git shows it.
    if (stats.isSymbolicLink()) return { bytes: readlinkSync(path, 'buffer') };
    // Reading a pipe or a device could wait forever.
    return { bytes: stats.isFile() ? readFileSync(path) : null };
  } catch {
    return { bytes: null };
  }
}

export function readContracts(
  repo: Repository,
  { basis, commit }: TrustedRevision,
  names: string[],
  evaluationDate: string,
): RepositoryContract[] {
  const listed = list(repo.root)?.names;
  if (!listed) throw new ToolError('usage', `the repository root "${repo.root}" cannot be listed`);

  return names.map((name) => {
    const versionOf = (read: { bytes: Uint8Array | null } | null): Version | null => {
      if (!read) return null;
      const place = location('repository', null, name);
      return { ...read, loaded: loadDocument(read.bytes, place, 'contract', evaluationDate) };
    };
    const working = versionOf(listed.includes(name) ? readWorking(join(repo.root, name)) : null);
    if (basis === 'working-tree') {
      return { name, trusted: working?.loaded ?? null, provisional: null, differences: [] };
    }
    const bytes = commit === null ? null : repo.rootFile(commit, name);
    const trusted = versionOf(bytes && { bytes });
    const differences = compareVersions(trusted, working);
    return {
      name,
      trusted: trusted?.loaded ?? null,
      provisional: differences.length ? (working?.loaded ?? null) : null,
      differences,
    };
  });
}

/** What applies of the repository when the content of the working tree is admitted, or is not. */
export function admitted(contracts: RepositoryContract[], workingTree: boolean): Loaded[] {
  return contracts.flatMap(({ trusted, provisional, differences }) => {
    const document = workingTree && differences.length ? provisional : trusted;
    return document ? [document] : [];
  });
}
