#!/usr/bin/env bash
# Hermetic bootstrap checks for the agent-tools AI phase: no package
# installs, no network, no stow. Plan shape, the Makefile declaration
# bridge, the base-completion gate, the per-tool wiring, the AI-phase
# stow surface, and the phase-surface pins all live here. The base-phase
# pins (the shell/tmux/neovim surfaces) stay in the dotfiles repository,
# which owns that phase; this file pins the AI half this repo carries.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../.."
bash -n bootstrap/setup.sh

# Read a bootstrap phase declaration from the Makefile through the print
# bridge: the same channel setup.sh's plan preview consumes.
bridge() { make -s --no-print-directory "print-$1"; }

# The AI plan pins ride the explicit --tools selection: the named
# per-tool flows compose in one run, no prompts. plain pins the
# prompt-default flip separately: plain --ai in plan mode selects
# nothing, because prompt_yes_no's non-interactive default is no at all
# three tool prompts.
ai="$(bash bootstrap/setup.sh --ai --tools="opencode claude pi" --plan </dev/null)"
plain="$(bash bootstrap/setup.sh --ai --plan </dev/null)"
container_ai="$(SKIP_CHSH=1 bash bootstrap/setup.sh --ai --tools="opencode claude" --plan </dev/null)"
tool_pi="$(bash bootstrap/setup.sh --ai --tool=pi --plan </dev/null)"

for step in step_stow_opencode step_opencode step_context_manager \
            step_stow_claude step_claude step_claude_stow step_claude_sync \
            step_stow_pi step_pi step_sync_pi "Verification"; do
    grep -Fxq "PLAN: $step" <<<"$ai"
done
if grep -Eq '^PLAN: (Stow dotfiles|System packages|NeoVim|Zsh|fzf|Tmux|NVM|eza|Docker)' <<<"$ai"; then
    echo "AI plan repeats base setup" >&2; exit 1
fi
for step in step_stow_opencode step_opencode step_context_manager \
            step_stow_claude step_claude step_claude_stow step_claude_sync "Verification"; do
    grep -Fxq "PLAN: $step" <<<"$container_ai"
done
if grep -Eq '^PLAN: (step_stow_pi|step_pi|step_sync_pi)' <<<"$container_ai"; then
    echo "Container plan contains host-only pi" >&2; exit 1
fi
for step in step_stow_pi step_pi step_sync_pi "Verification"; do
    grep -Fxq "PLAN: $step" <<<"$tool_pi"
done
if grep -Eq '^PLAN: step_(opencode|context_manager|claude)' <<<"$tool_pi"; then
    echo "Per-tool plan leaks other tools' steps" >&2; exit 1
fi

# The non-interactive prompt default is no (fail-safe): plain --ai with
# no --tools selects nothing.
if grep -Eq '^PLAN: step_' <<<"$plain"; then
    echo "Plain --ai plan still selects tool steps; the non-interactive default must stay no" >&2; exit 1
fi

# TOOLS composes exactly the named per-tool flows in one run.
tools_pc="$(bash bootstrap/setup.sh --ai --tools="pi claude" --plan </dev/null)"
for step in step_stow_pi step_pi step_sync_pi step_stow_claude step_claude step_claude_stow step_claude_sync "Verification"; do
    grep -Fxq "PLAN: $step" <<<"$tools_pc"
done
if grep -Eq '^PLAN: step_(stow_opencode|opencode|context_manager)' <<<"$tools_pc"; then
    echo "TOOLS selection leaked unselected tools' steps" >&2; exit 1
fi

# Refusals: an explicitly empty --tools and unknown names both exit 2
# with the valid names listed, at argument-check time (hermetic).
if bash bootstrap/setup.sh --ai --tools= </dev/null >/dev/null 2>&1; then
    echo "An explicitly empty --tools must refuse" >&2; exit 1
