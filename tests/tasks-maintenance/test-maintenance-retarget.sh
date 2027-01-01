#!/usr/bin/env bash
#
# Maintenance-retarget suite: the store's board-maintenance make targets
# driven by a binary from OUTSIDE the store, the post-extraction
# maintenance contract (the store keeps its data and its targets; the
# binary comes from the agent-tools checkout, and after the user lands
# the retarget, from the deployed command by default). The prepared store
# Makefile change (docs/store-maintenance-retarget.patch) makes TASKS_BIN
# overridable and retargets its default to the deployed entry; this suite
# applies the prepared patch to a fixture copy of the live store's
# Makefile and proves the targets end to end on a synthetic multi-project
# store: the sweep's children-before-global order, the parent index, the
# clean round-trip with .lock claim state kept, the override being what
# enables the external binary, and byte-level equivalence of every swept
# dashboard against the transferred baseline binary extracted from the
# pinned carrier commit. The equivalence comparison follows the copy
# pattern: one fixture store, cp -r for the baseline side, so both
# binaries sweep byte-identical board content and any dashboard delta
# is a binary delta, never fixture-creation variance (wall-clock stamps
# baked into the seeded task files would otherwise leak into the
# comparison as flakes).
#
# The live store is never written: every invocation runs from fixture
# copies with fixture BOARDS and a fixture TASKS_DEV_ROOT, and the suite
# reads the repository it lives in without writing into it (the
# before/after git status comparison pins that).

set -uo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"

source "$REPO_ROOT/tests/lib/harness.sh"

STORE_ROOT="${TASKS_STORE:-${TASKS_DEV_ROOT:-/home/khave/dev}/tasks}"
PATCH="$REPO_ROOT/docs/store-maintenance-retarget.patch"
# The bin/tasks carrier commit whose blob is the transferred baseline
# binary; bump only with a deliberate, reviewed CLI change.
BASELINE_REF="5009562"

# Assertion self-pin, branch-aware: the suite's LANDING_STATE branches
# assert different totals, so the pin is picked once the live store's
# landing state is resolved below, not statically at the head.
# Pre-landing: 3 prepared-patch-and-landing-state + 4 patch-application
# + 9 external-binary sweep + 5 clean round-trip + 2 inverted-control
# + 4 byte-equivalence + 1 close-out = 28. Landed: patch-application
# runs its 2 landed-shape checks and inverted-control its 1, so
# 3 + 2 + 9 + 5 + 1 + 4 + 1 = 25. Bump in the change that shifts it.

FIX="$(mktemp -d /tmp/at-maintenance.XXXXXX)"
trap 'rm -rf "$FIX"' EXIT

repo_dirty_before="$(git -C "$REPO_ROOT" status --porcelain)"

make_fixture_store() { # <dir-name> -> echoes <devroot>; a store with two
    # seeded slices and .lock claim state, the Makefile copied in. The
    # task files are created by the CLI's own new verb so the scaffold is
    # canonical by construction (hand-planted stubs would fail the
    # linter's required-section checks); the sweep re-renders over them.
    local name="$1" devroot store
    devroot="$FIX/$name-dev"
    store="$devroot/tasks"
    mkdir -p "$store/alpha/current" "$store/beta/current"
    env -u TASKS_DIR -u TASKS_TEST_CLOCK TASKS_DEV_ROOT="$devroot" \
        "$REPO_ROOT/bin/tasks" new --project alpha --name "Maint Alpha" >/dev/null
    env -u TASKS_DIR -u TASKS_TEST_CLOCK TASKS_DEV_ROOT="$devroot" \
        "$REPO_ROOT/bin/tasks" new --project beta --name "Maint Beta" >/dev/null
    : >"$store/alpha/.lock"
    : >"$store/.lock"
    cp "$STORE_ROOT/Makefile" "$store/Makefile"
    printf '%s\n' "$devroot"
}

store_make() { # <devroot> <extra-make-args...>; runs make from the fixture
    # store with the repo binary overriding TASKS_BIN
    local devroot="$1"
    shift
    (cd "$devroot/tasks" && env -u TASKS_DIR -u TASKS_TEST_CLOCK \
        TASKS_DEV_ROOT="$devroot" TASKS_BIN="$REPO_ROOT/bin/tasks" \
        make -s "$@")
}

section "prepared patch and store landing state"

if [ -f "$STORE_ROOT/Makefile" ]; then
    ok "the sibling store's Makefile is present at the resolved STORE_ROOT"
else
    bad "the sibling store's Makefile is missing at $STORE_ROOT (the fixed deployment geometry)"
fi
if [ -f "$PATCH" ]; then
    ok "the prepared retarget patch exists in the repository"
else
    bad "the prepared retarget patch is missing at $PATCH"
fi

