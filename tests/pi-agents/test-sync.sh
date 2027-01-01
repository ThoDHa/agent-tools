#!/usr/bin/env bash
#
# Staleness check for the two deployed pi sync artifacts: regenerates
# the ~/.pi/agent/agents set into a temp scratch dir through the
# generator's output-dir argument and diffs every file against the live
# copy, and compares the deployed
# ~/.pi/agent/extensions/subagent/provider-groups.json against the
# tracked repo copy. The generator's output-dir contract runs on every
# host (scratch-only); only the host compares and the comparator
# self-test skip when ~/.pi/agent/agents is absent (CI and the verify
# container have no pi). The staleness checks fail with a summarized
# diff and the sync remediation when stale. The comparator is
# self-tested against a doctored scratch copy so a comparator that can
# no longer detect drift fails loudly instead of passing vacuously.
# Host state is never written.

set -uo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
GENERATOR="$REPO_ROOT/pi/generate-pi-agents.sh"
HOST_DIR="$HOME/.pi/agent/agents"
REMEDIATION="run make sync-pi-agents"
DIFF_SUMMARY_LINES=12

source "$REPO_ROOT/tests/lib/harness.sh"

ARTIFACT_NOUN="pi agents"
PROVENANCE_PHRASE="does not match a fresh compilation of the fleet."
source "$REPO_ROOT/tests/lib/sync-comparator.sh"

# manager_body_digest comes from tests/lib/body-digest.sh, the single
# home of the fleet manager body digest program; the pin check below
# and make pin-manager-body both consume it.
source "$REPO_ROOT/tests/lib/body-digest.sh"

report_manager_drift() { # prints the reconcile duty and the refresh command
	echo "  Fleet manager body drift: agents/manager.md no longer matches tests/pi-agents/manager-body.sha256."
	echo "  Reconcile ~/.pi/agent/manager.md with the new fleet body, then refresh tests/pi-agents/manager-body.sha256: make pin-manager-body"
}

ROOT="$(mktemp -d)"
trap 'rm -rf "$ROOT"' EXIT

