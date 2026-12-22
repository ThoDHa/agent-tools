#!/usr/bin/env node
/**
 * Unit suite for the session jobs ledger (extensions/subagent/jobs-ledger.ts).
 * Plain node, no test framework:
 *
 *   node tests/subagent-jobs-ledger.test.mjs
 *
 * Covers the durable seam EXT-41 builds the reload-survivable job
 * tracking on: the ledger schema (entries carrying the
 * DetachedJobSnapshot identity fields plus per-slot pids, cwd, model,
 * thinkingLevel, and the child completion-file path, a settle record
 * with the result-summary payload, a collected flag, and the session
 * identity stamp), the sidecar path derivation from the session file
 * (`<sessionfile>.jobs.json`, undefined for the --no-session case),
 * the three transition writes (creation, slot start, settle with the
 * running-slot cascade mirroring detachedAgentNodes), the atomic write
 * (temp file + rename, no temp residue, overwrite in place, parent
 * directory created), the tolerant read (missing, corrupt, truncated,
 * empty, and wrong-shape files read as absent; unknown fields ride
 * along; entries with malformed recognized fields drop while valid
 * siblings survive), prune-on-collection (only finalized-and-collected
 * entries leave, the ledger stays bounded across simulated reloads),
 * the injectable liveness classifier (live slots re-adopt, dead slots
 * finalize, never-started slots produce no ghost row, settled entries
 * settle by their record), the ledger-entry -> DetachedJobSnapshot
 * reconstruction the re-adoption path consumes, the spawn-pid
 * recording onto started slot nodes (recordLedgerPid), and the
 * cross-instance convergence surface (mergeJobsLedgerState): the
 * field-wise union a same-identity writer runs against the on-disk
 * state before its atomic write, so a stale writer clobbers neither a
 * sibling's entries, settle records, nor collected flags, and a
 * sidecar naming a foreign session identity is replaced rather than
 * merged.
 */

import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	absorbChildCompletions,
	appendLedgerEntry,
	classifyLedgerEntries,
	classifyLedgerEntry,
	completionFilePathFor,
	createJobsLedger,
	defaultLivenessChecker,
	deriveJobsLedgerPath,
	isJobsLedgerFamilyFilename,
	JOBS_LEDGER_FILE_SUFFIX,
	JOBS_LEDGER_VERSION,
	ledgerEntryToDetachedSnapshot,
	mergeJobsLedgerState,
	pruneCollectedEntries,
	readChildCompletionFile,
	readJobsLedger,
	readProcessStartTime,
	recordLedgerPid,
	recordLedgerSettle,
	recordLedgerSlotStart,
	settleBoundExceeded,
	writeJobsLedger,
} from "../extensions/subagent/jobs-ledger.ts";

const NOW = 1_000_000;
const SESSION_FILE = join(mkdtempSync(join(tmpdir(), "jobs-ledger-session-")), "session.jsonl");

// --- deriveJobsLedgerPath: sidecar beside the session file ---

assert.equal(
	deriveJobsLedgerPath("/home/user/.pi/agent/sessions/--home-u-proj--/abc123.jsonl"),
	"/home/user/.pi/agent/sessions/--home-u-proj--/abc123.jsonl.jobs.json",
	"the ledger is a sidecar beside the session file",
);
assert.ok(
	deriveJobsLedgerPath("/sessions/abc.jsonl").endsWith(JOBS_LEDGER_FILE_SUFFIX),
	"the suffix constant matches the derivation",
);
assert.equal(deriveJobsLedgerPath(undefined), undefined, "a --no-session run has no ledger path");
assert.equal(deriveJobsLedgerPath(""), undefined, "an empty session file has no ledger path");

// --- createJobsLedger + appendLedgerEntry: the creation transition ---

const ledger = createJobsLedger(SESSION_FILE);
assert.equal(ledger.version, JOBS_LEDGER_VERSION);
assert.equal(ledger.sessionFile, SESSION_FILE);
assert.deepEqual(ledger.entries, []);

const job = appendLedgerEntry(ledger, {
	id: "job-1",
	mode: "parallel",
	agentNames: ["worker", "scout"],
	taskPreview: "map the auth module\nand the fence",
	sessionFile: SESSION_FILE,
	startedAt: NOW,
});
assert.equal(job.id, "job-1");
assert.equal(job.mode, "parallel");
assert.equal(job.status, "running");
assert.deepEqual(job.agentNames, ["worker", "scout"]);
assert.equal(job.taskPreview, "map the auth module\nand the fence");
assert.equal(job.startedAt, NOW);
assert.equal(job.sessionFile, SESSION_FILE, "every entry carries the session identity stamp");
assert.deepEqual(job.slots, [], "a creation transition starts with no slots");
assert.equal(job.collected, false);
assert.equal(job.settle, undefined, "an unsettled entry carries no settle record");

assert.throws(
	() => appendLedgerEntry(ledger, { id: "job-1", mode: "single", agentNames: ["x"], taskPreview: "t", sessionFile: SESSION_FILE }),
	/duplicate job id/,
	"a duplicate job id is a wiring defect and throws",
);

const defaults = appendLedgerEntry(ledger, {
	id: "job-2",
	mode: "single",
	agentNames: ["solo"],
	taskPreview: "solo run",
	sessionFile: SESSION_FILE,
});
assert.equal(typeof defaults.startedAt, "number", "startedAt defaults to now");

// --- recordLedgerSlotStart: the slot-start transition ---

const slot = recordLedgerSlotStart(job, {
	slot: 0,
	agent: "worker",
	pid: 4242,
	cwd: "/repo",
	model: "claude-opus-4-6",
	thinkingLevel: "high",
	resultFile: "/tmp/jobs/job-1-slot0.json",
	at: NOW + 10,
});
assert.equal(slot.slot, 0);
assert.equal(slot.agent, "worker");
assert.equal(slot.pid, 4242, "the child pid is recorded at spawn");
assert.equal(slot.cwd, "/repo");
assert.equal(slot.model, "claude-opus-4-6");
assert.equal(slot.thinkingLevel, "high");
assert.equal(slot.resultFile, "/tmp/jobs/job-1-slot0.json", "the child completion-file path rides the slot");
assert.equal(slot.status, "running");
assert.equal(slot.startedAt, NOW + 10);
assert.equal(slot.finishedAt, undefined);
assert.equal(slot.step, undefined, "parallel slots carry no chain step");
assert.equal(slot.exitCode, undefined);
assert.equal(slot.stopReason, undefined);

const chainSlot = recordLedgerSlotStart(job, {
	slot: 1,
	agent: "scout",
	step: 2,
	pid: 4243,
	at: NOW + 20,
});
assert.equal(chainSlot.step, 2, "chain slots carry the 1-based step");
assert.equal(chainSlot.cwd, undefined, "absent optional fields leave no keys");

assert.equal(
	recordLedgerSlotStart(job, { slot: 0, agent: "worker", pid: 4242 }),
	slot,
	"a repeated slot start returns the existing node (startSlot's idempotence)",
);
assert.equal(job.slots.length, 2, "an upsert does not duplicate slot nodes");

// --- recordLedgerSettle: the settle transition ---

recordLedgerSettle(job, {
	status: "done",
	source: "parent",
	resultSummary: "### [worker] completed\n\nok",
	settledAt: NOW + 100,
});
assert.equal(job.settle?.status, "done");
assert.equal(job.settle?.settledAt, NOW + 100);
assert.equal(job.settle?.source, "parent");
assert.equal(job.settle?.resultSummary, "### [worker] completed\n\nok");
assert.equal(job.settle?.error, undefined);
assert.equal(job.status, "done");
assert.equal(job.finishedAt, NOW + 100);
assert.equal(job.slots[0].status, "done", "a settled job's still-running slots cascade to the outcome");
assert.equal(job.slots[0].finishedAt, NOW + 100);
assert.equal(job.slots[1].status, "done");

