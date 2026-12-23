#!/usr/bin/env bash
#
# Staleness check for the generated pi instruction file: regenerates
# AGENTS.md into a temp scratch dir through the generator's output-path
# argument and diffs it against ~/.pi/agent/AGENTS.md. The generator's
# output-path contract runs on every host (scratch-only); the host compare
# and the comparator self-test skip only when ~/.pi/agent does not exist
# at all (CI has no pi deployment and no artifact), while a ~/.pi/agent
# missing just AGENTS.md fails with the sync remediation. The staleness
# check fails with a summarized diff and the sync remediation when
# stale. The comparator is self-tested against a doctored scratch copy
# so a comparator that can no longer detect drift fails loudly instead
# of passing vacuously. Host state is never written.

set -uo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
GENERATOR="$REPO_ROOT/pi/generate-agents-md.sh"
HOST_FILE="$HOME/.pi/agent/AGENTS.md"
REMEDIATION="run make sync-agents-md"
DIFF_SUMMARY_LINES=12
RULE_BASENAMES=(core.md coding-standards.md execution-standards.md qhaway-memory.md)

source "$REPO_ROOT/tests/lib/harness.sh"

ARTIFACT_NOUN="AGENTS.md"
PROVENANCE_PHRASE="does not match a fresh generation of the rules."
source "$REPO_ROOT/tests/lib/sync-comparator.sh"

ROOT="$(mktemp -d)"
trap 'rm -rf "$ROOT"' EXIT

# Pre-generation snapshot for the host-untouched assertion below; unset
# on hosts without the file, which skip or fail in the host section that
# uses it.
if [[ -f "$HOST_FILE" ]]; then
	host_before="$(cat "$HOST_FILE")"
fi

echo "== generator: output-path contract (scratch only) =="
# Both runs land in the scratch dir, so this section is host-independent
# and guards the generator on CI too. Each path nests one level so the
# runs also prove the generator creates a missing output parent; the
# first copy doubles as the fresh reference for the staleness check.
fresh="$ROOT/fresh/AGENTS.md"
fresh_again="$ROOT/again/deeper/AGENTS.md"
if "$GENERATOR" "$fresh" >/dev/null 2>&1; then
	ok "generator accepts an output-path argument"
else
	bad "generator accepts an output-path argument"
fi
[[ -s "$fresh" ]] && ok "explicit output path receives a non-empty file" \
	|| bad "explicit output path receives a non-empty file"
if "$GENERATOR" "$fresh_again" >/dev/null 2>&1; then
	ok "repeat generation to another path succeeds"
else
	bad "repeat generation to another path succeeds"
fi
cmp -s "$fresh" "$fresh_again" \
	&& ok "repeat generation to another path is byte-identical (deterministic)" \
	|| bad "repeat generation to another path is byte-identical (deterministic)"

# Overwrite idempotence: a third run against the SAME scratch path as the
# first run. Every path above was fresh, so a generator regression that
# appends its header instead of truncating still passes the determinism
# check; against an already-populated path it doubles the file and fails.
first_pass="$ROOT/first-pass.md"
cp "$fresh" "$first_pass"
if overwrite_out="$("$GENERATOR" "$fresh" 2>/dev/null)"; then
	ok "repeat generation to the same path succeeds"
else
	bad "repeat generation to the same path succeeds"
fi
cmp -s "$first_pass" "$fresh" \
	&& ok "repeat generation to the same path is byte-identical (idempotent overwrite)" \
	|| bad "repeat generation to the same path is byte-identical (idempotent overwrite)"

# Non-git copy resolution: the container image and any plain copy carry
# no .git, so the library must resolve from the script's own location
# (the layout contract: lib/ one level above the generator). A repo
# lookup with a hardcoded conventional fallback is the failure shape the
# image build caught; this pins the position-independent resolution.
section "generator: non-git copy resolution"
nogit="$ROOT/nogit/agent-tools"
mkdir -p "$nogit"
cp -r "$REPO_ROOT/pi" "$nogit/pi"
cp -r "$REPO_ROOT/lib" "$nogit/lib"
cp -r "$REPO_ROOT/rules" "$nogit/rules"
if HOME="$nogit/home" "$nogit/pi/generate-agents-md.sh" "$ROOT/nogit/out/AGENTS.md" >/dev/null 2>&1; then
	ok "generator resolves its library in a non-git copy"
else
	bad "generator resolves its library in a non-git copy"
fi
[[ -s "$ROOT/nogit/out/AGENTS.md" ]] \
	&& ok "non-git copy generation produces the artifact" \
	|| bad "non-git copy generation produces the artifact"

# Host stow state is ignored: the generator resolves its rules corpus
# script-relatively from the repository root (the layout contract), never
# through the host's stowed deployment, so a doctored stowed farm cannot
# leak its bytes into the compiled artifact. The scratch home carries a
# farm whose core.md differs from the repository's by one marker line;
# generation under that HOME must stay byte-identical to the repository
# generation above, doctored bytes absent. Scratch paths only, HOME
# overridden per invocation: host state is never written.
section "generator: host stow state is ignored"
stow_farm="$ROOT/stowhome/.config/opencode/rules"
mkdir -p "$stow_farm"
for rule_basename in "${RULE_BASENAMES[@]}"; do
	cp "$REPO_ROOT/rules/$rule_basename" "$stow_farm/$rule_basename"
done
printf '%s\n' "STOW-FARM-PROBE-MARKER-CORE" >> "$stow_farm/core.md"
stow_out="$ROOT/stow-probe/AGENTS.md"
if HOME="$ROOT/stowhome" "$GENERATOR" "$stow_out" >/dev/null 2>&1; then
	ok "generation succeeds under a doctored stowed home"
