#!/usr/bin/env node
/**
 * Unit suite for the ambient strip's pure rendering layer
 * (extensions/periscope/strip.ts). Plain node, no test framework:
 *
 *   node tests/periscope-strip-render.test.mjs
 *
 * Covers the line budget the strip owns: the navigator-key hint line
 * always last, live tasks prioritized before the settled summary
 * lines (EXT-22: one summary line per settled dispatch carrying its
 * own glyph, summary label, and duration, replacing the aggregated
 * Completed line; the settled block ordered newest-first by settle
 * time, ties and views without a finite settle time keeping their
 * insertion position), the
 * "+N more" overflow summary (content lines are capped at maxLines minus the overflow and hint reservations), the
 * no-dispatch placeholder, the glyph/color conventions shared
 * with the blocking path, and render-time task-label derivation from
 * the prompt through the summary chain. Also covers buildStripTasks assembling
 * views from a live registry plus detached jobs: live rounds first,
 * collapsed finished rounds, lazy parallel rounds rendering only
 * picked-up agents and a zero-agent round staying live with no
 * entries, labels resolving through the summary chain on both sources
 * (task-file citation summary, then the fleet-reference/first-words
 * fallback, "(detached)" on an empty resolution) and keying glyphs off
 * job.status, and detached per-agent nodes (the EXT-1-3 wiring)
 * streaming per-agent glyph and duration onto the strip with the
 * agentNames fallback for snapshots predating it. EXT-39: the
 * spawn-time thinking level joins the agent chip between the name and
 * the duration (compact token), absent on pre-wiring nodes and on the
 * agentNames fallback so those render the baseline shape unchanged.
 * EXT-43: the routing origin joins the chip after the level (the active
 * group name for a group origin, the override marker for an override),
 * absent on pre-wiring nodes and on frontmatter/session origins so
 * those render the dense baseline unchanged.
 */

import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDispatchRegistry, formatDuration, statusGlyph } from "../extensions/subagent/registry.ts";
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
import { buildStripTasks, renderStripLines, STRIP_MAX_LINES } from "../extensions/periscope/strip.ts";

/** Join a strip line's segment texts into the plain line string. */
function lineText(line) {
	return line.segments.map((segment) => segment.text).join("");
}

function lineContains(line, needle) {
	return lineText(line).includes(needle);
}

// --- statusGlyph: the fleet glyph conventions ---

assert.equal(statusGlyph("running"), "⏳");
assert.equal(statusGlyph("done"), "✓");
assert.equal(statusGlyph("failed"), "✗");
assert.equal(statusGlyph("mixed"), "◐");

// --- formatDuration (shared contract module) ---

assert.equal(formatDuration(45_000), "45s");
assert.equal(formatDuration(62_000), "1m2s");
assert.equal(formatDuration(3_600_000), "1h0m");
assert.equal(formatDuration(-5), "0s");

// --- renderStripLines: live task, agent lines, hint last ---

const liveTask = {
	label: "EXT-1-2",
	mode: "parallel",
	live: true,
	glyph: "running",
	settledAt: null,
	entries: [
		{ kind: "agent", name: "worker", glyph: "running", durationText: "45s" },
		{ kind: "agent", name: "scout", glyph: "done", durationText: "1m2s" },
	],
};
const lines = renderStripLines([liveTask], { hint: "alt+n navigator · alt+s hide" });

assert.ok(lineContains(lines[0], "EXT-1-2"), "first line is the task header");
assert.ok(lineContains(lines[0], "parallel"), "header carries the mode");
assert.equal(lines[0].segments[0].bold, true, "header label is bold");
assert.ok(lineContains(lines[1], "⏳"), "running agent shows the hourglass glyph");
assert.ok(lineContains(lines[1], "worker"));
// EXT-22: the streamed command renders nowhere; agent lines reduce to glyph,
// name, duration. Guard green by design at base: an entry without an activity
// already rendered no activity segment.
assert.ok(!lineContains(lines[1], "$ rg pattern"), "the agent line carries no current-command activity");
assert.equal(lines[1].segments.length, 3, "agent lines render glyph, name, duration only");
assert.ok(lineContains(lines[1], "45s"), "agent line carries the duration");
assert.equal(lines[1].segments[0].color, "warning", "running glyph uses the warning color");
assert.ok(lineContains(lines[2], "✓"));
assert.equal(lines[2].segments[0].color, "success", "done glyph uses the success color");
assert.equal(lines[2].segments[1].bold, true, "agent name is bold");
assert.equal(lines[lines.length - 1].segments[0].text, "alt+n navigator · alt+s hide", "hint line is last");
assert.equal(lines.length, 4, "header + two agents + hint");

// --- failed glyph color (a live task holding a failed agent) ---

const failedTask = {
	label: "broken",
	mode: "single",
	live: true,
	glyph: "running",
	settledAt: null,
	entries: [{ kind: "agent", name: "worker", glyph: "failed", durationText: "5s" }],
};
const failedLines = renderStripLines([failedTask], { hint: "hint" });
assert.equal(failedLines[1].segments[0].color, "error", "failed glyph uses the error color");

// --- live tasks are prioritized before the settled summary lines ---

const finishedTask = {
	label: "earlier finished",
	mode: "single",
	live: false,
	glyph: "done",
	settledAt: null,
	durationText: "9s",
	entries: [{ kind: "agent", name: "scout", glyph: "done", durationText: "9s" }],
};
const laterLive = { ...liveTask, label: "later live" };
const ordered = renderStripLines([finishedTask, laterLive], { hint: "hint" });
assert.ok(lineContains(ordered[0], "later live"), "live task header comes first");
assert.ok(lineContains(ordered[3], "earlier finished"), "the settled task's summary line renders after the live block");
assert.equal(ordered[3].segments[0].text, "✓", "the settled summary line carries the settled view's own glyph");
assert.equal(ordered.length, 5, "live block (header + two agents) + settled summary line + hint");

// --- collapsed round entries (a live task holding a finished round) ---