mk_state="$(grep -E '^TASKS_BIN (:=|\?=)' "$STORE_ROOT/Makefile" || true)"
case "$mk_state" in
    "TASKS_BIN :="*)
        LANDING_STATE="pre"
        ok "the live store Makefile is pre-landing (TASKS_BIN hardwired)"
        ;;
    "TASKS_BIN ?="*)
        LANDING_STATE="landed"
        ok "the live store Makefile has the retarget landed (TASKS_BIN overridable)"
        ;;
    *)
        LANDING_STATE="unknown"
        bad "the live store Makefile's TASKS_BIN line is neither the pre-landing nor the landed shape: '$mk_state'"
        ;;
esac

# The branch-aware pin itself: unknown keeps it unset, because the
# landing-state bad above already fails the run and a count asserted
# against an unknown branch would only add a misleading second failure.
EXPECTED_ASSERTIONS=""
case "$LANDING_STATE" in
    pre) EXPECTED_ASSERTIONS=28 ;;
    landed) EXPECTED_ASSERTIONS=25 ;;
esac

section "the prepared patch applies to the live store Makefile"

if [ "$LANDING_STATE" = "pre" ]; then
    probe_store="$(make_fixture_store patch-probe)"
    if (cd "$probe_store/tasks" && git apply --check "$PATCH") 2>/dev/null; then
        ok "the prepared patch applies cleanly to the live store Makefile"
    else
        bad "the prepared patch no longer applies to the live store Makefile; regenerate docs/store-maintenance-retarget.patch"
    fi
    (cd "$probe_store/tasks" && git apply "$PATCH") >/dev/null 2>&1 \
        && ok "the patch application lands the overridable TASKS_BIN" \
        || bad "the patch application failed"
    grep -qF 'TASKS_BIN ?= $(HOME)/.local/bin/tasks' "$probe_store/tasks/Makefile" \
        && ok "the patched Makefile retargets the default to the deployed entry" \
        || bad "the patched Makefile's TASKS_BIN default is not the deployed entry"
    grep -qF 'SIBLING_ROOT ?= $(abspath $(CURDIR)/../agent-tools)' "$probe_store/tasks/Makefile" \
        && ok "the patched Makefile retargets the cross-check sibling to agent-tools" \
        || bad "the patched Makefile's SIBLING_ROOT is not the agent-tools sibling"
else
    grep -qF 'TASKS_BIN ?= $(HOME)/.local/bin/tasks' "$STORE_ROOT/Makefile" \
        && ok "the landed TASKS_BIN default matches the prepared change" \
        || bad "the landed TASKS_BIN default drifted from the prepared change"
    grep -qF 'SIBLING_ROOT ?= $(abspath $(CURDIR)/../agent-tools)' "$STORE_ROOT/Makefile" \
        && ok "the landed SIBLING_ROOT matches the prepared change" \
        || bad "the landed SIBLING_ROOT drifted from the prepared change"
fi

section "maintenance runs with the external binary"

devroot="$(make_fixture_store sweep)"
store="$devroot/tasks"
if [ "$LANDING_STATE" = "pre" ]; then
    (cd "$store" && git apply "$PATCH") >/dev/null 2>&1
fi
[ ! -d "$store/bin" ] \
    && ok "the fixture store carries no local binary (the external-binaries precondition)" \
    || bad "the fixture store carries a local bin/ directory"

store_make "$devroot" render-dashboards >/dev/null 2>&1; sweep_rc=$?
if [ "$sweep_rc" = "0" ]; then
    ok "make render-dashboards exits 0 with the repo binary overriding TASKS_BIN"
else
    bad "make render-dashboards failed with the external binary (rc $sweep_rc)"
fi
[ -f "$store/alpha/dashboard.md" ] && ok "the sweep rendered the alpha board" || bad "the alpha dashboard is missing"
[ -f "$store/beta/dashboard.md" ] && ok "the sweep rendered the beta board" || bad "the beta dashboard is missing"
assert_contains "the swept parent carries the per-project index" "$(cat "$store/dashboard.md")" "[alpha](alpha/dashboard.md)"
assert_contains "the swept parent carries both slices' links" "$(cat "$store/dashboard.md")" "[beta](beta/dashboard.md)"
store_make "$devroot" lint-boards >/dev/null 2>&1; lint_rc=$?
[ "$lint_rc" = "0" ] && ok "make lint-boards exits 0 over the clean fixture" || bad "make lint-boards failed (rc $lint_rc)"
store_make "$devroot" doctor-boards >/dev/null 2>&1; doctor_rc=$?
[ "$doctor_rc" = "0" ] && ok "make doctor-boards exits 0 over the fixture" || bad "make doctor-boards failed (rc $doctor_rc)"
store_make "$devroot" global-dashboard >/dev/null 2>&1; global_rc=$?
[ "$global_rc" = "0" ] && ok "make global-dashboard re-renders the parent alone" || bad "make global-dashboard failed (rc $global_rc)"

section "the clean round-trip keeps claim state"