fi
if bash bootstrap/setup.sh --ai --tools="pi pi" </dev/null >/dev/null 2>&1; then
    echo "A duplicate --tools name must refuse" >&2; exit 1
fi
tools_refusal="$(bash bootstrap/setup.sh --ai --tools="pi bogus" </dev/null 2>&1)" \
    && { echo "An unknown --tools name must refuse" >&2; exit 1; }
grep -Fq 'bogus' <<<"$tools_refusal"
grep -Fq 'opencode claude pi codex' <<<"$tools_refusal"

# Declaration bridge: the plans' surface previews must match the Makefile
# declarations exactly, so behavior and tests move together on a change.
ai_pkgs="$(bridge AI_PACKAGES)"
grep -Fxq "PLAN: ai stow packages: $ai_pkgs" <<<"$ai"
grep -Fxq "PLAN: tool opencode steps: $(bridge TOOL_OPENCODE_STEPS)" <<<"$ai"
grep -Fxq "PLAN: tool claude steps: $(bridge TOOL_CLAUDE_STEPS)" <<<"$ai"
grep -Fxq "PLAN: tool pi steps: $(bridge TOOL_PI_STEPS)" <<<"$ai"
grep -Fxq "PLAN: tool codex steps: $(bridge TOOL_CODEX_STEPS)" <<<"$ai"

# AI_HELPERS derivation: the bridged list must equal the bin/ contents
# exactly, and the marker probes must read it, so an executable added
# under bin/ moves every consumer at once and no hand-maintained
# helper-name list remains outside the tree.
helpers="$(bridge AI_HELPERS)"
[ -n "$helpers" ] || { echo "AI_HELPERS derivation is empty" >&2; exit 1; }
[ "$(printf '%s\n' $helpers | sort)" = "$(ls bin | sort)" ] \
    || { echo "AI_HELPERS does not match bin/ contents: $helpers" >&2; exit 1; }

# AI_PACKAGES: the AI stow set is exactly the common package (the shared
# ~/.agents/skills and ~/.local/bin surface; opencode is forced per flow,
# claudecode stows inside its step list).
[ "$ai_pkgs" = "common" ] \
    || { echo "AI_PACKAGES must be exactly common: $ai_pkgs" >&2; exit 1; }

# Base-completion gate previews: a stamped fixture passes on the stamp, a
# manually stowed fixture passes on the fallback, and an empty fixture
# previews the refusal. All hermetic (plan mode never runs steps).
fixture="$(mktemp -d)"
trap 'rm -rf "$fixture" "$fixture_fallback" "$fixture_stamped" "$fixture_ai"; tmux -L "split-test-proof-$$" kill-server >/dev/null 2>&1 || true' EXIT
fixture_fallback="$fixture-fallback"
fixture_stamped="$fixture-stamped"
fixture_ai="$fixture-ai"
mkdir -p "$fixture_fallback" "$fixture_stamped/.local/state/dotfiles" "$fixture_fallback/shell"
: > "$fixture_fallback/shell/.zshrc"
ln -s "$fixture_fallback/shell/.zshrc" "$fixture_fallback/.zshrc"
: > "$fixture_stamped/.local/state/dotfiles/bootstrap-base-done"
gate_plan="$(HOME="$fixture_stamped" bash bootstrap/setup.sh --ai --plan </dev/null)"
grep -Fxq "PLAN: base gate: pass (stamp)" <<<"$gate_plan"
gate_plan="$(HOME="$fixture_fallback" bash bootstrap/setup.sh --ai --plan </dev/null)"
grep -Fxq "PLAN: base gate: pass (manual-stow fallback)" <<<"$gate_plan"
gate_plan="$(HOME="$fixture" bash bootstrap/setup.sh --ai --plan </dev/null)"
grep -Fxq "PLAN: base gate: would refuse (no stamp, no fallback)" <<<"$gate_plan"

