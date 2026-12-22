# Subagent Example

Delegate tasks to specialized subagents with isolated context windows.

## Features

- **Isolated context**: Each subagent runs in a separate `pi` process
- **Streaming output**: See tool calls and progress as they happen
- **Parallel streaming**: All parallel tasks stream updates simultaneously
- **Detached dispatch**: Optional `detach: true` runs any mode in the background and returns job IDs immediately
- **Jobs tool**: `jobs status` polls detached jobs without blocking; `jobs wait` blocks for final outputs and collects them
- **Provider routing**: named provider groups mapping agents to models, switchable at runtime with `/provider`; a switch re-routes every covered agent's model on its next dispatch with no restart and no reload (see [Provider Routing](#provider-routing))
- **Wake on completion**: Finished detached results are delivered the moment a job finishes; an idle session wakes with exactly one turn, and nothing runs while jobs are still in flight
- **Reload survival**: Detached jobs survive a session reload and a restart-and-resume: a jobs ledger persists them, the reloaded session re-adopts the live ones, and completion notifications still arrive through the reloaded session
- **Markdown rendering**: Final output rendered with proper formatting (expanded view)
- **Usage tracking**: Shows turns, tokens, cost, and context usage per agent
- **Abort support**: Ctrl+C propagates to kill subagent processes
- **Observation surfaces**: the dispatch strip and its hotkeys live in the companion `extensions/periscope/` extension, which reads this extension's published live dispatch state

## Structure

```
subagent/
├── README.md            # This file
├── index.ts             # The extension (entry point)
├── agents.ts            # Agent discovery logic
├── routing.ts           # Provider routing: the groups config and local state loaders, the precedence resolution, and the /provider command's pure surface
├── provider-groups.json # The tracked provider groups config; the untracked provider-routing.local.json beside it is the machine-local declared starting state (gitignored)
├── registry.ts          # Shared dispatch contract: active-dispatch registry (task → round → agent live state), detached-job snapshots, globalThis-converged shared state, shared glyph/duration helpers
├── agents/              # Sample agent definitions
│   ├── scout.md         # Fast recon, returns compressed context
│   ├── planner.md       # Creates implementation plans
│   ├── reviewer.md      # Code review
│   └── worker.md        # General-purpose (full capabilities)
└── prompts/             # Workflow presets (prompt templates)
    ├── implement.md     # scout -> planner -> worker
    ├── scout-and-plan.md    # scout -> planner (no implementation)
    └── implement-and-review.md  # worker -> reviewer -> worker
```

## Installation

From the repository root, symlink the files:

```bash
# Symlink the extension (must be in a subdirectory with index.ts)
mkdir -p ~/.pi/agent/extensions/subagent
ln -sf "$(pwd)/packages/coding-agent/examples/extensions/subagent/index.ts" ~/.pi/agent/extensions/subagent/index.ts
ln -sf "$(pwd)/packages/coding-agent/examples/extensions/subagent/agents.ts" ~/.pi/agent/extensions/subagent/agents.ts

# Symlink agents
mkdir -p ~/.pi/agent/agents
for f in packages/coding-agent/examples/extensions/subagent/agents/*.md; do
  ln -sf "$(pwd)/$f" ~/.pi/agent/agents/$(basename "$f")
done

# Symlink workflow prompts
mkdir -p ~/.pi/agent/prompts
for f in packages/coding-agent/examples/extensions/subagent/prompts/*.md; do
  ln -sf "$(pwd)/$f" ~/.pi/agent/prompts/$(basename "$f")
done
```

## Security Model

This tool executes a separate `pi` subprocess with a delegated system prompt and tool/model configuration.

**Project-local agents** (`.pi/agents/*.md`) are repo-controlled prompts that can instruct the model to read files, run bash commands, etc.

**Default behavior:** Only loads **user-level agents** from `~/.pi/agent/agents`.

To enable project-local agents, pass `agentScope: "both"` (or `"project"`). Only do this for repositories you trust.

When running interactively, the tool prompts for confirmation before running project-local agents in untrusted projects. Trusted projects skip the additional prompt. Set `confirmProjectAgents: false` to disable confirmation.

## Usage

### Single agent
```
Use scout to find all authentication code
```

### Parallel execution
```
Run 2 scouts in parallel: one to find models, one to find providers
```

### Chained workflow
```
Use a chain: first have scout find the read tool, then have planner suggest improvements
```

### Detached execution
```
Run scout in the background to map the auth module (detach: true), then ask jobs status for job-1
```

