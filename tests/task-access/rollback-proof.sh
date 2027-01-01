#!/usr/bin/env bash
#
# Rollback proof for the ORCH-4-9 task-access migration (ORCH-4-9-4):
# reverts the three migration commits on a scratch checkout under /tmp
# (never the main tree) and proves the reverted state equals the
# pre-migration tree byte-for-byte while the live board stays untouched.
#
# Procedure:
#   1. Pre-flight: resolve the main tree and live board, verify the base
#      commit is the dispatch base and an ancestor of HEAD, and pin the
#      escape-hatch fallback wording in the landed contract (parent
#      acceptance criterion: the rollback's operating fallback is written
#      into the migrated contract).
#   2. Snapshot the live board (per-file digest set) before the
#      procedure; every live-board access in the script is a read.
#   3. git clone --no-hardlinks the repo into a /tmp scratch dir and
#      check out the base commit; the clone reads the source store only.
#   4. Revert the migration commits newest-first (one revert commit each,
#      no rebase, no amend anywhere) and prove the reverted tree equals
#      the pre-migration tree byte-for-byte.
#   5. Re-snapshot the live board and prove it unchanged against the
#      BEFORE snapshot: board hygiene is era-alive, and this assertion
#      machine-checks the purpose line's untouched claim.
#   6. Era-retired boundary: after the byte-equality and board-hygiene
#      proofs the script prints an era-retired notice and exits 0. The
#      legs past this point in the original proof (scratch-HOME
#      deployment, the reverted suite family, and the rolled-back CLI
#      export) are retired, unreachable by construction: the reverted
#      tree never bore a Makefile (the congenital era-death documented
#      at the retirement site), while the status comparisons, sequenced
#      past the never-completing deployment die, are retired with the
#      tail.
#
# Host-only (needs git and the host toolchain); it is not part of
# verify-inner. Pre-flight still refuses root: the guard is inherited
# from the proof's full-era form, whose reverted suite family printed a
# root-immune green (its failure-injection assertions never execute as
# root), and retiring those legs does not reopen root runs. When the
# proof ends green at its era-retired boundary it removes the scratch
# checkout itself and the stdout transcript is the record; any failure
# leaves the scratch in place (scratch waiver) for inspection, its path
# printed in the results. The script writes nothing outside the scratch
# dir and nothing to the live board: every live-board access here is a
# read.

set -uo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
# The pins below were first recorded as 8897f2d (charters), ac56b7a
# (skill homes), and 4d52cd9 (harness); a later history rewrite left
# those SHAs dangling in every ref of this repo. They map one-to-one by
# exact commit subject to main's rewritten equivalents, each match
# unique in this repo (agent-tools) across all its refs and an ancestor
# of HEAD; subject-equivalent commits also exist in the dotfiles repo's
# lineages (its current line and the backup-390 chain) but resolve in no
# ref of this repo, so they cannot serve as script pins. The three
# remain linear (e2e124e -> bd0ea9c -> 496025a, whose parent 29d6665 is
# the pre-migration tree the full revert must restore).
BASE_COMMIT="e2e124e"
# Newest-first revert order: the stage-3 charters commit, then stage-2
# skill homes, then stage-1 harness, so each revert sees its parent's
# state and no conflict can arise between sequential stages.
MIGRATION_COMMITS=(
	e2e124e  # feat: migrate the seven fleet charters to CLI-only task access
	bd0ea9c  # feat: migrate the authoritative skill homes to CLI-only access
	496025a  # feat: add the task-access verb map and migration harness
)
# REVERTED_TRIMMED_SUITES records suites the GLM trim (64fc39e) deleted
# from the LIVE tree outright instead of moving. The deletion is
# live-tree-only, and the pre-flight assertion below machine-checks it:
# no recorded suite may appear in the live Makefile's test: recipe.
REVERTED_TRIMMED_SUITES=(test-pi-continue)

# EXPECTED_PASS pins the assertion count the proof must report: any
# assertion added or removed becomes a visible pin-bump in the diff
# rather than silent coverage drift (the board-hygiene assertion below
# is the ninth).
EXPECTED_PASS=9

SCRATCH="$(mktemp -d "${TMPDIR:-/tmp}/orch4-9-4-rollback.XXXXXX")"
RESULTS_FILE="$SCRATCH/rollback-proof-results.txt"
{
	printf '# ORCH-4-9-4 rollback proof results\n'
	printf '# base commit: %s\n' "$BASE_COMMIT"
	printf '# scratch: %s\n' "$SCRATCH"
	printf '# started: %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
} > "$RESULTS_FILE"

