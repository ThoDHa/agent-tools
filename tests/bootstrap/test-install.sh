#!/usr/bin/env bash
#
# Fresh-install suite for the agent-tools installer: the setup.sh AI phase
# exercised end to end under throwaway homes with synthetic fixtures. The
# live deployment is never the subject; every scenario installs into its
# own temporary HOME with the base-completion stamp planted, the tool
# binaries shimmed (so the vendor installers never run and the version
# feeds degrade deterministically), and the two upstream git clones
# (the pi config repo and the opencode context-manager) served by local
# bare fixtures through GIT_CONFIG_GLOBAL url.insteadOf rewrites.
#
# Coverage: the combination matrix (each tool alone, each pair, all
# three), the deployment mechanism per surface (symlink where identical,
# generated copy where transformed, resolved content landing in the core
# homes), the per-install independence pins (a claude-only install never
# writes into the pi namespace; a tool-less surface never appears), the
# idempotent second run (tree snapshot equality, no duplicate links, user
# files preserved), installs from nonstandard checkout depths, the
# prerequisite gates (missing base evidence, missing tools, unwritable
# home), and the installer's own verification step riding every run.
#
# The suite reads the repository it lives in and writes nothing into it:
# the before/after git status comparison at the ends pins that. The suite
# is fully hermetic: every generated artifact is compared against a fresh
# generation resolved through the fixture deployment itself, never against
# the host's live artifacts, so a red here always means an installer
# defect; the repo-versus-live agreement signal lives on the cutover
# surface (the post-switch battery).

set -uo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"

source "$REPO_ROOT/tests/lib/harness.sh"

FIX="$(mktemp -d /tmp/at-install.XXXXXX)"
trap 'rm -rf "$FIX"' EXIT

PI_ORIGIN="https://github.com/ThoDHa/pi.git"
CM_ORIGIN="https://github.com/ThoDHa/opencode-context-manager.git"
AGENTS_MD_GENERATOR="$REPO_ROOT/pi/generate-agents-md.sh"
PI_AGENTS_GENERATOR="$REPO_ROOT/pi/generate-pi-agents.sh"
COMBOS=("opencode" "claude" "pi" "codex" "opencode claude" "opencode pi" "claude pi" "opencode codex" "claude codex" "pi codex" "opencode claude pi" "opencode claude codex" "opencode pi codex" "claude pi codex" "opencode claude pi codex")

mkdir -p "$FIX/logs"

repo_dirty_before="$(git -C "$REPO_ROOT" status --porcelain)"

# ── fixture scaffolding ───────────────────────────────────────────────────
section "fixture scaffolding"

SHIMS="$FIX/shims"
mkdir -p "$SHIMS"
write_shim() { # <name> <version-or-mode>
    local shim="$SHIMS/$1"
    case "$2" in
        fail) printf '#!/bin/sh\nexit 1\n' >"$shim" ;;
        noop) printf '#!/bin/sh\nexit 0\n' >"$shim" ;;
        *) printf '#!/bin/sh\ncase "$1" in --version) echo "%s" ;; esac\nexit 0\n' "$2" >"$shim" ;;
    esac
    chmod +x "$shim"
}
write_shim opencode "opencode v9.9.9"
write_shim claude "9.9.9 (Claude Code)"
write_shim pi "9.9.9"
write_shim codex "codex 9.9.9"
write_shim curl fail
write_shim npm noop
ok "tool and network shims planted (versions pinned, feeds fail closed)"

GITCFG="$FIX/git-config-global"
make_bare() { # <work-dir> <bare-dir> <file-path>
    git init -q -b main "$1"
    mkdir -p "$1/$(dirname "$2")"
    printf 'fixture\n' >"$1/$2"
    git -C "$1" add -A
    git -C "$1" -c user.email=suite@fixture -c user.name=suite commit -qm "fixture: $2"
    git clone -q --bare "$1" "$3"
}
make_bare "$FIX/work-pi" settings.json "$FIX/pi.git"
make_bare "$FIX/work-cm" plugin/context-manager.tui.tsx "$FIX/cm.git"
{
    printf '[url "%s"]\n\tinsteadOf = %s\n' "$FIX/pi.git" "$PI_ORIGIN"
    printf '[url "%s"]\n\tinsteadOf = %s\n' "$FIX/cm.git" "$CM_ORIGIN"
} >"$GITCFG"
ok "local bare upstreams built with url.insteadOf rewrites for both clone URLs"

