# Pat Stack tools

Pat Stack describes how AI agent skills declare what they do, and how a project writes down its rules and decisions in files those skills read. The tools here check such files against the written specification in [`core/`](../core/). They read and report; they change nothing.

| Command             | What it answers                                                                     |
| ------------------- | ----------------------------------------------------------------------------------- |
| `patstack validate` | Do these files follow the specification?                                            |
| `patstack discover` | Which files govern a run of this skill here, are they valid, and can the run go on? |

The resolver, which would say which rule or decision applies to a question, does not exist yet.

## Running it

It needs Node 26 or later. There is no build step.

```sh
cd tools
pnpm install
cd ..
node tools/src/cli.ts validate <file>... --evaluation-date YYYY-MM-DD
```

`discover` refuses to judge the repository that holds its own code. To use it for real work, [install it](#installing-it-for-agents).

## Validating files

`patstack validate` checks the files it is given, one by one.

It accepts five kinds of file:

| Kind              | What it is                                                                              |
| ----------------- | --------------------------------------------------------------------------------------- |
| `skill-manifest`  | a skill's `patstack.yaml`                                                               |
| `contract`        | a Markdown file of rules and decisions for a repository or a user, such as `REVIEW.md`  |
| `baseline`        | the same, published by an organization or a team                                        |
| `decision-record` | one decision in a file of its own, YAML or JSON, or in the front matter of a `.md` file |
| `run-report`      | the JSON file in which a skill reports what one run did                                 |

### Example

Run from the repository root, on a decision record whose `value` disagrees with the option it says was selected:

```sh
node tools/src/cli.ts validate \
  schemas/fixtures/invalid/decision-record/012-value-disagrees-with-selected.yaml \
  --evaluation-date 2026-12-28
```

It exits with code 1 and prints:

```json
{
  "tool": "patstack validate",
  "core": "0.1",
  "evaluation_date": "2026-12-28",
  "documents": [
    {
      "path": "schemas/fixtures/invalid/decision-record/012-value-disagrees-with-selected.yaml",
      "source": null,
      "kind": "decision-record",
      "schema_valid": true,
      "checks": [
        {
          "check": "CHK-013",
          "status": "pass",
          "violations": [],
          "not_checked": []
        },
        {
          "check": "CHK-025",
          "status": "pass",
          "violations": [],
          "not_checked": []
        },
        {
          "check": "CHK-027",
          "status": "fail",
          "violations": [
            {
              "assertion": "option-value",
              "message": "/value: not the value of option \"three\"",
              "line": null,
              "pointer": "/value"
            }
          ],
          "not_checked": []
        }
      ]
    }
  ],
  "not_implemented": ["CHK-029", "CHK-031", "CHK-033"],
  "summary": {
    "documents": 1,
    "failed": 1
  }
}
```

The output is always JSON on standard output, errors included.

- `status` is `pass`, `fail` or `not-applicable`.
- `schema_valid` says whether the data could be read and matches its schema. It is `null` for a file written for another core version, which this version's schema cannot judge, or `false` when such a file also breaks the YAML subset.
- `source` is the file's place under a root, such as `repo:REVIEW.md`, or `null`.
- `not_checked` lists the parts of a check that could not be run.
- A violation whose `assertion` is `schema` is one that `schema_valid` already reports. A check that fails for nothing else is left out of a fixture's `failed_checks` ([CONFORMANCE section 3.3](../core/CONFORMANCE.md#33-expectationsjson)).
- `not_implemented` lists the checks that would apply to these files but do not exist yet.
- `summary.failed` counts the files with at least one failing check.

### Options

| Option                         | Meaning                                                                                                                                                                                                                                                                                                                            |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--evaluation-date YYYY-MM-DD` | Required. The date on which expiry is judged. The tool never reads the clock, so the same command gives the same result on any day.                                                                                                                                                                                                |
| `--kind <kind>`                | One of the five kinds. Normally a file says what it is in its `patstack:` tag; use this for a file too broken to say. It applies to every file of the command.                                                                                                                                                                     |
| `--repo-root <dir>`            | The repository the files belong to. Enables the checks of where a file sits and what it is called.                                                                                                                                                                                                                                 |
| `--user-root <dir>`            | The directory holding a user's own contracts and the installed `profiles/organization/<id>/` and `profiles/team/<id>/` baselines. Enables the location checks there, and the check that a repository contract does not copy a mandatory organization rule. When `--repo-root` is also given, it must not be inside the repository. |
| `--manifest <file>`            | The manifest of the skill whose run reports are checked. See [Run reports](#run-reports).                                                                                                                                                                                                                                          |

An option cannot be given twice.

Only files are accepted, never directories: finding documents is the work of [`patstack discover`](#discovering-what-governs-a-run).

**Templates and reference standards that live inside a repository are validated without `--repo-root`.** They are a skill's starting material, not the repository's own contracts, so judged as part of the repository they look misplaced. Their place is checked together with the whole skill package, which no tool does yet.

With `--user-root`, the installed organization baselines are read when a repository contract has to be compared with them. If one of them is broken, the command stops with `invalid-baseline` rather than compare against it. Validate the baseline itself to see what is wrong with it. A Markdown file directly in `profiles/organization/`, outside every profile directory, stops the command the same way (a `README.md` or another reserved name is fine there): move it into its profile directory. So does a misspelled directory of profiles, such as `Profiles/` or `profiles/organisation/`, or an `organization/` or `team/` directly in the user root: its place is `profiles/organization/` or `profiles/team/`.

If no organization baseline is installed under the user root, there is nothing to compare with and CHK-030 is `not-applicable`. If you expected a comparison, check the path you gave to `--user-root`.

### Run reports

```sh
node tools/src/cli.ts validate report.json --manifest path/to/patstack.yaml --evaluation-date YYYY-MM-DD
```

A run report is a claim that an agent makes about its own run. The checks say whether the claim holds together: whether the outcome follows from the stages and the checks, whether a human approved every write, whether every decision came from a source that may be used. **They cannot say whether the claim is true.** That takes a comparison with what really happened, which is the work of the behavioural harness, and it does not exist yet.

Without `--manifest` the report is still checked, except for what only the manifest can tell: the mode the run had to take, the checks it had to report and the effects the skill declares. The output names these under `not_checked`. A manifest that is broken, or that is of another skill or version than the report, stops the command, because a report judged by the wrong manifest would get a wrong answer.

The file has to be JSON. YAML that is not JSON is a violation, and so is a key given twice. A report of another core version fails CHK-053, and no other check runs on it.

### Exit codes

| Code | Meaning                                                            |
| ---- | ------------------------------------------------------------------ |
| `0`  | No violations.                                                     |
| `1`  | At least one file has a violation.                                 |
| `2`  | No result: the output is `{"tool", "error": {"code", "message"}}`. |

| Error code              | Cause                                                                                                                                           |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `usage`                 | Wrong arguments, or a file or directory that cannot be read.                                                                                    |
| `unknown-kind`          | A file has no readable `patstack:` tag and no `--kind` was given.                                                                               |
| `unsupported-kind`      | A file is tagged as a kind this tool does not handle.                                                                                           |
| `invalid-manifest`      | The file given to `--manifest` fails the checks of a manifest.                                                                                  |
| `manifest-mismatch`     | A run report is of another skill, or another version of it, than the manifest.                                                                  |
| `invalid-baseline`      | An installed organization baseline is broken or misplaced, a directory of profiles is misspelled or misplaced, or a profile link leads nowhere. |
| `context-in-repository` | The user root, a profile or a baseline leads into the repository, or through a link in it.                                                      |
| `internal`              | A fault in the tool.                                                                                                                            |

A file that cannot be taken is never skipped: every such file is named, and no results are printed.

### What is not checked

**A clean result is not a claim that a skill conforms to Pat Stack.** It says only that the checks listed in the output found nothing in the files you named.

Not implemented:

| Checks                                | What they would cover                    |
| ------------------------------------- | ---------------------------------------- |
| CHK-029                               | Changes between revisions of a document. |
| CHK-031                               | Whether an exception to a rule is valid. |
| CHK-033                               | A scan for secrets.                      |
| CHK-001, 003, 007, 008, 010, 012, 015 | A skill package as a whole.              |

Implemented only in part, and reported under `not_checked`: CHK-004, 005, 011, 014 and 016 need the rest of the skill package, and CHK-021 needs a root to judge a filename and placement. CHK-030 compares rules and `derived_from` references with the `must` items of the organization baselines, but does not check that a `derived_from.ref` resolves to an installed item (`derived-from-resolution`). It reports `not-applicable` without `--user-root`, when no organization baseline is installed under it, for a contract in the user root or in a profile, and for a contract without front matter or of another core version. CHK-032 reports `not-applicable` for a baseline that is not in a profile directory under `--user-root`.

A run report does not show everything its checks would need. The parts below are reported under `not_checked` when they apply:

| Check   | Under `not_checked`     | What the report does not show                                                                                                                                                               |
| ------- | ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| CHK-041 | `mode-table`            | Without `--manifest`: which contract is the skill's primary one.                                                                                                                            |
| CHK-041 | `working-tree-contract` | The operator chose the content of the working tree, and the report lists no contract from it. So the contract is either unchanged or deleted there, and each gives another mode.            |
| CHK-042 | `question-paths`        | Which paths a question concerned, when the topic is resolved for some paths only. Only the text of the question says so.                                                                    |
| CHK-045 | `items-shown`           | Which items the operator saw before approving a write. Only the text of the question says so.                                                                                               |
| CHK-046 | `written-topics`        | The topic of a written item that neither resolves a topic in the report nor is displaced there by something that does.                                                                      |
| CHK-046 | `write-origin`          | What produced a written item, when an answer for this task only can have done so, and so can something else, such as the repair of an invalid file.                                         |
| CHK-047 | `declared-checks`       | Without `--manifest`: which checks the skill declares, and which topic each takes its command from. A command from the repository is then recognized only by the `source` the report gives. |
| CHK-047 | `refused-bootstrap`     | Whether a refused write was the proposed contract, which ends the run. This happens without `--manifest`, and when the proposal can have been empty.                                        |
| CHK-047 | `command-source`        | Whether a command came from the repository: nothing in the report resolves its topic, or a final `persist` ran and the run wrote the file that holds the record.                            |
| CHK-047 | `allow-repo-commands`   | Whether a non-interactive run was allowed to run commands that come from the repository.                                                                                                    |
| CHK-048 | `declared-effects`      | Without `--manifest`: the effects the skill declares.                                                                                                                                       |
| CHK-050 | `free-text-paths`       | Whether text or a command argument holds an absolute path, which looks like other text, such as part of a URL.                                                                              |
| CHK-052 | `domain-severity`       | The severity of the skill's own findings, which its `SKILL.md` defines.                                                                                                                     |

One case is accepted without proof: an interactive run may say it was `cancelled` although no stage was skipped for it, because an operator who stops the run in its last stages leaves no other trace.

Some rules of the core have no check yet, so a file that breaks one of them passes in silence:

- the `supersedes`, `superseded_by` and `derived_from` of a decision record in a file of its own, which holds no other record to compare with (the tests of this repository do compare its ADRs with each other);
- in a run report: an answer that is not one of the options, two questions or two findings with the same `id`, an entry for a check that the manifest does not declare, a missing entry for a check that is not required, and a stage that ran after the operator ended the run;
- also in a run report: an answer kept at one scope but written at another, a deferred write that the final `persist` did not ask about, another write after the proposed contract was refused, a repository command that the operator repeated as an answer for this task and that ran without an approval, an `assumed` answer in an interactive run, an `assumed` answer to a conflict, and an item from a working tree whose content the operator did not accept.

The behaviour of a skill when it runs is not tested by anything here. The repository's checks on itself, such as CHK-064 (the rules for its ADRs), are not part of this command: an ADR is validated here as a decision record and nothing more.

## Discovering what governs a run

A run of a skill starts by finding the contracts, standards profiles and preferences that apply to it. `patstack discover` does that part ([KNOWLEDGE-RESOLUTION section 3](../core/KNOWLEDGE-RESOLUTION.md#3-discovery-order-and-locations), steps 1 to 5), so that an agent, a person and a CI job get the same answer from the same files. It looks in the skill's own package, in the operator's user root (`~/.config/patstack` unless `PATSTACK_HOME` or `XDG_CONFIG_HOME` says otherwise) and in the root of the repository.

A misspelled directory of profiles, such as `Profiles/`, `profile/organization/` or `profiles/organisation/`, or a forgotten `profiles/` level, such as `organization/` directly in the user root, makes the result `blocked` and is named in the findings, because the rules in it would otherwise be missing without a word. Not every mistake is caught: not two misspellings at once, such as `profil/organisation/`, not a profile directly in the user root, such as `acme/`, and not a profile that was never installed. On a new machine, check the profiles listed in `sources`.

```sh
patstack discover --skill <dir> --evaluation-date YYYY-MM-DD [--repo <dir>]
```

| Option                         | Meaning                                                                                                                    |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------------- |
| `--skill <dir>`                | Required. The root of the skill's package, which holds its `patstack.yaml`. The manifest says which contracts to look for. |
| `--evaluation-date YYYY-MM-DD` | Required. The date on which expiry is judged. It has to agree with `PATSTACK_EVALUATION_DATE` when that is set.            |
| `--repo <dir>`                 | Any directory in the repository. The working directory when it is left out.                                                |

Everything else comes from the [`PATSTACK_*` variables](../core/KNOWLEDGE-RESOLUTION.md#11-run-context-table). Set `PATSTACK_INTERACTIVE=0` in CI, where nobody can answer a question.

`PATSTACK_BASE_REF` takes the full name of a ref, for example `refs/remotes/origin/main`, a full commit id, or `HEAD`. Anything else stops the tool with `git-failed`: a short name such as `origin/main` or an abbreviated id can also be the name of a tag that somebody pushed, and a suffix such as `~1` is not accepted.

**A pushed branch can pass for the default one.** Where the file system ignores letter case, as on most Macs, Git can read a pushed branch `Main` when it is asked for `main`. The tool stops with `git-failed`, on every system, when it sees two such refs. It cannot always see them. When `origin/main` is a file of its own under `.git/refs`, fetching `Main` overwrites that file, and Git then lists `main` alone, with the commit of `Main`. A later fetch prints an error and puts the right commit back, and the one after that can overwrite it again.

Two things help: block such branch names on the server (on GitHub, with a ruleset), or set `PATSTACK_BASE_REF` to a full commit id that you got from somewhere other than this clone.

In a clone that has no `refs/remotes/origin/HEAD`, fetching a pushed branch called `HEAD` creates one. The tool does not trust it, because only a symbolic ref names the default branch. An unattended run is then `blocked`, and `PATSTACK_BASE_REF=refs/remotes/origin/HEAD` does not resolve. Run `git remote set-head origin <default branch>`, or give `PATSTACK_BASE_REF` the full name of that branch.

A name with accents has to be given exactly as it is stored: the same letters composed in another way do not resolve. `git -c core.precomposeunicode=false for-each-ref` lists the stored names.

The tool writes nothing and never uses the network. Of Git it runs only `rev-parse`, `show` and `config user.name`, without any program that the repository configures.

It reads no document of more than 128 KiB and stops with `document-too-large` instead, because a larger hostile one could keep it busy for a long time. `validate` has no such limit.

### What the answer looks like

In a repository whose approved `REVIEW.md` was edited and not committed, the end of the output is:

```json
{
  "absent_contracts": ["architecture"],
  "findings": [],
  "differences": [
    {
      "path": "repo:REVIEW.md",
      "element": "item",
      "name": "REV-002",
      "change": "changed",
      "text": "repo:REVIEW.md: REV-002 changed"
    }
  ],
  "mode": null,
  "question": {
    "topic": "patstack.provisional",
    "recommended": "use-trusted",
    "options": [
      { "id": "use-trusted", "mode": "contract-execution", "findings": [] },
      { "id": "use-working-tree", "mode": "contract-execution", "findings": [] }
    ]
  }
}
```

- `stage` says whether discovery is `completed`, `blocked` or `failed`, and `findings` says why. `stage`, `sources` and `findings` have the form of a run report, so an agent copies them.
- `sources` lists the manifest, the reference standards, contracts and baselines that were read, with the trust of each and whether it is valid. `SKILL.md` is read for the version of its core block and is not listed. A run stopped by its run context or by containment of the user root or the run report does not list the manifest either, which it reads for the mode alone. A repository contract stands there twice when the working tree differs from the trusted revision, which is the reviewed state that `trusted_revision` names.
- `differences` lists what differs, and `question` is what the operator has to be asked: which version applies to this run. Each option carries the mode and the findings that hold only under it. The tool asks nothing itself.
- `mode` is `null` when, and only when, there is a question. An unattended run gets no question: the trusted version applies, and a finding lists the differences.
- `absent_contracts` lists the contract types that the skill consumes and that exist nowhere. A contract that exists in one of its two versions only, or that is invalid, is not absent.
- `null` anywhere else means that the run stopped before that was looked at, never that there is nothing.

### Exit codes of discover

| Code | Meaning                                                                                                                     |
| ---- | --------------------------------------------------------------------------------------------------------------------------- |
| `0`  | `discover` is completed. There can still be findings, such as an invalid team baseline, and a question.                     |
| `1`  | `discover` is `blocked` or `failed`: the run cannot go on.                                                                  |
| `2`  | No answer: the output is `{"tool", "error": {"code", "message"}}`. An agent then follows the written procedure of the core. |

| Error code           | Cause                                                                                                        |
| -------------------- | ------------------------------------------------------------------------------------------------------------ |
| `usage`              | Wrong arguments, or a directory that is not there or cannot be listed.                                       |
| `date-mismatch`      | `--evaluation-date` and `PATSTACK_EVALUATION_DATE` differ.                                                   |
| `tool-in-repository` | The tool's own code lies in the repository it is asked about.                                                |
| `unsupported-core`   | The `SKILL.md` of the skill does not carry the core block of the version this tool knows.                    |
| `git-missing`        | The directory is under version control, and there is no `git` on `PATH`.                                     |
| `untrusted-git`      | The first `git` on `PATH` leads into the repository.                                                         |
| `git-failed`         | Git could not read something, `PATSTACK_BASE_REF` is not given in full, or the trusted ref has a look-alike. |
| `document-too-large` | A document that discovery has to read has more than 128 KiB. The message names it.                           |
| `internal`           | A fault in the tool.                                                                                         |

### Comparing two machines

When a skill behaves differently on two machines, run the same command on both, in the same repository at the same commit, and keep each output:

```sh
patstack discover --skill <dir> --evaluation-date YYYY-MM-DD > here.json
```

Copy one file across and compare them with `diff here.json there.json`. The `sources` show which installed profiles or contracts differ in version, status or validity. Equal `sources` do not mean equal inputs: `SKILL.md` is not among them, and a text changed without a new version does not show. Every organization baseline is listed with its version. Team baselines and the operator's own contracts are listed only for the contract types that the skill declares, because discovery reads no others. In texts, which unassigned and invisible characters are written as `\u{...}` depends on the Unicode version of Node, so use the same version of Node on both machines.

### Installing it for agents

An agent runs the tool without asking only when it is `<user root>/bin/patstack` (PS-EXE-050 in [EXECUTION-PRINCIPLES](../core/EXECUTION-PRINCIPLES.md)). Installing it there is the operator's act. It takes Git, Node 26 or later and pnpm.

Run the three steps in one shell.

1. Clone Pat Stack into the user root, and install what the tool needs:

   ```sh
   root="${PATSTACK_HOME:-${XDG_CONFIG_HOME:-$HOME/.config}/patstack}"
   mkdir -p "$root/bin" "$root/lib"
   git clone https://github.com/hopchouinard/Patstack.git "$root/lib/patstack"
   (cd "$root/lib/patstack/tools" && pnpm install --prod --frozen-lockfile --ignore-workspace)
   ```

2. Write the launcher, make it executable, and read what was written:

   ```sh
   cat > "$root/bin/patstack" <<EOF
   #!/bin/sh
   exec "$(node -p process.execPath)" "$root/lib/patstack/tools/src/cli.ts" "\$@"
   EOF
   chmod +x "$root/bin/patstack"
   cat "$root/bin/patstack"
   ```

   The file has to hold two absolute paths of your machine, in this form:

   ```text
   #!/bin/sh
   exec "/absolute/path/to/node" "/absolute/path/to/lib/patstack/tools/src/cli.ts" "$@"
   ```

3. Try it, with the package of a skill of yours and a repository that is not the clone:

   ```sh
   skill=/absolute/path/to/a/skill
   repo=/absolute/path/to/a/repository
   "$root/bin/patstack" discover --skill "$skill" --repo "$repo" --evaluation-date "$(date -u +%F)"
   ```

**You answer for that file.** An agent checks where the launcher lies, not what it starts. Both paths are absolute so that no `node` on the search path, which a repository can influence, is ever used. The launcher must not lead to a clone you work in: a branch under review there would decide how it is judged. The tool stops with `tool-in-repository` when its code lies in the directory of the repository it is asked about. That check compares directories, not repositories: it does not catch a linked worktree or another clone of the same repository, nor code that was altered.

There is no installer and no update command. To update, pull in `lib/patstack` and install again. During core 0.x a skill, the profiles and the tool have to be of the same core version, so update them together.

### What discovery leaves out

- Which rule or decision applies to a topic, whether two of them conflict and whether an exception is valid. That is the resolver's work.
- The task instructions of a run and what the skill observes in the repository. The agent adds them.
- The checks of a skill package as a whole. Discovery judges the manifest, the version of the core block and the reference standards it reads.
- The finding for an absent contract, which a run reports at its end.

A repository under version control is not supported on Windows yet: the tool does not find Git there and stops with `git-missing`. The default user root on Windows is implemented and not tested.

## Development

Run from inside `tools/`:

```sh
pnpm verify
```

It runs type checking, linting, the format check and the tests. The tests include every fixture, each of which has to give exactly its expected result.
