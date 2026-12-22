#!/usr/bin/env node
/**
 * Unit suite for the navigator view's pure detail-pane model
 * (extensions/periscope/navigator.ts). Plain node, no test
 * framework:
 *
 *   node tests/periscope-navigator-detail.test.mjs
 *
 * Covers resolveDetailModel, which turns the selected tree row plus
 * the current task views into the model the view's right pane
 * renders: agent targets resolve through their tree ref (registry and
 * detached alike) and carry the status header fields (model, cwd,
 * tokens, step, duration), the timestamped activity log, the shared
 * usage summary, and the final result text; task and round targets
 * carry summary fields plus one member line per child; a missing or
 * absent selection resolves to the empty model.
 */

import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDispatchRegistry } from "../extensions/subagent/registry.ts";
import {
	absorbChildCompletions,
	appendLedgerEntry,
	completionFilePathFor,
	createJobsLedger,
	ledgerEntryToDetachedSnapshot,
	readChildCompletionFile,
	readJobsLedger,
	recordLedgerPid,
	recordLedgerSettle,
	recordLedgerSlotStart,
	writeJobsLedger,
} from "../extensions/subagent/jobs-ledger.ts";
import { buildNavigatorTasks, createExpansionState, flattenNavigatorTree, resolveDetailModel, toggleNavigatorRow } from "../extensions/periscope/navigator.ts";

const NOW = 1_000_000;

const registry = createDispatchRegistry();
const single = registry.startTask({ mode: "single", prompt: "Task: EXT-9-8 detail probe", now: 1_000 });
registry.startRound(single.id, [{ agent: "scout" }], 1_000);
registry.updateAgent(single.id, 1, 0, {
	lastActivity: "sweep done",
	usage: { input: 12_000, output: 800, cacheRead: 340_000, cacheWrite: 0, cost: 0.0123, contextTokens: 45_000, turns: 3 },
	model: "openai/gpt-5",
	cwd: "/repo",
	activity: [
		{ at: 2_000, kind: "text", text: "starting the sweep" },
		{ at: 3_000, kind: "toolCall", name: "bash", args: { command: "rg alpha" }, text: "$ rg alpha" },
	],
	thinkingLog: [
		{ at: 1_500, text: "first thought\nsecond line" },
		{ at: 2_500, text: "revised thought" },
	],
});
registry.updateAgent(single.id, 1, 0, { status: "done", finishedAt: 26_000, result: { exitCode: 0 } });

const chain = registry.startTask({ mode: "chain", prompt: "broken chain probe", now: 1_000 });
registry.startRound(chain.id, [{ agent: "planner", step: 1 }], 1_000);
registry.updateAgent(chain.id, 1, 0, {
	status: "failed",
	finishedAt: 6_000,
	result: { exitCode: 1, stopReason: "error", errorMessage: "model unavailable" },
});

const detached = {
	id: "job-1",
	mode: "single",
	status: "running",
	agentNames: ["observer"],
	taskPreview: "watch the probe",
	startedAt: 30_000,
	agents: [
		{
			agent: "observer",
			status: "running",
			startedAt: 30_000,
			lastActivity: "read nav.log",
			activity: [{ at: 30_500, kind: "text", text: "read nav.log" }],
			usage: { input: 500, output: 200, cacheRead: 0, cacheWrite: 0, cost: 0, contextTokens: 700, turns: 1 },
		},
	],
};

const tasks = buildNavigatorTasks(registry, [detached], NOW);
// The fixture's settled rounds default to collapsed (completed rounds
// collapse to their glyph line), and the settled tasks fold under the
// Completed umbrella (collapsed by default) and then to their task rows
// under it (the EXT-24-1 settled default); expand the umbrella,
// pre-expand both settled task rows through the real toggle, and set
// the round overrides so the settled task, round, and agent rows are
// visible for the target assertions below.
const expandedState = createExpansionState();
expandedState.completedExpanded = true;
const detailPreRows = flattenNavigatorTree(tasks, expandedState);
toggleNavigatorRow(expandedState, detailPreRows.find((row) => row.id === "t:task-1"), true);
toggleNavigatorRow(expandedState, detailPreRows.find((row) => row.id === "t:task-2"), true);
expandedState.roundOverrides.set("t:task-1:r1", true);
expandedState.roundOverrides.set("t:task-2:r1", true);
const rows = flattenNavigatorTree(tasks, expandedState);