recordLedgerSettle(job, {
	status: "failed",
	source: "parent",
	resultSummary: "late write",
	settledAt: NOW + 200,
});
assert.equal(job.settle?.settledAt, NOW + 100, "settle is idempotent: exactly-once per entry");
assert.equal(job.status, "done", "the idempotent settle keeps the recorded outcome");

assert.throws(
	() => recordLedgerSlotStart(job, { slot: 9, agent: "late", pid: 1 }),
	/settled/,
	"a slot start after settle throws: recording one would resurrect a finalized job",
);

const failed = appendLedgerEntry(ledger, {
	id: "job-3",
	mode: "chain",
	agentNames: ["solo"],
	taskPreview: "chain run",
	sessionFile: SESSION_FILE,
	startedAt: NOW + 30,
});
const exitedSlot = recordLedgerSlotStart(failed, { slot: 0, agent: "solo", pid: 4244, at: NOW + 31 });
exitedSlot.status = "done";
exitedSlot.finishedAt = NOW + 40;
exitedSlot.exitCode = 1;
exitedSlot.stopReason = "timeout";
const brokeSlot = recordLedgerSlotStart(failed, { slot: 1, agent: "solo", pid: 4245, at: NOW + 41 });
recordLedgerSettle(failed, {
	status: "failed",
	source: "child",
	resultSummary: "### [solo] failed (timeout)\n\nno output",
	error: "child exited 1",
	settledAt: NOW + 50,
});
assert.equal(failed.settle?.source, "child", "child-written settles carry the child source");
assert.equal(failed.settle?.error, "child exited 1");
assert.equal(failed.status, "failed");
assert.equal(exitedSlot.status, "done", "a slot with its own recorded outcome keeps it through the cascade");
assert.equal(exitedSlot.finishedAt, NOW + 40, "the cascade does not clobber a slot's own finish time");
assert.equal(exitedSlot.exitCode, 1, "child settle fields ride the slot");
assert.equal(exitedSlot.stopReason, "timeout");
assert.equal(brokeSlot.status, "failed", "a still-running slot cascades to the job's failed outcome");
assert.equal(brokeSlot.finishedAt, NOW + 50, "the cascade stamps the settle time onto running slots");

// --- round-trip: what the writer serializes, the reader reconstructs ---

const ledgerDir = mkdtempSync(join(tmpdir(), "jobs-ledger-files-"));
const ledgerPath = join(ledgerDir, "session.jsonl.jobs.json");

writeJobsLedger(ledgerPath, ledger);
const readBack = readJobsLedger(ledgerPath);
assert.ok(readBack, "a written ledger reads back");
assert.deepEqual(readBack, ledger, "the reader reconstructs exactly what the writer serialized");
assert.equal(readBack.version, JOBS_LEDGER_VERSION);
assert.equal(readBack.sessionFile, SESSION_FILE);

const residue = readdirSync(ledgerDir).filter((name) => name.endsWith(".tmp"));
assert.deepEqual(residue, [], "an atomic write leaves no temp files behind");

writeJobsLedger(ledgerPath, ledger);
assert.deepEqual(readJobsLedger(ledgerPath), ledger, "a rewrite replaces the file in place");

const nestedPath = join(ledgerDir, "nested", "dir", "session.jsonl.jobs.json");
writeJobsLedger(nestedPath, createJobsLedger(SESSION_FILE));
assert.ok(existsSync(nestedPath), "the writer creates a missing parent directory");

const emptyLedgerPath = join(ledgerDir, "empty.jobs.json");
writeJobsLedger(emptyLedgerPath, createJobsLedger(SESSION_FILE));
assert.deepEqual(readJobsLedger(emptyLedgerPath), createJobsLedger(SESSION_FILE), "an empty ledger round-trips");

// --- prune-on-collection: finalized entries leave, the ledger stays bounded ---

const prunable = createJobsLedger(SESSION_FILE);
const liveJob = appendLedgerEntry(prunable, {
	id: "job-1",
	mode: "single",
	agentNames: ["a"],
	taskPreview: "t",
	sessionFile: SESSION_FILE,
	startedAt: NOW,
});
recordLedgerSlotStart(liveJob, { slot: 0, agent: "a", pid: 101, at: NOW });
const settledUncollected = appendLedgerEntry(prunable, {
	id: "job-2",
	mode: "single",
	agentNames: ["b"],
	taskPreview: "t",
	sessionFile: SESSION_FILE,
	startedAt: NOW,
});
recordLedgerSettle(settledUncollected, { status: "done", source: "parent", resultSummary: "r", settledAt: NOW + 1 });
const settledCollected = appendLedgerEntry(prunable, {
	id: "job-3",
	mode: "single",
	agentNames: ["c"],
	taskPreview: "t",
	sessionFile: SESSION_FILE,
	startedAt: NOW,
});
recordLedgerSettle(settledCollected, { status: "done", source: "parent", resultSummary: "r", settledAt: NOW + 2 });
settledCollected.collected = true;
const collectedButUnsettled = appendLedgerEntry(prunable, {
	id: "job-4",
	mode: "single",
	agentNames: ["d"],
	taskPreview: "t",
	sessionFile: SESSION_FILE,
	startedAt: NOW,
});
collectedButUnsettled.collected = true;

const pruned = pruneCollectedEntries(prunable);
assert.deepEqual(
	pruned.map((entry) => entry.id),
	["job-3"],
	"only finalized-and-collected entries prune",
);
assert.deepEqual(
	prunable.entries.map((entry) => entry.id),
	["job-1", "job-2", "job-4"],
	"live, settled-uncollected, and collected-but-unsettled entries stay",
);

const prunablePath = join(ledgerDir, "prunable.jobs.json");
for (let cycle = 0; cycle < 3; cycle++) {
	writeJobsLedger(prunablePath, prunable);
	const reloaded = readJobsLedger(prunablePath);
	assert.ok(reloaded);
	pruneCollectedEntries(reloaded);
	assert.equal(reloaded.entries.length, 3, `reload cycle ${cycle} accumulates nothing`);
}

// --- liveness classification: live re-adopts, dead finalizes, no ghost rows ---

const aliveMap = new Map([
	[4242, true],
	[4243, false],
	[4244, false],
]);
const isAlive = (pid) => aliveMap.get(pid) === true;

const adoptLedger = createJobsLedger(SESSION_FILE);
const adoptJob = appendLedgerEntry(adoptLedger, {
	id: "job-live",
	mode: "parallel",
	agentNames: ["worker", "scout"],
	taskPreview: "t",
	sessionFile: SESSION_FILE,
	startedAt: NOW,
});
recordLedgerSlotStart(adoptJob, { slot: 0, agent: "worker", pid: 4242, at: NOW });
recordLedgerSlotStart(adoptJob, { slot: 1, agent: "scout", pid: 4243, at: NOW });
const live = classifyLedgerEntry(adoptJob, isAlive);
assert.equal(live.klass, "live", "an entry with any alive slot pid re-adopts");
assert.deepEqual(live.liveSlots, [0], "the live slot breakdown names the alive pid's slot");
assert.deepEqual(live.deadSlots, [1], "dead slots alongside a live pid report through the breakdown");
assert.deepEqual(live.unstartedSlots, []);
assert.equal(live.entry, adoptJob, "the classification carries its entry");

