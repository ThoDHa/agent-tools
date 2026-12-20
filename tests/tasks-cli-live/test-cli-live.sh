#!/usr/bin/env bash
#
# CLI live-equivalence suite: the deployed tasks command, the
# ~/.local/bin/tasks entry the common package stows resolving into this
# checkout's bin/tasks, exercised end to end from project directories
# against a synthetic multi-project store. This is the unit-4
# live-equivalence contract: one installed command, project-directory
# resolution semantics intact (the TASKS_DEV_ROOT derived slice, the
# .tasksrc project pin, the --project/--dir/TASKS_DIR pins, the
# no-local-.tasks refusal), the full board lifecycle through the
# deployed link, concurrent claim atomicity, and byte-level output
# equivalence with the transferred baseline binary extracted from the
# pinned carrier commit.
#
# Disposable fixtures only: a throwaway deployment home stowed from the
# common package and a scratch dev root carrying the store. The live
# store and the live deployment are never touched, and the suite reads
# the repository it lives in without writing into it (the before/after
# git status comparison pins that).

set -uo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"

source "$REPO_ROOT/tests/lib/harness.sh"

# The bin/tasks carrier commit whose blob is the transferred baseline
# binary; bump only with a deliberate, reviewed CLI change.
BASELINE_REF="5009562"

# Assertion self-pin: 6 deployment + 11 resolution + 12 lifecycle + 5
# concurrency + 8 baseline-equivalence + 1 close-out. Bump in the change
# that shifts it.
EXPECTED_ASSERTIONS=43

FIX="$(mktemp -d /tmp/at-cli-live.XXXXXX)"
trap 'rm -rf "$FIX"' EXIT

DEPLOY_HOME="$FIX/home"
DEV_ROOT="$FIX/dev"
STORE="$DEV_ROOT/tasks"
TASKS="$DEPLOY_HOME/.local/bin/tasks"

repo_dirty_before="$(git -C "$REPO_ROOT" status --porcelain)"

run_t() { # <cwd> [env assignments...] -- <args...>; runs the deployed
    # command from a project directory with the fixture dev root
    local cwd="$1"
    shift
    local -a env_args=() cmd=()
    while [ "$1" != "--" ]; do
        env_args+=("$1")
        shift
    done
    shift
    (cd "$cwd" && env -u TASKS_DIR -u TASKS_TEST_CLOCK -u TASKS_SESSION \
        HOME="$DEPLOY_HOME" TASKS_DEV_ROOT="$DEV_ROOT" \
        "${env_args[@]}" "$TASKS" "$@")
}

gen_of() { sed -n 's/^generation //p' "$1.claim" | head -1; }

section "deployment (the installed command resolves into this checkout)"

mkdir -p "$DEPLOY_HOME"
if stow -d "$REPO_ROOT" -t "$DEPLOY_HOME" --no-folding common >/dev/null 2>&1; then
    ok "the common package stows into a throwaway home"
else
    bad "stowing the common package failed"
fi
[ -L "$TASKS" ] \
    && ok "~/.local/bin/tasks deploys as a link" \
    || bad "~/.local/bin/tasks is missing or not a link"
if [ "$(readlink -f "$TASKS")" = "$(readlink -f "$REPO_ROOT/bin/tasks")" ]; then
    ok "the deployed command resolves into this checkout's bin/tasks"
else
    bad "the deployed command resolves elsewhere: $(readlink -f "$TASKS")"
fi
tasks_entries="$(find "$DEPLOY_HOME/.local/bin" -maxdepth 1 -name 'tasks*' | wc -l)"
assert_eq "exactly one tasks entry deploys" "1" "$tasks_entries"
if stow -d "$REPO_ROOT" -t "$DEPLOY_HOME" --no-folding common >/dev/null 2>&1; then
    ok "a second stow run exits clean"
else
    bad "the second stow run failed"
