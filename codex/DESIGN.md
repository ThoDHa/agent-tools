# The codex thin consumer

Codex CLI reads its global instructions from `~/.codex/AGENTS.md` and its
configuration from `~/.codex/config.toml`. This package deploys both
surfaces for the codex tool while keeping the rules corpus single-sourced
in the core homes: nothing here carries corpus content.

## Deployed surfaces

| Deployed surface | Mechanism | Source |
|---|---|---|
| `~/.codex/config.toml` | symlink (stow from this package) | `codex/.codex/config.toml` |
| `~/.codex/AGENTS.md` | generated real-file copy (the AGENTS.md generator's bytes) | `rules/` via `pi/generate-agents-md.sh` |

The config link is the deployment's ownership marker. The generated
AGENTS.md follows the claude precedent (the plan's mechanism table, memo
F3): generation, never linking, so the codex install stands alone with no
depth contract and no sibling-checkout dependency. `sync-agents-md`
refreshes the pi, claude, and codex destinations in one pass, each
destination gated on its own ownership probe:

- pi: the `~/.pi/agent` clone carries the pinned origin URL
  (`pi_deployment_managed`).
- claude: `~/.claude/settings.json` resolves into the claudecode package
  (`claude_deployment_managed`).
- codex: `~/.codex/config.toml` resolves into this package
  (`codex_deployment_managed`).

A gate writes only into the namespace it gates: a codex-only install
never touches the pi or claude surfaces, and a vendor-created `~/.codex`
(with no managed config link) is never rewritten by any install.

## What the consumer does not do

The codex binary itself is not installed or upgraded by this flow; the
machine carries it (or not) independently, as with any other vendor
binary. Selecting codex in the installer deploys the config link and the
generated instructions only. `SKIP_CHSH` container builds keep the image
tool set unchanged; codex rides the host selection like pi rides the
host's clone step.

## Combination behavior

Codex composes with the other tools per the installer's matrix: the
config link and the generated copy land under every combination that
selects codex, and no codex surface exists under any combination that
does not. A pre-existing user `~/.codex/auth.json` (or any other
non-managed file in the namespace) survives every install and re-install;
the second run is a deployment no-op.