# The insteadOf support probe compares the rewritten URL's HEAD against the
# local bare's HEAD: a git old enough to ignore GIT_CONFIG_GLOBAL would
# resolve the real upstream (a different sha, or nothing offline), and the
# suite falls back to pre-planting the configs so the matrix stays
# hermetic on every host.
pi_bare_head="$(git -C "$FIX/pi.git" rev-parse HEAD)"
remote_head="$(GIT_CONFIG_GLOBAL="$GITCFG" git ls-remote "$PI_ORIGIN" HEAD 2>/dev/null | cut -f1)"
if [ "$remote_head" = "$pi_bare_head" ]; then
    CLONE_MODE="insteadof"
    ok "GIT_CONFIG_GLOBAL url.insteadOf honored: the installer's fresh-clone path runs against the local bare"
else
    CLONE_MODE="preplant"
    skip_test "host git ignores GIT_CONFIG_GLOBAL: configs are pre-planted and the installer's fresh-clone path is not exercised on this host"
fi

ensure_pi_config() { # <home>
    git clone -q "$FIX/pi.git" "$1/.pi/agent"
    git -C "$1/.pi/agent" remote set-url origin "$PI_ORIGIN"
}
ensure_cm() { # <home>
    mkdir -p "$1/.config/opencode"
    git clone -q "$FIX/cm.git" "$1/.config/opencode/opencode-context-manager"
    git -C "$1/.config/opencode/opencode-context-manager" remote set-url origin "$CM_ORIGIN"
}

# A fresh scenario home: the base-completion stamp planted so the AI
# phase's gate passes, exactly as the dotfiles base bootstrap leaves a
# machine behind.
make_home() { # <name> -> echoes the home path
    local home="$FIX/$1"
    mkdir -p "$home/.local/state/dotfiles"
    : >"$home/.local/state/dotfiles/bootstrap-base-done"
    printf '%s\n' "$home"
}

plant_stamp_user_files() { # <home> <combo>
    case " $2 " in
        *" opencode "*)
            mkdir -p "$1/.config/opencode"
            printf 'user-auth\n' >"$1/.config/opencode/auth.json"
            ;;
    esac
    case " $2 " in
        *" claude "*)
            mkdir -p "$1/.claude/projects"
            printf 'user-notes\n' >"$1/.claude/projects/notes.md"
            ;;
    esac
    case " $2 " in
        *" codex "*)
            mkdir -p "$1/.codex"
            printf 'user-codex-auth\n' >"$1/.codex/auth.json"
            ;;
    esac
}

run_install() { # <repo> <home> <tools>; sets RUN_RC and RUN_LOG
    local repo="$1" home="$2" tools="$3"
    RUN_LOG="$FIX/logs/$(basename "$home").log"
    HOME="$home" PATH="$SHIMS:$PATH" GIT_CONFIG_GLOBAL="$GITCFG" \
        bash "$repo/bootstrap/setup.sh" --ai --tools="$tools" >"$RUN_LOG" 2>&1
    RUN_RC=$?
}

snapshot_home() { # <home> -> full tree descriptor on stdout (.git subtrees excluded)
    local home="$1"
    (cd "$home" \
        && find . -mindepth 1 -name .git -prune -o \
            \( -type d -printf 'd\t%p\n' \
            -o -type l -printf 'l\t%p\t%l\n' \
            -o -type f -printf 'f\t%p\n' \) | LC_ALL=C sort \
        && find . -mindepth 1 -name .git -prune -o -type f -print0 \
            | LC_ALL=C sort -z | xargs -0 -r sha256sum | LC_ALL=C sort)
}

fresh_agents_md() { # <home> <out-file>; resolves rules through the home's deployment
    HOME="$1" bash "$AGENTS_MD_GENERATOR" "$2" >/dev/null
}

fresh_pi_agents() { # <home> <out-dir>
    HOME="$1" bash "$PI_AGENTS_GENERATOR" "$2" >/dev/null
}

assert_resolves_to() { # <label> <link> <expected-target>
    if [ "$(readlink -f "$2")" = "$(readlink -f "$3")" ]; then
        ok "$1"
    else
        bad "$1 (resolves to $(readlink -f "$2"), expected $(readlink -f "$3"))"
    fi
}