fi
tasks_entries="$(find "$DEPLOY_HOME/.local/bin" -maxdepth 1 -name 'tasks*' | wc -l)"
assert_eq "the second run leaves no duplicate tasks entry" "1" "$tasks_entries"

section "project resolution semantics"

# The synthetic store: an unpinned project (beta), a .tasksrc-pinned one
# (alpha resolving the alphapin slice), and a rogue directory carrying a
# local .tasks the CLI must refuse.
mkdir -p "$DEV_ROOT/beta" "$DEV_ROOT/alpha" "$DEV_ROOT/rogue/.tasks"
printf 'project: alphapin\n' >"$DEV_ROOT/alpha/.tasksrc"

rc=0
run_t "$DEV_ROOT/beta" -- init >/dev/null 2>&1 || rc=$?
[ "$rc" = "0" ] && ok "init inside an unpinned project scaffolds its derived slice" \
    || bad "init failed in the unpinned project (rc $rc)"
[ -f "$STORE/beta/dashboard.md" ] && [ -d "$STORE/beta/current" ] \
    && ok "the derived slice lands at \$TASKS_DEV_ROOT/tasks/beta" \
    || bad "the derived slice is missing"

rc=0
run_t "$DEV_ROOT/alpha" -- init >/dev/null 2>&1 || rc=$?
[ "$rc" = "0" ] && ok "init inside a .tasksrc-pinned project claims the named slice" \
    || bad "init failed in the pinned project (rc $rc)"
[ -f "$STORE/alphapin/dashboard.md" ] \
    && ok "the .tasksrc pin resolves the alphapin slice" \
    || bad "the pinned slice is missing"

rc=0
new_out="$(run_t "$DEV_ROOT/beta" -- new --name "Beta Seed")" || rc=$?
beta_path="$(sed -n '2p' <<<"$new_out")"
if [ "$rc" = "0" ] && [[ "$beta_path" == "$STORE/beta/current/"* ]]; then
    ok "new from an unpinned project writes into the derived slice"
else
    bad "new ignored the derived slice (rc $rc, path $beta_path)"
fi
beta_task="$(basename "$beta_path")"

rc=0
new_out="$(run_t "$DEV_ROOT/alpha" -- new --name "Alpha Pinned")" || rc=$?
alpha_path="$(sed -n '2p' <<<"$new_out")"
if [ "$rc" = "0" ] && [[ "$alpha_path" == "$STORE/alphapin/current/"* ]]; then
    ok "new from the pinned project resolves the .tasksrc slice over the derivation"
else
    bad "new ignored the .tasksrc pin (rc $rc, path $alpha_path)"
fi
alpha_task="$(basename "$alpha_path")"

rc=0
new_out="$(run_t "$FIX" -- new --project beta --name "Project Pinned")" || rc=$?
proj_path="$(sed -n '2p' <<<"$new_out")"
if [ "$rc" = "0" ] && [[ "$proj_path" == "$STORE/beta/current/"* ]]; then
    ok "--project resolves the named slice from any cwd"
else
    bad "--project ignored the named slice (rc $rc, path $proj_path)"
fi

rc=0
new_out="$(run_t "$FIX" -- new --dir "$STORE/beta" --name "Dir Pinned")" || rc=$?
dir_path="$(sed -n '2p' <<<"$new_out")"
if [ "$rc" = "0" ] && [[ "$dir_path" == "$STORE/beta/current/"* ]]; then
    ok "--dir resolves the named board from any cwd"
else
    bad "--dir ignored the named board (rc $rc, path $dir_path)"
fi

rc=0
new_out="$(run_t "$FIX" TASKS_DIR="$STORE/alphapin" -- new --name "Env Pinned")" || rc=$?
env_path="$(sed -n '2p' <<<"$new_out")"
if [ "$rc" = "0" ] && [[ "$env_path" == "$STORE/alphapin/current/"* ]]; then
    ok "an exported TASKS_DIR pins the board over the cwd chain"
