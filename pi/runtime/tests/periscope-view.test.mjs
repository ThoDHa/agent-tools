#!/usr/bin/env node
/**
 * Headless smoke suite for the navigator view component
 * (extensions/periscope/view.ts). Plain node, no test framework:
 *
 *   node tests/periscope-view.test.mjs
 *
 * Drives the real NavigatorView with a stub TUI (requestRender plus
 * terminal rows/columns), a pass-through theme, and a real
 * KeybindingsManager bound to pi's app.tree.filter action ids, feeding
 * the real escape sequences pi-tui's key matchers bind (pageUp,
 * pageDown, home, end, arrows, \x14 ctrl+t, \x0f ctrl+o). Pins: the
 * entry's open key drives ctx.ui.custom with the top-anchored
 * full-width overlay options and the double-open guard; the entry
 * wires the navigator's sessionFile source to
 * ctx.sessionManager.getSessionFile(), so t on a seeded finished agent
 * reads the transcript through the real shortcut handler; the frame
 * fills the full terminal height (the viewBodyRows body budget plus
 * the view's own header and hints lines) and stays fixed across short
 * content and agent switches; expandable tree rows render ▸/▾ chevrons
 * by kind and expansion state with agent leaves keeping a blank column,
 * the selected row carries a ❯ cursor and a full-line selectedBg
 * highlight (degrading to the plain row on themes without bg), enter
 * toggles the selected row's expansion through the umbrella's fold
 * while leaves stay a no-op, and the focused-row cursor marker recut
 * still parks one column inside the pane; the scroll keys
 * move only the detail window while selectedId/selectedIndex stay
 * fixed; the pane shows the newest output by default and re-anchors
 * on selection changes; the indicator appears for output arriving
 * during a hold and clears on end; a held field line keeps the window
 * in place while its value mutates on a poll; the tool-noise filter
 * hides read/grep/find/ls calls by default, ctrl+t and ctrl+o flip it
 * in both directions (through the manager's action ids and through the
 * raw-key fallback when a manager lacks those ids), and the toggle
 * re-anchors the scroll window;
 * thinking entries render dim with a marker prefix; the full-text
 * thinking section renders below the activity log in thinkingText
 * italic with a live label; the t keybinding on a finished agent
 * streams that agent's full, uncapped thinking from the current
 * session transcript through the injected sessionFile source and
 * reader (latest matching subagent toolResult wins), rendering a
 * `reading transcript…` loading note between press and resolution,
 * toggles back off, aborts the in-flight read on re-press, on cursor
 * moves, and on dispose without ever landing an abandoned read, lands
 * a failed read on the unavailable note, survives polls, and is
 * cleared by moving the cursor, while a running agent ignores t and a
 * missing or unreadable transcript renders a note instead of
 * throwing; a transcript lookup miss keeps the live thinking section
 * beneath a record-absence note when the agent's live buffer holds
 * thinking (the finished detached case) and renders the plain note
 * when it does not, never rendering another agent's record; a
 * matching record holding no thinking renders the found-but-empty
 * note instead of denying the record, with the same live-buffer
 * retention; live tasks render
 * their rows above the Completed umbrella row holding settled ones;
 * under the expanded umbrella a settled task renders its row alone
 * and an expanded live task folds to its row alone when it settles,
 * the folded row's detail keeping the prompt section and member
 * lines; tree overflow budgets the window one
 * row short so the newest line and the indicator survive the +N more
 * clip; the tree window follows the cursor with the minimal shift (the
 * selected row renders inside the shifted slice at every depth, the
 * clip reports both hidden sides `… +N above · +M more` with the
 * above-only and below-only degradations, the frame holds its height
 * at the bottom-aligned and shrunk windows, the paging keys and the
 * wheel leave the tree window fixed, a shrink-grow resize re-clamps
 * around the cursor, row 0 restores the top-aligned window and its
 * one-sided clip, and a three-row terminal renders an identical clip
 * across consecutive frames); a taller resize while held suppresses the marker once the
 * tail is actually visible and the following pageDown re-acquires the
 * follow; a shrink resize keeps the frame at exactly the shrunk
 * terminal's height while following and while held; the wheel (stub
 * pi-tui TuiMouseEvent wheel events) claims every wheel with
 * { handled: true } and scrolls the detail pane by the signed
 * accelerated wheelDelta, clamped to the per-event ceiling, fractional
 * deltas truncing to whole lines and non-finite ones moving nothing,
 * wheel up
 * releasing the follow and arming the indicator for output arriving
 * during the hold, wheel down reacquiring the follow at the bottom,
 * short content staying a no-op, presses and clicks passing through
 * unclaimed, and the selection never moving; tree toggling is
 * unchanged; short content
 * keeps the scroll keys as no-ops; escape resolves the done callback;
 * a press of the open key closes the view with the same resolution
 * from the default and transcript-loading states, including while the
 * real streamed transcript read is mid-flight, where the close's
 * dispose aborts the read and the aborted read never lands; a remapped
 * navigatorKey registers, opens, and closes under the configured key
 * while the default key does not close the remapped view; and the
 * hints line truncates instead of overflowing a narrow width.
 */

import assert from "node:assert/strict";
import { appendFileSync, mkdtempSync, readdirSync, readlinkSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { importPiTui } from "./provision-pi-tui.mjs";
import { createDispatchRegistry, extractActivityLog, getSharedDispatchState } from "../extensions/subagent/registry.ts";
import { SCROLL_NEW_INDICATOR, viewBodyRows } from "../extensions/periscope/detail-scroll.ts";
import { buildNavigatorTasks, createExpansionState, flattenNavigatorTree, resolveDetailModel } from "../extensions/periscope/navigator.ts";

// view.ts statically imports @earendil-works/pi-tui, so both its import
// and the suite's own specifier bindings must wait for the shim provisioning
// that importPiTui performs.
const { KeybindingsManager, CURSOR_MARKER, sliceByColumn, truncateToWidth, visibleWidth } = await importPiTui();
const { NavigatorView, WHEEL_MAX_DELTA_LINES } = await import("../extensions/periscope/view.ts");

const ROWS = 24;
const BODY_ROWS = viewBodyRows(ROWS);
const PAGE_UP = "\x1b[5~";
const PAGE_DOWN = "\x1b[6~";
const HOME = "\x1b[H";
const END = "\x1b[F";
const UP = "\x1b[A";
const DOWN = "\x1b[B";
const LEFT = "\x1b[D";
const RIGHT = "\x1b[C";
const ENTER = "\r";
const ESC = "\x1b";
const ALT_N = "\x1bn";
const ALT_V = "\x1bv";
const CTRL_T = "\x14";
const CTRL_O = "\x0f";

const themeStub = {
	fg: (_color, text) => text,
	bold: (text) => text,
};

// Tags every dim span so the thinking styling scenario can pin that a
// thinking line renders dim with its marker, distinct from plain text.
const dimTaggingTheme = {
	fg: (color, text) => (color === "dim" ? `<dim:${text}>` : text),
	bold: (text) => text,
};

// Tags thinking styling so the thinking-section scenario can pin the
// thinkingText italic rendering, distinct from plain text and from the
// dim activity one-liners.
const thinkingTheme = {
	fg: (color, text) => (color === "thinkingText" ? `<think:${text}>` : color === "muted" ? `<muted:${text}>` : text),
	italic: (text) => `<i:${text}>`,
	bold: (text) => text,
};

const stubTui = () => ({ requestRender() {}, terminal: { rows: ROWS, columns: 120 } });

// Pane geometry render(120) composes against, and ANSI stripping for the
// row-shape pins (EXT-19 V2/V3, EXT-23-1's visible tree column).
const TREE_W_AT_120 = Math.max(26, Math.floor(120 * 0.44));
const stripAnsi = (text) => text.replace(/\x1b(\[[0-9;]*[A-Za-z]|\]8;;\x07|_[^\x07]*\x07)/g, "");

const keybindings = new KeybindingsManager({
	"app.tree.filter.noTools": { defaultKeys: "ctrl+t" },
	"app.tree.filter.cycleForward": { defaultKeys: "ctrl+o" },
});

const activityEntry = (index, from = 0) => ({
	at: from + index * 100,
	kind: index % 2 === 0 ? "text" : "toolCall",
	text: `log line ${index}`,
});

const mapperLog = (count) => Array.from({ length: count }, (_, index) => activityEntry(index, 2_000));

// Stub pi-tui TuiMouseEvent for the wheel: the shape the fullscreen
// overlay dispatch hands a component (signed accelerated wheelDelta
// in lines, negative up), overridable for press/click/move variants.
const wheelEvent = (wheelDelta, overrides = {}) => ({
	type: "wheel",
	button: "none",
	x: 40,
	y: 5,
	screenX: 40,
	screenY: 5,
	width: 120,
	height: ROWS,
	shift: false,
	alt: false,
	ctrl: false,
	wheelDelta,
	...overrides,
});

// Tool-call log with named calls: even indices are noisy reads, odd
// indices are writes that stay visible under the default filter.
const namedLog = (count) =>
	Array.from({ length: count }, (_, index) => ({
		at: 2_000 + index * 100,
		kind: "toolCall",
		name: index % 2 === 0 ? "read" : "write",
		text: index % 2 === 0 ? `read batch ${index}` : `write batch ${index}`,
	}));

function scrollFixture() {
	const registry = createDispatchRegistry();
	const task = registry.startTask({ mode: "single", prompt: "Task: EXT-7-1 scroll probe", now: 1_000 });
	registry.startRound(task.id, [{ agent: "scout" }, { agent: "mapper" }], 1_000);
	registry.updateAgent(task.id, 1, 0, {
		activity: [
			{ at: 1_100, kind: "text", text: "scout note 0" },
			{ at: 1_200, kind: "text", text: "scout note 1" },
		],
	});
	registry.updateAgent(task.id, 1, 1, { activity: mapperLog(30) });
	return { registry, task };
}

async function withView(sources, run, tui = stubTui(), theme = themeStub) {
	let resolveDone;
	const done = new Promise((resolve) => (resolveDone = resolve));
	const view = new NavigatorView(tui, theme, keybindings, { navigatorKey: "alt+n", ...sources }, resolveDone);
	try {
		await run(view, done);
	} finally {
		view.dispose();
	}
}

// Settles to done's value when the view closes within the window and
// to a unique sentinel when it does not, so a red or regressed close
// pin fails as a clean assertion instead of hanging the suite on an
// unsettled done.
const CLOSE_NOT_REACHED = Symbol("close-not-reached");
const closeOrTimeout = (done) =>
	Promise.race([done, new Promise((resolve) => setTimeout(() => resolve(CLOSE_NOT_REACHED), 25))]);

// Yields one event-loop turn: after an injected reader resolves or
// rejects, the view's landing callback has run once this resolves.
const settle = () => new Promise((resolve) => setImmediate(resolve));

// Attempt budgets for the real-transcript wait helpers below; comments
// cite these identifiers rather than restating the numerals, so a
// recalibration cannot leave a stale citation behind.
const WAIT_FRAME_ATTEMPTS = 1_200;
const WAIT_OPEN_DESCRIPTOR_ATTEMPTS = 200;
const WAIT_CLOSED_DESCRIPTOR_ATTEMPTS = 50;

// Waits for the default streamed reader to land within
// WAIT_FRAME_ATTEMPTS polls, a budget sized to outlast the sized
// fixtures' real .jsonl reads even under sustained suite IO (their
// measured read pace lives in the realFillerLine sizing note below).
async function waitForFrame(view, probe) {
	for (let attempt = 0; attempt < WAIT_FRAME_ATTEMPTS; attempt++) {
		if (probe(view.render(120).join("\n"))) return;
		await new Promise((resolve) => setTimeout(resolve, 1));
	}
	assert.ok(probe(view.render(120).join("\n")), "the streamed transcript read did not land within the wait budget");
}

// Counts this process's open file descriptors resolving inside `dir`
// via /proc/self/fd. This is the only observable of the default
// reader's close-on-abort path: the view drops an aborted read's
// landing by its abort-handle guard either way, so a reader that
// ignores the signal differs in no rendered frame, only in the fd it
// keeps reading through to EOF.
function openTranscriptDescriptors(dir) {
	return readdirSync("/proc/self/fd").filter((fd) => {
		try {
			return readlinkSync(join("/proc/self/fd", fd)).startsWith(dir);
		} catch {
			return false;
		}
	}).length;
}

// Waits until the streamed read's descriptor is open, proving the read
// is genuinely in flight, on a bounded budget the open clears within a
// few poll ticks, far inside waitForFrame's WAIT_FRAME_ATTEMPTS budget.
async function waitForOpenDescriptor(dir) {
	for (let attempt = 0; attempt < WAIT_OPEN_DESCRIPTOR_ATTEMPTS; attempt++) {
		if (openTranscriptDescriptors(dir) > 0) return;
		await new Promise((resolve) => setTimeout(resolve, 1));
	}
	assert.ok(openTranscriptDescriptors(dir) > 0, "the streamed transcript read never opened the session file");
}

// Waits until the aborted read's descriptor is closed on a budget no
// riding fixture's full read can reach EOF within (the smallest real
// transcript file, ~39 MB, reads in ~170-430 ms here, >3x the
// WAIT_CLOSED_DESCRIPTOR_ATTEMPTS budget), so a reader that ignores
// the abort fails here instead of leaking the fd to EOF.
async function waitForClosedDescriptor(dir) {
	for (let attempt = 0; attempt < WAIT_CLOSED_DESCRIPTOR_ATTEMPTS; attempt++) {
		if (openTranscriptDescriptors(dir) === 0) return;
		await new Promise((resolve) => setTimeout(resolve, 1));
	}
	assert.ok(openTranscriptDescriptors(dir) === 0, "the aborted transcript read left the session file open");
}

const realScoutResult = (thinking) => ({
	agent: "scout",
	agentSource: "user",
	task: "probe",
	exitCode: 0,
	messages: thinking.map(([timestamp, text]) => ({ role: "assistant", timestamp, content: [{ type: "thinking", thinking: text }] })),
	stderr: "",
	stopReason: "end",
	usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, cost: 0, contextTokens: 0, turns: 1 },
});
const realToolResult = (results) =>
	JSON.stringify({
		type: "message",
		message: { role: "toolResult", toolName: "subagent", toolCallId: "call_1", content: [], details: { mode: "single", results } },
	});
// Sizes a real transcript file past every timing budget riding its
// read: each filler line is 64 KB of text without the subagent
// substring, so the scan stays cheap while the read takes real time
// (600 fillers ≈ ~39 MB, ~170-430 ms here; 1_000 ≈ ~65 MB, ~460-600 ms).
// If a margin thins on a faster or loaded machine, raise fillerCount,
// keeping each fixture's full read past the budget it must outlast.
const realFillerLine = JSON.stringify({ type: "message", message: { role: "assistant", timestamp: 9_500, content: [{ type: "text", text: "f".repeat(65_536) }] } });
const writeRealTranscriptFile = (dir, ownThinking, fillerCount) => {
	const sessionFile = join(dir, "session.jsonl");
	writeFileSync(
		sessionFile,
		[JSON.stringify({ type: "session", version: 3, id: "s1" }), realToolResult([realScoutResult(ownThinking)]), ...Array.from({ length: fillerCount }, () => realFillerLine)].join("\n"),
	);
	return sessionFile;
};

// --- hosting: the entry's open key drives ctx.ui.custom as a top-anchored full-width overlay ---

