# Unit-5 cutover checklist (preparation record)

The switch re-points the live deployment from the dotfiles packages to the
agent-tools checkout. It runs only on the user's explicit go; this document
is the operational record the go executes against, authored by the unit-5
preparation dispatch (AGENTTOOLS-2). Nothing here switches a link: every
stage below is recorded, not executed.

## Recorded revisions (rollback record, at preparation time)

- agent-tools: `c16dab9` and the unit-5 preparation commits that follow it (the maintenance-suite copy-pattern fix `22dff79`, the checklist `4265152`, the bootstrap-suite SIGPIPE-race fix `52a68c5`, the verification record `c16dab9`'s own commit, and the codex thin consumer `dded771`, plus this document's refreshes).
- dotfiles: `d54369d6b620083217a8b97764e7868d92eaddfe` (tree clean; the plan-pinned rollback baseline `da7d81af` is an ancestor of this HEAD).
- store: `a753e877d56e7d7429eb0d50f9f51336654d3649` (the plan baseline `a753e87`, unchanged; the working tree carries the derived-dashboard churn and one disclosed pre-existing modification, `tests/lib/harness.sh` (consent item 5), with `bin/` and `Makefile` clean).
- pi runtime checkout: `68ab1175bc0533d5a09ef4cb9a8894c9fb084e97` (tree clean; the plan baseline `3da633c` is superseded by upstream movement; origin `git@github.com:ThoDHa/pi.git`, SSH form).

The rollback worktree revision stays `da7d81af` as the plan pins: the trim commit `d54369d` removed three fleet members from the dotfiles tree, and the rollback exercise proves the pre-trim deployment.

## Managed-link inventory (live deployment, pre-switch)

The resolved executable chain: `~/.local/bin/tasks` links to `../../dev/.dotfiles/agents/.local/bin/tasks`, which links into `/home/khave/dev/tasks/bin/tasks` (the store binary). The whole chain re-points into the agent-tools checkout at the switch.

Shared surfaces owned by the dotfiles `agents` package:

- `~/.local/bin` managed AI links: `tasks`, `task-metrics`, `oc-continue`, each a symlink into `dev/.dotfiles/agents/.local/bin/`.
- `~/.agents/skills/`: seven skill directories (browser-testing, debugging, delegation, documentation-standards, git-protocol, simplify-review, task-files), each directory real, each `SKILL.md` a symlink into `dev/.dotfiles/agents/.agents/skills/`.

Per-tool configs:

- opencode: `~/.config/opencode/opencode.json` and `cli.json` symlinks into `dev/.dotfiles/opencode/`; `rules/` carries four links (core.md, coding-standards.md, execution-standards.md, qhaway-memory.md); `agents/` carries seven links (advisor.md, manager.md, planner.md, reviewer.md, scout.md, verifier.md, worker.md); `plugin/` carries one link (`task-storage-guard.ts`) into `dev/.dotfiles/opencode/`, verified live and carried by the agent-tools `opencode` package.
- claude: the tool is not installed on this host and `~/.claude` is empty, so the claudecode package deploys nothing and the switch has no claude side.
- codex: the tool is not installed on this host (`~/.codex` absent, no binary), so the codex package deploys nothing and the switch has no codex side; selecting codex on a future host deploys the `~/.codex/config.toml` ownership-marker link and the generated real-file `~/.codex/AGENTS.md` (the codex thin consumer, `dded771`), and the installer's codex flow never installs the binary itself.
- pi: `~/.pi/agent` is the adopted runtime clone; its `AGENTS.md` and `agents/` are generated artifacts owned by the sync targets, gated on the pinned origin `https://github.com/ThoDHa/pi.git`.

Unmanaged entries recorded as untouched: `~/.local/bin/opencode-ab*` real files, the `opencode-abx` and `opencode-abx-work` links into the context-manager checkout, `tmux-sessionizer` and `tmux-windowizer` (the dotfiles base tmux package, outside AI territory), `~/.local/bin/pi` into the pi runtime, and the `opencode.json.bak-ctx1` / `tui.json.bak-*` residue in `~/.config/opencode`.