else
    bad "TASKS_DIR ignored (rc $rc, path $env_path)"
fi

rc=0
refuse_err="$(run_t "$DEV_ROOT/rogue" -- new --name "Rogue" 2>&1)" || rc=$?
if [ "$rc" != "0" ] && grep -q "no task board found from" <<<"$refuse_err"; then
    ok "a local .tasks directory is refused with the named no-board error"
else
    bad "the local .tasks directory resolved or the refusal is unnamed (rc $rc)"
fi
rogue_writes="$(find "$DEV_ROOT/rogue/.tasks" -type f | wc -l)"
assert_eq "the refused probe wrote nothing into the local .tasks" "0" "$rogue_writes"

section "board lifecycle through the deployed command"

export TASKS_SESSION="cli-live-suite"

dashboard="$(cat "$STORE/beta/dashboard.md")"
if grep -qF "Beta Seed" <<<"$dashboard"; then
    ok "new renders the dashboard entry in the same locked write"
else
    bad "the dashboard does not carry the new task"
fi

rc=0
run_t "$DEV_ROOT/beta" -- set "$beta_task" "Status=In Progress" "Progress=50%" >/dev/null 2>&1 || rc=$?
if [ "$rc" = "0" ] && grep -qF "| 50% |" "$STORE/beta/dashboard.md"; then
    ok "set updates the header and re-renders the In Progress row"
else
    bad "set failed or the row did not update (rc $rc)"
fi

rc=0
run_t "$DEV_ROOT/beta" -- edit "$beta_task" --section "Success Criteria" - \
    <<<"- [x] The deployed command manages the board end to end" >/dev/null 2>&1 || rc=$?
[ "$rc" = "0" ] && ok "edit replaces a section body through stdin" \
    || bad "edit failed (rc $rc)"

claim_rc=0
run_t "$DEV_ROOT/beta" -- claim "$beta_task" >/dev/null 2>&1 || claim_rc=$?
if [ "$claim_rc" = "0" ] && [ -f "$STORE/beta/current/$beta_task.claim" ]; then
    ok "claim creates the O_EXCL sidecar"
else
    bad "claim failed (rc $claim_rc)"
fi

token="$(gen_of "$STORE/beta/current/$beta_task")"
rc=0
run_t "$DEV_ROOT/beta" -- release "$beta_task" --generation "$token" >/dev/null 2>&1 || rc=$?
if [ "$rc" = "0" ] && [ ! -f "$STORE/beta/current/$beta_task.claim" ]; then
    ok "release with the generation token drops the sidecar"
else
    bad "tokened release failed (rc $rc)"
fi

rc=0
run_t "$DEV_ROOT/beta" -- report "$beta_task" --slug live-chain --from worker \
    --digest "the deployed chain managed a task end to end" - \
    <<<"Findings: the deployed tasks command drove the full lifecycle." >/dev/null 2>&1 || rc=$?
reports_count="$(find "$STORE/beta/reports" -name '*.md' 2>/dev/null | wc -l)"
if [ "$rc" = "0" ] && [ "$reports_count" -ge 1 ]; then
    ok "report deposits under the slice's reports namespace"
else
    bad "report failed (rc $rc, $reports_count reports)"
fi

close_rc=0
run_t "$DEV_ROOT/beta" -- close "$beta_task" >/dev/null 2>&1 || close_rc=$?
if [ "$close_rc" = "0" ] && grep -qF "**Status:** Completed" "$STORE/beta/current/$beta_task"; then
    ok "close stamps the terminal state with the gate satisfied"
else
    bad "close failed or did not stamp Completed (rc $close_rc)"
fi

rc=0
run_t "$DEV_ROOT/beta" -- archive "$beta_task" >/dev/null 2>&1 || rc=$?
if [ "$rc" = "0" ] && [ -f "$STORE/beta/archive/$beta_task" ] \
    && [ ! -f "$STORE/beta/current/$beta_task" ]; then
    ok "archive moves the terminal task from current into archive"