{
	const shortcuts = {};
	let sessionStart = null;
	const piStub = {
		getSettings: () => ({}),
		registerShortcut: (key, binding) => {
			shortcuts[key] = binding;
		},
		on: (event, handler) => {
			if (event === "session_start") sessionStart = handler;
		},
	};
	const { default: extensionMain } = await import("../extensions/periscope/index.ts");
	await extensionMain(piStub);
	await sessionStart();
	assert.equal(shortcuts["alt+n"].description, "Toggle the subagent navigator view");

	// Seed the shared registry and a session transcript before the open
	// handler runs: the view snapshots the shared state at construction,
	// and the t drive below pins that the entry feeds
	// ctx.sessionManager.getSessionFile() into the view's sources.
	const wireDir = mkdtempSync(join(tmpdir(), "pi-navigator-wire-"));
	const wireSessionFile = join(wireDir, "session.jsonl");
	writeFileSync(
		wireSessionFile,
		[
			JSON.stringify({ type: "session", version: 3, id: "s1" }),
			JSON.stringify({
				type: "message",
				message: {
					role: "toolResult",
					toolName: "subagent",
					toolCallId: "call_1",
					content: [],
					details: {
						mode: "single",
						results: [
							{
								agent: "scout",
								agentSource: "user",
								task: "probe",
								exitCode: 0,
								messages: [{ role: "assistant", timestamp: 5_000, content: [{ type: "thinking", thinking: "wired transcript thought" }] }],
								stderr: "",
								stopReason: "end",
								usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, cost: 0, contextTokens: 0, turns: 1 },
							},
						],
					},
				},
			}),
		].join("\n"),
	);
	const sharedState = getSharedDispatchState();
	const wireTask = sharedState.registry.startTask({ mode: "single", prompt: "Task: entry wire probe", now: 1_000 });
	sharedState.registry.startRound(wireTask.id, [{ agent: "scout" }], 1_000);
	sharedState.registry.updateAgent(wireTask.id, 1, 0, { status: "done", finishedAt: 9_000 });

	let capturedOptions = null;
	let capturedFactory = null;
	let resolveCustom;
	const ctx = {
		sessionManager: { getSessionFile: () => wireSessionFile },
		ui: {
			custom: (factory, options) => {
				capturedFactory = factory;
				capturedOptions = options;
				return new Promise((resolve) => {
					resolveCustom = resolve;
				});
			},
			setWidget() {},
		},
	};
	const opening = shortcuts["alt+n"].handler(ctx);
	assert.ok(capturedOptions, "the open handler calls ctx.ui.custom");
	assert.deepEqual(
		capturedOptions,
		{ overlay: true, overlayOptions: { anchor: "top-center", width: "100%", maxHeight: "100%" } },
		"the view hosts as a top-anchored full-width overlay clamped to the full terminal height",
	);

	await shortcuts["alt+n"].handler({
		ui: {
			custom: () => {
				throw new Error("a second open while the view shows must not reach ctx.ui.custom");
			},
			setWidget() {},
		},
	});

	const view = capturedFactory(stubTui(), themeStub, keybindings, () => {});
	assert.ok(view instanceof NavigatorView, "the custom factory builds the navigator view");
	// The seeded task is settled: under the EXT-24-1 settled default the
	// walk expands the settled task row (a no-op before that change),
	// keeping the arrival assertion unchanged.
	view.handleInput(RIGHT);
	view.handleInput(DOWN);
	view.handleInput(RIGHT);
	view.handleInput(DOWN);
	view.handleInput(RIGHT);
	view.handleInput(DOWN);
	assert.ok(view.selectedId.endsWith(":a0"), "the seeded finished agent row is selectable in the entry-built view");
	view.handleInput("t");
	await waitForFrame(view, (frame) => frame.includes("wired transcript thought"));
	assert.ok(
		view.render(120).join("\n").includes("wired transcript thought"),
		"t streams the transcript through the sessionFile source the entry wires from ctx.sessionManager.getSessionFile()",
	);
	view.dispose();
	resolveCustom(undefined);
	await opening;
	rmSync(wireDir, { recursive: true, force: true });
}

// --- a remapped navigatorKey registers, opens, and closes under the configured key ---

{
	const shortcuts = {};
	let sessionStart = null;
	const piStub = {
		getSettings: () => ({ subagentViewer: { navigatorKey: "alt+v" } }),
		registerShortcut: (key, binding) => {
			shortcuts[key] = binding;
		},
		on: (event, handler) => {
			if (event === "session_start") sessionStart = handler;
		},
	};
	const { default: extensionMain } = await import("../extensions/periscope/index.ts");
	await extensionMain(piStub);
	await sessionStart();
	assert.ok(shortcuts["alt+v"], "the remapped navigator key registers as the open shortcut");
	assert.equal(shortcuts["alt+n"], undefined, "the default alt+n does not register once the key is remapped");

	let capturedFactory = null;
	let resolveCustom;
	const ctx = {
		sessionManager: { getSessionFile: () => undefined },
		ui: {
			custom: (factory) => {
				capturedFactory = factory;
				return new Promise((resolve) => {
					resolveCustom = resolve;
				});
			},
			setWidget() {},
		},
	};
	const opening = shortcuts["alt+v"].handler(ctx);
	assert.ok(capturedFactory, "the remapped key's handler hosts the view through ctx.ui.custom");

	let resolveDone;
	const done = new Promise((resolve) => (resolveDone = resolve));
	const view = capturedFactory(stubTui(), themeStub, keybindings, resolveDone);
	view.handleInput(ALT_N);
	assert.equal(await closeOrTimeout(done), CLOSE_NOT_REACHED, "the default alt+n does not close a view the remapped alt+v opened");
	view.handleInput(ALT_V);
	assert.equal(await closeOrTimeout(done), undefined, "the configured alt+v closes the view with the escape-equivalent resolution (done(undefined))");
	view.dispose();
	resolveCustom(undefined);
	await opening;
}

// --- frame budget, full width, tail anchor, indicator, re-anchor on selection change ---

{
	const { registry, task } = scrollFixture();
	await withView({ registry, detachedJobs: [] }, async (view) => {
		// The 300ms poll never fires inside a synchronous suite: refresh()
		// is the exact method the poll interval calls, so registry updates
		// are picked up by calling it directly.
		const poll = () => view.refresh();
		const SCOUT_ID = "t:task-1:r1:a0";
		const MAPPER_ID = "t:task-1:r1:a1";

		view.handleInput(DOWN);
		view.handleInput(DOWN);
		view.handleInput(DOWN);
		assert.equal(view.selectedIndex, 3);
		assert.equal(view.selectedId, MAPPER_ID);

		const frame = view.render(120);
		assert.equal(frame.length, BODY_ROWS + 2, "the frame fills exactly the body budget plus the header and hints lines");
		assert.equal(frame.length, ROWS, "the frame is the full terminal height: the overlay hosts the view full screen");
		for (const line of frame) {
			assert.ok(visibleWidth(line) <= 120, "every rendered line fits the full width");
		}
		const tailRender = frame.join("\n");
		assert.ok(tailRender.includes("log line 29"), "the default view shows the newest output");
		assert.ok(!tailRender.includes("log line 0"), "the default view clips the oldest output");

		view.handleInput(PAGE_UP);
		assert.equal(view.selectedId, MAPPER_ID, "pageUp leaves the selection fixed");
		assert.equal(view.selectedIndex, 3);
		const heldRender = view.render(120).join("\n");
		assert.ok(heldRender.includes("log line 0"), "pageUp reveals the oldest output");
		assert.ok(!heldRender.includes("log line 29"), "pageUp moves the newest output out of the window");
		assert.ok(!heldRender.includes(SCROLL_NEW_INDICATOR), "no indicator before new content arrives");

		view.handleInput(PAGE_DOWN);
		const returnedRender = view.render(120).join("\n");
		assert.ok(returnedRender.includes("log line 29"), "pageDown returns to the tail");
		assert.ok(!returnedRender.includes("log line 0"));

		view.handleInput(PAGE_UP);
		registry.updateAgent(task.id, 1, 1, { activity: [...mapperLog(30), activityEntry(30)] });
		poll();
		const indicatorRender = view.render(120).join("\n");
		assert.ok(indicatorRender.includes(SCROLL_NEW_INDICATOR), "output arriving during a hold shows the indicator");
		assert.ok(indicatorRender.includes("log line 0"), "the held window does not yank on new output");
		assert.ok(!indicatorRender.includes("log line 30"), "the unseen tail stays below the window");

		view.handleInput(DOWN);
		assert.equal(view.selectedId, MAPPER_ID, "down at the last row cannot move the selection");
		view.handleInput(UP);
		assert.equal(view.selectedId, SCOUT_ID, "up moves the tree cursor");
		const scoutRender = view.render(120).join("\n");
		assert.ok(scoutRender.includes("scout note 1"));
		assert.ok(!scoutRender.includes(SCROLL_NEW_INDICATOR), "a selection change re-anchors and clears the indicator");
		view.handleInput(DOWN);
		assert.equal(view.selectedId, MAPPER_ID);
		const reanchoredRender = view.render(120).join("\n");
		assert.ok(reanchoredRender.includes("log line 30"), "returning to the agent re-anchors on its newest output");
		assert.ok(!reanchoredRender.includes("log line 0"), "the re-anchored window clips the oldest output");
		assert.ok(!reanchoredRender.includes(SCROLL_NEW_INDICATOR));

		view.handleInput(HOME);
		const homeRender = view.render(120).join("\n");
		assert.ok(homeRender.includes("log line 0"), "home jumps to the first detail line");
		assert.ok(!homeRender.includes(SCROLL_NEW_INDICATOR), "home with an unchanged tail shows no indicator");

		view.handleInput(END);
		const endRender = view.render(120).join("\n");
		assert.ok(endRender.includes("log line 30"), "end returns to the tail");
		assert.ok(!endRender.includes("log line 0"));
		assert.ok(!endRender.includes(SCROLL_NEW_INDICATOR), "end clears the indicator");
	});
}

// --- the frame is full height for short content and stays fixed across agent switches ---

{
	const registry = createDispatchRegistry();
	const task = registry.startTask({ mode: "single", prompt: "Task: EXT-9-2 frame probe", now: 1_000 });
	registry.startRound(task.id, [{ agent: "scout" }, { agent: "mapper" }], 1_000);
	registry.updateAgent(task.id, 1, 0, { activity: [{ at: 1_100, kind: "text", text: "scout note 0" }] });
	registry.updateAgent(task.id, 1, 1, { activity: mapperLog(30) });
	await withView({ registry, detachedJobs: [] }, async (view) => {
		view.handleInput(DOWN);
		view.handleInput(DOWN);
		assert.equal(view.selectedId, "t:task-1:r1:a0");

		const scoutFrame = view.render(120);
		assert.equal(scoutFrame.length, ROWS, "a short agent's frame still fills the terminal");
		assert.equal(scoutFrame[scoutFrame.length - 2], "", "the body's last row is padding while the detail content is short");

		view.handleInput(DOWN);
		assert.equal(view.selectedId, "t:task-1:r1:a1");
		const mapperFrame = view.render(120);
		assert.equal(mapperFrame.length, ROWS, "switching to a taller agent keeps the frame height fixed");
	});
}

// --- the tool-noise filter: hidden by default, ctrl+t and ctrl+o flip it, the toggle re-anchors ---

{
	const registry = createDispatchRegistry();
	const task = registry.startTask({ mode: "single", prompt: "Task: EXT-7-2 filter probe", now: 1_000 });
	registry.startRound(task.id, [{ agent: "sweeper" }], 1_000);
	registry.updateAgent(task.id, 1, 0, { activity: namedLog(60) });
	await withView({ registry, detachedJobs: [] }, async (view) => {
		view.handleInput(DOWN);
		view.handleInput(DOWN);
		view.handleInput(DOWN);
		assert.equal(view.selectedId, "t:task-1:r1:a0");

		const defaultRender = view.render(120).join("\n");
		assert.ok(!defaultRender.includes("read batch"), "noisy read calls hide under the default filter");
		assert.ok(defaultRender.includes("write batch 59"), "write calls stay visible and the filtered pane follows the newest output");
		assert.ok(defaultRender.includes("tools hidden"), "the header names the default filter state");

		view.handleInput(PAGE_UP);
		const heldRender = view.render(120).join("\n");
		assert.equal(view.scroll.following, false, "pageUp holds the window");
		assert.ok(!heldRender.includes("write batch 59"), "the held window clips the tail");

		view.handleInput(CTRL_T);
		assert.equal(view.scroll.following, true, "the toggle re-anchors the window on the tail");
		assert.equal(view.selectedId, "t:task-1:r1:a0", "the toggle leaves the selection fixed");
		const shownRender = view.render(120).join("\n");
		assert.ok(shownRender.includes("read batch 58"), "ctrl+t reveals the noisy read calls");
		assert.ok(shownRender.includes("write batch 59"), "the re-anchored window follows the newest output again");
		assert.ok(shownRender.includes("tools shown"), "the header names the shown state");

		view.handleInput(CTRL_T);
		const rehiddenRender = view.render(120).join("\n");
		assert.ok(!rehiddenRender.includes("read batch"), "a second ctrl+t hides the noise again");

		view.handleInput(CTRL_O);
		assert.ok(view.render(120).join("\n").includes("read batch 58"), "ctrl+o flips the filter on like ctrl+t");
		view.handleInput(CTRL_O);
		assert.ok(!view.render(120).join("\n").includes("read batch"), "a second ctrl+o hides the noise again");
	});
}

// --- the toggle falls back to the raw keys when the manager lacks the app.tree.filter ids ---

{
	const registry = createDispatchRegistry();
	const task = registry.startTask({ mode: "single", prompt: "Task: EXT-7-5 fallback probe", now: 1_000 });
	registry.startRound(task.id, [{ agent: "reader" }], 1_000);
	registry.updateAgent(task.id, 1, 0, { activity: namedLog(4) });
	const bareKeybindings = new KeybindingsManager({});
	const view = new NavigatorView(stubTui(), themeStub, bareKeybindings, { registry, detachedJobs: [], navigatorKey: "alt+n" }, () => {});
	try {
		view.handleInput(DOWN);
		view.handleInput(DOWN);
		view.handleInput(DOWN);
		assert.equal(view.selectedId, "t:task-1:r1:a0");
		assert.ok(!view.render(120).join("\n").includes("read batch"), "the default filter hides noise regardless of the manager's bindings");
		view.handleInput(CTRL_T);
		assert.ok(view.render(120).join("\n").includes("read batch"), "ctrl+t toggles through the raw-key fallback");
		view.handleInput(CTRL_O);
		assert.ok(!view.render(120).join("\n").includes("read batch"), "ctrl+o toggles through the raw-key fallback");
	} finally {
		view.dispose();
	}
}

// --- thinking entries render dim with a marker prefix, in both filter states ---

{
	const registry = createDispatchRegistry();
	const task = registry.startTask({ mode: "single", prompt: "Task: EXT-7-3 thinking probe", now: 1_000 });
	registry.startRound(task.id, [{ agent: "dreamer" }], 1_000);
	registry.updateAgent(task.id, 1, 0, {
		activity: [
			{ at: 1_100, kind: "text", text: "plain note" },
			{ at: 1_200, kind: "toolCall", name: "read", text: "read a.ts" },
			{ at: 1_300, kind: "toolCall", name: "write", text: "write b.ts" },
			{ at: 1_400, kind: "thinking", text: "weighing options" },
		],
	});
	await withView({ registry, detachedJobs: [] }, async (view) => {
		view.handleInput(DOWN);
		view.handleInput(DOWN);
		view.handleInput(DOWN);
		assert.equal(view.selectedId, "t:task-1:r1:a0");

		const defaultRender = view.render(120).join("\n");
		assert.ok(defaultRender.includes("<dim:… weighing options>"), "a thinking entry renders dim behind the marker");
		assert.ok(defaultRender.includes("<dim:plain note>"), "a text entry renders dim without the marker");
		assert.ok(!defaultRender.includes("<dim:… plain note"), "the marker belongs to thinking lines alone");

		view.handleInput(CTRL_T);
		const shownRender = view.render(120).join("\n");
		assert.ok(shownRender.includes("<dim:… weighing options>"), "thinking keeps its styling with tool noise shown");
		assert.ok(shownRender.includes("read a.ts"), "the toggled state reveals the read call");
	}, stubTui(), dimTaggingTheme);
}

// --- live tasks render their rows above settled ones ---

{
	const registry = createDispatchRegistry();
	const settledTask = registry.startTask({ mode: "single", prompt: "Task: EXT-9-1 settled probe", now: 1_000 });
	registry.startRound(settledTask.id, [{ agent: "early" }], 1_000);
	registry.updateAgent(settledTask.id, 1, 0, { status: "done", finishedAt: 2_000 });
	const liveDetached = {
		id: "job-live",
		mode: "single",
		status: "running",
		agentNames: ["busy"],
		taskPreview: "live detached probe",
		startedAt: 4_000,
	};
	await withView({ registry, detachedJobs: [liveDetached] }, async (view) => {
		const rendered = view.render(120).join("\n");
		const liveIndex = rendered.indexOf("live detached probe");
		const umbrellaIndex = rendered.indexOf("Completed");
		assert.ok(
			liveIndex !== -1 && umbrellaIndex !== -1 && liveIndex < umbrellaIndex,
			"the live task's rows render above the Completed umbrella row",
		);
		assert.ok(!rendered.includes("EXT-9-1"), "the settled task renders no rows outside the umbrella");
	});
}

// --- a held field line survives its value mutating on the next poll (no teleport to the pane head) ---