// --- agent target: registry agent resolves with header, activity, usage, result ---

const scoutRow = rows.find((row) => row.kind === "agent" && row.agentRef?.source === "registry");
assert.ok(scoutRow, "the fixture exposes a registry agent row");
const scoutModel = resolveDetailModel(scoutRow, tasks);
assert.equal(scoutModel.kind, "agent");
assert.equal(scoutModel.title, "scout");
assert.equal(scoutModel.statusText, "done");
assert.equal(scoutModel.activity.length, 2, "the activity log streams through untouched");
assert.deepEqual(scoutModel.activity[1], { at: 3_000, kind: "toolCall", name: "bash", args: { command: "rg alpha" }, text: "$ rg alpha" });
const scoutFields = Object.fromEntries(scoutModel.fields.map((field) => [field.label, field.value]));
assert.equal(scoutFields.model, "openai/gpt-5");
assert.equal(scoutFields.cwd, "/repo");
assert.equal(scoutFields.tokens, "45k", "the header carries the context-token count");
assert.equal(scoutFields.duration, "25s");
assert.equal(scoutModel.usageText, "3 turns ↑12k ↓800 R340k $0.0123 ctx:45k");
assert.equal(scoutModel.resultText, "completed");
assert.equal(scoutModel.members.length, 0, "agent targets have no member lines");
assert.equal(scoutModel.thinking?.length, 2, "the agent's thinking log streams through to the detail model");
assert.deepEqual(scoutModel.thinking?.[0], { at: 1_500, text: "first thought\nsecond line" });
assert.deepEqual(scoutModel.thinking?.[1], { at: 2_500, text: "revised thought" });

// --- agent target: the thinking level field (EXT-39) ---

const levelRegistry = createDispatchRegistry();
const levelTask = levelRegistry.startTask({ mode: "single", prompt: "level detail", now: 1_000 });
levelRegistry.startRound(levelTask.id, [{ agent: "planner", thinkingLevel: "xhigh" }], 1_000);
levelRegistry.startRound(levelTask.id, [{ agent: "scout" }], 2_000);
const levelNavTasks = buildNavigatorTasks(levelRegistry, [], NOW);
const levelState = createExpansionState();
levelState.completedExpanded = true;
const levelRows = flattenNavigatorTree(levelNavTasks, levelState);
levelRows.filter((row) => row.kind === "round").forEach((row) => levelState.roundOverrides.set(row.id, true));
const leveledRows = flattenNavigatorTree(levelNavTasks, levelState);

const leveledRow = leveledRows.find((row) => row.kind === "agent" && row.label === "planner");
assert.ok(leveledRow, "the level fixture exposes the leveled agent row");
const leveledModel = resolveDetailModel(leveledRow, levelNavTasks);
const leveledFields = Object.fromEntries(leveledModel.fields.map((field) => [field.label, field.value]));
assert.equal(leveledFields.thinking, "xhigh", "the detail pane carries the level as its own field in the full vocabulary form");

const bareRow = leveledRows.find((row) => row.kind === "agent" && row.label === "scout");
assert.ok(bareRow, "the level fixture exposes the level-less agent row");
const bareModel = resolveDetailModel(bareRow, levelNavTasks);
assert.equal(
	Object.fromEntries(bareModel.fields.map((field) => [field.label, field.value])).thinking,
	undefined,
	"a node predating the level wiring renders no thinking field",
);

// --- agent target: the routing origin field (EXT-43) ---

const routingRegistry = createDispatchRegistry();
const routingTask = routingRegistry.startTask({ mode: "single", prompt: "routing detail", now: 1_000 });
routingRegistry.startRound(routingTask.id, [
	{ agent: "planner", routingOrigin: "group", routingGroup: "zai" },
	{ agent: "scout", routingOrigin: "override" },
	{ agent: "worker", routingOrigin: "frontmatter" },
	{ agent: "reviewer" },
], 1_000);
const routingNavTasks = buildNavigatorTasks(routingRegistry, [], NOW);
const routingState = createExpansionState();
routingState.completedExpanded = true;
const routingRows = flattenNavigatorTree(routingNavTasks, routingState);
routingRows.filter((row) => row.kind === "round").forEach((row) => routingState.roundOverrides.set(row.id, true));
const routedRows = flattenNavigatorTree(routingNavTasks, routingState);