const collapsedRound = {
	label: "chain task",
	mode: "chain",
	live: true,
	glyph: "running",
	settledAt: null,
	entries: [{ kind: "round", label: "round 1", glyph: "done", summary: "1/1 done", durationText: "2m" }],
};
const collapsedLines = renderStripLines([collapsedRound], { hint: "hint" });
assert.ok(lineContains(collapsedLines[1], "round 1"), "collapsed round keeps its round label");
assert.ok(lineContains(collapsedLines[1], "1/1 done"), "collapsed round summarizes its agents");
assert.ok(lineContains(collapsedLines[1], "✓"));
assert.equal(collapsedLines.length, 3, "collapsed round is one line: header + round + hint");

// --- no dispatches placeholder ---

const emptyLines = renderStripLines([], { hint: "hint" });
assert.ok(lineContains(emptyLines[0], "No active dispatches"));
assert.equal(emptyLines[1].segments[0].text, "hint");
assert.equal(emptyLines.length, 2);

// --- budget: overflow summarized as "+N more", hint always last ---

const bigTask = {
	label: "fan-out",
	mode: "parallel",
	live: true,
	glyph: "running",
	settledAt: null,
	entries: Array.from({ length: 20 }, (_, i) => ({
		kind: "agent",
		name: `agent-${i}`,
		glyph: "running",
		durationText: `${i}s`,
	})),
};
const budgetLines = renderStripLines([bigTask], { hint: "hint", maxLines: 12 });
assert.equal(budgetLines.length, STRIP_MAX_LINES, "output never exceeds the budget");
assert.equal(budgetLines[budgetLines.length - 1].segments[0].text, "hint", "hint stays last under overflow");
assert.ok(lineContains(budgetLines[budgetLines.length - 2], "+11 more"), `overflow line summarizes omitted lines, got ${lineText(budgetLines[budgetLines.length - 2])}`);
assert.ok(lineContains(budgetLines[0], "fan-out"), "header survives the cut");
assert.equal(budgetLines.length - 3, 9, "content lines = header + budgeted agent lines");

// --- budget: content exactly at the cap does not add "+N more" ---

const exactTask = {
	label: "fits",
	mode: "single",
	live: true,
	glyph: "running",
	settledAt: null,
	entries: Array.from({ length: 9 }, (_, i) => ({ kind: "agent", name: `a${i}`, glyph: "done", durationText: "1s" })),
};
const exactLines = renderStripLines([exactTask], { hint: "hint", maxLines: 12 });
assert.equal(exactLines.length, 11, "header + 9 agents + hint");
assert.ok(!exactLines.some((line) => lineContains(line, "more")), "no overflow line when everything fits");
assert.equal(exactLines[exactLines.length - 1].segments[0].text, "hint");

// --- budget: settled bulk overflows like any content, pinned by S5 below ---
// (the overflow-cuts-finished fixture was superseded by the EXT-17 S5
// fixtures, adapted by EXT-22: settled bulk renders one summary line
// per dispatch and legitimately overflows into "+N more" with live
// content still leading, while the +N more machinery stays pinned by
// the all-live budget fixtures and S5's live-overflow cut.)

// --- buildStripTasks: registry rounds (live first, finished collapsed) ---

const registry = createDispatchRegistry();
const chain = registry.startTask({ mode: "chain", prompt: "Task: EXT-7-1 steps", now: 1_000 });
registry.startRound(chain.id, [{ agent: "scout", step: 1 }], 1_000);
registry.updateAgent(chain.id, 1, 0, { status: "done", finishedAt: 61_000 });
registry.startRound(chain.id, [{ agent: "planner", step: 2 }], 62_000);
registry.updateAgent(chain.id, 2, 0, { lastActivity: "read plan.md" });

const detachedRunning = {
	id: "job-1",
	mode: "parallel",
	status: "running",
	agentNames: ["worker", "reviewer"],
	taskPreview: "Task: EXT-5-1 fan out the reconciliation",
	startedAt: 90_000,
	agents: [
		{ agent: "worker", status: "running", startedAt: 90_000, lastActivity: "$ rg pattern" },
		{ agent: "reviewer", status: "done", startedAt: 90_000, finishedAt: 100_000 },
	],
};
const detachedFailed = {
	id: "job-2",
	mode: "single",
	status: "failed",
	agentNames: ["scout"],
	taskPreview: "scout the repo",
	startedAt: 30_000,
	finishedAt: 60_000,
};

const detachedBlank = {
	id: "job-6",
	mode: "single",
	status: "done",
	agentNames: ["scout"],
	taskPreview: "",
	startedAt: 30_000,
	finishedAt: 60_000,
};

const views = buildStripTasks(registry, [detachedRunning, detachedFailed, detachedBlank], 122_000);
assert.equal(views.length, 4);

const chainView = views[0];
assert.equal(chainView.label, "EXT-7-1", "label derives from the prompt's fleet reference at render time");
assert.equal(chainView.live, true, "task with a running agent is live");
assert.equal(chainView.entries.length, 2, "one entry per round: live round entry + collapsed finished round");
assert.equal(chainView.entries[0].kind, "agent");
assert.equal(chainView.entries[0].name, "planner");
assert.equal(chainView.entries[0].glyph, "running");
assert.ok(!("activity" in chainView.entries[0]), "the strip's agent entries carry no activity field; the streamed command stays off the strip");
assert.equal(chainView.entries[0].durationText, "1m", "live agent duration = now - startedAt");
assert.equal(chainView.entries[1].kind, "round");
assert.equal(chainView.entries[1].label, "round 1");
assert.equal(chainView.entries[1].glyph, "done");
assert.equal(chainView.entries[1].summary, "1/1 done");
assert.equal(chainView.entries[1].durationText, "1m", "collapsed round duration = finish - start");

