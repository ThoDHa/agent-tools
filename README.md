# agent-tools

The shared AI tooling and the tasks CLI as one independently installable
repository: the agent workflow (the fleet agents, the opencode, claudecode,
and pi generators, the shared rules and skills, the continuation helpers,
the task metrics, the workflow docs) extracted from the personal dotfiles,
together with the tasks CLI extracted from the private task store.

The existing tasks command, project resolution, board format, and agent
permissions stay intact. The base environment installs without AI tooling;
the agent tools install without the personal dotfiles. The private task
data, credentials, and sessions never enter this repository.

## Layout

The tool-agnostic core sits at the repository root in its own homes; every
tool directory is a thin consumer carrying only tool-specific configuration
plus repo-side symlinks into that core. One rules corpus, one agents corpus,
one skills corpus exists, and no tool directory is the home of shared
content.

| Path | Contents |
| --- | --- |
| `rules/` | The rules corpus: `core.md`, `coding-standards.md`, `execution-standards.md`, `qhaway-memory.md`, and the documentation-standards skill source |
| `agents/` | The seven fleet agent definitions |
| `skills/` | The seven-skill corpus (`documentation-standards` is the repo-side symlink to its rules-home source) |
| `lib/` | `rules-generator-common.sh`, the shared generator scaffold |
| `bin/` | The executable surface: the real `tasks` CLI plus `task-metrics`, `oc-continue` |
| `docs/` | `task-files-reference.md`, the human protocol documentation; `qhaway.md`, the qhaway standalone installation contract |
| `pi/` | The pi consumer: the two generators and `DESIGN.md` |
| `opencode/` | The opencode consumer: `opencode.json`, `cli.json`, the task-storage-guard plugin; `rules/` and `agents/` are repo-side symlinks into the core homes |
| `claudecode/` | The Claude Code consumer: `settings.json` and the skills cross-link; the deployed `~/.claude/CLAUDE.md` is a generated copy, not a link |
| `common/` | The shared-surface package: `~/.agents/skills` and `~/.local/bin` deploy from here |
| `bootstrap/` | The AI-phase `setup.sh` and the AI Dockerfile over a configurable base image |
| `tests/` | The suites, including the transferred tasks battery at `tests/tasks-cli/` |

## Install and sync

`make bootstrap-ai` installs the tools and deploys the config packages;
`make install-opencode`, `make install-claude`, and `make install-pi` run
one tool's flow alone. `make stow` deploys all applicable packages
(`common` always; `opencode` and `claudecode` when their tools are
installed).

The compiled instruction surfaces refresh with one pass each: `make
sync-pi-agents` compiles `~/.pi/agent/agents` from the fleet sources, and
`make sync-agents-md` generates `AGENTS.md` from the rules corpus and
refreshes all three deployed copies of it (pi's `~/.pi/agent/AGENTS.md`,
the claude copy at `~/.claude/CLAUDE.md`, and the codex copy at
`~/.codex/AGENTS.md`, each written as a real file). The generated outputs
are byte-stable: `make test-agents-md` and `make test-pi-agents` prove the
deployed artifacts match a fresh generation.

## The tasks CLI

`bin/tasks` is the real CLI, carried here with its history from the private
store. The store keeps the board data: slices, dashboards, reports, and
history stay there; this repository only carries and deploys the binary.
The transferred battery (`make test-tasks`, `make test-tasks-hazard`) runs
against disposable fixture stores, never the live board.

## Testing

`make test` runs the full battery; every suite target carries the three
corpus gates (lint-corpus, test-agents-md, test-pi-agents), and `make
test-gate-wiring` pins that wiring. `make verify` runs the in-container
suite with the repository mounted read-only and the network off.

## Provenance

The corpus, the generators, the helpers, and their suites carry their
source commits from the dotfiles repository through the filtered merge
that built this repository; the CLI and its harness carry theirs from the
private store through the audited, path-filtered merge. `git log` from any
core home reaches that history.