store_make "$devroot" clean >/dev/null 2>&1; clean_rc=$?
[ "$clean_rc" = "0" ] && ok "make clean exits 0" || bad "make clean failed (rc $clean_rc)"
[ ! -f "$store/alpha/dashboard.md" ] && [ ! -f "$store/dashboard.md" ] \
    && ok "clean removed the derived dashboards" \
    || bad "clean left derived dashboards behind"
[ -f "$store/alpha/.lock" ] && [ -f "$store/.lock" ] \
    && ok "clean kept the .lock claim state" \
    || bad "clean removed the .lock claim state"
store_make "$devroot" >/dev/null 2>&1; regen_rc=$?
[ "$regen_rc" = "0" ] && ok "the default target regenerates the sweep" || bad "the default-target regeneration failed (rc $regen_rc)"
[ -f "$store/alpha/dashboard.md" ] && [ -f "$store/dashboard.md" ] \
    && ok "the round trip restores every derived dashboard" \
    || bad "the regeneration did not restore the dashboards"

section "the override is what enables the external binary"

if [ "$LANDING_STATE" = "pre" ]; then
    plain_devroot="$(make_fixture_store inverted)"
    plain_store="$plain_devroot/tasks"
    plain_rc=0
    plain_out="$((cd "$plain_store" && env -u TASKS_DIR -u TASKS_TEST_CLOCK \
        TASKS_DEV_ROOT="$plain_devroot" TASKS_BIN="$REPO_ROOT/bin/tasks" \
        make -s render-dashboards) 2>&1)" || plain_rc=$?
    if [ "$plain_rc" != "0" ]; then
        ok "the unpatched Makefile ignores the override and fails without a local binary"
    else
        bad "the unpatched Makefile somehow rendered with a missing local binary"
    fi
    assert_contains "the failed run reaches for the store-local binary (the := line ignored the override)" \
        "$plain_out" "$plain_store/bin/tasks"
else
    plain_devroot="$(make_fixture_store honor)"
    plain_rc=0
    (cd "$plain_devroot/tasks" && env -u TASKS_DIR -u TASKS_TEST_CLOCK \
        TASKS_DEV_ROOT="$plain_devroot" TASKS_BIN="$REPO_ROOT/bin/tasks" \
        make -s render-dashboards) >/dev/null 2>&1 || plain_rc=$?
    [ "$plain_rc" = "0" ] \
        && ok "the landed Makefile honors the TASKS_BIN override from the environment" \
        || bad "the landed Makefile ignored the TASKS_BIN override (rc $plain_rc)"
fi

section "byte-equivalence with the transferred baseline binary"

baseline="$FIX/baseline-tasks"
if git -C "$REPO_ROOT" cat-file blob "$BASELINE_REF:bin/tasks" >"$baseline" 2>/dev/null; then
    chmod +x "$baseline"
    [ -s "$baseline" ] && ok "the baseline binary extracted from the pinned carrier commit ($BASELINE_REF)" \
        || bad "the extracted baseline binary is empty"
else
    bad "the baseline blob at $BASELINE_REF:bin/tasks is unavailable; bump BASELINE_REF only with a deliberate CLI change"
fi
# One fixture store swept by both binaries: the repo binary renders the
# original, the cp -r copy is rendered by the baseline, and cmp is then a
# pure binary-equivalence proof over identical board content.
eq_devroot="$(make_fixture_store equiv)"
eq_store="$eq_devroot/tasks"
if [ "$LANDING_STATE" = "pre" ]; then
    (cd "$eq_store" && git apply "$PATCH") >/dev/null 2>&1
fi
base_devroot="$FIX/equiv-baseline-dev"
cp -r "$eq_devroot" "$base_devroot"
(cd "$eq_store" && env -u TASKS_DIR -u TASKS_TEST_CLOCK \
    TASKS_DEV_ROOT="$eq_devroot" TASKS_BIN="$REPO_ROOT/bin/tasks" \
    make -s render-dashboards) >/dev/null 2>&1
(cd "$base_devroot/tasks" && env -u TASKS_DIR -u TASKS_TEST_CLOCK \
    TASKS_DEV_ROOT="$base_devroot" TASKS_BIN="$baseline" \
    make -s render-dashboards) >/dev/null 2>&1
for board in alpha beta ""; do
    board_rel="${board:+$board/}dashboard.md"
    if cmp -s "$eq_store/$board_rel" "$base_devroot/tasks/$board_rel"; then
        ok "the ${board:-parent} dashboard is byte-identical under both binaries"
    else
        bad "the ${board:-parent} dashboard differs between the repo binary and the baseline"
    fi
done

section "close-out"

repo_dirty_after="$(git -C "$REPO_ROOT" status --porcelain)"
assert_eq "the suite leaves the repository untouched" "$repo_dirty_before" "$repo_dirty_after"

print_result
((fail == 0)) || exit 1