### Workflow prompts
```
/implement add Redis caching to the session store
/scout-and-plan refactor auth to support OAuth
/implement-and-review add input validation to API endpoints
```

## Tool Modes

| Mode | Parameter | Description |
|------|-----------|-------------|
| Single | `{ agent, task }` | One agent, one task |
| Parallel | `{ tasks: [...] }` | Multiple agents run concurrently (max 8, 4 concurrent) |
| Chain | `{ chain: [...] }` | Sequential with `{previous}` placeholder |

All three modes accept an optional `detach: true` flag; see [Detached Dispatch](#detached-dispatch-and-the-jobs-tool). Blocking dispatch is the default and is unchanged.

## Detached Dispatch and the Jobs Tool

Adding `detach: true` to any subagent call spawns the same child `pi` processes as blocking dispatch (identical tools, models, gates, and confirmations) but returns immediately with job IDs such as `job-1`. Each job registers in a session-scoped registry, and its results persist there until they are collected or the session ends. Blocking dispatch without `detach` remains the default and behaves exactly as before.

The `jobs` tool inspects and collects detached jobs:

| Action | Behavior |
|--------|----------|
| `jobs { action: "status" }` | Non-blocking per-job state: running/done/failed, elapsed time, task preview, and whether results are already collected |
| `jobs { action: "wait", id?, timeout? }` | Blocks until the selected jobs finish or the timeout elapses (default 120s, max 900s), then returns final outputs once and marks them collected |

Omitting `id` selects every job in the session. A second `wait` for an already-collected job reports `collected earlier; output not repeated` in its text instead of re-printing the results, and the completion wake never re-delivers them; the wait's result details still carry the job's outputs, so a result lost to a failed delivery stays recoverable with one wait. A job whose child process is killed mid-run (including jobs still running when the session shuts down) is marked `failed` with the abort reason. At most 4 detached jobs run at once; a detach call that would exceed the cap is rejected until earlier jobs finish.

Detached jobs carry the fleet status glyphs across their surfaces: ⏳ while running, ✓ when done, ✗ when failed, in `jobs status` lines, `jobs wait` output, and the completion wake message, keyed off the live `job.status`. Detached jobs are also published as replace-by-id snapshots into the shared dispatch state (`extensions/subagent/registry.ts`), which the periscope extension renders.

**Wake on completion**: when a detached job finishes (done, failed, or hard timeout), the extension sends its final outputs as a custom message with a turn trigger. An idle session wakes immediately with exactly one turn; while a run is active, the message is queued into it. Each job's results are delivered at most once. A `jobs wait` already blocked on the job when it finishes collects the outputs itself and suppresses the wake, and settlement keeps a fallback that delivers finished-but-uncollected results with one continuation if completion races settlement, so no result can fall through.

**Timeouts**: every child process has a 60 minute hard timeout in the spawn path, after which it is killed (SIGTERM, then SIGKILL) and the job is marked failed. This applies to blocking dispatch too, where a hung subagent previously waited forever. The `SUBAGENT_TIMEOUT_MS` environment variable raises the timeout for legitimately long single-child work; values below or at the 60 minute default are clamped up to the default and values above 2147483647 ms (Node.js's largest timer delay, about 24.8 days) are clamped down to it, so the env var is raise-only and a run can never hang forever.

**Per-agent policy**: an agent whose frontmatter sets `detach: false` rejects detached dispatch with a clear error and can only be dispatched in blocking mode; blocking dispatch of that agent is unaffected. There are no hardcoded agent names in the extension; the flag is discovered from frontmatter like `tools` and `model`.

**Jobs ledger**: every session-tracked detached job persists to a sidecar ledger beside the session file, named `<sessionfile>.jobs.json` in the session directory. Writes land at job-level transitions only (job creation, slot start, settle), each an atomic temp-file-plus-rename through a read-merge-write cycle so concurrent writers of the same session converge; the streaming detail a job's nodes accumulate (activity, thinking, usage, per-slot results) is deliberately not persisted. The reader is tolerant: a truncated or corrupt ledger reads as absent and the session starts with an empty registry rather than failing. A settled entry leaves the ledger once its completion is delivered, so the ledger never accumulates across reloads; the board deposits are the durable record, the ledger is working state. An ephemeral `--no-session` run has no session file, writes no ledger, and keeps today's in-memory-only behavior.

**Reload and resume behavior**: `session_shutdown` for reason `reload` (and `resume`) does not abort running children; `quit`, `new`, and `fork` still abort them, and a clean process exit still SIGTERMs anything left. On `session_start` for `reload` or `resume` the extension reads the session's ledger, classifies each entry by pid liveness, and re-adopts the live ones: they re-enter the jobs registry and the shared snapshots under their original IDs, count toward the 4-job running cap, and answer `jobs status` and `jobs wait` exactly like never-reloaded dispatches. `nextJobId` moves past every re-adopted ID, so a post-reload dispatch never collides with one. An entry whose every recorded child pid is dead is finalized instead: the job closes as failed with outcome-unknown wording that names the board as the place any deposit would live, delivered once like a completion. An entry that settled while no session owned it delivers its persisted summary on re-adoption. The residual pid-reuse risk (a recycled pid probing alive) is backstopped by a settle bound: a re-adopted run that outlives the dispatch hard timeout (`SUBAGENT_TIMEOUT_MS`, the same raise-only knob the spawn path kills with) is finalized outcome-unknown rather than wedging a cap slot forever.

**Completion detection after a reload**: the reloaded session re-arms a completion watcher when live entries are re-adopted (a globalThis-converged handle holding an unref'd 2s tick plus an `fs.watch` fast path on the session directory, stopped at every shutdown). Two writers produce the settle records it consumes: the dispatching instance's own settle path (same-process reload, whose closures survive) and the child itself. Detached children are provisioned with a completion-file path in `PI_SUBAGENT_COMPLETION_FILE` and a minimal completion-writer extension loaded via `-e`, so a child orphaned by a full process restart writes its own settle record (exit code, stop reason, finish time, its pid and kernel start identity) that survives re-adoption; the identity fields let every reader and kill path verify a recorded pid still names the original child before acting on it. A settle found after a reload wakes the reloaded session with exactly one completion message through the same custom-message path as a live dispatch, and the ledger's collected flag keeps delivery exactly-once across any number of reloads. When the last re-adopted job settles, the watcher stands down until the next re-adoption.

**Periscope display of re-adopted jobs**: the strip, the navigator tree, and the detail pane render re-adopted entries indistinguishably from never-reloaded dispatches on everything the ledger persists: the task preview and its derived label, the mode, the running glyph and per-slot glyphs and durations, and each slot's model and thinking level. The settle transition re-renders them like a live settle (the strip's settled summary line, the tree's ✓/✗ row). The streamed detail a ledger does not persist stays absent until a job settles: activity lines, thinking, usage, and per-slot result text show nothing for a re-adopted running agent, and a re-adopted failed agent's detail line reads `failed` without the per-slot stop reason; the job's completion message and the board deposit carry the outcome. The `t` keybinding's transcript lookup finds no records for a re-adopted running agent (the parent session file has none yet) and renders its empty-note degradation; a settled re-adopted agent keeps the full lookup.

## Provider Routing

Provider routing lets every dispatch resolve its model through named provider groups that can be switched at runtime: when a provider hits its usage limit mid-session, one command moves the whole fleet to another group, with no restart and no `/reload`. Routing changes the model only; the thinking-level resolution described under [Agent Definitions](#agent-definitions) is untouched, so a group switch never changes how an agent's thinking level is chosen.

**Configuration files**: two sidecars live beside the extension, following the cooldown extension's tracked-plus-local precedent. `provider-groups.json` (tracked) declares the groups; `provider-routing.local.json` (untracked, gitignored) is the machine-local declared starting state. Both load once per session (a `/reload` re-reads them) and nothing in the extension writes them: the files are the declared starting state, the session's in-memory copy is the working state, and an in-session switch dies with the session while the next session starts from the files again.

The groups config names each group, maps agent names to `provider/model` strings (the same pattern spelling pi's `--model` flag accepts, including the optional `:thinking` suffix), and picks the starting group with `default`:

```json
{
  "default": "zai",
  "groups": {
    "zai": {
      "planner": "zai/glm-5.3",
      "scout": "zai/glm-5.3-flash"
    },
    "opencode-go": {
      "planner": "opencode-go/model-id",
      "scout": "opencode-go/model-id-fast"
    }
  }
}
```

Partial coverage is fine: an agent no group entry covers keeps its frontmatter `model`. The local state file carries the session's declared starting point, the active group and any per-agent overrides:

```json
{
  "activeGroup": "zai",
  "overrides": {
    "worker": "zai/glm-5.3"
  }
}
```

**Precedence**: the per-agent override, then the active group's entry, then the agent frontmatter `model`, then the dispatching session's default. This layers on top of the agent definitions: a group entry outranks the agent's own frontmatter model pin (a group switch would otherwise be a no-op for any fleet that pins models), and the override is the per-agent escape hatch above the group. An unknown group name in the state, a group entry or override whose model matches no currently available model, and an agent absent from the active group all degrade to the next precedence level; the degradations surface by name in `/provider status`, and dispatches the failures do not touch are unaffected.

**The `/provider` command**:

| Invocation | Behavior |
|------------|----------|
| `/provider` or `/provider status` | Active group, per-agent effective models with their routing origin, overrides, and any config problems, over agents from both user and project scope |
| `/provider <group>` | Switch the active group; applies to the next dispatch of every covered agent |
| `/provider pick` | Interactive group picker |
| `/provider <agent> <model>` | Set a per-agent override for one agent |
| `/provider <agent> reset` | Clear that agent's override |

`status`, `pick`, and `reset` are reserved command words: a reserved word with trailing arguments is a usage error, so `/provider pick glm-5.3` is rejected instead of silently setting an override for an agent named "pick".

**Dispatch boundary**: a switch applies at each dispatch's start and reads the live session state, so the not-yet-started slots of a detached job already running pick the switched group up too: a mid-crisis switch re-routes a long job without waiting for a new dispatch, while slots that already started keep the model they were spawned with (each slot's registry node and child argv resolve together, so the display never names a model the child did not run). The available-model set is snapshotted once per dispatch, so a detached job's later slots validate switched entries against the models available when the dispatch started.

**Periscope display**: the dispatch strip's agent line appends a muted segment naming the active group when an agent's model came from one and `override` when it came from a per-agent override; frontmatter and session origins render nothing, so unchanged agents look exactly as before. The navigator detail pane shows a `routing` field with the origin (`zai (group)`, `override`, `frontmatter`, or `session`).

## Output Display

**Collapsed view** (default):
- Status icon (✓/✗/⏳) and agent name
- Last 5-10 items (tool calls and text)
- Usage stats: `3 turns ↑input ↓output RcacheRead WcacheWrite $cost ctx:contextTokens model`

**Expanded view** (Ctrl+O):
- Full task text
- All tool calls with formatted arguments
- Final output rendered as Markdown
- Per-task usage (for chain/parallel)

**Parallel mode streaming**:
- Shows all tasks with live status (⏳ running, ✓ done, ✗ failed)
- Updates as each task makes progress
- Shows "2/3 done, 1 running" status
- Returns each completed task's final output to the parent model, capped at 50 KB per task
- Returns failure diagnostics from stderr/error messages when a child exits before producing output

**Tool call formatting** (mimics built-in tools):
- `$ command` for bash
- `read ~/path:1-10` for read
- `grep /pattern/ in ~/path` for grep
- etc.

## Agent Definitions

Agents are markdown files with YAML frontmatter:

```markdown
---
name: my-agent
description: What this agent does
tools: read, grep, find, ls
model: claude-haiku-4-5
thinkingLevel: high
detach: false
---

System prompt for the agent goes here.
```

The optional `thinkingLevel` key pins the agent's thinking level for every dispatch of this agent: valid values are pi's ThinkingLevel vocabulary (`off`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max`), the frontmatter value always wins over the dispatching session's thinking level whether or not the agent also pins a model, and an unrecognized value is ignored at discovery rather than failing the agent's load. When `thinkingLevel` is omitted, an agent that pins no model inherits the dispatching session's active model and thinking level, and an agent that pins a model passes no `--thinking` flag and runs at pi's model default. The optional `detach: false` key bars the agent from detached (background) dispatch; see [Detached Dispatch](#detached-dispatch-and-the-jobs-tool).

**Locations:**
- `~/.pi/agent/agents/*.md` - User-level (always loaded)
- `.pi/agents/*.md` - Project-level (only with `agentScope: "project"` or `"both"`)

Project agents override user agents with the same name when `agentScope: "both"`.

## Agent Roster in the Startup Prompt

Every session's startup prompt carries an agent roster generated from the same discovery pass the subagent tool dispatches through, so a session can name every dispatchable agent, its description, and its scope without reading the agents directories. The roster exists to remove directory probing for agent discovery: the agents directories are the derived data's source, and the prompt is its advertisement, regenerated at every session start so the two cannot drift.

The block follows the harness's skills-advertisement shape: an intro line naming the subagent tool, a legend stating the dispatch semantics, and an `<available_agents>` section with one `<agent>` entry per discoverable agent, each carrying `<name>`, `<description>`, and `<scope>`:

```xml
<available_agents>
  <agent>
    <name>scout</name>
    <description>Fast codebase recon</description>
    <scope>user</scope>
  </agent>
  <agent>
    <name>reviewer</name>
    <description>Reviews landed code</description>
    <scope>project</scope>
  </agent>
  <agent>
    <name>worker</name>
    <description>General-purpose agent</description>
    <scope>user+project</scope>
  </agent>
</available_agents>
```

The `<scope>` label is `user`, `project`, or `user+project` for a name defined in both directories. A collision renders one entry labeled `user+project` carrying the user definition's description, because the default dispatch (`agentScope: "user"`) resolves to the user definition; the legend discloses that a dispatch under `"both"` or `"project"` resolves to the project definition and that project agents pass the project-agents trust gate in interactive untrusted projects, while headless sessions dispatch them without confirmation. Names and descriptions render as a single line, XML-escaped, truncated at 200 characters with an ellipsis marker when the frontmatter value runs longer; an agent whose description is empty or whitespace-only still lists (it is dispatchable) with a `(no description)` placeholder. Roster names and descriptions are config-minted, drawn from the agent files this extension discovers and never from model output, so they are whitespace-collapsed and length-bounded but not control-byte-escaped: a non-whitespace C0 byte in a frontmatter description rides into the system prompt raw, the mirror of the dispatch registry's task preview (`formatTaskPreview`), which caret-spells the model-authored dispatch task because that text is untrusted.

The roster is computed once per session, on the first run, from a discovery pass over both scopes, and re-computed at every `session_start` (startup, reload, new, resume, fork), so an agent file added or edited mid-session is invisible to the roster until the next session start or `/reload`, the same freshness contract the skills advertisement carries. Dispatch-time discovery is unchanged and still reads the directories fresh on every invocation, so per-dispatch resolution and `/provider` status always reflect the current files; only the prompt advertisement is a per-session snapshot. When discovery finds no agents in either scope, the section is omitted entirely rather than rendered empty.

The section key `agents` in the system-prompt options is owned by this extension; no other extension assigns that key. An extension introducing a custom prompt section of its own should pick a distinct key rather than reuse `agents`.

## Sample Agents

| Agent | Purpose | Model | Tools |
|-------|---------|-------|-------|
| `scout` | Fast codebase recon (blocking only, `detach: false`) | glm-5.3-flash | read, bash |
| `planner` | Implementation plans | Sonnet | read, grep, find, ls |
| `reviewer` | Code review | Sonnet | read, grep, find, ls, bash |
| `worker` | General-purpose | Sonnet | (all default) |

## Workflow Prompts

| Prompt | Flow |
|--------|------|
| `/implement <query>` | scout → planner → worker |
| `/scout-and-plan <query>` | scout → planner |
| `/implement-and-review <query>` | worker → reviewer → worker |

## Error Handling

- **Exit code != 0**: Tool returns error with stderr/output
- **stopReason "error"**: LLM error propagated with error message
- **stopReason "aborted"**: User abort (Ctrl+C) kills subprocess, throws error
- **stopReason "timeout"**: Child exceeded the hard timeout (default 60 minutes, raisable via `SUBAGENT_TIMEOUT_MS`) and was killed
- **Chain mode**: Stops at first failing step, reports which step failed
- **Detached jobs**: Failures mark the job `failed` in the registry; the outputs of failed jobs are delivered like any other result

## Limitations

- Output truncated to last 10 items in collapsed view (expand to see all)
- Parallel model-visible output is capped at 50 KB per task; full results remain in tool details (for detached jobs, in the delivered message's entry details)
- Agents discovered fresh on each invocation (allows editing mid-session); the startup-prompt roster is the one per-session snapshot and refreshes at the next session start (see [Agent Roster in the Startup Prompt](#agent-roster-in-the-startup-prompt))
- Parallel mode limited to 8 tasks, 4 concurrent
- Detached jobs survive a reload or a restart-and-resume through the session's jobs ledger (see Detached Dispatch): live jobs are re-adopted, their results deliver across reloads exactly once, and only a truly new session (startup, new, fork) starts with an empty registry and aborts its children. The per-message streaming detail (activity, thinking, usage) is not persisted, so a re-adopted job displays static running state until it settles
- At most 4 detached jobs run at a time per session; further detach calls are rejected until running jobs finish