const detachedRunningView = views[1];
assert.equal(detachedRunningView.label, "EXT-5-1", "detached labels honor the fleet-reference heuristic like blocking tasks");
assert.equal(detachedRunningView.live, true);
assert.equal(detachedRunningView.entries.length, 2);
assert.equal(detachedRunningView.entries[0].name, "worker");
assert.equal(detachedRunningView.entries[0].glyph, "running");
assert.ok(!("activity" in detachedRunningView.entries[0]), "per-agent snapshot nodes stream glyph and duration onto the strip; the streamed command does not render");
assert.equal(detachedRunningView.entries[0].durationText, "32s", "node duration = now - node startedAt");
assert.equal(detachedRunningView.entries[1].glyph, "done", "per-agent glyphs come from the node status, not the job status");
assert.equal(detachedRunningView.entries[1].durationText, "10s", "finished node duration = finishedAt - startedAt");

const detachedFailedView = views[2];
assert.equal(detachedFailedView.label, "scout the repo", "detached labels fall back to first words like blocking tasks");
assert.equal(detachedFailedView.live, false);
assert.equal(detachedFailedView.entries[0].glyph, "failed", "detached glyph keys off job.status");
assert.equal(detachedFailedView.entries[0].durationText, "30s", "finished detached duration = finishedAt - startedAt");
assert.equal(detachedFailedView.settledAt, 60_000, "a settled detached view's settle time is its finishedAt");

const detachedBlankView = views[3];
assert.equal(detachedBlankView.label, "(detached)", "an empty taskPreview falls back to (detached) instead of a bare header");

// PI-1 idiom on the strip: a detached taskPreview carrying
// non-whitespace C0 derives a caret-spelled label through the same
// resolveTaskDisplayLabel chain; the raw bytes never ride the row.
const controlJob = {
	id: "job-control",
	mode: "single",
	status: "running",
	agentNames: ["watcher"],
	taskPreview: "watch\x1b[31mback\bspace\x0eout\x0fsignal\x07stop\x00",
	startedAt: 1_000,
};
const controlView = buildStripTasks(createDispatchRegistry(), [controlJob], 2_000)[0];
assert.equal(
	controlView.label,
	"watch^[[31mback^Hspace^Nout^Osignal^Gstop^@",
	"a control-bearing detached preview derives its caret-spelled label",
);
assert.equal(controlView.label.includes("\x1b"), false, "no raw control byte rides the strip row label");

// --- buildStripTasks: the spawn-time thinking level maps onto the agent chip ---

const levelRegistry = createDispatchRegistry();
const levelTask = levelRegistry.startTask({ mode: "single", prompt: "level chip", now: 1_000 });
levelRegistry.startRound(levelTask.id, [{ agent: "planner", thinkingLevel: "high" }], 1_000);
const levelView = buildStripTasks(levelRegistry, [], 4_000)[0];
assert.equal(levelView.entries.length, 1);
assert.equal(levelView.entries[0].thinkingLevel, "high", "the chip entry carries the node's recorded thinking level");

// --- buildStripTasks: the spawn-time routing origin maps onto the agent chip (EXT-43) ---

const originRegistry = createDispatchRegistry();
const originTask = originRegistry.startTask({ mode: "single", prompt: "origin chip", now: 1_000 });
originRegistry.startRound(originTask.id, [{ agent: "planner", thinkingLevel: "high", routingOrigin: "group", routingGroup: "zai" }], 1_000);
const originView = buildStripTasks(originRegistry, [], 4_000)[0];
assert.equal(originView.entries[0].routingOrigin, "group", "the chip entry carries the node's recorded routing origin");
assert.equal(originView.entries[0].routingGroup, "zai", "the chip entry carries the node's recorded routing group");

levelRegistry.startTask({ mode: "single", prompt: "no level", now: 1_000 });
levelRegistry.startRound("task-2", [{ agent: "scout" }], 1_000);
const bareLevelView = buildStripTasks(levelRegistry, [], 4_000)[1];
assert.equal(
	bareLevelView.entries[0].thinkingLevel,
	undefined,
	"a node predating the level wiring carries no level (absent renders nothing)",
);

// --- renderStripLines: the level joins the agent chip between name and duration ---

const leveledTask = {
	label: "EXT-39",
	mode: "single",
	live: true,
	glyph: "running",
	settledAt: null,
	entries: [
		{ kind: "agent", name: "planner", glyph: "running", durationText: "45s", thinkingLevel: "high" },
		{ kind: "agent", name: "reviewer", glyph: "running", durationText: "12s", thinkingLevel: "minimal" },
		{ kind: "agent", name: "scout", glyph: "running", durationText: "8s" },
	],
};
const leveledLines = renderStripLines([leveledTask], { hint: "hint" });
assert.ok(lineContains(leveledLines[1], "planner · high · 45s"), "the chip renders the level between the name and the duration");
assert.ok(lineContains(leveledLines[2], "reviewer · min · 12s"), "the dense chip uses the compact token");
assert.equal(lineContains(leveledLines[3], "scout · 8s"), true, "a chip without a level renders the baseline name-duration shape unchanged");
assert.equal(lineContains(leveledLines[3], "undefined"), false, "an absent level never leaks the literal into the line");

// --- the routing origin joins the chip after the level (EXT-43) ---

// A group-routed agent shows the active group name; an override-marked
// agent shows the override marker; frontmatter/session origins and
// pre-wiring nodes stay dense (no segment), so the baseline shapes are
// byte-identical.
const routedTask = {
	label: "EXT-43",
	mode: "single",
	live: true,
	glyph: "running",
	settledAt: null,
	entries: [
		{ kind: "agent", name: "planner", glyph: "running", durationText: "45s", thinkingLevel: "high", routingOrigin: "group", routingGroup: "zai" },
		{ kind: "agent", name: "worker", glyph: "running", durationText: "8s", thinkingLevel: "low", routingOrigin: "override" },
		{ kind: "agent", name: "scout", glyph: "running", durationText: "12s", thinkingLevel: "low", routingOrigin: "frontmatter" },
		{ kind: "agent", name: "reviewer", glyph: "running", durationText: "30s" },
	],
};
const routedLines = renderStripLines([routedTask], { hint: "hint" });
assert.ok(lineContains(routedLines[1], "planner · high · zai · 45s"), "the chip renders the active group between the level and the duration");
assert.ok(lineContains(routedLines[2], "worker · low · override · 8s"), "the chip marks a per-agent override");
assert.ok(lineContains(routedLines[3], "scout · low · 12s"), "a frontmatter origin renders the baseline dense shape");
assert.equal(lineContains(routedLines[3], "zai"), false, "no group segment leaks onto an unrouted line");
assert.ok(lineContains(routedLines[4], "reviewer · 30s"), "a pre-wiring node renders the baseline shape unchanged");
assert.equal(lineContains(routedLines[4], "undefined"), false, "an absent origin never leaks the literal into the line");

