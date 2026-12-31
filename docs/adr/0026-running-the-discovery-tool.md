---
patstack: decision-record/0.1
id: ADR-0026
kind: choice
status: approved
origin: asked
title: Running the discovery tool
topic: patstack.running-the-discovery-tool
statement: >-
  Agents, people and CI can run the discovery tool, and an agent runs it in
  discover without an approval, but only the tool installed at a fixed place
  in the user root, outside the repository, and only with a fixed argv.
question: >-
  Who can run the discovery tool, and does an agent need an approval to run
  it?
options:
  - id: agents-people-ci
    label: Agents, people and CI; an agent needs no approval for the installed tool with a fixed argv
    summary: >-
      Every run can use the same program for discovery, at the cost of one
      exception to the command rule that rests on where the tool is installed.
  - id: people-ci-only
    label: People and CI only; an agent always follows the written procedure
    summary: >-
      The command rule keeps no exception, but the runs that discovery exists
      for keep doing it by hand, and can differ from what the tool reports.
recommended: agents-people-ci
rationale: >-
  Discovery decides what governs a run, and an agent that follows a long
  written procedure can miss a source without noticing. The tool is read-only,
  sits where a repository cannot put it, and is started with one argv, so the
  exception stays narrow; when it cannot be used, the agent applies the same
  rules by hand.
selected: agents-people-ci
value: agents-people-ci
approved_by: Patrick Chouinard
approved_on: "2026-12-31"
---

# ADR-0026: Running the discovery tool

## Status

Approved on 2026-12-31 by Patrick Chouinard; the record carries `origin: asked` ([process](README.md#process)). Not superseded.

## Context

- Discovery finds the documents that govern a run, validates them and says whether the run can go on ([`core/KNOWLEDGE-RESOLUTION.md`](../../core/KNOWLEDGE-RESOLUTION.md), sections 3 to 7). Most of it is work a program can decide, which the core asks a program to do (PS-EXE-002).
- Any process other than a core read is a command. A tool the operator supplies is neither a declared skill tool nor a `command` record, so it needs an approval (PS-EXE-005).
- `discover` cannot ask for that approval: `approval` questions are asked only in `persist`, `execute` and `validate` (PS-SKL-006). Without an exception, an agent can never use a tool for discovery.
- A repository is the content under review. It can influence the search path for executables, for example through a `node_modules/.bin` entry, but it cannot supply the user root (PS-KNR-014).

Existing answers searched: [`docs/INTENT.md`](../INTENT.md) asks for deterministic execution wherever a program can decide, and s.11 asks to "validate execution commands and environments before running them"; it does not say who runs a discovery tool. [ADR-0009](0009-knowledge-locations-and-discovery.md) fixes the user root and the locations discovery reads. [ADR-0019](0019-run-context-and-unattended-runs.md) makes the environment that starts a run part of the trusted computing base. No earlier ADR decides this question.

On 2026-12-31 the maintainer approved that agents, people and CI can run discovery, and approved the [design of discovery](../superpowers/specs/2026-12-31-discovery-design.md) with the wording of PS-EXE-050 in it.

## Question

Who can run the discovery tool, and does an agent need an approval to run it?

## Options

### Option A: Agents, people and CI (`agents-people-ci`)

A person or a CI job runs the tool like any other program. An agent runs it in `discover` without an approval question when the conditions of PS-EXE-050 hold: a fixed path in the user root, a user root and a tool that lie outside the repository, and a fixed argv. Otherwise it follows the written procedure of the core instruction block.

- Consequences: agents, people and CI get the same answer from the same files. A missing or broken tool makes a run slower, not looser, because the written procedure applies the same rules.
- Risks: the command rule gains an exception. The agent can check where the tool lies, but not what it does.

### Option B: People and CI only (`people-ci-only`)

An agent never starts the tool. It follows the written procedure in every run; people and CI use the tool to check a repository or a machine.

- Consequences: the command rule keeps no exception, and nothing has to be installed for agents.
- Risks: a skill run is where discovery matters most, and it stays a long procedure done by hand, in which a source that was never read looks the same as one that does not exist. An agent's answer and the tool's answer can differ.

## Other option

The maintainer may describe a different option. It would be recorded as `selected: other` with the text in `other`.

## Recommendation

Option A. It puts the program where the errors happen, and keeps the exception to one read-only operation at a place a repository cannot reach. The trade-off accepted is trust in a file the agent cannot judge. Option B is worth choosing if operators cannot keep the user root under their own control.

## Decision

Decided by Patrick Chouinard on 2026-12-31: option A (`agents-people-ci`), with the conditions of PS-EXE-050 as the approved design words them.

## Consequences

- PS-EXE-050 is added to [`core/EXECUTION-PRINCIPLES.md`](../../core/EXECUTION-PRINCIPLES.md), with scenario SCN-045. PS-EXE-005 and PS-EXE-012 name it as their exception, and a discovery tool may read the variables of the run-context table as well as files and arguments.
- The core instruction block says when the agent runs the tool, what it takes from the result and what it still does itself.
- The exception covers one operation. Any other argument, any other path and any other stage leave the tool a command that needs an approval.
- **The operator answers for what the launcher starts.** The agent checks where the file at `<user root>/bin/patstack` lies, not its content. A launcher that names its interpreter and code by absolute path keeps a repository from supplying them through the search path; writing it that way is the operator's responsibility.
- **The environment that starts the tool is trusted,** as [ADR-0019](0019-run-context-and-unattended-runs.md) already states for the run context. Whoever controls that environment can change what the tool reads and what it runs.
- **The user root has to stay the operator's.** Whatever can write to it can replace the tool, as it can already change the operator's contracts and profiles.
- Because the written procedure has to give the same answer as the tool, the cases that the core text left open are settled in the documents that own them.
- Option B would have left PS-EXE-005 and PS-EXE-012 without an exception.

## Dependent requirements

None. This ADR is approved.
