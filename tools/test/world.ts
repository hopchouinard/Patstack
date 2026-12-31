// A skill package, a user root and a repository for discovery to read.

import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { expect } from 'vitest';
import { entries, isMapping, type Mapping } from '../src/checks/data.ts';
import { checkReport } from '../src/checks/report.ts';
import { discover, type DiscoverOptions, type DiscoverResult } from '../src/discover.ts';
import { CORE_VERSION, validateSchema } from '../src/schemas.ts';
import { readYamlFile } from '../src/yaml.ts';
import { fixturesDir } from './expectations.ts';
import { repository, tree, write } from './tree.ts';

export const DATE = '2026-12-03';

const fixture = (path: string): string => readFileSync(join(fixturesDir, 'valid', path), 'utf8');

export const MANIFEST = fixture('skill-manifest/002-code-review.yaml');

/** The canonical core block, as a package carries it. */
export const BLOCK = readFileSync(
  resolve(import.meta.dirname, '../../core/CORE-INSTRUCTIONS.md'),
  'utf8',
)
  .replace(/^[^]*?\n(?=<!-- patstack-core:begin )/, '')
  .replace(/(?<=\n<!-- patstack-core:end -->\n)[^]*$/, '');

const PACKAGE: Record<string, string | null> = {
  'patstack.yaml': MANIFEST,
  'SKILL.md': `---\nname: code-review\ndescription: d\n---\n\n${BLOCK}\n## Execution\n`,
  'references/REVIEW.md': fixture('baseline/002-reference-standard.md'),
};

type Files = Record<string, string>;

export interface World {
  skill: string;
  user: string;
  repo: string;
  run: (overrides?: Partial<DiscoverOptions>) => DiscoverResult;
}

/**
 * `skill` replaces files of a `code-review` package, or removes those that are `null`. Without
 * `user` there is no user root. `repo` is committed, and `working` written after it; without
 * both there is no version control, which costs no process.
 */
export function world({
  skill = {},
  user = {},
  repo,
  working = {},
  env = {},
}: {
  skill?: Record<string, string | null>;
  user?: Files;
  repo?: Files;
  working?: Files;
  env?: Files;
} = {}): World {
  const under = (dir: string, files: Files): Files =>
    Object.fromEntries(Object.entries(files).map(([path, text]) => [`${dir}/${path}`, text]));
  const kept = Object.entries({ ...PACKAGE, ...skill }).flatMap(([path, text]) =>
    text === null ? [] : [[path, text] as const],
  );
  const root = tree({
    ...under('code-review', Object.fromEntries(kept)),
    ...under('home/.config/patstack', user),
  });
  const repoRoot = repo ? repository(repo) : tree();
  write(repoRoot, working);

  const home = join(root, 'home');
  const options: DiscoverOptions = {
    skill: join(root, 'code-review'),
    repo: repoRoot,
    evaluationDate: DATE,
    // Without the configuration of whoever runs the tests.
    machine: {
      env: { PATH: process.env['PATH'], HOME: home, ...env },
      platform: 'linux',
      home,
    },
  };
  return {
    skill: options.skill,
    user: join(home, '.config', 'patstack'),
    repo: repoRoot,
    run: (overrides = {}) => {
      const given = { ...options, ...overrides };
      const result = discover(given);
      expect(problems(result, given.skill)).toEqual([]);
      return result;
    },
  };
}

function skillManifest(skill: string): Mapping | null {
  try {
    const { data, violations } = readYamlFile(readFileSync(join(skill, 'patstack.yaml')));
    const valid = !violations.length && !validateSchema('skill-manifest', data).length;
    return valid && isMapping(data) ? data : null;
  } catch {
    return null;
  }
}

/** What the report checks find in the smallest run report that carries the result. */
export function problems(result: DiscoverResult, skill: string): string[] {
  // A run that asks needs one report per option.
  expect(result.question).toBeNull();
  const manifest = skillManifest(skill);
  const { status } = result.stage;
  const interactive = result.run_context?.interactive ?? true;
  const isCompleted = status === 'completed';

  const later = (stage: string, reason?: string) => {
    if (!isCompleted) return { stage, status: 'skipped', reason: 'upstream-blocked' };
    return reason === undefined
      ? { stage, status: 'completed' }
      : { stage, status: 'skipped', reason };
  };
  const report = {
    patstack: `run-report/${CORE_VERSION}`,
    skill: { id: manifest?.['id'] ?? 'code-review', version: manifest?.['version'] ?? '0.1.0' },
    run_id: 'run-1',
    operator: result.run_context?.operator ?? 'unidentified',
    evaluation_date: DATE,
    interactive,
    mode: result.mode,
    stages: [
      result.stage,
      later('bootstrap', result.mode === 'contract-execution' ? 'no-primary-contract' : undefined),
      later('resolve'),
      later('persist', interactive ? 'nothing-to-persist' : 'non-interactive'),
      later('execute'),
      { stage: 'validate', status: 'completed' },
    ],
    sources: result.sources,
    instructions: [],
    resolved: [],
    overridden: [],
    questions: [],
    writes: [],
    proposals: [],
    findings: result.findings,
    verification: entries(manifest?.['verification'], '').map(({ value }) => ({
      check: value['id'],
      required: value['required'],
      status: isCompleted ? 'passed' : 'not-run',
      evidence: [],
    })),
    blocked_actions: [],
    effects: {
      declared: manifest?.['effects'] ?? 'read-only',
      observed: 'read-only',
      escalation_approved: false,
    },
    outcome: isCompleted ? 'succeeded' : status,
  };
  return checkReport(report, [], validateSchema('run-report', report), manifest).flatMap(
    ({ check, violations }) => violations.map(({ message }) => `${check}: ${message}`),
  );
}