const routingFieldOf = (label) => {
	const row = routedRows.find((candidate) => candidate.kind === "agent" && candidate.label === label);
	assert.ok(row, `the routing fixture exposes the ${label} agent row`);
	const model = resolveDetailModel(row, routingNavTasks);
	return Object.fromEntries(model.fields.map((field) => [field.label, field.value])).routing;
};
assert.equal(routingFieldOf("planner"), "zai (group)", "the detail pane names the active group as the routing origin");
assert.equal(routingFieldOf("scout"), "override", "the detail pane marks a per-agent override origin");
assert.equal(routingFieldOf("worker"), "frontmatter", "the detail pane names the frontmatter origin");
assert.equal(routingFieldOf("reviewer"), undefined, "a node predating the routing wiring renders no routing field");

// --- agent target: failed agent reports the stop reason and error ---

const failedRows = flattenNavigatorTree(buildNavigatorTasks(registry, [], NOW), expandedState);
const plannerRow = failedRows.find((row) => row.kind === "agent" && row.label === "planner");
assert.ok(plannerRow, "the fixture exposes a failed agent row");
const plannerModel = resolveDetailModel(plannerRow, buildNavigatorTasks(registry, [], NOW));
assert.equal(plannerModel.statusText, "failed");
assert.equal(plannerModel.resultText, "failed (error)");
const plannerFields = Object.fromEntries(plannerModel.fields.map((field) => [field.label, field.value]));
assert.equal(plannerFields.error, "model unavailable");
assert.equal(plannerFields.step, "1", "chain agents surface their step index");

// --- agent target: detached agent resolves through the snapshot ref ---

const observerRow = rows.find((row) => row.kind === "agent" && row.agentRef?.source === "detached");
assert.ok(observerRow, "the fixture exposes a detached agent row");
const observerModel = resolveDetailModel(observerRow, tasks);
assert.equal(observerModel.kind, "agent");
assert.equal(observerModel.title, "observer");
assert.equal(observerModel.statusText, "running");
assert.equal(observerModel.resultText, undefined, "a running agent has no result line yet");
assert.equal(observerModel.activity[0]?.text, "read nav.log");
assert.equal(observerModel.usageText, "1 turn ↑500 ↓200 ctx:700");

// --- task target: rounds as member lines ---

const taskRow = rows.find((row) => row.kind === "task" && row.taskId === single.id);
assert.ok(taskRow, "the fixture exposes a registry task row");
const taskModel = resolveDetailModel(taskRow, tasks);
assert.equal(taskModel.kind, "task");
assert.equal(taskModel.title, "EXT-9-8");
assert.equal(taskModel.statusText, "done");
assert.deepEqual(taskModel.thinking, [], "task targets stream no thinking of their own");
// EXT-22 adaptation of the former "task targets stream no activity of their
// own" pin (original intent: task targets aggregate their children and
// stream no raw log themselves): the EXT-19 D4 derivation is gone with it,
// so a task model's activity list is empty whatever its agents streamed,
// and the agent pane's timestamped log is the on-demand drill-down.
assert.deepEqual(taskModel.activity, [], "task targets carry an empty activity list, not a derived latest entry");
assert.equal(taskModel.members.length, 1);
assert.equal(taskModel.members[0].label, "round 1");
assert.equal(taskModel.members[0].glyph, "done");
assert.ok(taskModel.members[0].detail.includes("1/1 done"), "member lines summarize their children");

// --- round target: agents as member lines ---

const roundRow = rows.find((row) => row.kind === "round");
assert.ok(roundRow, "the fixture exposes a round row");
const roundModel = resolveDetailModel(roundRow, tasks);
assert.equal(roundModel.kind, "round");
assert.equal(roundModel.title, "round 1");
assert.equal(roundModel.members.length, 1);
assert.equal(roundModel.members[0].label, "scout");
assert.equal(roundModel.members[0].glyph, "done");
assert.equal(roundModel.members[0].detail, "25s", "round member lines carry duration only, no streamed command");

// --- task target: detached task members are its agents ---