assert_no_real_copies() { # <label> <home>
    local hits
    hits="$(find "$2" -name .git -prune -o -type f \
        \( -name 'SKILL.md' -o -name 'core.md' -o -name 'coding-standards.md' \
        -o -name 'execution-standards.md' -o -name 'qhaway-memory.md' \) -print)"
    if [ -z "$hits" ]; then
        ok "$1"
    else
        bad "$1 (real-file corpus copies found: $hits)"
    fi
}

# The deployment mechanism per surface, for one completed install. The
# core homes are the single source: every corpus link resolves into the
# installing checkout, nothing copies the corpus into the home, and the
# generated surfaces carry the generator's bytes.
assert_combo_shapes() { # <home> <repo> <combo>
    local home="$1" repo="$2" combo="$3" helper ref scratch
    scratch="$FIX/scratch-shapes"

    for helper in $(ls "$repo/bin"); do
        assert_resolves_to "$helper deploys once into ~/.local/bin from the bin home" \
            "$home/.local/bin/$helper" "$repo/bin/$helper"
    done
    assert_eq "~/.local/bin carries exactly the deployed helper set" \
        "$(ls "$repo/bin" | sort)" "$(ls -A "$home/.local/bin" | sort)"
    assert_resolves_to "~/.agents/skills resolves into the skills home" \
        "$home/.agents/skills" "$repo/skills"
    assert_no_real_copies "no corpus file deploys as a real copy" "$home"

    case " $combo " in
        *" opencode "*)
            assert_resolves_to "opencode.json deploys from the opencode package" \
                "$home/.config/opencode/opencode.json" "$repo/opencode/.config/opencode/opencode.json"
            assert_resolves_to "cli.json deploys from the opencode package" \
                "$home/.config/opencode/cli.json" "$repo/opencode/.config/opencode/cli.json"
            for ref in "$repo"/rules/*.md; do
                assert_resolves_to "rule $(basename "$ref") deploys once per file into the rules surface" \
                    "$home/.config/opencode/rules/$(basename "$ref")" "$ref"
            done
            assert_resolves_to "the agents tree deploys from the agents home" \
                "$home/.config/opencode/agents" "$repo/agents"
            assert_resolves_to "the task-storage-guard plugin deploys from the opencode package" \
                "$home/.config/opencode/plugin/task-storage-guard.ts" "$repo/opencode/.config/opencode/plugin/task-storage-guard.ts"
            [ -f "$home/.config/opencode/opencode-context-manager/plugin/context-manager.tui.tsx" ] \
                && ok "the context-manager clone landed with its TUI plugin" \
                || bad "the context-manager clone is missing the TUI plugin"
            ;;
    esac

    case " $combo " in
        *" claude "*)
            assert_resolves_to "~/.claude/settings.json deploys from the claudecode package" \
                "$home/.claude/settings.json" "$repo/claudecode/.claude/settings.json"
            assert_resolves_to "~/.claude/skills resolves into the skills home" \
                "$home/.claude/skills" "$repo/skills"
            if [ -f "$home/.claude/CLAUDE.md" ] && [ ! -L "$home/.claude/CLAUDE.md" ]; then
                ok "~/.claude/CLAUDE.md is a real-file copy"
                fresh_agents_md "$home" "$scratch/ref-$(basename "$home").md"
                if cmp -s "$home/.claude/CLAUDE.md" "$scratch/ref-$(basename "$home").md"; then
                    ok "~/.claude/CLAUDE.md matches a fresh generation resolving through this deployment"
                else
                    bad "~/.claude/CLAUDE.md does not match a fresh generation"
                fi
            else
                bad "~/.claude/CLAUDE.md is missing or is not a real file"
            fi
            ;;
        *)
            [ ! -e "$home/.claude" ] \
                && ok "no claude surface exists without the claude install" \
                || bad "the claude surface exists without the claude install"
            ;;
    esac

    case " $combo " in
        *" codex "*)
            [ ! -e "$home/DESIGN.md" ] \
                && ok "no repo doc deploys into the home (the stow-local-ignore holds)" \
                || bad "the codex package deployed a repo doc into the home"
            assert_resolves_to "~/.codex/config.toml deploys from the codex package" \
                "$home/.codex/config.toml" "$repo/codex/.codex/config.toml"
            if [ -f "$home/.codex/AGENTS.md" ] && [ ! -L "$home/.codex/AGENTS.md" ]; then
                ok "~/.codex/AGENTS.md is a real-file copy"
                fresh_agents_md "$home" "$scratch/ref-$(basename "$home").md"
                if cmp -s "$home/.codex/AGENTS.md" "$scratch/ref-$(basename "$home").md"; then
                    ok "~/.codex/AGENTS.md matches a fresh generation resolving through this deployment"
                else
                    bad "~/.codex/AGENTS.md does not match a fresh generation"
                fi
            else
                bad "~/.codex/AGENTS.md is missing or is not a real file"
            fi
            ;;
        *)
            [ ! -e "$home/.codex" ] \
                && ok "no codex surface exists without the codex install" \
                || bad "the codex surface exists without the codex install"
            ;;
    esac

    case " $combo " in
        *" pi "*)
            [ -e "$home/.pi/agent/.git" ] \
                && ok "~/.pi/agent is the installer's managed clone" \
                || bad "~/.pi/agent is not a git clone"
            assert_eq "the pi config origin is the pinned repository" \
                "$PI_ORIGIN" "$(git -C "$home/.pi/agent" config --get remote.origin.url)"
            git -C "$home/.pi/agent" ls-files --error-unmatch settings.json >/dev/null 2>&1 \
                && ok "pi settings.json is tracked in the managed clone" \
                || bad "pi settings.json is not tracked in the managed clone"
            if [ -f "$home/.pi/agent/AGENTS.md" ]; then
                fresh_agents_md "$home" "$scratch/ref-$(basename "$home").md"
                if cmp -s "$home/.pi/agent/AGENTS.md" "$scratch/ref-$(basename "$home").md"; then
                    ok "~/.pi/agent/AGENTS.md matches a fresh generation resolving through this deployment"
                else
                    bad "~/.pi/agent/AGENTS.md does not match a fresh generation"
                fi
            else
                bad "~/.pi/agent/AGENTS.md was not generated"
            fi
            fresh_pi_agents "$home" "$scratch/agents-$(basename "$home")"
            if diff -r "$scratch/agents-$(basename "$home")" "$home/.pi/agent/agents" >/dev/null 2>&1; then
                ok "~/.pi/agent/agents matches a fresh compilation of the fleet"
            else
                bad "~/.pi/agent/agents does not match a fresh compilation"
            fi
            ;;
        *)
            [ ! -e "$home/.pi" ] \
                && ok "no pi surface exists without the pi install (a claude-only install never writes into the pi namespace)" \
                || bad "the pi surface exists without the pi install"
            ;;
    esac
}

run_combo() { # <combo>: install, shapes, second-run idempotency, user files
    local combo="$1" home snap1 snap2 head1 head2
    home="$(make_home "home-$(printf '%s' "$combo" | tr ' ' '-')")"
    if [ "$CLONE_MODE" = "preplant" ]; then
        case " $combo " in
            *" pi "*) ensure_pi_config "$home" ;;
        esac
        case " $combo " in
            *" opencode "*) ensure_cm "$home" ;;
        esac
    fi
    plant_stamp_user_files "$home" "$combo"

    run_install "$REPO_ROOT" "$home" "$combo"
    assert_eq "install exits clean: $combo" "0" "$RUN_RC"

    assert_combo_shapes "$home" "$REPO_ROOT" "$combo"

    case " $combo " in
        *" pi "*)
            mkdir -p "$home/.pi/agent/sessions"
            printf 'local session\n' >"$home/.pi/agent/sessions/local-session.txt"
            head1="$(git -C "$home/.pi/agent" rev-parse HEAD)"
            ;;
    esac
    snap1="$(snapshot_home "$home")"

    run_install "$REPO_ROOT" "$home" "$combo"
    assert_eq "second run exits clean: $combo" "0" "$RUN_RC"

    case " $combo " in
        *" pi "*)
            head2="$(git -C "$home/.pi/agent" rev-parse HEAD)"
            assert_eq "the pi clone does not move across runs" "$head1" "$head2"
            [ -f "$home/.pi/agent/sessions/local-session.txt" ] \
                && ok "pi session data survives the second run" \
                || bad "the second run removed pi session data"
            ;;
    esac
    case " $combo " in
        *" opencode "*)
            [ "$(cat "$home/.config/opencode/auth.json")" = "user-auth" ] \
                && ok "opencode user auth survives both runs" \
                || bad "the install clobbered opencode user auth"
            ;;
    esac
    case " $combo " in
        *" claude "*)
            [ "$(cat "$home/.claude/projects/notes.md")" = "user-notes" ] \
                && ok "claude user data survives both runs" \
                || bad "the install clobbered claude user data"
            ;;
    esac
    case " $combo " in
        *" codex "*)
            [ "$(cat "$home/.codex/auth.json")" = "user-codex-auth" ] \
                && ok "codex user data survives both runs" \
                || bad "the install clobbered codex user data"
            ;;
    esac

    snap2="$(snapshot_home "$home")"
    if [ "$snap1" = "$snap2" ]; then
        ok "the second run is a deployment no-op: $combo"
    else
        bad "the second run changed the deployment: $combo"
        diff <(printf '%s\n' "$snap1") <(printf '%s\n' "$snap2") | sed -n '1,20p' | sed 's/^/    /'
    fi
}

# The interpreter is resolved before the restricted probes narrow PATH:
# an invocation that resolves bash through PATH would fail on the narrowed
# PATH for the wrong reason.
BASH_BIN="$(command -v bash)"

section "combination matrix (each tool alone, each pair, each triple, all four)"
for combo in "${COMBOS[@]}"; do
    run_combo "$combo"
done

section "deployment-gate containment (foreign namespaces are never written)"
# The containment rider (the unit-3 review's F1, adopted): the
# write-bearing sync targets gate on deployment ownership, not directory
# existence, so an install for one tool never rewrites a vendor-created
# or foreign namespace of another tool. The falsifiable shape: with
# existence gates, a pi-only install on a machine carrying a vendor
# ~/.claude rewrote the vendor CLAUDE.md, and a foreign ~/.pi/agent (the
# adopt-manually state the installer itself refuses to manage) received
# compiled fleet content; with ownership gates the run prints the skip
# line naming the unmanaged deployment and the foreign bytes stay
# untouched, while the tool's own managed surfaces still sync.

vendor_home="$(make_home "containment-vendor-claude")"
if [ "$CLONE_MODE" = "preplant" ]; then
    ensure_pi_config "$vendor_home"
fi
mkdir -p "$vendor_home/.claude/projects"
printf 'vendor settings\n' >"$vendor_home/.claude/settings.json"
printf '# vendor-authored claude memory\n' >"$vendor_home/.claude/CLAUDE.md"
run_install "$REPO_ROOT" "$vendor_home" "pi"
assert_eq "the pi-only install exits clean beside a vendor claude" "0" "$RUN_RC"
[ "$(cat "$vendor_home/.claude/CLAUDE.md")" = "# vendor-authored claude memory" ] \
    && ok "the vendor CLAUDE.md is byte-unchanged by a pi-only install" \
    || bad "the pi-only install rewrote the vendor CLAUDE.md"
[ -f "$vendor_home/.claude/settings.json" ] && [ ! -L "$vendor_home/.claude/settings.json" ] \
    && ok "the vendor settings.json stays a real file" \
    || bad "the install touched the vendor settings.json"
assert_contains "the sync pass names the unmanaged claude deployment as the skip cause" \
    "$(cat "$RUN_LOG")" "no managed claude deployment"
[ -f "$vendor_home/.pi/agent/AGENTS.md" ] \
    && ok "the managed pi surface still syncs beside the vendor claude" \
    || bad "the managed pi surface did not sync"

foreign_pi_home="$(make_home "containment-foreign-pi")"
mkdir -p "$foreign_pi_home/.pi/agent/agents"
printf '# foreign generated content\n' >"$foreign_pi_home/.pi/agent/AGENTS.md"
printf 'foreign compiled agent\n' >"$foreign_pi_home/.pi/agent/agents/foreign.md"
run_install "$REPO_ROOT" "$foreign_pi_home" "claude"
assert_eq "the claude-only install exits clean beside a foreign pi directory" "0" "$RUN_RC"
[ "$(cat "$foreign_pi_home/.pi/agent/AGENTS.md")" = "# foreign generated content" ] \
    && ok "the foreign AGENTS.md is byte-unchanged by a claude-only install" \
    || bad "the claude-only install rewrote the foreign AGENTS.md"
[ "$(cat "$foreign_pi_home/.pi/agent/agents/foreign.md")" = "foreign compiled agent" ] \
    && ok "the foreign agents directory receives no compiled fleet" \
    || bad "the install wrote into the foreign agents directory"
assert_contains "the sync pass names the unmanaged pi deployment as the skip cause" \
    "$(cat "$RUN_LOG")" "no managed pi deployment"
if [ -f "$foreign_pi_home/.claude/CLAUDE.md" ] && [ ! -L "$foreign_pi_home/.claude/CLAUDE.md" ]; then
    ok "the managed claude surface still receives the real-file copy"
else
    bad "the managed claude surface did not receive the copy"
fi

# ── arbitrary checkout depth ─────────────────────────────────────────────
section "arbitrary checkout depth"

# The depth installs run the committed installer out of clones, so the
# coverage is honest only when the committed tree matches the working
# tree; any tracked change (staged or unstaged) skips the section with
# that named cause. Untracked files do not ride a clone and do not
# block.
depth_run() { # <checkout> <tool> <name-tag>
    local checkout="$1" tool="$2" tag="$3" home scratch_ref
    home="$(make_home "depth-home-$tag")"
    if [ "$CLONE_MODE" = "preplant" ]; then
        [ "$tool" = "pi" ] && ensure_pi_config "$home"
        [ "$tool" = "opencode" ] && ensure_cm "$home"
    fi
    run_install "$checkout" "$home" "$tool"
    assert_eq "install at depth exits clean: $tool ($tag)" "0" "$RUN_RC"
    assert_resolves_to "~/.agents/skills resolves into the installing checkout at depth: $tool ($tag)" \
        "$home/.agents/skills" "$checkout/skills"
    for helper in $(ls "$checkout/bin"); do
        assert_resolves_to "$helper resolves into the checkout bin home at depth: $tool ($tag)" \
            "$home/.local/bin/$helper" "$checkout/bin/$helper"
    done
    case "$tool" in
        opencode)
            assert_resolves_to "rules resolve into the checkout at depth" \
                "$home/.config/opencode/rules/core.md" "$checkout/rules/core.md"
            ;;
        claude)
            if [ -f "$home/.claude/CLAUDE.md" ] && [ ! -L "$home/.claude/CLAUDE.md" ]; then
                scratch_ref="$FIX/scratch-depth-$tag.md"
                fresh_agents_md "$home" "$scratch_ref"
                cmp -s "$home/.claude/CLAUDE.md" "$scratch_ref" \
                    && ok "the claude-alone CLAUDE.md copy is correct at this depth ($tag)" \
                    || bad "the claude-alone CLAUDE.md copy is wrong at this depth ($tag)"
            else
                bad "the claude-alone CLAUDE.md copy is missing at this depth ($tag)"
            fi
            ;;
        pi)
            [ -f "$home/.pi/agent/AGENTS.md" ] \
                && ok "the pi artifacts generate at this depth ($tag)" \
                || bad "the pi artifacts are missing at this depth ($tag)"
            ;;
    esac
}

for clone_dir in "$FIX/checkouts/r0/repo" "$FIX/checkouts/a/b/c/d/e/repo"; do
    git clone -q "$REPO_ROOT" "$clone_dir"
done
if git -C "$REPO_ROOT" diff-index --quiet HEAD --; then
    for tool in opencode claude pi; do
        depth_run "$FIX/checkouts/r0/repo" "$tool" "shallow-$tool"
        depth_run "$FIX/checkouts/a/b/c/d/e/repo" "$tool" "deep-$tool"
    done
    home="$(make_home "depth-idempotency")"
    run_install "$FIX/checkouts/a/b/c/d/e/repo" "$home" "claude"
    snap1="$(snapshot_home "$home")"
    run_install "$FIX/checkouts/a/b/c/d/e/repo" "$home" "claude"
    assert_eq "the deep-depth second run exits clean" "0" "$RUN_RC"
    snap2="$(snapshot_home "$home")"
    [ "$snap1" = "$snap2" ] \
        && ok "the deep-depth second run is a deployment no-op" \
        || bad "the deep-depth second run changed the deployment"
else
    skip_test "the working tree carries uncommitted changes; the depth clones install the committed tree, so commit before running the depth coverage"
fi

# ── prerequisite gates ───────────────────────────────────────────────────
section "prerequisite gates (evidence, tools, permissions)"

# Missing base evidence refuses through the per-tool make entry, naming
# the stamp the base phase writes.
gate_home="$(make_home "gate-bare")"
rm -f "$gate_home/.local/state/dotfiles/bootstrap-base-done"
gate_out="$(HOME="$gate_home" make -C "$REPO_ROOT" install-claude 2>&1)"; gate_rc=$?
[ "$gate_rc" != 0 ] \
    && ok "the per-tool make entry refuses without base evidence" \
    || bad "the per-tool make entry ran without base evidence"
grep -qF 'bootstrap-base-done' <<<"$gate_out" \
    && ok "the refusal names the missing base stamp" \
    || bad "the refusal does not name the missing base stamp"

# A PATH without stow refuses at the tool prerequisites, naming stow.
# The restricted PATH mirrors /usr/bin and /bin minus the tool under
# test, so everything setup.sh and the Makefile bridge legitimately
# resolve (dirname for the script's own directory, date and echo for the
# Makefile's parse-time shell calls) stays present and only the probed
# tool is missing.
restricted="$FIX/restricted-path"
mkdir -p "$restricted"
for tool_dir in /usr/bin /bin; do
    for tool_path in "$tool_dir"/*; do
        tool_name="${tool_path##*/}"
        case "$tool_name" in stow|npm) continue ;; esac
        [ -e "$restricted/$tool_name" ] \
            || ln -s "$tool_path" "$restricted/$tool_name"
    done