else
    bad "archive failed (rc $rc)"
fi
if grep -qF "$beta_task" "$STORE/beta/dashboard.md"; then
    ok "the dashboard's archive table carries the archived task"
else
    bad "the archived task is missing from the dashboard"
fi

rc=0
run_t "$DEV_ROOT/beta" -- render >/dev/null 2>&1 || rc=$?
[ "$rc" = "0" ] && ok "render rebuilds the board under the lock" || bad "render failed (rc $rc)"
rc=0
run_t "$DEV_ROOT/beta" -- lint >/dev/null 2>&1 || rc=$?
[ "$rc" = "0" ] && ok "lint exits 0 over the exercised board" || bad "lint found hard findings (rc $rc)"
rc=0
run_t "$DEV_ROOT/beta" -- doctor >/dev/null 2>&1 || rc=$?
[ "$rc" = "0" ] && ok "doctor exits 0 over the exercised board" || bad "doctor failed (rc $rc)"

section "concurrent claims (one winner, atomic)"

rc=0
race_path="$(run_t "$DEV_ROOT/beta" -- new --name "Race Task" | sed -n '2p')" || rc=$?
race_task="$(basename "$race_path")"
[ "$rc" = "0" ] && ok "the race fixture task is created" || bad "the race fixture failed (rc $rc)"

run_t "$DEV_ROOT/beta" TASKS_SESSION="racer-a" -- claim "$race_task" >/dev/null 2>&1 &
pid_a=$!
run_t "$DEV_ROOT/beta" TASKS_SESSION="racer-b" -- claim "$race_task" >/dev/null 2>&1 &
pid_b=$!
wait "$pid_a"; rc_a=$?
wait "$pid_b"; rc_b=$?
winners=0
[ "$rc_a" = "0" ] && winners=$((winners + 1))
[ "$rc_b" = "0" ] && winners=$((winners + 1))
assert_eq "exactly one concurrent claim wins" "1" "$winners"
[ -f "$STORE/beta/current/$race_task.claim" ] \
    && ok "the winning claim leaves exactly one sidecar" \
    || bad "the claim sidecar is missing after the race"
if grep -q "racer-a" "$STORE/beta/current/$race_task.claim"; then winner_session="racer-a"; else winner_session="racer-b"; fi
if grep -qF "$winner_session" "$STORE/beta/current/$race_task"; then
    ok "the Owner field records the winning session"
else
    bad "the Owner field does not record a race winner: '$winner_session'"
fi
race_token="$(gen_of "$STORE/beta/current/$race_task")"
winner_session="racer-a"
grep -q "racer-a" "$STORE/beta/current/$race_task.claim" || winner_session="racer-b"
run_t "$DEV_ROOT/beta" TASKS_SESSION="$winner_session" -- release "$race_task" --generation "$race_token" >/dev/null 2>&1
[ ! -f "$STORE/beta/current/$race_task.claim" ] \
    && ok "the winner's tokened release cleans up" \
    || bad "the winner's release failed"

section "byte-equivalence with the transferred baseline binary"

baseline="$FIX/baseline-tasks"
if git -C "$REPO_ROOT" cat-file blob "$BASELINE_REF:bin/tasks" >"$baseline" 2>/dev/null; then
    chmod +x "$baseline"
    [ -s "$baseline" ] && ok "the baseline binary extracted from the pinned carrier commit ($BASELINE_REF)" \
        || bad "the extracted baseline binary is empty"
else
    bad "the baseline blob at $BASELINE_REF:bin/tasks is unavailable; bump BASELINE_REF only with a deliberate CLI change"
fi

live_out="$(run_t "$DEV_ROOT/beta" -- list)"
base_out="$(cd "$DEV_ROOT/beta" && env -u TASKS_DIR -u TASKS_TEST_CLOCK -u TASKS_SESSION \
    HOME="$DEPLOY_HOME" TASKS_DEV_ROOT="$DEV_ROOT" "$baseline" list)"