# Pre-generation snapshot for the host-untouched assertion below; unset
# on hosts without the directory, which skip the host section that uses it.
if [[ -d "$HOST_DIR" ]]; then
	host_snapshot="$ROOT/host-before"
	mkdir -p "$host_snapshot"
	cp "$HOST_DIR"/*.md "$host_snapshot/" 2>/dev/null || true
fi

echo "== generator: output-dir contract (scratch only) =="
# Both runs land in the scratch dir, so this section is host-independent
# and guards the generator on CI too. Nested output paths prove the
# generator creates missing parents; the first run doubles as the fresh
# reference for the staleness check.
fresh="$ROOT/fresh/agents"
fresh_again="$ROOT/again/deeper/agents"
if "$GENERATOR" "$fresh" >/dev/null 2>&1; then
	ok "generator accepts an output-dir argument"
else
	bad "generator accepts an output-dir argument"
fi
# The anchor is intentionally loose (^# pi: without the trailing space):
# a near-miss directive is counted here but skipped by the generator's
# strict '^# pi: ' matcher, so the typo fails these assertions loudly
# instead of dropping the file from the pi fleet with a green suite.
expected_count="$(grep -lE '^# pi:' "$REPO_ROOT"/agents/*.md | wc -l)"
actual_count="$(find "$fresh" -maxdepth 1 -name '*.md' | wc -l)"
[[ "$actual_count" -gt 0 ]] && ok "scratch run generates agent files ($actual_count)" \
	|| bad "scratch run generates agent files ($actual_count)"
[[ "$actual_count" -eq "$expected_count" ]] \
	&& ok "one generated file per pi-targeted fleet source ($actual_count)" \
	|| bad "one generated file per pi-targeted fleet source (expected $expected_count, got $actual_count)"
expected_names="$(grep -lE '^# pi:' "$REPO_ROOT"/agents/*.md | xargs -n1 basename | sort)"
actual_names="$(find "$fresh" -maxdepth 1 -name '*.md' -exec basename {} \; | sort)"
[[ "$actual_names" == "$expected_names" ]] \
	&& ok "generated basename set matches the directive-bearing source set" \
	|| bad "generated basename set matches the directive-bearing source set"
if "$GENERATOR" "$fresh_again" >/dev/null 2>&1; then
	ok "repeat generation to another dir succeeds"
else
	bad "repeat generation to another dir succeeds"
fi
diff -r "$fresh" "$fresh_again" >/dev/null 2>&1 \
	&& ok "repeat generation to another dir is byte-identical (deterministic)" \
	|| bad "repeat generation to another dir is byte-identical (deterministic)"

# Overwrite idempotence: a third run against the SAME scratch dir as the
# first run. Every dir above was fresh, so a generator regression that
# appends instead of replacing still passes the determinism check;
# against an already-populated dir it doubles content and fails.
first_pass="$ROOT/first-pass"
cp -r "$fresh" "$first_pass"
if overwrite_out="$("$GENERATOR" "$fresh" 2>/dev/null)"; then
	ok "repeat generation to the same dir succeeds"
else
	bad "repeat generation to the same dir succeeds"
fi
diff -r "$first_pass" "$fresh" >/dev/null 2>&1 \
	&& ok "repeat generation to the same dir is byte-identical (idempotent overwrite)" \
	|| bad "repeat generation to the same dir is byte-identical (idempotent overwrite)"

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
cp -r "$REPO_ROOT/agents" "$nogit/agents"
if HOME="$nogit/home" "$nogit/pi/generate-pi-agents.sh" "$ROOT/nogit/out/agents" >/dev/null 2>&1; then
	ok "generator resolves its library in a non-git copy"
else
	bad "generator resolves its library in a non-git copy"
fi
[[ -n "$(find "$ROOT/nogit/out/agents" -name '*.md' -print -quit 2>/dev/null)" ]] \
	&& ok "non-git copy compilation produces the agent files" \
	|| bad "non-git copy compilation produces the agent files"

# pi frontmatter shape: every generated file must open with exactly the
# four keys pi's loader consumes (name, description, model, tools) plus
# at most the two optional generator keys (a thinkingLevel line from a
# "thinking=<level>" directive token, a "detach: false" line from
# "detach=false"), a bare or provider-qualified model id (a provider
# prefix stays legal for any agent pinning one),
# and the shared body's first paragraph intact (the dual-harness
# preamble where the source has one).
for f in "$fresh"/*.md; do
	name="$(basename "$f" .md)"
	if awk 'NR == 1 && /^---$/{next} /^---$/{exit} {print}' "$f" | awk '
		/^name: [a-z-]+$/ {name++; next}
		/^description: .+$/ {desc++; next}
		/^model: [a-z0-9.\/-]+$/ {model++; next}
		/^tools: [a-z, ]+$/ {tools++; next}
		/^thinkingLevel: [a-z]+$/ {thinking++; next}
		/^detach: false$/ {detach++; next}
		{unknown++}
		END {exit !(name == 1 && desc == 1 && model == 1 && tools == 1 && thinking <= 1 && detach <= 1 && unknown == 0)}'; then
		ok "$name.md carries the four required pi frontmatter keys (plus at most thinkingLevel and detach) with a bare or provider-qualified model id"
	else
		bad "$name.md carries the four required pi frontmatter keys (plus at most thinkingLevel and detach) with a bare or provider-qualified model id"
	fi
	if grep -qE '^model: [a-z0-9.-]+(/[a-z0-9.-]+)?$' "$f"; then
		ok "$name.md model id is bare or provider-qualified (no empty segments, at most one slash)"
	else
		bad "$name.md model id is bare or provider-qualified (no empty segments, at most one slash)"
	fi
done

# Thinking-chart emission pins: every chart source (the six EXT-36 chart
# roles, per PI-4 Decision Log DC-3) must compile its exact chart level
# into a thinkingLevel key and its deployed model id into the model key.
# The values mirror the chart canonical in the pi repo's
# tests/subagent-thinking-level.test.mjs (CHART_LEVELS); the shape
# contract above accepts a key-less file, and on CI no deployed-fleet pin
# exists, so a dropped or mistyped directive token would otherwise
# surface only as a red pin on chart-carrying hosts.
for entry in advisor:xhigh:gpt-6.3-astra planner:high:gpt-6.3-astra reviewer:high:gpt-6.3-astra worker:high:gpt-6.2-sol verifier:medium:gpt-6.2-sol scout:medium:gpt-6-luna; do
	chart_name="${entry%%:*}"
	chart_model="${entry##*:}"
	chart_rest="${entry#*:}"
	chart_level="${chart_rest%%:*}"
	grep -qE "^thinkingLevel: $chart_level$" "$fresh/$chart_name.md" \
		&& ok "$chart_name.md compiles the chart thinking level ($chart_level)" \
		|| bad "$chart_name.md compiles the chart thinking level ($chart_level)"
	grep -qE "^model: ${chart_model//./\\.}$" "$fresh/$chart_name.md" \
		&& ok "$chart_name.md compiles the deployed model pin ($chart_model)" \
		|| bad "$chart_name.md compiles the deployed model pin ($chart_model)"
done

# Default-group cross-pin: group routing resolves before the compiled
# agents' frontmatter pins apply at dispatch, so a provider-groups.json
# entry that drifts from its fleet agent's "# pi: model=" pin silently
# overrides the pin with nothing else catching it. The check covers the
# default group only: non-default groups exist to diverge, since that
# divergence is what the /provider switch is for. Reads the repo copies
# only, so it runs on CI too; parsing takes python3 first, jq fallback,
# and neither parser present fails the check rather than skipping it.
echo "== pin: default provider group matches the fleet model pins =="
groups_file="$REPO_ROOT/pi/runtime/extensions/subagent/provider-groups.json"
[[ -f "$groups_file" ]] \
	&& ok "provider-groups.json exists in the repo" \
	|| bad "provider-groups.json exists in the repo"
# Each line: role<TAB>bare model id (provider prefix stripped), sorted by role.
default_entries=""
if command -v python3 >/dev/null 2>&1; then
	default_entries="$(python3 -c '
import json, sys
with open(sys.argv[1]) as handle:
	doc = json.load(handle)
group = doc.get("groups", {}).get(doc.get("default"), {})
for role in sorted(group):
	print(role + "\t" + group[role].rsplit("/", 1)[-1])
' "$groups_file" 2>/dev/null)" || default_entries=""
elif command -v jq >/dev/null 2>&1; then
	default_entries="$(jq -r '.groups[.default] | to_entries | sort_by(.key)[] | "\(.key)\t\(.value | split("/") | last)"' "$groups_file" 2>/dev/null)" || default_entries=""
else
	bad "default group entries parse from provider-groups.json (no JSON parser on host: python3 nor jq)"
fi
[[ -n "$default_entries" ]] \
	&& ok "default group entries parse from provider-groups.json" \
	|| bad "default group entries parse from provider-groups.json"

fleet_pin() { # role; prints the fleet agent's "# pi: model=" bare model id, empty when the directive is absent
	local pin
	pin="$(sed -n 's/^# pi: model=\([^ ]*\).*/\1/p' "$REPO_ROOT/agents/$1.md")"
	printf '%s' "${pin##*/}"
}

