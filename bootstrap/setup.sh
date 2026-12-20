#!/bin/bash
#
# Agent-tools setup: installs and configures the AI tooling this repository
# carries. Idempotent — safe to run multiple times from any directory.
# The base environment (shell, tmux, isort, neovim) is the dotfiles
# repository's bootstrap phase; every entry point here gates on its
# completion evidence.
#
# Usage:
#   make bootstrap-ai
#   make bootstrap-ai TOOLS="pi claude"
#   make install-opencode | make install-claude | make install-pi
#   ./bootstrap/setup.sh --ai [--tool=<name>|--tools=<list>] [--plan]
#

# Fail loudly on unset variables and failed pipelines. -e is safe at top
# level: run_step runs each step in an if-guarded subshell with its own
# `set -e`, so one failed step is reported and the remaining steps still run.
set -euo pipefail

BOOTSTRAP_PLAN=0
BOOTSTRAP_TOOL=""
BOOTSTRAP_TOOLS=""
BOOTSTRAP_TOOLS_SET=0
while [ $# -gt 0 ]; do
    case "$1" in
        --ai) ;;
        --plan) BOOTSTRAP_PLAN=1 ;;
        --tool=*) BOOTSTRAP_TOOL="${1#--tool=}" ;;
        --tools=*) BOOTSTRAP_TOOLS="${1#--tools=}"; BOOTSTRAP_TOOLS_SET=1 ;;
        *) echo "Usage: $0 [--ai] [--tool=<name>|--tools=<list>] [--plan]" >&2; exit 2 ;;
    esac
    shift
done
if [ -n "$BOOTSTRAP_TOOL" ] && [ "$BOOTSTRAP_TOOLS_SET" = 1 ]; then
    echo "ERROR: --tool and --tools are mutually exclusive" >&2
    exit 2
fi

# The canonical AI tool names: the --tools whitelist and the unknown-name
# errors read this list; the per-tool step mapping lives in the Makefile's
# TOOL_*_STEPS declarations.
AI_TOOLS="opencode claude pi codex"

# The per-tool selections; --tools (resolved below) composes them from
# the named list, the interactive prompts set them, and the per-tool
# case in the AI dispatch sets a single one.
WANT_OPENCODE=0
WANT_CLAUDE=0
WANT_PI=0
WANT_CODEX=0

# Resolve a --tools selection list (space or comma separated) into the
# WANT_* selections: the named per-tool flows compose in one setup.sh
# run, no prompts. An explicitly empty list and unknown names both
# refuse with exit 2, so a scripted run never silently falls back to the
# interactive selection. The normalized list lands in BOOTSTRAP_TOOLS.
resolve_tools() {
    local raw="$1" t normalized=""
    raw="${raw//,/ }"
    for t in $raw; do
        case " $AI_TOOLS " in
            *" $t "*) ;;
            *) echo "ERROR: unknown tool '$t' in --tools (valid: $AI_TOOLS)" >&2; return 2 ;;
        esac
        case " $normalized " in
            *" $t "*) echo "ERROR: duplicate tool '$t' in --tools" >&2; return 2 ;;
        esac
        normalized="$normalized${normalized:+ }$t"
        case "$t" in
            opencode) WANT_OPENCODE=1 ;;
            claude)   WANT_CLAUDE=1 ;;
            pi)       WANT_PI=1 ;;
            codex)    WANT_CODEX=1 ;;
        esac
    done
    if [ -z "$normalized" ]; then
        echo "ERROR: --tools needs at least one tool (valid: $AI_TOOLS); omit --tools for the interactive selection" >&2
        return 2
    fi
    BOOTSTRAP_TOOLS="$normalized"
}
if [ "$BOOTSTRAP_TOOLS_SET" = 1 ]; then
    resolve_tools "$BOOTSTRAP_TOOLS" || exit 2
fi

# ── Resolve the agent-tools repository root regardless of call site ──────────
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
AGENT_TOOLS_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"

# ── Colors ────────────────────────────────────────────────────────────────────
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
NC='\033[0m'

print_step()    { echo -e "\n${YELLOW}▶  $1${NC}"; }
print_success() { echo -e "${GREEN}✓  $1${NC}"; }
print_error()   { echo -e "${RED}✗  $1${NC}" >&2; }

# ── Failure tracking ──────────────────────────────────────────────────────────
FAILED_STEPS=()