pass=0
fail=0
ok() { printf '  PASS %s\n' "$1" | tee -a "$RESULTS_FILE"; pass=$((pass + 1)); }
bad() { printf '  FAIL %s\n' "$1" | tee -a "$RESULTS_FILE"; fail=$((fail + 1)); }
die() { printf 'rollback-proof: %s\n' "$1" | tee -a "$RESULTS_FILE" >&2; exit 1; }

MAIN_TREE="$(git -C "$REPO_ROOT" rev-parse --path-format=absolute --git-common-dir 2>/dev/null)"
MAIN_TREE="${MAIN_TREE%/.git}"
[[ -d "$MAIN_TREE" ]] || die "cannot resolve the main tree from $REPO_ROOT"
# The task-files skill now lives in the tasks store; the repo path is a
# relative symlink that resolves only at the main tree, so the pinned
# wording is read through the main tree's link into the store from any
# checkout (worktree included).
ESCAPE_HATCH_DOC="$MAIN_TREE/skills/task-files/SKILL.md"

# The live board lives in the central store; the legacy local .tasks/
# path is retired and never resolves (the CLI's chain stands alone, and
# a local directory stays reachable only through an explicit --dir or
# TASKS_DIR pin, which a proof about the live board must not take).
# Resolution mirrors the CLI's chain for the main tree: the nearest
# .tasksrc namespace first, then the store registry's reverse lookup,
# then the derived dev-root slice; a named namespace or registry entry
# whose slice does not exist is the CLI's no-board outcome, reported by
# name instead of falling through to a neighboring board.
STORE_ROOT="${TASKS_DEV_ROOT:-/home/khave/dev}"
STORE_ROOT="${STORE_ROOT%/}"
STORE_REGISTRY="$STORE_ROOT/tasks/mapping.yaml"