const deadJob = appendLedgerEntry(createJobsLedger(SESSION_FILE), {
	id: "job-9",
	mode: "parallel",
	agentNames: ["x", "y"],
	taskPreview: "t",
	sessionFile: SESSION_FILE,
	startedAt: NOW,
});
recordLedgerSlotStart(deadJob, { slot: 0, agent: "x", pid: 4243, at: NOW });
recordLedgerSlotStart(deadJob, { slot: 1, agent: "y", pid: 4244, at: NOW });
const dead = classifyLedgerEntry(deadJob, isAlive);
assert.equal(dead.klass, "dead", "an entry whose pids are all dead finalizes");
assert.deepEqual(dead.deadSlots, [0, 1]);

const ghostJob = appendLedgerEntry(createJobsLedger(SESSION_FILE), {
	id: "job-10",
	mode: "chain",
	agentNames: ["x", "y"],
	taskPreview: "t",
	sessionFile: SESSION_FILE,
	startedAt: NOW,
});
recordLedgerSlotStart(ghostJob, { slot: 0, agent: "x", pid: 4243, at: NOW });
recordLedgerSlotStart(ghostJob, { slot: 1, agent: "y", at: NOW });
const ghost = classifyLedgerEntry(ghostJob, isAlive);
assert.equal(ghost.klass, "dead", "no alive pid means nothing drives the job after restart");
assert.deepEqual(ghost.deadSlots, [0]);
assert.deepEqual(
	ghost.unstartedSlots,
	[1],
	"a slot whose process never started reports unstarted, not running",
);

const bareJob = createJobsLedger(SESSION_FILE);
appendLedgerEntry(bareJob, { id: "job-11", mode: "single", agentNames: ["x"], taskPreview: "t", sessionFile: SESSION_FILE, startedAt: NOW });
const bare = classifyLedgerEntry(bareJob.entries[0], isAlive);
assert.equal(bare.klass, "dead", "a job that never started a slot classifies dead");
assert.deepEqual(bare.liveSlots, []);
assert.deepEqual(bare.deadSlots, []);
assert.deepEqual(bare.unstartedSlots, [], "a slot-less entry has no slot rows at all");

const settledClass = classifyLedgerEntry(job, () => true);
assert.equal(settledClass.klass, "settled", "a settle record classifies the entry settled regardless of pids");

const classified = classifyLedgerEntries(
	(() => {
		const multi = createJobsLedger(SESSION_FILE);
		multi.entries.push(adoptJob, deadJob, ghostJob, job);
		return multi;
	})(),
	isAlive,
);
assert.deepEqual(
	classified.map((entry) => entry.klass),
	["live", "dead", "dead", "settled"],
	"classifyLedgerEntries maps the ledger in order",
);

assert.equal(defaultLivenessChecker(process.pid), true, "the production checker treats a live pid as alive");
assert.equal(defaultLivenessChecker(4194305), false, "the production checker treats an impossible pid as dead");
assert.equal(defaultLivenessChecker(0), false, "pid 0 names the process group, not a process: dead");
assert.equal(defaultLivenessChecker(-3), false, "negative pids name no child process: dead");

// --- settleBoundExceeded: the watcher's never-settle bound predicate ---

// The pid-reuse mitigation's second half: a re-adopted job that never
// settles must fall to dead-entry finalization even when a recycled pid
// still probes alive. The bound is the dispatch hard timeout the live flow
// already enforces, so the predicate is pure and the bound choice stays
// at the watcher call site.
const boundJob = appendLedgerEntry(createJobsLedger(SESSION_FILE), {
	id: "job-bound",
	mode: "single",
	agentNames: ["x"],
	taskPreview: "t",
	sessionFile: SESSION_FILE,
	startedAt: NOW,
});
assert.equal(settleBoundExceeded(boundJob, NOW + 500, 60_000), false, "an unsettled entry within the bound is not exceeded");
assert.equal(settleBoundExceeded(boundJob, NOW + 60_001, 60_000), true, "an unsettled entry past the bound is exceeded");
assert.equal(settleBoundExceeded(boundJob, NOW + 60_000, 60_000), false, "the bound is inclusive: a run lasting exactly the bound is not exceeded");
recordLedgerSettle(boundJob, { status: "done", source: "parent", resultSummary: "s", settledAt: NOW + 70_000 });
assert.equal(settleBoundExceeded(boundJob, NOW + 80_000, 60_000), false, "a settled entry never exceeds the bound whatever its age");

// --- readChildCompletionFile: the production completion-file reader ---

// The crash-safety contract at session start: a completion file that does
// not yield a usable payload reads as null (the slot stays running and the
// entry classifies by pid liveness) instead of crashing the read.
const completionsDir = mkdtempSync(join(tmpdir(), "jobs-ledger-completions-"));
const completionPath = (name) => join(completionsDir, name);
assert.deepEqual(readChildCompletionFile(completionPath("missing.json")), null, "a missing completion file reads as null");
writeFileSync(completionPath("corrupt.json"), "{not json", "utf8");
assert.deepEqual(readChildCompletionFile(completionPath("corrupt.json")), null, "an unparseable completion file reads as null");
writeFileSync(completionPath("array.json"), "[]", "utf8");
assert.deepEqual(readChildCompletionFile(completionPath("array.json")), null, "a non-object completion file reads as null");
writeFileSync(completionPath("no-exit.json"), JSON.stringify({ stopReason: "end" }), "utf8");
assert.deepEqual(readChildCompletionFile(completionPath("no-exit.json")), null, "a completion file without an exit code reads as null");
writeFileSync(completionPath("string-exit.json"), JSON.stringify({ exitCode: "0" }), "utf8");
assert.deepEqual(readChildCompletionFile(completionPath("string-exit.json")), null, "a non-number exit code reads as null");
writeFileSync(
	completionPath("full.json"),
	JSON.stringify({ exitCode: 0, stopReason: "end", finishedAt: NOW }),
	"utf8",
);
assert.deepEqual(
	readChildCompletionFile(completionPath("full.json")),
	{ exitCode: 0, stopReason: "end", finishedAt: NOW },
	"a well-formed completion file parses all three fields",
);
writeFileSync(completionPath("minimal.json"), JSON.stringify({ exitCode: 7 }), "utf8");
assert.deepEqual(
	readChildCompletionFile(completionPath("minimal.json")),
	{ exitCode: 7 },
	"a minimal completion file parses to just its exit code",
);
writeFileSync(
	completionPath("loose.json"),
	JSON.stringify({ exitCode: 1, stopReason: 42, finishedAt: "now" }),
	"utf8",
);
assert.deepEqual(
	readChildCompletionFile(completionPath("loose.json")),
	{ exitCode: 1 },
	"wrong-typed optional fields are dropped and the exit code survives",
);
writeFileSync(
	completionPath("identified.json"),
	JSON.stringify({ exitCode: 0, stopReason: "end", finishedAt: NOW, pid: 4243, procStartTime: 98765 }),
	"utf8",
);
assert.deepEqual(
	readChildCompletionFile(completionPath("identified.json")),
	{ exitCode: 0, stopReason: "end", finishedAt: NOW, pid: 4243, procStartTime: 98765 },
	"the writing child's identity fields ride the payload when well-typed",
);
writeFileSync(completionPath("string-pid.json"), JSON.stringify({ exitCode: 0, pid: "4243" }), "utf8");
assert.deepEqual(
	readChildCompletionFile(completionPath("string-pid.json")),
	{ exitCode: 0 },
	"a wrong-typed identity field drops like every optional field",
);

// --- ledgerEntryToDetachedSnapshot: the re-adoption reconstruction ---

const snapshot = ledgerEntryToDetachedSnapshot(job);
assert.deepEqual(snapshot, {
	id: "job-1",
	mode: "parallel",
	status: "done",
	agentNames: ["worker", "scout"],
	taskPreview: "map the auth module\nand the fence",
	startedAt: NOW,
	finishedAt: NOW + 100,
	agents: [
		{
			agent: "worker",
			status: "done",
			startedAt: NOW + 10,
			finishedAt: NOW + 100,
			cwd: "/repo",
			model: "claude-opus-4-6",
			thinkingLevel: "high",
		},
		{
			agent: "scout",
			step: 2,
			status: "done",
			startedAt: NOW + 20,
			finishedAt: NOW + 100,
		},
	],
}, "the reconstruction mirrors the DetachedJobSnapshot shape the strip renders");