// --- buildStripTasks: snapshots without node data fall back to agentNames ---

const legacyJob = {
	id: "job-3",
	mode: "single",
	status: "failed",
	agentNames: ["scout"],
	taskPreview: "legacy snapshot",
	startedAt: 30_000,
	finishedAt: 60_000,
};
const legacyView = buildStripTasks(createDispatchRegistry(), [legacyJob], 122_000)[0];
assert.equal(legacyView.entries.length, 1);
assert.equal(legacyView.entries[0].glyph, "failed", "the job-status glyph covers snapshots predating the per-agent nodes");
assert.equal(legacyView.entries[0].durationText, "30s");

// --- buildStripTasks: empty and partial agents arrays (lazy detached node creation) ---

const notStartedJob = {
	id: "job-4",
	mode: "chain",
	status: "running",
	agentNames: ["first", "second", "third"],
	taskPreview: "chain not started",
	startedAt: 1_000,
	agents: [],
};
const notStartedStrip = buildStripTasks(createDispatchRegistry(), [notStartedJob], 2_000)[0];
assert.equal(notStartedStrip.entries.length, 0, "a job whose steps have not started shows only its header");

const brokenChainJob = {
	id: "job-5",
	mode: "chain",
	status: "failed",
	agentNames: ["planner", "worker", "reviewer"],
	taskPreview: "broken chain",
	startedAt: 1_000,
	finishedAt: 9_000,
	agents: [{ agent: "planner", status: "failed", step: 1, startedAt: 1_000, finishedAt: 4_000 }],
};
const brokenStrip = buildStripTasks(createDispatchRegistry(), [brokenChainJob], 10_000)[0];
assert.equal(brokenStrip.entries.length, 1, "the never-started chain steps render no strip entries");
assert.equal(brokenStrip.entries[0].name, "planner");
assert.equal(brokenStrip.entries[0].durationText, "3s", "the started step's duration ends at its own finish");

// --- buildStripTasks: labels resolve from the prompt at render time ---

const labeled = createDispatchRegistry();
labeled.startTask({ mode: "single", prompt: "Task: EXT-9-2 parser fixes", now: 1_000 });
labeled.startTask({ mode: "single", prompt: "Reply ready for the fleet", now: 1_000 });
labeled.startTask({ mode: "single", prompt: "", now: 1_000 });
const labeledViews = buildStripTasks(labeled, [], 2_000);
assert.equal(labeledViews[0].label, "EXT-9-2", "fleet-reference prompts label by the reference");
assert.equal(labeledViews[1].label, "Reply ready for the fleet", "plain prompts label by first words");
assert.equal(labeledViews[2].label, "(detached)", "an empty prompt falls back like detached jobs instead of a bare header");

// --- buildStripTasks: mixed failed round collapses with the mixed glyph ---

const mixed = createDispatchRegistry();
const parallelTask = mixed.startTask({ mode: "parallel", prompt: "fan", now: 1_000 });
mixed.startRound(parallelTask.id, [{ agent: "a" }, { agent: "b" }, { agent: "c" }], 1_000);
mixed.updateAgent(parallelTask.id, 1, 0, { status: "done", finishedAt: 2_000 });
mixed.updateAgent(parallelTask.id, 1, 1, { status: "failed", finishedAt: 3_000 });
mixed.updateAgent(parallelTask.id, 1, 2, { status: "done", finishedAt: 4_000 });
const mixedView = buildStripTasks(mixed, [], 10_000)[0];
assert.equal(mixedView.live, false, "task with no running agents is not live");
assert.equal(mixedView.entries[0].kind, "round");
assert.equal(mixedView.entries[0].glyph, "mixed", "partially failed round uses the mixed glyph");
assert.equal(mixedView.entries[0].summary, "2/3 done, 1 failed");

// --- buildStripTasks: lazy parallel rounds (only picked-up agents render) ---

const lazy = createDispatchRegistry();
const lazyTask = lazy.startTask({ mode: "parallel", prompt: "Task: EXT-7-1 lazy fan out", now: 100_000 });
lazy.startRound(lazyTask.id, [], 100_000);
lazy.startAgent(lazyTask.id, 1, 0, { agent: "scout" }, 101_000);
lazy.startAgent(lazyTask.id, 1, 1, { agent: "worker" }, 121_000);
lazy.updateAgent(lazyTask.id, 1, 0, { lastActivity: "$ rg pattern" });

const lazyView = buildStripTasks(lazy, [], 122_000)[0];
assert.equal(lazyView.live, true);
assert.equal(lazyView.entries.length, 2, "only picked-up agents render; queued slots have no nodes");
assert.equal(lazyView.entries[0].name, "scout");
assert.equal(lazyView.entries[0].glyph, "running");
assert.ok(!("activity" in lazyView.entries[0]), "streamed registry activity never reaches the strip's agent entries");
assert.equal(lazyView.entries[0].durationText, "21s", "duration runs from the agent's own pickup, not round start");
assert.equal(lazyView.entries[1].name, "worker");
assert.equal(lazyView.entries[1].durationText, "1s", "a later pickup's duration starts at its own pickup");

// --- buildStripTasks: a zero-agent round stays live with no entries ---