{
	const registry = createDispatchRegistry();
	const task = registry.startTask({ mode: "single", prompt: "Task: EXT-7-4 field hold probe", now: 1_000 });
	registry.startRound(task.id, [{ agent: "scout" }, { agent: "mapper" }], 1_000);
	const usage = (contextTokens) => ({ turns: 3, input: 100, output: 50, cacheRead: 0, cacheWrite: 0, cost: 0.012, contextTokens });
	registry.updateAgent(task.id, 1, 1, {
		model: "probe-model-9",
		cwd: "/probe/cwd-9",
		usage: usage(900),
		// 36 lines put one pageUp's landing (scrollTop = lines - 35 at the
		// 22-row body budget) on the field block, below the pane header,
		// which is the scenario this block pins.
		activity: mapperLog(36),
	});
	await withView({ registry, detachedJobs: [] }, async (view) => {
		const poll = () => view.refresh();
		const MAPPER_ID = "t:task-1:r1:a1";

		view.handleInput(DOWN);
		view.handleInput(DOWN);
		view.handleInput(DOWN);
		assert.equal(view.selectedId, MAPPER_ID);

		const tailRender = view.render(120).join("\n");
		assert.ok(tailRender.includes("ctx:900"), "the fixture wires the usage summary into the pane");

		view.handleInput(PAGE_UP);
		const heldRender = view.render(120).join("\n");
		assert.equal(view.scroll.following, false, "pageUp holds the window");
		assert.ok(heldRender.includes("tokens: 900"), "one pageUp puts the fields, including tokens, inside the held window");
		assert.ok(!heldRender.includes("log line 27"), "the held window clips the newest activity");

		registry.updateAgent(task.id, 1, 1, { usage: usage(9_800) });
		poll();
		const mutatedRender = view.render(120).join("\n");
		assert.ok(mutatedRender.includes("tokens: 9.8k"), "the mutated field value stays inside the held window");
		assert.ok(!mutatedRender.includes("tokens: 900"), "the stale value leaves the window with the poll");
		assert.ok(!mutatedRender.includes("log line 27"), "the window stays held, not pulled to the tail by the rebuild");
		assert.ok(!mutatedRender.includes("mapper running"), "the window top stays on the held field, not pulled to the pane head");
	});
}

// --- the existing keys keep working: cursor movement and tree toggling ---

await withView({ registry: scrollFixture().registry, detachedJobs: [] }, async (view) => {
	view.handleInput(DOWN);
	view.handleInput(DOWN);
	view.handleInput(DOWN);
	view.handleInput(UP);
	view.handleInput(UP);
	view.handleInput(UP);
	assert.equal(view.selectedId, "t:task-1", "the cursor reaches the task header row");

	view.handleInput(LEFT);
	const collapsedRender = view.render(120).join("\n");
	assert.ok(!collapsedRender.includes("scout"), "collapsing the task hides its agents from the tree");

	view.handleInput(RIGHT);
	const expandedRender = view.render(120).join("\n");
	assert.ok(expandedRender.includes("scout"), "expanding the task shows its agents again");
	assert.ok(expandedRender.includes("mapper"));
});

// --- n/p: the next/previous cursor keys alongside the arrows ---

await withView({ registry: scrollFixture().registry, detachedJobs: [] }, async (view) => {
	view.handleInput("n");
	assert.equal(view.selectedId, "t:task-1:r1", "n moves the cursor to the next entry");
	view.handleInput("n");
	view.handleInput("n");
	assert.equal(view.selectedId, "t:task-1:r1:a1", "n walks down through the tree entries");
	view.handleInput("n");
	assert.equal(view.selectedId, "t:task-1:r1:a1", "n at the last row clamps in place");
	view.handleInput("p");
	assert.equal(view.selectedId, "t:task-1:r1:a0", "p moves the cursor to the previous entry");
	view.handleInput("p");
	view.handleInput("p");
	view.handleInput("p");
	assert.equal(view.selectedId, "t:task-1", "p walks back up through the tree entries");
	view.handleInput("p");
	assert.equal(view.selectedId, "t:task-1", "p at the first row clamps in place");
});

// --- expand/collapse chevrons per kind and state, and the ❯ selection cursor ---

// A chain fixture exposing every expandable kind at once: a live task
// holding a completed round (collapsed by default) and a live round
// (expanded by default) with one agent leaf.
function chevronFixture() {
	const registry = createDispatchRegistry();
	const task = registry.startTask({ mode: "chain", prompt: "Task: EXT-9-9 chevron probe", now: 1_000 });
	registry.startRound(task.id, [{ agent: "scout" }], 1_000);
	registry.updateAgent(task.id, 1, 0, { status: "done", finishedAt: 21_000 });
	registry.startRound(task.id, [{ agent: "worker" }], 22_000);
	registry.updateAgent(task.id, 2, 0, { lastActivity: "$ rg pattern" });
	return registry;
}

await withView({ registry: chevronFixture(), detachedJobs: [] }, async (view) => {
	const stripped = view.render(120).map(stripAnsi);
	const cursorRows = stripped.filter((line) => line.includes("❯"));
	assert.equal(cursorRows.length, 1, "exactly the selected row carries the ❯ cursor");
	assert.ok(cursorRows[0].includes("▾ ⏳ EXT-9-9"), "the selected live task renders the expanded chevron between cursor and status glyph");
	assert.ok(stripped.some((line) => line.includes("▸ ✓ round 1")), "the completed round renders the collapsed chevron before its glyph");
	assert.ok(stripped.some((line) => line.includes("▾ ⏳ round 2")), "the live round renders the expanded chevron");
	const workerLine = stripped.find((line) => line.includes("worker"));
	assert.ok(workerLine && !workerLine.includes("▸") && !workerLine.includes("▾"), "the agent leaf renders no chevron");
	assert.ok(workerLine.startsWith("        ⏳"), "the leaf keeps the chevron column as blank width, its glyph aligned under the rows above");
});

// --- enter toggles the selected row's expansion; agent leaves are a no-op ---

await withView({ registry: chevronFixture(), detachedJobs: [] }, async (view) => {
	const stripped = () => view.render(120).map(stripAnsi);

	assert.ok(stripped().some((line) => line.includes("worker")), "the fixture starts with the live task expanded");
	view.handleInput(ENTER);
	assert.ok(!stripped().some((line) => line.includes("worker")), "enter collapses the selected task row");
	assert.ok(stripped().some((line) => line.includes("▸ ⏳ EXT-9-9")), "the collapsed task row renders the collapsed chevron");

	view.handleInput(ENTER);
	assert.ok(stripped().some((line) => line.includes("worker")), "enter re-expands the collapsed task row");
	assert.ok(stripped().some((line) => line.includes("▾ ⏳ EXT-9-9")), "the re-expanded task row renders the expanded chevron");

	view.handleInput(DOWN);
	assert.equal(view.selectedId, "t:task-1:r1", "the cursor reaches the completed round row");
	view.handleInput(ENTER);
	assert.ok(stripped().some((line) => line.includes("▾ ✓ round 1")), "enter expands the collapsed round row");

	view.handleInput(DOWN);
	assert.equal(view.selectedId, "t:task-1:r1:a0", "the cursor reaches the revealed agent leaf");
	const before = stripped();
	view.handleInput(ENTER);
	const after = stripped();
	assert.equal(view.selectedId, "t:task-1:r1:a0", "enter on a leaf keeps the selection");
	assert.equal(after.length, before.length, "enter on a leaf changes no row count");
	assert.ok(after.some((line) => line.includes("▾ ✓ round 1")), "enter on a leaf leaves the round expanded");

	view.handleInput(UP);
	assert.equal(view.selectedId, "t:task-1:r1", "the cursor returns to the round row");
	view.handleInput(LEFT);
	assert.ok(stripped().some((line) => line.includes("▸ ✓ round 1")), "left still collapses the round after enter expanded it");
});

// --- enter toggles the umbrella row's fold through its collapsed default ---

{
	const registry = createDispatchRegistry();
	const task = registry.startTask({ mode: "single", prompt: "Task: EXT-9-2 umbrella probe", now: 1_000 });
	registry.startRound(task.id, [{ agent: "scout" }], 1_000);
	registry.updateAgent(task.id, 1, 0, { status: "done", finishedAt: 2_000 });
	await withView({ registry, detachedJobs: [] }, async (view) => {
		assert.equal(view.selectedId, "u:completed", "the all-settled tree selects the umbrella row");
		assert.ok(view.render(120).map(stripAnsi).some((line) => line.includes("❯ ▸ ✓ Completed")), "the umbrella row renders its collapsed chevron under the cursor");
		assert.ok(!view.render(120).map(stripAnsi).some((line) => line.includes("scout")), "the umbrella starts folded");
		view.handleInput(ENTER);
		const expanded = view.render(120).map(stripAnsi);
		assert.ok(expanded.some((line) => line.includes("▾ ✓ Completed")), "enter unfolds the umbrella row");
		assert.ok(expanded.some((line) => line.includes("▸ ✓ EXT-9-2")), "the settled task under the umbrella renders its own collapsed chevron");
		view.handleInput(ENTER);
		assert.ok(!view.render(120).map(stripAnsi).some((line) => line.includes("scout")), "a second enter folds the umbrella again");
	});
}

// --- the selected tree row renders a full-line highlight through the theme ---

// The suites' minimal fg/bold theme stubs carry no bg, where the
// highlight degrades to the plain padded row; this ANSI-tagging theme
// pins the real selectedBg path and its full-line pad.
const selectedBgTheme = {
	fg: (_color, text) => text,
	bold: (text) => text,
	bg: (color, text) => (color === "selectedBg" ? `\x1b[47m${text}\x1b[49m` : text),
};

await withView({ registry: chevronFixture(), detachedJobs: [] }, async (view) => {
	const frame = view.render(120);
	const selectedLine = frame.find((line) => line.includes("\x1b[47m"));
	assert.ok(selectedLine, "the selected row renders through the theme's selectedBg background");
	const bare = stripAnsi(sliceByColumn(selectedLine, 0, TREE_W_AT_120));
	assert.ok(bare.includes("❯"), "the highlighted row is the selected row");
	assert.equal(visibleWidth(bare), TREE_W_AT_120, "the highlight pads across the tree pane's full width");
	assert.ok(frame.every((line) => line.includes("\x1b[47m") === stripAnsi(line).includes("❯")), "exactly the selected row carries the highlight");
}, stubTui(), selectedBgTheme);

// The focused-row cursor-marker recut still parks the marker one column
// inside the pane over the new chevron column.
await withView({ registry: chevronFixture(), detachedJobs: [] }, async (view) => {
	view.focused = true;
	const selectedLine = view.render(120).find((line) => line.includes(CURSOR_MARKER));
	assert.ok(selectedLine, "the focused selected row renders the cursor marker");
	const sliced = sliceByColumn(selectedLine, 0, TREE_W_AT_120);
	assert.ok(sliced.includes(CURSOR_MARKER), "the recut parks the marker strictly inside the pane, so it survives the column slice");
	assert.equal(visibleWidth(stripAnsi(sliced)), TREE_W_AT_120, "the pane column stays honestly filled to its width");
});

// Over a bg-capable theme the focused row parks its cursor marker inside
// the selectedBg wrap, so the background runs through the marker's cell
// instead of ending one column short of the pane.
await withView({ registry: chevronFixture(), detachedJobs: [] }, async (view) => {
	view.focused = true;
	const selectedLine = view.render(120).find((line) => line.includes(CURSOR_MARKER));
	assert.ok(selectedLine, "the focused selected row renders the cursor marker");
	assert.ok(selectedLine.includes("\x1b[47m"), "the focused selected row still renders through the theme's selectedBg background");
	const markerAt = selectedLine.indexOf(CURSOR_MARKER);
	assert.ok(markerAt > selectedLine.indexOf("\x1b[47m") && markerAt < selectedLine.indexOf("\x1b[49m"), "the marker rides inside the bg wrap, so the background spans the row's last column");
}, stubTui(), selectedBgTheme);

// --- escape resolves the done callback ---

await withView({ registry: scrollFixture().registry, detachedJobs: [] }, async (view, done) => {
	view.handleInput(ESC);
	assert.equal(await done, undefined, "escape resolves the done callback with undefined");
});

// --- a press of the open key closes the view like escape (the toggle) ---

// While the overlay shows it holds keyboard focus, so the open key
// reaches the view's own input loop, matched by nothing before the
// toggle: the view itself closes on its configured key with the same
// resolution escape produces.
await withView({ registry: scrollFixture().registry, detachedJobs: [] }, async (view, done) => {
	view.handleInput(ALT_N);
	assert.equal(await closeOrTimeout(done), undefined, "a press of the open key closes the view with the escape-equivalent resolution (done(undefined))");
});

// The close is state-blind like escape: it fires while a transcript
// read is in flight (the close's dispose path aborts the read), held
// here by a never-settling injected reader so the loading state is
// deterministic and no file is ever opened.
{
	const registry = createDispatchRegistry();
	const task = registry.startTask({ mode: "single", prompt: "Task: EXT-13-1 toggle probe", now: 1_000 });
	registry.startRound(task.id, [{ agent: "scout" }], 1_000);
	registry.updateAgent(task.id, 1, 0, { status: "done", finishedAt: 9_000 });
	await withView(
		{
			registry,
			detachedJobs: [],
			sessionFile: () => join(tmpdir(), "pi-navigator-toggle", "session.jsonl"),
			readTranscriptLines: () => new Promise(() => {}),
		},
		async (view, done) => {
			view.handleInput(RIGHT);
			view.handleInput(DOWN);
			view.handleInput(RIGHT);
			view.handleInput(DOWN);
			view.handleInput(RIGHT);
			view.handleInput(DOWN);
			assert.equal(view.selectedId, "t:task-1:r1:a0");
			view.handleInput("t");
			assert.ok(view.render(120).join("\n").includes("reading transcript…"), "the fixture holds the transcript-loading state with the read in flight");
			view.handleInput(ALT_N);
			assert.equal(await closeOrTimeout(done), undefined, "the open key closes the view from the transcript-loading state with the escape-equivalent resolution (done(undefined))");
		},
	);
}

// --- the tree pane keeps its "+N more" clip while the detail pane windows ---

{
	const registry = createDispatchRegistry();
	for (let index = 1; index <= 12; index++) {
		const task = registry.startTask({ mode: "single", prompt: `Task: EXT-9-${index} overflow probe`, now: 1_000 });
		registry.startRound(task.id, [{ agent: `agent-${index}` }], 1_000);
	}
	const treeRows = flattenNavigatorTree(buildNavigatorTasks(registry, [], Date.now()), createExpansionState()).length;
	assert.equal(treeRows, 36, "the fixture overflows the body budget from the tree side");
	await withView({ registry, detachedJobs: [] }, async (view) => {
		const poll = () => view.refresh();
		const firstTask = registry.getTask("task-1");
		registry.updateAgent(firstTask.id, 1, 0, { activity: mapperLog(30) });
		poll();

		view.handleInput(DOWN);
		view.handleInput(DOWN);
		assert.equal(view.selectedId, "t:task-1:r1:a0");

		const tailRender = view.render(120).join("\n");
		assert.ok(tailRender.includes("log line 29"), "while following the newest line survives the tree clip");
		assert.ok(tailRender.includes(`… +${treeRows - (BODY_ROWS - 1)} more`), "tree overflow still renders the +N more clip");
		assert.equal(view.render(120).length, BODY_ROWS + 2, "the clip keeps the frame within its budget");

		view.handleInput(PAGE_UP);
		registry.updateAgent(firstTask.id, 1, 0, { activity: [...mapperLog(30), activityEntry(30, 2_000)] });
		poll();
		const indicatorRender = view.render(120).join("\n");
		assert.ok(indicatorRender.includes(SCROLL_NEW_INDICATOR), "the indicator renders inside the clipped budget when it fires");
		assert.ok(indicatorRender.includes(`… +${treeRows - (BODY_ROWS - 1)} more`), "the indicator and the tree clip share the body budget");
		assert.ok(!indicatorRender.includes("log line 30"), "the unseen tail stays below the held window");
		assert.equal(view.render(120).length, BODY_ROWS + 2, "the frame still fits its budget with the indicator up");
	});
}

// >>> EXT-23-1: the tree window follows the cursor with a two-sided clip