const freshSnapshot = ledgerEntryToDetachedSnapshot(
	(() => {
		const fresh = createJobsLedger(SESSION_FILE);
		const entry = appendLedgerEntry(fresh, {
			id: "job-12",
			mode: "single",
			agentNames: ["x"],
			taskPreview: "t",
			sessionFile: SESSION_FILE,
			startedAt: NOW,
		});
		return entry;
	})(),
);
assert.deepEqual(freshSnapshot.agents, [], "a job with no started slots reconstructs an empty agents array");
assert.equal(freshSnapshot.finishedAt, undefined, "a running job reconstructs without finishedAt");

// --- tolerant read: degradation, never a crash ---

const tolerantDir = mkdtempSync(join(tmpdir(), "jobs-ledger-tolerant-"));
const readCase = (name, content) => {
	const path = join(tolerantDir, `${name}.jobs.json`);
	if (content !== null) writeFileSync(path, content, "utf8");
	const result = readJobsLedger(path);
	assert.equal(result, null, `${name} reads as absent`);
};

readCase("missing", null);
readCase("corrupt", "not json at all {{{");
readCase("truncated", '{"version":1,"sessionFile":"/s.jsonl","entries":[{"id":"job-1"');
readCase("empty-file", "");
readCase("array-envelope", "[]");
readCase("null-envelope", "null");
readCase("entries-not-array", '{"version":1,"sessionFile":"/s.jsonl","entries":"nope"}');

const tolerantPath = join(tolerantDir, "unknown-fields.jobs.json");
writeFileSync(
	tolerantPath,
	JSON.stringify({
		version: 2,
		sessionFile: SESSION_FILE,
		futureEnvelopeField: { experimental: true },
		entries: [
			{
				id: "job-future",
				mode: "single",
				status: "running",
				agentNames: ["x"],
				taskPreview: "t",
				startedAt: NOW,
				sessionFile: SESSION_FILE,
				collected: false,
				futureEntryField: 42,
				slots: [
					{
						slot: 0,
						agent: "x",
						status: "running",
						startedAt: NOW,
						pid: 4242,
						futureSlotField: "kept",
					},
				],
			},
		],
	}),
	"utf8",
);
const future = readJobsLedger(tolerantPath);
assert.ok(future, "an unknown-field future schema still reads");
assert.equal(future.version, 2, "the envelope version rides through");
assert.equal(future.entries.length, 1, "the recognizable entry survives");
assert.equal(future.entries[0].id, "job-future", "recognized entry fields normalize through the read");
assert.equal(future.entries[0].slots.length, 1);
assert.equal(future.entries[0].slots[0].pid, 4242, "recognized slot fields normalize through the read");
assert.equal(future.entries[0].settle, undefined, "an absent settle stays absent on a foreign entry");

const mixedPath = join(tolerantDir, "mixed.jobs.json");
writeFileSync(
	mixedPath,
	JSON.stringify({
		version: 1,
		sessionFile: SESSION_FILE,
		entries: [
			{
				id: "job-good",
				mode: "single",
				status: "running",
				agentNames: ["x"],
				taskPreview: "t",
				startedAt: NOW,
				sessionFile: SESSION_FILE,
				collected: false,
				slots: [],
			},
			{
				id: "job-bad-mode",
				mode: "burst",
				status: "running",
				agentNames: ["x"],
				taskPreview: "t",
				startedAt: NOW,
				sessionFile: SESSION_FILE,
				collected: false,
				slots: [],
			},
			{
				id: "job-bad-slot",
				mode: "single",
				status: "running",
				agentNames: ["x"],
				taskPreview: "t",
				startedAt: NOW,
				sessionFile: SESSION_FILE,
				collected: false,
				slots: [{ slot: "zero", agent: "x", status: "running", startedAt: NOW }],
			},
			{
				id: "job-bad-settle",
				mode: "single",
				status: "done",
				agentNames: ["x"],
				taskPreview: "t",
				startedAt: NOW,
				sessionFile: SESSION_FILE,
				collected: true,
				slots: [],
				settle: { status: "done", source: "psychic", resultSummary: "r", settledAt: NOW },
			},
			"not an entry",
		],
	}),
	"utf8",
);
const mixed = readJobsLedger(mixedPath);
assert.ok(mixed);
assert.deepEqual(
	mixed.entries.map((entry) => entry.id),
	["job-good"],
	"entries with malformed recognized fields drop while valid siblings survive",
);

// --- recordLedgerPid: the spawn fact lands on the started slot node ---

const pidLedger = createJobsLedger(SESSION_FILE);
const pidEntry = appendLedgerEntry(pidLedger, {
	id: "job-pid",
	mode: "single",
	agentNames: ["w"],
	taskPreview: "t",
	sessionFile: SESSION_FILE,
});
assert.throws(
	() => recordLedgerPid(pidEntry, 0, 4242),
	/no started slot/,
	"a pid for a slot that never started is a wiring defect and throws",
);
recordLedgerSlotStart(pidEntry, { slot: 0, agent: "w", at: NOW });
recordLedgerPid(pidEntry, 0, 4242);
assert.equal(pidEntry.slots[0].pid, 4242, "the child pid lands on the ledger slot node at spawn");
recordLedgerPid(pidEntry, 0, 4243);
assert.equal(pidEntry.slots[0].pid, 4243, "re-recording a pid overwrites in place, not duplicates");

// --- mergeJobsLedgerState: the cross-instance convergence surface ---

// Sibling-only entries survive both directions.
const diskSide = createJobsLedger(SESSION_FILE);
const diskSibling = appendLedgerEntry(diskSide, {
	id: "job-sibling",
	mode: "parallel",
	agentNames: ["s1", "s2"],
	taskPreview: "sibling task",
	sessionFile: SESSION_FILE,
});
recordLedgerSlotStart(diskSibling, { slot: 0, agent: "s1", pid: 111, at: NOW });
recordLedgerSettle(diskSibling, {
	status: "done",
	source: "parent",
	resultSummary: "sibling result",
	settledAt: NOW + 10,
});
diskSibling.collected = true;
const memorySide = createJobsLedger(SESSION_FILE);
const memoryOwn = appendLedgerEntry(memorySide, {
	id: "job-own",
	mode: "single",
	agentNames: ["o"],
	taskPreview: "own task",
	sessionFile: SESSION_FILE,
	startedAt: NOW + 20,
});
recordLedgerSlotStart(memoryOwn, { slot: 0, agent: "o", pid: 222, at: NOW + 21 });
const merged = mergeJobsLedgerState(diskSide, memorySide);
assert.equal(merged.version, JOBS_LEDGER_VERSION, "the merged envelope carries the writer's schema version");
assert.equal(merged.sessionFile, SESSION_FILE, "the merged envelope carries the writer's session identity");
assert.deepEqual(
	merged.entries.map((entry) => entry.id),
	["job-sibling", "job-own"],
	"the merge keeps the disk-only sibling entry and appends the memory-only entry",
);
assert.equal(merged.entries[0].settle?.resultSummary, "sibling result", "the sibling's settle record rides through untouched");
assert.equal(merged.entries[0].slots[0].pid, 111, "the sibling's slot pid rides through untouched");