# The real refusal: a bare HOME makes every AI entry point hard-fail with
# the missing evidence named, before any step runs.
if HOME="$fixture" bash bootstrap/setup.sh --ai </dev/null >/dev/null 2>"$fixture/refusal.log"; then
    echo "AI install ran without base evidence" >&2; exit 1
fi
grep -Fq 'bootstrap-base-done' "$fixture/refusal.log"

grep -Fxq './bootstrap/setup.sh --ai' <<<"$(make -n bootstrap-ai)"
grep -Fxq "./bootstrap/setup.sh --ai --tools='pi claude'" <<<"$(make -n bootstrap-ai TOOLS="pi claude")"
grep -Fxq "./bootstrap/setup.sh --ai --tools=''" <<<"$(make -n bootstrap-ai TOOLS=)"
grep -Fxq './bootstrap/setup.sh --ai --tool=opencode' <<<"$(make -n install-opencode)"
grep -Fxq './bootstrap/setup.sh --ai --tool=claude' <<<"$(make -n install-claude)"
grep -Fxq './bootstrap/setup.sh --ai --tool=pi' <<<"$(make -n install-pi)"

# stow-ai deploys exactly the declared AI set (plus opencode when forced)
# with no filter, pinning the AI-phase stow surface to the declaration.
ai_stow="$(make -n stow-ai)"
for pkg in $ai_pkgs; do
    grep -qw "$pkg" <<<"$ai_stow"
done
if grep -Eq -- '--ignore' <<<"$ai_stow"; then
    echo "stow-ai carries a filter; the phase surfaces must stay declared" >&2; exit 1
fi
if grep -qw opencode <<<"$ai_stow"; then
    echo "stow-ai deploys opencode without FORCE_OPENCODE" >&2; exit 1
fi
if grep -qw claudecode <<<"$ai_stow"; then
    echo "stow-ai deploys claudecode; it belongs to the claude step list" >&2; exit 1
fi
ai_stow_forced="$(make -n stow-ai FORCE_OPENCODE=1)"
grep -qw "$(bridge OPENCODE_PACKAGE)" <<<"$ai_stow_forced"

# The sync surfaces are deployment-gated per tool: sync-agents-md carries
# both the pi and the claude deployment gates, and the stow recipes' pi
# tail gates on the deployment too, so a claude-only install never
# writes into the pi namespace and a fresh pi install never gets its
# clone blocked by an early fleet compile.
sync_md_target="@stow-target-probe@"
sync_md="$(make -n sync-agents-md STOW_TARGET="$sync_md_target")"
grep -Fq -- "$sync_md_target/.pi/agent" <<<"$sync_md" \
    || { echo "sync-agents-md lost the pi deployment gate" >&2; exit 1; }
grep -Fq -- "$sync_md_target/.claude" <<<"$sync_md" \
    || { echo "sync-agents-md lost the claude deployment gate" >&2; exit 1; }
stow_ai_dry="$(make -n stow-ai)"
grep -Fq -- '.pi/agent' <<<"$stow_ai_dry" \
    || { echo "the stow recipes' pi sync tail lost the deployment gate" >&2; exit 1; }

# test-links scoping: the completeness walk follows the stow set's
# applicability rule, never the whole package set, so a machine without
# a tool is never failed for that tool's undeployed links. Deployed,
# the walk scopes exactly to the applicable stow set (whatever tools
# the host's own detection admits); undeployed, the walk scopes to
# nothing.
[ "$(make -s --no-print-directory print-TEST_LINK_PACKAGES HOME="$fixture" AI_DEPLOYED=1)" = "$(make -s --no-print-directory print-STOW_PACKAGES HOME="$fixture")" ] \
    || { echo "test-links must scope its walk to the applicable stow set" >&2; exit 1; }
[ -z "$(make -s --no-print-directory print-TEST_LINK_PACKAGES HOME="$fixture" AI_DEPLOYED=)" ] \
    || { echo "test-links must scope its walk to nothing when the AI phase is undeployed" >&2; exit 1; }