{
	const registry = createDispatchRegistry();
	for (let index = 1; index <= 12; index++) {
		const task = registry.startTask({ mode: "single", prompt: `Task: EXT-9-${index} overflow probe`, now: 1_000 });
		registry.startRound(task.id, [{ agent: `agent-${index}` }], 1_000);
	}
	const treeRows = flattenNavigatorTree(buildNavigatorTasks(registry, [], Date.now()), createExpansionState()).length;
	assert.equal(treeRows, 36, "the fixture overflows the body budget from the tree side");
	const tui = stubTui();
	await withView({ registry, detachedJobs: [] }, async (view) => {
		// The visible tree column of a frame: the body region's rows (the
		// frame minus its header and hints lines, minus the clip row when
		// the tree overflows), read down the left pane.
		const treeColumn = (frame) => {
			const rows = frame.slice(1, frame.length - 1);
			const body = rows[rows.length - 1].trimStart().startsWith("…") ? rows.slice(0, -1) : rows;
			return body.map((line) => stripAnsi(sliceByColumn(line, 0, TREE_W_AT_120)).trimEnd());
		};
		const clipText = (frame) => stripAnsi(sliceByColumn(frame[frame.length - 2], 0, TREE_W_AT_120)).trim();

		// Walking down past the fold shifts the window minimally: the
		// selected row renders inside the visible slice and the clip
		// reports what hides on both sides.
		for (let step = 0; step < 21; step++) view.handleInput(DOWN);
		assert.equal(view.selectedIndex, 21, "the cursor walks past the fold");
		const shifted = view.render(120);
		const shiftedTree = treeColumn(shifted);
		assert.equal(shiftedTree.filter((row) => row.includes("❯")).length, 1, "exactly the selected row carries the cursor after the shift");
		assert.ok(shiftedTree.some((row) => row.includes("❯") && row.includes("EXT-9-8")), "the selected row renders inside the shifted window");
		assert.ok(shiftedTree[0].includes("round 1"), "the window shifted minimally, its top row the first hidden row's successor");
		assert.equal(clipText(shifted), "… +1 above · +14 more", "the clip reports hidden rows on both sides of the window");
		assert.equal(shifted.length, BODY_ROWS + 2, "the frame keeps its budget with the window shifted");

		// Walking to the last row bottom-aligns the window: the clip flips
		// to the above-only text and the frame height holds.
		for (let step = 0; step < 14; step++) view.handleInput(DOWN);
		assert.equal(view.selectedIndex, 35, "the cursor reaches the last tree row");
		const bottom = view.render(120);
		const bottomTree = treeColumn(bottom);
		assert.equal(bottomTree.filter((row) => row.includes("❯")).length, 1, "exactly the selected row carries the cursor at the bottom-aligned window");
		assert.ok(bottomTree[bottomTree.length - 1].includes("❯"), "the cursor row is the window's last row");
		assert.equal(clipText(bottom), "… +15 above", "the clip flips to the above-only text at the bottom-aligned window");
		assert.equal(bottom.length, BODY_ROWS + 2, "the frame holds its height at the bottom-aligned window");

		// The paging keys and the wheel page the detail pane only: the tree
		// window and its clip stay fixed. The selected agent carries a long
		// log, so the detail pane has somewhere to page.
		registry.updateAgent("task-12", 1, 0, { activity: mapperLog(30) });
		view.refresh();
		const beforeTree = treeColumn(view.render(120));
		const beforeClip = clipText(view.render(120));
		view.handleInput(PAGE_UP);
		const held = view.render(120);
		assert.ok(held.join("\n").includes("log line 0"), "pageUp pages the detail pane while the tree overflows");
		assert.deepEqual(treeColumn(held), beforeTree, "pageUp leaves the tree window fixed");
		assert.equal(clipText(held), beforeClip, "pageUp leaves the tree clip fixed");
		view.handleInput(PAGE_DOWN);
		assert.ok(view.render(120).join("\n").includes("log line 29"), "pageDown returns the detail pane to the tail");
		view.handleInput(END);
		assert.deepEqual(treeColumn(view.render(120)), beforeTree, "end leaves the tree window fixed");
		const wheel = view.handleMouse(wheelEvent(-15));
		assert.ok(wheel?.handled, "the wheel is claimed");
		assert.ok(view.render(120).join("\n").includes("log line 0"), "the wheel pages the detail pane while the tree overflows");
		assert.deepEqual(treeColumn(view.render(120)), beforeTree, "the wheel leaves the tree window fixed");

		// A shrink resize re-clamps the window around the deep cursor, and
		// growing back re-widens it, both keeping the cursor visible and
		// the frame at the terminal's height.
		tui.terminal.rows = 12;
		const shrunk = view.render(120);
		assert.equal(shrunk.length, 12, "the shrunk frame is exactly the shrunk terminal's height");
		assert.equal(clipText(shrunk), "… +27 above", "the shrunk window re-clamps around the cursor with the above-only clip");
		const shrunkTree = treeColumn(shrunk);
		assert.equal(shrunkTree.length, 9, "the shrunk tree window holds the shrunk viewport's rows");
		assert.equal(shrunkTree.filter((row) => row.includes("❯")).length, 1, "exactly the selected row carries the cursor after the shrink");
		assert.ok(shrunkTree[shrunkTree.length - 1].includes("❯"), "the deep cursor stays visible at the window's shrunk bottom");
		tui.terminal.rows = ROWS;
		const regrown = view.render(120);
		assert.equal(regrown.length, BODY_ROWS + 2, "the regrown frame is exactly the restored terminal's height");
		assert.equal(clipText(regrown), "… +15 above", "the regrown window re-clamps with the above-only clip");
		assert.ok(treeColumn(regrown).some((row) => row.includes("❯") && row.includes("agent-12")), "the cursor row stays visible through the grow");

		// Walking back to the top restores the top-aligned window and the
		// one-sided clip.
		for (let step = 0; step < 35; step++) view.handleInput(UP);
		assert.equal(view.selectedIndex, 0, "the cursor walks back to the first row");
		const restored = view.render(120);
		assert.equal(clipText(restored), `… +${treeRows - (BODY_ROWS - 1)} more`, "walking back to row 0 restores the top-aligned window's one-sided clip");
		assert.ok(treeColumn(restored)[0].includes("EXT-9-1"), "the window is top-aligned again");

		// A three-row terminal collapses the tree viewport to zero rows:
		// consecutive frames must render an identical clip (the stored
		// window start stays pinned, never oscillating between claiming a
		// hidden row above a zero-row window and hiding that claim).
		tui.terminal.rows = 3;
		// Guard green by design at head: the frame-height invariant holds at
		// the degenerate surface — the collapsed terminal renders exactly 3
		// rows, header + clip + hints.
		assert.equal(view.render(120).length, 3, "the collapsed-terminal frame renders exactly header, clip, and hints");
		const collapsedClip = clipText(view.render(120));
		assert.ok(collapsedClip.includes("more"), "the collapsed-viewport frame still clips the overflowing tree");
		assert.equal(clipText(view.render(120)), collapsedClip, "consecutive renders at a three-row terminal carry identical clip text");
	}, tui);
}

// <<< EXT-23-1

// >>> EXT-25-1: expanding under the overflow seam keeps the cursor visible

{
	// Guard green by design: the safety is structural, verified by the
	// EXT-24 seam review (every expansion inserts rows strictly after the
	// cursor row and treeWindowStart's clamp-then-minimal-shift keeps the
	// cursor inside the window through any growth), so this pin holds at
	// head and exists to make a future refactor of treeWindowStart or the
	// flatten order fail loudly instead of breaking
	// expansion-below-the-fold invisibly.
	const registry = createDispatchRegistry();
	for (let live = 1; live <= 8; live++) {
		const task = registry.startTask({ mode: "single", prompt: `Task: EXT-25-${live} live overflow probe`, now: 1_000 });
		registry.startRound(task.id, [{ agent: `live-agent-${live}` }], 1_000);
	}
	for (let settled = 9; settled <= 20; settled++) {
		const task = registry.startTask({ mode: "single", prompt: `Task: EXT-25-${settled} settled overflow probe`, now: 1_000 });
		registry.startRound(task.id, [{ agent: `settled-agent-${settled}` }], 1_000);
		registry.updateAgent(task.id, 1, 0, { status: "done", finishedAt: 2_000 });
	}
	const treeRows = flattenNavigatorTree(buildNavigatorTasks(registry, [], Date.now()), createExpansionState()).length;
	assert.equal(treeRows, 25, "the fixture overflows the window with the umbrella collapsed: the eight live subtrees plus the umbrella row");
	await withView({ registry, detachedJobs: [] }, async (view) => {
		const treeColumn = (frame) => {
			const rows = frame.slice(1, frame.length - 1);
			const body = rows[rows.length - 1].trimStart().startsWith("…") ? rows.slice(0, -1) : rows;
			return body.map((line) => stripAnsi(sliceByColumn(line, 0, TREE_W_AT_120)).trimEnd());
		};
		const clipText = (frame) => stripAnsi(sliceByColumn(frame[frame.length - 2], 0, TREE_W_AT_120)).trim();

		// Walking to the umbrella row scrolls the window past the fold.
		for (let step = 0; step < 24; step++) view.handleInput(DOWN);
		assert.equal(view.selectedId, "u:completed");
		assert.equal(clipText(view.render(120)), "… +4 above", "walking to the umbrella scrolls the window deep, the umbrella row at the window's bottom");

		// Expanding the umbrella while scrolled deep grows the row list
		// below the cursor: the umbrella stays visible and the clip counts
		// match the grown row list.
		view.handleInput(RIGHT);
		assert.equal(view.rows.length, 37, "expanding the umbrella grows the row list by the twelve settled task rows");
		const expandedTree = treeColumn(view.render(120));
		assert.equal(expandedTree.filter((row) => row.includes("❯")).length, 1, "exactly the umbrella row carries the cursor after the expansion");
		assert.ok(expandedTree.some((row) => row.includes("❯") && row.includes("Completed")), "the umbrella row stays visible inside the window its expansion grew");
		assert.equal(clipText(view.render(120)), "… +4 above · +12 more", "the clip reports the grown row list on both sides of the window");
		assert.equal(expandedTree.length + 4 + 12, view.rows.length, "the two-sided clip counts plus the viewport sum to the grown row list");

		// Walking onto the settled rows parks the cursor at the window's
		// bottom; the render pins the scrolled window there, and two ups
		// then lift the target settled task row strictly inside it with
		// room beneath.
		for (let step = 0; step < 5; step++) view.handleInput(DOWN);
		assert.equal(view.selectedId, "t:task-13");
		assert.equal(clipText(view.render(120)), "… +9 above · +7 more", "walking onto the settled rows keeps the window scrolled deep, the settled row at the window's bottom");
		for (let step = 0; step < 2; step++) view.handleInput(UP);
		assert.equal(view.selectedId, "t:task-11");
		assert.equal(clipText(view.render(120)), "… +9 above · +7 more", "the window stays put while the cursor moves within it, the settled task row near its bottom");

		// RIGHT on the settled task row inserts its round row strictly
		// after the cursor: the cursor stays visible inside the window, the
		// insertion renders directly beneath it, and the clip counts match
		// the grown row list.
		view.handleInput(RIGHT);
		assert.equal(view.rows.length, 38, "expanding the settled task grows the row list by its round row");
		const grownTree = treeColumn(view.render(120));
		assert.equal(grownTree.filter((row) => row.includes("❯")).length, 1, "exactly the settled task row carries the cursor after its expansion");
		const cursorPosition = grownTree.findIndex((row) => row.includes("❯"));
		assert.ok(cursorPosition > 0 && cursorPosition < grownTree.length - 1, "the cursor stays visible strictly inside the window");
		assert.ok(grownTree[cursorPosition].includes("EXT-25-11"), "the selected settled task row renders inside the window");
		assert.ok(grownTree[cursorPosition + 1].includes("round 1"), "the expansion's round row renders directly beneath the cursor row, the insertion strictly after it");
		assert.equal(clipText(view.render(120)), "… +9 above · +8 more", "the two-sided clip counts match the grown row list after the settled expansion");
		assert.equal(grownTree.length + 9 + 8, view.rows.length, "the clip counts plus the viewport sum to the grown row list after the settled expansion");
		assert.equal(view.render(120).length, BODY_ROWS + 2, "the frame holds its height across the expansion");
	});
}

// <<< EXT-25-1

// --- a taller resize while held: the window grows over the tail, the marker yields, the hold stays ---

{
	const tui = stubTui();
	const { registry, task } = scrollFixture();
	await withView({ registry, detachedJobs: [] }, async (view) => {
		const poll = () => view.refresh();
		view.handleInput(DOWN);
		view.handleInput(DOWN);
		view.handleInput(DOWN);
		assert.equal(view.selectedId, "t:task-1:r1:a1");

		view.handleInput(PAGE_UP);
		registry.updateAgent(task.id, 1, 1, { activity: [...mapperLog(30), activityEntry(30)] });
		poll();
		assert.ok(view.render(120).join("\n").includes(SCROLL_NEW_INDICATOR), "the marker is up while the tail sits below the window");

		tui.terminal.rows = 60;
		const resizedRender = view.render(120).join("\n");
		assert.ok(resizedRender.includes("log line 30"), "the grown window shows the full tail");
		assert.ok(!resizedRender.includes(SCROLL_NEW_INDICATOR), "the marker suppresses once the newest line is visible");
		assert.equal(view.scroll.following, false, "the resize does not silently reacquire the follow");

		view.handleInput(PAGE_DOWN);
		assert.equal(view.scroll.following, true, "pageDown at the clamped tail reacquires the follow by intent");
		assert.equal(view.scroll.heldTopKey, null, "the reacquire clears the hold");
	}, tui);
}

// --- a shrink resize: the frame tracks the terminal down while following and while held ---

{
	const tui = stubTui();
	const { registry } = scrollFixture();
	await withView({ registry, detachedJobs: [] }, async (view) => {
		const poll = () => view.refresh();
		view.handleInput(DOWN);
		view.handleInput(DOWN);
		view.handleInput(DOWN);
		assert.equal(view.selectedId, "t:task-1:r1:a1", "the block selects the long-activity agent as its premise");

		tui.terminal.rows = 60;
		poll();
		assert.equal(view.render(120).length, 60, "the frame fills the taller terminal before the shrink");

		tui.terminal.rows = 12;
		poll();
		assert.equal(view.render(120).length, 12, "the frame tracks a shrink resize exactly while following");

		view.handleInput(PAGE_UP);
		poll();
		assert.equal(view.scroll.following, false, "the block's pageUp holds the window as its premise");
		assert.equal(view.render(120).length, 12, "the frame tracks a shrink resize exactly while held");
	}, tui);
}

// --- wheel: the signed wheelDelta scrolls the detail pane like the keyboard path, every wheel is claimed, the selection never moves ---

{
	const registry = createDispatchRegistry();
	const task = registry.startTask({ mode: "single", prompt: "Task: EXT-7-6 wheel probe", now: 1_000 });
	registry.startRound(task.id, [{ agent: "mapper" }], 1_000);
	registry.updateAgent(task.id, 1, 0, { activity: mapperLog(120) });
	await withView({ registry, detachedJobs: [] }, async (view) => {
		const poll = () => view.refresh();
		const MAPPER_ID = "t:task-1:r1:a0";

		view.handleInput(DOWN);
		view.handleInput(DOWN);
		assert.equal(view.selectedId, MAPPER_ID);
		view.render(120);
		const tailTop = view.scroll.scrollTop;
		assert.ok(tailTop > WHEEL_MAX_DELTA_LINES, "the fixture is tall enough to tell the per-event clamp from the content clamp");

		assert.deepEqual(view.handleMouse(wheelEvent(-3)), { handled: true }, "wheel up is claimed with handled");
		assert.equal(view.selectedId, MAPPER_ID, "wheel up leaves the selection fixed");
		assert.equal(view.scroll.scrollTop, tailTop - 3, "wheel up moves the window by the signed delta");
		assert.equal(view.scroll.following, false, "wheel up releases the follow like pageUp");

		registry.updateAgent(task.id, 1, 0, { activity: [...mapperLog(120), activityEntry(120)] });
		poll();
		const indicatorRender = view.render(120).join("\n");
		assert.ok(indicatorRender.includes(SCROLL_NEW_INDICATOR), "output arriving during a wheel hold shows the indicator");
		assert.ok(!indicatorRender.includes("log line 120"), "the unseen tail stays below the held window");

		assert.deepEqual(view.handleMouse(wheelEvent(-200, { alt: true })), { handled: true }, "an accelerated alt wheel is claimed");
		assert.equal(view.scroll.scrollTop, tailTop - 3 - WHEEL_MAX_DELTA_LINES, "a pathological delta clamps to the per-event ceiling");
		assert.equal(view.selectedId, MAPPER_ID, "the clamped wheel leaves the selection fixed");
		assert.ok(view.render(120).join("\n").includes(SCROLL_NEW_INDICATOR), "the clamped wheel keeps the hold and its indicator");

		assert.deepEqual(view.handleMouse(wheelEvent(2.9)), { handled: true }, "a fractional wheel is claimed");
		assert.equal(view.scroll.scrollTop, tailTop - 3 - WHEEL_MAX_DELTA_LINES + 2, "a fractional wheel truncs to whole lines");
		assert.notEqual(view.scroll.heldTopKey, null, "the truncated wheel keeps the hold anchored on a real line");

		const heldTopBefore = view.scroll.heldTopKey;
		assert.deepEqual(view.handleMouse(wheelEvent(NaN)), { handled: true }, "a non-finite wheel is claimed");
		assert.equal(view.scroll.scrollTop, tailTop - 3 - WHEEL_MAX_DELTA_LINES + 2, "a non-finite wheel moves nothing");
		assert.equal(view.scroll.heldTopKey, heldTopBefore, "a non-finite wheel leaves the hold anchor untouched");

		assert.equal(view.handleMouse(wheelEvent(-3, { type: "press", button: "left", wheelDelta: undefined })), undefined, "a press passes through unclaimed");
		assert.equal(view.handleMouse(wheelEvent(0, { type: "click", button: "left", wheelDelta: undefined })), undefined, "a click passes through unclaimed");
		assert.equal(view.handleMouse(wheelEvent(0, { type: "move", wheelDelta: undefined })), undefined, "a move passes through unclaimed");
		assert.equal(view.scroll.following, false, "unclaimed events leave the hold untouched");

		assert.deepEqual(view.handleMouse(wheelEvent(WHEEL_MAX_DELTA_LINES)), { handled: true }, "wheel down is claimed");
		assert.equal(view.scroll.following, false, "wheel down short of the tail keeps the hold");
		assert.deepEqual(view.handleMouse(wheelEvent(WHEEL_MAX_DELTA_LINES)), { handled: true }, "a second wheel down is claimed");
		assert.equal(view.scroll.following, true, "wheel down that reaches the tail reacquires the follow");
		assert.equal(view.scroll.heldTopKey, null, "the reacquire clears the hold");
		assert.ok(!view.render(120).join("\n").includes(SCROLL_NEW_INDICATOR), "the reacquire clears the indicator");
		assert.equal(view.selectedId, MAPPER_ID, "wheel down leaves the selection fixed");
	});
}