const emptyWindow = createDispatchRegistry();
const emptyTask = emptyWindow.startTask({ mode: "parallel", prompt: "Task: EXT-7-1 empty window", now: 100_000 });
emptyWindow.startRound(emptyTask.id, [], 100_000);
const emptyView = buildStripTasks(emptyWindow, [], 122_000)[0];
assert.equal(emptyView.live, true, "a zero-agent round counts as live instead of collapsing to a finished round");
assert.equal(emptyView.entries.length, 0);

// >>> EXT-17 S1, adapted by EXT-22: the settled dispatch's summary line renders after the live block
{
	const stripLive = { label: "EXT-17-1", mode: "parallel", live: true, glyph: "running", settledAt: null, entries: [{ kind: "agent", name: "worker", glyph: "running", durationText: "5s" }] };
	const stripSettled = { label: "EXT-17-1 earlier", mode: "single", live: false, glyph: "done", settledAt: null, durationText: "2s", entries: [{ kind: "agent", name: "scout", glyph: "done", durationText: "2s" }] };
	const completedLines = renderStripLines([stripLive, stripSettled], { hint: "hint" });
	assert.ok(lineContains(completedLines[0], "EXT-17-1"), "the live block still leads");
	assert.equal(completedLines[2].segments[0].text, "✓", "the settled line opens with the settled view's own glyph");
	assert.equal(completedLines[2].segments[0].color, "success");
	assert.equal(completedLines[2].segments[1].text, " EXT-17-1 earlier", "the settled line carries the dispatch's own summary label");
	assert.equal(completedLines[2].segments[1].color, "accent", "the summary renders in the task-title styling");
	assert.equal(completedLines[2].segments[1].bold, true);
	assert.equal(completedLines[2].segments[2].text, " · 2s", "the settled line carries its own duration");
	assert.equal(completedLines[2].segments[2].color, "muted");
	assert.equal(completedLines.length, 4, "live block + one settled summary line + hint");
	assert.ok(!completedLines.some((line) => lineContains(line, "Completed")), "no aggregated Completed line renders");
}
// <<< EXT-17 S1

// >>> EXT-17 S2, adapted by EXT-22: a settled-only strip shows its summary line instead of the placeholder
{
	const stripSettled = { label: "only settled", mode: "single", live: false, glyph: "done", settledAt: null, durationText: "2s", entries: [{ kind: "agent", name: "scout", glyph: "done", durationText: "2s" }] };
	const settledOnlyLines = renderStripLines([stripSettled], { hint: "hint" });
	assert.equal(settledOnlyLines.length, 2, "the settled-only strip is its summary line plus the hint");
	assert.ok(lineContains(settledOnlyLines[0], "only settled"), "the settled dispatch's summary line replaces the no-dispatch placeholder");
	assert.equal(settledOnlyLines[0].segments[0].text, "✓", "the summary line opens with the settled glyph");
	assert.ok(settledOnlyLines[0].segments[2].text.includes("2s"), "the summary line carries the dispatch's duration");
	assert.ok(!settledOnlyLines.some((line) => lineContains(line, "No active dispatches")), "the placeholder stays hidden behind the summary line");
	assert.ok(!settledOnlyLines.some((line) => lineContains(line, "scout")), "the settled view's entries render no lines of their own");
}
// <<< EXT-17 S2

// >>> EXT-17 S3: the no-settled guard (unchanged render)
{
	const liveOnly = { label: "EXT-17-1", mode: "single", live: true, glyph: "running", settledAt: null, entries: [{ kind: "agent", name: "worker", glyph: "running", durationText: "5s" }] };
	const liveOnlyLines = renderStripLines([liveOnly], { hint: "hint" });
	assert.equal(liveOnlyLines.length, 3, "header + agent + hint");
	assert.ok(!liveOnlyLines.some((line) => lineContains(line, "Completed")), "no aggregated Completed line renders when nothing has settled");
	assert.ok(!liveOnlyLines.some((line) => lineContains(line, "No active dispatches")));
}
// <<< EXT-17 S3

// >>> EXT-17 S4, adapted by EXT-22: each settled line carries its own view's glyph, no aggregate
{
	// Both settled views carry no finite settle time, so the block also
// guards views without one keeping their insertion position (green by
// design at base: insertion order is what base renders).
	const doneView = { label: "settled done", mode: "single", live: false, glyph: "done", settledAt: null, durationText: "1s", entries: [] };
	const failedView = { label: "settled failed", mode: "single", live: false, glyph: "failed", settledAt: null, durationText: "3s", entries: [] };
	const bothLines = renderStripLines([doneView, failedView], { hint: "hint" });
	assert.equal(bothLines.length, 3, "one summary line per settled dispatch plus the hint");
	assert.equal(bothLines[0].segments[0].text, "✓", "a done settled view's line carries the done glyph");
	assert.equal(bothLines[1].segments[0].text, "✗", "a failed settled view's line carries the failed glyph");
	assert.ok(!bothLines.some((line) => lineContains(line, "dispatch")), "no aggregated dispatch-count line renders");
	assert.ok(!bothLines.some((line) => lineContains(line, "Completed")));
}
// <<< EXT-17 S4