// The reload race: memory holds the entry stale-running while the disk
// copy already settled (the old instance wrote the settle after the new
// instance re-adopted); the merge must not regress the settle.
const staleMemory = createJobsLedger(SESSION_FILE);
const staleEntry = appendLedgerEntry(staleMemory, {
	id: "job-sibling",
	mode: "parallel",
	agentNames: ["s1", "s2"],
	taskPreview: "sibling task",
	sessionFile: SESSION_FILE,
	startedAt: NOW,
});
recordLedgerSlotStart(staleEntry, { slot: 0, agent: "s1", at: NOW });
const converged = mergeJobsLedgerState(diskSide, staleMemory);
const convergedSibling = converged.entries.find((entry) => entry.id === "job-sibling");
assert.ok(convergedSibling);
assert.equal(convergedSibling.settle?.resultSummary, "sibling result", "a stale-running memory copy never regresses the disk settle record");
assert.equal(convergedSibling.status, "done", "the terminal disk status wins over the stale running status");
assert.equal(convergedSibling.slots[0].pid, 111, "the disk slot's pid survives a memory copy that lacks it");
assert.equal(convergedSibling.collected, true, "collected merges as a union, not a clobber");

// Memory terminal beats disk running (the fresher writer wins when it
// observed the settle the disk has not seen).
const freshMemory = createJobsLedger(SESSION_FILE);
const freshEntry = appendLedgerEntry(freshMemory, {
	id: "job-own",
	mode: "single",
	agentNames: ["o"],
	taskPreview: "own task",
	sessionFile: SESSION_FILE,
});
recordLedgerSlotStart(freshEntry, { slot: 0, agent: "o", pid: 222, at: NOW });
recordLedgerSettle(freshEntry, {
	status: "failed",
	source: "parent",
	resultSummary: "fresh failure",
	settledAt: NOW + 30,
	error: "boom",
});
const diskStale = createJobsLedger(SESSION_FILE);
const diskStaleEntry = appendLedgerEntry(diskStale, {
	id: "job-own",
	mode: "single",
	agentNames: ["o"],
	taskPreview: "own task",
	sessionFile: SESSION_FILE,
});
recordLedgerSlotStart(diskStaleEntry, { slot: 0, agent: "o", pid: 222, at: NOW });
const advanced = mergeJobsLedgerState(diskStale, freshMemory);
const advancedOwn = advanced.entries.find((entry) => entry.id === "job-own");
assert.ok(advancedOwn);
assert.equal(advancedOwn.settle?.resultSummary, "fresh failure", "a fresh memory settle beats a stale running disk copy");
assert.equal(advancedOwn.settle?.error, "boom", "the settle error field rides through the merge");

// A foreign envelope is residue, not a sibling: the writer replaces it.
const foreign = createJobsLedger("/elsewhere/session.jsonl");
appendLedgerEntry(foreign, { id: "job-foreign", mode: "single", agentNames: ["f"], taskPreview: "f", sessionFile: "/elsewhere/session.jsonl" });
const replaced = mergeJobsLedgerState(foreign, memorySide);
assert.deepEqual(
	replaced.entries.map((entry) => entry.id),
	["job-own"],
	"a sidecar naming a different session identity is replaced, not merged",
);

// Merge + write + read roundtrip: convergence survives the file boundary.
const convergePath = `${SESSION_FILE}.converge.json`;
writeJobsLedger(convergePath, diskSide);
writeJobsLedger(convergePath, mergeJobsLedgerState(readJobsLedger(convergePath) ?? diskSide, staleMemory));
const convergedFromDisk = readJobsLedger(convergePath);
assert.ok(convergedFromDisk);
const roundTrippedSibling = convergedFromDisk.entries.find((entry) => entry.id === "job-sibling");
assert.ok(roundTrippedSibling);
assert.ok(roundTrippedSibling.settle, "the sibling's settle record survives a stale writer's merge-write against the file");
assert.equal(roundTrippedSibling.slots[0].pid, 111, "the sibling's pid survives the merge-write roundtrip");

// --- absorbChildCompletions: consume-before-classify for restart-completed children ---

// A restart-completed child leaves the exact shape classification misroutes:
// dead pid, a completion file on the slot's resultFile, no settle record.
// The absorb step consumes the files into slot terminal states before
// classify runs, so the entry routes to the settled class and delivers
// instead of being finalized as dead.
const absorbDir = join(ledgerDir, "absorb");
mkdirSync(absorbDir, { recursive: true });

function absorbFixture(id, slots) {
	const ledger = createJobsLedger(SESSION_FILE);
	const entry = appendLedgerEntry(ledger, {
		id,
		mode: slots.length > 1 ? "parallel" : "single",
		agentNames: slots.map((slot) => slot.agent),
		taskPreview: "absorb fixture",
		sessionFile: SESSION_FILE,
		startedAt: NOW,
	});
	for (const slot of slots) recordLedgerSlotStart(entry, { at: NOW, ...slot });
	return entry;
}

const doneFilePath = join(absorbDir, "done-child.json");
writeFileSync(doneFilePath, JSON.stringify({ exitCode: 0, stopReason: "end", finishedAt: NOW + 50, pid: 4243 }), "utf8");
const absorbedDone = absorbFixture("job-absorb-done", [{ slot: 0, agent: "worker", pid: 4243, resultFile: doneFilePath }]);
absorbChildCompletions(absorbedDone, (resultFile) => {
	try {
		return JSON.parse(readFileSync(resultFile, "utf8"));
	} catch {
		return null;
	}
});
assert.equal(absorbedDone.slots[0].status, "done", "an absorbed zero-exit completion closes the slot done");
assert.equal(absorbedDone.slots[0].exitCode, 0, "the absorbed exit code lands on the slot");
assert.equal(absorbedDone.slots[0].stopReason, "end", "the absorbed stop reason lands on the slot");
assert.equal(absorbedDone.slots[0].finishedAt, NOW + 50, "the absorbed finish time lands on the slot");
assert.ok(absorbedDone.settle, "a fully absorbed entry synthesizes the settle record");
assert.equal(absorbedDone.settle?.status, "done", "the synthesized settle closes done");
assert.equal(absorbedDone.settle?.source, "child", "the synthesized settle is sourced from the child completion file");
assert.equal(absorbedDone.settle?.settledAt, NOW + 50, "the synthesized settle stamps the child's finish time");
assert.ok(absorbedDone.settle?.resultSummary.includes("worker"), "the synthesized settle summary names the agent");
assert.equal(absorbedDone.finishedAt, NOW + 50, "the synthesized settle closes the entry's finishedAt");
assert.equal(
	classifyLedgerEntry(absorbedDone, () => false).klass,
	"settled",
	"the restart-completed entry classifies settled, not dead, after the absorb",
);

const failedFilePath = join(absorbDir, "failed-child.json");
writeFileSync(failedFilePath, JSON.stringify({ exitCode: 1, stopReason: "error", finishedAt: NOW + 60, pid: 4243 }), "utf8");
const absorbedFailed = absorbFixture("job-absorb-failed", [{ slot: 0, agent: "worker", pid: 4243, resultFile: failedFilePath }]);
absorbChildCompletions(absorbedFailed, (resultFile) => {
	try {
		return JSON.parse(readFileSync(resultFile, "utf8"));
	} catch {
		return null;
	}
});
assert.equal(absorbedFailed.slots[0].status, "failed", "a nonzero-exit completion closes the slot failed");
assert.equal(absorbedFailed.settle?.status, "failed", "the synthesized settle closes failed");

const abortedFilePath = join(absorbDir, "aborted-child.json");
writeFileSync(abortedFilePath, JSON.stringify({ exitCode: 0, stopReason: "aborted", finishedAt: NOW + 70, pid: 4243 }), "utf8");
const absorbedAborted = absorbFixture("job-absorb-aborted", [{ slot: 0, agent: "worker", pid: 4243, resultFile: abortedFilePath }]);
absorbChildCompletions(absorbedAborted, () => ({ exitCode: 0, stopReason: "aborted", pid: 4243 }));
assert.equal(absorbedAborted.settle?.status, "failed", "an aborted stop reason closes the synthesized settle failed");