# AI_DEPLOYED derives from the same helper list: a bare fixture leaves
# the probe empty, a planted helper link flips it, so the marker probe
# follows the tree instead of a hand-picked name.
[ -z "$(make -s print-AI_DEPLOYED HOME="$fixture")" ] \
    || { echo "AI_DEPLOYED is true on a bare fixture" >&2; exit 1; }
mkdir -p "$fixture_ai/.local/bin"
first_helper="${helpers%% *}"
ln -s "$(pwd)/bin/$first_helper" "$fixture_ai/.local/bin/$first_helper"
[ "$(make -s print-AI_DEPLOYED HOME="$fixture_ai")" = "1" ] \
    || { echo "AI_DEPLOYED missed the planted helper link" >&2; exit 1; }

# clean-stow removes exactly the AI-phase conflict candidates and carries
# no filter. The shell/tmux/isort cleanup paths belong to the dotfiles
# base phase and must never appear here.
ai_clean="$(make -n clean-stow)"
for path in .config/opencode .claude/settings.json .agents; do
    grep -Fq -- "$path" <<<"$ai_clean"
done
if grep -Eq -- '--ignore' <<<"$ai_clean"; then
    echo "clean-stow carries a filter" >&2; exit 1
fi
if grep -Eq '\.zshrc|\.tmux\.conf|isort' <<<"$ai_clean"; then
    echo "clean-stow removes base-phase paths; the base cleanup stays in dotfiles" >&2; exit 1
fi

