#!/usr/bin/env node
/**
 * Wiring suite for the detached-job ledger at the spawn site
 * (extensions/subagent/index.ts), plain node, no test framework:
 *
 *   node tests/subagent-jobs-wiring.test.mjs
 *
 * Drives the real factory and the real detached dispatch flow end to
 * end against a recording pi stub and a stub child: the child is this
 * same file re-invoked through the spawn site's own invocation
 * resolution (getPiInvocation resolves process.argv[1] to a real file,
 * so the child runs `node tests/subagent-jobs-wiring.test.mjs --mode
 * json ... "Task: ..."`), and the child-mode branch at the top of this
 * file short-circuits before any extension import, emitting the one
 * message_end event the parent parses or, for a task marked as a
 * hang, holding until the parent's SIGTERM. That makes every pin a
 * behavior pin on the real flow rather than a source-text pin:
 *
 * - a dispatched detached job produces ledger transitions at creation,
 *   slot start, and settle, with the child pid recorded per slot and
 *   the session identity stamped on the entry and the envelope
 * - session_shutdown reason quit aborts the running child, its settle
 *   record lands failed with source "parent" written by the old
 *   instance's finally, and the guarded-dead wake sends no message
 * - session_shutdown reasons reload and resume do not abort running
 *   children (no settle, live pid); a later quit still kills the
 *   survivors; new and fork still abort
 * - a --no-session ephemeral run keeps today's behavior and creates
 *   no ledger file
 * - session_start reason reload and resume re-adopt live entries into the
 *   jobs map and the shared snapshots with their original identity, bump
 *   nextJobId past them, deliver settled-but-uncollected and
 *   restart-completed entries exactly once, finalize dead entries out of
 *   the ledger, keep today's clear for startup/new/fork, degrade
 *   gracefully on absent or corrupt sidecars, never adopt
 *   foreign-identity entries, and keep the process-exit backstop over a
 *   re-adopted survivor
 * - the re-armed completion watcher delivers the settle a sibling wrote
 *   after a reload through the reloaded instance as exactly one wake, a
 *   blocked jobs wait collects the settled results, a re-adopted child
 *   that dies (or outlives the settle bound) is dead-finalized with one
 *   outcome-unknown notification, the watcher disarms at shutdown so a
 *   settle landing after it delivers on the next re-adoption instead,
 *   dead entries notify like any other completion (outcome-unknown,
 *   exactly once), and a quit after adoption kills the real child through
 *   the adopted controller's pid binding
 * - child completion-file provisioning (the uniform reload-and-restart
 *   settle convention's child side): a detached dispatch provisions each
 *   slot with an env-named completion file recorded in the ledger slot
 *   node and loads the real completion-writer extension into the child
 *   via -e, the provisioned child writes its settle payload at exit
 *   through that extension, the fence-ask composition rides unchanged,
 *   the ephemeral --no-session run provisions nothing, the watcher tick
 *   consumes a child-authored completion file exactly like a sibling
 *   settle, and a completion file a still-owned child writes early never
 *   steals the settle from the old instance's closures (the sibling
 *   registry guard), whose parent settle keeps the full summary
 * - review 13's routed folds: the tick's bound-exceeded arm words its
 *   outcome honestly instead of borrowing the dead arm's liveness claim,
 *   the tick mutates only re-adopted jobs so live closures keep owning
 *   live settles, the watcher stands down once the last adopted job
 *   settles, and the recorded process start identity decides every
 *   ledger-pid kill: a verified-original wedged child is SIGTERMed at
 *   the settle bound, a recycled pid is spared at the bound and at the
 *   abort listener, and an unrecorded identity keeps today's semantics
 */

import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

const childArgv = process.argv.slice(2);
const isStubChild = childArgv[0] === "--mode" && childArgv[1] === "json";

/** The completion-file env name the spawn site provisions provisioned children with. */
const COMPLETION_FILE_ENV = "PI_SUBAGENT_COMPLETION_FILE";

/** The forwarding-root env key the fence-ask provisioning composes; its presence proves the composition rides unchanged. */
const ASK_ROOT_ENV = "PISCOPE_ASK_FORWARDING_ROOT";

// Child mode: the spawn site re-invokes this file with the dispatch
// arguments, so the branch sees exactly what a provisioned child sees.
// A child provisioned with a completion file loads the real
// completion-writer extension the -e entrypoint names, drives its
// message_end capture the way the child runtime would, and lets the
// exit hook write the settle payload at the env-named path, so the
// provisioning pins exercise the real writer module end to end inside
// the stub child. The evidence line appended to the stub output lets
// the parent-side pins verify what reached the child's argv and env.
async function runStubChild(argv) {
	const task = argv[argv.length - 1] ?? "";
	const text = task.startsWith("Task: ") ? task.slice(6) : task;
	const delayedExit = /wiring-delay-(\d+)/.exec(text);
	const completionEnv = process.env[COMPLETION_FILE_ENV];
	const eIndex = argv.indexOf("-e");
	const writerArg = eIndex >= 0 ? argv[eIndex + 1] : undefined;
	const askRoot = process.env[ASK_ROOT_ENV] !== undefined ? "present" : "absent";
	let evidence = `completion none ask-root ${askRoot}`;
	let assistantMessage = {
		role: "assistant",
		content: [{ type: "text", text: `wiring-stub output for ${text} [${evidence}]` }],
		stopReason: "end",
		usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, cost: { total: 0 }, totalTokens: 2 },
	};
	if (completionEnv !== undefined) {
		const writer = await import(writerArg);
		const handlers = {};
		writer.default({ on: (name, handler) => { handlers[name] = handler; } });
		evidence = `writer ${writerArg} env ${completionEnv} ask-root ${askRoot}`;
		assistantMessage = {
			role: "assistant",
			content: [{ type: "text", text: `wiring-stub output for ${text} [${evidence}]` }],
			stopReason: "end",
			usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, cost: { total: 0 }, totalTokens: 2 },
		};
		handlers.message_end({ message: assistantMessage });
	}
	const emitStubEvent = () => {
		process.stdout.write(`${JSON.stringify({ type: "message_end", message: assistantMessage })}\n`);
	};
	if (text.includes("wiring-hang")) {
		setInterval(() => {}, 60_000);
	} else if (delayedExit) {
		setTimeout(emitStubEvent, Number(delayedExit[1]));
	} else {
		emitStubEvent();
	}
}

if (isStubChild) {
	await runStubChild(childArgv);
} else {
	await runWiringSuite();
}