// A partially absorbed parallel job has no authoritative outcome: one slot
// closed by its file, one still running with no file, so no settle is
// synthesized and classification stays pid-driven.
const partialPath = join(absorbDir, "partial-child.json");
writeFileSync(partialPath, JSON.stringify({ exitCode: 0, stopReason: "end", finishedAt: NOW + 80, pid: 4243 }), "utf8");
const absorbedPartial = absorbFixture("job-absorb-partial", [
	{ slot: 0, agent: "worker", pid: 4243, resultFile: partialPath },
	{ slot: 1, agent: "scout", pid: 4243 },
]);
absorbChildCompletions(absorbedPartial, () => ({ exitCode: 0, stopReason: "end", finishedAt: NOW + 80, pid: 4243 }));
assert.equal(absorbedPartial.slots[0].status, "done", "the slot with a completion file absorbs its outcome");
assert.equal(absorbedPartial.slots[1].status, "running", "the slot without a completion file stays running");
assert.equal(absorbedPartial.settle, undefined, "a partially absorbed entry synthesizes no settle");
assert.equal(
	classifyLedgerEntry(absorbedPartial, () => false).klass,
	"dead",
	"the partially absorbed entry stays pid-driven for classification",
);

// Absorb is a no-op where no completion file exists and on already-settled
// entries; a missing or malformed file degrades to no mutation.
const noFileEntry = absorbFixture("job-absorb-nofile", [{ slot: 0, agent: "worker", pid: 4243, resultFile: join(absorbDir, "absent.json") }]);
absorbChildCompletions(noFileEntry, () => null);
assert.equal(noFileEntry.slots[0].status, "running", "an unreadable completion file mutates nothing");
assert.equal(noFileEntry.settle, undefined, "an unreadable completion file synthesizes no settle");
const noResultFileEntry = absorbFixture("job-absorb-nopath", [{ slot: 0, agent: "worker", pid: 4243 }]);
absorbChildCompletions(noResultFileEntry, () => ({ exitCode: 0 }));
assert.equal(noResultFileEntry.settle, undefined, "a slot without a resultFile is never absorbed");
const alreadySettled = absorbFixture("job-absorb-settled", [{ slot: 0, agent: "worker", pid: 4243, resultFile: doneFilePath }]);
recordLedgerSettle(alreadySettled, { status: "failed", source: "parent", resultSummary: "parent saw it first", settledAt: NOW + 10 });
absorbChildCompletions(alreadySettled, () => ({ exitCode: 0, stopReason: "end", finishedAt: NOW + 50, pid: 4243 }));
assert.equal(alreadySettled.settle?.source, "parent", "an existing settle record is never replaced by an absorb");
assert.equal(alreadySettled.slots[0].status, "failed", "a settled entry's cascade state is untouched by an absorb");

// --- the stale-identity gate: a completion file must carry its slot's recorded child ---

// The completion path derives from the resettable job id, so a file a
// prior occupant of the same (job id, slot) wrote can outlive its entry
// and sit on the path a new dispatch records. The payload therefore
// carries the writing child's identity (its pid, plus the kernel start
// identity when the platform provides one), and the absorb validates it
// against the slot's recorded spawn facts before treating the file as a
// completion: a stale file — a different pid, a disagreeing start
// identity, or no identity at all — is ignored (the slot stays running
// for the pid-liveness classification), removed from disk, and the
// entry synthesizes no settle from it.
const staleDir = join(ledgerDir, "stale");
mkdirSync(staleDir, { recursive: true });
const staleRead = (resultFile) => {
	try {
		return JSON.parse(readFileSync(resultFile, "utf8"));
	} catch {
		return null;
	}
};
const stalePath = join(staleDir, "stale-child.json");
writeFileSync(stalePath, JSON.stringify({ exitCode: 0, stopReason: "end", finishedAt: NOW + 50, pid: 777, procStartTime: 1 }), "utf8");
const absorbedStale = absorbFixture("job-absorb-stale", [{ slot: 0, agent: "worker", pid: 4243, resultFile: stalePath }]);
absorbedStale.slots[0].procStartTime = 555;
const staleRemovals = [];
absorbChildCompletions(absorbedStale, staleRead, (resultFile) => staleRemovals.push(resultFile));
assert.equal(absorbedStale.slots[0].status, "running", "a stale identity never closes the slot");
assert.equal(absorbedStale.settle, undefined, "a stale identity synthesizes no settle");
assert.deepEqual(staleRemovals, [stalePath], "a stale completion file is removed from disk");
assert.equal(
	classifyLedgerEntry(absorbedStale, () => false).klass,
	"dead",
	"the poisoned entry classifies by pid liveness, not by the stale file",
);

// A payload with no identity at all (an old-format residue) cannot
// verify against the slot and is stale by the same gate.
const unmarkedPath = join(staleDir, "unmarked-child.json");
writeFileSync(unmarkedPath, JSON.stringify({ exitCode: 0, stopReason: "end", finishedAt: NOW + 50 }), "utf8");
const absorbedUnmarked = absorbFixture("job-absorb-unmarked", [{ slot: 0, agent: "worker", pid: 4243, resultFile: unmarkedPath }]);
const unmarkedRemovals = [];
absorbChildCompletions(absorbedUnmarked, staleRead, (resultFile) => unmarkedRemovals.push(resultFile));
assert.equal(absorbedUnmarked.slots[0].status, "running", "an unidentified completion file never closes the slot");
assert.equal(absorbedUnmarked.settle, undefined, "an unidentified completion file synthesizes no settle");
assert.deepEqual(unmarkedRemovals, [unmarkedPath], "an unidentified completion file is removed from disk");

// A matching pid with a disagreeing start identity is still stale: the
// pid alone is reusable, the pair is the spawn-unique identity the kill
// paths already verify.
const startMismatchPath = join(staleDir, "start-mismatch-child.json");
writeFileSync(startMismatchPath, JSON.stringify({ exitCode: 0, stopReason: "end", finishedAt: NOW + 50, pid: 4243, procStartTime: 999 }), "utf8");
const absorbedStartMismatch = absorbFixture("job-absorb-start-mismatch", [{ slot: 0, agent: "worker", pid: 4243, resultFile: startMismatchPath }]);
absorbedStartMismatch.slots[0].procStartTime = 555;
const startMismatchRemovals = [];
absorbChildCompletions(absorbedStartMismatch, staleRead, (resultFile) => startMismatchRemovals.push(resultFile));
assert.equal(absorbedStartMismatch.slots[0].status, "running", "a pid match with a disagreeing start identity never closes the slot");
assert.equal(absorbedStartMismatch.settle, undefined, "a pid match with a disagreeing start identity synthesizes no settle");
assert.deepEqual(startMismatchRemovals, [startMismatchPath], "a start-identity mismatch is removed from disk");

// The matching identity absorbs exactly as before and spares the file:
// a one-sided start identity (either side missing the field, the
// platform-gated case) leaves the decision to the pid gate.
const validPath = join(staleDir, "valid-child.json");
writeFileSync(validPath, JSON.stringify({ exitCode: 0, stopReason: "end", finishedAt: NOW + 50, pid: 4243, procStartTime: 555 }), "utf8");
const absorbedValid = absorbFixture("job-absorb-valid", [{ slot: 0, agent: "worker", pid: 4243, resultFile: validPath }]);
absorbedValid.slots[0].procStartTime = 555;
const validRemovals = [];
absorbChildCompletions(absorbedValid, staleRead, (resultFile) => validRemovals.push(resultFile));
assert.equal(absorbedValid.slots[0].status, "done", "a fully matching identity closes the slot as before");
assert.equal(absorbedValid.settle?.source, "child", "a fully matching identity synthesizes the child settle");
assert.deepEqual(validRemovals, [], "a valid completion file is consumed, not removed");
assert.equal(existsSync(validPath), true, "a valid completion file stays on disk after the absorb");