# Run a named step in an isolated subshell.
# Errors inside the step are caught; the main script never aborts.
run_step() {
    local label="$1"
    local fn="$2"
    if [ "$BOOTSTRAP_PLAN" = "1" ]; then
        printf 'PLAN: %s\n' "$label"
        return 0
    fi
    print_step "$label"
    if ( set -e; "$fn" ); then
        print_success "$label"
    else
        print_error "FAILED — $label"
        FAILED_STEPS+=("$label")
    fi
}

# ── Session PATH ──────────────────────────────────────────────────────────────
export PATH="$HOME/.fzf/bin:$HOME/.local/bin:$PATH"
export PATH="$HOME/.opencode/bin:$PATH"
export NVM_DIR="$HOME/.nvm"

# Source NVM when it is deployed and this is a real run. The session PATH
# block above and the post-NVM-step reload in main share the same guard.
source_nvm() {
    if [ "$BOOTSTRAP_PLAN" = "0" ] && [ -s "$NVM_DIR/nvm.sh" ]; then
        \. "$NVM_DIR/nvm.sh"
    fi
}
source_nvm

# ── Base-completion evidence ────────────────────────────────────────────

# Whether the base phase has deployed on this machine: the stamp, or the
# manual-stow fallback (a ~/.zshrc symlink resolving into a dotfiles
# checkout's shell package, the stow layout signature) so hand-stowed
# machines are not falsely rejected.
base_deployed() {
    [ -f "$BASE_STAMP" ] && return 0
    [ -L "$HOME/.zshrc" ] || return 1
    local resolved
    resolved=$(readlink -f "$HOME/.zshrc" 2>/dev/null) || return 1
    case "$resolved" in
        */shell/.zshrc) return 0 ;;
        *) return 1 ;;
    esac
}

# Hard gate for every AI install entry point (bootstrap-ai and the three
# per-tool targets): without base evidence, refuse before any step runs.
require_base_deployed() {
    if base_deployed; then return 0; fi
    echo "ERROR: the base phase has not completed on this machine" >&2
    echo "  No stamp at $BASE_STAMP and no manual-stow fallback (a ~/.zshrc symlink resolving into a dotfiles checkout)." >&2
    echo "  Run the dotfiles bootstrap first, then re-run this command." >&2
    return 1
}

# ── Bootstrap declarations bridge ──────────────────────────────────────────

# Resolve a bootstrap phase declaration from the repo Makefile through the
# print bridge (make print-<NAME>): the Makefile is the single home of the
# phase surfaces, so setup.sh, the Makefile targets, and the split test all
# read the same declaration. make is a preflight dependency of that bridge;
# an absent make fails loudly here with the fix named, never as a silently
# empty surface. Args: <declaration name>
make_decl() {
    if ! command -v make >/dev/null 2>&1; then
        echo "ERROR: make is required to read the bootstrap declarations from the Makefile; install make and re-run" >&2
        return 1
    fi
    make -C "$AGENT_TOOLS_DIR" -s --no-print-directory "print-$1"
}

# The stamp a green dotfiles base run writes, declared in the Makefile
# (BASE_STAMP) and read through the bridge so the status target names the
# same path. BOOTSTRAP_BASE_STAMP overrides for tests.
BASE_STAMP="${BOOTSTRAP_BASE_STAMP:-$(make_decl BASE_STAMP)}"

# Print the plan preview of the phase surfaces: exactly what this phase
# deploys and what each per-tool install runs, resolved from the Makefile
# declarations. Plan mode only; the step lines below it carry the
# sequencing.
print_plan_surfaces() {
    local ai_pkgs oc_steps cl_steps pi_steps cd_steps
    ai_pkgs=$(make_decl AI_PACKAGES)
    oc_steps=$(make_decl TOOL_OPENCODE_STEPS)
    cl_steps=$(make_decl TOOL_CLAUDE_STEPS)
    pi_steps=$(make_decl TOOL_PI_STEPS)
    cd_steps=$(make_decl TOOL_CODEX_STEPS)
    printf 'PLAN: ai stow packages: %s\n' "$ai_pkgs"
    printf 'PLAN: tool opencode steps: %s\n' "$oc_steps"
    printf 'PLAN: tool claude steps: %s\n' "$cl_steps"
    printf 'PLAN: tool pi steps: %s\n' "$pi_steps"
    printf 'PLAN: tool codex steps: %s\n' "$cd_steps"
}

