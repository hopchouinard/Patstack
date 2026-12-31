// The arguments, the output and the exit code of each command (PS-EXE-011). What `discover` has to
// know of the environment, the machine and the working directory is read here.

import { realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, sep } from 'node:path';
import { parseArgs, type ParseArgsOptionsConfig } from 'node:util';
import { loadBaselines, type Baselines } from './baselines.ts';
import { isCalendarDate } from './checks/data.ts';
import { discover } from './discover.ts';
import { ToolError } from './errors.ts';
import { repositoryRoot } from './git.ts';
import { inside, resolveRoot, resolveRoots, type Roots } from './location.ts';
import { loadManifest } from './manifest.ts';
import { CORE_VERSION } from './schemas.ts';
import type { DocumentResult, Kind } from './types.ts';
import { isKind, validateFile, type ValidateOptions } from './validate.ts';

const VALIDATE_USAGE =
  'patstack validate <file>... --evaluation-date YYYY-MM-DD ' +
  '[--kind <kind>] [--repo-root <dir>] [--user-root <dir>] [--manifest <file>]';
const DISCOVER_USAGE =
  'patstack discover --skill <dir> --evaluation-date YYYY-MM-DD [--repo <dir>]';

const VALIDATE_OPTIONS = {
  'evaluation-date': { type: 'string' },
  kind: { type: 'string' },
  'repo-root': { type: 'string' },
  'user-root': { type: 'string' },
  manifest: { type: 'string' },
} as const;
const DISCOVER_OPTIONS = {
  skill: { type: 'string' },
  'evaluation-date': { type: 'string' },
  repo: { type: 'string' },
} as const;

const DOCUMENT_GAPS = ['CHK-029', 'CHK-031', 'CHK-033'];
const MANIFEST_GAPS = ['CHK-001', 'CHK-003', 'CHK-007', 'CHK-008', 'CHK-010', 'CHK-012', 'CHK-015'];

// What is wrong with one file, so that every such file can be named at once.
const FILE_PROBLEMS = new Set(['usage', 'unknown-kind', 'unsupported-kind', 'manifest-mismatch']);

export interface Outcome {
  exitCode: 0 | 1 | 2;
  output: unknown;
}

interface Arguments {
  files: string[];
  evaluationDate: string;
  kind: Kind | null;
  roots: Roots;
  manifest: string | null;
}

const usage = (message: string, line: string): ToolError =>
  new ToolError('usage', `${message}; usage: ${line}`);

function parse<Options extends ParseArgsOptionsConfig>(
  argv: string[],
  options: Options,
  line: string,
) {
  let parsed;
  try {
    parsed = parseArgs({ args: argv, tokens: true, allowPositionals: true, options });
  } catch (error) {
    throw usage(error instanceof Error ? error.message : String(error), line);
  }
  // The last value would win in silence, and could turn a failure into a pass.
  const names = parsed.tokens.flatMap((token) => (token.kind === 'option' ? [token.name] : []));
  const repeated = names.find((name, index) => names.indexOf(name) !== index);
  if (repeated !== undefined) throw usage(`--${repeated} is given more than once`, line);
  return parsed;
}

function readDate(value: string | undefined, line: string): string {
  if (value === undefined) throw usage('--evaluation-date is required', line);
  if (!isCalendarDate(value)) throw usage(`"${value}" is not a date`, line);
  return value;
}

function readArguments(argv: string[]): Arguments {
  const { values, positionals } = parse(argv, VALIDATE_OPTIONS, VALIDATE_USAGE);
  const [command, ...files] = positionals;
  if (command !== 'validate') {
    const message = command === undefined ? 'no command' : `unknown command "${command}"`;
    throw usage(message, `${VALIDATE_USAGE}, or ${DISCOVER_USAGE}`);
  }
  if (!files.length) throw usage('no files', VALIDATE_USAGE);
  const evaluationDate = readDate(values['evaluation-date'], VALIDATE_USAGE);

  const { kind = null } = values;
  if (kind !== null && !isKind(kind)) {
    throw usage(`"${kind}" is not a kind this tool handles`, VALIDATE_USAGE);
  }
  const roots = { repoRoot: values['repo-root'] ?? null, userRoot: values['user-root'] ?? null };
  return { files, evaluationDate, kind, roots, manifest: values.manifest ?? null };
}

