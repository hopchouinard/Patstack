// Finds and validates what governs a run, and says whether the run can go on: the order of
// discovery, its stops and its result (core/KNOWLEDGE-RESOLUTION.md section 3). What each step
// has to know is in the module it calls.

import { readFileSync, realpathSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import { entries, isCalendarDate, list, type Mapping } from './checks/data.ts';
import { isEffective, readRecord } from './checks/document.ts';
import { primaryType } from './checks/report-lifecycle.ts';
import { isOperator, readRunContext, type Machine } from './context.ts';
import { admitted, readContracts, type RepositoryContract } from './contracts.ts';
import type { Difference } from './differences.ts';
import { ToolError } from './errors.ts';
import { openRepository, trustedRevision, type TrustedRevision } from './git.ts';
import { loadDocument, type Loaded } from './loading.ts';
import { inside, leadsInside, location, resolveRoot, type Location } from './location.ts';
import {
  documentNames,
  examine,
  isBaselineName,
  list as listDirectory,
  scanProfiles,
  type ProfileProblem,
} from './profiles.ts';
import { CORE_VERSION, hasForm, readTag } from './schemas.ts';
import type { Finding, Source } from './types.ts';
import { cut, excerpt, visible } from './visible.ts';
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
    options: { id: 'use-trusted' | 'use-working-tree'; mode: Mode; findings: Identified[] }[];
  } | null;
}

/** A document that discovery is about to read. */
interface Installed {
  path: string;
  place: Location;
  expected: 'contract' | 'baseline';
}

// The order of `sources`, before the repository: a reference standard stands with the manifest,
// though it is read last.
const SCOPES: Location['scope'][] = ['skill', 'user', 'organization', 'team'];

const BEGIN_MARKER = /^<!-- patstack-core:begin (\S+) -->$/;

const PROBLEMS: Record<ProfileProblem['reason'], string> = {
  misnamed: 'does not match the baseline filename pattern',
  misplaced: 'is outside every profile directory',
  'not-a-profile-id': 'has a name that is not a profile id',
  'not-a-place':
    'is not a directory profiles/organization/ or profiles/team/, the places of profiles',
  'dead-link': 'is a link that leads nowhere',
  unlistable: 'cannot be listed',
};

// The token of the user root itself does not have the form of a path token.
const USER_ROOT = location('user', null, '').token;
/** What a finding calls the place of a token, which can be as long as a file name. */
const nameOf = (token: string): string => (token === USER_ROOT ? 'the user root' : excerpt(token));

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
 * The path of a file of the package, or why there is none. Each directory is found in the listing
 * of the one above, so that letter case counts and ".." leads nowhere.
 */
function packageFile(
  skill: string,
  relative: string,
): { path: string; missing: null } | { path: null; missing: string } {
  let at = skill;
  for (const name of relative.split('/')) {
    const listing = listDirectory(at);
    if (!listing && ['directory', 'unlistable'].includes(examine(at))) {
      return { path: null, missing: 'is in a directory that cannot be listed' };
    }
    if (!listing?.names.includes(name)) return { path: null, missing: 'not found in the package' };
    at = join(at, name);
  }
  return { path: at, missing: null };
}

/** Whether a link takes a file of the package out of it. One that is dead takes it nowhere. */
function leavesPackage(skill: string, path: string): boolean {
  try {
    return inside(realpathSync.native(skill), realpathSync.native(path)) === null;
  } catch {
    return false;
  }
}

/**
 * The manifest, or no document when the package has none, and the place that names it: by its id,
 * else by the name of the package's directory, as it was `typed` when that is a name.
 */
function readManifest(
  skill: string,
  typed: string,
  evaluationDate: string,
): { document: Loaded | null; place: Location; missing: string | null } {
  const name = 'patstack.yaml';
  const isId = (value: unknown): value is string => hasForm('kebab-id', value);
  const directory = [typed, skill].map((path) => basename(path)).find(isId);
  const placeOf = (id: string) => location('skill', id, name);
  const place = placeOf(directory ?? 'unidentified');
  const { path, missing } = packageFile(skill, name);
  if (path === null) return { document: null, place, missing };
  const read = loadDocument(readBytes(path), place, 'skill-manifest', evaluationDate);
  const id = read.data['id'];
  const document = isId(id) ? { ...read, place: placeOf(id) } : read;
  return { document, place: document.place, missing };
}