# ── Shared helpers ────────────────────────────────────────────────────────────

# Ask a yes/no question. Args: <question> [default:y|n]
# Non-interactive stdin falls back to the default so scripted runs keep working.
prompt_yes_no() {
    local question="$1" default="${2:-y}" hint answer
    [ "$default" = "y" ] && hint="[Y/n]" || hint="[y/N]"
    if [ "$BOOTSTRAP_PLAN" = "1" ] || [ ! -t 0 ]; then
        echo "  $question $hint — non-interactive, using default"
        [ "$default" = "y" ] && return 0 || return 1
    fi
    read -r -p "  $question $hint " answer
    answer="${answer:-$default}"
    case "$answer" in
        [yY]|[yY][eE][sS]) return 0 ;;
        *) return 1 ;;
    esac
}

# Clone a repo if the destination is absent, otherwise pull.
# Extra args after <dest> are forwarded to git clone (e.g. --depth 1).
git_clone_or_pull() {
    local label="$1" url="$2" dest="$3"
    shift 3
    if [ ! -d "$dest" ]; then
        echo "  Installing $label..."
        git clone "$@" "$url" "$dest"
    else
        echo "  Updating $label..."
        git -C "$dest" pull --ff-only 2>/dev/null || echo "  $label pull skipped"
    fi
}

# Run a floating installer script in a scratch dir. Args: <url> [installer args]
_run_floating_installer() {
    local url="$1"
    shift
    (
        tmp=$(mktemp -d)
        trap 'rm -rf "$tmp"' EXIT
        cd "$tmp"
        curl -fsSL "$url" -o install.sh
        bash install.sh "$@"
    )
}

# Print opencode v2's latest version from its update feed; empty on any
# fetch or parse failure so callers can degrade gracefully.
_opencode_latest_version() {
    curl -fsSL https://opencode.ai/update/api/latest/cli/npm 2>/dev/null \
        | sed -n 's/.*"version":"\([^"]*\)".*/\1/p' || true
}

# Print the installed opencode version as bare X.Y.Z. v1 prints "1.18.35";
# v2 prints "opencode v2.0.31": keep the last whitespace field, then drop
# the v prefix. Prints empty when the binary is missing or fails. Checks
# the binary at <bin-path> when given, opencode on PATH otherwise.
_opencode_installed_version() {
    local version
    version=$("${1:-opencode}" --version 2>/dev/null | head -1 || true)
    version="${version##* }"
    version="${version#v}"
    printf '%s\n' "$version"
}

# Run the opencode v2 installer. It replaces ~/.opencode/bin/opencode in
# place, so the same invocation serves install, migration, and upgrade.
# --no-modify-path is mandatory: the managed shell config is a stow
# symlink, and without the flag the installer appends a PATH export
# through it into the managed file. The shell config already puts
# ~/.opencode/bin on PATH, which is where v2 installs. Afterwards re-read
# the installed version once and warn (non-fatal) when it differs from the
# update feed: the installer channel can serve an older build than the
# feed advertises. The version check resolves the known install dir when
# PATH lags behind a first bootstrap, so a fresh install does not warn
# just because PATH is stale.
_install_opencode_v2() {
    local expected installed installed_bin
    expected=$(_opencode_latest_version)
    _run_floating_installer "https://opencode.ai/v2/install" --no-modify-path
    installed_bin=$(command -v opencode 2>/dev/null || true)
    [ -n "$installed_bin" ] || installed_bin="${HOME}/.opencode/bin/opencode"
    installed=$(_opencode_installed_version "$installed_bin")
    if [ -n "$expected" ] && [ "$installed" != "$expected" ]; then
        echo "  Warning: opencode v2 installer produced ${installed:-unknown}, expected $expected"
    fi
}

