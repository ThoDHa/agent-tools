CURRENT_DIR := $(notdir $(CURDIR))
CONTAINER   := agenttools_dev

# The AI image composes over a configurable base image reference (the
# dotfiles base image by default), so agent-tools' image builds over any
# base carrying the shared toolchain without a fixed coupling to it.
BASE_IMAGE  ?= base_dev:latest

# Stow packages (the shared common surface plus the per-tool configs)
STOW_PACKAGES_ALL := common opencode claudecode codex
STOW_TARGET   := $(HOME)

# ── Bootstrap phase declarations ─────────────────────────────────────────────
# This repository carries only the AI phase; the base environment belongs to
# the dotfiles repository. The AI phase stows the common package (the shared
# ~/.agents/skills and ~/.local/bin surface). opencode is forced into the
# stow set by its install flow (FORCE_OPENCODE); claudecode stows after
# installation (step_claude_stow), inside the step list like every other
# prerequisite. setup.sh and tests/bootstrap/test-split.sh consume these
# declarations through the print-% bridge below (`make print-<NAME>`).
AI_PACKAGES := common

# The base-completion stamp: written by the dotfiles base bootstrap and
# consumed by every AI entry point's gate. Declared here so the gate and
# the status target read one path.
BASE_STAMP := $(HOME)/.local/state/dotfiles/bootstrap-base-done