/** The tool cannot judge by the rules of a core it does not have. */
function requireCoreBlock(skill: string): void {
  const { path } = packageFile(skill, 'SKILL.md');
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

/** The finding of an invalid document; `version` says which one, where a path can have two. */
function failureOf({ place, failure }: Loaded, version?: string): Finding[] {
  if (failure === null) return [];
  const { step, code, message, line } = failure;
  const name = nameOf(place.token);
  const at = line === null ? name : `${name} line ${String(line)}`;
  // "0" is the reading of the file, which is no step of the validation order.
  const evidence = [
    `${at}: ${excerpt(message)}`,
    ...(step === '0' ? [] : [`validation step ${step}`]),
    ...(version === undefined ? [] : [`read ${version}`]),
  ];
  return [invalidSource(code, `${name} fails validation and is excluded.`, evidence)];
}

/** Why the manifest ends the run, or `null` when it does not. */
function judgeManifest(
  document: Loaded | null,
  place: Location,
  missing: string | null,
): { status: 'blocked' | 'failed'; finding: Finding } | null {
  const name = nameOf(place.token);
  if (document === null) {
    const summary = 'The manifest of the skill package is not there or cannot be reached.';
    const finding = invalidSource('schema-invalid', summary, [`${name} ${missing ?? ''}`]);
    return { status: 'failed', finding };
  }
  if (document.failure?.code === 'version-incompatible') {
    const version = excerpt(readTag(document.data)?.version ?? 'unknown');
    const finding: Finding = {
      kind: 'drift',
      code: 'version-incompatible',
      severity: 'blocking',
      summary: `${name} is written for another version of the core.`,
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

/** What is wrong with the versions of the repository's contracts, once for each. */
function invalidVersions(contracts: RepositoryContract[], { commit }: TrustedRevision): Finding[] {
  // Without version control there is one version, which is trusted and needs no name.
  const revision = commit === null ? undefined : `at the trusted revision ${commit}`;
  return contracts.flatMap(({ trusted, provisional }) => [
    ...(trusted ? failureOf(trusted, revision) : []),
    ...(provisional ? failureOf(provisional, 'in the working tree') : []),
  ]);
}

const NO_TRUSTED_REVISION: Finding = {
  kind: 'authority',
  code: 'no-trusted-revision',
  severity: 'blocking',
  summary: 'The reviewed state of the repository is unknown, and nobody can be asked.',
  evidence: [
    'the repository has a remote-tracking branch, and refs/remotes/origin/HEAD does not resolve ' +
      'or is not a symbolic ref',
    'set PATSTACK_BASE_REF to the revision that holds the reviewed contracts, by its full name, ' +
      'for example refs/remotes/origin/main',
  ],
};

const unconfirmed = (differences: Difference[]): Finding => ({
  kind: 'authority',
  code: 'provisional-unconfirmed',
  severity: 'warning',
  summary: 'The working tree has changes to contracts that nobody confirmed. They do not apply.',
  evidence: differences.map(({ text }) => cut(text)),
});

/** The approved records past their date in a valid document that applies to the run. */
function expiredIn(document: Loaded, evaluationDate: string): Finding[] {
  const { place, expected, failure, data, parsed } = document;
  if (failure !== null || parsed === null) return [];
  // Nothing in a proposed contract is in effect (PS-KNR-005). A baseline has no status.
  if (expected === 'contract' && data['status'] !== 'approved') return [];
  return parsed.records.flatMap((block): Finding[] => {
    const record = readRecord(block).record?.value;
    if (record?.['status'] !== 'approved' || isEffective(record, evaluationDate)) return [];
    const item = `${nameOf(place.token)}#${excerpt(String(record['id']))}`;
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

function sourceOf(
  { place, expected, failure, data, tagged }: Loaded,
  trust: Source['trust'] = 'trusted',
): Source {
  const source: Source = {
    path: place.token,
    trust,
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
 * The mode table (core/SKILL-CONTRACT.md section 4.1), for the contracts of the repository that
 * apply. Without a valid manifest nobody knows whether the skill has a primary one.
 */
function modeOf(manifest: Mapping | null, loaded: Loaded[], contracts: Loaded[]): Mode {
  if (manifest === null) return 'raw-bootstrap';
  const primary = primaryType(manifest);
  if (primary === null) return 'contract-execution';
  const isApproved = contracts.some(
    ({ place, failure, data }) =>
      place.relative === fileOf(primary) && failure === null && data['status'] === 'approved',
  );
  if (isApproved) return 'contract-execution';
  return loaded.some((document) => isProfileBaseline(document, primary))
    ? 'policy-bootstrap'
    : 'raw-bootstrap';
}

/** Numbers findings, after as many as came before them. */
const identify = (findings: Finding[], before = 0): Identified[] =>
  findings.map((finding, index) => ({
    id: `F-${String(before + index + 1).padStart(3, '0')}`,
    ...finding,
  }));

interface Read {
  manifest: Mapping | null;
  loaded: Loaded[];
  contracts: RepositoryContract[];
  revision: TrustedRevision;
  interactive: boolean;
  evaluationDate: string;
}

/**
 * The mode, or the question that decides it, and what was found, expiry in every document
 * included. `before` is the number of findings that came earlier.
 */
function judgeRepository(
  { manifest, loaded, contracts, revision, interactive, evaluationDate }: Read,
  before: number,
): Pick<DiscoverResult, 'mode' | 'question'> & { found: Finding[] } {
  /** What holds when the content of the working tree is admitted, or is not. */
  const outcome = (workingTree: boolean): { mode: Mode; expired: Finding[] } => {
    const applying = admitted(contracts, workingTree);
    const documents = byToken([...loaded, ...applying], ({ place }) => place.token);
    return {
      mode: modeOf(manifest, loaded, applying),
      expired: documents.flatMap((document) => expiredIn(document, evaluationDate)),
    };
  };
  const invalid = invalidVersions(contracts, revision);
  const differences = contracts.flatMap((contract) => contract.differences);
  const trusted = outcome(false);
  if (!differences.length || !interactive) {
    const doubts = differences.length ? [unconfirmed(differences)] : [];
    return {
      mode: trusted.mode,
      question: null,
      found: [...invalid, ...doubts, ...trusted.expired],
    };
  }

  // Only the operator can say which version applies (PS-AUT-007).
  const working = outcome(true);
  const without = (findings: Finding[], others: Finding[]): Finding[] => {
    const known = new Set(others.map((finding) => JSON.stringify(finding)));
    return findings.filter((finding) => !known.has(JSON.stringify(finding)));
  };
  const ofTrusted = without(trusted.expired, working.expired);
  const ofWorking = without(working.expired, trusted.expired);
  const found = [...invalid, ...without(trusted.expired, ofTrusted)];
  const count = before + found.length;
  return {
    mode: null,
    question: {
      topic: 'patstack.provisional',
      recommended: revision.commit === null ? 'use-working-tree' : 'use-trusted',
      options: [
        { id: 'use-trusted', mode: trusted.mode, findings: identify(ofTrusted, count) },
        {
          id: 'use-working-tree',
          mode: working.mode,
          findings: identify(ofWorking, count + ofTrusted.length),
        },
      ],
    },
    found,
  };
}

export function discover(options: DiscoverOptions): DiscoverResult {
  const { evaluationDate, machine } = options;
  // The real path, to which names can be joined: `join` drops a "link/.." without following it.
  const skill = resolveRoot(options.skill);
  const repo = openRepository(options.repo, machine.env);
  const loaded: Loaded[] = [];
  const findings: Finding[] = [];
  let runContext: DiscoverResult['run_context'] = null;
  let manifest: Mapping | null = null;
  let revision: TrustedRevision | null = null;
  let contracts: RepositoryContract[] = [];

  const result = (status: DiscoverResult['stage']['status']): DiscoverResult => ({
    run_context: runContext,
    stage: { stage: 'discover' as const, status },
    trusted_revision: revision,
    sources: [
      ...[...loaded]
        .sort((a, b) => SCOPES.indexOf(a.place.scope) - SCOPES.indexOf(b.place.scope))
        .map((document) => sourceOf(document)),
      ...contracts.flatMap(({ trusted, provisional }) => [
        ...(trusted ? [sourceOf(trusted)] : []),
        ...(provisional ? [sourceOf(provisional, 'provisional')] : []),
      ]),
    ],
    absent_contracts: null,
    findings: identify(findings),
    differences: null,
    // Every stop comes before a contract of the repository is read.
    mode: modeOf(manifest, loaded, []),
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
  const { document, place, missing } = readManifest(skill, options.skill, evaluationDate);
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
    operator:
      context.operator ?? (userName !== null && isOperator(userName) ? visible(userName) : null),
  };

  // 2. Containment. A user root that leads nobody knows where cannot be listed either (step 4).
  const { runReport } = context;
  const userRootLeadsIn = leadsIn(repo.root, context.userRoot);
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
  const verdict = judgeManifest(document, place, missing);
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
  const listed = userRootLeadsIn === null ? null : listDirectory(context.userRoot);
  // The real path, as for the package. What cannot be listed has nothing to join a name to.
  const userRoot = listed?.real ?? context.userRoot;
  const userDocuments = documentNames(userRoot, listed?.names ?? [], repo.root);
  const userContracts = userDocuments
    .filter((name) => declaredFiles.has(name))
    .map((name): Installed => ({
      path: join(userRoot, name),
      place: location('user', null, name),
      expected: 'contract',
    }));
  for (const contract of userContracts) {
    if (!escapes(contract)) findings.push(...failureOf(load(contract)));
  }
  // A name that is not UTF-8 may be meant for a declared type. One that is declared failed above.
  for (const name of userDocuments) {
    if (declaredFiles.has(name) || examine(join(userRoot, name)) !== 'absent') continue;
    const why = `${nameOf(location('user', null, name).token)} is listed and cannot be found`;
    findings.push(invalidSource('schema-invalid', `${why}, so it is not read.`, [why]));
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
    ...[...userContracts, ...baselines].filter(escapes).map(({ place }) => place.token),
  ];
  if (escaped.length) {
    const tokens = byToken(escaped, (token) => token);
    findings.push(containment(tokens.map((token) => `${nameOf(token)} leads into the repository`)));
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
    const { path, missing } = packageFile(skill, standard.relative);
    const isNamed = isBaselineName(basename(standard.relative));
    if (!isNamed || path === null || leavesPackage(skill, path)) {
      const why = isNamed ? (missing ?? 'leads out of the package') : PROBLEMS.misnamed;
      const name = nameOf(standard.token);
      const summary = `The declared reference standard ${name} is not read.`;
      findings.push(invalidSource('schema-invalid', summary, [`${name} ${why}`]));
      continue;
    }
    const document = loadDocument(readBytes(path), standard, 'baseline', evaluationDate);
    loaded.push(document);
    findings.push(...failureOf(document));
  }

  // 5. The repository.
  revision = trustedRevision(repo, context.baseRef);
  if (revision.basis === 'none' && !context.interactive && repo.hasRemote()) {
    findings.push(NO_TRUSTED_REVISION);
    return result('blocked');
  }
  const names = byToken([...declaredFiles], (name) => name);
  contracts = readContracts(repo, revision, names, evaluationDate);

  // 6. Expiry and mode.
  const { interactive } = context;
  const run = { manifest, loaded, contracts, revision, interactive, evaluationDate };
  const { mode, question, found } = judgeRepository(run, findings.length);
  findings.push(...found);
  const present = new Set([
    ...loaded.map((document) => basename(document.place.relative)),
    // In either version: a contract that exists under one answer only is not absent.
    ...contracts.filter((c) => c.trusted ?? c.provisional).map(({ name }) => name),
  ]);
  return {
    ...result('completed'),
    absent_contracts: declared
      .filter(({ type, role }) => role === 'consumed' && !present.has(fileOf(type)))
      .map(({ type }) => type),
    differences: contracts.flatMap(({ differences }) => differences),
    mode,
    question,
  };
}