else
	bad "generation succeeds under a doctored stowed home"
fi
! grep -q "STOW-FARM-PROBE-MARKER-CORE" "$stow_out" \
	&& ok "doctored stowed-farm bytes are absent from the generated artifact" \
	|| bad "doctored stowed-farm bytes are absent from the generated artifact"
cmp -s "$fresh" "$stow_out" \
	&& ok "generation under a stowed home matches the repository corpus (byte-identical)" \
	|| bad "generation under a stowed home matches the repository corpus (byte-identical)"

# Header contract: the provenance paragraph names the exact reconcile
# commands, independent of host state so the pin holds on CI too.
header="$(sed -n '3p' "$fresh")"
assert_contains "provenance paragraph names make sync-agents-md" "$header" "make sync-agents-md"
assert_contains "provenance paragraph names make test-agents-md" "$header" "make test-agents-md"
# The provenance paragraph must name every source rule, so a rule set
# change that forgets a header mention fails here too.
for rule_basename in "${RULE_BASENAMES[@]}"; do
	assert_contains "provenance header mentions rule source $rule_basename" "$header" "$rule_basename"
done

# Section order: the four rule bodies appear in the documented fixed
# order. The actual sequence is derived at test time from the rules
# directory the generator itself resolved (printed on its stdout), so a
# deterministic reordering inside the generator fails, and a rule file
# added to the rules dir fails too: the doc's contract is the named four,
# so widening it must be a deliberate spec change.
rules_dir="$(sed -n 's/^[[:space:]]*Rules source: //p' <<<"$overwrite_out")"
# Precondition of the join: the generator concatenates rule bodies and
# separates sections with one blank line, which only produces the
# documented layout while every rule file ends with a single trailing
# newline.
for rule_basename in "${RULE_BASENAMES[@]}"; do
	rule_path="$rules_dir/$rule_basename"
	# Exactly one newline in the last two bytes: the last byte must be a
	# newline (missing-newline check) and the two-byte tail must not be a
	# doubled newline. wc -l counts newline bytes in the two-byte tail, so
	# a doubled tail counts 2 and fails.
	if [[ -s "$rule_path" ]] && [[ -z "$(tail -c 1 "$rule_path")" ]] && [[ "$(tail -c 2 "$rule_path" | wc -l)" -eq 1 ]]; then
		ok "rule file ends with a single trailing newline: $rule_basename"
	else
		bad "rule file must end with a single trailing newline (missing or doubled): $rules_dir/$rule_basename (the generator joins rule bodies with exactly one blank line, which requires every rule file to end with a single trailing newline)"
	fi
done
expected_order="$(printf '%s\n' "${RULE_BASENAMES[@]}")"
actual_order="$(for rule_path in "$rules_dir"/*.md; do
	[[ -e "$rule_path" ]] || continue
	anchor="$(head -n 1 "$rule_path")"
	line="$(grep -nF -- "$anchor" "$fresh" | head -n1 | cut -d: -f1)"
	printf '%s %s\n' "$line" "${rule_path##*/}"
done | sort -n | cut -d' ' -f2)"
assert_eq "rule bodies follow the documented fixed order" \
	"$expected_order" "$actual_order"

if [[ ! -d "$HOME/.pi/agent" ]]; then
	skip_test "no ~/.pi/agent on this host; host sync check skipped"
elif [[ ! -f "$HOST_FILE" ]]; then
	bad "$HOME/.pi/agent exists but AGENTS.md is missing; $REMEDIATION to create it"
else
	echo "== sync: regenerated file matches the host copy =="
	assert_eq "host AGENTS.md untouched by the scratch runs" \
		"$host_before" "$(cat "$HOST_FILE")"
	compare_fresh "regenerated AGENTS.md is byte-identical to ~/.pi/agent/AGENTS.md" \
		"$fresh" "$HOST_FILE"

	echo "== comparator self-test (doctored scratch copy, host untouched) =="
	doctored="$ROOT/doctored-AGENTS.md"
	tail -n +2 "$fresh" >"$doctored"
	# The command substitution is a subshell, so the probe's verdict lands in
	# selftest_rc instead of the suite counters.
	selftest_out="$(compare_fresh "comparator probe" "$fresh" "$doctored")"
	selftest_rc=$?
	assert_eq "comparator detects a deleted line as stale" "1" "$selftest_rc"
	assert_contains "stale report names the artifact and provenance phrase" \
		"$selftest_out" "Stale AGENTS.md: $doctored does not match a fresh generation of the rules."
	assert_contains "stale report carries the remediation line" "$selftest_out" "$REMEDIATION"
	assert_contains "stale report summarizes the diff" "$selftest_out" "-# User Instructions (AGENTS.md)"

	# Source-time guard probe: the command-substitution subshell inherits
	# the suite's globals, so the unsets live inside it, and the guard's
	# failure exits the subshell without touching the suite.
	guard_out="$(unset ARTIFACT_NOUN PROVENANCE_PHRASE REMEDIATION DIFF_SUMMARY_LINES
		source "$REPO_ROOT/tests/lib/sync-comparator.sh" 2>&1)"
	guard_rc=$?
	if ((guard_rc != 0)) && grep -qF -- "ARTIFACT_NOUN" <<<"$guard_out"; then
		ok "comparator sourcing with its globals unset fails naming the missing global"
	else
		bad "comparator sourcing with its globals unset must fail naming the missing global (rc [$guard_rc], output [$guard_out])"
	fi
fi

print_result
((fail == 0)) || exit 1