// >>> EXT-17 S5, adapted by EXT-22: settled bulk overflows into "+N more" with live content still leading
{
	const settledBulk = Array.from({ length: 15 }, (_, index) => ({
		label: `settled ${index}`,
		mode: "single",
		live: false,
		glyph: "done",
		settledAt: index + 1,
		durationText: "1s",
		entries: Array.from({ length: 3 }, (_, slot) => ({ kind: "agent", name: `s${index}-${slot}`, glyph: "done", durationText: "1s" })),
	}));
	const bulkLines = renderStripLines(settledBulk, { hint: "hint", maxLines: 12 });
	assert.equal(bulkLines.length, STRIP_MAX_LINES, "15 settled summary lines overflow the 10-line content budget without exceeding it");
	assert.ok(lineContains(bulkLines[0], "settled 14"), "the settled block renders newest-first: the newest settle time opens it");
	assert.ok(lineContains(bulkLines[9], "settled 5"), "the budgeted content holds the ten newest settled lines");
	assert.ok(lineContains(bulkLines[bulkLines.length - 2], "+5 more"), "the overflow summarizes the five omitted settled lines");
	assert.ok(!bulkLines.some((line) => lineContains(line, "settled 0")), "the tail cut drops the oldest settled lines first: an omitted oldest line stays below the cut");
	assert.ok(!bulkLines.some((line) => lineContains(line, "Completed")), "no aggregated Completed line renders");
	assert.equal(bulkLines[bulkLines.length - 1].segments[0].text, "hint", "hint stays last under settled bulk");

	const liveFlood = {
		label: "flood",
		mode: "parallel",
		live: true,
		glyph: "running",
		settledAt: null,
		entries: Array.from({ length: 12 }, (_, index) => ({ kind: "agent", name: `live-${index}`, glyph: "running", durationText: "1s" })),
	};
	const overflowLines = renderStripLines([liveFlood, ...settledBulk.slice(0, 3)], { hint: "hint", maxLines: 12 });
	const overflowRendered = overflowLines.map(lineText).join("\n");
	assert.ok(overflowRendered.includes("live-7"), "the live block's lines lead and survive the cut");
	assert.ok(!overflowRendered.includes("live-11"), "the live block itself is long enough to reach the cut");
	assert.ok(overflowRendered.includes("+6 more"), "the overflow summarizes the cut content (16 content lines minus the 10-line budget)");
	assert.ok(!overflowRendered.includes("settled 0"), "the settled summary lines follow the live block, so the cut takes them before any live line");
	assert.ok(!overflowRendered.includes("Completed"), "no aggregated Completed line renders under overflow");
	assert.equal(overflowLines[overflowLines.length - 1].segments[0].text, "hint", "hint stays last under the live overflow");

	// Live content lands exactly at maxContent (header + 9 agents = 10 content
	// lines), so the one settled view's summary line is what trips the
	// boundary and is the line cut into +1 more.
	const boundaryTask = {
		label: "boundary",
		mode: "parallel",
		live: true,
		glyph: "running",
		settledAt: null,
		entries: Array.from({ length: 9 }, (_, index) => ({ kind: "agent", name: `edge-${index}`, glyph: "running", durationText: "1s" })),
	};
	const boundaryLines = renderStripLines([boundaryTask, ...settledBulk.slice(0, 1)], { hint: "hint", maxLines: 12 });
	assert.ok(boundaryLines.some((line) => lineContains(line, "+1 more")), `live content exactly at maxContent pushes the settled summary line into a +1 more summary, got ${boundaryLines.map(lineText).join(" | ")}`);
}
// <<< EXT-17 S5

// >>> EXT-17 S6, adapted by EXT-22: a task renders its own summary line only once every agent completes
{
	const partialRegistry = createDispatchRegistry();
	const partialTask = partialRegistry.startTask({ mode: "parallel", prompt: "Task: EXT-17-1 strip partial", now: 1_000 });
	partialRegistry.startRound(partialTask.id, [{ agent: "a" }, { agent: "b" }], 1_000);
	partialRegistry.updateAgent(partialTask.id, 1, 0, { status: "done", finishedAt: 2_000 });
	const partialViews = buildStripTasks(partialRegistry, [], 3_000);
	assert.equal(partialViews[0].live, true, "a task with a still-running agent is live on the strip too");
	const partialLines = renderStripLines(partialViews, { hint: "hint" });
	assert.ok(!partialLines.some((line) => lineContains(line, "Completed")), "nothing aggregates while an agent runs");
	partialRegistry.updateAgent(partialTask.id, 1, 1, { status: "done", finishedAt: 4_000 });
	const settledLines = renderStripLines(buildStripTasks(partialRegistry, [], 5_000), { hint: "hint" });
	assert.equal(settledLines.length, 2, "the settled task's summary line plus the hint only");
	assert.ok(lineContains(settledLines[0], "EXT-17-1"), "the task renders its own summary line once every agent completes");
	assert.equal(settledLines[0].segments[0].text, "✓", "the summary line carries the task's settled glyph");
	assert.equal(settledLines[0].segments[2].text, " · 3s", "the summary line's duration spans task start to the latest finish");
}
// <<< EXT-17 S6

// >>> EXT-22 F2: the settled line carries the task's own aggregated mixed
// glyph (guard green by design at base: the per-task aggregation
// (aggregateNodeGlyph) feeding each settled line's glyph predates this
// pin; the fixture drives buildStripTasks through the rendered settled
// line so the strip's highest-visibility mixed case stays locked, the
// navigator's analogous aggregation being pinned by its tree suite).
{
	const mixedSettled = createDispatchRegistry();
	const mixedTask = mixedSettled.startTask({ mode: "parallel", prompt: "Task: EXT-22-1 settled mixed", now: 1_000 });
	mixedSettled.startRound(mixedTask.id, [{ agent: "a" }, { agent: "b" }], 1_000);
	mixedSettled.updateAgent(mixedTask.id, 1, 0, { status: "done", finishedAt: 2_000 });
	mixedSettled.updateAgent(mixedTask.id, 1, 1, { status: "failed", finishedAt: 3_000 });
	const mixedLines = renderStripLines(buildStripTasks(mixedSettled, [], 4_000), { hint: "hint" });
	assert.equal(mixedLines.length, 2, "the settled mixed task renders its summary line plus the hint");
	assert.equal(mixedLines[0].segments[0].text, "◐", "the settled line carries the task's aggregated mixed glyph");
	assert.equal(mixedLines[0].segments[0].color, "warning", "the mixed glyph uses the warning color");
}
// <<< EXT-22 F2