const detachedTaskRow = rows.find((row) => row.kind === "task" && row.taskId === "job-1");
assert.ok(detachedTaskRow, "the fixture exposes a detached task row");
const detachedModel = resolveDetailModel(detachedTaskRow, tasks);
assert.equal(detachedModel.kind, "task");
assert.equal(detachedModel.title, "watch the probe");
assert.equal(detachedModel.members.length, 1);
assert.equal(detachedModel.members[0].label, "observer");
assert.equal(detachedModel.members[0].glyph, "running");
assert.equal(detachedModel.members[0].detail, "16m10s", "detached member lines carry duration only, no streamed command");
assert.ok(!detachedModel.members[0].detail.includes("read nav.log"));
assert.deepEqual(detachedModel.thinking, [], "task targets carry an empty thinking log like their activity");

// --- missing and absent selections resolve to the empty model ---

const emptyModel = resolveDetailModel(null, tasks);
assert.equal(emptyModel.kind, "empty");
assert.deepEqual(emptyModel.fields, []);
assert.deepEqual(emptyModel.members, []);
assert.deepEqual(emptyModel.thinking, [], "the empty model carries an empty thinking log");
const orphanRow = { ...taskRow, taskId: "task-999" };
assert.equal(resolveDetailModel(orphanRow, tasks).kind, "empty", "a row whose task vanished resolves empty");

// >>> EXT-17 D1: the umbrella detail model, one member line per settled dispatch
{
	const umbrellaRegistry = createDispatchRegistry();
	const settledTask = umbrellaRegistry.startTask({ mode: "single", prompt: "Task: EXT-17-1 umbrella detail", now: 1_000 });
	umbrellaRegistry.startRound(settledTask.id, [{ agent: "early" }], 1_000);
	umbrellaRegistry.updateAgent(settledTask.id, 1, 0, { status: "done", finishedAt: 2_000 });
	const failedJob = {
		id: "job-17",
		mode: "chain",
		status: "failed",
		agents: [{ agent: "ghost", status: "failed", startedAt: 2_000, finishedAt: 4_000 }],
		agentNames: ["ghost"],
		taskPreview: "for EXT-17-2 sweep the ruins",
		startedAt: 2_000,
		finishedAt: 4_000,
	};
	const umbrellaViews = buildNavigatorTasks(umbrellaRegistry, [failedJob], 5_000);
	const umbrellaRow = flattenNavigatorTree(umbrellaViews, createExpansionState()).find((row) => row.kind === "umbrella");
	assert.ok(umbrellaRow, "the fixture exposes the umbrella row");
	const umbrellaModel = resolveDetailModel(umbrellaRow, umbrellaViews);
	assert.equal(umbrellaModel.kind, "umbrella");
	assert.equal(umbrellaModel.title, "Completed");
	assert.equal(umbrellaModel.statusText, "mixed", "the detail header carries the aggregated glyph");
	assert.deepEqual(umbrellaModel.fields, [{ label: "dispatches", value: "2" }]);
	assert.equal(umbrellaModel.members.length, 2, "one member line per settled dispatch");
	assert.deepEqual(umbrellaModel.members[0], { glyph: "done", label: "EXT-17-1", detail: "single · 1s" });
	assert.deepEqual(umbrellaModel.members[1], { glyph: "failed", label: "EXT-17-2", detail: "chain · 2s" });
	assert.deepEqual(umbrellaModel.activity, []);
	assert.deepEqual(umbrellaModel.thinking, []);
	assert.equal(umbrellaModel.usageText, undefined);
	assert.equal(umbrellaModel.resultText, undefined);
}
// <<< EXT-17 D1

// >>> EXT-19 D1: a registry task's detail model carries the full prompt text
{
	const registry = createDispatchRegistry();
	const prompt = "Read the task file /home/x/.pi/.tasks/current/EXT-19-20261030-0918-show-what-each-job-is-working-on.md\n\nYour contract is the Work Log entry; log interim progress as you go.";
	const sourceTask = registry.startTask({ mode: "single", prompt, now: 1_000 });
	registry.startRound(sourceTask.id, [{ agent: "worker" }], 1_000);
	const sourceViews = buildNavigatorTasks(registry, [], 2_000);
	const sourceRow = flattenNavigatorTree(sourceViews, createExpansionState()).find((row) => row.kind === "task");
	assert.ok(sourceRow, "the fixture exposes the registry task row");
	const sourceModel = resolveDetailModel(sourceRow, sourceViews);
	assert.equal(sourceModel.kind, "task");
	assert.equal(sourceModel.sourceText, prompt, "a registry task's source text is its whole prompt, blank lines included");
}
// <<< EXT-19 D1