// --- short content: scroll keys are no-ops and the pane renders as before ---

{
	const detached = {
		id: "job-9",
		mode: "single",
		status: "running",
		agentNames: ["observer"],
		taskPreview: "watch the short probe",
		startedAt: 1_000,
	};
	await withView({ registry: createDispatchRegistry(), detachedJobs: [detached] }, async (view) => {
		view.handleInput(DOWN);
		assert.equal(view.selectedId, "t:job-9:a0");
		const before = view.render(120).join("\n");
		assert.ok(before.includes("observer"));
		assert.ok(!before.includes(SCROLL_NEW_INDICATOR));
		view.handleInput(PAGE_UP);
		view.handleInput(PAGE_DOWN);
		view.handleInput(HOME);
		view.handleInput(END);
		assert.equal(view.render(120).join("\n"), before, "short content keeps every scroll key a no-op");
	});
}

// --- wheel on short content: claimed like every wheel, but the pane render is a no-op ---

{
	const detached = {
		id: "job-wheel",
		mode: "single",
		status: "running",
		agentNames: ["observer"],
		taskPreview: "watch the wheel probe",
		startedAt: 1_000,
	};
	await withView({ registry: createDispatchRegistry(), detachedJobs: [detached] }, async (view) => {
		view.handleInput(DOWN);
		assert.equal(view.selectedId, "t:job-wheel:a0");
		const before = view.render(120).join("\n");
		assert.deepEqual(view.handleMouse(wheelEvent(-3)), { handled: true }, "wheel up on short content is still claimed");
		assert.deepEqual(view.handleMouse(wheelEvent(3)), { handled: true }, "wheel down on short content is still claimed");
		assert.equal(view.scroll.following, true, "short content keeps the follow");
		assert.equal(view.render(120).join("\n"), before, "short content keeps wheel a no-op");
	});
}

// --- live thinking section: full-text blocks below the activity log, thinkingText italic ---

{
	const registry = createDispatchRegistry();
	const task = registry.startTask({ mode: "single", prompt: "Task: EXT-8-1 thinking probe", now: 1_000 });
	registry.startRound(task.id, [{ agent: "dreamer" }], 1_000);
	registry.updateAgent(task.id, 1, 0, {
		activity: [
			{ at: 1_100, kind: "text", text: "plain note" },
			{ at: 1_200, kind: "thinking", text: "snippet thought" },
		],
		thinkingLog: [
			{ at: 1_050, text: "first full thought\n\nsecond line of it" },
			{ at: 1_900, text: "revised full thought" },
		],
	});
	await withView({ registry, detachedJobs: [] }, async (view) => {
		view.handleInput(DOWN);
		view.handleInput(DOWN);
		assert.equal(view.selectedId, "t:task-1:r1:a0");

		const frame = view.render(120).join("\n");
		assert.ok(frame.includes("thinking · live"), "the live thinking section carries its label below the activity log");
		assert.ok(frame.indexOf("plain note") !== -1 && frame.indexOf("plain note") < frame.indexOf("thinking · live"), "the section sits below the activity log");
		assert.ok(frame.includes("<i:<think:first full thought>>"), "a full block renders thinkingText italic, not the dim one-liner styling");
		assert.ok(frame.includes("<i:<think:second line of it>>"), "block source lines render as separate pane lines");
		assert.ok(frame.includes("\u200b"), "a blank source line renders a zero-width space so the paragraph break survives pi-tui's empty-text-is-zero-rows rule");
		assert.ok(frame.includes("<i:<think:revised full thought>>"));
		assert.ok(!frame.includes("… first full thought"), "full blocks carry no truncation marker");
		assert.ok(frame.includes("> … snippet thought"), "the activity log's one-liner keeps its own dim one-liner shape");
	}, stubTui(), thinkingTheme);
}

// --- t keybinding: full thinking from the session transcript on a finished agent ---