# Reconcile the stow deployment after the opencode v2 installer. v2's
# one-time config migration rename-replaces the stow-owned links under
# ~/.config/opencode (opencode.json, cli.json, plus the rules/ and
# agents/ links; the migration also turns the old tui.json link into
# the real cli.json it auto-migrates) with real files, and the Makefile
# stows before the installer runs, so
# a fresh machine's first v2 invocation can be this bootstrap's own
# installer and silently break the deployment. Call after every
# installer invocation; the up-to-date path never calls it. On a host
# this warns non-fatally and leaves the repair to the user: 'make
# readopt' re-adopts the file and restores the symlink; 'make clean-stow
# stow' is the explicit alternative (plain re-stow conflicts while a
# real file occupies the target). Inside the container build
# (SKIP_CHSH=1) there is no user to ask and the repo copy is canonical,
# so the same repair runs directly; the host warning path never fails
# the step, while a failed container repair fails the step there, at
# the cause, rather than later at step_claude_stow with the migration
# damage as the only symptom.
_reconcile_opencode_stow() {
    if [ ! -L "$HOME/.config/opencode/opencode.json" ] \
        || [ ! -L "$HOME/.config/opencode/cli.json" ]; then
        if [ "${SKIP_CHSH:-0}" = "1" ]; then
            echo "  Repairing container stow shadowed by the opencode v2 migration (AI-scoped clean + stow)..."
            make -C "$AGENT_TOOLS_DIR" clean-stow-opencode stow-ai FORCE_OPENCODE=1
        else
            echo "  Warning: a stow symlink under ~/.config/opencode is missing (opencode.json, cli.json; the opencode v2 migration replaces them) — run 'make readopt' or 'make clean-stow stow' in $AGENT_TOOLS_DIR to repair"
        fi
    fi
}

# The AI stow runs per tool, not once for the phase, so a solo
# install-<tool> run is self-sufficient: each tool's step sequence starts
# with its own wrapper around the declared stow-ai set, forcing the
# opencode package when opencode is the tool.
step_stow_opencode() {
    make -C "$AGENT_TOOLS_DIR" stow-ai FORCE_OPENCODE=1
}

step_stow_claude() {
    make -C "$AGENT_TOOLS_DIR" stow-ai
}

step_stow_pi() {
    make -C "$AGENT_TOOLS_DIR" stow-ai
}

step_opencode() {
    if ! command -v opencode &>/dev/null; then
        echo "  Installing opencode v2..."
        _install_opencode_v2
        _reconcile_opencode_stow
        return
    fi
    local current latest major
    current=$(_opencode_installed_version)
    major="${current%%.*}"
    if [ "$major" = "1" ]; then
        echo "  Migrating opencode v1 $current → opencode v2..."
        _install_opencode_v2
        _reconcile_opencode_stow
        # Clean up an npm-installed v1 alongside the binary migration; a
        # missing npm or a missing package is not an error.
        if command -v npm &>/dev/null && npm ls -g opencode-ai &>/dev/null; then
            echo "  Removing npm opencode-ai (v1)..."
            npm rm -g opencode-ai
        fi
        return
    fi
    latest=$(_opencode_latest_version)
    if [ -z "$latest" ]; then
        echo "  Could not fetch opencode v2 version — skipping update"
    elif [ -z "$current" ]; then
        echo "  opencode version unknown, reinstalling"
        _install_opencode_v2
        _reconcile_opencode_stow
    elif [ "$current" = "$latest" ]; then
        echo "  opencode $current is up to date"
    else
        echo "  Upgrading opencode $current → $latest (opencode v2)..."
        _install_opencode_v2
        _reconcile_opencode_stow
    fi
}

step_claude() {
    if ! command -v claude &>/dev/null; then
        echo "  Installing claude..."
        _run_floating_installer "https://claude.ai/install.sh"
        return
    fi
    local current latest
    current=$(claude --version 2>/dev/null | awk '{print $1}' || true)
    latest=$(curl -fsSL https://registry.npmjs.org/@anthropic-ai/claude-code/latest 2>/dev/null \
        | grep -o '"version":"[^"]*"' | head -1 | sed -E 's/.*"([^"]+)".*/\1/' || true)
    if [ -z "$latest" ]; then
        echo "  Could not fetch claude version — skipping update"
    elif [ "$current" = "$latest" ]; then
        echo "  claude $current is up to date"
    else
        echo "  Upgrading claude $current → $latest..."
        _run_floating_installer "https://claude.ai/install.sh"
    fi
}

step_claude_stow() {
    if [ -d "$AGENT_TOOLS_DIR/claudecode" ]; then
        make -C "$AGENT_TOOLS_DIR" stow-claudecode
    else
        echo "  claudecode package not found — skipping"
    fi
}