// >>> EXT-22 O1: the settled block renders newest-first by settle time
// (a registry task's latest agent finish, a detached job's finishedAt),
// stable among ties, a view with no finite settle time keeping its
// insertion position; the tail cut therefore drops the oldest settled
// lines first. The fixture drives the reviewer's falsified case: a
// dispatch registered first whose agents finish last. Reverse insertion
// order, the rejected alternative, would render that old-registered
// dispatch last and cut it again under overflow; plain insertion order
// would still put the second-registered task above the
// third-registered one below.
{
	const ordered = createDispatchRegistry();
	const lateTask = ordered.startTask({ mode: "single", prompt: "late settling dispatch", now: 1_000 });
	ordered.startRound(lateTask.id, [{ agent: "slow" }], 1_000);
	const earliestTask = ordered.startTask({ mode: "single", prompt: "earliest settling dispatch", now: 2_000 });
	ordered.startRound(earliestTask.id, [{ agent: "first out" }], 2_000);
	const midTask = ordered.startTask({ mode: "single", prompt: "mid settling dispatch", now: 3_000 });
	ordered.startRound(midTask.id, [{ agent: "middle" }], 3_000);
	ordered.updateAgent(lateTask.id, 1, 0, { status: "done", finishedAt: 9_000 });
	ordered.updateAgent(earliestTask.id, 1, 0, { status: "done", finishedAt: 3_000 });
	ordered.updateAgent(midTask.id, 1, 0, { status: "done", finishedAt: 5_000 });
	const orderedViews = buildStripTasks(ordered, [], 10_000);
	assert.equal(orderedViews[0].settledAt, 9_000, "a settled registry view's settle time is its latest agent finish");
	assert.equal(orderedViews[1].settledAt, 3_000, "the settle time is the task's own latest finish, not its registration order");
	assert.equal(orderedViews[2].settledAt, 5_000, "the third-registered task's settle time is its own latest agent finish");
	const orderedLines = renderStripLines(orderedViews, { hint: "hint" });
	assert.ok(lineContains(orderedLines[0], "late settling"), "the late-settling old-registered dispatch renders at the top of the settled block");
	assert.ok(lineContains(orderedLines[1], "mid settling"), "newer settle times render above older ones regardless of registration order");
	assert.ok(lineContains(orderedLines[2], "earliest settling"), "the earliest settle time closes the settled block");

	// Equal settle times keep insertion order (guard green by design at
	// base: insertion order is what base renders).
	const tieFirst = { label: "tie first", mode: "single", live: false, glyph: "done", settledAt: 5_000, durationText: "1s", entries: [] };
	const tieSecond = { label: "tie second", mode: "single", live: false, glyph: "done", settledAt: 5_000, durationText: "1s", entries: [] };
	const tieLines = renderStripLines([tieFirst, tieSecond], { hint: "hint" });
	assert.ok(lineContains(tieLines[0], "tie first"), "equal settle times keep insertion order");
	assert.ok(lineContains(tieLines[1], "tie second"), "no reorder among equal settle times");

	// A settled view with no finite settle time keeps its insertion
	// position among timestamped views (guard green by design at base),
	// and a settled detached job's settle time is its finishedAt.
	const noStampJob = { id: "job-9", mode: "single", status: "failed", agentNames: ["scout"], taskPreview: "no finish stamp", startedAt: 30_000 };
	const stampedJob = { id: "job-8", mode: "single", status: "done", agentNames: ["scout"], taskPreview: "stamped job", startedAt: 30_000, finishedAt: 40_000 };
	const mixedStampViews = buildStripTasks(createDispatchRegistry(), [noStampJob, stampedJob], 50_000);
	assert.equal(mixedStampViews[0].settledAt, null, "a settled detached job without finishedAt carries no settle time");
	assert.equal(mixedStampViews[1].settledAt, 40_000, "a settled detached job's settle time is its finishedAt");
	const mixedStampLines = renderStripLines(mixedStampViews, { hint: "hint" });
	assert.ok(lineContains(mixedStampLines[0], "no finish stamp"), "a view with no finite settle time keeps its settled insertion position");

	// The three-view arrangement pins the frozen-slot semantics: a
	// timestamp-less view between two timestamped ones keeps its exact
	// insertion slot while the timestamped views fill the remaining
	// slots newest-first, a case a pairwise-tie reading renders wrong.
	const stampFirst = { label: "stamp first", mode: "single", live: false, glyph: "done", settledAt: 100, durationText: "1s", entries: [] };
	const stamplessMiddle = { label: "stampless middle", mode: "single", live: false, glyph: "done", settledAt: null, durationText: "1s", entries: [] };
	const stampLast = { label: "stamp last", mode: "single", live: false, glyph: "done", settledAt: 200, durationText: "1s", entries: [] };
	const frozenLines = renderStripLines([stampFirst, stamplessMiddle, stampLast], { hint: "hint" });
	assert.ok(lineContains(frozenLines[0], "stamp last"), "the newest settle time fills the first free slot around a timestamp-less view");
	assert.ok(lineContains(frozenLines[1], "stampless middle"), "a timestamp-less view keeps its exact insertion slot");
	assert.ok(lineContains(frozenLines[2], "stamp first"), "the older timestamped view fills the slot after the timestamp-less view");
}
// <<< EXT-22 O1

// --- buildStripTasks: a ledger-reconstructed snapshot renders identically to a live-dispatched snapshot (EXT-41-6) ---

// The ledger side drives the real transitions a dispatch writes
// (creation, slot starts with spawn facts, a child completion file the
// absorb gate consumes, settle) through a true disk round-trip, then
// reconstructs the snapshot exactly the re-adopting session does.
const ledgerDir = mkdtempSync(join(tmpdir(), "periscope-strip-ledger-"));
const sessionFile = join(ledgerDir, "session.jsonl");
const ledgerPath = join(ledgerDir, "session.jsonl.jobs.json");
const reloadLedger = createJobsLedger(sessionFile);