// >>> EXT-19 D2, re-anchored by EXT-20: a detached job's source text is the snapshot's full task text, line breaks included
{
	const registry = createDispatchRegistry();
	const taskText = "Read the task file /home/x/.pi/.tasks/current/EXT-20-20261030-1555-widen-the-detached-task-preview-cap.md\n\nYour contract is the approved plan; carry the full first-step task in the snapshot, line breaks preserved.";
	const previewJob = {
		id: "job-preview",
		mode: "single",
		status: "running",
		agentNames: ["watcher"],
		// The producer's full first-step task (subagent index.ts
		// taskPreview): no whitespace collapse, no 80-character slice.
		taskPreview: taskText,
		startedAt: 1_000,
	};
	const previewViews = buildNavigatorTasks(registry, [previewJob], 2_000);
	const previewRow = flattenNavigatorTree(previewViews, createExpansionState()).find((row) => row.kind === "task");
	assert.ok(previewRow, "the fixture exposes the detached task row");
	const previewModel = resolveDetailModel(previewRow, previewViews);
	assert.equal(previewModel.kind, "task");
	assert.equal(previewModel.sourceText, taskText, "a detached job's source text is the snapshot's full task text, line breaks included");
}
// <<< EXT-19 D2

// >>> PI-2: a control-bearing assignment's model keeps the raw full text
// byte-identical on both paths (the detail-pane doctrine: the render
// boundary spells the C0 bytes, the model stays truthful, so the
// EXT-19 full-fidelity contract extends to control-bearing text
// rather than weakening).
{
	const registry = createDispatchRegistry();
	const prompt = "watch\x1b[31mback\bspace\x0eout\x0fsignal\x07stop\x00\nnext line";
	const sourceTask = registry.startTask({ mode: "single", prompt, now: 1_000 });
	registry.startRound(sourceTask.id, [{ agent: "worker" }], 1_000);
	const sourceViews = buildNavigatorTasks(registry, [], 2_000);
	const sourceRow = flattenNavigatorTree(sourceViews, createExpansionState()).find((row) => row.kind === "task");
	assert.ok(sourceRow, "the fixture exposes the registry task row");
	const sourceModel = resolveDetailModel(sourceRow, sourceViews);
	assert.equal(sourceModel.kind, "task");
	assert.equal(sourceModel.sourceText, prompt, "a registry task's source text keeps the raw control bytes byte-identical");
}
{
	const registry = createDispatchRegistry();
	const taskText = "watch\x1b[31mback\bspace\x0eout\x0fsignal\x07stop\x00\nnext line";
	const previewJob = {
		id: "job-control",
		mode: "single",
		status: "running",
		agentNames: ["watcher"],
		taskPreview: taskText,
		startedAt: 1_000,
	};
	const previewViews = buildNavigatorTasks(registry, [previewJob], 2_000);
	const previewRow = flattenNavigatorTree(previewViews, createExpansionState()).find((row) => row.kind === "task");
	assert.ok(previewRow, "the fixture exposes the detached task row");
	const previewModel = resolveDetailModel(previewRow, previewViews);
	assert.equal(previewModel.kind, "task");
	assert.equal(previewModel.sourceText, taskText, "a detached job's source text keeps the raw control bytes byte-identical");
}
// <<< PI-2