# Write the deployed claude instruction file as a real-file copy of the
# generated AGENTS.md bytes. Generation, never linking: the claude install
# stands alone with no dependency on the pi deployment, the checkout
# layout, or any sibling checkout. A stale ~/.claude/CLAUDE.md symlink
# (the retired two-level link chain) is removed first, so the copy lands
# as a real file instead of writing through the old link into the pi
# checkout's tree.
step_claude_sync() {
    if [ ! -d "$HOME/.claude" ]; then
        echo "  No ~/.claude deployment — skipping the CLAUDE.md copy"
        return 0
    fi
    if [ -L "$HOME/.claude/CLAUDE.md" ]; then
        rm -f "$HOME/.claude/CLAUDE.md"
    fi
    make -C "$AGENT_TOOLS_DIR" sync-agents-md
}

# Codex surfaces: stow the common package, stow the codex package (its
# config.toml link is the deployment's ownership marker), then run the
# sync pass so ~/.codex/AGENTS.md lands as a real-file copy of the
# generated bytes. Generation, never linking, on the claude precedent; a
# stale ~/.codex/AGENTS.md symlink is removed first so the copy lands as
# a real file. The codex binary itself is not installed here.
step_stow_codex() {
    make -C "$AGENT_TOOLS_DIR" stow-ai
}

step_codex_stow() {
    if [ -d "$AGENT_TOOLS_DIR/codex" ]; then
        make -C "$AGENT_TOOLS_DIR" stow-codex
    else
        echo "  codex package not found — skipping"
    fi
}

step_codex_sync() {
    if [ ! -d "$HOME/.codex" ]; then
        echo "  No ~/.codex deployment — skipping the AGENTS.md copy"
        return 0
    fi
    if [ -L "$HOME/.codex/AGENTS.md" ]; then
        rm -f "$HOME/.codex/AGENTS.md"
    fi
    make -C "$AGENT_TOOLS_DIR" sync-agents-md
}

# Print pi's latest version from its update feed; empty on any fetch or
# parse failure so callers can degrade gracefully.
_pi_latest_version() {
    curl -fsSL https://pi.dev/api/latest-version 2>/dev/null \
        | grep -o '"version":"[^"]*"' | head -1 | sed -E 's/.*"([^"]+)".*/\1/' || true
}

# Print the installed pi version as bare X.Y.Z. Prints empty when the
# binary is missing or fails.
_pi_installed_version() {
    pi --version 2>/dev/null | awk '{print $1}' || true
}

# Install or upgrade the pi coding agent via npm, then deploy its
# git-managed config repo to ~/.pi/agent and point the repo's git at its
# own .githooks (whose pre-commit hook guards secrets).
step_pi() {
    # pi needs a recent Node; warn only — npm still installs, but pi may
    # fail at runtime. The engines floor is >=22.19, so the minor counts
    # when the major is exactly 22. A missing or unparseable node degrades
    # to no warning.
    local node_version node_major node_minor node_below=0
    node_version=$(node --version 2>/dev/null || true)
    node_major="${node_version#v}"
    node_minor="${node_major#*.}"
    node_major="${node_major%%.*}"
    node_minor="${node_minor%%.*}"
    case "$node_major" in
        ''|*[!0-9]*) ;;
        *)
            if [ "$node_major" -lt 22 ]; then
                node_below=1
            elif [ "$node_major" -eq 22 ]; then
                case "$node_minor" in
                    [0-9]*) [ "$node_minor" -lt 19 ] && node_below=1 ;;
                esac
            fi
            [ "$node_below" = "1" ] \
                && echo "  Warning: node $node_version is below pi's floor (>=22.19); pi may not run"
            ;;
    esac

    if ! command -v pi &>/dev/null; then
        echo "  Installing pi..."
        npm install -g --ignore-scripts @earendil-works/pi-coding-agent
    else
        local current latest
        current=$(_pi_installed_version)
        latest=$(_pi_latest_version)
        if [ -z "$latest" ]; then
            echo "  Could not fetch pi version — skipping update"
        elif [ -z "$current" ]; then
            echo "  Could not determine installed pi version — upgrading to $latest"
            npm install -g --ignore-scripts "@earendil-works/pi-coding-agent@$latest"
        elif [ "$current" = "$latest" ]; then
            echo "  pi $current is up to date"
        else
            echo "  Upgrading pi $current → $latest..."
            npm install -g --ignore-scripts "@earendil-works/pi-coding-agent@$latest"
        fi
    fi

    local pi_agent="$HOME/.pi/agent"
    if { [ -e "$pi_agent" ] || [ -L "$pi_agent" ]; } && [ ! -d "$pi_agent" ]; then
        echo "  Warning: $pi_agent exists but is not a directory — not cloning; adopt manually"
        return 0
    fi
    if [ -d "$pi_agent" ] && [ -n "$(ls -A "$pi_agent" 2>/dev/null)" ] \
        && [ ! -e "$pi_agent/.git" ]; then
        echo "  Warning: $pi_agent exists, is not empty, and is not a git repo — contents belong to pi or a manual install; not cloning; adopt manually"
        return 0
    fi
    # git_clone_or_pull pulls once the destination dir exists, so an empty
    # leftover dir is removed here to let the first clone happen. The -L
    # test keeps a symlinked path away from rmdir entirely.
    if [ -d "$pi_agent" ] && [ ! -L "$pi_agent" ] \
        && [ -z "$(ls -A "$pi_agent" 2>/dev/null)" ]; then
        rmdir "$pi_agent"
    fi
    git_clone_or_pull "pi config" "https://github.com/ThoDHa/pi.git" "$pi_agent"
    git -C "$pi_agent" config core.hooksPath .githooks
}