assert_eq "list output is byte-identical under both binaries" "$live_out" "$base_out"

live_out="$(run_t "$DEV_ROOT/beta" -- show "$race_task")"
base_out="$(cd "$DEV_ROOT/beta" && env -u TASKS_DIR -u TASKS_TEST_CLOCK -u TASKS_SESSION \
    HOME="$DEPLOY_HOME" TASKS_DEV_ROOT="$DEV_ROOT" "$baseline" show "$race_task")"
assert_eq "show output is byte-identical under both binaries" "$live_out" "$base_out"

live_out="$(run_t "$DEV_ROOT/beta" -- lint 2>&1)"
base_out="$(cd "$DEV_ROOT/beta" && env -u TASKS_DIR -u TASKS_TEST_CLOCK -u TASKS_SESSION \
    HOME="$DEPLOY_HOME" TASKS_DEV_ROOT="$DEV_ROOT" "$baseline" lint 2>&1)"
assert_eq "lint output is byte-identical under both binaries" "$live_out" "$base_out"

live_out="$(run_t "$DEV_ROOT/beta" -- doctor 2>&1)"
base_out="$(cd "$DEV_ROOT/beta" && env -u TASKS_DIR -u TASKS_TEST_CLOCK -u TASKS_SESSION \
    HOME="$DEPLOY_HOME" TASKS_DEV_ROOT="$DEV_ROOT" "$baseline" doctor 2>&1)"
assert_eq "doctor output is byte-identical under both binaries" "$live_out" "$base_out"

live_out="$(run_t "$FIX" -- projects)"
base_out="$(cd "$FIX" && env -u TASKS_DIR -u TASKS_TEST_CLOCK -u TASKS_SESSION \
    HOME="$DEPLOY_HOME" TASKS_DEV_ROOT="$DEV_ROOT" "$baseline" projects)"
assert_eq "projects output is byte-identical under both binaries" "$live_out" "$base_out"

render_a="$FIX/render-a"
render_b="$FIX/render-b"
cp -r "$STORE/alphapin" "$render_a"
cp -r "$STORE/alphapin" "$render_b"
run_t "$FIX" -- render --dir "$render_a" >/dev/null 2>&1
(cd "$FIX" && env -u TASKS_DIR -u TASKS_TEST_CLOCK -u TASKS_SESSION \
    HOME="$DEPLOY_HOME" TASKS_DEV_ROOT="$DEV_ROOT" "$baseline" render --dir "$render_b") >/dev/null 2>&1
if cmp -s "$render_a/dashboard.md" "$render_b/dashboard.md"; then
    ok "the rendered dashboard is byte-identical under both binaries"
else
    bad "the rendered dashboards differ between the binaries"
fi
# The pinned-clock shape: identical inputs and evaluation time produce
# byte-identical output per binary and across binaries.
live_out="$(run_t "$DEV_ROOT/beta" TASKS_TEST_CLOCK="2026-06-10 12:00" TASKS_DIR="$STORE/alphapin" -- render --dir "$STORE/alphapin")"
base_out="$(cd "$DEV_ROOT/beta" && env -u TASKS_SESSION HOME="$DEPLOY_HOME" TASKS_DEV_ROOT="$DEV_ROOT" \
    TASKS_TEST_CLOCK="2026-06-10 12:00" TASKS_DIR="$STORE/alphapin" "$baseline" render --dir "$STORE/alphapin")"
assert_eq "a pinned-clock render is byte-identical under both binaries" "$live_out" "$base_out"

section "close-out"

unset TASKS_SESSION
repo_dirty_after="$(git -C "$REPO_ROOT" status --porcelain)"
assert_eq "the suite leaves the repository untouched" "$repo_dirty_before" "$repo_dirty_after"

print_result
((fail == 0)) || exit 1
