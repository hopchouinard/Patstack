// Finds and validates what governs a run, and says whether the run can go on: the order of
// discovery, its stops and its result (core/KNOWLEDGE-RESOLUTION.md section 3). What each step
// has to know is in the module it calls.

import { readFileSync, realpathSync, statSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { entries, isCalendarDate, list, type Mapping } from './checks/data.ts';
import { isEffective, readRecord } from './checks/document.ts';
import { primaryType } from './checks/report-lifecycle.ts';
import { isOperator, readRunContext, type Machine } from './context.ts';
import type { Difference } from './differences.ts';
import { ToolError } from './errors.ts';
import { openRepository, type TrustedRevision } from './git.ts';
import { loadDocument, type Loaded } from './loading.ts';
import { inside, leadsInside, location, type Location } from './location.ts';
import {
  documentNames,
  isBaselineName,
  list as listDirectory,
  scanProfiles,
  type ProfileProblem,
} from './profiles.ts';
import { CORE_VERSION, hasForm, readTag } from './schemas.ts';
import type { Finding, Source } from './types.ts';
import { decode } from './yaml.ts';

export interface DiscoverOptions {
  skill: string;
  repo: string;
  evaluationDate: string;
  machine: Machine;
}

export type Mode = 'raw-bootstrap' | 'policy-bootstrap' | 'contract-execution';

type Identified = Finding & { id: string };

/** `null` stands for what was not determined, never for "none". */
export interface DiscoverResult {
  run_context: {
    interactive: boolean;
    assume_recommended: boolean;
    allow_repo_commands: boolean;
    operator: string | null;
  } | null;
  stage: { stage: 'discover'; status: 'completed' | 'blocked' | 'failed' };
  trusted_revision: TrustedRevision | null;
  sources: Source[];
  absent_contracts: string[] | null;
  findings: Identified[];
  differences: Difference[] | null;
  mode: Mode | null;
  question: {
    topic: 'patstack.provisional';
    recommended: 'use-trusted' | 'use-working-tree';
    options: { id: string; mode: Mode; findings: Identified[] }[];
  } | null;
}

/** A document that discovery is about to read. */
interface Installed {
  path: string;
  place: Location;
  expected: 'contract' | 'baseline';
}

// The order of `sources`: a reference standard stands with the manifest, though it is read last.
const SCOPES: Location['scope'][] = ['skill', 'user', 'organization', 'team', 'repository'];

const BEGIN_MARKER = /^<!-- patstack-core:begin (\S+) -->$/;

const PROBLEMS: Record<ProfileProblem['reason'], string> = {
  misnamed: 'does not match the baseline filename pattern',
  misplaced: 'is outside every profile directory',
  'not-a-profile-id': 'has a name that is not a profile id',
  'dead-link': 'is a link that leads nowhere',
  unlistable: 'cannot be listed',
};

// The token of the user root itself does not have the form of a path token.
const USER_ROOT = location('user', null, '').token;
const nameOf = (token: string): string => (token === USER_ROOT ? 'the user root' : token);

const fileOf = (type: string): string => `${type.toUpperCase()}.md`;

/** The contents of a file, links followed, or `null` when it cannot be read. */
function readBytes(path: string): Uint8Array | null {
  try {
    // Reading a pipe or a device could wait forever.
    return statSync(path).isFile() ? readFileSync(path) : null;
  } catch {
    return null;
  }
}

/** Whether a path leads into the repository; `null` when that cannot be told. */
function leadsIn(repo: string, path: string): boolean | null {
  try {
    return leadsInside(repo, path);
  } catch {
    return null;
  }
}

/**
 * The path of a file of the package, or `null` when it holds none by that name. Each directory is
 * found in the listing of the one above, so that letter case counts and ".." leads nowhere.
 */
function packageFile(skill: string, relative: string): string | null {
  let at = skill;
  for (const name of relative.split('/')) {
    if (!listDirectory(at)?.names.includes(name)) return null;
    at = join(at, name);
  }
  return at;
}

/** Whether a link takes a file of the package out of it. One that is dead takes it nowhere. */
function leavesPackage(skill: string, path: string): boolean {
  try {
    return inside(realpathSync.native(skill), realpathSync.native(path)) === null;
  } catch {
    return false;
  }
}

/** The manifest, or no document when the package has none, and the place that names it. */
function readManifest(
  skill: string,
  evaluationDate: string,
): { document: Loaded | null; place: Location } {
  const name = 'patstack.yaml';
  const isId = (value: unknown): value is string => hasForm('kebab-id', value);
  const directory = basename(resolve(skill));
  const placeOf = (id: string) => location('skill', id, name);
  const place = placeOf(isId(directory) ? directory : 'unidentified');
  const path = packageFile(skill, name);
  if (path === null) return { document: null, place };
  const read = loadDocument(readBytes(path), place, 'skill-manifest', evaluationDate);
  const id = read.data['id'];
  const document = isId(id) ? { ...read, place: placeOf(id) } : read;
  return { document, place: document.place };
}

/** The tool cannot judge by the rules of a core it does not have. */
function requireCoreBlock(skill: string): void {
  const path = packageFile(skill, 'SKILL.md');
  const bytes = path === null ? null : readBytes(path);
  const text = bytes === null ? '' : decode(bytes);
  const lines = typeof text === 'string' ? text.split(/\r\n?|\n/) : [];
  const versions = lines.flatMap((line) => BEGIN_MARKER.exec(line)?.[1] ?? []);
  if (versions.length === 1 && versions[0] === CORE_VERSION) return;
  const found = versions.length ? versions.join(' and ') : 'none';
  throw new ToolError(
    'unsupported-core',
    `SKILL.md has to carry one core block of version ${CORE_VERSION}; found: ${found}`,
  );
}

const invalidSource = (code: string, summary: string, evidence: string[]): Finding => ({
  kind: 'invalid-source',
  code,
  severity: 'warning',
  summary,
  evidence,
});

function failureOf({ place, failure }: Loaded): Finding[] {
  if (failure === null) return [];
  const { step, code, message, line } = failure;
  const at = line === null ? place.token : `${place.token} line ${String(line)}`;
  // "0" is the reading of the file, which is no step of the validation order.
  const evidence = [`${at}: ${message}`, ...(step === '0' ? [] : [`validation step ${step}`])];
  return [invalidSource(code, `${place.token} fails validation and is excluded.`, evidence)];
}

/** Why the manifest ends the run, or `null` when it does not. */
function judgeManifest(
  document: Loaded | null,
  { token }: Location,
): { status: 'blocked' | 'failed'; finding: Finding } | null {
  if (document === null) {
    const summary = 'The skill package has no manifest.';
    const finding = invalidSource('schema-invalid', summary, [`${token} not found`]);
    return { status: 'failed', finding };
  }
  if (document.failure?.code === 'version-incompatible') {
    const version = readTag(document.data)?.version ?? 'unknown';
    const finding: Finding = {
      kind: 'drift',
      code: 'version-incompatible',
      severity: 'blocking',
      summary: `${token} is written for another version of the core.`,
      evidence: [
        `manifest core version ${version} incompatible with core in force ${CORE_VERSION}`,
      ],
    };
    return { status: 'blocked', finding };
  }
  const [finding] = failureOf(document);
  return finding ? { status: 'failed', finding } : null;
}

const containment = (evidence: string[]): Finding => ({
  kind: 'authority',
  code: 'context-in-repository',
  severity: 'blocking',
  summary: 'The repository under work could supply its own policy or overwrite the run report.',
  evidence,
});

/** In the code-point order of what each names. */
const byToken = <T>(items: T[], tokenOf: (item: T) => string): T[] =>
  [...items].sort((a, b) => {
    const [x, y] = [tokenOf(a), tokenOf(b)];
    return x < y ? -1 : x > y ? 1 : 0;
  });

/** What is wrong with the profiles, each problem on its own, then what blocks the run. */
function judgeProfiles(problems: ProfileProblem[], documents: Loaded[]): Finding[] {
  const found = byToken(
    [
      ...problems.map(({ scope, reason, token }) => {
        const name = nameOf(token);
        const summary = `${name} ${PROBLEMS[reason]}, so nothing in it is read.`;
        const finding = invalidSource('schema-invalid', summary, [`${name} ${PROBLEMS[reason]}`]);
        return { token, finding, blocks: scope !== 'team' };
      }),
      ...documents.flatMap((document) =>
        failureOf(document).map((finding) => ({
          token: document.place.token,
          finding,
          blocks: document.place.scope === 'organization',
        })),
      ),
    ],
    ({ token }) => token,
  );
  const findings = found.map(({ finding }) => finding);
  const blocking = found.filter(({ blocks }) => blocks);
  if (!blocking.length) return findings;
  const invalid: Finding = {
    kind: 'authority',
    code: 'organization-baseline-invalid',
    severity: 'blocking',
    summary: 'What an organization mandates for this run cannot be known. Repair what is named.',
    evidence: blocking.map(({ token, finding }) => `${nameOf(token)}: ${finding.code}`),
  };
  return [...findings, invalid];
}

/** The approved records past their date in a valid document that applies to the run. */
function expiredIn(document: Loaded, evaluationDate: string): Finding[] {
  const { place, expected, failure, data, parsed } = document;
  if (failure !== null || parsed === null) return [];
  // Nothing in a proposed contract is in effect (PS-KNR-005). A baseline has no status.
  if (expected === 'contract' && data['status'] !== 'approved') return [];
  return parsed.records.flatMap((block): Finding[] => {
    const record = readRecord(block).record?.value;
    if (record?.['status'] !== 'approved' || isEffective(record, evaluationDate)) return [];
    const item = `${place.token}#${String(record['id'])}`;
    const expires = String(record['expires']);
    return [
      {
        kind: 'drift',
        code: 'expired',
        severity: 'warning',
        summary: `${item} has expired and no longer applies.`,
        evidence: [item, `expires ${expires} is before evaluation date ${evaluationDate}`],
      },
    ];
  });
}

function sourceOf({ place, expected, failure, data, tagged }: Loaded): Source {
  const source: Source = {
    path: place.token,
    trust: 'trusted',
    valid: failure === null,
    loaded_in: 'discover',
  };
  if (tagged) source.kind = expected;
  // Later steps judge the body: the front matter has passed.
  if (failure === null || failure.step > '5') {
    for (const key of ['contract', 'status', 'version'] as const) {
      const value = data[key];
      if (typeof value === 'string') source[key] = value;
    }
  }
  return source;
}

const isProfileBaseline = ({ place, failure }: Loaded, type: string): boolean =>
  (place.scope === 'organization' || place.scope === 'team') &&
  failure === null &&
  basename(place.relative) === fileOf(type);

/**
 * The mode table (core/SKILL-CONTRACT.md section 4.1) for a repository without a contract.
 * Without a valid manifest nobody knows whether the skill has a primary one.
 */
function modeOf(manifest: Mapping | null, loaded: Loaded[]): Mode {
  if (manifest === null) return 'raw-bootstrap';
  const primary = primaryType(manifest);
  if (primary === null) return 'contract-execution';
  return loaded.some((document) => isProfileBaseline(document, primary))
    ? 'policy-bootstrap'
    : 'raw-bootstrap';
}

export function discover(options: DiscoverOptions): DiscoverResult {
  const { skill, evaluationDate, machine } = options;
  const repo = openRepository(options.repo, machine.env);
  const loaded: Loaded[] = [];
  const findings: Finding[] = [];
  let runContext: DiscoverResult['run_context'] = null;
  let manifest: Mapping | null = null;

  const result = (status: DiscoverResult['stage']['status']) => ({
    run_context: runContext,
    stage: { stage: 'discover' as const, status },
    trusted_revision: null,
    sources: [...loaded]
      .sort((a, b) => SCOPES.indexOf(a.place.scope) - SCOPES.indexOf(b.place.scope))
      .map(sourceOf),
    absent_contracts: null,
    findings: findings.map((finding, index) => ({
      id: `F-${String(index + 1).padStart(3, '0')}`,
      ...finding,
    })),
    differences: null,
    mode: modeOf(manifest, loaded),
    question: null,
  });

  // 1. The run context.
  const { context, failures } = readRunContext(machine, (ref) => repo.resolve(ref) !== null);
  const date = machine.env['PATSTACK_EVALUATION_DATE'];
  // Also when another variable fails: the result would carry the wrong date.
  if (date !== undefined && isCalendarDate(date) && date !== evaluationDate) {
    const message = `PATSTACK_EVALUATION_DATE is not the evaluation date "${evaluationDate}"`;
    throw new ToolError('date-mismatch', message);
  }
  // A run that stops here or at containment reads the manifest for its mode alone.
  const { document, place } = readManifest(skill, evaluationDate);
  if (document?.failure === null) manifest = document.data;
  if (context === null) {
    findings.push(invalidSource('schema-invalid', 'The run context is invalid.', failures));
    return result('failed');
  }
  // The name of a person, held to one line wherever it comes from.
  const userName = context.operator === null ? repo.userName() : null;
  runContext = {
    interactive: context.interactive,
    assume_recommended: context.assumeRecommended,
    allow_repo_commands: context.allowRepoCommands,
    operator: context.operator ?? (userName !== null && isOperator(userName) ? userName : null),
  };

  // 2. Containment. A user root that leads nobody knows where cannot be listed either (step 4).
  const { userRoot, runReport } = context;
  const userRootLeadsIn = leadsIn(repo.root, userRoot);
  const uncontained: string[] = [];
  if (userRootLeadsIn) uncontained.push('the user root leads into the repository');
  if (runReport !== null) {
    const reportLeadsIn = leadsIn(repo.root, runReport);
    const name = 'the run report path (PATSTACK_RUN_REPORT)';
    if (reportLeadsIn) uncontained.push(`${name} leads into the repository`);
    if (reportLeadsIn === null) uncontained.push(`${name} has a link that cannot be read`);
  }
  if (uncontained.length) {
    findings.push(containment(uncontained));
    return result('blocked');
  }

  // 3. The skill package.
  if (document) loaded.push(document);
  // Before a version is judged: by the rules of its own core, the manifest may be right.
  const incompatible = document?.failure?.code === 'version-incompatible';
  if (manifest !== null || incompatible) requireCoreBlock(skill);
  const verdict = judgeManifest(document, place);
  if (verdict) {
    findings.push(verdict.finding);
    return result(verdict.status);
  }
  const declared = entries(manifest?.['contracts'], '').map(({ value }) => ({
    type: String(value['contract']),
    role: value['role'],
  }));
  const declaredFiles = new Set(declared.map(({ type }) => fileOf(type)));

  const load = ({ path, place, expected }: Installed): Loaded => {
    // Where a link that cannot be read leads is unknown: it is not followed.
    const bytes = leadsIn(repo.root, path) === false ? readBytes(path) : null;
    const document = loadDocument(bytes, place, expected, evaluationDate);
    loaded.push(document);
    return document;
  };
  const escapes = ({ path }: Installed): boolean => leadsIn(repo.root, path) === true;

  // 4. The user root, then the profiles.
  const listed = userRootLeadsIn === null ? null : listDirectory(userRoot);
  const contracts = documentNames(userRoot, listed?.names ?? [], repo.root)
    .filter((name) => declaredFiles.has(name))
    .map((name): Installed => ({
      path: join(userRoot, name),
      place: location('user', null, name),
      expected: 'contract',
    }));
  for (const contract of contracts) {
    if (!escapes(contract)) findings.push(...failureOf(load(contract)));
  }

  const scan = scanProfiles(userRoot, repo.root);
  const baselines = scan.profiles.flatMap(({ scope, id, files }) =>
    files
      .filter(({ name }) => scope === 'organization' || declaredFiles.has(name))
      .map(({ path, name }): Installed => ({
        path,
        place: location(scope, id, name),
        expected: 'baseline',
      })),
  );
  // Before anything in a profile is read, and all in one finding.
  const escaped = [
    ...scan.escapes,
    ...[...contracts, ...baselines].filter(escapes).map(({ place }) => place.token),
  ];
  if (escaped.length) {
    const tokens = byToken(escaped, (token) => token);
    findings.push(containment(tokens.map((token) => `${token} leads into the repository`)));
    return result('blocked');
  }
  const judged = judgeProfiles(scan.problems, baselines.map(load));
  findings.push(...judged);
  if (judged.some(({ severity }) => severity === 'blocking')) return result('blocked');

  // The reference standards, where no profile provides the type (PS-KNR-012). One whose name is
  // that of no type stays, to be reported.
  const standards = list(manifest?.['reference_standards'])
    .map((relative) => location('skill', place.profile, String(relative)))
    .filter(
      ({ relative }) =>
        !isBaselineName(basename(relative)) ||
        declared.some(
          ({ type }) =>
            basename(relative) === fileOf(type) &&
            !loaded.some((document) => isProfileBaseline(document, type)),
        ),
    );
  for (const standard of byToken(standards, ({ token }) => token)) {
    const path = packageFile(skill, standard.relative);
    const isNamed = isBaselineName(basename(standard.relative));
    if (!isNamed || path === null || leavesPackage(skill, path)) {
      let why = path === null ? 'not found in the package' : 'leads out of the package';
      if (!isNamed) why = PROBLEMS.misnamed;
      const summary = `The declared reference standard ${standard.token} is not read.`;
      findings.push(invalidSource('schema-invalid', summary, [`${standard.token} ${why}`]));
      continue;
    }
    const document = loadDocument(readBytes(path), standard, 'baseline', evaluationDate);
    loaded.push(document);
    findings.push(...failureOf(document));
  }

  // 5. The repository is taken to hold no contract.

  // 6. Expiry and mode.
  const expired = byToken(loaded, (document) => document.place.token);
  findings.push(...expired.flatMap((document) => expiredIn(document, evaluationDate)));
  const present = new Set(loaded.map((document) => basename(document.place.relative)));
  return {
    ...result('completed'),
    absent_contracts: declared
      .filter(({ type, role }) => role === 'consumed' && !present.has(fileOf(type)))
      .map(({ type }) => type),
    differences: [],
  };
}