{
	const dir = mkdtempSync(join(tmpdir(), "pi-navigator-thinking-"));
	try {
		const sessionFile = join(dir, "session.jsonl");
		const entry = (object) => JSON.stringify(object);
		const scoutResult = (thoughts) => ({
			agent: "scout",
			agentSource: "user",
			task: "probe",
			exitCode: 0,
			messages: thoughts.map((text, index) => ({ role: "assistant", timestamp: 5_000 + index, content: [{ type: "thinking", thinking: text }] })),
			stderr: "",
			stopReason: "end",
			usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, cost: 0, contextTokens: 0, turns: 1 },
		});
		const toolResult = (results) =>
			entry({
				type: "message",
				message: { role: "toolResult", toolName: "subagent", toolCallId: "call_1", content: [], details: { mode: "single", results } },
			});
		const blocks = Array.from({ length: 25 }, (_, i) => `block ${i} thought`);
		writeFileSync(
			sessionFile,
			[
				entry({ type: "session", version: 3, id: "s1" }),
				toolResult([scoutResult(["old run thought"])]),
				toolResult([scoutResult(blocks)]),
				'{"type":"message","message":{"role":"toolRes',
			].join("\n"),
		);

		const registry = createDispatchRegistry();
		const task = registry.startTask({ mode: "single", prompt: "Task: EXT-8-2 transcript probe", now: 1_000 });
		registry.startRound(task.id, [{ agent: "scout" }], 1_000);
		registry.updateAgent(task.id, 1, 0, { status: "done", finishedAt: 9_000, activity: [{ at: 1_100, kind: "text", text: "live note" }], thinkingLog: [{ at: 1_050, text: "live buffer thought" }] });
		const sources = { registry, detachedJobs: [], sessionFile: () => sessionFile };
	await withView(sources, async (view) => {
		const poll = () => view.refresh();
		view.handleInput(RIGHT);
		view.handleInput(DOWN);
		view.handleInput(RIGHT);
		view.handleInput(DOWN);
		view.handleInput(RIGHT);
		view.handleInput(DOWN);
		assert.equal(view.selectedId, "t:task-1:r1:a0");

				view.handleInput("t");
				await waitForFrame(view, (frame) => frame.includes("block 24 thought"));
				const transcriptFrame = view.render(120).join("\n");
				assert.ok(transcriptFrame.includes("block 24 thought"), "t opens the transcript reading view, tail-following its newest block");
				view.handleInput("\x1b[H");
				const transcriptHead = view.render(120).join("\n");
				assert.ok(transcriptHead.includes("full thinking"), "the transcript view carries its label at the pane head");
				assert.ok(transcriptFrame.includes("block 24 thought"), "the transcript view loads thinking beyond the live buffer's caps");
				assert.ok(!transcriptFrame.includes("block 0 thought"), "the latest matching subagent result wins over earlier runs");
				assert.ok(!transcriptFrame.includes("old run thought"), "earlier dispatches of the same agent are discarded");
				assert.ok(!transcriptFrame.includes("live buffer thought"), "the transcript view replaces the live pane body");
				assert.ok(!transcriptFrame.includes("duration:"), "the transcript view replaces the header fields");
				assert.ok(!transcriptFrame.includes("live note"), "the transcript view replaces the activity log");
				view.handleInput("\x1b[F");

				poll();
				assert.ok(view.render(120).join("\n").includes("block 24 thought"), "the transcript view survives polls");

				view.handleInput("t");
				const liveFrame = view.render(120).join("\n");
				assert.ok(liveFrame.includes("duration:"), "a second t returns to the live pane");
				assert.ok(liveFrame.includes("live buffer thought"), "the live thinking section is back");
				assert.ok(!liveFrame.includes("block 24 thought"));

				view.handleInput("t");
				await waitForFrame(view, (frame) => frame.includes("block 24 thought"));
				assert.ok(view.render(120).join("\n").includes("block 24 thought"));
				view.handleInput("\x1b[H");
				assert.ok(view.render(120).join("\n").includes("full thinking"), "t reopens the transcript view");
				view.handleInput("\x1b[F");
				view.handleInput(UP);
				view.handleInput(UP);
				assert.equal(view.selectedId, "t:task-1");
				assert.ok(!view.render(120).join("\n").includes("full thinking"), "moving the cursor clears the transcript view");
				view.handleInput(DOWN);
				assert.ok(view.render(120).join("\n").includes("duration:"), "the live pane is restored after the transcript view clears");
		}, stubTui(), thinkingTheme);

		// A failed agent qualifies as finished for t.
		const chain = registry.startTask({ mode: "chain", prompt: "Task: EXT-8-3 failed probe", now: 20_000 });
		registry.startRound(chain.id, [{ agent: "scout", step: 1 }], 20_000);
		registry.updateAgent(chain.id, 1, 0, { status: "failed", finishedAt: 21_000, result: { exitCode: 1, stopReason: "error" } });
		await withView(sources, async (view) => {
			// Both settled tasks fold under the Completed umbrella: expand it,
			// expand each settled task row (the EXT-24-1 settled default), then
			// expand the rounds to reach the failed agent.
			view.handleInput(RIGHT);
			view.handleInput(DOWN);
			assert.equal(view.selectedId, "t:task-1");
			view.handleInput(RIGHT);
			view.handleInput(DOWN);
			assert.equal(view.selectedId, "t:task-1:r1");
			view.handleInput(RIGHT);
			view.handleInput(DOWN);
			assert.equal(view.selectedId, "t:task-1:r1:a0");
			view.handleInput(DOWN);
			assert.equal(view.selectedId, "t:task-2");
			view.handleInput(RIGHT);
			view.handleInput(DOWN);
			assert.equal(view.selectedId, "t:task-2:r1");
			view.handleInput(RIGHT);
			view.handleInput(DOWN);
			assert.equal(view.selectedId, "t:task-2:r1:a0");
			view.handleInput("t");
			await waitForFrame(view, (frame) => frame.includes("block 24 thought"));
			view.handleInput("\x1b[H");
			assert.ok(view.render(120).join("\n").includes("full thinking"), "t works on a failed agent");
		}, stubTui(), thinkingTheme);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

// --- t scope: the selected round's run window picks that run's record, not the session-latest one ---

{
	const dir = mkdtempSync(join(tmpdir(), "pi-navigator-thinking-window-"));
	try {
		const sessionFile = join(dir, "session.jsonl");
		const scoutResult = (thought, slotTimestamp) => ({
			agent: "scout",
			agentSource: "user",
			task: "probe",
			exitCode: 0,
			messages: [{ role: "assistant", timestamp: slotTimestamp, content: [{ type: "thinking", thinking: thought }] }],
			stderr: "",
			stopReason: "end",
			usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, cost: 0, contextTokens: 0, turns: 1 },
		});
		const windowToolResult = (timestamp, thought, slotTimestamp) =>
			JSON.stringify({
				type: "message",
				message: { role: "toolResult", toolName: "subagent", toolCallId: "call_1", timestamp, content: [], details: { mode: "single", results: [scoutResult(thought, slotTimestamp)] } },
			});
		writeFileSync(
			sessionFile,
			[JSON.stringify({ type: "session", version: 3, id: "s1" }), windowToolResult(5_000, "run one thought", 2_000), windowToolResult(12_000, "run two thought", 9_000)].join("\n"),
		);

		const registry = createDispatchRegistry();
		const task = registry.startTask({ mode: "single", prompt: "Task: EXT-9-1 window probe", now: 1_000 });
		registry.startRound(task.id, [{ agent: "scout" }], 1_000);
		registry.updateAgent(task.id, 1, 0, { status: "done", finishedAt: 5_000 });
		registry.startRound(task.id, [{ agent: "scout" }], 8_000);
		registry.updateAgent(task.id, 2, 0, { status: "done", finishedAt: 12_000 });

		await withView({ registry, detachedJobs: [], sessionFile: () => sessionFile }, async (view) => {
			// The settled task folds under the Completed umbrella: expand it,
			// expand the settled task row, and walk to r1's scout.
			view.handleInput(RIGHT);
			view.handleInput(DOWN);
			assert.equal(view.selectedId, "t:task-1");
			view.handleInput(RIGHT);
			view.handleInput(DOWN);
			assert.equal(view.selectedId, "t:task-1:r1");
			view.handleInput(RIGHT);
			view.handleInput(DOWN);
			assert.equal(view.selectedId, "t:task-1:r1:a0");
			view.handleInput("t");
			await waitForFrame(view, (frame) => frame.includes("run one thought"));
			const runOneFrame = view.render(120).join("\n");
			assert.ok(runOneFrame.includes("run one thought"), "t on the older run shows that run's thinking");
			assert.ok(!runOneFrame.includes("run two thought"), "t on the older run never shows the newer run's thinking");

			view.handleInput("t");
			view.handleInput(DOWN);
			assert.equal(view.selectedId, "t:task-1:r2");
			view.handleInput(RIGHT);
			view.handleInput(DOWN);
			assert.equal(view.selectedId, "t:task-1:r2:a0");
			view.handleInput("t");
			await waitForFrame(view, (frame) => frame.includes("run two thought"));
			const runTwoFrame = view.render(120).join("\n");
			assert.ok(runTwoFrame.includes("run two thought"), "t on the newer run shows the newer run's thinking");
			assert.ok(!runTwoFrame.includes("run one thought"), "t on the newer run never shows the older run's thinking");
		}, stubTui(), thinkingTheme);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

// --- t guard rails: running agents, task rows, and missing transcripts ---

{
	const registry = createDispatchRegistry();
	const task = registry.startTask({ mode: "single", prompt: "Task: EXT-8-4 guard probe", now: 1_000 });
	registry.startRound(task.id, [{ agent: "busy" }, { agent: "done kid" }], 1_000);
	registry.updateAgent(task.id, 1, 0, { status: "running", thinkingLog: [{ at: 1_050, text: "running thought" }] });
	registry.updateAgent(task.id, 1, 1, { status: "done", finishedAt: 2_000 });

	// Running agent: t is a no-op.
	await withView({ registry, detachedJobs: [] }, async (view) => {
		view.handleInput(DOWN);
		view.handleInput(DOWN);
		assert.equal(view.selectedId, "t:task-1:r1:a0");
		const before = view.render(120).join("\n");
		view.handleInput("t");
		assert.equal(view.render(120).join("\n"), before, "t on a running agent is a no-op");
	});

	// Task row: t is a no-op.
	await withView({ registry, detachedJobs: [] }, async (view) => {
		assert.equal(view.selectedId, "t:task-1");
		const before = view.render(120).join("\n");
		view.handleInput("t");
		assert.equal(view.render(120).join("\n"), before, "t on a task row is a no-op");
	});

	// Finished agent without a sessionFile source: a note, not a crash; t toggles back.
	await withView({ registry, detachedJobs: [] }, async (view) => {
		view.handleInput(DOWN);
		view.handleInput(DOWN);
		view.handleInput(DOWN);
		view.handleInput(DOWN);
		assert.equal(view.selectedId, "t:task-1:r1:a1");
		view.handleInput("t");
		const noted = view.render(120).join("\n");
		assert.ok(noted.includes("transcript unavailable"), "a missing sessionFile source renders a note");
		view.handleInput("t");
		assert.ok(view.render(120).join("\n").includes("duration:"), "t toggles back off the note");
	});

	// A source yielding undefined and an unreadable path land on the same note.
	await withView({ registry, detachedJobs: [], sessionFile: () => undefined }, async (view) => {
		view.handleInput(DOWN);
		view.handleInput(DOWN);
		view.handleInput(DOWN);
		view.handleInput(DOWN);
		view.handleInput("t");
		assert.ok(view.render(120).join("\n").includes("transcript unavailable"), "an undefined session file renders the note");
	});
	await withView({ registry, detachedJobs: [], sessionFile: () => join(tmpdir(), "pi-navigator-missing", "no.jsonl") }, async (view) => {
		view.handleInput(DOWN);
		view.handleInput(DOWN);
		view.handleInput(DOWN);
		view.handleInput(DOWN);
		view.handleInput("t");
		await waitForFrame(view, (frame) => frame.includes("transcript unavailable"));
		assert.ok(view.render(120).join("\n").includes("transcript unavailable"), "an unreadable session file renders the note without throwing");
	});
}

// --- t empty states: lookup miss and thinkingless-record notes, each keeping a live buffer's section ---

{
	const dir = mkdtempSync(join(tmpdir(), "pi-navigator-thinking-empty-"));
	try {
		// A transcript holding a subagent record for a different agent only:
		// t on scout lands in the empty state, the finished-detached case
		// whose note must not claim the thinking is gone. The records for
		// quiet and echo hold no thinking parts: t on them lands in the
		// found-but-empty state, where the note must not deny a record the
		// file demonstrably contains.
		const transcriptLine = (toolCallId, agentName, messages) =>
			JSON.stringify({
				type: "message",
				message: { role: "toolResult", toolName: "subagent", toolCallId, content: [], details: { mode: "single", results: [{ agent: agentName, agentSource: "user", task: "probe", exitCode: 0, messages, stderr: "", stopReason: "end", usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, cost: 0, contextTokens: 0, turns: 1 } }] } },
			});
		const sessionFile = join(dir, "session.jsonl");
		writeFileSync(
			sessionFile,
			[
				transcriptLine("call_1", "other", [{ role: "assistant", timestamp: 1, content: [{ type: "thinking", thinking: "other agent thought" }] }]),
				transcriptLine("call_2", "quiet", [{ role: "assistant", timestamp: 2, content: [{ type: "text", text: "quiet words" }] }]),
				transcriptLine("call_3", "echo", [{ role: "assistant", timestamp: 3, content: [{ type: "text", text: "echo words" }] }]),
			].join("\n"),
		);

		const registry = createDispatchRegistry();
		const task = registry.startTask({ mode: "single", prompt: "Task: EXT-8-6 empty-state probe", now: 1_000 });
		registry.startRound(task.id, [{ agent: "scout" }, { agent: "plain" }, { agent: "quiet" }, { agent: "echo" }], 1_000);
		registry.updateAgent(task.id, 1, 0, { status: "done", finishedAt: 9_000, thinkingLog: [{ at: 1_050, text: "detached buffer thought" }] });
		registry.updateAgent(task.id, 1, 1, { status: "done", finishedAt: 9_000 });
		registry.updateAgent(task.id, 1, 2, { status: "done", finishedAt: 9_000 });
		registry.updateAgent(task.id, 1, 3, { status: "done", finishedAt: 9_000, thinkingLog: [{ at: 1_060, text: "echo buffer thought" }] });

		// Lookup miss with a live buffer: the note names the record's absence and the live section stays visible.
		await withView({ registry, detachedJobs: [], sessionFile: () => sessionFile }, async (view) => {
			view.handleInput(RIGHT);
			view.handleInput(DOWN);
			view.handleInput(RIGHT);
			view.handleInput(DOWN);
			view.handleInput(RIGHT);
			view.handleInput(DOWN);
			assert.equal(view.selectedId, "t:task-1:r1:a0");
			view.handleInput("t");
			await waitForFrame(view, (frame) => frame.includes("no transcript record for this agent"));
			const frame = view.render(120).join("\n");
			assert.ok(frame.includes("no transcript record for this agent; showing live buffer"), "the empty note names the record's absence and says the live buffer stands in");
			assert.ok(frame.includes("detached buffer thought"), "the live thinking section survives the transcript lookup miss");
			assert.ok(!frame.includes("other agent thought"), "the miss renders no other agent's record");
		}, stubTui(), thinkingTheme);

		// Lookup miss with an empty buffer: the plain absent-record note.
		await withView({ registry, detachedJobs: [], sessionFile: () => sessionFile }, async (view) => {
			view.handleInput(RIGHT);
			view.handleInput(DOWN);
			view.handleInput(RIGHT);
			view.handleInput(DOWN);
			view.handleInput(RIGHT);
			view.handleInput(DOWN);
			view.handleInput(DOWN);
			assert.equal(view.selectedId, "t:task-1:r1:a1");
			view.handleInput("t");
			await waitForFrame(view, (frame) => frame.includes("no transcript record for this agent"));
			const frame = view.render(120).join("\n");
			assert.ok(frame.includes("no transcript record for this agent"), "the plain empty note names the record's absence");
			assert.ok(!frame.includes("showing live buffer"), "an empty live buffer gets no stand-in note");
			assert.ok(!frame.includes("detached buffer thought"), "another agent's live buffer never leaks into the empty state");
		}, stubTui(), thinkingTheme);

		// A record that exists but holds no thinking: the found-but-empty note
		// names the record's emptiness instead of denying the record exists.
		await withView({ registry, detachedJobs: [], sessionFile: () => sessionFile }, async (view) => {
			view.handleInput(RIGHT);
			view.handleInput(DOWN);
			view.handleInput(RIGHT);
			view.handleInput(DOWN);
			view.handleInput(RIGHT);
			view.handleInput(DOWN);
			view.handleInput(DOWN);
			view.handleInput(DOWN);
			assert.equal(view.selectedId, "t:task-1:r1:a2");
			view.handleInput("t");
			await waitForFrame(view, (frame) => frame.includes("this agent's transcript record holds no thinking"));
			const frame = view.render(120).join("\n");
			assert.ok(frame.includes("this agent's transcript record holds no thinking"), "a found thinkingless record gets the found-but-empty note");
			assert.ok(!frame.includes("no transcript record for this agent"), "the found-but-empty note never denies the record's existence");
			assert.ok(!frame.includes("showing live buffer"), "an empty live buffer gets no stand-in note in the found-but-empty state");
			assert.ok(!frame.includes("quiet words") && !frame.includes("other agent thought"), "no record content or other agent's data leaks into the found-but-empty state");
		}, stubTui(), thinkingTheme);

		// Found-but-empty with a live buffer: the stand-in note plus the retained live section.
		await withView({ registry, detachedJobs: [], sessionFile: () => sessionFile }, async (view) => {
			view.handleInput(RIGHT);
			view.handleInput(DOWN);
			view.handleInput(RIGHT);
			view.handleInput(DOWN);
			view.handleInput(RIGHT);
			view.handleInput(DOWN);
			view.handleInput(DOWN);
			view.handleInput(DOWN);
			view.handleInput(DOWN);
			assert.equal(view.selectedId, "t:task-1:r1:a3");
			view.handleInput("t");
			await waitForFrame(view, (frame) => frame.includes("this agent's transcript record holds no thinking"));
			// render(200): the stand-in note exceeds the detail pane at 120 and would wrap mid-copy, splitting the pinned substring.
			const frame = view.render(200).join("\n");
			assert.ok(frame.includes("this agent's transcript record holds no thinking; showing live buffer"), "a found thinkingless record with a live buffer gets the stand-in note");
			assert.ok(frame.includes("echo buffer thought"), "the live thinking section survives the found-but-empty state");
			assert.ok(!frame.includes("no transcript record for this agent"), "the found-but-empty note never denies the record's existence");
			assert.ok(!frame.includes("echo words"), "the thinkingless record's content never leaks into the pane");
		}, stubTui(), thinkingTheme);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

// --- t streamed read: the loading state and the abort rules ---

// A deferred injected reader: the press must return before the read
// resolves (no synchronous file I/O on the press path), so the pins
// start the read, drive lines into it, and resolve or reject on
// demand. The session file path is never opened by the injected
// reader; the default streamed reader is pinned end-to-end by the
// real-file scenarios above.
function deferredTranscriptReader() {
	const calls = [];
	let resolveRead;
	let rejectRead;
	const reader = (file, onLine, signal) => {
		calls.push({ file, onLine, signal });
		return new Promise((resolve, reject) => {
			resolveRead = resolve;
			rejectRead = reject;
		});
	};
	return { reader, calls, resolve: () => resolveRead(), reject: (error) => rejectRead(error) };
}

{
	const transcriptLine = (agentName, messages) =>
		JSON.stringify({
			type: "message",
			message: {
				role: "toolResult",
				toolName: "subagent",
				toolCallId: "call_1",
				content: [],
				details: {
					mode: "single",
					results: [
						{
							agent: agentName,
							agentSource: "user",
							task: "probe",
							exitCode: 0,
							messages,
							stderr: "",
							stopReason: "end",
							usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, cost: 0, contextTokens: 0, turns: 1 },
						},
					],
				},
			},
		});
	const thinkingRecord = (thought) => [{ role: "assistant", timestamp: 5_000, content: [{ type: "thinking", thinking: thought }] }];
	const wordsRecord = (words) => [{ role: "assistant", timestamp: 5_000, content: [{ type: "text", text: words }] }];

	const registry = createDispatchRegistry();
	const task = registry.startTask({ mode: "single", prompt: "Task: EXT-10-1 stream probe", now: 1_000 });
	registry.startRound(task.id, [{ agent: "scout" }], 1_000);
	registry.updateAgent(task.id, 1, 0, { status: "done", finishedAt: 9_000, thinkingLog: [{ at: 1_050, text: "live buffer thought" }] });
	// The injected reader never opens this path; no temp file or cleanup needed.
	const sessionFile = join(tmpdir(), "pi-navigator-stream", "session.jsonl");
	const streamSources = (reader) => ({ registry, detachedJobs: [], navigatorKey: "alt+n", sessionFile: () => sessionFile, readTranscriptLines: reader });
	const selectScout = (view) => {
		view.handleInput(RIGHT);
		view.handleInput(DOWN);
		view.handleInput(RIGHT);
		view.handleInput(DOWN);
		view.handleInput(RIGHT);
		view.handleInput(DOWN);
		assert.equal(view.selectedId, "t:task-1:r1:a0");
	};

	// Press path: the handler returns with the read still in flight, the
	// loading note renders and survives polls, and the resolved read
	// lands the loaded view.
	{
		const deferred = deferredTranscriptReader();
		await withView(streamSources(deferred.reader), async (view) => {
			selectScout(view);
			view.handleInput("t");
			assert.equal(deferred.calls.length, 1, "the press starts exactly one read");
			assert.equal(deferred.calls[0].file, sessionFile, "the read targets the sessionFile source's path");
			assert.equal(deferred.calls[0].signal.aborted, false, "the read starts with a live abort signal");
			const loadingFrame = view.render(120).join("\n");
			assert.ok(loadingFrame.includes("reading transcript…"), "the press renders the loading note while the read is in flight");
			assert.ok(!loadingFrame.includes("landed thought"), "no transcript content renders before the read resolves");
			view.refresh();
			assert.ok(view.render(120).join("\n").includes("reading transcript…"), "the loading note survives polls");
			deferred.calls[0].onLine(transcriptLine("scout", thinkingRecord("landed thought")));
			deferred.resolve();
			await settle();
			const landedFrame = view.render(120).join("\n");
			assert.ok(landedFrame.includes("landed thought"), "the resolved read lands the loaded transcript view");
			assert.ok(!landedFrame.includes("reading transcript…"), "the loading note clears when the read lands");
		});
	}

	// Re-press mid-read: toggles off, aborts the read, and the abandoned
	// read never lands.
	{
		const deferred = deferredTranscriptReader();
		await withView(streamSources(deferred.reader), async (view) => {
			selectScout(view);
			view.handleInput("t");
			view.handleInput("t");
			const frame = view.render(120).join("\n");
			assert.ok(frame.includes("duration:"), "a second t mid-read toggles back to the live pane");
			assert.ok(!frame.includes("reading transcript…"), "the loading note clears on the re-press");
			assert.equal(deferred.calls[0].signal.aborted, true, "the re-press aborts the in-flight read");
			deferred.resolve();
			await settle();
			assert.ok(!view.render(120).join("\n").includes("landed thought"), "a read aborted by the re-press never lands");
		});
	}

	// Selection change mid-read: aborts and never lands a stale result
	// for a different row.
	{
		const deferred = deferredTranscriptReader();
		await withView(streamSources(deferred.reader), async (view) => {
			selectScout(view);
			view.handleInput("t");
			view.handleInput(UP);
			assert.equal(view.selectedId, "t:task-1:r1");
			assert.equal(deferred.calls[0].signal.aborted, true, "moving the cursor aborts the in-flight read");
			assert.ok(!view.render(120).join("\n").includes("reading transcript…"), "the loading note clears with the cleared selection");
			deferred.calls[0].onLine(transcriptLine("scout", thinkingRecord("landed thought")));
			deferred.resolve();
			await settle();
			const frame = view.render(120).join("\n");
			assert.ok(!frame.includes("landed thought"), "a read aborted by a selection change never lands a stale result");
			assert.ok(!frame.includes("reading transcript…"), "the aborted read's loading note stays gone");
		});
	}

	// Dispose mid-read: aborts; the abandoned read then resolves
	// harmlessly without touching the disposed view.
	{
		const deferred = deferredTranscriptReader();
		const view = new NavigatorView(stubTui(), themeStub, keybindings, streamSources(deferred.reader), () => {});
		selectScout(view);
		view.handleInput("t");
		view.dispose();
		assert.equal(deferred.calls[0].signal.aborted, true, "disposing the view aborts the in-flight read");
		deferred.calls[0].onLine(transcriptLine("scout", thinkingRecord("landed thought")));
		deferred.resolve();
		await settle();
	}

	// A failed read lands on the unavailable note (parity with the
	// synchronous catch it replaces), and t toggles back off it.
	{
		const deferred = deferredTranscriptReader();
		await withView(streamSources(deferred.reader), async (view) => {
			selectScout(view);
			view.handleInput("t");
			deferred.reject(new Error("read boom"));
			await settle();
			const frame = view.render(120).join("\n");
			assert.ok(frame.includes("session transcript unavailable"), "a failed read renders the unavailable note");
			assert.ok(!frame.includes("reading transcript…"), "the loading note clears when the read fails");
			view.handleInput("t");
			assert.ok(view.render(120).join("\n").includes("duration:"), "t toggles back off the unavailable note");
		});
	}

	// Terminal-state parity through the injected reader: a record with no
	// thinking parts lands on the found-but-empty note; a miss (only
	// another agent's record) lands on the record-absence note.
	{
		const deferred = deferredTranscriptReader();
		await withView(streamSources(deferred.reader), async (view) => {
			selectScout(view);
			view.handleInput("t");
			deferred.calls[0].onLine(transcriptLine("scout", wordsRecord("scout finished wordlessly")));
			deferred.resolve();
			await settle();
			const frame = view.render(120).join("\n");
			assert.ok(frame.includes("this agent's transcript record holds no thinking"), "a landed thinkingless record gets the found-but-empty note");
			assert.ok(!frame.includes("scout finished wordlessly"), "the thinkingless record's content never leaks into the pane");
		});
	}
	{
		const deferred = deferredTranscriptReader();
		await withView(streamSources(deferred.reader), async (view) => {
			selectScout(view);
			view.handleInput("t");
			deferred.calls[0].onLine(transcriptLine("other", thinkingRecord("other agent thought")));
			deferred.resolve();
			await settle();
			const frame = view.render(120).join("\n");
			assert.ok(frame.includes("no transcript record for this agent"), "a landed miss gets the record-absence note");
			assert.ok(!frame.includes("other agent thought"), "the miss never renders another agent's record");
		});
	}
}

// --- t abort through the default reader: the real stream closes mid-read ---

{
	const dir = mkdtempSync(join(tmpdir(), "pi-navigator-thinking-abort-"));
	try {
		// The 1_000-filler file (~65 MB, ~460-600 ms here) keeps the read
		// well past waitForClosedDescriptor's WAIT_CLOSED_DESCRIPTOR_ATTEMPTS
		// budget: the streamed read must still be in flight when the pin
		// re-presses, and an un-aborted read cannot reach EOF within the
		// budget.
		const blocks = Array.from({ length: 25 }, (_, i) => [5_000 + i, `block ${i} thought`]);
		const sessionFile = writeRealTranscriptFile(dir, blocks, 1_000);

		const registry = createDispatchRegistry();
		const task = registry.startTask({ mode: "single", prompt: "Task: EXT-10-1 abort probe", now: 1_000 });
		registry.startRound(task.id, [{ agent: "scout" }], 1_000);
		registry.updateAgent(task.id, 1, 0, { status: "done", finishedAt: 9_000, thinkingLog: [{ at: 1_050, text: "live buffer thought" }] });
		await withView({ registry, detachedJobs: [], sessionFile: () => sessionFile }, async (view) => {
			view.handleInput(RIGHT);
			view.handleInput(DOWN);
			view.handleInput(RIGHT);
			view.handleInput(DOWN);
			view.handleInput(RIGHT);
			view.handleInput(DOWN);
			assert.equal(view.selectedId, "t:task-1:r1:a0");
			view.handleInput("t");
			assert.ok(view.render(120).join("\n").includes("reading transcript…"), "the press renders the loading note through the default reader");
			await waitForOpenDescriptor(dir);
			view.handleInput("t");
			const liveFrame = view.render(120).join("\n");
			assert.ok(liveFrame.includes("duration:"), "a second t mid-read toggles back to the live pane through the default reader");
			assert.ok(!liveFrame.includes("reading transcript…"), "the loading note clears on the re-press");
			assert.ok(!liveFrame.includes("block 24 thought"), "no transcript content renders after the re-press");
			await waitForClosedDescriptor(dir);
			for (let attempt = 0; attempt < 25; attempt++) {
				await new Promise((resolve) => setTimeout(resolve, 2));
				const lateFrame = view.render(120).join("\n");
				assert.ok(!lateFrame.includes("reading transcript…"), "no second read starts on the re-press");
				assert.ok(!lateFrame.includes("block 24 thought"), "the aborted read never lands late");
			}
		});
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

// --- t through the default reader is capped at the open-time byte length: a record appended mid-read never lands ---

{
	const dir = mkdtempSync(join(tmpdir(), "pi-navigator-thinking-cap-"));
	try {
		// The own record sits at the press-time head of the file: its slot's
		// span (5_000, 5_024) sits inside the run's widened window. The
		// appended sibling ends at 5_030, later than the own end and closer
		// to the row's finishedAt 9_000, so under an uncapped feed it wins
		// under the latest-end rule and under the closest-end rule alike;
		// only a feed capped at the open-time length excludes it. The
		// 600-filler read (~39 MB, ~170-430 ms here) stays past the ~50 ms
		// append point and inside waitForFrame's WAIT_FRAME_ATTEMPTS budget.
		const sessionFile = writeRealTranscriptFile(dir, [[5_000, "own pressed thought"], [5_024, "own pressed second block"]], 600);

		const registry = createDispatchRegistry();
		const task = registry.startTask({ mode: "single", prompt: "Task: EXT-12-1 cap probe", now: 1_000 });
		registry.startRound(task.id, [{ agent: "scout" }], 1_000);
		registry.updateAgent(task.id, 1, 0, { status: "done", finishedAt: 9_000, thinkingLog: [{ at: 1_050, text: "live buffer thought" }] });
		await withView({ registry, detachedJobs: [], sessionFile: () => sessionFile }, async (view) => {
			view.handleInput(RIGHT);
			view.handleInput(DOWN);
			view.handleInput(RIGHT);
			view.handleInput(DOWN);
			view.handleInput(RIGHT);
			view.handleInput(DOWN);
			assert.equal(view.selectedId, "t:task-1:r1:a0");
			view.handleInput("t");
			assert.ok(view.render(120).join("\n").includes("reading transcript…"), "the press renders the loading note through the default reader");
			await waitForOpenDescriptor(dir);
			// The open event's dispatch can lag the kernel-visible fd by a poll
			// tick, so an immediate append can precede the cap's capture and be
			// included in the open-time size. Settle a bounded 50 ms (a few
			// ticks, still under a third of the ~170-430 ms read) before appending so the
			// append lands mid-read past an already-captured cap.
			await new Promise((resolve) => setTimeout(resolve, 50));
			assert.ok(view.render(120).join("\n").includes("reading transcript…"), "the read is still in flight at the append point");
			appendFileSync(sessionFile, `\n${realToolResult([realScoutResult([[5_030, "appended mid-read thought"]])])}`);
			await waitForFrame(view, (frame) => !frame.includes("reading transcript…"));
			const landed = view.render(120).join("\n");
			assert.ok(landed.includes("full thinking"), "the capped read lands on the reading view");
			assert.ok(landed.includes("own pressed thought"), "the capped read lands the press-time record's own slot");
			assert.ok(!landed.includes("appended mid-read thought"), "a same-name record appended mid-read never lands");
			await waitForClosedDescriptor(dir);
		});
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

// --- a close via the open key while the default reader is mid-flight: the close's dispose aborts the read and it never lands ---

{
	const dir = mkdtempSync(join(tmpdir(), "pi-navigator-thinking-close-"));
	try {
		// The own record sits at the file head, before the filler, so its
		// thinking is fed to the scanner before the close aborts the read,
		// making a guard-broken landing observable in the late frames. The
		// 600-filler read (~39 MB, ~170-430 ms here) stays past
		// waitForClosedDescriptor's WAIT_CLOSED_DESCRIPTOR_ATTEMPTS budget
		// (>3x margin): a close whose dispose fails to abort the read cannot
		// reach EOF within it.
		const sessionFile = writeRealTranscriptFile(dir, [[5_000, "close pin thought"], [5_024, "close pin second block"]], 600);

		const registry = createDispatchRegistry();
		const task = registry.startTask({ mode: "single", prompt: "Task: EXT-14-1 close pin probe", now: 1_000 });
		registry.startRound(task.id, [{ agent: "scout" }], 1_000);
		registry.updateAgent(task.id, 1, 0, { status: "done", finishedAt: 9_000, thinkingLog: [{ at: 1_050, text: "live buffer thought" }] });

		let resolveDone;
		const done = new Promise((resolve) => (resolveDone = resolve));
		// The close mirrors the host's showExtensionCustom close callback
		// (resolve(result); component?.dispose?.()): the view resolves done
		// and the callback then synchronously disposes it, the link the
		// suite cannot instantiate but this pin composes the real mid-flight
		// read into.
		const view = new NavigatorView(
			stubTui(),
			themeStub,
			keybindings,
			{ registry, detachedJobs: [], navigatorKey: "alt+n", sessionFile: () => sessionFile },
			(result) => {
				resolveDone(result);
				view.dispose();
			},
		);
		view.handleInput(RIGHT);
		view.handleInput(DOWN);
		view.handleInput(RIGHT);
		view.handleInput(DOWN);
		view.handleInput(RIGHT);
		view.handleInput(DOWN);
		assert.equal(view.selectedId, "t:task-1:r1:a0");
		view.handleInput("t");
		assert.ok(view.render(120).join("\n").includes("reading transcript…"), "the press renders the loading note through the default reader");
		await waitForOpenDescriptor(dir);
		view.handleInput(ALT_N);
		assert.equal(await closeOrTimeout(done), undefined, "the open key closes the view mid-read with the escape-equivalent resolution (done(undefined))");
		await waitForClosedDescriptor(dir);
		await settle();
		for (let attempt = 0; attempt < 25; attempt++) {
			await new Promise((resolve) => setTimeout(resolve, 2));
			const lateFrame = view.render(120).join("\n");
			assert.ok(!lateFrame.includes("close pin thought"), "the read aborted by the close never lands late");
		}
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

// --- hints line: the longer hints line truncates inside a narrow width ---

await withView({ registry: createDispatchRegistry(), detachedJobs: [] }, async (view) => {
	const HINTS = "↑/↓/n/p move · ←/→ collapse/expand · enter toggle · tab next task · pgup/pgdn scroll · ctrl+t tools · t thinking · esc close";
	const lines = view.render(30);
	assert.ok(visibleWidth(HINTS) > 30, "the hints line actually exceeds the narrow width");
	assert.equal(lines[lines.length - 1], truncateToWidth(HINTS, 30), "the hints line truncates, not overflows");
	for (const line of lines) {
		assert.ok(visibleWidth(line) <= 30, "every line fits the narrow width");
	}
});

// >>> EXT-17 V1: the umbrella hides settled rows until expanded, keeps detail and t reachable
{
	const dir = mkdtempSync(join(tmpdir(), "pi-navigator-v1-"));
	try {
		const sessionFile = join(dir, "session.jsonl");
		writeFileSync(
			sessionFile,
			[
				JSON.stringify({ type: "session", version: 3, id: "s1" }),
				JSON.stringify({
					type: "message",
					message: {
						role: "toolResult",
						toolName: "subagent",
						toolCallId: "call_1",
						content: [],
						details: {
							mode: "single",
							results: [
								{
									agent: "early",
									agentSource: "user",
									task: "probe",
									exitCode: 0,
									messages: [{ role: "assistant", timestamp: 1_500, content: [{ type: "thinking", thinking: "revealed thought" }] }],
									stderr: "",
									stopReason: "end",
									usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, cost: 0, contextTokens: 0, turns: 1 },
								},
							],
						},
					},
				}),
			].join("\n"),
		);

		const registry = createDispatchRegistry();
		const settledTask = registry.startTask({ mode: "single", prompt: "Task: EXT-17-1 view fold probe", now: 1_000 });
		registry.startRound(settledTask.id, [{ agent: "early" }], 1_000);
		registry.updateAgent(settledTask.id, 1, 0, { status: "done", finishedAt: 2_000, activity: [{ at: 1_100, kind: "text", text: "early note" }] });
		await withView({ registry, detachedJobs: [], sessionFile: () => sessionFile }, async (view) => {
			const collapsed = view.render(120).join("\n");
			assert.deepEqual(view.rows.map((row) => row.id), ["u:completed"], "the collapsed tree holds the umbrella row alone");
			assert.ok(collapsed.includes("Completed"), "the collapsed umbrella row renders");
			assert.ok(!collapsed.includes("early"), "the settled agent row stays hidden behind the umbrella");
			assert.ok(collapsed.includes("dispatches: 1"), "the umbrella detail names the settled dispatch count");
			assert.ok(collapsed.includes("single · 1s"), "the umbrella detail lists one member line per settled dispatch");

			view.handleInput("t");
			assert.equal(view.render(120).join("\n"), collapsed, "t on the umbrella row is a no-op");

			view.handleInput(RIGHT);
			const expanded = view.render(120).join("\n");
			assert.ok(expanded.includes("EXT-17-1"), "right expands the umbrella and reveals the settled task row");
			assert.ok(expanded.includes("Completed"), "the umbrella row stays visible when expanded");

			view.handleInput(LEFT);
			assert.deepEqual(view.rows.map((row) => row.id), ["u:completed"], "left collapses the umbrella again");

			// The t affordance survives the fold: expand, expand the settled
			// task row (the EXT-24-1 settled default), walk to the finished
			// agent, stream its transcript.
			view.handleInput(RIGHT);
			view.handleInput(DOWN);
			assert.equal(view.selectedId, `t:${settledTask.id}`);
			view.handleInput(RIGHT);
			view.handleInput(DOWN);
			assert.equal(view.selectedId, `t:${settledTask.id}:r1`);
			view.handleInput(RIGHT);
			assert.ok(view.render(120).join("\n").includes("early"), "the settled agent row renders under the expanded umbrella");
			view.handleInput(DOWN);
			assert.equal(view.selectedId, `t:${settledTask.id}:r1:a0`);
			view.handleInput("t");
			await waitForFrame(view, (frame) => frame.includes("revealed thought"));
			assert.ok(view.render(120).join("\n").includes("full thinking"), "t still streams the revealed finished agent's transcript");
		});
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}
// <<< EXT-17 V1

// >>> EXT-17 V2: a task settling mid-session clamps the selection onto a surviving row
{
	const registry = createDispatchRegistry();
	const settlingTask = registry.startTask({ mode: "single", prompt: "Task: EXT-17-1 settle clamp probe", now: 1_000 });
	registry.startRound(settlingTask.id, [{ agent: "settler" }], 1_000);
	const earlierTask = registry.startTask({ mode: "single", prompt: "Task: EXT-17-2 earlier probe", now: 500 });
	registry.startRound(earlierTask.id, [{ agent: "prior" }], 500);
	registry.updateAgent(earlierTask.id, 1, 0, { status: "done", finishedAt: 800 });
	await withView({ registry, detachedJobs: [] }, async (view) => {
		// The poll never fires inside a synchronous suite: refresh() is the
		// exact method the 300ms interval calls, so the settle is picked up
		// by calling it directly (bounded, never an unbounded wait).
		view.handleInput(DOWN);
		assert.equal(view.selectedId, `t:${settlingTask.id}:r1`);
		view.handleInput(DOWN);
		assert.equal(view.selectedId, `t:${settlingTask.id}:r1:a0`);

		registry.updateAgent(settlingTask.id, 1, 0, { status: "done", finishedAt: 2_000 });
		view.refresh();
		const frame = view.render(120);
		assert.ok(frame.join("\n").includes("Completed"), "the settled tree renders the umbrella");
		const surviving = view.rows[view.selectedIndex];
		assert.ok(surviving, "the clamped selection lands on a surviving row");
		assert.equal(surviving.id, view.selectedId, "the adopted selection names a rendered row");
		const model = resolveDetailModel(surviving, view.tasks);
		assert.notEqual(model.kind, "empty", "the adopted row's detail model resolves");
		assert.ok(frame.length > 0, "the view renders after the settle clamp");
	});
}
// <<< EXT-17 V2

// >>> EXT-24-1: an expanded live task folds to its row under the expanded umbrella when it settles; the folded row's detail keeps the prompt and member lines
{
	const registry = createDispatchRegistry();
	const liveTask = registry.startTask({ mode: "single", prompt: "Task: EXT-24-1 fold on settle probe\n\nsecond prompt line", now: 1_000 });
	registry.startRound(liveTask.id, [{ agent: "runner" }], 1_000);
	registry.updateAgent(liveTask.id, 1, 0, { activity: [{ at: 1_100, kind: "text", text: "runner note" }] });
	const settledTask = registry.startTask({ mode: "single", prompt: "Task: EXT-24-1 already settled probe", now: 500 });
	registry.startRound(settledTask.id, [{ agent: "prior" }], 500);
	registry.updateAgent(settledTask.id, 1, 0, { status: "done", finishedAt: 800 });
	await withView({ registry, detachedJobs: [] }, async (view) => {
		assert.deepEqual(
			view.rows.map((row) => row.id),
			[`t:${liveTask.id}`, `t:${liveTask.id}:r1`, `t:${liveTask.id}:r1:a0`, "u:completed"],
			"the fixture opens live-expanded above the collapsed umbrella",
		);
		view.handleInput(DOWN);
		view.handleInput(DOWN);
		view.handleInput(DOWN);
		assert.equal(view.selectedId, "u:completed");
		view.handleInput(RIGHT);
		assert.deepEqual(
			view.rows.map((row) => row.id),
			[`t:${liveTask.id}`, `t:${liveTask.id}:r1`, `t:${liveTask.id}:r1:a0`, "u:completed", `t:${settledTask.id}`],
			"the expanded umbrella reveals the already-settled task as its row alone",
		);

		registry.updateAgent(liveTask.id, 1, 0, { status: "done", finishedAt: 2_000 });
		view.refresh();
		assert.deepEqual(
			view.rows.map((row) => row.id),
			["u:completed", `t:${liveTask.id}`, `t:${settledTask.id}`],
			"the settled live task folds to its task row alone under the expanded umbrella",
		);

		// The fold hides rows, not information: selecting the folded row
		// still renders the prompt section and the round member line
		// (guard: the detail model reads task views, never rendered rows).
		view.handleInput(DOWN);
		assert.equal(view.selectedId, `t:${liveTask.id}`);
		const frame = view.render(120).join("\n");
		assert.ok(frame.includes("prompt"), "the folded task row's detail renders the prompt section");
		assert.ok(frame.includes("second prompt line"), "the folded task row's detail renders the assignment's source text");
		assert.ok(frame.includes("round 1"), "the folded task row's detail still lists its rounds as member lines");
	});
}
// <<< EXT-24-1 (fold on settle)

// >>> EXT-19 V1, re-anchored by EXT-22: the task detail renders the job's full source text, stable across polls
{
	const registry = createDispatchRegistry();
	// A long assignment: its section alone overflows the body budget, so the
	// pane pages (the members block is the pane tail since EXT-22 removed the
	// derived activity line). The first line stays marker-free: the fallback
	// label is built from the prompt's first words, so head markers must not
	// live inside it.
	const prompt = [
		"You are the worker for this assignment; read every directive line before touching anything.",
		"",
		...Array.from({ length: 29 }, (_, index) => `directive marker ${String(index + 2).padStart(2, "0")}`),
	].join("\n");
	const task = registry.startTask({ mode: "single", prompt, now: 1_000 });
	registry.startRound(task.id, [{ agent: "worker" }], 1_000);
	registry.updateAgent(task.id, 1, 0, { activity: [{ at: 1_100, kind: "text", text: "worker note" }] });
	await withView({ registry, detachedJobs: [] }, async (view) => {
		const poll = () => view.refresh();
		assert.equal(view.selectedId, "t:task-1", "the fixture opens on the task row");

		// The pane follows the pane tail by default, so the prompt head above is clipped.
		const tailFrame = view.render(120).join("\n");
		assert.ok(!tailFrame.includes("marker 02"), "the tail view clips the prompt section's head");
		assert.ok(!tailFrame.includes("worker note"), "the task pane renders no derived latest-activity line from its agents");

		view.handleInput(HOME);
		const headFrame = view.render(120).join("\n");
		assert.ok(headFrame.includes("prompt"), "the section label renders below the header");
		assert.ok(headFrame.includes("directive marker 02"), "each source line renders as its own pane line");
		assert.ok(headFrame.includes("\u200b"), "a blank source line renders a zero-width space so the paragraph break survives");
		// Guard green by design at base: the tail sections were already clipped
		// in the held head window before the activity removal. "mode: single" is
		// the detail pane's fields line: the tree pane renders the mode bare,
		// so the substring isolates the tail sections (fields, then members).
		assert.ok(!headFrame.includes("mode: single"), "the held head view clips the fields-and-members tail below");

		// A held window does not drift while the immutable prompt section re-renders on a poll.
		registry.updateAgent(task.id, 1, 0, { activity: [{ at: 1_100, kind: "text", text: "worker note" }, { at: 6_000, kind: "text", text: "worker newer note" }] });
		poll();
		const stableFrame = view.render(120).join("\n");
		assert.ok(stableFrame.includes("marker 02"), "the held window stays on the prompt section across the poll");
		assert.ok(!stableFrame.includes("worker newer note"), "the polled streamed activity stays off the task pane (no derived activity line)");
		view.handleInput(END);
		const endRender = view.render(120).join("\n");
		assert.ok(endRender.includes("mode: single"), "end returns the pane to the tail, the fields and members block");
		assert.ok(!endRender.includes("worker newer note"), "the tail holds no derived activity line");
	});
}

// Source lines render dim through the theme, one styled span per source line.
{
	const registry = createDispatchRegistry();
	const task = registry.startTask({ mode: "single", prompt: "first short line\n\nthird short line", now: 1_000 });
	registry.startRound(task.id, [{ agent: "worker" }], 1_000);
	await withView({ registry, detachedJobs: [] }, async (view) => {
		const frame = view.render(120).join("\n");
		assert.ok(frame.indexOf("prompt") < frame.indexOf("<dim:first short line>"), "the section label sits above its source lines");
		assert.ok(frame.includes("<dim:first short line>"), "a source line renders as one dim styled span");
		assert.ok(frame.includes("<dim:third short line>"), "each source line carries its own styled span");
		assert.ok(frame.includes("\u200b"), "a blank source line renders a zero-width space so the paragraph break survives");
	}, stubTui(), dimTaggingTheme);
}

// PI-2: the prompt section's render boundary caret-spells each source
// line's C0 bytes inside the dim span while the model keeps the raw
// text; no raw control byte reaches the frame, the blank-line
// zero-width convention is unchanged, and a control-only line renders
// its spellings rather than the blank marker.
{
	const registry = createDispatchRegistry();
	const task = registry.startTask({ mode: "single", prompt: "watch\x1b line\n\n\x07alone", now: 1_000 });
	registry.startRound(task.id, [{ agent: "worker" }], 1_000);
	await withView({ registry, detachedJobs: [] }, async (view) => {
		const frame = view.render(120).join("\n");
		assert.ok(frame.includes("<dim:watch^[ line>"), "a control-bearing source line renders its caret spelling inside the dim span");
		assert.ok(frame.includes("<dim:^Galone>"), "a control-only source line renders its spellings rather than the blank-line marker");
		assert.equal(frame.includes("\x1b"), false, "no raw ESC reaches the frame");
		assert.equal(frame.includes("\x07"), false, "no raw BEL reaches the frame");
		assert.ok(frame.includes("\u200b"), "the blank-line zero-width-space convention is unchanged");
	}, stubTui(), dimTaggingTheme);
}

// A task whose source text is empty renders no prompt section.
{
	const registry = createDispatchRegistry();
	const task = registry.startTask({ mode: "single", prompt: "", now: 1_000 });
	registry.startRound(task.id, [{ agent: "quiet" }], 1_000);
	registry.updateAgent(task.id, 1, 0, { activity: [{ at: 1_100, kind: "text", text: "quiet note" }] });
	await withView({ registry, detachedJobs: [] }, async (view) => {
		assert.equal(view.selectedId, "t:task-1");
		const frame = view.render(120).join("\n");
		// Guard green by design at base: the fields section rendered before the
		// activity removal too. "mode: single" is detail-pane-only wording (the
		// tree renders the mode bare), so it proves the pane renders.
		assert.ok(frame.includes("mode: single"), "the empty-source task still renders its detail pane (the fields and members sections)");
		assert.ok(!frame.includes("quiet note"), "no derived latest-activity line renders on the task pane");
		assert.ok(!frame.includes("prompt"), "an empty source text renders no prompt section");
	});
}
// <<< EXT-19 V1

// >>> EXT-19 V2: an overlong tree row ends in an honest ellipsis and fits its pane width
{
	const registry = createDispatchRegistry();
	registry.startTask({ mode: "single", prompt: "Summarize the reconciliation report for the fourth quarter and list every mismatch found by the auditor", now: 1_000 });
	registry.startRound(registry.getTask("task-1").id, [{ agent: "worker" }], 1_000);
	await withView({ registry, detachedJobs: [] }, async (view) => {
		assert.equal(view.selectedId, "t:task-1", "the fixture opens on the long-label task row");
		const frame = view.render(120);
		const rowLine = frame.find((line) => line.includes("Summarize the reconciliation"));
		assert.ok(rowLine, "the fixture renders the overlong tree row");
		const row = stripAnsi(sliceByColumn(rowLine, 0, TREE_W_AT_120));
		assert.ok(row.trimEnd().endsWith("…"), "the overlong row ends in an honest ellipsis instead of a silent cut");
		assert.ok(visibleWidth(row.trimEnd()) <= TREE_W_AT_120, "the truncated row fits its pane width");
		const joined = frame.join("\n");
		assert.ok(joined.includes("auditor"), "the cut tail stays readable where there is room: the detail pane renders the full assignment");
		assert.ok(!joined.includes("… +"), "the fixture does not ride the tree-overflow clip");
		assert.ok(frame[frame.indexOf(rowLine) + 1].includes("round 1"), "the next tree row renders on the following line: one row per row, no wrap continuation");
	});
}
// <<< EXT-19 V2

// >>> EXT-19 V3: the focused selected row's cursor marker survives the ellipsis cut
{
	const registry = createDispatchRegistry();
	registry.startTask({ mode: "single", prompt: "Summarize the reconciliation report for the fourth quarter and list every mismatch found by the auditor", now: 1_000 });
	registry.startRound(registry.getTask("task-1").id, [{ agent: "worker" }], 1_000);
	await withView({ registry, detachedJobs: [] }, async (view) => {
		view.focused = true;
		assert.equal(view.selectedId, "t:task-1");
		const frame = view.render(120);
		const markerLine = frame.find((line) => line.includes(CURSOR_MARKER));
		assert.ok(markerLine, "the focused selected row renders the cursor marker");
		assert.ok(frame.join("").split(CURSOR_MARKER).length - 1 === 1, "exactly the selected row carries the marker");
		const row = stripAnsi(sliceByColumn(markerLine, 0, TREE_W_AT_120));
		assert.ok(row.trimEnd().endsWith("…"), "the marker rides the truncated row's honest ellipsis");
		assert.ok(markerLine.indexOf(CURSOR_MARKER) > markerLine.indexOf("…"), "the marker sits after the cut, at the row's end cell");
		assert.ok(visibleWidth(row.trimEnd()) <= TREE_W_AT_120, "the marker-carrying row still fits its pane width");
	});
}
// <<< EXT-19 V3

// >>> EXT-19 V3 (exactly fit): a focused row whose natural width equals the pane width recuts without a false ellipsis
{
	const registry = createDispatchRegistry();
	// A single-mode task row composes as cursor (2 columns) + chevron (1)
	// + separator (1) + glyph (the running ⏳ measures 2) + separator (1)
	// + label + " · single" (9), so a 36-character label lands the
	// composed row at exactly treeW (52 at 120 columns).
	registry.startTask({ mode: "single", prompt: "focused row exactly fits".padEnd(36, "x"), now: 1_000 });
	registry.startRound(registry.getTask("task-1").id, [{ agent: "worker" }], 1_000);
	await withView({ registry, detachedJobs: [] }, async (view) => {
		view.focused = true;
		assert.equal(view.selectedId, "t:task-1");
		const frame = view.render(120);
		const markerLine = frame.find((line) => line.includes(CURSOR_MARKER));
		assert.ok(markerLine, "the exactly-fitting focused row renders the cursor marker");
		assert.ok(frame.join("").split(CURSOR_MARKER).length - 1 === 1, "exactly the selected row carries the marker");
		const row = stripAnsi(sliceByColumn(markerLine, 0, TREE_W_AT_120));
		assert.ok(!row.includes("…"), "the full row fit, so no ellipsis claims a cut that never happened");
		assert.equal(visibleWidth(row.trimEnd()), TREE_W_AT_120 - 1, "the row recuts one column short, reserving the marker's column");
	});
}
// <<< EXT-19 V3 (exactly fit)

// >>> PI-5: the detail pane's remaining model-authored surfaces caret-spell at the render boundary

// The activity lines: a control-bearing fixture rides the real registry
// mint (extractActivityLog), whose whitespace collapse eats the
// whitespace C0 exactly like the label mint while non-whitespace C0
// survives into entry.text, so the render boundary must spell the
// survivors in both styled branches (text/toolCall and thinking kinds).
{
	const registry = createDispatchRegistry();
	const task = registry.startTask({ mode: "single", prompt: "Task: PI-5 activity probe", now: 1_000 });
	registry.startRound(task.id, [{ agent: "worker" }], 1_000);
	const mintMessages = [
		{ role: "assistant", timestamp: 1_100, content: [{ type: "text", text: "worker\x07 note" }] },
		{ role: "assistant", timestamp: 1_200, content: [{ type: "thinking", thinking: "quiet\x1b thought" }] },
		{ role: "assistant", timestamp: 1_300, content: [{ type: "toolCall", name: "bash", arguments: { command: "rg pattern\x0e" } }] },
	];
	registry.updateAgent(task.id, 1, 0, { activity: extractActivityLog(mintMessages) });
	await withView({ registry, detachedJobs: [] }, async (view) => {
		view.handleInput(RIGHT);
		view.handleInput(DOWN);
		view.handleInput(RIGHT);
		view.handleInput(DOWN);
		view.handleInput(RIGHT);
		view.handleInput(DOWN);
		assert.equal(view.selectedId, "t:task-1:r1:a0");
		const frame = view.render(120).join("\n");
		assert.ok(frame.includes("<dim:worker^G note>"), "a control-bearing text entry renders its caret spelling inside the dim span");
		assert.ok(frame.includes("<dim:… quiet^[ thought>"), "a thinking-kind entry renders its spellings inside the styled span after the marker");
		assert.ok(frame.includes("$ rg pattern^N"), "a toolCall entry renders the mint's describeToolCall text with its spellings");
		assert.equal(frame.includes("\x07"), false, "no raw BEL reaches the frame");
		assert.equal(frame.includes("\x1b"), false, "no raw ESC reaches the frame");
		assert.equal(frame.includes("\x0e"), false, "no raw SO reaches the frame");
	}, stubTui(), dimTaggingTheme);
}

// The thinking lines on both feed paths: the live buffer and the
// transcript read route through the same thinkingLines render point, so
// one fixture pins both. The trim truthiness stays on the raw source
// line: a blank line keeps the zero-width marker and a control-only
// line renders its spellings; the scroll keys' anchors (the line keys)
// stay on the raw text and are never rendered.
{
	const dir = mkdtempSync(join(tmpdir(), "pi-navigator-thinking-escape-"));
	try {
		const transcriptLine = (thoughts) =>
			JSON.stringify({
				type: "message",
				message: { role: "toolResult", toolName: "subagent", toolCallId: "call_1", content: [], details: { mode: "single", results: [{ agent: "worker", agentSource: "user", task: "probe", exitCode: 0, messages: thoughts.map((text, index) => ({ role: "assistant", timestamp: 2_000 + index, content: [{ type: "thinking", thinking: text }] })), stderr: "", stopReason: "end", usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, cost: 0, contextTokens: 0, turns: 1 } }] } },
			});
		const sessionFile = join(dir, "session.jsonl");
		writeFileSync(sessionFile, [transcriptLine(["transcript\x07 thought"])].join("\n"));

		const registry = createDispatchRegistry();
		const task = registry.startTask({ mode: "single", prompt: "Task: PI-5 thinking probe", now: 1_000 });
		registry.startRound(task.id, [{ agent: "worker" }], 1_000);
		registry.updateAgent(task.id, 1, 0, { status: "done", finishedAt: 9_000, thinkingLog: [{ at: 1_050, text: "spelled\x07thought\n\n\x07" }] });
		await withView({ registry, detachedJobs: [], sessionFile: () => sessionFile }, async (view) => {
			view.handleInput(RIGHT);
			view.handleInput(DOWN);
			view.handleInput(RIGHT);
			view.handleInput(DOWN);
			view.handleInput(RIGHT);
			view.handleInput(DOWN);
			assert.equal(view.selectedId, "t:task-1:r1:a0");
			const liveFrame = view.render(120).join("\n");
			assert.ok(liveFrame.includes("<i:<think:spelled^Gthought>>"), "a control-bearing live-buffer line renders its spelling inside the thinkingText italic span");
			assert.ok(liveFrame.includes("<i:<think:^G>>"), "a control-only source line renders its spellings rather than the blank marker");
			assert.ok(liveFrame.includes("\u200b"), "the blank-line zero-width-space convention is unchanged");
			assert.equal(liveFrame.includes("\x07"), false, "no raw BEL reaches the live frame");

			view.handleInput("t");
			await waitForFrame(view, (frame) => frame.includes("<i:<think:transcript^G thought>>"));
			const transcriptFrame = view.render(120).join("\n");
			assert.ok(transcriptFrame.includes("<i:<think:transcript^G thought>>"), "the transcript feed path spells its control-bearing thinking inside the same styling");
			assert.equal(transcriptFrame.includes("\x07"), false, "no raw BEL reaches the transcript frame");
		}, stubTui(), thinkingTheme);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

// The field values: the model-authored error value spells inside the
// dim span while every control-free value renders byte-identically (the
// helper's identity property, so no per-field classification exists).
{
	const registry = createDispatchRegistry();
	const task = registry.startTask({ mode: "single", prompt: "Task: PI-5 fields probe", now: 1_000 });
	registry.startRound(task.id, [{ agent: "worker" }], 1_000);
	registry.updateAgent(task.id, 1, 0, {
		status: "failed",
		finishedAt: 9_000,
		cwd: "/repo",
		result: { exitCode: 1, stopReason: "error", errorMessage: "provider\x07 unreachable" },
	});
	await withView({ registry, detachedJobs: [] }, async (view) => {
		view.handleInput(RIGHT);
		view.handleInput(DOWN);
		view.handleInput(RIGHT);
		view.handleInput(DOWN);
		view.handleInput(RIGHT);
		view.handleInput(DOWN);
		assert.equal(view.selectedId, "t:task-1:r1:a0");
		const frame = view.render(120).join("\n");
		assert.ok(frame.includes("error: <dim:provider^G unreachable>"), "a control-bearing error field value renders its spellings inside the dim span");
		assert.ok(frame.includes("cwd: <dim:/repo>"), "a control-free field value renders byte-identically");
		assert.equal(frame.includes("\x07"), false, "no raw BEL reaches the frame");
	}, stubTui(), dimTaggingTheme);
}

// The result line: the failed determination stays on the raw text (the
// glyph is a machine decision on a machine-known prefix) while the
// rendered text spells the provider-authored stopReason's control
// bytes; the completed line renders unchanged.
{
	const registry = createDispatchRegistry();
	const task = registry.startTask({ mode: "single", prompt: "Task: PI-5 result probe", now: 1_000 });
	registry.startRound(task.id, [{ agent: "worker" }, { agent: "steady" }], 1_000);
	registry.updateAgent(task.id, 1, 0, { status: "failed", finishedAt: 9_000, result: { exitCode: 1, stopReason: "error\x07surge" } });
	registry.updateAgent(task.id, 1, 1, { status: "done", finishedAt: 9_000 });
	await withView({ registry, detachedJobs: [] }, async (view) => {
		view.handleInput(RIGHT);
		view.handleInput(DOWN);
		view.handleInput(RIGHT);
		view.handleInput(DOWN);
		view.handleInput(RIGHT);
		view.handleInput(DOWN);
		assert.equal(view.selectedId, "t:task-1:r1:a0");
		const failedFrame = view.render(120).join("\n");
		assert.ok(failedFrame.includes("✗ failed (error^Gsurge)"), "a control-bearing stopReason renders the failure line with its spellings");
		assert.equal(failedFrame.includes("\x07"), false, "no raw BEL reaches the frame");
		view.handleInput(DOWN);
		assert.equal(view.selectedId, "t:task-1:r1:a1");
		assert.ok(view.render(120).join("\n").includes("✓ completed"), "the completed line renders unchanged");
	}, stubTui(), dimTaggingTheme);
}
// <<< PI-5

console.log("periscope-view: all assertions passed");