while IFS=$'\t' read -r group_role group_id; do
	[[ -n "$group_role" ]] || continue
	pin="$(fleet_pin "$group_role")"
	if [[ -n "$pin" && "$pin" == "$group_id" ]]; then
		ok "$group_role's default-group id ($group_id) matches the fleet pin"
	else
		bad "$group_role's default-group id ($group_id) does not match the fleet pin (${pin:-<no # pi: model= directive>})"
	fi
done <<< "$default_entries"

# Reverse direction: every pinned fleet agent must appear in the default
# group, or that agent dispatches outside the declared routing entirely.
pinned_roles="$(grep -lE '^# pi: model=' "$REPO_ROOT"/agents/*.md | xargs -n1 basename | sed 's/\.md$//' | sort)"
group_roles="$(printf '%s\n' "$default_entries" | awk -F'\t' 'NF {print $1}' | sort)"
[[ "$pinned_roles" == "$group_roles" ]] \
	&& ok "default group covers exactly the pinned fleet agents" \
	|| bad "default group covers exactly the pinned fleet agents (fleet: ${pinned_roles:-none}; group: ${group_roles//$'\n'/, })"

# Detach policy pin: scout is dispatchable detached, so the generated
# file must not carry the generator's optional detach key. Without this
# assertion two silent regression paths can stay green, both re-barring
# scout from background dispatch: the " detach=false" token quietly
# returning to scout's compile directive leaves every other file
# byte-identical; the conditional emission block firing unconditionally
# adds the key to every generated file (on a dev host the host/fresh
# staleness comparator trips until remediation; on CI this pin alone
# catches it).
grep -q '^detach: false$' "$fresh/scout.md" \
	&& bad "scout.md carries no detach: false (scout dispatchable detached)" \
	|| ok "scout.md carries no detach: false (scout dispatchable detached)"