## Pre-existing drift (dispositioned on the go, never silently)

Four dangling litellm links: `~/.config/litellm/config.yaml`, `docker-compose.yaml`, `env.example`, and `generate-models.sh` point into `dev/.dotfiles/litellm/`, a package the dotfiles tree no longer carries. Removal is consent item 1 below.

Three opencode agent links the unit-1 reconnaissance named missing (advisor-openai, reviewer-openai, worker-free): the fleet trim `d54369d` removed their sources, so the current corpus deploys exactly the seven-link set already live. The agent-tools restow deploys the same current set, and the drift class closes with that consent riding the go (consent item 3).

The store's `tests/lib/harness.sh` carries a one-line comment edit dropping the `tests/pi-continue/` reference from the source-consumer list (mtime 2026-12-20 09:38, the trim window). The edit predates this unit and is functionally benign for the rollback chain, which resolves through the committed `a753e87` tree, not the working tree; it is recorded rather than hidden because a modified tracked file in the human-owned store tree is exactly the class the plan routes through the user: consent item 5 rules its revert-or-land.

## Consent items (each decided on the user's explicit go)

1. Litellm removal: `rm ~/.config/litellm/config.yaml ~/.config/litellm/docker-compose.yaml ~/.config/litellm/env.example ~/.config/litellm/generate-models.sh`. The four links only; the real `~/.config/litellm/litellm/` directory and the parent stay unless the user says otherwise.
2. Pi origin re-point (the unit-4 review's DC1 ruling): `git -C ~/.pi/agent remote set-url origin https://github.com/ThoDHa/pi.git`. The ownership gate `pi_deployment_managed` requires this exact URL; without it the sync targets print their skip line and the pi surfaces inherit frozen artifacts. The line lands before the installer's pi sync step, and landing it is the user's ruling on their own auth scheme, not an automatic normalization.
3. Agent-link drift resolution: the restow deploys the current seven-agent opencode set within the switch, closing the missing-links drift by consent.
4. Remote visibility ruling (the unit-2 review's DC2, pending): the agent-tools history carries store-side commit metadata, so the remote's private-versus-public visibility is the user's ruling before any origin exists on agent-tools. Not a switch blocker; recorded because the go conversation carries it.
5. Store `harness.sh` drift ruling: the working-tree comment edit to `~/dev/tasks/tests/lib/harness.sh` described in the drift section above is the user's disposition on the go: `git -C ~/dev/tasks checkout -- tests/lib/harness.sh` reverts it, landing it as a store commit keeps it. The rollback chain is unaffected either way (it resolves through the committed `a753e87` tree), so this item gates the record's truth, not the switch mechanics.

## Switch order

Stage 0, pre-flight: every tree clean at the recorded revisions, the pre-switch verification record below green at the agent-tools head, and consent items 1 through 3 answered.

Stage 1, the tasks command first: the dotfiles `agents` package unstows surgically (`stow -D -t "$HOME" -d ~/dev/.dotfiles agents`) and the agent-tools `common` package stows in the same pass the installer performs. The immediate proof gates the rest of the run: `readlink -f ~/.local/bin/tasks` resolves under `dev/agent-tools/bin/tasks`, and the deployed command answers a read projection from a project directory.

Stage 2, the shared surfaces: `~/.agents/skills` resolves into the agent-tools skills home, `oc-continue` and `task-metrics` resolve into the agent-tools checkout, and the corpus gates run green.

Stage 3, the per-tool configs: the dotfiles `opencode` package unstows surgically first (`stow -D -t "$HOME" -d ~/dev/.dotfiles opencode`), mirroring stage 1's agents precedent, because plain stow refuses to take over the dotfiles-owned links; then the agent-tools opencode package lands and `opencode.json`, `cli.json`, `rules/`, `agents/`, and `plugin/task-storage-guard.ts` resolve into `dev/agent-tools/opencode/`; if opencode has rewritten a config in place, the repair is the user-routed `make readopt` (the installer warns non-fatally on the host and never auto-repairs).

Stage 4, the pi surfaces: with consent item 2 landed, the installer's pi flow pulls the clone, sets `core.hooksPath`, and the sync targets compile `~/.pi/agent/agents` and regenerate `~/.pi/agent/AGENTS.md`; the managed-gate skip line appearing here is a halt-and-investigate signal, not a pass.

Stage 5, the codex surfaces (only on a host whose tool selection includes codex): the codex package stows the `~/.codex/config.toml` link and the sync pass writes `~/.codex/AGENTS.md` as a real file; on this host the stage is a no-op (no codex install), and a codex selection without the binary still deploys and verifies cleanly (the verification arm is config-only).

Stage 6, the litellm consent: consent item 1 executes; independent of the restow, orderable anywhere after the go.

Package granularity note: the installer stows `common` and `opencode` together (`make stow-ai FORCE_OPENCODE=1` inside the opencode flow), but stages 1 through 3 do not land as one run over live links: plain stow refuses to take over a target owned by another stow deployment, so the true shape is two-stage at each package boundary, the dotfiles package unstowing surgically before its agent-tools counterpart stows (the `agents` package at stage 1, the `opencode` package at stage 3). The dry run `stow -n -v -d ~/dev/agent-tools -t ~ common opencode` is the recorded verification: at the pre-switch home it aborts reporting the 24 dotfiles-owned conflicts (10 under `common`, 14 under `opencode`, the plugin link among them), and the stage-1 and stage-3 surgical unstows are exactly what resolves them. The staged proofs run in this order against the landed state. The installer halts on any stale managed link and on any unmanaged conflict among the new deployment's targets; a halt is the strict stop condition working, and the conflict is resolved by decision, never by silent repair.

## Post-switch battery (the drift signal lives here per the unit-3 DC1 ruling)

- `make test` at the agent-tools head: the full host aggregate, whose corpus gates (`test-agents-md`, `test-pi-agents`) compare fresh generation against the deployed state, the repo-versus-live agreement signal the fresh-install suite gave up.
- The deployment-equivalence comparison (the unit-2 DC1 ruling): the skills content across the switch differs from the old deployment only by the sanctioned `242da73` line-level repoints, and the comparison fails loudly on any other delta. The codified comparator script is not yet in the tree; it lands with unit 5's build as the manager's rider (flagged in the preparation report).
- `test-cli-live`: the installed command resolves and drives boards from project directories.
- `test-maintenance-retarget`: the store maintenance targets run with the deployed binary; once the user lands the prepared store retarget (`docs/store-maintenance-retarget.patch`, a user-routed store git operation), the targets resolve the deployed entry against the live store.
- `make status` and the `test-links` completeness projection against the live home.
- The codex surface check (only where codex is selected): `~/.codex/config.toml` resolves into the checkout's codex package, `~/.codex/AGENTS.md` is a real file matching a fresh generation, and the `make check` codex block prints its OK lines; where codex is not selected, no `~/.codex` surface exists.
- `make verify`: the container battery stays green as the regression floor.

## Rollback path (intact through units 5 and 6; retirement is unit 7 and gated)

The old deployment's sources stay in place: the dotfiles tree at its HEAD with the AI packages in-tree until the unit-7 reduction, the store untouched at `a753e87` with `bin/tasks` in place (the transfer was clone-side), and the pi checkout untouched throughout.

The restore steps (unit 6's exercise, this document's mirror): first the old sources are restored at the recorded revisions, a dotfiles worktree at `da7d81af`; second the managed links are re-pointed by restowing the old `agents` and `opencode` packages from that worktree over the switched links, the opencode surface set mirroring stage 3's proof list (`opencode.json`, `cli.json`, `rules/`, `agents/`, and `plugin/task-storage-guard.ts`); third the read-only verification re-runs (the status and test-links projections, the corpus gates from the worktree, the CLI's read projections); fourth the machine re-switches forward with the agent-tools installer re-run and the post-switch battery green again.

Gates: the reverse flip runs only on the user's second explicit go (unit 6), and no retirement of any kind happens before the rollback exercise has passed and been recorded (unit 7's gate).