async function runWiringSuite() {
	const { register } = await import("node:module");
	const assert = (await import("node:assert/strict")).default;
	const { getSharedDispatchState } = await import("../extensions/subagent/registry.ts");

	let failed = 0;
	let total = 0;
	function check(label, actual, expected) {
		total++;
		if (actual !== expected) {
			failed++;
			console.log(`FAIL  ${label}`);
			console.log(`      expected: ${expected}`);
			console.log(`      actual  : ${actual}`);
		}
	}

	const fixtureDir = fs.mkdtempSync(path.join(os.tmpdir(), "jobs-wiring-"));
	const agentDir = path.join(fixtureDir, "agents");
	fs.mkdirSync(agentDir, { recursive: true });
	fs.writeFileSync(
		path.join(agentDir, "wiring-agent.md"),
		"---\nname: wiring-agent\ndescription: stub agent for the wiring suite\n---\n",
		"utf8",
	);
	process.env.SUBAGENT_WIRING_AGENT_DIR = fixtureDir;

	// Minimal stand-ins for the five bare specifiers the subagent module
	// graph binds at link time. getAgentDir reads the fixture dir from
	// the env at call time, and parseFrontmatter parses the fixture
	// agent's two frontmatter keys, so discovery finds wiring-agent
	// without touching the host's real agent directories.
	const stubSources = {
		"@earendil-works/pi-coding-agent": `
export const CONFIG_DIR_NAME = "stub-agents-dir";
export const formatReadLineRange = () => "";
export const getAgentDir = () => process.env.SUBAGENT_WIRING_AGENT_DIR ?? "/tmp/stub-agents";
export const getMarkdownTheme = () => () => "";
export const parseFrontmatter = (content) => {
	const source = String(content);
	if (!source.startsWith("---")) return { frontmatter: {}, body: source };
	const end = source.indexOf("---", 3);
	if (end === -1) return { frontmatter: {}, body: source };
	const header = source.slice(3, end).trim();
	const frontmatter = {};
	for (const line of header.split("\\n")) {
		const match = /^([A-Za-z][A-Za-z0-9_-]*):\\s*(.*)$/.exec(line);
		if (match) frontmatter[match[1]] = match[2];
	}
	return { frontmatter, body: source.slice(end + 3).trim() };
};
`,
		"@earendil-works/pi-agent-core": `
export const stubMarker = "pi-agent-core-stub";
`,
		"@earendil-works/pi-ai": `
export const StringEnum = (values, options) => ({ enum: values, ...options });
`,
		"@earendil-works/pi-tui": `
export const Container = class {};
export const Markdown = class {};
export const Spacer = class {};
export const Text = class {};
`,
		typebox: `
const marker = (kind) => (...args) => ({ typebox: kind, args });
export const Type = {
	Object: marker("Object"),
	String: marker("String"),
	Optional: (schema) => schema,
	Array: marker("Array"),
	Boolean: marker("Boolean"),
	Number: marker("Number"),
};
`,
	};

	const hooksSource = `
const stubSources = ${JSON.stringify(stubSources)};
const stubUrls = new Map(Object.keys(stubSources).map((specifier) => ["stub:" + specifier, specifier]));
export async function resolve(specifier, context, next) {
	if (stubSources[specifier] !== undefined) return { url: "stub:" + specifier, shortCircuit: true };
	return next(specifier, context);
}
export async function load(url, context, next) {
	const specifier = stubUrls.get(url);
	if (specifier !== undefined) {
		return { format: "module", source: stubSources[specifier], shortCircuit: true };
	}
	return next(url, context);
}
`;

	register(`data:text/javascript;base64,${Buffer.from(hooksSource, "utf-8").toString("base64")}`, import.meta.url);

	const subagent = await import("../extensions/subagent/index.ts");
	const serve = await import("../extensions/fence-ask/serve.ts");

	function makeStubPi() {
		const handlers = {};
		const tools = {};
		const commands = {};
		const messages = [];
		const stubPi = {
			on(name, handler) {
				handlers[name] = handler;
			},
			registerTool(tool) {
				tools[tool.name] = tool;
			},
			registerCommand(name, command) {
				commands[name] = command;
			},
			sendMessage(message, options) {
				messages.push({ message, options });
			},
		};
		return { stubPi, handlers, tools, commands, messages };
	}

	function loadFactory() {
		const factory = makeStubPi();
		subagent.default(factory.stubPi);
		return factory;
	}

	function makeCtx(sessionFile) {
		return {
			cwd: fixtureDir,
			hasUI: false,
			isProjectTrusted: () => true,
			model: undefined,
			thinkingLevel: undefined,
			sessionManager: sessionFile
				? {
						getSessionId: () => "wiring-test-session",
						getSessionFile: () => sessionFile,
					}
				: undefined,
		};
	}

	async function dispatchDetached(tools, ctx, task) {
		return tools.subagent.execute("wiring-call", { agent: "wiring-agent", task, detach: true }, undefined, undefined, ctx);
	}

	function readLedger(sessionFile) {
		try {
			return JSON.parse(fs.readFileSync(`${sessionFile}.jobs.json`, "utf8"));
		} catch {
			return null;
		}
	}

	function ledgerEntry(sessionFile, jobId) {
		return readLedger(sessionFile)?.entries?.find((candidate) => candidate.id === jobId) ?? null;
	}

	async function waitFor(label, probe, timeoutMs = 15000) {
		const deadline = Date.now() + timeoutMs;
		while (Date.now() < deadline) {
			const found = probe();
			if (found) return found;
			await new Promise((resolve) => setTimeout(resolve, 20));
		}
		assert.fail(`timed out waiting for ${label}`);
	}

	// Non-fatal waitFor: swallows the timeout and resolves null instead of
	// aborting the suite, so a red contract shows every remaining pin's
	// failure rather than stopping at the first unmet wait.
	function waitForSoft(label, probe, timeoutMs = 15000) {
		return waitFor(label, probe, timeoutMs).catch(() => null);
	}

	let skipped = 0;
	function skip(label, reason) {
		total++;
		skipped++;
		console.log(`SKIP  ${label}`);
		console.log(`      ${reason}`);
	}

	function sleep(ms) {
		return new Promise((resolve) => setTimeout(resolve, ms));
	}

	function pidAlive(pid) {
		try {
			process.kill(pid, 0);
			return true;
		} catch {
			return false;
		}
	}

	// Fixture sidecars for the re-adoption scenarios the real flow cannot
	// produce (dead entries, restart-completed children, foreign stamps):
	// written in the exact schema the real transition writes produce.
	function writeFileSyncDraft(sessionPath, ledgerObject) {
		fs.writeFileSync(`${sessionPath}.jobs.json`, JSON.stringify(ledgerObject, null, "\t"), "utf8");
	}

	// A stub child run to completion, whose pid is then guaranteed dead: the
	// deterministic dead-pid source for liveness fixtures.
	function spawnQuickChild() {
		return new Promise((resolve) => {
			const child = spawn(process.execPath, [process.argv[1], "--mode", "json", "Task: quick exit"], {
				stdio: ["ignore", "ignore", "ignore"],
			});
			child.on("exit", () => resolve(child.pid));
		});
	}

	// A child that stays alive until killed: the deterministic live-pid
	// source for the adoption fixtures (the TOCTOU detection and the
	// quit-time pid binding), driven by no ledger writer at all.
	function spawnLiveChild() {
		const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 60000)"], {
			stdio: ["ignore", "ignore", "ignore"],
		});
		return child.pid;
	}

	function resetSharedSnapshots() {
		getSharedDispatchState().detachedJobs.length = 0;
	}

	// The fixture-side process start identity: read straight from the
	// kernel's per-process stat so the identity pins do not depend on the
	// module under test. Undefined names a platform without the proc
	// filesystem, where the identity-bearing pins skip by name per the
	// run-all documented posture; the test host's own pid exercises the
	// reader at suite start to decide.
	function procStartTimeOf(pid) {
		if (process.platform !== "linux") return undefined;
		try {
			const stat = fs.readFileSync(`/proc/${pid}/stat`, "utf8");
			const fields = stat.slice(stat.lastIndexOf(")") + 1).trim().split(" ");
			return Number(fields[19]);
		} catch {
			return null;
		}
	}

	// --- a detached dispatch records creation, slot start, and settle with per-slot pids ---

	// The settle record's ledger lifecycle ends at its delivery (the collected
	// mark prunes the entry on the same write), so its content is observed in
	// the windows that exist: the running entry's identity fields mid-flight,
	// the settled state through the shared snapshots, the pruned end state in
	// the file, and the settle record's own content in the guarded-wake quit
	// scenario below, where nothing prunes it.
	resetSharedSnapshots();
	const sessionA = path.join(fixtureDir, "session-a.jsonl");
	const factoryA = loadFactory();
	const startedA = await dispatchDetached(factoryA.tools, makeCtx(sessionA), "wiring quick task");
	check(
		"the dispatch reports the detached job started",
		(startedA.content?.[0]?.text ?? "").includes("job-1 started"),
		true,
	);
	const entryA = await waitFor("the job-1 running entry with its slot pid", () => {
		const entry = ledgerEntry(sessionA, "job-1");
		return entry?.slots?.[0]?.pid ? entry : null;
	});
	check("the ledger envelope is stamped with the session identity", readLedger(sessionA)?.sessionFile, sessionA);
	check("the entry is stamped with the session identity", entryA.sessionFile, sessionA);
	check("the entry carries the dispatch mode", entryA.mode, "single");
	check("the entry carries the agent names", JSON.stringify(entryA.agentNames), JSON.stringify(["wiring-agent"]));
	check("the entry carries the task preview", entryA.taskPreview.includes("wiring quick task"), true);
	check("the slot node exists (the slot-start transition landed)", entryA.slots.length >= 1, true);
	check("the slot node names the agent", entryA.slots[0]?.agent, "wiring-agent");
	check("the slot node carries a real child pid", typeof entryA.slots[0]?.pid === "number" && entryA.slots[0].pid >= 1, true);
	await waitFor("the job-1 settle reaching the shared snapshots", () => {
		const snap = getSharedDispatchState().detachedJobs.find((candidate) => candidate.id === "job-1");
		return snap && snap.status !== "running" ? snap : null;
	});
	const settledSnapA = getSharedDispatchState().detachedJobs.find((candidate) => candidate.id === "job-1");
	check("the settled snapshot closes done", settledSnapA?.status, "done");
	check("the settled snapshot carries a finishedAt at settle", typeof settledSnapA?.finishedAt, "number");
	check("the settled snapshot closes the slot done", settledSnapA?.agents?.[0]?.status, "done");
	await waitFor("the delivered job-1 leaving the ledger", () => (readLedger(sessionA)?.entries?.length === 0 ? true : null));
	check(
		"the delivered job's settle record leaves the ledger pruned",
		readLedger(sessionA)?.entries?.length,
		0,
	);

	// --- quit aborts the child; the finally writes the settle while the wake is guarded dead ---

	resetSharedSnapshots();
	const sessionB = path.join(fixtureDir, "session-b.jsonl");
	const factoryB = loadFactory();
	await dispatchDetached(factoryB.tools, makeCtx(sessionB), "wiring-hang quit task");
	const entryB = await waitFor("the hang job's slot pid", () => {
		const entry = ledgerEntry(sessionB, "job-1");
		return entry?.slots?.[0]?.pid ? entry : null;
	});
	const pidB = entryB.slots[0].pid;
	check("the hang child is a live process before the quit", pidAlive(pidB), true);
	check("the running entry carries no settle mid-flight", entryB.settle, undefined);
	check("the running slot reads running mid-flight", entryB.slots[0].status, "running");
	await factoryB.handlers.session_shutdown({ reason: "quit" });
	const settledB = await waitFor("the quit settle record", () => {
		const entry = ledgerEntry(sessionB, "job-1");
		return entry?.settle ? entry : null;
	});
	check("the quit settle closes failed", settledB.settle.status, "failed");
	check("the quit settle is sourced from the parent instance", settledB.settle.source, "parent");
	check("the quit settle carries the abort error", (settledB.settle.error ?? "").includes("aborted"), true);
	check("the quit settle's summary carries the failure text", (settledB.settle.resultSummary ?? "").includes("aborted"), true);
	check("the abort cascades the running slot to failed", settledB.slots[0].status, "failed");
	await waitFor("the hang child's death", () => (!pidAlive(pidB) ? true : null));
	check("the guarded-dead wake sends no message while the finally still writes the settle", factoryB.messages.length, 0);

	// --- reload does not abort; a later quit still kills the survivors ---

	resetSharedSnapshots();
	const sessionC = path.join(fixtureDir, "session-c.jsonl");
	const factoryC = loadFactory();
	await dispatchDetached(factoryC.tools, makeCtx(sessionC), "wiring-hang reload task");
	const entryC = await waitFor("the reload job's slot pid", () => {
		const entry = ledgerEntry(sessionC, "job-1");
		return entry?.slots?.[0]?.pid ? entry : null;
	});
	const pidC = entryC.slots[0].pid;
	await factoryC.handlers.session_shutdown({ reason: "reload" });
	await sleep(400);
	const survivedC = ledgerEntry(sessionC, "job-1");
	check("reload shutdown leaves the entry unsettled", survivedC?.settle, undefined);
	check("reload shutdown leaves the entry running", survivedC?.status, "running");
	check("reload shutdown leaves the child process alive", pidAlive(pidC), true);
	check("reload shutdown sends no wake message", factoryC.messages.length, 0);
	await factoryC.handlers.session_shutdown({ reason: "quit" });
	const settledC = await waitFor("the survivor's quit settle record", () => {
		const entry = ledgerEntry(sessionC, "job-1");
		return entry?.settle ? entry : null;
	});
	check("a later quit settles the survivor as failed", settledC.settle.status, "failed");
	await waitFor("the survivor child's death", () => (!pidAlive(pidC) ? true : null));

	// --- resume spares the child, new and fork still abort ---

	resetSharedSnapshots();
	const sessionD = path.join(fixtureDir, "session-d.jsonl");
	const factoryD = loadFactory();
	await dispatchDetached(factoryD.tools, makeCtx(sessionD), "wiring-hang resume task");
	const entryD = await waitFor("the resume job's slot pid", () => {
		const entry = ledgerEntry(sessionD, "job-1");
		return entry?.slots?.[0]?.pid ? entry : null;
	});
	const pidD = entryD.slots[0].pid;
	await factoryD.handlers.session_shutdown({ reason: "resume" });
	await sleep(400);
	check("resume shutdown leaves the child process alive", pidAlive(pidD), true);
	check("resume shutdown leaves the entry unsettled", ledgerEntry(sessionD, "job-1")?.settle, undefined);
	await factoryD.handlers.session_shutdown({ reason: "quit" });
	await waitFor("the resume survivor's settle", () => ledgerEntry(sessionD, "job-1")?.settle ?? null);
	await waitFor("the resume survivor child's death", () => (!pidAlive(pidD) ? true : null));

	for (const reason of ["new", "fork"]) {
		resetSharedSnapshots();
		const sessionX = path.join(fixtureDir, `session-${reason}.jsonl`);
		const factoryX = loadFactory();
		await dispatchDetached(factoryX.tools, makeCtx(sessionX), `wiring-hang ${reason} task`);
		const entryX = await waitFor(`the ${reason} job's slot pid`, () => {
			const entry = ledgerEntry(sessionX, "job-1");
			return entry?.slots?.[0]?.pid ? entry : null;
		});
		const pidX = entryX.slots[0].pid;
		await factoryX.handlers.session_shutdown({ reason });
		const settledX = await waitFor(`the ${reason} settle record`, () => {
			const entry = ledgerEntry(sessionX, "job-1");
			return entry?.settle ? entry : null;
		});
		check(`a ${reason} shutdown aborts the child and settles failed`, settledX.settle.status, "failed");
		await waitFor(`the ${reason} child's death`, () => (!pidAlive(pidX) ? true : null));
	}

	// --- the ephemeral --no-session run keeps today's behavior with no ledger file ---

	resetSharedSnapshots();
	const ledgersBefore = new Set(fs.readdirSync(fixtureDir).filter((name) => name.endsWith(".jobs.json")));
	const factoryE = loadFactory();
	const startedE = await dispatchDetached(factoryE.tools, makeCtx(undefined), "wiring quick task");
	check(
		"the ephemeral dispatch still reports the detached job started",
		(startedE.content?.[0]?.text ?? "").includes("job-1 started"),
		true,
	);
	await waitFor("the ephemeral job's settle in the shared snapshots", () => {
		const snap = getSharedDispatchState().detachedJobs.find((candidate) => candidate.id === "job-1");
		return snap && snap.status !== "running" ? snap : null;
	});
	const ledgersAfter = fs.readdirSync(fixtureDir).filter((name) => name.endsWith(".jobs.json"));
	check(
		"the ephemeral run creates no ledger file",
		ledgersAfter.every((name) => ledgersBefore.has(name)),
		true,
	);
	// --- session-start re-adoption: a reload re-adopts the live job before any dispatch ---

	// A fresh hang job survives its dispatch factory's reload; a new factory
	// under the same session identity reads the ledger, re-adopts job-1 into
	// the jobs map and the shared snapshots, and bumps nextJobId past it, so
	// the next dispatch is job-2 and the sidecar never unions two jobs under
	// one id. The re-adopted job's abort controller is not bound to the
	// surviving child process (binding is later-subtask work), so this
	// section stops the real child directly at its end.
	resetSharedSnapshots();
	const sessionR = path.join(fixtureDir, "session-readopt.jsonl");
	const factoryR0 = loadFactory();
	await dispatchDetached(factoryR0.tools, makeCtx(sessionR), "wiring-hang readopt task");
	const entryR0 = await waitFor("the readopt fixture job's slot pid", () => {
		const entry = ledgerEntry(sessionR, "job-1");
		return entry?.slots?.[0]?.pid ? entry : null;
	});
	const pidR = entryR0.slots[0].pid;
	await factoryR0.handlers.session_shutdown({ reason: "reload" });
	const factoryR = loadFactory();
	factoryR.handlers.session_start({ reason: "reload" }, makeCtx(sessionR));
	const jobsToolR = factoryR.tools.jobs;
	const statusR = await jobsToolR.execute("wiring-call", { action: "status" });
	check("re-adoption lists the live job in jobs status", (statusR.content?.[0]?.text ?? "").includes("job-1 [running]"), true);
	const adoptedSnapR = getSharedDispatchState().detachedJobs.find((candidate) => candidate.id === "job-1");
	check("re-adoption upserts the live job into the shared snapshots", adoptedSnapR?.status, "running");
	check("the re-adopted snapshot renders the started slot", adoptedSnapR?.agents?.[0]?.agent, "wiring-agent");
	check("the re-adopted snapshot carries no row for a never-started slot", adoptedSnapR?.agents?.length, 1);
	const adoptedLedgerR = readLedger(sessionR);
	check(
		"the adopted sidecar holds exactly the live entry",
		JSON.stringify(adoptedLedgerR?.entries?.map((entry) => `${entry.id}:${entry.status}`)),
		JSON.stringify(["job-1:running"]),
	);
	check("the re-adopted entry keeps its original slot pid in the ledger", adoptedLedgerR?.entries?.[0]?.slots?.[0]?.pid, pidR);
	const dispatchedR = await dispatchDetached(factoryR.tools, makeCtx(sessionR), "wiring post-reload task");
	check("the first post-reload dispatch takes job-2, not a colliding job-1", (dispatchedR.content?.[0]?.text ?? "").includes("job-2 started"), true);
	await waitFor("the post-reload job's settle in the shared snapshots", () => {
		const snap = getSharedDispatchState().detachedJobs.find((candidate) => candidate.id === "job-2");
		return snap && snap.status !== "running" ? snap : null;
	});
	await waitFor("the delivered new job pruning from the ledger", () => {
		const entries = readLedger(sessionR)?.entries ?? [];
		return entries.length === 1 && entries[0].id === "job-1" ? entries : null;
	});
	const postReloadLedgerR = readLedger(sessionR);
	check(
		"the delivered new job leaves the ledger while the adopted running job stays",
		JSON.stringify(postReloadLedgerR?.entries?.map((entry) => `${entry.id}:${entry.status}`)),
		JSON.stringify(["job-1:running"]),
	);
	check("the adopted entry's pid survives the new job's full lifecycle", postReloadLedgerR?.entries?.[0]?.slots?.[0]?.pid, pidR);
	await factoryR.handlers.session_shutdown({ reason: "quit" });
	await waitForSoft("the quit killing the adopted job's child through the pid binding", () => (!pidAlive(pidR) ? true : null), 5000);
	if (pidAlive(pidR)) process.kill(pidR, "SIGKILL");

	// --- resume re-adopts under the same reason-aware path, and a quit kills the real child ---

	// A hand-built live-pid fixture: a resumed session re-adopts the
	// still-running job, and a quit after adoption kills the actual child
	// through the adopted controller's pid binding (the abort reaches the
	// process, not just a controller nothing observes).
	resetSharedSnapshots();
	const sessionResume = path.join(fixtureDir, "session-resume-fixture.jsonl");
	const livePidResume = spawnLiveChild();
	writeFileSyncDraft(sessionResume, {
		version: 1,
		sessionFile: sessionResume,
		entries: [
			{
				id: "job-1",
				mode: "single",
				status: "running",
				agentNames: ["wiring-agent"],
				taskPreview: "resume fixture",
				startedAt: Date.now(),
				sessionFile: sessionResume,
				slots: [{ slot: 0, agent: "wiring-agent", status: "running", startedAt: Date.now(), pid: livePidResume }],
				collected: false,
			},
		],
	});
	const factoryRes = loadFactory();
	factoryRes.handlers.session_start({ reason: "resume" }, makeCtx(sessionResume));
	const statusRes = await factoryRes.tools.jobs.execute("wiring-call", { action: "status" });
	check("a resumed session re-adopts the still-running job", (statusRes.content?.[0]?.text ?? "").includes("job-1 [running]"), true);
	check(
		"a resumed session upserts the adopted snapshot",
		getSharedDispatchState().detachedJobs.some((candidate) => candidate.id === "job-1"),
		true,
	);
	const job1Status = JSON.parse(JSON.stringify(ledgerEntry(sessionResume, "job-1")));
	check("a resume with nothing to deliver leaves the live entry untouched", job1Status.collected, false);
	await factoryRes.handlers.session_shutdown({ reason: "quit" });
	await waitForSoft("the quit after adoption killing the real child through the pid binding", () => (!pidAlive(livePidResume) ? true : null), 5000);
	check("a quit after adoption kills the re-adopted job's child", pidAlive(livePidResume), false);
	if (pidAlive(livePidResume)) process.kill(livePidResume, "SIGKILL");

	// --- the watcher delivers a settle written after a reload through the reloaded instance ---

	// A delayed stub child is still running when its dispatching factory
	// reloads, so the reloaded instance re-adopts it live, arms the watcher,
	// and the old instance's settle write (the child exits normally moments
	// later) wakes the NEW session with exactly one completion message.
	resetSharedSnapshots();
	const sessionW = path.join(fixtureDir, "session-watcher.jsonl");
	const factoryW0 = loadFactory();
	await dispatchDetached(factoryW0.tools, makeCtx(sessionW), "wiring-delay-1500 watcher settle task");
	const entryW0 = await waitFor("the watcher fixture job's slot pid", () => {
		const entry = ledgerEntry(sessionW, "job-1");
		return entry?.slots?.[0]?.pid ? entry : null;
	});
	check("the watcher fixture's child is alive before the reload", pidAlive(entryW0.slots[0].pid), true);
	await factoryW0.handlers.session_shutdown({ reason: "reload" });
	const factoryW = loadFactory();
	factoryW.handlers.session_start({ reason: "reload" }, makeCtx(sessionW));
	const adoptedW = await factoryW.tools.jobs.execute("wiring-call", { action: "status" });
	check("the reloaded session re-adopts the still-running job", (adoptedW.content?.[0]?.text ?? "").includes("job-1 [running]"), true);
	check(
		"the watcher arms when a live entry re-adopts",
		globalThis.__piSubagentJobsWatcher?.timer !== null && globalThis.__piSubagentJobsWatcher?.timer !== undefined,
		true,
	);
	check(
		"the watcher fast path opens on the ledger",
		globalThis.__piSubagentJobsWatcher?.ledgerWatcher !== null && globalThis.__piSubagentJobsWatcher?.ledgerWatcher !== undefined,
		true,
	);
	await waitForSoft("the post-reload settle waking the reloaded session", () => (factoryW.messages.length > 0 ? true : null));
	check("the reloaded session wakes on the settle", factoryW.messages.length >= 1, true);
	check("the wake carries exactly one completion message", factoryW.messages.length, 1);
	check(
		"the wake rides the job-result custom type",
		factoryW.messages[0]?.message?.customType,
		"subagent-job-result",
	);
	check(
		"the wake message reports the job completed",
		(factoryW.messages[0]?.message?.content ?? "").includes("job-1") && (factoryW.messages[0]?.message?.content ?? "").includes("completed"),
		true,
	);
	check(
		"the wake message carries the persisted result summary",
		(factoryW.messages[0]?.message?.content ?? "").includes("wiring-stub output for wiring-delay-1500 watcher settle task"),
		true,
	);
	check(
		"the wake triggers a turn",
		factoryW.messages[0]?.options?.triggerTurn,
		true,
	);
	await waitForSoft("the watcher publishing the final snapshot", () => {
		const snap = getSharedDispatchState().detachedJobs.find((candidate) => candidate.id === "job-1");
		return snap && snap.status !== "running" ? snap : null;
	});
	const settledSnapW = getSharedDispatchState().detachedJobs.find((candidate) => candidate.id === "job-1");
	check("the watcher publishes the settled final snapshot", settledSnapW?.status, "done");
	await waitForSoft("the delivered entry leaving the ledger", () => (readLedger(sessionW)?.entries?.length === 0 ? true : null));
	check(
		"the delivered entry prunes from the ledger",
		readLedger(sessionW)?.entries?.length,
		0,
	);
	const waitedW = await factoryW.tools.jobs.execute("wiring-call", { action: "wait", id: "job-1", timeout: 5 });
	check(
		"jobs wait after the wake reports collected without repeating the output",
		(waitedW.content?.[0]?.text ?? "").includes("collected earlier; output not repeated"),
		true,
	);
	check(
		"jobs wait after the wake does not re-deliver the summary",
		(waitedW.content?.[0]?.text ?? "").includes("wiring-stub output"),
		false,
	);
	await sleep(400);
	check("no double wake across the old guarded wake, the watcher, and settle", factoryW.messages.length, 1);
	await factoryW.handlers.session_shutdown({ reason: "quit" });
	check(
		"the watcher disarms at session shutdown",
		globalThis.__piSubagentJobsWatcher?.timer === null && globalThis.__piSubagentJobsWatcher?.ledgerWatcher === null,
		true,
	);

	// --- a blocked jobs wait collects the re-adopted job's settle results ---

	// The wait path's live half: wait starts before the settle, blocks on
	// the re-adopted job's done promise, and collects the persisted summary
	// when the watcher resolves it; the wake's macrotask then finds the
	// job collected and stays silent, so exactly one consumer delivers.
	resetSharedSnapshots();
	const sessionWait = path.join(fixtureDir, "session-wait.jsonl");
	const factoryWait0 = loadFactory();
	await dispatchDetached(factoryWait0.tools, makeCtx(sessionWait), "wiring-delay-1500 watcher wait task");
	await waitFor("the wait fixture job's slot pid", () => {
		const entry = ledgerEntry(sessionWait, "job-1");
		return entry?.slots?.[0]?.pid ? entry : null;
	});
	await factoryWait0.handlers.session_shutdown({ reason: "reload" });
	const factoryWait = loadFactory();
	factoryWait.handlers.session_start({ reason: "reload" }, makeCtx(sessionWait));
	const waitedLive = await factoryWait.tools.jobs.execute("wiring-call", { action: "wait", id: "job-1", timeout: 15 });
	check(
		"jobs wait blocks on a re-adopted job and collects its settle results",
		(waitedLive.content?.[0]?.text ?? "").includes("wiring-stub output for wiring-delay-1500 watcher wait task"),
		true,
	);
	check(
		"the blocked wait owns delivery so the wake does not repeat it",
		factoryWait.messages.length,
		0,
	);
	await waitForSoft("the blocked-wait collection pruning the ledger", () => (readLedger(sessionWait)?.entries?.length === 0 ? true : null));
	check(
		"the collected entry prunes from the ledger",
		readLedger(sessionWait)?.entries?.length,
		0,
	);
	await factoryWait.handlers.session_shutdown({ reason: "quit" });

	// --- the watcher dead-finalizes a re-adopted child that dies unsettled ---

	// The TOCTOU residual: a child alive at adoption that dies with no
	// settle and no completion file (a restart, where the old instance's
	// closures are gone). The watcher's liveness recheck detects the death
	// and the job dead-finalizes with one outcome-unknown notification
	// instead of wedging a cap slot forever.
	resetSharedSnapshots();
	const sessionT = path.join(fixtureDir, "session-toctou.jsonl");
	const livePidT = spawnLiveChild();
	writeFileSyncDraft(sessionT, {
		version: 1,
		sessionFile: sessionT,
		entries: [
			{
				id: "job-9",
				mode: "single",
				status: "running",
				agentNames: ["wiring-agent"],
				taskPreview: "toctou fixture",
				startedAt: Date.now(),
				sessionFile: sessionT,
				slots: [{ slot: 0, agent: "wiring-agent", status: "running", startedAt: Date.now(), pid: livePidT }],
				collected: false,
			},
		],
	});
	const factoryT = loadFactory();
	factoryT.handlers.session_start({ reason: "resume" }, makeCtx(sessionT));
	const statusT0 = await factoryT.tools.jobs.execute("wiring-call", { action: "status" });
	check("the toctou fixture adopts live", (statusT0.content?.[0]?.text ?? "").includes("job-9 [running]"), true);
	process.kill(livePidT, "SIGKILL");
	await waitForSoft("the watcher-detected death notifying the session", () => (factoryT.messages.length > 0 ? true : null));
	check("the detected death notifies the session", factoryT.messages.length >= 1, true);
	check("the detected death delivers exactly one message", factoryT.messages.length, 1);
	check(
		"the detected-death message names the job and points at the board",
		(factoryT.messages[0]?.message?.content ?? "").includes("job-9") && (factoryT.messages[0]?.message?.content ?? "").includes("check the board"),
		true,
	);
	const statusT = await factoryT.tools.jobs.execute("wiring-call", { action: "status" });
	check(
		"the dead-finalized job reports failed and collected in status",
		(statusT.content?.[0]?.text ?? "").includes("job-9 [failed]") && (statusT.content?.[0]?.text ?? "").includes("collected"),
		true,
	);
	await waitForSoft("the dead-finalized entry leaving the ledger", () => (readLedger(sessionT)?.entries?.length === 0 ? true : null));
	check(
		"the dead-finalized entry prunes from the ledger",
		readLedger(sessionT)?.entries?.length,
		0,
	);
	check(
		"the watcher stands down once the last adopted job settles",
		globalThis.__piSubagentJobsWatcher?.timer === null && globalThis.__piSubagentJobsWatcher?.ledgerWatcher === null,
		true,
	);
	factoryT.handlers.session_start({ reason: "resume" }, makeCtx(sessionT));
	await sleep(200);
	check("the detected death never re-delivers on a later adoption", factoryT.messages.length, 1);

	// --- a settle landing after the disarm delivers on the next re-adoption ---

	// The interrupted-wake degradation: the adopting instance shuts down
	// before the settle, the watcher stays disarmed, nothing delivers, and
	// the settled-uncollected entry waits for the next re-adoption to
	// deliver exactly once.
	resetSharedSnapshots();
	const sessionDisarm = path.join(fixtureDir, "session-disarm.jsonl");
	const factoryDisarm0 = loadFactory();
	await dispatchDetached(factoryDisarm0.tools, makeCtx(sessionDisarm), "wiring-delay-800 disarm settle task");
	await waitFor("the disarm fixture job's slot pid", () => {
		const entry = ledgerEntry(sessionDisarm, "job-1");
		return entry?.slots?.[0]?.pid ? entry : null;
	});
	await factoryDisarm0.handlers.session_shutdown({ reason: "reload" });
	check(
		"a shutdown disarms the watcher",
		globalThis.__piSubagentJobsWatcher?.timer === null && globalThis.__piSubagentJobsWatcher?.ledgerWatcher === null,
		true,
	);
	await sleep(1500);
	check("nothing delivers while the watcher is disarmed", factoryDisarm0.messages.length, 0);
	const factoryDisarm = loadFactory();
	factoryDisarm.handlers.session_start({ reason: "reload" }, makeCtx(sessionDisarm));
	await waitForSoft("the interrupted-wake degradation delivering on the next re-adoption", () => (factoryDisarm.messages.length > 0 ? true : null));
	check("the degradation delivers the settled entry once", factoryDisarm.messages.length, 1);
	check(
		"the degradation carries the persisted summary",
		(factoryDisarm.messages[0]?.message?.content ?? "").includes("wiring-stub output for wiring-delay-800 disarm settle task"),
		true,
	);

	// --- fresh-session reasons keep today's clear and never adopt ---

	const freshSession = path.join(fixtureDir, "session-fresh.jsonl");
	writeFileSyncDraft(freshSession, {
		version: 1,
		sessionFile: freshSession,
		entries: [
			{
				id: "job-7",
				mode: "single",
				status: "running",
				agentNames: ["wiring-agent"],
				taskPreview: "fresh reason fixture",
				startedAt: Date.now(),
				sessionFile: freshSession,
				slots: [{ slot: 0, agent: "wiring-agent", status: "running", startedAt: Date.now(), pid: process.pid }],
				collected: false,
			},
		],
	});
	const freshBefore = fs.readFileSync(`${freshSession}.jobs.json`, "utf8");
	for (const reason of ["startup", "new", "fork"]) {
		resetSharedSnapshots();
		const factoryF = loadFactory();
		factoryF.handlers.session_start({ reason }, makeCtx(freshSession));
		const statusF = await factoryF.tools.jobs.execute("wiring-call", { action: "status" });
		check(
			`a ${reason} start does not adopt ledger entries`,
			(statusF.content?.[0]?.text ?? "").includes("No detached subagent jobs"),
			true,
		);
		check(`a ${reason} start leaves the shared snapshots empty`, getSharedDispatchState().detachedJobs.length, 0);
	}
	check("a non-adopting start leaves the sidecar byte-identical", fs.readFileSync(`${freshSession}.jobs.json`, "utf8"), freshBefore);

	// --- re-adoption finalizes dead entries out of the ledger ---

	const deadSession = path.join(fixtureDir, "session-dead.jsonl");
	const deadPid = await spawnQuickChild();
	writeFileSyncDraft(deadSession, {
		version: 1,
		sessionFile: deadSession,
		entries: [
			{
				id: "job-3",
				mode: "single",
				status: "running",
				agentNames: ["wiring-agent"],
				taskPreview: "dead entry fixture",
				startedAt: Date.now(),
				sessionFile: deadSession,
				slots: [{ slot: 0, agent: "wiring-agent", status: "running", startedAt: Date.now(), pid: deadPid }],
				collected: false,
			},
		],
	});
	resetSharedSnapshots();
	const factoryDead = loadFactory();
	factoryDead.handlers.session_start({ reason: "reload" }, makeCtx(deadSession));
	await waitForSoft("the dead entry notifying the session", () => (factoryDead.messages.length > 0 ? true : null));
	check("a dead entry notifies the session", factoryDead.messages.length >= 1, true);
	check("a dead entry delivers exactly one outcome-unknown message", factoryDead.messages.length, 1);
	check(
		"the dead-entry message names the job and points at the board",
		(factoryDead.messages[0]?.message?.content ?? "").includes("job-3") && (factoryDead.messages[0]?.message?.content ?? "").includes("check the board"),
		true,
	);
	check(
		"the dead-entry delivery rides the job-result custom type",
		factoryDead.messages[0]?.message?.customType,
		"subagent-job-result",
	);
	const statusDead = await factoryDead.tools.jobs.execute("wiring-call", { action: "status" });
	check(
		"the dead-finalized job reports failed and collected in status",
		(statusDead.content?.[0]?.text ?? "").includes("job-3 [failed]") && (statusDead.content?.[0]?.text ?? "").includes("collected"),
		true,
	);
	check(
		"the dead entry enters the shared snapshots at its terminal state",
		getSharedDispatchState().detachedJobs.some((candidate) => candidate.id === "job-3" && candidate.status === "failed"),
		true,
	);
	await waitForSoft("the notified dead entry leaving the ledger", () => (readLedger(deadSession)?.entries?.length === 0 ? true : null));
	check(
		"the notified dead entry prunes from the ledger",
		readLedger(deadSession)?.entries?.length,
		0,
	);
	factoryDead.handlers.session_start({ reason: "reload" }, makeCtx(deadSession));
	await sleep(200);
	check("a second re-adoption over the notified dead entry re-delivers nothing", factoryDead.messages.length, 1);

	// --- a restart-completed child delivers through re-adoption, not the dead path ---

	const restartSession = path.join(fixtureDir, "session-restart-completed.jsonl");
	const restartPid = await spawnQuickChild();
	const resultFile = path.join(fixtureDir, "restart-completion.json");
	fs.writeFileSync(
		resultFile,
		JSON.stringify({ exitCode: 0, stopReason: "end", finishedAt: Date.now(), pid: restartPid }),
		"utf8",
	);
	writeFileSyncDraft(restartSession, {
		version: 1,
		sessionFile: restartSession,
		entries: [
			{
				id: "job-4",
				mode: "single",
				status: "running",
				agentNames: ["wiring-agent"],
				taskPreview: "restart-completed fixture",
				startedAt: Date.now(),
				sessionFile: restartSession,
				slots: [{ slot: 0, agent: "wiring-agent", status: "running", startedAt: Date.now(), pid: restartPid, resultFile }],
				collected: false,
			},
		],
	});
	resetSharedSnapshots();
	const factoryRestart = loadFactory();
	factoryRestart.handlers.session_start({ reason: "resume" }, makeCtx(restartSession));
	await waitFor("the restart-completed delivery", () => (factoryRestart.messages.length > 0 ? factoryRestart.messages : null));
	check("the restart-completed job delivers exactly one completion message", factoryRestart.messages.length, 1);
	check(
		"the delivery rides the job-result custom type",
		factoryRestart.messages[0]?.message?.customType,
		"subagent-job-result",
	);
	check(
		"the delivery reports the job completed",
		(factoryRestart.messages[0]?.message?.content ?? "").includes("job-4") && (factoryRestart.messages[0]?.message?.content ?? "").includes("completed"),
		true,
	);
	check(
		"the completion message wakes the session with a triggered turn",
		factoryRestart.messages[0]?.options?.triggerTurn,
		true,
	);
	const statusRestart = await factoryRestart.tools.jobs.execute("wiring-call", { action: "status" });
	check(
		"the delivered job shows as collected in jobs status",
		(statusRestart.content?.[0]?.text ?? "").includes("collected"),
		true,
	);
	await waitFor("the restart-completed entry's pruning", () => (readLedger(restartSession)?.entries?.length === 0 ? true : null));
	factoryRestart.handlers.session_start({ reason: "resume" }, makeCtx(restartSession));
	await sleep(200);
	check("a second re-adoption over the cleaned ledger re-delivers nothing", factoryRestart.messages.length, 1);

	// --- settled-but-uncollected entries deliver exactly once on re-adoption ---

	// The durable state a crash between the settle write and the delivery's
	// collected mark leaves behind: a settle record with collected false.
	// Hand-built as a fixture because the real flow now closes that window
	// immediately (the delivery marks the ledger collected and the entry
	// prunes on the same write).
	resetSharedSnapshots();
	const settledSession = path.join(fixtureDir, "session-settled.jsonl");
	const settledDeadPid = await spawnQuickChild();
	writeFileSyncDraft(settledSession, {
		version: 1,
		sessionFile: settledSession,
		entries: [
			{
				id: "job-5",
				mode: "single",
				status: "done",
				agentNames: ["wiring-agent"],
				taskPreview: "settled-uncollected fixture",
				startedAt: Date.now(),
				finishedAt: Date.now(),
				sessionFile: settledSession,
				slots: [
					{
						slot: 0,
						agent: "wiring-agent",
						status: "done",
						startedAt: Date.now(),
						finishedAt: Date.now(),
						pid: settledDeadPid,
					},
				],
				collected: false,
				settle: {
					status: "done",
					settledAt: Date.now(),
					source: "parent",
					resultSummary: "### [wiring-agent] completed\n\nsettled-fixture output",
				},
			},
		],
	});
	const factoryDeliver = loadFactory();
	factoryDeliver.handlers.session_start({ reason: "reload" }, makeCtx(settledSession));
	await waitFor("the settled-uncollected delivery", () => (factoryDeliver.messages.length > 0 ? factoryDeliver.messages : null));
	check("a settled-uncollected entry delivers exactly one message", factoryDeliver.messages.length, 1);
	check(
		"the delivered message carries the persisted result summary",
		(factoryDeliver.messages[0]?.message?.content ?? "").includes("settled-fixture output"),
		true,
	);
	const statusDeliver = await factoryDeliver.tools.jobs.execute("wiring-call", { action: "status" });
	check(
		"the delivered settled job shows as collected in jobs status",
		(statusDeliver.content?.[0]?.text ?? "").includes("collected"),
		true,
	);
	await waitFor("the delivered entry's pruning", () => (readLedger(settledSession)?.entries?.length === 0 ? true : null));
	factoryDeliver.handlers.session_start({ reason: "reload" }, makeCtx(settledSession));
	await sleep(200);
	check("the delivered entry never re-delivers on a later reload", factoryDeliver.messages.length, 1);

	// --- re-adoption degrades gracefully on absent and corrupt ledgers ---

	for (const [label, sidecarBody] of [
		["no ledger file", undefined],
		["a corrupt ledger file", "{not json at all"],
	]) {
		const degradeSession = path.join(fixtureDir, `session-degrade-${label.replace(/[^a-z]+/g, "-")}.jsonl`);
		if (sidecarBody !== undefined) fs.writeFileSync(`${degradeSession}.jobs.json`, sidecarBody, "utf8");
		resetSharedSnapshots();
		const factoryDegrade = loadFactory();
		factoryDegrade.handlers.session_start({ reason: "reload" }, makeCtx(degradeSession));
		const statusDegrade = await factoryDegrade.tools.jobs.execute("wiring-call", { action: "status" });
		check(
			`re-adoption over ${label} degrades to the fresh-session clear`,
			(statusDegrade.content?.[0]?.text ?? "").includes("No detached subagent jobs"),
			true,
		);
	}

	// --- foreign-identity entries never re-adopt ---

	const foreignSession = path.join(fixtureDir, "session-foreign.jsonl");
	writeFileSyncDraft(foreignSession, {
		version: 1,
		sessionFile: foreignSession,
		entries: [
			{
				id: "job-8",
				mode: "single",
				status: "running",
				agentNames: ["wiring-agent"],
				taskPreview: "foreign stamp fixture",
				startedAt: Date.now(),
				sessionFile: "/some/other/session.jsonl",
				slots: [{ slot: 0, agent: "wiring-agent", status: "running", startedAt: Date.now(), pid: process.pid }],
				collected: false,
			},
		],
	});
	resetSharedSnapshots();
	const factoryForeign = loadFactory();
	factoryForeign.handlers.session_start({ reason: "reload" }, makeCtx(foreignSession));
	const statusForeign = await factoryForeign.tools.jobs.execute("wiring-call", { action: "status" });
	check(
		"an entry stamped for another session is not re-adopted",
		(statusForeign.content?.[0]?.text ?? "").includes("job-8"),
		false,
	);

	// --- the exit backstop still covers a running survivor after a reload ---

	// The extension's process-exit listener is captured from the live
	// listener list and invoked directly: process.emit("exit") would end the
	// suite, but calling the handler must still abort every registered
	// running job, which is the guarantee the retained registry membership
	// exists to keep. The prompt-temp module registers its own exit listener
	// first, so the registry handler is identified by its closure source.
	const exitListener = process.listeners("exit").find((candidate) => candidate.toString().includes("activeJobRegistries"));
	check("the extension registered a process-exit listener", typeof exitListener, "function");
	resetSharedSnapshots();
	const sessionExit = path.join(fixtureDir, "session-exit-backstop.jsonl");
	const factoryExit = loadFactory();
	await dispatchDetached(factoryExit.tools, makeCtx(sessionExit), "wiring-hang exit task");
	const entryExit = await waitFor("the exit-backstop job's slot pid", () => {
		const entry = ledgerEntry(sessionExit, "job-1");
		return entry?.slots?.[0]?.pid ? entry : null;
	});
	const pidExit = entryExit.slots[0].pid;
	await factoryExit.handlers.session_shutdown({ reason: "reload" });
	const factoryExit2 = loadFactory();
	factoryExit2.handlers.session_start({ reason: "reload" }, makeCtx(sessionExit));
	check("the re-adopted survivor is running before the exit handler runs", pidAlive(pidExit), true);
	if (exitListener) exitListener();
	// The abort reaches the survivor twice over: the old instance's
	// controller kills the child through its own spawn wiring, and the
	// adopted controller's pid binding SIGTERMs the recorded pid. The old
	// instance's finally writes the parent settle, and the watcher the
	// adoption armed delivers it to this instance — the settle record's
	// own lifecycle ends at that delivery (the collected mark prunes the
	// entry on the same write), so the abort is observed through the
	// delivery and the death, the windows that exist.
	await waitFor("the exit-backstop delivery", () => (factoryExit2.messages.length > 0 ? true : null));
	check(
		"the process-exit handler aborts the re-adopted session's survivor",
		(factoryExit2.messages[0]?.message?.content ?? "").includes("job-1") && (factoryExit2.messages[0]?.message?.content ?? "").includes("failed"),
		true,
	);
	await waitFor("the exit-backstop child's death", () => (!pidAlive(pidExit) ? true : null));
	await waitFor("the delivered exit-backstop entry pruning", () => (readLedger(sessionExit)?.entries?.length === 0 ? true : null));
	await factoryExit2.handlers.session_shutdown({ reason: "quit" });

	// --- the settle, watcher, and shutdown paths all retire the registry (structural pins) ---

	// Memory-retention retirement has no behavioral surface to observe (the
	// exit handler only aborts running jobs either way), so the retirement
	// wiring is pinned structurally here, the same way the module-load
	// suite pins the spawn site's composition call: all three call sites
	// (the dispatch settle finish path, the watcher's adopted-job finish,
	// and the shutdown handler's pre-branch retirement) must call the
	// helper, and the watcher tick must consult the settle-bound helper.
	const indexSource = fs.readFileSync(new URL("../extensions/subagent/index.ts", import.meta.url), "utf8");
	const retireCallCount = indexSource.split("retireRegistryIfQuiesced()").length - 1;
	check(
		"the settle finish, watcher finish, and shutdown paths all retire the registry",
		retireCallCount >= 3,
		true,
	);
	check(
		"the watcher tick consults the settle bound",
		indexSource.includes("settleBoundExceeded("),
		true,
	);
	check(
		"the watcher tick mutates only re-adopted jobs",
		indexSource.includes("!job.adopted"),
		true,
	);
	check(
		"the adopted job's abort controller binds the recorded child pids",
		indexSource.includes("const childPids = entry.slots") && indexSource.includes('process.kill(pid, "SIGTERM")'),
		true,
	);

	// --- the completion-writer extension's own contract, in process ---

	// The writer is the child side of the uniform settle convention: it
	// names its env key, registers nothing without the env, and under the
	// env captures the last assistant stop reason from message_end and
	// writes the settle payload from the process-exit hook. The exit
	// listener added here is removed again, so the suite's own exit state
	// stays as the sections left it.
	let writerModule = null;
	let writerImportError = null;
	try {
		writerModule = await import("../extensions/subagent/completion-writer.ts");
	} catch (error) {
		writerImportError = error;
	}
	check("the completion-writer module loads in the suite process", writerImportError, null);
	if (writerModule) {
		check(
			"the writer names its env contract as an export",
			typeof writerModule.COMPLETION_FILE_ENV,
			"string",
			);
		const savedWriterEnv = process.env[writerModule.COMPLETION_FILE_ENV];
		delete process.env[writerModule.COMPLETION_FILE_ENV];
		const silentWriter = makeStubPi();
		writerModule.default(silentWriter.stubPi);
		check("the writer registers nothing without its env", Object.keys(silentWriter.handlers).length, 0);
		const writerCompletionPath = path.join(fixtureDir, "in-process-completion.json");
		process.env[writerModule.COMPLETION_FILE_ENV] = writerCompletionPath;
		const exitListenersBefore = process.listeners("exit").length;
		const wiredWriter = makeStubPi();
		writerModule.default(wiredWriter.stubPi);
		check(
			"the writer registers message_end under its env",
			JSON.stringify(Object.keys(wiredWriter.handlers)),
			JSON.stringify(["message_end"]),
		);
		check("the writer adds exactly one exit listener", process.listeners("exit").length - exitListenersBefore, 1);
		wiredWriter.handlers.message_end({ message: { role: "assistant", stopReason: "error" } });
		const writerExitListener = process.listeners("exit")[process.listeners("exit").length - 1];
		try {
			writerExitListener();
			const payload = JSON.parse(fs.readFileSync(writerCompletionPath, "utf8"));
			check("the writer's exit payload carries the process exit code", payload.exitCode, 0);
			check("the writer's exit payload carries the captured stop reason", payload.stopReason, "error");
			check("the writer's exit payload carries a finishedAt", typeof payload.finishedAt, "number");
			check("the writer's exit payload carries the writing process's pid", payload.pid, process.pid);
			const hostStartIdentity = procStartTimeOf(process.pid);
			check(
				"the writer's exit payload carries the writing process's start identity",
				hostStartIdentity === undefined ? typeof payload.procStartTime : payload.procStartTime,
				hostStartIdentity === undefined ? "undefined" : hostStartIdentity,
			);
		} finally {
			process.removeListener("exit", writerExitListener);
			if (savedWriterEnv === undefined) delete process.env[writerModule.COMPLETION_FILE_ENV];
			else process.env[writerModule.COMPLETION_FILE_ENV] = savedWriterEnv;
		}
	}

	// --- a detached dispatch provisions its slot with a completion file and the child writes it at exit ---

	// The end-to-end provisioning pin: the slot's ledger node records the
	// env-named completion-file path (the convention's sibling shape
	// beside the ledger), the child's -e entrypoint loads the real writer
	// module (the evidence line proves the path reached the argv), the env
	// value equals the recorded path, the fence-ask composition rides
	// unchanged, and the file the child wrote at exit carries the settle
	// payload the reader consumes.
	resetSharedSnapshots();
	const sessionProvisioned = path.join(fixtureDir, "session-provisioned.jsonl");
	const factoryProvisioned = loadFactory();
	await dispatchDetached(factoryProvisioned.tools, makeCtx(sessionProvisioned), "wiring completion task");
	const provisionedEntry = await waitForSoft("the provisioned slot's recorded completion-file path", () => {
		const entry = ledgerEntry(sessionProvisioned, "job-1");
		return entry?.slots?.[0]?.resultFile ? entry : null;
	});
	check(
		"the provisioned slot records its completion-file path in the ledger",
		provisionedEntry?.slots?.[0]?.resultFile,
		`${sessionProvisioned}.jobs.json.completion.job-1.0.json`,
	);
	await waitFor("the provisioned job's completion wake", () => (factoryProvisioned.messages.length > 0 ? true : null));
	const provisionedSummary = factoryProvisioned.messages[0]?.message?.content ?? "";
	check(
		"the provisioned child received the writer entrypoint in its argv",
		provisionedSummary.includes("completion-writer.ts"),
		true,
	);
	check(
		"the provisioned child received the env-named path recorded in the ledger",
		provisionedSummary.includes(provisionedEntry?.slots?.[0]?.resultFile ?? "<unrecorded>"),
		true,
	);
	check("the fence-ask composition rides unchanged on provisioned children", provisionedSummary.includes("ask-root present"), true);
	const completionPayload = (() => {
		try {
			return JSON.parse(fs.readFileSync(provisionedEntry?.slots?.[0]?.resultFile ?? "", "utf8"));
		} catch {
			return null;
		}
	})();
	check("the provisioned child wrote its completion file at exit", completionPayload !== null, true);
	check("the completion payload carries the child's exit code", completionPayload?.exitCode, 0);
	check("the completion payload carries the child's stop reason", completionPayload?.stopReason, "end");
	check("the completion payload carries a finishedAt", typeof completionPayload?.finishedAt, "number");
	check("the completion payload's pid is the child the slot recorded", completionPayload?.pid, provisionedEntry?.slots?.[0]?.pid);
	check(
		"the completion payload's start identity is the identity the slot recorded",
		completionPayload?.procStartTime,
		provisionedEntry?.slots?.[0]?.procStartTime,
	);

	// --- the ephemeral --no-session run provisions nothing ---

	// The sentinel stands in for the provisioning env a dispatched
	// session's own environment carries into its children, so the scrub
	// pin below holds on any host rather than only where the ambient env
	// happens to leak.
	const savedEphemeralEnv = process.env[COMPLETION_FILE_ENV];
	process.env[COMPLETION_FILE_ENV] = path.join(fixtureDir, "ephemeral-sentinel-completion.json");
	try {
		resetSharedSnapshots();
		const factoryEphemeral = loadFactory();
		await dispatchDetached(factoryEphemeral.tools, makeCtx(undefined), "wiring ephemeral completion task");
		await waitFor("the ephemeral completion job's settle in the shared snapshots", () => {
			const snap = getSharedDispatchState().detachedJobs.find((candidate) => candidate.id === "job-1");
			return snap && snap.status !== "running" ? snap : null;
		});
		await waitFor("the ephemeral completion job's wake", () => (factoryEphemeral.messages.length > 0 ? true : null));
		const ephemeralSummary = factoryEphemeral.messages[0]?.message?.content ?? "";
		check("the ephemeral child receives no completion-file env", ephemeralSummary.includes("completion none"), true);
		check("the ephemeral child keeps the fence-ask composition", ephemeralSummary.includes("ask-root present"), true);
	} finally {
		if (savedEphemeralEnv === undefined) delete process.env[COMPLETION_FILE_ENV];
		else process.env[COMPLETION_FILE_ENV] = savedEphemeralEnv;
	}

	// --- a completion file the old instance still owns cannot steal the settle ---

	// The provisioning race: a natural-exit child writes its completion
	// file before its close reaches the parent, so in a session whose
	// watcher is armed over a re-adopted job a tick could land between the
	// file write and the old instance's settle write and absorb the file
	// as a child-source settle, replacing the full parent summary with the
	// absorb shape. The tick must skip an adopted job another in-process
	// registry still owns running (the reload straddle), let the old
	// closures settle end to end, and apply that parent settle afterwards.
	// The long delay makes the ordering deterministic: the tick fires
	// inside the window in the unguarded flow and only the guard keeps the
	// parent settle authoritative.
	resetSharedSnapshots();
	const sessionRace = path.join(fixtureDir, "session-provision-race.jsonl");
	const factoryRace0 = loadFactory();
	await dispatchDetached(factoryRace0.tools, makeCtx(sessionRace), "wiring-delay-4000 provision race task");
	const raceEntry0 = await waitFor("the race fixture job's slot pid", () => {
		const entry = ledgerEntry(sessionRace, "job-1");
		return entry?.slots?.[0]?.pid ? entry : null;
	});
	// The provisioning the green side will persist (the slot's recorded
	// completion-file path) is injected into the on-disk entry mid-flight,
	// the same fixture-shape pattern the re-adoption sections use, so the
	// guard pin is red against the unprovisioned flow too: with the path
	// on disk the tick's absorb can see the early file at all.
	const raceLedgerMidflight = readLedger(sessionRace);
	if (raceLedgerMidflight?.entries?.[0]?.slots?.[0]) {
		raceLedgerMidflight.entries[0].slots[0].resultFile = `${sessionRace}.jobs.json.completion.job-1.0.json`;
		fs.writeFileSync(`${sessionRace}.jobs.json`, JSON.stringify(raceLedgerMidflight, null, "\t"), "utf8");
	}
	await factoryRace0.handlers.session_shutdown({ reason: "reload" });
	const factoryRace = loadFactory();
	factoryRace.handlers.session_start({ reason: "reload" }, makeCtx(sessionRace));
	fs.writeFileSync(
		`${sessionRace}.jobs.json.completion.job-1.0.json`,
		JSON.stringify({ exitCode: 0, stopReason: "end", finishedAt: Date.now() }),
		"utf8",
	);
	await waitFor("the race fixture's delivery", () => (factoryRace.messages.length > 0 ? true : null), 20000);
	const raceSummary = factoryRace.messages[0]?.message?.content ?? "";
	check(
		"an early child completion file does not replace the old instance's parent settle",
		raceSummary.includes("wiring-stub output for wiring-delay-4000 provision race task"),
		true,
	);
	check("the guarded delivery stays exactly one message", factoryRace.messages.length, 1);
	await factoryRace.handlers.session_shutdown({ reason: "quit" });

	// --- the watcher consumes a child-authored completion file like any sibling settle ---

	// A resumed session re-adopts a running job whose slot names a
	// completion file that does not exist yet; the file the child writes
	// mid-flight (the exact payload shape the real writer produces) is
	// absorbed by the tick, settles the job with the child-source record,
	// and delivers exactly once through the same wake a sibling settle
	// uses.
	resetSharedSnapshots();
	const sessionChildFile = path.join(fixtureDir, "session-child-file.jsonl");
	const livePidChildFile = spawnLiveChild();
	const childFilePath = `${sessionChildFile}.jobs.json.completion.job-1.0.json`;
	writeFileSyncDraft(sessionChildFile, {
		version: 1,
		sessionFile: sessionChildFile,
		entries: [
			{
				id: "job-1",
				mode: "single",
				status: "running",
				agentNames: ["wiring-agent"],
				taskPreview: "child-file fixture",
				startedAt: Date.now(),
				sessionFile: sessionChildFile,
				slots: [
					{ slot: 0, agent: "wiring-agent", status: "running", startedAt: Date.now(), pid: livePidChildFile, resultFile: childFilePath },
				],
				collected: false,
			},
		],
	});
	const factoryChildFile = loadFactory();
	factoryChildFile.handlers.session_start({ reason: "resume" }, makeCtx(sessionChildFile));
	fs.writeFileSync(childFilePath, JSON.stringify({ exitCode: 0, stopReason: "end", finishedAt: Date.now(), pid: livePidChildFile }), "utf8");
	await waitForSoft("the child-authored file waking the resumed session", () => (factoryChildFile.messages.length > 0 ? true : null));
	check("the child-authored completion file delivers exactly one message", factoryChildFile.messages.length, 1);
	check(
		"the child-authored delivery carries the child-source summary shape",
		(factoryChildFile.messages[0]?.message?.content ?? "").includes("### [wiring-agent] completed"),
		true,
	);
	check(
		"the child-authored delivery rides the job-result custom type",
		factoryChildFile.messages[0]?.message?.customType,
		"subagent-job-result",
	);
	check(
		"the child-authored delivery triggers a turn",
		factoryChildFile.messages[0]?.options?.triggerTurn,
		true,
	);
	await waitForSoft("the child-authored entry pruning from the ledger", () => (readLedger(sessionChildFile)?.entries?.length === 0 ? true : null));
	check("the child-authored entry prunes from the ledger", readLedger(sessionChildFile)?.entries?.length, 0);
	factoryChildFile.handlers.session_start({ reason: "resume" }, makeCtx(sessionChildFile));
	await sleep(200);
	check("a second adoption over the consumed child file re-delivers nothing", factoryChildFile.messages.length, 1);
	await factoryChildFile.handlers.session_shutdown({ reason: "quit" });
	if (pidAlive(livePidChildFile)) process.kill(livePidChildFile, "SIGKILL");

	// --- a stale completion file from a prior occupant of the same path cannot fabricate a completion ---

	// Review 17's Medium: the completion path derives from the resettable
	// job id, so a file the previous job-1 slot 0 wrote can outlive its
	// entry (nothing removed it) and sit on the path a new job-1 records.
	// The payload carries the writing child's identity, and the
	// re-adoption absorb validates it against the slot's recorded spawn
	// facts before treating the file as a completion: the stale payload
	// (a different pid) is ignored — no settle, no delivery, the entry
	// re-adopts by pid liveness — and removed from disk, and the live
	// child's own correctly-identified file (written here by the fixture,
	// simulating the child's exit hook) still settles the job through the
	// tick when it lands.
	resetSharedSnapshots();
	const sessionStale = path.join(fixtureDir, "session-stale-file.jsonl");
	const livePidStale = spawnLiveChild();
	const staleFilePath = `${sessionStale}.jobs.json.completion.job-1.0.json`;
	fs.writeFileSync(
		staleFilePath,
		JSON.stringify({ exitCode: 0, stopReason: "end", finishedAt: Date.now() - 60_000, pid: livePidStale + 1 }),
		"utf8",
	);
	writeFileSyncDraft(sessionStale, {
		version: 1,
		sessionFile: sessionStale,
		entries: [
			{
				id: "job-1",
				mode: "single",
				status: "running",
				agentNames: ["wiring-agent"],
				taskPreview: "stale-file fixture",
				startedAt: Date.now(),
				sessionFile: sessionStale,
				slots: [
					{ slot: 0, agent: "wiring-agent", status: "running", startedAt: Date.now(), pid: livePidStale, resultFile: staleFilePath },
				],
				collected: false,
			},
		],
	});
	const factoryStale = loadFactory();
	factoryStale.handlers.session_start({ reason: "resume" }, makeCtx(sessionStale));
	await sleep(300);
	check("a stale completion file fabricates no delivery", factoryStale.messages.length, 0);
	check("the stale completion file is removed from disk", fs.existsSync(staleFilePath), false);
	check("the poisoned entry carries no settle after the stale absorb", readLedger(sessionStale)?.entries?.[0]?.settle, undefined);
	check("the poisoned entry stays in the ledger", (readLedger(sessionStale)?.entries?.length ?? 0) >= 1, true);
	fs.writeFileSync(
		staleFilePath,
		JSON.stringify({ exitCode: 0, stopReason: "end", finishedAt: Date.now(), pid: livePidStale }),
		"utf8",
	);
	await waitForSoft("the live child's identified file waking the resumed session", () => (factoryStale.messages.length > 0 ? true : null));
	check("the live child's identified file delivers exactly once", factoryStale.messages.length, 1);
	check(
		"the healed delivery carries the child-source summary",
		(factoryStale.messages[0]?.message?.content ?? "").includes("### [wiring-agent] completed"),
		true,
	);
	await factoryStale.handlers.session_shutdown({ reason: "quit" });
	if (pidAlive(livePidStale)) process.kill(livePidStale, "SIGKILL");

	// --- structural: the watcher fast path admits the completion-file family ---

	const provisioningIndexSource = fs.readFileSync(new URL("../extensions/subagent/index.ts", import.meta.url), "utf8");
	check(
		"the watcher's directory filter admits the ledger's completion-file family",
		provisioningIndexSource.includes("isJobsLedgerFamilyFilename"),
		true,
	);

	// --- review 13's routed folds: honest bound wording, adopted-only tick scoping, start-identity kills ---

	// Finding 1: the tick's bound-exceeded arm must not borrow the dead
	// arm's liveness claim. A bound-exceeded entry whose pid still probes
	// alive (a parent-dead orphan still working, or a recycled pid) gets
	// its own outcome-unknown wording; the dead arm keeps the verified
	// wording its liveness recheck earned. The backdated startedAt is a
	// year old, past every legal settle bound (the hard timeout caps at
	// Node's setTimeout limit, about 24.8 days), so the bound arm fires
	// deterministically whatever the host env raises.
	const YEAR_BACKED_AT = Date.now() - 365 * 24 * 60 * 60 * 1000;
	resetSharedSnapshots();
	const sessionBoundWording = path.join(fixtureDir, "session-bound-wording.jsonl");
	const boundWordingPid = spawnLiveChild();
	writeFileSyncDraft(sessionBoundWording, {
		version: 1,
		sessionFile: sessionBoundWording,
		entries: [
			{
				id: "job-1",
				mode: "single",
				status: "running",
				agentNames: ["wiring-agent"],
				taskPreview: "bound wording fixture",
				startedAt: YEAR_BACKED_AT,
				sessionFile: sessionBoundWording,
				slots: [{ slot: 0, agent: "wiring-agent", status: "running", startedAt: YEAR_BACKED_AT, pid: boundWordingPid }],
				collected: false,
			},
		],
	});
	const factoryBoundWording = loadFactory();
	factoryBoundWording.handlers.session_start({ reason: "resume" }, makeCtx(sessionBoundWording));
	await waitForSoft("the bound-exceeded arm notifying the session", () => (factoryBoundWording.messages.length > 0 ? true : null));
	check("the bound-exceeded arm delivers exactly one message", factoryBoundWording.messages.length, 1);
	const boundWordingContent = factoryBoundWording.messages[0]?.message?.content ?? "";
	check(
		"the bound-exceeded wording names the bound, not the liveness fact",
		boundWordingContent.includes("run outlived the settle bound"),
		true,
	);
	check(
		"the bound-exceeded wording still points at the board",
		boundWordingContent.includes("check the board"),
		true,
	);
	check(
		"the bound-exceeded arm does not claim the child is dead",
		boundWordingContent.includes("child process no longer running"),
		false,
	);
	check(
		"the bound-exceeded entry settles failed and prunes",
		readLedger(sessionBoundWording)?.entries?.length === 0,
		true,
	);
	await factoryBoundWording.handlers.session_shutdown({ reason: "quit" });
	if (pidAlive(boundWordingPid)) process.kill(boundWordingPid, "SIGKILL");

	// Finding 1's other half: the dead arm keeps the verified wording. The
	// existing dead-entry sections already pin the board pointer; this pin
	// holds the liveness sentence itself so the wording split stays split.
	resetSharedSnapshots();
	const sessionDeadWording = path.join(fixtureDir, "session-dead-wording.jsonl");
	const deadWordingPid = await spawnQuickChild();
	writeFileSyncDraft(sessionDeadWording, {
		version: 1,
		sessionFile: sessionDeadWording,
		entries: [
			{
				id: "job-1",
				mode: "single",
				status: "running",
				agentNames: ["wiring-agent"],
				taskPreview: "dead wording fixture",
				startedAt: Date.now(),
				sessionFile: sessionDeadWording,
				slots: [{ slot: 0, agent: "wiring-agent", status: "running", startedAt: Date.now(), pid: deadWordingPid }],
				collected: false,
			},
		],
	});
	const factoryDeadWording = loadFactory();
	factoryDeadWording.handlers.session_start({ reason: "resume" }, makeCtx(sessionDeadWording));
	await waitForSoft("the dead arm notifying the session", () => (factoryDeadWording.messages.length > 0 ? true : null));
	check(
		"the dead arm keeps the verified liveness wording",
		(factoryDeadWording.messages[0]?.message?.content ?? "").includes("child process no longer running"),
		true,
	);
	check(
		"the dead arm does not borrow the bound wording",
		(factoryDeadWording.messages[0]?.message?.content ?? "").includes("run outlived the settle bound"),
		false,
	);
	await factoryDeadWording.handlers.session_shutdown({ reason: "quit" });

	// DC1: the bound-exceeded orphan is neither killed nor honestly
	// described today. With the recorded process start identity the bound
	// arm can close the loop: a verified-original wedged child is
	// SIGTERMed at the bound, a recycled pid is spared (killing it would
	// signal an unrelated process), and an unrecorded identity keeps the
	// conservative spare. The identity-bearing pins need the proc
	// filesystem and skip by name elsewhere.
	const identityOnHost = procStartTimeOf(process.pid);
	if (typeof identityOnHost !== "number") {
		skip(
			"the bound arm kills a verified-original wedged child at the settle bound",
			"install-dependent check: the proc filesystem exposes no process start identity on this platform; skipped by name per the run-all documented posture, never silently",
			);
		skip(
			"the bound arm spares a recycled pid at the settle bound",
			"install-dependent check: the proc filesystem exposes no process start identity on this platform; skipped by name per the run-all documented posture, never silently",
			);
	} else {
		resetSharedSnapshots();
		const sessionBoundKill = path.join(fixtureDir, "session-bound-kill.jsonl");
		const boundKillPid = spawnLiveChild();
		const boundKillIdentity = procStartTimeOf(boundKillPid);
		writeFileSyncDraft(sessionBoundKill, {
			version: 1,
			sessionFile: sessionBoundKill,
			entries: [
				{
					id: "job-1",
					mode: "single",
					status: "running",
					agentNames: ["wiring-agent"],
					taskPreview: "bound kill fixture",
					startedAt: YEAR_BACKED_AT,
					sessionFile: sessionBoundKill,
					slots: [
						{
							slot: 0,
							agent: "wiring-agent",
							status: "running",
							startedAt: YEAR_BACKED_AT,
							pid: boundKillPid,
							procStartTime: boundKillIdentity,
						},
					],
					collected: false,
				},
			],
		});
		const factoryBoundKill = loadFactory();
		factoryBoundKill.handlers.session_start({ reason: "resume" }, makeCtx(sessionBoundKill));
		await waitForSoft("the bound-kill arm notifying the session", () => (factoryBoundKill.messages.length > 0 ? true : null));
		check("the bound-kill arm delivers the outcome-unknown message", factoryBoundKill.messages.length, 1);
		await waitForSoft("the verified-original wedged child dying at the bound", () => (!pidAlive(boundKillPid) ? true : null), 5000);
		check("the bound arm SIGTERMs the verified-original wedged child", pidAlive(boundKillPid), false);
		if (pidAlive(boundKillPid)) process.kill(boundKillPid, "SIGKILL");
		await factoryBoundKill.handlers.session_shutdown({ reason: "quit" });

		resetSharedSnapshots();
		const sessionBoundSpare = path.join(fixtureDir, "session-bound-spare.jsonl");
		const boundSparePid = spawnLiveChild();
		const boundSpareIdentity = procStartTimeOf(boundSparePid);
		writeFileSyncDraft(sessionBoundSpare, {
			version: 1,
			sessionFile: sessionBoundSpare,
			entries: [
				{
					id: "job-1",
					mode: "single",
					status: "running",
					agentNames: ["wiring-agent"],
					taskPreview: "bound spare fixture",
					startedAt: YEAR_BACKED_AT,
					sessionFile: sessionBoundSpare,
					slots: [
						{
							slot: 0,
							agent: "wiring-agent",
							status: "running",
							startedAt: YEAR_BACKED_AT,
							pid: boundSparePid,
							procStartTime: boundSpareIdentity + 1,
						},
					],
					collected: false,
				},
			],
		});
		const factoryBoundSpare = loadFactory();
		factoryBoundSpare.handlers.session_start({ reason: "resume" }, makeCtx(sessionBoundSpare));
		await waitForSoft("the bound-spare arm notifying the session", () => (factoryBoundSpare.messages.length > 0 ? true : null));
		check("the bound-spare arm delivers the outcome-unknown message", factoryBoundSpare.messages.length, 1);
		await sleep(400);
		check("the bound arm spares a pid whose start identity mismatches", pidAlive(boundSparePid), true);
		if (pidAlive(boundSparePid)) process.kill(boundSparePid, "SIGKILL");
		await factoryBoundSpare.handlers.session_shutdown({ reason: "quit" });
	}
	resetSharedSnapshots();
	const sessionBoundUnverified = path.join(fixtureDir, "session-bound-unverified.jsonl");
	const boundUnverifiedPid = spawnLiveChild();
	writeFileSyncDraft(sessionBoundUnverified, {
		version: 1,
		sessionFile: sessionBoundUnverified,
		entries: [
			{
				id: "job-1",
				mode: "single",
				status: "running",
				agentNames: ["wiring-agent"],
				taskPreview: "bound unverified fixture",
				startedAt: YEAR_BACKED_AT,
				sessionFile: sessionBoundUnverified,
				slots: [{ slot: 0, agent: "wiring-agent", status: "running", startedAt: YEAR_BACKED_AT, pid: boundUnverifiedPid }],
				collected: false,
			},
		],
	});
	const factoryBoundUnverified = loadFactory();
	factoryBoundUnverified.handlers.session_start({ reason: "resume" }, makeCtx(sessionBoundUnverified));
	await waitForSoft("the unverified bound arm notifying the session", () => (factoryBoundUnverified.messages.length > 0 ? true : null));
	check("the unverified bound arm delivers the outcome-unknown message", factoryBoundUnverified.messages.length, 1);
	await sleep(400);
	check("the bound arm spares a child with no recorded start identity", pidAlive(boundUnverifiedPid), true);
	if (pidAlive(boundUnverifiedPid)) process.kill(boundUnverifiedPid, "SIGKILL");
	await factoryBoundUnverified.handlers.session_shutdown({ reason: "quit" });

	// DC2: the adopted controller kills by pid number, so a quit after a
	// pid recycle would signal an unrelated process. The recorded start
	// identity decides at the abort listener too: a matching identity
		// kills (today's semantics, now verified), a mismatched identity
	// spares the recycled pid, and the unrecorded case keeps today's
	// kill-by-pid degrade (the existing resume-fixture pin). Identity
		// pins skip by name on platforms without the proc filesystem.
	if (typeof identityOnHost !== "number") {
		skip(
			"a quit after adoption kills a matching-identity child",
			"install-dependent check: the proc filesystem exposes no process start identity on this platform; skipped by name per the run-all documented posture, never silently",
			);
		skip(
			"a quit after adoption spares a mismatched-identity child",
			"install-dependent check: the proc filesystem exposes no process start identity on this platform; skipped by name per the run-all documented posture, never silently",
			);
	} else {
		resetSharedSnapshots();
		const sessionQuitMatch = path.join(fixtureDir, "session-quit-match.jsonl");
		const quitMatchPid = spawnLiveChild();
		writeFileSyncDraft(sessionQuitMatch, {
			version: 1,
			sessionFile: sessionQuitMatch,
			entries: [
				{
					id: "job-1",
					mode: "single",
					status: "running",
					agentNames: ["wiring-agent"],
					taskPreview: "quit match fixture",
					startedAt: Date.now(),
					sessionFile: sessionQuitMatch,
					slots: [
						{
							slot: 0,
							agent: "wiring-agent",
							status: "running",
							startedAt: Date.now(),
							pid: quitMatchPid,
							procStartTime: procStartTimeOf(quitMatchPid),
						},
					],
					collected: false,
				},
			],
		});
		const factoryQuitMatch = loadFactory();
		factoryQuitMatch.handlers.session_start({ reason: "resume" }, makeCtx(sessionQuitMatch));
		await factoryQuitMatch.handlers.session_shutdown({ reason: "quit" });
		await waitForSoft("the matching-identity child dying at the quit", () => (!pidAlive(quitMatchPid) ? true : null), 5000);
		check("a quit after adoption kills a matching-identity child", pidAlive(quitMatchPid), false);
		if (pidAlive(quitMatchPid)) process.kill(quitMatchPid, "SIGKILL");

		resetSharedSnapshots();
		const sessionQuitSpare = path.join(fixtureDir, "session-quit-spare.jsonl");
		const quitSparePid = spawnLiveChild();
		writeFileSyncDraft(sessionQuitSpare, {
			version: 1,
			sessionFile: sessionQuitSpare,
			entries: [
				{
					id: "job-1",
					mode: "single",
					status: "running",
					agentNames: ["wiring-agent"],
					taskPreview: "quit spare fixture",
					startedAt: Date.now(),
					sessionFile: sessionQuitSpare,
					slots: [
						{
							slot: 0,
							agent: "wiring-agent",
							status: "running",
							startedAt: Date.now(),
							pid: quitSparePid,
							procStartTime: procStartTimeOf(quitSparePid) + 1,
						},
					],
					collected: false,
				},
			],
		});
		const factoryQuitSpare = loadFactory();
		factoryQuitSpare.handlers.session_start({ reason: "resume" }, makeCtx(sessionQuitSpare));
		await factoryQuitSpare.handlers.session_shutdown({ reason: "quit" });
		await sleep(400);
		check("a quit after adoption spares a child whose start identity mismatches", pidAlive(quitSparePid), true);
		if (pidAlive(quitSparePid)) process.kill(quitSparePid, "SIGKILL");
	}

	// Finding 2: the tick's mandate is adopted jobs, and its loop must not
	// reach live dispatches. The behavioral half pins the invariant the
		// scoping guarantees (a live job in a watcher-armed session settles
	// through its own closures with the real summary, never the
		// outcome-unknown shape); the structural half pins the loop guard
	// itself, the suite's pattern for a contract with no deterministic
		// behavioral surface (the misclassification window is sub-millisecond).
	resetSharedSnapshots();
	const sessionLiveScope = path.join(fixtureDir, "session-live-scope.jsonl");
	const liveScopePid = spawnLiveChild();
	writeFileSyncDraft(sessionLiveScope, {
		version: 1,
		sessionFile: sessionLiveScope,
		entries: [
			{
				id: "job-1",
				mode: "single",
				status: "running",
				agentNames: ["wiring-agent"],
				taskPreview: "live scope fixture",
				startedAt: Date.now(),
				sessionFile: sessionLiveScope,
				slots: [{ slot: 0, agent: "wiring-agent", status: "running", startedAt: Date.now(), pid: liveScopePid }],
				collected: false,
			},
		],
	});
	const factoryLiveScope = loadFactory();
	factoryLiveScope.handlers.session_start({ reason: "resume" }, makeCtx(sessionLiveScope));
	const dispatchedLiveScope = await dispatchDetached(
		factoryLiveScope.tools,
		makeCtx(sessionLiveScope),
		"wiring quick live scope task",
	);
	check(
		"the live dispatch takes job-2 beside the adopted fixture",
		(dispatchedLiveScope.content?.[0]?.text ?? "").includes("job-2 started"),
		true,
	);
	await waitFor("the live job's completion wake", () => (factoryLiveScope.messages.length > 0 ? true : null));
	check("the watcher-armed session wakes only for the live job", factoryLiveScope.messages.length, 1);
	check(
		"the live job's wake carries its own real summary",
		(factoryLiveScope.messages[0]?.message?.content ?? "").includes("wiring-stub output for wiring quick live scope task"),
		true,
	);
	check(
		"the live job's wake is not the outcome-unknown shape",
		(factoryLiveScope.messages[0]?.message?.content ?? "").includes("check the board"),
		false,
	);
	await factoryLiveScope.handlers.session_shutdown({ reason: "quit" });
	await waitForSoft("the quit killing the adopted scope-fixture child", () => (!pidAlive(liveScopePid) ? true : null), 5000);
	if (pidAlive(liveScopePid)) process.kill(liveScopePid, "SIGKILL");

	// --- teardown: stop the forwarding server and any watcher the sections armed ---

	serve.stopForwardingServer({ removeRoot: true });
	const jobsWatcher = globalThis.__piSubagentJobsWatcher;
	if (jobsWatcher?.timer) clearInterval(jobsWatcher.timer);
	jobsWatcher?.ledgerWatcher?.close();
	delete process.env.SUBAGENT_WIRING_AGENT_DIR;
	fs.rmSync(fixtureDir, { recursive: true, force: true });

	const passed = total - failed - skipped;
	const skippedSuffix = skipped > 0 ? `, ${skipped} skipped` : "";
	console.log(`\n${passed}/${total} passed, ${failed} failed${skippedSuffix}`);
	if (failed > 0) process.exitCode = 1;
}