# Fleet manager body pin: ~/.pi/agent/manager.md is hand-maintained and
# shares normative delegation text with the fleet manager.md, so the two
# bodies intentionally diverge (harness-specific preamble) and
# byte-comparison is wrong. The pin guards only the FLEET side: any
# fleet body change fails here and forces a conscious reconcile of the
# pi copy plus a re-pin. Host charter divergence is notice-only. This
# section is host-independent and runs everywhere (CI included).
echo "== pin: fleet manager body digest =="
HOST_CHARTER="$HOME/.pi/agent/manager.md"
pinned="$(awk '!/^#/ && NF { print $1; exit }' "$REPO_ROOT/tests/pi-agents/manager-body.sha256")"
current="$(manager_body_digest "$REPO_ROOT/agents/manager.md")"
if [[ "$current" == "$pinned" ]]; then
	ok "fleet manager body matches the pinned digest"
else
	bad "fleet manager body matches the pinned digest"
	report_manager_drift
fi
if [[ -f "$HOST_CHARTER" ]]; then
	host_charter_digest="$(manager_body_digest "$HOST_CHARTER")"
	[[ "$host_charter_digest" == "$pinned" ]] \
		&& ok "host ~/.pi/agent/manager.md body digest matches the pin (notice only)" \
		|| ok "host ~/.pi/agent/manager.md body digest diverges from the pin (notice only; drift is allowed, reconcile when you touch it)"
fi

if [[ ! -d "$HOST_DIR" ]]; then
	skip_test "no ~/.pi/agent/agents on this host; host sync check skipped"
else
	echo "== sync: regenerated files match the host copies =="
	diff -r "$host_snapshot" "$HOST_DIR" >/dev/null 2>&1 \
		&& ok "host pi agents untouched by the scratch runs" \
		|| bad "host pi agents untouched by the scratch runs"
	stale=0
	for f in "$fresh"/*.md; do
		name="$(basename "$f")"
		[[ -f "$HOST_DIR/$name" ]] || { bad "host is missing $name (present in fleet)"; stale=1; continue; }
		compare_fresh "regenerated $name is byte-identical to ~/.pi/agent/agents/$name" \
			"$f" "$HOST_DIR/$name" || stale=1
	done
	for f in "$HOST_DIR"/*.md; do
		name="$(basename "$f")"
		[[ -f "$fresh/$name" ]] || { bad "host has $name with no fleet source (stale leftover)"; stale=1; }
	done

	# Deployed groups map staleness: the sync target deploys the tracked
	# map beside the compiled agents, and the loader reads only the
	# deployed copy at dispatch (load problems surface solely through the
	# /provider status command), so a stale or missing deployed map
	# silently disables group routing with nothing catching it between
	# syncs. Group routing's starting state is the untracked
	# provider-routing.local.json sidecar, machine-local by contract, so
	# it stays uncovered on purpose.
	map_repo="$REPO_ROOT/pi/runtime/extensions/subagent/provider-groups.json"
	map_host="$HOME/.pi/agent/extensions/subagent/provider-groups.json"
	if [[ -f "$map_host" ]] && cmp -s "$map_repo" "$map_host"; then
		ok "deployed provider groups map is byte-identical to the repo copy"
	else
		bad "deployed provider groups map is byte-identical to the repo copy"
		echo "  Stale deployed provider groups map: $map_host does not match the tracked repo copy."
		diff -u "$map_repo" "$map_host" | sed -n "1,${DIFF_SUMMARY_LINES}p" | sed 's/^/    /' || true
		echo "  Remediation: $REMEDIATION"
		stale=1
	fi

	echo "== comparator self-test (doctored scratch copy, host untouched) =="
	doctored="$ROOT/doctored-agents"
	mkdir -p "$doctored"
	grep -v '^model: ' "$fresh/worker.md" >"$doctored/worker.md"
	# The command substitution is a subshell, so the probe's verdict lands
	# in selftest_rc instead of the suite counters.
	selftest_out="$(compare_fresh "comparator probe" "$fresh/worker.md" "$doctored/worker.md")"
	selftest_rc=$?
	assert_eq "comparator detects a deleted line as stale" "1" "$selftest_rc"
	assert_contains "stale report names the artifact and provenance phrase" \
		"$selftest_out" "Stale pi agents: $doctored/worker.md does not match a fresh compilation of the fleet."
	assert_contains "stale report carries the remediation line" "$selftest_out" "$REMEDIATION"
	assert_contains "stale report summarizes the diff" "$selftest_out" "-model:"
fi

print_result
((fail == 0)) || exit 1
