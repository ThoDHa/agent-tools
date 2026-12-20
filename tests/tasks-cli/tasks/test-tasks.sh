#!/usr/bin/env bash
#
# Tests for the `tasks` board tool. Self-contained: builds a scratch .tasks/
# dir under a temp root, exercises each command, and asserts the derived
# dashboard, idempotency, atomic claiming, lane placement, and the
# canonical-root resolution guard.

set -uo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
TASKS_BIN="$REPO_ROOT/bin/tasks"

# The maintenance Makefile stays in the private store (its targets are
# store-side: the render sweep, the global dashboard, the clean sweep).
# The make-driven sections below run make from the store checkout against
# env-pinned fixture stores, so the live store tree is only ever read,
# never written. The default follows the CLI's own TASKS_DEV_ROOT
# semantics; TASKS_STORE overrides.
STORE_ROOT="${TASKS_STORE:-${TASKS_DEV_ROOT:-/home/khave/dev}/tasks}"

source "$REPO_ROOT/tests/tasks-cli/lib/harness.sh"
EXPECTED_ASSERTIONS=2211

refuse() { # label; rest is the command to attempt
	local label="$1"; shift
	if t "$@" </dev/null >/dev/null 2>&1; then bad "$label"; else ok "$label"; fi
}

# The battery owns the sidecar format (fixtures hand-write it), so a
# release's ABA token is read straight from the sidecar the way a real
# owner captures the token its claim printed. Releases always name it:
# a tokenless release is refused under the G15 narrowing.
gen_of() { sed -n 's/^generation //p' "$1.claim" | head -1; }

ROOT="$(mktemp -d)"
trap 'rm -rf "$ROOT"' EXIT
export TASKS_DIR="$ROOT/.tasks"
# Pin the CLI clock: backdating fixtures and stamp/close assertions read
# deterministic timestamps, and the set guard admits CLI-owned header
# fields only under this sanctioned test seam. TASKS_DIR above and the
# clock must stay exported together; the CLI's co-gate refuses a clock
# without an explicit TASKS_DIR.
export TASKS_TEST_CLOCK="2026-06-15 12:00"
DASH="$TASKS_DIR/dashboard.md"

t() { "$TASKS_BIN" "$@"; }

# The CLI's own leading-ID extractor, sourced once so suite assertions
# derive task IDs from created files exactly the way the CLI derives
# them (one definition, no drift between the two grammars).
source <(awk '/^task_id_of_basename\(\)/{f=1} f{print} f&&/^\}$/{exit}' "$TASKS_BIN")
id_of() { task_id_of_basename "${1##*/}"; }

# new_path: the created file path from a creation invocation. new prints
# two lines since the ID became system-assigned: the assigned task ID
# first (the caller's prose/dependency reference), the operational path
# second (what every verb takes). Captures take the path from line 2;
# assertions needing the assigned ID take it from line 1 via new_id, or
# derive it from the created file through id_of above.
new_path() {
	local out rc
	out="$(t new "$@")"; rc=$?
	((rc == 0)) || return "$rc"
	printf '%s\n' "$out" | sed -n '2p'
}
new_id() {
	local out rc
	out="$(t new "$@")"; rc=$?
	((rc == 0)) || return "$rc"
	printf '%s\n' "$out" | sed -n '1p'
}
# wrapped_path RUNNER args...: the created file path from a creation
# routed through one of the suite's env-scoped wrapper runners (the
# seam/clock helpers), taking stdout line 2 of that runner's output.
wrapped_path() {
	local runner="$1" out rc
	shift
	out="$("$runner" "$@")"; rc=$?
	((rc == 0)) || return "$rc"
	printf '%s\n' "$out" | sed -n '2p'
}

edit_stderr_of() { # rest is the edit invocation; echoes its stderr
	# edit consumes stdin even when refusing, so detach it
	t edit "$@" </dev/null 2>&1 >/dev/null || true
}

# The battery pins the CLI clock through TASKS_TEST_CLOCK (the sanctioned
# seam the set-guard section exercises), so assertions on CLI-refreshed
# timestamps compare against the pinned clock's date. The fallback keeps
# the same assertion meaningful when the battery runs unpinned.
clock_today() { printf '%s\n' "${TASKS_TEST_CLOCK%% *}"; }

section "init"
t init >/dev/null
[[ -d "$TASKS_DIR/current" && -d "$TASKS_DIR/archive" && -f "$DASH" ]] \
	&& ok "init scaffolds dirs and dashboard" || bad "init scaffolds dirs and dashboard"
board="$(cat "$DASH")"
for lane in "## Triage" "## Ready" "## In Progress" "## Blocked/Cancelled" "## Completed" "## Archive"; do
	assert_contains "board has lane $lane" "$board" "$lane"
done

section "init: idempotent on an existing board (G14 pin)"
# Running init on a live board must scaffold nothing away and rewrite
# nothing: both subdirs still exist, existing task files survive, and the
# derived dashboard comes back byte-identical (init only ever renders,
# and render is a pure function of the task files).
f_idem="$(new_path --name "Idempotent Init Target")"
idem_board="$(cat "$DASH")"
idem_out="$(t init)"
assert_eq "init on an existing board reports the same directory" "$TASKS_DIR" "$idem_out"
[[ -d "$TASKS_DIR/current" && -d "$TASKS_DIR/archive" ]] && ok "init keeps both subdirs" || bad "init keeps both subdirs"
[[ -f "$f_idem" ]] && ok "init leaves existing task files in place" || bad "init leaves existing task files in place"
assert_eq "init on an existing board leaves the dashboard byte-identical" "$idem_board" "$(cat "$DASH")"
rm -f "$f_idem"
t render >/dev/null

section "new"
f_ip="$(new_path --name "Refactor the Auth Flow" --status "In Progress" --priority High)"
f_tr="$(new_path --name "Add Rate Limiting" --priority Low)"
f_rd="$(new_path --name "Document Endpoints" --status Ready --priority Medium)"
[[ -f "$f_ip" && -f "$f_tr" && -f "$f_rd" ]] && ok "new creates task files" || bad "new creates task files"
assert_contains "new writes canonical header" "$(cat "$f_ip")" "**Owner:**"
assert_contains "new sets Priority" "$(cat "$f_ip")" "**Priority:** High"

section "new: auto-assigned ID output contract"
# Creation prints two lines: the assigned ID (the caller's prose and
# dependency reference), then the created file path (the operational
# handle every verb takes). The ID carries the uniform prefix derived
# from the board identity name; this battery's TASKS_DIR scratch board
# is named .tasks, whose basename sanitizes to TASKS. The scaffold's
# Objective line carries the assigned ID exactly as the retired
# explicit form wrote it.
an_out="$(t new --name "Auto Number Output Probe")"
an_id="$(sed -n '1p' <<<"$an_out")"
an_file="$(sed -n '2p' <<<"$an_out")"
[[ "$an_id" =~ ^TASKS-[0-9]+$ ]] && ok "creation prints the assigned ID as line 1" || bad "creation prints the assigned ID as line 1 (got [$an_id])"
assert_contains "the assigned ID carries the board-derived uniform prefix" "$an_id" "TASKS-"
[[ -f "$an_file" ]] && ok "creation prints the created file path as line 2" || bad "creation prints the created file path as line 2"
[[ "$an_file" == "$TASKS_DIR/current/"* ]] && ok "the created file lands under current/" || bad "the created file lands under current/"
[[ "$(basename "$an_file")" == "$an_id-20260615-1200-auto-number-output-probe.md" ]] \
	&& ok "the file name is <ID>-<stamp>-<slug>.md under the derived prefix" \
	|| bad "the file name is <ID>-<stamp>-<slug>.md under the derived prefix (got [$(basename "$an_file")])"
assert_contains "the scaffold Objective carries the assigned ID" "$(cat "$an_file")" "[$an_id] Auto Number Output Probe"
assert_eq "id_of derives the leading ID exactly as the CLI extractor does" "$an_id" "$(id_of "$an_file")"
rm -f "$an_file"
t render >/dev/null

section "new: prefix derivation shapes"
# The prefix is the board identity name uppercased and stripped to ASCII
# letters: a --project pin names its store slice (the slice name is the
# project name), a --dir/TASKS_DIR pin uses the board directory's
# basename, a .tasksrc or dev-walk resolution uses the slice it
# resolved, and non-letters (dashes, digits, dots, underscores) drop
# out. A name sanitizing to nothing refuses creation fail-closed.
der_root="$ROOT/derivation"
der_t() { # <cwd> <args...>: run the CLI from <cwd> under the scratch dev root (the pins unset together: the CLI refuses the clock without TASKS_DIR)
	local cwd="$1"; shift
	(cd "$cwd" && env -u TASKS_DIR -u TASKS_TEST_CLOCK TASKS_DEV_ROOT="$der_root/dev" "$TASKS_BIN" "$@")
}
mkdir -p "$der_root/dev/tasks/alpha/current" "$der_root/dev/tasks/alpha/archive" \
	"$der_root/dev/tasks/alpha-2/current" "$der_root/dev/tasks/alpha-2/archive" \
	"$der_root/dev/tasks/tech_3.0/current" "$der_root/dev/tasks/tech_3.0/archive" \
	"$der_root/dev/walkproj" "$der_root/cfgproj" "$der_root/plainname/current" "$der_root/plainname/archive"
der_a="$(der_t "$der_root" new --project alpha --name "Alpha Pinned Probe" | sed -n '1p')"
assert_eq "a --project pin derives the slice-name prefix and starts at 1" "ALPHA-1" "$der_a"
der_b="$(der_t "$der_root" new --project alpha-2 --name "Dash Digit Probe" | sed -n '1p')"
assert_eq "dashes and digits drop out of the derived prefix" "ALPHA-1" "$der_b"
der_c="$(der_t "$der_root" new --project tech_3.0 --name "Dots Underscores Probe" | sed -n '1p')"
assert_eq "dots and underscores drop out of the derived prefix" "TECH-1" "$der_c"
der_d="$(TASKS_DIR="$der_root/plainname" t new --name "Dir Basename Probe" | sed -n '1p')"
assert_eq "a --dir board derives its prefix from the directory basename" "PLAINNAME-1" "$der_d"
mkdir -p "$der_root/dev/tasks/walkproj/current" "$der_root/dev/tasks/walkproj/archive"
der_e="$(der_t "$der_root/dev/walkproj" new --name "Dev Walk Probe" | sed -n '1p')"
assert_eq "a dev-walk-resolved slice derives its prefix from the slice name" "WALKPROJ-1" "$der_e"
printf 'project: cfgslice\n' > "$der_root/cfgproj/.tasksrc"
mkdir -p "$der_root/dev/tasks/cfgslice/current" "$der_root/dev/tasks/cfgslice/archive"
der_f="$(der_t "$der_root/cfgproj" new --name "Config Resolved Probe" | sed -n '1p')"
assert_eq "a .tasksrc-resolved slice derives its prefix from the slice name" "CFGSLICE-1" "$der_f"
mkdir -p "$der_root/123/current"
if TASKS_DIR="$der_root/123" t new --name "No Letters Probe" </dev/null >/dev/null 2>&1; then
	bad "a board name sanitizing to no letters refuses creation"
else
	ok "a board name sanitizing to no letters refuses creation"
fi
der_err="$(TASKS_DIR="$der_root/123" t new --name "No Letters Probe" 2>&1 >/dev/null || true)"
assert_contains "the empty-derivation refusal names the board" "$der_err" "cannot derive a task ID prefix from board $der_root/123"
assert_contains "the empty-derivation refusal names the empty derivation" "$der_err" "carries no letters"
assert_eq "the refused creation left no file behind" "0" "$(ls "$der_root/123/current" | wc -l)"

section "new: allocation scan"
# The number is max-plus-one over the per-prefix sequence read from the
# board files, current/ and archive/ alike, computed under the board
# lock: archived files hold their numbers, a grandfathered hierarchical
# ID contributes its first segment, and topical prefixes on the same
# board do not perturb the derived-prefix scan.
alloc_dir="$ROOT/alloc-board"
mkdir -p "$alloc_dir/current" "$alloc_dir/archive"
alloc_t() { TASKS_DIR="$alloc_dir" t "$@"; }
assert_eq "a fresh board allocates 1" "ALLOCBOARD-1" "$(alloc_t new --name "Alloc First" | sed -n '1p')"
assert_eq "the second creation takes max-plus-one" "ALLOCBOARD-2" "$(alloc_t new --name "Alloc Second" | sed -n '1p')"
alloc_moved="$(ls "$alloc_dir/current/"ALLOCBOARD-1-*.md)"
mv "$alloc_moved" "$alloc_dir/archive/"
alloc_t render >/dev/null
assert_eq "an archived file holds its number against reuse" "ALLOCBOARD-3" "$(alloc_t new --name "Alloc After Archive" | sed -n '1p')"
printf '# Task: Grand hierarchical\n\n**Created:** 2026-01-01 09:00\n**Status:** Completed\n**Priority:** Low\n**Updated:** 2026-01-01 09:00\n\n## Objective\n' \
	> "$alloc_dir/archive/ALLOCBOARD-1-7-20260101-0900-grand-hierarchical.md"
printf '# Task: Topical fixture\n\n**Created:** 2026-01-01 09:00\n**Status:** Ready\n**Priority:** Low\n**Updated:** 2026-01-01 09:00\n\n## Objective\n' \
	> "$alloc_dir/current/DASH-99-20260101-0900-topical-fixture.md"
alloc_t render >/dev/null
assert_eq "a grandfathered hierarchical ID contributes its first segment" "ALLOCBOARD-4" "$(alloc_t new --name "Alloc After Grand" | sed -n '1p')"
printf '# Task: Grand hierarchical over max\n\n**Created:** 2026-01-01 09:00\n**Status:** Completed\n**Priority:** Low\n**Updated:** 2026-01-01 09:00\n\n## Objective\n' \
	> "$alloc_dir/current/ALLOCBOARD-9-7-20260101-0900-grand-over-max.md"
alloc_t render >/dev/null
assert_eq "a hierarchical first segment above the running max pushes the allocation past it" "ALLOCBOARD-10" "$(alloc_t new --name "Alloc After Over-Max Grand" | sed -n '1p')"
assert_eq "a topical prefix does not perturb the derived-prefix scan" "ALLOCBOARD-11" "$(alloc_t new --name "Alloc After Topical" | sed -n '1p')"

section "new: concurrent creation serializes"
# Parallel creators serialize on the board lock the creation span
# holds: N concurrent invocations mint N distinct contiguous IDs, one
# file each, and the per-creator renders leave a consistent dashboard.
# The lock-hold seam widens the lock window so the serialization is
# proved, not won by scheduler luck (the joint-close pins' pattern).
conc_dir="$ROOT/conc-new-board"
conc_new_dir="$ROOT/conc-new-out"
mkdir -p "$conc_dir/current" "$conc_dir/archive" "$conc_new_dir"
concfail_new=0
conc_new_pids=()
for i in 1 2 3 4 5 6; do
	( TASKS_DIR="$conc_dir" TASKS_TEST_LOCK_HOLD_MS=300 t new --name "Concurrency Racer $i" >"$conc_new_dir/out.$i" 2>&1 ) &
	conc_new_pids+=("$!")
done
for conc_pid in "${conc_new_pids[@]}"; do wait "$conc_pid" || concfail_new=$((concfail_new + 1)); done
assert_eq "every concurrent creator exited 0" "0" "$concfail_new"
conc_ids="$(for i in 1 2 3 4 5 6; do sed -n '1p' "$conc_new_dir/out.$i"; done | LC_ALL=C sort)"
assert_eq "six creators mint six distinct IDs" "6" "$(printf '%s\n' "$conc_ids" | sort -u | wc -l)"
assert_eq "the six IDs are contiguous from 1" "$(printf 'CONCNEWBOARD-%s\n' 1 2 3 4 5 6)" "$conc_ids"
assert_eq "one file per creator landed" "6" "$(ls "$conc_dir/current" | grep -c '^CONCNEWBOARD-[0-9]*-')"
assert_eq "the serialized renders leave a consistent dashboard" "6" "$(grep -c 'Concurrency Racer' "$conc_dir/dashboard.md")"

section "new: --id and --force removal refusals"
# The ID is not part of the creation contract: --id and --force are
# recognized and refused with the removal message ahead of every other
# validation, and nothing is created. The usage text documents the new
# contract, not the retired flag.
rm_before="$(ls "$TASKS_DIR/current" | wc -l)"
newid_err="$(t new --id TASKS-98 --name "Refused Id Probe" 2>&1 >/dev/null || true)"
refuse "new refuses a valued --id" new --id TASKS-98 --name "Refused Id Probe"
assert_contains "the --id refusal names the removal" "$newid_err" "new: --id is removed"
assert_contains "the --id refusal states the auto-assignment contract" "$newid_err" "the task ID is assigned from the project"
refuse "new refuses the --id= form" new --id=TASKS-98 --name "Refused Id Probe"
refuse "new refuses --force" new --force --name "Refused Force Probe"
newforce_err="$(t new --force --name "Refused Force Probe" 2>&1 >/dev/null || true)"
assert_contains "the --force refusal names the removal" "$newforce_err" "new: --force is removed"
refuse "new refuses the --force= form" new --force=1 --name "Refused Force Probe"
newforce_eq_err="$(t new --force=1 --name "Refused Force Probe" 2>&1 >/dev/null || true)"
assert_contains "the --force= refusal names the removal" "$newforce_eq_err" "new: --force is removed"
assert_eq "the refused creations left no files behind" "$rm_before" "$(ls "$TASKS_DIR/current" | wc -l)"
assert_not_contains "the usage no longer documents new --id" "$(t help)" "new --id"
assert_contains "the usage names the assigned-ID contract" "$(t help)" "The task ID is assigned from the board"

section "new: grandfathered IDs resolve on a mixed board"
# Boards carry topical prefixes and grandfathered hierarchical IDs
# indefinitely (no migration renames): every read and write verb keeps
# resolving them on a board that also carries auto-assigned tasks, and
# creation mints only the flat uniform shape.
grand_store="$ROOT/grand-store"
grand_dir="$grand_store/tasks/grand-board"
mkdir -p "$grand_dir/current" "$grand_dir/archive"
printf '# Task: Topical Resident\n\n**Created:** 2026-06-01 09:00\n**Status:** Completed\n**Priority:** Low\n**Updated:** 2026-06-01 09:00\n\n## Objective\n' \
	> "$grand_dir/current/LRU-4-20260601-0900-topical-resident.md"
printf '# Task: Hierarchical Resident\n\n**Created:** 2026-06-01 09:00\n**Status:** Ready\n**Priority:** Low\n**Updated:** 2026-06-01 09:00\n\n## Objective\n\n## Success Criteria\n\n- [x] TODO\n' \
	> "$grand_dir/current/ORCH-4-6-8-20260601-0900-hierarchical-resident.md"
grand_t() { TASKS_DIR="$grand_dir" TASKS_DEV_ROOT="$grand_store" t "$@"; }
grand_auto="$(TASKS_DIR="$grand_dir" new_path --name "Mixed Board Auto Task")"
grand_topical="$grand_dir/current/LRU-4-20260601-0900-topical-resident.md"
grand_hier="$grand_dir/current/ORCH-4-6-8-20260601-0900-hierarchical-resident.md"
assert_contains "show resolves a grandfathered topical ID" "$(grand_t show "$(basename "$grand_topical")" --raw)" "# Task: Topical Resident"
grand_t claim "$(basename "$grand_topical")" --owner grand-claimer >/dev/null
assert_contains "claim owns a grandfathered topical file" "$(grep -oP '^\*\*Owner:\*\*\s+\K.*' "$grand_topical")" "grand-claimer"
grand_t release "$(basename "$grand_topical")" --generation "$(gen_of "$grand_topical")" >/dev/null
[[ -e "$grand_topical.claim" ]] && bad "release clears a grandfathered topical claim" || ok "release clears a grandfathered topical claim"
grand_t set "$grand_hier" Priority=High >/dev/null
assert_contains "set writes a grandfathered hierarchical file" "$(grep -oP '^\*\*Priority:\*\*\s+\K.*' "$grand_hier")" "High"
grand_t edit "$grand_topical" --section Objective --append <<<"- topical edit probe" >/dev/null
assert_contains "edit appends a grandfathered topical file" "$(cat "$grand_topical")" "topical edit probe"
grand_t log "$grand_hier" --from grand "hierarchical log probe" >/dev/null
assert_contains "log appends a grandfathered hierarchical file" "$(cat "$grand_hier")" "grand: hierarchical log probe"
grand_report="$(printf 'grandfathered report body\n' | grand_t report "$grand_hier" --slug grand-probe --from grand-claimer --digest "grandfathered deposit")"
assert_eq "report deposits against a grandfathered hierarchical file" \
	"$grand_dir/reports/$(basename "$grand_hier")/01-grand-probe.md" "$grand_report"
[[ -f "$grand_report" ]] && ok "the grandfathered report deposit lands" || bad "the grandfathered report deposit lands"
grand_t link "$(basename "$grand_topical")" "grand-board/$(id_of "$grand_hier")" >/dev/null
assert_eq "link writes a grandfathered declarer's Linked field" "grand-board/ORCH-4-6-8" \
	"$(grep -oP '^\*\*Linked:\*\*\s+\K.*' "$grand_topical")"
assert_eq "link writes the grandfathered target's Linked field back" "grand-board/LRU-4" \
	"$(grep -oP '^\*\*Linked:\*\*\s+\K.*' "$grand_hier")"
TASKS_TEST_CLOCK="2026-06-16 08:00" grand_t close "$grand_hier" >/dev/null
assert_eq "close completes a grandfathered hierarchical file" "Completed" "$(grep -oP '^\*\*Status:\*\*\s+\K.*' "$grand_hier")"
grand_t archive "$grand_topical" >/dev/null
[[ -f "$grand_dir/archive/$(basename "$grand_topical")" ]] && ok "archive moves a grandfathered topical file" || bad "archive moves a grandfathered topical file"
assert_contains "the mixed board renders the auto-assigned task" "$(cat "$grand_dir/dashboard.md")" "Mixed Board Auto Task"
assert_eq "creation on a grandfathered board continues the derived sequence" "GRANDBOARD-2" "$(grand_t new --name "Mixed Board Second" | sed -n '1p')"

section "new: flat-ID dependency closure gate"
# The child-creation flow needs no CLI surface: a child is created by
# plain new, and the parent's dependency surfaces cite the child's
# auto-assigned flat ID; the closure gate blocks until the child is
# terminal, on the section and declaration-line surface classes, with
# no hierarchical ID grammar anywhere.
dep_dir="$ROOT/dep-board"
mkdir -p "$dep_dir/current" "$dep_dir/archive"
dep_t() { TASKS_DIR="$dep_dir" t "$@"; }
dep_parent="$(TASKS_DIR="$dep_dir" new_path --name "Flat Gate Parent" --status Ready)"
dep_child="$(TASKS_DIR="$dep_dir" new_path --name "Flat Gate Child" --status Ready)"
dep_child_id="$(id_of "$dep_child")"
[[ -f "$dep_parent" && -f "$dep_child" ]] && ok "parent and child created through plain new" || bad "parent and child created through plain new"
[[ "$dep_child_id" =~ ^DEPBOARD-[0-9]+$ ]] && ok "the child's assigned ID is flat" || bad "the child's assigned ID is flat (got [$dep_child_id])"
dep_t edit "$dep_parent" --section Dependencies --append <<<"- $dep_child_id" >/dev/null
assert_contains "the parent's Dependencies section names the child's flat ID" "$(dep_t show "$dep_parent" --section Dependencies)" "$dep_child_id"
if dep_t close "$dep_parent" </dev/null >/dev/null 2>&1; then
	bad "an open flat-ID child blocks the parent's close"
else
	ok "an open flat-ID child blocks the parent's close"
fi
dep_err="$(dep_t close "$dep_parent" 2>&1 >/dev/null || true)"
assert_contains "the block refusal names the child's flat ID" "$dep_err" "$dep_child_id"
sed -i 's/^- \[ \] TODO$/- [x] TODO/' "$dep_parent"
sed -i 's/^- \[ \] TODO$/- [x] TODO/' "$dep_child"
TASKS_TEST_CLOCK="2026-06-16 09:00" dep_t close "$dep_child" >/dev/null
assert_eq "the child closes clean through its own close" "Completed" "$(grep -oP '^\*\*Status:\*\*\s+\K.*' "$dep_child")"
TASKS_TEST_CLOCK="2026-06-16 09:30" dep_t close "$dep_parent" >/dev/null
assert_eq "the terminal child unlocks the parent's close" "Completed" "$(grep -oP '^\*\*Status:\*\*\s+\K.*' "$dep_parent")"
dep_parent2="$(TASKS_DIR="$dep_dir" new_path --name "Flat Gate Decl Parent" --status Ready)"
dep_child2="$(TASKS_DIR="$dep_dir" new_path --name "Flat Gate Decl Child" --status Ready)"
dep_child2_id="$(id_of "$dep_child2")"
dep_t edit "$dep_parent2" --section Objective --append <<<"**Child tasks:** $dep_child2_id" >/dev/null
if dep_t close "$dep_parent2" </dev/null >/dev/null 2>&1; then
	bad "a declared flat-ID child blocks through the declaration line"
else
	ok "a declared flat-ID child blocks through the declaration line"
fi
sed -i 's/^- \[ \] TODO$/- [x] TODO/' "$dep_child2"
sed -i 's/^- \[ \] TODO$/- [x] TODO/' "$dep_parent2"
TASKS_TEST_CLOCK="2026-06-16 10:00" dep_t close "$dep_child2" >/dev/null
TASKS_TEST_CLOCK="2026-06-16 10:30" dep_t close "$dep_parent2" >/dev/null
assert_eq "the terminal declared child unlocks the declaration-line parent" "Completed" "$(grep -oP '^\*\*Status:\*\*\s+\K.*' "$dep_parent2")"

section "set (progress + updated)"
t set "$f_ip" Progress=45% >/dev/null
assert_contains "set writes Progress" "$(header=$(awk '/^## /{exit}{print}' "$f_ip"); echo "$header")" "**Progress:** 45%"
# Updated auto-refreshes and no duplicate Owner line appears
owner_lines="$(grep -c '^\*\*Owner:\*\*' "$f_ip")"
assert_eq "no duplicate Owner line after set" "1" "$owner_lines"

section "lane placement"
board="$(cat "$DASH")"
# In Progress row carries the percentage and priority
ip_row="$(grep -F 'Refactor the Auth Flow' <<<"$board")"
assert_contains "In Progress row shows 45%" "$ip_row" "45%"
assert_contains "In Progress row links into current/" "$ip_row" "(./current/"
# Triage and Ready placement
assert_contains "Triage lane lists API-2 task" "$(awk '/^## Triage/{f=1} /^## Ready/{f=0} f' <<<"$board")" "Add Rate Limiting"
assert_contains "Ready lane lists API-3 task" "$(awk '/^## Ready/{f=1} /^## In Progress/{f=0} f' <<<"$board")" "Document Endpoints"

section "created column"
assert_contains "new writes a canonical Created field" "$(cat "$f_tr")" "**Created:**"
assert_contains "Triage header carries a Created column" "$board" "| Task | Priority | Created | Updated |"
assert_contains "Ready header carries a Created column" "$board" "| Task | Priority | Created | Updated |"
assert_contains "Blocked/Cancelled header carries a Created column" "$board" "| Task | Status | Created | Updated |"
tr_created="$(grep -oP '^\*\*Created:\*\*\s+\K.*' "$f_tr")"
assert_contains "Triage row shows the task's Created timestamp" "$(grep -F 'Add Rate Limiting' <<<"$board")" "$tr_created"
# A task file predating the canonical field still renders its real creation date
legacy="$TASKS_DIR/current/20240101-0900-legacy-created-line.md"
cat >"$legacy" <<'EOF'
# Task: Legacy Created Line

*Created: 2024-01-01 09:00*
**Status:** Triage
**Priority:** Low
**Updated:** 2024-01-01 09:30

## Objective
EOF
t render >/dev/null
assert_contains "legacy *Created:* line still yields a date" "$(grep -F 'Legacy Created Line' "$DASH")" "2024-01-01 09:00"
# A task file with no creation timestamp at all falls back to N/A
undated="$TASKS_DIR/current/20240101-1000-undated-task.md"
cat >"$undated" <<'EOF'
# Task: Undated Task

**Status:** Triage
**Priority:** Low
**Updated:** 2024-01-01 10:00

## Objective
EOF
t render >/dev/null
assert_contains "missing creation timestamp renders N/A" "$(grep -F 'Undated Task' "$DASH")" "| N/A |"
rm -f "$legacy" "$undated"
t render >/dev/null
board="$(cat "$DASH")"

section "idempotent render"
before="$(cat "$DASH")"
t render >/dev/null
after="$(cat "$DASH")"
assert_eq "render is byte-identical on no change" "$before" "$after"

section "Last updated is derived (newest Updated), not wall-clock"
newest_updated="$(grep -hoP '^\*\*Updated:\*\*\s+\K.*' "$TASKS_DIR"/current/*.md | LC_ALL=C sort | tail -1)"
last_line="$(grep -oP '^\*Last updated: \K.*(?=\*)' "$DASH")"
assert_eq "Last updated equals newest task Updated" "$newest_updated" "$last_line"

section "atomic claim (concurrent race, exactly one winner)"
outdir="$(mktemp -d)"
for i in 1 2 3 4 5; do
	( t claim "$f_tr" --owner "sess-$i" >"$outdir/$i.out" 2>&1; echo $? >"$outdir/$i.code" ) &
done
wait
winners=0; losers=0
for i in 1 2 3 4 5; do
	code="$(cat "$outdir/$i.code")"
	if [[ "$code" == "0" ]]; then winners=$((winners + 1)); else losers=$((losers + 1)); fi
done
assert_eq "exactly one claimer wins" "1" "$winners"
assert_eq "the other four lose" "4" "$losers"
[[ -f "$f_tr.claim" ]] && ok "claim sidecar exists" || bad "claim sidecar exists"
claimed_owner="$(grep -oP '^\*\*Owner:\*\*\s+\K.*' "$f_tr")"
assert_contains "Owner field set to the winning session" "$claimed_owner" "sess-"
rm -rf "$outdir"

section "double claim rejected"
refuse "second claim rejected" claim "$f_tr" --owner "intruder"

section "release clears claim and owner"
# The release runs as the winning race session: a claim release is the
# owner's op (foreign release is refused under the G15 narrowing), and
# the token the claim minted is required.
TASKS_SESSION="$claimed_owner" t release "$f_tr" --generation "$(gen_of "$f_tr")" >/dev/null
[[ ! -f "$f_tr.claim" ]] && ok "sidecar removed on release" || bad "sidecar removed on release"
owner_after="$(grep -oP '^\*\*Owner:\*\*\s+\K.*' "$f_tr" || true)"
assert_eq "Owner cleared on release" "" "${owner_after:-}"
assert_eq "release leaves the Owner field present and empty" "1" \
	"$(grep -c '^\*\*Owner:\*\*$' "$f_tr")"

section "release: tokenless foreign release refused, tokened release completes cross-process (G15 rule)"
# BEHAVIOR CHANGE (documented, ORCH-4-4-4, narrowed by TASKS-2): the old
# G15 pin "any session may release a foreign claim" stays narrowed under
# generation-token claims on all three release arms (release, close,
# terminal set): a tokenless release is refused even for the recorded
# owner, because the replayed identity (hostname-pid reuse, a duplicated
# TASKS_SESSION) is exactly the bypass the guard exists to close, and a
# foreign tokenless release is refused outright; a lost token routes
# through manager reclaim. The identity-only unlock stays closed. The
# matching-token cell is the sanctioned cross-process completion instead
# of the old even-with-token refusal: a presented --generation equal to
# the sidecar's current generation satisfies the ownership step on every
# arm, because the CSPRNG token printed only to the claimer is strictly
# stronger evidence than the replayable identity string; the ABA order is
# unchanged (a stale token still dies first). Per-process harness callers
# (one fresh pid per invocation) reclaim to a stable id, then complete
# the release or close cross-process with the token, no sidecar surgery.
# This section is the updated pin; the behavior-change record rides the
# same landing (child Work Log + report) per the protocol's
# behavior-change rule.
f_xo="$(new_path --name "Cross Owner Release Target")"
t claim "$f_xo" --owner session-alice >/dev/null
assert_contains "claim sets the owning session" "$(grep -oP '^\*\*Owner:\*\*\s+\K.*' "$f_xo")" "session-alice"
xo_err_file="$ROOT/xo-release-err.txt"
refuse "a foreign session's release is refused" release "$f_xo"
TASKS_SESSION=session-bob t release "$f_xo" 2>"$xo_err_file" && xo_rc=0 || xo_rc=$?
assert_eq "a foreign session's release exits nonzero" "1" "$xo_rc"
xo_err="$(cat "$xo_err_file")"
assert_contains "the foreign refusal names the recorded owner" "$xo_err" "session-alice"
assert_contains "the foreign refusal names the caller session" "$xo_err" "session-bob"
assert_contains "the foreign refusal routes recovery to the manager surface" "$xo_err" "reclaim"
[[ -f "$f_xo.claim" ]] && ok "a refused foreign release leaves the sidecar intact" || bad "a refused foreign release leaves the sidecar intact"
assert_contains "a refused foreign release leaves Owner set" "$(grep -oP '^\*\*Owner:\*\*\s+\K.*' "$f_xo")" "session-alice"
# The flip (TASKS-2): a foreign session presenting the claim's current
# generation token completes the release cross-process. This is the
# per-process harness path: reclaim --owner <stable-id> re-issues the
# claim, then a session matching neither the original claimer nor the
# reclaimed owner drops it holding only the token - the quote-2 repro,
# where even after reclaim a fresh-pid caller's session_id() matches
# nothing and the token is the sole evidence it holds.
f_xok="$(new_path --name "Tokened Foreign Release Target")"
TASKS_SESSION=session-alice t claim "$f_xok" >/dev/null
TASKS_SESSION=manager t reclaim "$f_xok" --owner session-bob >/dev/null
xok_err_file="$ROOT/xok-release-err.txt"
TASKS_SESSION=session-carol t release "$f_xok" --generation "$(gen_of "$f_xok")" >/dev/null 2>"$xok_err_file"; xok_rc=$?
assert_eq "a foreign session's tokened release exits zero" "0" "$xok_rc"
assert_not_contains "the tokened cross-process release emits no foreign refusal" "$(cat "$xok_err_file")" "foreign release is refused"
[[ ! -f "$f_xok.claim" ]] && ok "the tokened cross-process release drops the sidecar" || bad "the tokened cross-process release drops the sidecar"
owner_xok="$(grep -oP '^\*\*Owner:\*\*\s+\K.*' "$f_xok" || true)"
assert_eq "the tokened cross-process release clears Owner" "" "${owner_xok:-}"
xo2_err_file="$ROOT/xo2-release-err.txt"
TASKS_SESSION=session-alice t release "$f_xo" 2>"$xo2_err_file" && xo2_rc=0 || xo2_rc=$?
assert_eq "a tokenless release is refused even for the recorded owner" "1" "$xo2_rc"
xo2_err="$(cat "$xo2_err_file")"
assert_contains "the tokenless refusal names the replay hole it closes" "$xo2_err" "identity strings replay"
assert_contains "the tokenless refusal routes a lost token to reclaim" "$xo2_err" "tasks reclaim"
[[ -f "$f_xo.claim" ]] && ok "the tokenless refusal leaves the sidecar intact" || bad "the tokenless refusal leaves the sidecar intact"
TASKS_SESSION=session-alice t release "$f_xo" --generation "$(gen_of "$f_xo")" >/dev/null
[[ ! -f "$f_xo.claim" ]] && ok "the owner's own tokened release removes the sidecar" || bad "the owner's own tokened release removes the sidecar"
owner_cross="$(grep -oP '^\*\*Owner:\*\*\s+\K.*' "$f_xo" || true)"
assert_eq "the owner's own release clears Owner" "" "${owner_cross:-}"
rm -f "$f_xo" "$f_xok" "$xo_err_file" "$xok_err_file"
t render >/dev/null

section "ABA guard: a stale generation's late release cannot drop a successor's claim"
# The interleaving, run end to end: A claims (generation 1); the manager
# reclaims to B (generation 2); A wakes and releases late. Session identity
# strings can replay (hostname-pid reuse, duplicated TASKS_SESSION), so the
# generation decides: the stale token is refused even under the successor's
# identity, the successor's claim survives intact, and the successor's own
# correct-token release succeeds.
f_aba="$(new_path --name "ABA Guard Target")"
TASKS_SESSION=session-aba t claim "$f_aba" >/dev/null
gen1="$(sed -n 's/^generation //p' "$f_aba.claim")"
[[ "$gen1" =~ ^[0-9a-f]{16}$ ]] && ok "claim sidecar carries a generation token" || bad "claim sidecar carries a generation token"
TASKS_SESSION=manager t reclaim "$f_aba" --owner session-successor >/dev/null
gen2="$(sed -n 's/^generation //p' "$f_aba.claim")"
[[ -n "$gen2" && "$gen2" != "$gen1" ]] && ok "reclaim reissues the generation" || bad "reclaim reissues the generation"
aba_err="$(TASKS_SESSION=session-successor t release "$f_aba" --generation "$gen1" 2>&1 >/dev/null || true)"
[[ -f "$f_aba.claim" ]] && ok "the stale generation's late release leaves the sidecar intact" || bad "the stale generation's late release leaves the sidecar intact"
assert_contains "the stale generation's late release is refused" "$aba_err" "generation mismatch"
assert_contains "the surviving claim still names the successor" "$(grep -oP '^\*\*Owner:\*\*\s+\K.*' "$f_aba")" "session-successor"
aba_err2="$(TASKS_SESSION=session-aba t release "$f_aba" --generation "$gen1" 2>&1 >/dev/null || true)"
[[ -f "$f_aba.claim" ]] && ok "the stale holder under its own identity is refused too" || bad "the stale holder under its own identity is refused too"
assert_contains "the stale holder's stale token trips the ABA guard first" "$aba_err2" "generation mismatch"
TASKS_SESSION=session-successor t release "$f_aba" --generation "$gen2" >/dev/null
[[ ! -f "$f_aba.claim" ]] && ok "the successor's correct-generation release succeeds" || bad "the successor's correct-generation release succeeds"
owner_aba="$(grep -oP '^\*\*Owner:\*\*\s+\K.*' "$f_aba" || true)"
assert_eq "the successor's release clears Owner" "" "${owner_aba:-}"
rm -f "$f_aba"

# The previously-unguarded interleaving (the review's falsifiable case):
# the reclaim's --owner reissues the claim to the SAME identity the stale
# holder replays, and a tokenless release under that identity must refuse
# - before the token requirement, it deleted the successor's claim with
# no token at all.
f_aba2="$(new_path --name "ABA Unguarded Interleaving")"
TASKS_SESSION=session-replayed t claim "$f_aba2" >/dev/null
TASKS_SESSION=manager t reclaim "$f_aba2" --owner session-replayed >/dev/null
gen_reissued="$(gen_of "$f_aba2")"
[[ -n "$gen_reissued" ]] && ok "the same-owner reclaim reissued a generation" || bad "the same-owner reclaim reissued a generation"
red_err="$(TASKS_SESSION=session-replayed t release "$f_aba2" 2>&1 >/dev/null || true)"
[[ -f "$f_aba2.claim" ]] && ok "a tokenless release under a replayed identity leaves the sidecar intact" || bad "a tokenless release under a replayed identity leaves the sidecar intact"
assert_contains "the replayed identity's tokenless release is refused" "$red_err" "--generation"
assert_contains "the surviving claim still carries the reissued generation" "$(gen_of "$f_aba2")" "$gen_reissued"
assert_contains "the surviving claim still names the owner" "$(sed -n '1p' "$f_aba2.claim")" "session-replayed"
TASKS_SESSION=session-replayed t release "$f_aba2" --generation "$gen_reissued" >/dev/null
[[ ! -f "$f_aba2.claim" ]] && ok "the replayed owner releases with the reissued token" || bad "the replayed owner releases with the reissued token"
rm -f "$f_aba2"
t render >/dev/null

# The same identity-replay interleaving through the closure arm: the
# reclaim reissues to the identity the stale holder replays, and the
# stale holder's close must refuse exactly as its release does - a
# tokenless close under the replayed identity refuses with the
# token-required message, a stale token presented from a foreign
# identity trips the mismatch guard before the ownership verdict, and
# only the reissued token closes, dropping the successor's claim.
f_aba3="$(new_path --name "ABA Close Interleaving")"
sed -i 's/^- \[ \] TODO$/- [x] TODO/' "$f_aba3"
TASKS_SESSION=session-closeplay t claim "$f_aba3" >/dev/null
gen_close1="$(gen_of "$f_aba3")"
TASKS_SESSION=manager t reclaim "$f_aba3" --owner session-closeplay >/dev/null
gen_close2="$(gen_of "$f_aba3")"
[[ -n "$gen_close2" && "$gen_close2" != "$gen_close1" ]] && ok "the same-owner reclaim reissued the closure target's generation" || bad "the same-owner reclaim reissued the closure target's generation"
red_close_err="$(TASKS_SESSION=session-closeplay t close "$f_aba3" 2>&1 >/dev/null || true)"
[[ -f "$f_aba3.claim" ]] && ok "a tokenless close under a replayed identity leaves the sidecar intact" || bad "a tokenless close under a replayed identity leaves the sidecar intact"
assert_contains "the replayed identity's tokenless close is refused" "$red_close_err" "--generation"
assert_contains "the tokenless close refusal routes a lost token to reclaim" "$red_close_err" "tasks reclaim"
assert_contains "the refused close leaves the status open" "$(grep -oP '^\*\*Status:\*\*\s+\K.*' "$f_aba3")" "Triage"
stale_close_err="$(TASKS_SESSION=session-closeforeign t close "$f_aba3" --generation "$gen_close1" 2>&1 >/dev/null || true)"
assert_contains "a stale token trips the mismatch guard on close before the ownership verdict" "$stale_close_err" "generation mismatch"
[[ -f "$f_aba3.claim" ]] && ok "the mismatch-refused close keeps the sidecar too" || bad "the mismatch-refused close keeps the sidecar too"
TASKS_SESSION=session-closeplay t close "$f_aba3" --generation "$gen_close2" >/dev/null
[[ ! -f "$f_aba3.claim" ]] && ok "the successor's properly-tokened close proceeds" || bad "the successor's properly-tokened close proceeds"
assert_contains "the tokened close lands the closure" "$(grep -oP '^\*\*Status:\*\*\s+\K.*' "$f_aba3")" "Completed"
rm -f "$f_aba3"
t render >/dev/null

# The G15 narrowing on the closure arm: a foreign tokenless close on a
# fresh claim refuses and routes to reclaim, mirroring the release verb;
# the owner's own close releases its claim with the closure by
# presenting the claim's token, and a foreign session holding the
# current token completes the close cross-process (the TASKS-2 flip),
# the quote-3 recovery flow without sidecar surgery.
f_fc="$(new_path --name "Foreign Close Target")"
sed -i 's/^- \[ \] TODO$/- [x] TODO/' "$f_fc"
t claim "$f_fc" --owner session-holder >/dev/null
fc_err="$(TASKS_SESSION=session-foreign t close "$f_fc" 2>&1 >/dev/null || true)"
[[ -f "$f_fc.claim" ]] && ok "a foreign close on a fresh claim leaves the sidecar intact" || bad "a foreign close on a fresh claim leaves the sidecar intact"
if TASKS_SESSION=session-foreign t close "$f_fc" >/dev/null 2>&1; then bad "a foreign close on a fresh claim is refused"; else ok "a foreign close on a fresh claim is refused"; fi
assert_contains "the foreign close refusal names the recorded owner" "$fc_err" "session-holder"
assert_contains "the foreign close refusal names the caller session" "$fc_err" "session-foreign"
assert_contains "the foreign close refusal routes recovery to reclaim" "$fc_err" "reclaim"
assert_contains "the refused foreign close leaves the status open" "$(grep -oP '^\*\*Status:\*\*\s+\K.*' "$f_fc")" "Triage"
TASKS_SESSION=session-holder t close "$f_fc" --generation "$(gen_of "$f_fc")" >/dev/null
[[ ! -f "$f_fc.claim" ]] && ok "the owner's own tokened close releases the claim" || bad "the owner's own tokened close releases the claim"
assert_contains "the owner's close lands the closure" "$(grep -oP '^\*\*Status:\*\*\s+\K.*' "$f_fc")" "Completed"
f_fc2="$(new_path --name "Tokened Foreign Close Target")"
sed -i 's/^- \[ \] TODO$/- [x] TODO/' "$f_fc2"
TASKS_SESSION=session-holder t claim "$f_fc2" >/dev/null
TASKS_SESSION=session-foreign t close "$f_fc2" --generation "$(gen_of "$f_fc2")" >/dev/null
[[ ! -f "$f_fc2.claim" ]] && ok "the tokened foreign close drops the sidecar" || bad "the tokened foreign close drops the sidecar"
assert_contains "the tokened foreign close lands the closure" "$(grep -oP '^\*\*Status:\*\*\s+\K.*' "$f_fc2")" "Completed"
rm -f "$f_fc" "$f_fc2"
t render >/dev/null

section "expiry-on-read: an expired claim refuses takeover and routes to the manager"
# The battery owns the sidecar format for fixtures, so the created stamp is
# backdated by hand rather than through the clock seam (the seam exists for
# timeline backdating, not ownership). The default TTL is 1440 minutes (24h,
# sized past the fleet's multi-hour usage-limit parks), so 06-14 11:00 is
# expired against the pinned 06-15 12:00 clock, and 06-14 12:00 (exactly
# TTL) is the not-expired boundary.
f_exp="$(new_path --name "Expired Claim Target")"
t claim "$f_exp" --owner session-expired >/dev/null
printf '%s\ngeneration 0123456789abcdef\ncreated 2026-06-14 11:00\n' "session-expired" >"$f_exp.claim"
exp_err="$(t claim "$f_exp" --owner newcomer 2>&1 >/dev/null || true)"
refuse "claim on an expired claim is refused" claim "$f_exp" --owner newcomer
assert_contains "the expiry refusal names the expired owner" "$exp_err" "session-expired"
assert_contains "the expiry refusal names the expiry" "$exp_err" "expired"
assert_contains "the expiry refusal carries the created stamp" "$exp_err" "2026-06-14 11:00"
assert_contains "the expiry refusal routes recovery to the manager surface" "$exp_err" "reclaim"
[[ -f "$f_exp.claim" ]] && ok "an expiry refusal leaves the sidecar intact" || bad "an expiry refusal leaves the sidecar intact"
printf '%s\ngeneration 0123456789abcdef\ncreated 2026-06-14 12:00\n' "session-expired" >"$f_exp.claim"
bound_err="$(t claim "$f_exp" --owner newcomer 2>&1 >/dev/null || true)"
refuse "a claim at exactly the TTL boundary is still refused" claim "$f_exp" --owner newcomer
assert_not_contains "the TTL boundary does not read as expired" "$bound_err" "expired claim"
assert_contains "the TTL boundary refusal reads as a live claim" "$bound_err" "already claimed by session-expired"
# A healthy multi-hour park must not read as expired under the new
# default: 5h of log silence is the fleet's routine usage-limit park.
printf '%s\ngeneration 0123456789abcdef\ncreated 2026-06-15 07:00\n' "session-expired" >"$f_exp.claim"
park_err="$(t claim "$f_exp" --owner newcomer 2>&1 >/dev/null || true)"
refuse "a claim inside a 5h park is still refused" claim "$f_exp" --owner newcomer
assert_not_contains "a 5h-silent claim does not read as expired" "$park_err" "expired claim"
assert_contains "the parked claim reads as a live claim" "$park_err" "already claimed by session-expired"
ttl_err="$(TASKS_CLAIM_TTL_MINUTES=zero t claim "$f_exp" --owner newcomer 2>&1 >/dev/null || true)"
refuse "a malformed TTL override is refused" claim "$f_exp" --owner newcomer
assert_contains "the TTL refusal names the variable" "$ttl_err" "TASKS_CLAIM_TTL_MINUTES"
TASKS_SESSION=manager t reclaim "$f_exp" --owner newcomer >/dev/null
rec_created="$(sed -n 's/^created //p' "$f_exp.claim")"
assert_eq "reclaim stamps the reclaimed claim with the CLI clock" "2026-06-15 12:00" "$rec_created"
assert_contains "reclaim sets the new owner in the sidecar" "$(sed -n '1p' "$f_exp.claim")" "newcomer"
assert_contains "reclaim sets the header Owner" "$(grep -oP '^\*\*Owner:\*\*\s+\K.*' "$f_exp")" "newcomer"
TASKS_SESSION=newcomer t release "$f_exp" --generation "$(gen_of "$f_exp")" >/dev/null
rm -f "$f_exp"
t render >/dev/null

section "claim heartbeat: log and report checkpoints refresh the owning session's timer"
# The heartbeat measures silence since the last checkpoint, so a log or
# report deposit by the owning session re-stamps created; a foreign
# session's checkpoint never extends the claim and says so on stderr
# (the reclaimed-then-resumed worker discovers the takeover at its next
# checkpoint instead of failing on a later write).
f_hb="$(new_path --name "Heartbeat Target")"
t claim "$f_hb" --owner session-hb >/dev/null
printf '%s\ngeneration 0123456789abcdef\ncreated 2026-06-14 07:00\n' "session-hb" >"$f_hb.claim"
hb_err="$(TASKS_TEST_CLOCK="2026-06-15 13:00" TASKS_SESSION=session-hb t log "$f_hb" "heartbeat checkpoint" 2>&1 >/dev/null)"
assert_eq "the owner's log re-stamps the created heartbeat" "2026-06-15 13:00" "$(sed -n 's/^created //p' "$f_hb.claim")"
assert_not_contains "the owner's log emits no warning" "$hb_err" "warning:"
printf '%s\ngeneration 0123456789abcdef\ncreated 2026-06-14 07:00\n' "session-hb" >"$f_hb.claim"
printf 'heartbeat body\n' | TASKS_TEST_CLOCK="2026-06-15 15:00" TASKS_SESSION=session-hb t report "$f_hb" --slug hb-probe --from session-hb --digest "heartbeat deposit" >/dev/null
assert_eq "the owner's report re-stamps the created heartbeat" "2026-06-15 15:00" "$(sed -n 's/^created //p' "$f_hb.claim")"
printf '%s\ngeneration 0123456789abcdef\ncreated 2026-06-14 07:00\n' "session-hb" >"$f_hb.claim"
fhb_err="$(TASKS_TEST_CLOCK="2026-06-15 16:00" TASKS_SESSION=session-foreign t log "$f_hb" "foreign checkpoint" 2>&1 >/dev/null || true)"
assert_contains "a foreign log names the recorded owner" "$fhb_err" "session-hb"
assert_contains "a foreign log names the caller session" "$fhb_err" "session-foreign"
assert_contains "a foreign log says the heartbeat was not refreshed" "$fhb_err" "heartbeat was not refreshed"
assert_eq "a foreign log leaves the created stamp untouched" "2026-06-14 07:00" "$(sed -n 's/^created //p' "$f_hb.claim")"
if TASKS_TEST_CLOCK="2026-06-15 16:00" TASKS_SESSION=session-foreign t log "$f_hb" "foreign checkpoint again" >/dev/null 2>&1; then ok "a foreign log still succeeds"; else bad "a foreign log still succeeds"; fi
printf 'foreign body\n' | TASKS_TEST_CLOCK="2026-06-15 17:00" TASKS_SESSION=session-foreign t report "$f_hb" --slug hb-foreign --digest "foreign deposit" >/dev/null 2>"$ROOT/hb-foreign-err.txt"
assert_contains "a foreign report also skips the heartbeat with a note" "$(cat "$ROOT/hb-foreign-err.txt")" "heartbeat was not refreshed"
assert_eq "a foreign report leaves the created stamp untouched" "2026-06-14 07:00" "$(sed -n 's/^created //p' "$f_hb.claim")"
rm -f "$ROOT/hb-foreign-err.txt"
# Stable-identity heartbeats (TASKS-2): a claim taken under TASKS_SESSION
# (no --owner) in one invocation is owned by that identity in the next
# invocation too, so the checkpoint refreshes silently and the release
# completes under the same env value. This is the quote-1 anchor's
# remediation path: one stable value per harness session closes the
# per-process degradation the hostname-pid default causes.
f_hb2="$(new_path --name "Stable Session Heartbeat Target")"
hb2_err="$(TASKS_SESSION=session-stable t claim "$f_hb2" 2>&1 >/dev/null)"
assert_not_contains "a TASKS_SESSION-claimed claim emits no warning" "$hb2_err" "warning:"
hb2_err2="$(TASKS_TEST_CLOCK="2026-06-15 18:00" TASKS_SESSION=session-stable t log "$f_hb2" "stable checkpoint" 2>&1 >/dev/null)"
assert_eq "the stable session's log re-stamps the heartbeat" "2026-06-15 18:00" "$(sed -n 's/^created //p' "$f_hb2.claim")"
assert_not_contains "the stable session's log emits no warning" "$hb2_err2" "warning:"
TASKS_SESSION=session-stable t release "$f_hb2" --generation "$(gen_of "$f_hb2")" >/dev/null
rm -f "$f_hb2"
TASKS_SESSION=session-hb t release "$f_hb" --generation "$(gen_of "$f_hb")" >/dev/null
rm -f "$f_hb"
t render >/dev/null

section "claim: unset identity warns on stderr and still succeeds"
# The per-process degradation becomes visible at claim time (TASKS-2):
# with neither TASKS_SESSION nor --owner set, the owner id is the
# hostname-pid fallback of the claiming process, so the next invocation
# is a stranger to this claim and no heartbeat can refresh; the claim
# still succeeds and the warning names the override.
f_cw="$(new_path --name "Unset Identity Claim Target")"
cw_err_file="$ROOT/cw-claim-err.txt"
env -u TASKS_SESSION "$TASKS_BIN" claim "$f_cw" >/dev/null 2>"$cw_err_file"; cw_rc=$?
assert_eq "the unset-identity claim still succeeds" "0" "$cw_rc"
assert_contains "the unset-identity warning names TASKS_SESSION" "$(cat "$cw_err_file")" "TASKS_SESSION"
assert_contains "the unset-identity warning names the per-process consequence" "$(cat "$cw_err_file")" "per-process"
[[ -f "$f_cw.claim" ]] && ok "the unset-identity claim still writes the sidecar" || bad "the unset-identity claim still writes the sidecar"
cw_owner="$(sed -n '1p' "$f_cw.claim")"
[[ "$cw_owner" =~ ^.+-[0-9]+$ ]] && ok "the unset-identity owner reads as hostname-pid" || bad "the unset-identity owner reads as hostname-pid"
f_cw2="$(new_path --name "Quiet Claim Session Target")"
cw2_err="$(TASKS_SESSION=session-quiet t claim "$f_cw2" 2>&1 >/dev/null)"
assert_eq "a TASKS_SESSION-set claim emits no warning" "" "$cw2_err"
f_cw3="$(new_path --name "Quiet Claim Owner Target")"
cw3_err="$(env -u TASKS_SESSION "$TASKS_BIN" claim "$f_cw3" --owner session-explicit 2>&1 >/dev/null)"
assert_eq "an --owner claim emits no warning" "" "$cw3_err"
TASKS_SESSION="$cw_owner" t release "$f_cw" --generation "$(gen_of "$f_cw")" >/dev/null
TASKS_SESSION=session-quiet t release "$f_cw2" --generation "$(gen_of "$f_cw2")" >/dev/null
TASKS_SESSION=session-explicit t release "$f_cw3" --generation "$(gen_of "$f_cw3")" >/dev/null
rm -f "$f_cw" "$f_cw2" "$f_cw3" "$cw_err_file"
t render >/dev/null

section "claim.expired records once per generation"
# N takeover probes against one stale claim append one recovery record,
# not N: the ledger tail carries the open expired episode for the
# generation, and reclaim closes it so a re-expired successor records
# fresh.
f_e6="$(new_path --name "Expired Probe Dedup")"
t claim "$f_e6" --owner session-dead >/dev/null
printf '%s\ngeneration 0123456789abcdef\ncreated 2026-06-14 11:00\n' "session-dead" >"$f_e6.claim"
e6_before="$(t events --json | grep -oP '"total":\K[0-9]+')"
refuse "the first expired probe is refused" claim "$f_e6" --owner newcomer
e6_mid="$(t events --json | grep -oP '"total":\K[0-9]+')"
assert_eq "the first expired probe records the expiry" "$((e6_before + 1))" "$e6_mid"
refuse "a second expired probe is refused too" claim "$f_e6" --owner newcomer
refuse "a third expired probe is refused too" claim "$f_e6" --owner newcomer
e6_after="$(t events --json | grep -oP '"total":\K[0-9]+')"
assert_eq "repeated probes do not re-record the same generation" "$e6_mid" "$e6_after"
TASKS_SESSION=manager t reclaim "$f_e6" --owner newcomer >/dev/null
e6_rec="$(sed -n 's/^generation //p' "$f_e6.claim")"
printf '%s\ngeneration %s\ncreated 2026-06-14 11:00\n' "newcomer" "$e6_rec" >"$f_e6.claim"
refuse "the reclaimed claim expires again on probe" claim "$f_e6" --owner third
e6_re="$(t events --json | grep -oP '"total":\K[0-9]+')"
assert_eq "a reclaimed claim's new generation records its expiry fresh" "$((e6_after + 2))" "$e6_re"
TASKS_SESSION=manager t reclaim "$f_e6" --owner third >/dev/null
TASKS_SESSION=third t release "$f_e6" --generation "$(gen_of "$f_e6")" >/dev/null
rm -f "$f_e6"
t render >/dev/null

section "live-board migration: legacy owner-only sidecars gain tokens, owners survive"
# Three active claims (the live-board count this change must preserve):
# migration rewrites each sidecar in place on the first write-path touch,
# keeps the owner byte-exact, backdates created from the sidecar mtime, and
# leaves the header untouched. The migration assigns a generation, so the
# migrated owner releases with the token the sidecar now carries (read
# below the way a real owner captures it); an owner that lost it routes
# through manager reclaim, so the upgrade strands nobody.
f_m1="$(new_path --name "Migration One")"
f_m2="$(new_path --name "Migration Two")"
f_m3="$(new_path --name "Migration Three")"
printf '%s\n' "session-mig-1" >"$f_m1.claim"
printf '%s\n' "session-mig-2" >"$f_m2.claim"
printf '%s\n' "session-mig-3" >"$f_m3.claim"
mig_err1="$(t claim "$f_m1" --owner intruder 2>&1 >/dev/null || true)"
refuse "claim against a migrated legacy claim is refused" claim "$f_m1" --owner intruder
mig_err2="$(t claim "$f_m2" --owner intruder 2>&1 >/dev/null || true)"
refuse "the second migrated claim refuses takeover too" claim "$f_m2" --owner intruder
mig_gen1="$(sed -n 's/^generation //p' "$f_m1.claim")"
[[ "$mig_gen1" =~ ^[0-9a-f]{16}$ ]] && ok "migration assigns a generation" || bad "migration assigns a generation"
assert_eq "migration keeps the owner byte-exact" "session-mig-1" "$(sed -n '1p' "$f_m1.claim")"
mig_created1="$(sed -n 's/^created //p' "$f_m1.claim")"
mig_stamp_re='^[0-9]{4}-[0-9]{2}-[0-9]{2} [0-9]{2}:[0-9]{2}$'
[[ "$mig_created1" =~ $mig_stamp_re ]] && ok "migration backdates created to the canonical stamp form" || bad "migration backdates created to the canonical stamp form"
owner_m1="$(grep -oP '^\*\*Owner:\*\*\s+\K.*' "$f_m1" || true)"
assert_eq "migration leaves the header Owner untouched" "" "${owner_m1:-}"
mig_out="$(TASKS_SESSION=manager t claims)"
assert_contains "the sweep reports a migrated claim as fresh" "$mig_out" "owner=session-mig-1"
assert_contains "the untouched legacy claim still reports legacy" "$mig_out" "state=legacy"
mig_json="$(t claims --json)"
assert_contains "the claims JSON payload names the schema type" "$mig_json" '"type":"claims"'
assert_contains "the claims JSON carries the legacy claim" "$mig_json" '"state":"legacy"'
mig_count="$(grep -c 'owner=session-mig-' <<<"$mig_out" || true)"
assert_eq "all three active claims survive with their owners" "3" "$mig_count"
# The migration assigns a generation, so the migrated owner releases
# with that token: a tokenless release is refused under the same ABA
# requirement as any v2 claim (an owner that lost its token routes
# through manager reclaim).
mig_notok_err="$(TASKS_SESSION=session-mig-2 t release "$f_m2" 2>&1 >/dev/null || true)"
[[ -f "$f_m2.claim" ]] && ok "a migrated owner's tokenless release is refused" || bad "a migrated owner's tokenless release is refused"
assert_contains "the migrated tokenless refusal asks for the token" "$mig_notok_err" "--generation"
mig_gen2="$(gen_of "$f_m2")"
TASKS_SESSION=session-mig-2 t release "$f_m2" --generation "$mig_gen2" >/dev/null
[[ ! -f "$f_m2.claim" ]] && ok "a migrated owner releases with its assigned token" || bad "a migrated owner releases with its assigned token"
mig_rec="$(TASKS_SESSION=manager t reclaim "$f_m3" --owner session-mig-3)"
assert_contains "the manager reclaims a legacy claim through the explicit surface" "$mig_rec" "prior owner session-mig-3"
rm -f "$f_m1" "$f_m2" "$f_m3" "$f_m1.claim" "$f_m3.claim"
t render >/dev/null

section "reclaim: manager-owned recovery, explicit and idempotent"
f_rec="$(new_path --name "Reclaim Target")"
rec_out="$(TASKS_SESSION=manager t reclaim "$f_rec")"
assert_contains "reclaim without a claim is a no-op success" "$rec_out" "no claim to reclaim"
t claim "$f_rec" --owner session-stalled >/dev/null
rec_out2="$(TASKS_SESSION=manager t reclaim "$f_rec" --owner session-successor)"
assert_contains "reclaim reports the new owner" "$rec_out2" "by session-successor"
assert_contains "reclaim reports the prior owner" "$rec_out2" "prior owner session-stalled"
assert_contains "reclaim reports the prior generation" "$rec_out2" "prior generation"
assert_eq "reclaim sets the sidecar owner" "session-successor" "$(sed -n '1p' "$f_rec.claim")"
[[ "$(sed -n 's/^generation //p' "$f_rec.claim")" =~ ^[0-9a-f]{16}$ ]] && ok "reclaim issues a fresh generation" || bad "reclaim issues a fresh generation"
assert_contains "reclaim sets the header Owner" "$(grep -oP '^\*\*Owner:\*\*\s+\K.*' "$f_rec")" "session-successor"
rec_gen2="$(sed -n 's/^generation //p' "$f_rec.claim")"
TASKS_SESSION=manager t reclaim "$f_rec" --owner session-successor >/dev/null
assert_eq "a second reclaim is idempotent on the owner" "session-successor" "$(sed -n '1p' "$f_rec.claim")"
rec_gen3="$(sed -n 's/^generation //p' "$f_rec.claim")"
[[ "$rec_gen3" =~ ^[0-9a-f]{16}$ ]] && ok "the idempotent reclaim still leaves a valid token" || bad "the idempotent reclaim still leaves a valid token"
TASKS_SESSION=session-successor t release "$f_rec" --generation "$rec_gen3" >/dev/null
t render >/dev/null
rm -f "$f_rec"

section "claims sweep states: fresh, expired, orphan, terminal"
f_cl_fresh="$(new_path --name "Claim Fresh")"
t claim "$f_cl_fresh" --owner session-fresh >/dev/null
f_cl_dead="$(new_path --name "Claim Dead")"
printf '%s\ngeneration 1111222233334444\ncreated 2026-06-14 07:00\n' "session-dead" >"$f_cl_dead.claim"
printf '%s\ngeneration 5555666677778888\ncreated 2026-06-15 12:00\n' "session-orphan" >"$TASKS_DIR/current/GHOST-1.md.claim"
f_cl_term="$(new_path --name "Claim Terminal")"
t set "$f_cl_term" Status=Cancelled "Status Reason=sweep probe" >/dev/null
printf '%s\ngeneration 9999aaaabbbbcccc\ncreated 2026-06-15 12:00\n' "session-left" >"$f_cl_term.claim"
cl_out="$(t claims)"
assert_contains "the sweep reports a fresh claim" "$cl_out" "state=fresh"
assert_contains "the sweep reports an expired claim" "$cl_out" "state=expired"
assert_contains "the sweep reports an orphan sidecar" "$cl_out" "state=orphan"
assert_contains "the sweep reports a terminal-task sidecar" "$cl_out" "state=terminal"
cl_json="$(t claims --json)"
assert_contains "the sweep JSON carries the expired flag" "$cl_json" '"state":"expired","expired":true'
assert_contains "the sweep JSON counts expired claims" "$cl_json" '"expired":1'
refuse "the sweep rejects unknown arguments" claims --bogus
TASKS_SESSION=session-fresh t release "$f_cl_fresh" --generation "$(gen_of "$f_cl_fresh")" >/dev/null
rm -f "$f_cl_dead" "$f_cl_dead.claim" "$TASKS_DIR/current/GHOST-1.md.claim" "$f_cl_term" "$f_cl_term.claim"
t render >/dev/null

section "typed event ledger: claim lifecycle and attempt provenance"
# The ledger rides the same locked spans as the writes it records: claim
# lands acquired+started, the owner's release lands released+completed,
# and the completed record carries the attempt's final provenance (the
# last Work Log checkpoint anchor and the last report link). The battery
# runs from the repo checkout, so the git provenance fields are populated
# here; the empty case is the unparseable-context fallback, pinned by
# shape only.
f_ev="$(new_path --name "Event Ledger Target")"
ev_rel="current/$(basename "$f_ev")"
t claim "$f_ev" --owner session-worker >/dev/null
t log "$f_ev" --from session-worker "checkpoint one" >/dev/null
printf 'probe body\n' | t report "$f_ev" --slug ev-probe --from session-worker --digest "probe deposit" >/dev/null
TASKS_SESSION=session-worker t release "$f_ev" --generation "$(gen_of "$f_ev")" >/dev/null
ev_out="$(t events --task "$ev_rel")"
assert_contains "claim acquired rides the ledger" "$ev_out" "claim.acquired"
assert_contains "claim released rides the ledger" "$ev_out" "claim.released"
assert_contains "attempt started rides the ledger" "$ev_out" "attempt.started"
assert_contains "attempt completed rides the ledger" "$ev_out" "attempt.completed"
ev_json="$(t events --task "$ev_rel" --json)"
assert_contains "the events payload names the schema type" "$ev_json" '"type":"events"'
ev_started="$(grep 'attempt.started' <<<"$ev_json")"
assert_contains "attempt.started carries the worker" "$ev_started" '"worker":"session-worker"'
ev_branch="$(grep -oP '"branch":"\K[^"]*' <<<"$ev_started" | head -1)"
[[ -n "$ev_branch" ]] && ok "attempt.started carries the branch provenance" || bad "attempt.started carries the branch provenance"
ev_sha="$(grep -oP '"base_sha":"\K[^"]*' <<<"$ev_started" | head -1)"
[[ "$ev_sha" =~ ^[0-9a-f]{40}$ ]] && ok "attempt.started carries the base SHA provenance" || bad "attempt.started carries the base SHA provenance"
ev_completed="$(grep 'attempt.completed' <<<"$ev_json")"
assert_contains "attempt.completed carries the checkpoint anchor" "$ev_completed" '"checkpoint":"2026-06-15 12:00"'
assert_contains "attempt.completed carries the report link" "$ev_completed" '"report":"../reports/'
ev_gen="$(grep 'claim.acquired' <<<"$ev_json" | grep -oP '"generation":"\K[^"]*' | head -1)"
[[ "$ev_gen" =~ ^[0-9a-f]{16}$ ]] && ok "the acquired event carries the generation" || bad "the acquired event carries the generation"
# Attempt pairing and outcome (F5): the started/completed pair share an
# attempt_id, and outcome is the attempt's execution verdict from the
# locked taxonomy per release arm: the completion arms emit pass, the
# cancellation arms cancelled, a plain release not-run (the attempt
# ended without completing its work).
ev_aid="$(grep -oP '"attempt_id":"\K[0-9a-f]+' <<<"$ev_started" | head -1)"
[[ "$ev_aid" =~ ^[0-9a-f]{16}$ ]] && ok "attempt.started carries an attempt id" || bad "attempt.started carries an attempt id"
ev_caid="$(grep -oP '"attempt_id":"\K[0-9a-f]+' <<<"$ev_completed" | head -1)"
assert_eq "attempt.completed pairs with the started attempt id" "$ev_aid" "$ev_caid"
assert_contains "the release-verb completion records the not-run outcome" "$ev_completed" '"outcome":"not-run"'
assert_contains "the completed record names the releasing session" "$ev_completed" '"released_by":"session-worker"'

section "typed event ledger: outcome per release arm"
f_evc="$(new_path --name "Event Outcome Close")"
sed -i 's/^- \[ \] TODO$/- [x] TODO/' "$f_evc"
t claim "$f_evc" --owner session-closer >/dev/null
TASKS_SESSION=session-closer t close "$f_evc" --generation "$(gen_of "$f_evc")" >/dev/null
evc2_completed="$(t events --task "current/$(basename "$f_evc")" --json | grep 'attempt.completed' | tail -1)"
assert_contains "the close completion records the pass outcome" "$evc2_completed" '"outcome":"pass"'
evc2_row="$(t events --task "current/$(basename "$f_evc")" --type attempt.completed | grep '^EVENT' | tail -1)"
assert_contains "the human row shows the execution outcome" "$evc2_row" "outcome=pass"
f_evt="$(new_path --name "Event Outcome Cancel")"
t set "$f_evt" Status=Blocked "Status Reason=cancel probe" >/dev/null
t claim "$f_evt" --owner session-canceler >/dev/null
TASKS_SESSION=session-canceler t close "$f_evt" --cancelled --generation "$(gen_of "$f_evt")" >/dev/null
evt_completed="$(t events --task "current/$(basename "$f_evt")" --json | grep 'attempt.completed' | tail -1)"
assert_contains "the cancelled closure records the outcome" "$evt_completed" '"outcome":"cancelled"'
f_evs="$(new_path --name "Event Outcome Terminal Set")"
t claim "$f_evs" --owner session-setter >/dev/null
TASKS_SESSION=session-setter t set "$f_evs" --generation "$(gen_of "$f_evs")" Status=Cancelled "Status Reason=set probe" >/dev/null
evs_completed="$(t events --task "current/$(basename "$f_evs")" --json | grep 'attempt.completed' | tail -1)"
assert_contains "the terminal-set release records the outcome" "$evs_completed" '"outcome":"cancelled"'
rm -f "$f_evc" "$f_evt" "$f_evs"
# A release with no started record for the task (a hand-written drift
# sidecar) completes unpaired: attempt_id is omitted, never empty.
f_evu="$(new_path --name "Event Unpaired Completion")"
printf '%s\ngeneration 1111222233334444\ncreated 2026-06-15 12:00\n' "session-drift" >"$f_evu.claim"
TASKS_SESSION=session-drift t release "$f_evu" --generation 1111222233334444 >/dev/null
evu_completed="$(t events --task "current/$(basename "$f_evu")" --json | grep 'attempt.completed' | tail -1)"
[[ "$evu_completed" == *attempt_id* ]] && bad "an unpaired completion omits attempt_id" || ok "an unpaired completion omits attempt_id"
assert_contains "the unpaired completion still carries its outcome" "$evu_completed" '"outcome":"not-run"'
rm -f "$f_evu"
t render >/dev/null

# The manager-mediated release path: release --outcome records a failed
# or errored attempt with its real execution verdict, so a failed fix
# round reads outcome=fail in the events reader and stays distinguishable
# from an unstarted one (a plain release); any other value refuses.
f_evf="$(new_path --name "Event Release Outcome Fail")"
t claim "$f_evf" --owner session-failer >/dev/null
TASKS_SESSION=session-failer t release "$f_evf" --generation "$(gen_of "$f_evf")" --outcome fail >/dev/null
evf_completed="$(t events --task "current/$(basename "$f_evf")" --json | grep 'attempt.completed' | tail -1)"
assert_contains "the released-with-fail attempt reads outcome=fail" "$evf_completed" '"outcome":"fail"'
assert_not_contains "the failed release stays distinguishable from not-run" "$evf_completed" '"outcome":"not-run"'
f_eve="$(new_path --name "Event Release Outcome Error")"
t claim "$f_eve" --owner session-errer >/dev/null
TASKS_SESSION=session-errer t release "$f_eve" --generation "$(gen_of "$f_eve")" --outcome=error >/dev/null
eve_completed="$(t events --task "current/$(basename "$f_eve")" --json | grep 'attempt.completed' | tail -1)"
assert_contains "the released-with-error attempt reads outcome=error" "$eve_completed" '"outcome":"error"'
f_evo="$(new_path --name "Event Release Outcome Constrained")"
t claim "$f_evo" --owner session-outcomer >/dev/null
evo_gen="$(gen_of "$f_evo")"
evo_err="$(TASKS_SESSION=session-outcomer t release "$f_evo" --generation "$evo_gen" --outcome pass 2>&1 >/dev/null || true)"
refuse "an --outcome outside fail|error refuses" release "$f_evo" --generation "$evo_gen" --outcome pass
assert_contains "the --outcome refusal names the constraint" "$evo_err" "fail or error"
evo_err2="$(TASKS_SESSION=session-outcomer t release "$f_evo" --generation "$evo_gen" --outcome released 2>&1 >/dev/null || true)"
refuse "the grandfathered released value refuses as an --outcome" release "$f_evo" --generation "$evo_gen" --outcome released
assert_contains "the released-value refusal names the constraint" "$evo_err2" "fail or error"
evo_err3="$(TASKS_SESSION=session-outcomer t release "$f_evo" --generation "$evo_gen" --outcome 2>&1 >/dev/null || true)"
refuse "--outcome without a value refuses" release "$f_evo" --generation "$evo_gen" --outcome
assert_contains "the missing-value refusal says so" "$evo_err3" "--outcome requires a value"
TASKS_SESSION=session-outcomer t release "$f_evo" --generation "$evo_gen" >/dev/null
rm -f "$f_evf" "$f_eve" "$f_evo"
t render >/dev/null

section "typed event ledger: filters and limits"
ev_all_json="$(t events --json)"
ev_all_total="$(grep -oP '"total":\K[0-9]+' <<<"$ev_all_json")"
ev_ledger_lines="$(wc -l <"$TASKS_DIR/events.log")"
assert_eq "the JSON total equals the ledger line count (no lost append)" "$ev_ledger_lines" "$ev_all_total"
ev_cls="$(t events --class audit)"
[[ -n "$ev_cls" ]] && ok "the class filter matches audit events" || bad "the class filter matches audit events"
assert_not_contains "the class filter excludes recovery events" "$ev_cls" "claim.acquired"
ev_typ="$(t events --type attempt.started)"
assert_contains "the type filter matches its events" "$ev_typ" "attempt.started"
assert_not_contains "the type filter excludes other events" "$ev_typ" "attempt.completed"
ev_lim="$(t events --limit 2)"
ev_lim_rows="$(grep -c '^EVENT' <<<"$ev_lim" || true)"
assert_eq "--limit shows only the last N matches" "2" "$ev_lim_rows"
ev_bad_cls="$(t events --class nope 2>&1 >/dev/null || true)"
refuse "an unknown class refuses" events --class nope
assert_contains "the class refusal names the vocabulary" "$ev_bad_cls" "recovery, audit, cost"
ev_mismatch="$(t events --class audit --type claim.acquired 2>&1 >/dev/null || true)"
refuse "a type outside its class refuses" events --class audit --type claim.acquired
assert_contains "the cross-class refusal names the mismatch" "$ev_mismatch" "does not belong to class"
refuse "--limit rejects non-integers" events --limit zero
refuse "events rejects unknown arguments" events --bogus

section "typed event ledger: validation refuses corrupt records"
ev_ledger="$TASKS_DIR/events.log"
ev_backup="$ROOT/events.backup"
cp "$ev_ledger" "$ev_backup"
printf '%s\n' '{"schema_version":1,"ts":"2026-06-15 12:00","class":"recovery","type":"claim.nonsense","session":"x","task":"current/x.md","generation":"abc"}' >>"$ev_ledger"
ev_err="$(t events 2>&1 >/dev/null || true)"
refuse "an unknown event type fails the read" events
assert_contains "the corruption refusal carries the stable code" "$ev_err" "EVENT_CORRUPT"
printf '%s\n' '{"schema_version":2,"ts":"2026-06-15 12:00","class":"recovery","type":"claim.acquired","session":"x","task":"current/x.md","generation":"abc"}' >>"$ev_ledger"
refuse "an unsupported schema_version fails the read" events
printf '%s\n' '{"schema_version":1,"ts":"not-a-stamp","class":"audit","type":"attempt.started","session":"x","task":"current/x.md","worker":"w","branch":"","base_sha":"","checkpoint":"","report":""}' >>"$ev_ledger"
refuse "a non-canonical ts fails the read" events
printf '%s\n' '{"schema_version":1,"ts":"2026-06-15 12:00","class":"audit","type":"attempt.started","session":"","task":"current/x.md","worker":"w","branch":"","base_sha":"","checkpoint":"","report":""}' >>"$ev_ledger"
refuse "an empty session fails the read" events
printf '%s\n' 'not json at all' >>"$ev_ledger"
refuse "a non-JSON line fails the read" events
printf '%s\n' '{"schema_version":1,"ts":"2026-06-15 12:00","class":"recovery","type":"claim.acquired","session":"x","task":"current/x.md","generation":"abc",}' >>"$ev_ledger"
refuse "a trailing comma fails the read" events
cp -f "$ev_backup" "$ev_ledger"
# Optional attempt fields (F5): absence stays valid so pre-field ledgers
# read unchanged, and presence carries a shape check (non-empty string).
printf '%s\n' '{"schema_version":1,"ts":"2026-06-15 12:00","class":"audit","type":"attempt.started","session":"x","task":"current/x.md","worker":"w","branch":"","base_sha":"","checkpoint":"","report":""}' >>"$ev_ledger"
ev_old_rc=0
t events >/dev/null 2>&1 || ev_old_rc=1
assert_eq "a pre-field attempt.started still validates" "0" "$ev_old_rc"
cp -f "$ev_backup" "$ev_ledger"
printf '%s\n' '{"schema_version":1,"ts":"2026-06-15 12:00","class":"audit","type":"attempt.started","session":"x","task":"current/x.md","worker":"w","branch":"","base_sha":"","checkpoint":"","report":"","attempt_id":""}' >>"$ev_ledger"
refuse "an empty attempt_id fails the read" events
cp -f "$ev_backup" "$ev_ledger"
printf '%s\n' '{"schema_version":1,"ts":"2026-06-15 12:00","class":"recovery","type":"claim.released","session":"x","task":"current/x.md","generation":"abc","released_by":""}' >>"$ev_ledger"
refuse "an empty released_by fails the read" events
cp -f "$ev_backup" "$ev_ledger"
printf '%s\n' '{"schema_version":1,"ts":"2026-06-15 12:00","class":"cost","type":"cost.sample","session":"x","task":"","model":"m","tokens_in":1,"tokens_out":2,"duration_ms":3}' >>"$ev_ledger"
ev_cost_rc=0
t events >/dev/null 2>&1 || ev_cost_rc=1
assert_eq "a well-formed cost.sample record validates" "0" "$ev_cost_rc"
cp -f "$ev_backup" "$ev_ledger"
# The execution-outcome taxonomy (ORCH-4-4-5): the attempt.completed
# outcome validates against the locked vocabulary pass/fail/not-run/
# error/cancelled, the pre-taxonomy released/completed pair still reads
# (legacy records never rewrite), and any other value fails the read
# under the same hard-fail-unknown policy the event types ride.
printf '%s\n' '{"schema_version":1,"ts":"2026-06-15 12:00","class":"audit","type":"attempt.completed","session":"x","task":"current/x.md","worker":"w","branch":"","base_sha":"","checkpoint":"","report":"","outcome":"succeeded"}' >>"$ev_ledger"
ev_outcome_err="$(t events 2>&1 >/dev/null || true)"
refuse "an unknown attempt outcome fails the read" events
assert_contains "the outcome refusal names the taxonomy" "$ev_outcome_err" "the execution taxonomy is pass, fail, not-run, error, cancelled"
assert_contains "the outcome refusal carries the stable code" "$ev_outcome_err" "EVENT_CORRUPT"
cp -f "$ev_backup" "$ev_ledger"
for ev_ok_outcome in pass fail not-run error cancelled released completed; do
	printf '%s\n' '{"schema_version":1,"ts":"2026-06-15 12:00","class":"audit","type":"attempt.completed","session":"x","task":"current/x.md","worker":"w","branch":"","base_sha":"","checkpoint":"","report":"","outcome":"'"$ev_ok_outcome"'"}' >>"$ev_ledger"
	ev_outcome_rc=0
	t events >/dev/null 2>&1 || ev_outcome_rc=1
	assert_eq "the outcome vocabulary admits $ev_ok_outcome" "0" "$ev_outcome_rc"
	cp -f "$ev_backup" "$ev_ledger"
done
torn_line='{"schema_version":1,"ts":"2026-06-15 12:00","class":"recovery","type":"claim.acquired","session":"x","task":"current/x.md","generation":"ab'
printf '%s' "$torn_line" >>"$ev_ledger"
ev_torn_err="$(t events 2>&1 >/dev/null || true)"
assert_not_contains "a torn tail line does not fail the read" "$ev_torn_err" "EVENT_CORRUPT"
assert_contains "the torn tail announces the drop" "$ev_torn_err" "torn tail"
cp -f "$ev_backup" "$ev_ledger"

section "typed event ledger: concurrent claim cycles lose no append"
evc_root="$ROOT/events-concurrent"
t init --dir "$evc_root/.tasks" >/dev/null
ev_pids=()
for i in 1 2 3 4 5 6; do
	evc_file="$(t new --dir "$evc_root/.tasks" --name "Concurrent Event Target" | sed -n '2p')"
	( t claim --dir "$evc_root/.tasks" "$evc_file" --owner "evc-$i" >/dev/null 2>&1 \
		&& TASKS_SESSION="evc-$i" t release --dir "$evc_root/.tasks" "$evc_file" --generation "$(sed -n 's/^generation //p' "$evc_file.claim")" >/dev/null 2>&1 ) &
	ev_pids+=("$!")
done
wait
evc_json="$(t events --dir "$evc_root/.tasks" --json)"
evc_acq="$(grep -o '"type":"claim.acquired"' <<<"$evc_json" | wc -l)"
evc_rel="$(grep -o '"type":"claim.released"' <<<"$evc_json" | wc -l)"
evc_att="$(grep -o '"type":"attempt.started"' <<<"$evc_json" | wc -l)"
assert_eq "six concurrent cycles land six acquisitions" "6" "$evc_acq"
assert_eq "six concurrent cycles land six releases" "6" "$evc_rel"
assert_eq "six concurrent cycles land six attempt starts" "6" "$evc_att"
evc_total="$(grep -oP '"total":\K[0-9]+' <<<"$evc_json")"
evc_lines="$(wc -l <"$evc_root/.tasks/events.log")"
assert_eq "every concurrent append survives validation" "$evc_lines" "$evc_total"
t render --dir "$evc_root/.tasks" >/dev/null
rm -rf "$evc_root"

section "blocked lane"
t set "$f_tr" Status=Blocked "Status Reason=lane placement probe" >/dev/null
blocked_lane="$(awk '/^## Blocked\/Cancelled/{f=1} /^## Completed/{f=0} f' <"$DASH")"
assert_contains "blocked task appears in Blocked/Cancelled lane" "$blocked_lane" "Add Rate Limiting"
assert_contains "blocked row carries its Created timestamp" "$blocked_lane" "$tr_created"
assert_contains "blocked row states the status" "$blocked_lane" "| Blocked |"
t set "$f_tr" Status=Triage >/dev/null

section "completed and archive lanes"
t set "$f_rd" Status=Completed Completed="2026-07-09 18:00" Duration="2h 15m" >/dev/null
board="$(cat "$DASH")"
comp_lane="$(awk '/^## Completed/{f=1} /^## Archive/{f=0} f' <<<"$board")"
assert_contains "completed task appears in Completed lane" "$comp_lane" "Document Endpoints"
assert_contains "Completed lane carries the duration" "$comp_lane" "2h 15m"
# Move a file to archive/ and confirm it renders in the Archive lane
mv "$f_rd" "$TASKS_DIR/archive/"
t render >/dev/null
board="$(cat "$DASH")"
arch_lane="$(awk '/^## Archive/{f=1} f' <<<"$board")"
assert_contains "archived task appears in Archive lane" "$arch_lane" "(./archive/"
comp_lane="$(awk '/^## Completed/{f=1} /^## Archive/{f=0} f' <<<"$board")"
assert_not_contains "archived task left the Completed lane" "$comp_lane" "Document Endpoints"

section "--dir flag on init/render/new/set"
dirtasks="$ROOT/flagtest/.tasks"
dirout="$(t init --dir "$dirtasks")"
assert_eq "init --dir reports the requested directory" "$dirtasks" "$dirout"
[[ -d "$dirtasks/current" && -d "$dirtasks/archive" && -f "$dirtasks/dashboard.md" ]] \
	&& ok "init --dir scaffolds the requested directory" || bad "init --dir scaffolds the requested directory"
f_dir="$(new_path --name "Dir Flag Task" --dir "$dirtasks")"
[[ -f "$f_dir" ]] && ok "new --dir creates the task in the requested directory" || bad "new --dir creates the task in the requested directory"
t set --dir "$dirtasks" "$(basename "$f_dir")" Status=Ready Progress=25% >/dev/null
t render --dir "$dirtasks"
flagboard="$(cat "$dirtasks/dashboard.md")"
assert_contains "render --dir rebuilds the requested board" "$flagboard" "Dir Flag Task"
assert_contains "set --dir applies to the requested board" \
	"$(awk '/^## Ready/{f=1} /^## In Progress/{f=0} f' <<<"$flagboard")" "Dir Flag Task"
assert_not_contains "main board is untouched by --dir traffic" "$(cat "$DASH")" "Dir Flag Task"

section "valueless option guards on pre-existing subcommands"
# A flag at end of argv, or followed by another flag, must refuse with a
# usage error instead of aborting on an unbound variable or swallowing the
# next flag as the value.
init_guard_err="$(t init --dir --bogus 2>&1 >/dev/null || true)"
assert_contains "init refuses a valueless --dir" "$init_guard_err" "init: --dir requires a value"
render_guard_err="$(t render --dir --bogus 2>&1 >/dev/null || true)"
assert_contains "render refuses a valueless --dir" "$render_guard_err" "render: --dir requires a value"
new_guard_err="$(t new --id --API-9 2>&1 >/dev/null || true)"
assert_contains "new refuses a valueless --id with the removal message" "$new_guard_err" "new: --id is removed"
set_guard_err="$(t set --dir --bogus 2>&1 >/dev/null || true)"
assert_contains "set refuses a valueless --dir" "$set_guard_err" "set: --dir requires a value"
claim_guard_err="$(t claim "$f_tr" --owner --bogus 2>&1 >/dev/null || true)"
assert_contains "claim refuses a valueless --owner" "$claim_guard_err" "claim: --owner requires a value"
release_guard_err="$(t release --dir --bogus 2>&1 >/dev/null || true)"
assert_contains "release refuses a valueless --dir" "$release_guard_err" "release: --dir requires a value"
init_guard_err="$(t init --dir 2>&1 >/dev/null || true)"
assert_contains "init refuses a trailing --dir" "$init_guard_err" "init: --dir requires a value"
render_guard_err="$(t render --dir 2>&1 >/dev/null || true)"
assert_contains "render refuses a trailing --dir" "$render_guard_err" "render: --dir requires a value"
new_guard_err="$(t new --id 2>&1 >/dev/null || true)"
assert_contains "new refuses a trailing --id with the removal message" "$new_guard_err" "new: --id is removed"
set_guard_err="$(t set --dir 2>&1 >/dev/null || true)"
assert_contains "set refuses a trailing --dir" "$set_guard_err" "set: --dir requires a value"
claim_guard_err="$(t claim "$f_tr" --owner 2>&1 >/dev/null || true)"
assert_contains "claim refuses a trailing --owner" "$claim_guard_err" "claim: --owner requires a value"
release_guard_err="$(t release --dir 2>&1 >/dev/null || true)"
assert_contains "release refuses a trailing --dir" "$release_guard_err" "release: --dir requires a value"

section "--flag=VALUE long form"
# The space-separated form refuses any value beginning with --, so such
# values are only expressible through the long form; it must round-trip
# verbatim while the space form stays exactly as it is today.
escdir="$ROOT/longform/.tasks"
t init --dir="$escdir" >/dev/null
f_esc1="$(new_path --name=--force --status=Ready --priority=High --dir="$escdir")"
[[ -f "$f_esc1" ]] && ok "new accepts long-form options" || bad "new accepts long-form options"
assert_contains "new --name=--force writes the raw name" "$(head -1 "$f_esc1")" "# Task: --force"
assert_contains "new --name=--force writes the raw objective" "$(cat "$f_esc1")" "[$(id_of "$f_esc1")] --force"
assert_contains "new --status= writes the status" "$(cat "$f_esc1")" "**Status:** Ready"
assert_contains "new --priority= writes the priority" "$(cat "$f_esc1")" "**Priority:** High"
f_esc2="$(new_path --name "Long Form Target")"
[[ -f "$f_esc2" ]] && ok "long and space forms mix in one invocation" || bad "long and space forms mix in one invocation"
t render --dir="$escdir" >/dev/null
assert_contains "render --dir= rebuilds the requested board" "$(cat "$escdir/dashboard.md")" "--force"
t set --dir="$escdir" "$(basename "$f_esc1")" Status=Blocked "Status Reason=long form probe" >/dev/null
assert_contains "set --dir= applies to the requested board" "$(grep -oP '^\*\*Status:\*\*\s+\K.*' "$f_esc1")" "Blocked"
t claim --dir="$escdir" "$(basename "$f_esc1")" --owner=sess-longform >/dev/null
assert_contains "claim --owner= writes the owner" "$(grep -oP '^\*\*Owner:\*\*\s+\K.*' "$f_esc1")" "sess-longform"
TASKS_SESSION=sess-longform t release --dir="$escdir" "$(basename "$f_esc1")" --generation "$(gen_of "$f_esc1")" >/dev/null
assert_eq "release --dir= clears the owner" "" "$(grep -oP '^\*\*Owner:\*\*\s+\K.*' "$f_esc1" || true)"
show_esc="$(t show --dir="$escdir" "$(basename "$f_esc1")")"
assert_contains "show --dir= reads the requested board" "$show_esc" "# Task: --force"
t log --dir="$escdir" "$(basename "$f_esc1")" --from=Worker-LF3 "Long form dir log" >/dev/null
assert_contains "log --dir= and --from= apply together" "$(cat "$f_esc1")" "Worker-LF3: Long form dir log"
printf 'Long form dir edit body\n' | t edit --dir="$escdir" "$(basename "$f_esc1")" --section=Objective >/dev/null
assert_contains "edit --dir= and --section= apply together" "$(cat "$f_esc1")" "Long form dir edit body"
printf 'Long form dir report body\n' | t report --dir="$escdir" "$(basename "$f_esc1")" --slug=dir-lf --digest="dir long form" >/dev/null
[[ -f "$escdir/reports/$(basename "$f_esc1")/01-dir-lf.md" ]] \
	&& ok "report --dir= deposits under the requested board" || bad "report --dir= deposits under the requested board"
printf 'Long form report body\n' | t report "$f_esc2" --slug=long-form --from=Worker-LF --digest="equals = inside" >/dev/null
[[ -f "$TASKS_DIR/reports/$(basename "$f_esc2")/01-long-form.md" ]] \
	&& ok "report --slug= deposits the file" || bad "report --slug= deposits the file"
assert_contains "report --from= attributes the entry" "$(cat "$f_esc2")" "Worker-LF: Report"
assert_contains "report --digest= keeps equals signs" "$(cat "$f_esc2")" "**Digest:** equals = inside"
t log "$f_esc2" --from=Worker-LF2 "Long form log entry" >/dev/null
assert_contains "log --from= headings the worker" "$(cat "$f_esc2")" "Worker-LF2: Long form log entry"
printf 'Long form section body\n' | t edit "$f_esc2" --section=Objective >/dev/null
assert_contains "edit --section= replaces the body" "$(cat "$f_esc2")" "Long form section body"
show_lf="$(t show "$f_esc2" --tail=1)"
assert_eq "show --tail=1 prints one entry" "1" "$(grep -c '^### ' <<<"$show_lf")"
assert_contains "show --tail= includes the newest entry" "$show_lf" "Worker-LF2: Long form log entry"
refuse "new rejects an empty --name= value" new --name=
refuse "report rejects an empty --slug= value" report "$f_esc2" --slug= --digest d
refuse "new rejects an unknown long-form option" new --bogus=x
assert_contains "usage documents the long-form escape" "$(t help)" '--name=--force'

section "concurrent set serializes (no lost update)"
f_cs="$(new_path --name "Concurrency Set Target")"
concdir="$(mktemp -d)"
concfail=0
file_field() { grep -oP "^\\*\\*$1:\\*\\*\\s+\\K.*" "$f_cs"; }
board_cell() { grep -F 'Concurrency Set Target' "$DASH" | cut -d'|' -f"$1" | sed 's/^[[:space:]]*//; s/[[:space:]]*$//'; }
for round in 1 2 3 4 5 6 7 8 9 10 11 12; do
	# Two writers update concurrently: one rewrites Priority, the other
	# Updated. A stale read-modify-write reverts the other writer's field
	# while both exit 0; under the board lock both values land no matter
	# which writer goes first, so any mismatch is a lost update.
	t set "$f_cs" Priority=Medium Updated="2020-01-01 00:00" >/dev/null
	t set "$f_cs" Priority=High Updated="2030-01-01 12:00" >"$concdir/a.out" 2>&1 &
	a_pid=$!
	t set "$f_cs" Updated="2030-01-01 12:00" >"$concdir/b.out" 2>&1 &
	b_pid=$!
	wait "$a_pid"; a_code=$?
	wait "$b_pid"; b_code=$?
	[[ "$a_code" == 0 && "$b_code" == 0 ]] || concfail=$((concfail + 1))
	[[ "$(file_field Priority)" == "High" ]] || concfail=$((concfail + 1))
	[[ "$(file_field Updated)" == "2030-01-01 12:00" ]] || concfail=$((concfail + 1))
	# The same lock covers each render, so the dashboard row must equal the file.
	[[ "$(board_cell 3)" == "$(file_field Priority)" ]] || concfail=$((concfail + 1))
	[[ "$(board_cell 5)" == "$(file_field Updated)" ]] || concfail=$((concfail + 1))
done
assert_eq "concurrent set loses no update across rounds" "0" "$concfail"
rm -rf "$concdir"

section "status enum validation"
refuse "set rejects an unknown status" set "$f_cs" Status=Bogus
assert_contains "rejected status leaves the file untouched" \
	"$(grep -oP '^\*\*Status:\*\*\s+\K.*' "$f_cs")" "Triage"
refuse "new rejects an unknown status" new --name "Bogus Status Task" --status Bogus
if t set "$f_cs" Status=Blocked "Status Reason=enum probe" >/dev/null 2>&1; then ok "set accepts a valid status"; else bad "set accepts a valid status"; fi
t set "$f_cs" Status=Triage >/dev/null

section "priority enum validation"
# The Priority vocabulary is pinned to the corpus's own set (Low, Medium,
# High); new and set must reject anything else before any write lands.
f_pri="$(new_path --name "Priority Enum Target")"
pri_before="$(cat "$f_pri")"
pri_err="$(t new --name "Bad Priority" --priority Critical 2>&1 >/dev/null || true)"
refuse "new rejects an unknown priority" new --name "Bad Priority" --priority Critical
assert_contains "new's priority refusal names the vocabulary" "$pri_err" "valid: Low, Medium, High"
pri_err="$(t set "$f_pri" Priority=Critical 2>&1 >/dev/null || true)"
refuse "set rejects an unknown priority" set "$f_pri" Priority=Critical
assert_contains "set's priority refusal names the vocabulary" "$pri_err" "valid: Low, Medium, High"
assert_eq "rejected priorities leave the file byte-identical" "$pri_before" "$(cat "$f_pri")"
refuse "set rejects an empty-value Priority pair" set "$f_pri" Priority=
if t set "$f_pri" Priority=High >/dev/null 2>&1; then ok "set accepts a valid priority"; else bad "set accepts a valid priority"; fi
f_pri_low="$(new_path --name "Low Priority Task" --priority Low)"
assert_contains "new writes a valid priority" "$(grep -oP '^\*\*Priority:\*\*\s+\K.*' "$f_pri_low")" "Low"
rm -f "$f_pri" "$f_pri_low"
t render >/dev/null

section "set: Progress must be N% form"
# The render's percent normalization is a legacy-file fallback, not a
# license for set: a bare number is refused outright instead of landing
# unmarked and getting silently coerced at render time.
f_prg="$(new_path --name "Progress Format Target")"
prg_before="$(cat "$f_prg")"
prg_err="$(t set "$f_prg" Progress=45 2>&1 >/dev/null || true)"
refuse "set rejects a bare-number Progress" set "$f_prg" Progress=45
assert_contains "bare-number refusal names the N% contract" "$prg_err" "Progress must be an N% percentage"
refuse "set rejects a non-numeric Progress" set "$f_prg" Progress=half
refuse "set rejects a spaced Progress suffix" set "$f_prg" "Progress=45 %"
refuse "set validates Progress before applying other pairs" set "$f_prg" Priority=High Progress=45
assert_not_contains "a refused Progress writes none of the batch" "$(cat "$f_prg")" "**Priority:** High"
assert_eq "rejected Progress values leave the file byte-identical" "$prg_before" "$(cat "$f_prg")"
t set "$f_prg" Progress=45% >/dev/null
assert_contains "N%-form Progress still lands" "$(grep -oP '^\*\*Progress:\*\*\s+\K.*' "$f_prg")" "45%"
prg_err="$(t set "$f_prg" Progress=101% 2>&1 >/dev/null || true)"
refuse "set rejects Progress above 100" set "$f_prg" Progress=101%
assert_contains "the range refusal names the 0-100 bound" "$prg_err" "Progress must be 0-100 inclusive"
refuse "set rejects far-out-of-range Progress" set "$f_prg" Progress=456%
t set "$f_prg" Progress=100% >/dev/null
assert_contains "Progress 100% lands" "$(grep -oP '^\*\*Progress:\*\*\s+\K.*' "$f_prg")" "100%"
t set "$f_prg" Progress=0% >/dev/null
assert_contains "Progress 0% lands" "$(grep -oP '^\*\*Progress:\*\*\s+\K.*' "$f_prg")" "0%"
t set "$f_prg" Progress= >/dev/null
assert_eq "Progress deletion stays allowed" "0" "$(grep -c '^\*\*Progress:\*\*' "$f_prg")"
rm -f "$f_prg"
t render >/dev/null

section "new: --name must be a single line"
# The name titles the level-1 heading and the dashboard row; a newline
# would inject bogus structure into both, so it is refused outright.
nl_before="$(ls "$TASKS_DIR/current" | wc -l)"
nl_err="$(t new --name "$(printf 'two\nlines')" 2>&1 >/dev/null || true)"
refuse "new rejects a multi-line --name" new --name "$(printf 'two\nlines')"
assert_contains "multi-line refusal states the single-line contract" "$nl_err" "--name must be a single line"
refuse "new rejects a CR-bearing --name" new --name "$(printf 'cr\rname')"
assert_eq "rejected names create no file" "$nl_before" "$(ls "$TASKS_DIR/current" | wc -l)"

section "new: --status is restricted to Triage and Ready outside the test seam"
# Creation admits only the two intake states: deeper states are lifecycle
# positions (set and close), a directly created Blocked file
# would skip the reason coupling, and a directly created terminal file
# would carry no closure stamps. Probes run with the clock seam unset, in
# production conditions, via env -u like the CLI-owned-fields guard above;
# the battery's own fixtures (created under the exported TASKS_TEST_CLOCK)
# keep the full vocabulary through the seam.
nst_before="$(ls "$TASKS_DIR/current" | wc -l)"
nst_err="$(env -u TASKS_TEST_CLOCK "$TASKS_BIN" new --name "IP Status Probe" --status "In Progress" 2>&1 >/dev/null || true)"
assert_contains "new refuses --status In Progress outside the seam" "$nst_err" "--status accepts only Triage or Ready"
assert_contains "the refusal names the lifecycle route" "$nst_err" "set and close"
nst_err="$(env -u TASKS_TEST_CLOCK "$TASKS_BIN" new --name "Blocked Status Probe" --status Blocked 2>&1 >/dev/null || true)"
assert_contains "new refuses --status Blocked outside the seam" "$nst_err" "--status accepts only Triage or Ready"
nst_err="$(env -u TASKS_TEST_CLOCK "$TASKS_BIN" new --name "Cancelled Status Probe" --status Cancelled 2>&1 >/dev/null || true)"
assert_contains "new refuses --status Cancelled outside the seam" "$nst_err" "--status accepts only Triage or Ready"
nst_err="$(env -u TASKS_TEST_CLOCK "$TASKS_BIN" new --name "Completed Status Probe" --status Completed 2>&1 >/dev/null || true)"
assert_contains "new refuses --status Completed outside the seam" "$nst_err" "--status accepts only Triage or Ready"
assert_eq "the refused creations left no files behind" "$nst_before" "$(ls "$TASKS_DIR/current" | wc -l)"
if env -u TASKS_TEST_CLOCK "$TASKS_BIN" new --name "IP Status Probe" --status "In Progress" </dev/null >/dev/null 2>&1; then bad "new --status In Progress exits nonzero outside the seam"; else ok "new --status In Progress exits nonzero outside the seam"; fi
nst_f="$(env -u TASKS_TEST_CLOCK "$TASKS_BIN" new --name "Ready Status Probe" --status Ready | sed -n '2p')"
assert_contains "new accepts --status Ready outside the seam" "$(grep -oP '^\*\*Status:\*\*\s+\K.*' "$nst_f")" "Ready"
nst_t="$(env -u TASKS_TEST_CLOCK "$TASKS_BIN" new --name "Triage Status Probe" --status Triage | sed -n '2p')"
assert_contains "new accepts --status Triage outside the seam" "$(grep -oP '^\*\*Status:\*\*\s+\K.*' "$nst_t")" "Triage"
nst_d="$(env -u TASKS_TEST_CLOCK "$TASKS_BIN" new --name "Default Status Probe" | sed -n '2p')"
assert_contains "the default status stays Triage outside the seam" "$(grep -oP '^\*\*Status:\*\*\s+\K.*' "$nst_d")" "Triage"
nst_s="$(new_path --name "Seam Status Probe" --status "In Progress")"
assert_contains "the seam admits deeper states for fixtures" "$(grep -oP '^\*\*Status:\*\*\s+\K.*' "$nst_s")" "In Progress"
rm -f "$nst_f" "$nst_t" "$nst_d" "$nst_s"
t render >/dev/null

section "set: Owner is claim-owned"
# Ownership never moves through set: the Owner field is written by claim
# (atomically, alongside its O_EXCL sidecar) and cleared by release. The
# refusal is unconditional - it does not open under the battery's clock
# seam, which exists for timeline backdating, not ownership.
f_own="$(new_path --name "Owner Guard Target")"
own_before="$(cat "$f_own")"
own_err="$(t set "$f_own" Owner=ghost-session 2>&1 >/dev/null || true)"
refuse "set refuses an Owner write" set "$f_own" Owner=ghost-session
assert_contains "Owner refusal names the claim path" "$own_err" "'tasks claim' and 'tasks release'"
own_err="$(t set "$f_own" Owner= 2>&1 >/dev/null || true)"
refuse "set refuses Owner deletion too" set "$f_own" Owner=
assert_contains "Owner deletion refusal names the claim path too" "$own_err" "claim-owned"
assert_eq "Owner refusals leave the file byte-identical" "$own_before" "$(cat "$f_own")"
if t claim "$f_own" --owner claim-owner >/dev/null 2>&1; then ok "claim stays the ownership write path"; else bad "claim stays the ownership write path"; fi
assert_contains "claim sets Owner" "$(grep -oP '^\*\*Owner:\*\*\s+\K.*' "$f_own")" "claim-owner"
TASKS_SESSION=claim-owner t release "$f_own" --generation "$(gen_of "$f_own")" >/dev/null
rm -f "$f_own"
t render >/dev/null

section "terminal status transitions release a live claim"
# Mirroring close: a terminal task owns nothing. A Cancelled transition
# through set is the one terminal write that would otherwise leave the
# sidecar behind (Completed goes through close, and the seam-admitted
# Completed pair is pinned for the same guarantee).
f_t1="$(new_path --name "Terminal Release Target")"
t claim "$f_t1" --owner sess-terminal >/dev/null
TASKS_SESSION=sess-terminal t set "$f_t1" --generation "$(gen_of "$f_t1")" Status=Cancelled "Status Reason=terminal probe" >/dev/null
[[ ! -f "$f_t1.claim" ]] && ok "set to Cancelled removes the claim sidecar" || bad "set to Cancelled removes the claim sidecar"
assert_eq "set to Cancelled leaves Owner present and empty" "1" "$(grep -c '^\*\*Owner:\*\*$' "$f_t1")"
assert_contains "set to Cancelled lands the status" "$(grep -oP '^\*\*Status:\*\*\s+\K.*' "$f_t1")" "Cancelled"
f_t2="$(new_path --name "Terminal Completed Target")"
t claim "$f_t2" --owner sess-completed >/dev/null
TASKS_SESSION=sess-completed t set "$f_t2" --generation "$(gen_of "$f_t2")" Status=Completed >/dev/null
[[ ! -f "$f_t2.claim" ]] && ok "set to Completed removes the claim sidecar" || bad "set to Completed removes the claim sidecar"
assert_eq "set to Completed leaves Owner present and empty" "1" "$(grep -c '^\*\*Owner:\*\*$' "$f_t2")"
# The G15 narrowing on the terminal-set arm: a foreign transition into a
# terminal status refuses on a live claim and routes to reclaim, the
# owner's own tokenless transition refuses too (identity strings
# replay), and the owner's own transition with the claim's token
# releases.
f_t5="$(new_path --name "Foreign Terminal Set Target")"
t claim "$f_t5" --owner sess-holder >/dev/null
fset_err="$(TASKS_SESSION=sess-foreign t set "$f_t5" Status=Cancelled "Status Reason=foreign probe" 2>&1 >/dev/null || true)"
[[ -f "$f_t5.claim" ]] && ok "a foreign terminal-set leaves the claim intact" || bad "a foreign terminal-set leaves the claim intact"
assert_contains "the foreign terminal-set refusal names the recorded owner" "$fset_err" "sess-holder"
assert_contains "the foreign terminal-set refusal routes recovery to reclaim" "$fset_err" "reclaim"
assert_contains "the refused foreign set leaves the status open" "$(grep -oP '^\*\*Status:\*\*\s+\K.*' "$f_t5")" "Triage"
fset_tok_err="$(TASKS_SESSION=sess-holder t set "$f_t5" Status=Cancelled "Status Reason=own probe" 2>&1 >/dev/null || true)"
[[ -f "$f_t5.claim" ]] && ok "the owner's tokenless terminal-set leaves the claim intact" || bad "the owner's tokenless terminal-set leaves the claim intact"
assert_contains "the owner's tokenless terminal-set is refused with the token requirement" "$fset_tok_err" "--generation"
TASKS_SESSION=sess-holder t set "$f_t5" --generation "$(gen_of "$f_t5")" Status=Cancelled "Status Reason=own probe" >/dev/null
[[ ! -f "$f_t5.claim" ]] && ok "the owner's own tokened terminal set releases the claim" || bad "the owner's own tokened terminal set releases the claim"
# The flip (TASKS-2) on the terminal-set arm: a stale token from a
# foreign identity still dies on the ABA guard first, and a foreign
# session holding the claim's current token completes the transition.
f_t6="$(new_path --name "Tokened Foreign Terminal Set Target")"
t claim "$f_t6" --owner sess-holder >/dev/null
t6_stale="$(gen_of "$f_t6")"
TASKS_SESSION=manager t reclaim "$f_t6" --owner sess-successor >/dev/null
fset6_err="$(TASKS_SESSION=sess-foreign t set "$f_t6" --generation "$t6_stale" Status=Cancelled "Status Reason=stale probe" 2>&1 >/dev/null || true)"
[[ -f "$f_t6.claim" ]] && ok "a stale token's foreign terminal-set leaves the claim intact" || bad "a stale token's foreign terminal-set leaves the claim intact"
assert_contains "a stale token's foreign terminal-set trips the ABA guard first" "$fset6_err" "generation mismatch"
TASKS_SESSION=sess-foreign t set "$f_t6" --generation "$(gen_of "$f_t6")" Status=Cancelled "Status Reason=foreign probe" >/dev/null
[[ ! -f "$f_t6.claim" ]] && ok "the tokened foreign terminal-set releases the claim" || bad "the tokened foreign terminal-set releases the claim"
assert_contains "the tokened foreign terminal-set lands the status" "$(grep -oP '^\*\*Status:\*\*\s+\K.*' "$f_t6")" "Cancelled"
f_t3="$(new_path --name "Stale Claim On Terminal")"
t set "$f_t3" Status=Cancelled "Status Reason=stale probe" >/dev/null
printf 'sess-stale\n' >"$f_t3.claim"
t set "$f_t3" Priority=High >/dev/null
[[ ! -f "$f_t3.claim" ]] && ok "a set on an already-terminal file releases its stale sidecar" || bad "a set on an already-terminal file releases its stale sidecar"
f_t4="$(new_path --name "Open Set Claim Target")"
t claim "$f_t4" --owner sess-open >/dev/null
t set "$f_t4" Priority=High >/dev/null
[[ -f "$f_t4.claim" ]] && ok "an open-status set keeps the live claim" || bad "an open-status set keeps the live claim"
TASKS_SESSION=sess-open t release "$f_t4" --generation "$(gen_of "$f_t4")" >/dev/null
rm -f "$f_t1" "$f_t2" "$f_t3" "$f_t4" "$f_t5" "$f_t6"
t render >/dev/null

section "set: unknown header keys are rejected before any write"
f_kv="$(new_path --name "Set Validation Target")"
kv_hdr() { awk '/^## /{exit} {print}' "$f_kv"; }
kv_before="$(cat "$f_kv")"
kv_err="$(t set "$f_kv" "StatusReason=blocked for probe" 2>&1 >/dev/null || true)"
assert_contains "set rejects the no-space Status Reason variant" "$kv_err" "unknown header key: StatusReason"
assert_contains "key refusal names the canonical fields" "$kv_err" "Status Reason"
refuse "set rejects an unknown key" set "$f_kv" Bogus=1
refuse "set rejects an empty key" set "$f_kv" "=value"
refuse "set validates every pair before writing" set "$f_kv" Priority=High Bogus=1
assert_not_contains "all-or-nothing refusal applies no valid pair" "$(kv_hdr)" "**Priority:** High"
assert_eq "rejected sets leave the file byte-identical" "$kv_before" "$(cat "$f_kv")"
assert_eq "rejected sets leave no temp file behind" "" \
	"$(ls "$TASKS_DIR/current" | grep -F "$(basename "$f_kv")." || true)"

section "set: empty value deletes the field; Status and Status Reason are coupled"
t set "$f_kv" Status=Blocked "Status Reason=blocked for probe" >/dev/null
assert_contains "spaced Status Reason key writes the field" "$(kv_hdr)" "**Status Reason:** blocked for probe"
t set "$f_kv" Status=Ready "Status Reason=" >/dev/null
assert_not_contains "empty value deletes the stale reason" "$(kv_hdr)" "**Status Reason:**"
assert_not_contains "the no-space variant never appears" "$(kv_hdr)" "**StatusReason:**"
assert_contains "unblocking lands the status" "$(grep -oP '^\*\*Status:\*\*\s+\K.*' "$f_kv")" "Ready"
t set "$f_kv" Status=Blocked "Status Reason=second block" >/dev/null
t set "$f_kv" Status=Ready >/dev/null
assert_not_contains "leaving Blocked without a reason pair drops it" "$(kv_hdr)" "**Status Reason:**"
kv_blocked_before="$(cat "$f_kv")"
refuse "Blocked without a Status Reason is rejected" set "$f_kv" Status=Blocked
assert_contains "Blocked refusal demands a reason" \
	"$(t set "$f_kv" Status=Blocked 2>&1 >/dev/null || true)" "Status Reason"
assert_eq "rejected Blocked transition leaves the file byte-identical" "$kv_blocked_before" "$(cat "$f_kv")"
t set "$f_kv" Status=Blocked "Status Reason=work stopped on dependency" >/dev/null
assert_contains "Blocked with a same-call reason lands both fields" "$(kv_hdr)" \
	"**Status Reason:** work stopped on dependency"
t set "$f_kv" Status=Blocked >/dev/null
assert_contains "re-Blocking with the reason already on file keeps it" "$(kv_hdr)" \
	"**Status Reason:** work stopped on dependency"
refuse "Blocked with an emptied reason pair is rejected" set "$f_kv" Status=Blocked "Status Reason="
kv_reason_before="$(cat "$f_kv")"
refuse "an explicit reason on a non-Blocked status is rejected" set "$f_kv" Status=Ready "Status Reason=still stuck"
assert_eq "reason-status mismatch refusal leaves the file byte-identical" "$kv_reason_before" "$(cat "$f_kv")"
t set "$f_kv" Status=Ready "Status Reason=" >/dev/null
assert_not_contains "explicit empty reason while unblocking deletes it" "$(kv_hdr)" "**Status Reason:**"
t set "$f_kv" "Status Reason=" >/dev/null
assert_not_contains "deleting an absent reason field stays absent" "$(kv_hdr)" "**Status Reason:**"
assert_not_contains "deleting an absent reason inserts no empty duplicate" "$(kv_hdr)" "**StatusReason:**"
assert_eq "deleting an absent field leaves one Updated line" "1" \
	"$(grep -c '^\*\*Updated:\*\*' "$f_kv")"
t set "$f_kv" Updated="2020-01-01 00:00" >/dev/null
t set "$f_kv" Updated= >/dev/null
kv_updated="$(grep -oP '^\*\*Updated:\*\*\s+\K.*' "$f_kv")"
[[ "$kv_updated" == "$(clock_today)"* ]] \
	&& ok "an emptied Updated= pair refreshes instead of deleting" \
	|| bad "an emptied Updated= pair refreshes instead of deleting (got [$kv_updated])"

section "set: re-inserted template fields land at their canonical slot"
# A field deleted with Key= must re-insert at its template position (the
# new-task scaffold's order), never at end of header; the dashboard parser
# and humans both key on that order.
f_pos="$(new_path --name "Canonical Insert Target")"
t set "$f_pos" "Checkpoint Gating=none" >/dev/null
pos_order() {
	awk '/^## /{exit} {if (match($0, /^\*\*[^*:]+:\*\*/)) print substr($0, RSTART+2, RLENGTH-5)}' "$f_pos"
}
POS_CANONICAL_ORDER="$(printf '%s\n' Created Status Priority Progress Owner "Checkpoint Gating" Updated "Latest Update")"
# Ownership refuses set (claim-owned), so the deletion/re-insert legs of
# this ordering pin drive the internal writer seam directly, the same
# sanctioned sourcing pattern the set_header_field section below uses:
# the subject is write_header_fields slot behavior, not the ownership
# protocol, and claim/release legs of the pin follow unchanged.
owner_seam() { # value; set or clear the fixture's Owner through the sourced writer seam
	local value="$1"
	(
		set -euo pipefail
		source "$TASKS_BIN" help >/dev/null 2>&1
		set_header_field "$f_pos" "Owner" "$value"
	)
}
owner_seam ""
assert_not_contains "Owner deletion removes the field" "$(awk '/^## /{exit}{print}' "$f_pos")" "**Owner:**"
owner_seam "worker-pos"
assert_eq "re-set Owner lands in canonical order" "$POS_CANONICAL_ORDER" "$(pos_order)"
owner_seam ""
t claim "$f_pos" --owner claim-pos >/dev/null
assert_eq "claimed Owner lands in canonical order" "$POS_CANONICAL_ORDER" "$(pos_order)"
TASKS_SESSION=claim-pos t release "$f_pos" --generation "$(gen_of "$f_pos")" >/dev/null
assert_eq "release keeps Owner in canonical order" "$POS_CANONICAL_ORDER" "$(pos_order)"
owner_seam ""
t release "$f_pos" >/dev/null
assert_eq "blank-path Owner insert lands in canonical order" "$POS_CANONICAL_ORDER" "$(pos_order)"
assert_eq "blank-path Owner insert writes the bare field" "1" "$(grep -c '^\*\*Owner:\*\*$' "$f_pos")"
t set "$f_pos" "Latest Update=" >/dev/null
t set "$f_pos" "Latest Update=restored" >/dev/null
assert_eq "re-set Latest Update falls back to end of header" "$POS_CANONICAL_ORDER" "$(pos_order)"
rm -f "$f_pos"
t render >/dev/null

section "set: backslash values survive verbatim"
f_bs="$(new_path --name "Backslash Target")"
# Checkpoint Gating and Duration are the free-form carriers here (the
# subject is backslash survival through the header writer, not the field
# semantics; Duration admits fixture values under the battery's clock seam).
t set "$f_bs" 'Checkpoint Gating=c\\d' 'Duration=e\tf' >/dev/null
assert_contains "double backslash in a set value survives verbatim" \
	"$(grep -m1 '^\*\*Checkpoint Gating:' "$f_bs")" 'Checkpoint Gating:** c\\d'
assert_contains "backslash-t in a set value survives verbatim" \
	"$(grep -m1 '^\*\*Duration:' "$f_bs")" 'Duration:** e\tf'
rm -f "$f_bs"
t render >/dev/null

section "malformed header resilience"
malformed="$TASKS_DIR/current/20240101-1100-malformed-header.md"
cat >"$malformed" <<'EOF'
# Task: Malformed Header

**Status:**Weird No Space
**Priority:**Medium
**Updated:** 2024-01-01 11:00

## Objective
EOF
if t render >/dev/null 2>&1; then ok "render survives a malformed header"; else bad "render survives a malformed header"; fi
assert_contains "malformed status falls back to the Triage lane" \
	"$(awk '/^## Triage/{f=1} /^## Ready/{f=0} f' <"$DASH")" "Malformed Header"
mal_row="$(grep -F 'Malformed Header' "$DASH")"
assert_contains "malformed priority falls back to the default" "$mal_row" "| Medium |"
rm -f "$malformed"
t render >/dev/null

section "pipes and brackets in names/values render escaped"
f_pipe="$(new_path --name "Piped | Name ](evil")"
pipe_row="$(grep -F 'Piped' "$DASH")"
assert_contains "pipe and brackets in name are escaped" "$pipe_row" 'Piped \| Name \](evil'
assert_not_contains "raw pipe does not split the name cell" "$pipe_row" "Piped | Name"
if t set "$f_pipe" Status=Completed Completed="2026-06-15 12:00" 'Duration=1h | 2m' >/dev/null 2>&1; then ok "set accepts a pipe-bearing value"; else bad "set accepts a pipe-bearing value"; fi
t render >/dev/null
pipe_row="$(grep -F 'Piped' "$DASH")"
assert_contains "pipe in field value is escaped" "$pipe_row" '1h \| 2m'
assert_not_contains "field pipe does not add a column" "$pipe_row" "1h | 2m"
# Repeated renders must stay byte-identical even with escaped content present
esc_before="$(cat "$DASH")"
t render >/dev/null
esc_after="$(cat "$DASH")"
assert_eq "render is byte-identical with escaped content on the board" "$esc_before" "$esc_after"
rm -f "$f_pipe"
t render >/dev/null

section "backslash names and numeric slugs keep task ID parity"
f_bs="$(new_path --name "Back\\slash Name")"
printf '%s\n' \
	"# Task: Twelve Factor" \
	"" \
	"**Created:** 2020-05-01 12:00" \
	"**Status:** Ready" \
	"**Priority:** Low" \
	"**Updated:** 2020-05-02 13:00" \
	"" \
	"## Work Log" \
	> "$TASKS_DIR/current/NSF-5-20260101-1200-12-factor.md"
printf '%s\n' \
	"# Task: Three Body" \
	"" \
	"**Created:** 2019-04-01 09:00" \
	"**Status:** Ready" \
	"**Priority:** Low" \
	"**Updated:** 2019-04-02 09:00" \
	"" \
	"## Work Log" \
	> "$TASKS_DIR/current/NSF-5-20190101-0100-3-body.md"
t render >/dev/null
bs_row="$(grep -F "$(id_of "$f_bs")" "$DASH")"
assert_contains "backslash in name is doubled in the cell" "$bs_row" 'Back\\slash Name'
assert_not_contains "single backslash does not survive in the cell" "$bs_row" "Back\slash Name"
nsf_rows="$(grep -F 'NSF-5: ' "$DASH" | cut -d'|' -f2)"
assert_contains "numeric-inner slug keeps its ID prefix" "$nsf_rows" "NSF-5: Twelve Factor"
assert_eq "numeric slugs sort chronologically in their lane" \
	"$(printf '%s\n' "$nsf_rows" | head -1)" \
	"$(printf '%s\n' "$nsf_rows" | grep -F 'Three Body')"
rm -f "$f_bs" "$TASKS_DIR/current/NSF-5-20260101-1200-12-factor.md" "$TASKS_DIR/current/NSF-5-20190101-0100-3-body.md"
t render >/dev/null

section "task ID extraction: bash mirror and assembler taskid() agree"
# Differential over adversarial basenames (numeric-only slugs, stamp
# forms with and without slugs, recreated stamps, segment-less names):
# one side runs the real bash mirror (task_id_of_basename, sourced from
# the script), the other the real assembler (render over fixture files,
# ID read back from the dashboard row's label). A disagreement would let
# a child declared by ID miss the very file the dashboard shows.
tid_names=("NUM-1.md" "NUM-2-20260101-1200.md" "NUM-3-20260101-1200-9-lives.md" \
	"NUM-4-20260101-1200-12.md" "NUM-5-20260101-1200-20260102-1300.md" \
	"NUM-6-20260101-1200-20260102-1300-again.md" "NUM-7-12.md" "NUM-8-2026.md" \
	"NUM-9-20260101-1200-lives.md" "9.md")
for fb in "${tid_names[@]}"; do
	printf '%s\n' "# Task: Tid Probe ${fb%.md}" "" "**Status:** Ready" "" "## Objective" \
		>"$TASKS_DIR/current/$fb"
done
t render >/dev/null
for fb in "${tid_names[@]}"; do
	tid_expected="$(task_id_of_basename "$fb")"
	tid_row="$(grep -F "(./current/$fb)" "$DASH")"
	tid_label="${tid_row#*| \[}"
	tid_label="${tid_label%%]*}"
	if [[ "$tid_label" == *": "* ]]; then tid_actual="${tid_label%%: *}"; else tid_actual=""; fi
	assert_eq "taskid extraction agrees on $fb" "$tid_expected" "$tid_actual"
done
rm -f "$TASKS_DIR/current/"NUM-*.md "$TASKS_DIR/current/9.md"
t render >/dev/null

section "claim recovery with a stale sidecar"
# BEHAVIOR CHANGE (G15, same landing as the pin rewrite): the stale sidecar's
# recovery used to be a bare foreign release; under generation-token claims
# it is the explicit manager reclaim, and the reclaimed owner's own release
# then clears the claim.
printf '%s\n' "stale-session" >"$f_cs.claim"
refuse "claim under a stale sidecar is rejected" claim "$f_cs" --owner newcomer
claim_err="$(t claim "$f_cs" --owner newcomer 2>&1 >/dev/null || true)"
assert_contains "rejection names the stale owner" "$claim_err" "stale-session"
TASKS_SESSION=manager t reclaim "$f_cs" --owner newcomer >/dev/null
assert_eq "reclaim takes over the stale claim" "newcomer" "$(sed -n '1p' "$f_cs.claim")"
TASKS_SESSION=newcomer t release "$f_cs" --generation "$(gen_of "$f_cs")" >/dev/null
[[ ! -f "$f_cs.claim" ]] && ok "the reclaimed owner's release removes the sidecar" || bad "the reclaimed owner's release removes the sidecar"
owner_now="$(grep -oP '^\*\*Owner:\*\*\s+\K.*' "$f_cs" || true)"
assert_eq "the reclaimed owner's release clears Owner" "" "${owner_now:-}"
	# With no sidecar present, a claim failure must be reported as a create
	# failure, not conflated with "already claimed". Root is immune to mode
	# bits, so under root the chmod cannot provoke the failure and the
	# assertions are skipped rather than run as happy-path no-ops.
	if ((EUID == 0)); then
		skip_test "permission failure is reported as a create failure (skipped under root)"
		skip_test "permission failure is not misreported as claimed (skipped under root)"
	else
		perm_dir="$TASKS_DIR/current"
		perm_mode="$(stat -c %a "$perm_dir")"
		chmod 500 "$perm_dir"
		perm_err="$(t claim "$f_cs" --owner someone 2>&1 >/dev/null || true)"
		chmod "$perm_mode" "$perm_dir"
		assert_contains "permission failure is reported as a create failure" "$perm_err" "cannot create"
		assert_not_contains "permission failure is not misreported as claimed" "$perm_err" "already claimed"
	fi
if t claim "$f_cs" --owner newcomer >/dev/null 2>&1; then ok "claim succeeds after stale release"; else bad "claim succeeds after stale release"; fi
TASKS_SESSION=newcomer t release "$f_cs" --generation "$(gen_of "$f_cs")" >/dev/null

section "render stays byte-identical across repeated runs"
before="$(cat "$DASH")"
t render >/dev/null
mid="$(cat "$DASH")"
t render >/dev/null
after="$(cat "$DASH")"
assert_eq "repeated renders are byte-identical" "$before" "$after"
assert_eq "render output is stable between runs" "$mid" "$after"

section "render: one awk pass per file, zero grep spawns"
spawn_dir="$ROOT/spawn-board"
t init --dir "$spawn_dir" >/dev/null
t new --dir "$spawn_dir" --name "Spawn Count Ready" --status Ready >/dev/null
t new --dir "$spawn_dir" --name "Spawn Count Wip" --status "In Progress" --priority High >/dev/null
t new --dir "$spawn_dir" --name "Spawn Count Done" --status Completed >/dev/null
printf '%s\n' \
	"# Task: Spawn Count Legacy" \
	"" \
	"*Created: 2020-06-01 09:00*" \
	"" \
	"## Work Log" \
	> "$spawn_dir/current/SPW-4-20200601-0900-spawn-count-legacy.md"
shim_dir="$ROOT/spawn-shim"
spawn_counts="$ROOT/spawn-counts"
mkdir -p "$shim_dir" "$spawn_counts"
write_spawn_shim() { # tool real_bin count_file; wrapper counts one invocation, then execs the real binary
	cat >"$shim_dir/$1" <<EOF
#!/bin/sh
printf x >>'$3'
exec '$2' "\$@"
EOF
	chmod +x "$shim_dir/$1"
}
write_spawn_shim awk "$(command -v awk)" "$spawn_counts/awk"
write_spawn_shim grep "$(command -v grep)" "$spawn_counts/grep"
count_spawns() { # count_file; shim invocation counter, zero when the tool never ran
	local count_file="$1"
	if [[ -f "$count_file" ]]; then wc -c <"$count_file"; else printf 0; fi
}
t render --dir "$spawn_dir" >/dev/null
unshimmed_board="$(cat "$spawn_dir/dashboard.md")"
PATH="$shim_dir:$PATH" "$TASKS_BIN" render --dir "$spawn_dir" >/dev/null
awk_spawns="$(count_spawns "$spawn_counts/awk")"
grep_spawns="$(count_spawns "$spawn_counts/grep")"
spawn_files=4
assert_eq "render spawns zero greps" "0" "$grep_spawns"
if ((awk_spawns <= spawn_files)); then
	ok "render spawns at most one awk per task file ($awk_spawns awk for $spawn_files files)"
else
	bad "render spawns at most one awk per task file ($awk_spawns awk for $spawn_files files)"
fi
assert_eq "shimmed render output equals the unshimmed render" "$unshimmed_board" "$(cat "$spawn_dir/dashboard.md")"

section "render: dash-leading relative --dir is guarded"
dash_dir="$ROOT/-board"
t init --dir "$dash_dir" >/dev/null
t new --dir "$dash_dir" --name "Dash Leading Board" >/dev/null
if (cd "$ROOT" && t render --dir "-board" >/dev/null); then
	ok "render succeeds on a dash-leading relative dir"
else
	bad "render succeeds on a dash-leading relative dir"
fi
[[ -f "$dash_dir/dashboard.md" ]] && ok "dash-leading board renders its dashboard" \
	|| bad "dash-leading board renders its dashboard"
if compgen -G "$dash_dir/dashboard.md.*" >/dev/null; then
	bad "dash-leading render leaves no dashboard temp behind"
else
	ok "dash-leading render leaves no dashboard temp behind"
fi
tilde_dir="$ROOT/~board"
t init --dir "$tilde_dir" >/dev/null
t new --dir "$tilde_dir" --name "Tilde Board" >/dev/null
if (cd "$ROOT" && t render --dir "~board" >/dev/null); then
	ok "render succeeds on a tilde-leading relative dir"
else
	bad "render succeeds on a tilde-leading relative dir"
fi
if compgen -G "$tilde_dir/dashboard.md.*" >/dev/null; then
	bad "tilde-leading render leaves no dashboard temp behind"
else
	ok "tilde-leading render leaves no dashboard temp behind"
fi

section "render: mid-render failure leaves no temp residue"
fail_dir="$ROOT/fail-board"
t init --dir "$fail_dir" >/dev/null
t new --dir "$fail_dir" --name "Failure Residue" --status Ready >/dev/null
t render --dir "$fail_dir" >/dev/null
board_before="$(cat "$fail_dir/dashboard.md")"
fail_shim="$ROOT/fail-shim"
mkdir -p "$fail_shim"
printf '#!/bin/sh\nexit 1\n' >"$fail_shim/sort"
chmod +x "$fail_shim/sort"
if PATH="$fail_shim:$PATH" "$TASKS_BIN" render --dir "$fail_dir" >/dev/null 2>&1; then
	bad "render fails when sort fails"
else
	ok "render fails when sort fails"
fi
if compgen -G "$fail_dir/dashboard.md.*" >/dev/null; then
	bad "failed render leaves no dashboard temp residue"
else
	ok "failed render leaves no dashboard temp residue"
fi
assert_eq "failed render leaves the board file untouched" "$board_before" "$(cat "$fail_dir/dashboard.md")"

section "multi-key header writes commit in one pass"
mk_dir="$ROOT/mk-board"
t init --dir "$mk_dir" >/dev/null
mkfile="$(basename "$(new_path --name "Multi Key Target" --status Ready --dir "$mk_dir")")"
mk_shim="$ROOT/mk-shim"
mk_counts="$ROOT/mk-counts"
mkdir -p "$mk_shim" "$mk_counts"
# write_spawn_shim writes into the spawn section's shim_dir global; point
# it at this section's shim directory before reusing it.
shim_dir="$mk_shim"
write_spawn_shim awk "$(command -v awk)" "$mk_counts/awk"
count_reset() { rm -f "$mk_counts/awk"; }
count_awks() { count_spawns "$mk_counts/awk"; }
# Composition per command: set = one whole-file header rewrite awk + one
# render assembler awk (the Status/Reason prelookups read the header in
# pure bash, spawning nothing); claim and release = one rewrite awk + one
# render assembler awk. At N+1 per-key passes these counts are strictly
# higher, so the exact totals pin the single-pass writer.
PATH="$mk_shim:$PATH" "$TASKS_BIN" set --dir "$mk_dir" "$mkfile" \
	"Status=In Progress" Priority=High Progress=25% >/dev/null
assert_eq "multi-pair set runs one rewrite awk" "2" "$(count_awks)"
count_reset
PATH="$mk_shim:$PATH" "$TASKS_BIN" claim --dir "$mk_dir" "$mkfile" --owner alice >/dev/null
# One rewrite awk + one render assembler awk + two ledger-event awk (the
# claim lifecycle's acquired/started records, one escaper pass each).
assert_eq "claim runs one rewrite awk beside its two event awk" "4" "$(count_awks)"
count_reset
PATH="$mk_shim:$PATH" TASKS_SESSION=alice "$TASKS_BIN" release --dir "$mk_dir" "$mkfile" --generation "$(sed -n 's/^generation //p' "$mk_dir/current/$mkfile.claim")" >/dev/null
# Write + render + the released/completed pair + the single completed-
# provenance pass over the file + the pairing scan over the ledger tail.
assert_eq "release runs one rewrite awk beside its event awk" "6" "$(count_awks)"
# Simultaneously-missing keys must land in canonical template order at
# their shared insertion anchor, exactly as the old sequential per-key
# passes did (Completed precedes Duration in TEMPLATE_HEADER_FIELDS).
t set --dir "$mk_dir" "$mkfile" "Duration=1h" "Completed=2026-09-21 10:00" >/dev/null
mk_fields="$(grep -oP '^\*\*(?:Completed|Duration):' "$mk_dir/current/$mkfile" | tr -d '*:')"
assert_eq "simultaneously-missing keys insert in canonical order" \
	"$(printf 'Completed\nDuration')" "$mk_fields"

section "set_header_field deletes on an empty value (internal seam)"
sf_dir="$ROOT/seam-board"
t init --dir "$sf_dir" >/dev/null
sfname="$(basename "$(new_path --name "Seam Fix Probe" --status Ready --dir "$sf_dir")")"
sffile="$sf_dir/current/$sfname"
grep -q '^\*\*Progress:\*\*' "$sffile" && ok "probe file carries the Progress field" \
	|| bad "probe file carries the Progress field"
(
	# Sourcing the script runs main with the given arguments; help is the
	# harmless no-op that leaves every function defined in this subshell,
	# including the internal writer seam no CLI path drives with an empty
	# value (cmd_edit's refresh always passes $(now)).
	set -euo pipefail
	source "$TASKS_BIN" help >/dev/null 2>&1
	set_header_field "$sffile" "Progress" ""
)
if grep -q '^\*\*Progress:\*\*' "$sffile"; then
	bad "empty-value set_header_field removes the field line"
else
	ok "empty-value set_header_field removes the field line"
fi
rm -rf "$sf_dir"

section "report: deposit path, numbering, Work Log entry"
f_rp="$(new_path --name "Report Deposit Target")"
rpbase="$(basename "$f_rp")"
rpdir="$TASKS_DIR/reports/$rpbase"
t set "$f_rp" Updated="2020-01-01 00:00" >/dev/null
contentfile="$ROOT/report-content.md"
cat >"$contentfile" <<'EOF'
## Findings

- Recon found the CLI patterns

## Decisions

- None needed

## Blocks

- None

## Next

- Implement
EOF
rep1="$(t report "$f_rp" --slug recon --from Worker-A --digest "Recon findings recorded" "$contentfile")"
assert_eq "report prints the deposit path" "$TASKS_DIR/reports/$rpbase/01-recon.md" "$rep1"
[[ -f "$rep1" ]] && ok "report deposits the file at the spec path" || bad "report deposits the file at the spec path"
assert_contains "report content is deposited verbatim" "$(cat "$rep1")" "Recon found the CLI patterns"
entry_line="$(grep -E '^### [0-9]{4}-[0-9]{2}-[0-9]{2} [0-9]{2}:[0-9]{2}: Worker-A: Report$' "$f_rp" || true)"
[[ -n "$entry_line" ]] && ok "report appends the pinned entry heading" || bad "report appends the pinned entry heading"
assert_contains "entry links the deposit via ../reports/" "$(cat "$f_rp")" \
	"**Report:** [01-recon.md](../reports/$rpbase/01-recon.md)"
assert_contains "entry carries the digest" "$(cat "$f_rp")" "**Digest:** Recon findings recorded"
rp_updated="$(grep -oP '^\*\*Updated:\*\*\s+\K.*' "$f_rp")"
[[ "$rp_updated" == "$(clock_today)"* ]] \
	&& ok "report bumps Updated to today" || bad "report bumps Updated to today (got [$rp_updated])"
latest_line="$(grep -oP '^\*\*Latest Update:\*\*\s+\K.*' "$f_rp")"
assert_contains "Latest Update carries the digest" "$latest_line" "Recon findings recorded"
assert_contains "Latest Update links the report" "$latest_line" "([report](../reports/$rpbase/01-recon.md))"
assert_contains "dashboard reflects the report bump" "$(grep -F 'Report Deposit Target' "$DASH")" "$rp_updated"

section "report: stdin modes and sequence numbering"
printf 'Second report body\n' | t report "$f_rp" --slug next-steps --digest "Second deposit" >/dev/null
[[ -f "$rpdir/02-next-steps.md" ]] && ok "piped stdin report lands as 02" || bad "piped stdin report lands as 02"
assert_eq "second deposit content is verbatim" "Second report body" "$(cat "$rpdir/02-next-steps.md")"
printf 'Dash body\n' | t report "$f_rp" --slug dash-input --digest "Dash input" - >/dev/null
[[ -f "$rpdir/03-dash-input.md" ]] && ok "explicit - reads stdin" || bad "explicit - reads stdin"
printf 'seeded gap marker\n' >"$rpdir/04-gap.md"
printf 'Gap body\n' | t report "$f_rp" --slug gap-check --digest "Gap check" >/dev/null
[[ -f "$rpdir/05-gap-check.md" ]] \
	&& ok "sequence is max NN + 1 across gaps (05 after seeded 04)" \
	|| bad "sequence is max NN + 1 across gaps (05 after seeded 04)"

section "report: validation refusals leave no trace"
rp_entries_before="$(grep -c -E '^### .*: Report$' "$f_rp" || true)"
rp_updated_before="$(grep -oP '^\*\*Updated:\*\*\s+\K.*' "$f_rp")"
refuse "report rejects a non-kebab slug" report "$f_rp" --slug "Bad Slug" --digest d
refuse "report rejects a traversal slug" report "$f_rp" --slug "../escape" --digest d
refuse "report rejects an empty slug" report "$f_rp" --slug "" --digest d
refuse "report rejects a trailing-hyphen slug" report "$f_rp" --slug "trailing-" --digest d
refuse "report rejects a missing slug" report "$f_rp" --digest d
refuse "report rejects a missing digest" report "$f_rp" --slug fine
refuse "report rejects a multi-line digest" report "$f_rp" --slug fine --digest "$(printf 'line1\nline2')"
refuse "report rejects an unknown option" report "$f_rp" --bogus x --slug fine --digest d
refuse "report rejects a missing task file" report NOPE-9.md --slug fine --digest d
refuse "report rejects a missing taskfile argument" report --slug fine --digest d
refuse "report rejects a valueless trailing --slug" report "$f_rp" --slug
refuse "report rejects a valueless trailing --digest" report "$f_rp" --digest
refuse "report rejects a valueless trailing --from" report "$f_rp" --from
refuse "report rejects a valueless trailing --dir" report "$f_rp" --dir
refuse "report rejects empty stdin content" report "$f_rp" --slug empty-case --digest "empty"
refuse "report rejects an unreadable content file" report "$f_rp" --slug unreadable --digest d "$ROOT/no-such-report.md"
slug_guard_err="$(t report "$f_rp" --slug --digest d </dev/null 2>&1 >/dev/null || true)"
assert_contains "report refuses a flag-shaped --slug value" "$slug_guard_err" "report: --slug requires a value"
from_guard_err="$(t report "$f_rp" --from --bogus --slug fine --digest d </dev/null 2>&1 >/dev/null || true)"
assert_contains "report refuses a flag-shaped --from value" "$from_guard_err" "report: --from requires a value"
digest_guard_err="$(t report "$f_rp" --digest --bogus --slug fine </dev/null 2>&1 >/dev/null || true)"
assert_contains "report refuses a flag-shaped --digest value" "$digest_guard_err" "report: --digest requires a value"
dir_guard_err="$(t report "$f_rp" --dir --bogus --slug fine --digest d </dev/null 2>&1 >/dev/null || true)"
assert_contains "report refuses a flag-shaped --dir value" "$dir_guard_err" "report: --dir requires a value"
assert_eq "refusals append no Work Log entry" "$rp_entries_before" "$(grep -c -E '^### .*: Report$' "$f_rp" || true)"
assert_eq "refusals leave Updated untouched" "$rp_updated_before" "$(grep -oP '^\*\*Updated:\*\*\s+\K.*' "$f_rp")"
assert_eq "refusals deposit no report files" "5" "$(ls "$rpdir" 2>/dev/null | wc -l)"

section "report: create failure is all-or-nothing"
if ((EUID == 0)); then
	skip_test "failed deposit removes nothing and mutates nothing (skipped under root)"
	skip_test "failed deposit reports the create failure (skipped under root)"
	skip_test "failed deposit leaves no report file (skipped under root)"
	skip_test "failed deposit appends no Work Log entry and leaves Updated untouched (skipped under root)"
else
	perm_mode="$(stat -c %a "$rpdir")"
	chmod 500 "$rpdir"
	perm_err="$(printf 'denied body\n' | t report "$f_rp" --slug denied --digest "should fail" 2>&1 >/dev/null || true)"
	chmod "$perm_mode" "$rpdir"
	assert_contains "failed deposit reports the create failure" "$perm_err" "cannot create"
	assert_eq "failed deposit leaves no report file" "" "$(ls "$rpdir" | grep -F denied || true)"
	assert_eq "failed deposit appends no Work Log entry" "$rp_entries_before" "$(grep -c -E '^### .*: Report$' "$f_rp" || true)"
	assert_eq "failed deposit leaves Updated untouched" "$rp_updated_before" "$(grep -oP '^\*\*Updated:\*\*\s+\K.*' "$f_rp")"
fi

section "report: whitespace-only --from re-defaults to Manager"
mgr_reports_before="$(grep -cE '^### [0-9]{4}-[0-9]{2}-[0-9]{2} [0-9]{2}:[0-9]{2}: Manager: Report$' "$f_rp" || true)"
printf 'Whitespace from body\n' | t report "$f_rp" --slug ws-from --from " " --digest "Whitespace from check" >/dev/null
mgr_reports_after="$(grep -cE '^### [0-9]{4}-[0-9]{2}-[0-9]{2} [0-9]{2}:[0-9]{2}: Manager: Report$' "$f_rp" || true)"
assert_eq "report re-defaults a whitespace-only --from to Manager" "$((mgr_reports_before + 1))" "$mgr_reports_after"

section "report: links resolve from current/ and archive/"
f_res="$(new_path --name "Link Resolution Target")"
resbase="$(basename "$f_res")"
printf 'resolution body\n' | t report "$f_res" --slug recon --from Worker-B --digest "resolution check" >/dev/null
[[ -f "$TASKS_DIR/current/../reports/$resbase/01-recon.md" ]] \
	&& ok "../reports/ link resolves from current/" || bad "../reports/ link resolves from current/"
assert_contains "task file carries the relative report link" "$(cat "$f_res")" \
	"(../reports/$resbase/01-recon.md)"
cp "$f_res" "$TASKS_DIR/archive/$resbase"
[[ -f "$TASKS_DIR/archive/../reports/$resbase/01-recon.md" ]] \
	&& ok "../reports/ link resolves from archive/" || bad "../reports/ link resolves from archive/"
printf 'archived body\n' | t report "$TASKS_DIR/archive/$resbase" --slug post-archive --digest "after archive" >/dev/null
[[ -f "$TASKS_DIR/reports/$resbase/02-post-archive.md" ]] \
	&& ok "reporting an archived task deposits under the same reports dir" \
	|| bad "reporting an archived task deposits under the same reports dir"
rm -f "$TASKS_DIR/archive/$resbase"

section "report: concurrent deposits serialize"
f_cc="$(new_path --name "Concurrent Report Target")"
ccbase="$(basename "$f_cc")"
ccdir="$(mktemp -d)"
for i in 1 2 3 4 5; do
	(
		printf 'report %s\n' "$i" | t report "$f_cc" --slug "worker-$i" --from "w-$i" --digest "report $i" \
			>"$ccdir/$i.out" 2>&1
		echo $? >"$ccdir/$i.code"
	) &
done
wait
cc_ok=0
for i in 1 2 3 4 5; do
	[[ "$(cat "$ccdir/$i.code")" == 0 ]] && cc_ok=$((cc_ok + 1))
done
assert_eq "all five concurrent reports succeed" "5" "$cc_ok"
# Which worker claims which number is scheduling-dependent; the guarantees
# are unique numbers 01..05 and all five slugs deposited exactly once.
cc_numbers="$(ls "$TASKS_DIR/reports/$ccbase" | grep -oE '^[0-9]+' | LC_ALL=C sort | tr '\n' ' ')"
assert_eq "concurrent deposits occupy 01..05 with no collision" "01 02 03 04 05 " "$cc_numbers"
cc_slugs="$(ls "$TASKS_DIR/reports/$ccbase" | sed -E 's/^[0-9]+-//; s/\.md$//' | LC_ALL=C sort | tr '\n' ' ')"
assert_eq "concurrent deposits carry all five slugs" "worker-1 worker-2 worker-3 worker-4 worker-5 " "$cc_slugs"
assert_eq "concurrent deposits append five Work Log entries" "5" \
	"$(grep -c -E '^### .*: Report$' "$f_cc" || true)"
assert_eq "concurrent deposits record all five digests" "5" \
	"$(grep -c -F '**Digest:** report ' "$f_cc" || true)"
rm -rf "$ccdir"

section "log: manager entry, Updated bump, render"
f_lg="$(new_path --name "Log Entry Target")"
t set "$f_lg" Updated="2020-01-01 00:00" >/dev/null
lg_latest_before="$(grep -oP '^\*\*Latest Update:\*\*\s+\K.*' "$f_lg")"
t log "$f_lg" "Dispatches held pending decision" >/dev/null
lg_entry="$(grep -E '^### [0-9]{4}-[0-9]{2}-[0-9]{2} [0-9]{2}:[0-9]{2}: Manager: Dispatches held pending decision$' "$f_lg" || true)"
[[ -n "$lg_entry" ]] && ok "log appends the timestamped manager heading" || bad "log appends the timestamped manager heading"
lg_updated="$(grep -oP '^\*\*Updated:\*\*\s+\K.*' "$f_lg")"
[[ "$lg_updated" == "$(clock_today)"* ]] \
	&& ok "log bumps Updated to today" || bad "log bumps Updated to today (got [$lg_updated])"
assert_eq "successful log leaves exactly one Updated line on a headed file" "1" \
	"$(grep -c '^\*\*Updated:\*\*' "$f_lg")"
assert_eq "log leaves Latest Update untouched" "$lg_latest_before" \
	"$(grep -oP '^\*\*Latest Update:\*\*\s+\K.*' "$f_lg")"
assert_contains "dashboard reflects the log bump" "$(grep -F 'Log Entry Target' "$DASH")" "$lg_updated"
lg_order="$(awk '/^## Work Log/{w=NR} /Manager: Dispatches held pending decision/{e=NR} /^## Execution Log/{x=NR} END{print (w<e && e<x) ? "ok" : "bad"}' "$f_lg")"
assert_eq "log entry lands at the end of the Work Log section" "ok" "$lg_order"
t log "$f_lg" "$(printf 'Multi heading line\nbody detail here')" >/dev/null
assert_contains "multiline log headings the first line" "$(cat "$f_lg")" "Manager: Multi heading line"
assert_contains "multiline log keeps the remaining body" \
	"$(grep -A2 'Manager: Multi heading line' "$f_lg")" "body detail here"

section "log: validation refusals"
lg_updated_before="$(grep -oP '^\*\*Updated:\*\*\s+\K.*' "$f_lg")"
refuse "log rejects an empty message" log "$f_lg" ""
refuse "log rejects a missing message" log "$f_lg"
refuse "log rejects extra arguments" log "$f_lg" "one" "two"
refuse "log rejects a missing task file" log NOPE-9.md "msg"
assert_eq "rejected logs leave Updated untouched" "$lg_updated_before" \
	"$(grep -oP '^\*\*Updated:\*\*\s+\K.*' "$f_lg")"

section "log: --from attribution"
f_lf="$(new_path --name "Log From Target")"
t set "$f_lf" Updated="2020-01-01 00:00" >/dev/null
t log "$f_lf" --from Worker-C "Checkpoint reached, suite green" >/dev/null
lf_entry="$(grep -E '^### [0-9]{4}-[0-9]{2}-[0-9]{2} [0-9]{2}:[0-9]{2}: Worker-C: Checkpoint reached, suite green$' "$f_lf" || true)"
[[ -n "$lf_entry" ]] && ok "log --from headings the worker name" || bad "log --from headings the worker name"
t log "$f_lf" --from "" "Empty from falls back to Manager" >/dev/null
ef_entry="$(grep -E '^### [0-9]{4}-[0-9]{2}-[0-9]{2} [0-9]{2}:[0-9]{2}: Manager: Empty from falls back to Manager$' "$f_lf" || true)"
[[ -n "$ef_entry" ]] && ok "log re-defaults an empty --from to Manager" || bad "log re-defaults an empty --from to Manager"
t log "$f_lf" --from " " "Whitespace-only from falls back to Manager" >/dev/null
ws_entry="$(grep -E '^### [0-9]{4}-[0-9]{2}-[0-9]{2} [0-9]{2}:[0-9]{2}: Manager: Whitespace-only from falls back to Manager$' "$f_lf" || true)"
[[ -n "$ws_entry" ]] && ok "log re-defaults a whitespace-only --from to Manager" || bad "log re-defaults a whitespace-only --from to Manager"
# The Manager default stays covered by the log tests above (f_lg), which
# exercise the same re-default path without the flag.

section "log: heading-line and CR rejection"
# The seven-hash line is not a markdown heading and is accepted (its entry
# lands first); the no-trace baseline is captured after it so the rejection
# assertions below prove the refused calls append nothing.
if t log "$f_lf" "$(printf 'text\n####### seven hashes is not a heading')" >/dev/null 2>&1; then ok "log accepts seven-hash lines (not markdown headings)"; else bad "log accepts seven-hash lines (not markdown headings)"; fi
lf_updated_before="$(grep -oP '^\*\*Updated:\*\*\s+\K.*' "$f_lf")"
lf_entries_before="$(grep -c '^### ' "$f_lf")"
head_err="$(t log "$f_lf" "$(printf 'fine first line\n## Injected Section')" 2>&1 >/dev/null || true)"
assert_contains "log rejects a body line beginning with a heading" "$head_err" "heading"
refuse "log rejects a heading first line" log "$f_lf" "## Heading first line"
cr_err="$(t log "$f_lf" "$(printf 'crlf first\rsecond line')" 2>&1 >/dev/null || true)"
assert_contains "log rejects CR characters in the message" "$cr_err" "carriage return"
refuse "log rejects a multi-line --from" log "$f_lf" --from "$(printf 'a\nb')" "msg"
refuse "log rejects a valueless trailing --from" log "$f_lf" --from
refuse "log rejects a valueless trailing --dir" log "$f_lf" --dir
assert_eq "rejected heading and CR logs leave Updated untouched" "$lf_updated_before" \
	"$(grep -oP '^\*\*Updated:\*\*\s+\K.*' "$f_lf")"
assert_eq "rejected heading and CR logs append no entry" "$lf_entries_before" \
	"$(grep -c '^### ' "$f_lf")"
from_flag_err="$(t log "$f_lf" --from --bogus "msg" 2>&1 >/dev/null || true)"
assert_contains "log refuses a flag-shaped --from value" "$from_flag_err" "log: --from requires a value"
logdir_flag_err="$(t log "$f_lf" --dir --bogus "msg" 2>&1 >/dev/null || true)"
assert_contains "log refuses a flag-shaped --dir value" "$logdir_flag_err" "log: --dir requires a value"

section "log: blank first line rejection"
lf_blank_updated_before="$(grep -oP '^\*\*Updated:\*\*\s+\K.*' "$f_lf")"
lf_blank_entries_before="$(grep -c '^### ' "$f_lf")"
blank_err="$(t log "$f_lf" "$(printf '   \nbody under a blank first line')" 2>&1 >/dev/null || true)"
assert_contains "log rejects a whitespace-only first line" "$blank_err" "first line"
refuse "log rejects an empty first line" log "$f_lf" "$(printf '\nbody under an empty first line')"
refuse "log rejects a tab-only first line" log "$f_lf" "$(printf '\t\nbody under a tab-only first line')"
assert_eq "rejected blank-first-line logs leave Updated untouched" "$lf_blank_updated_before" \
	"$(grep -oP '^\*\*Updated:\*\*\s+\K.*' "$f_lf")"
assert_eq "rejected blank-first-line logs append no entry" "$lf_blank_entries_before" \
	"$(grep -c '^### ' "$f_lf")"

section "log: append failure is explicit and leaves no partial state"
# Root is immune to mode bits, so the chmod cannot provoke the append's
# mktemp failure and the assertions are skipped rather than run as no-ops.
if ((EUID == 0)); then
	skip_test "log reports an append failure explicitly (skipped under root)"
	skip_test "a failed log append leaves the file untouched (skipped under root)"
	skip_test "append failure names the task file (skipped under root)"
	skip_test "a failed log append appends no entry and leaves Updated untouched (skipped under root)"
	skip_test "a failed log append leaves no temp file behind (skipped under root)"
else
	lg_fail_entries_before="$(grep -c '^### ' "$f_lg")"
	lg_fail_updated_before="$(grep -oP '^\*\*Updated:\*\*\s+\K.*' "$f_lg")"
	lg_perm_mode="$(stat -c %a "$TASKS_DIR/current")"
	chmod 500 "$TASKS_DIR/current"
	lg_fail_err="$(t log "$f_lg" "must never land" 2>&1 >/dev/null || true)"
	chmod "$lg_perm_mode" "$TASKS_DIR/current"
	assert_contains "log reports an append failure explicitly" "$lg_fail_err" "log: failed to update"
	assert_contains "append failure names the task file" "$lg_fail_err" "$(basename "$f_lg")"
	assert_eq "failed log append appends no entry" "$lg_fail_entries_before" "$(grep -c '^### ' "$f_lg")"
	assert_eq "failed log append leaves Updated untouched" "$lg_fail_updated_before" \
		"$(grep -oP '^\*\*Updated:\*\*\s+\K.*' "$f_lg")"
	assert_eq "failed log append leaves no temp file behind" "" \
		"$(ls "$TASKS_DIR/current" | grep -F "$(basename "$f_lg")." || true)"
fi

section "log: headingless file still gets its Updated refresh"
hless="$TASKS_DIR/current/20240101-1200-headingless-task.md"
cat >"$hless" <<'EOF'
# Task: Headingless Append Target

**Status:** Triage
EOF
t log "$hless" "Entry on a headingless file" >/dev/null
grep -q '^\*\*Updated:\*\*' "$hless" \
	&& ok "log refreshes Updated on a headingless file" || bad "log refreshes Updated on a headingless file"
assert_eq "headingless append writes exactly one Updated line" "1" \
	"$(grep -c '^\*\*Updated:\*\*' "$hless")"
hless_entry="$(grep -E '^### [0-9]{4}-[0-9]{2}-[0-9]{2} [0-9]{2}:[0-9]{2}: Manager: Entry on a headingless file$' "$hless" || true)"
[[ -n "$hless_entry" ]] && ok "headingless append still appends the entry" || bad "headingless append still appends the entry"
# With no "## " heading the header region never terminates, so an existing
# **Updated:** field must be swapped in place rather than joined by a second.
hless_predated="$TASKS_DIR/current/20240101-1230-headingless-predated.md"
cat >"$hless_predated" <<'EOF'
# Task: Headingless Predated Target

**Status:** Triage
**Updated:** 2024-01-01 12:00
EOF
t log "$hless_predated" "Entry on a predated headingless file" >/dev/null
assert_eq "headingless append replaces an existing Updated field in place" "1" \
	"$(grep -c '^\*\*Updated:\*\*' "$hless_predated")"
hless_predated_updated="$(grep -oP '^\*\*Updated:\*\*\s+\K.*' "$hless_predated")"
[[ "$hless_predated_updated" == "$(clock_today)"* ]] \
	&& ok "headingless append bumps the predated Updated value" \
	|| bad "headingless append bumps the predated Updated value (got [$hless_predated_updated])"
rm -f "$hless_predated"
rm -f "$hless"
t render >/dev/null

section "edit: replace section body"
f_ed="$(new_path --name "Edit Section Target")"
t set "$f_ed" Updated="2020-01-01 00:00" >/dev/null
ed_body="$ROOT/edit-body.md"
cat >"$ed_body" <<'EOF'
New objective text from the edit channel.

Second line of the body.
EOF
t edit "$f_ed" --section Objective "$ed_body" >/dev/null
ed_region="$(awk '/^## Objective$/{f=1;next} /^## Success Criteria$/{f=0} f' "$f_ed")"
assert_eq "edit replaces the section body verbatim" \
	"$(printf '\nNew objective text from the edit channel.\n\nSecond line of the body.')" "$ed_region"
ed_next_region="$(awk '/^## Success Criteria$/{f=1;next} /^## Work Log$/{f=0} f' "$f_ed")"
assert_not_contains "edit leaves the following section untouched" "$ed_next_region" "New objective text"
printf 'Piped replacement body\n' | t edit "$f_ed" --section Objective >/dev/null
assert_contains "edit reads the body from piped stdin" "$(cat "$f_ed")" "Piped replacement body"
printf 'Dash stdin body\n' | t edit "$f_ed" --section Objective - >/dev/null
assert_contains "edit reads the body from explicit dash stdin" "$(cat "$f_ed")" "Dash stdin body"
printf 'Tail section body\n' | t edit "$f_ed" --section "Execution Log" >/dev/null
ed_tail="$(awk '/^## Execution Log$/{f=1} f' "$f_ed")"
assert_contains "replace reaches a section at end of file" "$ed_tail" "Tail section body"

section "edit: append under an existing section"
f_ea="$(new_path --name "Edit Append Target")"
t set "$f_ea" Updated="2020-01-01 00:00" >/dev/null
printf 'Appended tail line\n' | t edit "$f_ea" --section Objective --append >/dev/null
ea_region="$(awk '/^## Objective$/{f=1;next} /^## Success Criteria$/{f=0} f' "$f_ea")"
assert_eq "append keeps the existing body and adds the tail" \
	"$(printf '\n[%s] Edit Append Target\n\nAppended tail line' "$(id_of "$f_ea")")" "$ea_region"
printf 'First appended line\n' | t edit "$f_ea" --section "Work Log" --append >/dev/null
ea_log="$(awk '/^## Work Log$/{f=1;next} /^## Execution Log$/{f=0} f' "$f_ea")"
assert_eq "append onto an empty section writes the body" \
	"$(printf '\nFirst appended line')" "$ea_log"
ea_snapshot="$(awk '/^## Objective$/{f=1;next} /^## Success Criteria$/{f=0} f' "$f_ea")"
if printf '' | t edit "$f_ea" --section Objective --append >/dev/null 2>&1; then
	ok "append with empty input succeeds as a no-op"
else
	bad "append with empty input succeeds as a no-op"
fi
assert_eq "empty append leaves the section body untouched" "$ea_snapshot" \
	"$(awk '/^## Objective$/{f=1;next} /^## Success Criteria$/{f=0} f' "$f_ea")"

section "edit: refusals leave the task file untouched"
ed_before="$(cat "$f_ed")"
refuse "edit rejects an unknown section" edit "$f_ed" --section "No Such Section" "$ed_body"
refuse "edit rejects an empty replacement body (file)" edit "$f_ed" --section Objective /dev/null
refuse "edit rejects an empty replacement body (stdin)" edit "$f_ed" --section Objective
ed_bad="$ROOT/edit-heading-body.md"
printf 'leading text\n## Injected Section\ntrailing text\n' >"$ed_bad"
refuse "edit rejects a heading-shaped body line" edit "$f_ed" --section Objective "$ed_bad"
refuse "edit --append rejects a heading-shaped body line" edit "$f_ea" --section "Work Log" --append "$ed_bad"
refuse "edit rejects a missing --section" edit "$f_ed"
refuse "edit rejects a valueless trailing --section" edit "$f_ed" --section
refuse "edit rejects an unknown option" edit "$f_ed" --bogus x --section Objective "$ed_body"
refuse "edit rejects a missing task file" edit NOPE-9.md --section Objective "$ed_body"
refuse "edit rejects a missing body file" edit "$f_ed" --section Objective "$ROOT/no-such-body.md"
refuse "edit rejects extra arguments" edit "$f_ed" --section Objective "$ed_body" extra
ed_title="$(grep -m1 -oP '^# \K.*' "$f_ed")"
refuse "edit refuses the level-1 document title as a section" edit "$f_ed" --section "$ed_title" "$ed_body"
ea_updated_before="$(grep -oP '^\*\*Updated:\*\*\s+\K.*' "$f_ea")"
refuse "empty append still rejects an unknown section" edit "$f_ea" --section "No Such Section" --append
assert_eq "edit refusals leave the file byte-identical" "$ed_before" "$(cat "$f_ed")"
title_err="$(edit_stderr_of "$f_ed" --section "$ed_title" "$ed_body")"
assert_contains "title refusal reports an unknown section" "$title_err" "unknown section"
assert_eq "refused empty append leaves Updated untouched" "$ea_updated_before" \
	"$(grep -oP '^\*\*Updated:\*\*\s+\K.*' "$f_ea")"
ed_err="$(edit_stderr_of "$f_ed" --section "No Such Section" "$ed_body")"
assert_contains "unknown-section refusal names the section" "$ed_err" "unknown section"
ea_err="$(edit_stderr_of "$f_ea" --section "No Such Section" --append)"
assert_contains "empty-append refusal reports an unknown section" "$ea_err" "unknown section"
head_err="$(edit_stderr_of "$f_ed" --section Objective "$ed_bad")"
assert_contains "heading-line refusal names the hazard" "$head_err" "heading"
ed_dir_flag_err="$(edit_stderr_of --dir --bogus)"
assert_contains "edit refuses a flag-shaped --dir value" "$ed_dir_flag_err" "edit: --dir requires a value"
ed_sec_flag_err="$(edit_stderr_of "$f_ed" --section --bogus "$ed_body")"
assert_contains "edit refuses a flag-shaped --section value" "$ed_sec_flag_err" "edit: --section requires a value"
ed_dir_val_err="$(edit_stderr_of --dir)"
assert_contains "edit refuses a valueless trailing --dir" "$ed_dir_val_err" "edit: --dir requires a value"
ed_sec_val_err="$(edit_stderr_of "$f_ed" --section)"
assert_contains "edit refuses a valueless trailing --section" "$ed_sec_val_err" "edit: --section requires a value"
ed_updated_before="$(grep -oP '^\*\*Updated:\*\*\s+\K.*' "$f_ed")"
refuse "edit refuses an empty stdin replacement without a trace" edit "$f_ed" --section Objective
assert_eq "refused edits leave Updated untouched" "$ed_updated_before" \
	"$(grep -oP '^\*\*Updated:\*\*\s+\K.*' "$f_ed")"

section "edit: nested headings deeper than the section are accepted"
# The skill's template nests "### Decision Log" inside "## Technical
# Approach" and "### Task PREFIX-N-N" entries inside "## Task Breakdown";
# only headings at or above the target section's own level are boundary
# injections and get refused. The template-shaped fixture carries the
# sections a fresh tasks-new scaffold does not (P1 covers creating those).
nested="$TASKS_DIR/current/20240101-1400-nested-headings.md"
cat >"$nested" <<'EOF'
# Task: Nested Heading Target

**Status:** Triage
**Updated:** 2024-01-01 14:00

## Objective

base objective

## Technical Approach

### Decision Log

**Decision: seed decision** - seed body

## Task Breakdown

## Work Log

## Execution Log

- 2024-01-01 14:00 - Task file created
EOF
printf 'Strategy line\n\n### Decision Log\n\n**Decision: template nesting works** - entry body\n' | t edit "$nested" --section "Technical Approach" >/dev/null
nested_ta="$(awk '/^## Technical Approach$/{f=1} /^## Task Breakdown$/{f=0} f' "$nested")"
assert_contains "edit accepts ### Decision Log inside ## Technical Approach" "$nested_ta" "### Decision Log"
assert_contains "nested decision body survives the write" "$nested_ta" "**Decision: template nesting works** - entry body"
printf '### Task EDT-4-1: Child Unit\n\n#### Acceptance Criteria\n\n- [ ] nested acceptance item\n' | t edit "$nested" --section "Task Breakdown" >/dev/null
nested_tb="$(awk '/^## Task Breakdown$/{f=1} /^## Work Log$/{f=0} f' "$nested")"
assert_contains "edit accepts ### Task entries inside ## Task Breakdown" "$nested_tb" "### Task EDT-4-1: Child Unit"
assert_contains "edit accepts #### headings inside a ### entry" "$nested_tb" "#### Acceptance Criteria"
printf 'deeper append\n#### Progress Log\n\n- checkpoint\n' | t edit "$nested" --section "Technical Approach" --append >/dev/null
nested_ap="$(awk '/^## Technical Approach$/{f=1} /^## Task Breakdown$/{f=0} f' "$nested")"
assert_contains "append accepts deeper headings too" "$nested_ap" "#### Progress Log"
assert_contains "append keeps the pre-existing nested content" "$nested_ap" "**Decision: template nesting works** - entry body"
# Hash runs longer than six are not markdown headings and stay acceptable
printf '####### seven hashes is not a heading\n' | t edit "$nested" --section "Objective" >/dev/null
assert_contains "seven-hash lines stay acceptable in edit bodies" "$(cat "$nested")" "####### seven hashes is not a heading"
nested_updated_after="$(grep -oP '^\*\*Updated:\*\*\s+\K.*' "$nested")"
[[ "$nested_updated_after" == "$(clock_today)"* ]] \
	&& ok "nested-heading edits bump Updated" || bad "nested-heading edits bump Updated (got [$nested_updated_after])"

section "edit: same-or-higher-level headings stay refused"
nested_before="$(cat "$nested")"
printf 'fine text\n## Injected Sibling\nmore text\n' >"$ROOT/edit-sibling-heading.md"
nested_sec_err="$(edit_stderr_of "$nested" --section "Technical Approach" "$ROOT/edit-sibling-heading.md")"
refuse "edit rejects a same-level heading inside a section" edit "$nested" --section "Technical Approach" "$ROOT/edit-sibling-heading.md"
assert_contains "same-level refusal names the hazard" "$nested_sec_err" "heading"
printf 'fine text\n# Forged Document Title\nmore text\n' >"$ROOT/edit-title-heading.md"
refuse "edit rejects a level-1 title line inside a section" edit "$nested" --section "Technical Approach" "$ROOT/edit-title-heading.md"
refuse "append rejects a same-level heading too" edit "$nested" --section "Technical Approach" --append "$ROOT/edit-sibling-heading.md"
deeptarget_err="$(printf '## Escape Attempt\n' | t edit "$nested" --section "Decision Log" 2>&1 >/dev/null || true)"
refuse "edit rejects a same-level heading inside a subsection" edit "$nested" --section "Decision Log" "$ROOT/edit-sibling-heading.md"
assert_contains "## inside a ### section is refused" "$deeptarget_err" "heading"
assert_eq "same-or-higher refusals leave the file byte-identical" "$nested_before" "$(cat "$nested")"
nested_upd_before="$(grep -oP '^\*\*Updated:\*\*\s+\K.*' "$nested")"
refuse "refused nested edits leave no trace on Updated" edit "$nested" --section "Technical Approach" "$ROOT/edit-sibling-heading.md"
assert_eq "refused nested edits keep Updated untouched" "$nested_upd_before" \
	"$(grep -oP '^\*\*Updated:\*\*\s+\K.*' "$nested")"
rm -f "$nested"
t render >/dev/null

section "edit: Work Log entry anchors are CLI-stamped (forgery stance: guarded)"
# G9 stance: guarded. Entry anchors are the Duration-derivation input and
# the CLI's audit trail; Option-1's free-form principle covers prose, not
# CLI-shaped timeline data, so edit refuses anchor-shaped lines in Work
# Log bodies (append and replace alike) while every other section keeps
# taking them as ordinary deeper headings.
forge_anchor="$ROOT/forge-anchor.md"
printf '### 2026-01-01 00:00: Manager: forged entry\n' >"$forge_anchor"
f_forg="$(new_path --name "Forgery Guard Target")"
forge_before="$(cat "$f_forg")"
forge_err="$(t edit "$f_forg" --section "Work Log" --append "$forge_anchor" 2>&1 >/dev/null || true)"
refuse "edit refuses an anchor line appended to Work Log" edit "$f_forg" --section "Work Log" --append "$forge_anchor"
assert_contains "anchor refusal names the CLI route" "$forge_err" "via 'tasks log'"
refuse "edit refuses an anchor line replacing Work Log" edit "$f_forg" --section "Work Log" "$forge_anchor"
assert_eq "refused anchor edits leave the file byte-identical" "$forge_before" "$(cat "$f_forg")"
printf 'status note for 2026-01-01 00:00 recorded here\n\n#### a deeper note heading\n' | t edit "$f_forg" --section "Work Log" --append >/dev/null
assert_contains "prose dates and deeper headings stay legal in Work Log" \
	"$(cat "$f_forg")" "status note for 2026-01-01 00:00 recorded here"
printf '### 2026-01-01 00:00: not an entry here\n' | t edit "$f_forg" --section "Objective" >/dev/null
assert_contains "anchor-shaped lines stay legal outside Work Log" \
	"$(cat "$f_forg")" "### 2026-01-01 00:00: not an entry here"
rm -f "$f_forg"
t render >/dev/null

section "edit: creates missing template sections at their canonical position"
# The skill's planning pass needs Technical Approach, Risk Assessment,
# Testing Strategy, TDD Workflow, and Task Breakdown on a freshly created
# file; each must be creatable through edit at the template's slot, never
# requiring a hand edit. Creating them in reverse order forces every
# insertion to re-anchor, and the final layout must still be canonical.
f_cr="$(new_path --name "Section Creation Target")"
t set "$f_cr" Updated="2020-01-01 00:00" >/dev/null
printf -- '- [ ] child criterion\n' | t edit "$f_cr" --section "Task Breakdown" >/dev/null
printf 'Red: repro tests first, then green\n' | t edit "$f_cr" --section "TDD Workflow" >/dev/null
printf 'Unit tests through tests/tasks/test-tasks.sh\n' | t edit "$f_cr" --section "Testing Strategy" >/dev/null
printf 'Risks: none beyond ordinary regression risk\n' | t edit "$f_cr" --section "Risk Assessment" >/dev/null
printf 'Strategy: reverse-order creation probe\n' | t edit "$f_cr" --section "Technical Approach" >/dev/null
cr_order_ok=1
cr_prev=0
for cr_sec in "Technical Approach" "Risk Assessment" "Testing Strategy" "TDD Workflow" "Task Breakdown" "Work Log"; do
	cr_line="$(grep -n "^## $cr_sec\$" "$f_cr" | cut -d: -f1)"
	if [[ -z "$cr_line" || "$cr_line" -le "$cr_prev" ]]; then cr_order_ok=0; break; fi
	cr_prev=$cr_line
done
[[ "$cr_order_ok" == 1 ]] \
	&& ok "template sections land in canonical order" || bad "template sections land in canonical order"
cr_sc_line="$(grep -n '^## Success Criteria$' "$f_cr" | cut -d: -f1)"
cr_ta_line="$(grep -n '^## Technical Approach$' "$f_cr" | cut -d: -f1)"
cr_wl_line="$(grep -n '^## Work Log$' "$f_cr" | cut -d: -f1)"
[[ "$cr_sc_line" -lt "$cr_ta_line" && "$cr_ta_line" -lt "$cr_wl_line" ]] \
	&& ok "created Technical Approach sits after Success Criteria and before Work Log" \
	|| bad "created Technical Approach sits after Success Criteria and before Work Log"
assert_contains "created section carries the supplied body" "$(cat "$f_cr")" "Risks: none beyond ordinary regression risk"
cr_updated="$(grep -oP '^\*\*Updated:\*\*\s+\K.*' "$f_cr")"
[[ "$cr_updated" == "$(clock_today)"* ]] \
	&& ok "section creation bumps Updated" || bad "section creation bumps Updated (got [$cr_updated])"
assert_contains "dashboard reflects the creation bump" "$(grep -F 'Section Creation Target' "$DASH")" "$cr_updated"
# Append onto a just-created section appends, not replaces
printf 'appended planning line\n' | t edit "$f_cr" --section "Risk Assessment" --append >/dev/null
cr_ra="$(awk '/^## Risk Assessment$/{f=1} /^## Testing Strategy$/{f=0} f' "$f_cr")"
assert_contains "append works on a created section" "$cr_ra" "appended planning line"
assert_contains "append keeps the created body" "$cr_ra" "Risks: none beyond ordinary regression risk"
# Creation accepts nested headings per the level rule
printf '### Decision Log\n\n**Decision: nested on creation** - body\n' | t edit "$f_cr" --section "Task Breakdown" --append >/dev/null
assert_contains "creation accepts nested headings per the level rule" "$(cat "$f_cr")" "**Decision: nested on creation** - body"
# Unknown-to-template headings still refuse
cr_before="$(cat "$f_cr")"
cr_unknown_err="$(edit_stderr_of "$f_cr" --section "Made Up Section" "$ROOT/edit-body.md")"
refuse "edit still refuses an unknown-to-template section" edit "$f_cr" --section "Made Up Section" "$ROOT/edit-body.md"
assert_contains "unknown-to-template refusal names the section" "$cr_unknown_err" "unknown section"
assert_eq "refused creation leaves the file byte-identical" "$cr_before" "$(cat "$f_cr")"
# Creation is all-or-nothing on write failure: a whitelisted-but-absent
# section passes the check, so the provoked mktemp failure must leave the
# file untouched. Under root the chmod cannot provoke mktemp, so the
# assertions are skipped rather than run as no-ops.
if ((EUID != 0)); then
	f_cr2="$(new_path --name "Creation Failure Target")"
	cr2_perm="$(stat -c %a "$TASKS_DIR/current")"
	chmod 500 "$TASKS_DIR/current"
	cr2_err="$(printf 'denied\n' | t edit "$f_cr2" --section "Risk Assessment" 2>&1 >/dev/null || true)"
	chmod "$cr2_perm" "$TASKS_DIR/current"
	assert_contains "creation write failure is reported explicitly" "$cr2_err" "failed to update"
	assert_not_contains "failed creation inserts no section" "$(cat "$f_cr2")" "## Risk Assessment"
	rm -f "$f_cr2"
else
	skip_test "creation write failure is reported explicitly (skipped under root)"
	skip_test "failed creation inserts no section (skipped under root)"
fi
rm -f "$f_cr"
t render >/dev/null

section "edit: write failure is not misreported as unknown section"
# Root is immune to mode bits, so the chmod cannot provoke the mktemp
# failure and the assertions are skipped rather than run as no-ops.
if ((EUID == 0)); then
	skip_test "edit reports a write failure explicitly (skipped under root)"
	skip_test "write failure is not misreported as unknown section (skipped under root)"
	skip_test "write failure names the task file (skipped under root)"
	skip_test "a failed edit leaves Updated untouched (skipped under root)"
	skip_test "a failed edit leaves no temp file behind (skipped under root)"
else
	ed_fail_updated="$(grep -oP '^\*\*Updated:\*\*\s+\K.*' "$f_ed")"
	ed_perm_mode="$(stat -c %a "$TASKS_DIR/current")"
	chmod 500 "$TASKS_DIR/current"
	ed_perm_err="$(printf 'denied body\n' | t edit "$f_ed" --section Objective 2>&1 >/dev/null || true)"
	chmod "$ed_perm_mode" "$TASKS_DIR/current"
	assert_contains "edit reports a write failure explicitly" "$ed_perm_err" "failed to update"
	assert_contains "write failure names the task file" "$ed_perm_err" "$(basename "$f_ed")"
	assert_not_contains "write failure is not misreported as unknown section" "$ed_perm_err" "unknown section"
	assert_eq "failed edit leaves Updated untouched" "$ed_fail_updated" \
		"$(grep -oP '^\*\*Updated:\*\*\s+\K.*' "$f_ed")"
	assert_eq "failed edit leaves no temp file behind" "" \
		"$(ls "$TASKS_DIR/current" | grep -F "$(basename "$f_ed")." || true)"
fi

section "edit: Updated refresh and dashboard render"
t set "$f_ed" Updated="2020-01-01 00:00" >/dev/null
printf 'Render check body\n' | t edit "$f_ed" --section Objective >/dev/null
ed_updated="$(grep -oP '^\*\*Updated:\*\*\s+\K.*' "$f_ed")"
[[ "$ed_updated" == "$(clock_today)"* ]] \
	&& ok "edit bumps Updated to today" || bad "edit bumps Updated to today (got [$ed_updated])"
assert_contains "dashboard reflects the edit bump" "$(grep -F 'Edit Section Target' "$DASH")" "$ed_updated"

section "edit: --dir flag"
printf 'Dir flag edit body\n' | t edit --dir "$dirtasks" "$(basename "$f_dir")" --section Objective >/dev/null
assert_contains "edit --dir applies to the requested board" \
	"$(cat "$dirtasks/current/$(basename "$f_dir")")" "Dir flag edit body"

section "edit: subsection boundary semantics"
subsec="$TASKS_DIR/current/20240101-1300-subsection-boundary.md"
cat >"$subsec" <<'EOF'
# Task: Subsection Boundary Target

**Status:** Triage
**Updated:** 2024-01-01 13:00

## Parent Section

parent intro line

### Child Section

child line

## Next Section

next body
EOF
printf 'replaced child body\n' | t edit "$subsec" --section "Child Section" >/dev/null
sub_child="$(awk '/^### Child Section$/{f=1;next} /^## Next Section$/{f=0} f' "$subsec")"
assert_eq "replace is bounded by the next same-or-higher heading" \
	"$(printf '\nreplaced child body')" "$sub_child"
printf 'appended at region end\n' | t edit "$subsec" --section "Parent Section" --append >/dev/null
sub_parent="$(awk '/^## Parent Section$/{f=1;next} /^## Next Section$/{f=0} f' "$subsec")"
assert_eq "append spans the section's whole region" \
	"$(printf '\nparent intro line\n\n### Child Section\n\nreplaced child body\n\nappended at region end')" "$sub_parent"
sub_next="$(awk '/^## Next Section$/{f=1} f' "$subsec")"
assert_contains "edit leaves the following section intact" "$sub_next" "next body"
rm -f "$subsec"
t render >/dev/null

section "concurrent edit and log serialize (no lost update)"
f_ce="$(new_path --name "Concurrency Edit Target")"
ce_body="$ROOT/conc-edit-body.md"
ce_concdir="$(mktemp -d)"
ce_fail=0
ce_field() { grep -oP "^\\*\\*$1:\\*\\*\\s+\\K.*" "$f_ce"; }
ce_cell() { grep -F 'Concurrency Edit Target' "$DASH" | cut -d'|' -f"$1" | sed 's/^[[:space:]]*//; s/[[:space:]]*$//'; }
for round in 1 2 3 4 5 6 7 8 9 10 11 12; do
	# One writer replaces the Objective body through `tasks edit`, the other
	# appends a Work Log entry through `tasks log`. Both hold the board lock,
	# so whichever order they land in, the section body and the new entry
	# must both be present and the dashboard row must equal the file after
	# the round; a stale read-modify-write from either side would drop the
	# other's write while both exit 0, so any mismatch is a lost update.
	printf 'round %s baseline body\n' "$round" >"$ce_body"
	t edit "$f_ce" --section Objective "$ce_body" >/dev/null
	entries_before="$(grep -c '^### ' "$f_ce" || true)"
	printf 'race %s body\n' "$round" >"$ce_body"
	t edit "$f_ce" --section Objective "$ce_body" >"$ce_concdir/e.out" 2>&1 &
	e_pid=$!
	t log "$f_ce" --from "conc-$round" "round $round edit race entry" >"$ce_concdir/l.out" 2>&1 &
	l_pid=$!
	wait "$e_pid"; e_code=$?
	wait "$l_pid"; l_code=$?
	[[ "$e_code" == 0 && "$l_code" == 0 ]] || ce_fail=$((ce_fail + 1))
	ce_region="$(awk '/^## Objective$/{f=1;next} /^## Success Criteria$/{f=0} f' "$f_ce")"
	[[ "$ce_region" == *"race $round body"* ]] || ce_fail=$((ce_fail + 1))
	entries_after="$(grep -c '^### ' "$f_ce" || true)"
	[[ "$entries_after" == "$((entries_before + 1))" ]] || ce_fail=$((ce_fail + 1))
	[[ "$(ce_cell 5)" == "$(ce_field Updated)" ]] || ce_fail=$((ce_fail + 1))
done
assert_eq "concurrent edit and log lose no update across rounds" "0" "$ce_fail"
rm -rf "$ce_concdir"

section "show: header fields and last N entries"
f_sh="$(new_path --name "Show Target")"
for i in 1 2 3 4 5 6 7 8 9 10 11 12; do t log "$f_sh" "Entry number $i" >/dev/null; done
sh_md5_before="$(md5sum "$f_sh" | cut -d' ' -f1)"
dash_md5_before="$(md5sum "$DASH" | cut -d' ' -f1)"
out="$(t show "$f_sh")"
assert_contains "show prints the title" "$out" "# Task: Show Target"
assert_contains "show prints header fields" "$out" "**Status:**"
assert_contains "show prints Latest Update" "$out" "**Latest Update:**"
assert_eq "show defaults to the last 10 entries" "10" "$(grep -c '^### ' <<<"$out")"
assert_contains "show tail includes the newest entry" "$out" "Entry number 12"
assert_contains "show tail starts at the cutoff entry" "$out" "Entry number 3"
assert_not_contains "show tail omits older entries" "$out" "Entry number 2"
out3="$(t show "$f_sh" --tail 3)"
assert_eq "show --tail 3 prints three entries" "3" "$(grep -c '^### ' <<<"$out3")"
assert_contains "show --tail 3 includes the newest entry" "$out3" "Entry number 12"
assert_contains "show --tail 3 starts at its cutoff entry" "$out3" "Entry number 10"
assert_not_contains "show --tail 3 omits older entries" "$out3" "Entry number 9"
assert_eq "show is read-only on the task file" "$sh_md5_before" "$(md5sum "$f_sh" | cut -d' ' -f1)"
assert_eq "show leaves the dashboard untouched" "$dash_md5_before" "$(md5sum "$DASH" | cut -d' ' -f1)"
refuse "show rejects --tail 0" show "$f_sh" --tail 0
refuse "show rejects a non-numeric tail" show "$f_sh" --tail abc
refuse "show rejects a negative tail" show "$f_sh" --tail -1
refuse "show rejects a valueless trailing --tail" show "$f_sh" --tail
refuse "show rejects a valueless trailing --dir" show "$f_sh" --dir
tail_flag_err="$(t show "$f_sh" --tail --bogus 2>&1 >/dev/null || true)"
assert_contains "show refuses a flag-shaped --tail value" "$tail_flag_err" "show: --tail requires a value"
showdir_flag_err="$(t show "$f_sh" --dir --bogus 2>&1 >/dev/null || true)"
assert_contains "show refuses a flag-shaped --dir value" "$showdir_flag_err" "show: --dir requires a value"
refuse "show rejects a missing task file" show NOPE-9.md
f_nolog="$(new_path --name "Show No Log Target")"
out_empty="$(t show "$f_nolog")"
assert_contains "show works on a task without entries" "$out_empty" "# Task: Show No Log Target"
assert_eq "show without entries prints none" "0" "$(grep -c '^### ' <<<"$out_empty")"

section "show: work_log_tail reads its snapshot from stdin"
# The tail must come from the piped snapshot, never from a re-read of a
# file operand. The function is eval-extracted and $file is pointed at
# /dev/null, so only a stdin-reading implementation can produce the
# expected tail.
eval "$(awk '/^work_log_tail\(\)/{f=1} f{print} f&&/^}/{exit}' "$TASKS_BIN")"
wlt_sample="$(printf '## Objective\n\nbody\n\n## Work Log\n\n### 2026-01-01 09:00: Manager: first\n\nfirst body\n\n### 2026-01-01 09:05: Manager: second\n\nsecond body\n')"
wlt_out="$(printf '%s\n' "$wlt_sample" | file=/dev/null work_log_tail 1)"
assert_eq "work_log_tail reads its tail from piped stdin" \
	"### 2026-01-01 09:05: Manager: second

second body" "$wlt_out"
wlt_two="$(printf '%s\n' "$wlt_sample" | file=/dev/null work_log_tail 2)"
assert_contains "work_log_tail with n=2 reaches the first entry" "$wlt_two" \
	"### 2026-01-01 09:00: Manager: first"
wlt_none="$(printf '## Objective\n\nno Work Log section here\n' | file=/dev/null work_log_tail 5)"
assert_eq "work_log_tail without a Work Log section prints nothing" "" "$wlt_none"

section "render: lanes sort chronologically and cells carry task IDs"
# Dedicated board: ordering needs controlled Created/Completed values,
# deliberate date ties, and undated fixtures, isolated from the main
# board's accumulated tasks. Active lanes must read in Created order,
# Completed/Archive newest-Completed-first, undated rows last, date ties
# in segment-numeric task ID order (parent before child), and every Task
# cell must carry the filename-derived ID prefix.
orddir="$ROOT/order/.tasks"
t init --dir "$orddir" >/dev/null
ordboard="$orddir/dashboard.md"
# The ordering fixtures are planted directly (ordering is the subject
# under test, not the creation path): their ID labels include
# grandfathered shapes the flat creation grammar no longer mints, and
# their Created/Completed stamps are deliberately non-chronological
# against ID order. Header shape matches the canonical template fields.
ord_plant() { # <basename .md omitted> <name> <Status> <Created> <Completed> <Duration> [extra header line]
	local base="$1" name="$2" status="$3" created="$4" completed="$5" duration="$6" extra="${7:-}"
	{
		printf '# Task: %s\n\n' "$name"
		[[ -n "$created" ]] && printf '**Created:** %s\n' "$created"
		printf '**Status:** %s\n' "$status"
		[[ -n "$extra" ]] && printf '%s\n' "$extra"
		printf '**Priority:** Low\n'
		[[ -n "$completed" ]] && printf '**Completed:** %s\n' "$completed"
		[[ -n "$duration" ]] && printf '**Duration:** %s\n' "$duration"
		printf '**Updated:** 2026-01-01 00:00\n\n## Objective\n'
	} > "$orddir/current/$base.md"
}
ord_rows() { # lane next-lane; prints the lane's task rows
	awk -v lane="## $1" -v after="## ${2:-}" \
		'after != "" && index($0, after) == 1 { f = 0 }
		 index($0, lane) == 1 { f = 1; next }
		 f && index($0, "| [") == 1' "$ordboard"
}
ord_labels() { # lane next-lane; prints each row's link text in lane order
	ord_rows "$1" "${2:-}" | sed -E 's/^\| \[([^]]*)\]\(.*/\1/'
}
# Triage fixture: Created order deliberately disagrees with both filename
# order and ID order, and the tie group covers the segment-numeric rules
# (ORD-2 < ORD-2-1 < ORD-10 < ORD-1231).
ord_plant "ORD-9-20250115-0830-early-task" "Early Task" "Triage" "2025-01-15 08:30" "" ""
ord_plant "ORD-2-20260302-1000-tie-task-two" "Tie Task Two" "Triage" "2026-03-02 10:00" "" ""
ord_plant "ORD-2-1-20260302-1000-tie-task-child" "Tie Task Child" "Triage" "2026-03-02 10:00" "" ""
ord_plant "ORD-10-20260302-1000-tie-task-ten" "Tie Task Ten" "Triage" "2026-03-02 10:00" "" ""
ord_plant "ORD-1231-20260302-1000-tie-task-twelve-thirty-one" "Tie Task Twelve Thirty One" "Triage" "2026-03-02 10:00" "" ""
ord_plant "ORD-3-20260520-1100-late-task" "Late Task" "Triage" "2026-05-20 11:00" "" ""
# A task file with no leading ID component and no Created field: bare
# name fallback and last place in its lane.
cat >"$orddir/current/99991231-2359-no-id-task.md" <<'EOF'
# Task: No ID Task

**Status:** Triage
**Priority:** Low
**Updated:** 2026-01-01 00:00

## Objective
EOF
t render --dir "$orddir" >/dev/null
assert_eq "Triage sorts by Created ascending, ties segment-numerically, undated last" \
	"$(printf '%s\n' \
		"ORD-9: Early Task" \
		"ORD-2: Tie Task Two" \
		"ORD-2-1: Tie Task Child" \
		"ORD-10: Tie Task Ten" \
		"ORD-1231: Tie Task Twelve Thirty One" \
		"ORD-3: Late Task" \
		"No ID Task")" \
	"$(ord_labels Triage Ready)"
assert_contains "task cell carries the ID prefix derived from the filename" \
	"$(ord_rows Triage Ready)" "| [ORD-9: Early Task](./current/"
assert_contains "filename without a leading ID renders the bare descriptive name" \
	"$(ord_rows Triage Ready)" "| [No ID Task](./current/99991231-2359-no-id-task.md) |"
assert_not_contains "no-ID fallback adds no ID prefix" \
	"$(ord_labels Triage Ready)" "No ID Task:"
ord_plant "ORD-31-20260401-0900-ready-older" "Ready Older" "Ready" "2026-04-01 09:00" "" ""
ord_plant "ORD-30-20260405-0900-ready-younger" "Ready Younger" "Ready" "2026-04-05 09:00" "" ""
t render --dir "$orddir" >/dev/null
assert_eq "Ready sorts by Created ascending regardless of task ID order" \
	"$(printf '%s\n' "ORD-31: Ready Older" "ORD-30: Ready Younger")" \
	"$(ord_labels Ready "In Progress")"
ord_plant "ORD-21-20260110-0900-active-older" "Active Older" "In Progress" "2026-01-10 09:00" "" ""
ord_plant "ORD-20-20260310-0900-active-younger" "Active Younger" "In Progress" "2026-03-10 09:00" "" ""
t render --dir "$orddir" >/dev/null
assert_eq "In Progress sorts by Created even though the lane shows no Created column" \
	"$(printf '%s\n' "ORD-21: Active Older" "ORD-20: Active Younger")" \
	"$(ord_labels "In Progress" "Blocked/Cancelled")"
ord_plant "ORD-33-20260201-0900-stuck-older" "Stuck Older" "Blocked" "2026-02-01 09:00" "" "" "**Status Reason:** order probe"
ord_plant "ORD-32-20260202-0900-stuck-younger" "Stuck Younger" "Blocked" "2026-02-02 09:00" "" "" "**Status Reason:** order probe"
t render --dir "$orddir" >/dev/null
assert_eq "Blocked/Cancelled sorts by Created ascending" \
	"$(printf '%s\n' "ORD-33: Stuck Older" "ORD-32: Stuck Younger")" \
	"$(ord_labels "Blocked/Cancelled" Completed)"
ord_plant "ORD-6-20260105-0900-done-early" "Done Early" "Completed" "2026-01-05 09:00" "2026-02-01 12:00" "1h"
ord_plant "ORD-7-20260106-0900-done-mid" "Done Mid" "Completed" "2026-01-06 09:00" "2026-04-01 12:00" "2h"
ord_plant "ORD-40-20260107-0900-done-late" "Done Late" "Completed" "2026-01-07 09:00" "2026-06-01 12:00" "3h"
ord_plant "ORD-8-20260108-0900-done-undated" "Done Undated" "Completed" "" "" "4h"
ord_plant "ORD-5-20260109-0900-done-tie-five" "Done Tie Five" "Completed" "2026-01-09 09:00" "2026-03-15 08:00" "1h"
ord_plant "ORD-45-20260110-0900-done-tie-forty-five" "Done Tie Forty Five" "Completed" "2026-01-10 09:00" "2026-03-15 08:00" "1h"
t render --dir "$orddir" >/dev/null
assert_eq "Completed sorts by Completed newest-first, ties segment-numerically, undated last" \
	"$(printf '%s\n' \
		"ORD-40: Done Late" \
		"ORD-7: Done Mid" \
		"ORD-5: Done Tie Five" \
		"ORD-45: Done Tie Forty Five" \
		"ORD-6: Done Early" \
		"ORD-8: Done Undated")" \
	"$(ord_labels Completed Archive)"
mv "$orddir/current/ORD-40-20260107-0900-done-late.md" "$orddir/archive/"
# The dated archived row's Completed stamp disagrees with its ID order
# (ORD-42 completes between ORD-40 and nothing, out of ID sequence), so
# the Archive pin cannot pass on insertion or ID order.
ord_plant "ORD-42-20260113-0900-done-archived-mid" "Done Archived Mid" "Completed" "2026-01-13 09:00" "2026-03-20 10:00" "1h"
mv "$orddir/current/ORD-42-20260113-0900-done-archived-mid.md" "$orddir/archive/"
ord_plant "ORD-41-20260114-0900-archived-undated" "Archived Undated" "Completed" "" "" "5h"
mv "$orddir/current/ORD-41-20260114-0900-archived-undated.md" "$orddir/archive/"
t render --dir "$orddir" >/dev/null
assert_eq "Archive sorts by Completed newest-first with undated last" \
	"$(printf '%s\n' "ORD-40: Done Late" "ORD-42: Done Archived Mid" "ORD-41: Archived Undated")" \
	"$(ord_labels Archive)"
assert_eq "list lanes read the same newest-first order as the dashboard lanes" \
	"$( { t list --dir "$orddir" --lane Completed | cut -f1 | sed 's/^/Completed /'
	      t list --dir "$orddir" --lane Archive | cut -f1 | sed 's/^/Archive /'; } )" \
	"$( { ord_labels Completed | cut -d: -f1 | sed 's/^/Completed /'
	      ord_labels Archive | cut -d: -f1 | sed 's/^/Archive /'; } )"
# Residual ties (same date, same task ID) still render exactly once each
# and repeated renders stay byte-identical. Both files are planted (the
# subject is residual-tie rendering, not creation): same leading ID,
# same Created stamp, distinct file-name stamps.
ord_plant "ORD-50-20260707-0707-duplicate-id-task" "Duplicate ID Task" "Triage" "2026-07-07 07:07" "" ""
ord_plant "ORD-50-20260707-0707-duplicate-id-task-2" "Duplicate ID Task" "Triage" "2026-07-07 07:07" "" ""
[[ -f "$orddir/current/ORD-50-20260707-0707-duplicate-id-task.md" \
	&& -f "$orddir/current/ORD-50-20260707-0707-duplicate-id-task-2.md" ]] \
	&& ok "the two residual-tie files are distinct on disk" || bad "the two residual-tie files are distinct on disk"
t render --dir "$orddir" >/dev/null
dup_count="$(ord_labels Triage Ready | grep -cF 'ORD-50: Duplicate ID Task')"
assert_eq "residual ties on date and task ID both render" "2" "$dup_count"
ord_before="$(cat "$ordboard")"
t render --dir "$orddir" >/dev/null
ord_after="$(cat "$ordboard")"
assert_eq "ordered render is byte-identical on repeat" "$ord_before" "$ord_after"

section "render: mixed-width Completed stamps normalize before the descending flip"
# A bare date-only stamp is a byte prefix of its same-day datetime
# stamps and the prefix relation survives the digit complement, so
# without normalization the shorter key sorts as the newer. The key
# derivation pads the bare date to the day's midnight, and the same-day
# timed row must render above the bare row. The CLI write path only
# emits canonical stamps; the bare shape here mirrors the hand-edited
# stamps the live boards carry, planted directly like the rest of this
# board's fixtures. Red against a binary that skips the pad.
ord_plant "ORD-43-20260111-0900-done-bare-date" "Done Bare Date" "Completed" "2026-01-11 09:00" "2026-06-01" "1h"
ord_plant "ORD-44-20260112-0900-done-timed-same-day" "Done Timed Same Day" "Completed" "2026-01-12 09:00" "2026-06-01 09:00" "1h"
t render --dir "$orddir" >/dev/null
assert_eq "same-day bare Completed stamp sorts below the same-day datetime" \
	"$(printf '%s\n' "ORD-44: Done Timed Same Day" "ORD-43: Done Bare Date")" \
	"$(ord_labels Completed Archive | grep -E '^ORD-(43|44):')"

section "lint: read-only board protocol lint"
# The lint fixture board lives inside its own tiny git repo so the
# push-reconcile pass has a real history to consult; --dir pins the board,
# so the battery's TASKS_DIR never interferes. Fixture files are written
# directly (lint is the subject under test, not the write path).
lint_repo="$ROOT/lintrepo"
lint_dir="$lint_repo/.tasks"
mkdir -p "$lint_repo"
git -C "$lint_repo" init -q .
git -C "$lint_repo" config user.email lint-probe@invalid
git -C "$lint_repo" config user.name "Lint Probe"
echo seed >"$lint_repo/seed.txt"
git -C "$lint_repo" add seed.txt
git -C "$lint_repo" commit -qm "seed"
lint_reach="$(git -C "$lint_repo" rev-parse HEAD)"
t init --dir "$lint_dir" >/dev/null
f_lp="$(new_path --name "Lint Probe Target" --dir "$lint_dir")"
lp_reports="$(basename "$f_lp")"
lp_reports="${lp_reports%.md}"

if t lint --dir "$lint_dir" >/dev/null 2>&1; then ok "lint passes a clean board"; else bad "lint passes a clean board"; fi
lint_sum="$(t lint --dir "$lint_dir" | tail -1)"
assert_contains "clean lint reports zero hard" "$lint_sum" "0 hard"

# Header shape on an open task is a hard failure (the Option-1 split).
sed -i 's/^\*\*Latest Update:.*/**Latest Update:** [2026-10-23 10:1X] hand-stamped probe/' "$f_lp"
lint_out="$(t lint --dir "$lint_dir" 2>&1 || true)"
assert_contains "lint flags a hand-stamped header field as hard" "$lint_out" \
	"HARD current/$(basename "$f_lp")"
assert_contains "lint names the non-CLI-shaped field" "$lint_out" "header Latest Update not CLI-shaped"
if t lint --dir "$lint_dir" >/dev/null 2>&1; then bad "lint exits 1 on hard findings"; else ok "lint exits 1 on hard findings"; fi

# Missing required template section on an open task is a hard failure.
awk '/^## Execution Log$/{skip=1} !skip' "$f_lp" >"$f_lp.tmp" && mv "$f_lp.tmp" "$f_lp"
lint_out="$(t lint --dir "$lint_dir" 2>&1 || true)"
assert_contains "lint flags a missing required section" "$lint_out" "missing required section 'Execution Log'"

# Repair the structural findings (CLI-shaped timestamp restored, section
# re-added) so the following assertions read a board whose only remaining
# drift is the body-space kind.
sed -i 's/^\*\*Latest Update:.*/**Latest Update:** [2026-06-15 12:00] repaired probe/' "$f_lp"
printf '\n## Execution Log\n\n- restored\n' >>"$f_lp"

# Body-space drift stays advisory even on an open task (Option-1: prose is
# free-form), and dead-link detection resolves ../reports/ from the file's
# own directory.
printf '%s\n' "see [report](../reports/$lp_reports/01-gone.md) here" >>"$f_lp"
lint_out="$(t lint --dir "$lint_dir" 2>&1 || true)"
assert_contains "lint flags a dead report link" "$lint_out" "dead report link"
if t lint --dir "$lint_dir" >/dev/null 2>&1; then ok "dead links stay advisory on open tasks"; else bad "dead links stay advisory on open tasks"; fi
# Backticked format placeholders and explicitly annotated dead links are
# not live links and must not fire.
printf '%s\n' 'canonical form `[ts] digest ([report](../reports/...))` stays literal' >>"$f_lp"
printf '%s\n' "**Report:** [07-gone.md](../reports/$lp_reports/07-gone.md) (dead link: renumbered before deposit)" >>"$f_lp"
lint_dead="$(t lint --dir "$lint_dir" --verbose | grep -c 'dead report link')"
assert_eq "the skipped pair adds no dead-link finding" "1" "$lint_dead"

# Push-reconcile: a reachable recorded hash is silent, an unreachable one
# is hard on an open task, and a hash named inside a drift annotation tag
# is skipped (hash-scoped: co-located unnamed hashes still report).
t log --dir "$lint_dir" "$(basename "$f_lp")" "landed commit $lint_reach on the branch" >/dev/null
lint_out="$(t lint --dir "$lint_dir" 2>&1 || true)"
assert_not_contains "a reachable recorded commit is silent" "$lint_out" "unreachable from any branch"
# The lint fixture's hand writes (the push-reconcile appends here and the
# advisory-cap loop below) deliberately step outside the readonly posture:
# the CLI created and last stamped this file, so it stands sealed at 0400,
# and the unseal re-opens it for the section's out-of-band probes. The sed
# probes beside them stay mode-neutral (rename-based).
chmod u+w "$f_lp"
printf '%s\n' 'commit deadbee99 pushed to origin' >>"$f_lp"
lint_out="$(t lint --dir "$lint_dir" 2>&1 || true)"
assert_contains "lint flags an unreachable recorded commit as hard" "$lint_out" \
	"recorded commit deadbee99"
printf '%s\n' 'commit deadbe00 landed and reverted; co-located deadbeef0 still owes its own check [2026-06-15 12:00 reshape annotation: deadbe00 superseded by the re-land]' >>"$f_lp"
lint_out="$(t lint --dir "$lint_dir" 2>&1 || true)"
assert_not_contains "a hash named inside a drift annotation tag is skipped" "$lint_out" "deadbe00"
assert_contains "a co-located hash the annotation does not name still reports" "$lint_out" "recorded commit deadbeef0"
printf '%s\n' 'commit deadbee98 landed then lost, unreachable everywhere, superseded by re-land' >>"$f_lp"
lint_out="$(t lint --dir "$lint_dir" 2>&1 || true)"
assert_contains "a drift word outside an annotation tag disposes nothing" "$lint_out" "recorded commit deadbee98"
printf '%s\n' 'commit deadbe01 lost entirely [2026-06-15 12:00 reshape annotation: deadbe01 accepted-lost, absent from every ref; the change survives on main as cafe5678, reverted by the later re-land]' >>"$f_lp"
lint_out="$(t lint --dir "$lint_dir" 2>&1 || true)"
assert_not_contains "an accepted-lost annotation accepts an on-main pointer extension" "$lint_out" "deadbe01"
assert_not_contains "the pointer hashes inside the disposed tag stay skipped" "$lint_out" "cafe5678"
printf '%s\n' 'commit 4654591 squashed into the series branch' >>"$f_lp"
lint_out="$(t lint --dir "$lint_dir" 2>&1 || true)"
assert_contains "a pure-decimal short hash under commit context reports" "$lint_out" "recorded commit 4654591"
printf '%s\n' 'counted 4654592 events in the window' >>"$f_lp"
lint_out="$(t lint --dir "$lint_dir" 2>&1 || true)"
assert_not_contains "a pure-decimal number without commit context stays invisible" "$lint_out" "4654592"
printf '%s\n' 'rebuild landed 20261120 across the window' >>"$f_lp"
lint_out="$(t lint --dir "$lint_dir" 2>&1 || true)"
assert_not_contains "the 8-digit date stamp stays invisible to the hash scan" "$lint_out" "20261120"
sed -i '/commit deadbee99 pushed to origin/d; /co-located deadbeef0 still owes/d; /commit deadbee98 landed then lost/d; /commit deadbe01 lost entirely/d; /commit 4654591 squashed into/d; /counted 4654592 events/d; /rebuild landed 20261120 across/d' "$f_lp"

# Claim hygiene: Owner without sidecar, sidecar without Owner, and an
# owner mismatch are hard on an open task; parity passes silently. Owner
# is claim-owned now, so the drift fixtures are written directly into the
# header (sed), the same direct-fixture approach the rest of this section
# uses (lint is the subject under test, not the write path).
sed -i 's/^\*\*Owner:\*\*.*/**Owner:** ghost-session/' "$f_lp"
lint_out="$(t lint --dir "$lint_dir" 2>&1 || true)"
assert_contains "lint flags Owner without a claim sidecar" "$lint_out" "Owner 'ghost-session' set without a claim sidecar"
sed -i 's/^\*\*Owner:\*\*.*/**Owner:**/' "$f_lp"
printf 'orphan-owner\n' >"$f_lp.claim"
lint_out="$(t lint --dir "$lint_dir" 2>&1 || true)"
assert_contains "lint flags a sidecar whose header Owner is empty" "$lint_out" \
	"claim sidecar present but header Owner is empty"
sed -i 's/^\*\*Owner:\*\*.*/**Owner:** live-owner/' "$f_lp"
lint_out="$(t lint --dir "$lint_dir" 2>&1 || true)"
assert_contains "lint flags a sidecar-owner mismatch" "$lint_out" "does not match header Owner 'live-owner'"
sed -i 's/^\*\*Owner:\*\*.*/**Owner:** orphan-owner/' "$f_lp"
if t lint --dir "$lint_dir" >/dev/null 2>&1; then ok "matching owner and sidecar passes"; else bad "matching owner and sidecar passes"; fi

# Terminal files are advisory-only: a Completed task with unchecked boxes
# and a stale sidecar never fails the exit code.
printf 'someone\n' >"$f_lp.claim"
sed -i 's/^\*\*Status:.*/**Status:** Completed/' "$f_lp"
sed -i '/^\*\*Updated:/a **Completed:** 2026-06-15 12:00' "$f_lp"
sed -i '/^\*\*Completed:/a **Duration:** N\/A' "$f_lp"
lint_out="$(t lint --dir "$lint_dir" 2>&1 || true)"
assert_contains "lint reports unchecked boxes on Completed as advisory" "$lint_out" \
	"unchecked Success Criteria boxes"
assert_contains "lint reports a stale sidecar on Completed as advisory" "$lint_out" \
	"stale claim sidecar"
if t lint --dir "$lint_dir" >/dev/null 2>&1; then ok "terminal-file drift keeps lint green"; else bad "terminal-file drift keeps lint green"; fi

# The ~ superseded annotation is its own lint state, neither an unchecked
# box nor a ticked lie: a ~-marked criterion never reports as unchecked
# on a terminal file, and an open file mixing ticked and ~ boxes is not
# reported as all-checked. Flipping the same line to a plain unticked
# box must report, so the pair pins the distinction.
f_lint_tilde="$lint_dir/current/20260601-0900-lint-tilde-probe.md"
printf '%s\n' '# Task: Lint Tilde Probe' '' '**Created:** 2026-06-01 09:00' '**Status:** Completed' '**Priority:** Low' '**Progress:** 0%' '**Owner:**' '**Updated:** 2026-06-01 09:30' '' '## Table of Contents' '' '## Objective' '' '## Success Criteria' '' '- ~ [ ] superseded criterion' '' '## Work Log' '' '## Execution Log' >"$f_lint_tilde"
lint_out="$(t lint --dir "$lint_dir" 2>&1 || true)"
assert_not_contains "a ~-marked criterion is not an unchecked box" "$lint_out" "lint-tilde-probe"
sed -i 's/^\*\*Status:.*/**Status:** Triage/' "$f_lint_tilde"
printf '%s\n' '- [x] done criterion' >>"$f_lint_tilde"
lint_out="$(t lint --dir "$lint_dir" 2>&1 || true)"
assert_not_contains "ticked and ~ boxes on an open task are not all-checked" "$lint_out" "lint-tilde-probe"
sed -i 's/^- ~ \[ \] superseded criterion$/- [ ] superseded criterion/' "$f_lint_tilde"
lint_out="$(t lint --dir "$lint_dir" 2>&1 || true)"
assert_not_contains "the unticked box alone stays quiet on an open task" "$lint_out" "lint-tilde-probe"
sed -i 's/^\*\*Status:.*/**Status:** Completed/' "$f_lint_tilde"
lint_out="$(t lint --dir "$lint_dir" 2>&1 || true)"
assert_contains "the same line unticked reports as unchecked" "$lint_out" \
	"ADVISORY current/20260601-0900-lint-tilde-probe.md: Status Completed with 1 unchecked Success Criteria boxes"
rm -f "$f_lint_tilde"

# An orphan sidecar (no task file behind it) is board corruption: hard.
printf 'ghost\n' >"$lint_dir/current/20240101-0900-ghost-task.md.claim"
lint_out="$(t lint --dir "$lint_dir" 2>&1 || true)"
assert_contains "lint flags an orphan claim sidecar as hard" "$lint_out" "claim sidecar with no task file"
rm -f "$lint_dir/current/20240101-0900-ghost-task.md.claim"

# Status Reason coupling: the header contract ties the reason to
# Blocked/Cancelled, so a Cancelled header without one is hard on an
# open task and advisory once archived. The stale-sidecar fixture above
# is dropped first: the archived leg must carry only the reason finding,
# and a stranded current/ sidecar would read as a harder orphan.
rm -f "$f_lp.claim"
sed -i 's/^\*\*Status:.*/**Status:** Cancelled/' "$f_lp"
lint_out="$(t lint --dir "$lint_dir" 2>&1 || true)"
assert_contains "lint flags Cancelled without a Status Reason as hard" "$lint_out" \
	"HARD current/$(basename "$f_lp")"
assert_contains "the Cancelled coupling finding names the missing reason" "$lint_out" \
	"Status Cancelled requires a Status Reason"
if t lint --dir "$lint_dir" >/dev/null 2>&1; then bad "lint exits 1 on Cancelled without a reason"; else ok "lint exits 1 on Cancelled without a reason"; fi
mv "$f_lp" "$lint_dir/archive/$(basename "$f_lp")"
lint_out="$(t lint --dir "$lint_dir" 2>&1 || true)"
assert_contains "archived Cancelled without a reason is advisory" "$lint_out" \
	"ADVISORY archive/$(basename "$f_lp"): Status Cancelled requires a Status Reason"
if t lint --dir "$lint_dir" >/dev/null 2>&1; then ok "archived Cancelled drift keeps lint green"; else bad "archived Cancelled drift keeps lint green"; fi
mv "$lint_dir/archive/$(basename "$f_lp")" "$f_lp"
sed -i 's/^\*\*Status:.*/**Status:** Completed/' "$f_lp"

# The Blocked leg of the same coupling: the set path refuses to land on
# Blocked without a reason (pinned in the set section), so lint owns the
# hand-edited and legacy drift. Owner is emptied first: an open status
# carrying this fixture's sidecar-less Owner would add the claim-drift
# hard finding and muddy the exit-code pins below.
sed -i 's/^\*\*Owner:\*\*.*/**Owner:**/' "$f_lp"
sed -i 's/^\*\*Status:.*/**Status:** Blocked/' "$f_lp"
lint_out="$(t lint --dir "$lint_dir" 2>&1 || true)"
assert_contains "lint flags Blocked without a Status Reason as hard" "$lint_out" \
	"HARD current/$(basename "$f_lp"): Status Blocked requires a Status Reason"
if t lint --dir "$lint_dir" >/dev/null 2>&1; then bad "lint exits 1 on Blocked without a reason"; else ok "lint exits 1 on Blocked without a reason"; fi
sed -i '/^\*\*Status:.*/a **Status Reason:** waiting on upstream repair' "$f_lp"
lint_out="$(t lint --dir "$lint_dir" 2>&1 || true)"
assert_not_contains "the reason clears the Blocked coupling finding" "$lint_out" "Status Blocked requires"
if t lint --dir "$lint_dir" >/dev/null 2>&1; then ok "Blocked with a reason keeps lint green"; else bad "Blocked with a reason keeps lint green"; fi
sed -i '/^\*\*Status Reason:/d' "$f_lp"
mv "$f_lp" "$lint_dir/archive/$(basename "$f_lp")"
lint_out="$(t lint --dir "$lint_dir" 2>&1 || true)"
assert_contains "archived Blocked without a reason is advisory" "$lint_out" \
	"ADVISORY archive/$(basename "$f_lp"): Status Blocked requires a Status Reason"
if t lint --dir "$lint_dir" >/dev/null 2>&1; then ok "archived Blocked drift keeps lint green"; else bad "archived Blocked drift keeps lint green"; fi
mv "$lint_dir/archive/$(basename "$f_lp")" "$f_lp"
sed -i 's/^\*\*Status:.*/**Status:** Completed/' "$f_lp"
lint_out="$(t lint --dir "$lint_dir" 2>&1 || true)"
assert_not_contains "a Completed header owes no Status Reason" "$lint_out" "requires a Status Reason"
if t lint --dir "$lint_dir" >/dev/null 2>&1; then ok "terminal-file reason absence keeps lint green"; else bad "terminal-file reason absence keeps lint green"; fi

# Archive hygiene: archiving an open task is advisory.
printf '%s\n' '# Task: Archived Open' '' '**Created:** 2024-01-01 09:01' '**Status:** Triage' '**Priority:** Low' '**Progress:** 0%' '**Owner:**' '**Updated:** 2024-01-01 09:30' '' '## Table of Contents' '' '## Objective' '' '## Success Criteria' '' '## Work Log' '' '## Execution Log' >"$lint_dir/archive/20240101-0901-archived-open.md"
lint_out="$(t lint --dir "$lint_dir" 2>&1 || true)"
assert_contains "lint reports an archived open task as advisory" "$lint_out" "archived while Triage"
if t lint --dir "$lint_dir" >/dev/null 2>&1; then ok "archive drift keeps lint green"; else bad "archive drift keeps lint green"; fi
rm -f "$lint_dir/archive/20240101-0901-archived-open.md"

# Advisory cap: the default output truncates and names the remainder;
# --verbose lists every finding.
for i in $(seq 1 30); do
	printf '%s\n' "see [report](../reports/$lp_reports/$i-filler.md)" >>"$f_lp"
done
lint_out="$(t lint --dir "$lint_dir" 2>&1 || true)"
assert_contains "default lint caps the advisory listing" "$lint_out" "more advisory findings (run tasks lint --verbose to list all)"
verbose_count="$(t lint --dir "$lint_dir" --verbose | grep -c '^ADVISORY')"
(( verbose_count >= 32 )) && ok "--verbose lists every advisory finding" || bad "--verbose lists every advisory finding (got $verbose_count)"
# Lint never writes: the fixture dashboard is byte-identical after a run.
board_before="$(cat "$lint_dir/dashboard.md")"
t lint --dir "$lint_dir" >/dev/null 2>&1 || true
assert_eq "lint leaves the dashboard untouched" "$board_before" "$(cat "$lint_dir/dashboard.md")"

section "set: CLI-owned header fields are refused outside the test seam"
# The Option-1 contract: header timeline fields (Created, Updated,
# Completed, Duration, Latest Update) are stamped by the CLI's own
# operations, never written through set. The battery runs with
# TASKS_TEST_CLOCK exported, so these probes unset it locally; every
# assertion runs in the parent because the harness counters are
# in-process.
guard_target="$(new_path --name "Guard Probe Target")"
guard_before="$(cat "$guard_target")"
guard_err="$(env -u TASKS_TEST_CLOCK "$TASKS_BIN" set "$guard_target" "Completed=2026-01-01 00:00" 2>&1 >/dev/null || true)"
assert_contains "set refuses Completed outside the seam" "$guard_err" "'Completed' is CLI-owned"
guard_err="$(env -u TASKS_TEST_CLOCK "$TASKS_BIN" set "$guard_target" Duration=1h 2>&1 >/dev/null || true)"
assert_contains "set refuses Duration outside the seam" "$guard_err" "'Duration' is CLI-owned"
guard_err="$(env -u TASKS_TEST_CLOCK "$TASKS_BIN" set "$guard_target" "Updated=2026-01-01 00:00" 2>&1 >/dev/null || true)"
assert_contains "set refuses Updated outside the seam" "$guard_err" "'Updated' is CLI-owned"
guard_err="$(env -u TASKS_TEST_CLOCK "$TASKS_BIN" set "$guard_target" "Created=2026-01-01 00:00" 2>&1 >/dev/null || true)"
assert_contains "set refuses Created outside the seam" "$guard_err" "'Created' is CLI-owned"
guard_err="$(env -u TASKS_TEST_CLOCK "$TASKS_BIN" set "$guard_target" "Latest Update=forged" 2>&1 >/dev/null || true)"
assert_contains "set refuses Latest Update outside the seam" "$guard_err" "'Latest Update' is CLI-owned"
guard_err="$(env -u TASKS_TEST_CLOCK "$TASKS_BIN" set "$guard_target" "Status=Completed" 2>&1 >/dev/null || true)"
assert_contains "set redirects Status=Completed to close" "$guard_err" "must go through 'tasks close'"
guard_err="$(env -u TASKS_TEST_CLOCK "$TASKS_BIN" set "$guard_target" "Status=Cancelled" 2>&1 >/dev/null || true)"
assert_contains "set redirects Status=Cancelled to close --cancelled" "$guard_err" "must go through 'tasks close --cancelled'"
assert_eq "the Status=Cancelled refusal leaves the file byte-identical" "$guard_before" "$(cat "$guard_target")"
guard_err="$(env -u TASKS_TEST_CLOCK "$TASKS_BIN" set "$guard_target" "Completed=2026-01-01 00:00" 2>&1 >/dev/null || true)"
assert_contains "the refusal points at the stamping subcommands" "$guard_err" "log/report/claim/close/stamp"
assert_not_contains "the refusal no longer names the seam variable" "$guard_err" "TASKS_TEST_CLOCK"
assert_eq "guard refusals leave the file byte-identical" "$guard_before" "$(cat "$guard_target")"
# Under the seam the same writes land: the fixture backdating path.
t set "$guard_target" "Completed=2026-01-01 00:00" "Duration=2h 30m" >/dev/null
assert_contains "seam admits Completed for fixtures" "$(grep -oP '^\*\*Completed:\*\*\s+\K.*' "$guard_target")" "2026-01-01 00:00"
t set "$guard_target" Updated= >/dev/null
assert_eq "an emptied Updated= pair refreshes to the pinned clock" "2026-06-15 12:00" \
	"$(grep -oP '^\*\*Updated:\*\*\s+\K.*' "$guard_target")"
guard_err="$(TASKS_TEST_CLOCK=garbage t show "$guard_target" 2>&1 >/dev/null || true)"
assert_contains "a malformed clock dies at startup" "$guard_err" "TASKS_TEST_CLOCK must be CLI-shaped"
guard_err="$(env -u TASKS_DIR "$TASKS_BIN" show "$guard_target" 2>&1 >/dev/null || true)"
assert_contains "the clock dies without an exported TASKS_DIR" "$guard_err" "honored only when TASKS_DIR is also exported"
# The redirect's target, pinned under the same production conditions: set
# cannot land Cancelled, so the reason rides Blocked and survives close
# --cancelled.
guard_reason="$(new_path --name "Cancelled Reason Route Probe")"
env -u TASKS_TEST_CLOCK "$TASKS_BIN" set "$guard_reason" "Status=Blocked" "Status Reason=awaiting decision" >/dev/null
TASKS_TEST_CLOCK="2026-06-16 09:00" t close "$guard_reason" --cancelled >/dev/null
assert_eq "the sanctioned Cancelled route lands the closure" "Cancelled" "$(grep -oP '^\*\*Status:\*\*\s+\K.*' "$guard_reason")"
assert_contains "the sanctioned Cancelled route keeps the reason set while Blocked" \
	"$(awk '/^## /{exit}{print}' "$guard_reason")" "**Status Reason:** awaiting decision"
rm -f "$guard_reason"
rm -f "$guard_target"
t render >/dev/null

section "close and stamp: closure stamping through the locked write path"
# close derives Duration from the Work Log anchors and stamps Completed
# from the CLI clock; the header rewrite rides write_header_fields, so
# field order stays canonical and the dashboard rows stay byte-compatible.
# Plain-close fixtures carry their Success Criteria checked: the completion
# gate (section below) refuses unchecked boxes, and these probes exercise
# the stamping, not the gate.
f_cl="$(new_path --name "Closure Probe")"
sed -i 's/^- \[ \] TODO$/- [x] TODO/' "$f_cl"
TASKS_TEST_CLOCK="2026-06-15 09:00" t log "$f_cl" "first anchor" >/dev/null
TASKS_TEST_CLOCK="2026-06-15 11:30" t log "$f_cl" "second anchor" >/dev/null
close_out="$(TASKS_TEST_CLOCK="2026-06-16 10:00" t close "$f_cl")"
assert_contains "close reports the stamped completion" "$close_out" "Completed 2026-06-16 10:00"
assert_contains "close reports the derived duration" "$close_out" "Duration 2h 30m"
assert_eq "close stamps Status Completed" "Completed" "$(grep -oP '^\*\*Status:\*\*\s+\K.*' "$f_cl")"
assert_eq "close stamps Completed from the CLI clock" "2026-06-16 10:00" \
	"$(grep -oP '^\*\*Completed:\*\*\s+\K.*' "$f_cl")"
assert_eq "close derives Duration from the Work Log anchors" "2h 30m" \
	"$(grep -oP '^\*\*Duration:\*\*\s+\K.*' "$f_cl")"
assert_eq "close refreshes Updated" "2026-06-16 10:00" \
	"$(grep -oP '^\*\*Updated:\*\*\s+\K.*' "$f_cl")"
cls_order="$(awk '/^## /{exit} {if (match($0, /^\*\*[^*:]+:\*\*/)) print substr($0, RSTART+2, RLENGTH-5)}' "$f_cl")"
assert_eq "close keeps the canonical header order" \
	"$(printf '%s\n' Created Status Priority Progress Owner Updated Completed Duration "Latest Update")" \
	"$cls_order"
board="$(cat "$DASH")"
cls_row="$(grep -F 'Closure Probe' <<<"$board")"
assert_contains "the Completed lane carries the stamped timestamp" "$cls_row" "2026-06-16 10:00"
assert_contains "the Completed lane carries the derived duration" "$cls_row" "2h 30m"
refuse "close refuses an already-Completed task" close "$f_cl"

# stamp re-stamps an already-Completed task and re-derives Duration.
stamp_out="$(TASKS_TEST_CLOCK="2026-06-20 08:00" t stamp "$f_cl")"
assert_contains "stamp re-stamps Completed" "$stamp_out" "Completed 2026-06-20 08:00"
assert_eq "stamp keeps Duration derived from the anchors" "2h 30m" \
	"$(grep -oP '^\*\*Duration:\*\*\s+\K.*' "$f_cl")"

# A multi-day span renders in the compact d/h form; fewer than two
# parseable anchors yields N/A.
f_md="$(new_path --name "Multi Day Probe")"
sed -i 's/^- \[ \] TODO$/- [x] TODO/' "$f_md"
TASKS_TEST_CLOCK="2026-06-15 08:00" t log "$f_md" "day one" >/dev/null
TASKS_TEST_CLOCK="2026-06-18 11:00" t log "$f_md" "day four" >/dev/null
TASKS_TEST_CLOCK="2026-06-18 12:00" t close "$f_md" >/dev/null
assert_eq "close renders multi-day durations in the compact form" "3d 3h" \
	"$(grep -oP '^\*\*Duration:\*\*\s+\K.*' "$f_md")"
f_na="$(new_path --name "No Anchor Probe")"
sed -i 's/^- \[ \] TODO$/- [x] TODO/' "$f_na"
refuse "stamp refuses a task that is not Completed" stamp "$f_na"
TASKS_TEST_CLOCK="2026-06-16 12:00" t close "$f_na" >/dev/null
assert_eq "close without two anchors stamps N/A" "N/A" \
	"$(grep -oP '^\*\*Duration:\*\*\s+\K.*' "$f_na")"

# Closing from Blocked drops the Status Reason and releases the claim:
# the header contract carries the reason only under Blocked/Cancelled, and
# a closed task owns nothing.
f_blk="$(new_path --name "Blocked Closure Probe")"
sed -i 's/^- \[ \] TODO$/- [x] TODO/' "$f_blk"
t set "$f_blk" Status=Blocked "Status Reason=waiting on deps" >/dev/null
t claim "$f_blk" --owner sess-closer >/dev/null
TASKS_TEST_CLOCK="2026-06-16 11:00" TASKS_SESSION=sess-closer t close "$f_blk" --generation "$(gen_of "$f_blk")" >/dev/null
assert_not_contains "close drops the Status Reason" "$(awk '/^## /{exit}{print}' "$f_blk")" "**Status Reason:**"
[[ ! -f "$f_blk.claim" ]] && ok "close removes the claim sidecar" || bad "close removes the claim sidecar"
assert_eq "close clears Owner" "1" "$(grep -c '^\*\*Owner:\*\*$' "$f_blk")"
refuse "close without a taskfile is refused" close
refuse "stamp without a taskfile is refused" stamp

section "close: the completion gate (unchecked boxes, named children, --force override)"
# The gate refuses before any write when the Success Criteria carry
# unchecked boxes or a named child task is still open; a named child is a
# task-ID-shaped token in the file that resolves to a board file, with the
# file's own ID, tokens naming no board file, and terminal children
# ignored. --force closes past a refusing gate and records the override as
# a Work Log anchor stamped at closure, so the elapsed Duration spans
# first anchor to closure on the forced path.
f_gate="$(new_path --name "Closure Gate Probe")"
TASKS_TEST_CLOCK="2026-06-15 09:00" t log "$f_gate" "first anchor" >/dev/null
TASKS_TEST_CLOCK="2026-06-15 10:00" t log "$f_gate" "second anchor" >/dev/null
gate_before="$(cat "$f_gate")"
gate_err="$(t close "$f_gate" 2>&1 >/dev/null || true)"
assert_contains "close refuses unchecked Success Criteria" "$gate_err" "fails the closure gate"
assert_contains "the refusal counts the unchecked boxes" "$gate_err" "unchecked Success Criteria boxes: 1"
assert_contains "the refusal offers the --force route" "$gate_err" "close anyway with --force"
assert_eq "the refused closure leaves the file byte-identical" "$gate_before" "$(cat "$f_gate")"
refuse "close without --force exits nonzero" close "$f_gate"

# A child declared on a dedicated dependency surface blocks even with
# every box checked, while a Work Log prose citation of the same open
# sibling closes clean (citation is not dependency): the dedicated
# surfaces are the ## Dependencies section, **Dependencies:** field
# lines, and **Child tasks:** declaration lines, with the parent's own ID
# and an ID that names no board file ignored there. Completing the child
# unlocks the parent.
f_gate_child="$(new_path --name "Gate Child Probe")"
f_gate_prose="$(new_path --name "Gate Prose Probe")"
sed -i 's/^- \[ \] TODO$/- [x] TODO/' "$f_gate_prose"
TASKS_TEST_CLOCK="2026-06-16 07:00" t log "$f_gate_prose" "work follows $(id_of "$f_gate_child"); tracked here as $(id_of "$f_gate_prose"); NOPE-9 names no board task" >/dev/null
TASKS_TEST_CLOCK="2026-06-16 07:30" t close "$f_gate_prose" >/dev/null
assert_eq "a Work Log prose citation of an open sibling closes clean" "Completed" \
	"$(grep -oP '^\*\*Status:\*\*\s+\K.*' "$f_gate_prose")"
f_gate_own="$(new_path --name "Gate Own ID Probe")"
sed -i 's/^- \[ \] TODO$/- [x] TODO/' "$f_gate_own"
t edit "$f_gate_own" --section Dependencies --append <<<"- $(id_of "$f_gate_own") is this file's own ID and NOPE-9 names no board task" >/dev/null
t close "$f_gate_own" >/dev/null
assert_eq "own ID and unknown tokens on a dependency surface are ignored" "Completed" \
	"$(grep -oP '^\*\*Status:\*\*\s+\K.*' "$f_gate_own")"
f_gate_parent="$(new_path --name "Gate Parent Probe")"
sed -i 's/^- \[ \] TODO$/- [x] TODO/' "$f_gate_parent"
t edit "$f_gate_parent" --section Dependencies --append <<<"- $(id_of "$f_gate_child")" >/dev/null
gate_err="$(t close "$f_gate_parent" 2>&1 >/dev/null || true)"
assert_contains "close refuses a child declared in the Dependencies section" "$gate_err" "unfinished named child task(s): $(id_of "$f_gate_child")"
refuse "the child gate refuses before any write" close "$f_gate_parent"
f_gate_field="$(new_path --name "Gate Dependencies Field Probe")"
sed -i 's/^- \[ \] TODO$/- [x] TODO/' "$f_gate_field"
t edit "$f_gate_field" --section Objective --append <<<"**Dependencies:** $(id_of "$f_gate_child")" >/dev/null
gate_err="$(t close "$f_gate_field" 2>&1 >/dev/null || true)"
assert_contains "close refuses a child named on a Dependencies field line" "$gate_err" "unfinished named child task(s): $(id_of "$f_gate_child")"
f_gate_decl="$(new_path --name "Gate Declaration Probe")"
sed -i 's/^- \[ \] TODO$/- [x] TODO/' "$f_gate_decl"
t edit "$f_gate_decl" --section Objective --append <<<"**Child tasks:** $(id_of "$f_gate_child")" >/dev/null
gate_err="$(t close "$f_gate_decl" 2>&1 >/dev/null || true)"
assert_contains "close refuses a declared child task" "$gate_err" "unfinished named child task(s): $(id_of "$f_gate_child")"
gate_out="$(TASKS_TEST_CLOCK="2026-06-16 07:45" t close "$f_gate_field" --force)"
assert_contains "close --force closes past a declared child" "$gate_out" "closed $(basename "$f_gate_field")"
assert_contains "the override note names the declared child" \
	"$(awk '/^## Work Log/{f=1} f' "$f_gate_field")" "unfinished named child task(s): $(id_of "$f_gate_child")"
sed -i 's/^- \[ \] TODO$/- [x] TODO/' "$f_gate_child"
TASKS_TEST_CLOCK="2026-06-16 08:00" t close "$f_gate_child" >/dev/null
t close "$f_gate_parent" >/dev/null
assert_eq "a parent closes once its declared child is terminal" "Completed" \
	"$(grep -oP '^\*\*Status:\*\*\s+\K.*' "$f_gate_parent")"

# The override: --force closes past the refusing gate and records the
# note as a Work Log anchor at the closure clock, and the Duration
# re-derives after that append, so the stamped span reads first anchor
# (09:00) to closure (12:00), not the pre-existing 1h span.
gate_out="$(TASKS_TEST_CLOCK="2026-06-15 12:00" t close "$f_gate" --force)"
assert_contains "close --force closes past the gate" "$gate_out" "closed $(basename "$f_gate")"
gate_log="$(awk '/^## Work Log/{f=1} f' "$f_gate")"
assert_contains "the override is recorded in the Work Log" "$gate_log" "closure gate overridden (--force)"
assert_contains "the override note names the finding" "$gate_log" "unchecked Success Criteria boxes: 1"
assert_eq "close --force still stamps Completed" "Completed" "$(grep -oP '^\*\*Status:\*\*\s+\K.*' "$f_gate")"
assert_eq "the override anchor bounds the elapsed Duration" "3h" \
	"$(grep -oP '^\*\*Duration:\*\*\s+\K.*' "$f_gate")"
gate_err="$(t close "$f_gate" --cancelled --force 2>&1 >/dev/null || true)"
assert_contains "the cancelled path refuses --force" "$gate_err" "--force gates the completion path only"

# --force on a gate that passes is a plain closure: no override note.
f_gate_ready="$(new_path --name "Gate Ready Probe")"
sed -i 's/^- \[ \] TODO$/- [x] TODO/' "$f_gate_ready"
t close "$f_gate_ready" --force >/dev/null
assert_not_contains "close --force on a ready gate writes no override note" \
	"$(awk '/^## Work Log/{f=1} f' "$f_gate_ready")" "closure gate overridden"

# The field-form dependency surfaces bind only before the ## Work Log
# heading: a line-initial **Dependencies:** citation inside a Work Log
# entry quotes the template form as prose, so it closes clean, while the
# same line in the header region still refuses.
f_gate_logfield="$(new_path --name "Gate Log Field Probe")"
f_gate_sibling="$(new_path --name "Gate Log Field Sibling")"
sed -i 's/^- \[ \] TODO$/- [x] TODO/' "$f_gate_logfield"
TASKS_TEST_CLOCK="2026-06-16 09:00" t log "$f_gate_logfield" "$(printf 'digest quoting the template field form\n**Dependencies:** %s' "$(id_of "$f_gate_sibling")")" >/dev/null
TASKS_TEST_CLOCK="2026-06-16 09:15" t close "$f_gate_logfield" >/dev/null
assert_eq "a Work Log field-form citation of an open sibling closes clean" "Completed" \
	"$(grep -oP '^\*\*Status:\*\*\s+\K.*' "$f_gate_logfield")"
f_gate_hdrfield="$(new_path --name "Gate Header Field Probe")"
sed -i 's/^- \[ \] TODO$/- [x] TODO/' "$f_gate_hdrfield"
sed -i "0,/^## /s//**Dependencies:** $(id_of "$f_gate_sibling")\n&/" "$f_gate_hdrfield"
gate_err="$(t close "$f_gate_hdrfield" 2>&1 >/dev/null || true)"
assert_contains "a header-region field-form line still refuses" "$gate_err" "unfinished named child task(s): $(id_of "$f_gate_sibling")"

# The ^``` fence toggle rides the shared criteria counter: a fenced
# example box inside Success Criteria counts zero in both the closure
# gate and the lint, so close proceeds without --force and the closed
# file reports no unchecked-box advisory.
f_gate_fence="$(new_path --name "Gate Fence Probe")"
sed -i 's/^- \[ \] TODO$/- [x] TODO/' "$f_gate_fence"
t edit "$f_gate_fence" --section "Success Criteria" --append <<'IN' >/dev/null
Fenced example:

```
- [ ] example box, fenced
```
IN
TASKS_TEST_CLOCK="2026-06-16 09:30" t close "$f_gate_fence" >/dev/null
assert_eq "a fenced unticked example box does not block close" "Completed" \
	"$(grep -oP '^\*\*Status:\*\*\s+\K.*' "$f_gate_fence")"
fence_lint="$(t lint --verbose 2>&1 || true)"
assert_not_contains "lint does not count the fenced box as unchecked" "$fence_lint" \
	"current/$(basename "$f_gate_fence"): Status Completed with 1 unchecked Success Criteria boxes"
rm -f "$f_gate" "$f_gate_child" "$f_gate_prose" "$f_gate_own" "$f_gate_parent" "$f_gate_field" "$f_gate_decl" "$f_gate_ready" "$f_gate_logfield" "$f_gate_sibling" "$f_gate_hdrfield" "$f_gate_fence"
t render >/dev/null

section "close: the ~ superseded annotation resolves unticked criteria"
# A Success Criteria line marked '- ~ [ ] ' counts as resolved for the
# closure gate: close proceeds without --force and its Work Log entry
# lists the marked criteria as superseded, stamped at the closure clock
# so the elapsed Duration spans first anchor to closure. Plain unticked
# boxes still refuse, listing only themselves, and --force carries the
# superseded fragment in the override note.
f_tilde="$(new_path --name "Superseded Annotation Probe")"
TASKS_TEST_CLOCK="2026-06-16 06:00" t log "$f_tilde" "only anchor" >/dev/null
sed -i 's/^- \[ \] TODO$/- ~ [ ] old criterion, superseded by the redesign/' "$f_tilde"
TASKS_TEST_CLOCK="2026-06-16 06:30" t close "$f_tilde" >/dev/null
assert_eq "a ~-marked file closes without --force" "Completed" \
	"$(grep -oP '^\*\*Status:\*\*\s+\K.*' "$f_tilde")"
tilde_log="$(awk '/^## Work Log/{f=1} f' "$f_tilde")"
assert_contains "the close entry lists the superseded criteria" "$tilde_log" \
	"close: 1 superseded Success Criteria: old criterion, superseded by the redesign"
assert_eq "the superseded note anchor bounds the elapsed Duration" "30m" \
	"$(grep -oP '^\*\*Duration:\*\*\s+\K.*' "$f_tilde")"
f_tilde_mix="$(new_path --name "Mixed Boxes Probe")"
sed -i 's/^- \[ \] TODO$/- ~ [ ] superseded criterion/' "$f_tilde_mix"
t edit "$f_tilde_mix" --section "Success Criteria" --append <<<"- [ ] still open criterion" >/dev/null
gate_err="$(t close "$f_tilde_mix" 2>&1 >/dev/null || true)"
assert_contains "mixed unticked and ~ criteria refuse" "$gate_err" "fails the closure gate"
assert_contains "the refusal counts only the unticked box" "$gate_err" "unchecked Success Criteria boxes: 1"
assert_not_contains "the refusal does not list the superseded criterion" "$gate_err" "superseded criterion"
refuse "mixed boxes refuse without --force" close "$f_tilde_mix"
TASKS_TEST_CLOCK="2026-06-16 07:00" t close "$f_tilde_mix" --force >/dev/null
mix_log="$(awk '/^## Work Log/{f=1} f' "$f_tilde_mix")"
assert_contains "the --force override lists the overridden finding" "$mix_log" "unchecked Success Criteria boxes: 1"
assert_contains "the --force override lists the superseded criteria" "$mix_log" "superseded Success Criteria: superseded criterion"
rm -f "$f_tilde" "$f_tilde_mix"
t render >/dev/null

section "close: verdict markers and the unverifiable gate"
# The three-way verdict dimension rides the same shared criteria counter
# the gate and lint run: a Success Criteria line may carry (verdict:
# verified), (verdict: refuted), or (verdict: unverifiable), optionally
# with (exception: <text>) documenting on the same line why closure is
# acceptable without recorded evidence. The gate refuses a criterion
# whose unverifiable verdict lacks the documented exception (the
# mandatory-unverifiable class) and admits one that carries it; verified
# and refuted classify through the same counter without gate rules of
# their own. Fenced example markers count zero in both consumers, a
# verdict citation outside Success Criteria classifies as nothing, and
# plain-box files (no verdict tags) classify exactly as before.
f_vv="$(new_path --name "Unverifiable Gate Probe")"
TASKS_TEST_CLOCK="2026-06-16 10:00" t log "$f_vv" "only anchor" >/dev/null
sed -i 's/^- \[ \] TODO$/- [x] TODO/' "$f_vv"
t edit "$f_vv" --section "Success Criteria" --append <<<"- [x] unestablishable claim (verdict: unverifiable)" >/dev/null
TASKS_TEST_CLOCK="2026-06-16 10:15" t log "$f_vv" "digest quoting (verdict: unverifiable) as prose" >/dev/null
vv_before="$(cat "$f_vv")"
vv_err="$(t close "$f_vv" 2>&1 >/dev/null || true)"
assert_contains "close refuses an unverifiable verdict without an exception" "$vv_err" "fails the closure gate"
assert_contains "the refusal names the unexcepted unverifiable criterion" "$vv_err" \
	"unverifiable Success Criteria verdict(s) without a documented exception: unestablishable claim (verdict: unverifiable)"
assert_not_contains "the refusal adds no unticked count for ticked criteria" "$vv_err" "unchecked Success Criteria boxes"
assert_not_contains "a Work Log prose citation of the verdict stays inert" "$vv_err" "digest quoting"
assert_eq "the refused verdict closure leaves the file byte-identical" "$vv_before" "$(cat "$f_vv")"
refuse "the verdict gate refuses without --force" close "$f_vv"
vv_out="$(TASKS_TEST_CLOCK="2026-06-16 10:30" t close "$f_vv" --force)"
assert_contains "close --force closes past the verdict gate" "$vv_out" "closed $(basename "$f_vv")"
vv_log="$(awk '/^## Work Log/{f=1} f' "$f_vv")"
assert_contains "the override note names the verdict finding" "$vv_log" \
	"unverifiable Success Criteria verdict(s) without a documented exception: unestablishable claim"

# The documented exception admits the closure: the same criterion with
# (exception: ...) on the line closes without --force.
f_vv_ok="$(new_path --name "Excepted Verdict Probe")"
sed -i 's/^- \[ \] TODO$/- [x] TODO/' "$f_vv_ok"
t edit "$f_vv_ok" --section "Success Criteria" --append \
	<<<"- [x] unestablishable claim (verdict: unverifiable) (exception: design-review sign-off recorded in the Decision Log)" >/dev/null
TASKS_TEST_CLOCK="2026-06-16 10:45" t close "$f_vv_ok" >/dev/null
assert_eq "the documented exception admits the closure" "Completed" \
	"$(grep -oP '^\*\*Status:\*\*\s+\K.*' "$f_vv_ok")"

# Refuted and verified verdicts carry no gate rule of their own: a
# refuted claim left unticked refuses as a plain unticked box.
f_vv_ref="$(new_path --name "Refuted Classification Probe")"
sed -i 's/^- \[ \] TODO$/- [x] TODO/' "$f_vv_ref"
t edit "$f_vv_ref" --section "Success Criteria" --append <<<"- [ ] disproven claim (verdict: refuted)" >/dev/null
vv_err="$(t close "$f_vv_ref" 2>&1 >/dev/null || true)"
assert_contains "a refuted claim unticked refuses as a plain unticked box" "$vv_err" "unchecked Success Criteria boxes: 1"
assert_not_contains "the refuted verdict adds no gate finding of its own" "$vv_err" "verdict(s) without a documented exception"

# The verdict dimension is box-state-agnostic: a ~-superseded criterion
# carrying an unexcepted unverifiable verdict refuses too, and the
# finding names it stripped of the superseded marker prefix.
f_vv_sup="$(new_path --name "Superseded Verdict Probe")"
sed -i 's/^- \[ \] TODO$/- ~ [ ] replaced claim (verdict: unverifiable)/' "$f_vv_sup"
vv_err="$(t close "$f_vv_sup" 2>&1 >/dev/null || true)"
assert_contains "a superseded criterion with an unexcepted unverifiable verdict refuses" "$vv_err" "fails the closure gate"
assert_contains "the verdict finding strips the superseded marker prefix" "$vv_err" \
	"unverifiable Success Criteria verdict(s) without a documented exception: replaced claim (verdict: unverifiable)"
assert_not_contains "the superseded verdict finding adds no unticked count" "$vv_err" "unchecked Success Criteria boxes"

# Fenced example verdict markers count zero in the gate and the lint.
f_vv_fence="$(new_path --name "Verdict Fence Probe")"
sed -i 's/^- \[ \] TODO$/- [x] TODO/' "$f_vv_fence"
t edit "$f_vv_fence" --section "Success Criteria" --append <<'IN' >/dev/null
Example markers:

```
- [ ] fenced example (verdict: unverifiable)
- [x] fenced established example (verdict: verified)
```
IN
TASKS_TEST_CLOCK="2026-06-16 11:15" t close "$f_vv_fence" >/dev/null
assert_eq "fenced verdict markers do not block close" "Completed" \
	"$(grep -oP '^\*\*Status:\*\*\s+\K.*' "$f_vv_fence")"
vv_lint="$(t lint --verbose 2>&1 || true)"
assert_not_contains "lint reports no drift for the fenced verdict criteria" "$vv_lint" "$(basename "$f_vv_fence")"

# Gate and lint classify through the ONE shared counter: the same body's
# counts agree across the gate's refusal findings (close leg, Status
# untouched) and the lint's advisories (lint leg, the same file hand-set
# Completed the way the lint section's direct fixtures are).
f_vv_agree="$(new_path --name "Verdict Agreement Probe")"
sed -i 's/^- \[ \] TODO$/- [x] TODO/' "$f_vv_agree"
t edit "$f_vv_agree" --section "Success Criteria" --append <<'IN' >/dev/null
- [x] verified claim (verdict: verified)
- [x] unestablishable claim (verdict: unverifiable)
- [x] disproven claim (verdict: refuted)
- [ ] open claim
IN
vv_err="$(t close "$f_vv_agree" 2>&1 >/dev/null || true)"
assert_contains "the gate counts the unticked box" "$vv_err" "unchecked Success Criteria boxes: 1"
assert_contains "the gate counts the unexcepted unverifiable verdict" "$vv_err" \
	"unverifiable Success Criteria verdict(s) without a documented exception: unestablishable claim (verdict: unverifiable)"
assert_not_contains "the gate states no refuted finding" "$vv_err" "refuted"
sed -i 's/^\*\*Status:.*/**Status:** Completed/' "$f_vv_agree"
vv_lint="$(t lint --verbose 2>&1 || true)"
assert_contains "lint counts the same unchecked box" "$vv_lint" \
	"ADVISORY current/$(basename "$f_vv_agree"): Status Completed with 1 unchecked Success Criteria boxes"
assert_contains "lint counts the same refuted verdict" "$vv_lint" \
	"ADVISORY current/$(basename "$f_vv_agree"): Status Completed with 1 refuted Success Criteria verdict(s)"
assert_contains "lint counts the same unverifiable verdict" "$vv_lint" \
	"ADVISORY current/$(basename "$f_vv_agree"): Status Completed with 1 unverifiable Success Criteria verdict(s) without a documented exception"
assert_not_contains "a verified verdict reports no drift anywhere" "$vv_lint" \
	"$(basename "$f_vv_agree"): Status Completed with 1 verified Success"

# The open-file nudge splits on the exception state: an all-checked open
# file with an unexcepted unverifiable gets the corrected refusal nudge
# instead of the closure nudge the gate would refuse, and documenting the
# exception restores the plain closure nudge.
f_vv_nudge="$(new_path --name "Verdict Nudge Probe")"
sed -i 's/^- \[ \] TODO$/- [x] TODO (verdict: unverifiable)/' "$f_vv_nudge"
vv_lint="$(t lint --verbose 2>&1 || true)"
assert_contains "the open all-checked nudge names the unverifiable block" "$vv_lint" \
	"ADVISORY current/$(basename "$f_vv_nudge"): all 1 Success Criteria boxes checked while Triage, but 1 unverifiable verdict(s) lack documented exceptions (closure refuses)"
assert_not_contains "the plain closure nudge stays silent while the block stands" "$vv_lint" \
	"$(basename "$f_vv_nudge"): all 1 Success Criteria boxes checked while Triage (closure is 'tasks close')"
sed -i 's/(verdict: unverifiable)/(verdict: unverifiable) (exception: recorded sign-off)/' "$f_vv_nudge"
vv_lint="$(t lint --verbose 2>&1 || true)"
assert_contains "the exception restores the plain closure nudge" "$vv_lint" \
	"ADVISORY current/$(basename "$f_vv_nudge"): all 1 Success Criteria boxes checked while Triage (closure is 'tasks close')"
rm -f "$f_vv" "$f_vv_ok" "$f_vv_ref" "$f_vv_sup" "$f_vv_fence" "$f_vv_agree" "$f_vv_nudge"
t render >/dev/null

# --- evidence-backed closure (ORCH-4-4-5) -----------------------------------
#
# A ticked criterion may carry an (evidence: ../reports/...) pointer naming
# the report deposit its recorded evidence lives in, in the same ../reports/
# form the `tasks report` deposit prints and its Work Log entry links. The
# closure gate resolves every pointer live at close, exactly as the
# DEAD_REPORT_LINK class resolves it: a dead pointer refuses the closure
# unless the same line documents an (exception: ...), the same admission
# shape the unverifiable verdict rides. Files predating evidence pointers
# carry none and gate exactly as before, so legacy closures never
# retro-block; a fenced example pointer counts zero; a pointer cited as
# prose outside Success Criteria classifies as nothing for the gate.

# The CLI path: the deposit `tasks report` prints is exactly the path an
# evidence pointer names, and a pointer at that live deposit closes clean
# without --force or exception.
f_evc_live="$(new_path --name "Evidence Live Link")"
ev_deposit="$(t report "$f_evc_live" --slug ev-live --from worker --digest "live evidence" <<<"evidence body")"
ev_rel="${ev_deposit#"$TASKS_DIR"/}"
sed -i "s|^- \[ \] TODO$|- [x] TODO (evidence: ../${ev_rel})|" "$f_evc_live"
ev_live_err="$(t close "$f_evc_live" 2>&1 >/dev/null || true)"
assert_not_contains "a live evidence pointer adds no gate finding" "$ev_live_err" "dead evidence link"
TASKS_TEST_CLOCK="2026-06-16 12:10" t close "$f_evc_live" >/dev/null
assert_eq "an evidence pointer at the deposited report closes clean" "Completed" \
	"$(grep -oP '^\*\*Status:\*\*\s+\K.*' "$f_evc_live")"

# A dead pointer refuses the gate: the finding names the target and its
# criterion, the file stays byte-identical, and --force is the only way
# past without an exception.
f_evc_dead="$(new_path --name "Evidence Dead Link")"
sed -i "s|^- \[ \] TODO$|- [x] TODO (evidence: ../reports/$(basename "$f_evc_dead")/99-gone.md)|" "$f_evc_dead"
evd_before="$(cat "$f_evc_dead")"
evd_err="$(t close "$f_evc_dead" 2>&1 >/dev/null || true)"
assert_contains "close refuses a dead evidence pointer" "$evd_err" "fails the closure gate"
assert_contains "the refusal names the dead target and its criterion" "$evd_err" \
	"dead evidence link(s) on Success Criteria without a documented exception: ../reports/$(basename "$f_evc_dead")/99-gone.md (TODO (evidence: ../reports/$(basename "$f_evc_dead")/99-gone.md))"
assert_eq "the refused evidence closure leaves the file byte-identical" "$evd_before" "$(cat "$f_evc_dead")"
refuse "the evidence gate refuses without --force" close "$f_evc_dead"

# The documented exception admits the dead pointer: one line, not a form.
f_evc_exc="$(new_path --name "Evidence Excepted Link")"
sed -i "s|^- \[ \] TODO$|- [x] TODO (evidence: ../reports/$(basename "$f_evc_exc")/99-gone.md) (exception: deposit loss accepted in the Decision Log)|" "$f_evc_exc"
TASKS_TEST_CLOCK="2026-06-16 12:30" t close "$f_evc_exc" >/dev/null
assert_eq "the documented exception admits the dead-evidence closure" "Completed" \
	"$(grep -oP '^\*\*Status:\*\*\s+\K.*' "$f_evc_exc")"

# --force closes past the dead pointer and records the finding in the
# override note, the same audit trail every other gate class rides.
f_evc_force="$(new_path --name "Evidence Force Probe")"
sed -i "s|^- \[ \] TODO$|- [x] TODO (evidence: ../reports/$(basename "$f_evc_force")/99-gone.md)|" "$f_evc_force"
evf_out="$(TASKS_TEST_CLOCK="2026-06-16 12:40" t close "$f_evc_force" --force)"
assert_contains "close --force closes past the dead evidence pointer" "$evf_out" "closed $(basename "$f_evc_force")"
evf_log="$(awk '/^## Work Log/{f=1} f' "$f_evc_force")"
assert_contains "the override note names the dead evidence finding" "$evf_log" \
	"dead evidence link(s) on Success Criteria without a documented exception: ../reports/$(basename "$f_evc_force")/99-gone.md"

# Legacy grandfathering: a file predating evidence pointers carries none,
# so nothing evidence-shaped fires and closure proceeds exactly as before.
f_evc_legacy="$(new_path --name "Evidence Legacy Probe")"
sed -i 's/^- \[ \] TODO$/- [x] established without a pointer/' "$f_evc_legacy"
evl_out="$(TASKS_TEST_CLOCK="2026-06-16 12:50" t close "$f_evc_legacy" 2>&1)"
assert_not_contains "a file without evidence pointers raises no evidence finding" "$evl_out" "dead evidence link"
assert_contains "a legacy file without evidence pointers still closes" "$evl_out" "closed $(basename "$f_evc_legacy")"

# Fenced example pointers count zero in the gate.
f_evc_fence="$(new_path --name "Evidence Fence Probe")"
sed -i 's/^- \[ \] TODO$/- [x] TODO/' "$f_evc_fence"
t edit "$f_evc_fence" --section "Success Criteria" --append <<'IN' >/dev/null
Example pointers:

```
- [x] fenced example (evidence: ../reports/nosuch/99-gone.md)
```
IN
TASKS_TEST_CLOCK="2026-06-16 13:00" t close "$f_evc_fence" >/dev/null
assert_eq "fenced evidence pointers do not block close" "Completed" \
	"$(grep -oP '^\*\*Status:\*\*\s+\K.*' "$f_evc_fence")"

# An evidence-shaped pointer outside Success Criteria is prose: citation
# is not evidence, and the gate never classifies it.
f_evc_prose="$(new_path --name "Evidence Prose Probe")"
sed -i 's/^- \[ \] TODO$/- [x] TODO/' "$f_evc_prose"
t log "$f_evc_prose" "cites (evidence: ../reports/nosuch/99-gone.md) as prose" >/dev/null
evp_out="$(TASKS_TEST_CLOCK="2026-06-16 13:10" t close "$f_evc_prose" 2>&1)"
assert_not_contains "a Work Log prose citation of an evidence pointer stays inert" "$evp_out" "dead evidence link"
assert_contains "a prose citation closes without the gate" "$evp_out" "closed $(basename "$f_evc_prose")"

rm -f "$f_evc_live" "$f_evc_dead" "$f_evc_exc" "$f_evc_force" "$f_evc_legacy" "$f_evc_fence" "$f_evc_prose"
t render >/dev/null

# The liveness machinery extends to the tag form: with a live target the
# open file lints clean, the same file pointed at a missing target picks
# up the advisory dead-link finding and the doctor's DEAD_REPORT_LINK
# record, and close refuses through the same scan (one shared verdict).
f_evc_lint="$(new_path --name "Evidence Liveness Probe")"
sed -i "s|^- \[ \] TODO$|- [x] TODO (evidence: ../reports/$(basename "$f_evc_lint")/01-here.md)|" "$f_evc_lint"
mkdir -p "$TASKS_DIR/reports/$(basename "$f_evc_lint")"
printf 'deposit\n' >"$TASKS_DIR/reports/$(basename "$f_evc_lint")/01-here.md"
evl_lint="$(t lint --verbose 2>&1 || true)"
assert_not_contains "lint stays silent on a live evidence pointer" "$evl_lint" "$(basename "$f_evc_lint"): dead report link"
rm -f "$TASKS_DIR/reports/$(basename "$f_evc_lint")/01-here.md"
evl_lint="$(t lint --verbose 2>&1 || true)"
assert_contains "lint flags a dead evidence pointer as advisory" "$evl_lint" \
	"current/$(basename "$f_evc_lint"): dead report link"
assert_contains "the advisory names the pointer target" "$evl_lint" \
	"../reports/$(basename "$f_evc_lint")/01-here.md"
evc_gate_err="$(t close "$f_evc_lint" 2>&1 >/dev/null || true)"
assert_contains "the gate and the lint share the one liveness verdict" "$evc_gate_err" \
	"dead evidence link(s) on Success Criteria without a documented exception"
evc_doc="$(t doctor --json)"
assert_contains "the doctor reports the dead evidence pointer" "$evc_doc" "DEAD_REPORT_LINK"
assert_contains "the doctor record names the dead evidence file" "$evc_doc" "$(basename "$f_evc_lint")"
rm -f "$f_evc_lint"
t render >/dev/null

# Legacy grandfathering on the read side: a terminal file whose evidence
# pointer went dead never blocks (archived files are grandfathered), and
# the --all view still surfaces the shape as a grandfathered record.
f_evc_arc="$(new_path --name "Evidence Grandfather Probe")"
sed -i "s|^- \[ \] TODO$|- [x] TODO (evidence: ../reports/$(basename "$f_evc_arc")/99-gone.md)|" "$f_evc_arc"
sed -i 's/^\*\*Status:.*/**Status:** Completed/' "$f_evc_arc"
t archive "$f_evc_arc" >/dev/null
evc_doc="$(t doctor --json)"
assert_not_contains "the doctor default stays silent on the archived dead pointer" "$evc_doc" "$(basename "$f_evc_arc")"
evc_doc_all="$(t doctor --json --all)"
assert_contains "the --all view lists the archived dead pointer as grandfathered" "$evc_doc_all" \
	"\"code\":\"DEAD_REPORT_LINK\",\"file\":\"archive/$(basename "$f_evc_arc")\""
rm -f "$TASKS_DIR/archive/$(basename "$f_evc_arc")"
t render >/dev/null

# The traversal guard: an evidence pointer escaping the reports namespace
# through a ".." path segment stays dead even though the traversed file
# exists, so a ticked criterion cannot prove itself with its own task
# file (or any tree file); the gate refuses, and lint and the doctor
# flag the same escaping target through the one shared resolution.
f_evc_trav="$(new_path --name "Evidence Traversal Probe")"
sed -i "s|^- \[ \] TODO$|- [x] TODO (evidence: ../reports/../current/$(basename "$f_evc_trav"))|" "$f_evc_trav"
trav_before="$(cat "$f_evc_trav")"
trav_err="$(t close "$f_evc_trav" 2>&1 >/dev/null || true)"
assert_contains "a reports-escaping evidence pointer refuses close though its file exists" "$trav_err" \
	"dead evidence link(s) on Success Criteria without a documented exception"
assert_contains "the traversal refusal names the escaping target" "$trav_err" \
	"../reports/../current/$(basename "$f_evc_trav")"
assert_eq "the refused traversal closure leaves the file byte-identical" "$trav_before" "$(cat "$f_evc_trav")"
refuse "the traversal gate refuses without --force" close "$f_evc_trav"
trav_lint="$(t lint --verbose 2>&1 || true)"
assert_contains "lint flags the reports-escaping target as a dead link" "$trav_lint" \
	"current/$(basename "$f_evc_trav"): dead report link"
trav_doc="$(t doctor --json)"
assert_contains "the doctor records the reports-escaping target" "$trav_doc" "DEAD_REPORT_LINK"
rm -f "$f_evc_trav"
t render >/dev/null

# Per-match records: every citation on a criterion line is validated, so
# a dead second evidence tag cannot hide behind a live first one.
f_evc_two="$(new_path --name "Evidence Two Tag Probe")"
ev_dep2="$(t report "$f_evc_two" --slug ev-two --from worker --digest "two-tag probe" <<<"body")"
ev_rel2="${ev_dep2#"$TASKS_DIR"/}"
sed -i "s|^- \[ \] TODO$|- [x] TODO (evidence: ../${ev_rel2}) (evidence: ../reports/$(basename "$f_evc_two")/99-gone.md)|" "$f_evc_two"
ev2_err="$(t close "$f_evc_two" 2>&1 >/dev/null || true)"
assert_contains "a dead second evidence tag refuses behind a live first" "$ev2_err" \
	"dead evidence link(s) on Success Criteria without a documented exception"
assert_contains "the two-tag refusal names the dead second tag" "$ev2_err" \
	"../reports/$(basename "$f_evc_two")/99-gone.md"

# The markdown link form gates on criteria claim lines too: the same
# ../reports/ semantics as the tag form, dead-refusing at close, live
# closing clean. Detection stays scoped to claim lines, so a markdown
# link cited in the Work Log keeps classifying as prose for the gate.
f_evc_md="$(new_path --name "Evidence Markdown Probe")"
sed -i "s|^- \[ \] TODO$|- [x] TODO cites [deposit](../reports/$(basename "$f_evc_md")/99-gone.md)|" "$f_evc_md"
md_err="$(t close "$f_evc_md" 2>&1 >/dev/null || true)"
assert_contains "a dead markdown citation on a ticked criterion refuses close" "$md_err" \
	"dead evidence link(s) on Success Criteria without a documented exception"
f_evc_md2="$(new_path --name "Evidence Markdown Live Probe")"
md_dep="$(t report "$f_evc_md2" --slug ev-md --from worker --digest "markdown probe" <<<"body")"
md_rel="${md_dep#"$TASKS_DIR"/}"
sed -i "s|^- \[ \] TODO$|- [x] TODO cites [deposit](../${md_rel})|" "$f_evc_md2"
TASKS_TEST_CLOCK="2026-06-16 13:20" t close "$f_evc_md2" >/dev/null
assert_eq "a live markdown citation on a ticked criterion closes clean" "Completed" \
	"$(grep -oP '^\*\*Status:\*\*\s+\K.*' "$f_evc_md2")"
f_evc_wl="$(new_path --name "Evidence Work Log Scope Probe")"
sed -i 's/^- \[ \] TODO$/- [x] established without a pointer/' "$f_evc_wl"
t log "$f_evc_wl" "links [a gone report](../reports/nosuch/99-gone.md) as prose" >/dev/null
wl_out="$(TASKS_TEST_CLOCK="2026-06-16 13:30" t close "$f_evc_wl" 2>&1)"
assert_not_contains "a dead markdown link in the Work Log never blocks close" "$wl_out" "dead evidence link"
assert_contains "the Work-Log-cited markdown link closes without the gate" "$wl_out" "closed $(basename "$f_evc_wl")"

# The lint scanner skips fenced content for the tag form too (companion
# to EVC-6's gate pin): a fenced example tag picks up no advisory.
f_evc_fence2="$(new_path --name "Evidence Lint Fence Probe")"
sed -i 's/^- \[ \] TODO$/- [x] TODO/' "$f_evc_fence2"
t edit "$f_evc_fence2" --section "Success Criteria" --append <<'IN' >/dev/null
Example pointers:

```
- [x] fenced example (evidence: ../reports/nosuch/99-gone.md)
```
IN
fence2_lint="$(t lint --verbose 2>&1 || true)"
assert_not_contains "lint stays silent on a fenced evidence tag" "$fence2_lint" \
	"$(basename "$f_evc_fence2"): dead report link"
rm -f "$f_evc_two" "$f_evc_md" "$f_evc_md2" "$f_evc_wl" "$f_evc_fence2"
t render >/dev/null

section "archive: terminal tasks move to archive/"
# The sanctioned alternative to the hand mv the battery's earlier archive
# lane tests used: archive refuses open tasks, moves a terminal one under
# the lock, drops any claim sidecar on the way, and re-renders. Reports
# deposited before and after the move share one reports dir keyed by the
# preserved basename, so every ../reports/ link keeps resolving.
f_ar="$(new_path --name "Archive Move Target")"
sed -i 's/^- \[ \] TODO$/- [x] TODO/' "$f_ar"
ar_err="$(t archive "$f_ar" 2>&1 >/dev/null || true)"
refuse "archive refuses a non-terminal task" archive "$f_ar"
assert_contains "archive refusal names the closure path" "$ar_err" "use 'tasks close'"
TASKS_TEST_CLOCK="2026-06-16 09:00" t close "$f_ar" >/dev/null
printf 'pre-archive report body\n' | t report "$f_ar" --slug pre-archive --digest "before the move" >/dev/null
ar_out="$(t archive "$f_ar")"
assert_contains "archive reports the moved file" "$ar_out" "$(basename "$f_ar")"
[[ -f "$TASKS_DIR/archive/$(basename "$f_ar")" ]] && ok "the archived file lives in archive/" || bad "the archived file lives in archive/"
[[ ! -e "$f_ar" ]] && ok "current/ no longer carries the file" || bad "current/ no longer carries the file"
[[ ! -f "$TASKS_DIR/archive/$(basename "$f_ar").claim" ]] && ok "no claim sidecar travels to archive/" || bad "no claim sidecar travels to archive/"
arch_lane="$(awk '/^## Archive/{f=1} f' <"$DASH")"
assert_contains "the Archive lane renders the moved task" "$arch_lane" "(./archive/$(basename "$f_ar"))"
comp_lane="$(awk '/^## Completed/{f=1} /^## Archive/{f=0} f' <"$DASH")"
assert_not_contains "the Completed lane drops the moved task" "$comp_lane" "Archive Move Target"
printf 'post-archive report body\n' | t report "$TASKS_DIR/archive/$(basename "$f_ar")" --slug post-archive --digest "after the move" >/dev/null
[[ -f "$TASKS_DIR/reports/$(basename "$f_ar")/02-post-archive.md" ]] \
	&& ok "post-archive report deposits under the same reports dir" || bad "post-archive report deposits under the same reports dir"
assert_contains "the archived file links the post-archive report" \
	"$(cat "$TASKS_DIR/archive/$(basename "$f_ar")")" "(../reports/$(basename "$f_ar")/02-post-archive.md)"
refuse "archive refuses an already-archived task" archive "$TASKS_DIR/archive/$(basename "$f_ar")"
refuse "archive refuses an unknown task file" archive NOPE-9.md
refuse "archive without a taskfile is refused" archive
f_ar2="$(new_path --name "Archive Claim Drop")"
sed -i 's/^- \[ \] TODO$/- [x] TODO/' "$f_ar2"
t close "$f_ar2" >/dev/null
printf 'sess-ghost\n' >"$f_ar2.claim"
t archive "$f_ar2" >/dev/null
[[ ! -f "$TASKS_DIR/archive/$(basename "$f_ar2").claim" ]] && ok "archive drops a stale claim sidecar" || bad "archive drops a stale claim sidecar"
f_ar3="$(new_path --name "Archive Cancelled Target")"
t set "$f_ar3" Status=Cancelled "Status Reason=archive probe" >/dev/null
t archive "$f_ar3" >/dev/null
[[ -f "$TASKS_DIR/archive/$(basename "$f_ar3")" ]] && ok "a Cancelled task archives" || bad "a Cancelled task archives"
assert_contains "the Archive lane renders the cancelled task too" "$(awk '/^## Archive/{f=1} f' <"$DASH")" "Archive Cancelled Target"
rm -f "$TASKS_DIR/archive/"ARC-*.md
rm -rf "$TASKS_DIR/reports/$(basename "$f_ar")"
t render >/dev/null

section "close --cancelled: terminal-transition symmetry"
# G17: Cancelled files get the same CLI-stamped closure semantics as
# Completed ones, through close's second path, so neither terminal status
# carries hand-derived closure data. Both paths are pinned here and in the
# close/stamp section above: plain close stamps Completed+Duration+Updated,
# close --cancelled stamps Duration+Updated with no Completed field.
f_cc="$(new_path --name "Cancelled Closure Probe")"
TASKS_TEST_CLOCK="2026-06-15 09:00" t log "$f_cc" "first anchor" >/dev/null
TASKS_TEST_CLOCK="2026-06-15 11:00" t log "$f_cc" "second anchor" >/dev/null
t set "$f_cc" Status=Blocked "Status Reason=waiting on requeue" >/dev/null
t claim "$f_cc" --owner sess-cancel >/dev/null
cc_out="$(TASKS_TEST_CLOCK="2026-06-16 10:00" TASKS_SESSION=sess-cancel t close "$f_cc" --cancelled --generation "$(gen_of "$f_cc")")"
assert_contains "close --cancelled reports the cancellation" "$cc_out" "cancelled $(basename "$f_cc")"
assert_contains "close --cancelled reports the derived duration" "$cc_out" "Duration 2h"
assert_eq "close --cancelled stamps Status Cancelled" "Cancelled" "$(grep -oP '^\*\*Status:\*\*\s+\K.*' "$f_cc")"
assert_eq "close --cancelled derives Duration from the anchors" "2h" "$(grep -oP '^\*\*Duration:\*\*\s+\K.*' "$f_cc")"
assert_eq "close --cancelled refreshes Updated from the clock" "2026-06-16 10:00" "$(grep -oP '^\*\*Updated:\*\*\s+\K.*' "$f_cc")"
assert_not_contains "close --cancelled stamps no Completed field" "$(awk '/^## /{exit}{print}' "$f_cc")" "**Completed:**"
assert_contains "close --cancelled keeps the Status Reason" "$(awk '/^## /{exit}{print}' "$f_cc")" "**Status Reason:** waiting on requeue"
[[ ! -f "$f_cc.claim" ]] && ok "close --cancelled releases the claim" || bad "close --cancelled releases the claim"
assert_eq "close --cancelled leaves Owner present and empty" "1" "$(grep -c '^\*\*Owner:\*\*$' "$f_cc")"
cc_lane="$(awk '/^## Blocked\/Cancelled/{f=1} /^## Completed/{f=0} f' <"$DASH")"
assert_contains "the cancelled closure renders in Blocked/Cancelled" "$cc_lane" "Cancelled Closure Probe"
refuse "close --cancelled refuses an already-Cancelled task" close "$f_cc" --cancelled
refuse "close --cancelled refuses a Completed task" close "$f_cl" --cancelled
cc_upd_before="$(grep -oP '^\*\*Updated:\*\*\s+\K.*' "$f_cc")"
refuse "refused --cancelled calls leave no trace" close "$f_cc" --cancelled
assert_eq "the refused --cancelled keeps Updated untouched" "$cc_upd_before" "$(grep -oP '^\*\*Updated:\*\*\s+\K.*' "$f_cc")"

# The coupling close --cancelled enforces: cancelling a task that never
# carried a Status Reason is refused before any write (the header
# contract ties the reason to Blocked/Cancelled), naming the sanctioned
# route; a refused call leaves the file byte-identical. The reason reuse
# on the success path is pinned above (waiting on requeue survives).
f_cn="$(new_path --name "Cancelled Reason Refusal Probe")"
cn_before="$(cat "$f_cn")"
cn_err="$(t close "$f_cn" --cancelled 2>&1 >/dev/null || true)"
assert_contains "close --cancelled refuses a task with no Status Reason" "$cn_err" \
	"requires a non-empty Status Reason"
assert_contains "the refusal names the sanctioned route" "$cn_err" \
	"set Status=Blocked with one first"
refuse "close --cancelled without a reason exits nonzero" close "$f_cn" --cancelled
assert_eq "the refused cancellation leaves the file byte-identical" "$cn_before" "$(cat "$f_cn")"
rm -f "$f_cn"
t render >/dev/null
rm -f "$f_cc"
t render >/dev/null

section "stamp --repair: malformed CLI-owned fields get a CLI route back"
# The MGR-11 class: a malformed Latest Update left a file no CLI write
# could repair (log refreshes Updated but not Latest Update, set refuses
# the field). --repair re-stamps the stamped timeline in one locked
# write: Updated and Duration from clock and anchors, Latest Update as a
# dated line naming the tool that wrote it, Completed per the file's
# status (deleted on an open task, where absence is canonical).
f_rpr="$(new_path --name "Repair Probe Target")"
TASKS_TEST_CLOCK="2026-06-15 09:00" t log "$f_rpr" "anchor one" >/dev/null
TASKS_TEST_CLOCK="2026-06-15 09:30" t log "$f_rpr" "anchor two" >/dev/null
sed -i 's/^\*\*Latest Update:.*/**Latest Update:** hand-mangled garbage/' "$f_rpr"
sed -i 's/^\*\*Updated:.*/**Updated:** 2026-06-15/' "$f_rpr"
sed -i '/^\*\*Updated:/a **Completed:** 2026-06-15 00:00' "$f_rpr"
rep_out="$(TASKS_TEST_CLOCK="2026-06-16 08:00" t stamp "$f_rpr" --repair)"
assert_contains "repair reports the repaired file" "$rep_out" "repaired $(basename "$f_rpr")"
assert_eq "repair re-stamps Updated to the clock" "2026-06-16 08:00" "$(grep -oP '^\*\*Updated:\*\*\s+\K.*' "$f_rpr")"
assert_contains "repair rewrites Latest Update as a dated repair line" \
	"$(grep -oP '^\*\*Latest Update:\*\*\s+\K.*' "$f_rpr")" \
	"[2026-06-16 08:00] CLI-owned header repaired via 'tasks stamp --repair'"
assert_eq "repair derives Duration from the anchors" "30m" "$(grep -oP '^\*\*Duration:\*\*\s+\K.*' "$f_rpr")"
assert_eq "repair on an open task deletes the stray Completed field" "0" "$(grep -c '^\*\*Completed:\*\*' "$f_rpr")"
assert_eq "repair keeps the canonical header order" \
	"$(printf '%s\n' Created Status Priority Progress Owner Updated Duration "Latest Update")" \
	"$(awk '/^## /{exit} {if (match($0, /^\*\*[^*:]+:\*\*/)) print substr($0, RSTART+2, RLENGTH-5)}' "$f_rpr")"
refuse "plain stamp still refuses an open task" stamp "$f_rpr"
rm -f "$f_rpr"

# Repair is scoped to the fields that actually fail their canonical
# shape: a repair triggered by a mangled Updated leaves a valid
# hand-curated Latest Update byte-identical, a mangled Duration re-derives
# alone, and a missing Completed re-stamps alone, each leaving the
# well-formed siblings untouched; a clean file reports nothing to repair
# without a write.
f_sc="$(new_path --name "Repair Scope Probe")"
sed -i 's/^- \[ \] TODO$/- [x] TODO/' "$f_sc"
TASKS_TEST_CLOCK="2026-06-15 09:00" t log "$f_sc" "anchor one" >/dev/null
TASKS_TEST_CLOCK="2026-06-15 11:00" t log "$f_sc" "anchor two" >/dev/null
sed -i 's/^\*\*Updated:.*/**Updated:** not a stamp/' "$f_sc"
sc_lu="$(grep -oP '^\*\*Latest Update:\*\*\s+\K.*' "$f_sc")"
sc_out="$(TASKS_TEST_CLOCK="2026-06-16 08:00" t stamp "$f_sc" --repair)"
assert_contains "scoped repair names only the fields it rewrote" "$sc_out" "(Updated Duration)"
assert_eq "a repair triggered by a mangled Updated re-stamps it" "2026-06-16 08:00" "$(grep -oP '^\*\*Updated:\*\*\s+\K.*' "$f_sc")"
assert_eq "a valid Latest Update survives the repair untouched" "$sc_lu" "$(grep -oP '^\*\*Latest Update:\*\*\s+\K.*' "$f_sc")"
TASKS_TEST_CLOCK="2026-06-16 09:00" t close "$f_sc" >/dev/null
sed -i 's/^\*\*Duration:.*/**Duration:** garbage/' "$f_sc"
sc_out="$(TASKS_TEST_CLOCK="2026-06-16 10:00" t stamp "$f_sc" --repair)"
assert_contains "a repair triggered by a mangled Duration names only it" "$sc_out" "(Duration)"
assert_eq "a mangled Duration re-derives from the anchors" "2h" "$(grep -oP '^\*\*Duration:\*\*\s+\K.*' "$f_sc")"
assert_eq "the Duration repair leaves the close stamps alone" "2026-06-16 09:00" "$(grep -oP '^\*\*Updated:\*\*\s+\K.*' "$f_sc")"
sc_upd="$(grep -oP '^\*\*Updated:\*\*\s+\K.*' "$f_sc")"
sed -i '/^\*\*Completed:/d' "$f_sc"
sc_out="$(TASKS_TEST_CLOCK="2026-06-16 11:00" t stamp "$f_sc" --repair)"
assert_contains "a missing Completed on a Completed task is the only repair" "$sc_out" "(Completed)"
assert_eq "repair re-stamps the missing Completed from the clock" "2026-06-16 11:00" "$(grep -oP '^\*\*Completed:\*\*\s+\K.*' "$f_sc")"
assert_eq "the Completed re-stamp leaves a valid Updated untouched" "$sc_upd" "$(grep -oP '^\*\*Updated:\*\*\s+\K.*' "$f_sc")"
sc_before="$(cat "$f_sc")"
sc_out="$(t stamp "$f_sc" --repair)"
assert_contains "a clean file reports nothing to repair" "$sc_out" "nothing to repair in $(basename "$f_sc")"
assert_eq "the nothing-to-repair pass leaves the file byte-identical" "$sc_before" "$(cat "$f_sc")"
rm -f "$f_sc"

f_rpc="$(new_path --name "Repair Completed Target")"
sed -i 's/^- \[ \] TODO$/- [x] TODO/' "$f_rpc"
TASKS_TEST_CLOCK="2026-06-15 08:00" t log "$f_rpc" "first anchor" >/dev/null
TASKS_TEST_CLOCK="2026-06-15 09:00" t log "$f_rpc" "second anchor" >/dev/null
TASKS_TEST_CLOCK="2026-06-15 09:00" t close "$f_rpc" >/dev/null
sed -i 's/^\*\*Latest Update:.*/**Latest Update:** broken/' "$f_rpc"
sed -i 's/^\*\*Completed:.*/**Completed:** garbage/' "$f_rpc"
TASKS_TEST_CLOCK="2026-06-17 07:00" t stamp "$f_rpc" --repair >/dev/null
assert_eq "repair on a Completed task re-stamps Completed" "2026-06-17 07:00" "$(grep -oP '^\*\*Completed:\*\*\s+\K.*' "$f_rpc")"
assert_contains "repair on a Completed task fixes Latest Update too" \
	"$(grep -oP '^\*\*Latest Update:\*\*\s+\K.*' "$f_rpc")" "repaired via 'tasks stamp --repair'"
assert_eq "repair on a Completed task keeps Duration derived" "1h" "$(grep -oP '^\*\*Duration:\*\*\s+\K.*' "$f_rpc")"
refuse "repair without a taskfile is refused" stamp --repair
rm -f "$f_rpc"
t render >/dev/null

section "usage: canonical option order"
usage_out="$(t help)"
assert_contains "usage places --from between --slug and --digest" "$usage_out" \
	"--slug SLUG [--from WORKER] --digest TEXT"
assert_not_contains "usage does not place --from after --digest" "$usage_out" \
	"--digest TEXT [--from"
assert_contains "usage places --append after --section" "$usage_out" \
	"--section HEADING [--append] [<file>|-]"
assert_not_contains "usage does not place --append before --section" "$usage_out" \
	"--append] --section"

section "no-board refusal: the chain stands alone, a local .tasks is never found"
# The retirement fixture (STORE-1 slice B): resolution is the chain
# (flag, env, marker, derived slice) and nothing else. The
# guard fixture sits OUTSIDE the battery root's chain: its ancestors
# carry no board and no marker, and the derived chain has no slice for
# it. The fixture plants a local .tasks explicitly, a directory the
# pre-retirement CLI resolved through the walkup and the bare fallback;
# the unpinned verbs must now refuse with the named no-board error
# while the planted board stays reachable exactly through an explicit
# pin. Probes run inside command substitutions; every assert runs in
# the parent because the harness counters are in-process and a subshell
# assert is lost. The subshells also unset the pinned clock: a
# TASKS_TEST_CLOCK export without TASKS_DIR dies at startup under the
# clock's co-gate, which would mask the no-board behavior under test.
guard_root="$(mktemp -d)"
guard_board="$guard_root/.tasks"
trap 'rm -rf "$ROOT" "$guard_root"' EXIT

mkdir -p "$guard_board/current"
refuse_err="$( cd "$guard_root" && unset TASKS_DIR TASKS_TEST_CLOCK && t new --name "No Board Refusal Probe" </dev/null 2>&1 >/dev/null || true )"
assert_contains "new refuses when only a local .tasks exists" "$refuse_err" "no task board found from"
assert_contains "the refusal enumerates the chain that resolved nothing" "$refuse_err" "no .tasksrc config, and no derived slice"
assert_contains "the refusal leads with the universal remediations, init conditioned on dev-root derivability" "$refuse_err" "plant a .tasksrc config with a project line, pass --dir, or run 'tasks init' inside a project under"
assert_contains "the no-board refusal carries the coded exit contract" "$refuse_err" "(code: NO_BOARD)"
set_err="$( cd "$guard_root" && unset TASKS_DIR TASKS_TEST_CLOCK && t set nosuchfile.md Progress=5% </dev/null 2>&1 >/dev/null || true )"
assert_contains "set refuses the unresolving root" "$set_err" "no task board found from"
log_err="$( cd "$guard_root" && unset TASKS_DIR TASKS_TEST_CLOCK && t log nosuchfile.md "guard probe message" </dev/null 2>&1 >/dev/null || true )"
assert_contains "log refuses the unresolving root" "$log_err" "no task board found from"
report_err="$( cd "$guard_root" && unset TASKS_DIR TASKS_TEST_CLOCK && t report nosuchfile.md --slug guard-probe --digest "probe" </dev/null 2>&1 >/dev/null || true )"
assert_contains "report refuses the unresolving root" "$report_err" "no task board found from"
init_err="$( cd "$guard_root" && unset TASKS_DIR TASKS_TEST_CLOCK && t init </dev/null 2>&1 >/dev/null || true )"
assert_contains "init refuses to scaffold outside the dev root with no mapping" "$init_err" "no task board found from"
if [[ -z "$(ls -A "$guard_board/current" 2>/dev/null)" ]]; then
	ok "the refused probes wrote nothing into the local .tasks"
else
	bad "the refused probes wrote nothing into the local .tasks"
fi
if [[ -d "$guard_board" ]]; then
	ok "the planted local .tasks stays in place, unresolved"
else
	bad "the planted local .tasks stays in place, unresolved"
fi

render_err="$( cd "$guard_root" && unset TASKS_DIR TASKS_TEST_CLOCK && t render </dev/null 2>&1 >/dev/null || true )"
assert_contains "render dies with the no-board error on the unresolving root" "$render_err" "no task board found from"
assert_not_contains "no read verb announces a fallback anymore" "$render_err" "warning:"
show_err="$( cd "$guard_root" && unset TASKS_DIR TASKS_TEST_CLOCK && t show nosuchfile.md </dev/null 2>&1 >/dev/null || true )"
assert_contains "show dies with the no-board error on the unresolving root" "$show_err" "no task board found from"

# The pins that survive retirement: explicit --dir and exported
# TASKS_DIR are chain members and reach the planted local board
# directly; the board is reachable exactly when named.
t init --dir "$guard_board" >/dev/null
flag_file="$(new_path --name "Flag Pin Probe" --dir "$guard_board")"
[[ -f "$flag_file" ]] && ok "write lands under an explicit --dir pin" || bad "write lands under an explicit --dir pin"
env_file="$( TASKS_DIR="$guard_board"; t new --name "Env Pin Probe" | sed -n '2p' )"
[[ -f "$env_file" ]] && ok "write lands under a TASKS_DIR pin" || bad "write lands under a TASKS_DIR pin"
mkdir "$guard_root/nested"
nested_err="$( cd "$guard_root/nested" && unset TASKS_DIR TASKS_TEST_CLOCK && t show "$(basename "$flag_file")" </dev/null 2>&1 >/dev/null || true )"
assert_contains "a nested cwd no longer walks up to a local board" "$nested_err" "no task board found from"
nested_rc="$( cd "$guard_root/nested" && unset TASKS_DIR TASKS_TEST_CLOCK && t show "$(basename "$flag_file")" --dir "$guard_board" >/dev/null 2>&1; echo $? )"
assert_eq "a nested cwd with an explicit --dir pin still reaches the local board" "0" "$nested_rc"

section "resolve: task file arguments are contained to the board root"
# resolve_task_file admits bare names, in-board paths, and archive paths,
# but every existing-file candidate must resolve inside the resolved board
# root (readlink -f, so traversal and symlinks cannot smuggle a write past
# a string prefix). Explicit --dir boards and relative in-board paths keep
# working: containment compares resolved paths, not spellings.
f_ctn="$(new_path --name "Containment Probe")"
refuse "a nonexistent path outside the board is not found" show "$ROOT/outside.md"
printf 'not a task file\n' >"$ROOT/outside.md"
ctn_err="$(t show "$ROOT/outside.md" 2>&1 >/dev/null || true)"
refuse "an existing file outside the board root is refused" show "$ROOT/outside.md"
assert_contains "the containment refusal names the board root" "$ctn_err" "escapes the board root"
ctn_err="$(t show "$TASKS_DIR/current/../../outside.md" 2>&1 >/dev/null || true)"
refuse "traversal escaping the board root is refused" show "$TASKS_DIR/current/../../outside.md"
assert_contains "the traversal refusal resolves the real path" "$ctn_err" "resolves to"
ln -s "$ROOT/outside.md" "$TASKS_DIR/current/escape.md"
refuse "a symlink pointing outside the board is refused" show "$TASKS_DIR/current/escape.md"
rm -f "$TASKS_DIR/current/escape.md" "$ROOT/outside.md"
f_ctn2="$(new_path --name "Traversal Probe")"
mv "$f_ctn2" "$TASKS_DIR/archive/"
t show "$TASKS_DIR/current/../archive/$(basename "$f_ctn2")" >/dev/null \
	&& ok "in-board traversal remains readable" || bad "in-board traversal remains readable"
( cd "$TASKS_DIR" && t show "current/$(basename "$f_ctn")" ) >/dev/null \
	&& ok "a relative in-board path remains readable" || bad "a relative in-board path remains readable"
rm -f "$f_ctn" "$TASKS_DIR/archive/$(basename "$f_ctn2")"
t render >/dev/null

# --- versioned JSON readers (ORCH-4-4-2) -----------------------------------

# Test-local JSON string decoder for the emitters' own escape set (the
# reverse of the CLI's json_escape: backslash escapes, named controls, and
# \u00XX). Keeps the round-trip proofs self-contained so a decoder bug
# cannot fail silently; the one place an independent parser is required is
# the live-shape parse gate below, which pipes a full payload through
# python3 or jq exactly because the local decoder shares the emitters'
# escape set and could mirror an emitter bug.
readonly RDR_HEX="0123456789abcdef"
rdr_unesc() { # JSON-escaped string content on stdin; prints the raw text
	awk -v hexd="$RDR_HEX" '
		function hexv(c) { return index(hexd, tolower(c)) - 1 }
		{
			s = $0; out = ""; n = length(s)
			for (i = 1; i <= n; i++) {
				c = substr(s, i, 1)
				if (c != "\\") { out = out c; continue }
				i++; c = substr(s, i, 1)
				if (c == "n") out = out "\n"
				else if (c == "r") out = out "\r"
				else if (c == "t") out = out "\t"
				else if (c == "b") out = out "\b"
				else if (c == "f") out = out "\f"
				else if (c == "u") {
					code = hexv(substr(s, i + 1, 1)) * 4096 + hexv(substr(s, i + 2, 1)) * 256 \
						+ hexv(substr(s, i + 3, 1)) * 16 + hexv(substr(s, i + 4, 1))
					out = out sprintf("%c", code)
					i += 4
				}
				else out = out c
			}
			printf "%s", out
		}
	'
}
# Extract one top-level or nested string field ("key":"...") from a compact
# JSON line, honoring backslash escapes; prints the ESCAPED content. The
# payload rides the environment, not awk -v: -v escape-processes backslash
# sequences and would corrupt the very bytes this scanner decodes.
rdr_jfield() { # line key
	line="$1" key="$2" awk '
		BEGIN {
			line = ENVIRON["line"]; key = ENVIRON["key"]
			pre = "\"" key "\":\""
			pos = index(line, pre)
			if (pos == 0) { print "@MISSING@"; exit }
			rest = substr(line, pos + length(pre))
			n = length(rest)
			for (i = 1; i <= n; i++) {
				c = substr(rest, i, 1)
				if (c == "\\") { out = out c substr(rest, i + 1, 1); i++; continue }
				if (c == "\"") { print out; exit }
				out = out c
			}
			print "@UNTERMINATED@"
		}
	'
}
# List the top-level keys of a compact JSON object line, in order. Same
# environment transport as rdr_jfield, and bracket-aware: nested objects and
# arrays (and commas inside strings) must never surface as keys.
rdr_topkeys() { # line
	line="$1" awk '
		BEGIN {
			line = ENVIRON["line"]
			depth = 0; inq = 0; esc = 0; buf = ""; nk = 0; keydone = 0
			n = length(line)
			for (i = 1; i <= n; i++) {
				c = substr(line, i, 1)
				if (esc) { esc = 0; if (!keydone && depth == 1) buf = buf c; continue }
				if (inq) {
					if (c == "\\") { esc = 1; if (!keydone && depth == 1) buf = buf c; continue }
					if (c == "\"") inq = 0
					if (!keydone && depth == 1) buf = buf c
					continue
				}
				if (c == "\"") { inq = 1; if (!keydone && depth == 1) buf = buf c; continue }
				if (c == "{" || c == "[") { depth++; continue }
				if (c == "}" || c == "]") { depth--; if (depth == 0) break; continue }
				if (depth == 1 && c == ":" && !keydone) { keys[++nk] = buf; keydone = 1; continue }
				if (depth == 1 && c == ",") { buf = ""; keydone = 0; continue }
				if (!keydone && depth == 1) buf = buf c
			}
			for (i = 1; i <= nk; i++) print keys[i]
		}
	'
}

section "show: --json schema pin and read completeness"
# Dedicated board: the pinned fixture corpus carries the shapes read
# completeness must survive (nested deeper headings, fenced marker text
# inside a body, an unknown section, verdict markers, quote/backslash/unicode
# values, an archived task, a claim sidecar). The corpus itself is written
# directly: the readers are the subject under test, not the write path.
rdr_dir="$ROOT/rdr/.tasks"
t init --dir "$rdr_dir" >/dev/null
rdr_board="$rdr_dir/dashboard.md"
cat >"$rdr_dir/current/FIX-1-20260615-1200-reader-fixture.md" <<'FIXEOF'
# Task: Reader Fixture

**Created:** 2026-06-15 12:00
**Status:** In Progress
**Priority:** High
**Progress:** 40%
**Owner:** fixture-owner
**Updated:** 2026-06-15 12:30
**Latest Update:** [2026-06-15 12:30] fixture digest

## Table of Contents

- [Objective](#objective)

---

## Objective

Top objective text with "quotes" and \backslash and cafe-lambda unicode

### Sub approach

nested content under a deeper heading
more nested text

## Success Criteria

- [x] landed criterion
- [ ] open criterion
- ~ [ ] superseded note

```
- [ ] fenced box counts nowhere
### fenced deep heading stays body
```

## Mystery Section

unknown section body
line two with "quoted pipes"

## Work Log

### 2026-06-15 12:00: planner: created fixture

entry body with
"quote" and \backslash

### 2026-06-15 12:30: worker: second entry

second body

## Execution Log

- 2026-06-15 12:00 - fixture created
FIXEOF
cat >"$rdr_dir/archive/FIX-2-20260615-0900-archived-fixture.md" <<'FIXEOF'
# Task: Archived Fixture

**Created:** 2026-06-15 09:00
**Status:** Completed
**Priority:** Low
**Progress:** 100%
**Owner:**
**Updated:** 2026-06-15 10:00
**Completed:** 2026-06-15 10:00
**Duration:** 1h

## Objective

archived body

## Success Criteria

- [x] done

## Work Log

## Execution Log

- 2026-06-15 10:00 - archived
FIXEOF
f_rdr1="$rdr_dir/current/FIX-1-20260615-1200-reader-fixture.md"
TASKS_SESSION=sess-fix t claim --dir "$rdr_dir" FIX-1-20260615-1200-reader-fixture.md >/dev/null
rdr_json="$(t show --dir "$rdr_dir" FIX-1-20260615-1200-reader-fixture.md --json)"
assert_contains "show --json carries the schema_version 1 marker" "$rdr_json" '{"schema_version":1,'
assert_eq "show --json top-level keys are exactly the documented set" \
	'"schema_version" "type" "id" "file" "archived" "header" "sections" "work_log"' \
	"$(rdr_topkeys "$rdr_json" | tr '\n' ' ' | sed 's/ $//')"
assert_eq "show --json pins the task id from the filename" "FIX-1" "$(rdr_jfield "$rdr_json" id)"
assert_eq "show --json pins the board-relative file" "current/FIX-1-20260615-1200-reader-fixture.md" "$(rdr_jfield "$rdr_json" file)"
assert_contains "show --json header carries the logical Status" "$rdr_json" '"Status":"In Progress"'
assert_contains "show --json header carries Progress verbatim" "$rdr_json" '"Progress":"40%"'
assert_contains "show --json header carries the claim Owner" "$rdr_json" '"Owner":"sess-fix"'
assert_contains "show --json header carries an absent field as empty" "$rdr_json" '"Checkpoint Gating":""'
rdr_headings="$(printf '%s' "$rdr_json" | grep -o '"heading":"[^"]*"' | tr '\n' ' ')"
rdr_headings="${rdr_headings% }"
assert_contains "show --json carries every section in file order" "$rdr_headings" \
	"$(printf '"heading":"Table of Contents" "heading":"Objective" "heading":"Success Criteria" "heading":"Mystery Section" "heading":"Work Log" "heading":"Execution Log"')"
assert_contains "show --json body carries the nested deeper heading" "$rdr_json" '### Sub approach\n\nnested content'
assert_contains "show --json body carries the fenced deep heading as body" "$rdr_json" '### fenced deep heading stays body'
assert_contains "show --json body carries the unknown section" "$rdr_json" 'unknown section body'
assert_contains "show --json escapes quotes in body text" "$rdr_json" 'with \"quotes\" and'
assert_contains "show --json escapes backslashes in body text" "$rdr_json" '\\backslash'
assert_contains "show --json passes unicode through byte-for-byte" "$rdr_json" 'cafe-lambda unicode'
assert_contains "show --json structures work log entries" "$rdr_json" '"stamp":"2026-06-15 12:00","title":"planner: created fixture"'
assert_contains "show --json structures the newest entry last" "$rdr_json" '"stamp":"2026-06-15 12:30","title":"worker: second entry"'
assert_eq "show --json pins the entry count" "2" "$(printf '%s' "$rdr_json" | grep -o '"stamp":"' | wc -l)"
rdr_arch="$(t show --dir "$rdr_dir" FIX-2-20260615-0900-archived-fixture.md --json)"
assert_contains "show --json marks archived tasks" "$rdr_arch" '"archived":true'
rdr_json2="$(t show --dir "$rdr_dir" FIX-1-20260615-1200-reader-fixture.md --json)"
assert_eq "show --json is byte-stable across runs" "$rdr_json" "$rdr_json2"

# Independent-parser gate over the full current fixture: json.load refuses
# trailing data, so the verifier's live-file class (one complete value
# followed by an unmatched closing brace) fails here even though the local
# decoder above tolerates it. python3 first, jq fallback, and neither
# parser present is a failed check, not a skip: the gate must run.
rdr_live="$(t show --dir "$rdr_dir" FIX-1-20260615-1200-reader-fixture.md --json)"
if command -v python3 >/dev/null 2>&1; then
	if printf '%s\n' "$rdr_live" | python3 -c 'import json, sys; json.load(sys.stdin)' 2>/dev/null; then
		ok "show --json parses as one complete JSON document (python3)"
	else
		bad "show --json parses as one complete JSON document (python3)"
	fi
elif command -v jq >/dev/null 2>&1; then
	if printf '%s\n' "$rdr_live" | jq -e . >/dev/null 2>&1; then
		ok "show --json parses as one complete JSON document (jq)"
	else
		bad "show --json parses as one complete JSON document (jq)"
	fi
else
	bad "no independent JSON parser on the host (python3 nor jq)"
fi

section "show: --section canonical body and --raw hatch"
rdr_sec="$(t show --dir "$rdr_dir" FIX-1-20260615-1200-reader-fixture.md --section Objective)"
assert_eq "show --section prints the canonical body byte-exact" \
	"$(printf 'Top objective text with "quotes" and \\backslash and cafe-lambda unicode\n\n### Sub approach\n\nnested content under a deeper heading\nmore nested text')" \
	"$rdr_sec"
assert_eq "show --section addresses a deeper heading like edit" \
	"$(printf 'nested content under a deeper heading\nmore nested text')" \
	"$(t show --dir "$rdr_dir" FIX-1-20260615-1200-reader-fixture.md --section 'Sub approach')"
refuse "show --section refuses an unknown section" show --dir "$rdr_dir" FIX-1-20260615-1200-reader-fixture.md --section Nope
rdr_sec_err="$(t show --dir "$rdr_dir" FIX-1-20260615-1200-reader-fixture.md --section Nope 2>&1 >/dev/null || true)"
assert_contains "the section refusal carries SECTION_NOT_FOUND" "$rdr_sec_err" "(code: SECTION_NOT_FOUND)"
rdr_secjson="$(t show --dir "$rdr_dir" FIX-1-20260615-1200-reader-fixture.md --section Objective --json)"
assert_contains "show --json --section wraps the canonical body" "$rdr_secjson" '{"schema_version":1,"type":"section","file":"current/FIX-1'
assert_contains "show --json --section pins the heading and level" "$rdr_secjson" '"heading":"Objective","level":2'
assert_eq "show --json --section body equals the text mode" \
	"$rdr_sec" "$(rdr_jfield "$rdr_secjson" body | rdr_unesc)"
refuse "show refuses --json with --tail" show --dir "$rdr_dir" FIX-1-20260615-1200-reader-fixture.md --json --tail 3
refuse "show refuses --raw with --json" show --dir "$rdr_dir" FIX-1-20260615-1200-reader-fixture.md --raw --json
refuse "show refuses --raw with --section" show --dir "$rdr_dir" FIX-1-20260615-1200-reader-fixture.md --raw --section Objective
refuse "show refuses --raw with --tail" show --dir "$rdr_dir" FIX-1-20260615-1200-reader-fixture.md --raw --tail 3
t show --dir "$rdr_dir" FIX-1-20260615-1200-reader-fixture.md --raw >"$ROOT/rdr-raw.md"
cmp -s "$ROOT/rdr-raw.md" "$f_rdr1" \
	&& ok "show --raw is byte-exact against the file" || bad "show --raw is byte-exact against the file"
# Read == write agreement: the canonical body piped back through edit leaves
# the whole file byte-identical (the pinned clock keeps the Updated stamp).
t show --dir "$rdr_dir" FIX-1-20260615-1200-reader-fixture.md --section Objective \
	| t edit --dir "$rdr_dir" FIX-1-20260615-1200-reader-fixture.md --section Objective - >/dev/null
cmp -s "$ROOT/rdr-raw.md" "$f_rdr1" \
	&& ok "show --section pipes back through edit byte-identically" || bad "show --section pipes back through edit byte-identically"

section "list: --json rows, lanes, and pagination"
rdr_lst="$(t list --dir "$rdr_dir" --json)"
assert_contains "list --json carries the schema_version 1 marker" "$rdr_lst" '{"schema_version":1,'
assert_contains "list --json counts the board" "$rdr_lst" '"total":2,"count":2'
assert_contains "list --json places the fixture in In Progress" "$rdr_lst" '"lane":"In Progress"'
assert_contains "list --json places the archived task in Archive" "$rdr_lst" '"lane":"Archive"'
assert_contains "list --json carries the claim restriction" "$rdr_lst" '"claim_owner":"sess-fix"'
assert_contains "list --json carries the header owner" "$rdr_lst" '"owner":"sess-fix"'
assert_eq "list --json orders dashboard-lanes first" "In Progress" \
	"$(rdr_jfield "$(printf '%s' "$rdr_lst" | grep -o '{"schema_version":1,"type":"task_row"[^}]*}' | head -1)" lane)"
rdr_lane="$(t list --dir "$rdr_dir" --json --lane Archive)"
assert_contains "list --lane filters one lane" "$rdr_lane" '"total":1,"count":1'
assert_contains "list --lane drops the other lane" \
	"$(rdr_jfield "$(printf '%s' "$rdr_lane" | grep -o '{"schema_version":1,"type":"task_row"[^}]*}' | head -1)" id)" \
	"FIX-2"
rdr_page="$(t list --dir "$rdr_dir" --json --limit 1 --offset 1)"
assert_contains "list --limit/--offset pages the sorted set" "$rdr_page" '"total":2,"count":1,"offset":1,"limit":1'
refuse "list refuses an unknown lane" list --dir "$rdr_dir" --lane Bogus
refuse "list refuses a non-numeric limit" list --dir "$rdr_dir" --limit abc
refuse "list refuses a negative offset" list --dir "$rdr_dir" --offset -1
rdr_lst_err="$(t list --dir "$rdr_dir" --lane Bogus 2>&1 >/dev/null || true)"
assert_contains "the lane refusal carries USAGE" "$rdr_lst_err" "(code: USAGE)"
rdr_human="$(t list --dir "$rdr_dir")"
assert_contains "list human view prints tab-separated rows" "$rdr_human" \
	"$(printf 'FIX-1\tIn Progress\tIn Progress\tcurrent/FIX-1-20260615-1200-reader-fixture.md')"

section "list: --live selects the live working set"
live_dir="$ROOT/live/.tasks"
t init --dir "$live_dir" >/dev/null
cat >"$live_dir/current/LIV-1-20260615-1200-triage-fixture.md" <<'LIV1EOF'
# Task: Triage Fixture

**Created:** 2026-06-15 12:00
**Status:** Triage
**Priority:** Low
**Updated:** 2026-06-15 12:00

## Objective

triage body

## Work Log

## Execution Log

- 2026-06-15 12:00 - triage fixture
LIV1EOF
cat >"$live_dir/current/LIV-2-20260615-1205-ready-fixture.md" <<'LIV2EOF'
# Task: Ready Fixture

**Created:** 2026-06-15 12:05
**Status:** Ready
**Priority:** Medium
**Updated:** 2026-06-15 12:05

## Objective

ready body

## Work Log

## Execution Log

- 2026-06-15 12:05 - ready fixture
LIV2EOF
cat >"$live_dir/current/LIV-3-20260615-1210-progress-fixture.md" <<'LIV3EOF'
# Task: Progress Fixture

**Created:** 2026-06-15 12:10
**Status:** In Progress
**Priority:** High
**Updated:** 2026-06-15 12:10

## Objective

in progress body

## Work Log

## Execution Log

- 2026-06-15 12:10 - progress fixture
LIV3EOF
cat >"$live_dir/current/LIV-4-20260615-1215-blocked-fixture.md" <<'LIV4EOF'
# Task: Blocked Fixture

**Created:** 2026-06-15 12:15
**Status:** Blocked
**Status Reason:** waiting on the upstream repair
**Priority:** High
**Updated:** 2026-06-15 12:15

## Objective

blocked body

## Work Log

## Execution Log

- 2026-06-15 12:15 - blocked fixture
LIV4EOF
cat >"$live_dir/current/LIV-5-20260615-1220-cancelled-fixture.md" <<'LIV5EOF'
# Task: Cancelled Fixture

**Created:** 2026-06-15 12:20
**Status:** Cancelled
**Status Reason:** superseded by the requeue
**Priority:** Low
**Updated:** 2026-06-15 12:20

## Objective

cancelled body

## Work Log

## Execution Log

- 2026-06-15 12:20 - cancelled fixture
LIV5EOF
cat >"$live_dir/current/LIV-6-20260615-1225-completed-fixture.md" <<'LIV6EOF'
# Task: Completed Fixture

**Created:** 2026-06-15 12:25
**Status:** Completed
**Priority:** Low
**Updated:** 2026-06-15 12:30
**Completed:** 2026-06-15 12:30

## Objective

completed body

## Work Log

## Execution Log

- 2026-06-15 12:30 - completed fixture
LIV6EOF
cat >"$live_dir/archive/LIV-7-20260615-0900-archived-fixture.md" <<'LIV7EOF'
# Task: Archived Fixture

**Created:** 2026-06-15 09:00
**Status:** Triage
**Priority:** Low
**Updated:** 2026-06-15 09:30
**Completed:** 2026-06-15 09:30

## Objective

archived body

## Work Log

## Execution Log

- 2026-06-15 09:30 - archived fixture
LIV7EOF
live_live="$(t list --dir "$live_dir" --json --live)"
assert_contains "list --live counts only the live working set" "$live_live" '"total":4,"count":4'
assert_contains "list --live keeps Triage rows" "$live_live" '"lane":"Triage"'
assert_contains "list --live keeps Ready rows" "$live_live" '"lane":"Ready"'
assert_contains "list --live keeps In Progress rows" "$live_live" '"lane":"In Progress"'
assert_contains "list --live keeps Blocked rows" "$live_live" '"status":"Blocked"'
assert_not_contains "list --live drops Cancelled rows" "$live_live" '"status":"Cancelled"'
assert_not_contains "list --live drops Completed rows" "$live_live" '"status":"Completed"'
assert_not_contains "list --live drops Archive rows" "$live_live" '"subdir":"archive"'
live_human="$(t list --dir "$live_dir" --live)"
assert_contains "list --live human view prints the blocked row" "$live_human" \
	"$(printf 'LIV-4\tBlocked/Cancelled\tBlocked\tcurrent/LIV-4-20260615-1215-blocked-fixture.md')"
assert_not_contains "list --live human view drops the cancelled row" "$live_human" "LIV-5"
live_lane="$(t list --dir "$live_dir" --json --live --lane 'Blocked/Cancelled')"
assert_contains "list --live --lane splits lane 4 at the terminal boundary" "$live_lane" '"total":1,"count":1'
assert_eq "list --live --lane keeps the blocked half" "LIV-4" \
	"$(rdr_jfield "$(printf '%s' "$live_lane" | grep -o '{"schema_version":1,"type":"task_row"[^}]*}' | head -1)" id)"
assert_eq "list --live rows keep the lane field" "Blocked/Cancelled" \
	"$(rdr_jfield "$(printf '%s' "$live_lane" | grep -o '{"schema_version":1,"type":"task_row"[^}]*}' | head -1)" lane)"
assert_eq "list --live rows keep the status field" "Blocked" \
	"$(rdr_jfield "$(printf '%s' "$live_lane" | grep -o '{"schema_version":1,"type":"task_row"[^}]*}' | head -1)" status)"
live_page="$(t list --dir "$live_dir" --json --live --limit 2 --offset 1)"
assert_contains "list --live pages the live set" "$live_page" '"total":4,"count":2,"offset":1,"limit":2'
live_none="$(t list --dir "$live_dir" --json --live --lane Archive)"
assert_eq "list --live on an empty live set emits the empty envelope" \
	'{"schema_version":1,"type":"list","total":0,"count":0,"offset":0,"limit":0,"tasks":[]}' "$live_none"
assert_eq "list --live on an empty live set prints nothing" "" "$(t list --dir "$live_dir" --live --lane Completed)"
refuse "list refuses a --live value spelling" list --dir "$live_dir" --live=1
live_usage_err="$(t list --dir "$live_dir" stray-arg 2>&1 >/dev/null || true)"
assert_contains "the list usage refusal carries [--live]" "$live_usage_err" "tasks list [--json] [--live] [--lane NAME]"
assert_contains "the list usage line carries [--live]" "$(t help)" \
	"list [--dir DIR] [--project NAME] [--json] [--live] [--lane NAME]"
live_help="$(t help | tr '\n' ' ' | sed 's/  */ /g')"
assert_contains "the list usage text names the live predicate" "$live_help" "--live selects the live working set (non-archived, Status neither Completed nor Cancelled, the doctor/frontier/stuck predicate)"

section "reports: --json provenance and bodies"
printf 'deposit one body\n' | t report --dir "$rdr_dir" FIX-1-20260615-1200-reader-fixture.md --slug one --digest "first digest" >/dev/null
printf 'deposit two\n' | t report --dir "$rdr_dir" FIX-1-20260615-1200-reader-fixture.md --slug two --digest "second digest" --from sess-fix >/dev/null
printf 'ghost report never linked\n' >"$rdr_dir/reports/FIX-1-20260615-1200-reader-fixture.md/05-ghost.md"
rdr_rpt="$(t reports --dir "$rdr_dir" FIX-1-20260615-1200-reader-fixture.md --json)"
assert_contains "reports --json carries the schema_version 1 marker" "$rdr_rpt" '{"schema_version":1,"type":"reports"'
assert_contains "reports --json counts the deposits" "$rdr_rpt" '"total":3,"count":3'
assert_contains "reports --json pins the linked provenance" "$rdr_rpt" '"seq":1,"name":"01-one.md","file":"reports/FIX-1-20260615-1200-reader-fixture.md/01-one.md","linked":true,"stamp":"2026-06-15 12:00","from":"Manager","digest":"first digest"'
assert_contains "reports --json carries the second attribution" "$rdr_rpt" '"from":"sess-fix","digest":"second digest"'
assert_contains "reports --json marks an unlinked on-disk report" "$rdr_rpt" '"seq":5,"name":"05-ghost.md","file":"reports/FIX-1-20260615-1200-reader-fixture.md/05-ghost.md","linked":false'
# rdr_jfield grabs the first occurrence, so --limit 1 pins the decode target.
rdr_rpt_lim="$(t reports --dir "$rdr_dir" FIX-1-20260615-1200-reader-fixture.md --json --include-body --limit 1)"
rdr_rpt_body_decoded="$(printf '%s\n' "$rdr_rpt_lim" | rdr_jfield "$rdr_rpt_lim" body | rdr_unesc; echo)"
assert_eq "reports --include-body reconstructs the deposit byte-exact" \
	"$(printf 'deposit one body\n')" "$rdr_rpt_body_decoded"
assert_contains "reports human view prints name and digest" "$(t reports --dir "$rdr_dir" FIX-1-20260615-1200-reader-fixture.md)" \
	"$(printf '01-one.md\tfirst digest')"
rdr_rpt_page="$(t reports --dir "$rdr_dir" FIX-1-20260615-1200-reader-fixture.md --json --limit 1 --offset 1)"
assert_contains "reports --limit/--offset page by sequence" "$rdr_rpt_page" '"total":3,"count":1,"offset":1,"limit":1'
assert_contains "the paged report is the second deposit" "$rdr_rpt_page" '"digest":"second digest"'
refuse "reports refuses --include-body without --json" reports --dir "$rdr_dir" FIX-1-20260615-1200-reader-fixture.md --include-body
rdr_empty="$(t reports --dir "$rdr_dir" FIX-2-20260615-0900-archived-fixture.md --json)"
assert_contains "reports on a task without deposits is an empty success" "$rdr_empty" '"total":0,"count":0,"offset":0,"limit":0,"reports":[]'

section "export: lossless JSONL round-trip"
rdr_export="$ROOT/rdr-export.jsonl"
t export --dir "$rdr_dir" --include-reports >"$rdr_export"
rdr_export_lines="$(wc -l <"$rdr_export")"
rdr_export_expected="$(( $(find "$rdr_dir/current" "$rdr_dir/archive" -type f -name '*.md' | wc -l) + $(find "$rdr_dir/reports" -type f -name '*.md' 2>/dev/null | wc -l) ))"
assert_eq "export emits one record per board file" "$rdr_export_expected" "$rdr_export_lines"
rt_fail=0
rt_root="$ROOT/rdr-roundtrip"
mkdir -p "$rt_root"
while IFS= read -r line; do
	[[ "$line" == '{"schema_version":1,'* ]] || { rt_fail=$((rt_fail + 1)); continue; }
	rf="$(rdr_jfield "$line" file)"
	rc="$(rdr_jfield "$line" content)"
	rc_dec="$(printf '%s' "$rc" | rdr_unesc)"
	[[ "$line" == *'"final_newline":true'* ]] && rc_dec+=$'\n'
	rt_path="$rdr_dir/$rf"
	mkdir -p "$(dirname "$rt_root/$rf")"
	printf '%s' "$rc_dec" >"$rt_root/$rf"
	cmp -s "$rt_root/$rf" "$rt_path" || rt_fail=$((rt_fail + 1))
done <"$rdr_export"
assert_eq "exported records reconstruct every file byte-exactly" "0" "$rt_fail"
assert_contains "export includes the archived task" "$(cat "$rdr_export")" '"file":"archive/FIX-2-20260615-0900-archived-fixture.md"'
assert_contains "export includes report bodies under --include-reports" "$(cat "$rdr_export")" '"file":"reports/FIX-1-20260615-1200-reader-fixture.md/01-one.md"'
assert_eq "export --format jsonl is the explicit default" \
	"$(t export --dir "$rdr_dir" --include-reports --format jsonl)" "$(cat "$rdr_export")"
refuse "export refuses an unsupported format" export --dir "$rdr_dir" --format yaml

section "show/edit: fenced level-2 headings are sections on both sides"
# The heading model is fence-blind repo-wide (lint scanner, closure gate,
# edit, readers), and the skill documents the phantom-section hazard that
# follows: a heading-looking line inside a fenced block is a real section
# boundary. This pin makes the documented semantics contract rather than
# accident, on both sides of the read==write invariant: the fenced level-2
# line is addressable by show --section (read) and by edit --section
# (write), and the fence splits the enclosing section identically for both.
cat >"$rdr_dir/current/FIX-3-20260615-1100-fenced-probe.md" <<'FIXEOF'
# Task: Fenced Probe

**Created:** 2026-06-15 11:00
**Status:** Triage
**Priority:** Medium
**Progress:** 0%
**Owner:**
**Updated:** 2026-06-15 11:00

## Objective

fenced probe objective

## Testing Strategy

body before the fence

```
fenced line one
## Fenced Demo
still fenced body
```

tail after the fence
FIXEOF
assert_eq "a fenced level-2 heading reads as a section" \
	"$(printf 'still fenced body\n```\n\ntail after the fence')" \
	"$(t show --dir "$rdr_dir" FIX-3-20260615-1100-fenced-probe.md --section 'Fenced Demo')"
rdr_fencejson="$(t show --dir "$rdr_dir" FIX-3-20260615-1100-fenced-probe.md --section 'Fenced Demo' --json)"
assert_contains "the fenced heading pins as level 2 in the section envelope" \
	"$rdr_fencejson" '"heading":"Fenced Demo","level":2'
assert_eq "the enclosing section ends at the fenced heading like edit" \
	"$(printf 'body before the fence\n\n```\nfenced line one')" \
	"$(t show --dir "$rdr_dir" FIX-3-20260615-1100-fenced-probe.md --section 'Testing Strategy')"
printf 'appended inside the phantom section\n' \
	| t edit --dir "$rdr_dir" FIX-3-20260615-1100-fenced-probe.md --section 'Fenced Demo' --append - >/dev/null
assert_eq "edit --append lands inside the fenced section like read" \
	"$(printf 'still fenced body\n```\n\ntail after the fence\n\nappended inside the phantom section')" \
	"$(t show --dir "$rdr_dir" FIX-3-20260615-1100-fenced-probe.md --section 'Fenced Demo')"
t show --dir "$rdr_dir" FIX-3-20260615-1100-fenced-probe.md --section 'Fenced Demo' \
	| t edit --dir "$rdr_dir" FIX-3-20260615-1100-fenced-probe.md --section 'Fenced Demo' - >/dev/null
assert_eq "the fenced section round-trips through edit byte-exact" \
	"$(printf 'still fenced body\n```\n\ntail after the fence\n\nappended inside the phantom section')" \
	"$(t show --dir "$rdr_dir" FIX-3-20260615-1100-fenced-probe.md --section 'Fenced Demo')"

section "readers: read-only guarantee"
# Every reader run over the fixture board must leave the whole tree
# untouched: no lock, no render, no Updated bump, no sidecar, no temp.
rdr_tree_before="$(find "$rdr_dir" -type f -exec sha1sum {} \; | LC_ALL=C sort)"
t show --dir "$rdr_dir" FIX-1-20260615-1200-reader-fixture.md >/dev/null
t show --dir "$rdr_dir" FIX-1-20260615-1200-reader-fixture.md --json >/dev/null
t show --dir "$rdr_dir" FIX-1-20260615-1200-reader-fixture.md --section Objective >/dev/null
t show --dir "$rdr_dir" FIX-1-20260615-1200-reader-fixture.md --raw >/dev/null
t list --dir "$rdr_dir" --json >/dev/null
t list --dir "$rdr_dir" >/dev/null
t reports --dir "$rdr_dir" FIX-1-20260615-1200-reader-fixture.md --json --include-body >/dev/null
t export --dir "$rdr_dir" --include-reports >/dev/null
rdr_tree_after="$(find "$rdr_dir" -type f -exec sha1sum {} \; | LC_ALL=C sort)"
assert_eq "the reader surface leaves the board tree untouched" "$rdr_tree_before" "$rdr_tree_after"

section "reader error codes"
rdr_nf_err="$(t show --dir "$rdr_dir" NOPE-9.md 2>&1 >/dev/null || true)"
assert_contains "show on a missing file carries TASK_NOT_FOUND" "$rdr_nf_err" "(code: TASK_NOT_FOUND)"
printf 'outside\n' >"$ROOT/outside-rdr.md"
rdr_esc_err="$(t show --dir "$rdr_dir" "$ROOT/outside-rdr.md" 2>&1 >/dev/null || true)"
assert_contains "show outside the board root carries BOARD_ROOT_ESCAPE" "$rdr_esc_err" "(code: BOARD_ROOT_ESCAPE)"
rm -f "$ROOT/outside-rdr.md"
rdr_nb_err="$(t show --dir "$ROOT/no-such-board" x.md 2>&1 >/dev/null || true)"
assert_contains "show on a missing board carries NO_BOARD" "$rdr_nb_err" "(code: NO_BOARD)"
rdr_usage_err="$(t show 2>&1 >/dev/null || true)"
assert_contains "show usage failure carries USAGE" "$rdr_usage_err" "(code: USAGE)"
rdr_nb_board="$ROOT/rdr-noboard"
mkdir -p "$rdr_nb_board"
rdr_list_empty="$(t list --dir "$rdr_nb_board" --json)"
assert_contains "list on an empty root prints the empty payload" "$rdr_list_empty" '{"schema_version":1,"type":"list","total":0,"count":0,"offset":0,"limit":0,"tasks":[]}'
assert_eq "list on an empty root prints the no-tasks line" "no tasks" "$(t list --dir "$rdr_nb_board")"

section "readers: EXIT-trap cleanup under metacharacter TMPDIR"
# The readers stage their row maps through mktemp in ${TMPDIR:-/tmp} and
# hand cleanup to an EXIT trap carrying %-q-escaped paths baked in at set
# time (the render_unlocked discipline). Under a TMPDIR holding spaces and
# quotes, the old fired-string form re-ran %-q inside double quotes at
# trap time, so rm received the literal backslashes and silently leaked
# the temp. SIGHUP is the one untrapped signal bash services through the
# EXIT trap, so each probe round launches list under the metacharacter
# TMPDIR and HUPs only once the staged temp provably exists AND the process
# has a live awk/sort child: bash is then blocked waiting on that child, so
# the queued signal is processed while the trap is still armed and can
# never land in the post-clear boundary window where the explicit rm has
# not run yet. The catch assertion keeps a probe that never entered the
# armed window from passing vacuously.
rdr_meta_root="$ROOT/rdr-meta tmp'dir"
mkdir -p "$rdr_meta_root/.tasks/current"
for fmn in $(seq -w 1 120); do
	cat >"$rdr_meta_root/.tasks/current/META-$fmn-20260615-1200-meta-filler.md" <<EOF
# Task: Meta Filler $fmn

**Created:** 2026-06-15 12:00
**Status:** Triage
**Priority:** Medium
**Progress:** 0%
**Owner:**
**Updated:** 2026-06-15 12:00

## Objective

filler $fmn body

## Work Log

## Execution Log
EOF
done
rdr_meta_caught=0
rdr_meta_leak=0
for rdr_round in 1 2 3; do
	TMPDIR="$rdr_meta_root" "$TASKS_BIN" list --dir "$rdr_meta_root/.tasks" >/dev/null 2>&1 &
	rdr_meta_pid=$!
	rdr_meta_hit=0
	for rdr_poll in $(seq 1 300); do
		if compgen -G "$rdr_meta_root/tasks-list.*" >/dev/null 2>&1 \
			&& [[ -n "$(ps --ppid "$rdr_meta_pid" -o pid= 2>/dev/null)" ]]; then
			rdr_meta_hit=1
			break
		fi
		sleep 0.01
	done
	kill -HUP "$rdr_meta_pid" 2>/dev/null
	wait "$rdr_meta_pid" 2>/dev/null
	if ((rdr_meta_hit == 1)); then
		rdr_meta_caught=$((rdr_meta_caught + 1))
		[[ -z "$(compgen -G "$rdr_meta_root/tasks-list.*" 2>/dev/null)" ]] || rdr_meta_leak=$((rdr_meta_leak + 1))
	fi
done
((rdr_meta_caught >= 1)) \
	&& ok "the metacharacter-TMPDIR probe catches the trap's armed window" \
	|| bad "the metacharacter-TMPDIR probe catches the trap's armed window"
assert_eq "no temp leaks through the EXIT trap under metacharacter TMPDIR" "0" "$rdr_meta_leak"
rm -rf "$rdr_meta_root"

# --- expanded doctor (ORCH-4-4-2) -------------------------------------------

section "show: --project bounded default read"
# The bounded projection: golden shape pin, determinism,
# read-only guarantees, bounds and restrictions survival, role maps,
# parser-ride agreement with the shared classifiers, fail-soft legacy
# rendering with the advisory pointer, and the versioned JSON form. A
# dedicated board keeps the pins isolated from the readers corpus above.
proj_dir="$ROOT/proj/.tasks"
t init --dir "$proj_dir" >/dev/null
mkdir -p "$proj_dir/archive"
cat >"$proj_dir/current/GOLD-1-20260615-1200-golden.md" <<'GOLDEOF'
# Task: Golden

**Created:** 2026-06-15 12:00
**Status:** Ready
**Priority:** Medium
**Progress:** 0%
**Owner:**
**Updated:** 2026-06-15 12:00

## Objective

Ship the golden projection today. Later work follows.

## Success Criteria

- [x] landed thing
- [ ] open thing
- ~ [ ] replaced by later work

## Dependencies

- ORCH-4-9 (migration)
- ORCH-4-3 (telemetry)

## Work Log

### 2026-06-15 11:00: planner: planned

plan body

### 2026-06-15 12:00: worker: started

work body
GOLDEOF
proj_gold_expect="# Task: Golden

**Created:** 2026-06-15 12:00
**Status:** Ready
**Priority:** Medium
**Progress:** 0%
**Owner:**
**Updated:** 2026-06-15 12:00

## Objective (digest)

Ship the golden projection today. Later work follows.

## Success Criteria (open verbatim)

- [ ] open thing
- ~ [ ] replaced by later work
[1 ticked criterion collapsed - verbatim: tasks show GOLD-1-20260615-1200-golden.md --section \"Success Criteria\"]

## Decision Log (titles and dates)

[Decision Log section missing from this file]

## Work Log (latest 3 entries)

### 2026-06-15 11:00: planner: planned

plan body

### 2026-06-15 12:00: worker: started

work body

## Report Digests (latest 3)

[no report deposits linked yet - full index: tasks reports GOLD-1-20260615-1200-golden.md --json]

## Dependencies (open)

[2 dependency tokens name no board file - enumeration: tasks doctor --all]

## Linked (members)

[no links declared]"
proj_gold_out="$(t show --dir "$proj_dir" GOLD-1-20260615-1200-golden.md --project)"
assert_eq "the projection pins the golden shape exactly" "$proj_gold_expect" "$proj_gold_out"
proj_gold_out2="$(t show --dir "$proj_dir" GOLD-1-20260615-1200-golden.md --project)"
assert_eq "the projection is byte-stable across repeated invocations" "$proj_gold_out" "$proj_gold_out2"
proj_tree_before="$(find "$proj_dir" -type f -exec sha1sum {} \; | LC_ALL=C sort)"
t show --dir "$proj_dir" GOLD-1-20260615-1200-golden.md --project >/dev/null
t show --dir "$proj_dir" GOLD-1-20260615-1200-golden.md --project --json >/dev/null
proj_tree_after="$(find "$proj_dir" -type f -exec sha1sum {} \; | LC_ALL=C sort)"
assert_eq "the projection leaves the board tree untouched" "$proj_tree_before" "$proj_tree_after"
refuse "projection on a missing task file carries the coded refusal" show --dir "$proj_dir" NOPE-9.md --project
refuse "projection refuses --tail" show --dir "$proj_dir" GOLD-1-20260615-1200-golden.md --project --tail 3
refuse "projection refuses --section" show --dir "$proj_dir" GOLD-1-20260615-1200-golden.md --project --section Objective
refuse "projection refuses --raw" show --dir "$proj_dir" GOLD-1-20260615-1200-golden.md --project --raw
proj_err="$(t show --dir "$proj_dir" GOLD-1-20260615-1200-golden.md --entries 2 2>&1 >/dev/null || true)"
assert_contains "bound overrides refuse without --project" "$proj_err" "(code: USAGE)"
proj_err="$(t show --dir "$proj_dir" GOLD-1-20260615-1200-golden.md --bytes 100 2>&1 >/dev/null || true)"
assert_contains "--bytes refuses without --project" "$proj_err" "(code: USAGE)"
proj_err="$(t show --dir "$proj_dir" GOLD-1-20260615-1200-golden.md --role scout 2>&1 >/dev/null || true)"
assert_contains "--role refuses without --project" "$proj_err" "(code: USAGE)"
proj_err="$(t show --dir "$proj_dir" GOLD-1-20260615-1200-golden.md --project --entries abc 2>&1 >/dev/null || true)"
assert_contains "--entries validates its integer" "$proj_err" "(code: USAGE)"
proj_err="$(t show --dir "$proj_dir" GOLD-1-20260615-1200-golden.md --project --bytes 0 2>&1 >/dev/null || true)"
assert_contains "--bytes validates a positive integer" "$proj_err" "(code: USAGE)"
proj_err="$(t show --dir "$proj_dir" GOLD-1-20260615-1200-golden.md --project --role bogus 2>&1 >/dev/null || true)"
assert_contains "--role validates the role vocabulary" "$proj_err" "(code: USAGE)"

# Claim, reports, and a Decision Log: the Restrictions line, the report
# digest element, and the decision digest element need live surfaces.
cat >"$proj_dir/current/RDL-1-20260615-1200-rich.md" <<'RDLEOF'
# Task: Rich

**Created:** 2026-06-15 12:00
**Status:** In Progress
**Priority:** High
**Progress:** 20%
**Owner:**
**Updated:** 2026-06-15 12:00

## Objective

Rich fixture objective text.

## Success Criteria

- [ ] first open criterion (verdict: unverifiable)
- [ ] second open criterion (evidence: ../reports/RDL-1-20260615-1200-rich.md/01-first.md)

### Decision Log

**Decision: first rich decision** · 2026-06-15 11:00
- Context: rich decision one body

**Decision: second rich decision** · 2026-06-15 11:30
- Context: rich decision two body

## Work Log

### 2026-06-15 11:00: planner: planned rich

plan body
RDLEOF
TASKS_SESSION=sess-proj t claim --dir "$proj_dir" RDL-1-20260615-1200-rich.md >/dev/null
printf 'report one body\n' | t report --dir "$proj_dir" RDL-1-20260615-1200-rich.md --slug first --from worker --digest "first report digest line" >/dev/null
printf 'report two body\n' | t report --dir "$proj_dir" RDL-1-20260615-1200-rich.md --slug second --from worker --digest "second report digest line" >/dev/null
printf 'report three body\n' | t report --dir "$proj_dir" RDL-1-20260615-1200-rich.md --slug third --from worker --digest "third report digest line" >/dev/null
printf 'report four body\n' | t report --dir "$proj_dir" RDL-1-20260615-1200-rich.md --slug fourth --from worker --digest "fourth report digest line oldest" >/dev/null
proj_rdl_out="$(t show --dir "$proj_dir" RDL-1-20260615-1200-rich.md --project)"
assert_contains "the projection carries the live-claim Restrictions line" "$proj_rdl_out" "Restrictions: live claim held by sess-proj"
assert_contains "the projection carries open criteria verbatim with their verdict marker" "$proj_rdl_out" "- [ ] first open criterion (verdict: unverifiable)"
assert_contains "the projection carries open criteria verbatim with their evidence marker" "$proj_rdl_out" "- [ ] second open criterion (evidence: ../reports/RDL-1-20260615-1200-rich.md/01-first.md)"
assert_contains "the projection carries decision titles and dates" "$proj_rdl_out" "**Decision: second rich decision** · 2026-06-15 11:30"
assert_not_contains "the projection elides decision bodies" "$proj_rdl_out" "rich decision one body"
assert_contains "the decision elision marker names the raw hatch" "$proj_rdl_out" "[decision bodies elided - full text: tasks show RDL-1-20260615-1200-rich.md --raw]"
assert_contains "the projection carries the newest report digest" "$proj_rdl_out" "fourth report digest line oldest"
assert_contains "the projection carries the second-newest report digest" "$proj_rdl_out" "third report digest line"
assert_not_contains "the projection elides report digests past K" "$proj_rdl_out" "first report digest line"
assert_contains "the report elision marker names the reports index" "$proj_rdl_out" "[1 older report digests elided - full index: tasks reports RDL-1-20260615-1200-rich.md --json]"
assert_not_contains "the projection carries no ticked-collapse marker without ticked boxes" "$proj_rdl_out" "ticked criterion"

# Worst case: an oversized file whose elidable content must collapse under
# the hard ceiling while restriction-bearing content survives every bound
# and override.
big="$proj_dir/current/BIG-1-20260615-1200-big.md"
{
	echo "# Task: Big"
	echo
	echo "**Created:** 2026-06-15 12:00"
	echo "**Status:** In Progress"
	echo "**Priority:** High"
	echo "**Progress:** 10%"
	echo "**Owner:**"
	echo "**Updated:** 2026-06-15 12:00"
	echo
	echo "## Objective"
	echo
	printf 'objective padding word %.0s' $(seq 1 120)
	echo "first sentence end. Second sentence follows here."
	echo
	echo "## Success Criteria"
	echo
	printf -- '- [ ] %s\n' "$(printf 'restriction payload %.0s' $(seq 1 150))"
	echo "- [x] small ticked"
	echo
	echo "### Decision Log"
	echo
	for i in $(seq 1 45); do
		echo "**Decision: decision number $i with a reasonably long title** · 2026-06-15 11:00"
		echo "- Context: body text for decision $i"
		echo
	done
	echo "## Work Log"
	echo
	for i in $(seq 1 250); do
		echo "### 2026-06-15 09:00: worker: entry $i"
		echo
		printf 'entry padding text %.0s' $(seq 1 36)
		echo
		echo
	done
	echo "### 2026-06-15 12:00: worker: oversized"
	echo
	printf 'huge entry body %.0s' $(seq 1 300)
	echo
} >"$big"
proj_big_size="$(wc -c <"$big")"
(( proj_big_size > 100000 )) || bad "the worst-case fixture exceeds 100 KB (got $proj_big_size)"
proj_big_out="$(t show --dir "$proj_dir" BIG-1-20260615-1200-big.md --project)"
proj_big_bytes="$(printf '%s' "$proj_big_out" | LC_ALL=C wc -c)"
(( proj_big_bytes <= 8192 )) || bad "the worst-case projection exceeds the 8 KB ceiling (got $proj_big_bytes)"
ok "the worst-case projection renders at or under the 8 KB hard ceiling ($proj_big_bytes bytes from $proj_big_size)"
proj_restriction="$(printf -- '- [ ] %s' "$(printf 'restriction payload %.0s' $(seq 1 150))")"
assert_contains "restriction-bearing criteria survive the worst case byte-verbatim" "$proj_big_out" "$proj_restriction"
assert_contains "the worst case keeps the newest entry capped at the entry floor" "$proj_big_out" "[entry truncated at 512 bytes - full entry: tasks show BIG-1-20260615-1200-big.md --json]"
assert_contains "the worst-case elision marker names the JSON history" "$proj_big_out" "older Work Log entries elided - complete history: tasks show BIG-1-20260615-1200-big.md --json"
proj_big_out2="$(t show --dir "$proj_dir" BIG-1-20260615-1200-big.md --project)"
assert_eq "the worst-case projection is byte-stable across invocations" "$proj_big_out" "$proj_big_out2"
proj_big_tiny="$(t show --dir "$proj_dir" BIG-1-20260615-1200-big.md --project --bytes 100)"
assert_contains "restrictions survive a ceiling override that cannot fit them" "$proj_big_tiny" "$proj_restriction"
(( $(printf '%s' "$proj_big_tiny" | LC_ALL=C wc -c) > 100 )) || bad "the ceiling override exempt render collapsed below the restriction size"
ok "the ceiling override renders restrictions exempt and untruncated"
assert_contains "the final truncation stage reduces the Objective to its first sentence" "$proj_big_tiny" "[Objective reduced to its first sentence - full text: tasks show BIG-1-20260615-1200-big.md --section Objective]"

# Entry-level truncation: an entry body over the per-entry cap is cut at
# the cap with its own marker; the marker rides every bound.
{
	echo "# Task: Trunc"
	echo
	echo "**Created:** 2026-06-15 12:00"
	echo "**Status:** Ready"
	echo "**Priority:** Low"
	echo "**Progress:** 0%"
	echo "**Owner:**"
	echo "**Updated:** 2026-06-15 12:00"
	echo
	echo "## Objective"
	echo
	echo "Trunc fixture."
	echo
	echo "## Success Criteria"
	echo
	echo "- [ ] trunc open"
	echo
	echo "## Work Log"
	echo
	echo "### 2026-06-15 10:00: worker: short entry"
	echo
	echo "short body"
	echo
	echo "### 2026-06-15 11:00: worker: fat entry"
	echo
	echo "HEAD-OF-BODY $(printf 'padding bytes %.0s' $(seq 1 120)) TAIL-OF-BODY"
} >"$proj_dir/current/TRUNC-1-20260615-1200-trunc.md"
proj_trunc_out="$(t show --dir "$proj_dir" TRUNC-1-20260615-1200-trunc.md --project --entries 2)"
assert_contains "an oversized entry is cut at the per-entry cap with a marker" "$proj_trunc_out" "[entry truncated at 512 bytes - full entry: tasks show TRUNC-1-20260615-1200-trunc.md --json]"
assert_contains "the truncated entry keeps its head" "$proj_trunc_out" "HEAD-OF-BODY"
assert_not_contains "the truncated entry drops its tail" "$proj_trunc_out" "TAIL-OF-BODY"
assert_contains "the short entry stays whole" "$proj_trunc_out" "short body"

# Parser-ride agreement: the projection's criteria and dependency records
# agree with the shared classifiers (the closure gate's scan and its
# dependency-token projection) on the same files, so no forked grammar
# exists. The functions are eval-extracted with their shared fragments,
# the battery's established pattern; the fragments are eval'd WITHOUT the
# readonly keyword so the later source-based clusters can re-declare them
# in their own subshells.
eval "$(sed -n "/^readonly AWK_HEADING_LEVEL=/,/^'\$/{s/^readonly //;p}" "$TASKS_BIN")"
eval "$(sed -n "/^readonly AWK_CRITERIA_COUNTER=/,/^'\$/{s/^readonly //;p}" "$TASKS_BIN")"
eval "$(awk '/^closure_gate_scan\(\)/{f=1} f{print} f&&/^}/{exit}' "$TASKS_BIN")"
eval "$(awk '/^dependency_tokens\(\)/{f=1} f{print} f&&/^}/{exit}' "$TASKS_BIN")"
eval "$(awk '/^work_log_tail\(\)/{f=1} f{print} f&&/^}/{exit}' "$TASKS_BIN")"
for proj_target in GOLD-1-20260615-1200-golden.md RDL-1-20260615-1200-rich.md BIG-1-20260615-1200-big.md TRUNC-1-20260615-1200-trunc.md; do
	proj_proj_json="$(t show --dir "$proj_dir" "$proj_target" --project --json)"
	proj_open="$(printf '%s' "$proj_proj_json" | python3 -c 'import json,sys; d=json.load(sys.stdin); print(len(d["open_criteria"]))')"
	proj_sup="$(printf '%s' "$proj_proj_json" | python3 -c 'import json,sys; d=json.load(sys.stdin); print(len(d["superseded_criteria"]))')"
	proj_tick="$(printf '%s' "$proj_proj_json" | python3 -c 'import json,sys; d=json.load(sys.stdin); print(d["ticked_criteria_count"])')"
	proj_dep_open="$(printf '%s' "$proj_proj_json" | python3 -c 'import json,sys; d=json.load(sys.stdin); print(len(d["open_dependencies"]))')"
	proj_dep_term="$(printf '%s' "$proj_proj_json" | python3 -c 'import json,sys; d=json.load(sys.stdin); print(d["terminal_dependencies"])')"
	proj_dep_unres="$(printf '%s' "$proj_proj_json" | python3 -c 'import json,sys; d=json.load(sys.stdin); print(d["unresolved_dependencies"])')"
	proj_scan_recs="$(closure_gate_scan "$proj_dir/current/$proj_target")"
	proj_scan_u="$(sed -n 's/^U\t//p' <<<"$proj_scan_recs")"
	proj_scan_s="$(grep -c $'^S\t' <<<"$proj_scan_recs" || true)"
	proj_tok_count="$(dependency_tokens "$proj_dir/current/$proj_target" | LC_ALL=C sort -u | grep -c . || true)"
	proj_wl_count="$(work_log_tail 999999999 <"$proj_dir/current/$proj_target" | grep -c '^### ' || true)"
	proj_wl_json="$(printf '%s' "$proj_proj_json" | python3 -c 'import json,sys; d=json.load(sys.stdin); print(len(d["work_log"]) + d["older_work_log_entries"])')"
	assert_eq "projection open criteria agree with the shared classifier ($proj_target)" "$proj_scan_u" "$proj_open"
	assert_eq "projection superseded criteria agree with the shared classifier ($proj_target)" "$proj_scan_s" "$proj_sup"
	[[ "$proj_target" == GOLD-1-20260615-1200-golden.md ]] \
		&& assert_eq "projection ticked count agrees with the classifier total ($proj_target)" "1" "$proj_tick"
	assert_eq "projection dependency records cover every declared token ($proj_target)" "$proj_tok_count" "$((proj_dep_open + proj_dep_term + proj_dep_unres))"
	assert_eq "projection entry staging agrees with the tail verb ($proj_target)" "$proj_wl_count" "$proj_wl_json"
done

# Fail-soft legacy: missing sections and drifted shapes render omission
# markers and never error; the advisory pointer names the doctor; reads
# add zero new lint or doctor findings on the legacy class.
cat >"$proj_dir/archive/LEG-1-20260615-0900-legacy.md" <<'LEGEOF'
# Task: Legacy

**Created:** 2026-06-15 09:00
**Status:** Triage
**Priority:** Low
**Updated:** not-a-timestamp

## Work Log

### 2026-06-15 09:00: worker: legacy entry

legacy body with an unchecked box below

- [ ] legacy unchecked criterion
LEGEOF
proj_leg_out="$(t show --dir "$proj_dir" LEG-1-20260615-0900-legacy.md --project)"
assert_contains "a missing Objective section renders an omission marker" "$proj_leg_out" "[Objective section missing from this file]"
assert_contains "missing Success Criteria render an omission marker" "$proj_leg_out" "[Success Criteria section missing from this file]"
assert_contains "a missing Decision Log renders an omission marker" "$proj_leg_out" "[Decision Log section missing from this file]"
assert_contains "legacy files render what parses (work log entry)" "$proj_leg_out" "legacy body with an unchecked box below"
assert_contains "an advisory-carrying legacy file gets the doctor pointer" "$proj_leg_out" "[advisory findings present on this file - enumeration: tasks doctor --all]"
assert_not_contains "a clean file carries no advisory pointer" "$proj_gold_out" "advisory findings present"
cat >"$proj_dir/current/NWL-1-20260615-1200-nowl.md" <<'NWLEOF'
# Task: Nowl

**Created:** 2026-06-15 12:00
**Status:** Ready
**Priority:** Low
**Progress:** 0%
**Owner:**
**Updated:** 2026-06-15 12:00

## Objective

Nowl fixture objective.

## Success Criteria

- [ ] nowl open
NWLEOF
proj_nwl_out="$(t show --dir "$proj_dir" NWL-1-20260615-1200-nowl.md --project)"
assert_contains "a missing Work Log section renders an omission marker" "$proj_nwl_out" "[Work Log section missing from this file]"
assert_contains "a file with no dependencies renders the empty marker" "$proj_nwl_out" "[no dependencies declared]"
proj_lint_before="$(t lint --dir "$proj_dir" --verbose; printf 'exit=%s' "$?")"
proj_doctor_before="$(t doctor --dir "$proj_dir" --all)"
t show --dir "$proj_dir" LEG-1-20260615-0900-legacy.md --project >/dev/null
t show --dir "$proj_dir" BIG-1-20260615-1200-big.md --project --json >/dev/null
proj_lint_after="$(t lint --dir "$proj_dir" --verbose; printf 'exit=%s' "$?")"
proj_doctor_after="$(t doctor --dir "$proj_dir" --all)"
assert_eq "projection reads add zero new lint findings on the legacy class" "$proj_lint_before" "$proj_lint_after"
assert_eq "projection reads add zero new doctor findings on the legacy class" "$proj_doctor_before" "$proj_doctor_after"

# Structural elision marker (fix round F2): a checkpoint-sliced ORCH
# -pattern parent renders one line naming every whole section the
# projection drops, the unrun unit blocks included, with the raw hatch;
# a file with nothing elided carries no marker.
cat >"$proj_dir/current/ORT-1-20260615-1200-orch.md" <<'ORTEOF'
# Task: Orchparent

**Created:** 2026-06-15 12:00
**Status:** In Progress
**Priority:** High
**Progress:** 40%
**Owner:**
**Updated:** 2026-06-15 12:00

## Objective

Run the checkpoint-sliced epic.

## Success Criteria

- [ ] epic open

## Technical Approach

strategy body

## Risk Assessment

risk body

## Task Breakdown

### Task ORT-1-1: land the walking skeleton

#### Acceptance Criteria

- [x] unit one done

### Task ORT-1-2: migrate the contracts

#### Acceptance Criteria

- [ ] unit two open

### Task ORT-1-3: close out the batch

#### Acceptance Criteria

- [ ] unit three open

## Execution Log

- 2026-06-15 12:00 - created

## Work Log

### 2026-06-15 12:00: manager: dispatched

body
ORTEOF
proj_ort_out="$(t show --dir "$proj_dir" ORT-1-20260615-1200-orch.md --project)"
assert_contains "the structural elision marker names every elided section with the raw hatch" "$proj_ort_out" "[sections elided: Technical Approach, Risk Assessment, Task Breakdown, Task ORT-1-1: land the walking skeleton, Task ORT-1-2: migrate the contracts, Task ORT-1-3: close out the batch, Execution Log - full file: tasks show ORT-1-20260615-1200-orch.md --raw]"
assert_contains "the structural elision marker names the unrun unit blocks" "$proj_ort_out" "Task ORT-1-2: migrate the contracts"
assert_not_contains "a file with nothing elided carries no structural marker" "$proj_gold_out" "[sections elided:"
assert_eq "the JSON form counts the elided headings" "7" "$(t show --dir "$proj_dir" ORT-1-20260615-1200-orch.md --project --json | python3 -c 'import json,sys; d=json.load(sys.stdin); print(d["elided_sections_total"])')"

# Stale-claim gating (fix round F3): a leftover sidecar on a terminal task
# renders the doctor-pointer marker instead of live-claim wording, and
# sidecar-keyed advisories count into the advisory pointer.
cat >"$proj_dir/current/TSC-1-20260615-1200-stale.md" <<'TSCEOF'
# Task: Staleclaim

**Created:** 2026-06-15 12:00
**Status:** Completed
**Priority:** Medium
**Progress:** 100%
**Owner:**
**Updated:** 2026-06-15 12:00

## Objective

Done task with a leftover sidecar.

## Success Criteria

- [x] all done

## Work Log

### 2026-06-15 12:00: worker: finished

body
TSCEOF
printf 'sess-gone\ngeneration 1\ncreated 2026-06-15 12:00\n' >"$proj_dir/current/TSC-1-20260615-1200-stale.md.claim"
proj_tsc_out="$(t show --dir "$proj_dir" TSC-1-20260615-1200-stale.md --project)"
assert_not_contains "a stale sidecar never renders the live-claim wording" "$proj_tsc_out" "Restrictions: live claim held by"
assert_contains "a stale sidecar on a terminal task renders the doctor-pointer marker" "$proj_tsc_out" "[stale claim sidecar on a Completed task - enumeration: tasks doctor --all]"
assert_contains "sidecar-keyed advisories count into the advisory pointer" "$proj_tsc_out" "[advisory findings present on this file - enumeration: tasks doctor --all]"
proj_tsc_json="$(t show --dir "$proj_dir" TSC-1-20260615-1200-stale.md --project --json)"
assert_eq "the JSON form reports the sidecar-keyed advisory" "true" "$(printf '%s' "$proj_tsc_json" | python3 -c 'import json,sys; print("true" if json.load(sys.stdin)["advisory_findings"] else "false")')"
assert_contains "the JSON restrictions field carries the stale marker" "$proj_tsc_json" "stale claim sidecar on a Completed task"
assert_not_contains "a live sidecar on an open task fires no advisory pointer" "$proj_rdl_out" "advisory findings present"

# Role maps: scout reads the compact class (one entry, one digest, 4 KB
# ceiling) where the standard class reads three; the JSON form echoes the
# bounds actually in force.
cat >"$proj_dir/current/ROLE-1-20260615-1200-roles.md" <<'ROLEEOF'
# Task: Role

**Created:** 2026-06-15 12:00
**Status:** Ready
**Priority:** Medium
**Progress:** 0%
**Owner:**
**Updated:** 2026-06-15 12:00

## Objective

Role fixture objective.

## Success Criteria

- [ ] role open

## Dependencies

- GOLD-1 (golden)

## Work Log

### 2026-06-15 10:00: worker: one

body one

### 2026-06-15 10:30: worker: two

body two

### 2026-06-15 11:00: worker: three

body three

### 2026-06-15 11:30: worker: four

body four
ROLEEOF
proj_role_out="$(t show --dir "$proj_dir" ROLE-1-20260615-1200-roles.md --project --role scout)"
assert_eq "the scout role map shows one Work Log entry" "1" "$(grep -c '^### ' <<<"$proj_role_out")"
assert_contains "the scout elision marker counts the older entries" "$proj_role_out" "[3 older Work Log entries elided"
proj_role_std="$(t show --dir "$proj_dir" ROLE-1-20260615-1200-roles.md --project)"
assert_eq "the standard role map shows three Work Log entries" "3" "$(grep -c '^### ' <<<"$proj_role_std")"
assert_contains "the standard elision marker counts one older entry" "$proj_role_std" "[1 older Work Log entries elided"
proj_role_override="$(t show --dir "$proj_dir" ROLE-1-20260615-1200-roles.md --project --entries 2)"
assert_eq "--entries overrides the role map" "2" "$(grep -c '^### ' <<<"$proj_role_override")"
proj_role_json="$(t show --dir "$proj_dir" ROLE-1-20260615-1200-roles.md --project --role scout --json)"
assert_contains "the JSON form echoes the scout bounds" "$proj_role_json" '"bounds":{"role":"scout","entries":1,"report_digests":1'
assert_contains "the JSON form echoes the scout ceiling" "$proj_role_json" '"target_bytes":4096,"ceiling_bytes":4096'
proj_std_json="$(t show --dir "$proj_dir" ROLE-1-20260615-1200-roles.md --project --json)"
assert_contains "the JSON form echoes the worker bounds" "$proj_std_json" '"bounds":{"role":"worker","entries":3,"report_digests":3'
assert_contains "the JSON form echoes the standard ceiling" "$proj_std_json" '"target_bytes":4096,"ceiling_bytes":8192'
assert_contains "an open dependency renders its token, status, and file" "$proj_role_std" "GOLD-1 -> Ready current/GOLD-1-20260615-1200-golden.md"
assert_eq "an open dependency lands in the JSON record" "1" "$(printf '%s' "$proj_std_json" | python3 -c 'import json,sys; print(len(json.load(sys.stdin)["open_dependencies"]))')"
assert_contains "a resolved dependency leaves the unresolved count at zero" "$proj_std_json" '"unresolved_dependencies":0'
# The ROLE fixture's resolving dependency rides the same shared classifiers:
# the scan's I record and the projection's open record agree on it.
proj_role_scan_toks="$(dependency_tokens "$proj_dir/current/ROLE-1-20260615-1200-roles.md" | LC_ALL=C sort -u | grep -c . || true)"
assert_eq "projection open dependencies agree with the shared token scan (ROLE-1-20260615-1200-roles.md)" "1" "$proj_role_scan_toks"

# The DEDUP-1 heavy-tail pattern (fix round D2+D3): a restriction-heavy
# file with a long Work Log and decision log. The scout role always sees
# exactly one capped entry on the heavy tail (the entry floor holds),
# and two grown criteria drive the truncation past the entry floor into
# the degrade stages (titles to 3, per-entry cap 384) so the bound
# degrades instead of ending.
ded_body()
{
	local extra="$1"
	echo "# Task: Dedup pattern"
	echo
	echo "**Created:** 2026-06-15 12:00"
	echo "**Status:** In Progress"
	echo "**Priority:** High"
	echo "**Progress:** 50%"
	echo "**Owner:**"
	echo "**Updated:** 2026-06-15 12:00"
	echo
	echo "## Objective"
	echo
	echo "Short objective sentence. Padding follows so the paragraph form has bulk: $(printf 'objective padding word %.0s' $(seq 1 120))"
	echo
	echo "## Success Criteria"
	echo
	local i
	for i in $(seq 1 41); do
		printf -- '- [ ] criterion payload line %02d %s\n' "$i" "$(printf 'restriction word %.0s' $(seq 1 7))"
	done
	for i in $(seq 1 "$extra"); do
		printf -- '- [ ] grown criterion payload line %d %s\n' "$i" "$(printf 'restriction word %.0s' $(seq 1 5))"
	done
	echo
	echo "### Decision Log"
	echo
	for i in $(seq 1 8); do
		echo "**Decision: decision number $i with a reasonably long title** · 2026-06-15 11:00"
		echo "- Context: body text for decision $i"
		echo
	done
	echo "## Work Log"
	echo
	for i in $(seq 1 120); do
		echo "### 2026-06-15 09:00: worker: entry $i"
		echo
		printf 'entry padding text %.0s' $(seq 1 60)
		echo
		echo
	done
}
ded_body 0 >"$proj_dir/current/DED-1-20260615-1200-dedup.md"
ded_body 2 >"$proj_dir/current/DED-2-20260615-1200-dedup.md"
proj_ded_out="$(t show --dir "$proj_dir" DED-1-20260615-1200-dedup.md --project)"
proj_ded_bytes="$(printf '%s' "$proj_ded_out" | LC_ALL=C wc -c)"
(( proj_ded_bytes <= 8192 )) || bad "the base dedup-pattern projection exceeds the 8 KB ceiling (got $proj_ded_bytes)"
ok "the base dedup-pattern projection renders at or under the 8 KB ceiling ($proj_ded_bytes bytes)"
assert_not_contains "the base dedup-pattern render stops before the degrade stages" "$proj_ded_out" "truncated at 384 bytes"
proj_ded_grown="$(t show --dir "$proj_dir" DED-2-20260615-1200-dedup.md --project)"
proj_ded_grown_bytes="$(printf '%s' "$proj_ded_grown" | LC_ALL=C wc -c)"
(( proj_ded_grown_bytes <= 8192 )) || bad "the grown dedup-pattern projection ends past the 8 KB ceiling (got $proj_ded_grown_bytes)"
ok "the grown dedup-pattern projection degrades under the 8 KB ceiling ($proj_ded_grown_bytes bytes)"
assert_contains "grown criteria drive the per-entry cap into its degrade stage" "$proj_ded_grown" "[entry truncated at 384 bytes - full entry: tasks show DED-2-20260615-1200-dedup.md --json]"
assert_contains "grown criteria drive the decision titles past their floor" "$proj_ded_grown" "[5 older decision titles elided - full log: tasks show DED-2-20260615-1200-dedup.md --raw]"
assert_contains "grown restriction criteria survive the degrade byte-verbatim" "$proj_ded_grown" "- [ ] grown criterion payload line 1"
assert_contains "the JSON bounds echo the degraded entry cap" "$(t show --dir "$proj_dir" DED-2-20260615-1200-dedup.md --project --json)" '"entry_bytes":384'
proj_ded_scout="$(t show --dir "$proj_dir" DED-1-20260615-1200-dedup.md --project --role scout)"
assert_eq "the scout role always sees exactly one Work Log entry on the heavy tail" "1" "$(grep -c '^### ' <<<"$proj_ded_scout")"
assert_contains "the scout heavy-tail read marks the entries past its floor" "$proj_ded_scout" "[119 older Work Log entries elided - complete history: tasks show DED-1-20260615-1200-dedup.md --json]"

# The JSON record: schema marker, documented top-level key set, and the
# independent-parser gate over a multibyte body (json.load refuses invalid
# UTF-8, so a mid-character entry cut fails here).
proj_unicode_file="$proj_dir/current/UNI-1-20260615-1200-unicode.md"
{
	echo "# Task: Uni"
	echo
	echo "**Created:** 2026-06-15 12:00"
	echo "**Status:** Ready"
	echo "**Priority:** Low"
	echo "**Progress:** 0%"
	echo "**Owner:**"
	echo "**Updated:** 2026-06-15 12:00"
	echo
	echo "## Objective"
	echo
	echo "Unicode fixture with λ and 日本語 text."
	echo
	echo "## Success Criteria"
	echo
	echo "- [ ] uni open"
	echo
	echo "## Work Log"
	echo
	echo "### 2026-06-15 10:00: worker: unicode entry"
	echo
	echo "UNI-HEAD λλλ $(printf '日本語のテキスト %.0s' $(seq 1 60)) UNI-TAIL"
} >"$proj_unicode_file"
proj_uni_json="$(t show --dir "$proj_dir" UNI-1-20260615-1200-unicode.md --project --entries 1 --json)"
assert_contains "the projection JSON carries the schema_version 1 marker" "$proj_uni_json" '{"schema_version":1,"type":"projection"'
assert_eq "the projection JSON top-level keys are exactly the documented set" \
	'"schema_version" "type" "id" "file" "bounds" "projection_bytes" "header" "restrictions" "objective" "open_criteria" "superseded_criteria" "ticked_criteria_count" "success_criteria_missing" "decision_titles" "older_decision_titles" "decision_log_missing" "work_log" "older_work_log_entries" "work_log_missing" "report_digests" "older_report_digests" "open_dependencies" "terminal_dependencies" "unresolved_dependencies" "linked_members" "unresolved_links" "elided_sections" "elided_sections_total" "advisory_findings"' \
	"$(rdr_topkeys "$proj_uni_json" | tr '\n' ' ' | sed 's/ $//')"
assert_contains "the projection JSON carries the truncated unicode entry" "$proj_uni_json" 'UNI-HEAD'
assert_not_contains "the projection JSON drops the unicode tail past the cap" "$proj_uni_json" 'UNI-TAIL'
proj_uni_tiny_json="$(t show --dir "$proj_dir" UNI-1-20260615-1200-unicode.md --project --bytes 100 --json)"
assert_contains "the JSON bounds fold the target to a ceiling override below it" "$proj_uni_tiny_json" '"target_bytes":100,"ceiling_bytes":100'
if command -v python3 >/dev/null 2>&1; then
	if printf '%s\n' "$proj_uni_json" | python3 -c 'import json, sys; json.load(sys.stdin)' 2>/dev/null; then
		ok "the projection JSON parses as one complete UTF-8 document (python3)"
	else
		bad "the projection JSON parses as one complete UTF-8 document (python3)"
	fi
elif command -v jq >/dev/null 2>&1; then
	if printf '%s\n' "$proj_uni_json" | jq -e . >/dev/null 2>&1; then
		ok "the projection JSON parses as one complete UTF-8 document (jq)"
	else
		bad "the projection JSON parses as one complete UTF-8 document (jq)"
	fi
else
	bad "no independent JSON parser on the host (python3 nor jq)"
fi
proj_uni_json2="$(t show --dir "$proj_dir" UNI-1-20260615-1200-unicode.md --project --entries 1 --json)"
assert_eq "the projection JSON is byte-stable across invocations" "$proj_uni_json" "$proj_uni_json2"

# Advisory mirror tripwire (advisory round DC1): the projection's
# advisory-pointer boolean must equal the presence of ADVISORY findings
# in the lint classifier on every fixture task file, so a lint lane
# added to lint_classified_findings without mirroring it into the read
# path fails here by construction. The exclusion list is baked into the
# assertion by name: the two lanes the staged records cannot see (dead
# report links and unreachable recorded commits) never count against
# the mirror, and the falsifiable fixture below is an archived terminal
# file whose only lint advisory is a malformed header stamp, so the
# mirror's header-shape lane is load-bearing for the green run. The
# shape-variant fixtures that follow pin the mirrored extraction
# semantics per variant, one anomaly each: trailing space and trailing
# CR on a shape value (the trims must actually trim), a zero-space
# colon value (the leading [ \t] consume is zero-or-more on both
# sides), an empty shape value (empty means absent), and a duplicate
# Status pair (first occurrence wins on both sides). The dash-lane fixtures
# extend the family across both placements of a literal dash Status
# (archived asserts the vocabulary advisory on the lint stream; open asserts
# the hard class the exit gate consumes), and the reason-trim fixture pins a
# whitespace-only Status Reason as absent on both sides (its sole advisory
# is the reason lane). The empty-Status fixtures extend the dash-lane
# pattern across both placements of an empty **Status:** value: the empty
# value travels as the dash sentinel through the S record (an empty field
# cannot survive the consumer's IFS-tab split), so the presence bit still
# gates the vocabulary lane and the mirror fires invalid-status identically.
cat >"$proj_dir/archive/HDR-1-20260615-1200-shape.md" <<'HDREOF'
# Task: Headershape

**Created:** 2026-06-15 12:00
**Status:** Completed
**Priority:** Medium
**Progress:** 100%
**Owner:**
**Updated:** 2026-06-15

## Table of Contents

- Objective

## Objective

Header-shape fixture objective.

## Success Criteria

- [x] all done

## Work Log

### 2026-06-15 12:00: worker: finished

body

## Execution Log

- 2026-06-15 12:00 - created
HDREOF
assert_contains "a malformed header stamp alone fires the advisory pointer on an archived terminal file" "$(t show --dir "$proj_dir" HDR-1-20260615-1200-shape.md --project)" "advisory findings present on this file"
cat >"$proj_dir/archive/HDR-2-20260615-1200-trailspace.md" <<'HDREOF'
# Task: Headertrailspace

**Created:** 2026-06-15 12:00
**Status:** Completed
**Priority:** Medium
**Progress:** 100%
**Owner:**
**Updated:** 2026-06-15 12:00 

## Table of Contents

- Objective

## Objective

Trailing-space fixture objective.

## Success Criteria

- [x] all done

## Work Log

### 2026-06-15 12:00: worker: finished

body

## Execution Log

- 2026-06-15 12:00 - created
HDREOF
proj_hdr_cr=$'\r'
cat >"$proj_dir/archive/HDR-3-20260615-1200-trailcr.md" <<HDREOF
# Task: Headertrailcr

**Created:** 2026-06-15 12:00
**Status:** Completed
**Priority:** Medium
**Progress:** 100%${proj_hdr_cr}
**Owner:**
**Updated:** 2026-06-15 12:00

## Table of Contents

- Objective

## Objective

Trailing-CR fixture objective.

## Success Criteria

- [x] all done

## Work Log

### 2026-06-15 12:00: worker: finished

body

## Execution Log

- 2026-06-15 12:00 - created
HDREOF
cat >"$proj_dir/archive/HDR-4-20260615-1200-zerospace.md" <<'HDREOF'
# Task: Headerzerospace

**Created:** 2026-06-15 12:00
**Status:** Completed
**Priority:** Medium
**Progress:** 100%
**Owner:**
**Updated:**2026-06-15 12:00

## Table of Contents

- Objective

## Objective

Zero-space fixture objective.

## Success Criteria

- [x] all done

## Work Log

### 2026-06-15 12:00: worker: finished

body

## Execution Log

- 2026-06-15 12:00 - created
HDREOF
cat >"$proj_dir/archive/HDR-5-20260615-1200-emptyval.md" <<'HDREOF'
# Task: Headeremptyval

**Created:** 2026-06-15 12:00
**Status:** Completed
**Priority:** Medium
**Progress:** 100%
**Owner:**
**Updated:** 2026-06-15 12:00
**Latest Update:**

## Table of Contents

- Objective

## Objective

Empty-value fixture objective.

## Success Criteria

- [x] all done

## Work Log

### 2026-06-15 12:00: worker: finished

body

## Execution Log

- 2026-06-15 12:00 - created
HDREOF
cat >"$proj_dir/archive/HDR-6-20260615-1200-dupstatus.md" <<'HDREOF'
# Task: Headerdupstatus

**Created:** 2026-06-15 12:00
**Status:** Completed
**Status:** In Progress
**Priority:** Medium
**Progress:** 100%
**Owner:**
**Updated:** 2026-06-15 12:00

## Table of Contents

- Objective

## Objective

Duplicate-Status fixture objective.

## Success Criteria

- [x] all done

## Work Log

### 2026-06-15 12:00: worker: finished

body

## Execution Log

- 2026-06-15 12:00 - created
HDREOF
cat >"$proj_dir/archive/HDR-7-20260615-1200-dashstatus.md" <<'HDREOF'
# Task: Headerdashstatus

**Created:** 2026-06-15 12:00
**Status:** -
**Priority:** Medium
**Progress:** 100%
**Owner:**
**Updated:** 2026-06-15 12:00

## Table of Contents

- Objective

## Objective

Literal-dash archived fixture objective.

## Success Criteria

- [x] all done

## Work Log

### 2026-06-15 12:00: worker: finished

body

## Execution Log

- 2026-06-15 12:00 - created
HDREOF
cat >"$proj_dir/current/HDR-8-20260615-1200-dashopen.md" <<'HDREOF'
# Task: Headerdashopen

**Created:** 2026-06-15 12:00
**Status:** -
**Priority:** Medium
**Progress:** 0%
**Owner:**
**Updated:** 2026-06-15 12:00

## Table of Contents

- Objective

## Objective

Literal-dash open fixture objective.

## Success Criteria

- [ ] dash open

## Work Log

### 2026-06-15 12:00: worker: created

body

## Execution Log

- 2026-06-15 12:00 - created
HDREOF
proj_hdr_ws=$'   '
cat >"$proj_dir/archive/HDR-9-20260615-1200-reasontrim.md" <<HDREOF
# Task: Headerreasontrim

**Created:** 2026-06-15 12:00
**Status:** Cancelled
**Status Reason:**${proj_hdr_ws}
**Priority:** Medium
**Progress:** 100%
**Owner:**
**Updated:** 2026-06-15 12:00

## Table of Contents

- Objective

## Objective

Reason-trim fixture objective.

## Success Criteria

- [x] all done

## Work Log

### 2026-06-15 12:00: worker: finished

body

## Execution Log

- 2026-06-15 12:00 - created
HDREOF
cat >"$proj_dir/archive/HDR-10-20260615-1200-emptystatus.md" <<'HDREOF'
# Task: Headeremptystatus

**Created:** 2026-06-15 12:00
**Status:**
**Priority:** Medium
**Progress:** 100%
**Owner:**
**Updated:** 2026-06-15 12:00

## Table of Contents

- Objective

## Objective

Empty-Status archived fixture objective.

## Success Criteria

- [x] all done

## Work Log

### 2026-06-15 12:00: worker: finished

body

## Execution Log

- 2026-06-15 12:00 - created
HDREOF
cat >"$proj_dir/current/HDR-11-20260615-1200-emptyopen.md" <<'HDREOF'
# Task: Headeremptyopen

**Created:** 2026-06-15 12:00
**Status:**
**Priority:** Medium
**Progress:** 0%
**Owner:**
**Updated:** 2026-06-15 12:00

## Table of Contents

- Objective

## Objective

Empty-Status open fixture objective.

## Success Criteria

- [ ] empty open

## Work Log

### 2026-06-15 12:00: worker: created

body

## Execution Log

- 2026-06-15 12:00 - created
HDREOF
cat >"$proj_dir/archive/HDR-12-20260615-1200-wsonlystatus.md" <<HDREOF
# Task: Headerwsonlystatus

**Created:** 2026-06-15 12:00
**Status:**${proj_hdr_ws}
**Priority:** Medium
**Progress:** 100%
**Owner:**
**Updated:** 2026-06-15 12:00

## Table of Contents

- Objective

## Objective

Whitespace-only-Status archived fixture objective.

## Success Criteria

- [x] all done

## Work Log

### 2026-06-15 12:00: worker: finished

body

## Execution Log

- 2026-06-15 12:00 - created
HDREOF
proj_lint_stream="$(t lint --dir "$proj_dir" --verbose 2>/dev/null || true)"
assert_contains "an archived literal-dash Status fires the vocabulary advisory on the lint stream" \
	"$proj_lint_stream" \
	"ADVISORY archive/HDR-7-20260615-1200-dashstatus.md: header Status not a CLI-recognized value: '-'"
assert_contains "an open literal-dash Status fires the hard vocabulary finding the exit gate consumes" \
	"$proj_lint_stream" \
	"HARD current/HDR-8-20260615-1200-dashopen.md: header Status not a CLI-recognized value: '-'"
assert_contains "an archived Cancelled with a whitespace-only Status Reason fires the advisory pointer" \
	"$(t show --dir "$proj_dir" HDR-9-20260615-1200-reasontrim.md --project)" \
	"advisory findings present on this file"
assert_eq "the sole advisory on the whitespace-only Status Reason is the reason lane" \
	"ADVISORY archive/HDR-9-20260615-1200-reasontrim.md: Status Cancelled requires a Status Reason (the header contract ties it to Blocked/Cancelled)" \
	"$(printf '%s\n' "$proj_lint_stream" | grep -E '^ADVISORY archive/HDR-9-20260615-1200-reasontrim\.md: ' || true)"
assert_contains "an archived empty Status value fires the vocabulary advisory on the lint stream" \
	"$proj_lint_stream" \
	"ADVISORY archive/HDR-10-20260615-1200-emptystatus.md: header Status not a CLI-recognized value: '-'"
assert_contains "an open empty Status value fires the hard vocabulary finding the exit gate consumes" \
	"$proj_lint_stream" \
	"HARD current/HDR-11-20260615-1200-emptyopen.md: header Status not a CLI-recognized value: '-'"
assert_contains "a whitespace-only Status value folds into the empty case and travels the identical sentinel route on the lint stream" \
	"$proj_lint_stream" \
	"ADVISORY archive/HDR-12-20260615-1200-wsonlystatus.md: header Status not a CLI-recognized value: '-'"
assert_contains "an archived empty Status value fires the advisory pointer on the mirror" \
	"$(t show --dir "$proj_dir" HDR-10-20260615-1200-emptystatus.md --project)" \
	"advisory findings present on this file"
for proj_x_file in "$proj_dir"/current/*.md "$proj_dir"/archive/*.md; do
	proj_x_rel="${proj_x_file#"$proj_dir"/}"
	proj_x_pat="${proj_x_rel//./\.}"
	proj_x_lint="$(printf '%s\n' "$proj_lint_stream" \
		| grep -E "^ADVISORY (${proj_x_pat}|${proj_x_pat}.claim): " \
		| grep -vcF -e 'dead report link' -e 'is unreachable from' || true)"
	(( proj_x_lint > 0 )) && proj_x_lint=1
	proj_x_ptr="$(t show --dir "$proj_dir" "${proj_x_file##*/}" --project --json \
		| python3 -c 'import json,sys; print(1 if json.load(sys.stdin)["advisory_findings"] else 0)')"
	assert_eq "the advisory mirror agrees with the lint classifier ($proj_x_rel)" "$proj_x_lint" "$proj_x_ptr"
done

section "doctor: grandfathering pins a legacy-shaped board at zero"
# Dedicated fixture board carrying every grandfathered shape the live board
# probe recorded (archived dup IDs, all-archived cycles, Ready-file future
# children, archived claim sidecars, archived dead links) plus healthy live
# shapes, so the doctor pins at zero before any live problem is introduced.
doc_dir="$ROOT/doc/.tasks"
t init --dir "$doc_dir" >/dev/null
mkdir -p "$doc_dir/archive"
cat >"$doc_dir/current/CY-1-20260615-1200-cycle-a.md" <<'EOF'
# Task: Cycle A

**Created:** 2026-06-15 12:00
**Status:** In Progress
**Priority:** Medium
**Progress:** 10%
**Owner:**
**Updated:** 2026-06-15 12:00

## Objective

cycle a body

## Dependencies

- CY-2

## Work Log

## Execution Log
EOF
cat >"$doc_dir/current/CY-2-20260615-1200-cycle-b.md" <<'EOF'
# Task: Cycle B

**Created:** 2026-06-15 12:00
**Status:** Ready
**Priority:** Medium
**Progress:** 0%
**Owner:**
**Updated:** 2026-06-15 12:00

## Objective

cycle b body

## Dependencies

- CY-1

## Work Log

## Execution Log
EOF
cat >"$doc_dir/current/DEP-1-20260615-1200-missing-dep.md" <<'EOF'
# Task: Missing Dep

**Created:** 2026-06-15 12:00
**Status:** In Progress
**Priority:** Medium
**Progress:** 10%
**Owner:**
**Updated:** 2026-06-15 12:00

## Objective

dep body

## Dependencies

- GHOST-9

## Work Log

## Execution Log
EOF
cat >"$doc_dir/current/FUT-1-20260615-1200-future-child.md" <<'EOF'
# Task: Future Child

**Created:** 2026-06-15 12:00
**Status:** Ready
**Priority:** Medium
**Progress:** 0%
**Owner:**
**Updated:** 2026-06-15 12:00

## Objective

future child body

## Dependencies

- FUTURE-7

## Work Log

## Execution Log
EOF
cat >"$doc_dir/current/REASON-1-20260615-1200-no-reason.md" <<'EOF'
# Task: No Reason

**Created:** 2026-06-15 12:00
**Status:** Blocked
**Priority:** Medium
**Progress:** 10%
**Owner:**
**Updated:** 2026-06-15 12:00

## Objective

blocked without a reason body

## Work Log

## Execution Log
EOF
cat >"$doc_dir/current/REASON-2-20260615-1200-with-reason.md" <<'EOF'
# Task: With Reason

**Created:** 2026-06-15 12:00
**Status:** Blocked
**Status Reason:** waiting on an external review
**Priority:** Medium
**Progress:** 10%
**Owner:**
**Updated:** 2026-06-15 12:00

## Objective

blocked with a reason body

## Work Log

## Execution Log
EOF
cat >"$doc_dir/archive/REASON-3-20260615-1200-archived-no-reason.md" <<'EOF'
# Task: Archived No Reason

**Created:** 2026-06-15 09:00
**Status:** Blocked
**Priority:** Medium
**Progress:** 10%
**Owner:**
**Updated:** 2026-06-15 09:30

## Objective

archived blocked body

## Work Log

## Execution Log
EOF
cat >"$doc_dir/current/DUP-1-20260615-1200-one.md" <<'EOF'
# Task: Dup One

**Created:** 2026-06-15 12:00
**Status:** In Progress
**Priority:** Medium
**Progress:** 10%
**Owner:**
**Updated:** 2026-06-15 12:00

## Objective

dup one body

## Work Log

## Execution Log
EOF
cat >"$doc_dir/current/DUP-1-20260615-1300-two.md" <<'EOF'
# Task: Dup Two

**Created:** 2026-06-15 13:00
**Status:** Triage
**Priority:** Medium
**Progress:** 0%
**Owner:**
**Updated:** 2026-06-15 13:00

## Objective

dup two body

## Work Log

## Execution Log
EOF
cat >"$doc_dir/archive/DUP-2-20260601-0900-one.md" <<'EOF'
# Task: Archived Dup One

**Created:** 2026-06-01 09:00
**Status:** Completed
**Priority:** Medium
**Progress:** 100%
**Owner:**
**Updated:** 2026-06-01 10:00
**Completed:** 2026-06-01 10:00

## Objective

archived dup one body

## Work Log

## Execution Log
EOF
cat >"$doc_dir/archive/DUP-2-20260601-0930-two.md" <<'EOF'
# Task: Archived Dup Two

**Created:** 2026-06-01 09:30
**Status:** Completed
**Priority:** Medium
**Progress:** 100%
**Owner:**
**Updated:** 2026-06-01 10:00
**Completed:** 2026-06-01 10:00

## Objective

archived dup two body

## Work Log

## Execution Log
EOF
cat >"$doc_dir/archive/ACY-1-20260601-0900-archived-cycle-a.md" <<'EOF'
# Task: Archived Cycle A

**Created:** 2026-06-01 09:00
**Status:** Completed
**Priority:** Medium
**Progress:** 100%
**Owner:**
**Updated:** 2026-06-01 10:00
**Completed:** 2026-06-01 10:00

## Objective

archived cycle a body

## Dependencies

- ACY-2

## Work Log

## Execution Log
EOF
cat >"$doc_dir/archive/ACY-2-20260601-0930-archived-cycle-b.md" <<'EOF'
# Task: Archived Cycle B

**Created:** 2026-06-01 09:30
**Status:** Completed
**Priority:** Medium
**Progress:** 100%
**Owner:**
**Updated:** 2026-06-01 10:00
**Completed:** 2026-06-01 10:00

## Objective

archived cycle b body

## Dependencies

- ACY-1

## Work Log

## Execution Log
EOF
cat >"$doc_dir/current/LINK-1-20260615-1200-dead-link.md" <<'EOF'
# Task: Dead Link

**Created:** 2026-06-15 12:00
**Status:** Triage
**Priority:** Medium
**Progress:** 0%
**Owner:**
**Updated:** 2026-06-15 12:00

## Objective

context [report](../reports/GHOST-9-20260615-1200-x/99-missing.md) body

## Work Log

## Execution Log
EOF
cat >"$doc_dir/archive/LINK-2-20260601-0900-archived-dead-link.md" <<'EOF'
# Task: Archived Dead Link

**Created:** 2026-06-01 09:00
**Status:** Completed
**Priority:** Medium
**Progress:** 100%
**Owner:**
**Updated:** 2026-06-01 10:00
**Completed:** 2026-06-01 10:00

## Objective

context [report](../reports/GHOST-9-20260615-1200-x/99-missing.md) body

## Work Log

## Execution Log
EOF
cat >"$doc_dir/current/CLAIM-1-20260615-1200-claimed.md" <<'EOF'
# Task: Claimed

**Created:** 2026-06-15 12:00
**Status:** In Progress
**Priority:** Medium
**Progress:** 40%
**Owner:** sess-doc
**Updated:** 2026-06-15 12:00

## Objective

claimed body

## Work Log

## Execution Log
EOF
printf 'sess-doc\n' >"$doc_dir/current/CLAIM-1-20260615-1200-claimed.md.claim"
cat >"$doc_dir/current/CLAIM-2-20260615-1200-done-with-claim.md" <<'EOF'
# Task: Done With Claim

**Created:** 2026-06-15 12:00
**Status:** Completed
**Priority:** Medium
**Progress:** 100%
**Owner:** sess-doc
**Updated:** 2026-06-15 12:30
**Completed:** 2026-06-15 12:30

## Objective

done with claim body

## Work Log

## Execution Log
EOF
printf 'sess-doc\n' >"$doc_dir/current/CLAIM-2-20260615-1200-done-with-claim.md.claim"
cat >"$doc_dir/archive/CLAIM-3-20260601-0900-archived-with-claim.md" <<'EOF'
# Task: Archived With Claim

**Created:** 2026-06-01 09:00
**Status:** Completed
**Priority:** Medium
**Progress:** 100%
**Owner:**
**Updated:** 2026-06-01 10:00
**Completed:** 2026-06-01 10:00

## Objective

archived with claim body

## Work Log

## Execution Log
EOF
printf 'sess-old\n' >"$doc_dir/archive/CLAIM-3-20260601-0900-archived-with-claim.md.claim"
printf 'ghost\n' >"$doc_dir/ORPHAN-9-20260615-1200-gone.md.claim"
cat >"$doc_dir/current/broken-name.md" <<'EOF'
# Task: Broken Name

**Created:** 2026-06-15 12:00
**Status:** Triage
**Priority:** Medium
**Progress:** 0%
**Owner:**
**Updated:** 2026-06-15 12:00

## Objective

broken name body

## Work Log

## Execution Log
EOF
# Render syncs the dashboard with the fixture board, so divergence starts quiet.
t render --dir "$doc_dir" >/dev/null
doc_out="$(t doctor --dir "$doc_dir")"
doc_expected="$(printf 'DEAD_REPORT_LINK %s: dead report link (line 12): ../reports/GHOST-9-20260615-1200-x/99-missing.md\nDEP_CYCLE %s: dependency cycle: CY-1 -> CY-2 -> CY-1 (open: %s)\nDUPLICATE_ID %s: Task ID DUP-1 shared by: %s %s\nFILE_NAMING %s: file name misses the CLI convention (ID-stamp-slug.md): broken-name.md\nMISSING_DEP %s: dependency token '\''GHOST-9'\'' names no board file\nSTALE_CLAIM %s: claim sidecar with no task file\nSTALE_CLAIM %s: stale claim sidecar on Completed task\nSTATUS_REASON %s: Status Blocked requires a Status Reason (the header contract ties it to Blocked/Cancelled)\ndoctor: 8 problem(s) across 19 task files' \
	"current/LINK-1-20260615-1200-dead-link.md" \
	"current/CY-1-20260615-1200-cycle-a.md" "current/CY-1-20260615-1200-cycle-a.md" \
	"current/DUP-1-20260615-1200-one.md" \
	"current/DUP-1-20260615-1200-one.md" "current/DUP-1-20260615-1300-two.md" \
	"current/broken-name.md" \
	"current/DEP-1-20260615-1200-missing-dep.md" \
	"ORPHAN-9-20260615-1200-gone.md.claim" \
	"current/CLAIM-2-20260615-1200-done-with-claim.md.claim" \
	"current/REASON-1-20260615-1200-no-reason.md")"
assert_eq "doctor fires exactly the live-set problems" "$doc_expected" "$doc_out"
doc_rc=0; t doctor --dir "$doc_dir" >/dev/null 2>&1 || doc_rc=1
assert_eq "doctor exits 0 even with problems" "0" "$doc_rc"
assert_not_contains "doctor grandfathers the archived dup group" "$doc_out" "DUP-2"
assert_not_contains "doctor grandfathers the all-archived cycle" "$doc_out" "ACY"
assert_not_contains "doctor grandfathers the archived no-reason file" "$doc_out" "REASON-3"
assert_not_contains "doctor grandfathers the Ready future-child token" "$doc_out" "FUTURE-7"
assert_not_contains "doctor grandfathers the archived dead link" "$doc_out" "LINK-2"
assert_not_contains "doctor grandfathers the archived claim sidecar" "$doc_out" "CLAIM-3"
assert_not_contains "doctor stays quiet on the healthy claim" "$doc_out" "CLAIM-1"
assert_not_contains "doctor stays quiet on the reasoned Blocked file" "$doc_out" "REASON-2"
assert_not_contains "doctor stays quiet when a cycle token resolves" "$doc_out" "DEP-1-20260615-1200-missing-dep.md: dependency token 'CY-2'"

section "doctor: --json envelope"
doc_json="$(t doctor --dir "$doc_dir" --json)"
assert_contains "doctor --json carries the schema_version 1 marker" "$doc_json" '{"schema_version":1,"type":"doctor"'
assert_eq "doctor --json counts all twelve codes in fixed order" \
	'"counts":{"DUPLICATE_ID":1,"FILE_NAMING":1,"STATUS_REASON":1,"STALE_CLAIM":2,"MISSING_DEP":1,"DEP_CYCLE":1,"MISSING_MEMBER":0,"LINK_ASYMMETRY":0,"DEAD_REPORT_LINK":1,"DASHBOARD_DIVERGENCE":0,"PARENT_DIVERGENCE":0,"ORIGIN_UNRESOLVABLE":0}' \
	"$(printf '%s' "$doc_json" | grep -o '"counts":{[^}]*}')"
assert_not_contains "a doctor run on a board outside every store root reports no origin finding" "$doc_out" "ORIGIN_UNRESOLVABLE"
assert_eq "doctor --json pins the total" '"total":8' "$(printf '%s' "$doc_json" | grep -o '"total":[0-9]*')"
assert_contains "doctor --json records carry code, file, and detail" "$doc_json" \
	'{"code":"DEP_CYCLE","file":"current/CY-1-20260615-1200-cycle-a.md","detail":"dependency cycle: CY-1 -> CY-2 -> CY-1 (open: current/CY-1-20260615-1200-cycle-a.md)"}'
doc_json_err="$(t doctor --dir "$doc_dir" --bogus 2>&1 >/dev/null || true)"
assert_contains "doctor refuses an unknown argument with USAGE" "$doc_json_err" "(code: USAGE)"

section "doctor: --all surfaces the grandfathered findings"
doc_all="$(t doctor --dir "$doc_dir" --all)"
doc_all_expected="$(printf '%s\n%s\n%s\n%s\n%s\n%s\n%s\n%s\nGRANDFATHERED %s\nGRANDFATHERED %s\nGRANDFATHERED %s\nGRANDFATHERED %s\nGRANDFATHERED %s\nGRANDFATHERED %s\ndoctor: 8 problem(s), 6 grandfathered across 19 task files' \
	'DEAD_REPORT_LINK current/LINK-1-20260615-1200-dead-link.md: dead report link (line 12): ../reports/GHOST-9-20260615-1200-x/99-missing.md' \
	'DEP_CYCLE current/CY-1-20260615-1200-cycle-a.md: dependency cycle: CY-1 -> CY-2 -> CY-1 (open: current/CY-1-20260615-1200-cycle-a.md)' \
	'DUPLICATE_ID current/DUP-1-20260615-1200-one.md: Task ID DUP-1 shared by: current/DUP-1-20260615-1200-one.md current/DUP-1-20260615-1300-two.md' \
	'FILE_NAMING current/broken-name.md: file name misses the CLI convention (ID-stamp-slug.md): broken-name.md' \
	'MISSING_DEP current/DEP-1-20260615-1200-missing-dep.md: dependency token '\''GHOST-9'\'' names no board file' \
	'STALE_CLAIM ORPHAN-9-20260615-1200-gone.md.claim: claim sidecar with no task file' \
	'STALE_CLAIM current/CLAIM-2-20260615-1200-done-with-claim.md.claim: stale claim sidecar on Completed task' \
	'STATUS_REASON current/REASON-1-20260615-1200-no-reason.md: Status Blocked requires a Status Reason (the header contract ties it to Blocked/Cancelled)' \
	'DEAD_REPORT_LINK archive/LINK-2-20260601-0900-archived-dead-link.md: dead report link (line 13): ../reports/GHOST-9-20260615-1200-x/99-missing.md' \
	'DEP_CYCLE archive/ACY-1-20260601-0900-archived-cycle-a.md: dependency cycle: ACY-1 -> ACY-2 -> ACY-1' \
	'DUPLICATE_ID archive/DUP-2-20260601-0900-one.md: Task ID DUP-2 shared by: archive/DUP-2-20260601-0900-one.md archive/DUP-2-20260601-0930-two.md' \
	'MISSING_DEP current/FUT-1-20260615-1200-future-child.md: dependency token '\''FUTURE-7'\'' names no board file' \
	'STALE_CLAIM archive/CLAIM-3-20260601-0900-archived-with-claim.md.claim: claim sidecar on archived task' \
	'STATUS_REASON archive/REASON-3-20260615-1200-archived-no-reason.md: Status Blocked requires a Status Reason (the header contract ties it to Blocked/Cancelled)')"
assert_eq "doctor --all lists grandfathered findings under their own marker and count" "$doc_all_expected" "$doc_all"
assert_not_contains "doctor without --all stays silent on the grandfathered findings" "$doc_out" "GRANDFATHERED"
assert_not_contains "doctor --json default carries no grandfathered fields" "$doc_json" "grandfathered"
doc_all_json="$(t doctor --dir "$doc_dir" --all --json)"
assert_eq "doctor --all --json pins the grandfathered total" '"grandfathered_total":6' "$(printf '%s' "$doc_all_json" | grep -o '"grandfathered_total":[0-9]*')"
assert_contains "doctor --all --json carries the grandfathered records" "$doc_all_json" \
	'{"code":"DEP_CYCLE","file":"archive/ACY-1-20260601-0900-archived-cycle-a.md","detail":"dependency cycle: ACY-1 -> ACY-2 -> ACY-1"}'
assert_eq "doctor --all --json keeps the live totals" '"total":8' "$(printf '%s' "$doc_all_json" | grep -o '"total":[0-9]*')"
# The --all envelope extends the base object, so the same independent-parser
# gate that pins the readers' single-document shape guards it too: json.load
# refuses trailing data, which is exactly how the --all extension first
# landed outside the closing brace.
if command -v python3 >/dev/null 2>&1; then
	if printf '%s\n' "$doc_all_json" | python3 -c 'import json, sys; json.load(sys.stdin)' 2>/dev/null; then
		ok "doctor --all --json parses as one complete JSON document (python3)"
	else
		bad "doctor --all --json parses as one complete JSON document (python3)"
	fi
elif command -v jq >/dev/null 2>&1; then
	if printf '%s\n' "$doc_all_json" | jq -e . >/dev/null 2>&1; then
		ok "doctor --all --json parses as one complete JSON document (jq)"
	else
		bad "doctor --all --json parses as one complete JSON document (jq)"
	fi
else
	bad "no independent JSON parser on the host (python3 nor jq)"
fi
doc_all_rc=0; t doctor --dir "$doc_dir" --all >/dev/null 2>&1 || doc_all_rc=1
assert_eq "doctor --all keeps the always-exit-0 contract" "0" "$doc_all_rc"

section "doctor: dashboard divergence"
# The stray line is the divergence fixture: a hand write against the
# CLI-rendered (sealed) dashboard, so the fixture unseals it first; the
# render below restores the sealed mode.
chmod u+w "$doc_dir/dashboard.md"
printf '\nstray line\n' >>"$doc_dir/dashboard.md"
doc_div="$(t doctor --dir "$doc_dir")"
assert_contains "doctor reports a diverged dashboard" "$doc_div" 'DASHBOARD_DIVERGENCE dashboard.md: dashboard.md differs from the assembled board'
t render --dir "$doc_dir" >/dev/null
assert_not_contains "doctor clears the divergence after render" "$(t doctor --dir "$doc_dir")" "DASHBOARD_DIVERGENCE"
rm -f "$doc_dir/dashboard.md"
assert_contains "doctor reports a missing dashboard" "$(t doctor --dir "$doc_dir")" 'DASHBOARD_DIVERGENCE dashboard.md: dashboard.md is missing (render would create it)'
t render --dir "$doc_dir" >/dev/null

section "doctor: read-only guarantee"
doc_tree_before="$(find "$doc_dir" -type f -exec sha1sum {} \; | LC_ALL=C sort)"
t doctor --dir "$doc_dir" >/dev/null
t doctor --dir "$doc_dir" --json >/dev/null
t doctor --dir "$doc_dir" --all >/dev/null
t doctor --dir "$doc_dir" --all --json >/dev/null
doc_tree_after="$(find "$doc_dir" -type f -exec sha1sum {} \; | LC_ALL=C sort)"
assert_eq "the doctor leaves the board tree untouched" "$doc_tree_before" "$doc_tree_after"

section "doctor: the code-class count comment and usage text match the DOCTOR_CODES list"
# The header comment's count word introduces the DOCTOR_CODES list, and
# the usage text's count sentence introduces the same list's enumeration;
# the PARENT_DIVERGENCE landing grew the list to nine and left the
# comment reading eight, so the pair is pinned mechanically: each word
# parses to a number and each number equals the list's entry count in
# the same file, and the usage enumeration names every class the array
# carries.
gate_comment="$(grep -m1 'stable problem-code classes' "$TASKS_BIN")"
gate_word="$(printf '%s\n' "$gate_comment" | sed -E 's/^# Read-only board doctor: the ([a-z]+) stable problem-code classes.*/\1/')"
gate_usage="$(grep -A4 'Read-only diagnostics for the' "$TASKS_BIN" | tr '\n' ' ' | tr -s ' ')"
gate_usage_word="$(printf '%s\n' "$gate_usage" | sed -E 's/.*diagnostics for the ([a-z]+) stable problem-code classes.*/\1/')"
gate_declared="$(grep -oP 'local -a DOCTOR_CODES=\(\K[^)]*' "$TASKS_BIN" | tr ' ' '\n' | grep -c .)"
case "$gate_word" in
	one) gate_n=1 ;; two) gate_n=2 ;; three) gate_n=3 ;; four) gate_n=4 ;; five) gate_n=5 ;;
	six) gate_n=6 ;; seven) gate_n=7 ;; eight) gate_n=8 ;; nine) gate_n=9 ;; ten) gate_n=10 ;;
	eleven) gate_n=11 ;; twelve) gate_n=12 ;; *) gate_n=-1 ;;
esac
case "$gate_usage_word" in
	one) gate_un=1 ;; two) gate_un=2 ;; three) gate_un=3 ;; four) gate_un=4 ;; five) gate_un=5 ;;
	six) gate_un=6 ;; seven) gate_un=7 ;; eight) gate_un=8 ;; nine) gate_un=9 ;; ten) gate_un=10 ;;
	eleven) gate_un=11 ;; twelve) gate_un=12 ;; *) gate_un=-1 ;;
esac
assert_eq "the doctor comment's count word matches the DOCTOR_CODES entry count" "$gate_declared" "$gate_n"
assert_eq "the doctor usage text's count word matches the DOCTOR_CODES entry count" "$gate_declared" "$gate_un"
gate_codes="$(grep -oP 'local -a DOCTOR_CODES=\(\K[^)]*' "$TASKS_BIN")"
gate_missing=0
for gate_code in $gate_codes; do
	grep -qF -- "$gate_code" <<<"$gate_usage" || gate_missing=1
done
assert_eq "the usage enumeration names every class the array carries" "0" "$gate_missing"

# --- shared dependency-token scan (ORCH-4-4-3) -------------------------------

section "shared dependency-token scan: cross-consumer agreement"
# closure_gate_scan is the board's one dependency-token grammar; the
# doctor's MISSING_DEP/DEP_CYCLE passes and the frontier's graph
# derivation must consume it through the shared dependency_tokens
# projection, never a forked parser. The agreement fixture carries
# tokens on all three dedicated surfaces (## Dependencies section,
# **Dependencies:** field line, **Child tasks:** line) plus a self
# token and an unknown token, so every consumer's observable token
# set pins against the same reference records.
agr_dir="$ROOT/agr/.tasks"
t init --dir "$agr_dir" >/dev/null
mkdir -p "$agr_dir/archive"
cat >"$agr_dir/current/AG-1-20260615-1200-agreement.md" <<'EOF'
# Task: Agreement Fixture

**Created:** 2026-06-15 12:00
**Status:** Ready
**Priority:** Medium
**Progress:** 0%
**Owner:**
**Dependencies:** FRD-1
**Child tasks:** AG-2
**Updated:** 2026-06-15 12:00

## Objective

agreement body

## Dependencies

- FR-1
- GHOST-9
- AG-1

## Work Log

## Execution Log
EOF
cat >"$agr_dir/current/AG-2-20260615-1200-child.md" <<'EOF'
# Task: Agreement Child

**Created:** 2026-06-15 12:00
**Status:** Ready
**Priority:** Medium
**Progress:** 0%
**Owner:**
**Updated:** 2026-06-15 12:00

## Objective

agreement child body

## Work Log

## Execution Log
EOF
cat >"$agr_dir/current/FR-1-20260615-1200-resolved.md" <<'EOF'
# Task: Agreement Resolved

**Created:** 2026-06-15 12:00
**Status:** Ready
**Priority:** Medium
**Progress:** 0%
**Owner:**
**Updated:** 2026-06-15 12:00

## Objective

agreement resolved body

## Work Log

## Execution Log
EOF
cat >"$agr_dir/archive/FRD-1-20260615-0900-archived-dep.md" <<'EOF'
# Task: Agreement Archived Dep

**Created:** 2026-06-15 09:00
**Status:** Completed
**Priority:** Medium
**Progress:** 100%
**Owner:**
**Updated:** 2026-06-15 10:00
**Completed:** 2026-06-15 10:00

## Objective

agreement archived dep body

## Work Log

## Execution Log
EOF
t render --dir "$agr_dir" >/dev/null

agr_agree_file="$agr_dir/current/AG-1-20260615-1200-agreement.md"
agr_gate="$(
	set -euo pipefail
	source "$TASKS_BIN" help >/dev/null 2>&1
	closure_gate_scan "$agr_agree_file" | awk -F'\t' '$1 == "I" { print $2 }' | LC_ALL=C sort -u
)"
agr_shared="$(
	set -euo pipefail
	source "$TASKS_BIN" help >/dev/null 2>&1
	dependency_tokens "$agr_agree_file" | LC_ALL=C sort -u
)"
assert_eq "the gate scan's I records carry the token set from all three surfaces plus self" \
	"$(printf 'AG-1\nAG-2\nFR-1\nFRD-1\nGHOST-9')" "$agr_gate"
assert_eq "dependency_tokens yields the identical token set from the one scan" "$agr_gate" "$agr_shared"

# The doctor's observable unknown-token projection is the same set's
# unresolved members: exactly GHOST-9, grandfathered on the Ready file.
agr_doc_all="$(t doctor --dir "$agr_dir" --all)"
assert_eq "doctor projects the same scan: one grandfathered unknown token" \
	"GRANDFATHERED MISSING_DEP current/AG-1-20260615-1200-agreement.md: dependency token 'GHOST-9' names no board file" \
	"$(grep '^GRANDFATHERED MISSING_DEP' <<<"$agr_doc_all")"
assert_not_contains "doctor projects no MISSING_DEP for resolved or self tokens" "$agr_doc_all" "AG-1-20260615-1200-agreement.md: dependency token 'AG-1'"
assert_not_contains "doctor projects no MISSING_DEP for the resolved child" "$agr_doc_all" "dependency token 'AG-2'"

# The gate's behavioral consumption of the same records: the declared
# child blocks the closure while the unknown and self tokens stay inert.
agr_gate_err="$(t close --dir "$agr_dir" AG-1-20260615-1200-agreement.md 2>&1 >/dev/null || true)"
assert_contains "the gate consumes the same scan: the declared child refuses" "$agr_gate_err" "unfinished named child task(s): AG-2"
assert_eq "the gate refusal carries exactly the one child finding" "1" "$(grep -c '^  - ' <<<"$agr_gate_err")"

# --- link closure core (TASKS-15-1) ------------------------------------------

# The cross-board link feature's core: the Linked field rides the one
# closure_gate_scan (L records beside the I records, bound only before the
# Work Log heading), the tasks link verb is the sanctioned symmetric
# writer, the completion close path and the archive path refuse a linked
# member while a linked sibling is non-terminal, and close --with-linked
# closes the whole set atomically. The fixture store is a dedicated dev
# root with three slices; lk_t pins the dev-root override with no
# TASKS_DIR and no test clock (store-slice geometry, so the clock co-gate
# requires both unset there, which also keeps the set-path refusals
# direct: lk_t invocations run seam-closed).

section "link: the shared scan grammar and cross-consumer agreement"

lk_devroot="$ROOT/linkdev"
mkdir -p "$lk_devroot"
lk_t() { (cd "$lk_devroot" && env -u TASKS_DIR -u TASKS_TEST_CLOCK TASKS_DEV_ROOT="$lk_devroot" "$TASKS_BIN" "$@"); }

for lk_slice in alpha beta gamma; do lk_t init --project "$lk_slice" >/dev/null; done

# The grammar fixture: the **Linked:** field line in the header region
# binds both tokens; the same shape quoted inside a Work Log entry binds
# nothing, and a bare token (no slash) on the Linked line binds no link
# token either (the link and dependency grammars stay disjoint by
# surface and by shape).
cat >"$lk_devroot/tasks/alpha/current/LG-1-20260615-1200-grammar.md" <<'EOF'
# Task: Link Grammar Fixture

**Created:** 2026-06-15 12:00
**Status:** Triage
**Priority:** Medium
**Progress:** 0%
**Owner:**
**Linked:** beta/LB-1 gamma/LG-9
**Updated:** 2026-06-15 12:00

## Objective

grammar body

## Work Log

### 2026-06-15 13:00: probe: prose

**Linked:** beta/LB-2 delta/DX-1 LB-3

quoted field shape in a Work Log entry binds nothing

## Execution Log

- 2026-06-15 12:00 - Task file created
EOF
lk_t render --project alpha >/dev/null

lk_grammar="$lk_devroot/tasks/alpha/current/LG-1-20260615-1200-grammar.md"
lk_scan_l="$(
	set -euo pipefail
	source "$TASKS_BIN" help >/dev/null 2>&1
	closure_gate_scan "$lk_grammar" | awk -F'\t' '$1 == "L" { print $2 }' | LC_ALL=C sort -u
)"
lk_projection_l="$(
	set -euo pipefail
	source "$TASKS_BIN" help >/dev/null 2>&1
	link_tokens "$lk_grammar" | LC_ALL=C sort -u
)"
lk_scan_i="$(
	set -euo pipefail
	source "$TASKS_BIN" help >/dev/null 2>&1
	closure_gate_scan "$lk_grammar" | awk -F'\t' '$1 == "I" { print $2 }' | LC_ALL=C sort -u
)"
lk_projection_i="$(
	set -euo pipefail
	source "$TASKS_BIN" help >/dev/null 2>&1
	dependency_tokens "$lk_grammar" | LC_ALL=C sort -u
)"
assert_eq "the scan's L records carry exactly the Linked field's link tokens" \
	"$(printf 'beta/LB-1\ngamma/LG-9')" "$lk_scan_l"
assert_eq "link_tokens yields the identical token set from the one scan" "$lk_scan_l" "$lk_projection_l"
assert_eq "the dependency projection stays empty over a link-only file" "" "$lk_projection_i"
assert_eq "the scan yields no I records from a link-only file" "" "$lk_scan_i"

section "link: the verb declares the set symmetrically"

# The set members, created on three slices.
lk_la1="$(wrapped_path lk_t new --project alpha --name "Link Alpha One")"
lk_lb1="$(wrapped_path lk_t new --project beta --name "Link Beta One")"
lk_lg1="$(wrapped_path lk_t new --project gamma --name "Link Gamma One")"
lk_lb2="$(wrapped_path lk_t new --project beta --name "Link Archive Probe")"
lk_la1_id="$(id_of "$lk_la1")"; lk_lb1_id="$(id_of "$lk_lb1")"; lk_lg1_id="$(id_of "$lk_lg1")"; lk_lb2_id="$(id_of "$lk_lb2")"

# The verb writes every member's Linked field naming the other members,
# from a foreign cwd, with --project alone naming the declaring board.
( cd "$ROOT" && env -u TASKS_DIR -u TASKS_TEST_CLOCK TASKS_DEV_ROOT="$lk_devroot" \
	"$TASKS_BIN" link --project alpha "$(basename "$lk_la1")" beta/${lk_lb1_id} gamma/${lk_lg1_id} ) >/dev/null
assert_eq "the declarer's Linked field names the other members" "beta/${lk_lb1_id} gamma/${lk_lg1_id}" \
	"$(grep -oP '^\*\*Linked:\*\*\s+\K.*' "$lk_la1")"
assert_eq "a far-side member's Linked field names the set back" "alpha/${lk_la1_id} gamma/${lk_lg1_id}" \
	"$(grep -oP '^\*\*Linked:\*\*\s+\K.*' "$lk_lb1")"
assert_eq "the third member's Linked field names the set" "alpha/${lk_la1_id} beta/${lk_lb1_id}" \
	"$(grep -oP '^\*\*Linked:\*\*\s+\K.*' "$lk_lg1")"
lk_log="$(awk '/^## Work Log/{f=1} f' "$lk_la1")"
assert_contains "the declaration rides a Work Log entry on the declarer" "$lk_log" "declared the 3-member link set"
assert_contains "the far side carries its own declaration entry" \
	"$(awk '/^## Work Log/{f=1} f' "$lk_lb1")" "declared the 3-member link set"
assert_contains "the declaration refreshes Latest Update" \
	"$(grep -oP '^\*\*Latest Update:\*\*\s+\K.*' "$lk_la1")" "Link set declared"

# The refusal family: every probe refuses before any write, so the
# members' files stay byte-identical across the whole family.
lk_before="$(cat "$lk_lb1")"
lk_err="$(lk_t link --project alpha "$(basename "$lk_la1")" noslice/LB-1 </dev/null 2>&1 >/dev/null || true)"
assert_contains "unknown project refuses by name" "$lk_err" "link: unknown project: 'noslice'"
assert_contains "the refusal names the structurally enumerated projects" "$lk_err" "the store's project boards are: alpha, beta, gamma"
lk_err="$(lk_t link --project alpha "$(basename "$lk_la1")" beta/NOPE-9 </dev/null 2>&1 >/dev/null || true)"
assert_contains "unknown task ID on the named project refuses" "$lk_err" "no board file for beta/NOPE-9"
lk_err="$(lk_t link --project alpha "$(basename "$lk_la1")" alpha/${lk_la1_id} </dev/null 2>&1 >/dev/null || true)"
assert_contains "self-link refuses" "$lk_err" "refusing self-link: alpha/${lk_la1_id}"
lk_err="$(lk_t link --project alpha "$(basename "$lk_la1")" betaLB-1 </dev/null 2>&1 >/dev/null || true)"
assert_contains "a malformed token refuses naming the grammar" "$lk_err" "malformed link token: betaLB-1"
lk_err="$(lk_t link --project alpha --dir "$lk_devroot/tasks/beta" "$(basename "$lk_la1")" beta/${lk_lb1_id} </dev/null 2>&1 >/dev/null || true)"
assert_contains "the --project/--dir selector competition refuses" "$lk_err" "--project and --dir are competing board selectors"

# A terminal target, then an archived one, both refuse.
sed -i 's/^- \[ \] TODO$/- [x] TODO/' "$lk_lb2"
lk_t close --project beta "$(basename "$lk_lb2")" >/dev/null
lk_err="$(lk_t link --project alpha "$(basename "$lk_la1")" beta/${lk_lb2_id} </dev/null 2>&1 >/dev/null || true)"
assert_contains "a terminal target refuses" "$lk_err" "refusing terminal target: beta/${lk_lb2_id}"
lk_t archive --project beta "$(basename "$lk_lb2")" >/dev/null
lk_err="$(lk_t link --project alpha "$(basename "$lk_la1")" beta/${lk_lb2_id} </dev/null 2>&1 >/dev/null || true)"
assert_contains "an archived target refuses" "$lk_err" "refusing archived target: beta/${lk_lb2_id}"
assert_eq "the refusal family leaves every member byte-identical" "$lk_before" "$(cat "$lk_lb1")"

section "link: the closure gate on the completion close path"

# Ticking the declarer's criteria leaves the linked siblings refusing
# the completion close, with each blocking sibling named by project,
# file, and status.
sed -i 's/^- \[ \] TODO$/- [x] TODO/' "$lk_la1"
lk_gate_before="$(cat "$lk_la1")"
lk_gate_err="$(lk_t close --project alpha "$(basename "$lk_la1")" </dev/null 2>&1 >/dev/null || true)"
assert_contains "the solo close of a linked member refuses" "$lk_gate_err" "fails the closure gate"
assert_contains "the refusal names the link finding" "$lk_gate_err" "non-terminal linked task(s):"
assert_contains "the refusal names a blocking sibling by project, file, and status" "$lk_gate_err" \
	"beta/${lk_lb1_id} (beta/current/$(basename "$lk_lb1"), Status: Triage)"
assert_contains "the refusal names the second sibling too" "$lk_gate_err" \
	"gamma/${lk_lg1_id} (gamma/current/$(basename "$lk_lg1"), Status: Triage)"
assert_contains "the refusal offers the --force route" "$lk_gate_err" "close anyway with --force"
assert_eq "the refused closure leaves the member byte-identical" "$lk_gate_before" "$(cat "$lk_la1")"

# Unknown members and self tokens stay inert for the gate: editing the
# field (the edit channel is a sanctioned declaration input) to add a
# ghost member and the declarer's own token changes nothing the gate
# sees.
sed -i "s|^\\*\\*Linked:\\*\\* beta/${lk_lb1_id} gamma/${lk_lg1_id}\$|**Linked:** beta/${lk_lb1_id} gamma/${lk_lg1_id} ghost/NX-9 alpha/${lk_la1_id}|" "$lk_la1"
lk_gate_err="$(lk_t close --project alpha "$(basename "$lk_la1")" </dev/null 2>&1 >/dev/null || true)"
assert_contains "the gate still refuses on the real siblings after a prose field edit" "$lk_gate_err" "non-terminal linked task(s):"
assert_not_contains "an unknown member token stays inert for the gate" "$lk_gate_err" "NX-9"
assert_not_contains "a self-link token stays inert for the gate" "$lk_gate_err" "alpha/${lk_la1_id} ("

# --force overrides the link gate like every other finding, recording
# the override (with the link finding) as the Work Log anchor; the
# forced closure touches the one member only.
lk_force_out="$(lk_t close --project alpha --force "$(basename "$lk_la1")")"
assert_contains "close --force closes past the link gate" "$lk_force_out" "closed $(basename "$lk_la1")"
lk_force_log="$(awk '/^## Work Log/{f=1} f' "$lk_la1")"
assert_contains "the override is recorded in the Work Log" "$lk_force_log" "closure gate overridden (--force)"
assert_contains "the override note carries the blocking siblings" "$lk_force_log" "non-terminal linked task(s):"
assert_eq "the forced member stamps Completed" "Completed" "$(grep -oP '^\*\*Status:\*\*\s+\K.*' "$lk_la1")"
assert_eq "the forced closure leaves the siblings open" "Triage" "$(grep -oP '^\*\*Status:\*\*\s+\K.*' "$lk_lb1")"

# The cancellation bypass: close --cancelled is one task's own exit, so
# a linked member cancels past the gate; the cancelled member then
# satisfies its far side's gate as terminal.
lk_lb3="$(wrapped_path lk_t new --project beta --name "Link Cancel Probe")"
lk_lg2="$(wrapped_path lk_t new --project gamma --name "Link Cancel Far Side")"
lk_lb3_id="$(id_of "$lk_lb3")"; lk_lg2_id="$(id_of "$lk_lg2")"
lk_t link --project beta "$(basename "$lk_lb3")" gamma/${lk_lg2_id} >/dev/null
lk_t set --project beta "$(basename "$lk_lb3")" Status=Blocked "Status Reason=link probe" >/dev/null
lk_cancel_out="$(lk_t close --project beta --cancelled "$(basename "$lk_lb3")")"
assert_contains "close --cancelled bypasses the link gate" "$lk_cancel_out" "cancelled $(basename "$lk_lb3")"
assert_eq "the cancelled member stamps Cancelled" "Cancelled" "$(grep -oP '^\*\*Status:\*\*\s+\K.*' "$lk_lb3")"
sed -i 's/^- \[ \] TODO$/- [x] TODO/' "$lk_lg2"
lk_t close --project gamma "$(basename "$lk_lg2")" >/dev/null
assert_eq "a cancelled sibling satisfies the far side's gate" "Completed" \
	"$(grep -oP '^\*\*Status:\*\*\s+\K.*' "$lk_lg2")"

# The set path inherits the gate transitively: outside the test-clock
# seam the CLI refuses terminal statuses through set, so closure cannot
# bypass the close path the link gate rides (pinned, no code change).
lk_set_err="$(lk_t set --project beta "$(basename "$lk_lb1")" Status=Completed </dev/null 2>&1 >/dev/null || true)"
assert_contains "set Status=Completed stays refused for a linked member" "$lk_set_err" "must go through 'tasks close'"
lk_set_err="$(lk_t set --project beta "$(basename "$lk_lb1")" Status=Cancelled </dev/null 2>&1 >/dev/null || true)"
assert_contains "set Status=Cancelled stays refused for a linked member" "$lk_set_err" "must go through 'tasks close --cancelled'"

section "link: the archive path gate"

# The archive path runs the same terminality check ahead of its move:
# a member with open linked siblings cannot archive (no --force
# escape), and the gate admits it once the set resolves. Archived
# siblings resolve by header status.
lk_arch_err="$(lk_t archive --project alpha "$(basename "$lk_la1")" </dev/null 2>&1 >/dev/null || true)"
assert_contains "the archive path refuses a member with open linked siblings" "$lk_arch_err" "has non-terminal linked task(s):"
assert_contains "the archive refusal names the blocking sibling" "$lk_arch_err" \
	"beta/${lk_lb1_id} (beta/current/$(basename "$lk_lb1"), Status: Triage)"

# An archived Completed sibling satisfies a live member's gate (header
# status resolution): LB-2 was archived Completed above; a prose
# declaration naming it closes clean.
lk_la9="$(wrapped_path lk_t new --project alpha --name "Link Archived Resolution Probe")"
lk_la9_id="$(id_of "$lk_la9")"
sed -i 's/^- \[ \] TODO$/- [x] TODO/' "$lk_la9"
lk_t edit --project alpha "$(basename "$lk_la9")" --section Objective --append <<<"**Linked:** beta/${lk_lb2_id}" >/dev/null
lk_t close --project alpha "$(basename "$lk_la9")" >/dev/null
assert_eq "an archived Completed sibling satisfies the gate by header status" "Completed" \
	"$(grep -oP '^\*\*Status:\*\*\s+\K.*' "$lk_la9")"

# The set resolves: once every sibling is terminal the last member
# closes clean and each member archives.
sed -i 's/^- \[ \] TODO$/- [x] TODO/' "$lk_lb1"
lk_t close --project beta --force "$(basename "$lk_lb1")" >/dev/null
sed -i 's/^- \[ \] TODO$/- [x] TODO/' "$lk_lg1"
lk_t close --project gamma "$(basename "$lk_lg1")" >/dev/null
assert_eq "the last member closes clean once every sibling is terminal" "Completed" \
	"$(grep -oP '^\*\*Status:\*\*\s+\K.*' "$lk_lg1")"
lk_arch_out="$(lk_t archive --project alpha "$(basename "$lk_la1")")"
assert_eq "the archive admits the member once the set is terminal" "archived $(basename "$lk_la1")" "$lk_arch_out"
lk_arch_out="$(lk_t archive --project beta "$(basename "$lk_lb1")")"
assert_eq "archiving reads an already-archived sibling by header status" "archived $(basename "$lk_lb1")" "$lk_arch_out"
lk_arch_out="$(lk_t archive --project gamma "$(basename "$lk_lg1")")"
assert_eq "the last member archives clean" "archived $(basename "$lk_lg1")" "$lk_arch_out"

section "link: the joint close (--with-linked)"

# A three-board set with one member failing its own gate: the
# all-or-nothing precheck refuses the whole set and no member's header
# changes.
lk_ja1="$(wrapped_path lk_t new --project alpha --name "Joint Alpha")"
lk_jb1="$(wrapped_path lk_t new --project beta --name "Joint Beta")"
lk_jg1="$(wrapped_path lk_t new --project gamma --name "Joint Gamma")"
lk_ja1_id="$(id_of "$lk_ja1")"; lk_jb1_id="$(id_of "$lk_jb1")"; lk_jg1_id="$(id_of "$lk_jg1")"
lk_t link --project alpha "$(basename "$lk_ja1")" beta/${lk_jb1_id} gamma/${lk_jg1_id} >/dev/null
sed -i 's/^- \[ \] TODO$/- [x] TODO/' "$lk_ja1"
lk_ja1_before="$(cat "$lk_ja1")"; lk_jb1_before="$(cat "$lk_jb1")"; lk_jg1_before="$(cat "$lk_jg1")"
lk_joint_err="$(lk_t close --project alpha --with-linked "$(basename "$lk_ja1")" </dev/null 2>&1 >/dev/null || true)"
assert_contains "one member's failing gate refuses the whole set" "$lk_joint_err" "the joint close refuses"
assert_contains "the precheck names the failing member's project" "$lk_joint_err" "(project beta)"
assert_contains "the precheck carries the member's own finding" "$lk_joint_err" "unchecked Success Criteria boxes: 1"
assert_contains "the precheck names the all-or-nothing outcome" "$lk_joint_err" "the all-or-nothing precheck closed no member"
assert_eq "the refusing set leaves the named member untouched" "$lk_ja1_before" "$(cat "$lk_ja1")"
assert_eq "the refusing set leaves the failing member untouched" "$lk_jb1_before" "$(cat "$lk_jb1")"
assert_eq "the refusing set leaves the third member untouched" "$lk_jg1_before" "$(cat "$lk_jg1")"

# A foreign live claim on any member refuses the whole set.
TASKS_SESSION=sess-linkforeign lk_t claim --project beta "$(basename "$lk_jb1")" >/dev/null
sed -i 's/^- \[ \] TODO$/- [x] TODO/' "$lk_jb1"
sed -i 's/^- \[ \] TODO$/- [x] TODO/' "$lk_jg1"
lk_joint_err="$(lk_t close --project alpha --with-linked "$(basename "$lk_ja1")" </dev/null 2>&1 >/dev/null || true)"
assert_contains "a foreign live claim on one member refuses the whole set" "$lk_joint_err" "claimed by 'sess-linkforeign'"
assert_eq "the claim refusal still leaves every member open" "Triage" \
	"$(grep -oP '^\*\*Status:\*\*\s+\K.*' "$lk_ja1")"
TASKS_SESSION=sess-linkforeign lk_t release --project beta "$(basename "$lk_jb1")" --generation "$(gen_of "$lk_jb1")" >/dev/null

# The happy joint close: every member closes on its own board with full
# closure stamping, one outcome line per member.
lk_joint_out="$(lk_t close --project alpha --with-linked "$(basename "$lk_ja1")")"
assert_contains "the joint close returns the named member's outcome line" "$lk_joint_out" "closed $(basename "$lk_ja1")"
assert_contains "the joint close returns the beta member's outcome line" "$lk_joint_out" "closed $(basename "$lk_jb1")"
assert_contains "the joint close returns the gamma member's outcome line" "$lk_joint_out" "closed $(basename "$lk_jg1")"
assert_eq "joint close stamps Completed on the named member" "Completed" "$(grep -oP '^\*\*Status:\*\*\s+\K.*' "$lk_ja1")"
assert_eq "joint close stamps Completed on the beta member" "Completed" "$(grep -oP '^\*\*Status:\*\*\s+\K.*' "$lk_jb1")"
assert_eq "joint close stamps Completed on the gamma member" "Completed" "$(grep -oP '^\*\*Status:\*\*\s+\K.*' "$lk_jg1")"
lk_hdr="$(awk '/^## /{exit} {print}' "$lk_ja1")"
assert_contains "joint closure stamps Completed on the named member" "$lk_hdr" "**Completed:**"
assert_contains "joint closure stamps the elapsed Duration" "$lk_hdr" "**Duration:**"
assert_contains "joint closure stamps Updated" "$lk_hdr" "**Updated:**"

# The undefined flag combinations refuse: the joint close is the
# completion path, and --force/--cancelled are one-task semantics.
lk_jc2="$(wrapped_path lk_t new --project alpha --name "Joint Combo Probe")"
lk_jc2_id="$(id_of "$lk_jc2")"
lk_joint_err="$(lk_t close --project alpha --cancelled --with-linked "$(basename "$lk_jc2")" </dev/null 2>&1 >/dev/null || true)"
assert_contains "the joint close refuses --cancelled" "$lk_joint_err" "--with-linked closes the completion path only"
lk_joint_err="$(lk_t close --project alpha --force --with-linked "$(basename "$lk_jc2")" </dev/null 2>&1 >/dev/null || true)"
assert_contains "the joint close refuses --force" "$lk_joint_err" "--force overrides one task's gate"

# A member with no links: the resolved set is the member alone, so the
# joint close degenerates to the solo completion (all gates still
# apply).
lk_jx1="$(wrapped_path lk_t new --project alpha --name "Joint Set of One")"
lk_jx1_id="$(id_of "$lk_jx1")"
sed -i 's/^- \[ \] TODO$/- [x] TODO/' "$lk_jx1"
lk_joint_out="$(lk_t close --project alpha --with-linked "$(basename "$lk_jx1")")"
assert_contains "a set of one closes through the joint path" "$lk_joint_out" "closed $(basename "$lk_jx1")"

# Chains compose transitively: the set resolved from the named member
# is the symmetric connected component, so closing the head closes the
# member its edge names and the member THAT member names, while the
# solo gate reaches only its own edge (the pairwise check).
lk_ja3="$(wrapped_path lk_t new --project alpha --name "Joint Chain A")"
lk_jb9="$(wrapped_path lk_t new --project beta --name "Joint Chain B")"
lk_jg4="$(wrapped_path lk_t new --project gamma --name "Joint Chain C")"
lk_ja3_id="$(id_of "$lk_ja3")"; lk_jb9_id="$(id_of "$lk_jb9")"; lk_jg4_id="$(id_of "$lk_jg4")"
lk_t link --project alpha "$(basename "$lk_ja3")" beta/$(id_of "$lk_jb9") >/dev/null
sed -i "s|^\*\*Linked:\*\* alpha/$(id_of "$lk_ja3")$|**Linked:** alpha/$(id_of "$lk_ja3") gamma/$(id_of "$lk_jg4")|" "$lk_jb9"
sed -i 's/^- \[ \] TODO$/- [x] TODO/' "$lk_ja3" "$lk_jb9" "$lk_jg4"
lk_chain_err="$(lk_t close --project alpha "$(basename "$lk_ja3")" </dev/null 2>&1 >/dev/null || true)"
assert_contains "the solo gate on a chain head names its own edge" "$lk_chain_err" \
	"beta/${lk_jb9_id} (beta/current/$(basename "$lk_jb9"), Status: Triage)"
assert_not_contains "the solo gate does not reach the transitive member" "$lk_chain_err" "$(id_of "$lk_jg4")"
lk_chain_out="$(lk_t close --project alpha --with-linked "$(basename "$lk_ja3")")"
assert_contains "the joint close composes the chain: the head" "$lk_chain_out" "closed $(basename "$lk_ja3")"
assert_contains "the joint close composes the chain: the middle member" "$lk_chain_out" "closed $(basename "$lk_jb9")"
assert_contains "the joint close composes the chain: the far end" "$lk_chain_out" "closed $(basename "$lk_jg4")"
assert_eq "the chain's far end stamps Completed" "Completed" \
	"$(grep -oP '^\*\*Status:\*\*\s+\K.*' "$lk_jg4")"

# The slice-order lock discipline: two concurrent joint closes whose
# sets share a board (but no member, each set its own component)
# complete without deadlock (one shared helper holds every involved
# board in LC_ALL=C order, so concurrent multi-board writers serialize
# on the shared board lock instead of cycling).
lk_pa1="$(wrapped_path lk_t new --project alpha --name "Lock Race Set One A")"
lk_pb1="$(wrapped_path lk_t new --project beta --name "Lock Race Set One B")"
lk_pg1="$(wrapped_path lk_t new --project gamma --name "Lock Race Set Two G")"
lk_pb2="$(wrapped_path lk_t new --project beta --name "Lock Race Set Two B")"
lk_pa1_id="$(id_of "$lk_pa1")"; lk_pb1_id="$(id_of "$lk_pb1")"; lk_pg1_id="$(id_of "$lk_pg1")"; lk_pb2_id="$(id_of "$lk_pb2")"
lk_t link --project alpha "$(basename "$lk_pa1")" beta/${lk_pb1_id} >/dev/null
lk_t link --project gamma "$(basename "$lk_pg1")" beta/${lk_pb2_id} >/dev/null
sed -i 's/^- \[ \] TODO$/- [x] TODO/' "$lk_pa1" "$lk_pb1" "$lk_pg1" "$lk_pb2"
( lk_t close --project alpha --with-linked "$(basename "$lk_pa1")" >/dev/null 2>&1 ) &
lk_pid1=$!
( lk_t close --project gamma --with-linked "$(basename "$lk_pg1")" >/dev/null 2>&1 ) &
lk_pid2=$!
wait "$lk_pid1"; lk_rc1=$?
wait "$lk_pid2"; lk_rc2=$?
assert_eq "the first concurrent joint close completes without deadlock" "0" "$lk_rc1"
assert_eq "the second concurrent joint close completes without deadlock" "0" "$lk_rc2"
assert_eq "the first set's shared-board member closed through its own set" "Completed" \
	"$(grep -oP '^\*\*Status:\*\*\s+\K.*' "$lk_pb1")"
assert_eq "the second set's shared-board member closed through its own set" "Completed" \
	"$(grep -oP '^\*\*Status:\*\*\s+\K.*' "$lk_pb2")"

# One component raced from both ends: a single multi-target declaration
# writes the symmetric three-member clique (every member's field names
# the other two), so the two concurrent joint closes resolve the same
# set whichever member names it; they serialize on the locks and the
# loser refuses cleanly with the named member's own already-Completed
# refusal (the designed no-re-close rule; no deadlock, no member closed
# twice).
lk_ra1="$(wrapped_path lk_t new --project alpha --name "Race Same Set A")"
lk_rb1="$(wrapped_path lk_t new --project beta --name "Race Same Set B")"
lk_rg1="$(wrapped_path lk_t new --project gamma --name "Race Same Set G")"
lk_ra1_id="$(id_of "$lk_ra1")"; lk_rb1_id="$(id_of "$lk_rb1")"; lk_rg1_id="$(id_of "$lk_rg1")"
lk_t link --project alpha "$(basename "$lk_ra1")" beta/${lk_rb1_id} gamma/${lk_rg1_id} >/dev/null
sed -i 's/^- \[ \] TODO$/- [x] TODO/' "$lk_ra1" "$lk_rb1" "$lk_rg1"
( lk_t close --project alpha --with-linked "$(basename "$lk_ra1")" 2>"$ROOT/race-same-1.err" >/dev/null ) &
lk_spid1=$!
( lk_t close --project gamma --with-linked "$(basename "$lk_rg1")" 2>"$ROOT/race-same-2.err" >/dev/null ) &
lk_spid2=$!
wait "$lk_spid1"; lk_src1=$?
wait "$lk_spid2"; lk_src2=$?
assert_eq "the same-set race yields exactly one successful close" "1" "$(( lk_src1 + lk_src2 ))"
if (( lk_src1 == 1 )); then
	lk_sloser_err="$(cat "$ROOT/race-same-1.err")"
else
	lk_sloser_err="$(cat "$ROOT/race-same-2.err")"
fi
assert_contains "the same-set race loser refuses as already Completed" "$lk_sloser_err" "is already Completed"
assert_eq "the same-set race closes the raced member exactly once" "Completed" \
	"$(grep -oP '^\*\*Status:\*\*\s+\K.*' "$lk_rb1")"

# The armed multi-board seam turns the board-sharing race from scheduler
# luck into a serialization proof, the way write parity proves the
# single-board shape: both joint closes carry the test-only
# TASKS_TEST_LOCK_HOLD_MS (the seam's TASKS_DIR co-gate is satisfied by
# exporting each writer's own slice beside the dev root, while the
# explicit --project pins keep the dev-root resolution), so every board
# a writer locks is held for the window and the second writer provably
# blocks on the shared beta flock. The wall clock proves the
# serialization (two serialized 600ms holds plus startup, writes, and
# renders cannot finish under 1100ms, while the lockless parallel shape
# runs both holds concurrently), and both closes exiting 0 proves the
# armed hold leaves the locks live and the verbs healthy.
lk_lh1="$(wrapped_path lk_t new --project alpha --name "Armed Lock Race A")"
lk_lh2="$(wrapped_path lk_t new --project beta --name "Armed Lock Race B")"
lk_lh3="$(wrapped_path lk_t new --project gamma --name "Armed Lock Race G")"
lk_lh4="$(wrapped_path lk_t new --project beta --name "Armed Lock Race B Two")"
lk_lh1_id="$(id_of "$lk_lh1")"; lk_lh2_id="$(id_of "$lk_lh2")"; lk_lh3_id="$(id_of "$lk_lh3")"; lk_lh4_id="$(id_of "$lk_lh4")"
lk_t link --project alpha "$(basename "$lk_lh1")" beta/${lk_lh2_id} >/dev/null
lk_t link --project gamma "$(basename "$lk_lh3")" beta/${lk_lh4_id} >/dev/null
sed -i 's/^- \[ \] TODO$/- [x] TODO/' "$lk_lh1" "$lk_lh2" "$lk_lh3" "$lk_lh4"
lk_ta() { # <slice> <hold-ms> <args...>: lk_t with the lock-hold seam armed (the TASKS_DIR co-gate satisfied by the writer's own slice; the clock stays unset so only this seam arms)
	local slice="$1" ms="$2"; shift 2
	( cd "$lk_devroot" && env -u TASKS_TEST_CLOCK TASKS_DIR="$lk_devroot/tasks/$slice" TASKS_DEV_ROOT="$lk_devroot" TASKS_TEST_LOCK_HOLD_MS="$ms" "$TASKS_BIN" "$@" )
}
lk_ah_t0="$EPOCHREALTIME"
( lk_ta alpha 600 close --project alpha --with-linked "$(basename "$lk_lh1")" >/dev/null 2>&1 ) &
lk_ah_pid1=$!
( lk_ta gamma 600 close --project gamma --with-linked "$(basename "$lk_lh3")" >/dev/null 2>&1 ) &
lk_ah_pid2=$!
wait "$lk_ah_pid1"; lk_ah_rc1=$?
wait "$lk_ah_pid2"; lk_ah_rc2=$?
lk_ah_t1="$EPOCHREALTIME"
lk_ah_ms="$(awk -v a="$lk_ah_t0" -v b="$lk_ah_t1" 'BEGIN { printf "%d", (b - a) * 1000 }')"
assert_eq "the armed first concurrent joint close completes" "0" "$lk_ah_rc1"
assert_eq "the armed second concurrent joint close completes" "0" "$lk_ah_rc2"
((lk_ah_ms >= 1100)) \
	&& ok "the armed holds serialize on the shared beta board lock (${lk_ah_ms}ms >= 1100ms)" \
	|| bad "the armed holds serialize on the shared beta board lock (${lk_ah_ms}ms < 1100ms)"
assert_eq "the armed first set's member closed through its own set" "Completed" \
	"$(grep -oP '^\*\*Status:\*\*\s+\K.*' "$lk_lh2")"
assert_eq "the armed second set's member closed through its own set" "Completed" \
	"$(grep -oP '^\*\*Status:\*\*\s+\K.*' "$lk_lh4")"

# Relinking a member declares that member's set absolutely: the second
# declaration replaces the shared member's Linked field with its new
# co-member (the plan's write-path ruling: extending a set rides the
# edit channel, and the asymmetric residue is the read-side child's
# LINK_ASYMMETRY class), leaving the far member's own field untouched.
lk_rla="$(wrapped_path lk_t new --project alpha --name "Relink Far A")"
lk_rlb="$(wrapped_path lk_t new --project beta --name "Relink Shared B")"
lk_rlg="$(wrapped_path lk_t new --project gamma --name "Relink New G")"
lk_rla_id="$(id_of "$lk_rla")"; lk_rlb_id="$(id_of "$lk_rlb")"; lk_rlg_id="$(id_of "$lk_rlg")"
lk_t link --project alpha "$(basename "$lk_rla")" beta/${lk_rlb_id} >/dev/null
lk_relink_out="$(lk_t link --project beta "$(basename "$lk_rlb")" gamma/${lk_rlg_id})"
assert_contains "the relink declares its own two-member set" "$lk_relink_out" "linked set of 2: beta/${lk_rlb_id} gamma/${lk_rlg_id}"
assert_eq "the relink replaces the shared member's Linked field" "**Linked:** gamma/${lk_rlg_id}" \
	"$(grep -oP '^\*\*Linked:\*\*.*' "$lk_rlb")"
assert_eq "the relink leaves the far member's Linked field untouched" "**Linked:** beta/${lk_rlb_id}" \
	"$(grep -oP '^\*\*Linked:\*\*.*' "$lk_rla")"

# --- link read side (TASKS-15-2) ---------------------------------------------

# The read-side rendering of the link state: the doctor's MISSING_MEMBER
# and LINK_ASYMMETRY classes, the frontier's per-task linked members with
# resolved statuses (Runnable unchanged - links gate closure, not
# starting), the bounded show projection's Linked block, and the global
# dashboard's pending-link-sets signal and view. Every surface reads the
# one closure_gate_scan grammar through its projection, so the doctor
# and frontier fixtures share a dedicated dev root (no TASKS_DIR, no
# clock, store-slice geometry) and the parent pins run in their own
# clock-pinned dev root where the add/remove round trip can prove the
# empty case byte-identical.

lkr_root="$ROOT/linkread"
mkdir -p "$lkr_root"
lkr_t() { (cd "$lkr_root" && env -u TASKS_DIR -u TASKS_TEST_CLOCK TASKS_DEV_ROOT="$lkr_root" "$TASKS_BIN" "$@"); }
for lkr_slice in alpha beta; do lkr_t init --project "$lkr_slice" >/dev/null; done
lkr_write() { # <rel-path-under-slice> <status> <linked-line-or-empty>
	local f="$1" st="$2" linked="$3"
	{
		echo "# Task: Readside"
		echo
		echo "**Created:** 2026-06-15 12:00"
		echo "**Status:** $st"
		echo "**Priority:** Medium"
		echo "**Progress:** 0%"
		echo "**Owner:**"
		[[ -n "$linked" ]] && echo "$linked"
		echo "**Updated:** 2026-06-15 12:00"
		echo
		echo "## Objective"
		echo
		echo "read-side fixture"
		echo
		echo "## Work Log"
		echo
		echo "### 2026-06-15 12:00: seed: created"
		echo
		echo "seed"
		echo
		echo "## Execution Log"
		echo
		echo "- 2026-06-15 12:00 - Task file created"
	} >"$lkr_root/tasks/$f"
}

section "link read-side: the doctor's MISSING_MEMBER and LINK_ASYMMETRY classes"

# The fixture set: one live In Progress declarer carrying a resolvable
# symmetric member plus a ghost token (MISSING_MEMBER), one Ready
# declarer with a ghost (grandfathered), one Triage declarer whose far
# side does not name back (LINK_ASYMMETRY at a lane MISSING_DEP
# grandfathers), the reverse-direction declarer on beta, one self-token
# declarer (inert), one symmetric pair (inert), and a symmetric terminal-member
# pair (the terminal member renders with its status on every read surface; it
# names back because LINK_ASYMMETRY is ungrandfathered at every lane and the
# doctor would otherwise fire on the declaration).
lkr_write alpha/current/RA-1-20260615-1200-missing-member.md "In Progress" "**Linked:** beta/RB-1 ghost/GX-9"
lkr_write beta/current/RB-1-20260615-1200-far-member.md "Triage" "**Linked:** alpha/RA-1"
lkr_write alpha/current/RA-2-20260615-1200-ready-ghost.md "Ready" "**Linked:** ghost/GY-9"
lkr_write alpha/current/RA-3-20260615-1200-asym-declarer.md "Triage" "**Linked:** beta/RB-2"
lkr_write beta/current/RB-2-20260615-1200-asym-far.md "Triage" ""
lkr_write beta/current/RB-3-20260615-1200-back-declarer.md "Triage" "**Linked:** alpha/RA-4"
lkr_write alpha/current/RA-4-20260615-1200-asym-target.md "Triage" ""
lkr_write alpha/current/RA-5-20260615-1200-self-token.md "In Progress" "**Linked:** alpha/RA-5"
lkr_write alpha/current/RA-6-20260615-1200-symmetric.md "Ready" "**Linked:** beta/RB-6"
lkr_write beta/current/RB-6-20260615-1200-symmetric-far.md "Ready" "**Linked:** alpha/RA-6"
lkr_write alpha/current/RA-7-20260615-1200-terminal-member.md "Triage" "**Linked:** beta/RB-9"
lkr_write beta/current/RB-9-20260615-1200-terminal-far.md "Cancelled" "**Linked:** alpha/RA-7"
sed -i '/^\*\*Owner:\*\*/a **Status Reason:** cancelled fixture' "$lkr_root/tasks/beta/current/RB-9-20260615-1200-terminal-far.md"
lkr_t render --project alpha >/dev/null
lkr_t render --project beta >/dev/null

lkr_doc="$(lkr_t doctor --project alpha)"
assert_contains "MISSING_MEMBER fires on live In Progress work" "$lkr_doc" \
	"MISSING_MEMBER current/RA-1-20260615-1200-missing-member.md: link token 'ghost/GX-9' names no board file"
assert_contains "LINK_ASYMMETRY fires on the declarer whose far side does not name back" "$lkr_doc" \
	"LINK_ASYMMETRY current/RA-3-20260615-1200-asym-declarer.md: link token 'beta/RB-2' does not name alpha/RA-3 back"
assert_not_contains "the Ready declarer's ghost stays out of the default view" "$lkr_doc" "RA-2"
assert_not_contains "a self-link token stays inert for the doctor" "$lkr_doc" "RA-5"
assert_not_contains "a symmetric pair stays inert for the doctor" "$lkr_doc" "RA-6"
assert_contains "the doctor counts the fixture's live findings" "$lkr_doc" "doctor: 2 problem(s) across 7 task files"
lkr_doc_all="$(lkr_t doctor --project alpha --all)"
assert_contains "the Ready declarer's ghost reports as a grandfathered finding" "$lkr_doc_all" \
	"GRANDFATHERED MISSING_MEMBER current/RA-2-20260615-1200-ready-ghost.md: link token 'ghost/GY-9' names no board file"
assert_not_contains "LINK_ASYMMETRY never grandfathering-fires" "$lkr_doc_all" "GRANDFATHERED LINK_ASYMMETRY"
lkr_doc_beta="$(lkr_t doctor --project beta)"
assert_contains "the reverse declaration fires on its own declarer" "$lkr_doc_beta" \
	"LINK_ASYMMETRY current/RB-3-20260615-1200-back-declarer.md: link token 'alpha/RA-4' does not name beta/RB-3 back"
lkr_doc_json="$(lkr_t doctor --project alpha --json)"
assert_contains "the doctor --json counts carry the MISSING_MEMBER class" "$lkr_doc_json" '"MISSING_MEMBER":1'
assert_contains "the doctor --json counts carry the LINK_ASYMMETRY class" "$lkr_doc_json" '"LINK_ASYMMETRY":1'

section "link read-side: the frontier carries link state"

lkr_fr_json="$(lkr_t frontier --project alpha --json)"
assert_contains "a linked Ready task with open siblings still reports runnable" "$lkr_fr_json" \
	'"id":"RA-6","file":"current/RA-6-20260615-1200-symmetric.md","status":"Ready","lane":"Ready","archived":false,"runnable":true,"cycle":false,"waiting_on":[],"unknown_deps":[],"linked":[{"project":"beta","id":"RB-6","status":"Ready","resolved":true}]'
assert_contains "a live declarer carries resolved and unresolved members in order" "$lkr_fr_json" \
	'"linked":[{"project":"beta","id":"RB-1","status":"Triage","resolved":true},{"project":"ghost","id":"GX-9","status":"","resolved":false}]'
assert_contains "a terminal member resolves with its header status" "$lkr_fr_json" \
	'"linked":[{"project":"beta","id":"RB-9","status":"Cancelled","resolved":true}]'
lkr_fr_edges="$(printf '%s' "$lkr_fr_json" | grep -o '"edges":\[[^]]*\]')"
assert_eq "link edges never join the dependency edge array" '"edges":[]' "$lkr_fr_edges"
lkr_fr_tokens="$(
	set -euo pipefail
	source "$TASKS_BIN" help >/dev/null 2>&1
	link_tokens "$lkr_root/tasks/alpha/current/RA-1-20260615-1200-missing-member.md" | LC_ALL=C sort -u | tr '\n' ' ' | sed 's/ $//'
)"
lkr_fr_json_tokens="$(printf '%s' "$lkr_fr_json" | python3 -c 'import json,sys; d=json.load(sys.stdin); m=[t for t in d["tasks"] if t["id"]=="RA-1"][0]["linked"]; print(" ".join(x["project"]+"/"+x["id"] for x in m))')"
assert_eq "the frontier's linked fields derive from the one scan's token set" "$lkr_fr_tokens" "$lkr_fr_json_tokens"
lkr_fr_human="$(lkr_t frontier --project alpha)"
assert_contains "the human notes carry the linked clause with resolved statuses" "$lkr_fr_human" \
	$'OPEN\tcurrent/RA-1-20260615-1200-missing-member.md\t(linked: beta/RB-1 (Triage), ghost/GX-9 (unknown))'
assert_contains "the runnable row carries its linked note unchanged by gating" "$lkr_fr_human" \
	$'RUNNABLE\tcurrent/RA-6-20260615-1200-symmetric.md\t(linked: beta/RB-6 (Ready))'

section "link read-side: the show projection's Linked block"

lkr_show="$(lkr_t show --project alpha RA-1-20260615-1200-missing-member.md --project)"
assert_contains "the projection carries the Linked block heading" "$lkr_show" "## Linked (members)"
assert_contains "the block names the resolved member with its status and board-relative file" "$lkr_show" \
	"beta/RB-1 (Status: Triage, beta/current/RB-1-20260615-1200-far-member.md)"
assert_contains "the block counts unresolvable tokens with the doctor pointer" "$lkr_show" \
	"[1 link tokens name no board file - enumeration: tasks doctor --all]"
lkr_show_term="$(lkr_t show --project alpha RA-7-20260615-1200-terminal-member.md --project)"
assert_contains "a terminal member renders with its status like any member" "$lkr_show_term" \
	"beta/RB-9 (Status: Cancelled, beta/current/RB-9-20260615-1200-terminal-far.md)"
lkr_show_clean="$(lkr_t show --project alpha RA-4-20260615-1200-asym-target.md --project)"
assert_contains "a linkless file renders the empty block marker" "$lkr_show_clean" "[no links declared]"
lkr_show_tiny="$(lkr_t show --project alpha RA-1-20260615-1200-missing-member.md --project --bytes 100)"
assert_contains "the Linked block survives the tightest ceiling like the dependencies block" "$lkr_show_tiny" "## Linked (members)"
lkr_show_json="$(lkr_t show --project alpha RA-1-20260615-1200-missing-member.md --project --json)"
assert_contains "the projection JSON carries the resolved member" "$lkr_show_json" \
	'"linked_members":[{"token":"beta/RB-1","status":"Triage","file":"beta/current/RB-1-20260615-1200-far-member.md"}]'
assert_contains "the projection JSON counts the unresolved tokens" "$lkr_show_json" '"unresolved_links":1'

section "link read-side: the parent's pending-link-sets signal and view"

# The dedicated clock-pinned dev root: three sets across three slices
# beside a plain no-link slice (the multi-slice composition), covering
# the plain symmetric set, the force-residue attention case (a Completed
# member beside its open sibling), and the ghost set (an unknown member
# keeping its set pending). The add/remove round trip proves the empty
# case byte-identical: the parent pre-link, with the sets, and after
# restoring the member files must hold the standing shape.
lkg_root="$ROOT/linkglob"
lkg_devroot="$lkg_root/dev"
lkg_store="$lkg_devroot/tasks"
lkg_t() { env -u TASKS_DIR -u TASKS_TEST_CLOCK TASKS_DEV_ROOT="$lkg_devroot" "$TASKS_BIN" "$@"; }
lkg_clock_t() { local dir="$1" clock="$2"; shift 2; env TASKS_DIR="$dir" TASKS_TEST_CLOCK="$clock" TASKS_DEV_ROOT="$lkg_devroot" "$TASKS_BIN" "$@"; }
lkg_render_t() { env -u TASKS_DIR TASKS_TEST_CLOCK="2026-06-15 12:00" TASKS_DEV_ROOT="$lkg_devroot" "$TASKS_BIN" render --global; }
lkg_read_t() { env -u TASKS_DIR TASKS_TEST_CLOCK="2026-06-15 12:00" TASKS_DEV_ROOT="$lkg_devroot" "$TASKS_BIN" dashboard --global --json; }
for lkg_slice in alpha beta delta; do mkdir -p "$lkg_store/$lkg_slice"; lkg_t init --dir "$lkg_store/$lkg_slice" >/dev/null; done
f_lkgd1="$(wrapped_path lkg_clock_t "$lkg_store/delta" "2026-06-14 09:00" new --name "Global Delta Plain")"
f_lkga1="$(wrapped_path lkg_clock_t "$lkg_store/alpha" "2026-06-14 10:00" new --name "Global Alpha Set One")"
lkg_clock_t "$lkg_store/alpha" "2026-06-14 10:00" set "$f_lkga1" Status="In Progress" >/dev/null
f_lkgb1="$(wrapped_path lkg_clock_t "$lkg_store/beta" "2026-06-14 10:30" new --name "Global Beta Set One" --status Ready)"
f_lkga2="$(wrapped_path lkg_clock_t "$lkg_store/alpha" "2026-06-14 11:00" new --name "Global Alpha Force Residue")"
f_lkgb2="$(wrapped_path lkg_clock_t "$lkg_store/beta" "2026-06-14 11:30" new --name "Global Beta Open Sibling")"
f_lkga3="$(wrapped_path lkg_clock_t "$lkg_store/alpha" "2026-06-14 12:00" new --name "Global Alpha Ghost Set")"
lkg_ga1_id="$(id_of "$f_lkga1")"; lkg_ga2_id="$(id_of "$f_lkga2")"; lkg_gb1_id="$(id_of "$f_lkgb1")"; lkg_gb2_id="$(id_of "$f_lkgb2")"
lkg_render_t >/dev/null
lkg_p0="$(cat "$lkg_store/dashboard.md")"
lkg_j0="$(lkg_read_t)"
assert_not_contains "the pre-link parent carries no pending-link-set slot" "$lkg_p0" "Pending link sets"
assert_not_contains "the pre-link JSON carries no pending_link_sets member" "$lkg_j0" "pending_link_sets"
for f in "$f_lkga1" "$f_lkgb1" "$f_lkga2" "$f_lkgb2" "$f_lkga3"; do cp "$f" "$f.lkr-save"; done
lkg_clock_t "$lkg_store/alpha" "2026-06-15 12:00" link --project alpha "$(basename "$f_lkga1")" beta/$lkg_gb1_id >/dev/null
lkg_clock_t "$lkg_store/alpha" "2026-06-15 12:00" link --project alpha "$(basename "$f_lkga2")" beta/$lkg_gb2_id >/dev/null
lkg_clock_t "$lkg_store/alpha" "2026-06-15 12:00" edit --project alpha "$(basename "$f_lkga3")" --section Objective --append <<<"**Linked:** beta/GHOST-9" >/dev/null
sed -i 's/^- \[ \] TODO$/- [x] TODO/' "$f_lkga2"
lkg_clock_t "$lkg_store/alpha" "2026-06-15 12:00" close --project alpha --force "$(basename "$f_lkga2")" >/dev/null
lkg_render_t >/dev/null
lkg_p1="$(cat "$lkg_store/dashboard.md")"
assert_contains "the pending-link-set signal row renders with the pending count" "$lkg_p1" \
	"| [Pending link sets](#pending-link-sets) | 3 |"
assert_eq "the parent's section list gains the view only under the nonzero fixture" "## Summary
## High-priority not started
## Blocked
## Stalled
## Aging
## Unowned debris
## Pending link sets
## Labels" "$(printf '%s\n' "$lkg_p1" | grep '^## ')"
lkg_sets_view="$(awk '/^## Pending link sets$/{f=1;next} f && /^## /{exit} f' "$lkg_store/dashboard.md")"
assert_contains "the view's table header carries the four columns" "$lkg_sets_view" "| Set | Project | Member | Status |"
assert_contains "the first set's alpha member row attributes its project and status" "$lkg_sets_view" \
	"| 1 | alpha | [${lkg_ga1_id}: Global Alpha Set One](alpha/current/$(basename "$f_lkga1")) | In Progress |"
assert_contains "the first set's beta member row follows in member order" "$lkg_sets_view" \
	"| 1 | beta | [${lkg_gb1_id}: Global Beta Set One](beta/current/$(basename "$f_lkgb1")) | Ready |"
assert_contains "the attention case renders the Completed member beside its open sibling" "$lkg_sets_view" \
	"| 2 | alpha | [${lkg_ga2_id}: Global Alpha Force Residue](alpha/current/$(basename "$f_lkga2")) | Completed |"
assert_contains "the attention case's open sibling renders with its own status" "$lkg_sets_view" \
	"| 2 | beta | [${lkg_gb2_id}: Global Beta Open Sibling](beta/current/$(basename "$f_lkgb2")) | Triage |"
assert_contains "the ghost token renders as an unknown-member marker" "$lkg_sets_view" \
	"| 3 | beta | beta/GHOST-9 | unknown member |"
assert_not_contains "the no-link slice's plain task stays out of the view" "$lkg_sets_view" "$(id_of "$f_lkgd1")"
lkg_j1="$(lkg_read_t)"
assert_contains "the JSON envelope gains the pending_link_sets member only when nonzero" "$lkg_j1" \
	'"pending_link_sets":{"count":3,"rows":['
assert_contains "the JSON member rows carry project attribution, status, and unknown flags" "$lkg_j1" \
	'{"set":3,"project":"beta","id":"GHOST-9","name":"beta/GHOST-9","member":"beta/GHOST-9","status":"","unknown":true}'
assert_contains "the JSON resolved rows carry the store-root member path" "$lkg_j1" \
	"{\"set\":1,\"project\":\"alpha\",\"id\":\"${lkg_ga1_id}\",\"name\":\"${lkg_ga1_id}: Global Alpha Set One\",\"member\":\"alpha/current/$(basename "$f_lkga1")\",\"status\":\"In Progress\",\"unknown\":false}"
# The restore cp writes the saved bodies back in place, so the sealed
# members unseal first; the render below re-seals them.
for f in "$f_lkga1" "$f_lkgb1" "$f_lkga2" "$f_lkgb2" "$f_lkga3"; do chmod u+w "$f"; cp "$f.lkr-save" "$f"; rm -f "$f.lkr-save"; done
lkg_render_t >/dev/null
lkg_p2="$(cat "$lkg_store/dashboard.md")"
assert_eq "the parent renders byte-identical to the standing shape once no link sets exist" "$lkg_p0" "$lkg_p2"
lkg_j2="$(lkg_read_t)"
assert_not_contains "the JSON member disappears when no pending sets remain" "$lkg_j2" "pending_link_sets"

# --- frontier (ORCH-4-4-3) ---------------------------------------------------

# The frontier fixture board: every policy clause gets its own file, so
# each pin reads as the clause it pins. Live Ready with terminal deps is
# Runnable (FR-1, FR-9's terminal-in-current dep, FR-3's archived dep,
# FR-12's Cancelled dep); live Ready behind an open dep waits (FR-2,
# FR-7, FR-13 behind the DUP-1 dup-ID pair); unknown tokens fail closed
# on active work (FR-5) and report non-blocking on Ready (FR-4);
# self-deps are ignored (FR-8); live-cycle members surface the flag
# (FRC pair, FRM-2, and the FRC-1 archived dup that inherits it by ID)
# while the all-archived cycle stays inert (ACY pair).
fr_dir="$ROOT/fr/.tasks"
t init --dir "$fr_dir" >/dev/null
mkdir -p "$fr_dir/archive"
fr_write() { # <file> <status> <progress>; FR_DEPS (newline tokens), FR_REASON, FR_COMPLETED optional
	local file="$1" st="$2" prog="$3" tok
	{
		printf '# Task: %s\n\n' "${file##*/}"
		printf '**Created:** 2026-06-15 12:00\n'
		printf '**Status:** %s\n' "$st"
		[[ -n "${FR_REASON:-}" ]] && printf '**Status Reason:** %s\n' "$FR_REASON"
		printf '**Priority:** Medium\n'
		printf '**Progress:** %s\n' "$prog"
		printf '**Owner:**\n'
		printf '**Updated:** 2026-06-15 12:00\n'
		[[ -n "${FR_COMPLETED:-}" ]] && printf '**Completed:** %s\n' "$FR_COMPLETED"
		printf '\n## Objective\n\nfixture body\n'
		if [[ -n "${FR_DEPS:-}" ]]; then
			printf '\n## Dependencies\n\n'
			while IFS= read -r tok; do
				[[ -n "$tok" ]] && printf -- '- %s\n' "$tok"
			done <<<"$FR_DEPS"
		fi
		printf '\n## Work Log\n\n## Execution Log\n'
	} >"$file"
}
fr_write "$fr_dir/current/FR-1-20260615-1200-alpha.md" Ready 0%
FR_DEPS='FR-1' fr_write "$fr_dir/current/FR-2-20260615-1200-beta.md" Ready 0%
FR_DEPS='FRD-1' fr_write "$fr_dir/current/FR-3-20260615-1200-gamma.md" Ready 0%
FR_DEPS='GHOST-9' fr_write "$fr_dir/current/FR-4-20260615-1200-delta.md" Ready 0%
FR_DEPS='GHOST-8' fr_write "$fr_dir/current/FR-5-20260615-1200-eps.md" "In Progress" 10%
fr_write "$fr_dir/current/FR-6-20260615-1200-zeta.md" "In Progress" 10%
FR_DEPS='FRC-1' fr_write "$fr_dir/current/FR-7-20260615-1200-eta.md" Ready 0%
FR_DEPS='FR-8' fr_write "$fr_dir/current/FR-8-20260615-1200-theta.md" Ready 0%
FR_DEPS='FRD-2' fr_write "$fr_dir/current/FR-9-20260615-1200-iota.md" Ready 0%
FR_DEPS='ACY-1' fr_write "$fr_dir/current/FR-10-20260615-1200-kappa.md" Ready 0%
FR_DEPS='FRM-1' fr_write "$fr_dir/current/FR-11-20260615-1200-lambda.md" Ready 0%
FR_DEPS='FRC-2' fr_write "$fr_dir/current/FRC-1-20260615-1200-cycle-a.md" Ready 0%
FR_DEPS='FRC-1' fr_write "$fr_dir/current/FRC-2-20260615-1200-cycle-b.md" Ready 0%
FR_COMPLETED='2026-06-15 10:00' fr_write "$fr_dir/current/FRD-2-20260615-1200-done.md" Completed 100%
FR_DEPS='FRM-2' FR_COMPLETED='2026-06-15 10:00' fr_write "$fr_dir/current/FRM-1-20260615-1200-mixed-a.md" Completed 100%
FR_DEPS='FRM-1' fr_write "$fr_dir/current/FRM-2-20260615-1200-mixed-b.md" Ready 0%
FR_COMPLETED='2026-06-15 10:00' fr_write "$fr_dir/archive/FRD-1-20260615-0900-archived-dep.md" Completed 100%
FR_DEPS='ACY-2' FR_COMPLETED='2026-06-01 10:00' fr_write "$fr_dir/archive/ACY-1-20260601-0900-archived-cycle-a.md" Completed 100%
FR_DEPS='ACY-1' FR_COMPLETED='2026-06-01 10:00' fr_write "$fr_dir/archive/ACY-2-20260601-0930-archived-cycle-b.md" Completed 100%
FR_DEPS='FRD-3' fr_write "$fr_dir/current/FR-12-20260615-1200-nu.md" Ready 0%
FR_DEPS='DUP-1' fr_write "$fr_dir/current/FR-13-20260615-1200-xi.md" Ready 0%
FR_REASON='superseded before start' fr_write "$fr_dir/current/FRD-3-20260615-0900-cancelled-dep.md" Cancelled 0%
fr_write "$fr_dir/current/DUP-1-20260615-1200-dup-open.md" "In Progress" 10%
FR_COMPLETED='2026-06-15 10:00' fr_write "$fr_dir/archive/DUP-1-20260615-0930-dup-done.md" Completed 100%
FR_COMPLETED='2026-06-15 10:00' fr_write "$fr_dir/archive/FRC-1-20260615-0945-archived-dup.md" Completed 100%
t render --dir "$fr_dir" >/dev/null

section "frontier: derived runnable and the graph payload"
fr_json="$(t frontier --dir "$fr_dir" --json)"
assert_contains "frontier --json carries the schema_version 1 marker" "$fr_json" '{"schema_version":1,"type":"frontier"'
assert_eq "frontier --json pins the runnable and total counts" '"runnable":9,"total":25' \
	"$(printf '%s' "$fr_json" | grep -o '"runnable":[0-9]*,"total":[0-9]*')"
assert_contains "a live Ready task with no deps is Runnable" "$fr_json" \
	'{"id":"FR-1","file":"current/FR-1-20260615-1200-alpha.md","status":"Ready","lane":"Ready","archived":false,"runnable":true,"cycle":false,"waiting_on":[],"unknown_deps":[],"linked":[],"labels":[]}'
assert_contains "a Ready task behind an open dep waits on it" "$fr_json" \
	'{"id":"FR-2","file":"current/FR-2-20260615-1200-beta.md","status":"Ready","lane":"Ready","archived":false,"runnable":false,"cycle":false,"waiting_on":["FR-1"],"unknown_deps":[],"linked":[],"labels":[]}'
assert_contains "an archived Completed dep satisfies the dependent" "$fr_json" \
	'{"id":"FR-3","file":"current/FR-3-20260615-1200-gamma.md","status":"Ready","lane":"Ready","archived":false,"runnable":true,"cycle":false,"waiting_on":[],"unknown_deps":[],"linked":[],"labels":[]}'
assert_contains "a legacy unknown dep on Ready reports without blocking" "$fr_json" \
	'{"id":"FR-4","file":"current/FR-4-20260615-1200-delta.md","status":"Ready","lane":"Ready","archived":false,"runnable":true,"cycle":false,"waiting_on":[],"unknown_deps":["GHOST-9"],"linked":[],"labels":[]}'
assert_contains "an unknown dep on active work fails closed" "$fr_json" \
	'{"id":"FR-5","file":"current/FR-5-20260615-1200-eps.md","status":"In Progress","lane":"In Progress","archived":false,"runnable":false,"cycle":false,"waiting_on":[],"unknown_deps":["GHOST-8"],"linked":[],"labels":[]}'
assert_contains "an In Progress task is never Runnable" "$fr_json" \
	'{"id":"FR-6","file":"current/FR-6-20260615-1200-zeta.md","status":"In Progress","lane":"In Progress","archived":false,"runnable":false,"cycle":false,"waiting_on":[],"unknown_deps":[],"linked":[],"labels":[]}'
assert_contains "a live-cycle member waits on its successor and carries the flag" "$fr_json" \
	'{"id":"FRC-1","file":"current/FRC-1-20260615-1200-cycle-a.md","status":"Ready","lane":"Ready","archived":false,"runnable":false,"cycle":true,"waiting_on":["FRC-2"],"unknown_deps":[],"linked":[],"labels":[]}'
assert_contains "the cycle's other member mirrors the pin" "$fr_json" \
	'{"id":"FRC-2","file":"current/FRC-2-20260615-1200-cycle-b.md","status":"Ready","lane":"Ready","archived":false,"runnable":false,"cycle":true,"waiting_on":["FRC-1"],"unknown_deps":[],"linked":[],"labels":[]}'
assert_contains "a dep on a cycle member blocks without the flag" "$fr_json" \
	'{"id":"FR-7","file":"current/FR-7-20260615-1200-eta.md","status":"Ready","lane":"Ready","archived":false,"runnable":false,"cycle":false,"waiting_on":["FRC-1"],"unknown_deps":[],"linked":[],"labels":[]}'
assert_contains "a self-dep is ignored" "$fr_json" \
	'{"id":"FR-8","file":"current/FR-8-20260615-1200-theta.md","status":"Ready","lane":"Ready","archived":false,"runnable":true,"cycle":false,"waiting_on":[],"unknown_deps":[],"linked":[],"labels":[]}'
assert_not_contains "the ignored self-dep produces no edge" "$fr_json" '"from":"FR-8"'
assert_contains "a terminal-in-current dep satisfies the dependent" "$fr_json" \
	'{"id":"FR-9","file":"current/FR-9-20260615-1200-iota.md","status":"Ready","lane":"Ready","archived":false,"runnable":true,"cycle":false,"waiting_on":[],"unknown_deps":[],"linked":[],"labels":[]}'
assert_contains "a dep into an all-archived cycle resolves inertly" "$fr_json" \
	'{"id":"FR-10","file":"current/FR-10-20260615-1200-kappa.md","status":"Ready","lane":"Ready","archived":false,"runnable":true,"cycle":false,"waiting_on":[],"unknown_deps":[],"linked":[],"labels":[]}'
assert_contains "a dep on a terminal cycle-flagged task satisfies" "$fr_json" \
	'{"id":"FR-11","file":"current/FR-11-20260615-1200-lambda.md","status":"Ready","lane":"Ready","archived":false,"runnable":true,"cycle":false,"waiting_on":[],"unknown_deps":[],"linked":[],"labels":[]}'
assert_contains "the terminal live member of the mixed cycle stays unflagged and not runnable" "$fr_json" \
	'{"id":"FRM-1","file":"current/FRM-1-20260615-1200-mixed-a.md","status":"Completed","lane":"Completed","archived":false,"runnable":false,"cycle":false,"waiting_on":["FRM-2"],"unknown_deps":[],"linked":[],"labels":[]}'
assert_contains "cycle membership surfaces without gating Runnable" "$fr_json" \
	'{"id":"FRM-2","file":"current/FRM-2-20260615-1200-mixed-b.md","status":"Ready","lane":"Ready","archived":false,"runnable":true,"cycle":true,"waiting_on":[],"unknown_deps":[],"linked":[],"labels":[]}'
assert_contains "a Cancelled dep satisfies the dependent (both terminal)" "$fr_json" \
	'{"id":"FR-12","file":"current/FR-12-20260615-1200-nu.md","status":"Ready","lane":"Ready","archived":false,"runnable":true,"cycle":false,"waiting_on":[],"unknown_deps":[],"linked":[],"labels":[]}'
assert_contains "the Cancelled dep itself lands in the Blocked/Cancelled lane" "$fr_json" \
	'{"id":"FRD-3","file":"current/FRD-3-20260615-0900-cancelled-dep.md","status":"Cancelled","lane":"Blocked/Cancelled","archived":false,"runnable":false,"cycle":false,"waiting_on":[],"unknown_deps":[],"linked":[],"labels":[]}'
assert_contains "a dep on a dup-ID group requires every member terminal" "$fr_json" \
	'{"id":"FR-13","file":"current/FR-13-20260615-1200-xi.md","status":"Ready","lane":"Ready","archived":false,"runnable":false,"cycle":false,"waiting_on":["DUP-1"],"unknown_deps":[],"linked":[],"labels":[]}'
assert_contains "an archived dup of a live cycle member inherits the cycle flag" "$fr_json" \
	'{"id":"FRC-1","file":"archive/FRC-1-20260615-0945-archived-dup.md","status":"Completed","lane":"Archive","archived":true,"runnable":false,"cycle":true,"waiting_on":[],"unknown_deps":[],"linked":[],"labels":[]}'
assert_contains "a terminal-in-current task lands in the Completed lane" "$fr_json" \
	'{"id":"FRD-2","file":"current/FRD-2-20260615-1200-done.md","status":"Completed","lane":"Completed","archived":false,"runnable":false,"cycle":false,"waiting_on":[],"unknown_deps":[],"linked":[],"labels":[]}'
assert_contains "an archived task lands in the Archive lane" "$fr_json" \
	'{"id":"FRD-1","file":"archive/FRD-1-20260615-0900-archived-dep.md","status":"Completed","lane":"Archive","archived":true,"runnable":false,"cycle":false,"waiting_on":[],"unknown_deps":[],"linked":[],"labels":[]}'
assert_contains "the all-archived cycle's members stay inert and unflagged" "$fr_json" \
	'{"id":"ACY-1","file":"archive/ACY-1-20260601-0900-archived-cycle-a.md","status":"Completed","lane":"Archive","archived":true,"runnable":false,"cycle":false,"waiting_on":[],"unknown_deps":[],"linked":[],"labels":[]}'
assert_contains "the graph carries the fourteen dep edges in order" "$fr_json" \
	'"edges":[{"from":"ACY-1","to":"ACY-2"},{"from":"ACY-2","to":"ACY-1"},{"from":"FR-10","to":"ACY-1"},{"from":"FR-11","to":"FRM-1"},{"from":"FR-12","to":"FRD-3"},{"from":"FR-13","to":"DUP-1"},{"from":"FR-2","to":"FR-1"},{"from":"FR-3","to":"FRD-1"},{"from":"FR-7","to":"FRC-1"},{"from":"FR-9","to":"FRD-2"},{"from":"FRC-1","to":"FRC-2"},{"from":"FRC-2","to":"FRC-1"},{"from":"FRM-1","to":"FRM-2"},{"from":"FRM-2","to":"FRM-1"}]'
assert_eq "tasks ride the board-tree byte order" \
	"$(printf 'ACY-1\nACY-2\nDUP-1\nFRC-1\nFRD-1\nDUP-1\nFR-1\nFR-10\nFR-11\nFR-12\nFR-13\nFR-2\nFR-3\nFR-4\nFR-5\nFR-6\nFR-7\nFR-8\nFR-9\nFRC-1\nFRC-2\nFRD-2\nFRD-3\nFRM-1\nFRM-2')" \
	"$(printf '%s' "$fr_json" | grep -o '"id":"[^"]*"' | sed 's/"id":"//; s/"$//')"

if command -v python3 >/dev/null 2>&1; then
	if printf '%s\n' "$fr_json" | python3 -c 'import json, sys; json.load(sys.stdin)' 2>/dev/null; then
		ok "frontier --json parses as one complete JSON document (python3)"
	else
		bad "frontier --json parses as one complete JSON document (python3)"
	fi
elif command -v jq >/dev/null 2>&1; then
	if printf '%s\n' "$fr_json" | jq empty 2>/dev/null; then
		ok "frontier --json parses as one complete JSON document (jq)"
	else
		bad "frontier --json parses as one complete JSON document (jq)"
	fi
else
	bad "no independent JSON parser on the host (python3 nor jq)"
fi

section "frontier: edge mirror against the doctor's successor map"
# The direct mirror the exact-output pins left implicit: the doctor's
# pass-3 successor map (own ID -> resolved dependency token over the
# shared dependency_tokens scan, self-deps skipped, ID-less files
# emitting no edges) rebuilt on this adversarial board through the same
# shared primitives cmd_doctor calls, then compared edge-for-edge with
# the frontier's emitted graph, so a grammar edit cannot move one
# consumer's edges without moving the other's.
fr_doctor_map="$(
	set -euo pipefail
	source "$TASKS_BIN" help >/dev/null 2>&1
	declare -A fr_id_rels=() fr_succ=()
	declare -a fr_files=() fr_sorted=() fr_toks=()
	board_files "$fr_dir" fr_files
	mapfile -t fr_sorted < <(printf '%s\n' "${fr_files[@]}" | LC_ALL=C sort)
	for fr_rel in "${fr_sorted[@]}"; do
		fr_id="$(task_id_of_basename "${fr_rel##*/}")"
		[[ -n "$fr_id" ]] && fr_id_rels["$fr_id"]+="$fr_rel "
	done
	for fr_rel in "${fr_sorted[@]}"; do
		fr_own="$(task_id_of_basename "${fr_rel##*/}")"
		mapfile -t fr_toks < <(dependency_tokens "$fr_dir/$fr_rel")
		((${#fr_toks[@]} > 0)) || continue
		mapfile -t fr_toks < <(printf '%s\n' "${fr_toks[@]}" | LC_ALL=C sort -u)
		for fr_tok in "${fr_toks[@]}"; do
			if [[ "$fr_tok" != "$fr_own" && -n "$fr_own" && -n "${fr_id_rels[$fr_tok]+x}" ]]; then
				fr_succ["$fr_own"]+="$fr_tok "
			fi
		done
	done
	for fr_own in "${!fr_succ[@]}"; do
		for fr_tok in ${fr_succ[$fr_own]}; do printf '%s\t%s\n' "$fr_own" "$fr_tok"; done
	done | LC_ALL=C sort -u
)"
fr_json_edges="$(printf '%s' "$fr_json" | grep -o '"from":"[^"]*","to":"[^"]*"' | sed 's/"from":"\([^"]*\)","to":"\([^"]*\)"/\1\t\2/' | LC_ALL=C sort -u)"
assert_eq "the frontier's emitted edges mirror the doctor's successor map exactly" \
	"$fr_doctor_map" "$fr_json_edges"

section "frontier: human view and the doctor's fail-closed arm"

fr_human_expected="$(printf '%b\n' \
	'RUNNABLE\tcurrent/FR-1-20260615-1200-alpha.md' \
	'RUNNABLE\tcurrent/FR-10-20260615-1200-kappa.md' \
	'RUNNABLE\tcurrent/FR-11-20260615-1200-lambda.md' \
	'RUNNABLE\tcurrent/FR-12-20260615-1200-nu.md' \
	'RUNNABLE\tcurrent/FR-3-20260615-1200-gamma.md' \
	'RUNNABLE\tcurrent/FR-4-20260615-1200-delta.md\t(unknown: GHOST-9)' \
	'RUNNABLE\tcurrent/FR-8-20260615-1200-theta.md' \
	'RUNNABLE\tcurrent/FR-9-20260615-1200-iota.md' \
	'RUNNABLE\tcurrent/FRM-2-20260615-1200-mixed-b.md\t(cycle)' \
	'OPEN\tcurrent/DUP-1-20260615-1200-dup-open.md' \
	'OPEN\tcurrent/FR-13-20260615-1200-xi.md\t(waiting: DUP-1)' \
	'OPEN\tcurrent/FR-2-20260615-1200-beta.md\t(waiting: FR-1)' \
	'OPEN\tcurrent/FR-5-20260615-1200-eps.md\t(unknown: GHOST-8)' \
	'OPEN\tcurrent/FR-6-20260615-1200-zeta.md' \
	'OPEN\tcurrent/FR-7-20260615-1200-eta.md\t(waiting: FRC-1)' \
	'OPEN\tcurrent/FRC-1-20260615-1200-cycle-a.md\t(waiting: FRC-2; cycle)' \
	'OPEN\tcurrent/FRC-2-20260615-1200-cycle-b.md\t(waiting: FRC-1; cycle)' \
	'frontier: 9 runnable of 25 task(s), 8 done, 14 edge(s)')"
assert_eq "the human view groups RUNNABLE rows first with their notes" \
	"$fr_human_expected" "$(t frontier --dir "$fr_dir")"
fr_doc="$(t doctor --dir "$fr_dir")"
# The dup-ID fixtures surface their doctor finding by design: a group
# with a live member is exactly the DUPLICATE_ID contract, so the
# default output grows from the 3 dependency problems to these 5.
fr_doc_expected="$(printf '%s\n%s\n%s\n%s\n%s\n%s' \
	'DEP_CYCLE current/FRC-1-20260615-1200-cycle-a.md: dependency cycle: FRC-1 -> FRC-2 -> FRC-1 (open: current/FRC-1-20260615-1200-cycle-a.md)' \
	'DEP_CYCLE current/FRM-2-20260615-1200-mixed-b.md: dependency cycle: FRM-1 -> FRM-2 -> FRM-1 (open: current/FRM-2-20260615-1200-mixed-b.md)' \
	'DUPLICATE_ID current/DUP-1-20260615-1200-dup-open.md: Task ID DUP-1 shared by: archive/DUP-1-20260615-0930-dup-done.md current/DUP-1-20260615-1200-dup-open.md' \
	'DUPLICATE_ID current/FRC-1-20260615-1200-cycle-a.md: Task ID FRC-1 shared by: archive/FRC-1-20260615-0945-archived-dup.md current/FRC-1-20260615-1200-cycle-a.md' \
	'MISSING_DEP current/FR-5-20260615-1200-eps.md: dependency token '\''GHOST-8'\'' names no board file' \
	'doctor: 5 problem(s) across 25 task files')"
assert_eq "the doctor's default output stays exactly the live problems" "$fr_doc_expected" "$fr_doc"
fr_doc_all="$(t doctor --dir "$fr_dir" --all)"
assert_contains "the Ready unknown token reports as a grandfathered doctor finding" "$fr_doc_all" \
	"GRANDFATHERED MISSING_DEP current/FR-4-20260615-1200-delta.md: dependency token 'GHOST-9' names no board file"

section "frontier: errors, empty board, read-only guarantee"
fr_usage_err="$(t frontier --dir "$fr_dir" --bogus 2>&1 >/dev/null || true)"
assert_contains "frontier refuses an unknown argument with USAGE" "$fr_usage_err" "(code: USAGE)"
fr_arg_err="$(t frontier extra 2>&1 >/dev/null || true)"
assert_contains "frontier refuses a positional argument with USAGE" "$fr_arg_err" "(code: USAGE)"
fr_dir_err="$(t frontier --dir 2>&1 >/dev/null || true)"
assert_contains "frontier refuses a valueless --dir with USAGE" "$fr_dir_err" "(code: USAGE)"
fr_nb_err="$(t frontier --dir "$ROOT/no-such-frontier-board" 2>&1 >/dev/null || true)"
assert_contains "frontier on a missing board carries NO_BOARD" "$fr_nb_err" "(code: NO_BOARD)"
fr_empty_dir="$ROOT/fr-empty/.tasks"
t init --dir "$fr_empty_dir" >/dev/null
assert_eq "frontier on an empty board prints the empty payload" \
	'{"schema_version":1,"type":"frontier","runnable":0,"total":0,"tasks":[],"edges":[]}' \
	"$(t frontier --dir "$fr_empty_dir" --json)"
assert_eq "frontier on an empty board prints the empty summary" \
	"frontier: 0 runnable of 0 task(s), 0 done, 0 edge(s)" \
	"$(t frontier --dir "$fr_empty_dir")"
fr_tree_before="$(find "$fr_dir" -type f -exec sha1sum {} \; | LC_ALL=C sort)"
t frontier --dir "$fr_dir" >/dev/null
t frontier --dir "$fr_dir" --json >/dev/null
fr_tree_after="$(find "$fr_dir" -type f -exec sha1sum {} \; | LC_ALL=C sort)"
assert_eq "the frontier leaves the board tree untouched" "$fr_tree_before" "$fr_tree_after"

section "frontier: an ID-less file keeps its graph data and never kills the command"
# Legacy board shape: a file whose basename yields no Task ID carries
# dependency tokens and rides the frontier like any other file. It keeps
# its graph data (waiting_on, but never an edge, since an edge needs a
# source ID) and never reports runnable, and the command must stay rc 0:
# the fired-cycle lookup keyed on the empty ID used to abort the whole
# command with a bad array subscript.
fr_noid_dir="$ROOT/fr-noid/.tasks"
t init --dir "$fr_noid_dir" >/dev/null
mkdir -p "$fr_noid_dir/current"
fr_write "$fr_noid_dir/current/NI-1-20260615-1200-named.md" Ready 0%
FR_DEPS='NI-1' fr_write "$fr_noid_dir/current/notaskid.md" Ready 0%
t render --dir "$fr_noid_dir" >/dev/null
fr_noid_json="$(t frontier --dir "$fr_noid_dir" --json)"
assert_contains "an ID-less file keeps waiting data without the flag" "$fr_noid_json" \
	'{"id":"","file":"current/notaskid.md","status":"Ready","lane":"Ready","archived":false,"runnable":false,"cycle":false,"waiting_on":["NI-1"],"unknown_deps":[],"linked":[],"labels":[]}'
assert_contains "the named task beside it stays plainly runnable" "$fr_noid_json" \
	'{"id":"NI-1","file":"current/NI-1-20260615-1200-named.md","status":"Ready","lane":"Ready","archived":false,"runnable":true,"cycle":false,"waiting_on":[],"unknown_deps":[],"linked":[],"labels":[]}'
assert_contains "an ID-less file's resolved dep still emits no edge" "$fr_noid_json" '"edges":[]'
fr_noid_human="$(t frontier --dir "$fr_noid_dir")"
assert_eq "the frontier stays rc 0 with the ID-less board's grouped human view" \
	"$(printf '%b\n' \
	'RUNNABLE\tcurrent/NI-1-20260615-1200-named.md' \
	'OPEN\tcurrent/notaskid.md\t(waiting: NI-1)' \
	'frontier: 1 runnable of 2 task(s), 0 done, 0 edge(s)')" \
	"$fr_noid_human"

# --- AC-06 write parity (ORCH-4-4-2) ----------------------------------------

section "write parity: every permitted mutation has an authorized CLI path"
# The AC-06 inventory walk: each permitted mutation class performs through
# its one authorized command on a scaffolded fixture, with a read-back so
# the read surface proves the landing. Lifecycle transitions (claim,
# release, close, archive) keep their dedicated commands and close the walk.
wp_dir="$ROOT/wp/.tasks"
t init --dir "$wp_dir" >/dev/null
f_wp="$(new_path --dir "$wp_dir" --name "Write Parity Fixture")"
t set --dir "$wp_dir" "$(basename "$f_wp")" Priority=High >/dev/null
assert_contains "header mutations ride tasks set" "$(grep -oP '^\*\*Priority:\*\*\s+\K.*' "$f_wp")" "High"
printf -- '- [x] landed criterion\n' | t edit --dir "$wp_dir" "$(basename "$f_wp")" --section "Success Criteria" - >/dev/null
assert_eq "criteria changes ride tasks edit and read back byte-exact" \
	"$(printf -- '- [x] landed criterion')" \
	"$(t show --dir "$wp_dir" "$(basename "$f_wp")" --section "Success Criteria")"
printf 'planning prose\n\n### Decision Log\n\nnested planner note\n' | t edit --dir "$wp_dir" "$(basename "$f_wp")" --section "Technical Approach" - >/dev/null
assert_contains "planner nested edits keep deeper headings" \
	"$(t show --dir "$wp_dir" "$(basename "$f_wp")" --section "Technical Approach")" "### Decision Log"
printf 'appended prose\n' | t edit --dir "$wp_dir" "$(basename "$f_wp")" --section "Technical Approach" --append - >/dev/null
assert_contains "cumulative appends grow the section" \
	"$(t show --dir "$wp_dir" "$(basename "$f_wp")" --section "Technical Approach")" "appended prose"
printf 'open question: does the gate accept this?\n' | t edit --dir "$wp_dir" "$(basename "$f_wp")" --section "Questions" --append - >/dev/null
printf -- '- evidence: [01-evi.md](../reports/%s/01-evi.md)\n' "$(basename "$f_wp")" | t edit --dir "$wp_dir" "$(basename "$f_wp")" --section "Evidence" --append - >/dev/null
printf 'evidence deposit\n' | t report --dir "$wp_dir" "$(basename "$f_wp")" --slug evi --digest "evidence deposit" >/dev/null
wp_order="$(grep '^## ' "$f_wp" | sed 's/^## //' | tr '\n' '|')"
assert_contains "question updates create Questions at the canonical slot" "$wp_order" "|Success Criteria|Technical Approach|Questions|Evidence|Work Log|"
assert_eq "evidence links create Evidence between Questions and Work Log" \
	"Table of Contents|Objective|Success Criteria|Technical Approach|Questions|Evidence|Work Log|Execution Log|" "$wp_order"
assert_contains "the created sections ride the versioned snapshot" \
	"$(t show --dir "$wp_dir" "$(basename "$f_wp")" --json)" '"heading":"Questions"'
assert_contains "evidence links name a real deposit" \
	"$(t show --dir "$wp_dir" "$(basename "$f_wp")" --section Evidence)" "../reports/$(basename "$f_wp")/01-evi.md"
t log --dir "$wp_dir" "$(basename "$f_wp")" "inventory walk entry" >/dev/null
assert_contains "work log entries ride tasks log" "$(t show --dir "$wp_dir" "$(basename "$f_wp")" --tail 1)" "inventory walk entry"
wp_lint_rc=0; t lint --dir "$wp_dir" >/dev/null 2>&1 || wp_lint_rc=1
assert_eq "the fixture board stays lint-clean after the walk" "0" "$wp_lint_rc"
t close --dir "$wp_dir" "$(basename "$f_wp")" >/dev/null
t archive --dir "$wp_dir" "$(basename "$f_wp")" >/dev/null
[[ -f "$wp_dir/archive/$(basename "$f_wp")" ]] \
	&& ok "terminal transitions ride close and archive" || bad "terminal transitions ride close and archive"

section "write parity: concurrent edit --append serializes (no lost append)"
# Without a seam, whether two writers' lock windows overlap is scheduler
# luck and the assertion can pass with the lock removed whenever the
# processes serialize naturally. Both writers carry the test-only
# TASKS_TEST_LOCK_HOLD_MS seam (validated under the same TASKS_DIR co-gate
# as the clock): the second writer provably blocks on the flock, the
# round's wall clock proves the serialization (two serialized 600ms holds
# plus startup and render cannot finish under 1100ms, while the lockless
# parallel shape runs both holds concurrently around 800ms and a red
# scratch run of exactly that shape lost an update outright), and the
# no-lost-update assertion rides on a race that actually ran.
f_wpc="$(new_path --dir "$wp_dir" --name "Append Concurrency Fixture")"
wpdir="$(mktemp -d)"
wpfail=0
for wp_round in 1 2 3 4 5 6; do
	wp_t0="$EPOCHREALTIME"
	printf 'alpha round %s\n' "$wp_round" | TASKS_TEST_LOCK_HOLD_MS=600 t edit --dir "$wp_dir" "$(basename "$f_wpc")" --section "Risk Assessment" --append - >"$wpdir/a.out" 2>&1 &
	a_pid=$!
	printf 'beta round %s\n' "$wp_round" | TASKS_TEST_LOCK_HOLD_MS=600 t edit --dir "$wp_dir" "$(basename "$f_wpc")" --section "Risk Assessment" --append - >"$wpdir/b.out" 2>&1 &
	b_pid=$!
	wait "$a_pid"; a_code=$?
	wait "$b_pid"; b_code=$?
	wp_t1="$EPOCHREALTIME"
	wp_ms="$(awk -v a="$wp_t0" -v b="$wp_t1" 'BEGIN { printf "%d", (b - a) * 1000 }')"
	[[ "$a_code" == 0 && "$b_code" == 0 ]] || wpfail=$((wpfail + 1))
	((wp_ms >= 1100)) || wpfail=$((wpfail + 1))
	wp_sec="$(t show --dir "$wp_dir" "$(basename "$f_wpc")" --section "Risk Assessment")"
	[[ "$wp_sec" == *"alpha round $wp_round"* ]] || wpfail=$((wpfail + 1))
	[[ "$wp_sec" == *"beta round $wp_round"* ]] || wpfail=$((wpfail + 1))
	[[ "$wp_sec" == *"alpha round 1"* ]] || wpfail=$((wpfail + 1))
done
assert_eq "concurrent appends serialize under the lock-hold seam and lose no update" "0" "$wpfail"
rm -rf "$wpdir"

section "write parity: crash safety (kill inside the commit window never tears the file)"
# A fixed post-launch sleep kills during bash startup, before the staging
# write, so the interesting window (staged tmp written, mv not yet) never
# ran and the invariant's substance stayed untested. Each round arms the
# test-only TASKS_TEST_CRASH_POINT seam (same TASKS_DIR co-gate as the
# clock), which pauses the edit write path between the staged awk write
# and the committing mv, and kills only after the staged temp provably
# exists, so every round exercises the old-or-new invariant inside the
# real window.
f_wpk="$(new_path --dir "$wp_dir" --name "Crash Safety Fixture")"
printf 'baseline body\n' | t edit --dir "$wp_dir" "$(basename "$f_wpk")" --section "Testing Strategy" - >/dev/null
wpk_big="$(awk 'BEGIN { for (i = 1; i <= 3000; i++) printf "filler %d\n", i }')"
printf '%s\n' "$wpk_big" | t edit --dir "$wp_dir" "$(basename "$f_wpk")" --section "Testing Strategy" --append - >/dev/null
wpk_fail=0
for wp_round in 1 2 3 4 5 6 7 8; do
	wpk_pre="$(t show --dir "$wp_dir" "$(basename "$f_wpk")" --section "Testing Strategy")"
	find "$wp_dir/current" -name '*.md.??????' -delete
	# The binary is launched directly, not through the t wrapper: a
	# backgrounded function call forks a subshell the kill would hit
	# instead of the CLI, leaving the seam-paused process alive holding
	# the board lock and starving the next round's writer.
	printf 'marker round %s\n' "$wp_round" | TASKS_TEST_CRASH_POINT=5 "$TASKS_BIN" edit --dir "$wp_dir" "$(basename "$f_wpk")" --section "Testing Strategy" --append - >/dev/null 2>&1 &
	wpk_pid=$!
	wpk_staged=0
	for wpk_poll in $(seq 1 100); do
		[[ -n "$(find "$wp_dir/current" -name '*.md.??????' -print -quit)" ]] && { wpk_staged=1; break; }
		sleep 0.02
	done
	kill -9 "$wpk_pid" 2>/dev/null
	wait "$wpk_pid" 2>/dev/null
	((wpk_staged == 1)) || wpk_fail=$((wpk_fail + 1))
	wpk_post="$(t show --dir "$wp_dir" "$(basename "$f_wpk")" --section "Testing Strategy")"
	[[ "$wpk_post" == "$wpk_pre" \
		|| "$wpk_post" == "$wpk_pre"$'\n\n'marker\ round\ $wp_round ]] || wpk_fail=$((wpk_fail + 1))
	[[ "$(stat -c '%a' "$f_wpk")" == "400" ]] || wpk_fail=$((wpk_fail + 1))
done
assert_eq "killed appends provably enter the commit window and leave old-or-new state" "0" "$wpk_fail"
find "$wp_dir/current" -name '*.md.??????' -delete
printf 'after-crash marker\n' | t edit --dir "$wp_dir" "$(basename "$f_wpk")" --section "Testing Strategy" --append - >/dev/null
assert_contains "a normal append lands after the crash rounds" \
	"$(t show --dir "$wp_dir" "$(basename "$f_wpk")" --section "Testing Strategy")" "after-crash marker"
assert_eq "the crash rounds leave the target sealed at 0400" "400" "$(stat -c '%a' "$f_wpk")"

section "stuck: usage, read-only contract, and degradation notes ="
# The detector's v1 contract pinned here: the usage names the command, the
# four TASKS_STUCK_* seams with their defaults, and the doctor-style exit
# contract (findings never gate the exit); the scan writes nothing; missing
# layers print their degradation notes.
usage_out="$(t help)"
assert_contains "usage lists the stuck command" "$usage_out" "stuck [--dir DIR]"
for seam in TASKS_STUCK_LOGGED_EVENTS TASKS_STUCK_STALL_MINUTES TASKS_STUCK_REPEAT_IDENTICAL TASKS_STUCK_UNCHANGED_FAILURE TASKS_STUCK_H3_HORIZON_MINUTES TASKS_STUCK_TOKEN_BUDGET TASKS_STUCK_METRICS_LEDGER; do
	assert_contains "usage documents $seam" "$usage_out" "$seam"
done
assert_contains "usage documents the logged-events default" "$usage_out" "LOGGED_EVENTS=5"
assert_contains "usage documents the calibrated stall default" "$usage_out" "STALL_MINUTES=1440"
assert_contains "usage documents the token budget default" "$usage_out" "TOKEN_BUDGET=2000000"
assert_contains "usage documents the provisional horizon minutes" "$usage_out" "H3_HORIZON_MINUTES=5760"
refuse "stuck refuses unknown arguments" stuck --bogus
refuse "stuck: --logged-events requires a value" stuck --logged-events
refuse "stuck: a zero threshold is refused" stuck --logged-events 0
refuse "stuck: --token-budget requires a value" stuck --token-budget
refuse "stuck: a zero token budget is refused" stuck --token-budget 0
refuse "stuck: --h3-horizon-minutes requires a value" stuck --h3-horizon-minutes
refuse "stuck: a zero horizon is refused" stuck --h3-horizon-minutes 0
refuse "stuck: --metrics-ledger requires a value" stuck --metrics-ledger
stuck_out="$(TASKS_STUCK_STALL_MINUTES=notanumber t stuck 2>&1 >/dev/null || true)"
assert_contains "a malformed env threshold names the seam" "$stuck_out" "TASKS_STUCK_STALL_MINUTES"
stuck_out="$(TASKS_STUCK_TOKEN_BUDGET=notanumber t stuck 2>&1 >/dev/null || true)"
assert_contains "a malformed token budget names the seam" "$stuck_out" "TASKS_STUCK_TOKEN_BUDGET"
stuck_out="$(TASKS_STUCK_H3_HORIZON_MINUTES=notanumber t stuck 2>&1 >/dev/null || true)"
assert_contains "a malformed horizon names the seam" "$stuck_out" "TASKS_STUCK_H3_HORIZON_MINUTES"

# Fixture plumbing: insert raw entry text before the scaffold's Execution Log
# heading (the Work Log section's slot), consuming the entries file so reuse
# never re-inserts stale entries, and append schema-valid ledger
# records (the battery owns the sidecar and ledger formats).
worklog_insert() { # <file> <entries-file>
	local tmp
	tmp="$(mktemp)"
	awk -v entfile="$2" '
		/^## Execution Log$/ && !done {
			while ((getline line < entfile) > 0) print line
			close(entfile)
			done = 1
		}
		{ print }
	' "$1" >"$tmp" && mv "$tmp" "$1"
	: >"$2"
}
stuck_ev() { # <ts> <type> <task-rel> ["key":"value" ...]
	local ts="$1" typ="$2" rel="$3" cls="audit" f
	shift 3
	case "$typ" in claim.*) cls="recovery" ;; esac
	{ printf '{"schema_version":1,"ts":"%s","class":"%s","type":"%s","session":"sess-stuck","task":"%s"' "$ts" "$cls" "$typ" "$rel"
		for f in "$@"; do printf ',%s' "$f"; done
		printf '}\n'
	} >>"$TASKS_DIR/events.log"
}
claim_fixture() { # <file> <owner> <generation> [created-stamp]
	printf '%s\ngeneration %s\ncreated %s\n' "$2" "$3" "${4:-2026-06-15 09:00}" >"$1.claim"
	sed -i "s/^\\*\\*Owner:\\*\\*\$/**Owner:** $2/" "$1"
}
stuck_entries="$(mktemp)"

# Read-only guarantee: a full run leaves every board file byte-identical,
# dashboard included.
stuck_before="$(find "$TASKS_DIR" -type f -exec md5sum {} \; | LC_ALL=C sort)"
t stuck >/dev/null 2>&1
stuck_after="$(find "$TASKS_DIR" -type f -exec md5sum {} \; | LC_ALL=C sort)"
assert_eq "stuck leaves the board byte-identical" "$stuck_before" "$stuck_after"
stuck_out="$(t stuck 2>&1; echo "rc=$?")"
assert_contains "stuck exits 0 with or without flags" "$(grep -o 'rc=0' <<<"$stuck_out" | head -1)" "rc=0"
assert_contains "stuck prints a summary line" "$stuck_out" "task file(s) scanned"
assert_contains "stuck notes the unset telemetry seam" "$stuck_out" "telemetry layer inactive: TASKS_STUCK_METRICS_LEDGER unset"
assert_contains "the unset-seam note names H4" "$stuck_out" "tokens-without-state-change (H4) idle"
stuck_out="$(t stuck --metrics-ledger "$ROOT/no-such-ledger.jsonl" 2>&1)"
assert_contains "an absent metrics ledger degrades with a note" "$stuck_out" "missing, unreadable, empty, or not a regular file"
assert_contains "the absent-ledger note names the path" "$stuck_out" "$ROOT/no-such-ledger.jsonl"
stuck_out="$(t stuck --metrics-ledger "$ROOT" 2>&1)"
assert_contains "a directory at the metrics seam degrades with a note" "$stuck_out" "missing, unreadable, empty, or not a regular file"

section "stuck: H1 no-checkpoint-progress ="
# Positive: a claimed In Progress task churning five distinct entries inside
# the claim window (opened by its claim.acquired event) while nothing
# progress-shaped has landed since Created.
f_h1="$(new_path --name "H1 Churn Target" --status "In Progress")"
t set "$f_h1" Created="2026-06-14 09:00" Updated="2026-06-14 09:00" >/dev/null
claim_fixture "$f_h1" "worker-h1" "0123456789abcdef" "2026-06-15 08:00"
stuck_ev "2026-06-14 09:00" "claim.acquired" "${f_h1#"$TASKS_DIR/"}" '"generation":"0123456789abcdef"'
:>"$stuck_entries"
for m in 09 10 11 12 13; do
	t set "$f_h1" Updated="2026-06-14 $m:30" >/dev/null
	printf '### 2026-06-14 %s:30: worker-h1: churning pass %s\n\nstill grinding\n\n' "$m" "$m" >>"$stuck_entries"
done
worklog_insert "$f_h1" "$stuck_entries"
stuck_out="$(t stuck; echo "rc=$?")"
assert_contains "H1 flags churn without progress" "$stuck_out" "H1 ${f_h1#"$TASKS_DIR/"}: churn without progress"
assert_contains "H1 window opens at the claim.acquired event" "$stuck_out" "since 2026-06-14 09:00"
assert_contains "H1 evidence cites the churn stamps" "$stuck_out" "entries at 2026-06-14 09:30"
assert_contains "H1 names the window-open floor" "$stuck_out" "stall measured from the window open 2026-06-14 09:00"
assert_contains "the H1 positive exits 0 with findings" "$(grep -o 'rc=0' <<<"$stuck_out" | head -1)" "rc=0"
# Negative: churn above the floor but the milestone is recent (a report-link
# entry ten minutes old), the long-verify guard.
f_h1b="$(new_path --name "H1 Fresh Milestone" --status "In Progress")"
t set "$f_h1b" Created="2026-06-14 09:00" >/dev/null
claim_fixture "$f_h1b" "worker-h1b" "aaaaaaaaaaaaaaaa" "2026-06-15 08:00"
stuck_ev "2026-06-14 09:00" "claim.acquired" "${f_h1b#"$TASKS_DIR/"}" '"generation":"aaaaaaaaaaaaaaaa"'
:>"$stuck_entries"
for m in 09 10 11 12; do
	printf '### 2026-06-14 %s:30: worker-h1b: distinct churn %s\n\nstill grinding %s\n\n' "$m" "$m" "$m" >>"$stuck_entries"
done
printf '### 2026-06-15 11:50: worker-h1b: deposited a report\n\n[findings](../reports/STUCK-2-20260615-1200-h1-fresh-milestone.md/01-x.md)\n\n' >>"$stuck_entries"
worklog_insert "$f_h1b" "$stuck_entries"
stuck_out="$(t stuck)"
assert_not_contains "a recent report milestone keeps H1 quiet" "$stuck_out" "H1 ${f_h1b#"$TASKS_DIR/"}"
# Negative: a completed child dependency inside the window is progress.
f_h1c="$(new_path --name "H1 Completed Child" --status "In Progress")"
t set "$f_h1c" Created="2026-06-14 09:00" >/dev/null
claim_fixture "$f_h1c" "worker-h1c" "bbbbbbbbbbbbbbbb" "2026-06-15 08:00"
stuck_ev "2026-06-14 09:00" "claim.acquired" "${f_h1c#"$TASKS_DIR/"}" '"generation":"bbbbbbbbbbbbbbbb"'
:>"$stuck_entries"
for m in 09 10 11 12 13; do
	printf '### 2026-06-14 %s:40: worker-h1c: waiting on the child %s\n\nstill grinding %s\n\n' "$m" "$m" "$m" >>"$stuck_entries"
done
worklog_insert "$f_h1c" "$stuck_entries"
# The dependency token is the dep child's own auto-assigned flat ID:
# the child is created first, then cited.
f_dep="$(new_path --name "H1 Dep Child")"
TASKS_TEST_CLOCK="2026-06-15 11:00" t set "$(basename "$f_dep")" Status=Completed Completed="2026-06-15 11:00" >/dev/null
tmp_mk="$(mktemp)"
awk -v dep_id="$(id_of "$f_dep")" '
	/^## Work Log$/ && !done { printf "## Dependencies\n\n%s\n\n", dep_id; done = 1 }
	{ print }
' "$f_h1c" >"$tmp_mk" && mv "$tmp_mk" "$f_h1c"
stuck_out="$(t stuck)"
assert_not_contains "a completed child milestone keeps H1 quiet" "$stuck_out" "H1 ${f_h1c#"$TASKS_DIR/"}"
# Boundary: exactly five entries fires, four does not, and the threshold
# moves through both the flag and the env seam with the flag winning.
f_h1d="$(new_path --name "H1 Boundary" --status "In Progress")"
t set "$f_h1d" Created="2026-06-14 09:00" >/dev/null
claim_fixture "$f_h1d" "worker-h1d" "cccccccccccccccc" "2026-06-15 08:00"
stuck_ev "2026-06-14 09:00" "claim.acquired" "${f_h1d#"$TASKS_DIR/"}" '"generation":"cccccccccccccccc"'
:>"$stuck_entries"
for m in 09 10 11 12; do
	printf '### 2026-06-14 %s:50: worker-h1d: boundary churn %s\n\nstill grinding %s\n\n' "$m" "$m" "$m" >>"$stuck_entries"
done
worklog_insert "$f_h1d" "$stuck_entries"
stuck_out="$(t stuck)"
assert_not_contains "four churn entries stay under the H1 floor" "$stuck_out" "H1 ${f_h1d#"$TASKS_DIR/"}"
printf '### 2026-06-14 13:00: worker-h1d: boundary churn five\n\nstill grinding\n\n' >>"$stuck_entries"
worklog_insert "$f_h1d" "$stuck_entries"
stuck_out="$(t stuck --logged-events 5)"
assert_contains "the fifth churn entry crosses the H1 floor" "$stuck_out" "H1 ${f_h1d#"$TASKS_DIR/"}"
stuck_out="$(t stuck --logged-events 6)"
assert_not_contains "the flag override raises the H1 floor" "$stuck_out" "H1 ${f_h1d#"$TASKS_DIR/"}"
stuck_out="$(TASKS_STUCK_LOGGED_EVENTS=6 t stuck)"
assert_not_contains "the env override raises the H1 floor" "$stuck_out" "H1 ${f_h1d#"$TASKS_DIR/"}"
stuck_out="$(TASKS_STUCK_LOGGED_EVENTS=6 t stuck --logged-events 5)"
assert_contains "the flag mirror beats the env override" "$stuck_out" "H1 ${f_h1d#"$TASKS_DIR/"}"

# The DC1 clamp: an ancient file under a fresh claim cannot inherit the
# file's age; five entries minutes after the claim stay quiet while the
# window is young and fire only once the window itself ages past the
# stall floor (the falsifiable pair: the pre-clamp code fired the quiet
# run).
# The DC1 clamp: an ancient file under a fresh claim cannot inherit the
# file's age; five entries minutes after the claim stay quiet while the
# window is young and fire only once the window itself ages past the
# calibrated stall floor (the falsifiable pair: the pre-clamp code fired
# the quiet run). The sidecar heartbeat rewrite between the two runs
# stands in for the interim-log cadence that keeps a real churning claim
# alive past its 24h TTL.
f_dc1="$(new_path --name "H1 Fresh Claim Ancient File" --status "In Progress")"
t set "$f_dc1" Created="2026-06-12 10:30" Updated="2026-06-12 10:30" >/dev/null
claim_fixture "$f_dc1" "worker-dc1" "5555555555555555" "2026-06-15 10:30"
stuck_ev "2026-06-15 10:30" "claim.acquired" "${f_dc1#"$TASKS_DIR/"}" '"generation":"5555555555555555"'
:>"$stuck_entries"
for m in 31 32 33 34 35; do
	printf '### 2026-06-15 10:%s: worker-dc1: fast churn %s\n\nfast entry\n\n' "$m" "$m" >>"$stuck_entries"
done
worklog_insert "$f_dc1" "$stuck_entries"
stuck_out="$(t stuck)"
assert_not_contains "an ancient file under a fresh claim stays quiet before the floor" "$stuck_out" "H1 ${f_dc1#"$TASKS_DIR/"}"
claim_fixture "$f_dc1" "worker-dc1" "5555555555555555" "2026-06-15 12:00"
stuck_out="$(TASKS_TEST_CLOCK="2026-06-16 10:30" t stuck)"
assert_contains "the fresh-claim window fires once it ages past the floor" "$stuck_out" "H1 ${f_dc1#"$TASKS_DIR/"}: churn without progress"
assert_contains "the clamp measures the stall from the window open" "$stuck_out" "stall measured from the window open 2026-06-15 10:30"

section "stuck: H2 repeated-identical-recorded-actions ="
# Positive: three identical entries from one author in one claim window;
# normalization makes case and whitespace spelling irrelevant.
f_h2="$(new_path --name "H2 Repeat Target" --status "In Progress")"
t set "$f_h2" Created="2026-06-15 09:00" >/dev/null
claim_fixture "$f_h2" "worker-h2" "dddddddddddddddd"
stuck_ev "2026-06-15 09:00" "claim.acquired" "${f_h2#"$TASKS_DIR/"}" '"generation":"dddddddddddddddd"'
: >"$stuck_entries"
for m in 09 10; do
	printf '### 2026-06-15 %s:55: worker-h2: Retrying The Flaky Test\n\nsame old round\n\n' "$m" >>"$stuck_entries"
done
worklog_insert "$f_h2" "$stuck_entries"
stuck_out="$(t stuck)"
assert_not_contains "two identical entries stay under the H2 floor" "$stuck_out" "H2 ${f_h2#"$TASKS_DIR/"}"
printf '### 2026-06-15 11:55: worker-h2: retrying THE flaky   test\n\nsame  old round\n\n' >>"$stuck_entries"
worklog_insert "$f_h2" "$stuck_entries"
stuck_out="$(t stuck)"
assert_contains "three normalized-identical entries cross the H2 floor" "$stuck_out" "H2 ${f_h2#"$TASKS_DIR/"}"
assert_contains "H2 cites the normalized digest" "$stuck_out" 'digest "retrying the flaky test same old round"'
# Negative: an identical digest from a different author never stacks into
# the first author's count.
printf '### 2026-06-15 11:56: worker-someone-else: retrying the flaky test\n\nsame old round\n\n' >>"$stuck_entries"
worklog_insert "$f_h2" "$stuck_entries"
stuck_out="$(t stuck)"
assert_contains "a foreign-author duplicate does not raise the count" "$stuck_out" "3 identical recorded actions by worker-h2"
# Boundary: --repeat-identical 4 on the same window stays quiet.
stuck_out="$(t stuck --repeat-identical 4)"
assert_not_contains "the repeat threshold moves with its flag" "$stuck_out" "H2 ${f_h2#"$TASKS_DIR/"}"

section "stuck: H3 unchanged-failure-retries ="
# Positive: three failed attempts against one unchanged signature (same
# outcome, checkpoint, and report) across claim windows; the released ->
# acquired cycle between retries is the retry cycle, not a reset.
f_h3="$(new_path --name "H3 Failure Loop" --status "In Progress")"
t set "$f_h3" Created="2026-06-15 09:00" >/dev/null
f_h3_rel="${f_h3#"$TASKS_DIR/"}"
stuck_ev "2026-06-15 10:00" "claim.acquired" "$f_h3_rel" '"generation":"e111111111111111"'
stuck_ev "2026-06-15 10:30" "claim.released" "$f_h3_rel" '"generation":"e111111111111111"' '"released_by":"sess-a"'
stuck_ev "2026-06-15 10:30" "attempt.completed" "$f_h3_rel" '"worker":"w1"' '"branch":"main"' '"base_sha":"abc"' '"checkpoint":"2026-06-15 09:30"' '"report":""' '"outcome":"fail"'
stuck_ev "2026-06-15 11:00" "claim.acquired" "$f_h3_rel" '"generation":"e222222222222222"'
stuck_ev "2026-06-15 11:30" "claim.released" "$f_h3_rel" '"generation":"e222222222222222"' '"released_by":"sess-b"'
stuck_ev "2026-06-15 11:30" "attempt.completed" "$f_h3_rel" '"worker":"w2"' '"branch":"main"' '"base_sha":"abc"' '"checkpoint":"2026-06-15 09:30"' '"report":""' '"outcome":"fail"'
stuck_out="$(t stuck)"
assert_not_contains "two unchanged failures stay under the H3 floor" "$stuck_out" "H3 $f_h3_rel"
stuck_ev "2026-06-15 12:00" "claim.acquired" "$f_h3_rel" '"generation":"e333333333333333"'
stuck_ev "2026-06-15 12:00" "claim.released" "$f_h3_rel" '"generation":"e333333333333333"' '"released_by":"sess-c"'
stuck_ev "2026-06-15 12:00" "attempt.completed" "$f_h3_rel" '"worker":"w3"' '"branch":"main"' '"base_sha":"abc"' '"checkpoint":"2026-06-15 09:30"' '"report":""' '"outcome":"fail"'
stuck_out="$(t stuck)"
assert_contains "three unchanged failures cross the H3 floor" "$stuck_out" "H3 $f_h3_rel: 3 failed attempts against an unchanged failure signature"
assert_contains "H3 evidence cites the failure stamps" "$stuck_out" "failed attempts at 2026-06-15 10:30"
# Reset semantics: a changed signature and a passing attempt each break the
# run, and a terminal task never flags.
stuck_ev "2026-06-15 12:10" "claim.acquired" "$f_h3_rel" '"generation":"e444444444444444"'
stuck_ev "2026-06-15 12:20" "claim.released" "$f_h3_rel" '"generation":"e444444444444444"' '"released_by":"sess-d"'
stuck_ev "2026-06-15 12:20" "attempt.completed" "$f_h3_rel" '"worker":"w4"' '"branch":"main"' '"base_sha":"abc"' '"checkpoint":"2026-06-15 12:15"' '"report":""' '"outcome":"fail"'
stuck_out="$(t stuck)"
assert_contains "the failure run stays at the first threshold crossing" "$stuck_out" "H3 $f_h3_rel: 3 failed attempts"
f_h3b="$(new_path --name "H3 Pass Reset" --status "In Progress")"
t set "$f_h3b" Created="2026-06-15 09:00" >/dev/null
f_h3b_rel="${f_h3b#"$TASKS_DIR/"}"
stuck_ev "2026-06-15 10:00" "attempt.completed" "$f_h3b_rel" '"worker":"w1"' '"branch":"main"' '"base_sha":"abc"' '"checkpoint":""' '"report":""' '"outcome":"fail"'
stuck_ev "2026-06-15 11:00" "attempt.completed" "$f_h3b_rel" '"worker":"w1"' '"branch":"main"' '"base_sha":"abc"' '"checkpoint":""' '"report":""' '"outcome":"pass"'
stuck_ev "2026-06-15 12:00" "attempt.completed" "$f_h3b_rel" '"worker":"w1"' '"branch":"main"' '"base_sha":"abc"' '"checkpoint":""' '"report":""' '"outcome":"fail"'
stuck_out="$(t stuck)"
assert_not_contains "a passing attempt between failures resets the H3 run" "$stuck_out" "H3 $f_h3b_rel"
f_h3c="$(new_path --name "H3 Terminal Quiet" --status "In Progress")"
t set "$f_h3c" Created="2026-06-15 09:00" >/dev/null
f_h3c_rel="${f_h3c#"$TASKS_DIR/"}"
for g in 1 2 3; do
	stuck_ev "2026-06-15 1$g:00" "attempt.completed" "$f_h3c_rel" '"worker":"w1"' '"branch":"main"' '"base_sha":"abc"' '"checkpoint":""' '"report":""' '"outcome":"fail"'
done
t set "$f_h3c" Status=Completed Completed="2026-06-15 11:30" >/dev/null
stuck_out="$(t stuck)"
assert_not_contains "a terminal task never takes an H3 flag" "$stuck_out" "H3 $f_h3c_rel"

# The recency horizon: a failure run whose newest failure predates
# TASKS_STUCK_H3_HORIZON_MINUTES is stale history, not an active loop,
# and stays quiet; a run with fresh failures fires, and the horizon
# stays put when the stall knob moves (the absolute seam is decoupled
# from the stall floor).
f_h3d="$(new_path --name "H3 Recency Horizon" --status "In Progress")"
t set "$f_h3d" Created="2026-06-15 09:00" >/dev/null
f_h3d_rel="${f_h3d#"$TASKS_DIR/"}"
for m in "2026-05-16 10:00" "2026-05-16 10:30" "2026-05-16 11:00"; do
	stuck_ev "$m" "attempt.completed" "$f_h3d_rel" '"worker":"w1"' '"branch":"main"' '"base_sha":"abc"' '"checkpoint":""' '"report":""' '"outcome":"fail"'
done
stuck_out="$(t stuck)"
assert_not_contains "a 30-day-old failure run stays quiet past the horizon" "$stuck_out" "H3 $f_h3d_rel"
for m in "2026-06-15 04:00" "2026-06-15 04:30" "2026-06-15 05:00"; do
	stuck_ev "$m" "attempt.completed" "$f_h3d_rel" '"worker":"w1"' '"branch":"main"' '"base_sha":"abc"' '"checkpoint":"2026-06-15 04:00"' '"report":""' '"outcome":"fail"'
done
stuck_out="$(t stuck)"
assert_contains "a run whose newest failure is inside the horizon fires" "$stuck_out" "H3 $f_h3d_rel: 3 failed attempts against an unchanged failure signature"
stuck_out="$(t stuck --stall-minutes 100)"
assert_contains "the horizon stays put when the stall knob moves" "$stuck_out" "H3 $f_h3d_rel: 3 failed attempts against an unchanged failure signature"

section "stuck: H4 tokens-without-state-change"
# H4 rides the task-metrics invocation ledger named by the seam (env
# TASKS_STUCK_METRICS_LEDGER, flag mirror --metrics-ledger). Ledger stamps
# are RFC3339 UTC instants while board stamps are naive local wall-clock,
# so mrec converts its local wall-clock intent to the true UTC instant via
# an epoch round-trip (date -u -d relabels naive input instead of
# converting, which breaks every ordering on a non-UTC host); instants
# order identically on every machine, so the battery stays timezone-proof.
# The board mutation reference: a fresh claim with no work log entries
# counts from the claim window open; an entry inside the window advances
# the reference and the pre-entry tokens stop counting.
H4LEDGER="$ROOT/h4-ledger.jsonl"
mrec() { # <local-stamp> <input> <output> <unit-or-empty> [fractional-digits]
	local useg="" ts frac=""
	ts="$(date -u -d "@$(date -d "$1" +%s)" '+%Y-%m-%dT%H:%M:%S')"
	[[ -n "${5:-}" ]] && frac=".${5}"
	[[ -n "$4" ]] && useg="\"unit_id\":\"$4\","
	printf '{"schema_version":"1.0","record_type":"invocation","timestamp":"%s%sZ","harness":"pi","session_id":"sess","message_id":"m-%s","agent_role":null,"model":"m","provider":"p","tokens":{"input":%s,"output":%s,"cache_read":0,"cache_write":0,"reasoning":null},"cost":{"amount":null,"source":"none"},"duration_ms":1,"stop_reason":"toolUse","retry":{"count":0,"evidence":null},"restart":{"of_session_id":null,"engine_log":null},"nested":{"child_count":0,"children":[]},"attribution":{"method":"cwd-match","confidence":"exact",%s"batch_id":null}}\n' \
		"$ts" "$frac" "$2-$3-$RANDOM" "$2" "$3" "$useg" >>"$H4LEDGER"
}
mrec_child() { # <local-stamp> <host-in> <host-out> <unit> <child-in> <child-out> <child-cache-read> <child-cache-write>
	local ts
	ts="$(date -u -d "@$(date -d "$1" +%s)" '+%Y-%m-%dT%H:%M:%SZ')"
	printf '{"schema_version":"1.0","record_type":"invocation","timestamp":"%s","harness":"pi","session_id":"sess","message_id":"mc-%s","agent_role":null,"model":"m","provider":"p","tokens":{"input":%s,"output":%s,"cache_read":0,"cache_write":0,"reasoning":null},"cost":{"amount":null,"source":"none"},"duration_ms":1,"stop_reason":"toolUse","retry":{"count":0,"evidence":null},"restart":{"of_session_id":null,"engine_log":null},"nested":{"child_count":1,"children":[{"agent":"subagent","agent_role":null,"model":"m","exit_code":0,"stop_reason":"stop","tokens":{"input":%s,"output":%s,"cache_read":%s,"cache_write":%s},"cost":{"amount":null,"source":"none"},"turns":1,"source":"pi-subagent-details"}]},"attribution":{"method":"cwd-match","confidence":"exact","unit_id":"%s","batch_id":null}}\n' \
		"$ts" "$2-$5-$RANDOM" "$2" "$3" "$5" "$6" "$7" "$8" "$4" >>"$H4LEDGER"
}
f_h4="$(new_path --name "H4 Token Target" --status "In Progress")"
t set "$f_h4" Created="2026-06-15 09:00" >/dev/null
claim_fixture "$f_h4" "worker-h4" "f111111111111111" "2026-06-15 08:00"
stuck_ev "2026-06-15 09:00" "claim.acquired" "${f_h4#"$TASKS_DIR/"}" '"generation":"f111111111111111"'
:>"$H4LEDGER"
mrec "2026-06-15 10:00" 1300000 100000 "$(id_of "$f_h4")"
stuck_out="$(t stuck --metrics-ledger "$H4LEDGER"; echo "rc=$?")"
assert_not_contains "one 1.4M attributed leg stays under the budget" "$stuck_out" "H4 ${f_h4#"$TASKS_DIR/"}"
mrec "2026-06-15 11:00" 800000 50000 "$(id_of "$f_h4")"
stuck_out="$(t stuck --metrics-ledger "$H4LEDGER"; echo "rc=$?")"
assert_contains "2.25M tokens without a mutation cross the H4 budget" "$stuck_out" "H4 ${f_h4#"$TASKS_DIR/"}: 2250000 tokens (input+output) accumulated with no board mutation since the claim window open 2026-06-15 09:00"
assert_contains "H4 evidence cites the record count and newest stamp" "$stuck_out" "2 invocation record(s) attributed to $(id_of "$f_h4")"
assert_contains "the summary names the telemetry layer when active" "$stuck_out" "telemetry layer active: $H4LEDGER (2 invocation record(s))"
assert_contains "the H4 positive exits 0 with findings" "$(grep -o 'rc=0' <<<"$stuck_out" | head -1)" "rc=0"
h4_board_before="$(find "$TASKS_DIR" -type f -exec md5sum {} \; | LC_ALL=C sort)"
t stuck --metrics-ledger "$H4LEDGER" >/dev/null 2>&1
h4_board_after="$(find "$TASKS_DIR" -type f -exec md5sum {} \; | LC_ALL=C sort)"
assert_eq "stuck stays byte-identical with the telemetry layer active" "$h4_board_before" "$h4_board_after"
stuck_out="$(t stuck --metrics-ledger "$H4LEDGER" --token-budget 300000000)"
assert_not_contains "the token-budget flag override keeps the run quiet" "$stuck_out" "H4 ${f_h4#"$TASKS_DIR/"}"
stuck_out="$(TASKS_STUCK_TOKEN_BUDGET=300000000 t stuck --metrics-ledger "$H4LEDGER")"
assert_not_contains "the token-budget env override keeps the run quiet" "$stuck_out" "H4 ${f_h4#"$TASKS_DIR/"}"
stuck_out="$(TASKS_STUCK_TOKEN_BUDGET=300000000 t stuck --metrics-ledger "$H4LEDGER" --token-budget 2000000)"
assert_contains "the flag mirror beats the env token budget" "$stuck_out" "H4 ${f_h4#"$TASKS_DIR/"}"
stuck_out="$(t stuck --metrics-ledger "$H4LEDGER" --token-budget 2250000)"
assert_contains "the budget boundary is inclusive at the sum" "$stuck_out" "H4 ${f_h4#"$TASKS_DIR/"}"
stuck_out="$(t stuck --metrics-ledger "$H4LEDGER" --token-budget 2250001)"
assert_not_contains "one token under the sum stays quiet" "$stuck_out" "H4 ${f_h4#"$TASKS_DIR/"}"
# A window mutation resets the H4 token window; the pre-entry tokens
# stop counting and the task goes quiet.
:>"$stuck_entries"
printf '### 2026-06-15 11:30: worker-h4: checkpoint committed\n\nstate changed\n\n' >>"$stuck_entries"
worklog_insert "$f_h4" "$stuck_entries"
stuck_out="$(t stuck --metrics-ledger "$H4LEDGER")"
assert_not_contains "a window mutation resets the H4 token window" "$stuck_out" "H4 ${f_h4#"$TASKS_DIR/"}"
# A fractional-second stamp at the reference instant truncates to the
# reference second (the scanner reads HH:MM:SS only): the record at
# 11:30:00.500Z never postdates the 11:30 mutation and stays out of the
# sum.
mrec "2026-06-15 11:30" 999999 999999 "$(id_of "$f_h4")" 500
stuck_out="$(t stuck --metrics-ledger "$H4LEDGER")"
assert_not_contains "a fractional-second stamp at the reference instant stays out" "$stuck_out" "H4 ${f_h4#"$TASKS_DIR/"}"
# A fresh silent burn after the mutation fires against the newest
# mutation, the reference the heuristic is named for; the fractional
# record never entered the sum or the count.
mrec "2026-06-15 12:30" 2000000 50000 "$(id_of "$f_h4")"
stuck_out="$(t stuck --metrics-ledger "$H4LEDGER")"
assert_contains "a post-mutation silent burn crosses the budget" "$stuck_out" "H4 ${f_h4#"$TASKS_DIR/"}: 2050000 tokens (input+output) accumulated with no board mutation since the newest board mutation 2026-06-15 11:30"
assert_contains "the excluded fractional-second record leaves the count at one" "$stuck_out" "1 invocation record(s) attributed to $(id_of "$f_h4")"
# Foreign and unattributed records never stack onto the task's total.
f_h4b="$(new_path --name "H4 Foreign Tokens" --status "In Progress")"
t set "$f_h4b" Created="2026-06-15 09:00" >/dev/null
claim_fixture "$f_h4b" "worker-h4b" "f222222222222222" "2026-06-15 08:00"
stuck_ev "2026-06-15 09:00" "claim.acquired" "${f_h4b#"$TASKS_DIR/"}" '"generation":"f222222222222222"'
:>"$H4LEDGER"
mrec "2026-06-15 10:00" 5000000 500000 "SOME-OTHER-1"
mrec "2026-06-15 10:30" 5000000 500000 ""
stuck_out="$(t stuck --metrics-ledger "$H4LEDGER")"
assert_not_contains "a foreign unit's tokens never flag the task" "$stuck_out" "H4 ${f_h4b#"$TASKS_DIR/"}"
assert_not_contains "unattributed tokens never flag the task" "$stuck_out" "H4 ${f_h4#"$TASKS_DIR/"}"
# Malformed lines are skipped and counted into a note; rollups are
# ledger-valid non-invocation records; neither is a hard error.
printf 'not json\n' >>"$H4LEDGER"
printf '{"schema_version":"1.0","record_type":"batch_rollup","batch_id":"b"}\n' >>"$H4LEDGER"
printf '{"schema_version":"1.0","record_type":"invocation","timestamp":"bad","tokens":{"input":1,"output":1},"attribution":{"unit_id":"STUCK-13"}}\n' >>"$H4LEDGER"
printf '{"schema_version":"1.0","record_type":"invocation","timestamp":"2026-06-15T15:00:00.000Z","tokens":{"input":-5,"output":1},"attribution":{"unit_id":"STUCK-13"}}\n' >>"$H4LEDGER"
stuck_out="$(t stuck --metrics-ledger "$H4LEDGER"; echo "rc=$?")"
assert_contains "malformed ledger lines are skipped with a note" "$stuck_out" "3 malformed line(s) skipped"
assert_contains "the malformed-ledger run still exits clean" "$(grep -o 'rc=0' <<<"$stuck_out" | head -1)" "rc=0"
stuck_out="$(t stuck --metrics-ledger "$H4LEDGER")"
assert_not_contains "rollup records never count as invocations" "$stuck_out" "(4 invocation record(s)"
assert_contains "only invocation records carry tokens" "$stuck_out" "(2 invocation record(s)"
rm -f "$H4LEDGER"

# A child-burning runaway (the review's HIGH finding, fixed by counting
# children): the host record's own fresh tokens stay far under the budget
# while its nested children carry the burn, the dispatch-loop shape both
# extractors produce (every subagent leg folds into the parent record's
# nested.children). Child cache fields stay excluded: the sums below are
# input+output only, so including cache would move both past the budget.
f_h4r="$(new_path --name "H4 Child Burning Runaway" --status "In Progress")"
t set "$f_h4r" Created="2026-06-15 09:00" >/dev/null
claim_fixture "$f_h4r" "worker-h4r" "f555555555555555" "2026-06-15 08:00"
stuck_ev "2026-06-15 09:00" "claim.acquired" "${f_h4r#"$TASKS_DIR/"}" '"generation":"f555555555555555"'
:>"$H4LEDGER"
mrec_child "2026-06-15 10:00" 300000 50000 "$(id_of "$f_h4r")" 1500000 100000 999999 888888
stuck_out="$(t stuck --metrics-ledger "$H4LEDGER")"
assert_not_contains "a child-burning run under the budget stays quiet" "$stuck_out" "H4 ${f_h4r#"$TASKS_DIR/"}"
mrec_child "2026-06-15 11:00" 300000 50000 "$(id_of "$f_h4r")" 1900000 150000 777777 666666
stuck_out="$(t stuck --metrics-ledger "$H4LEDGER")"
assert_contains "a child-burning runaway fires with children counted" "$stuck_out" "H4 ${f_h4r#"$TASKS_DIR/"}: 4350000 tokens (input+output) accumulated with no board mutation since the claim window open 2026-06-15 09:00"
rm -f "$H4LEDGER"

# A single-letter-prefix task id (valid per tasks new: PREFIX-N allows a
# one-character PREFIX): the id parse must catch the prefix's dash at
# index 1, and the reference maps must never take an empty key (a
# basename that parses to no id would crash the scan with a bad array
# subscript and empty stdout, so the scan is pinned on exit code too).
f_h4z="$(new_path --name "H4 Single Letter Prefix" --status "In Progress")"
t set "$f_h4z" Created="2026-06-15 09:00" >/dev/null
claim_fixture "$f_h4z" "worker-h4z" "f666666666666666" "2026-06-15 08:00"
stuck_ev "2026-06-15 09:00" "claim.acquired" "${f_h4z#"$TASKS_DIR/"}" '"generation":"f666666666666666"'
:>"$H4LEDGER"
mrec "2026-06-15 10:00" 1500000 100000 "$(id_of "$f_h4z")"
mrec "2026-06-15 11:00" 1500000 100000 "$(id_of "$f_h4z")"
stuck_rc=0
stuck_out="$(t stuck --metrics-ledger "$H4LEDGER")" || stuck_rc=$?
assert_eq "a single-letter-prefix task id keeps the scan exit 0" "0" "$stuck_rc"
assert_contains "a single-letter-prefix task takes its H4 flag" "$stuck_out" "H4 ${f_h4z#"$TASKS_DIR/"}: 3200000 tokens (input+output) accumulated with no board mutation since the claim window open 2026-06-15 09:00"
rm -f "$H4LEDGER"

section "stuck: the claim-gated L0 extraction ="
# The L0 pass gates its E records on the conservative claim rel set
# (every current/*.md.claim whose task file exists): an unclaimed
# task's entries are never extracted and so can never reach the
# claim-window classification, while a claimed task's entries still do
# — the gate is output-neutral by construction, so the flags below
# must match the ungated behavior exactly, on the shared core the
# single-board verb and the global render both run. No threshold
# reaches an unclaimed file's entries: the classification's only entry
# source is the gated extraction.
f_gate_u="$(new_path --name "Gate Unclaimed Churn" --status "In Progress")"
t set "$f_gate_u" Created="2026-06-14 09:00" >/dev/null
:>"$stuck_entries"
for m in 09 10 11; do
	printf '### 2026-06-14 %s:30: worker-gate-u: churning pass %s\n\nstill grinding %s\n\n' "$m" "$m" "$m" >>"$stuck_entries"
done
worklog_insert "$f_gate_u" "$stuck_entries"
stuck_out="$(t stuck)"
assert_not_contains "an unclaimed task's churn never fires H1" "$stuck_out" "H1 ${f_gate_u#"$TASKS_DIR/"}"
assert_not_contains "an unclaimed task's churn never fires H2" "$stuck_out" "H2 ${f_gate_u#"$TASKS_DIR/"}"
stuck_out="$(t stuck --logged-events 3)"
assert_not_contains "no threshold reaches an unclaimed task's entries" "$stuck_out" "H1 ${f_gate_u#"$TASKS_DIR/"}"
# The claimed counterpart: identical churn under a live claim crosses
# the floor through the same gated core (the entry count in the flag
# line pins the extraction's exact reach).
f_gate_c="$(new_path --name "Gate Claimed Churn" --status "In Progress")"
t set "$f_gate_c" Created="2026-06-14 09:00" >/dev/null
claim_fixture "$f_gate_c" "worker-gate-c" "7777777777777777" "2026-06-15 08:00"
stuck_ev "2026-06-14 09:00" "claim.acquired" "${f_gate_c#"$TASKS_DIR/"}" '"generation":"7777777777777777"'
:>"$stuck_entries"
for m in 09 10 11; do
	printf '### 2026-06-14 %s:30: worker-gate-c: churning pass %s\n\nstill grinding %s\n\n' "$m" "$m" "$m" >>"$stuck_entries"
done
worklog_insert "$f_gate_c" "$stuck_entries"
stuck_out="$(t stuck --logged-events 3)"
assert_contains "the claimed counterpart's churn fires H1 through the gate" "$stuck_out" "H1 ${f_gate_c#"$TASKS_DIR/"}: churn without progress: 3 work log entries in the claim window"

section "stuck: the H3 horizon seam"
# The recency horizon is an absolute minute count (default 5760, 96h),
# decoupled from the stall floor: the coupled form silently moved the
# horizon 8h to 96h when the stall recalibrated, so the stall knob must
# not move it. The seam carries its own env mirror and one-shot flag
# (flag > env > default). A three-failure run fifty-five hours old sits
# inside the default 96h horizon and outside a tightened 24h.
f_hz="$(new_path --name "H3 Horizon Seam" --status "In Progress")"
t set "$f_hz" Created="2026-06-13 04:00" >/dev/null
f_hz_rel="${f_hz#"$TASKS_DIR/"}"
for m in "2026-06-13 04:00" "2026-06-13 04:30" "2026-06-13 05:00"; do
	stuck_ev "$m" "attempt.completed" "$f_hz_rel" '"worker":"w1"' '"branch":"main"' '"base_sha":"abc"' '"checkpoint":""' '"report":""' '"outcome":"fail"'
done
stuck_out="$(t stuck)"
assert_contains "the default 96h horizon keeps a two-day-old failure run live" "$stuck_out" "H3 $f_hz_rel: 3 failed attempts against an unchanged failure signature"
stuck_out="$(t stuck --h3-horizon-minutes 1440)"
assert_not_contains "the horizon flag tightens the run quiet" "$stuck_out" "H3 $f_hz_rel"
stuck_out="$(TASKS_STUCK_H3_HORIZON_MINUTES=1440 t stuck)"
assert_not_contains "the horizon env seam tightens the run quiet" "$stuck_out" "H3 $f_hz_rel"
stuck_out="$(TASKS_STUCK_H3_HORIZON_MINUTES=1440 t stuck --h3-horizon-minutes 5760)"
assert_contains "the horizon flag beats the env seam" "$stuck_out" "H3 $f_hz_rel: 3 failed attempts against an unchanged failure signature"
stuck_out="$(t stuck --stall-minutes 100)"
assert_contains "the horizon stays put when the stall knob moves" "$stuck_out" "H3 $f_hz_rel: 3 failed attempts against an unchanged failure signature"

section "stuck: per-layer degradation on a ledger-less board ="
# A fresh board with claims but no event ledger: H1/H2 still run (the window
# boundary falls back to the sidecar created stamp) while H3 prints its
# inactive note, and the scan stays read-only there too.
stuck_board="$(mktemp -d)/.tasks"
t init --dir "$stuck_board" >/dev/null
f_deg="$(new_path --dir "$stuck_board" --name "Degradation Target" --status "In Progress")"
t set --dir "$stuck_board" "$(basename "$f_deg")" Created="2026-06-15 09:00" >/dev/null
claim_fixture "$f_deg" "worker-deg" "9999999999999999" "2026-06-15 09:00"
:>"$stuck_entries"
for m in 09 10 11 12 13; do
	printf '### 2026-06-15 %s:30: worker-deg: degraded churn %s\n\nstill grinding\n\n' "$m" "$m" >>"$stuck_entries"
done
worklog_insert "$f_deg" "$stuck_entries"
# With no event ledger the window falls back to the sidecar created stamp;
# the claim-TTL override stands in for the owner heartbeat a real churning
# worker's `tasks log` performs, keeping the claim alive while the
# fallback window ages past the calibrated stall floor.
stuck_out="$(TASKS_CLAIM_TTL_MINUTES=4320 TASKS_TEST_CLOCK="2026-06-16 09:30" t stuck --dir "$stuck_board" 2>&1; echo "rc=$?")"
assert_contains "a sidecar-only window still runs H1" "$stuck_out" "H1 ${f_deg#"$stuck_board/"}: churn without progress"
assert_contains "the H1 window falls back to the sidecar stamp" "$stuck_out" "since 2026-06-15 09:00"
assert_contains "an absent ledger degrades H3 with a note" "$stuck_out" "H3 unchanged-failure-retries inactive"
assert_contains "the fallback note admits the heartbeat advance" "$stuck_out" "owner heartbeats advance"
assert_contains "the fallback note bounds what H1/H2 see" "$stuck_out" "only post-checkpoint churn"
assert_contains "the degradation run exits clean" "$(grep -o 'rc=0' <<<"$stuck_out" | head -1)" "rc=0"
rm -rf "${stuck_board%/.tasks}"

section "stuck: a corrupt ledger is a hard error ="
printf 'not json\n' >>"$TASKS_DIR/events.log"
stuck_err="$(t stuck 2>&1 >/dev/null || true)"
assert_contains "the corrupt-ledger diagnostic names the code" "$stuck_err" "EVENT_CORRUPT"
stuck_rc=0
t stuck >/dev/null 2>&1 || stuck_rc=$?
assert_eq "the corrupt ledger exits 1" "1" "$stuck_rc"
sed -i '$d' "$TASKS_DIR/events.log"
rm -f "$stuck_entries" "$tmp_mk"

section "stuck: a staging failure never reads as ledger corruption"
# The staging seam for the classification output (the verb's mktemp and
# the scan's own inside stuck_flags_scan) dies with its own staging
# message on an unwritable TMPDIR; the generic mapping naming EVENT_CORRUPT
# is reserved for the scan's genuine corruption return, and a broken
# TMPDIR must never ride it. Root is immune to mode bits, so the chmod
# cannot provoke the mktemp failure and the assertions are skipped rather
# than run as happy-path no-ops.
stuck_stage_dir="$(mktemp -d)"
chmod 000 "$stuck_stage_dir"
if ((EUID == 0)); then
	skip_test "an unwritable TMPDIR stages its own failure message (skipped under root)"
	skip_test "a staging failure never reads as ledger corruption (skipped under root)"
	skip_test "a staging failure never carries the corruption code (skipped under root)"
	skip_test "the staging failure exits 1 (skipped under root)"
else
	stuck_stage_err="$(TMPDIR="$stuck_stage_dir" t stuck 2>&1 >/dev/null || true)"
	assert_contains "an unwritable TMPDIR stages its own failure message" "$stuck_stage_err" "cannot stage the classification output"
	assert_not_contains "a staging failure never reads as ledger corruption" "$stuck_stage_err" "invalid record"
	assert_not_contains "a staging failure never carries the corruption code" "$stuck_stage_err" "EVENT_CORRUPT"
	stuck_stage_rc=0
	TMPDIR="$stuck_stage_dir" t stuck >/dev/null 2>&1 || stuck_stage_rc=$?
	assert_eq "the staging failure exits 1" "1" "$stuck_stage_rc"
fi
chmod 700 "$stuck_stage_dir"
rmdir "$stuck_stage_dir"

section "metrics: the m_epoch century-correction pin"
# H4's postdate ordering rides m_epoch, the shipped Fliegel-Van Flandern
# replacement for the gawk-only 2-arg mktime; its century term
# (- int(yoe/100)) is what keeps a non-leap century year from contributing
# a Feb 29. The pin extracts the shipped function from the CLI at battery
# runtime and asserts the date -u ground truth on both sides of the 1900
# and 2100 boundaries under the ambient awk (host gawk; the container
# gate re-runs this block under mawk). 2100-02-28 sits before the era's
# first century mark and pins the boundary day itself, so exactly three
# of the four dates move when the term is deleted.
m_epoch_pin_prog="$ROOT/m_epoch-pin.awk"
for ts in 1900-02-28 1900-03-01 2100-02-28 2100-03-01; do
	{ sed -n '/function m_epoch(/,/^\t\t}$/p' "$TASKS_BIN"
	  printf 'BEGIN { printf "%%d", m_epoch("%sT00:00:00Z") }\n' "$ts"
	} >"$m_epoch_pin_prog"
	assert_eq "m_epoch matches date -u ground truth at $ts" \
		"$(date -u -d "${ts}T00:00:00Z" +%s)" \
		"$(awk -f "$m_epoch_pin_prog")"
done

# ---------------------------------------------------------------------------
# Store seam (STORE-1 bootstrap slice): the project-to-store board mapping.
# Every seam invocation runs the CLI in a subshell with its own cwd and a
# scratch dev-root override, so the fixtures exercise the real resolution
# end to end while the battery's own TASKS_DIR pin, clock pin, and the real
# dev root and store stay untouched (the pins are unset inside the subshell
# only; the CLI refuses the clock without TASKS_DIR, so both must go).

seam_devroot="$ROOT/seam-devroot"
seam_store="$seam_devroot/tasks"

seam_t() { # <cwd> <args...>: run the CLI from <cwd> under the scratch dev root
	local cwd="$1"; shift
	(cd "$cwd" && env -u TASKS_DIR -u TASKS_TEST_CLOCK TASKS_DEV_ROOT="$seam_devroot" "$TASKS_BIN" "$@")
}

section "store seam: store-resolved board"
mkdir -p "$seam_devroot/myproj/nested" "$seam_store/myproj"
seam_out="$(seam_t "$seam_devroot/myproj/nested" init)"
assert_contains "a dev project with a slice resolves the store from a nested cwd" "$seam_out" "$seam_store/myproj"
seam_task="$(wrapped_path seam_t "$seam_devroot/myproj" new --name "Store Resolved Board" --status Triage)"
seam_myproj_id="$(id_of "$seam_task")"
assert_contains "new writes the task file into the store slice" "$seam_task" "$seam_store/myproj/current/"
if [[ ! -e "$seam_devroot/myproj/.tasks" ]]; then
	ok "no local .tasks appears beside a store-resolved board"
else
	bad "no local .tasks appears beside a store-resolved board"
fi
seam_task_base="$(basename "$seam_task")"
seam_t "$seam_devroot/myproj" log "$seam_task_base" --from worker "store checkpoint" >/dev/null
assert_contains "log lands in the store slice's task file" "$(cat "$seam_task")" "store checkpoint"
seam_out="$(seam_t "$seam_devroot/myproj" show "$seam_task_base" --section "Work Log")"
assert_contains "show reads the store slice's task file" "$seam_out" "store checkpoint"
assert_contains "the rendered dashboard lives inside the store slice" "$(cat "$seam_store/myproj/dashboard.md")" "$seam_myproj_id"

section "store seam: init creates the store slice for a slice-less dev project"
# init is the only verb with create mode: unpinned init in a dev project
# with no slice claims the store location, while any other verb refuses
# and leaves no slice behind. The probe runs on its own dev root so
# TASKS_DEV_ROOT scopes the derivation to the scratch store, never the
# real one.
seam_init_root="$(mktemp -d)"
mkdir -p "$seam_init_root/freshproj/deeper" "$seam_init_root/noverbproj"
seam_out="$(cd "$seam_init_root/freshproj/deeper" && env -u TASKS_DIR -u TASKS_TEST_CLOCK TASKS_DEV_ROOT="$seam_init_root" "$TASKS_BIN" init)"
assert_contains "unpinned init in a slice-less dev project scaffolds the store slice" "$seam_out" "$seam_init_root/tasks/freshproj"
if [[ -f "$seam_init_root/tasks/freshproj/dashboard.md" && ! -e "$seam_init_root/freshproj/.tasks" ]]; then
	ok "the scaffold lands in the store, never a local .tasks beside it"
else
	bad "the scaffold lands in the store, never a local .tasks beside it"
fi
if (cd "$seam_init_root/noverbproj" && env -u TASKS_DIR -u TASKS_TEST_CLOCK TASKS_DEV_ROOT="$seam_init_root" "$TASKS_BIN" log does-not-exist "message" </dev/null >/dev/null 2>&1); then
	bad "a write verb other than init still refuses when no board exists anywhere"
else
	ok "a write verb other than init still refuses when no board exists anywhere"
fi
if [[ ! -e "$seam_init_root/tasks/noverbproj" ]]; then
	ok "no store slice appears as a side effect of the refused write"
else
	bad "no store slice appears as a side effect of the refused write"
fi
rm -rf "$seam_init_root"

section "store seam: the retired legacy local board"
# The retirement proof (STORE-1 slice B): a dev project whose only board
# is a local .tasks resolves nothing unpinned — not from the project
# root (the bare fallback is gone) and not from a nested cwd (the
# walkup is gone) — while the planted board stays reachable through the
# explicit --dir pin and the store slices beside it keep serving. The
# board is planted through init --dir, the one path that still names a
# local directory.
mkdir -p "$seam_devroot/legacyproj/deep"
seam_t "$seam_devroot/legacyproj" init --dir "$seam_devroot/legacyproj/.tasks" >/dev/null
seam_rc=0
seam_err="$(seam_t "$seam_devroot/legacyproj" new --name "Retired Legacy Board" --status Triage </dev/null 2>&1 >/dev/null)" || seam_rc=$?
if ((seam_rc != 0)); then
	ok "a dev project with only a local .tasks refuses unpinned writes"
else
	bad "a dev project with only a local .tasks refuses unpinned writes"
fi
assert_contains "the refusal names the no-board error" "$seam_err" "no task board found from"
if [[ -d "$seam_devroot/legacyproj/.tasks/current" && -z "$(ls "$seam_devroot/legacyproj/.tasks/current/" 2>/dev/null)" ]]; then
	ok "the refused write left the local board untouched"
else
	bad "the refused write left the local board untouched"
fi
seam_rc=0
seam_err="$(seam_t "$seam_devroot/legacyproj/deep" show nowhere.md </dev/null 2>&1 >/dev/null)" || seam_rc=$?
if ((seam_rc != 0)); then
	ok "a nested cwd no longer walks up to the local board"
else
	bad "a nested cwd no longer walks up to the local board"
fi
seam_task="$(wrapped_path seam_t "$seam_devroot/legacyproj" new --name "Explicit Pin Probe" --status Triage --dir "$seam_devroot/legacyproj/.tasks")"
assert_contains "the local board stays reachable through the explicit --dir pin" "$seam_task" "$seam_devroot/legacyproj/.tasks/current/"
seam_out="$(seam_t "$seam_devroot/myproj" list)"
assert_contains "the store chain beside the retired board keeps serving" "$seam_out" "$seam_myproj_id"

section "store seam: non-dev project unaffected"
# Outside the battery root's chain, like the no-board guard fixture:
# a cwd under $ROOT must not see the battery board through the
# derivation either. Cleaned up at the section's end (the shared EXIT
# trap owns only the battery's own roots).
seam_nonde="$(mktemp -d)"
# The git-root derivation derives the slice from the repo basename, so the
# probe slice carries the scratch repo's real name, not a hardcoded one.
seam_nonde_slice="$seam_store/$(basename "$seam_nonde")"
git -C "$seam_nonde" init -q
if seam_t "$seam_nonde" init </dev/null >/dev/null 2>&1; then
	bad "a non-dev project still refuses the unpinned write"
else
	ok "a non-dev project still refuses the unpinned write"
fi
seam_t "$seam_nonde" init --dir "$seam_nonde/.tasks" >/dev/null
seam_task="$(wrapped_path seam_t "$seam_nonde" new --name "Non Dev Unaffected" --status Triage --dir "$seam_nonde/.tasks")"
if [[ -f "$seam_task" && "$seam_task" == "$seam_nonde/.tasks/current/"* && ! -e "$seam_nonde_slice" ]]; then
	ok "a non-dev git repo keeps its explicitly pinned local board, and nothing else"
else
	bad "a non-dev git repo keeps its explicitly pinned local board, and nothing else"
fi
mkdir -p "$seam_nonde_slice"
seam_out="$(seam_t "$seam_nonde" init)"
assert_contains "the git-root derivation binds a non-dev repo to its basename slice" "$seam_out" "$seam_nonde_slice"
seam_local_files_before="$(ls -A "$seam_nonde/.tasks/current" 2>/dev/null | wc -l)"
seam_task="$(wrapped_path seam_t "$seam_nonde" new --name "Slice Takes Over" --status Triage)"
if [[ -f "$seam_task" && "$seam_task" == "$seam_nonde_slice/current/"* ]] \
	&& [[ "$(ls -A "$seam_nonde/.tasks/current" 2>/dev/null | wc -l)" == "$seam_local_files_before" ]]; then
	ok "an existing slice takes over writes even where a legacy board exists"
else
	bad "an existing slice takes over writes even where a legacy board exists"
fi
rm -rf "$seam_nonde"

section "store seam: dotfiles mapping normalization"
mkdir -p "$seam_devroot/.dotfiles/opencode/bin" "$seam_store/dotfiles"
seam_out="$(seam_t "$seam_devroot/.dotfiles/opencode/bin" init)"
assert_contains "the leading dot is stripped: .dotfiles maps to tasks/dotfiles" "$seam_out" "$seam_store/dotfiles"
if [[ -f "$seam_store/dotfiles/dashboard.md" && ! -e "$seam_store/.dotfiles" ]]; then
	ok "the scaffold lands at the normalized slice, never a dotted one"
else
	bad "the scaffold lands at the normalized slice, never a dotted one"
fi


section "store seam: project board pin"
# The --project board selector: a command-line pin naming a store slice,
# resolved through structural slice existence from any cwd, overriding
# the cwd chain, beating the ambient TASKS_DIR, failing closed on
# unknown names with the structural enumeration, and refusing together
# with --dir. Dedicated dev root: TASKS_DEV_ROOT must scope the
# enumeration and the slice construction to the scratch store, never
# the real one.
pin_root="$(mktemp -d)"
pin_devroot="$pin_root/dev"
pin_store="$pin_devroot/tasks"
pin_t() { # <cwd> <args...>: run the CLI from <cwd> under the dedicated dev root
	local cwd="$1"; shift
	(cd "$cwd" && env -u TASKS_DIR -u TASKS_TEST_CLOCK TASKS_DEV_ROOT="$pin_devroot" "$TASKS_BIN" "$@")
}
mkdir -p "$pin_devroot/alpha/nested" "$pin_devroot/beta" "$pin_root/foreign" "$pin_store/alpha/current" "$pin_store/beta/current"
pin_alpha="$(wrapped_path pin_t "$pin_devroot/alpha" new --name "Alpha Resident" --status Triage --project alpha)"
assert_contains "new --project resolves the named slice" "$pin_alpha" "$pin_store/alpha/current/"
pin_alpha_base="$(basename "$pin_alpha")"
pin_beta="$(wrapped_path pin_t "$pin_devroot/beta" new --name "Beta Resident" --status Triage --project beta)"
pin_alpha_id="$(id_of "$pin_alpha")"
pin_beta_id="$(id_of "$pin_beta")"

# A foreign cwd with no derivable board: the flag alone resolves the
# named slice, for reads and writes alike.
pin_out="$(pin_t "$pin_root/foreign" list --project alpha)"
assert_contains "list --project resolves the named board from a foreign cwd" "$pin_out" "$pin_alpha_id"
assert_not_contains "the foreign-cwd listing carries no other board's rows" "$pin_out" "$pin_beta_id"
pin_task="$(wrapped_path pin_t "$pin_root/foreign" new --name "Foreign Cwd Filing" --status Triage --project alpha)"
assert_contains "new --project files into the named slice from a foreign cwd" "$pin_task" "$pin_store/alpha/current/"
pin_t "$pin_root/foreign" log "$pin_alpha_base" --from worker --project alpha "flag checkpoint" >/dev/null
assert_contains "log --project lands in the named board's task file" "$(cat "$pin_alpha")" "flag checkpoint"
printf '%s\n' 'flag-edit body' | pin_t "$pin_root/foreign" edit "$pin_alpha_base" --section Objective --project alpha >/dev/null
assert_contains "edit --project lands in the named board's task file" "$(cat "$pin_alpha")" "flag-edit body"
pin_deposit="$(printf 'flag report body\n' | pin_t "$pin_root/foreign" report "$pin_alpha_base" --slug flag-probe --from worker --digest "flag digest" --project alpha)"
assert_contains "report --project deposits into the named board's reports tree" "$pin_deposit" "$pin_store/alpha/reports/"
assert_contains "the report deposit links from the named board's task file" "$(cat "$pin_alpha")" "flag digest"

# The flag overrides a cwd that resolves a board of its own: the alpha
# project cwd carries a project:-keyed .tasksrc naming alpha, and the
# call names beta.
printf 'project: alpha\n' > "$pin_devroot/alpha/.tasksrc"
pin_out="$(pin_t "$pin_devroot/alpha" list --project beta)"
assert_contains "the flag overrides a board-bearing cwd's own marker" "$pin_out" "$pin_beta_id"
assert_not_contains "the overriding call leaks no marker-board rows" "$pin_out" "$pin_alpha_id"

# The command-line pin beats the ambient TASKS_DIR exactly as --dir does:
# the precedence variant exports TASKS_DIR to beta and names alpha.
pin_env_out="$(cd "$pin_root/foreign" && env -u TASKS_TEST_CLOCK TASKS_DEV_ROOT="$pin_devroot" TASKS_DIR="$pin_store/beta" "$TASKS_BIN" list --project alpha)"
assert_contains "the flag beats an exported TASKS_DIR" "$pin_env_out" "$pin_alpha_id"
assert_not_contains "the TASKS_DIR board's rows stay hidden behind the flag" "$pin_env_out" "$pin_beta_id"

# The inline = form behaves as the spaced form.
pin_out="$(pin_t "$pin_root/foreign" list --project=alpha)"
assert_contains "the inline --project= form selects the same board" "$pin_out" "$pin_alpha_id"

# Fail-closed refusals: unknown names, the grammar, the mutual
# selectors, bare flags, and degraded slices. Nothing is created or
# written by any of them.
pin_rc=0
pin_err="$(pin_t "$pin_root/foreign" list --project nosuch </dev/null 2>&1 >/dev/null)" || pin_rc=$?
if ((pin_rc != 0)); then
	ok "an unknown project refuses"
else
	bad "an unknown project refuses"
fi
assert_contains "the unknown-project refusal names the passed name" "$pin_err" "unknown project: 'nosuch'"
assert_contains "the refusal enumerates the structurally existing projects" "$pin_err" "alpha, beta"
assert_contains "the unknown-project refusal carries the USAGE code" "$pin_err" "(code: USAGE)"
if [[ ! -e "$pin_store/nosuch" ]]; then
	ok "the refused unknown project created nothing"
else
	bad "the refused unknown project created nothing"
fi

# An empty store refuses gracefully: a no-project-boards message, not an
# empty enumeration.
pin_empty_root="$(mktemp -d)"
mkdir -p "$pin_empty_root/dev/projects/one" "$pin_empty_root/foreign"
pin_rc=0
pin_err="$(cd "$pin_empty_root/foreign" && env -u TASKS_DIR -u TASKS_TEST_CLOCK TASKS_DEV_ROOT="$pin_empty_root/dev" "$TASKS_BIN" list --project alpha </dev/null 2>&1 >/dev/null)" || pin_rc=$?
if ((pin_rc != 0)); then
	ok "a store with no project boards refuses"
else
	bad "a store with no project boards refuses"
fi
assert_contains "the empty-store refusal names the empty store, not an empty list" "$pin_err" "no project boards exist under"
rm -rf "$pin_empty_root"

# A staging directory (a slice directory without current/) enumerates as
# absent: absent from the refusal's list and refused as an unknown
# project.
mkdir -p "$pin_store/staging"
pin_rc=0
pin_err="$(pin_t "$pin_root/foreign" list --project staging </dev/null 2>&1 >/dev/null)" || pin_rc=$?
if ((pin_rc != 0)); then
	ok "a slice directory without current/ refuses as an unknown project"
else
	bad "a slice directory without current/ refuses as an unknown project"
fi
assert_contains "the staging directory stays absent from the enumerated projects" "$pin_err" "the store's project boards are: alpha, beta)"

# The mutual --project/--dir selectors refuse loudly, naming both flags.
pin_rc=0
pin_err="$(pin_t "$pin_root/foreign" list --project alpha --dir "$pin_store/beta" </dev/null 2>&1 >/dev/null)" || pin_rc=$?
if ((pin_rc != 0)); then
	ok "the two competing board selectors refuse together"
else
	bad "the two competing board selectors refuse together"
fi
assert_contains "the mutual refusal names both flags" "$pin_err" "--project and --dir are competing board selectors"

# The grammar refuses before any filesystem work, a refusal shape
# distinct from the unknown-project one.
pin_rc=0
pin_err="$(pin_t "$pin_root/foreign" list --project=-dashy </dev/null 2>&1 >/dev/null)" || pin_rc=$?
if ((pin_rc != 0)); then
	ok "a grammar-invalid project name refuses"
else
	bad "a grammar-invalid project name refuses"
fi
assert_contains "the grammar refusal names the flat-name rule" "$pin_err" "a project name is one flat store-slice name"
assert_not_contains "the grammar refusal enumerates no projects" "$pin_err" "the store's project boards are"
assert_contains "the grammar refusal names the first-character rule" "$pin_err" "first character a letter or digit"
pin_rc=0
pin_err="$(pin_t "$pin_root/foreign" list --project=a/b </dev/null 2>&1 >/dev/null)" || pin_rc=$?
assert_contains "a slash-carrying project name refuses as a grammar error" "$pin_err" "a project name is one flat store-slice name"
pin_rc=0
pin_err="$(pin_t "$pin_root/foreign" list --project=.alpha </dev/null 2>&1 >/dev/null)" || pin_rc=$?
assert_contains "a leading-dot project name refuses as a grammar error" "$pin_err" "a project name is one flat store-slice name"

# A bare --project on a non-show verb requires a value.
pin_rc=0
pin_err="$(pin_t "$pin_root/foreign" list --project </dev/null 2>&1 >/dev/null)" || pin_rc=$?
assert_contains "a bare --project on a non-show verb dies on the missing value" "$pin_err" "list: --project requires a value"

# show's collision ruling: a valued or inline token selects the board, a
# bare token keeps the bounded projection, and both compose.
pin_out="$(pin_t "$pin_devroot/alpha" show "$pin_alpha_base" --project)"
assert_contains "the bare --project keeps the bounded projection" "$pin_out" "## Objective (digest)"
pin_out="$(pin_t "$pin_root/foreign" show "$pin_alpha_base" --section Objective --project alpha)"
assert_contains "a valued --project reads the named board's file" "$pin_out" "flag-edit body"
pin_out="$(pin_t "$pin_root/foreign" show "$pin_alpha_base" --section Objective --project=alpha)"
assert_contains "the inline selector reads the named board's file" "$pin_out" "flag-edit body"
pin_out="$(pin_t "$pin_root/foreign" show "$pin_alpha_base" --project alpha --project)"
assert_contains "the composed idiom reads the foreign board's bounded projection" "$pin_out" "## Objective (digest)"
pin_rc=0
pin_err="$(pin_t "$pin_root/foreign" show --project "$pin_alpha_base" </dev/null 2>&1 >/dev/null)" || pin_rc=$?
if ((pin_rc != 0)); then
	ok "the flags-first show shape dies loudly"
else
	bad "the flags-first show shape dies loudly"
fi
assert_contains "the flags-first break names the missing taskfile" "$pin_err" "show: usage: tasks show <taskfile>"
pin_rc=0
pin_err="$(pin_t "$pin_root/foreign" show "$pin_alpha_base" --project nosuch </dev/null 2>&1 >/dev/null)" || pin_rc=$?
assert_contains "the show selector fails closed on an unknown project" "$pin_err" "unknown project: 'nosuch'"

# init reaches the pin through its create mode: a grammar-valid name
# scaffolds the named slice from any cwd.
pin_out="$(pin_t "$pin_root/foreign" init --project gamma)"
assert_contains "init --project scaffolds the named slice from a foreign cwd" "$pin_out" "$pin_store/gamma"
if [[ -f "$pin_store/gamma/dashboard.md" ]]; then
	ok "the scaffolded project board lays out its dashboard"
else
	bad "the scaffolded project board lays out its dashboard"
fi

# The usage text: the selector rides every verb line beside --dir,
# show's line carries both spellings, and the board-location paragraph
# describes the structural chain with no registry sentence.
pin_usage="$(pin_t "$pin_root/foreign" help)"
assert_contains "the list verb line carries the selector" "$pin_usage" "list [--dir DIR] [--project NAME]"
assert_contains "the init verb line carries the selector" "$pin_usage" "init [--dir DIR] [--project NAME]"
assert_contains "show's line carries both spellings" "$pin_usage" "show [--dir DIR] [--project NAME] [--project]"
assert_contains "the claim verb line carries the selector" "$pin_usage" "  claim [--dir DIR] [--project NAME] <taskfile>"
assert_contains "the release verb line carries the selector" "$pin_usage" "release [--dir DIR] [--project NAME] <taskfile>"
assert_contains "the board-location paragraph names the structural chain" "$pin_usage" "project's .tasksrc config naming its project, then the project's"
assert_contains "the paragraph documents the deprecated alias" "$pin_usage" "'namespace:' key still binds as a deprecated alias"
assert_not_contains "the paragraph carries no registry sentence" "$pin_usage" "registry"
rm -rf "$pin_root"

# The deprecated namespace: alias warns and still binds, so an unmigrated
# pin never silently unbinds; a project:-keyed pin binds silently.
alias_root="$(mktemp -d)"
alias_devroot="$alias_root/dev"
alias_store="$alias_devroot/tasks"
alias_t() { # <cwd> <args...>: run the CLI from <cwd> under the dedicated dev root
	local cwd="$1"; shift
	(cd "$cwd" && env -u TASKS_DIR -u TASKS_TEST_CLOCK TASKS_DEV_ROOT="$alias_devroot" "$TASKS_BIN" "$@")
}
mkdir -p "$alias_devroot/legacyproj/nested" "$alias_devroot/modernproj" "$alias_store/legacy" "$alias_store/modern"
printf 'namespace: legacy\n' > "$alias_devroot/legacyproj/.tasksrc"
alias_err="$(alias_t "$alias_devroot/legacyproj/nested" list </dev/null 2>&1 >/dev/null || true)"
assert_contains "the deprecated namespace: key warns" "$alias_err" "deprecated key 'namespace'"
alias_out="$(alias_t "$alias_devroot/legacyproj" init)"
assert_contains "the deprecated key still binds the board" "$alias_out" "$alias_store/legacy"
printf 'project: modern\n' > "$alias_devroot/modernproj/.tasksrc"
alias_err="$(alias_t "$alias_devroot/modernproj" list </dev/null 2>&1 >/dev/null || true)"
assert_not_contains "the canonical project: key warns nothing" "$alias_err" "deprecated"
alias_out="$(alias_t "$alias_devroot/modernproj" init)"
assert_contains "the project: key binds silently" "$alias_out" "$alias_store/modern"
rm -rf "$alias_root"

section "store seam: marker-resolved board"
# The explicit mapping layer (STORE-1 marker): a .tasksrc config
# in the project directory names the store slice and outranks both
# the derived slice name and the legacy walk.
mkdir -p "$seam_devroot/mapproj/nested" "$seam_store/mapmark"
printf 'project: mapmark\n' > "$seam_devroot/mapproj/.tasksrc"
seam_out="$(seam_t "$seam_devroot/mapproj/nested" init)"
assert_contains "a marker names the project every cwd inside the project resolves" "$seam_out" "$seam_store/mapmark"
seam_task="$(wrapped_path seam_t "$seam_devroot/mapproj" new --name "Marker Resolved Board" --status Triage)"
assert_contains "new writes into the marker-named slice" "$seam_task" "$seam_store/mapmark/current/"
if [[ ! -e "$seam_store/mapproj" && ! -e "$seam_devroot/mapproj/.tasks" ]]; then
	ok "the marker suppresses the derived slice and the legacy board alike"
else
	bad "the marker suppresses the derived slice and the legacy board alike"
fi

section "store seam: the .tasksrc config parses strictly and tolerates unknown keys"
# The GENERAL CONFIG ruling: the project-side marker generalizes into a
# machine-local .tasksrc config with strict flat key-value parsing. The
# namespace line keeps resolution as today and is the one mapping key:
# the store location stays the CLI's own knowledge (the dev-root
# convention, TASKS_DIR, --dir), so a config names its namespace and
# nothing else; unknown keys are tolerated forward with a warning,
# never fatal, so the file can grow without waiting on the CLI.
# Dedicated dev root: TASKS_DEV_ROOT must scope the derivation to the
# scratch dev root, never the real store.
tsrc_root="$(mktemp -d)"
tsrc_devroot="$tsrc_root/devroot"
tsrc_t() { # <cwd> <args...>: run the CLI from <cwd> under the dedicated dev root
	local cwd="$1"; shift
	(cd "$cwd" && env -u TASKS_DIR -u TASKS_TEST_CLOCK TASKS_DEV_ROOT="$tsrc_devroot" "$TASKS_BIN" "$@")
}
mkdir -p "$tsrc_devroot/ovrproj" "$tsrc_devroot/plainproj"
printf 'project: ovrns\n' > "$tsrc_devroot/ovrproj/.tasksrc"
tsrc_out="$(tsrc_t "$tsrc_devroot/ovrproj" init)"
assert_contains "a config namespace claims the slice at the dev-root store" "$tsrc_out" "$tsrc_devroot/tasks/ovrns"
tsrc_task="$(wrapped_path tsrc_t "$tsrc_devroot/ovrproj" new --name "Config Resolved Board" --status Triage)"
assert_contains "new writes into the config-resolved store slice" "$tsrc_task" "$tsrc_devroot/tasks/ovrns/current/"
printf 'project: ovrns\nfuture-setting: on\n' > "$tsrc_devroot/ovrproj/.tasksrc"
tsrc_err="$(tsrc_t "$tsrc_devroot/ovrproj" list 2>&1 >/dev/null || true)"
assert_contains "an unknown key warns on stderr without naming an error" "$tsrc_err" "warning: unknown key 'future-setting'"
tsrc_rc=0
tsrc_out="$(tsrc_t "$tsrc_devroot/ovrproj" list)" || tsrc_rc=$?
assert_eq "an unknown key leaves the verb green" "0" "$tsrc_rc"
assert_contains "the config still resolves the board beside an unknown key" "$tsrc_out" "$(id_of "$tsrc_task")"
printf 'project: plainns\n' > "$tsrc_devroot/plainproj/.tasksrc"
tsrc_out="$(tsrc_t "$tsrc_devroot/plainproj" init)"
assert_contains "a plain namespace config keeps the dev-root store" "$tsrc_out" "$tsrc_devroot/tasks/plainns"
printf 'namespace: plainns\nnot a key value line\n' > "$tsrc_devroot/plainproj/.tasksrc"
tsrc_rc=0
tsrc_err="$(tsrc_t "$tsrc_devroot/plainproj" list </dev/null 2>&1 >/dev/null)" || tsrc_rc=$?
if ((tsrc_rc != 0)); then
	ok "a line outside the flat key-value shape refuses"
else
	bad "a line outside the flat key-value shape refuses"
fi
assert_contains "the malformed refusal names the file and the format" "$tsrc_err" "malformed $tsrc_devroot/plainproj/.tasksrc"
# A config without its project key binds no board but does not kill
# the chain: it warns and the derivation carries, so a half-written
# config degrades loudly without losing resolution.
printf 'future-setting: on\n' > "$tsrc_devroot/plainproj/.tasksrc"
mkdir -p "$tsrc_devroot/tasks/plainproj"
tsrc_t "$tsrc_devroot/plainproj" init >/dev/null
tsrc_reg="$(wrapped_path tsrc_t "$tsrc_devroot/plainproj" new --name "Derivation Fall-Through" --status Triage)"
tsrc_rc=0
tsrc_out="$(tsrc_t "$tsrc_devroot/plainproj" list </dev/null 2>&1)" || tsrc_rc=$?
assert_eq "a project-less config keeps the verb green" "0" "$tsrc_rc"
assert_contains "the project-less fall-through warns with the named note" "$tsrc_out" "names no project"
assert_contains "a config of only unknown keys still resolves via the derivation" "$tsrc_out" "$(id_of "$tsrc_reg")"
rm -rf "$tsrc_root"

section "store seam: marker wins over the derived slice with a local board inert"
mkdir -p "$seam_devroot/dualproj" "$seam_store/dualproj" "$seam_store/markwin"
printf 'project: markwin\n' > "$seam_devroot/dualproj/.tasksrc"
seam_t "$seam_devroot/dualproj" init --dir "$seam_devroot/dualproj/.tasks" >/dev/null
seam_out="$(seam_t "$seam_devroot/dualproj" init)"
assert_contains "the marker resolves the slice with a local .tasks sitting inert" "$seam_out" "$seam_store/markwin"
seam_task="$(wrapped_path seam_t "$seam_devroot/dualproj" new --name "Marker Wins" --status Triage)"
if [[ -f "$seam_task" && "$seam_task" == "$seam_store/markwin/current/"* ]] \
	&& [[ -z "$(ls -A "$seam_devroot/dualproj/.tasks/current" 2>/dev/null)" ]]; then
	ok "the write lands in the marker slice, never the inert local board"
else
	bad "the write lands in the marker slice, never the inert local board"
fi
if [[ ! -f "$seam_store/dualproj/dashboard.md" ]]; then
	ok "the derived-name slice stays untouched beside a marker"
else
	bad "the derived-name slice stays untouched beside a marker"
fi

section "store seam: init claims the explicit project pin when no slice exists"
# Create mode stays init-only; its claim now follows the explicit project
# pin first (the .tasksrc marker) before the dev-walk derivation, so a project
# mapped before its slice is staged scaffolds the named slice, and the
# --project pin scaffolds its named slice from any cwd (pinned in the
# project board pin section). Dedicated dev root: TASKS_DEV_ROOT must
# scope the derivation to the scratch store, not the real one.
seam_map_root="$(mktemp -d)"
mkdir -p "$seam_map_root/mkinproj" "$seam_map_root/noinproj" "$seam_map_root/tasks"
printf 'project: mkinmark\n' > "$seam_map_root/mkinproj/.tasksrc"
printf 'project: nomark\n' > "$seam_map_root/noinproj/.tasksrc"
seam_out="$(cd "$seam_map_root/mkinproj" && env -u TASKS_DIR -u TASKS_TEST_CLOCK TASKS_DEV_ROOT="$seam_map_root" "$TASKS_BIN" init)"
assert_contains "init claims the marker project for a mapped project with no slice" "$seam_out" "$seam_map_root/tasks/mkinmark"
seam_rc=0
seam_err="$(cd "$seam_map_root/noinproj" && env -u TASKS_DIR -u TASKS_TEST_CLOCK TASKS_DEV_ROOT="$seam_map_root" "$TASKS_BIN" log nowhere.md --from probe "claim attempt" </dev/null 2>&1 >/dev/null)" || seam_rc=$?
if ((seam_rc != 0)) && [[ ! -e "$seam_map_root/tasks/nomark" && ! -e "$seam_map_root/tasks/noinproj" && ! -e "$seam_map_root/noinproj/.tasks" ]]; then
	ok "a mapped project whose slice is still missing refuses writes and leaves no side effect"
else
	bad "a mapped project whose slice is still missing refuses writes and leaves no side effect"
fi
rm -rf "$seam_map_root"

section "store seam: lint reachability resolves the project repo through the structural chain"
# STORE-1 Half A.1, completed by the routed MEDIUM: recorded project
# hashes are judged against the project's own history, resolved through
# the structural chain's every shape (dev-root correspondence, .tasksrc
# marker, derivation). Dedicated dev root: TASKS_DEV_ROOT must scope the
# derivation and the correspondence to the scratch store, not the real
# one. The scratch store is itself a
# repository with an unrelated commit, so a lint that consulted the store
# repo would report every recorded hash unreachable — the migration
# geometry class this resolution kills.
reach_root="$(mktemp -d)"
reach_devroot="$reach_root/devroot"
reach_store="$reach_devroot/tasks"
reach_t() { # <cwd> <args...>: run the CLI from <cwd> under the dedicated dev root
	local cwd="$1"; shift
	(cd "$cwd" && env -u TASKS_DIR -u TASKS_TEST_CLOCK TASKS_DEV_ROOT="$reach_devroot" "$TASKS_BIN" "$@")
}
mkdir -p "$reach_devroot/reachproj" "$reach_store"
git -C "$reach_store" init -q
git -C "$reach_store" config user.email seam@invalid
git -C "$reach_store" config user.name "Seam Probe"
echo store-seed >"$reach_store/seed.txt"
git -C "$reach_store" add seed.txt
git -C "$reach_store" commit -qm "store seed"
git -C "$reach_devroot/reachproj" init -q
git -C "$reach_devroot/reachproj" config user.email seam@invalid
git -C "$reach_devroot/reachproj" config user.name "Seam Probe"
echo one >"$reach_devroot/reachproj/one.txt"
git -C "$reach_devroot/reachproj" add one.txt
git -C "$reach_devroot/reachproj" commit -qm "one"
reach_reach="$(git -C "$reach_devroot/reachproj" rev-parse HEAD)"
reach_t "$reach_devroot/reachproj" init >/dev/null
f_reach="$reach_store/reachproj/current/20260602-0900-reach-probe.md"
printf '%s\n' '# Task: Reach Probe' '' '**Created:** 2026-06-02 09:00' '**Status:** Triage' '**Priority:** Low' '**Progress:** 0%' '**Owner:**' '**Updated:** 2026-06-02 09:30' '' '## Table of Contents' '' '## Objective' '' '## Success Criteria' '' '## Work Log' '' '- landed commit '"$reach_reach"' on the branch' '' '## Execution Log' >"$f_reach"
printf '%s\n' 'commit deadbee97 pushed to origin' >>"$f_reach"
lint_out="$(reach_t "$reach_devroot/reachproj" lint 2>&1 || true)"
assert_not_contains "a project-reachable hash reports no unreachable finding" "$lint_out" "$reach_reach"
assert_contains "an unreachable hash still reports as hard" "$lint_out" "recorded commit deadbee97"
assert_not_contains "the store repo's own history never serves as the ground" "$lint_out" "push-reconcile skipped"

# The structural ground holds from a nested cwd too: the git walk finds
# the project root the dev-root correspondence names from any directory
# inside the project.
mkdir -p "$reach_devroot/reachproj/nested"
lint_out="$(reach_t "$reach_devroot/reachproj/nested" lint 2>&1 || true)"
assert_not_contains "the structural ground holds from a nested cwd" "$lint_out" "$reach_reach"
assert_contains "the nested cwd still reports the unreachable hash as hard" "$lint_out" "recorded commit deadbee97"

# The marker shape grounds too: a .tasksrc config naming the project
# carries the reach ground from every cwd inside the project.
mkdir -p "$reach_devroot/markproj/nested"
git -C "$reach_devroot/markproj" init -q
git -C "$reach_devroot/markproj" config user.email seam@invalid
git -C "$reach_devroot/markproj" config user.name "Seam Probe"
echo one >"$reach_devroot/markproj/one.txt"
git -C "$reach_devroot/markproj" add one.txt
git -C "$reach_devroot/markproj" commit -qm "one"
mark_reach="$(git -C "$reach_devroot/markproj" rev-parse HEAD)"
printf 'project: markproj\n' > "$reach_devroot/markproj/.tasksrc"
reach_t "$reach_devroot/markproj" init >/dev/null
f_mark="$reach_store/markproj/current/20260603-0900-mark-probe.md"
printf '%s\n' '# Task: Mark Probe' '' '**Created:** 2026-06-03 09:00' '**Status:** Triage' '**Priority:** Low' '**Progress:** 0%' '**Owner:**' '**Updated:** 2026-06-03 09:30' '' '## Table of Contents' '' '## Objective' '' '## Success Criteria' '' '## Work Log' '' '- landed commit '"$mark_reach"' on the branch' '' '## Execution Log' >"$f_mark"
printf '%s\n' 'commit deadbee97 pushed to origin' >>"$f_mark"
lint_out="$(reach_t "$reach_devroot/markproj" lint 2>&1 || true)"
assert_not_contains "a marker-only slice's reachable hash stays silent" "$lint_out" "$mark_reach"
assert_contains "a marker-only slice still reports the unreachable hash as hard" "$lint_out" "recorded commit deadbee97"
assert_not_contains "the marker ground stands alone" "$lint_out" "push-reconcile skipped"
lint_out="$(reach_t "$reach_devroot/markproj/nested" lint 2>&1 || true)"
assert_not_contains "the marker ground holds from a nested cwd" "$lint_out" "$mark_reach"
assert_contains "the marker nested cwd still reports the unreachable hash as hard" "$lint_out" "recorded commit deadbee97"

# A ground that resolves but is not a git work tree names itself and is
# dropped from the consulted set; the pass proceeds on the resolvable
# remainder, so the recorded hash is judged against the repos that did
# resolve.
mkdir -p "$reach_devroot/nogitproj"
printf 'project: nogitproj\n' > "$reach_devroot/nogitproj/.tasksrc"
reach_t "$reach_devroot/nogitproj" init >/dev/null
f_nogit="$reach_store/nogitproj/current/20260604-0900-nogit-probe.md"
printf '%s\n' '# Task: NoGit Probe' '' '**Created:** 2026-06-04 09:00' '**Status:** Triage' '**Priority:** Low' '**Progress:** 0%' '**Owner:**' '**Updated:** 2026-06-04 09:30' '' '## Table of Contents' '' '## Objective' '' '## Success Criteria' '' '## Work Log' '' '- commit deadbee97 pushed to origin' '' '## Execution Log' >"$f_nogit"
lint_out="$(reach_t "$reach_devroot/nogitproj" lint 2>&1 || true)"
assert_contains "a non-repository ground is named and dropped from the consulted set" "$lint_out" "unresolvable origin $reach_devroot/nogitproj (not a git work tree)"
assert_contains "the pass proceeds on the resolvable remainder: the recorded hash reports hard" "$lint_out" "recorded commit deadbee97"
assert_not_contains "a resolvable remainder emits no no-ground note" "$lint_out" "no project repository resolved"
# A pinned absolute --dir resolves the structural ground the same way:
# the slice name grounds through the dev-root correspondence regardless
# of how the invocation cwd resolved, so the recorded hashes are judged
# under every resolution shape.
lint_out="$(reach_t "$reach_devroot/reachproj" lint --dir "$reach_store/reachproj" 2>&1 || true)"
assert_not_contains "a pinned absolute --dir consults the structural set: the project-reachable hash stays silent" "$lint_out" "$reach_reach"
assert_contains "a pinned absolute --dir consults the structural set: the unreachable hash reports hard" "$lint_out" "recorded commit deadbee97"
assert_contains "a pinned absolute --dir consults the structural set: the verdict names the structural consult" "$lint_out" "unreachable from the board's repo and every structurally grounded project repo"
assert_not_contains "a pinned absolute --dir consults the structural set: no no-ground note fires" "$lint_out" "no project repository resolved"
rm -rf "$reach_root"

section "store seam: the canonicalized board pin reaches the structural consult"
# A relative --dir or TASKS_DIR pin (the make lint-boards invocation
# shape) canonicalizes to the absolute physical slice inside
# resolve_tasks_dir, so the reachability consult sees a store slice and
# grounds the board exactly as a chain-resolved invocation does;
# an absolute pin and a symlinked pin carry the same physical shape.
# Dedicated dev root: TASKS_DEV_ROOT must scope the consult to the
# scratch store, not the real one.
canon_root="$(mktemp -d)"
canon_devroot="$canon_root/dev"
canon_store="$canon_devroot/tasks"
canon_t() { # <cwd> <args...>: run the CLI from <cwd> under the dedicated dev root
	local cwd="$1"; shift
	(cd "$cwd" && env -u TASKS_DIR -u TASKS_TEST_CLOCK TASKS_DEV_ROOT="$canon_devroot" "$TASKS_BIN" "$@")
}
mkdir -p "$canon_devroot/proj" "$canon_store"
git -C "$canon_store" init -q
git -C "$canon_store" config user.email canon@invalid
git -C "$canon_store" config user.name "Canon Probe"
echo store-seed >"$canon_store/seed.txt"
git -C "$canon_store" add seed.txt
git -C "$canon_store" commit -qm "store seed"
git -C "$canon_devroot/proj" init -q
git -C "$canon_devroot/proj" config user.email canon@invalid
git -C "$canon_devroot/proj" config user.name "Canon Probe"
echo one >"$canon_devroot/proj/one.txt"
git -C "$canon_devroot/proj" add one.txt
git -C "$canon_devroot/proj" commit -qm "one"
canon_reach="$(git -C "$canon_devroot/proj" rev-parse HEAD)"
canon_t "$canon_devroot/proj" init >/dev/null
f_canon="$canon_store/proj/current/20260605-0900-canon-probe.md"
printf '%s\n' '# Task: Canon Probe' '' '**Created:** 2026-06-05 09:00' '**Status:** Triage' '**Priority:** Low' '**Progress:** 0%' '**Owner:**' '**Updated:** 2026-06-05 09:30' '' '## Table of Contents' '' '## Objective' '' '## Success Criteria' '' '## Work Log' '' '- landed commit '"$canon_reach"' on the branch' '' '## Execution Log' >"$f_canon"
printf '%s\n' 'commit deadbee96 pushed to origin' >>"$f_canon"

# The relative --dir shape: the project-reachable hash stays silent and
# the unreachable one reports hard on the consulted set, where the
# verbatim relative pin resolved a non-store board-dir ground and
# consulted the store repo's own unrelated history instead.
lint_out="$(canon_t "$canon_devroot" lint --dir tasks/proj 2>&1 || true)"
assert_not_contains "a relative --dir consults the structural set: the project-reachable hash stays silent" "$lint_out" "$canon_reach"
assert_contains "a relative --dir consults the structural set: the unreachable hash reports hard on the consulted set" "$lint_out" "recorded commit deadbee96"
assert_contains "a relative --dir consults the structural set: the verdict names the structural consult" "$lint_out" "unreachable from the board's repo and every structurally grounded project repo"
assert_not_contains "a relative --dir consults the structural set: no no-ground note fires" "$lint_out" "no project repository resolved"

# The relative TASKS_DIR pin shape consults identically.
lint_out="$(cd "$canon_devroot" && env -u TASKS_TEST_CLOCK TASKS_DEV_ROOT="$canon_devroot" TASKS_DIR=tasks/proj "$TASKS_BIN" lint 2>&1 || true)"
assert_not_contains "a relative TASKS_DIR pin consults the structural set: the project-reachable hash stays silent" "$lint_out" "$canon_reach"
assert_contains "a relative TASKS_DIR pin consults the structural set: the verdict names the structural consult" "$lint_out" "unreachable from the board's repo and every structurally grounded project repo"

# Canonicalization shapes every verb's resolved directory: existing
# relative pins report the absolute physical slice, symlinks resolve to
# the physical target, and refusals name the canonical path.
canon_out="$(canon_t "$canon_devroot" init --dir tasks/proj)"
assert_eq "an existing relative --dir pin reports the absolute physical slice" "$canon_store/proj" "$canon_out"
ln -s "$canon_store/proj" "$canon_devroot/link"
canon_out="$(canon_t "$canon_devroot" init --dir link)"
assert_eq "a symlinked relative --dir pin reports the physical target" "$canon_store/proj" "$canon_out"
canon_err="$(canon_t "$canon_devroot" lint --dir nosuchslice 2>&1 >/dev/null || true)"
assert_contains "a missing --dir pin refusal names the canonical absolute path" "$canon_err" "no task board directory at $canon_devroot/nosuchslice"

# The option-poisoning disarm runs ahead of canonicalization, so a
# dash- or tilde-leading relative pin stays a pathname and lints its
# board (the shapes the render section pins, now through the shared
# resolution seam).
canon_t "$canon_devroot" init --dir "-dashy" >/dev/null
canon_t "$canon_devroot" init --dir "~tildey" >/dev/null
if canon_t "$canon_devroot" lint --dir "-dashy" >/dev/null 2>&1; then
	ok "a dash-leading relative --dir stays a pathname through canonicalization"
else
	bad "a dash-leading relative --dir stays a pathname through canonicalization"
fi
if canon_t "$canon_devroot" lint --dir "~tildey" >/dev/null 2>&1; then
	ok "a tilde-leading relative --dir stays a pathname through canonicalization"
else
	bad "a tilde-leading relative --dir stays a pathname through canonicalization"
fi

# A pin whose parents do not exist yet has no physical path to resolve
# and keeps its verbatim value (the init create contract); once the
# scaffold exists the same pin reports its absolute physical path.
canon_t "$canon_devroot" init --dir fresh/deep/board >/dev/null
[[ -d "$canon_devroot/fresh/deep/board/current" ]] \
	&& ok "a deep nonexistent --dir pin still scaffolds (the create contract)" \
	|| bad "a deep nonexistent --dir pin still scaffolds (the create contract)"
canon_out="$(canon_t "$canon_devroot" init --dir fresh/deep/board)"
assert_eq "a scaffolded deep --dir pin reports its absolute physical path on re-init" "$canon_devroot/fresh/deep/board" "$canon_out"
rm -rf "$canon_root"

section "store seam: the reserved store-root board name refuses"
# The store root itself ($TASKS_DEV_ROOT/tasks) is a reserved board
# name: it holds the board slices and the store-wide views live at the
# global verbs, so every resolution shape landing on it refuses by
# name. The equality canonicalizes both sides, so a symlinked path to
# the root refuses like a literal one; the refusal fires inside
# resolution, before any scaffold or write, so a prior dashboard.md at
# the root survives untouched and no current/ is scaffolded there.
# Dedicated dev root: TASKS_DEV_ROOT must scope the reservation to the
# scratch store, never the real one.
resv_root="$(mktemp -d)"
resv_devroot="$resv_root/dev"
resv_store="$resv_devroot/tasks"
resv_t() { # <cwd> <args...>: run the CLI from <cwd> under the dedicated dev root
	local cwd="$1"; shift
	(cd "$cwd" && env -u TASKS_DIR -u TASKS_TEST_CLOCK TASKS_DEV_ROOT="$resv_devroot" "$TASKS_BIN" "$@")
}
mkdir -p "$resv_store"
resv_t "$resv_devroot" init --dir tasks/proj >/dev/null
printf '%s\n' '# Reserved Root Marker' >"$resv_store/dashboard.md"
resv_dash_before="$(cat "$resv_store/dashboard.md")"

# The explicit --dir pin: the named refusal, naming both global verbs.
resv_rc=0
resv_err="$(resv_t "$resv_devroot" render --dir "$resv_store" 2>&1 >/dev/null)" || resv_rc=$?
if ((resv_rc != 0)); then ok "render --dir at the store root refuses"; else bad "render --dir at the store root refuses"; fi
assert_contains "the render --dir refusal names the store-wide render verb" "$resv_err" "tasks render --global"
assert_contains "the render --dir refusal names the store-wide dashboard verb" "$resv_err" "tasks dashboard --global"
assert_contains "the render --dir refusal is the reserved-name guard, not the no-board fallback" "$resv_err" "reserved board name"

# init's create mode: the refusal precedes the scaffold.
resv_rc=0
resv_err="$(resv_t "$resv_devroot" init --dir "$resv_store" 2>&1 >/dev/null)" || resv_rc=$?
if ((resv_rc != 0)); then ok "init --dir at the store root refuses"; else bad "init --dir at the store root refuses"; fi

# An exported TASKS_DIR naming the store root.
resv_rc=0
resv_err="$(cd "$resv_devroot" && env -u TASKS_TEST_CLOCK TASKS_DEV_ROOT="$resv_devroot" TASKS_DIR="$resv_store" "$TASKS_BIN" list 2>&1 >/dev/null)" || resv_rc=$?
if ((resv_rc != 0)); then ok "an exported TASKS_DIR naming the store root refuses"; else bad "an exported TASKS_DIR naming the store root refuses"; fi
assert_contains "the TASKS_DIR refusal is the reserved-name guard" "$resv_err" "reserved board name"

# A write verb through the same pin: the guard decides before the task
# file lookup, so the refusal is the reserved-name error, not the
# task-not-found error the root-as-board resolution would produce.
resv_rc=0
resv_err="$(resv_t "$resv_devroot" set nowhere.md Status=Ready --dir "$resv_store" 2>&1 >/dev/null)" || resv_rc=$?
if ((resv_rc != 0)); then ok "set --dir at the store root refuses"; else bad "set --dir at the store root refuses"; fi
assert_contains "the set --dir refusal is the reserved-name guard, not the task-not-found error" "$resv_err" "reserved board name"

# Canonicalization parity: a symlinked path to the store root refuses
# like a literal one (a literal comparison would render the root).
ln -s "$resv_store" "$resv_devroot/rootlink"
resv_rc=0
resv_err="$(resv_t "$resv_devroot" render --dir "$resv_devroot/rootlink" 2>&1 >/dev/null)" || resv_rc=$?
if ((resv_rc != 0)); then ok "a symlinked --dir path to the store root refuses"; else bad "a symlinked --dir path to the store root refuses"; fi
assert_contains "the symlinked --dir refusal is the reserved-name guard" "$resv_err" "reserved board name"

# The --project pin landing on the store root: a slice-named symlink to
# the root passes init's create mode (no structural check) and must
# still refuse at the guard.
ln -s "$resv_store" "$resv_store/rootalias"
resv_rc=0
resv_err="$(resv_t "$resv_devroot" init --project rootalias 2>&1 >/dev/null)" || resv_rc=$?
if ((resv_rc != 0)); then ok "init --project naming a slice symlinked to the store root refuses"; else bad "init --project naming a slice symlinked to the store root refuses"; fi
assert_contains "the init --project refusal is the reserved-name guard" "$resv_err" "reserved board name"

# Non-clobber and no-scaffold: the refusal leaves the prior root
# dashboard byte-identical and scaffolds no board layout at the root.
assert_eq "the prior root dashboard.md survives the attempts byte-identical" "$resv_dash_before" "$(cat "$resv_store/dashboard.md")"
[[ ! -d "$resv_store/current" ]] && ok "no current/ is scaffolded at the store root" || bad "no current/ is scaffolded at the store root"
[[ ! -d "$resv_store/archive" ]] && ok "no archive/ is scaffolded at the store root" || bad "no archive/ is scaffolded at the store root"

# The m-mode comparison battery: the guard compares canonicalize-missing
# (readlink -m), so a traversal spelling over a missing intermediate
# completes lexically to the reserved root and refuses in every window
# (read verb, env pin, create window), while the neighboring
# deep-scaffold pin still compares unequal and keeps scaffolding.
resv_rc=0
resv_err="$(resv_t "$resv_devroot" render --dir "$resv_devroot/zz/../tasks" 2>&1 >/dev/null)" || resv_rc=$?
if ((resv_rc != 0)); then ok "render --dir through a missing-intermediate traversal refuses"; else bad "render --dir through a missing-intermediate traversal refuses"; fi
assert_contains "the render traversal refusal is the reserved-name guard" "$resv_err" "reserved board name"
resv_rc=0
resv_err="$(cd "$resv_devroot" && env -u TASKS_TEST_CLOCK TASKS_DEV_ROOT="$resv_devroot" TASKS_DIR="$resv_devroot/zz/../tasks" "$TASKS_BIN" list 2>&1 >/dev/null)" || resv_rc=$?
if ((resv_rc != 0)); then ok "a TASKS_DIR traversal pin over a missing intermediate refuses"; else bad "a TASKS_DIR traversal pin over a missing intermediate refuses"; fi
assert_contains "the TASKS_DIR traversal refusal is the reserved-name guard" "$resv_err" "reserved board name"
resv_rc=0
resv_err="$(resv_t "$resv_devroot" init --dir "$resv_store/." 2>&1 >/dev/null)" || resv_rc=$?
if ((resv_rc != 0)); then ok "init --dir with a /. store-root spelling refuses"; else bad "init --dir with a /. store-root spelling refuses"; fi
assert_contains "the /. refusal is the reserved-name guard" "$resv_err" "reserved board name"
resv_t "$resv_devroot" init --dir fresh/deep/board >/dev/null
[[ -d "$resv_devroot/fresh/deep/board/current" ]] \
	&& ok "the deep-scaffold neighbor still scaffolds beside the traversal refusals (m compares it unequal)" \
	|| bad "the deep-scaffold neighbor still scaffolds beside the traversal refusals (m compares it unequal)"

# The red-first traversal pin, on a dedicated root so its marker and
# no-scaffold checks read the traversal spelling's own damage: zz is
# absent, and init's mkdir -p would materialize it and scaffold the
# store root through the completed traversal.
resv2_root="$(mktemp -d)"
resv2_devroot="$resv2_root/dev"
mkdir -p "$resv2_devroot/tasks"
printf '%s\n' '# Traversal Marker' >"$resv2_devroot/tasks/dashboard.md"
resv2_before="$(cat "$resv2_devroot/tasks/dashboard.md")"
resv_rc=0
resv_err="$(cd "$resv2_devroot" && env -u TASKS_DIR -u TASKS_TEST_CLOCK TASKS_DEV_ROOT="$resv2_devroot" "$TASKS_BIN" init --dir "$resv2_devroot/zz/../tasks" 2>&1 >/dev/null)" || resv_rc=$?
if ((resv_rc != 0)); then ok "init --dir through a missing-intermediate traversal refuses"; else bad "init --dir through a missing-intermediate traversal refuses"; fi
assert_contains "the init traversal refusal is the reserved-name guard" "$resv_err" "reserved board name"
assert_eq "the traversal pin leaves the root marker byte-identical" "$resv2_before" "$(cat "$resv2_devroot/tasks/dashboard.md")"
[[ ! -d "$resv2_devroot/tasks/current" ]] && ok "the traversal pin scaffolds no current/ at the root" || bad "the traversal pin scaffolds no current/ at the root"
[[ ! -d "$resv2_devroot/zz" ]] && ok "the refused traversal materializes no zz intermediate" || bad "the refused traversal materializes no zz intermediate"
rm -rf "$resv2_root"

# The boundary slice: the nearest legitimate neighbor of the reserved
# name is the store-root-named slice itself, and exact equality must
# never swallow it (a future prefix- or component-match drift would).
resv_t "$resv_devroot" init --dir tasks/tasks >/dev/null \
	&& ok "the boundary slice tasks/tasks scaffolds fine (exact equality, not prefix)" \
	|| bad "the boundary slice tasks/tasks scaffolds fine (exact equality, not prefix)"
resv_t "$resv_devroot" list --dir tasks/tasks >/dev/null \
	&& ok "the boundary slice tasks/tasks lists fine after scaffolding" \
	|| bad "the boundary slice tasks/tasks lists fine after scaffolding"
rm -rf "$resv_root"

section "store seam: lint consults every structurally grounded project repo"
# The structural consult: a store-slice board's consulted set is its
# resolved ground plus every structurally existing slice's ground (the
# dev-root correspondence over every slice carrying current/),
# deduplicated by physical path, one rev-list stream per repo. A hash
# reachable from any consulted repo is silent (the cross-repo citation
# class the migration carried), an unresolvable ground emits a named
# note while the pass proceeds on the resolvable remainder, and a
# wholly unresolvable set keeps the existing no-ground note. Dedicated
# dev root: nothing here may consult the real store.
origin_root="$(mktemp -d)"
origin_devroot="$origin_root/dev"
origin_store="$origin_devroot/tasks"
origin_t() { # <cwd> <args...>: run the CLI from <cwd> under the dedicated dev root
	local cwd="$1"; shift
	(cd "$cwd" && env -u TASKS_DIR -u TASKS_TEST_CLOCK TASKS_DEV_ROOT="$origin_devroot" "$TASKS_BIN" "$@")
}
mkdir -p "$origin_devroot/projA" "$origin_devroot/projB" "$origin_store"
git -C "$origin_devroot/projA" init -q
git -C "$origin_devroot/projA" config user.email origin@invalid
git -C "$origin_devroot/projA" config user.name "Origin Probe"
echo one >"$origin_devroot/projA/one.txt"
git -C "$origin_devroot/projA" add one.txt
git -C "$origin_devroot/projA" commit -qm "one"
origin_a_hash="$(git -C "$origin_devroot/projA" rev-parse HEAD)"
git -C "$origin_devroot/projB" init -q
git -C "$origin_devroot/projB" config user.email origin@invalid
git -C "$origin_devroot/projB" config user.name "Origin Probe"
echo two >"$origin_devroot/projB/two.txt"
git -C "$origin_devroot/projB" add two.txt
git -C "$origin_devroot/projB" commit -qm "two"
origin_b_hash="$(git -C "$origin_devroot/projB" rev-parse HEAD)"
origin_t "$origin_devroot/projA" init >/dev/null
origin_t "$origin_devroot/projB" init >/dev/null
f_origin="$origin_store/projA/current/20260606-0900-origin-probe.md"
printf '%s\n' '# Task: Origin Probe' '' '**Created:** 2026-06-06 09:00' '**Status:** Triage' '**Priority:** Low' '**Progress:** 0%' '**Owner:**' '**Updated:** 2026-06-06 09:30' '' '## Table of Contents' '' '## Objective' '' '## Success Criteria' '' '## Work Log' '' '- landed commit '"$origin_a_hash"' on the branch' '- landed commit '"$origin_b_hash"' in the sibling repo' '' '## Execution Log' >"$f_origin"
printf '%s\n' 'commit deadbee95 pushed to origin' >>"$f_origin"

# The union resolves the cross-repo citation: the hash living only in
# projB's history is reachable through the sibling project's consulted
# ground, and only the genuinely unreachable hash reports.
lint_out="$(origin_t "$origin_devroot/projA" lint 2>&1 || true)"
assert_not_contains "a ground-reachable hash stays silent under the origin union" "$lint_out" "$origin_a_hash"
assert_not_contains "a hash reachable from the sibling project's ground stays silent" "$lint_out" "$origin_b_hash"
assert_contains "a hash unreachable from every consulted repo reports hard" "$lint_out" "recorded commit deadbee95"
assert_contains "the unreachable verdict names the structural consult" "$lint_out" "unreachable from the board's repo and every structurally grounded project repo"
assert_not_contains "a fully resolvable consulted set emits no note" "$lint_out" "push-reconcile skipped"

# The planted-symlink geometry, hermetic: a scratch repository OUTSIDE
# the dev root, named into it by a dev-root symlink as a slice's ground
# spelling, its recorded commit cited on the scratch board resolving
# through the consult; a second spelling of the same physical repo (its
# real path, beside the symlink) proves the physical-path dedup, the
# consult admitting the project once.
outside_root="$(mktemp -d)"
outside_repo="$outside_root/extrepo"
mkdir -p "$outside_repo"
git -C "$outside_repo" init -q
git -C "$outside_repo" config user.email origin@invalid
git -C "$outside_repo" config user.name "Origin Probe"
echo ext >"$outside_repo/ext.txt"
git -C "$outside_repo" add ext.txt
git -C "$outside_repo" commit -qm "ext"
outside_hash="$(git -C "$outside_repo" rev-parse HEAD)"
mkdir -p "$origin_store/ext/current" "$origin_store/twin/current"
ln -s "$outside_repo" "$origin_devroot/ext"
ln -s "$outside_repo" "$origin_devroot/twin"
f_ext="$origin_store/projA/current/20260606-0910-ext-probe.md"
printf '%s\n' '# Task: Ext Probe' '' '**Created:** 2026-06-06 09:00' '**Status:** Triage' '**Priority:** Low' '**Progress:** 0%' '**Owner:**' '**Updated:** 2026-06-06 09:30' '' '## Table of Contents' '' '## Objective' '' '## Success Criteria' '' '## Work Log' '' '- landed commit '"$outside_hash"' in the external repo' '' '## Execution Log' >"$f_ext"
lint_out="$(origin_t "$origin_devroot/projA" lint 2>&1 || true)"
assert_not_contains "a hash reachable only through a dev-root symlink's target stays silent" "$lint_out" "$outside_hash"
# The dedup observable: with the physical target degraded to a
# non-repository directory, the not-a-work-tree note names the physical
# path exactly once though two dev-root spellings name it; the second
# spelling is dropped by the consult_seen key before it can emit its
# own note.
mv "$outside_repo" "$outside_repo.saved"
mkdir "$outside_repo"
lint_out="$(origin_t "$origin_devroot/projA" lint 2>&1 || true)"
outside_notes="$(grep -Fc "unresolvable origin $outside_repo (not a git work tree)" <<<"$lint_out" || true)"
assert_eq "two dev-root spellings of one physical repo consult once" 1 "$outside_notes"
assert_contains "the symlinked citation reports advisory while its physical target is no work tree" "$lint_out" "ADVISORY current/20260606-0910-ext-probe.md: recorded commit $outside_hash"
doc_out="$(origin_t "$origin_devroot/projA" doctor)"
doc_ext="$(grep -Fc "ORIGIN_UNRESOLVABLE ext: unresolvable origin $outside_repo (not a git work tree; restore the repository or re-plant the dev-root spelling so the reachability consult can read it)" <<<"$doc_out" || true)"
assert_eq "two dev-root spellings of one degraded repo report one doctor finding" 1 "$doc_ext"
rm -rf "$outside_repo"
mv "$outside_repo.saved" "$outside_repo"
# Either spelling alone suffices: with the symlink removed, the
# real-path spelling still grounds the consult and the citation
# resolves.
rm "$origin_devroot/ext"
lint_out="$(origin_t "$origin_devroot/projA" lint 2>&1 || true)"
assert_not_contains "the real-path spelling alone still resolves the citation" "$lint_out" "$outside_hash"
rm "$origin_devroot/twin" "$f_ext"
rm -rf "$origin_store/ext" "$origin_store/twin" "$outside_root"

# A ground absent on disk drops its slice from the consult; the pass
# proceeds on the resolvable remainder, so the origin-resident hash
# falls back to a hard finding rather than vanishing with the repo.
mv "$origin_devroot/projB" "$origin_devroot/projB.saved"
lint_out="$(origin_t "$origin_devroot/projA" lint 2>&1 || true)"
assert_not_contains "an absent ground consults no origin" "$lint_out" "unresolvable origin"
assert_contains "the origin-resident hash reports hard while its ground is absent" "$lint_out" "HARD current/20260606-0900-origin-probe.md: recorded commit $origin_b_hash"
# A dangling dev-root spelling (the planted-symlink geometry when its
# target vanishes) names its absent target and is dropped the same way.
ln -s projB.away "$origin_devroot/projB"
lint_out="$(origin_t "$origin_devroot/projA" lint 2>&1 || true)"
assert_contains "a dangling dev-root spelling emits the absent-on-disk note" "$lint_out" "unresolvable origin $origin_devroot/projB.away (absent on disk)"
assert_contains "the origin-resident hash reports advisory while its ground dangles" "$lint_out" "ADVISORY current/20260606-0900-origin-probe.md: recorded commit $origin_b_hash"
assert_contains "the doctor reports the absent-on-disk origin finding with its remediation" "$(origin_t "$origin_devroot/projA" doctor)" "ORIGIN_UNRESOLVABLE projB: unresolvable origin $origin_devroot/projB.away (absent on disk; restore the repository or re-plant the dev-root spelling so the reachability consult can read it)"
rm "$origin_devroot/projB"
mv "$origin_devroot/projB.saved" "$origin_devroot/projB"

# An origin that exists but is no work tree is named the same way.
rm -rf "$origin_devroot/projB"
mkdir "$origin_devroot/projB"
lint_rc=0
lint_out="$(origin_t "$origin_devroot/projA" lint 2>&1)" || lint_rc=$?
assert_contains "a non-repository ground emits the named note" "$lint_out" "unresolvable origin $origin_devroot/projB (not a git work tree)"
assert_contains "the origin-resident hash reports advisory while its origin is no work tree" "$lint_out" "ADVISORY current/20260606-0900-origin-probe.md: recorded commit $origin_b_hash"
assert_eq "a degraded consult's lint run exits 0 (the exit signal stays content-attributable)" "0" "$lint_rc"
origin_doc="$(origin_t "$origin_devroot/projA" doctor)"
assert_contains "the doctor reports the not-a-work-tree origin finding with its remediation" "$origin_doc" "ORIGIN_UNRESOLVABLE projB: unresolvable origin $origin_devroot/projB (not a git work tree; restore the repository or re-plant the dev-root spelling so the reachability consult can read it)"
doc_rc=0; origin_t "$origin_devroot/projA" doctor >/dev/null 2>&1 || doc_rc=1
assert_eq "the doctor keeps exit 0 with origin findings present" "0" "$doc_rc"
origin_json="$(origin_t "$origin_devroot/projA" doctor --json)"
assert_contains "the doctor --json record carries code, file, and detail for the degraded origin" "$origin_json" '{"code":"ORIGIN_UNRESOLVABLE","file":"projB","detail":"unresolvable origin '"$origin_devroot"'/projB (not a git work tree; restore the repository or re-plant the dev-root spelling so the reachability consult can read it)"}'
assert_contains "the doctor --json counts carry the origin class at one" "$origin_json" '"ORIGIN_UNRESOLVABLE":1'
rm -rf "$origin_devroot/projB"
mkdir "$origin_devroot/projB"
git -C "$origin_devroot/projB" init -q

# An origin that resolves but has no commits contributes nothing and
# names its emptiness, while the committing ground still carries the
# verdict.
lint_out="$(origin_t "$origin_devroot/projA" lint 2>&1 || true)"
assert_contains "an empty ground emits the no-commits note" "$lint_out" "origin $origin_devroot/projB resolved but contributes no commits"
assert_not_contains "the committing ground still carries the verdict (no history skip)" "$lint_out" "no reachable git history found"
assert_contains "the origin-resident hash reports hard while its origin has no commits" "$lint_out" "HARD current/20260606-0900-origin-probe.md: recorded commit $origin_b_hash"
assert_not_contains "an empty origin fires no doctor finding" "$(origin_t "$origin_devroot/projA" doctor)" "ORIGIN_UNRESOLVABLE"

# With no consulted repo carrying commits at all, each member names its
# emptiness and the aggregate skip note names the consulted set.
rm -rf "$origin_devroot/projA/.git"
git -C "$origin_devroot/projA" init -q
lint_out="$(origin_t "$origin_devroot/projA" lint 2>&1 || true)"
assert_contains "an empty ground member names its own no-commits note" "$lint_out" "origin $origin_devroot/projA resolved but contributes no commits"
assert_contains "the aggregate skip note names every consulted repo" "$lint_out" "no reachable git history found from $origin_devroot/projA, $origin_devroot/projB"
assert_not_contains "a consulted set with no commits reports no reachability finding" "$lint_out" "unreachable from"
assert_not_contains "a consulted set with no commits reports no doctor origin finding" "$(origin_t "$origin_devroot/projA" doctor)" "ORIGIN_UNRESOLVABLE"

# The mixed ground-failure fixture: a .tasksrc-grounded board whose
# ground sits outside the dev-root correspondence and is no git work
# tree while the structural origins resolve — the silent edge the
# origin notes never named, chain-resolved so the marker leg binds the
# ground for both surfaces.
mkdir -p "$origin_root/mixedrepo"
printf 'project: mixedproj\n' > "$origin_root/mixedrepo/.tasksrc"
origin_t "$origin_root/mixedrepo" init >/dev/null
# The aggregate fixture left every consulted repo empty; a fresh commit
# in projA restores the history the mixed verdict needs to fire.
echo three >"$origin_devroot/projA/three.txt"
git -C "$origin_devroot/projA" add three.txt
git -C "$origin_devroot/projA" commit -qm "three"
f_mixed="$origin_store/mixedproj/current/20260606-0920-mixed-probe.md"
printf '%s\n' '# Task: Mixed Probe' '' '**Created:** 2026-06-06 09:00' '**Status:** Triage' '**Priority:** Low' '**Progress:** 0%' '**Owner:**' '**Updated:** 2026-06-06 09:30' '' '## Table of Contents' '' '## Objective' '' '## Success Criteria' '' '## Work Log' '' '- landed commit '"$origin_b_hash"' in the sibling repo' '' '## Execution Log' >"$f_mixed"
printf '%s\n' 'commit deadbee93 pushed to origin' >>"$f_mixed"
lint_rc=0
lint_out="$(origin_t "$origin_root/mixedrepo" lint 2>&1)" || lint_rc=$?
assert_contains "a failed marker ground emits the named ground note" "$lint_out" "unresolvable ground $origin_root/mixedrepo (not a git work tree)"
assert_contains "the failed ground's verdict reports advisory" "$lint_out" "ADVISORY current/20260606-0920-mixed-probe.md: recorded commit deadbee93"
assert_eq "the failed ground's consult demotes the lint exit to 0" "0" "$lint_rc"
assert_contains "the conditioned verdict drops the board's repo from a groundless consult" "$lint_out" "is unreachable from every structurally grounded project repo"
assert_not_contains "the conditioned verdict never claims the board's repo without a ground" "$lint_out" "the board's repo and"
assert_contains "the doctor reports the failed-ground finding with its remediation" "$(origin_t "$origin_root/mixedrepo" doctor)" "ORIGIN_UNRESOLVABLE mixedproj: unresolvable ground $origin_root/mixedrepo (not a git work tree; fix the project's ground so the reachability consult can read it)"
rm -rf "$origin_root"

section "store seam: a wholly unresolvable consulted set keeps the no-ground note"
# A sole non-repository ground with no other slice naming a work tree:
# every consulted member is named and the no-ground skip note stands,
# with no reachability verdict fabricated from the degraded set.
ghost_root="$(mktemp -d)"
ghost_devroot="$ghost_root/dev"
mkdir -p "$ghost_devroot/projC" "$ghost_devroot/tasks"
printf 'project: projC\n' > "$ghost_devroot/projC/.tasksrc"
(cd "$ghost_devroot/projC" && env -u TASKS_DIR -u TASKS_TEST_CLOCK TASKS_DEV_ROOT="$ghost_devroot" "$TASKS_BIN" init) >/dev/null
f_ghost="$ghost_devroot/tasks/projC/current/20260607-0900-ghost-probe.md"
printf '%s\n' '# Task: Ghost Probe' '' '**Created:** 2026-06-07 09:00' '**Status:** Triage' '**Priority:** Low' '**Progress:** 0%' '**Owner:**' '**Updated:** 2026-06-07 09:30' '' '## Table of Contents' '' '## Objective' '' '## Success Criteria' '' '## Work Log' '' '- commit deadbee94 pushed to origin' '' '## Execution Log' >"$f_ghost"
lint_out="$(cd "$ghost_devroot/projC" && env -u TASKS_DIR -u TASKS_TEST_CLOCK TASKS_DEV_ROOT="$ghost_devroot" "$TASKS_BIN" lint 2>&1 || true)"
assert_contains "the non-repository sole ground emits the named note" "$lint_out" "unresolvable origin $ghost_devroot/projC (not a git work tree)"
assert_contains "a wholly unresolvable set keeps the no-ground skip note" "$lint_out" "no project repository resolved"
assert_not_contains "a wholly unresolvable set reports no reachability finding" "$lint_out" "unreachable from"
rm -rf "$ghost_root"

section "store seam: bare repos and no-git cwds refuse with the no-board error"
# Derivation yields nothing for a bare repository and for a directory
# with no git work tree, so nothing in the chain resolves and the verbs
# die with the named no-board error (the seam review's fixture gap,
# retained under the retired-resolution semantics).
seam_bare="$(mktemp -d)"
git -C "$seam_bare" init -q --bare
if seam_t "$seam_bare" log nowhere.md --from probe "message" </dev/null >/dev/null 2>&1; then
	bad "a bare repository outside the dev root refuses the unpinned write"
else
	ok "a bare repository outside the dev root refuses the unpinned write"
fi
seam_nogit="$(mktemp -d)"
if seam_t "$seam_nogit" log nowhere.md --from probe "message" </dev/null >/dev/null 2>&1; then
	bad "a directory with no git repository refuses the unpinned write"
else
	ok "a directory with no git repository refuses the unpinned write"
fi
rm -rf "$seam_bare" "$seam_nogit"

section "global dashboard: render --global writes the store-root parent"
# The store-root parent aggregates every slice carrying the structural
# current/ layout and skips directories without it, registry-independent
# (the scratch store carries no mapping.yaml at all, so every rendered
# slice exercises the structural rule). Dedicated dev root: TASKS_DEV_ROOT
# must scope the render to the scratch store, never the real one. All
# fixtures are created under the sanctioned clock seam so every stamp,
# filename, and row byte is deterministic.
glob_root="$(mktemp -d)"
glob_devroot="$glob_root/dev"
glob_store="$glob_devroot/tasks"
glob_t() { # <args...>: run the CLI against the scratch store under its dedicated dev root
	env -u TASKS_DIR -u TASKS_TEST_CLOCK TASKS_DEV_ROOT="$glob_devroot" "$TASKS_BIN" "$@"
}
glob_clock_t() { # <tasks_dir> <clock> <args...>: run the CLI clock-pinned on one scratch slice
	local dir="$1" clock="$2"; shift 2
	env TASKS_DIR="$dir" TASKS_TEST_CLOCK="$clock" TASKS_DEV_ROOT="$glob_devroot" "$TASKS_BIN" "$@"
}
glob_render_t() { # render --global with the clock pinned through the seam's global extension
	env -u TASKS_DIR TASKS_TEST_CLOCK="2026-06-15 12:00" TASKS_DEV_ROOT="$glob_devroot" "$TASKS_BIN" render --global
}
glob_needle='](./current/'
glob_repl_alpha='](alpha/current/'
glob_repl_beta='](beta/current/'
mkdir -p "$glob_store/alpha" "$glob_store/beta" "$glob_store/gamma"
glob_t init --dir "$glob_store/alpha" >/dev/null
glob_t init --dir "$glob_store/beta" >/dev/null
f_al1="$(wrapped_path glob_clock_t "$glob_store/alpha" "2026-06-14 10:00" new --name "Alpha In Progress" --status "In Progress" --priority High)"
glob_clock_t "$glob_store/alpha" "2026-06-14 10:00" set "$f_al1" Progress=40% >/dev/null
f_al2="$(wrapped_path glob_clock_t "$glob_store/alpha" "2026-06-10 09:00" new --name "Alpha Blocked Task")"
glob_clock_t "$glob_store/alpha" "2026-06-10 09:00" set "$f_al2" Status=Blocked "Status Reason=waiting on the upstream contract" >/dev/null
f_al3="$(wrapped_path glob_clock_t "$glob_store/alpha" "2026-06-13 08:00" new --name "Alpha High Triage" --priority High)"
f_al4="$(wrapped_path glob_clock_t "$glob_store/alpha" "2026-06-13 09:00" new --name "Alpha Medium Triage")"
f_al5="$(wrapped_path glob_clock_t "$glob_store/alpha" "2026-05-01 09:00" new --name "Alpha Aged Task" --priority Low)"
f_al6="$(wrapped_path glob_clock_t "$glob_store/alpha" "2026-06-11 08:00" new --name "Alpha Cancelled Task")"
glob_clock_t "$glob_store/alpha" "2026-06-11 08:00" set "$f_al6" Status=Cancelled "Status Reason=obsolete approach" >/dev/null
f_be1="$(wrapped_path glob_clock_t "$glob_store/beta" "2026-06-12 10:00" new --name "Beta High Ready" --status Ready --priority High)"
f_be2="$(wrapped_path glob_clock_t "$glob_store/beta" "2026-06-14 11:00" new --name "Beta In Progress" --status "In Progress")"
glob_clock_t "$glob_store/beta" "2026-06-14 11:00" set "$f_be2" Progress=25% >/dev/null
f_be3="$(wrapped_path glob_clock_t "$glob_store/beta" "2026-05-10 08:00" new --name "Beta Old Blocked")"
glob_clock_t "$glob_store/beta" "2026-05-10 08:00" set "$f_be3" Status=Blocked "Status Reason=stale upstream contract" >/dev/null
glob_al1_id="$(id_of "$f_al1")"; glob_al2_id="$(id_of "$f_al2")"; glob_al3_id="$(id_of "$f_al3")"
glob_al5_id="$(id_of "$f_al5")"; glob_al6_id="$(id_of "$f_al6")"; glob_be1_id="$(id_of "$f_be1")"
glob_be2_id="$(id_of "$f_be2")"; glob_be3_id="$(id_of "$f_be3")"
# The delta slice carries the signal-completion fixtures: churn and
# failure fixtures for the Stalled scan (quiet under the default
# thresholds, loud under this section's small TASKS_STUCK_* seams),
# sidecar debris of every STALE_CLAIM structural class plus a
# TTL-expired sidecar, an active claim on an aged task (the
# aging-not-debris case), an aged task carrying unticked criteria (the
# criteria-are-not-debris case), and the aging threshold-crossing pair
# (exactly at the cutoff stays quiet, one minute older fires).
glob_stuck_ev() { # <ts> <type> <task-rel> [json-extras...]: append one schema-valid ledger record to delta's events.log
	local ts="$1" typ="$2" rel="$3" cls="audit" f
	shift 3
	case "$typ" in claim.*) cls="recovery" ;; esac
	{ printf '{"schema_version":1,"ts":"%s","class":"%s","type":"%s","session":"sess-glob","task":"%s"' "$ts" "$cls" "$typ" "$rel"
		for f in "$@"; do printf ',%s' "$f"; done
		printf '}\n'
	} >>"$glob_store/delta/events.log"
}
glob_entries="$(mktemp)"
mkdir -p "$glob_store/delta"
glob_t init --dir "$glob_store/delta" >/dev/null
f_st1="$(wrapped_path glob_clock_t "$glob_store/delta" "2026-06-14 09:00" new --name "Stuck One Churn" --status "In Progress" --priority Low)"
printf 'worker-h1\ngeneration 0123456789abcdef\ncreated 2026-06-15 08:00\n' >"$f_st1.claim"
glob_stuck_ev "2026-06-14 09:00" "claim.acquired" "${f_st1#"$glob_store/delta/"}" '"generation":"0123456789abcdef"'
:>"$glob_entries"
for m in 09 10 11; do
	printf '### 2026-06-14 %s:30: worker-h1: churning pass %s\n\nstill grinding %s\n\n' "$m" "$m" "$m" >>"$glob_entries"
done
worklog_insert "$f_st1" "$glob_entries"
# The H1 flag embeds the Owner header verbatim, so the fixture's owner
# carries a pipe: the view must escape it, not let it split the row.
sed -i 's/^\*\*Owner:\*\*.*/**Owner:** worker-h1 | rogue cell/' "$f_st1"
f_st2="$(wrapped_path glob_clock_t "$glob_store/delta" "2026-06-14 09:30" new --name "Stuck Two Identical" --status "In Progress" --priority Low)"
printf 'worker-h2\ngeneration 2222222222222222\ncreated 2026-06-15 08:30\n' >"$f_st2.claim"
glob_stuck_ev "2026-06-14 09:00" "claim.acquired" "${f_st2#"$glob_store/delta/"}" '"generation":"2222222222222222"'
mkdir -p "$glob_store/delta/reports"
printf 'deposit body\n' >"$glob_store/delta/reports/st-2-notes.md"
:>"$glob_entries"
printf '### 2026-06-14 10:00: worker-h2: identical probe\n\n[x](../reports/st-2-notes.md)\n\n' >>"$glob_entries"
printf '### 2026-06-14 10:05: worker-h2: identical probe\n\n[x](../reports/st-2-notes.md)\n\n' >>"$glob_entries"
worklog_insert "$f_st2" "$glob_entries"
# The unclaimed churn counterpart: identical shape to ST-1's fixture
# with no claim sidecar at all — the gate never extracts its entries,
# so the stalled view must stay quiet about it under the same small
# floors that make the claimed fixtures loud.
f_st9="$(wrapped_path glob_clock_t "$glob_store/delta" "2026-06-14 09:45" new --name "Stuck Nine Unclaimed" --status "In Progress" --priority Low)"
:>"$glob_entries"
for m in 09 10 11; do
	printf '### 2026-06-14 %s:30: worker-st9: churning pass %s\n\nstill grinding %s\n\n' "$m" "$m" "$m" >>"$glob_entries"
done
worklog_insert "$f_st9" "$glob_entries"
f_st3="$(wrapped_path glob_clock_t "$glob_store/delta" "2026-06-14 10:00" new --name "Stuck Three Retries" --priority Low)"
glob_stuck_ev "2026-06-15 10:00" "attempt.completed" "${f_st3#"$glob_store/delta/"}" '"worker":"w1"' '"branch":"main"' '"base_sha":"0123456789abcdef0123456789abcdef01234567"' '"checkpoint":"render-pass"' '"report":""' '"outcome":"fail"'
glob_stuck_ev "2026-06-15 10:30" "attempt.completed" "${f_st3#"$glob_store/delta/"}" '"worker":"w1"' '"branch":"main"' '"base_sha":"0123456789abcdef0123456789abcdef01234567"' '"checkpoint":"render-pass"' '"report":""' '"outcome":"fail"'
f_st4="$(wrapped_path glob_clock_t "$glob_store/delta" "2026-06-14 10:30" new --name "Stuck Four Expired" --priority Low)"
printf 'worker-old\ngeneration fedcba9876543210\ncreated 2026-06-01 08:00\n' >"$f_st4.claim"
f_st5="$(wrapped_path glob_clock_t "$glob_store/delta" "2026-06-14 11:00" new --name "Stuck Five Done" --priority Low)"
glob_clock_t "$glob_store/delta" "2026-06-14 11:00" set "$f_st5" Status=Completed Completed="2026-06-14 11:00" >/dev/null
printf 'worker-five\ngeneration 5555555555555555\ncreated 2026-06-14 11:00\n' >"$f_st5.claim"
f_st6="$(wrapped_path glob_clock_t "$glob_store/delta" "2026-06-14 11:30" new --name "Stuck Six Criteria" --priority Low)"
glob_clock_t "$glob_store/delta" "2026-06-14 11:30" set "$f_st6" Updated="2026-05-20 08:00" >/dev/null
sed -i 's/^- \[ \] TODO$/- [x] TODO/' "$f_st6"
glob_st6_tmp="$(mktemp)"
awk '/^## Success Criteria$/ && !done { print; print ""; print "- [ ] first criterion"; print "- [ ] second criterion"; done = 1; next } { print }' "$f_st6" >"$glob_st6_tmp" && mv "$glob_st6_tmp" "$f_st6"
f_st7="$(wrapped_path glob_clock_t "$glob_store/delta" "2026-06-14 12:00" new --name "Stuck Seven Cutoff" --priority Low)"
glob_clock_t "$glob_store/delta" "2026-06-14 12:00" set "$f_st7" Updated="2026-06-01 12:00" >/dev/null
f_st8="$(wrapped_path glob_clock_t "$glob_store/delta" "2026-06-14 12:30" new --name "Stuck Eight Crossing" --priority Low)"
glob_clock_t "$glob_store/delta" "2026-06-14 12:30" set "$f_st8" Updated="2026-06-01 11:59" >/dev/null
f_old1="$(wrapped_path glob_clock_t "$glob_store/delta" "2026-06-14 13:00" new --name "Old One Archived" --priority Low)"
sed -i 's/^- \[ \] TODO$/- [x] TODO/' "$f_old1"
glob_clock_t "$glob_store/delta" "2026-06-14 13:30" close "$f_old1" >/dev/null
glob_clock_t "$glob_store/delta" "2026-06-14 13:30" archive "$f_old1" >/dev/null
printf 'worker-old1\ngeneration a1b2c3d4e5f60718\ncreated 2026-06-01 09:00\n' >"$glob_store/delta/archive/$(basename "$f_old1").claim"
printf 'worker-ghost\ngeneration 0000000000000000\ncreated 2026-06-01 10:00\n' >"$glob_store/delta/current/GHOST-9-20260614-1400-ghost-sidecar.md.claim"
printf 'worker-al5\ngeneration 9e8d7c6b5a4f3e2d\ncreated 2026-06-15 09:00\n' >"$f_al5.claim"
glob_rc=0
glob_render_t >/dev/null 2>&1 || glob_rc=$?
if ((glob_rc == 0)); then ok "render --global exits 0 with a current/-less directory present"; else bad "render --global exits 0 with a current/-less directory present"; fi
[[ -f "$glob_store/dashboard.md" ]] && ok "render --global writes the store-root parent" || bad "render --global writes the store-root parent"
glob_parent="$(cat "$glob_store/dashboard.md")"
assert_contains "the mapping-absent alpha slice renders in the per-project index" "$glob_parent" "[alpha](alpha/dashboard.md)"
assert_contains "the mapping-absent beta slice renders in the per-project index" "$glob_parent" "[beta](beta/dashboard.md)"
assert_not_contains "the current/-less directory is skipped whole" "$glob_parent" "gamma"
assert_not_contains "the pending-link-set slot renders nothing until link sets exist" "$glob_parent" "Pending link sets"
assert_contains "the parent footer carries the newest Updated stamp" "$glob_parent" "*Last updated:"
# The archive fixture carries the store's newest Updated (its close stamp
# at 13:30 beats every current fixture): the parent's newest stamp reads
# the archive lane through the enrich pass, so a parent pass that drops
# the archive files wholesale breaks this pin while the rows-pass archive
# skip itself cannot (the rows selection never carried the stamp).
assert_contains "the parent footer's newest stamp derives from the archive fixture's Updated" "$glob_parent" "*Last updated: 2026-06-14 13:30*"

section "global dashboard: the amended layout (five views, project index, no subset tables)"
# The 2026-12-07 layout ruling: the five signal views are the only task
# rows, every row carrying its project attribution; the per-project index
# links each project's own dashboard.md relative to the store root; the
# per-project subset tables are dropped, the LANE_LATEST footer and the
# reserved pending-link-set slot preserved.
glob_headings="$(grep '^## ' "$glob_store/dashboard.md")"
assert_eq "the parent's only sections are the summary, the five signal views, and the labels view" "## Summary
## High-priority not started
## Blocked
## Stalled
## Aging
## Unowned debris
## Labels" "$glob_headings"
assert_not_contains "no per-project subsection survives the drop" "$glob_parent" "### "
assert_not_contains "the In Progress fixture appears in no parent row" "$glob_parent" "${glob_al1_id}"
assert_not_contains "the second In Progress fixture appears in no parent row" "$glob_parent" "${glob_be2_id}"
assert_contains "the high-priority view header carries the Project column" "$glob_parent" "| Project | Task | Priority | Created | Updated |"
assert_contains "the blocked view header carries the Project column" "$glob_parent" "| Project | Task | Reason | Created | Updated |"
assert_contains "the aging view header carries the Project column" "$glob_parent" "| Project | Task | Updated |"

section "global dashboard: signal-row semantic equivalence and link resolution"
# Each signal-view row carries the child dashboard's row for the same
# task byte-stable modulo the link fields (amendment 1: semantic
# equivalence), which regenerate parent-relative and resolve from the
# store root, with the row's project cell prepended (the 2026-12-07
# attribution ruling); the Blocked view swaps the child's Status cell
# for the Status Reason verbatim, so its expected row is pinned in full.
view_blocked_row="$(awk '/^## Blocked$/{f=1;next} f && /^## /{exit} f' "$glob_store/dashboard.md" | grep -F "${glob_al2_id}")"
assert_eq "the blocked view row carries the project cell, the reason in place of the status, and the child row's fields with parent-relative links" "| alpha | [${glob_al2_id}: Alpha Blocked Task](alpha/current/$(basename "$f_al2")) | waiting on the upstream contract | 2026-06-10 09:00 | 2026-06-10 09:00 |" "$view_blocked_row"
child_ready_row="$(awk '/^## Ready$/{f=1;next} /^## /{f=0} f' "$glob_store/beta/dashboard.md" | grep -F "${glob_be1_id}")"
view_high_row="$(awk '/^## High-priority not started$/{f=1;next} f && /^## /{exit} f' "$glob_store/dashboard.md" | grep -F "${glob_be1_id}")"
assert_eq "the high-priority view row equals the child Ready row with the project cell and parent-relative links" "| beta ${child_ready_row//$glob_needle/$glob_repl_beta}" "$view_high_row"
child_triage_row="$(awk '/^## Triage$/{f=1;next} /^## /{f=0} f' "$glob_store/alpha/dashboard.md" | grep -F "${glob_al3_id}")"
view_triage_row="$(awk '/^## High-priority not started$/{f=1;next} f && /^## /{exit} f' "$glob_store/dashboard.md" | grep -F "${glob_al3_id}")"
assert_eq "the high-priority view merges the Triage High row with the project cell and parent-relative links" "| alpha ${child_triage_row//$glob_needle/$glob_repl_alpha}" "$view_triage_row"
assert_not_contains "the Cancelled row is excluded from the parent" "$glob_parent" "${glob_al6_id}"
assert_not_contains "no board-relative link survives the regeneration" "$glob_parent" "]](./current/"
assert_not_contains "no child-relative reports link survives" "$glob_parent" "]](../reports/"
glob_dead_links=0
while IFS= read -r glob_tgt; do
	[[ "$glob_tgt" == "#"* ]] && continue
	[[ -e "$glob_store/$glob_tgt" ]] || { glob_dead_links=1; break; }
done < <(grep -oP '\]\(\K[^)]+' "$glob_store/dashboard.md" | LC_ALL=C sort -u)
glob_link_count="$(grep -oP '\]\(\K[^)]+' "$glob_store/dashboard.md" | grep -vc '^#')"
if ((glob_dead_links == 0)) && ((glob_link_count > 0)); then ok "every rendered link target resolves from the store root"; else bad "every rendered link target resolves from the store root"; fi

section "global dashboard: blocked and aging signals with summary counts"
glob_blocked_view="$(awk '/^## Blocked$/{f=1;next} f && /^## /{exit} f' "$glob_store/dashboard.md")"
assert_contains "the blocked view carries the first fixture's Status Reason verbatim" "$glob_blocked_view" "waiting on the upstream contract"
assert_contains "the blocked view carries the second fixture's Status Reason verbatim" "$glob_blocked_view" "stale upstream contract"
glob_al2_line="$(grep -n "${glob_al2_id}" <<<"$glob_blocked_view" | head -1 | cut -d: -f1)"
glob_be3_line="$(grep -n "${glob_be3_id}" <<<"$glob_blocked_view" | head -1 | cut -d: -f1)"
if ((glob_be3_line < glob_al2_line)); then ok "the blocked view orders oldest Created first across slices"; else bad "the blocked view orders oldest Created first across slices"; fi
glob_aging_view="$(awk '/^## Aging$/{f=1;next} f && /^## /{exit} f' "$glob_store/dashboard.md")"
assert_contains "the aged Triage fixture lists under Aging" "$glob_aging_view" "${glob_al5_id}"
assert_contains "the aged Blocked fixture lists under Aging" "$glob_aging_view" "${glob_be3_id}"
glob_al5_row="$(grep -F "${glob_al5_id}" <<<"$glob_aging_view")"
assert_eq "the aging view row attributes its project" "| alpha | [${glob_al5_id}: Alpha Aged Task](alpha/current/$(basename "$f_al5")) | 2026-05-01 09:00 |" "$glob_al5_row"
glob_be3_row="$(grep -F "${glob_be3_id}" <<<"$glob_blocked_view")"
assert_eq "the blocked view attributes the cross-slice row to its project" "| beta | [${glob_be3_id}: Beta Old Blocked](beta/current/$(basename "$f_be3")) | stale upstream contract | 2026-05-10 08:00 | 2026-05-10 08:00 |" "$glob_be3_row"
glob_al5_line="$(grep -n "${glob_al5_id}" <<<"$glob_aging_view" | head -1 | cut -d: -f1)"
glob_be3_line="$(grep -n "${glob_be3_id}" <<<"$glob_aging_view" | head -1 | cut -d: -f1)"
if ((glob_al5_line < glob_be3_line)); then ok "the aging view orders oldest Updated first"; else bad "the aging view orders oldest Updated first"; fi
assert_not_contains "fresh rows stay out of the aging view" "$glob_aging_view" "${glob_al1_id}"
assert_contains "the summary high-priority count matches the view" "$glob_parent" "| [High-priority not started](#high-priority-not-started) | 2 |"
assert_contains "the summary blocked count matches the view" "$glob_parent" "| [Blocked](#blocked) | 2 |"
assert_contains "the summary stalled count reads zero" "$glob_parent" "| [Stalled](#stalled) | 0 |"
assert_contains "the summary aging count matches the view" "$glob_parent" "| [Aging](#aging) | 4 |"
assert_contains "the summary debris count matches the default-render view" "$glob_parent" "| [Unowned debris](#unowned-debris) | 4 |"

section "global dashboard: the stalled signal aggregates H1-H3 and excludes H4"
# The Stalled view runs the stuck verb's own classification per slice
# (default thresholds with the TASKS_STUCK_* seams honored) and lists
# each flag with its evidence digest under the parent-relative link
# rule; H4 stays single-board by design (the metrics ledger attributes
# tokens to bare task IDs with no board qualifier) and the view says
# so. The signal-env render raises no seam it does not name.
glob_sig_t() { # render/read --global under the signal fixtures' seams (small stuck floors, a 10-hour claim TTL)
	env -u TASKS_DIR TASKS_TEST_CLOCK="2026-06-15 12:00" TASKS_DEV_ROOT="$glob_devroot" \
		TASKS_STUCK_LOGGED_EVENTS=3 TASKS_STUCK_REPEAT_IDENTICAL=2 TASKS_STUCK_UNCHANGED_FAILURE=2 \
		TASKS_STUCK_STALL_MINUTES=1 TASKS_CLAIM_TTL_MINUTES=600 "$TASKS_BIN" "$@"
}
glob_rc=0
# the delta-slice stuck fixtures' IDs are derived below, after the
# fixtures exist (the alpha and beta derivations above precede their
# own creations' uses at the same depth)

glob_sig_t render --global >/dev/null 2>&1 || glob_rc=$?
if ((glob_rc == 0)); then ok "the signal-env render exits 0"; else bad "the signal-env render exits 0"; fi
glob_parent="$(cat "$glob_store/dashboard.md")"
glob_stalled_view="$(awk '/^## Stalled$/{f=1;next} f && /^## /{exit} f' "$glob_store/dashboard.md")"
assert_contains "the stalled view carries the H1 churn flag" "$glob_stalled_view" "H1 current/$(basename "$f_st1"): churn without progress"
assert_contains "the H1 evidence cites the churn stamps" "$glob_stalled_view" "entries at 2026-06-14 09:30 2026-06-14 10:30 2026-06-14 11:30"
assert_contains "the stalled view carries the H2 identical-actions flag" "$glob_stalled_view" "2 identical recorded actions by worker-h2"
assert_contains "the H2 digest's reports link regenerates parent-relative" "$glob_stalled_view" "](delta/reports/st-2-notes.md)"
assert_not_contains "no board-relative reports link survives in the stalled view" "$glob_stalled_view" "](../reports/"
assert_contains "the stalled view carries the H3 unchanged-failure flag" "$glob_stalled_view" "H3 current/$(basename "$f_st3"): 2 failed attempts against an unchanged failure signature"
glob_st1_id="$(id_of "$f_st1")"; glob_st3_id="$(id_of "$f_st3")"; glob_st6_id="$(id_of "$f_st6")"
glob_st7_id="$(id_of "$f_st7")"; glob_st8_id="$(id_of "$f_st8")"; glob_st9_id="$(id_of "$f_st9")"
glob_st1_row="$(grep -F "${glob_st1_id}" <<<"$glob_stalled_view")"
[[ "$glob_st1_row" == "| delta | "* ]] && ok "the stalled view's churn row attributes its project" || bad "the stalled view's churn row attributes its project"
assert_contains "the owner pipe escapes inside the stalled row instead of splitting it" "$glob_st1_row" "owner worker-h1 \\| rogue cell"
glob_st1_cells="$(awk -F' \\| ' '{print NF}' <<<"$glob_st1_row")"
assert_eq "the pipe-bearing owner leaves the stalled row at four cells" "4" "$glob_st1_cells"
glob_st3_row="$(grep -F "${glob_st3_id}" <<<"$glob_stalled_view")"
[[ "$glob_st3_row" == "| delta | "* ]] && ok "the stalled view's retry row attributes its project" || bad "the stalled view's retry row attributes its project"
assert_not_contains "the stalled view carries no sibling-slice rows" "$glob_stalled_view" "alpha"
assert_not_contains "an unclaimed task's identical churn stays out of the stalled view" "$glob_stalled_view" "${glob_st9_id}"
assert_contains "the stalled view prints the H4 exclusion note" "$glob_stalled_view" "H4"
assert_contains "the H4 exclusion note names the attribution gap" "$glob_stalled_view" "no board qualifier"
assert_contains "the summary stalled count matches the view" "$glob_parent" "| [Stalled](#stalled) | 3 |"

section "global dashboard: the debris scan and the aging threshold crossing"
# The debris view lists the doctor's three STALE_CLAIM structural
# classes plus claim-TTL-expired sidecars on non-terminal tasks (the
# same claim_created_is_expired arithmetic the claims verbs report),
# each row naming its class; an active claim on an aged task stays
# Aging's row, an aged task's unticked criteria stay out of the debris
# view, and the crossing pair pins the threshold itself (exactly
# at the cutoff stays quiet, one minute older fires).
glob_debris_view="$(awk '/^## Unowned debris$/{f=1;next} f && /^## /{exit} f' "$glob_store/dashboard.md")"
glob_aging_view="$(awk '/^## Aging$/{f=1;next} f && /^## /{exit} f' "$glob_store/dashboard.md")"
assert_contains "the summary debris count matches the view" "$glob_parent" "| [Unowned debris](#unowned-debris) | 4 |"
assert_contains "the debris view lists the orphan sidecar as no-task-file" "$glob_debris_view" "no-task-file"
assert_contains "the debris view lists the archived-task class" "$glob_debris_view" "archived-task"
assert_contains "the debris view lists the terminal-task class" "$glob_debris_view" "terminal-task"
assert_contains "the debris view lists the ttl-expired class" "$glob_debris_view" "ttl-expired"
# The sidecar-class detail cells carry the doctor's shared wording (one
# classification authority feeds both surfaces, so the debris side pins
# the doctor's strings and wording drift in either surface fails a pin).
assert_contains "the debris orphan row carries the doctor's shared detail wording" "$glob_debris_view" "claim sidecar with no task file"
assert_contains "the debris archived row carries the doctor's shared detail wording" "$glob_debris_view" "claim sidecar on archived task"
assert_contains "the debris terminal row carries the doctor's shared detail wording" "$glob_debris_view" "stale claim sidecar on Completed task"
assert_contains "the orphan-sidecar row links the sidecar itself" "$glob_debris_view" "[GHOST-9-20260614-1400-ghost-sidecar.md.claim](delta/current/GHOST-9-20260614-1400-ghost-sidecar.md.claim)"
assert_not_contains "the aged task's unticked criteria stay out of the debris view" "$glob_debris_view" "${glob_st6_id}"
assert_not_contains "the active claim on the aged task is not debris" "$glob_debris_view" "${glob_al5_id}"
assert_contains "the crossing fixture lists under Aging" "$glob_aging_view" "${glob_st8_id}"
assert_not_contains "the exact-cutoff fixture stays out of the Aging view" "$glob_aging_view" "${glob_st7_id}"
assert_contains "the summary aging count matches the view" "$glob_parent" "| [Aging](#aging) | 4 |"

section "global dashboard: the JSON signals carry the stalled and debris rows consistently"
# The envelope's stalled rows carry the flag and evidence fields and
# close with their project attribution; the debris rows are
# project/class/item/detail records (a sidecar with no task file has no
# task row to borrow); every signal's count equals its rows length.
glob_rc=0
glob_sig_json="$(glob_sig_t dashboard --global --json 2>/dev/null)" || glob_rc=$?
if ((glob_rc == 0)); then ok "the signal-env JSON read exits 0"; else bad "the signal-env JSON read exits 0"; fi
glob_signal_state="$(printf '%s\n' "$glob_sig_json" | python3 -c 'import json, sys; s = json.load(sys.stdin)["signals"]; print(" ".join("%s=%d/%d" % (k, s[k]["count"], len(s[k]["rows"])) for k in ("high_priority_not_started", "blocked", "stalled", "aging", "unowned_debris")))' 2>/dev/null)"
assert_eq "every JSON signal's count equals its rows length" "high_priority_not_started=2/2 blocked=2/2 stalled=3/3 aging=4/4 unowned_debris=4/4" "$glob_signal_state"
assert_contains "the JSON stalled rows carry the flag field" "$glob_sig_json" "\"flag\":\"H1 current/${glob_st1_id}"
assert_contains "the JSON stalled rows carry the evidence field" "$glob_sig_json" '"evidence":"entries at'
glob_st1_json="$(grep -o "{\"id\":\"${glob_st1_id}\"[^}]*}" <<<"$glob_sig_json" | head -1)"
assert_contains "the JSON stalled row closes with its project attribution" "$glob_st1_json" '"project":"delta"}'
assert_contains "the JSON debris rows carry the class and detail" "$glob_sig_json" '"class":"no-task-file"'
assert_contains "the JSON stalled count matches the view" "$glob_sig_json" '"stalled":{"count":3'
assert_contains "the JSON debris count matches the view" "$glob_sig_json" '"unowned_debris":{"count":4'

section "global dashboard: the stalled and claim-TTL seams move the signals"
# The global render honors the same TASKS_STUCK_* seams (raised floors
# quiet every fixture flag) and the TASKS_CLAIM_TTL_MINUTES seam the
# claims verbs use: a one-minute TTL expires every fixture claim, which
# quiets the claim-window flags, keeps the ledger-driven flag, and
# moves the expired sidecars into the debris view (the aged task's
# active claim included).
glob_rc=0
env -u TASKS_DIR TASKS_TEST_CLOCK="2026-06-15 12:00" TASKS_DEV_ROOT="$glob_devroot" \
	TASKS_STUCK_LOGGED_EVENTS=99 TASKS_STUCK_REPEAT_IDENTICAL=99 TASKS_STUCK_UNCHANGED_FAILURE=99 \
	TASKS_CLAIM_TTL_MINUTES=600 "$TASKS_BIN" render --global >/dev/null 2>&1 || glob_rc=$?
if ((glob_rc == 0)); then ok "the raised-floor render exits 0"; else bad "the raised-floor render exits 0"; fi
assert_contains "the raised floors quiet the stalled signal" "$(cat "$glob_store/dashboard.md")" "| [Stalled](#stalled) | 0 |"
assert_not_contains "the raised-floor view carries no flags" "$(awk '/^## Stalled$/{f=1;next} f && /^## /{exit} f' "$glob_store/dashboard.md")" "churn without progress"
glob_rc=0
env -u TASKS_DIR TASKS_TEST_CLOCK="2026-06-15 12:00" TASKS_DEV_ROOT="$glob_devroot" \
	TASKS_STUCK_LOGGED_EVENTS=3 TASKS_STUCK_REPEAT_IDENTICAL=2 TASKS_STUCK_UNCHANGED_FAILURE=2 \
	TASKS_STUCK_STALL_MINUTES=1 TASKS_CLAIM_TTL_MINUTES=1 "$TASKS_BIN" render --global >/dev/null 2>&1 || glob_rc=$?
if ((glob_rc == 0)); then ok "the one-minute-TTL render exits 0"; else bad "the one-minute-TTL render exits 0"; fi
glob_ttl_parent="$(cat "$glob_store/dashboard.md")"
assert_contains "the one-minute TTL quiets the claim-window flags" "$glob_ttl_parent" "| [Stalled](#stalled) | 1 |"
assert_contains "the one-minute TTL keeps the ledger-driven flag" "$(awk '/^## Stalled$/{f=1;next} f && /^## /{exit} f' "$glob_store/dashboard.md")" "H3 current/${glob_st3_id}"
assert_contains "the one-minute TTL moves every fixture claim into the debris view" "$glob_ttl_parent" "| [Unowned debris](#unowned-debris) | 7 |"
assert_contains "the aged task's expired claim lists as ttl-expired debris" "$(awk '/^## Unowned debris$/{f=1;next} f && /^## /{exit} f' "$glob_store/dashboard.md")" "| alpha | ttl-expired | [$(basename "$f_al5").claim]"

section "global dashboard: idempotency under the pinned clock"
# The seam's global extension (amendment 4): TASKS_TEST_CLOCK arms without
# the TASKS_DIR co-gate on a --global invocation, so identical inputs,
# configuration, and evaluation time produce byte-identical output — the
# aging cutoff included.
glob_rc=0
glob_render_t >/dev/null 2>&1 || glob_rc=$?
if ((glob_rc == 0)); then ok "a pinned clock arms on a --global invocation without TASKS_DIR"; else bad "a pinned clock arms on a --global invocation without TASKS_DIR"; fi
glob_first="$(cat "$glob_store/dashboard.md")"
glob_rc=0
glob_render_t >/dev/null 2>&1 || glob_rc=$?
if ((glob_rc == 0)); then ok "the second pinned render exits 0"; else bad "the second pinned render exits 0"; fi
assert_eq "consecutive pinned renders are byte-identical" "$glob_first" "$(cat "$glob_store/dashboard.md")"

section "global dashboard: flag conflicts and the make target"
glob_rc=0
glob_err="$(glob_t render --global --dir "$glob_store/alpha" 2>&1 >/dev/null)" || glob_rc=$?
if ((glob_rc != 0)); then ok "render --global refuses --dir"; else bad "render --global refuses --dir"; fi
assert_contains "the --global/--dir refusal is USAGE-coded" "$glob_err" "(code: USAGE)"
glob_rc=0
glob_err="$(glob_t render --global --project alpha 2>&1 >/dev/null)" || glob_rc=$?
if ((glob_rc != 0)); then ok "render --global refuses --project"; else bad "render --global refuses --project"; fi
assert_contains "the --global/--project refusal is USAGE-coded" "$glob_err" "(code: USAGE)"
glob_rc=0
(cd "$STORE_ROOT" && env TASKS_DEV_ROOT="$glob_devroot" make -s global-dashboard) >/dev/null 2>&1 || glob_rc=$?
if ((glob_rc == 0)); then ok "make global-dashboard exits 0"; else bad "make global-dashboard exits 0"; fi
assert_contains "the make target rendered the scratch store parent in the amended shape" "$(cat "$glob_store/dashboard.md")" "[beta](beta/dashboard.md)"

section "global dashboard: zero intermediate residue on success"
# Every tasks-glob. intermediate the assembly stages (4 plus 2 per slice)
# must be removed on the success path before the commit's trap - EXIT,
# mirroring render_unlocked's rm-before-clear discipline; the delta form
# keeps the pin independent of ambient TMPDIR residue from other suites.
glob_glob_before="$(find "${TMPDIR:-/tmp}" -maxdepth 1 -name 'tasks-glob.*' | wc -l)"
glob_rc=0
glob_render_t >/dev/null 2>&1 || glob_rc=$?
if ((glob_rc == 0)); then ok "the residue-probe render exits 0"; else bad "the residue-probe render exits 0"; fi
glob_glob_after="$(find "${TMPDIR:-/tmp}" -maxdepth 1 -name 'tasks-glob.*' | wc -l)"
assert_eq "a successful global render leaves zero tasks-glob residue" "0" "$((glob_glob_after - glob_glob_before))"
rm -rf "$glob_root"

section "global dashboard: the make sweep wires children then global"
# The 2026-12-07 addenda: make render-dashboards renders every board
# slice and then the store-root parent as its final step, and the
# default make command is that sweep (all: render-dashboards), so the
# parent's jump links target freshly rendered child dashboards and the
# sweep's final state is consistent (the zero-dead-links invariant holds
# there). The child renders launch in parallel, so the pinned order is
# children-before-global only (the boards' relative order is
# unconstrained) and a faulted child aborts the sweep before the parent
# renders (the fault probe below pins the abort). BOARDS is overridden
# to the scratch slices so the sweep never
# touches the real store's boards; TASKS_DEV_ROOT scopes the parent
# write to the scratch store.
sweep_root="$(mktemp -d)"
sweep_devroot="$sweep_root/dev"
sweep_store="$sweep_devroot/tasks"
mkdir -p "$sweep_store/alpha/current" "$sweep_store/beta/current"
cat >"$sweep_store/alpha/current/SA-1-20260610-0800-sweep-alpha.md" <<'EOF'
# Task: Sweep Alpha

**Status:** Triage
**Priority:** Low
**Progress:** 0%
**Created:** 2026-06-10 08:00
**Updated:** 2026-06-10 08:00

## Objective
EOF
cat >"$sweep_store/beta/current/SB-1-20260610-0900-sweep-beta.md" <<'EOF'
# Task: Sweep Beta

**Status:** Triage
**Priority:** Low
**Progress:** 0%
**Created:** 2026-06-10 09:00
**Updated:** 2026-06-10 09:00

## Objective
EOF
sweep_rc=0
sweep_out="$(cd "$STORE_ROOT" && env -u TASKS_DIR -u TASKS_TEST_CLOCK TASKS_DEV_ROOT="$sweep_devroot" make -s render-dashboards BOARDS="$sweep_store/alpha $sweep_store/beta" 2>&1)" || sweep_rc=$?
if ((sweep_rc == 0)); then ok "make render-dashboards exits 0 over the scratch slices"; else bad "make render-dashboards exits 0 over the scratch slices"; fi
[[ -f "$sweep_store/alpha/dashboard.md" ]] && ok "the sweep rendered the alpha board dashboard" || bad "the sweep rendered the alpha board dashboard"
[[ -f "$sweep_store/beta/dashboard.md" ]] && ok "the sweep rendered the beta board dashboard" || bad "the sweep rendered the beta board dashboard"
assert_contains "the sweep refreshed the parent with the per-project index" "$(cat "$sweep_store/dashboard.md")" "[alpha](alpha/dashboard.md)"
assert_contains "the swept parent carries the freshly rendered boards' newest stamp" "$(cat "$sweep_store/dashboard.md")" "*Last updated: 2026-06-10 09:00*"
sweep_alpha_line="$(grep -n 'rendering .*alpha' <<<"$sweep_out" | head -1 | cut -d: -f1)"
sweep_beta_line="$(grep -n 'rendering .*beta' <<<"$sweep_out" | head -1 | cut -d: -f1)"
sweep_global_line="$(grep -n 'Rendering the store-root global dashboard' <<<"$sweep_out" | head -1 | cut -d: -f1)"
if [[ -n "$sweep_alpha_line" && -n "$sweep_beta_line" && -n "$sweep_global_line" ]] && ((sweep_alpha_line < sweep_global_line && sweep_beta_line < sweep_global_line)); then ok "the sweep renders every board before the parent (children-before-global; the boards' relative order unconstrained under parallelism)"; else bad "the sweep renders every board before the parent (children-before-global; the boards' relative order unconstrained under parallelism)"; fi
sweep_dead_links=0
while IFS= read -r sweep_tgt; do
	[[ "$sweep_tgt" == "#"* ]] && continue
	[[ -e "$sweep_store/$sweep_tgt" ]] || { sweep_dead_links=1; break; }
done < <(grep -oP '\]\(\K[^)]+' "$sweep_store/dashboard.md" | LC_ALL=C sort -u)
if [[ -f "$sweep_store/dashboard.md" ]] && ((sweep_dead_links == 0)); then ok "the sweep's final parent state carries zero dead links"; else bad "the sweep's final parent state carries zero dead links"; fi
sweep_rc=0
sweep_out="$(cd "$STORE_ROOT" && env -u TASKS_DIR -u TASKS_TEST_CLOCK TASKS_DEV_ROOT="$sweep_devroot" make -s BOARDS="$sweep_store/alpha $sweep_store/beta" 2>&1)" || sweep_rc=$?
if ((sweep_rc == 0)); then ok "bare make runs the render sweep as the default target"; else bad "bare make runs the render sweep as the default target"; fi
sweep_alpha_line="$(grep -n 'rendering .*alpha' <<<"$sweep_out" | head -1 | cut -d: -f1)"
sweep_global_line="$(grep -n 'Rendering the store-root global dashboard' <<<"$sweep_out" | head -1 | cut -d: -f1)"
if [[ -n "$sweep_alpha_line" && -n "$sweep_global_line" ]] && ((sweep_alpha_line < sweep_global_line)); then ok "the default-target sweep still orders children before the parent"; else bad "the default-target sweep still orders children before the parent"; fi

# The faulted-child abort: a BOARDS entry naming a nonexistent directory
# fails its child render, the sweep exits non-zero, and the parent
# dashboard is never rendered (the recipe's wait gates the global
# render). A bare existing directory without current/ is not a fault:
# its render succeeds as an empty board, so the faulted entry must be a
# path that does not exist. A good board rides along so the abort is
# pinned against a sweep that launches real children, not an empty
# BOARDS.
fault_root="$(mktemp -d)"
fault_devroot="$fault_root/dev"
fault_store="$fault_devroot/tasks"
mkdir -p "$fault_store/good/current"
cat >"$fault_store/good/current/SG-1-20260610-1000-sweep-good.md" <<'EOF'
# Task: Sweep Good

**Status:** Triage
**Priority:** Low
**Progress:** 0%
**Created:** 2026-06-10 10:00
**Updated:** 2026-06-10 10:00

## Objective
EOF
fault_rc=0
fault_out="$(cd "$STORE_ROOT" && env -u TASKS_DIR -u TASKS_TEST_CLOCK TASKS_DEV_ROOT="$fault_devroot" make -s render-dashboards BOARDS="$fault_store/good $fault_store/no-such-board" 2>&1)" || fault_rc=$?
if ((fault_rc != 0)); then ok "a faulted child render aborts the sweep non-zero"; else bad "a faulted child render aborts the sweep non-zero"; fi
[[ ! -f "$fault_store/dashboard.md" ]] && ok "the faulted sweep leaves the parent dashboard unrendered" || bad "the faulted sweep leaves the parent dashboard unrendered"
assert_not_contains "the faulted sweep never runs the parent render" "$fault_out" "Rendering the store-root global dashboard"
rm -rf "$fault_root"
rm -rf "$sweep_root"

section "make clean: the derived-dashboard round-trip"

# The clean round-trip pin (the Makefile's clean target): eight scratch
# slices mirror the real store's slice count, the nine derived
# dashboards are hand-planted so the two removal assertions run against
# existing files (an unseeded store would leave them vacuous green),
# the orphaned staging temps are hand-planted at the store root and in
# a slice (a successful render removes its own, so residue only exists
# outside a render window), and the .lock sidecars are claim state
# clean must keep. make clean strips every derived dashboard and the
# residue; the sweep (bare make) regenerates all nine.
clean_root="$(mktemp -d)"
clean_devroot="$clean_root/dev"
clean_store="$clean_devroot/tasks"
clean_boards=""
for clean_n in 1 2 3 4 5 6 7 8; do
	mkdir -p "$clean_store/clean-slice$clean_n/current"
	cat >"$clean_store/clean-slice$clean_n/current/SC-$clean_n-20260611-0800-clean-slice$clean_n.md" <<EOF
# Task: Clean Slice $clean_n

**Status:** Triage
**Priority:** Low
**Progress:** 0%
**Created:** 2026-06-11 08:00
**Updated:** 2026-06-11 08:00

## Objective
EOF
	printf '# Dashboard: clean slice %s (planted seed)\n' "$clean_n" >"$clean_store/clean-slice$clean_n/dashboard.md"
	clean_boards+=" $clean_store/clean-slice$clean_n"
done
clean_boards="${clean_boards# }"
printf '# Dashboard: the clean scratch store parent (planted seed)\n' >"$clean_store/dashboard.md"
: >"$clean_store/dashboard.md.ca11fed"
: >"$clean_store/dashboard.md.0ddba11"
: >"$clean_store/clean-slice1/dashboard.md.beefca"
: >"$clean_store/clean-slice1/.lock"
: >"$clean_store/.lock"
if (cd "$STORE_ROOT" && env -u TASKS_DIR -u TASKS_TEST_CLOCK TASKS_DEV_ROOT="$clean_devroot" make -s clean BOARDS="$clean_boards") >/dev/null 2>&1; then
	ok "make clean exits 0 over the scratch slices"
else
	bad "make clean exits 0 over the scratch slices"
fi
clean_leftover=0
for clean_n in 1 2 3 4 5 6 7 8; do
	[[ -f "$clean_store/clean-slice$clean_n/dashboard.md" ]] && { clean_leftover=1; break; }
done
if ((clean_leftover == 0)); then ok "make clean removes every slice dashboard"; else bad "make clean removes every slice dashboard"; fi
[[ -f "$clean_store/dashboard.md" ]] && bad "make clean removes the store-root parent dashboard" || ok "make clean removes the store-root parent dashboard"
if compgen -G "$clean_store/dashboard.md.*" >/dev/null || compgen -G "$clean_store/clean-slice1/dashboard.md.*" >/dev/null; then
	bad "make clean sweeps the orphaned staging temps at the store root and in the slices"
else
	ok "make clean sweeps the orphaned staging temps at the store root and in the slices"
fi
[[ -f "$clean_store/clean-slice1/.lock" && -f "$clean_store/.lock" ]] && ok "make clean leaves the .lock claim state in place" || bad "make clean leaves the .lock claim state in place"
if (cd "$STORE_ROOT" && env -u TASKS_DIR -u TASKS_TEST_CLOCK TASKS_DEV_ROOT="$clean_devroot" make -s BOARDS="$clean_boards") >/dev/null 2>&1; then
	ok "the round-trip's regeneration sweep exits 0"
else
	bad "the round-trip's regeneration sweep exits 0"
fi
clean_missing=0
for clean_n in 1 2 3 4 5 6 7 8; do
	[[ -f "$clean_store/clean-slice$clean_n/dashboard.md" ]] || { clean_missing=1; break; }
done
if ((clean_missing == 0)); then ok "the regeneration sweep restores all eight slice dashboards"; else bad "the regeneration sweep restores all eight slice dashboards"; fi
[[ -f "$clean_store/dashboard.md" ]] && ok "the regeneration sweep restores the store-root parent dashboard" || bad "the regeneration sweep restores the store-root parent dashboard"
rm -rf "$clean_root"

section "global dashboard: the repair path warns on absent child dashboards"
# The parent's per-project index links every enumerated slice's
# dashboard.md unconditionally; the standalone render --global (the
# make global-dashboard repair path) surfaces each enumerated slice
# whose dashboard.md is absent with exactly one stderr warning naming
# the missing target (the DASH-1-8 review's folded advisory: the
# dead-link state becomes visible at creation), without repairing it or
# refusing. The cadence hook and the read verb stay quiet: the hook
# runs on every write (rendering children is its own cadence), and the
# read neither writes nor repairs.
warn_root="$(mktemp -d)"
warn_devroot="$warn_root/dev"
warn_store="$warn_devroot/tasks"
mkdir -p "$warn_store/alpha/current" "$warn_store/epsilon/current"
cat >"$warn_store/alpha/current/WA-1-20260610-0800-warn-alpha.md" <<'EOF'
# Task: Warn Alpha

**Status:** Triage
**Priority:** Low
**Progress:** 0%
**Created:** 2026-06-10 08:00
**Updated:** 2026-06-10 08:00

## Objective
EOF
cat >"$warn_store/epsilon/current/WE-1-20260610-0830-warn-epsilon.md" <<'EOF'
# Task: Warn Epsilon

**Status:** Triage
**Priority:** Low
**Progress:** 0%
**Created:** 2026-06-10 08:30
**Updated:** 2026-06-10 08:30

## Objective
EOF
env -u TASKS_DIR -u TASKS_TEST_CLOCK TASKS_DEV_ROOT="$warn_devroot" "$TASKS_BIN" render --dir "$warn_store/alpha" >/dev/null
warn_rc=0
warn_err="$(env -u TASKS_DIR -u TASKS_TEST_CLOCK TASKS_TEST_CLOCK="2026-06-15 12:00" TASKS_DEV_ROOT="$warn_devroot" "$TASKS_BIN" render --global 2>&1 >/dev/null)" || warn_rc=$?
if ((warn_rc == 0)); then ok "render --global exits 0 with an absent child dashboard"; else bad "render --global exits 0 with an absent child dashboard"; fi
warn_hits="$(grep -c 'epsilon/dashboard.md' <<<"$warn_err" || true)"
assert_eq "the repair path emits exactly one missing-child warning naming the absent dashboard" "1" "$warn_hits"
assert_contains "the missing-child warning names the repair verb" "$warn_err" "tasks render"
assert_contains "the standing parent still carries the absent slice's index link" "$(cat "$warn_store/dashboard.md")" "[epsilon](epsilon/dashboard.md)"
env -u TASKS_DIR -u TASKS_TEST_CLOCK TASKS_DEV_ROOT="$warn_devroot" "$TASKS_BIN" render --dir "$warn_store/epsilon" >/dev/null
warn_rc=0
warn_err="$(env -u TASKS_DIR -u TASKS_TEST_CLOCK TASKS_TEST_CLOCK="2026-06-15 12:00" TASKS_DEV_ROOT="$warn_devroot" "$TASKS_BIN" render --global 2>&1 >/dev/null)" || warn_rc=$?
if ((warn_rc == 0)); then ok "the re-render after the child dashboard exists exits 0"; else bad "the re-render after the child dashboard exists exits 0"; fi
assert_eq "the re-render with both dashboards present emits no warning" "" "$warn_err"
rm -rf "$warn_root"

section "global dashboard read verb: the human view is fresh and read-only"
# The read verb prints a fresh in-memory assembly (the board_walk preview
# convention): never the standing file, never a parent write, no parent
# lock. A pinned clock arms on the --global invocation without TASKS_DIR
# (the seam's global extension), so the fresh assembly byte-matches a
# fresh render --global and the freshness pin (a corrupted standing file
# never degrades the read) is exact. A dedicated scratch store mirrors the
# glob_* fixture discipline.
read_root="$(mktemp -d)"
read_devroot="$read_root/dev"
read_store="$read_devroot/tasks"
read_t() {
	env -u TASKS_DIR -u TASKS_TEST_CLOCK TASKS_DEV_ROOT="$read_devroot" "$TASKS_BIN" "$@"
}
read_clock_t() { # <tasks_dir> <clock> <args...>: the CLI clock-pinned on one scratch slice
	local dir="$1" clock="$2"; shift 2
	env TASKS_DIR="$dir" TASKS_TEST_CLOCK="$clock" TASKS_DEV_ROOT="$read_devroot" "$TASKS_BIN" "$@"
}
read_dash_t() { # dashboard --global with the clock pinned through the seam's global extension
	env -u TASKS_DIR TASKS_TEST_CLOCK="2026-06-15 12:00" TASKS_DEV_ROOT="$read_devroot" "$TASKS_BIN" dashboard --global
}
read_json_t() { # the JSON form under the same pinned clock
	env -u TASKS_DIR TASKS_TEST_CLOCK="2026-06-15 12:00" TASKS_DEV_ROOT="$read_devroot" "$TASKS_BIN" dashboard --global --json "$@"
}
read_render_t() { # render --global under the same pinned clock
	env -u TASKS_DIR TASKS_TEST_CLOCK="2026-06-15 12:00" TASKS_DEV_ROOT="$read_devroot" "$TASKS_BIN" render --global
}
mkdir -p "$read_store/alpha" "$read_store/beta" "$read_store/gamma"
read_t init --dir "$read_store/alpha" >/dev/null
read_t init --dir "$read_store/beta" >/dev/null
read_t init --dir "$read_store/gamma" >/dev/null
# gamma is enumerated (the structural current/ layout) but no verb ever
# wrote it; one render gives the slice its derived dashboard.md so the
# parent's per-project index link resolves from the store root.
read_clock_t "$read_store/gamma" "2026-06-10 08:00" render >/dev/null
f_ral1="$(wrapped_path read_clock_t "$read_store/alpha" "2026-06-14 10:00" new --name "Read Alpha In Progress" --status "In Progress" --priority High)"
read_clock_t "$read_store/alpha" "2026-06-14 10:00" set "$f_ral1" Progress=40% >/dev/null
f_ral2="$(wrapped_path read_clock_t "$read_store/alpha" "2026-06-10 09:00" new --name "Read Alpha Blocked")"
read_clock_t "$read_store/alpha" "2026-06-10 09:00" set "$f_ral2" Status=Blocked "Status Reason=waiting on the upstream contract" >/dev/null
f_ral3="$(wrapped_path read_clock_t "$read_store/alpha" "2026-06-13 08:00" new --name "Read Alpha High Triage" --priority High)"
f_ral5="$(wrapped_path read_clock_t "$read_store/alpha" "2026-05-01 09:00" new --name "Read Alpha Aged" --priority Low)"
sed -i 's/^- \[ \] TODO$/- [x] TODO/' "$f_ral5"
f_ral6="$(wrapped_path read_clock_t "$read_store/alpha" "2026-06-11 08:00" new --name "Read Alpha Cancelled")"
read_clock_t "$read_store/alpha" "2026-06-11 08:00" set "$f_ral6" Status=Cancelled "Status Reason=obsolete approach" >/dev/null
f_rbe1="$(wrapped_path read_clock_t "$read_store/beta" "2026-06-12 10:00" new --name "Read Beta High Ready" --status Ready --priority High)"
f_rbe2="$(wrapped_path read_clock_t "$read_store/beta" "2026-06-14 11:00" new --name "Read Beta In Progress" --status "In Progress")"
f_rbe3="$(wrapped_path read_clock_t "$read_store/beta" "2026-05-10 08:00" new --name "Read Beta Old Blocked")"
read_clock_t "$read_store/beta" "2026-05-10 08:00" set "$f_rbe3" Status=Blocked "Status Reason=stale upstream contract" >/dev/null
sed -i 's/^- \[ \] TODO$/- [x] TODO/' "$f_rbe3"
# The JSON pins derive every task ID from the planted files through the
# suite's id_of helper, so a fixture renumber never orphans a needle.
read_alip_id="$(id_of "$f_ral1")"; read_alblocked_id="$(id_of "$f_ral2")"; read_alhigh_id="$(id_of "$f_ral3")"
read_alaged_id="$(id_of "$f_ral5")"; read_alcancelled_id="$(id_of "$f_ral6")"
read_beip_id="$(id_of "$f_rbe2")"; read_beready_id="$(id_of "$f_rbe1")"; read_beblocked_id="$(id_of "$f_rbe3")"
read_rc=0
read_dash_t >"$read_root/read.out" 2>/dev/null || read_rc=$?
if ((read_rc == 0)); then ok "a pinned clock arms on a --global dashboard read without TASKS_DIR"; else bad "a pinned clock arms on a --global dashboard read without TASKS_DIR"; fi
cp "$read_root/read.out" "$read_root/read.fresh"
read_rc=0
read_render_t >/dev/null 2>&1 || read_rc=$?
if ((read_rc == 0)); then ok "the baseline render --global exits 0"; else bad "the baseline render --global exits 0"; fi
assert_eq "the read's output byte-matches a fresh render --global" "$(cat "$read_store/dashboard.md")" "$(cat "$read_root/read.out")"
# The corruption fixture hand-writes the standing (sealed) parent: the
# unseal is the fixture's deliberate step outside the posture, and the
# next render re-seals.
chmod u+w "$read_store/dashboard.md"
printf 'CORRUPTED STANDING PARENT\n' >"$read_store/dashboard.md"
read_rc=0
read_dash_t >"$read_root/read.out" 2>/dev/null || read_rc=$?
if ((read_rc == 0)); then ok "a read against a corrupted standing parent exits 0"; else bad "a read against a corrupted standing parent exits 0"; fi
assert_eq "the corrupted standing parent never degrades the read" "$(cat "$read_root/read.out")" "$(cat "$read_root/read.fresh")"
assert_eq "the read leaves the corrupted standing parent untouched (no repair write)" "CORRUPTED STANDING PARENT" "$(cat "$read_store/dashboard.md")"
rm -f "$read_store/dashboard.md"
read_rc=0
read_dash_t >"$read_root/read.out" 2>/dev/null || read_rc=$?
if ((read_rc == 0)); then ok "a read with no standing parent exits 0"; else bad "a read with no standing parent exits 0"; fi
assert_contains "the read assembles fresh with no standing parent present" "$(cat "$read_root/read.out")" "# Global Task Dashboard"
[[ -e "$read_store/dashboard.md" ]] && bad "the read leaves no standing parent behind" || ok "the read leaves no standing parent behind"
read_rc=0
read_out="$(env TASKS_DIR="$read_store/alpha" TASKS_TEST_CLOCK="2026-06-15 12:00" TASKS_DEV_ROOT="$read_devroot" "$TASKS_BIN" dashboard --global 2>/dev/null)" || read_rc=$?
if ((read_rc == 0)); then ok "a --global read exits 0 with TASKS_DIR exported"; else bad "a --global read exits 0 with TASKS_DIR exported"; fi
assert_contains "an exported TASKS_DIR does not scope a --global read" "$read_out" "[beta](beta/dashboard.md)"

section "global dashboard read verb: the JSON envelope shape"
# --json emits the schema_version 1 envelope: type global_dashboard, a
# generated stamp following the clock seam, a projects array of
# per-project index entries (the project's name and its dashboard.md
# link), and the five signals with counts and rows, every signal row
# carrying its project attribution (the 2026-12-07 layout ruling; the
# per-board subset tables are dropped from the parent in both forms).
# The generated stamp rides the pinned clock, so two reads at one
# evaluation time are byte-identical.
read_rc=0
read_json="$(read_json_t 2>/dev/null)" || read_rc=$?
if ((read_rc == 0)); then ok "a --global --json read exits 0"; else bad "a --global --json read exits 0"; fi
assert_contains "the JSON envelope carries schema_version 1 and the global_dashboard type" "$read_json" '"schema_version":1,"type":"global_dashboard"'
assert_contains "the generated stamp follows the pinned clock" "$read_json" '"generated":"2026-06-15 12:00"'
read_parse_rc=0
if command -v python3 >/dev/null 2>&1; then
	printf '%s\n' "$read_json" | python3 -c 'import json, sys; json.load(sys.stdin)' 2>/dev/null || read_parse_rc=1
elif command -v jq >/dev/null 2>&1; then
	printf '%s\n' "$read_json" | jq -e . >/dev/null 2>&1 || read_parse_rc=1
else
	read_parse_rc=1
fi
if ((read_parse_rc == 0)); then ok "the envelope parses as one complete JSON document"; else bad "the envelope parses as one complete JSON document"; fi
assert_contains "the projects array names the alpha project" "$read_json" '"project":"alpha"'
assert_contains "the projects array names the beta project" "$read_json" '"project":"beta"'
assert_contains "a slice with no subset rows still emits its index entry" "$read_json" '"project":"gamma","dashboard":"gamma/dashboard.md"'
assert_not_contains "the In Progress fixture appears in no signal row (the subset tables are dropped)" "$read_json" "\"id\":\"$read_alip_id\""
assert_contains "the blocked signal carries the blocked alpha fixture" "$read_json" "\"id\":\"$read_alblocked_id\",\"name\":\"Read Alpha Blocked\""
assert_contains "the blocked signal rows carry the first Status Reason verbatim" "$read_json" '"reason":"waiting on the upstream contract"'
assert_contains "the blocked signal rows carry the second Status Reason verbatim" "$read_json" '"reason":"stale upstream contract"'
read_al2="$(grep -oP "\{\"id\":\"$read_alblocked_id\"[^}]*\}" <<<"$read_json" | head -1)"
assert_contains "the blocked signal row carries its project attribution" "$read_al2" '"project":"alpha"}'
assert_contains "the high-priority signal row carries its lane and priority typed" "$read_json" '"lane":"Triage","status":"Triage","priority":"High","progress":"0%","created":"2026-06-13 08:00"'
read_al3="$(grep -oP "\{\"id\":\"$read_alhigh_id\"[^}]*\}" <<<"$read_json" | head -1)"
assert_eq "the high-priority signal row carries the typed fields plus its project attribution" "{\"id\":\"$read_alhigh_id\",\"name\":\"Read Alpha High Triage\",\"file\":\"current/$(basename "$f_ral3")\",\"subdir\":\"current\",\"lane\":\"Triage\",\"status\":\"Triage\",\"priority\":\"High\",\"progress\":\"0%\",\"created\":\"2026-06-13 08:00\",\"updated\":\"2026-06-13 08:00\",\"completed\":\"\",\"duration\":\"\",\"owner\":\"\",\"claim_owner\":\"\",\"project\":\"alpha\"}" "$read_al3"
read_be1="$(grep -oP "\{\"id\":\"$read_beready_id\"[^}]*\}" <<<"$read_json" | head -1)"
assert_eq "the Ready High signal row carries its beta attribution" "{\"id\":\"$read_beready_id\",\"name\":\"Read Beta High Ready\",\"file\":\"current/$(basename "$f_rbe1")\",\"subdir\":\"current\",\"lane\":\"Ready\",\"status\":\"Ready\",\"priority\":\"High\",\"progress\":\"0%\",\"created\":\"2026-06-12 10:00\",\"updated\":\"2026-06-12 10:00\",\"completed\":\"\",\"duration\":\"\",\"owner\":\"\",\"claim_owner\":\"\",\"project\":\"beta\"}" "$read_be1"
assert_contains "the blocked signal carries the old beta fixture" "$read_json" "\"id\":\"$read_beblocked_id\",\"name\":\"Read Beta Old Blocked\""
assert_not_contains "the beta In Progress fixture appears in no signal row" "$read_json" "\"id\":\"$read_beip_id\""
assert_contains "the aging signal carries the aged alpha fixture" "$read_json" "\"id\":\"$read_alaged_id\""
read_aging_ids="$(printf '%s\n' "$read_json" | python3 -c 'import json, sys; d=json.load(sys.stdin); print(" ".join(r["id"] for r in d["signals"]["aging"]["rows"]))' 2>/dev/null)"
assert_eq "the aging signal orders oldest Updated first" "$read_alaged_id $read_beblocked_id" "$read_aging_ids"
read_al5="$(grep -oP "\{\"id\":\"$read_alaged_id\"[^}]*\}" <<<"$read_json" | head -1)"
assert_eq "the aging row carries the typed fields plus its project attribution" "{\"id\":\"$read_alaged_id\",\"name\":\"Read Alpha Aged\",\"file\":\"current/$(basename "$f_ral5")\",\"subdir\":\"current\",\"lane\":\"Triage\",\"status\":\"Triage\",\"priority\":\"Low\",\"progress\":\"0%\",\"created\":\"2026-05-01 09:00\",\"updated\":\"2026-05-01 09:00\",\"completed\":\"\",\"duration\":\"\",\"owner\":\"\",\"claim_owner\":\"\",\"project\":\"alpha\"}" "$read_al5"
assert_contains "the summary high-priority count matches the view" "$read_json" '"high_priority_not_started":{"count":2'
assert_contains "the summary blocked count matches the view" "$read_json" '"blocked":{"count":2'
assert_contains "the summary stalled count reads zero with no rows" "$read_json" '"stalled":{"count":0,"rows":[]}'
assert_contains "the summary aging count matches the view" "$read_json" '"aging":{"count":2'
assert_contains "the summary debris count reads zero with no rows" "$read_json" '"unowned_debris":{"count":0,"rows":[]}'
assert_not_contains "the Cancelled fixture is excluded from the JSON" "$read_json" "\"id\":\"$read_alcancelled_id\""
read_rc=0
read_json2="$(read_json_t 2>/dev/null)" || read_rc=$?
if ((read_rc == 0)); then ok "the second pinned JSON read exits 0"; else bad "the second pinned JSON read exits 0"; fi
assert_eq "two pinned-clock JSON reads are byte-identical (idempotency)" "$read_json" "$read_json2"

section "global dashboard read verb: the aging seam and flag conflicts"
# The aging threshold resolves flag > TASKS_AGING_DAYS env > the 14-day
# default (the stuck verb's seam discipline); malformed values are
# refused loudly, and the --global/--dir and --global/--project
# conflicts mirror the render verb's refusals.
read_rc=0
read_old="$(read_json_t --aging-days 9999 2>/dev/null)" || read_rc=$?
if ((read_rc == 0)); then ok "a --aging-days flag override exits 0"; else bad "a --aging-days flag override exits 0"; fi
assert_contains "the flag override over the default empties the aging signal" "$read_old" '"aging":{"count":0,"rows":[]}'
read_rc=0
read_envold="$(env -u TASKS_DIR TASKS_AGING_DAYS=9999 TASKS_TEST_CLOCK="2026-06-15 12:00" TASKS_DEV_ROOT="$read_devroot" "$TASKS_BIN" dashboard --global --json 2>/dev/null)" || read_rc=$?
if ((read_rc == 0)); then ok "a TASKS_AGING_DAYS env override exits 0"; else bad "a TASKS_AGING_DAYS env override exits 0"; fi
assert_contains "the env override over the default empties the aging signal" "$read_envold" '"aging":{"count":0,"rows":[]}'
read_rc=0
read_both="$(env -u TASKS_DIR TASKS_AGING_DAYS=9999 TASKS_TEST_CLOCK="2026-06-15 12:00" TASKS_DEV_ROOT="$read_devroot" "$TASKS_BIN" dashboard --global --json --aging-days 1 2>/dev/null)" || read_rc=$?
if ((read_rc == 0)); then ok "a flag and env override together exit 0"; else bad "a flag and env override together exit 0"; fi
assert_contains "the flag wins over the env override (a one-day cutoff flags the fresh rows too)" "$read_both" '"aging":{"count":7'
read_rc=0
read_err="$(read_t dashboard --global --json --aging-days abc 2>&1 >/dev/null)" || read_rc=$?
if ((read_rc != 0)); then ok "a malformed --aging-days value is refused"; else bad "a malformed --aging-days value is refused"; fi
assert_contains "the malformed flag refusal is USAGE-coded" "$read_err" "(code: USAGE)"
read_rc=0
read_err="$(read_t dashboard --global --json --aging-days 0 2>&1 >/dev/null)" || read_rc=$?
if ((read_rc != 0)); then ok "a zero --aging-days value is refused (the threshold is a positive integer)"; else bad "a zero --aging-days value is refused (the threshold is a positive integer)"; fi
read_rc=0
read_err="$(env -u TASKS_DIR TASKS_TEST_CLOCK="2026-06-15 12:00" TASKS_DEV_ROOT="$read_devroot" TASKS_AGING_DAYS=abc "$TASKS_BIN" dashboard --global 2>&1 >/dev/null)" || read_rc=$?
if ((read_rc != 0)); then ok "a malformed TASKS_AGING_DAYS value is refused"; else bad "a malformed TASKS_AGING_DAYS value is refused"; fi
assert_contains "the malformed env refusal names the seam" "$read_err" "TASKS_AGING_DAYS must be a positive integer"
read_rc=0
read_err="$(read_t dashboard --global --json --aging-days 2>&1 >/dev/null)" || read_rc=$?
if ((read_rc != 0)); then ok "--aging-days without a value is refused"; else bad "--aging-days without a value is refused"; fi
read_rc=0
read_err="$(read_t dashboard --global --dir "$read_store/alpha" 2>&1 >/dev/null)" || read_rc=$?
if ((read_rc != 0)); then ok "dashboard --global refuses --dir"; else bad "dashboard --global refuses --dir"; fi
assert_contains "the dashboard --global/--dir refusal is USAGE-coded" "$read_err" "(code: USAGE)"
read_rc=0
read_err="$(read_t dashboard --global --project alpha 2>&1 >/dev/null)" || read_rc=$?
if ((read_rc != 0)); then ok "dashboard --global refuses --project"; else bad "dashboard --global refuses --project"; fi
assert_contains "the dashboard --global/--project refusal is USAGE-coded" "$read_err" "(code: USAGE)"
refuse "a bare dashboard invocation without --global is refused"
read_err="$(t dashboard 2>&1 >/dev/null)"
assert_contains "the bare-dashboard refusal names the --global form" "$read_err" "dashboard --global"
read_rc=0
read_err="$(read_t dashboard --global --bogus 2>&1 >/dev/null)" || read_rc=$?
if ((read_rc != 0)); then ok "an unknown dashboard argument is refused"; else bad "an unknown dashboard argument is refused"; fi

section "global dashboard read verb: the lockless slice discipline"
# A hand-created slice (a directory carrying the structural current/
# layout without tasks init, which the enumerator deliberately
# embraces) carries no .lock sidecar; the read verb snapshots it
# without locking, so a read never materializes state on any slice
# shape. The unlocked read runs under the same existence-checked
# contract the hook's busy-sibling fallback uses. The fixture's Updated
# is pinned old enough to clear the aging cutoff, so its row reaches
# the one human view that reads enrichment directly (the parent's
# signal views are its only task rows).
mkdir -p "$read_store/delta/current"
cat >"$read_store/delta/current/DL-1-20260610-0800-delta-lockless-row.md" <<'EOF'
# Task: Delta Lockless Row

**Status:** In Progress
**Priority:** Medium
**Progress:** 0%
**Created:** 2026-06-10 08:00
**Updated:** 2026-05-20 08:00

## Objective
EOF
read_rc=0
read_dash_t >"$read_root/read.lockless" 2>/dev/null || read_rc=$?
if ((read_rc == 0)); then ok "a --global read over a lockless slice exits 0"; else bad "a --global read over a lockless slice exits 0"; fi
assert_contains "the lockless slice's aged row still renders in the read's aging view" "$(cat "$read_root/read.lockless")" "Delta Lockless Row"
assert_contains "the lockless slice enumerates into the per-project index" "$(cat "$read_root/read.lockless")" "[delta](delta/dashboard.md)"
if [[ -e "$read_store/delta/.lock" ]]; then bad "a lockless slice read leaves no .lock behind"; else ok "a lockless slice read leaves no .lock behind"; fi

section "global dashboard read verb: the JSON row fields match the list verb's trimmed shapes"
# Hand-edited headers can carry stray trailing whitespace; the list
# verb trims every typed row field before emitting, and the read
# verb's JSON rows follow that contract from the same enrichment pass.
# The padded fixture pins the trailing-space forms of the four fields
# the trim consolidation had left raw: status, updated, created,
# priority. The padded Status drops the row to the Triage ordinal:
# no lane equality matches it, and the lane pass's ordinal-7 skip
# covers only the newest-Updated footer record, so the row itself is
# not skipped. Selection is two-factor: the padded Priority then
# fails that lane's exact-equality High-tag check, so the row is
# tagged into no signal view and never enters any signal row; the
# padded fields reach the envelope through the aging signal (the
# one surface that reads the enrichment record directly), whose
# Updated is pinned old enough to clear the default cutoff.
cat >"$read_store/delta/current/DE-1-20260611-0800-delta-padded-row.md" <<'EOF'
# Task: Delta Padded Row

**Status:** In Progress 
**Priority:** High 
**Created:** 2026-06-11 08:00 
**Updated:** 2026-05-20 08:00 
**Progress:** 0%

## Objective
EOF
read_rc=0
read_padded="$(read_json_t 2>/dev/null)" || read_rc=$?
if ((read_rc == 0)); then ok "the JSON read over the padded fixture exits 0"; else bad "the JSON read over the padded fixture exits 0"; fi
read_padded_row="$(grep -oP '\{"id":"DE-1"[^}]*\}' <<<"$read_padded" | head -1)"
assert_eq "the padded row's JSON fields match the list verb's trimmed shapes exactly" '{"id":"DE-1","name":"Delta Padded Row","file":"current/DE-1-20260611-0800-delta-padded-row.md","subdir":"current","lane":"In Progress","status":"In Progress","priority":"High","progress":"0%","created":"2026-06-11 08:00","updated":"2026-05-20 08:00","completed":"","duration":"","owner":"","claim_owner":"","project":"delta"}' "$read_padded_row"
rm -rf "$read_root"

section "projects verb: the structural listing and its human shape"
# The store-level discovery verb: from any cwd with no board resolution
# it lists every structurally existing slice (a directory under the
# scratch store carrying current/), one tab-separated row per project
# with its name, store path, and the description read from the slice's
# description.txt ("-" when the file is absent). A staging slice (a
# directory without current/) enumerates as absent, the same structural
# rule the --project refusal and the lint consult ride. An exported
# TASKS_DIR scopes no projects invocation (no board resolution happens),
# and the read touches nothing: no description file materializes, no
# .lock sidecar appears on a lockless slice, no dashboard is written
# anywhere.
pj_root="$(mktemp -d)"
pj_devroot="$pj_root/dev"
pj_store="$pj_devroot/tasks"
pj_elsewhere="$pj_root/elsewhere-board"
mkdir -p "$pj_elsewhere" "$pj_store/s-beta/current" "$pj_store/s-alpha/current" "$pj_store/s-delta/current" "$pj_store/s-staging"
printf 'Alpha board for the API tests\n' >"$pj_store/s-alpha/description.txt"
pj_t() { # <cwd> <args...>: run the CLI from <cwd> under the scratch dev root
	local cwd="$1"; shift
	(cd "$cwd" && env -u TASKS_DIR -u TASKS_TEST_CLOCK TASKS_DEV_ROOT="$pj_devroot" "$TASKS_BIN" "$@")
}
pj_rc=0
pj_out="$(pj_t "$pj_root" projects 2>/dev/null)" || pj_rc=$?
if ((pj_rc == 0)); then ok "a foreign-cwd projects listing exits 0"; else bad "a foreign-cwd projects listing exits 0"; fi
pj_alpha_row="$(printf '%s\t%s\t%s' "s-alpha" "$pj_store/s-alpha" "Alpha board for the API tests")"
assert_contains "the listing carries the described project's full row" "$pj_out" "$pj_alpha_row"
assert_contains "the listing carries a description-less project with the dash placeholder" "$pj_out" "$(printf '%s\t%s\t%s' "s-beta" "$pj_store/s-beta" "-")"
pj_alpha_line="$(grep -n '^s-alpha' <<<"$pj_out" | cut -d: -f1)"
pj_beta_line="$(grep -n '^s-beta' <<<"$pj_out" | cut -d: -f1)"
if [[ -n "$pj_alpha_line" && -n "$pj_beta_line" ]] && ((pj_alpha_line < pj_beta_line)); then ok "the listing sorts by project name"; else bad "the listing sorts by project name"; fi
assert_not_contains "a staging slice (a directory without current/) enumerates as absent" "$pj_out" "s-staging"
pj_row_count="$(grep -c . <<<"$pj_out")"
assert_eq "the listing carries exactly one row per structurally existing project" "3" "$pj_row_count"
pj_rc=0
pj_out="$(pj_t "$pj_store" projects 2>/dev/null)" || pj_rc=$?
if ((pj_rc == 0)); then ok "a projects listing from the store root itself exits 0"; else bad "a projects listing from the store root itself exits 0"; fi
assert_contains "the store-root-cwd listing still enumerates every slice" "$pj_out" "$pj_alpha_row"
pj_rc=0
pj_out="$(pj_t "$pj_store/s-beta" projects 2>/dev/null)" || pj_rc=$?
if ((pj_rc == 0)); then ok "a projects listing from inside a slice exits 0"; else bad "a projects listing from inside a slice exits 0"; fi
pj_rc=0
pj_out="$(cd "$pj_root" && env -u TASKS_TEST_CLOCK TASKS_DIR="$pj_elsewhere" TASKS_DEV_ROOT="$pj_devroot" "$TASKS_BIN" projects 2>/dev/null)" || pj_rc=$?
if ((pj_rc == 0)); then ok "a projects listing exits 0 with TASKS_DIR exported"; else bad "a projects listing exits 0 with TASKS_DIR exported"; fi
assert_contains "an exported TASKS_DIR does not scope a projects listing" "$pj_out" "$pj_alpha_row"
if [[ -f "$pj_store/s-beta/description.txt" ]]; then bad "the read creates no description file where none exists"; else ok "the read creates no description file where none exists"; fi
if [[ -e "$pj_store/s-alpha/.lock" ]]; then bad "the read leaves no .lock sidecar on a lockless slice"; else ok "the read leaves no .lock sidecar on a lockless slice"; fi
if [[ -e "$pj_store/s-alpha/dashboard.md" || -e "$pj_store/dashboard.md" ]]; then bad "the read writes no dashboard anywhere"; else ok "the read writes no dashboard anywhere"; fi
pj_empty_root="$(mktemp -d)"
pj_rc=0
pj_out="$(cd "$pj_empty_root" && env -u TASKS_DIR -u TASKS_TEST_CLOCK TASKS_DEV_ROOT="$pj_empty_root" "$TASKS_BIN" projects 2>/dev/null)" || pj_rc=$?
if ((pj_rc == 0)); then ok "a projects listing over a dev root with no store exits 0"; else bad "a projects listing over a dev root with no store exits 0"; fi
assert_eq "a dev root with no store directory lists no projects" "no projects" "$pj_out"
mkdir -p "$pj_empty_root/tasks"
pj_out="$(cd "$pj_empty_root" && env -u TASKS_DIR -u TASKS_TEST_CLOCK TASKS_DEV_ROOT="$pj_empty_root" "$TASKS_BIN" projects 2>/dev/null)"
assert_eq "an empty store directory lists no projects" "no projects" "$pj_out"
rm -rf "$pj_empty_root"

section "projects verb: the JSON envelope and paging"
# --json emits the schema_version 1 envelope following the list/reports
# conventions: type projects, total/count/offset/limit, and project rows
# typed project_row, each carrying the project name, its store path, and
# the description verbatim (the JSON escaping makes even hand-planted
# multi-line or quote-and-backslash files lossless). --limit/--offset
# page the name-sorted set with limit 0 meaning unbounded, and the
# empty store's envelope carries the zero counts with an empty array.
printf 'first line\nsecond line\n' >"$pj_store/s-beta/description.txt"
printf 'He said "hi" \\ done\n' >"$pj_store/s-delta/description.txt"
pj_rc=0
pj_json="$(pj_t "$pj_root" projects --json 2>/dev/null)" || pj_rc=$?
if ((pj_rc == 0)); then ok "a --json projects listing exits 0"; else bad "a --json projects listing exits 0"; fi
assert_contains "the JSON envelope carries schema_version 1 and the projects type" "$pj_json" '"schema_version":1,"type":"projects"'
assert_contains "the envelope counts every project with unbounded paging defaults" "$pj_json" '"total":3,"count":3,"offset":0,"limit":0'
assert_contains "the projects array opens with the first name-sorted row" "$pj_json" '"projects":[{"schema_version":1,"type":"project_row","project":"s-alpha"'
pj_alpha_json="$(printf '%s' "$pj_json" | grep -oP '\{"schema_version":1,"type":"project_row","project":"s-alpha"[^}]*\}' | head -1)"
assert_eq "the alpha row's typed fields carry name, path, and description exactly" "$(printf '{"schema_version":1,"type":"project_row","project":"s-alpha","path":"%s","description":"Alpha board for the API tests"}' "$pj_store/s-alpha")" "$pj_alpha_json"
assert_contains "a hand-planted multi-line description is carried verbatim (newline-escaped)" "$pj_json" '"project":"s-beta","path":"'"$pj_store"'/s-beta","description":"first line\nsecond line"}'
assert_contains "quote and backslash descriptions are JSON-escaped losslessly" "$pj_json" '"description":"He said \"hi\" \\ done"}'
pj_parse_rc=0
if command -v python3 >/dev/null 2>&1; then
	printf '%s\n' "$pj_json" | python3 -c 'import json, sys; json.load(sys.stdin)' 2>/dev/null || pj_parse_rc=1
else
	pj_parse_rc=1
fi
if ((pj_parse_rc == 0)); then ok "the projects envelope parses as one complete JSON document"; else bad "the projects envelope parses as one complete JSON document"; fi
pj_out="$(pj_t "$pj_root" projects 2>/dev/null)"
assert_contains "the multi-line description prints verbatim in the human form" "$pj_out" "first line"
assert_contains "the human form carries the multi-line description's second line" "$pj_out" "second line"
pj_rc=0
pj_page="$(pj_t "$pj_root" projects --json --limit 1 2>/dev/null)" || pj_rc=$?
if ((pj_rc == 0)); then ok "a --limit 1 page exits 0"; else bad "a --limit 1 page exits 0"; fi
assert_contains "the page reports the full total with a bounded count" "$pj_page" '"total":3,"count":1,"offset":0,"limit":1'
assert_contains "the page opens at the first name-sorted row" "$pj_page" '"projects":[{"schema_version":1,"type":"project_row","project":"s-alpha"'
assert_not_contains "the page omits the rows past its window" "$pj_page" '"project":"s-delta"'
pj_page="$(pj_t "$pj_root" projects --json --offset 1 --limit 1)"
assert_contains "the offset window slides to the second row" "$pj_page" '"total":3,"count":1,"offset":1,"limit":1,"projects":[{"schema_version":1,"type":"project_row","project":"s-beta"'
pj_page="$(pj_t "$pj_root" projects --json --offset 1)"
assert_contains "an offset with unbounded limit carries the rest of the set" "$pj_page" '"total":3,"count":2,"offset":1,"limit":0'
pj_page="$(pj_t "$pj_root" projects --json --offset 9)"
assert_contains "an offset past the total carries the zero count and the intact total" "$pj_page" '"total":3,"count":0,"offset":9'
pj_page="$(pj_t "$pj_root" projects --json --limit 0)"
assert_contains "a zero limit means unbounded" "$pj_page" '"total":3,"count":3,"offset":0,"limit":0'
pj_out="$(pj_t "$pj_root" projects --limit 1)"
assert_eq "the human form pages too (one row out)" "1" "$(grep -c . <<<"$pj_out")"
pj_empty_root="$(mktemp -d)"
mkdir -p "$pj_empty_root/tasks"
pj_json="$(cd "$pj_empty_root" && env -u TASKS_DIR -u TASKS_TEST_CLOCK TASKS_DEV_ROOT="$pj_empty_root" "$TASKS_BIN" projects --json 2>/dev/null)"
assert_eq "the empty store's JSON envelope carries the zero counts and the empty array" '{"schema_version":1,"type":"projects","total":0,"count":0,"offset":0,"limit":0,"projects":[]}' "$pj_json"
rm -rf "$pj_empty_root"

section "projects verb: the describe write path"
# tasks projects --describe <project> "<text>" sets or replaces the
# one-line description at <store-slice>/description.txt: from any cwd,
# under the target slice's board lock (the .lock sidecar is the visible
# trace), staged through a beside-target temp and moved into place so a
# killed writer cannot leave a half-written file. The write touches no
# task file, no dashboard (slice or store-root parent), and performs no
# render; a file that already exists is replaced, not appended, and the
# staging temp is gone on success.
printf '# Dashboard: alpha (planted)\n' >"$pj_store/s-alpha/dashboard.md"
printf '# Parent (planted)\n' >"$pj_store/dashboard.md"
pj_rc=0
pj_out="$(pj_t "$pj_root" projects --describe s-beta "Beta board, discovered and described" 2>/dev/null)" || pj_rc=$?
if ((pj_rc == 0)); then ok "a foreign-cwd describe exits 0"; else bad "a foreign-cwd describe exits 0"; fi
assert_eq "the describe output names the file it wrote" "$pj_store/s-beta/description.txt" "$pj_out"
assert_eq "the describe wrote the exact text" "Beta board, discovered and described" "$(cat "$pj_store/s-beta/description.txt")"
pj_rc=0
if [[ "$(wc -l <"$pj_store/s-beta/description.txt")" == "1" ]]; then ok "the description file carries the one line plus its newline"; else bad "the description file carries the one line plus its newline"; fi
assert_contains "the listing round-trips the freshly described project" "$(pj_t "$pj_root" projects)" "$(printf '%s\t%s\t%s' "s-beta" "$pj_store/s-beta" "Beta board, discovered and described")"
pj_out="$(pj_t "$pj_store/s-beta" projects --describe s-beta "Beta replacement line")"
assert_eq "a second describe replaces (not appends) the description" "Beta replacement line" "$(cat "$pj_store/s-beta/description.txt")"
pj_rc=0
pj_json="$(pj_t "$pj_root" projects --json 2>/dev/null)" || pj_rc=$?
if ((pj_rc == 0)); then ok "the JSON listing still exits 0 after the describes"; else bad "the JSON listing still exits 0 after the describes"; fi
assert_contains "the JSON row carries the replaced description" "$pj_json" '"project":"s-beta","path":"'"$pj_store"'/s-beta","description":"Beta replacement line"}'
if [[ -e "$pj_store/s-beta/.lock" ]]; then ok "the describe write takes the target slice's board lock"; else bad "the describe write takes the target slice's board lock"; fi
pj_residue="$(cd "$pj_store" && ls s-beta/description.txt.* 2>/dev/null || true)"
if [[ -z "$pj_residue" ]]; then ok "the describe leaves no staging temp beside the description file"; else bad "the describe leaves no staging temp beside the description file"; fi
assert_eq "the describe never renders the target slice's dashboard" "# Dashboard: alpha (planted)" "$(cat "$pj_store/s-alpha/dashboard.md")"
if [[ ! -e "$pj_store/s-beta/dashboard.md" ]]; then ok "the describe creates no dashboard on the written slice"; else bad "the describe creates no dashboard on the written slice"; fi
assert_eq "the describe never rebuilds the store-root parent" "# Parent (planted)" "$(cat "$pj_store/dashboard.md")"
pj_task_count="$(ls "$pj_store/s-beta/current/" 2>/dev/null | grep -c . || true)"
if [[ "$pj_task_count" == "0" ]]; then ok "the describe touches no task file"; else bad "the describe touches no task file"; fi
rm -rf "$pj_root"

section "projects verb: the read-mode and describe refusals"
# Every refusal is loud and USAGE-coded, and every refused describe
# writes nothing: the unknown-name refusal is the structural-existence
# rule the --project pin rides (enumerating the real projects), the
# name-grammar refusal names the --describe flag, the text must be one
# non-empty line, the write mode refuses the read-mode flags, the board
# selectors refuse for the whole verb, and the read mode refuses
# positionals and malformed paging values.
pj_root="$(mktemp -d)"
pj_devroot="$pj_root/dev"
pj_store="$pj_devroot/tasks"
mkdir -p "$pj_store/s-alpha/current" "$pj_store/s-beta/current"
printf 'Alpha board for the API tests\n' >"$pj_store/s-alpha/description.txt"
pj_t() { # <cwd> <args...>: run the CLI from <cwd> under the scratch dev root
	local cwd="$1"; shift
	(cd "$cwd" && env -u TASKS_DIR -u TASKS_TEST_CLOCK TASKS_DEV_ROOT="$pj_devroot" "$TASKS_BIN" "$@")
}
pj_rc=0
pj_err="$(pj_t "$pj_root" projects --describe s-nosuch "some text" 2>&1 >/dev/null)" || pj_rc=$?
if ((pj_rc != 0)); then ok "a describe naming an unknown project is refused"; else bad "a describe naming an unknown project is refused"; fi
assert_contains "the unknown-name refusal names the unknown project" "$pj_err" "unknown project: 's-nosuch'"
assert_contains "the unknown-name refusal enumerates the store's real projects" "$pj_err" "the store's project boards are: s-alpha, s-beta"
assert_contains "the unknown-name refusal is USAGE-coded" "$pj_err" "(code: USAGE)"
if [[ -e "$pj_store/s-nosuch" ]]; then bad "the refused describe creates no slice directory"; else ok "the refused describe creates no slice directory"; fi
pj_err="$(pj_t "$pj_root" projects --describe 'bad/name' "some text" 2>&1 >/dev/null)"
assert_contains "a describe naming a grammar-violating project is refused" "$pj_err" "--describe 'bad/name': a project name is one flat store-slice name"
pj_err="$(pj_t "$pj_root" projects --describe '.hidden' "some text" 2>&1 >/dev/null)"
assert_contains "a describe naming a leading-dot project is refused by the grammar" "$pj_err" "a project name is one flat store-slice name"
pj_err="$(pj_t "$pj_root" projects --describe= "some text" 2>&1 >/dev/null)"
assert_contains "a describe with an empty project name is refused" "$pj_err" "--describe requires a project name"
pj_err="$(pj_t "$pj_root" projects --describe 2>&1 >/dev/null)"
assert_contains "a describe with no value is refused" "$pj_err" "--describe requires a value"
pj_err="$(pj_t "$pj_root" projects --describe s-alpha 2>&1 >/dev/null)"
assert_contains "a describe without the description text is refused" "$pj_err" 'tasks projects --describe <project> "<text>"'
pj_err="$(pj_t "$pj_root" projects --describe s-alpha "one" "two" 2>&1 >/dev/null)"
assert_contains "a describe with two trailing arguments is refused" "$pj_err" 'tasks projects --describe <project> "<text>"'
pj_err="$(pj_t "$pj_root" projects --describe s-alpha $'line one\nline two' 2>&1 >/dev/null)"
assert_contains "a describe carrying an embedded newline is refused" "$pj_err" "the description must be a single line"
assert_eq "the refused newline describe left the existing description untouched" "Alpha board for the API tests" "$(cat "$pj_store/s-alpha/description.txt")"
pj_err="$(pj_t "$pj_root" projects --describe s-alpha $'line one\rline two' 2>&1 >/dev/null)"
assert_contains "a describe carrying an embedded carriage return is refused" "$pj_err" "the description must be a single line"
pj_err="$(pj_t "$pj_root" projects --describe s-alpha "" 2>&1 >/dev/null)"
assert_contains "a describe carrying an empty description is refused" "$pj_err" "the description must be a non-empty single line"
pj_err="$(pj_t "$pj_root" projects --describe s-alpha "some text" --json 2>&1 >/dev/null)"
assert_contains "the write mode refuses the read mode's output flag" "$pj_err" "--describe is the write mode"
pj_err="$(pj_t "$pj_root" projects --describe s-alpha "some text" --limit 2 2>&1 >/dev/null)"
assert_contains "the write mode refuses the read mode's paging flags" "$pj_err" "--describe is the write mode"
pj_err="$(pj_t "$pj_root" projects --describe s-alpha "some text" --limit 0 2>&1 >/dev/null)"
assert_contains "the write mode refuses a zero-valued --limit" "$pj_err" "--describe is the write mode"
pj_err="$(pj_t "$pj_root" projects --describe s-alpha "some text" --offset 0 2>&1 >/dev/null)"
assert_contains "the write mode refuses a zero-valued --offset" "$pj_err" "--describe is the write mode"
pj_err="$(pj_t "$pj_root" projects --dir "$pj_store/s-alpha" 2>&1 >/dev/null)"
assert_contains "the projects verb refuses the --dir board selector" "$pj_err" "(code: USAGE)"
assert_contains "the --dir refusal names the store-level resolution" "$pj_err" "board selector"
pj_err="$(pj_t "$pj_root" projects --project s-alpha 2>&1 >/dev/null)"
assert_contains "the projects verb refuses the --project board selector" "$pj_err" "board selector"
pj_err="$(pj_t "$pj_root" projects --bogus 2>&1 >/dev/null)"
assert_contains "an unknown projects argument is refused" "$pj_err" "unknown argument"
pj_err="$(pj_t "$pj_root" projects --limit abc 2>&1 >/dev/null)"
assert_contains "a malformed --limit value is refused" "$pj_err" "--limit expects a non-negative integer"
pj_err="$(pj_t "$pj_root" projects "some text" 2>&1 >/dev/null)"
assert_contains "a positional in read mode is refused by the usage line" "$pj_err" "tasks projects [--json] [--limit N] [--offset N]"
pj_residue="$(cd "$pj_store" && ls s-*/description.txt.* 2>/dev/null || true)"
if [[ -z "$pj_residue" ]]; then ok "every refused describe left no staging temp anywhere"; else bad "every refused describe left no staging temp anywhere"; fi
rm -rf "$pj_root"

section "doctor: the store-root parent divergence check"
# Pass 10 re-derives the store-root parent through the landed global
# assembly (the read verb's shape) and byte-compares it against the
# standing $TASKS_DEV_ROOT/tasks/dashboard.md, reporting PARENT_DIVERGENCE
# with the hook-mirrored remediation. The guard fires only on a
# canonicalized immediate-child slice of the store root (the cadence
# hook's shape), so scratch boards outside every store root stay inert.
# Dedicated dev root and the sanctioned clock seam throughout: the
# parent's freshness is pinned by pdiv_render_t at the 2026-06-15 12:00
# clock, and every doctor clock below names its relation to that write
# clock. The PA-2 fixture (Updated 2026-06-10 09:00) is the crossing
# probe: a doctor clock of 2026-06-25 12:00 puts the 14-day cutoff at
# 2026-06-11 12:00, moving PA-2 into the aging view while
# the standing parent still shows it without it.
pdiv_root="$(mktemp -d)"
pdiv_devroot="$pdiv_root/dev"
pdiv_store="$pdiv_devroot/tasks"
pdiv_parent="$pdiv_store/dashboard.md"
pdiv_t() {
	env -u TASKS_DIR -u TASKS_TEST_CLOCK TASKS_DEV_ROOT="$pdiv_devroot" "$TASKS_BIN" "$@"
}
pdiv_clock_t() { # <tasks_dir> <clock> <args...>: the CLI clock-pinned on one scratch slice
	local dir="$1" clock="$2"; shift 2
	env TASKS_DIR="$dir" TASKS_TEST_CLOCK="$clock" TASKS_DEV_ROOT="$pdiv_devroot" "$TASKS_BIN" "$@"
}
pdiv_render_t() { # render --global with the clock pinned through the seam's global extension
	env -u TASKS_DIR TASKS_TEST_CLOCK="2026-06-15 12:00" TASKS_DEV_ROOT="$pdiv_devroot" "$TASKS_BIN" render --global
}
mkdir -p "$pdiv_store/alpha" "$pdiv_store/beta"
pdiv_t init --dir "$pdiv_store/alpha" >/dev/null
pdiv_t init --dir "$pdiv_store/beta" >/dev/null
pdiv_f_al1="$(wrapped_path pdiv_clock_t "$pdiv_store/alpha" "2026-06-14 10:00" new --name "Parent Alpha In Progress" --priority High)"
pdiv_clock_t "$pdiv_store/alpha" "2026-06-14 10:00" set "$pdiv_f_al1" Progress=40% >/dev/null
pdiv_f_al2="$(wrapped_path pdiv_clock_t "$pdiv_store/alpha" "2026-06-10 09:00" new --name "Parent Alpha Blocked Task")"
pdiv_clock_t "$pdiv_store/alpha" "2026-06-10 09:00" set "$pdiv_f_al2" Status=Blocked "Status Reason=waiting on the upstream contract" >/dev/null
pdiv_clock_t "$pdiv_store/beta" "2026-06-12 10:00" new --name "Parent Beta High Ready" --status Ready --priority High >/dev/null
pdiv_render_t >/dev/null

# (1) the pinned-clock no-false-positive contract
pdiv_rc=0
pdiv_out="$(pdiv_clock_t "$pdiv_store/alpha" "2026-06-15 12:00" doctor)" || pdiv_rc=$?
if ((pdiv_rc == 0)); then ok "a doctor run on a store slice under the parent's write clock exits 0"; else bad "a doctor run on a store slice under the parent's write clock exits 0"; fi
assert_not_contains "a doctor clock matching the parent's write clock reports no parent finding" "$pdiv_out" "PARENT_DIVERGENCE"
pdiv_json="$(pdiv_clock_t "$pdiv_store/alpha" "2026-06-15 12:00" doctor --json)"
assert_contains "the doctor --json counts pin PARENT_DIVERGENCE at zero under the matching clock" "$pdiv_json" '"PARENT_DIVERGENCE":0'

# (2) the missing parent
rm -f "$pdiv_parent"
pdiv_out="$(pdiv_clock_t "$pdiv_store/alpha" "2026-06-15 12:00" doctor)"
assert_contains "a missing store-root parent reports the PARENT_DIVERGENCE missing finding" "$pdiv_out" 'PARENT_DIVERGENCE dashboard.md: the store-root parent is missing (tasks render --global would create it)'
pdiv_render_t >/dev/null

# (2b) the early-out: the missing verdict precedes the re-derivation, so
# a broken aging seam (which fails inside the verdict subshell before
# the assembly) cannot mask the missing finding — the existence check
# answers before the subshell ever reaches the aging resolution.
rm -f "$pdiv_parent"
pdiv_rc=0
pdiv_out="$(env TASKS_DIR="$pdiv_store/alpha" TASKS_TEST_CLOCK="2026-06-15 12:00" TASKS_AGING_DAYS=notanumber TASKS_DEV_ROOT="$pdiv_devroot" "$TASKS_BIN" doctor 2>"$pdiv_root/earlyout.err")" || pdiv_rc=$?
if ((pdiv_rc == 0)); then ok "a missing parent keeps the doctor exit 0 with the aging seam broken"; else bad "a missing parent keeps the doctor exit 0 with the aging seam broken"; fi
assert_contains "a missing parent reports its finding without the re-derivation (the broken aging seam cannot mask it)" "$pdiv_out" 'PARENT_DIVERGENCE dashboard.md: the store-root parent is missing (tasks render --global would create it)'
assert_not_contains "the missing verdict runs no re-derivation to skip" "$(cat "$pdiv_root/earlyout.err")" "parent check skipped"
pdiv_render_t >/dev/null

# (3) the hand-edited divergent parent (unsealed first; the render below
# re-seals)
chmod u+w "$pdiv_parent"
printf '\nstray line\n' >>"$pdiv_parent"
pdiv_out="$(pdiv_clock_t "$pdiv_store/alpha" "2026-06-15 12:00" doctor)"
assert_contains "a hand-edited store-root parent reports the PARENT_DIVERGENCE differs finding" "$pdiv_out" 'PARENT_DIVERGENCE dashboard.md: the store-root parent differs from the current global assembly (the standing parent is as-of its last good write; tasks render --global repairs it)'
pdiv_render_t >/dev/null

# (4) the clock-crossing staleness (the by-design semantics)
pdiv_out="$(pdiv_clock_t "$pdiv_store/alpha" "2026-06-25 12:00" doctor)"
assert_contains "a doctor clock advanced past the aging threshold crossing reports the differs finding" "$pdiv_out" "PARENT_DIVERGENCE"

# (5) the out-of-band task file (no child write, so the hook never fired)
sed 's/PA-1/PA-9/' "$pdiv_f_al1" > "$pdiv_store/alpha/current/PA-9-20260610-1200-out-of-band.md"
pdiv_out="$(pdiv_clock_t "$pdiv_store/alpha" "2026-06-15 12:00" doctor)"
assert_contains "an out-of-band task file with no child write reports the differs finding" "$pdiv_out" "PARENT_DIVERGENCE"
pdiv_render_t >/dev/null

# (6) the scratch-board inertness (hermeticity)
pdiv_out="$(t doctor)"
assert_not_contains "a doctor run on a board outside every store root reports no parent finding" "$pdiv_out" "PARENT_DIVERGENCE"

# (7) the symlinked-slice firing (the guard canonicalizes both sides)
ln -s "$pdiv_store/alpha" "$pdiv_root/alpha-link"
chmod u+w "$pdiv_parent"
printf '\nstray line\n' >>"$pdiv_parent"
pdiv_out="$(pdiv_clock_t "$pdiv_root/alpha-link" "2026-06-15 12:00" doctor)"
assert_contains "a doctor run through a symlinked slice fires the parent check" "$pdiv_out" "PARENT_DIVERGENCE"
pdiv_render_t >/dev/null

# (8) the containment: a malformed TASKS_AGING_DAYS degrades to a stderr note
pdiv_rc=0
pdiv_cont_out="$(env TASKS_DIR="$pdiv_store/alpha" TASKS_TEST_CLOCK="2026-06-15 12:00" TASKS_AGING_DAYS=notanumber TASKS_DEV_ROOT="$pdiv_devroot" "$TASKS_BIN" doctor 2>"$pdiv_root/contain.err")" || pdiv_rc=$?
if ((pdiv_rc == 0)); then ok "a malformed TASKS_AGING_DAYS on the doctor keeps exit 0"; else bad "a malformed TASKS_AGING_DAYS on the doctor keeps exit 0"; fi
assert_not_contains "the malformed aging env emits no parent finding" "$pdiv_cont_out" "PARENT_DIVERGENCE"
assert_contains "the malformed aging env degrades the parent check to a stderr note" "$(cat "$pdiv_root/contain.err")" "parent check skipped"

# (9) the --json record shape (unsealed first; the render below re-seals)
chmod u+w "$pdiv_parent"
printf '\nstray line\n' >>"$pdiv_parent"
pdiv_json="$(pdiv_clock_t "$pdiv_store/alpha" "2026-06-15 12:00" doctor --json)"
assert_contains "the --json problems array carries the parent record's code, file, and detail fields" "$pdiv_json" '{"code":"PARENT_DIVERGENCE","file":"dashboard.md","detail":"the store-root parent differs from the current global assembly (the standing parent is as-of its last good write; tasks render --global repairs it)"}'

# (10) the always-exit-0 contract with a parent finding present
pdiv_rc=0
pdiv_clock_t "$pdiv_store/alpha" "2026-06-15 12:00" doctor >/dev/null 2>&1 || pdiv_rc=$?
if ((pdiv_rc == 0)); then ok "the doctor keeps the always-exit-0 contract with a parent finding present"; else bad "the doctor keeps the always-exit-0 contract with a parent finding present"; fi
pdiv_render_t >/dev/null

rm -rf "$pdiv_root"

section "global dashboard: the cadence hook fires on every child write"
# Every child write rebuilds the store-root parent within the same
# invocation, stays inert for boards outside the store and for depth-2
# pins inside it, degrades every failure shape to the warn with the
# child exit honest and the last-good parent standing, and never hangs
# against a concurrently held sibling lock (the hook takes sibling
# snapshots non-blocking, so a busy sibling is read under the
# existence-checked contract instead of deadlocking hook-vs-hook).
# Dedicated dev root and the sanctioned clock seam throughout.
hook_root="$(mktemp -d)"
hook_devroot="$hook_root/dev"
hook_store="$hook_devroot/tasks"
hook_parent="$hook_store/dashboard.md"
hook_t() {
	env -u TASKS_DIR -u TASKS_TEST_CLOCK TASKS_DEV_ROOT="$hook_devroot" "$TASKS_BIN" "$@"
}
hook_clock_t() { # <tasks_dir> <clock> <args...>: the CLI clock-pinned on one scratch slice
	local dir="$1" clock="$2"; shift 2
	env TASKS_DIR="$dir" TASKS_TEST_CLOCK="$clock" TASKS_DEV_ROOT="$hook_devroot" "$TASKS_BIN" "$@"
}
hook_fault_t() { # <tasks_dir> <clock> <fault> <args...>: one faulted child write via the hook seam
	local dir="$1" clock="$2" fault="$3"; shift 3
	env TASKS_DIR="$dir" TASKS_TEST_CLOCK="$clock" TASKS_TEST_GLOBAL_FAULT="$fault" TASKS_DEV_ROOT="$hook_devroot" "$TASKS_BIN" "$@"
}
hook_suppressed_t() { # <tasks_dir> <clock> <args...>: one child write under the sweep's parent-hook suppression seam
	local dir="$1" clock="$2"; shift 2
	env TASKS_DIR="$dir" TASKS_TEST_CLOCK="$clock" TASKS_PARENT_HOOK=off TASKS_DEV_ROOT="$hook_devroot" "$TASKS_BIN" "$@"
}
hook_timeout_t() { # <tasks_dir> <clock> <args...>: the no-hang form, 20s ceiling
	local dir="$1" clock="$2"; shift 2
	timeout 20 env TASKS_DIR="$dir" TASKS_TEST_CLOCK="$clock" TASKS_DEV_ROOT="$hook_devroot" "$TASKS_BIN" "$@"
}
hook_render_t() { # render --global with the clock pinned through the seam's global extension
	env -u TASKS_DIR TASKS_TEST_CLOCK="2026-06-15 12:00" TASKS_DEV_ROOT="$hook_devroot" "$TASKS_BIN" render --global
}
mkdir -p "$hook_store/alpha" "$hook_store/beta"
hook_t init --dir "$hook_store/alpha" >/dev/null
hook_t init --dir "$hook_store/beta" >/dev/null
hook_f_a1="$(wrapped_path hook_clock_t "$hook_store/alpha" "2026-06-14 10:00" new --name "Hook Alpha Seed" --priority High)"
hook_f_b1="$(wrapped_path hook_clock_t "$hook_store/beta" "2026-06-14 11:00" new --name "Hook Beta Seed")"
hook_render_t >/dev/null

hook_rc=0
hook_f_a2="$(wrapped_path hook_clock_t "$hook_store/alpha" "2026-06-14 12:00" new --name "Hook Alpha Cadence Probe" --priority High)" || hook_rc=$?
if ((hook_rc == 0)); then ok "a child write on slice alpha exits 0"; else bad "a child write on slice alpha exits 0"; fi
assert_contains "a write on slice alpha rebuilds the parent with the change visible" "$(cat "$hook_parent")" "$(id_of "$hook_f_a2")"

hook_rc=0
hook_f_b2="$(wrapped_path hook_clock_t "$hook_store/beta" "2026-06-14 13:00" new --name "Hook Beta Cadence Probe" --priority High)" || hook_rc=$?
if ((hook_rc == 0)); then ok "a child write on slice beta exits 0"; else bad "a child write on slice beta exits 0"; fi
assert_contains "a write on slice beta rebuilds the parent with the change visible" "$(cat "$hook_parent")" "$(id_of "$hook_f_b2")"

hook_outside="$hook_root/outside-board"
mkdir -p "$hook_outside/current"
hook_before="$(cat "$hook_parent")"
hook_rc=0
hook_clock_t "$hook_outside" "2026-06-14 14:00" render >/dev/null 2>&1 || hook_rc=$?
if ((hook_rc == 0)); then ok "a render on a scratch board outside the store exits 0"; else bad "a render on a scratch board outside the store exits 0"; fi
assert_eq "a render on a board outside the store triggers no parent write" "$hook_before" "$(cat "$hook_parent")"

mkdir -p "$hook_store/nested/deeper/current"
hook_before="$(cat "$hook_parent")"
hook_rc=0
hook_clock_t "$hook_store/nested/deeper" "2026-06-14 15:00" render >/dev/null 2>&1 || hook_rc=$?
if ((hook_rc == 0)); then ok "a render on a depth-2 nested pin exits 0"; else bad "a render on a depth-2 nested pin exits 0"; fi
assert_eq "a depth-2 nested pin inside the store stays inert" "$hook_before" "$(cat "$hook_parent")"

# The sweep suppression seam: the Makefile's children-then-global sweep
# renders every slice under a set TASKS_PARENT_HOOK, and the hook then
# skips its parent rebuild silently, so the sweep pays one parent
# assembly (its final explicit render --global) instead of one per
# child write. An unsuppressed write keeps the hook, and the standing
# parent carries no trace of the suppressed write until that explicit
# refresh lands. The fixture tasks go Blocked through new plus set so
# they render in the parent's Blocked view (parent rows are the High
# and Blocked lanes only) without moving the exact High-count pins the
# alias family asserts below.
hook_before_md5="$(md5sum "$hook_parent" | cut -d' ' -f1)"
hook_suppress_err="$hook_root/suppress.err"
: >"$hook_suppress_err"
hook_rc=0
hook_f_a4="$(wrapped_path hook_suppressed_t "$hook_store/alpha" "2026-06-14 19:00" new --name "Hook Suppression Probe" 2>>"$hook_suppress_err")" || hook_rc=$?
hook_suppressed_t "$hook_store/alpha" "2026-06-14 19:05" set "$hook_f_a4" Status=Blocked "Status Reason=suppression probe" 2>>"$hook_suppress_err" >/dev/null || hook_rc=$?
if ((hook_rc == 0)); then ok "a suppressed child write exits 0"; else bad "a suppressed child write exits 0"; fi
assert_eq "a suppressed child write leaves the parent's md5 standing" "$hook_before_md5" "$(md5sum "$hook_parent" | cut -d' ' -f1)"
assert_eq "a suppressed child write skips the hook silently (no warning on stderr)" "" "$(cat "$hook_suppress_err")"
assert_not_contains "the suppressed write's task is absent from the standing parent" "$(cat "$hook_parent")" "$(id_of "$hook_f_a4")"

hook_render_t >/dev/null
assert_contains "the sweep's explicit render --global refreshes the parent with the suppressed write's task" "$(cat "$hook_parent")" "$(id_of "$hook_f_a4")"

hook_rc=0
hook_f_b7="$(wrapped_path hook_clock_t "$hook_store/beta" "2026-06-14 20:30" new --name "Hook Unsuppressed Probe")" || hook_rc=$?
hook_clock_t "$hook_store/beta" "2026-06-14 20:35" set "$hook_f_b7" Status=Blocked "Status Reason=unsuppressed probe" >/dev/null 2>&1 || hook_rc=$?
if ((hook_rc == 0)); then ok "an unsuppressed child write after a suppressed one exits 0"; else bad "an unsuppressed child write after a suppressed one exits 0"; fi
assert_contains "an unsuppressed child write still rebuilds the parent with the change visible" "$(cat "$hook_parent")" "$(id_of "$hook_f_b7")"

hook_store_mode="$(stat -c %a "$hook_store")"
hook_before="$(cat "$hook_parent")"
if ((EUID == 0)); then
	skip_test "an unwritable store root keeps the child write exit 0 (skipped under root)"
	skip_test "an unwritable store root degrades the hook to the store-root warning (skipped under root)"
	skip_test "an unwritable store root leaves the last-good parent standing (skipped under root)"
else
	chmod 555 "$hook_store"
	hook_rc=0
	hook_err="$(hook_clock_t "$hook_store/alpha" "2026-06-14 16:00" log "$hook_f_a1" "unwritable-root probe" </dev/null 2>&1 >/dev/null)" || hook_rc=$?
	chmod "$hook_store_mode" "$hook_store"
	if ((hook_rc == 0)); then ok "an unwritable store root keeps the child write exit 0"; else bad "an unwritable store root keeps the child write exit 0"; fi
	assert_contains "an unwritable store root degrades the hook to the store-root warning" "$hook_err" "store-root parent rebuild"
	assert_eq "an unwritable store root leaves the last-good parent standing" "$hook_before" "$(cat "$hook_parent")"
fi

hook_before="$(cat "$hook_parent")"
TASKS_TEST_LOCK_HOLD_MS=1500 hook_clock_t "$hook_store/beta" "2026-06-14 17:00" log "$hook_f_b1" "held-lock probe" >/dev/null 2>&1 &
hook_bg_pid=$!
hook_rc=0
hook_timeout_t "$hook_store/alpha" "2026-06-14 17:00" log "$hook_f_a1" "concurrent probe" >/dev/null 2>&1 || hook_rc=$?
if ((hook_rc == 0)); then ok "a child write completes under a concurrently held sibling lock"; else bad "a child write completes under a concurrently held sibling lock"; fi
wait "$hook_bg_pid"
hook_bg_rc=$?
if ((hook_bg_rc == 0)); then ok "the lock-holding sibling write exits 0"; else bad "the lock-holding sibling write exits 0"; fi
hook_after="$(cat "$hook_parent")"
hook_render_t >/dev/null
assert_eq "the standing parent converges with a fresh render after concurrent writes" "$hook_after" "$(cat "$hook_parent")"

ln -sfn "$hook_store/alpha" "$hook_store/alias"
hook_rc=0
hook_alias_out="$(hook_timeout_t "$hook_store/alias" "2026-06-14 18:00" new --name "Hook Alias Probe" --priority High)" || hook_rc=$?
if ((hook_rc == 0)); then ok "a write through a symlinked slice path exits 0 without hanging"; else bad "a write through a symlinked slice path exits 0 without hanging"; fi
hook_alias_id="$(sed -n '1p' <<<"$hook_alias_out")"
assert_contains "a symlinked slice's write rebuilds the parent" "$(cat "$hook_parent")" "$hook_alias_id"

# The alias family's display pins: the symlinked slice enumerates as its
# own spelling, so absent a physical-path collapse in the assembly's
# slice set the parent admits alpha twice and every alpha signal row and
# count doubles. Structural patterns only (the fixture's task name is
# "Hook Alias Probe", so the bare word is a false positive), and the
# single-admission index pin counts both spellings, because the bug adds
# an alias entry rather than duplicating the alpha entry. The JSON read
# pins its clock to the fixture's render seam so the aging view stays
# empty and each task ID's per-signal row count is exact.
hook_parent_text="$(cat "$hook_parent")"
hook_alias_idx="$(grep -cF '[alias](alias/dashboard.md)' <<<"$hook_parent_text" || true)"
hook_alpha_idx="$(grep -cF '[alpha](alpha/dashboard.md)' <<<"$hook_parent_text" || true)"
assert_eq "the aliased board's index admissions total one across both spellings" "1" "$((hook_alias_idx + hook_alpha_idx))"
assert_not_contains "no alias-spelled Project cell renders in the parent" "$hook_parent_text" "| alias |"
assert_not_contains "no alias-prefixed link renders in the parent" "$hook_parent_text" "(alias/"
assert_eq "the alias-written task's row renders once" "1" "$(grep -cF -- "$hook_alias_id" <<<"$hook_parent_text" || true)"
assert_eq "the summary's High count counts the aliased board once" "4" "$(grep -oP 'High-priority not started.*\| \K[0-9]+' <<<"$hook_parent_text" || true)"
hook_json_rc=0
hook_json="$(hook_clock_t "$hook_store/alpha" "2026-06-15 12:00" dashboard --global --json 2>/dev/null)" || hook_json_rc=$?
if ((hook_json_rc == 0)); then ok "the JSON read over the alias fixture exits 0"; else bad "the JSON read over the alias fixture exits 0"; fi
assert_not_contains "no alias attribution renders in the JSON envelope" "$hook_json" '"project":"alias"'
assert_eq "the JSON envelope's High count counts the aliased board once" "4" "$(grep -oP '"high_priority_not_started":\{"count":\K[0-9]+' <<<"$hook_json" || true)"
assert_eq "the JSON envelope carries the alias-written task's row once" "1" "$(grep -o "{\"id\":\"$hook_alias_id\"[^}]*}" <<<"$hook_json" | wc -l)"

# The census pins: the render verb's missing-child warning must census
# the deduped slice set the parent renders, so the warning names exactly
# the parent's index links. With alpha's dashboard removed (beta's is
# rendered first so alpha is the only missing child), the pre-fix raw
# enumeration warned twice: once for the alias spelling, whose link
# clause the parent refutes, and once for the canonical target. The
# deduped census names the canonical target once and never the alias.
env -u TASKS_DIR -u TASKS_TEST_CLOCK TASKS_DEV_ROOT="$hook_devroot" "$TASKS_BIN" render --dir "$hook_store/beta" >/dev/null
rm -f "$hook_store/alpha/dashboard.md"
hook_census_rc=0
hook_census_err="$(env -u TASKS_DIR -u TASKS_TEST_CLOCK TASKS_TEST_CLOCK="2026-06-15 12:00" TASKS_DEV_ROOT="$hook_devroot" "$TASKS_BIN" render --global 2>&1 >/dev/null)" || hook_census_rc=$?
if ((hook_census_rc == 0)); then ok "the census render over the alias fixture exits 0"; else bad "the census render over the alias fixture exits 0"; fi
assert_eq "the census emits exactly one missing-child warning over the aliased board" "1" "$(grep -c 'dashboard.md but it is absent' <<<"$hook_census_err" || true)"
assert_contains "the census names the canonical target's dashboard" "$hook_census_err" "links alpha/dashboard.md"
assert_not_contains "the census names no alias spelling the dedup dropped" "$hook_census_err" "alias/dashboard.md"
assert_contains "the census's named link is carried by the standing parent's index" "$(cat "$hook_parent")" "[alpha](alpha/dashboard.md)"

hook_fault_probe() { # <fault>: one faulted child write; asserts the three degradation guarantees
	local fault="$1"
	hook_before="$(cat "$hook_parent")"
	hook_rc=0
	hook_err="$(hook_fault_t "$hook_store/alpha" "2026-06-14 19:00" "$fault" log "$hook_f_a1" "$fault probe" </dev/null 2>&1 >/dev/null)" || hook_rc=$?
	if ((hook_rc == 0)); then ok "the $fault fault keeps the child write exit 0 post-commit"; else bad "the $fault fault keeps the child write exit 0 post-commit"; fi
	assert_contains "the $fault fault degrades to the store-root warning" "$hook_err" "store-root parent rebuild"
	assert_eq "the $fault fault leaves the last-good parent standing" "$hook_before" "$(cat "$hook_parent")"
}
hook_fault_probe assembly
hook_fault_probe sort
hook_fault_probe commit
hook_fault_probe die

# The churn pin: a churn loop interleaving archive moves with writes
# across two slices must emit zero store-root rebuild warnings and
# converge byte-identical after quiescence (the archive-move interleave
# the unlocked busy-sibling read invites). The reader-side redness is
# made deterministic by one hold-window probe inside the loop: while
# beta parks inside its lock (tree at rest for the hold's span), the
# harness performs the archive move and marks the moved file unreadable,
# so alpha's hook then reads a busy sibling carrying a file that
# enumerates but cannot be opened — the vanish-equivalent the reader
# must skip whole, and exactly the shape that killed the pre-hardening
# ARGV reader (gawk fatal, spurious warn).
hook_churn_err="$hook_root/churn.err"
: >"$hook_churn_err"
hook_churn_rc=0
hook_churn_fodder=()
for i in 3 4 5 6; do
	hook_rc=0
	hook_f="$(hook_clock_t "$hook_store/beta" "2026-06-14 12:0$i" new --name "Hook Beta Churn $i" | sed -n '2p')" || hook_rc=$?
	((hook_rc == 0)) || hook_churn_rc=1
	hook_churn_fodder+=("$hook_f")
	hook_clock_t "$hook_store/beta" "2026-06-14 12:1$i" close "$hook_f" --force >/dev/null 2>&1 || hook_churn_rc=1
done
TASKS_TEST_LOCK_HOLD_MS=2000 hook_clock_t "$hook_store/beta" "2026-06-14 20:00" log "$hook_f_b1" "hold probe" >/dev/null 2>>"$hook_churn_err" &
hook_bg_pid=$!
sleep 0.4
hook_b2_base="$(basename "$hook_f_b2")"
mv "$hook_store/beta/current/$hook_b2_base" "$hook_store/beta/archive/"
chmod 000 "$hook_store/beta/archive/$hook_b2_base"
hook_clock_t "$hook_store/alpha" "2026-06-14 20:05" log "$hook_f_a1" "busy-sibling probe" >/dev/null 2>>"$hook_churn_err" || hook_churn_rc=1
chmod 644 "$hook_store/beta/archive/$hook_b2_base"
wait "$hook_bg_pid" || hook_churn_rc=1
(
	for hook_f in "${hook_churn_fodder[@]}"; do
		hook_clock_t "$hook_store/beta" "2026-06-14 21:00" archive "${hook_f##*/}" >/dev/null 2>>"$hook_churn_err" || hook_churn_rc=1
	done
) &
hook_arch_pid=$!
for i in 1 2 3 4 5 6 7 8 9 10 11 12; do
	printf -v hook_clk "2026-06-14 21:%02d" "$i"
	hook_clock_t "$hook_store/alpha" "$hook_clk" log "$hook_f_a1" "churn interleave $i" >/dev/null 2>>"$hook_churn_err" || hook_churn_rc=1
done
wait "$hook_arch_pid" || hook_churn_rc=1
if ((hook_churn_rc == 0)); then ok "a churn round of interleaved archive moves keeps every child write exit 0"; else bad "a churn round of interleaved archive moves keeps every child write exit 0"; fi
if (( $(grep -c 'store-root parent rebuild' "$hook_churn_err") == 0 )); then ok "interleaved archive moves across two slices emit zero store-root parent rebuild warnings"; else bad "interleaved archive moves across two slices emit zero store-root parent rebuild warnings"; fi
hook_clock_t "$hook_store/alpha" "2026-06-15 12:00" log "$hook_f_a1" "convergence write" >/dev/null 2>>"$hook_churn_err" || hook_churn_rc=1
hook_md5_before="$(md5sum "$hook_parent" | cut -d' ' -f1)"
hook_render_t >/dev/null 2>&1
hook_md5_after="$(md5sum "$hook_parent" | cut -d' ' -f1)"
assert_eq "the parent converges byte-identical with a fresh render after the churn quiesces" "$hook_md5_before" "$hook_md5_after"

rm -rf "$hook_root"

section "global dashboard: the parallel per-board jobs (the lock-span pin)"
# The per-slice sub-assemblies run as concurrent background jobs, each
# holding its board's shared lock for its own span only (released at the
# job's exit), so a writer on one board is never frozen by another
# board's scan. The probe parks a harness-held exclusive lock on the
# late-sorting slice while the global render runs: the render's zeta job
# blocks on the holder, while alpha's job runs to completion and
# releases. An alpha write issued while the assembly is still blocked
# must complete promptly, and that completion is pinned by the write
# running under `timeout 10`: under the accumulate-and-release span the
# write would block on alpha's snapshot until zeta releases (here,
# forever), so the wrapper kills it at the 10s bound and the first gate
# fails deterministically instead of riding the narrow post-release
# race. The 10s bound stays generous against load variance while sitting
# far inside the holder's 30s span, and the two fresh renders that close
# the probe run unheld.
ps3_root="$(mktemp -d)"
ps3_devroot="$ps3_root/dev"
ps3_store="$ps3_devroot/tasks"
mkdir -p "$ps3_store/alpha" "$ps3_store/zeta"
ps3_t() {
	env -u TASKS_DIR -u TASKS_TEST_CLOCK TASKS_DEV_ROOT="$ps3_devroot" "$TASKS_BIN" "$@"
}
ps3_clock_t() { # <tasks_dir> <clock> <args...>: the CLI clock-pinned on one scratch slice
	local dir="$1" clock="$2"; shift 2
	env TASKS_DIR="$dir" TASKS_TEST_CLOCK="$clock" TASKS_DEV_ROOT="$ps3_devroot" "$TASKS_BIN" "$@"
}
ps3_t init --dir "$ps3_store/alpha" >/dev/null
ps3_t init --dir "$ps3_store/zeta" >/dev/null
ps3_clock_t "$ps3_store/alpha" "2026-06-14 10:00" new --name "Parallel Alpha Seed" --priority High >/dev/null
ps3_pz1="$(wrapped_path ps3_clock_t "$ps3_store/zeta" "2026-06-14 11:00" new --name "Parallel Zeta Seed" --priority High)"
ps3_pz1_id="$(id_of "$ps3_pz1")"
flock -x "$ps3_store/zeta/.lock" sleep 30 &
ps3_holder=$!
sleep 0.5
ps3_rc=0
timeout 30 env -u TASKS_DIR -u TASKS_TEST_CLOCK TASKS_TEST_CLOCK="2026-06-14 12:00" TASKS_DEV_ROOT="$ps3_devroot" "$TASKS_BIN" render --global >/dev/null 2>&1 &
ps3_render=$!
sleep 2
ps3_rc=0
ps3_pa2="$(timeout 10 env TASKS_DIR="$ps3_store/alpha" TASKS_TEST_CLOCK="2026-06-14 12:05" TASKS_DEV_ROOT="$ps3_devroot" "$TASKS_BIN" new --name "Parallel Lock Span Probe" --priority High 2>/dev/null | sed -n '2p')" || ps3_rc=$?
if ((ps3_rc == 0)); then ok "an early-slice write completes while the assembly is blocked on a late-slice holder"; else bad "an early-slice write completes while the assembly is blocked on a late-slice holder"; fi
assert_contains "the early-slice write's task lands in the standing parent (its hook's busy-sibling unlocked read)" "$(cat "$ps3_store/dashboard.md")" "$(id_of "$ps3_pa2")"
if kill -0 "$ps3_render" 2>/dev/null; then ok "the blocked render is still waiting on the held late slice when the write completes"; else bad "the blocked render is still waiting on the held late slice when the write completes"; fi
kill "$ps3_holder" 2>/dev/null
wait "$ps3_holder" 2>/dev/null
ps3_rc=0
wait "$ps3_render" 2>/dev/null || ps3_rc=$?
if ((ps3_rc == 0)); then ok "the released holder lets the blocked render finish"; else bad "the released holder lets the blocked render finish"; fi
assert_contains "the parent the blocked render commits carries the late slice's row" "$(cat "$ps3_store/dashboard.md")" "$ps3_pz1_id"
ps3_rc=0
ps3_t render --global >/dev/null 2>&1 || ps3_rc=$?
if ((ps3_rc == 0)); then ok "a fresh render over the quiesced parallel store exits 0"; else bad "a fresh render over the quiesced parallel store exits 0"; fi
ps3_md5_one="$(md5sum "$ps3_store/dashboard.md" | cut -d' ' -f1)"
ps3_rc=0
ps3_t render --global >/dev/null 2>&1 || ps3_rc=$?
if ((ps3_rc == 0)); then ok "the repeat render behind the byte-stability pin exits 0"; else bad "the repeat render behind the byte-stability pin exits 0"; fi
ps3_md5_two="$(md5sum "$ps3_store/dashboard.md" | cut -d' ' -f1)"
assert_eq "two consecutive renders of the parallel assembly stay byte-identical (the slice-ordered merge determinism)" "$ps3_md5_one" "$ps3_md5_two"
assert_contains "the converged fresh render carries the late slice's row" "$(cat "$ps3_store/dashboard.md")" "$ps3_pz1_id"
assert_contains "the converged fresh render carries the early slice's probe write too" "$(cat "$ps3_store/dashboard.md")" "$(id_of "$ps3_pa2")"
rm -rf "$ps3_root"

section "labels: set writes the canonical field"
# The write channel: set restates the whole token set per call (replace
# semantics like every other header field), the empty value removes the
# field, and the canonical stored form is lowercased, deduplicated,
# first-occurrence-ordered tokens joined comma-space. The field rides
# TEMPLATE_HEADER_FIELDS, so a set on a file that never carried it
# inserts at the canonical slot after Priority, before Progress.
lbl_root="$ROOT/labels"
rm -rf "$lbl_root"
export TASKS_DIR="$lbl_root/.tasks"
t init >/dev/null
DASH="$TASKS_DIR/dashboard.md"
lbl_f="$(new_path --name "Label Write Target")"
t set "$lbl_f" Labels="Bug, SECURITY bug" >/dev/null
assert_contains "set writes the canonical comma-space form" "$(cat "$lbl_f")" "**Labels:** bug, security"
t set "$lbl_f" Labels="ux,  docs,ux" >/dev/null
assert_contains "a second set replaces the whole set with dedup and order" "$(cat "$lbl_f")" "**Labels:** ux, docs"
t set "$lbl_f" Labels= >/dev/null
assert_not_contains "the empty value removes the field" "$(cat "$lbl_f")" "**Labels:**"
lbl_re="$(t set "$lbl_f" Labels="performance")"
assert_eq "the inserted field sits in the canonical slot after Priority" "5:**Priority:** Medium
6:**Labels:** performance
7:**Progress:** 0%" "$(grep -n '^\*\*\(Priority\|Labels\|Progress\):\*\*' "$lbl_f")"
t set "$lbl_f" Labels= >/dev/null

section "labels: the grammar refusals leave the file untouched"
lbl_before="$(cat "$lbl_f")"
for lbl_case in "Bug!" ",,," "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" "1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17"; do
	if t set "$lbl_f" "Labels=$lbl_case" </dev/null >/dev/null 2>&1; then
		bad "the grammar refuses: $lbl_case"
	else
		ok "the grammar refuses: $lbl_case"
	fi
done
assert_eq "every refused set leaves the file byte-identical" "$lbl_before" "$(cat "$lbl_f")"
lbl_err="$(t set "$lbl_f" "Labels=Bug!" </dev/null 2>&1 >/dev/null || true)"
assert_contains "the refusal message names the label grammar" "$lbl_err" "kebab-case"

section "labels: new --label scaffolds the field"
lbl_new="$(new_path --name "Label Scaffolding" --label "bug docs Bug")"
assert_contains "new --label writes the canonical field" "$(cat "$lbl_new")" "**Labels:** bug, docs"
lbl_plain="$(new_path --name "Labelless Scaffold")"
assert_not_contains "new without --label carries no field" "$(cat "$lbl_plain")" "**Labels:**"
if t new --name "Bad Label" --label "no!" </dev/null >/dev/null 2>&1; then
	bad "new --label refuses a grammar violation"
else
	ok "new --label refuses a grammar violation"
fi

section "labels: the shared scan reads both separator forms identically"
# A hand-maintained space-separated field and a set-written comma-
# separated field must read identically through the header scan: show
# --json carries the verbatim field string, and the parsed token set is
# the consumer-side split, so the same tokens must surface from both
# storage spellings.
sed -i 's|^\*\*Progress:\*\* 0%$|**Progress:** 0%\n**Labels:** security  research|' "$lbl_f"
lbl_hand="$(t show "$lbl_f" --json)"
assert_contains "the show header object carries the verbatim hand-written field" "$lbl_hand" '"Labels":"security  research"'
t set "$lbl_f" Labels="security research" >/dev/null
lbl_set="$(t show "$lbl_f" --json)"
assert_contains "the show header object carries the canonical set form" "$lbl_set" '"Labels":"security, research"'

section "labels: lint shape findings"
# The lint rides the existing header-shape family: a malformed Labels
# field is hard on an open task, advisory on an archived one, and a
# canonical field reports nothing.
sed -i 's|^\*\*Labels:\*\* security, research$|**Labels:** bug,,security|' "$lbl_f"
lbl_lint="$(t lint 2>&1 || true)"
assert_contains "a double-comma field is a hard header-shape finding" "$lbl_lint" "HARD current/$(basename "$lbl_f"): header Labels not CLI-shaped"
assert_contains "the shape expectation names the token grammar" "$lbl_lint" "kebab-case tokens"
t close "$lbl_f" --force >/dev/null
t archive "$lbl_f" >/dev/null
lbl_lint_closed="$(t lint 2>&1 || true)"
assert_contains "the same shape drift is advisory on a closed file" "$lbl_lint_closed" "ADVISORY archive/$(basename "$lbl_f"): header Labels not CLI-shaped"

section "labels: usage text pins the grammar"
lbl_usage="$(t --help)"
assert_contains "the new usage line names the label option" "$lbl_usage" "--label TAGS"
assert_contains "the new usage names the token grammar" "$lbl_usage" "kebab-case tokens"
assert_contains "the set usage names the label grammar bounds" "$lbl_usage" "at most 32 characters and"
assert_contains "the set usage names the empty-value removal" "$lbl_usage" "the empty value removes the field"
rm -rf "$lbl_root"
export TASKS_DIR="$ROOT/.tasks"
DASH="$TASKS_DIR/dashboard.md"

section "labels: the list rows carry the parsed labels array"
# The row-level JSON surface: task_row objects carry labels as a parsed
# JSON array (empty when the field is absent), whatever the storage
# spelling. The human list line stays byte-identical to the unlabeled
# contract.
lb2_root="$ROOT/labels-rows"
rm -rf "$lb2_root"
export TASKS_DIR="$lb2_root/.tasks"
t init >/dev/null
DASH="$TASKS_DIR/dashboard.md"
lb2_a="$(new_path --name "Row Labeled" --label "bug, security")"
lb2_b="$(new_path --name "Row Handwritten")"
sed -i 's|^\*\*Progress:\*\* 0%$|**Progress:** 0%\n**Labels:** UX  research|' "$lb2_b"
lb2_c="$(new_path --name "Row Labelless")"
lb2_d="$(new_path --name "Row Near Token" --label bugfix)"
lb2_list_json="$(t list --json)"
assert_contains "a set-written row carries the parsed array" "$lb2_list_json" '"labels":["bug","security"]'
assert_contains "a hand-written row parses to the same canonical tokens" "$lb2_list_json" '"labels":["ux","research"]'
assert_contains "a labelless row carries the empty array" "$lb2_list_json" '"labels":[]'
lb2_line="$(t list | grep 'row-labeled')"
assert_eq "the human list line stays byte-identical to the four-column contract" "$(id_of "$lb2_a")	Triage	Triage	current/$(basename "$lb2_a")" "$lb2_line"

section "labels: the list --label filter"
# Repeatable, case-insensitive, exact-token OR matching, applying to
# both output modes; a no-match result prints the existing empty forms.
lb2_sel="$(t list --label bug)"
assert_eq "a single label selects exactly its rows" "$(id_of "$lb2_a")	Triage	Triage	current/$(basename "$lb2_a")" "$lb2_sel"
lb2_or="$(t list --label security --label ux)"
assert_contains "repeated flags OR across labels (first match)" "$lb2_or" "$(basename "$lb2_a")"
assert_contains "repeated flags OR across labels (second match)" "$lb2_or" "$(basename "$lb2_b")"
assert_not_contains "repeated flags stay exact OR (no labelless task)" "$lb2_or" "$(basename "$lb2_c")"
assert_contains "the filter input is case-insensitive" "$(t list --label BUG)" "$(basename "$lb2_a")"
assert_not_contains "exact-token matching never substring-matches (bug vs bugfix)" "$(t list --label bug)" "$(basename "$lb2_d")"
assert_contains "the complement token selects its own row" "$(t list --label ux)" "$(basename "$lb2_b")"
lb2_none_human="$(t list --label nosuch)"
assert_eq "a no-match filter prints the existing human empty form (nothing)" "" "$lb2_none_human"
assert_contains "a no-match filter prints the JSON empty array" "$(t list --label nosuch --json)" '"tasks":[]'
lb2_fjson="$(t list --label ux --json)"
assert_contains "the filter applies to JSON output too" "$lb2_fjson" '"labels":["ux","research"]'
assert_not_contains "the filtered JSON drops non-matching rows" "$lb2_fjson" "$(basename "$lb2_a")"
if t list --label "no!" </dev/null >/dev/null 2>&1; then
	bad "list refuses a non-token --label value"
else
	ok "list refuses a non-token --label value"
fi

section "labels: the frontier rows carry labels and the filter"
# The frontier row surface rides lint_scan_files' B record, so its task
# objects carry the same parsed array and the same OR filter; the
# summary counts describe the filtered set.
t set "$lb2_b" Status=Ready >/dev/null
lb2_fr_json="$(t frontier --json)"
assert_contains "a frontier task object carries the parsed labels array" "$lb2_fr_json" '"labels":["bug","security"]'
assert_contains "a labelless frontier object carries the empty array" "$lb2_fr_json" '"labels":[]'
lb2_fr_sel="$(t frontier --label ux)"
assert_contains "the frontier filter selects the matching row" "$lb2_fr_sel" "$(basename "$lb2_b")"
assert_not_contains "the frontier filter drops the other rows" "$lb2_fr_sel" "$(basename "$lb2_a")"
assert_contains "the frontier summary describes the filtered set" "$lb2_fr_sel" "frontier: 1 runnable of 1 task(s)"
assert_contains "a no-match frontier prints the empty summary form" "$(t frontier --label nosuch)" "frontier: 0 runnable of 0 task(s)"
if t frontier --label "no!" </dev/null >/dev/null 2>&1; then
	bad "frontier refuses a non-token --label value"
else
	ok "frontier refuses a non-token --label value"
fi

section "labels: the list and frontier usage name the flag"
lb2_usage="$(t --help)"
assert_contains "the list usage line names the --label flag" "$lb2_usage" "[--label TOKEN] [--limit N]"
assert_contains "the list usage names the OR semantics" "$lb2_usage" "OR across"
assert_contains "the frontier usage line names the --label flag" "$lb2_usage" "[--json] [--label TOKEN]"
assert_contains "the dashboard usage names the labels rollup array" "$lb2_usage" "labels array of per-label rollup records"
assert_contains "the dashboard usage names the human Labels section" "$lb2_usage" "Labels section"
rm -rf "$lb2_root"
export TASKS_DIR="$ROOT/.tasks"
DASH="$TASKS_DIR/dashboard.md"

section "labels: the global rollup over the live working set"
# The store-root parent's per-label rollup: counts across slices over
# the live working set (archived and terminal labeled tasks drop out),
# ordered count desc then label asc, rendered by the standing render
# --global parent and composed identically by the fresh read. The
# hand-written mixed-case space-separated field parses to the same
# tokens the set-written fields do, so the rollup groups them together.
lbl_root="$(mktemp -d)"
lbl_devroot="$lbl_root/dev"
lbl_store="$lbl_devroot/tasks"
lbl_t() { env -u TASKS_DIR -u TASKS_TEST_CLOCK TASKS_DEV_ROOT="$lbl_devroot" "$TASKS_BIN" "$@"; }
lbl_clock_t() { local dir="$1" clock="$2"; shift 2; env TASKS_DIR="$dir" TASKS_TEST_CLOCK="$clock" TASKS_DEV_ROOT="$lbl_devroot" "$TASKS_BIN" "$@"; }
lbl_render_t() { env -u TASKS_DIR TASKS_TEST_CLOCK="2026-06-15 12:00" TASKS_DEV_ROOT="$lbl_devroot" "$TASKS_BIN" render --global; }
lbl_read_t() { env -u TASKS_DIR TASKS_TEST_CLOCK="2026-06-15 12:00" TASKS_DEV_ROOT="$lbl_devroot" "$TASKS_BIN" dashboard --global; }
lbl_read_json_t() { env -u TASKS_DIR TASKS_TEST_CLOCK="2026-06-15 12:00" TASKS_DEV_ROOT="$lbl_devroot" "$TASKS_BIN" dashboard --global --json; }
mkdir -p "$lbl_store/alpha" "$lbl_store/beta"
lbl_t init --dir "$lbl_store/alpha" >/dev/null
lbl_t init --dir "$lbl_store/beta" >/dev/null
lbl_a1="$(wrapped_path lbl_clock_t "$lbl_store/alpha" "2026-06-14 10:00" new --name "Rollup Bug Security" --label "bug, security")"
lbl_a2="$(wrapped_path lbl_clock_t "$lbl_store/alpha" "2026-06-14 10:30" new --name "Rollup Bug In Progress" --status "In Progress" --label bug)"
lbl_a3="$(wrapped_path lbl_clock_t "$lbl_store/alpha" "2026-06-14 11:00" new --name "Rollup Research Archived" --label research)"
sed -i 's/^- \[ \] TODO$/- [x] TODO/' "$lbl_a3"
lbl_clock_t "$lbl_store/alpha" "2026-06-14 11:30" close "$lbl_a3" >/dev/null
lbl_clock_t "$lbl_store/alpha" "2026-06-14 11:30" archive "$lbl_a3" >/dev/null
lbl_b1="$(wrapped_path lbl_clock_t "$lbl_store/beta" "2026-06-14 12:00" new --name "Rollup Handwritten Bug UX")"
sed -i 's|^\*\*Progress:\*\* 0%$|**Progress:** 0%\n**Labels:** Bug  UX|' "$lbl_b1"
lbl_clock_t "$lbl_store/beta" "2026-06-14 12:30" set "$lbl_b1" Status=Ready >/dev/null
lbl_b2="$(wrapped_path lbl_clock_t "$lbl_store/beta" "2026-06-14 13:00" new --name "Rollup Docs Completed" --label docs)"
lbl_clock_t "$lbl_store/beta" "2026-06-14 13:30" set "$lbl_b2" Status=Completed Completed="2026-06-14 13:30" >/dev/null
lbl_rc=0
lbl_render_t >/dev/null 2>&1 || lbl_rc=$?
if ((lbl_rc == 0)); then ok "the rollup render exits 0"; else bad "the rollup render exits 0"; fi
assert_eq "the labels view is the parent's last section" "## Summary
## High-priority not started
## Blocked
## Stalled
## Aging
## Unowned debris
## Labels" "$(grep '^## ' "$lbl_store/dashboard.md")"
lbl_labels_body="$(awk '/^## Labels$/{f=1;next} f && /^## /{exit} f && /^---$/{exit} f && NF' "$lbl_store/dashboard.md")"
assert_eq "the labels view carries the live-set rollup in count desc then label asc order" "| Label | Count | Projects |
|-------|-------|----------|
| bug | 3 | alpha beta |
| security | 1 | alpha |
| ux | 1 | beta |" "$lbl_labels_body"
lbl_json="$(lbl_read_json_t)"
assert_contains "the JSON envelope carries the same rollup as a top-level labels array" "$lbl_json" '"labels":[{"label":"bug","count":3,"projects":["alpha","beta"]},{"label":"security","count":1,"projects":["alpha"]},{"label":"ux","count":1,"projects":["beta"]}]'
lbl_parse_rc=0
if command -v python3 >/dev/null 2>&1; then
	lbl_labels_tokens="$(printf '%s\n' "$lbl_json" | python3 -c 'import json, sys; d=json.load(sys.stdin); print(" ".join(r["label"] for r in d["labels"]))' 2>/dev/null)" || lbl_parse_rc=1
elif command -v jq >/dev/null 2>&1; then
	lbl_labels_tokens="$(printf '%s\n' "$lbl_json" | jq -r '[.labels[].label] | join(" ")' 2>/dev/null)" || lbl_parse_rc=1
else
	lbl_parse_rc=1
fi
if ((lbl_parse_rc == 0)) && [[ "$lbl_labels_tokens" == "bug security ux" ]]; then ok "the envelope parses with the live-set labels (the archived and Completed tokens stay out)"; else bad "the envelope parses with the live-set labels (the archived and Completed tokens stay out)"; fi
lbl_fresh="$(lbl_read_t)"
lbl_fresh_body="$(printf '%s\n' "$lbl_fresh" | awk '/^## Labels$/{f=1;next} f && /^## /{exit} f && /^---$/{exit} f && NF')"
assert_eq "the fresh read composes the labels view identically to the standing parent" "$lbl_labels_body" "$lbl_fresh_body"

section "labels: the cross-consumer agreement battery"
# One labeled task read through every surface in one place: the show
# snapshot carries the verbatim storage string, the list and frontier
# rows carry the same parsed array, and the global rollup counts the
# same token set — the FM-12 agreement-matrix pattern applied to the
# Labels field.
assert_contains "show --json's header object carries the verbatim Labels string" "$(lbl_clock_t "$lbl_store/alpha" "2026-06-15 12:00" show "$lbl_a1" --json)" '"Labels":"bug, security"'
assert_contains "list --json's row carries the parsed labels array" "$(lbl_clock_t "$lbl_store/alpha" "2026-06-15 12:00" list --json)" '"labels":["bug","security"]'
assert_contains "frontier --json's task object carries the parsed labels array" "$(lbl_clock_t "$lbl_store/alpha" "2026-06-15 12:00" frontier --json)" '"labels":["bug","security"]'
assert_contains "the rollup counts the agreement task's first token across both slices" "$lbl_json" '"label":"bug","count":3,"projects":["alpha","beta"]'
assert_contains "the rollup counts the agreement task's unique token alone" "$lbl_json" '"label":"security","count":1,"projects":["alpha"]'

# The glob edge and the frontier separator-form leg: a hand-edited
# glob-metacharacter token must surface as the identical literal token
# on every read surface (list, frontier, and the rollup in both forms);
# the pre-refactor frontier leaked cwd filenames through its unquoted
# command substitution, so its leg here is the one intended behavior
# change of the refactor. The write paths refuse the glob token and lint
# flags the field hard on open tasks (the standing pins); these legs pin
# the read-side agreement, plus the frontier leg for a hand-written
# separator field, which the standing sections pin only through show
# and list.
lbl_glob_f="$(wrapped_path lbl_clock_t "$lbl_store/beta" "2026-06-14 14:00" new --name "Rollup Glob Edge")"
lbl_sep_f="$(wrapped_path lbl_clock_t "$lbl_store/beta" "2026-06-14 14:30" new --name "Rollup Frontier Separator")"
sed -i 's|^\*\*Progress:\*\* 0%$|**Progress:** 0%\n**Labels:** *|' "$lbl_glob_f"
sed -i 's|^\*\*Progress:\*\* 0%$|**Progress:** 0%\n**Labels:** UX  Research|' "$lbl_sep_f"
lbl_glob_rc=0
lbl_render_t >/dev/null 2>&1 || lbl_glob_rc=$?
if ((lbl_glob_rc == 0)); then ok "the glob-edge fixtures re-render the parent"; else bad "the glob-edge fixtures re-render the parent"; fi
assert_contains "list --json carries the glob token as the literal token" "$(lbl_clock_t "$lbl_store/beta" "2026-06-15 12:00" list --json)" '"labels":["*"]'
assert_contains "frontier --json carries the glob token as the literal token (no cwd filenames)" "$(lbl_clock_t "$lbl_store/beta" "2026-06-15 12:00" frontier --json)" '"labels":["*"]'
lbl_glob_body="$(printf '%s\n' "$(lbl_read_t)" | awk '/^## Labels$/{f=1;next} f && /^## /{exit} f && /^---$/{exit} f && NF')"
assert_contains "the rollup human table carries the glob token's row" "$lbl_glob_body" '| * | 1 | beta |'
lbl_glob_json="$(lbl_read_json_t)"
assert_contains "the rollup JSON array carries the glob token record" "$lbl_glob_json" '"label":"*","count":1,"projects":["beta"]'
assert_contains "frontier --json parses a hand-written separator field to the parsed array" "$(lbl_clock_t "$lbl_store/beta" "2026-06-15 12:00" frontier --json)" '"labels":["ux","research"]'
rm -rf "$lbl_root"

section "readonly posture: seal-on-create and every verb's write"
# The store's readonly contract: every file the CLI commits lands sealed
# at 0400 and stays sealed when the CLI's own verbs mutate it, because
# every task-file write is a staged-temp-plus-rename that never opens the
# standing file. Each probe pins the verb's success (the posture must
# never cost a verb its write) and the file's mode after it.
ro_run() { # <label> <command...>: run one CLI verb, pin its exit status
	local label="$1"; shift
	local rc=0
	"$@" >/dev/null 2>&1 || rc=$?
	assert_eq "$label" "0" "$rc"
}
ro_t() { env -u TASKS_DIR -u TASKS_TEST_CLOCK TASKS_DEV_ROOT="$ro_devroot" "$TASKS_BIN" "$@"; }
ro_clock_t() { local dir="$1" clock="$2"; shift 2; env TASKS_DIR="$dir" TASKS_TEST_CLOCK="$clock" TASKS_DEV_ROOT="$ro_devroot" "$TASKS_BIN" "$@"; }
ro_root="$ROOT/roposture"
ro_devroot="$ro_root/dev"
ro_store="$ro_devroot/tasks"
mkdir -p "$ro_store/only" "$ro_store/peer"
ro_t init --dir "$ro_store/only" >/dev/null
ro_t init --dir "$ro_store/peer" >/dev/null
f_ro1="$(new_path --name "Seal Posture Fixture")"
assert_eq "new seals the created task file at 0400" "400" "$(stat -c '%a' "$f_ro1")"
ro_run "log succeeds against the sealed task" t log "$(basename "$f_ro1")" "seal-on-write probe"
assert_eq "log leaves the sealed file at 0400" "400" "$(stat -c '%a' "$f_ro1")"
ro_edit_rc=0
printf 'sealed body\n' | t edit "$(basename "$f_ro1")" --section "Objective" --append - >/dev/null 2>&1 || ro_edit_rc=$?
assert_eq "edit succeeds against the sealed task" "0" "$ro_edit_rc"
assert_eq "edit leaves the sealed file at 0400" "400" "$(stat -c '%a' "$f_ro1")"
ro_run "set succeeds against the sealed task" t set "$(basename "$f_ro1")" Priority=High
assert_eq "set leaves the sealed file at 0400" "400" "$(stat -c '%a' "$f_ro1")"
ro_report_rc=0
printf 'report body\n' | t report "$(basename "$f_ro1")" --slug seal-probe --from worker --digest "sealed deposit" - >/dev/null 2>&1 || ro_report_rc=$?
assert_eq "report succeeds against the sealed task" "0" "$ro_report_rc"
assert_eq "report leaves the sealed file at 0400" "400" "$(stat -c '%a' "$f_ro1")"
ro_run "claim succeeds against the sealed task" t claim "$(basename "$f_ro1")" --owner seal-probe
assert_eq "claim leaves the sealed file at 0400" "400" "$(stat -c '%a' "$f_ro1")"
ro_release_rc=0
TASKS_SESSION=seal-probe t release "$(basename "$f_ro1")" --generation "$(gen_of "$f_ro1")" >/dev/null 2>&1 || ro_release_rc=$?
assert_eq "release succeeds against the sealed task" "0" "$ro_release_rc"
assert_eq "release leaves the sealed file at 0400" "400" "$(stat -c '%a' "$f_ro1")"
f_ro2="$(wrapped_path ro_clock_t "$ro_store/only" "2026-06-15 09:00" new --name "Seal Link Fixture")"
f_ro3="$(wrapped_path ro_clock_t "$ro_store/peer" "2026-06-15 09:30" new --name "Seal Link Target")"
ro_run "link succeeds against a sealed task" ro_clock_t "$ro_store/only" "2026-06-15 10:00" link --project only "$(basename "$f_ro2")" "peer/$(id_of "$f_ro3")"
assert_eq "link leaves the sealed file at 0400" "400" "$(stat -c '%a' "$f_ro2")"
sed -i 's/^- \[ \] TODO$/- [x] TODO/' "$f_ro2" "$f_ro3"
ro_run "close --with-linked succeeds against sealed members" ro_clock_t "$ro_store/only" "2026-06-15 11:00" close --with-linked "$(basename "$f_ro2")"
assert_eq "close leaves the first member sealed at 0400" "400" "$(stat -c '%a' "$f_ro2")"
assert_eq "close leaves the linked member sealed at 0400" "400" "$(stat -c '%a' "$f_ro3")"
ro_run "stamp succeeds against the sealed terminal task" ro_clock_t "$ro_store/only" "2026-06-15 11:15" stamp "$(basename "$f_ro2")"
assert_eq "stamp leaves the sealed terminal file at 0400" "400" "$(stat -c '%a' "$f_ro2")"

section "readonly posture: the render sweep migrates standing files"
# The migration and drift-repair contract: the sweep inside every render
# seals every current/ and archive/ task file whatever its standing mode,
# so files left writable before the posture (the legacy corpus, a writer
# killed between create and seal) converge on the sealed mode with no
# content change, and an already sealed corpus renders as a mode-and-
# content no-op. The fixtures stand at the surveyed legacy modes (0644,
# 0664, and the 0600 the pre-posture CLI itself wrote).
f_mig1="$(new_path --name "Migration Residue A")"; chmod 0644 "$f_mig1"
f_mig2="$(new_path --name "Migration Residue B")"; chmod 0664 "$f_mig2"
f_mig3="$(new_path --name "Migration Residue C")"; chmod 0600 "$f_mig3"
mig_before="$(cat "$f_mig1" "$f_mig2" "$f_mig3")"
t render >/dev/null
assert_eq "the sweep seals a 0644 standing file" "400" "$(stat -c '%a' "$f_mig1")"
assert_eq "the sweep seals a 0664 standing file" "400" "$(stat -c '%a' "$f_mig2")"
assert_eq "the sweep seals a 0600 standing file" "400" "$(stat -c '%a' "$f_mig3")"
assert_eq "the sweep migrates with no content change" "$mig_before" "$(cat "$f_mig1" "$f_mig2" "$f_mig3")"
t render >/dev/null
assert_eq "a second render over sealed files is a mode no-op" "400 400 400" "$(stat -c '%a' "$f_mig1") $(stat -c '%a' "$f_mig2") $(stat -c '%a' "$f_mig3")"
assert_eq "a second render over sealed files is a content no-op" "$mig_before" "$(cat "$f_mig1" "$f_mig2" "$f_mig3")"

section "readonly posture: dashboards seal and regenerate"
# The derived dashboards carry the same seal (Decision D3): both render
# paths are staged-temp-plus-rename commits, so the slice render seals
# dashboard.md, the parent render seals the store-root dashboard.md, and
# a verb's per-write rebuild (the cadence hook) regenerates the sealed
# parent byte-identically to a fresh assembly.
assert_eq "the slice render seals the board dashboard" "400" "$(stat -c '%a' "$TASKS_DIR/dashboard.md")"
ro_t render --global >/dev/null
assert_eq "the parent render seals the store-root dashboard" "400" "$(stat -c '%a' "$ro_store/dashboard.md")"
assert_eq "the sweep seals each dev-root slice dashboard" "400 400" "$(stat -c '%a' "$ro_store/only/dashboard.md") $(stat -c '%a' "$ro_store/peer/dashboard.md")"
f_ro4="$(wrapped_path ro_clock_t "$ro_store/peer" "2026-06-15 10:00" new --name "Seal Regeneration Fixture")"
ro_run "log on a sealed slice task regenerates normally" ro_clock_t "$ro_store/peer" "2026-06-15 11:30" log "$(basename "$f_ro4")" "posture regeneration probe"
ro_hooked="$(cat "$ro_store/dashboard.md")"
ro_clock_t "$ro_store/peer" "2026-06-15 11:30" render --global >/dev/null
assert_eq "the verb's hook rebuild matches a fresh parent assembly" "$ro_hooked" "$(cat "$ro_store/dashboard.md")"
assert_eq "the rebuilt parent stands sealed at 0400" "400" "$(stat -c '%a' "$ro_store/dashboard.md")"

section "readonly posture: the archive move preserves the seal"
# cmd_archive commits a directory rename, never a content write, so a
# sealed terminal task lands in archive/ still sealed.
f_roarch="$(new_path --name "Archival Seal Probe")"
sed -i 's/^- \[ \] TODO$/- [x] TODO/' "$f_roarch"
t close "$(basename "$f_roarch")" >/dev/null
ro_run "archive succeeds against a sealed terminal task" t archive "$(basename "$f_roarch")"
assert_eq "the sealed task lands in archive/ still at 0400" "400" "$(stat -c '%a' "$TASKS_DIR/archive/$(basename "$f_roarch")")"

section "readonly posture: direct writes are denied"
# The posture's teeth: an open-for-write path (a truncating or appending
# shell redirect, the class every edit tool uses) is denied at the OS
# level against a sealed task file. Permission bits do not bind root, so
# the pins gate under the harness's EUID discipline: a root run accounts
# them as labeled skips; a non-root run must not skip.
ro_sealed_before="$(cat "$f_ro1")"
if ((EUID == 0)); then
	skip_test "a truncating redirect to a sealed task file is denied (root is immune to permission bits)"
	skip_test "an appending redirect to a sealed task file is denied (root is immune to permission bits)"
	skip_test "the denied writes leave the sealed content untouched (root is immune to permission bits)"
else
	( >"$f_ro1" ) 2>/dev/null && bad "a truncating redirect to a sealed task file is denied" || ok "a truncating redirect to a sealed task file is denied"
	( printf 'trespass\n' >>"$f_ro1" ) 2>/dev/null && bad "an appending redirect to a sealed task file is denied" || ok "an appending redirect to a sealed task file is denied"
	assert_eq "the denied writes leave the sealed content untouched" "$ro_sealed_before" "$(cat "$f_ro1")"
fi
rm -rf "$ro_root"

section "harness self-pin controls"

# The runner must be unable to report green on a shrunk run: each control
# builds a throwaway suite against the real harness and pins the verdict
# print_result must produce. Fixture bodies are printf-composed so no
# literal 'section "..."' line lands in this file; the END coverage check
# scans this file as its own manifest and must see only real call sites.
selfpin_fixture() { # outfile declared_total section_name...
	local out="$1" declared="$2" s
	shift 2
	{
		printf '#!/usr/bin/env bash\n'
		printf 'set -uo pipefail\n'
		printf 'source %q\n' "$REPO_ROOT/tests/tasks-cli/lib/harness.sh"
		printf 'EXPECTED_ASSERTIONS=%s\n' "$declared"
		for s in "$@"; do
			printf 'section "%s"\n' "$s"
			printf 'ok "fixture assertion"\nok "fixture assertion"\n'
		done
		printf 'print_result\n((fail == 0)) || exit 1\n'
	} > "$out"
}

selfpin_run() { # outfile: run a fixture, capture exit in selfpin_rc and its ANSI-stripped output in selfpin_out
	selfpin_rc=0
	selfpin_out="$(bash "$1" 2>&1)" || selfpin_rc=$?
	selfpin_out="$(sed 's/\x1b\[[0-9;]*m//g' <<<"$selfpin_out")"
}

selfpin_fixture "$ROOT/selfpin-pos.sh" 4 "fixture alpha" "fixture beta"
selfpin_run "$ROOT/selfpin-pos.sh"
assert_eq "self-pin positive control: conforming fixture exits 0" 0 "$selfpin_rc"
assert_contains "self-pin positive control: section headers still print" "$selfpin_out" "== fixture alpha =="
assert_contains "self-pin positive control: both sections register" "$selfpin_out" "== fixture beta =="
assert_contains "self-pin positive control: full total reported" "$selfpin_out" "4 passed, 0 failed"

selfpin_fixture "$ROOT/selfpin-drop.sh" 4 "fixture alpha" "fixture beta"
sed -i 's/^section "fixture beta"$/if false; then\nsection "fixture beta"\nfi/' "$ROOT/selfpin-drop.sh"
selfpin_run "$ROOT/selfpin-drop.sh"
if ((selfpin_rc == 0)); then
	bad "self-pin drop control: a skipped section start fails the run"
else
	ok "self-pin drop control: a skipped section start fails the run"
fi
assert_contains "self-pin drop control: failure names the dropped section" "$selfpin_out" "fixture beta"
assert_contains "self-pin drop control: failure names the never-ran class" "$selfpin_out" "never ran"

selfpin_fixture "$ROOT/selfpin-total.sh" 9 "fixture alpha" "fixture beta"
selfpin_run "$ROOT/selfpin-total.sh"
if ((selfpin_rc == 0)); then
	bad "self-pin total control: a wrong declared total fails the run"
else
	ok "self-pin total control: a wrong declared total fails the run"
fi
assert_contains "self-pin total control: drift names the actual total" "$selfpin_out" "4 passed, the suite declares 9"
assert_contains "self-pin total control: drift gives per-section diagnostics" "$selfpin_out" "fixture beta: 2"

# Skip is a root-only accounting: the fixture gates its skip_test calls
# under the EUID condition they name (root), so each environment's leg
# contributes the same declared total -- the host run passes all four
# assertions, the root run passes two and labels two skips -- and both
# runs reconcile the declaration and exit 0.
selfpin_fixture "$ROOT/selfpin-skip.sh" 4 "fixture alpha"
sed -i "s/^print_result$/if ((EUID == 0)); then\\nskip_test \"fixture skip one\"\\nskip_test \"fixture skip two\"\\nelse\\nok \"fixture host one\"\\nok \"fixture host two\"\\nfi\\nprint_result/" "$ROOT/selfpin-skip.sh"
selfpin_run "$ROOT/selfpin-skip.sh"
if ((EUID == 0)); then
	assert_eq "self-pin skip control: labeled skips reconcile the declared total" 0 "$selfpin_rc"
	assert_contains "self-pin skip control: the result line names the skips" "$selfpin_out" "2 passed, 0 failed, 2 skipped"
else
	assert_eq "self-pin skip control: the gated fixture keeps the host run green" 0 "$selfpin_rc"
	assert_not_contains "self-pin skip control: the host run reports no skips" "$selfpin_out" "skipped"
fi

# The attack the tolerance must not excuse off root: swapping any
# assertion for an unconditional skip_test reconciles the declaration on
# every run, so the pin fails the non-root run for it (the coverage-loss
# class) while root stays green -- the skip there is the sanctioned
# accounting for a provocation root is immune to.
selfpin_fixture "$ROOT/selfpin-swap.sh" 4 "fixture alpha"
sed -i "s/^print_result$/skip_test \"fixture skip one\"\\nskip_test \"fixture skip two\"\\nprint_result/" "$ROOT/selfpin-swap.sh"
selfpin_run "$ROOT/selfpin-swap.sh"
if ((EUID == 0)); then
	assert_eq "self-pin swap control: root tolerates the ungated skips it causes" 0 "$selfpin_rc"
	assert_contains "self-pin swap control: the root result line names the skips" "$selfpin_out" "2 passed, 0 failed, 2 skipped"
else
	if ((selfpin_rc == 0)); then
		bad "self-pin swap control: an ungated skip fails the host pin"
	else
		ok "self-pin swap control: an ungated skip fails the host pin"
	fi
	assert_contains "self-pin swap control: the failure names the root-only skip class" "$selfpin_out" "root-only accounting"
fi

# Skips cannot excuse a real shortfall: pass plus labeled skip still short
# of the declaration fails, so a skip is an accounting label, never a
# blind spot.
selfpin_fixture "$ROOT/selfpin-short.sh" 9 "fixture alpha"
sed -i "s/^print_result$/skip_test \"fixture skip one\"\\nskip_test \"fixture skip two\"\\nprint_result/" "$ROOT/selfpin-short.sh"
selfpin_run "$ROOT/selfpin-short.sh"
if ((selfpin_rc == 0)); then
	bad "self-pin shortfall control: skips do not excuse a drift below the declaration"
else
	ok "self-pin shortfall control: skips do not excuse a drift below the declaration"
fi
assert_contains "self-pin shortfall control: drift names the pass total against the declaration" "$selfpin_out" "2 passed, the suite declares 9"

# The manifest sed sees only `section "name"` lines, so a call site
# outside that shape registers at runtime without entering the manifest;
# the coverage gate must flag it instead of silently leaving it unpinned.
# Single quotes are the same sabotage shape the design challenge used.
selfpin_fixture "$ROOT/selfpin-undeclared.sh" 4 "fixture alpha"
sed -i "s/^print_result$/section 'fixture odd'\\nok \"fixture assertion\"\\nok \"fixture assertion\"\\nprint_result/" "$ROOT/selfpin-undeclared.sh"
selfpin_run "$ROOT/selfpin-undeclared.sh"
if ((selfpin_rc == 0)); then
	bad "self-pin undeclared control: a section call the manifest cannot see fails the run"
else
	ok "self-pin undeclared control: a section call the manifest cannot see fails the run"
fi
assert_contains "self-pin undeclared control: failure names the unseen section" "$selfpin_out" "fixture odd"
assert_contains "self-pin undeclared control: failure names the absent-from-manifest class" "$selfpin_out" "absent from the static manifest"
assert_contains "self-pin undeclared control: the pass total stays untouched" "$selfpin_out" "4 passed, 1 failed"

# A derivation that cannot read SUITE_FILE must end the run loud, not
# vacuously pass with an empty manifest while the manifest proves the
# suite adopted the mechanism.
selfpin_fixture "$ROOT/selfpin-derive.sh" 4 "fixture alpha" "fixture beta"
sed -i "s|^print_result$|SUITE_FILE=$ROOT/selfpin-gone-manifest.sh\\nprint_result|" "$ROOT/selfpin-derive.sh"
selfpin_run "$ROOT/selfpin-derive.sh"
if ((selfpin_rc == 0)); then
	bad "self-pin derivation control: a failed manifest derivation fails the run"
else
	ok "self-pin derivation control: a failed manifest derivation fails the run"
fi
assert_contains "self-pin derivation control: failure names the derivation class" "$selfpin_out" "manifest derivation failed"
assert_contains "self-pin derivation control: failure names the unreadable path" "$selfpin_out" "selfpin-gone-manifest.sh"
assert_contains "self-pin derivation control: exactly one violation fires" "$selfpin_out" "4 passed, 1 failed"

 print_result
((fail == 0)) || exit 1