## Pre-switch verification record

Filled at the preparation head by the unit-5 worker; every entry is an exit-status-gated run with its counts. The verified head is `8e931c5` plus this document (the follow-through runs execute at the final tree whose only delta from `8e931c5` is this document); the landing commits are the copy-pattern fix `22dff79`, the checklist `4265152`, the SIGPIPE-race fix `52a68c5`, the verification record `c16dab9`, the codex thin consumer `dded771` and its doc exclusion `8e931c5`, and this document's refreshes. An earlier recorded run at a dirty tree skipped the installer's depth section and misattributed its skip to the insteadOf probe; the counts below are the clean-tree runs.

- Maintenance suite with the DC2 copy pattern: 28 passed, 0 failed (exit 0 in the host aggregate below; the copy-pattern shape re-confirmed at the final head).
- Full host aggregate `make test`: exit 0; every suite line reports 0 failed: the corpus gates lint-corpus 10 / 10 clean, agents-md 26 / 0, pi-agents 41 / 0, gate-wiring 89 / 0, the smoke instrument validate PASS, the installer matrix 432 passed / 0 failed with the depth section running (shallow and deep installs verified; the `GIT_CONFIG_GLOBAL` insteadOf probe passed, so no skip; the matrix covers all 15 tool subsets including the 8 codex shapes), the 309 and 2211 passed / 0 failed board suites, hazard 61 / 0, maintenance 28 / 0, cli-live 43 / 0, the pi suite 80 passed / 0 failed / 1 named skip, and the corpus lint 10 checks clean (the corpus docs class now carries `codex/DESIGN.md`).
- Container battery `make verify`: exit 0; the board battery 2183 passed / 0 failed / 28 labeled root-geometry skips, hazard 61 / 0, the installer matrix 430 passed / 0 failed / 1 named skip (the root-permission probe; the depth section ran), and all prerequisite-suite lines 0 failed with their labeled skips.
- Installed-command resolution from a project directory: the deployed `~/.local/bin/tasks` chain resolved from this repository's working tree through the live store for the board operations this dispatch ran (the section read and the log writes all executed through the deployed command); `tasks lint --project agent-tools` answered exit 0 from this working tree, and `test-cli-live` 43 / 0 pins the full resolution matrix on fixtures.
- Rollback revisions re-recorded at this head: dotfiles `d54369d` (tree clean), store `a753e87` (derived-dashboard churn plus the disclosed `tests/lib/harness.sh` comment edit; `bin/` and `Makefile` clean; consent item 5), pi checkout `68ab117` (origin in SSH form; consent item 2 stands), all matching the records above.
- The codex consumer's pre-switch state: the host carries no codex (no `~/.codex`, no binary), so the switch deploys nothing codex; the consumer's correctness is proven by the installer matrix's 8 codex combinations and 7 codex-absent combinations (the link resolves into the checkout, the generated copy matches a fresh generation, user auth survives both runs, no surface without the selection).