# The AI helper names, derived from bin/ itself: the single home of the
# deployed executable surface (the transferred tasks binary plus the
# oc-continue and task-metrics helpers). setup.sh's marker
# probe and the AI_DEPLOYED probe below read this derivation, so an
# executable added under bin/ moves every consumer at once.
AI_HELPERS := $(notdir $(wildcard bin/*))

# The pinned pi config origin: the URL the installer's clone step uses and
# the ownership predicates below require, so only a clone agent-tools
# itself deployed is managed by the sync and check targets (the same
# predicate setup.sh's verify step applies).
PI_ORIGIN := https://github.com/ThoDHa/pi.git

# Per-tool AI surfaces: the stow package carrying the tool's config, and
# the setup.sh step functions each install target runs, in execution order.
OPENCODE_PACKAGE := opencode
CLAUDECODE_PACKAGE := claudecode
CODEX_PACKAGE := codex
TOOL_OPENCODE_STEPS := step_stow_opencode step_opencode step_context_manager
TOOL_CLAUDE_STEPS := step_stow_claude step_claude step_claude_stow step_claude_sync
TOOL_PI_STEPS := step_stow_pi step_pi step_sync_pi
TOOL_CODEX_STEPS := step_stow_codex step_codex_stow step_codex_sync

# Print bridge: echo any variable's value to shell consumers
# (`make print-AI_PACKAGES`), the single channel setup.sh and the
# split test read the declarations through.
print-%:
	@echo '$($*)'

# Optional tool packages are stowed only when the tool is installed. If PATH
# cannot resolve opencode but the canonical ~/.opencode/bin/opencode exists
# (non-interactive shells may lack that dir on PATH), PATH is extended first
# so detection and every recipe resolve the same binary.
# FORCE_OPENCODE=1 / FORCE_CLAUDECODE=1 override detection; bootstrap uses
# these to stow config before its tool install steps have run.
ifeq ($(shell command -v opencode >/dev/null 2>&1 && echo 1),)
ifneq ($(wildcard $(HOME)/.opencode/bin/opencode),)
PATH := $(HOME)/.opencode/bin$(if $(PATH),:$(PATH))
endif
endif
OPENCODE_PRESENT  := $(shell command -v opencode >/dev/null 2>&1 && echo 1)
CLAUDE_PRESENT    := $(shell command -v claude >/dev/null 2>&1 || test -x "$(HOME)/.local/bin/claude" && echo 1)
CODEX_PRESENT     := $(shell command -v codex >/dev/null 2>&1 && echo 1)
OPENCODE_STOW     := $(if $(or $(FORCE_OPENCODE),$(OPENCODE_PRESENT)),opencode)
CLAUDECODE_STOW   := $(if $(or $(FORCE_CLAUDECODE),$(CLAUDE_PRESENT)),claudecode)
CODEX_STOW        := $(if $(or $(FORCE_CODEX),$(CODEX_PRESENT)),codex)
STOW_PACKAGES     := common $(OPENCODE_STOW) $(CLAUDECODE_STOW) $(CODEX_STOW)
SKIPPED_PACKAGES  := $(filter-out $(STOW_PACKAGES),$(STOW_PACKAGES_ALL))
# Rules target path (after stow): used by tests
OPENCODE_RULES := $(STOW_TARGET)/.config/opencode/rules

# Top-level opencode config files that must stay symlinks: external tools
# overwrite them in place, which silently breaks stow without failing
# existence-only deployment checks
OPENCODE_CONFIG := $(STOW_TARGET)/.config/opencode

# pi agent generator (compiled from the fleet agents)
PI_AGENTS_GENERATOR := $(CURDIR)/pi/generate-pi-agents.sh

# The subagent extension's tracked provider groups map, deployed beside the
# compiled agents by sync-pi-agents: group routing outranks the compiled
# frontmatter pins at dispatch, so a deployed copy left stale by a manual
# cp silently overrides the freshly compiled pins.
PI_PROVIDER_GROUPS := $(CURDIR)/pi/runtime/extensions/subagent/provider-groups.json

# pi AGENTS.md generator (compiled from the rules corpus)
AGENTS_MD_GENERATOR := $(CURDIR)/pi/generate-agents-md.sh

.PHONY: all stow unstow restow dry-run status install uninstall run help bootstrap-ai stow-ai clean-stow clean-stow-opencode build-ai run-ai check-bootstrap test-bootstrap-install install-opencode install-claude install-pi
.PHONY: readopt test test-links test-rules test-task-metrics test-task-access-drift test-task-access-replay test-task-access-tierb test-task-storage-opencode test-task-storage-adversarial test-pi-extractor test-oc-continue test-pi test-smoke lint-corpus test-gate-wiring test-tasks test-tasks-hazard test-maintenance-retarget test-cli-live check verify-inner
.PHONY: stow-claudecode sync-pi-agents sync-agents-md pin-manager-body test-agents-md test-pi-agents

# Default target
all: help

# ── Loop macro ────────────────────────────────────────────────────────────────
# $(call stow_all, PKGS, STOW_FLAGS, VERB): iterate PKGS with given flags
define stow_all
@for pkg in $(1); do \
    echo "  $(3)ing $$pkg..."; \
    stow -v $(2) -t $(STOW_TARGET) $$pkg || exit 1; \
done
endef

# Announce packages skipped because their tool is not installed
define announce_skips
@for pkg in $(SKIPPED_PACKAGES); do \
    echo "  Skipping $$pkg (tool not installed)"; \
done
endef

# ── pi-sync tail ───────────────────────────────────────────────────────────
# Deployment ownership probes, evaluated at shell time inside each recipe
# (never at parse time): a deployed namespace is managed by this checkout
# only when its surface resolves into the checkout: the pi clone carrying
# the pinned origin URL, the claude settings link resolving into the
# claudecode package. A vendor-created namespace or a foreign checkout's
# deployment fails the probe, and every write-bearing target skips it with
# the cause named: a gate writes only into the namespace it gates, so an
# install for one tool never rewrites another tool's or a vendor's files.
pi_deployment_managed = [ -e "$(STOW_TARGET)/.pi/agent/.git" ] && [ "$$(git -C "$(STOW_TARGET)/.pi/agent" config --get remote.origin.url 2>/dev/null)" = "$(PI_ORIGIN)" ]
claude_deployment_managed = [ -L "$(STOW_TARGET)/.claude/settings.json" ] && case "$$(readlink -f "$(STOW_TARGET)/.claude/settings.json" 2>/dev/null)" in "$(CURDIR)/claudecode/"*) ;; *) false ;; esac
codex_deployment_managed = [ -L "$(STOW_TARGET)/.codex/config.toml" ] && case "$$(readlink -f "$(STOW_TARGET)/.codex/config.toml" 2>/dev/null)" in "$(CURDIR)/codex/"*) ;; *) false ;; esac

# The stow, stow-ai, and restow recipes end with the pi agents sync when
# the pi deployment is managed by this checkout and announce the skip when
# it is not. The gate runs at recipe time against the deployment, never at
# parse time against the binary: a pi binary without a ~/.pi/agent clone is
# a fresh machine mid-install, and compiling the fleet there would leave a
# non-git ~/.pi/agent that blocks the installer's own clone step.
define pi_sync_run
@if $(pi_deployment_managed); then \
    $(MAKE) --no-print-directory sync-pi-agents; \
else \
    echo "Skipping pi agents sync (no managed pi deployment: ~/.pi/agent must be a clone carrying the pinned origin $(PI_ORIGIN))"; \
fi
endef

# The AI phase's stow: the common package plus the opencode config when its
# install flow forces it.
stow-ai:
	$(call stow_all,$(AI_PACKAGES) $(if $(filter 1,$(FORCE_OPENCODE)),$(OPENCODE_PACKAGE)),--no-folding,Stow)
	$(call pi_sync_run)

# Stow all applicable packages to home directory
stow:
	@echo "Stowing packages to $(STOW_TARGET)..."
	$(call announce_skips)
	$(call stow_all,$(STOW_PACKAGES),--no-folding,Stow)
	@echo "Done! All packages stowed."
	$(call pi_sync_run)

# Unstow all packages (full list, so configs of uninstalled tools are removed)
unstow:
	@echo "Unstowing packages from $(STOW_TARGET)..."
	$(call stow_all,$(STOW_PACKAGES_ALL),-D,Unstow)
	@echo "Done! All packages unstowed."

# Restow (unstow everything, then stow only applicable packages)
restow:
	@echo "Restowing packages to $(STOW_TARGET)..."
	@for pkg in $(SKIPPED_PACKAGES); do \
        echo "  Dropping links for $$pkg (tool not installed)"; \
    done
	$(call stow_all,$(STOW_PACKAGES_ALL),-D,Unstow)
	$(call announce_skips)
	$(call stow_all,$(STOW_PACKAGES),--no-folding,Stow)
	$(call pi_sync_run)
	@echo "Done! All packages restowed."

# Stow / unstow / restow individual packages
stow-%:
	@echo "Stowing $*..."
	stow -v --no-folding -t $(STOW_TARGET) $*

unstow-%:
	@echo "Unstowing $*..."
	stow -v -D -t $(STOW_TARGET) $*

restow-%:
	@echo "Restowing $*..."
	stow -v --no-folding -R -t $(STOW_TARGET) $*

# Dry run - preview what would be stowed
dry-run:
	@echo "Dry run - showing what would be stowed..."
	$(call announce_skips)
	@for pkg in $(STOW_PACKAGES); do \
		printf '\n=== %s ===\n' "$$pkg"; \
		stow -n -v --no-folding -t $(STOW_TARGET) $$pkg 2>&1 || true; \
	done

# ── Live-state status ─────────────────────────────────────────────────────────
# Read-only report of the machine's actual deployment state: the base-gate
# evidence (the stamp the dotfiles base bootstrap writes), the AI markers
# through the AI_HELPERS derivation, per-tool presence, per-package link
# resolution across every stow package, and the completeness verdict the
# test-links target scopes. HOME is overridable on the command line so
# fixtures can pin the scoping shapes. Nothing writes: the recipe only
# reads state, and the link-resolution walk honors the same stow ignore
# lists as the test-links completeness check.
status:
	@echo "Agent-tools deployment status (read-only; HOME=$(HOME)):"
	@echo "  Base-gate evidence:"
	@if [ -f "$(BASE_STAMP)" ]; then \
		echo "    stamp: present"; \
	else \
		echo "    stamp: absent"; \
	fi
	@echo "  AI markers:"
	@if [ -e "$(HOME)/.agents" ]; then \
		echo "    ~/.agents tree: present"; \
	else \
		echo "    ~/.agents tree: absent"; \
	fi
	@for h in $(AI_HELPERS); do \
		if [ -e "$(HOME)/.local/bin/$$h" ]; then \
			echo "    helper $$h: deployed"; \
		else \
			echo "    helper $$h: not deployed"; \
		fi; \
	done
	@echo "  Tools:"
	@for t in opencode claude pi; do \
		if command -v $$t >/dev/null 2>&1; then \
			echo "    $$t: present"; \
		else \
			echo "    $$t: absent"; \
		fi; \
	done
	@results=""; \
	$(call deploy_completeness_walk,$(STOW_PACKAGES_ALL),report); \
	echo "  Package links:"; \
	for entry in $$results; do \
		pkg=$${entry%%=*}; counts=$${entry#*=}; missing=$${counts%%/*}; total=$${counts#*/}; \
		if [ "$$total" -eq 0 ]; then \
			echo "    $$pkg: no deployable files found"; \
		elif [ "$$missing" -eq 0 ]; then \
			echo "    $$pkg: complete ($$total/$$total resolve)"; \
		elif [ "$$missing" -eq "$$total" ]; then \
			echo "    $$pkg: not deployed (0/$$total resolve)"; \
		else \
			echo "    $$pkg: partial ($$((total - missing))/$$total resolve, $$missing missing)"; \
		fi; \
	done; \
	echo "  Verdict:"; \
	if [ -n "$(AI_DEPLOYED)" ]; then \
		echo "    AI phase deployed; completeness scope: $(STOW_PACKAGES)"; \
		scope="$(STOW_PACKAGES)"; \
	else \
		echo "    AI phase not deployed; completeness scope: (nothing to check)"; \
		scope=""; \
	fi; \
	incomplete=""; \
	for entry in $$results; do \
		pkg=$${entry%%=*}; counts=$${entry#*=}; missing=$${counts%%/*}; \
		case " $$scope " in *" $$pkg "*) [ "$$missing" -gt 0 ] && incomplete="$$incomplete $$pkg";; esac; \
	done; \
	if [ -z "$$incomplete" ]; then \
		echo "    completeness: complete"; \
	else \
		echo "    completeness: incomplete ($$incomplete missing from deployment; run 'make stow' or 'make restow')"; \
	fi

# Remove the opencode-owned deployment paths external tools clobber in
# place (the stow-owned links the opencode v2 migration rename-replaces;
# only these paths, so unmanaged runtime data under ~/.config/opencode
# survives). Shared by clean-stow and by the AI phase's container repair.
clean-stow-opencode:
	@if [ -L $(STOW_TARGET)/.config/opencode ]; then \
		rm -f $(STOW_TARGET)/.config/opencode; \
	else \
		rm -f $(STOW_TARGET)/.config/opencode/opencode.json \
			$(STOW_TARGET)/.config/opencode/cli.json \
			$(STOW_TARGET)/.config/opencode/rules/* \
			$(STOW_TARGET)/.config/opencode/agents \
			$(STOW_TARGET)/.config/opencode/plugin/task-storage-guard.ts; \
	fi

# Clean up files that external tools are known to clobber before stowing.
# Each entry is intentional. Do not remove without understanding the conflict:
#   .config/opencode/{opencode.json,cli.json,rules/*,agents,
#     plugin/task-storage-guard.ts}: stow-owned
#     links that external tools overwrite in place (clean-stow-opencode)
#   .claude/settings.json: may exist from a prior manual claude setup
#     (~/.claude also holds runtime data, so the removal is targeted)
#   .agents: whole tree is stow-owned; drops links to a moved repo
clean-stow: clean-stow-opencode
	@echo "Cleaning up conflicting files for stowing..."
	@rm -f \
		$(STOW_TARGET)/.claude/settings.json
	@rm -rf $(STOW_TARGET)/.agents
	@echo "Done! Conflicting files removed. Run 'make stow' to create fresh symlinks."

# Repo-side runtime-rewritten opencode configs and the canned commit
# messages for readopt
OPENCODE_JSON     := opencode/.config/opencode/opencode.json
OPENCODE_CLI_JSON := opencode/.config/opencode/cli.json
READOPT_MSG       := chore: readopt opencode.json after runtime rewrite
READOPT_CLI_MSG   := chore: readopt cli.json after runtime rewrite

# Re-adopt the runtime-rewritten opencode configs (opencode.json and
# cli.json) after the running opencode process rewrites either: the
# rewrite is a rename-replace, which swaps the stow symlink for a
# real file and silently breaks the deployment. Adopt restores the link
# and pulls any drift into the repo copy. Drift is committed for exactly
# the one rewritten file (per-file pathspec commit, so an unrelated
# staged change can never ride along and one file's rewrite cannot
# sweep the other into its commit); with no drift, nothing is
# committed. Meant for the main checkout, which owns the live
# deployment; from any other checkout, stow aborts with its not-owned
# error by design.
readopt:
	@echo "Re-adopting runtime-rewritten opencode configs from $(STOW_TARGET)..."
	stow --adopt --no-folding -v -t $(STOW_TARGET) opencode
	@for pair in "$(OPENCODE_JSON)|$(READOPT_MSG)" \
		"$(OPENCODE_CLI_JSON)|$(READOPT_CLI_MSG)"; do \
		file=$${pair%%|*}; \
		msg=$${pair#*|}; \
		drift=$$(git status --porcelain -- "$$file") || \
		{ echo "ERROR: git status failed for $$file; cannot check readopt drift" >&2; exit 1; }; \
		if [ -n "$$drift" ]; then \
			git commit -m "$$msg" -- "$$file" || exit $$?; \
		else \
			echo "No drift found in $$file: it matches the repo copy."; \
		fi; \
	done; \
	residual=$$(git status --porcelain -- opencode/) || \
	{ echo "ERROR: git status failed for opencode/; cannot check for adopted drift" >&2; exit 1; }; \
	if [ -n "$$residual" ]; then \
		echo "WARNING: adopted drift outside the one-file commit contract (left uncommitted):"; \
		echo "$$residual"; \
	fi

# ── Claude Code Configuration ─────────────────────────────────────────────────

# Stow the claudecode package (settings and the skills cross-link into the
# top-level skills home). The deployed ~/.claude/CLAUDE.md is not stowed:
# it is a generated copy written by the claude install itself
# (step_claude_sync) and refreshed by sync-agents-md, so the claude install
# stands alone with no link chain and no checkout-depth dependency.
stow-claudecode:
	@echo "Stowing claudecode..."
	stow -v --no-folding -t $(STOW_TARGET) $(CLAUDECODE_PACKAGE)
	@echo "Done! Claude Code configuration stowed."

# Compile ~/.pi/agent/agents from the fleet agents (single source of truth;
# the pi frontmatter is constructed from each source's filename (the agent
# name), "# pi:" directive, description, and body). The write is
# ownership-gated at the target itself, so every caller (the installer's
# step, the stow tails) is contained: only a managed pi deployment receives
# the compiled fleet. The same gated pass deploys the tracked subagent
# provider groups map beside the compiled agents: group routing outranks
# the compiled frontmatter pins at dispatch, so deploying the fleet without
# the map (or leaving the map stale behind a manual cp) would let an old
# copy silently override the fresh pins. The map copy is atomic the way
# the generator's own writes are: mktemp inside the deployed subagent dir
# keeps the mv a same-filesystem rename, so an interrupted sync leaves
# the previous map in place instead of a truncated file the loader
# silently degrades from.
sync-pi-agents:
	@echo "Syncing pi agents from the fleet..."
	@test -f $(PI_AGENTS_GENERATOR) || (echo "ERROR: Generator script not found at $(PI_AGENTS_GENERATOR)" && exit 1)
	@test -f $(PI_PROVIDER_GROUPS) || (echo "ERROR: Provider groups map not found at $(PI_PROVIDER_GROUPS)" && exit 1)
	@if $(pi_deployment_managed); then \
		$(PI_AGENTS_GENERATOR) "$(STOW_TARGET)/.pi/agent/agents" && \
		mkdir -p "$(STOW_TARGET)/.pi/agent/extensions/subagent" && \
		map_tmp=$$(mktemp "$(STOW_TARGET)/.pi/agent/extensions/subagent/.provider-groups.json.XXXXXX") && \
		trap 'rm -f "$$map_tmp"' EXIT && \
		cp "$(PI_PROVIDER_GROUPS)" "$$map_tmp" && \
		mv "$$map_tmp" "$(STOW_TARGET)/.pi/agent/extensions/subagent/provider-groups.json" && \
		trap - EXIT; \
	else \
		echo "Skipping the pi agents compile (no managed pi deployment: ~/.pi/agent must be a clone carrying the pinned origin $(PI_ORIGIN))"; \
	fi
	@echo "Done! pi agents sync pass complete."

# Generate the instruction corpus's compiled AGENTS.md and refresh the
# deployed copies of it in one pass: ~/.pi/agent/AGENTS.md (pi's surface)
# and ~/.claude/CLAUDE.md, ~/.codex/AGENTS.md (real-file copies), each
# refreshed only where that tool's deployment is managed by this checkout
# (the ownership probes above). All three sides are containment-gated at
# the write, so a claude-only install never writes into the pi namespace,
# a pi-only install never writes into the claude or codex ones, and a
# vendor-created namespace is never rewritten by any install: each tool's
# install stands alone, and the claude and codex copies are written by
# generation, never by linking, so no install depends on another tool's
# deployment or on the checkout's layout.
sync-agents-md:
	@echo "Syncing AGENTS.md with the rules corpus..."
	@test -f $(AGENTS_MD_GENERATOR) || (echo "ERROR: Generator script not found at $(AGENTS_MD_GENERATOR)" && exit 1)
	@if $(pi_deployment_managed); then \
		$(AGENTS_MD_GENERATOR) "$(STOW_TARGET)/.pi/agent/AGENTS.md" || exit 1; \
	else \
		echo "Skipping ~/.pi/agent/AGENTS.md (no managed pi deployment: the clone must carry the pinned origin $(PI_ORIGIN))"; \
	fi; \
	if $(claude_deployment_managed); then \
		if [ -L "$(STOW_TARGET)/.claude/CLAUDE.md" ]; then \
			rm -f "$(STOW_TARGET)/.claude/CLAUDE.md"; \
		fi; \
		$(AGENTS_MD_GENERATOR) "$(STOW_TARGET)/.claude/CLAUDE.md" || exit 1; \
	else \
		echo "Skipping ~/.claude/CLAUDE.md refresh (no managed claude deployment: ~/.claude/settings.json must be a link resolving into this checkout)"; \
	fi; \
	if $(codex_deployment_managed); then \
		if [ -L "$(STOW_TARGET)/.codex/AGENTS.md" ]; then \
			rm -f "$(STOW_TARGET)/.codex/AGENTS.md"; \
		fi; \
		$(AGENTS_MD_GENERATOR) "$(STOW_TARGET)/.codex/AGENTS.md" || exit 1; \
	else \
		echo "Skipping ~/.codex/AGENTS.md refresh (no managed codex deployment: ~/.codex/config.toml must be a link resolving into this checkout)"; \
	fi; \
	echo "Done! AGENTS.md sync pass complete."

# AI bootstrap; TOOLS="pi claude" composes the named per-tool flows in
# one setup.sh run with no prompts. An explicitly empty TOOLS refuses at
# setup.sh's argument check instead of silently falling back to the
# prompt flow; omit TOOLS for the interactive selection, whose
# non-interactive default is no at every prompt.
bootstrap-ai:
	@./bootstrap/setup.sh --ai$(if $(filter command line environment,$(origin TOOLS)), --tools='$(TOOLS)')

install-opencode:
	@./bootstrap/setup.sh --ai --tool=opencode

install-claude:
	@./bootstrap/setup.sh --ai --tool=claude

install-pi:
	@./bootstrap/setup.sh --ai --tool=pi

check-bootstrap:
	@bash tests/bootstrap/test-split.sh

# Aliases
install: stow
uninstall: unstow

# Docker commands
# The AI image layers the AI phase over the configurable base image, so the
# base build stays the dotfiles repository's concern and the coupling stays
# a build argument. Build with: make build-ai [BASE_IMAGE=<ref>]
build-ai:
	docker build --build-arg BASE_IMAGE=$(BASE_IMAGE) -t $(CONTAINER):ai --no-cache -f bootstrap/Dockerfile .

run-ai:
	docker run -it --rm -v .:/root/$(CURRENT_DIR) -w /root/$(CURRENT_DIR) $(CONTAINER):ai

# Designated scratch for verifier dispatches: the only host path a verify
# container may write. Unique per make invocation so concurrent verifier
# dispatches never share a scratch dir; evaluated once at parse time so
# the mkdir and the docker mount bind the same directory. Override to
# relocate the family.
ifeq ($(origin FLEET_VERIFY_SCRATCH),undefined)
FLEET_VERIFY_SCRATCH := /tmp/llm/fleet-verify-$(shell date +%s%N)
endif

# The sibling tasks store: the transferred battery's maintenance sections
# run the store's make targets (with fixture BOARDS and a fixture
# TASKS_DEV_ROOT), so the container needs to resolve the store path the
# suites derive. The mount is read-only, which makes the no-live-store-
# mutation guarantee structural in-container; the suites' own fixture
# pins cover the host side. Present only when the store exists at its
# default location; override to relocate. The identical host path keeps
# every suite-side resolution unchanged.
TASKS_STORE_MOUNT_PATH ?= /home/khave/dev/tasks
ifneq ($(wildcard $(TASKS_STORE_MOUNT_PATH)/Makefile),)
TASKS_STORE_MOUNT := -v $(TASKS_STORE_MOUNT_PATH):$(TASKS_STORE_MOUNT_PATH):ro
else
TASKS_STORE_MOUNT :=
endif

# A linked worktree's .git file points at the main .git by absolute path, so
# git inside the container resolves only when the common dir exists at that
# same path. A main checkout carries .git inside the repo mount and needs no
# extra mount.
GIT_COMMON_DIR := $(shell git rev-parse --path-format=absolute --git-common-dir 2>/dev/null)
ifeq ($(GIT_COMMON_DIR),$(CURDIR)/.git)
DOCKER_WORKTREE_GIT_MOUNT :=
else ifneq ($(GIT_COMMON_DIR),)
DOCKER_WORKTREE_GIT_MOUNT := -v $(GIT_COMMON_DIR):$(GIT_COMMON_DIR):ro
else
DOCKER_WORKTREE_GIT_MOUNT :=
endif

# In-container verification entry for verifier subagent dispatches. The
# payload runs inside agenttools_dev: the repo mounts read-only, the network
# is off, and writes are bounded to the designated scratch, so recipe code
# cannot mutate the repo or the host and cannot reach remote endpoints. The
# sibling store mounts read-only at its host path (the transferred battery's
# maintenance sections resolve it; every write stays on the scratch-backed
# fixtures). The suite's exit code survives both cleanups: the in-container trailing
# rm removes the run's root-owned scratch files, which the host user could
# not delete, and the host-side wrapper then rmdirs the run's scratch dir,
# which succeeds only when that cleanup emptied it, so remnants stay
# behind. The verifier's permission-layer allowlist stays as
# defense-in-depth.
verify:
	@docker image inspect $(CONTAINER):ai >/dev/null 2>&1 \
		|| { echo "ERROR: image $(CONTAINER):ai not found; run 'make build-ai' first" >&2; exit 1; }
	@mkdir -p $(FLEET_VERIFY_SCRATCH)
	@echo "Running the container verification suite (repo read-only, network off)..."
	docker run --rm --network none -v $(CURDIR):/root/agent-tools:ro $(DOCKER_WORKTREE_GIT_MOUNT) $(TASKS_STORE_MOUNT) -v $(FLEET_VERIFY_SCRATCH):/scratch -e TMPDIR=/scratch -w /root/agent-tools $(CONTAINER):ai sh -c 'make verify-inner; rc=$$?; rm -rf /scratch/* /scratch/.[!.]* /scratch/..?* 2>/dev/null; exit $$rc'; status=$$?; rmdir $(FLEET_VERIFY_SCRATCH) 2>/dev/null; exit $$status

# ── Testing ───────────────────────────────────────────────────────────────────

# Discover expected rules and skills from the source directories automatically
EXPECTED_RULES := $(notdir $(wildcard rules/*.md))
EXPECTED_SKILLS := $(foreach d,$(wildcard skills/*),$(notdir $(d)))

# GNU stow's built-in default ignore list (man stow, "Ignore Lists") plus
# .stow-local-ignore control files: stow never deploys these, so the
# deployment completeness walk must skip them too. The trailing (/|$) makes
# a match cover the whole subtree beneath an ignored directory, not just
# the directory entry itself.
STOW_DEFAULT_IGNORE_REGEX := (^|/)(\.stow-local-ignore|CVS|RCS|SCCS|\.git|\.gitignore|\.gitmodules|\.gitattributes|\.cvsignore|\.cvsrc|\.svn|\.arch-ids|\{arch\}|=BUILD|=DEPS|=CHECKIN|=template|\.bzr|\.bzrignore|\.hg|\.hgignore|_darcs)(/|$$)

# The shared deployment-completeness walk: one implementation of stow's
# per-package ignore semantics serving both consumers, the status walk
# and check_deploy_completeness, so the two targets cannot disagree.
# Per package it checks the directory, assembles the local ignore list
# through the sed and paste transform, composes ignore_re from
# STOW_DEFAULT_IGNORE_REGEX plus the package's local ignores, validates
# the assembled regex unconditionally (an invalid regex is a hard
# failure in both modes, so neither consumer can false-green it),
# captures the filtered relative paths in a single find pass; report
# mode derives both counts from that captured list (POSIX sh scopes
# while-in-pipeline counters to a subshell, so the list is captured
# rather than recounted on the filesystem), and fail mode iterates it
# for the missing-path probe. MODE carries exactly the
# consumers' divergence: 'fail' exits 1 on the first missing path with
# the remediation hint, the test-links contract; 'report' accumulates
# pkg=missing/total into the caller's results variable and continues,
# the status contract, whose missing-directory note is part of that
# report. Package paths are quoted uniformly; the glued redirects and
# the command-substitution capture keep the make -n status dry-run free
# of write commands and redirect sequences, and the split test's
# read-only pins strip the dry-run's double-quoted literals before
# scanning, so fail-mode message wording (the diagnosis prose) stays
# outside the pins.
# $(call deploy_completeness_walk, PACKAGES, MODE)
define deploy_completeness_walk
for pkg in $(1); do \
    if [ ! -d "$$pkg" ]; then \
        if [ '$(2)' = 'fail' ]; then \
            echo "FAIL: package directory '$$pkg' missing from the repo"; \
            exit 1; \
        fi; \
        echo "    $$pkg: package directory missing from the repo"; \
        continue; \
    fi; \
    local_ignores=''; \
    if [ -f "$$pkg/.stow-local-ignore" ]; then \
        local_ignores=$$(sed -e '/^[[:space:]]*#/d' -e '/^[[:space:]]*$$/d' "$$pkg/.stow-local-ignore" | paste -sd '|' -); \
    fi; \
    ignore_re="$(STOW_DEFAULT_IGNORE_REGEX)$${local_ignores:+|$$local_ignores}"; \
    echo '' | grep -E "$$ignore_re" >/dev/null 2>&1; \
    if [ $$? -gt 1 ]; then \
        echo "FAIL: invalid ignore regex for $$pkg: $$ignore_re" && exit 1; \
    fi; \
    walk_list=$$(find "$$pkg" \( -type f -o -type l \) | sed "s|^$$pkg/||" | grep -Ev "$$ignore_re"); \
    if [ '$(2)' = 'fail' ]; then \
        if [ -n "$$walk_list" ]; then \
            printf '%s\n' "$$walk_list" | while IFS= read -r rel; do \
                deployed="$(STOW_TARGET)/$$rel"; \
                if [ ! -e "$$deployed" ] && [ ! -L "$$deployed" ]; then \
                    echo "FAIL: $$deployed missing from deployment (repo: $$pkg/$$rel; stale stow links)"; \
                    echo "      Run 'make stow' or 'make restow' to deploy it."; \
                    exit 1; \
                fi; \
            done || exit 1; \
        fi; \
        echo "    $$pkg OK"; \
    else \
        total=0; \
        if [ -n "$$walk_list" ]; then \
            total=$$(printf '%s\n' "$$walk_list" | wc -l); \
        fi; \
        missing=0; \
        if [ -n "$$walk_list" ]; then \
            missing=$$(printf '%s\n' "$$walk_list" | while IFS= read -r rel; do \
                { [ -e "$(STOW_TARGET)/$$rel" ] || [ -L "$(STOW_TARGET)/$$rel" ]; } || printf '%s\n' "$$rel"; \
            done | wc -l); \
        fi; \
        results="$$results $$pkg=$$missing/$$total"; \
    fi; \
done
endef

# Check deployment completeness: every file stow would deploy from the
# stowed packages must exist under the stow target. Repo-to-target
# direction only, so pre-existing unmanaged files at the target never
# fail this check. The fail-mode entry point over the shared walk
# above; the banner and the per-package OK lines are this consumer's
# surface, the walk owns the semantics.
# $(call check_deploy_completeness, PACKAGES)
define check_deploy_completeness
@echo "  Checking deployment completeness..."; \
$(call deploy_completeness_walk,$(1),fail)
endef

# Corpus gates that ride every suite target (the gate-list gap):
# a landing gate list can cherry-pick suites and skip the corpus
# checks, so the gates travel as prerequisites of
# every suite target a gate list can name instead of only these
# aggregates. Make runs a prerequisite once per invocation, so a full
# make test pays the gates once. The census checks (INVENTORY counts
# and membership) ride inside lint-corpus; the sync checks are the
# two test-sync suites. The gate targets themselves stay
# prerequisite-free so the graph stays acyclic: a gate list naming any
# test target then meets all three gates, because a target that is not
# a gate carries them and a target that is one is a gate. The wiring
# pin is test-gate-wiring.
CORPUS_GATES := lint-corpus test-agents-md test-pi-agents

# Test deployment completeness, symlinks, and opencode rules loading
test: lint-corpus test-gate-wiring test-smoke test-links check-bootstrap test-bootstrap-install test-rules test-task-metrics test-tasks test-tasks-hazard test-maintenance-retarget test-cli-live test-pi-extractor test-oc-continue test-agents-md test-pi-agents test-pi test-task-storage-opencode test-task-storage-adversarial
	@echo ""
	@echo "All tests passed!"

# Full check flow: the complete test suite
check: test

# In-container suite behind make verify: the repo content checks, which
# need no network and no host deployment state. The host deployment checks
# (test-links, test-rules) stay host-only in test. The task-storage suites
# run their degradation contract (ISOLATION_ALLOW_DEGRADED=1: the container
# has no bwrap, no node, and no opencode), so enforced labels come only
# from full-mode host runs. The transferred tasks battery runs from its
# landing path with the repo's own bin/tasks; the suites build their own
# fixture stores, and the maintenance sections resolve the sibling store
# through the read-only mount the verify target supplies, so no writable
# store access is needed. The prerequisite chain
# is the per-suite exit-gating loop itself: each suite target runs its own
# runner script and make stops at the first nonzero exit, so no aggregate
# exit code can mask an individual suite failure (the coding standards'
# Test Suite Invocation rule).
verify-inner: export ISOLATION_ALLOW_DEGRADED := 1
# The battery's lint-reachability fixtures plant real commits; hosts carry
# a git identity in their config, a fresh container does not, so the
# fixture commits get the repository's own public identity from here.
verify-inner: export GIT_AUTHOR_NAME := Tho Ha
verify-inner: export GIT_AUTHOR_EMAIL := ThoDHa@users.noreply.github.com
verify-inner: export GIT_COMMITTER_NAME := Tho Ha
verify-inner: export GIT_COMMITTER_EMAIL := ThoDHa@users.noreply.github.com
verify-inner: lint-corpus test-gate-wiring test-smoke check-bootstrap test-bootstrap-install test-task-metrics test-task-access-drift test-task-access-replay test-task-access-tierb test-pi-extractor test-oc-continue test-agents-md test-pi-agents test-pi test-task-storage-opencode test-task-storage-adversarial
	@echo ""
	@echo "Running the transferred tasks battery from its landing path..."
	@bash tests/tasks-cli/tasks/test-tasks.sh
	@bash tests/tasks-cli/tasks/test-tasks-hazard.sh
	@echo ""
	@echo "Container verification suite passed!"

# AI deployment markers: an agents tree or any deployed helper link (the
# AI_HELPERS derivation) means the machine opted into the AI phase at
# some point. The marker probe scopes only the verdict wording; the
# completeness walk in test-links follows the same applicability rule
# the stow set uses (the applicable packages when the AI phase is
# deployed, nothing when it is not), so a machine without a tool is
# never failed for that tool's undeployed links. Overridable on the
# command line so the split test can pin both branches.
AI_DEPLOYED := $(shell [ -e "$(HOME)/.agents" ] && echo 1 || for h in $(AI_HELPERS); do if [ -e "$(HOME)/.local/bin/$$h" ]; then echo 1; break; fi; done)
TEST_LINK_PACKAGES := $(if $(AI_DEPLOYED),$(STOW_PACKAGES),)

# Test deployment completeness and that all expected symlinks exist
test-links: $(CORPUS_GATES)
	$(call check_deploy_completeness,$(TEST_LINK_PACKAGES))
	@echo "Testing opencode symlinks..."
ifneq ($(OPENCODE_PRESENT),)
	@echo "  Checking rules directory exists..."
	@test -d $(OPENCODE_RULES) || (echo "FAIL: $(OPENCODE_RULES) directory missing" && exit 1)
	@echo "  Checking rules files..."
	@for file in $(EXPECTED_RULES); do \
		test -L $(OPENCODE_RULES)/$$file || { echo "FAIL: $$file symlink missing"; exit 1; }; \
		echo "    $$file OK"; \
	done
	@echo "  Checking opencode config symlinks..."
	@for file in opencode.json cli.json; do \
		test -L $(OPENCODE_CONFIG)/$$file || { echo "FAIL: $$file symlink missing"; exit 1; }; \
		echo "    $$file OK"; \
	done
	@echo "  Checking opencode plugin deployment..."
	@test -L $(OPENCODE_CONFIG)/plugin/task-storage-guard.ts || { echo "FAIL: task-storage-guard.ts plugin symlink missing (run 'make stow')"; exit 1; }
	@resolved=$$(readlink -f $(OPENCODE_CONFIG)/plugin/task-storage-guard.ts) && test -f "$$resolved" || { echo "FAIL: task-storage-guard.ts plugin symlink does not resolve to a real file (dangling)"; exit 1; }
	@echo "    task-storage-guard.ts OK"
else
	@echo "  Skipping opencode checks (opencode not installed)"
endif
	@echo "  Checking skills..."
	@for skill in $(EXPECTED_SKILLS); do \
		test -f $(STOW_TARGET)/.agents/skills/$$skill/SKILL.md || { echo "FAIL: $$skill skill missing"; exit 1; }; \
		echo "    $$skill OK"; \
	done
ifneq ($(CLAUDE_PRESENT),)
	@test -d $(STOW_TARGET)/.claude/skills || (echo "FAIL: ~/.claude/skills link missing" && exit 1)
	@echo "    ~/.claude/skills OK"
else
	@echo "  Skipping claudecode checks (claude not installed)"
endif
ifneq ($(CODEX_PRESENT),)
	@test -L $(STOW_TARGET)/.codex/config.toml || (echo "FAIL: ~/.codex/config.toml link missing" && exit 1)
	@echo "    ~/.codex/config.toml OK"
else
	@echo "  Skipping codex checks (codex not installed)"
endif
	@echo "  Checking the deployed AGENTS.md copies (content-resolution)..."
	@if $(claude_deployment_managed); then \
		check_tmp=$$(mktemp -d) || exit 1; \
		if ! $(AGENTS_MD_GENERATOR) "$$check_tmp/CLAUDE.md" >/dev/null 2>&1; then \
			rm -rf "$$check_tmp"; \
			echo "FAIL: fresh CLAUDE.md generation failed" && exit 1; \
		fi; \
		if ! cmp -s "$$check_tmp/CLAUDE.md" "$(STOW_TARGET)/.claude/CLAUDE.md"; then \
			rm -rf "$$check_tmp"; \
			echo "FAIL: ~/.claude/CLAUDE.md does not match a fresh generation of the rules; run 'make sync-agents-md'" && exit 1; \
		fi; \
		rm -rf "$$check_tmp"; \
		echo "    ~/.claude/CLAUDE.md matches the generated bytes OK"; \
	else \
		echo "    Skipping ~/.claude/CLAUDE.md (not managed by this checkout)"; \
	fi; \
	if $(codex_deployment_managed); then \
		check_tmp=$$(mktemp -d) || exit 1; \
		if ! $(AGENTS_MD_GENERATOR) "$$check_tmp/AGENTS.md" >/dev/null 2>&1; then \
			rm -rf "$$check_tmp"; \
			echo "FAIL: fresh codex AGENTS.md generation failed" && exit 1; \
		fi; \
		if ! cmp -s "$$check_tmp/AGENTS.md" "$(STOW_TARGET)/.codex/AGENTS.md"; then \
			rm -rf "$$check_tmp"; \
			echo "FAIL: ~/.codex/AGENTS.md does not match a fresh generation of the rules; run 'make sync-agents-md'" && exit 1; \
		fi; \
		rm -rf "$$check_tmp"; \
		echo "    ~/.codex/AGENTS.md matches the generated bytes OK"; \
	else \
		echo "    Skipping ~/.codex/AGENTS.md (not managed by this checkout)"; \
	fi
	@echo "Symlink tests passed!"

# Test that opencode loads all rules files correctly
test-rules: $(CORPUS_GATES)
	@echo "Testing opencode rules loading..."
ifneq ($(OPENCODE_PRESENT),)
	@echo "  Running opencode to verify rules are loaded..."
	@set -e; \
	gateway_url=$$(python3 -c "import json; print(json.load(open('opencode/.config/opencode/opencode.json'))['providers']['thoai-local']['settings']['baseURL'])" 2>/dev/null) || \
		{ echo "FAIL: cannot extract thoai-local baseURL from opencode/.config/opencode/opencode.json"; exit 1; }; \
	case "$$gateway_url" in \
		http://*|https://*) ;; \
		*) echo "FAIL: could not extract model gateway baseURL from opencode.json"; exit 1 ;; \
	esac; \
	if ! command -v curl >/dev/null 2>&1; then \
		echo "  Skipping opencode rules check (curl unavailable to probe model gateway)"; \
		exit 0; \
	fi; \
	if ! curl -s -o /dev/null --connect-timeout 5 --max-time 10 "$$gateway_url"; then \
		echo "  Skipping opencode rules check (model gateway $$gateway_url unreachable)"; \
		exit 0; \
	fi; \
	echo "  Model gateway $$gateway_url reachable, running pinned model test..."; \
	opencode run --auto --model thoai-local/Qwen/Qwen2.5-Coder-7B-Instruct-GGUF:Q4_K_M "List the rules files you have loaded and the skills available to you. Just names, one per line." 2>&1 | \
		tee /tmp/llm-rules-test.txt >/dev/null; \
	grep -qiE "(^|[^[:alpha:]])core\.md|coding-standards|execution-standards" /tmp/llm-rules-test.txt || \
		(echo "FAIL: Rules files not detected in response (expected coding-standards.md, core.md, or execution-standards.md). Output:" && cat /tmp/llm-rules-test.txt && exit 1); \
	grep -qiE "delegation|git-protocol|task-files" /tmp/llm-rules-test.txt || \
		(echo "FAIL: Skills not detected in response (expected delegation, git-protocol, or task-files). Output:" && cat /tmp/llm-rules-test.txt && exit 1); \
	echo "  Rules loading confirmed!"; \
	echo "Rules test passed!"
else
	@echo "  Skipping rules test (opencode not installed)"
endif

# Mechanical corpus lint: dashes, links, headings, INVENTORY sync, budgets
lint-corpus:
	@echo "Linting the corpus..."
	@bash tests/corpus/lint-corpus.sh

# Wiring pin for the corpus gates: proves
# every suite target a landing gate list can name executes the full
# corpus gate set, so a gate-list omission still meets the gates.
test-gate-wiring: $(CORPUS_GATES)
	@echo "Testing the corpus gate wiring pin..."
	@bash tests/corpus/test-gate-wiring.sh

# Smoke-harness validate mode: hermetic scenario shape, registry, fixture,
# and grader checks for the manager routing smoke set (no model calls;
# the live runner tests/smoke/run-smoke.sh is explicit-invocation only).
test-smoke: $(CORPUS_GATES)
	@echo "Testing the smoke harness instrument..."
	@bash tests/smoke/run-smoke.sh --validate

# Task-access drift check (Tier A): green on the empty
# migrated-surfaces list at landing, red on every planted failure fixture.
test-task-access-drift: $(CORPUS_GATES)
	@echo "Testing task-access drift check..."
	@bash tests/task-access/test-drift.sh

# Command-sufficiency replay (Tier A): each role's authorized
# command set replayed against a seeded TASKS_DIR fixture board under PATH
# shims refusing direct .tasks arguments.
test-task-access-replay: $(CORPUS_GATES)
	@echo "Testing task-access command-sufficiency replay..."
	@bash tests/task-access/test-replay.sh

# The opencode task-storage enforcement suite; sections 1-4 are hermetic
# service units; the e2e section drives real opencode sessions (LLM
# calls on the fleet worker model) and is announced as skipped under
# ISOLATION_ALLOW_DEGRADED=1 when opencode is missing, failing loudly
# otherwise.
test-task-storage-opencode: export PATH := $(CURDIR)/bin:$(PATH)
test-task-storage-opencode: $(CORPUS_GATES)
	@echo "Testing opencode task-storage enforcement..."
	@bash tests/task-storage-isolation/test-opencode-enforcement.sh

# The adversarial bypass suite, opencode column: the
# landed BrokerService through the real bridge client. The pi column
# moved with the extensions to ThoDHa/pi (PIRELOC-1) and runs there.
# With ISOLATION_ALLOW_DEGRADED=1 the bwrap-dependent sections announce
# as skipped and the suite gates on what ran.
test-task-storage-adversarial: export PATH := $(CURDIR)/bin:$(PATH)
test-task-storage-adversarial: $(CORPUS_GATES)
	@echo "Testing the task-storage adversarial bypass suite..."
	@bash tests/task-storage-isolation/run-adversarial.sh

# Tier-B fixture harness skeleton: per-role dispatch configs
# validated by an ordered-rule evaluator plus the transcript audit; the
# representative executions themselves are ORCH-4-9-4's.
test-task-access-tierb: $(CORPUS_GATES)
	@echo "Testing task-access Tier-B fixture skeleton..."
	@bash tests/task-access/test-tier-b.sh

# Test the oc-continue runner (budgets, retention, follow, flag contract)
test-oc-continue: $(CORPUS_GATES)
	@echo "Testing oc-continue runner..."
	@bash tests/oc-continue/test-oc-continue.sh

# Test the versioned metrics ledger contract (schema, validator, fixtures)
test-task-metrics: $(CORPUS_GATES)
	@echo "Testing task-metrics ledger contract..."
	@bash tests/task-metrics/test-task-metrics.sh

# Test the pi extractor (task-metrics pi) against the hermetic fixture store
# and the ledger validator
test-pi-extractor: $(CORPUS_GATES)
	@echo "Testing task-metrics pi extractor..."
	@bash tests/task-metrics/test-pi-extractor.sh

# The transferred tasks battery (the store-side suites at their landing
# path, run against disposable fixture stores through the repo's own
# bin/tasks)
test-tasks: $(CORPUS_GATES)
	@echo "Testing the tasks board tool battery..."
	@bash tests/tasks-cli/tasks/test-tasks.sh

# The transferred parser-hazard characterization suite
test-tasks-hazard: $(CORPUS_GATES)
	@echo "Testing the tasks parser hazard pins..."
	@bash tests/tasks-cli/tasks/test-tasks-hazard.sh

# The store maintenance retarget: the prepared Makefile change proven
# against a fixture store with the repo binary driving the targets (the
# suite is pre/post-landing aware, so it stays green across the user's
# store-side landing)
test-maintenance-retarget: $(CORPUS_GATES)
	@echo "Testing the store maintenance retarget..."
	@bash tests/tasks-maintenance/test-maintenance-retarget.sh

# The CLI live-equivalence: the deployed tasks command exercised end to
# end from project directories (the resolution semantics, the board
# lifecycle, concurrent claims, and byte-equivalence with the
# transferred baseline binary), all on disposable fixtures
test-cli-live: $(CORPUS_GATES)
	@echo "Testing the deployed tasks command live-equivalence..."
	@bash tests/tasks-cli-live/test-cli-live.sh

# Test that the generated pi AGENTS.md matches a fresh generation of the rules
test-agents-md:
	@echo "Testing pi AGENTS.md sync (~/.pi/agent/AGENTS.md vs rules)..."
	@bash tests/agents-md/test-sync.sh

# Test that the generated pi agents match a fresh compilation of the fleet
test-pi-agents:
	@echo "Testing pi agents sync (generated files vs fleet)..."
	@bash tests/pi-agents/test-sync.sh

# Fleet manager source and its digest pin (see pin-manager-body; the digest
# must match the single digest home tests/lib/body-digest.sh)
FLEET_MANAGER_MD := agents/manager.md
MANAGER_BODY_PIN := tests/pi-agents/manager-body.sha256

# Regenerate the manager body digest pin through the single digest home
# (tests/lib/body-digest.sh, shared with the sync suites). Refuses to
# write a vacuous pin: a missing fleet manager.md, a digest pipeline that
# produced nothing, or an empty body (an unclosed frontmatter extracts no
# lines, and empty input hashes to the well-known empty digest) each fail
# loudly instead of pinning, which would leave the sync guard dying
# vacuously after the next re-pin.
pin-manager-body:
	@test -f $(FLEET_MANAGER_MD) || { echo "ERROR: $(FLEET_MANAGER_MD) not found; nothing to pin" >&2; exit 1; }; \
	digest=$$(bash tests/lib/body-digest.sh $(FLEET_MANAGER_MD)) || \
		{ echo "ERROR: hashing the $(FLEET_MANAGER_MD) body failed" >&2; exit 1; }; \
	[ -n "$$digest" ] || { echo "ERROR: body extraction from $(FLEET_MANAGER_MD) produced no digest" >&2; exit 1; }; \
	empty_digest=$$(printf '' | sha256sum | cut -d' ' -f1) || \
		{ echo "ERROR: computing the empty-input reference digest failed" >&2; exit 1; }; \
	if [ "$$digest" = "$$empty_digest" ]; then \
		echo "ERROR: $(FLEET_MANAGER_MD) body is empty (digest $$digest matches empty input);" >&2; \
		echo "  the frontmatter is probably missing or never closes with a second ---. Fix the file, then rerun." >&2; \
		exit 1; \
	fi; \
	printf '# sha256 of the fleet manager body (everything below the frontmatter closing ---); refresh: make pin-manager-body\n' > $(MANAGER_BODY_PIN); \
	printf '%s\n' "$$digest" >> $(MANAGER_BODY_PIN); \
	echo "Pinned the $(FLEET_MANAGER_MD) body digest to $(MANAGER_BODY_PIN)"

# Test the pi integration contract: setup.sh's pi functions and gates,
# and the seed config repo's whitelist and pre-commit secrets guard
# against a local fixture replica. Hermetic: the feed and the pi binary
# are faked on PATH, and the ThoDHa/pi origin is probed only when the
# network is reachable, so the suite runs green network-off
# (verify-inner) with the origin section announced as skipped.
test-pi: $(CORPUS_GATES)
	@echo "Testing the pi integration contract..."
	@bash tests/pi/test-pi.sh

# Fresh-install suite: the installer exercised end to end under throwaway
# homes with synthetic fixtures, covering the combination matrix (each
# tool alone, each pair, all three), the idempotent second run, installs
# from nonstandard checkout depths, the prerequisite gates, and the
# generated-output content resolution against the deployment mechanisms.
# Defined after CORPUS_GATES on purpose: the gate list is an immediately
# expanded variable, so a target defined before it would carry an empty
# prerequisite list and silently skip the gates.
test-bootstrap-install: $(CORPUS_GATES)
	@echo "Testing the installer (fresh installs under temporary HOMEs)..."
	@bash tests/bootstrap/test-install.sh

# Help
help:
	@echo "Agent Tools Management"
	@echo "======================"
	@echo ""
	@echo "Setup Commands:"
	@echo "  make install     - Symlink all applicable packages"
	@echo "  make bootstrap-ai - Install AI tools and configs (TOOLS=\"pi claude\" selects tools explicitly, no prompts)"
	@echo "  make status      - Report the live deployment state (AI markers, tools, package links)"
	@echo "  make install-opencode - Install opencode + config"
	@echo "  make install-claude   - Install Claude Code + config"
	@echo "  make install-pi       - Install the pi coding agent"
	@echo "  make print-VAR   - Print a bootstrap phase declaration (e.g. make print-AI_PACKAGES)"
	@echo "  make check-bootstrap - Check the bootstrap wiring"
	@echo "  make uninstall   - Remove all symlinks"
	@echo ""
	@echo "Stow Commands:"
	@echo "  make stow        - Symlink ALL applicable packages at once"
	@echo "  make unstow      - Remove stow symlinks"
	@echo "  make restow      - Update symlinks (unstow + stow)"
	@echo "  make dry-run     - Preview what would be stowed"
	@echo "  make clean-stow  - Remove conflicting files before stowing"
	@echo "  make readopt     - Re-adopt opencode.json/cli.json after a runtime rewrite"
	@echo "  make stow-PKG    - Stow a single package   (e.g., make stow-common)"
	@echo "  make unstow-PKG  - Unstow a single package"
	@echo "  make restow-PKG  - Restow a single package"
	@echo ""
	@echo "Claude Code Configuration:"
	@echo "  make stow-claudecode    - Stow claudecode package (settings, skills)"
	@echo "  make unstow-claudecode  - Unstow claudecode package"
	@echo "  make stow-codex         - Stow codex package (config.toml ownership marker)"
	@echo "  make unstow-codex       - Unstow codex package"
	@echo ""
	@echo "Compiled Instruction Surfaces:"
	@echo "  make sync-pi-agents     - Compile ~/.pi/agent/agents and deploy the provider groups map"
	@echo "  make sync-agents-md     - Generate AGENTS.md and refresh the deployed copies (pi, claude, codex)"
	@echo "  make pin-manager-body   - Regenerate the manager body digest pin (rejects missing or empty body)"
	@echo ""
	@echo "Testing:"
	@echo "  make test        - Run all tests (corpus lint + symlinks + rules + the transferred battery + helpers + pi)"
	@echo "  make check       - Alias for make test"
	@echo "  make lint-corpus - Mechanical corpus lint (dashes, links, INVENTORY sync)"
	@echo "  make test-gate-wiring - Prove every suite target carries the corpus gates (wiring pin)"
	@echo "  make verify      - Container verification suite (verifier dispatches)"
	@echo "  make test-links  - Verify stow deployment completeness and symlinks"
	@echo "  make test-rules  - Verify opencode loads all rules files"
	@echo "  make test-tasks  - Run the transferred tasks board battery"
	@echo "  make test-tasks-hazard - Run the transferred parser hazard pins"
	@echo "  make test-maintenance-retarget - Prove the store maintenance targets run with an external binary (the prepared retarget)"
	@echo "  make test-cli-live - Prove the deployed tasks command resolves and drives boards from project directories"
	@echo "  make test-oc-continue - Verify the oc-continue runner"
	@echo "  make test-agents-md - Verify ~/.pi/agent/AGENTS.md matches a fresh generation of the rules"
	@echo "  make test-pi-agents - Verify ~/.pi/agent/agents matches a fresh compilation of the fleet"
	@echo "  make test-pi     - Verify the pi integration contract (feed parsers, gates, seed repo guard)"
	@echo "  make test-smoke  - Validate the smoke harness instrument (scenarios, registry, grader self-test)"
	@echo "  make test-task-storage-opencode - Verify the opencode task-storage enforcement suite"
	@echo "  make test-task-storage-adversarial - Verify the adversarial bypass suite (opencode column)"
	@echo ""
	@echo "Available stow packages: $(STOW_PACKAGES_ALL)"
	@echo "opencode/claudecode are stowed only when the tool is installed"
	@echo "(override with FORCE_OPENCODE=1 / FORCE_CLAUDECODE=1)"
	@echo ""
	@echo "Docker Commands:"
	@echo "  make build-ai    - Build the AI image over the configurable base (BASE_IMAGE=<ref>, default base_dev:latest)"
	@echo "  make run-ai      - Run the AI-enabled container"