// >>> PI-5: a control-bearing agent's model keeps every pane-fed member
// byte-identical raw (the doctrine's model-truthful branch extended to
// the activity, thinking, error-field, and resultText surfaces; the
// render boundary spells them, the model stays truthful).
{
	const registry = createDispatchRegistry();
	const activityText = "worker\x07 note";
	const thinkingText = "quiet\x1b thought\nsecond\x0e line";
	const errorMessage = "provider\x07 unreachable";
	const stopReasonText = "error\x07surge";
	const task = registry.startTask({ mode: "single", prompt: "Task: PI-5 agent fidelity probe", now: 1_000 });
	registry.startRound(task.id, [{ agent: "worker" }], 1_000);
	registry.updateAgent(task.id, 1, 0, {
		status: "failed",
		finishedAt: 9_000,
		cwd: "/repo",
		activity: [{ at: 2_000, kind: "text", text: activityText }],
		thinkingLog: [{ at: 1_500, text: thinkingText }],
		result: { exitCode: 1, stopReason: stopReasonText, errorMessage },
	});
	const views = buildNavigatorTasks(registry, [], NOW);
	const expansion = createExpansionState();
	expansion.completedExpanded = true;
	let rows = flattenNavigatorTree(views, expansion);
	toggleNavigatorRow(expansion, rows.find((row) => row.id === "t:task-1"), true);
	rows = flattenNavigatorTree(views, expansion);
	toggleNavigatorRow(expansion, rows.find((row) => row.id === "t:task-1:r1"), true);
	rows = flattenNavigatorTree(views, expansion);
	const agentRow = rows.find((row) => row.id === "t:task-1:r1:a0");
	assert.ok(agentRow, "the fixture exposes the settled agent row");
	const model = resolveDetailModel(agentRow, views);
	assert.equal(model.kind, "agent");
	assert.equal(model.activity[0]?.text, activityText, "the resolved model's activity text keeps the raw control bytes byte-identical");
	assert.equal(model.thinking[0]?.text, thinkingText, "the resolved model's thinking text keeps the raw control bytes byte-identical");
	assert.equal(model.fields.find((field) => field.label === "error")?.value, errorMessage, "the resolved model's error field value keeps the raw control bytes byte-identical");
	assert.equal(model.resultText, `failed (${stopReasonText})`, "the resolved model's result text keeps the raw stopReason bytes byte-identical");
}
// <<< PI-5

// >>> EXT-19 D3: empty source text renders no section; non-task targets carry none
{
	const registry = createDispatchRegistry();
	const blankTask = registry.startTask({ mode: "single", prompt: "", now: 1_000 });
	registry.startRound(blankTask.id, [{ agent: "quiet" }], 1_000);
	const blankViews = buildNavigatorTasks(registry, [], 2_000);
	const blankRow = flattenNavigatorTree(blankViews, createExpansionState()).find((row) => row.kind === "task");
	assert.ok(blankRow, "the fixture exposes the blank-prompt task row");
	assert.equal(resolveDetailModel(blankRow, blankViews).sourceText, "", "an empty prompt resolves an empty source text, so the section is omitted");
	// Agent, round, and umbrella selections render no prompt section. The
	// mutations below are load-bearing: completedExpanded flattens the
	// settled subtrees and the settled task rows are pre-expanded through
	// the real toggle (the EXT-24-1 settled default collapses them even
	// under the umbrella) so the round find resolves a round row, and the
	// round override exposes the settled registry agent row the agent
	// find selects, so any mutation missing fails the kind pins.
	const state = createExpansionState();
	state.completedExpanded = true;
	const d3PreRows = flattenNavigatorTree(tasks, state);
	toggleNavigatorRow(state, d3PreRows.find((row) => row.id === "t:task-1"), true);
	state.roundOverrides.set("t:task-1:r1", true);
	const allRows = flattenNavigatorTree(tasks, state);
	const agentModel = resolveDetailModel(allRows.find((row) => row.agentRef?.source === "registry"), tasks);
	assert.equal(agentModel.kind, "agent");
	assert.equal(agentModel.sourceText, "", "agent targets carry no prompt section");
	const roundModel2 = resolveDetailModel(allRows.find((row) => row.kind === "round"), tasks);
	assert.equal(roundModel2.kind, "round");
	assert.equal(roundModel2.sourceText, "", "round targets carry no prompt section");
	const umbrellaRow2 = allRows.find((row) => row.kind === "umbrella");
	assert.ok(umbrellaRow2, "the fixture exposes the umbrella row");
	assert.equal(resolveDetailModel(umbrellaRow2, tasks).sourceText, "", "the umbrella target carries no prompt section");
}
// <<< EXT-19 D3