## Post-switch execution record (the unit-5 cutover dispatch, the user's go)

Executed 2026-12-20 by the cutover dispatch at agent-tools head `10a7ea5` (the fix-round commit; base commit recorded before any stage ran). Every stage ran against the live home in the checklist's order; no halt fired at any point.

Consent prerequisites: item 1 executed first (each of the four litellm links verified a symlink into `dev/.dotfiles/litellm/` before removal; the directory now holds nothing; the real `litellm/` subdir the record named was already absent on this host). Item 2 landed second (`git remote set-url origin https://github.com/ThoDHa/pi.git`, verified by `remote get-url`). Item 3 resolved by stage 3's restow (the current seven-agent set). Item 4 ruled PUBLIC by the user (pushes remain the manager's). Item 5 landed by the manager on the sanctioned stream before the dispatch (`7d9d665`; the store's `bin/` and `Makefile` stay clean).

Stage 1: the dotfiles `agents` package unstowed surgically (10 links: the 3 helpers plus 7 skill SKILL.md links), then the installer's pass (`make stow-ai`) stowed `common` (10 links into `dev/agent-tools/`) with its pi-sync tail compiling the six-agent fleet through the now-green ownership gate. Proof: `readlink -f ~/.local/bin/{tasks,task-metrics,oc-continue}` all resolve under `dev/agent-tools/bin/`; the deployed command answered `tasks lint --project agent-tools` (rc 0) and a Work Log section read from this project directory, and every interim board log of this dispatch rode the new chain.

Stage 2: all seven skills resolve into the checkout (`skills/`, with documentation-standards through `rules/`); the corpus gates ran exit-gated green: lint-corpus 10/10 clean, agents-md 26/0, pi-agents 41/0, gate-wiring 89/0.

Stage 3: the dotfiles `opencode` package unstowed surgically (14 links), then `make stow-opencode` landed all 14 (opencode.json, cli.json, the plugin guard via `opencode/`; the four rules and seven agents through the checkout's core homes). Proof: every link's `readlink -f` under `dev/agent-tools/`.

Stage 4: the installer's pi flow (`./bootstrap/setup.sh --ai --tool=pi`) ran green: `stow-ai` idempotent, the clone pulled (still `68ab117`, no upstream movement), `core.hooksPath` `.githooks`, the fleet compiled (6 agents, 1 opencode-only skip), `~/.pi/agent/AGENTS.md` regenerated from the corpus now resolving through the switched opencode rules, claude and codex refreshes correctly skipped (no managed deployments), and the installer's own verification passed (pi binary, origin ThoDHa/pi in HTTPS, settings tracked).

Stage 5: no-op proven: no `~/.codex`, no codex binary, `STOW_PACKAGES` resolves to `common opencode` (claudecode and codex in the skip set).

Stage 6: landed in the consent pass; the directory verified link-free.

Post-switch battery, every count matching the preparation baseline (the switch introduced no regression):

- Deployment-equivalence comparison (the comparator ran as the record's ad-hoc shape): skills diff across the old and new package sources is 52 delta lines in 26 hunks, every line a sanctioned relative-path repoint (the `242da73` class: `../../../../opencode/.config/opencode/rules/core.md#conformance` to `../../rules/core.md#conformance` and `../../../../docs/task-files-reference.md*` to `../../docs/task-files-reference.md*`); zero content deltas. Helper identity: `tasks` byte-identical to the store binary; `task-metrics` and `oc-continue` byte-identical to the old dotfiles real files.
- `make test` rc 0 at the switched head: lint-corpus 10 clean, agents-md 26/0, pi-agents 41/0, gate-wiring 89/0, installer matrix 432/0 (depth section ran), access suites 309/0, board battery 2211/0, hazard 61/0, maintenance 28/0, cli-live 43/0, pi-extractor 46/0, oc-continue 231/0, pi suite 80/0/1 (the named model-gateway skip), task-storage 79/0, adversarial 100/0.
- `test-cli-live` 43/0 rc 0 and `test-maintenance-retarget` 28/0 rc 0 re-run named.
- `make status`: helpers deployed, common 4/4 and opencode 8/8 complete, claudecode/codex correctly not deployed, completeness: complete. The base stamp reads absent: the host's base deployment predates the marker mechanism, the same pre-existing condition the installer's own gate accepts; not a cutover defect.
- `make test-links` rc 0: every managed surface OK, claudecode/codex correctly skipped, the claude/codex AGENTS.md copies correctly skipped as unmanaged.
- `make verify` rc 0 (the container floor): battery 2183/0/28 labeled root-geometry skips, hazard 61/0, installer matrix 430/0/1 named root-probe skip, all prerequisite-suite lines 0 failed.

Rollback posture unchanged: the dotfiles tree stays clean at `d54369d` with both AI packages in-tree (their unstow left no residue in the tree itself), the store stays at `7d9d665` with `bin/tasks` in place, the pi checkout at `68ab117` with its origin now HTTPS (the re-point the rollback chain tolerates: the restore steps re-stow from the dotfiles worktree, not the pi clone). Unit 6's rollback exercise runs on the user's second explicit go.