function validateAll(files: string[], options: ValidateOptions): DocumentResult[] {
  const documents: DocumentResult[] = [];
  const problems: ToolError[] = [];
  for (const file of files) {
    try {
      documents.push(validateFile(file, options));
    } catch (error) {
      if (!(error instanceof ToolError) || !FILE_PROBLEMS.has(error.code)) throw error;
      problems.push(error);
    }
  }
  const [first] = problems;
  if (first) throw new ToolError(first.code, problems.map((p) => p.message).join('; '));
  return documents;
}

function notImplemented(documents: DocumentResult[]): string[] {
  const kinds = new Set(documents.map((d) => d.kind));
  const hasDocuments = (['contract', 'baseline', 'decision-record'] as const).some((kind) =>
    kinds.has(kind),
  );
  return [
    ...(kinds.has('skill-manifest') ? MANIFEST_GAPS : []),
    ...(hasDocuments ? DOCUMENT_GAPS : []),
  ].sort();
}

function validate(argv: string[]): Outcome {
  const { files, evaluationDate, kind, roots: given, manifest: named } = readArguments(argv);
  const roots = resolveRoots(given);
  // Wrapped, so that finding none is remembered too.
  let loaded: { found: Baselines | null } | undefined;
  const baselines =
    roots.user === null
      ? null
      : () => (loaded ??= { found: loadBaselines(roots, evaluationDate) }).found;

  const manifest = named === null ? null : loadManifest(named);

  const documents = validateAll(files, { evaluationDate, kind, roots, baselines, manifest });
  const failed = documents.filter((d) => d.checks.some((c) => c.status === 'fail')).length;
  return {
    exitCode: failed ? 1 : 0,
    output: {
      tool: 'patstack validate',
      core: CORE_VERSION,
      evaluation_date: evaluationDate,
      documents,
      not_implemented: notImplemented(documents),
      summary: { documents: documents.length, failed },
    },
  };
}

function runDiscover(argv: string[]): Outcome {
  const { values, positionals } = parse(argv, DISCOVER_OPTIONS, DISCOVER_USAGE);
  const [extra] = positionals.slice(1);
  if (extra !== undefined) throw usage(`unexpected argument "${extra}"`, DISCOVER_USAGE);
  if (values.skill === undefined) throw usage('--skill is required', DISCOVER_USAGE);
  const evaluationDate = readDate(values['evaluation-date'], DISCOVER_USAGE);
  const repo = resolveRoot(values.repo ?? '.');
  resolveRoot(values.skill);
  // As it was named, because the directory names the skill when its manifest does not. Not
  // `resolve`, which would drop a "link/.." without following the link.
  const skill = isAbsolute(values.skill) ? values.skill : `${process.cwd()}${sep}${values.skill}`;

  // A launcher that leads to a working clone of Pat Stack would let the content under review
  // decide how it is judged.
  const root = repositoryRoot(repo);
  if (inside(root, realpathSync.native(import.meta.dirname))) {
    const message = `the code of this tool lies in the repository "${root}" it is asked about`;
    throw new ToolError('tool-in-repository', message);
  }

  const machine = { env: process.env, platform: process.platform, home: homedir() };
  const result = discover({ skill, repo, evaluationDate, machine });
  return {
    exitCode: result.stage.status === 'completed' ? 0 : 1,
    output: {
      tool: 'patstack discover',
      core: CORE_VERSION,
      evaluation_date: evaluationDate,
      ...result,
    },
  };
}

/** Whether the command is `discover`, wherever the options stand; what is wrong is for its reader. */
function isDiscover(argv: string[]): boolean {
  const options = { ...VALIDATE_OPTIONS, ...DISCOVER_OPTIONS };
  const { positionals } = parseArgs({ args: argv, strict: false, allowPositionals: true, options });
  return positionals[0] === 'discover';
}

/** The outcome for anything that stops the tool before it has a result. */
function failure(tool: string, error: unknown): Outcome {
  const message = error instanceof Error ? error.message : String(error);
  let code = 'internal';
  if (error instanceof ToolError) code = error.code;
  // A file system refusal, such as a directory that may not be listed. Node names the path.
  else if (error instanceof Error && 'syscall' in error) code = 'usage';
  return { exitCode: 2, output: { tool, error: { code, message } } };
}

export function main(argv: string[]): Outcome {
  const [tool, run] = isDiscover(argv)
    ? (['patstack discover', runDiscover] as const)
    : (['patstack validate', validate] as const);
  try {
    return run(argv);
  } catch (error) {
    return failure(tool, error);
  }
}