step_sync_pi() {
    if [ -e "$HOME/.pi/agent/.git" ]; then
        make -C "$AGENT_TOOLS_DIR" sync-pi-agents sync-agents-md
    fi
}

# Print the declared step functions for one AI tool, resolved from the
# Makefile through the bridge. Args: <tool name>
tool_steps() {
    case "$1" in
        opencode) make_decl TOOL_OPENCODE_STEPS ;;
        claude)   make_decl TOOL_CLAUDE_STEPS ;;
        pi)       make_decl TOOL_PI_STEPS ;;
        codex)    make_decl TOOL_CODEX_STEPS ;;
        *) echo "Unknown AI tool: $1 (valid: $AI_TOOLS)" >&2; return 1 ;;
    esac
}

# Run one AI tool's full install sequence: its declared step functions in
# declaration order, each through run_step so plan mode and failure
# tracking stay uniform. A declaration-read failure (make_decl failed, or
# the Makefile resolves to no steps) is a repo-state error: the tool
# fails immediately instead of surfacing later as selected-but-not-installed
# in the verification step. Args: <tool name>
run_tool_steps() {
    local tool="$1" fn steps
    steps=$(tool_steps "$tool") \
        || { echo "ERROR: declaration read for $tool failed (repo-state error, not an install failure); fix the Makefile declarations and re-run" >&2; return 1; }
    [ -n "$steps" ] \
        || { echo "ERROR: declaration read for $tool returned no steps (repo-state error, not an install failure); fix the Makefile declarations and re-run" >&2; return 1; }
    for fn in $steps; do
        run_step "$fn" "$fn"
    done
}

# Clone the context-manager plugin directly into the opencode config dir,
# where cli.json's plugins entry references the TUI plugin file (the step's
# own existence check below verifies the clone landed it). Floating on
# latest for now; pin to a sha once the plugin API stabilizes. HTTPS (not
# SSH) so fresh machines without keys can clone.
step_context_manager() {
    git_clone_or_pull "opencode-context-manager" \
        "https://github.com/ThoDHa/opencode-context-manager.git" \
        "$HOME/.config/opencode/opencode-context-manager"
}