// >>> EXT-22 D1: task detail models carry an empty activity list, superseding
// the EXT-19 D4 derivation (latest-across-agents, tie rule, detached path,
// silent-task emptiness): the streamed one-line command no longer surfaces on
// any task pane, and the agent pane's timestamped log is the drill-down. The
// fixture's agent streams activity so the pin has teeth against a derivation.
{
	const registry = createDispatchRegistry();
	const activityTask = registry.startTask({ mode: "chain", prompt: "Task: EXT-22-1 activity probe", now: 1_000 });
	registry.startRound(activityTask.id, [{ agent: "first", step: 1 }], 1_000);
	registry.startRound(activityTask.id, [{ agent: "second", step: 2 }], 2_000);
	registry.updateAgent(activityTask.id, 1, 0, {
		activity: [
			{ at: 5_000, kind: "text", text: "first agent note" },
			{ at: 7_000, kind: "text", text: "first agent newer" },
		],
	});
	registry.updateAgent(activityTask.id, 2, 0, {
		activity: [{ at: 6_000, kind: "toolCall", name: "bash", args: { command: "rg beta" }, text: "$ rg beta" }],
	});
	const activityViews = buildNavigatorTasks(registry, [], 8_000);
	const activityRow = flattenNavigatorTree(activityViews, createExpansionState()).find((row) => row.kind === "task");
	assert.ok(activityRow, "the fixture exposes the activity task row");
	const activityModel = resolveDetailModel(activityRow, activityViews);
	assert.equal(activityModel.kind, "task");
	assert.deepEqual(activityModel.activity, [], "a task model carries an empty activity list whatever its agents streamed");
}
// <<< EXT-22 D1

// --- agent target: a re-adopted agent's detail model carries the ledger's fields (EXT-41-6) ---

// The ledger side drives the real transitions a dispatch writes through
// a true disk round-trip, then reconstructs the snapshot exactly the
// re-adopting session does; the live twin is the exact shape
// publishDetachedJobSnapshot publishes, streaming fields included.
const detailLedgerDir = mkdtempSync(join(tmpdir(), "periscope-detail-ledger-"));
const detailSessionFile = join(detailLedgerDir, "session.jsonl");
const detailLedgerPath = join(detailLedgerDir, "session.jsonl.jobs.json");
const detailLedger = createJobsLedger(detailSessionFile);
const detailEntry = appendLedgerEntry(detailLedger, {
	id: "job-41",
	mode: "parallel",
	agentNames: ["worker", "reviewer"],
	taskPreview: "Task: EXT-41 reload-survivable tracking",
	sessionFile: detailSessionFile,
	startedAt: 90_000,
});
const detailWorkerResultFile = completionFilePathFor(detailLedgerPath, "job-41", 0);
recordLedgerSlotStart(detailEntry, {
	slot: 0,
	agent: "worker",
	cwd: "/repo",
	model: "claude-opus-4-6",
	thinkingLevel: "high",
	resultFile: detailWorkerResultFile,
	at: 90_000,
});
recordLedgerPid(detailEntry, 0, 4242, 98765);
writeFileSync(
	detailWorkerResultFile,
	JSON.stringify({ exitCode: 0, stopReason: "end", finishedAt: 100_000, pid: 4242, procStartTime: 98765 }),
	"utf8",
);
recordLedgerSlotStart(detailEntry, { slot: 1, agent: "reviewer", cwd: "/tmp/work", model: "claude-opus-4-6", thinkingLevel: "min", at: 90_500 });
absorbChildCompletions(detailEntry, readChildCompletionFile);
recordLedgerSettle(detailEntry, { status: "done", source: "parent", resultSummary: "job-41 done: 2/2 agents completed", settledAt: 122_000 });
writeJobsLedger(detailLedgerPath, detailLedger);
const detailLedgerSnapshot = ledgerEntryToDetachedSnapshot(readJobsLedger(detailLedgerPath).entries[0]);

const detailLiveSnapshot = {
	id: "job-41",
	mode: "parallel",
	status: "done",
	agentNames: ["worker", "reviewer"],
	taskPreview: "Task: EXT-41 reload-survivable tracking",
	startedAt: 90_000,
	finishedAt: 122_000,
	agents: [
		{
			agent: "worker",
			status: "done",
			startedAt: 90_000,
			finishedAt: 100_000,
			cwd: "/repo",
			model: "claude-opus-4-6",
			thinkingLevel: "high",
			lastActivity: "wrote the deposit",
			usage: { input: 12_000, output: 800, cacheRead: 0, cacheWrite: 0, cost: 0.01, contextTokens: 45_000, turns: 3 },
			result: { exitCode: 0 },
		},
		{ agent: "reviewer", status: "done", startedAt: 90_500, finishedAt: 122_000, cwd: "/tmp/work", model: "claude-opus-4-6", thinkingLevel: "min", result: { exitCode: 0 } },
	],
};