const oneSidedPayload = absorbFixture("job-absorb-onesided-payload", [{ slot: 0, agent: "worker", pid: 4243, resultFile: join(staleDir, "onesided-payload.json") }]);
absorbChildCompletions(oneSidedPayload, () => ({ exitCode: 0, pid: 4243, procStartTime: 555 }), () => {
	throw new Error("a one-sided start identity must not remove the file");
});
assert.equal(oneSidedPayload.slots[0].status, "done", "a payload-side start identity with no recorded one leaves the pid gate to decide");
const oneSidedSlot = absorbFixture("job-absorb-onesided-slot", [{ slot: 0, agent: "worker", pid: 4243, resultFile: join(staleDir, "onesided-slot.json") }]);
absorbChildCompletions(oneSidedSlot, () => ({ exitCode: 0, pid: 4243 }), () => {
	throw new Error("a slot-side start identity with no payload one must not remove the file");
});
assert.equal(oneSidedSlot.slots[0].status, "done", "a recorded start identity with no payload one leaves the pid gate to decide");

// The default remover rides the absorb itself (production passes no
// third argument): a stale file on real disk is deleted through the
// gate, and the deletion is tolerated when the file is already gone
// (the reader then reads null, the slot stays running, nothing throws).
const defaultRemoverPath = join(staleDir, "default-remover-child.json");
writeFileSync(defaultRemoverPath, JSON.stringify({ exitCode: 0, stopReason: "end", finishedAt: NOW + 50, pid: 777 }), "utf8");
const absorbedDefaultRemover = absorbFixture("job-absorb-default-remover", [{ slot: 0, agent: "worker", pid: 4243, resultFile: defaultRemoverPath }]);
absorbChildCompletions(absorbedDefaultRemover, staleRead);
assert.equal(existsSync(defaultRemoverPath), false, "the default remover deletes a stale completion file through the absorb");
absorbChildCompletions(absorbedDefaultRemover, staleRead);
assert.equal(absorbedDefaultRemover.slots[0].status, "running", "the post-cleanup absorb reads the removed file as absent and mutates nothing");

// The stale clean's read-to-unlink window: the provisioned child's exit
// hook writes its fresh completion to the same derived path at an
// arbitrary time, so a clean decision made from the stale read can fire
// after the child's write has already landed. The interleaving fixture:
// the injected reader observes the stale payload, and mid-clean the
// child's fresh write replaces the file; the clean must re-read the
// path immediately before removing, spare a file that changed, and
// honor the fresh payload as the slot's own completion. At the pre-fix
// code the remover destroyed the child's file and the entry fell to
// the pid-liveness classification with no recorded result.
const racePath = join(staleDir, "race-child.json");
writeFileSync(racePath, JSON.stringify({ exitCode: 0, stopReason: "end", finishedAt: NOW + 50, pid: 777, procStartTime: 1 }), "utf8");
const raceFreshPayload = { exitCode: 3, stopReason: "end", finishedAt: NOW + 90, pid: 4243, procStartTime: 555 };
let raceReads = 0;
const raceReader = (resultFile) => {
	const observed = staleRead(resultFile);
	if (raceReads++ === 0) writeFileSync(resultFile, JSON.stringify(raceFreshPayload), "utf8");
	return observed;
};
const absorbedRace = absorbFixture("job-absorb-race", [{ slot: 0, agent: "worker", pid: 4243, resultFile: racePath }]);
absorbedRace.slots[0].procStartTime = 555;
const raceRemovals = [];
absorbChildCompletions(absorbedRace, raceReader, (resultFile) => raceRemovals.push(resultFile));
assert.deepEqual(raceRemovals, [], "a fresh write landing between the stale read and the clean is never destroyed");
assert.equal(existsSync(racePath), true, "the child's fresh completion file survives the clean window");
assert.deepEqual(staleRead(racePath), raceFreshPayload, "the surviving file carries the child's fresh payload");
assert.equal(absorbedRace.slots[0].status, "failed", "the honored fresh payload's nonzero exit closes the slot failed");
assert.equal(absorbedRace.slots[0].exitCode, 3, "the honored payload's exit code lands on the slot");
assert.equal(absorbedRace.settle?.status, "failed", "the race-window settle closes failed on the child's nonzero exit");
assert.equal(absorbedRace.settle?.source, "child", "the race-window settle is sourced from the child's fresh file");

// The re-read can also observe the path gone dark: a null at the
// re-read means the file vanished or is mid-write (the child's partial
// payload parses as null), so the clean stands down entirely — the same
// tolerance the malformed-read contract already gives an in-flight
// write — and the next tick re-reads whatever the child finished.
const midWritePath = join(staleDir, "midwrite-child.json");
writeFileSync(midWritePath, JSON.stringify({ exitCode: 0, stopReason: "end", finishedAt: NOW + 50, pid: 777, procStartTime: 1 }), "utf8");
let midWriteReads = 0;
const midWriteReader = (resultFile) => (midWriteReads++ === 0 ? staleRead(resultFile) : null);
const absorbedMidWrite = absorbFixture("job-absorb-midwrite", [{ slot: 0, agent: "worker", pid: 4243, resultFile: midWritePath }]);
absorbedMidWrite.slots[0].procStartTime = 555;
const midWriteRemovals = [];
absorbChildCompletions(absorbedMidWrite, midWriteReader, (resultFile) => midWriteRemovals.push(resultFile));
assert.deepEqual(midWriteRemovals, [], "a path gone dark at the re-read is not removed");
assert.equal(absorbedMidWrite.slots[0].status, "running", "a null re-read leaves the slot running");
assert.equal(absorbedMidWrite.settle, undefined, "a null re-read synthesizes no settle");
assert.equal(existsSync(midWritePath), true, "a null re-read leaves the path untouched");

// The liveness-source settle the dead-entry finalization writes survives
// the file roundtrip: the extended source vocabulary must parse back or a
// finalized dead entry would be dropped at the next read instead of
// staying pruned.
const livenessLedger = createJobsLedger(SESSION_FILE);
const livenessEntry = appendLedgerEntry(livenessLedger, {
	id: "job-liveness",
	mode: "single",
	agentNames: ["worker"],
	taskPreview: "t",
	sessionFile: SESSION_FILE,
	startedAt: NOW,
});
recordLedgerSlotStart(livenessEntry, { slot: 0, agent: "worker", pid: 4244, at: NOW });
recordLedgerSettle(livenessEntry, {
	status: "failed",
	source: "liveness",
	resultSummary: "child process no longer running at re-adoption; no result was recorded",
	settledAt: NOW + 90,
	error: "child process not alive at re-adoption",
});
livenessEntry.collected = true;
const livenessPath = join(ledgerDir, "liveness.jobs.json");
writeJobsLedger(livenessPath, livenessLedger);
const livenessRoundTrip = readJobsLedger(livenessPath);
assert.ok(livenessRoundTrip);
assert.equal(livenessRoundTrip.entries.length, 1, "the liveness-settled entry survives the roundtrip");
assert.equal(livenessRoundTrip.entries[0].settle?.source, "liveness", "the liveness source parses back");
assert.equal(livenessRoundTrip.entries[0].settle?.status, "failed", "the liveness settle closes failed");
assert.deepEqual(pruneCollectedEntries(livenessRoundTrip).map((entry) => entry.id), ["job-liveness"], "the finalized dead entry prunes");

