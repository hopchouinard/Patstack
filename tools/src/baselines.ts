// The installed organization baselines: what a repository must not copy (PS-CNT-009).

import { readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { checkDocument, isEffective, readDocument, readRecord } from './checks/document.ts';
import { ToolError } from './errors.ts';
import { isMarkdown } from './grammar.ts';
import { keepOutside, location, type ResolvedRoots } from './location.ts';
import { documentNames, scanProfiles } from './profiles.ts';

export interface Baselines {
  mustItems: ReadonlySet<string>; // item references, such as org/acme-eng:REVIEW.md#SEC-001
  mustRules: ReadonlySet<string>; // "<keyword>: <text>" of each MUST and MUST NOT rule
}

const isMust = (keyword: string): boolean => keyword === 'MUST' || keyword === 'MUST NOT';

const PROBLEMS = {
  misplaced: 'is outside every profile',
  'not-a-profile-id': 'is no profile id',
  'not-a-place': 'is not profiles/organization/ or profiles/team/, where profiles are read',
};

/** What keeps a baseline from being seen at all. A team profile carries no mandate. */
function unseen({ user, repo }: ResolvedRoots): string[] {
  if (user === null) return [];
  return scanProfiles(user, repo).problems.flatMap(({ scope, reason, token }) => {
    if (scope === 'team') return [];
    if (reason === 'unlistable') throw new ToolError('usage', `${token} cannot be listed`);
    // A misnamed file is read below, to name what it fails; resolving the roots refused dead links.
    if (reason === 'misnamed' || reason === 'dead-link') return [];
    // A directory with the name of a Markdown file is left unsaid here.
    if (reason === 'not-a-profile-id' && isMarkdown(token)) return [];
    return [`${token} ${PROBLEMS[reason]}`];
  });
}

/**
 * Reads the baselines of every installed organization profile, or `null` when there is none to
 * read. Any that fails a check or is misplaced is an `invalid-baseline` error, which names all of
 * them (PS-KNR-053).
 */
export function loadBaselines(roots: ResolvedRoots, evaluationDate: string): Baselines | null {
  const { repo, profiles } = roots;
  const mustItems = new Set<string>();
  const mustRules = new Set<string>();
  const invalid = unseen(roots);
  let read = 0;

  for (const { id, path: dir } of profiles.filter((p) => p.scope === 'organization')) {
    for (const name of documentNames(dir, readdirSync(dir), repo).sort()) {
      // Built from where it is installed, wherever a link leads.
      const place = location('organization', id, name);
      const unreadable = `${place.token} cannot be read`;
      let real: string;
      try {
        real = realpathSync.native(join(dir, name));
      } catch {
        invalid.push(unreadable);
        continue;
      }
      // A repository must not supply the rules it is checked against (PS-KNR-014).
      keepOutside(repo, join(dir, name), place.token);
      let bytes: Uint8Array;
      try {
        if (statSync(real).isDirectory()) continue;
        bytes = readFileSync(real);
      } catch {
        invalid.push(unreadable);
        continue;
      }
      read += 1;
      const document = readDocument('baseline', bytes);
      const failed = checkDocument({
        ...document,
        evaluationDate,
        location: place,
        baselines: null,
      }).filter((c) => c.status === 'fail');
      if (failed.length) {
        invalid.push(`${place.token} fails ${failed.map((c) => c.check).join(', ')}`);
        continue;
      }
      for (const { id, keyword, text } of document.parsed.rules) {
        if (!isMust(keyword)) continue;
        mustItems.add(`${place.token}#${id}`);
        mustRules.add(`${keyword}: ${text}`);
      }
      for (const block of document.parsed.records) {
        const value = readRecord(block).record?.value;
        if (value?.['force'] === 'must' && isEffective(value, evaluationDate)) {
          mustItems.add(`${place.token}#${String(value['id'])}`);
        }
      }
    }
  }

  if (invalid.length) throw new ToolError('invalid-baseline', invalid.join('; '));
  return read ? { mustItems, mustRules } : null;
}
