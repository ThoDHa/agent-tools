# qhaway standalone installation

qhaway is the fleet's cross-session memory MCP server: it serves the `remember` and `recall` tools over stdio, backed by a store of topic markdown files and a derived SQLite index. The installation is harness-neutral: one pinned server invocation, one store home, and per-harness config entries that reference both. This document is the installation contract; each harness's config entry is derived from it, and the upgrade and verification procedures live here.

## The store

The memory store lives at `/home/khave/.local/share/qhaway`, the XDG data home, with directory mode 0700. The topic files carry personal and project facts, so the directory is user-private by design: no group or other access. The home is a data home rather than any harness's config tree, so an opencode reset, a stow operation, or retiring any single harness cannot take the memory with it.

The store holds the topic `.md` files (one per recorded memory), the derived read-only `MEMORY.md` index stub carrying the `qhaway:v1` signature marker, the `.qhaway.db` SQLite index, the `.qhaway.db.reset.lock` lock file, `.qhaway.json`, and `events.jsonl`. Nothing in the store is hand-edited; all writes go through the server's tools.

The server resolves the store directory from the explicit `--dir` flag in this environment. The `QHAWAY_MEMORY_DIR` environment variable is an alternative resolver, but the fleet's config entries pin the flag form so each entry is self-describing.

## The server contract

The canonical server invocation is pinned to the package version so every harness runs the same server against the same store:

```
uvx --python 3.14 --from qhaway==0.7.3 qhaway serve --dir /home/khave/.local/share/qhaway
```

The `==` pin forces uvx to resolve exactly that version from the package index into the user-level uv cache, which is harness-agnostic and shared by every consumer. No `uv tool install` step exists: an installed uv tool would create a second installation surface to keep in sync, and the pin already guarantees the version. `serve` requires the explicit `--dir` here, and it provisions a missing directory, which is why a stale server holding an old path is a split-brain hazard (see the verification checklist).

## Per-harness wiring

Each harness carries its own native-form entry derived from this contract. There is no shared fragment mechanism: no harness in the fleet imports MCP fragments, so the pin lives once per harness config.

opencode reads the repo-owned, stowed `opencode/.config/opencode/opencode.json`, deployed as the `~/.config/opencode/opencode.json` symlink. Its `mcp.servers.qhaway` entry is a local stdio server carrying the canonical command array plus a 30000 ms timeout block. A repo edit is the deployment, live for new opencode sessions on save.

pi reads the user-owned `~/.pi/agent/mcp.json`. Its `mcpServers.qhaway` entry carries the same command array with `exposure` set to `direct` and a description; the playwright and context7 entries sit beside it. This file is hand-maintained: a version bump edits it in place.

claude and codex adoption does not ride hand-written entries: the package wires those hosts itself. `uvx --from qhaway==0.7.3 qhaway init --host claude` hooks into the claude settings and MCP config, and `init --host codex` writes a per-project config with its curated-memory default under `~/.qhaway/projects/` (the reason the store home is `~/.local/share/qhaway` rather than `~/.qhaway`, whose namespace the package's codex convention already claims). Any future harness either carries a native entry shaped like the two above or uses the package's own init path.

The qhaway-memory rules file (`rules/qhaway-memory.md`) is part of the rules corpus rather than this installation: it governs how agents use the memory tools, and it stays in the corpus home through the normal rules deployment.

## Version-pin upgrade procedure

The pin lives in exactly two carriers: `opencode/.config/opencode/opencode.json` and `~/.pi/agent/mcp.json`. An upgrade is a deliberate two-file bump:

1. Pick the target version from the package index, then change the `qhaway==<version>` spec string in both files. Grep `qhaway==` across both carriers to confirm no third carrier has drifted in.
2. Run the verification checklist below against the new pin before calling the upgrade done. The `check` subcommand validates the store read-only and never writes.

The extraction landed with 0.7.3 in both carriers while the latest release at that time was 0.8.3; that bump is deliberate follow-up work, kept out of the extraction on scope grounds.

## Verification checklist

Run these steps after any store move, pin bump, or config change. Each step gates on the condition stated for it.

1. Stop every live server first (`pgrep -af '[q]haway serve'`, then kill each PID): a running server holds its `--dir` open, and a stale one re-creates a missing directory on its next write, forking the memory across two stores.
2. `uvx --python 3.14 --from qhaway==<version> qhaway check --dir <store>` run before and after the change, capturing the findings output both times: the package's own read-only validation, covering topic counts, orphan backups, dangling wikilinks, and stale drift. The gate is parity of the two findings reports, not exit 0: this store carries long-standing content findings (dangling wikilinks, supersedes drift, a memory budget overrun) that make `check` exit 1 on every run, and byte-identical findings across a move prove the content carried unchanged; exit 0 at both runs is the clean special case.
3. `pi mcp list` reports the qhaway server connected with its tools listed and exits 0: the first-serve proof that the pi entry works at the current path and pin.
4. `pgrep -af '[q]haway serve'` shows no process carrying an old `--dir` path.
5. A fresh harness session runs a `recall` and gets the store's topic counts back.