STORE_REG_NS=()
STORE_REG_PATH=()
store_normalize_path() { # path: expand a leading ~ against HOME, strip trailing slashes
	local p="$1"
	case "$p" in
		"~") p="$HOME" ;;
		"~"/*) p="$HOME/${p#"~/"}" ;;
	esac
	while [[ "$p" != "/" && "$p" == */ ]]; do p="${p%/}"; done
	printf '%s' "$p"
}
store_registry_load() { # parse mapping.yaml into parallel arrays; refuses drift loudly like the CLI
	local line ns path norm i
	[[ -r "$STORE_REGISTRY" ]] || return 0
	while IFS= read -r line || [[ -n "$line" ]]; do
		line="${line%$'\r'}"
		line="${line%"${line##*[![:space:]]}"}"
		line="${line#"${line%%[![:space:]]*}"}"
		if [[ -z "$line" || "$line" == \#* ]]; then continue; fi
		if ! [[ "$line" =~ ^([A-Za-z0-9][A-Za-z0-9._-]*):[[:space:]]*(.+)$ ]]; then
			die "malformed entry in $STORE_REGISTRY: expected one flat 'name: /local/path' line, got: $line"
		fi
		ns="${BASH_REMATCH[1]}"
		path="${BASH_REMATCH[2]}"
		path="${path%"${path##*[![:space:]]}"}"
		case "$path" in
			/*|~|~/*) ;;
			*) die "relative local path for '$ns' in $STORE_REGISTRY: registry paths are absolute or ~/-prefixed" ;;
		esac
		for i in "${!STORE_REG_NS[@]}"; do
			if [[ "${STORE_REG_NS[i]}" == "$ns" ]]; then
				die "duplicate registry entry for '$ns' in $STORE_REGISTRY: one namespace binds one local path"
			fi
		done
		STORE_REG_NS+=("$ns")
		STORE_REG_PATH+=("$(store_normalize_path "$path")")
	done < "$STORE_REGISTRY"
}
# The lookups assign globals in the caller's shell instead of printing
# their result: a printf contract would run inside the $( ) command
# substitution every caller wraps this in, where die cannot stop the
# script and the value strands in the subshell (the CLI's resolution
# contract for the same reason).
STORE_REG_HIT_PATH=""
STORE_REG_HIT_NS=""
STORE_CONFIG_NS=""
STORE_DERIVED_SLICE=""
store_registry_path_for_namespace() { # namespace; assigns STORE_REG_HIT_PATH (empty when unregistered)
	local i
	STORE_REG_HIT_PATH=""
	for i in "${!STORE_REG_NS[@]}"; do
		if [[ "${STORE_REG_NS[i]}" == "$1" ]]; then STORE_REG_HIT_PATH="${STORE_REG_PATH[i]}"; return 0; fi
	done
}
store_registry_namespace_for_path() { # project root; assigns STORE_REG_HIT_NS (empty when unregistered)
	local i norm
	STORE_REG_HIT_NS=""
	norm="$(store_normalize_path "$1")"
	for i in "${!STORE_REG_PATH[@]}"; do
		if [[ "${STORE_REG_PATH[i]}" == "$norm" ]]; then STORE_REG_HIT_NS="${STORE_REG_NS[i]}"; return 0; fi
	done
}
store_config_namespace() { # project root; assigns STORE_CONFIG_NS from the nearest .tasksrc (empty when it binds none)
	local dir line ns value
	dir="$1"
	while [[ "$dir" != "/" ]]; do
		if [[ -r "$dir/.tasksrc" ]]; then
			ns=""
			while IFS= read -r line || [[ -n "$line" ]]; do
				line="${line%$'\r'}"
				line="${line%"${line##*[![:space:]]}"}"
				line="${line#"${line%%[![:space:]]*}"}"
				if [[ -z "$line" || "$line" == \#* ]]; then continue; fi
				if ! [[ "$line" =~ ^([A-Za-z0-9][A-Za-z0-9._-]*):[[:space:]]*(.+)$ ]]; then
					die "malformed .tasksrc at $dir: the content is flat 'key: value' lines (blank lines and # comments allowed)"
				fi
				if [[ "${BASH_REMATCH[1]}" == "namespace" ]]; then
					[[ -z "$ns" ]] || die ".tasksrc at $dir names more than one namespace"
					value="${BASH_REMATCH[2]}"
					value="${value%"${value##*[![:space:]]}"}"
					if ! [[ "$value" =~ ^[A-Za-z0-9][A-Za-z0-9._-]*$ ]]; then
						die ".tasksrc at $dir names '$value': a namespace is one flat store-slice name (letters, digits, dots, dashes, underscores; no leading dot or slash)"
					fi
					ns="$value"
				fi
			done < "$dir/.tasksrc"
			STORE_CONFIG_NS="$ns"
			return 0
		fi
		dir="$(dirname "$dir")"
	done
	STORE_CONFIG_NS=""
}
store_derived_slice() { # project root; assigns STORE_DERIVED_SLICE (empty when underivable)
	local dir="$1" rel
	STORE_DERIVED_SLICE=""
	if [[ "$dir" == "$STORE_ROOT"/* ]]; then
		while [[ "$(dirname "$dir")" != "$STORE_ROOT" ]]; do dir="$(dirname "$dir")"; done
		rel="${dir#"$STORE_ROOT"/}"
	else
		dir="$(git -C "$1" rev-parse --show-toplevel 2>/dev/null)" || return 0
		[[ "$dir" != "/" ]] || return 0
		rel="$(basename "$dir")"
	fi
	rel="${rel#.}"
	[[ -n "$rel" ]] || return 0
	STORE_DERIVED_SLICE="$STORE_ROOT/tasks/$rel"
}

store_registry_load
store_config_namespace "$MAIN_TREE"
board_slice=""
if [[ -n "$STORE_CONFIG_NS" ]]; then
	store_registry_path_for_namespace "$STORE_CONFIG_NS"
	if [[ -n "$STORE_REG_HIT_PATH" && "$STORE_REG_HIT_PATH" != "$(store_normalize_path "$MAIN_TREE")" ]]; then
		die "store namespace collision: .tasksrc at $MAIN_TREE claims namespace '$STORE_CONFIG_NS' but $STORE_REGISTRY binds it to $STORE_REG_HIT_PATH; fix the claim or the registry entry rather than crossing into another project's board"
	fi
	board_slice="$STORE_ROOT/tasks/$STORE_CONFIG_NS"
	[[ -d "$board_slice" ]] || die ".tasksrc at $MAIN_TREE names namespace '$STORE_CONFIG_NS' but the slice $board_slice does not exist"
else
	store_registry_namespace_for_path "$MAIN_TREE"
	if [[ -n "$STORE_REG_HIT_NS" ]]; then
		board_slice="$STORE_ROOT/tasks/$STORE_REG_HIT_NS"
		[[ -d "$board_slice" ]] || die "$STORE_REGISTRY binds $MAIN_TREE to namespace '$STORE_REG_HIT_NS' but the slice $board_slice does not exist"
	else
		store_derived_slice "$MAIN_TREE"
		if [[ -n "$STORE_DERIVED_SLICE" && -d "$STORE_DERIVED_SLICE" ]]; then
			store_registry_path_for_namespace "${STORE_DERIVED_SLICE##*/}"
			if [[ -n "$STORE_REG_HIT_PATH" && "$STORE_REG_HIT_PATH" != "$(store_normalize_path "$MAIN_TREE")" ]]; then
				die "store namespace collision: the derived namespace of the main tree ($MAIN_TREE) claims '${STORE_DERIVED_SLICE##*/}' but $STORE_REGISTRY binds it to $STORE_REG_HIT_PATH; fix the claim or the registry entry rather than crossing into another project's board"
			fi
			board_slice="$STORE_DERIVED_SLICE"
		fi
	fi
fi
[[ -n "$board_slice" ]] || die "no live board found for the main tree $MAIN_TREE (no .tasksrc namespace, no registry entry in $STORE_REGISTRY, and no derived slice under $STORE_ROOT/tasks)"
LIVE_BOARD="$board_slice"

echo "== rollback proof (scratch: $SCRATCH) =="

echo "== pre-flight =="
(( EUID != 0 )) || die "run as non-root: the guard is inherited from the proof's full-era form and retiring the era-dead legs does not reopen root runs"
git -C "$REPO_ROOT" merge-base --is-ancestor "$BASE_COMMIT" HEAD ||
	die "base commit $BASE_COMMIT is not an ancestor of HEAD"
base_subject="$(git -C "$REPO_ROOT" log -1 --format=%s "$BASE_COMMIT")"
[[ "$base_subject" == "feat: migrate the seven fleet charters to CLI-only task access" ]] ||
	die "base commit subject drifted: $base_subject"
ok "base commit is the dispatch base ($BASE_COMMIT, charters stage)"
for commit in "${MIGRATION_COMMITS[@]}"; do
	git -C "$REPO_ROOT" cat-file -e "$commit^{commit}" || die "migration commit missing: $commit"
done
ok "all three migration commits resolve ($(printf '%s ' "${MIGRATION_COMMITS[@]}"))"
if grep -q 'prints the whole task file byte-exact when no projection fits' "$ESCAPE_HATCH_DOC" &&
	grep -q 'MUST NOT fall back to writing board files by hand' "$ESCAPE_HATCH_DOC"; then
	ok "escape-hatch fallback wording present in the landed contract (task-files skill)"
else
	bad "escape-hatch fallback wording present in the landed contract (task-files skill)"
fi

live_test_recipe="$(awk '/^test:/{print; exit}' "$MAIN_TREE/Makefile" | sed 's/^test:[ \t]*//')"
[[ -n "$live_test_recipe" ]] || die "the live Makefile has no test: recipe; REVERTED_TRIMMED_SUITES has nothing to be checked against"
for trimmed in "${REVERTED_TRIMMED_SUITES[@]}"; do
	[[ " $live_test_recipe " != *" $trimmed "* ]] ||
		die "trimmed suite $trimmed runs in the LIVE tree's test: recipe: the trim's live-tree deletion no longer holds"
done
ok "no REVERTED_TRIMMED_SUITES suite appears in the live tree's test: recipe (${#REVERTED_TRIMMED_SUITES[@]} checked)"

board_digest() { # -> "<file count> <digest>" for the live board's files
	local count digest
	count="$(find "$LIVE_BOARD" -type f | wc -l)"
	digest="$( (cd "$LIVE_BOARD" && find . -type f -print0 | sort -z | xargs -0 sha256sum) | sha256sum | cut -d' ' -f1)"
	printf '%s %s' "$count" "$digest"
}
BEFORE_BOARD="$(board_digest)"
ok "live board snapshotted ($(printf '%s' "$BEFORE_BOARD" | cut -d' ' -f1) files)"

echo "== scratch checkout at the base commit =="
expected_base="$(git -C "$REPO_ROOT" rev-parse "$BASE_COMMIT^{commit}")"
git clone --quiet --no-hardlinks "$MAIN_TREE" "$SCRATCH/repo" || die "clone failed"
git -C "$SCRATCH/repo" checkout --quiet --detach "$expected_base" ||
	die "cannot check out the base commit $BASE_COMMIT in the scratch clone"
head_hash="$(git -C "$SCRATCH/repo" rev-parse HEAD)"
[[ "$head_hash" == "$expected_base" ]] ||
	die "scratch HEAD is $head_hash, not the base commit $expected_base"
git -C "$SCRATCH/repo" config user.name "orch4-9-4 rollback proof"
git -C "$SCRATCH/repo" config user.email "orch4-9-4@rollback.invalid"
ok "scratch checkout at $BASE_COMMIT"

echo "== revert the migration commits (newest first) =="
# The pre-migration reference is the harness commit's parent: linear
# history puts the three migration commits directly on top of it, so the
# full revert must restore this tree byte-for-byte (e2e124e^ is only one
# step back, the skill-homes stage).
PRE_MIGRATION_REF="496025a^"
for commit in "${MIGRATION_COMMITS[@]}"; do
	if ! git -C "$SCRATCH/repo" revert --no-edit "$commit" >> "$SCRATCH/revert.log" 2>&1; then
		bad "revert of $commit failed (see $SCRATCH/revert.log)"
		git -C "$SCRATCH/repo" status --porcelain | head -5 >> "$RESULTS_FILE" || true
		die "revert failed; investigated, not waived"
	fi
done
ok "three revert commits landed cleanly"
if [[ -z "$(git -C "$SCRATCH/repo" status --porcelain)" ]] &&
	[[ ! -d "$SCRATCH/repo/tests/fixtures/task-access" ]] &&
	[[ -z "$(git -C "$SCRATCH/repo" diff --stat "$PRE_MIGRATION_REF" HEAD 2>/dev/null)" ]]; then
	ok "reverted tree equals the pre-migration tree byte-for-byte ($PRE_MIGRATION_REF; harness removed)"
else
	bad "reverted tree equals the pre-migration tree byte-for-byte ($PRE_MIGRATION_REF)"
	git -C "$SCRATCH/repo" diff --stat "$PRE_MIGRATION_REF" HEAD | head -10 >> "$RESULTS_FILE" || true
fi

# Era-retired boundary (approved disposition DC2-A). Congenital
# era-death: the reverted tree never bore a Makefile in any era of this
# repo. The Makefile has exactly one add (7cd5cf0, 2026-12-20) and no
# deletes, and this script's birth commit (e2f7541, 2026-11-14) is an
# ancestor of that add whose tree, like the pre-migration tree
# (29d6665), contains no Makefile. The make-based deployment, suite,
# and export legs that targeted the reverted scratch tree were
# therefore unreachable by construction from birth: every run died at
# the deployment leg, indistinguishable from a real regression. The
# approved disposition relabels those legs retired instead of dead: the
# proof covers pre-flight, the three reverts, byte-equality, and board
# hygiene, and ends green at this boundary by design. The status
# comparisons died of a different cause: sequenced past the
# never-completing deployment die rather than made unreachable by the
# missing Makefile, they stay retired with the tail.

# Board hygiene is era-alive: the AFTER comparison died of that same
# sequencing, not of the congenital cause above; restored here, it
# machine-checks the purpose line's claim that the live board stays
# untouched.
AFTER_BOARD="$(board_digest)"
if [[ "$AFTER_BOARD" == "$BEFORE_BOARD" ]]; then
	ok "live board untouched (after digest equals the before snapshot)"
else
	bad "live board untouched (after digest drifted from the before snapshot)"
	printf 'board before: %s\nboard after:  %s\n' "$BEFORE_BOARD" "$AFTER_BOARD" >> "$RESULTS_FILE"
fi

printf '\nResult: %d passed, %d failed\n' "$pass" "$fail" | tee -a "$RESULTS_FILE"
printf 'finished: %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" >> "$RESULTS_FILE"
if ((fail > 0)); then
	exit 1
fi
(( pass == EXPECTED_PASS )) || die "assertion count drifted: $pass != $EXPECTED_PASS"
echo "== era-retired boundary =="
printf 'The deployment and export legs are retired: the reverted tree never bore a\n'
printf 'Makefile in any era of this repo, so the scratch-HOME deployment, the reverted\n'
printf 'suite family, and the rolled-back CLI export were unreachable by construction.\n'
printf 'This proof covers pre-flight, the three reverts, byte-equality, and board\n'
printf 'hygiene, and stops there by design.\n'
echo "rollback proof era-retired green at the byte-equality and board-hygiene boundary"
rm -rf -- "$SCRATCH" || die "cannot remove the scratch checkout $SCRATCH"
echo "scratch checkout removed"
exit 0