step_verify() {
    local optional_tools=()
    [ "$WANT_OPENCODE" = "1" ] && optional_tools+=(opencode)
    [ "$WANT_CLAUDE"   = "1" ] && optional_tools+=(claude)
    local missing=()

    echo "  Tools:"
    for tool in "${optional_tools[@]}"; do
        if command -v "$tool" &>/dev/null; then
            echo "    ✓ $tool"
        else
            echo "    ✗ $tool — selected but not installed"
            missing+=("$tool")
        fi
    done
    # pi checks run only when selected and the deployed clone is present:
    # a failed clone is already reported through FAILED_STEPS, and an
    # adopted non-repo dir is not the managed clone.
    if [ "$WANT_PI" = "1" ] && [ -e "$HOME/.pi/agent/.git" ]; then
        if command -v pi &>/dev/null || compgen -G "$HOME/.nvm/versions/node/*/bin/pi" &>/dev/null; then
            echo "    ✓ pi binary"
        else
            echo "    ✗ pi binary — NOT FOUND"
            missing+=("pi binary")
        fi
        if [ "$(git -C "$HOME/.pi/agent" config --get remote.origin.url 2>/dev/null)" = "https://github.com/ThoDHa/pi.git" ]; then
            echo "    ✓ pi config origin (ThoDHa/pi)"
        else
            echo "    ✗ pi config origin — NOT ThoDHa/pi"
            missing+=("pi config origin")
        fi
        if git -C "$HOME/.pi/agent" ls-files --error-unmatch settings.json &>/dev/null; then
            echo "    ✓ pi settings.json tracked"
        else
            echo "    ✗ pi settings.json — NOT TRACKED"
            missing+=("pi settings.json")
        fi
    fi

    echo "  Configs:"
    _check_dir()  { [ -d "$1" ] && echo "    ✓ $2" || { echo "    ✗ $2 — NOT FOUND";     missing+=("$2"); }; }
    _check_link() { [ -L "$1" ] && echo "    ✓ $2" || { echo "    ✗ $2 — NOT A SYMLINK"; missing+=("$2"); }; }
    _check_file() { [ -f "$1" ] && echo "    ✓ $2" || { echo "    ✗ $2 — NOT FOUND";     missing+=("$2"); }; }

    if [ "$WANT_OPENCODE" = "1" ]; then
        _check_file "$HOME/.config/opencode/opencode-context-manager/plugin/context-manager.tui.tsx" "context-manager TUI plugin"
    fi
    if [ "$WANT_CLAUDE" = "1" ]; then
        _check_link "$HOME/.claude/settings.json" ".claude settings symlink"
        _check_dir "$HOME/.claude/skills" ".claude skills"
        # The deployed instruction file is a real-file copy: content must
        # match a fresh generation of the rules (the content-resolution
        # contract; no link chain, no checkout-depth dependency).
        if [ -f "$HOME/.claude/CLAUDE.md" ] && [ ! -L "$HOME/.claude/CLAUDE.md" ]; then
            echo "    ✓ ~/.claude/CLAUDE.md (real-file copy)"
        else
            echo "    ✗ ~/.claude/CLAUDE.md — NOT A REAL FILE"
            missing+=("~/.claude/CLAUDE.md real-file copy")
        fi
    fi
    # The codex deployment is config-only by contract: its surfaces are
    # verified here, not in the binary loop above, so a host without the
    # codex binary still installs and verifies cleanly.
    if [ "$WANT_CODEX" = "1" ]; then
        _check_link "$HOME/.codex/config.toml" ".codex config symlink"
        if [ -f "$HOME/.codex/AGENTS.md" ] && [ ! -L "$HOME/.codex/AGENTS.md" ]; then
            echo "    ✓ ~/.codex/AGENTS.md (real-file copy)"
        else
            echo "    ✗ ~/.codex/AGENTS.md — NOT A REAL FILE"
            missing+=("~/.codex/AGENTS.md real-file copy")
        fi
    fi

    if [ ${#missing[@]} -gt 0 ]; then
        print_error "Missing: ${missing[*]}"
        return 1
    fi
}

# ──────────────────────────────────────────────────────────────────────────────
# Main
# ──────────────────────────────────────────────────────────────────────────────

echo ""
echo -e "${GREEN}╔══════════════════════════════════════════════════════════════╗${NC}"
echo -e "${GREEN}║                Agent Tools Setup & Update                     ║${NC}"
echo -e "${GREEN}╚══════════════════════════════════════════════════════════════╝${NC}"
echo ""

# Every AI install entry point requires base evidence (the stamp or
# the manual-stow fallback); real runs refuse here, before any
# prompting or step. Plan mode previews the gate instead of running it.
if [ "$BOOTSTRAP_PLAN" = "0" ]; then
    require_base_deployed || exit 1
else
    if [ -f "$BASE_STAMP" ]; then
        echo "PLAN: base gate: pass (stamp)"
    elif base_deployed; then
        echo "PLAN: base gate: pass (manual-stow fallback)"
    else
        echo "PLAN: base gate: would refuse (no stamp, no fallback)"
    fi
fi
if [ "$BOOTSTRAP_PLAN" = "1" ]; then print_plan_surfaces; fi
if [ -n "$BOOTSTRAP_TOOL" ]; then
    case "$BOOTSTRAP_TOOL" in
        opencode) WANT_OPENCODE=1 ;;
        claude)   WANT_CLAUDE=1 ;;
        pi)       WANT_PI=1 ;;
        codex)    WANT_CODEX=1 ;;
        *) echo "Unknown tool: $BOOTSTRAP_TOOL (valid: $AI_TOOLS)" >&2; exit 2 ;;
    esac
    echo "  Per-tool install: $BOOTSTRAP_TOOL"