const settledEntry = appendLedgerEntry(reloadLedger, {
	id: "job-41",
	mode: "parallel",
	agentNames: ["worker", "reviewer"],
	taskPreview: "Task: EXT-41 reload-survivable tracking",
	sessionFile,
	startedAt: 90_000,
});
const workerResultFile = completionFilePathFor(ledgerPath, "job-41", 0);
recordLedgerSlotStart(settledEntry, {
	slot: 0,
	agent: "worker",
	cwd: "/repo",
	model: "claude-opus-4-6",
	thinkingLevel: "high",
	resultFile: workerResultFile,
	at: 90_000,
});
recordLedgerPid(settledEntry, 0, 4242, 98765);
writeFileSync(
	workerResultFile,
	JSON.stringify({ exitCode: 0, stopReason: "end", finishedAt: 100_000, pid: 4242, procStartTime: 98765 }),
	"utf8",
);
recordLedgerSlotStart(settledEntry, { slot: 1, agent: "reviewer", cwd: "/repo", model: "claude-opus-4-6", thinkingLevel: "high", at: 90_500 });
absorbChildCompletions(settledEntry, readChildCompletionFile);
recordLedgerSettle(settledEntry, { status: "done", source: "parent", resultSummary: "job-41 done: 2/2 agents completed", settledAt: 122_000 });

const runningEntry = appendLedgerEntry(reloadLedger, {
	id: "job-42",
	mode: "single",
	agentNames: ["worker"],
	taskPreview: "still running after the reload",
	sessionFile,
	startedAt: 90_000,
});
recordLedgerSlotStart(runningEntry, { slot: 0, agent: "worker", cwd: "/repo", model: "claude-opus-4-6", thinkingLevel: "high", at: 90_000 });
recordLedgerPid(runningEntry, 0, 4243, 98766);
writeJobsLedger(ledgerPath, reloadLedger);

const diskEntries = readJobsLedger(ledgerPath).entries;
const settledLedgerSnapshot = ledgerEntryToDetachedSnapshot(diskEntries.find((candidate) => candidate.id === "job-41"));
const runningLedgerSnapshot = ledgerEntryToDetachedSnapshot(diskEntries.find((candidate) => candidate.id === "job-42"));

// The live-dispatched twins, the exact shape publishDetachedJobSnapshot
// publishes: display fields plus the streaming fields (lastActivity,
// usage, result) a live job's nodes accumulate and a ledger
// reconstruction deliberately omits (transitions-only persistence).
const settledLiveSnapshot = {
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
		{ agent: "reviewer", status: "done", startedAt: 90_500, finishedAt: 122_000, cwd: "/repo", model: "claude-opus-4-6", thinkingLevel: "high", result: { exitCode: 0 } },
	],
};
const runningLiveSnapshot = {
	id: "job-42",
	mode: "single",
	status: "running",
	agentNames: ["worker"],
	taskPreview: "still running after the reload",
	startedAt: 90_000,
	agents: [{ agent: "worker", status: "running", startedAt: 90_000, cwd: "/repo", model: "claude-opus-4-6", thinkingLevel: "high", lastActivity: "mid-run streamed update" }],
};

const settledLedgerView = buildStripTasks(createDispatchRegistry(), [settledLedgerSnapshot], 200_000)[0];
const settledLiveView = buildStripTasks(createDispatchRegistry(), [settledLiveSnapshot], 200_000)[0];
assert.deepEqual(settledLedgerView, settledLiveView, "the settled re-adopted job renders the identical StripTaskView as the live dispatch");
assert.deepEqual(
	renderStripLines([settledLedgerView], { hint: "hint" }),
	renderStripLines([settledLiveView], { hint: "hint" }),
	"the settled re-adopted job's rendered strip lines are identical",
);
assert.equal(settledLedgerView.label, "EXT-41", "the re-adopted label resolves through the same summary chain");
assert.equal(settledLedgerView.live, false);
assert.equal(settledLedgerView.glyph, "done");
assert.equal(settledLedgerView.settledAt, 122_000);
assert.equal(settledLedgerView.entries[0].thinkingLevel, "high", "the agent chip carries the thinking level recorded in the ledger");
assert.equal(settledLedgerView.entries[0].durationText, "10s", "the child completion file's finish time ends the started slot's duration");

const runningLedgerView = buildStripTasks(createDispatchRegistry(), [runningLedgerSnapshot], 200_000)[0];
const runningLiveView = buildStripTasks(createDispatchRegistry(), [runningLiveSnapshot], 200_000)[0];
assert.deepEqual(runningLedgerView, runningLiveView, "the running re-adopted job renders the identical StripTaskView as the live dispatch");
assert.equal(runningLedgerView.live, true);
assert.equal(runningLedgerView.glyph, "running");
assert.equal(runningLedgerView.settledAt, null);

// The settle transition through the disk seam the watcher consumes: the
// ledger entry settles, the rewrite persists it, the re-read reconstructs
// the final snapshot, and the re-render matches the live dispatch's own
// settle publication.
recordLedgerSettle(runningEntry, { status: "done", source: "parent", resultSummary: "job-42 done: 1/1 agents completed", settledAt: 150_000 });
writeJobsLedger(ledgerPath, reloadLedger);
const settledAfterReloadSnapshot = ledgerEntryToDetachedSnapshot(readJobsLedger(ledgerPath).entries.find((candidate) => candidate.id === "job-42"));
const settledAfterReloadView = buildStripTasks(createDispatchRegistry(), [settledAfterReloadSnapshot], 200_000)[0];
const liveAfterSettleSnapshot = {
	...runningLiveSnapshot,
	status: "done",
	finishedAt: 150_000,
	agents: [{ ...runningLiveSnapshot.agents[0], status: "done", finishedAt: 150_000 }],
};
const liveAfterSettleView = buildStripTasks(createDispatchRegistry(), [liveAfterSettleSnapshot], 200_000)[0];
assert.deepEqual(settledAfterReloadView, liveAfterSettleView, "the watcher's settle re-render matches the live dispatch's settle publication");
assert.equal(settledAfterReloadView.settledAt, 150_000);
assert.equal(settledAfterReloadView.entries[0].durationText, "1m", "the settle cascade ends the still-running slot at the job's settle time");

console.log("periscope-strip-render: all assertions passed");