// --- completionFilePathFor + isJobsLedgerFamilyFilename: the child completion-file convention ---

// The uniform reload-and-restart settle convention names each slot's
// completion file as a sibling of the ledger with a per-job, per-slot
// suffix, so the ledger slot node records exactly the path the child's
// env names, and the watcher's directory filter can admit the whole
// family by prefix while still rejecting foreign files and the ledger
// write's own temp residue.
assert.equal(
	completionFilePathFor("/sessions/abc.jsonl.jobs.json", "job-1", 0),
	"/sessions/abc.jsonl.jobs.json.completion.job-1.0.json",
	"the completion file is a per-slot sibling of the ledger",
);
assert.equal(
	completionFilePathFor("/sessions/abc.jsonl.jobs.json", "job-2", 3),
	"/sessions/abc.jsonl.jobs.json.completion.job-2.3.json",
	"distinct slots derive distinct completion paths",
);
const familyLedgerPath = "/sessions/abc.jsonl.jobs.json";
assert.equal(
	isJobsLedgerFamilyFilename(familyLedgerPath, "abc.jsonl.jobs.json"),
	true,
	"the ledger's own basename is family",
);
assert.equal(
	isJobsLedgerFamilyFilename(familyLedgerPath, "abc.jsonl.jobs.json.completion.job-1.0.json"),
	true,
	"a derived completion basename is family",
);
assert.equal(
	isJobsLedgerFamilyFilename(familyLedgerPath, "abc.jsonl.jobs.json.1234.tmp"),
	false,
	"the ledger write's temp residue is not family",
);
assert.equal(
	isJobsLedgerFamilyFilename(familyLedgerPath, "abc.jsonl.jobs.json.completion-other.json"),
	false,
	"a near-miss basename is not family",
);
assert.equal(
	isJobsLedgerFamilyFilename(familyLedgerPath, "other-session.jsonl.jobs.json"),
	false,
	"another ledger's basename is not family",
);
assert.equal(
	isJobsLedgerFamilyFilename(familyLedgerPath, "unrelated.json"),
	false,
	"a foreign file is not family",
);

// --- readProcessStartTime + the slot's procStartTime: the kill identity ---

// The pid-reuse hazard's second half: every ledger-pid kill decides by
// the kernel start identity recorded at spawn. The reader names three
// states, and each drives different kill semantics: a number is the
// identity (record it, verify before killing), null names no readable
// process on a proc-filesystem platform (gone; the kill attempt is the
// caught ESRCH no-op), and undefined names a platform without the proc
// filesystem (the unverifiable case: the abort listener degrades to
// today's kill-by-pid, the bound arm conservatively spares).
const hostIdentity = readProcessStartTime(process.pid);
if (process.platform === "linux") {
	assert.equal(typeof hostIdentity, "number", "the suite process's start identity reads back as a tick count on linux");
	assert.equal(readProcessStartTime(16777216), null, "a pid above every pid_max names no process");
	assert.equal(readProcessStartTime(0), null, "pid 0 names the process group, not a process");
} else {
	assert.equal(hostIdentity, undefined, "a platform without the proc filesystem reads as unverifiable");
	assert.equal(readProcessStartTime(16777216), undefined, "the unverifiable state is platform-wide");
}

const identityLedger = createJobsLedger(SESSION_FILE);
const identityEntry = appendLedgerEntry(identityLedger, {
	id: "job-identity",
	mode: "single",
	agentNames: ["worker"],
	taskPreview: "t",
	sessionFile: SESSION_FILE,
	startedAt: NOW,
});
recordLedgerSlotStart(identityEntry, { slot: 0, agent: "worker", at: NOW });
recordLedgerPid(identityEntry, 0, 4245, 987654);
assert.equal(identityEntry.slots[0].pid, 4245, "the pid records alongside its start identity");
assert.equal(identityEntry.slots[0].procStartTime, 987654, "the start identity records on the slot node");
const barePidEntry = appendLedgerEntry(identityLedger, {
	id: "job-bare-pid",
	mode: "single",
	agentNames: ["worker"],
	taskPreview: "t",
	sessionFile: SESSION_FILE,
	startedAt: NOW,
});
recordLedgerSlotStart(barePidEntry, { slot: 0, agent: "worker", at: NOW });
recordLedgerPid(barePidEntry, 0, 4246);
assert.equal(barePidEntry.slots[0].procStartTime, undefined, "a pid recorded without an identity leaves the field absent");

const identityPath = join(ledgerDir, "identity.jobs.json");
writeJobsLedger(identityPath, identityLedger);
const identityRoundTrip = readJobsLedger(identityPath);
assert.ok(identityRoundTrip);
assert.equal(identityRoundTrip.entries[0].slots[0].procStartTime, 987654, "the start identity survives the roundtrip");
assert.equal(identityRoundTrip.entries[1].slots[0].procStartTime, undefined, "the absent identity survives the roundtrip");

// The merge union: a sibling recording the identity on either side must
// not lose it, or a reload straddle could strip the very field the kill
// paths verify against.
const identityMerge = mergeJobsLedgerState(
	{
		version: JOBS_LEDGER_VERSION,
		sessionFile: SESSION_FILE,
		entries: [
			{
				id: "job-identity",
				mode: "single",
				status: "running",
				agentNames: ["worker"],
				taskPreview: "t",
				startedAt: NOW,
				sessionFile: SESSION_FILE,
				slots: [{ slot: 0, agent: "worker", status: "running", startedAt: NOW, pid: 4245, procStartTime: 987654 }],
				collected: false,
			},
		],
	},
	{
		version: JOBS_LEDGER_VERSION,
		sessionFile: SESSION_FILE,
		entries: [
			{
				id: "job-identity",
				mode: "single",
				status: "running",
				agentNames: ["worker"],
				taskPreview: "t",
				startedAt: NOW,
				sessionFile: SESSION_FILE,
				slots: [{ slot: 0, agent: "worker", status: "running", startedAt: NOW, pid: 4245 }],
				collected: false,
			},
		],
	},
);
assert.equal(identityMerge.entries[0].slots[0].procStartTime, 987654, "a disk-side identity survives the merge");
const identityMergeReverse = mergeJobsLedgerState(
	{
		version: JOBS_LEDGER_VERSION,
		sessionFile: SESSION_FILE,
		entries: [
			{
				id: "job-identity",
				mode: "single",
				status: "running",
				agentNames: ["worker"],
				taskPreview: "t",
				startedAt: NOW,
				sessionFile: SESSION_FILE,
				slots: [{ slot: 0, agent: "worker", status: "running", startedAt: NOW, pid: 4245 }],
				collected: false,
			},
		],
	},
	{
		version: JOBS_LEDGER_VERSION,
		sessionFile: SESSION_FILE,
		entries: [
			{
				id: "job-identity",
				mode: "single",
				status: "running",
				agentNames: ["worker"],
				taskPreview: "t",
				startedAt: NOW,
				sessionFile: SESSION_FILE,
				slots: [{ slot: 0, agent: "worker", status: "running", startedAt: NOW, pid: 4245, procStartTime: 987654 }],
				collected: false,
			},
		],
	},
);
assert.equal(identityMergeReverse.entries[0].slots[0].procStartTime, 987654, "a memory-side identity survives the merge");

rmSync(identityPath, { force: true });
rmSync(absorbDir, { recursive: true, force: true });
rmSync(livenessPath, { force: true });

rmSync(ledgerDir, { recursive: true, force: true });
rmSync(tolerantDir, { recursive: true, force: true });
rmSync(convergePath, { force: true });
rmSync(SESSION_FILE, { force: true });
rmSync(SESSION_FILE.slice(0, SESSION_FILE.lastIndexOf("/")), { recursive: true, force: true });

console.log("subagent-jobs-ledger: all assertions passed");