elif [ -n "$BOOTSTRAP_TOOLS" ]; then
    echo "  Tools selection: $BOOTSTRAP_TOOLS (explicit, no prompts)"
else
    # Interactive selection. The non-interactive default is no at all
    # three prompts, so a piped run without --tools selects nothing
    # (fail-safe); scripted runs pass --tools instead.
    print_step "Optional tools"
    if command -v opencode &>/dev/null; then q="Update OpenCode?"; else q="Install OpenCode?"; fi
    if prompt_yes_no "$q" n; then WANT_OPENCODE=1; else WANT_OPENCODE=0; fi
    if command -v claude &>/dev/null; then q="Update Claude Code?"; else q="Install Claude Code?"; fi
    if prompt_yes_no "$q" n; then WANT_CLAUDE=1; else WANT_CLAUDE=0; fi
    # pi is host-only: SKIP_CHSH=1 (the container-build marker)
    # forces it off instead of prompting.
    if [ "${SKIP_CHSH:-0}" = "1" ]; then
        WANT_PI=0
    else
        if command -v pi &>/dev/null; then q="Update pi?"; else q="Install pi?"; fi
        if prompt_yes_no "$q" n; then WANT_PI=1; else WANT_PI=0; fi
    fi
    if command -v codex &>/dev/null; then q="Update Codex config?"; else q="Deploy Codex config?"; fi
    if prompt_yes_no "$q" n; then WANT_CODEX=1; else WANT_CODEX=0; fi
fi
echo ""
echo "  OpenCode:    $([ "$WANT_OPENCODE" = "1" ] && echo yes || echo no)"
echo "  Claude Code: $([ "$WANT_CLAUDE" = "1" ] && echo yes || echo no)"
echo "  pi:          $([ "$WANT_PI" = "1" ] && echo yes || echo no)"
echo "  Codex:       $([ "$WANT_CODEX" = "1" ] && echo yes || echo no)"
echo ""

if [ "$BOOTSTRAP_PLAN" = "0" ]; then
    for tool in git curl make stow; do
        command -v "$tool" >/dev/null || { echo "Missing $tool; install it and re-run." >&2; exit 1; }
    done
    if [ "$WANT_PI" = "1" ]; then
        command -v npm >/dev/null || { echo "Missing npm; install Node.js and re-run." >&2; exit 1; }
    fi
    if [ ! -w "$HOME" ]; then
        echo "ERROR: $HOME is not writable by this user; the stow deployment cannot create its links there. Fix the home directory permissions and re-run." >&2
        exit 1
    fi
fi
if [ "$WANT_OPENCODE" = "1" ]; then run_tool_steps opencode; else echo "  Skipping OpenCode (not selected)"; fi
if [ "$WANT_CLAUDE"   = "1" ]; then run_tool_steps claude;    else echo "  Skipping Claude Code (not selected)"; fi
if [ "$WANT_PI"       = "1" ]; then run_tool_steps pi;        else echo "  Skipping pi (not selected)"; fi
if [ "$WANT_CODEX"    = "1" ]; then run_tool_steps codex;     else echo "  Skipping Codex (not selected)"; fi
run_step "Verification"           step_verify

echo ""
if [ ${#FAILED_STEPS[@]} -eq 0 ]; then
    echo -e "${GREEN}╔══════════════════════════════════════════════════════════════╗${NC}"
    echo -e "${GREEN}║                    Setup Complete! 🎉                         ║${NC}"
    echo -e "${GREEN}╚══════════════════════════════════════════════════════════════╝${NC}"
else
    echo -e "${RED}╔══════════════════════════════════════════════════════════════╗${NC}"
    echo -e "${RED}║            Setup completed with failures                       ║${NC}"
    echo -e "${RED}╚══════════════════════════════════════════════════════════════╝${NC}"
    echo ""
    echo -e "${RED}Failed steps:${NC}"
    for s in "${FAILED_STEPS[@]}"; do
        echo "  • $s"
    done
    echo ""
    echo "Fix the issues above and re-run to retry."
fi

echo ""
echo "Next steps:"
echo "  Restart your shell: exec zsh"
if [ "$WANT_PI" = "1" ]; then
    echo "  Start pi: pi (config in ~/.pi/agent)"
fi
echo ""

[ ${#FAILED_STEPS[@]} -eq 0 ]