done
gate_home="$(make_home "gate-nostow")"
gate_out="$(HOME="$gate_home" PATH="$restricted" \
    "$BASH_BIN" "$REPO_ROOT/bootstrap/setup.sh" --ai --tools=opencode 2>&1)"; gate_rc=$?
[ "$gate_rc" != 0 ] \
    && ok "a PATH without stow refuses" \
    || bad "the installer ran without stow on PATH"
grep -qF 'Missing stow' <<<"$gate_out" \
    && ok "the refusal names stow" \
    || bad "the refusal does not name stow"

# The pi selection requires npm on PATH, named when missing.
ln -s "$(command -v stow)" "$restricted/stow"
gate_home="$(make_home "gate-nonpm")"
gate_out="$(HOME="$gate_home" PATH="$restricted" \
    "$BASH_BIN" "$REPO_ROOT/bootstrap/setup.sh" --ai --tools=pi 2>&1)"; gate_rc=$?
[ "$gate_rc" != 0 ] \
    && ok "a PATH without npm refuses the pi selection" \
    || bad "the pi selection ran without npm on PATH"
grep -qF 'Missing npm' <<<"$gate_out" \
    && ok "the refusal names npm" \
    || bad "the refusal does not name npm"

# An unwritable home refuses before any step; root ignores the mode, so
# the provocation is root-only and skips under root.
if [ "$(id -u)" -eq 0 ]; then
    skip_test "running as root: an unwritable home cannot be provoked (root ignores the mode)"
else
    gate_home="$(make_home "gate-readonly")"
    chmod 555 "$gate_home"
    gate_out="$(HOME="$gate_home" PATH="$SHIMS:$PATH" \
        "$BASH_BIN" "$REPO_ROOT/bootstrap/setup.sh" --ai --tools=opencode 2>&1)"; gate_rc=$?
    chmod 700 "$gate_home"
    [ "$gate_rc" != 0 ] \
        && ok "an unwritable home refuses" \
        || bad "the installer ran into an unwritable home without refusing"
    grep -qF 'not writable' <<<"$gate_out" \
        && ok "the refusal names the permission problem" \
        || bad "the refusal does not name the permission problem"
fi

# ── close-out ────────────────────────────────────────────────────────────
section "close-out"

repo_dirty_after="$(git -C "$REPO_ROOT" status --porcelain)"
assert_eq "the suite leaves the repository untouched" "$repo_dirty_before" "$repo_dirty_after"

print_result
((fail == 0)) || exit 1