const detailLedgerTasks = buildNavigatorTasks(createDispatchRegistry(), [detailLedgerSnapshot], 200_000);
const detailLiveTasks = buildNavigatorTasks(createDispatchRegistry(), [detailLiveSnapshot], 200_000);
const detailState = createExpansionState();
detailState.completedExpanded = true;
const detailExpansionRows = flattenNavigatorTree(detailLedgerTasks, detailState);
toggleNavigatorRow(detailState, detailExpansionRows.find((row) => row.id === "t:job-41"), true);
const liveDetailState = createExpansionState();
liveDetailState.completedExpanded = true;
toggleNavigatorRow(liveDetailState, flattenNavigatorTree(detailLiveTasks, liveDetailState).find((row) => row.id === "t:job-41"), true);
const ledgerAgentRows = flattenNavigatorTree(detailLedgerTasks, detailState).filter((row) => row.kind === "agent");
const liveAgentRows = flattenNavigatorTree(detailLiveTasks, liveDetailState).filter((row) => row.kind === "agent");
assert.equal(ledgerAgentRows.length, 2, "the re-adopted task exposes one agent row per started slot");

for (let index = 0; index < 2; index++) {
	const ledgerModel = resolveDetailModel(ledgerAgentRows[index], detailLedgerTasks);
	const liveModel = resolveDetailModel(liveAgentRows[index], detailLiveTasks);
	assert.equal(ledgerModel.kind, "agent");
	assert.equal(ledgerModel.title, liveModel.title, "the re-adopted agent's detail header matches the live dispatch's");
	assert.equal(ledgerModel.statusText, liveModel.statusText);
	const ledgerFields = Object.fromEntries(ledgerModel.fields.map((field) => [field.label, field.value]));
	const liveFields = Object.fromEntries(liveModel.fields.map((field) => [field.label, field.value]));
	for (const field of ["step", "model", "thinking", "cwd", "duration"]) {
		assert.equal(ledgerFields[field], liveFields[field], `the re-adopted agent's ${field} field matches the live dispatch's`);
	}
	assert.equal(ledgerModel.resultText, liveModel.resultText, "a settled re-adopted agent renders the same result line as the live dispatch's");
	assert.deepEqual(ledgerModel.runWindow, liveModel.runWindow, "the t keybinding's run window derives from the ledger's recorded timing");
	assert.deepEqual(ledgerModel.activity, [], "the ledger persists transitions only, so streamed activity stays off the re-adopted detail pane");
	assert.deepEqual(ledgerModel.thinking, [], "streamed thinking stays off the re-adopted detail pane (transitions-only persistence)");
	assert.equal(ledgerModel.usageText, undefined, "streamed usage stays off the re-adopted detail pane");
	assert.equal(ledgerFields.tokens, undefined, "and with it the tokens header field (usage is a streaming-only field)");
}
const ledgerWorkerFields = Object.fromEntries(resolveDetailModel(ledgerAgentRows[0], detailLedgerTasks).fields.map((field) => [field.label, field.value]));
assert.equal(ledgerWorkerFields.model, "claude-opus-4-6", "the model field renders from the ledger's recorded runtime");
assert.equal(ledgerWorkerFields.thinking, "high", "the thinking field renders from the ledger's recorded level");
assert.equal(ledgerWorkerFields.cwd, "/repo");
assert.equal(ledgerWorkerFields.duration, "10s", "the child completion file's finish time ends the duration");
const ledgerReviewerModel = resolveDetailModel(ledgerAgentRows[1], detailLedgerTasks);
assert.deepEqual(ledgerReviewerModel.runWindow, { startedAt: 90_500, finishedAt: 122_000 }, "the settle cascade's slot finish scopes the run window");

// The task row's member lines carry no streaming data, so they match too.
const ledgerTaskRow = flattenNavigatorTree(detailLedgerTasks, detailState).find((row) => row.kind === "task");
const liveTaskRow = flattenNavigatorTree(detailLiveTasks, liveDetailState).find((row) => row.kind === "task");
assert.deepEqual(resolveDetailModel(ledgerTaskRow, detailLedgerTasks).members, resolveDetailModel(liveTaskRow, detailLiveTasks).members, "the re-adopted task row's member lines match the live dispatch's");

console.log("periscope-navigator-detail: all assertions passed");
