// What controls a run (core/KNOWLEDGE-RESOLUTION.md sections 1.1 and 1.2). Containment in the
// repository is not checked here (1.2 rule 2).

import { statSync, type Stats } from 'node:fs';
import { posix, win32 } from 'node:path';
import { isCalendarDate } from './checks/data.ts';

export interface RunContext {
  userRoot: string; // absolute; it can be absent
  interactive: boolean;
  assumeRecommended: boolean;
  allowRepoCommands: boolean;
  evaluationDate: string | null; // null when unset
  baseRef: string | null;
  runReport: string | null;
  operator: string | null;
}

export interface Machine {
  env: NodeJS.ProcessEnv;
  platform: NodeJS.Platform;
  home: string;
}

/** What is at the end of a path, links followed; `null` when that cannot be told. */
function stats(path: string): Stats | null {
  try {
    return statSync(path, { throwIfNoEntry: false }) ?? null;
  } catch {
    // A loop of links, or a directory that may not be searched.
    return null;
  }
}

/** Whether a value can name the operator: a non-empty single line. */
export const isOperator = (value: string): boolean =>
  value !== '' && !/[\r\n\u2028\u2029]/u.test(value);

/** A failure names the variable and what its row requires, never the value: it may be a secret. */
export function readRunContext(
  { env, platform, home }: Machine,
  resolves: (ref: string) => boolean,
): { context: RunContext; failures: [] } | { context: null; failures: string[] } {
  const paths = platform === 'win32' ? win32 : posix;
  const failures: string[] = [];

  /** A variable that is set, the empty string included, is held to its row. */
  const read = (name: string, requires: string, valid: (value: string) => boolean) => {
    const value = env[name];
    if (value === undefined) return null;
    if (!valid(value)) failures.push(`${name}: ${requires}`);
    return value;
  };
  const flag = (name: string, unset: '0' | '1'): boolean =>
    (read(name, '0 or 1', (value) => value === '0' || value === '1') ?? unset) === '1';

  /** The base directory another program's variable names; a relative one counts as unset. */
  const base = (name: string): string | null => {
    const value = env[name];
    return value !== undefined && paths.isAbsolute(value) ? value : null;
  };
  /** Not `join`, which would drop a "link/.." of the directory without following the link. */
  const below = (directory: string, ...names: string[]): string =>
    [directory, ...names].join(paths.sep);
  const defaultUserRoot = (): string => {
    const configured = base('XDG_CONFIG_HOME');
    if (configured !== null) return below(configured, 'patstack');
    if (platform !== 'win32') return below(home, '.config', 'patstack');
    return below(base('APPDATA') ?? below(home, 'AppData', 'Roaming'), 'patstack');
  };

  // Failures are reported in the order of these reads, which is that of the table.
  const userRoot = read(
    'PATSTACK_HOME',
    'an absolute path to a directory, or to nothing',
    // A link that leads nowhere passes: discovery blocks the run for it.
    (value) => paths.isAbsolute(value) && stats(value)?.isDirectory() !== false,
  );
  const interactive = flag('PATSTACK_INTERACTIVE', '1');
  const evaluationDate = read(
    'PATSTACK_EVALUATION_DATE',
    'a calendar date as YYYY-MM-DD',
    isCalendarDate,
  );
  const baseRef = read(
    'PATSTACK_BASE_REF',
    'a revision that rev-parse resolves',
    (value) => value !== '' && resolves(value),
  );
  const runReport = read(
    'PATSTACK_RUN_REPORT',
    'an absolute file path whose directory exists',
    (value) =>
      paths.isAbsolute(value) &&
      !value.endsWith('/') &&
      !value.endsWith(paths.sep) &&
      stats(value)?.isDirectory() !== true &&
      stats(paths.dirname(value))?.isDirectory() === true,
  );
  const operator = read('PATSTACK_OPERATOR', 'a non-empty single line', isOperator);
  // Both take effect only in a run that is not interactive; that is for who reads them.
  const assumeRecommended = flag('PATSTACK_ASSUME_RECOMMENDED', '0');
  const allowRepoCommands = flag('PATSTACK_ALLOW_REPO_COMMANDS', '0');

  if (failures.length > 0) return { context: null, failures };
  return {
    context: {
      userRoot: userRoot ?? defaultUserRoot(),
      interactive,
      assumeRecommended,
      allowRepoCommands,
      evaluationDate,
      baseRef,
      runReport,
      operator,
    },
    failures: [],
  };
}