# status target: a read-only live-state report. make -n must reveal no
# write commands, and the scoping shapes pin against fixture HOMEs: a
# bare fixture reads the stamp absent and the AI phase not deployed, the
# stamped fixture reads the stamp, and the AI-markered fixture reads the
# helper through the derivation and the deployed verdict scope.
status_dry="$(make -n status)"
# The dry-run carries the walk's fail-mode prose next to the command
# text, so the read-only scans strip double-quoted string literals
# before matching: a write command inside an echo string is not a
# write command, and message wording stays free to reword.
status_dry_stripped="$(sed 's/"[^"]*"//g' <<<"$status_dry")"
if grep -Eq '(^|[;&|[:space:]])(rm|mv|cp|touch|mkdir|stow|chsh|chmod|chown|apt-get|npm|tee|sudo)([[:space:]]|$)' <<<"$status_dry_stripped"; then
    echo "make status carries a write command; it must stay read-only" >&2; exit 1
fi
if grep -Fq '> ' <<<"$status_dry_stripped"; then
    echo "make status redirects output; it must stay read-only" >&2; exit 1
fi
status_bare="$(make -s --no-print-directory status HOME="$fixture")"
grep -q 'stamp: absent' <<<"$status_bare"
grep -q 'helper .*: not deployed' <<<"$status_bare"
grep -q 'AI phase not deployed' <<<"$status_bare"
status_stamped="$(make -s --no-print-directory status HOME="$fixture_stamped")"
grep -q 'stamp: present' <<<"$status_stamped"
status_ai="$(make -s --no-print-directory status HOME="$fixture_ai")"
grep -q 'helper .*: deployed' <<<"$status_ai"
grep -q 'AI phase deployed' <<<"$status_ai"

# Walk parity: the status walk and the test-links completeness check run
# one shared core, so a malformed .stow-local-ignore line must fail both
# targets identically. decoy-bad carries an unmatched parenthesis plus two
# deployable files, passed by absolute path through command-line overrides.
# The test-links calls bypass the two environmentally red corpus gates
# (test-agents-md, test-pi-agents) with -o, mirroring the sanctioned host
# aggregate; the gates are covered in-container and lint-corpus still runs.
decoy_bad="$fixture/decoy-bad"
decoy_home="$fixture/decoy-home"
mkdir -p "$decoy_bad" "$decoy_home"
printf '(\n' > "$decoy_bad/.stow-local-ignore"
: > "$decoy_bad/file-a"
: > "$decoy_bad/file-b"
decoy_bad_status_rc=0
decoy_bad_status="$(make -s --no-print-directory status HOME="$decoy_home" \
    STOW_PACKAGES_ALL="$decoy_bad" STOW_PACKAGES="$decoy_bad" AI_DEPLOYED=1 \
    2>/dev/null)" || decoy_bad_status_rc=$?
[ "$decoy_bad_status_rc" != 0 ] \
    || { echo "status false-greens on an invalid package ignore regex" >&2; exit 1; }
grep -Fq 'invalid ignore regex' <<<"$decoy_bad_status"
decoy_bad_tl_rc=0
decoy_bad_tl="$(make -s --no-print-directory -o test-agents-md -o test-pi-agents \
    test-links STOW_TARGET="$decoy_home" \
    TEST_LINK_PACKAGES="$decoy_bad" 2>/dev/null)" || decoy_bad_tl_rc=$?
[ "$decoy_bad_tl_rc" != 0 ] \
    || { echo "test-links passed on an invalid package ignore regex" >&2; exit 1; }
grep -Fq 'invalid ignore regex' <<<"$decoy_bad_tl"

# Fail-versus-report modes: one walk, two contracts. decoy-partial carries
# a valid ignore line, one ignored file, one file deployed into the fixture
# HOME, and one absent file. test-links fails on the first missing path;
# status reports the partial counts and exits 0, because ordinary
# incompleteness is a report, not a failure. The explicit status exit-code
# check closes the gap the command-substitution shape pins leave open.
decoy_partial="$fixture/decoy-partial"
mkdir -p "$decoy_partial"
printf 'ignored-file\n' > "$decoy_partial/.stow-local-ignore"
: > "$decoy_partial/deployed-file"
: > "$decoy_partial/missing-file"
: > "$decoy_partial/ignored-file"
: > "$decoy_home/deployed-file"
decoy_partial_status_rc=0
decoy_partial_status="$(make -s --no-print-directory status HOME="$decoy_home" \
    STOW_PACKAGES_ALL="$decoy_partial" STOW_PACKAGES="$decoy_partial" AI_DEPLOYED=1 \
    2>/dev/null)" || decoy_partial_status_rc=$?
[ "$decoy_partial_status_rc" -eq 0 ] \
    || { echo "status must exit 0 when its report is merely incomplete" >&2; exit 1; }
grep -Fq "$decoy_partial: partial (1/2 resolve, 1 missing)" <<<"$decoy_partial_status"
grep -q 'completeness: incomplete' <<<"$decoy_partial_status"
decoy_partial_tl_rc=0
decoy_partial_tl="$(make -s --no-print-directory -o test-agents-md -o test-pi-agents \
    test-links STOW_TARGET="$decoy_home" \
    TEST_LINK_PACKAGES="$decoy_partial" 2>/dev/null)" || decoy_partial_tl_rc=$?
[ "$decoy_partial_tl_rc" != 0 ] \
    || { echo "test-links missed the missing-from-deployment FAIL on the partial decoy" >&2; exit 1; }
grep -q 'missing from deployment' <<<"$decoy_partial_tl"

# Single-pass walk: the status dry-run carries exactly one find
# invocation per package walk, down from two pre-unification. The
# dry-run prints the loop text once, so the static count is the
# per-package count.
find_count="$(grep -c 'find ' <<<"$status_dry" || true)"
[ "$find_count" -eq 1 ] \
    || { echo "make -n status carries $find_count find invocations in the walk; it must be single-pass" >&2; exit 1; }

# Image wiring: build-ai passes the configurable base image argument and
# never builds a base stage itself (the base build is the dotfiles
# repository's concern); the Dockerfile's FROM consumes the argument; and
# verify guards the image instead of dying in docker's pull error.
build_ai="$(make -n build-ai)"
grep -Fq -- '--build-arg BASE_IMAGE=base_dev:latest' <<<"$build_ai"
grep -Fq 'docker build' <<<"$build_ai"
if grep -Eq -- '--target base' <<<"$build_ai"; then
    echo "build-ai builds a base stage; the base build belongs to the dotfiles repository" >&2; exit 1
fi
base_override="$(make -n build-ai BASE_IMAGE=other_base:2)"
grep -Fq -- '--build-arg BASE_IMAGE=other_base:2' <<<"$base_override"
grep -Fq 'ARG BASE_IMAGE=base_dev:latest' bootstrap/Dockerfile
grep -Fq 'FROM ${BASE_IMAGE}' bootstrap/Dockerfile
make -n verify > "$fixture/verify-plan.txt"; grep -Fq 'docker image inspect agenttools_dev:ai' "$fixture/verify-plan.txt"

# check-bootstrap joins the host and container aggregates.
make -n test > "$fixture/test-plan.txt"; grep -Fq 'bash tests/bootstrap/test-split.sh' "$fixture/test-plan.txt"
make -n verify-inner > "$fixture/verify-inner-plan.txt"; grep -Fq 'bash tests/bootstrap/test-split.sh' "$fixture/verify-inner-plan.txt"

# The Dockerfile's AI stage selects its tools explicitly: the image never
# rides the prompt default. Execution pin, not a spelling pin: the RUN
# payload is extracted from the AI stage and executed through sh exactly
# as Docker's shell form executes it, so an argv-level defect (a stray
# word from a quoting miss) fails here instead of at make build-ai.
ai_run="$(awk '/^RUN /{sub(/^RUN /, ""); print; exit}' bootstrap/Dockerfile)"
[ -n "$ai_run" ] || { echo "Dockerfile AI stage carries no RUN payload" >&2; exit 1; }
if ! ai_plan="$(HOME="$fixture_stamped" sh -c "$ai_run --plan" </dev/null 2>&1)"; then
    echo "Dockerfile AI stage RUN payload failed to parse or run: $ai_run" >&2
    printf '%s\n' "$ai_plan" >&2
    exit 1
fi
grep -Fq 'PLAN: base gate: pass (stamp)' <<<"$ai_plan" \
    || { echo "AI stage payload did not consume the stamped fixture HOME" >&2; exit 1; }
grep -Fq 'Tools selection: opencode claude (explicit, no prompts)' <<<"$ai_plan" \
    || { echo "AI stage payload did not compose the explicit opencode+claude selection" >&2; exit 1; }
grep -Fxq '  OpenCode:    yes' <<<"$ai_plan" \
    || { echo "AI stage payload did not select opencode" >&2; exit 1; }
grep -Fxq '  Claude Code: yes' <<<"$ai_plan" \
    || { echo "AI stage payload did not select claude" >&2; exit 1; }
grep -Fxq '  pi:          no' <<<"$ai_plan" \
    || { echo "AI stage payload selected the host-only pi flow" >&2; exit 1; }
for step in step_stow_opencode step_opencode step_context_manager \
            step_stow_claude step_claude step_claude_stow step_claude_sync "Verification"; do
    grep -Fxq "PLAN: $step" <<<"$ai_plan" \
        || { echo "AI stage payload plan is missing $step" >&2; exit 1; }
done
if grep -Eq '^PLAN: step_(stow_pi|pi|sync_pi)' <<<"$ai_plan"; then
    echo "AI stage payload plan leaked the host-only pi flow" >&2; exit 1
fi

# Vendor isolation: no upstream-vendor identity may enter the bootstrap.
vendor_hits="$(grep -rIl 'mariozechner' bootstrap 2>/dev/null || true)"
if [ -n "$vendor_hits" ]; then
    echo "bootstrap/ carries an upstream-vendor identity leak" >&2; exit 1
fi

echo "Bootstrap AI-phase checks passed."
