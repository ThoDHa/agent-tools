/**
 * Subagent Tool - Delegate tasks to specialized agents
 *
 * Spawns a separate `pi` process for each subagent invocation,
 * giving it an isolated context window.
 *
 * Supports three modes:
 *   - Single: { agent: "name", task: "..." }
 *   - Parallel: { tasks: [{ agent: "name", task: "..." }, ...] }
 *   - Chain: { chain: [{ agent: "name", task: "... {previous} ..." }, ...] }
 *
 * Every mode also supports detach: true, which registers the dispatch in a
 * session-scoped job registry, returns job IDs immediately, and delivers
 * results later via the jobs tool or a wake on completion.
 *
 * Every spawned child carries fence-ask provisioning: a uuid v4 spawn
 * token registered in the shared grant ledger before the child starts
 * (the parent's serving loop admits only asks from tokens it issued)
 * and released when the child exits, the parent session's forwarding
 * root (minted once per process on the shared ledger state, under the
 * tmpdir subtree), a PISCOPE_EXTRA_ROOTS composed by
 * inheritedExtraRootsEnvValue from the parent's full granted scope:
 * config, overlay, env, the parent's own runtime grants, plus the
 * parent session cwd when the dispatch cwd differs, and the parent's
 * current fence posture stamped into PISCOPE_FENCE_POSTURE
 * (extensions/fence-ask/posture.ts), so a child dispatched from a
 * disarmed parent starts disarmed and an armed parent's dispatch
 * stays armed. The stamp carries both states explicitly, overwriting
 * any inherited value, so a nested dispatch can never leak a
 * grandparent's posture into a grandchild; the stamp is a snapshot,
 * not a floor (the child's /fence on re-arms; a child's own
 * FENCE_DISABLE launch env keeps precedence). Grants another child
 * obtained through a forwarded ask never compose here; they dedup at
 * ask time. Inheritance is dispatch-time: a parent grant after a
 * child spawned reaches it only through the ask channel.
 * Uses JSON mode to capture structured output from subagents.
 *
 * Provider routing (EXT-43): the tracked provider-groups.json and the
 * untracked provider-routing.local.json sidecar declare named groups
 * mapping agent names to provider/model strings plus the default
 * group; both load once per session (a /reload re-reads them) into the
 * session working state the /provider command mutates. The spawn site
 * resolves the effective model per dispatch through
 * resolveDispatchRuntime — per-agent override, active group entry,
 * frontmatter model, parent session default — so a switch applies to
 * the next dispatch of every agent. Registry nodes carry the routing
 * origin the periscope display surfaces render.
 */

import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import type { AgentToolResult, ThinkingLevel } from "@earendil-works/pi-agent-core";
import type { Message } from "@earendil-works/pi-ai";
import { StringEnum } from "@earendil-works/pi-ai";
import {
	CONFIG_DIR_NAME,
	type CustomMessageEntryDraft,
	type ExtensionAPI,
	type ExtensionCommandContext,
	formatReadLineRange,
	getAgentDir,
	getMarkdownTheme,
} from "@earendil-works/pi-coding-agent";
import { Container, Markdown, Spacer, Text } from "@earendil-works/pi-tui";
import { Type } from "typebox";
import { type AgentConfig, type AgentScope, discoverAgents, formatAgentRosterForPrompt } from "./agents.ts";
import { COMPLETION_FILE_ENV } from "./completion-writer.ts";
import { releasePromptDir, writePromptToTempFile } from "./prompt-temp.ts";
import { childProvisioningEnv } from "../fence-ask/ask-wire.ts";
import { childPostureEnvFragment } from "../fence-ask/posture.ts";
import { ensureForwardingServer } from "../fence-ask/serve.ts";
import {
	ensureForwardingRoot,
	inheritedExtraRootsEnvValue,
	parentGrantedDirectories,
	registerLiveChild,
	releaseChild,
} from "../fence-ask/grant-ledger.ts";
import { EXTRA_ROOTS_ENV, fenceExtraRootSources, type FenceExtraRootSources } from "../workspace-fence.ts";
import {
	extractActivityLog,
	extractLastActivity,
	extractThinkingLog,
	formatDuration,
	formatTaskPreview,
	formatUsageSummary,
	getSharedDispatchState,
	mergeAgentUpdate,
	statusGlyph,
	upsertDetachedJobSnapshot,
	type DispatchAgentNode,
	type DispatchAgentUpdate,
	type DispatchRegistry,
} from "./registry.ts";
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
	type JobsLedgerEntry,
	type JobsLedgerFile,
	type JobsLedgerSlotSeed,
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
} from "./jobs-ledger.ts";
import {
	buildDispatchRoutingInput,
	buildProviderStatusText,
	createRoutingSession,
	loadProviderGroupsConfig,
	loadProviderRoutingState,
	matchesAvailableModel,
	parseProviderCommandArgs,
	resolveAgentRouting,
	ROUTING_STATE_FILENAME,
	type RoutingInput,
	type RoutingOrigin,
	type RoutingSession,
} from "./routing.ts";

const MAX_PARALLEL_TASKS = 8;
const MAX_CONCURRENCY = 4;
const COLLAPSED_ITEM_COUNT = 10;
const PER_TASK_OUTPUT_CAP = 50 * 1024;
const DEFAULT_HARD_TIMEOUT_MS = 60 * 60 * 1000;
const SUBAGENT_HARD_TIMEOUT_MS = resolveHardTimeoutMs();
const MAX_RUNNING_DETACHED_JOBS = 4;
const JOBS_WAIT_DEFAULT_TIMEOUT_S = 120;
const JOBS_WAIT_MAX_TIMEOUT_S = 900;
const JOB_ERROR_PREVIEW_CHARS = 200;
const JOB_RESULT_CUSTOM_TYPE = "subagent-job-result";
const FAILED_TASK_STOP_REASON = "timeout";
// The watcher tick's two dead-finalize wordings. The dead arm's sentence
// is a liveness fact its recheck verified; the bound arm's is not (the
// pid may still probe alive: a parent-dead orphan still working, a
// wedged child the dead parent can no longer kill, a recycled pid), so
// it words the outcome honestly instead of borrowing the liveness claim.
const TICK_DEAD_RESULT_SUMMARY = "child process no longer running; no result was recorded; check the board for any deposit";
const TICK_DEAD_ERROR = "child process not alive at the watcher check";
const TICK_BOUND_RESULT_SUMMARY = "run outlived the settle bound; outcome unknown; check the board for any deposit";
const TICK_BOUND_ERROR = "run exceeded the settle bound without a settle record";
// The completion-writer extension loaded into provisioned detached
// children via -e, resolved beside this module the way workspace-fence
// resolves its vendor assets: an absolute path, stable across any child
// cwd, naming the child side of the uniform reload-and-restart settle
// convention.
const COMPLETION_WRITER_PATH = fileURLToPath(new URL("./completion-writer.ts", import.meta.url));
// Fallback cadence for the re-armed completion watcher's slow tick. The
// fs.watch fast path on the ledger's directory is the primary signal; the
// unref'd interval exists for the events fs.watch cannot see (a child
// dying writes nothing to the ledger, so the liveness recheck rides the
// tick) and for platforms where the watch handle failed to open.
const JOBS_WATCHER_TICK_MS = 2000;
// The shutdown reasons that end or replace the session identity the
// detached jobs belong to; reload and resume are the same session
// continuing and keep the children alive (the Q2 ruling).
const SHUTDOWN_ABORT_REASONS = new Set<string>(["quit", "new", "fork"]);
// The session-start reasons that continue the same session identity:
// their ledger is read and its live entries re-adopted into this
// instance's registry. startup, new, and fork begin a fresh registry
// and keep today's clear (the Q1/Q2 rulings).
const SESSION_START_READOPT_REASONS = new Set<string>(["reload", "resume"]);

// SUBAGENT_TIMEOUT_MS raises the per-child hard timeout for legitimately
// long single-child work; it is floored at the default so the env var
// stays raise-only and the no-infinite-hang guarantee keeps holding, and
// capped at 2^31-1 ms because Node collapses a larger setTimeout delay
// to 1 ms, which would kill every child as an instant bogus timeout.
function resolveHardTimeoutMs(): number {
	const raw = Number(process.env.SUBAGENT_TIMEOUT_MS);
	if (!Number.isFinite(raw) || raw <= 0) return DEFAULT_HARD_TIMEOUT_MS;
	return Math.min(Math.max(raw, DEFAULT_HARD_TIMEOUT_MS), 2_147_483_647);
}

function formatUsageStats(
	usage: {
		input: number;
		output: number;
		cacheRead: number;
		cacheWrite: number;
		cost: number;
		contextTokens?: number;
		turns?: number;
	},
	model?: string,
): string {
	const summary = formatUsageSummary(usage);
	if (!model) return summary;
	return summary ? `${summary} ${model}` : model;
}

function formatToolCall(
	toolName: string,
	args: Record<string, unknown>,
	themeFg: (color: any, text: string) => string,
): string {
	const shortenPath = (p: string) => {
		const home = os.homedir();
		return p.startsWith(home) ? `~${p.slice(home.length)}` : p;
	};

	switch (toolName) {
		case "bash": {
			const command = (args.command as string) || "...";
			const preview = command.length > 60 ? `${command.slice(0, 60)}...` : command;
			return themeFg("muted", "$ ") + themeFg("toolOutput", preview);
		}
		case "read": {
			const rawPath = (args.file_path || args.path || "...") as string;
			const filePath = shortenPath(rawPath);
			const lineRange = formatReadLineRange(args.offset, args.limit);
			let text = themeFg("accent", filePath);
			if (lineRange) {
				text += themeFg("warning", lineRange);
			}
			return themeFg("muted", "read ") + text;
		}
		case "write": {
			const rawPath = (args.file_path || args.path || "...") as string;
			const filePath = shortenPath(rawPath);
			const content = (args.content || "") as string;
			const lines = content.split("\n").length;
			let text = themeFg("muted", "write ") + themeFg("accent", filePath);
			if (lines > 1) text += themeFg("dim", ` (${lines} lines)`);
			return text;
		}
		case "edit": {
			const rawPath = (args.file_path || args.path || "...") as string;
			return themeFg("muted", "edit ") + themeFg("accent", shortenPath(rawPath));
		}
		case "ls": {
			const rawPath = (args.path || ".") as string;
			return themeFg("muted", "ls ") + themeFg("accent", shortenPath(rawPath));
		}
		case "find": {
			const pattern = (args.pattern || "*") as string;
			const rawPath = (args.path || ".") as string;
			return themeFg("muted", "find ") + themeFg("accent", pattern) + themeFg("dim", ` in ${shortenPath(rawPath)}`);
		}
		case "grep": {
			const pattern = (args.pattern || "") as string;
			const rawPath = (args.path || ".") as string;
			return (
				themeFg("muted", "grep ") +
				themeFg("accent", `/${pattern}/`) +
				themeFg("dim", ` in ${shortenPath(rawPath)}`)
			);
		}
		default: {
			const argsStr = JSON.stringify(args);
			const preview = argsStr.length > 50 ? `${argsStr.slice(0, 50)}...` : argsStr;
			return themeFg("accent", toolName) + themeFg("dim", ` ${preview}`);
		}
	}
}

interface UsageStats {
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite: number;
	cost: number;
	contextTokens: number;
	turns: number;
}

interface SingleResult {
	agent: string;
	agentSource: "user" | "project" | "unknown";
	task: string;
	exitCode: number;
	messages: Message[];
	stderr: string;
	usage: UsageStats;
	model?: string;
	thinkingLevel?: ThinkingLevel;
	stopReason?: string;
	errorMessage?: string;
	step?: number;
}

interface SubagentDetails {
	mode: "single" | "parallel" | "chain";
	agentScope: AgentScope;
	projectAgentsDir: string | null;
	results: SingleResult[];
}

interface JobStatusSnapshot {
	id: string;
	mode: DetachedJob["mode"];
	agents: string[];
	status: JobStatus;
	collected: boolean;
	elapsedMs: number;
}

interface JobWaitSnapshot extends JobStatusSnapshot {
	results: SingleResult[];
}

function getFinalOutput(messages: Message[]): string {
	for (let i = messages.length - 1; i >= 0; i--) {
		const msg = messages[i];
		if (msg.role === "assistant") {
			for (const part of msg.content) {
				if (part.type === "text") return part.text;
			}
		}
	}
	return "";
}

function isFailedResult(result: SingleResult): boolean {
	return (
		result.exitCode !== 0 || result.stopReason === "error" || result.stopReason === "aborted" || result.stopReason === FAILED_TASK_STOP_REASON
	);
}

/**
 * Streaming-or-final result snapshot converted into the shared
 * state's agent-node update (exitCode -1 = still running): status,
 * last-activity one-liner for the strip, the recent-activity log for
 * the navigator's detail pane, model and effective cwd for the
 * detail header, usage, and the result snapshot. Both publishers
 * share this conversion: the blocking paths via syncRegistryAgent,
 * the detached wiring via its slot nodes.
 */
function agentUpdateFromResult(result: SingleResult, cwd: string | undefined, now: number): DispatchAgentUpdate {
	const finished = result.exitCode !== -1;
	return {
		status: !finished ? "running" : isFailedResult(result) ? "failed" : "done",
		lastActivity: extractLastActivity(result.messages),
		activity: extractActivityLog(result.messages),
		thinkingLog: extractThinkingLog(result.messages),
		model: result.model,
		thinkingLevel: result.thinkingLevel,
		cwd,
		usage: { ...result.usage },
		result: { exitCode: result.exitCode, stopReason: result.stopReason, errorMessage: result.errorMessage },
		finishedAt: finished ? now : undefined,
	};
}

/**
 * Publish one streaming or final result snapshot into the dispatch
 * registry (exitCode -1 = still running). The blocking single,
 * parallel, and chain paths call this from their update callbacks and
 * after each agent completes, keeping the ambient strip live. `cwd`
 * is the agent's effective working directory for the detail header.
 */
function syncRegistryAgent(
	registry: DispatchRegistry,
	taskId: string,
	roundIndex: number,
	slot: number,
	result: SingleResult | undefined,
	cwd: string | undefined,
): void {
	if (!result) return;
	registry.updateAgent(taskId, roundIndex, slot, agentUpdateFromResult(result, cwd, Date.now()));
}

function getResultOutput(result: SingleResult): string {
	if (isFailedResult(result)) {
		return result.errorMessage || result.stderr || getFinalOutput(result.messages) || "(no output)";
	}
	return getFinalOutput(result.messages) || "(no output)";
}

function truncateParallelOutput(output: string): string {
	const byteLength = Buffer.byteLength(output, "utf8");
	if (byteLength <= PER_TASK_OUTPUT_CAP) return output;

	let truncated = output.slice(0, PER_TASK_OUTPUT_CAP);
	while (Buffer.byteLength(truncated, "utf8") > PER_TASK_OUTPUT_CAP) {
		truncated = truncated.slice(0, -1);
	}
	return `${truncated}\n\n[Output truncated: ${byteLength - Buffer.byteLength(truncated, "utf8")} bytes omitted. Full output preserved in tool details.]`;
}

type DisplayItem = { type: "text"; text: string } | { type: "toolCall"; name: string; args: Record<string, any> };

function getDisplayItems(messages: Message[]): DisplayItem[] {
	const items: DisplayItem[] = [];
	for (const msg of messages) {
		if (msg.role === "assistant") {
			for (const part of msg.content) {
				if (part.type === "text") items.push({ type: "text", text: part.text });
				else if (part.type === "toolCall") items.push({ type: "toolCall", name: part.name, args: part.arguments });
			}
		}
	}
	return items;
}

async function mapWithConcurrencyLimit<TIn, TOut>(
	items: TIn[],
	concurrency: number,
	fn: (item: TIn, index: number) => Promise<TOut>,
): Promise<TOut[]> {
	if (items.length === 0) return [];
	const limit = Math.max(1, Math.min(concurrency, items.length));
	const results: TOut[] = new Array(items.length);
	let nextIndex = 0;
	const workers = new Array(limit).fill(null).map(async () => {
		while (true) {
			const current = nextIndex++;
			if (current >= items.length) return;
			results[current] = await fn(items[current], current);
		}
	});
	await Promise.all(workers);
	return results;
}

function getPiInvocation(args: string[]): { command: string; args: string[] } {
	const currentScript = process.argv[1];
	const isBunVirtualScript = currentScript?.startsWith("/$bunfs/root/");
	if (currentScript && !isBunVirtualScript && fs.existsSync(currentScript)) {
		return { command: process.execPath, args: [currentScript, ...args] };
	}

	const execName = path.basename(process.execPath).toLowerCase();
	const isGenericRuntime = /^(node|bun)(\.exe)?$/.test(execName);
	if (!isGenericRuntime) {
		return { command: process.execPath, args };
	}

	return { command: "pi", args };
}

type OnUpdateCallback = (partial: AgentToolResult<SubagentDetails>) => void;

/**
 * The parent-side sources the spawn composition feeds: the fence's
 * tracked-config, overlay, and env root arrays, in InheritedRootsInput's
 * field shapes. The spawn composition must keep consuming this feed —
 * passing hardcoded empty overlay or env arrays there drops the
 * parent's carried roots at every hop — and the exported form lets
 * suites drive the two-hop inheritance chain against the same feed
 * buildChildInheritedRootsEnvValue spreads.
 */
export function parentSpawnRootSources(): FenceExtraRootSources {
	return fenceExtraRootSources();
}

/**
 * The spawn site's inherited-roots composition, exported so a suite
 * pin drives the exact invocation the child spawn runs: the parent
 * feed (parentSpawnRootSources) and the parent's own grant ledger
 * compose with the session/dispatch cwd pair into the child's
 * PISCOPE_EXTRA_ROOTS value. The spawn site calls this as a thin
 * call; hardcoding empty overlay or env arrays on either side of it
 * drops the parent's carried roots at every hop and flips the
 * two-hop inheritance pin red.
 */
export function buildChildInheritedRootsEnvValue(parentContext: {
	parentSessionCwd: string;
	dispatchCwd: string;
}): string {
	const parentRootSources = parentSpawnRootSources();
	return inheritedExtraRootsEnvValue({
		configRoots: parentRootSources.configRoots,
		overlayRoots: parentRootSources.overlayRoots,
		envRoots: parentRootSources.envRoots,
		parentGrantRoots: parentGrantedDirectories(),
		parentSessionCwd: parentContext.parentSessionCwd,
		dispatchCwd: parentContext.dispatchCwd,
	});
}

/**
 * The per-dispatch runtime inputs one dispatch resolves every agent
 * against: the parent session's current model and thinking level, plus
 * the provider routing input (EXT-43) built fresh from the session
 * working state. Absent routing means routing is inert and the model
 * resolution runs the legacy path exactly.
 */
interface DispatchDefaults {
	model?: string;
	thinkingLevel?: ThinkingLevel;
	routing?: RoutingInput;
}

/**
 * Resolve the `--thinking` level a dispatch passes to an agent.
 *
 * Precedence: an agent frontmatter `thinkingLevel` always wins, model
 * pinned or not; otherwise the current behavior holds unchanged, the
 * session default is inherited only when the agent does not pin a model
 * (a pinned model means the agent owns its runtime config), and no flag is
 * passed at all when neither source has a value. There is no third source:
 * the subagent tool's parameter schema carries no dispatch-level
 * thinkingLevel, so frontmatter is the strongest override that exists; a
 * dispatch-level parameter, if ever added, must be re-decided against this
 * precedence (tests/subagent-thinking-level.test.mjs pins that condition).
 */
export function resolveDispatchThinkingLevel(
	agent: AgentConfig,
	dispatchDefaults: DispatchDefaults,
): ThinkingLevel | undefined {
	if (agent.thinkingLevel) return agent.thinkingLevel;
	return agent.model ? undefined : dispatchDefaults.thinkingLevel;
}

/**
 * Resolve the `--model` / `--thinking` pair a dispatch runs one agent
 * with, plus the routing origin the display surfaces render. The model
 * routes through resolveAgentRouting's precedence (EXT-43): the
 * per-agent session override, the active group's entry, the agent
 * frontmatter `model`, the session default; with no routing input the
 * resolution is exactly the legacy frontmatter-then-session fallback.
 * The thinking level routes through resolveDispatchThinkingLevel's
 * precedence untouched — a group switch changes the model, never the
 * thinking. The registry pickup sites (the single/chain round rosters,
 * the lazy parallel startAgent, the detached startSlot) call this
 * alongside runSingleAgent so a registry node carries its runtime
 * identity from the moment it exists. An unknown agent claims nothing
 * (the empty pair): the dispatch of a name discovery never produced
 * fails before spawning, and a node must not carry a runtime it never
 * ran.
 */
export function resolveDispatchRuntime(
	agent: AgentConfig | undefined,
	dispatchDefaults: DispatchDefaults,
): { model?: string; thinkingLevel?: ThinkingLevel; routingOrigin?: RoutingOrigin; routingGroup?: string } {
	if (!agent) return {};
	const routing = resolveAgentRouting(agent, dispatchDefaults.routing, dispatchDefaults.model);
	return {
		model: routing.model,
		thinkingLevel: resolveDispatchThinkingLevel(agent, dispatchDefaults),
		routingOrigin: routing.origin,
		routingGroup: routing.group,
	};
}

async function runSingleAgent(
	defaultCwd: string,
	dispatchDefaults: DispatchDefaults,
	agents: AgentConfig[],
	agentName: string,
	task: string,
	cwd: string | undefined,
	step: number | undefined,
	signal: AbortSignal | undefined,
	onUpdate?: OnUpdateCallback,
	makeDetails?: (results: SingleResult[]) => SubagentDetails,
	parentSessionId?: string,
	onSpawn?: (pid: number) => void,
	completionFile?: string,
): Promise<SingleResult> {
	const agent = agents.find((a) => a.name === agentName);

	if (!agent) {
		const available = agents.map((a) => `"${a.name}"`).join(", ") || "none";
		return {
			agent: agentName,
			agentSource: "unknown",
			task,
			exitCode: 1,
			messages: [],
			stderr: `Unknown agent: "${agentName}". Available agents: ${available}.`,
			usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, contextTokens: 0, turns: 0 },
			step,
		};
	}

	const args: string[] = ["--mode", "json", "-p", "--no-session"];
	// Completion provisioning (the uniform reload-and-restart settle
	// convention's child side): a provisioned child gets the writer
	// extension and the env-named file path together, so only provisioned
	// children load the writer and only they can write a settle record.
	// Blocking dispatches and ephemeral runs pass no path and keep
	// today's exact child shape.
	if (completionFile !== undefined) args.push("-e", COMPLETION_WRITER_PATH);
	const { model, thinkingLevel } = resolveDispatchRuntime(agent, dispatchDefaults);
	if (model) args.push("--model", model);
	if (thinkingLevel) args.push("--thinking", thinkingLevel);
	if (agent.tools && agent.tools.length > 0) args.push("--tools", agent.tools.join(","));

	let tmpPromptDir: string | null = null;
	let tmpPromptPath: string | null = null;

	const currentResult: SingleResult = {
		agent: agentName,
		agentSource: agent.source,
		task,
		exitCode: -1, // -1 = still running
		messages: [],
		stderr: "",
		usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, contextTokens: 0, turns: 0 },
		model,
		thinkingLevel,
		step,
	};

	const emitUpdate = () => {
		if (onUpdate && makeDetails) {
			onUpdate({
				content: [{ type: "text", text: getFinalOutput(currentResult.messages) || "(running...)" }],
				details: makeDetails([currentResult]),
			});
		}
	};

	try {
		if (agent.systemPrompt.trim()) {
			const tmp = await writePromptToTempFile(agent.name, agent.systemPrompt);
			tmpPromptDir = tmp.dir;
			tmpPromptPath = tmp.filePath;
			args.push("--append-system-prompt", tmpPromptPath);
		}

		args.push(`Task: ${task}`);
		let wasAborted = false;

		// Ask-channel provisioning (fence-ask): the env fragment builds
		// before the token registers, so a wiring defect throws with no
		// ledger state leaked; the token registers in the shared ledger
		// immediately before spawn, because the parent's serving loop
		// admits only asks from tokens it issued; release on exit retires
		// the token and drops its pending asks while its grants stay. The
		// forwarding root is minted once per parent process on the shared
		// state, so every child of one session and the future serving loop
		// converge on one root. The child's extra roots compose the
		// parent's full granted scope (config, overlay, env, parent-own
		// runtime grants, plus the parent session cwd when the dispatch cwd
		// differs); sibling child-ask grants never compose here, they
		// dedup at ask time. The posture fragment spreads after
		// process.env so the stamp overwrites any inherited value: a
		// nested dispatch's grandchild reads its middle's current
		// posture, never a leaked grandparent stamp.
		const childToken = randomUUID();
		const dispatchCwd = cwd ?? defaultCwd;
		const forwardingRoot = ensureForwardingRoot(parentSessionId ?? `pid-${process.pid}`, randomUUID());
		ensureForwardingServer();
		const inheritedRootsValue = buildChildInheritedRootsEnvValue({
			parentSessionCwd: defaultCwd,
			dispatchCwd,
		});
		const childEnv: Record<string, string | undefined> = {
			...process.env,
			PI_MANAGER_MODE: "off",
			...childProvisioningEnv({ childToken, forwardingRoot }),
			...childPostureEnvFragment(),
		};
		if (inheritedRootsValue.length > 0) childEnv[EXTRA_ROOTS_ENV] = inheritedRootsValue;
		else delete childEnv[EXTRA_ROOTS_ENV];
		if (completionFile !== undefined) childEnv[COMPLETION_FILE_ENV] = completionFile;
		else delete childEnv[COMPLETION_FILE_ENV];
		// The invocation resolution stays ahead of registration: it is the
		// last fallible step, and a throw here must leave no live token
		// behind, per the same ordering rule the env fragment follows.
		const invocation = getPiInvocation(args);
		registerLiveChild(childToken, agentName, formatTaskPreview(task));

		let exitCode: number;
		try {
			exitCode = await new Promise<number>((resolve) => {
				const proc = spawn(invocation.command, invocation.args, {
					cwd: dispatchCwd,
					env: childEnv,
					shell: false,
					stdio: ["ignore", "pipe", "pipe"],
				});
				if (onSpawn && proc.pid !== undefined) onSpawn(proc.pid);
				let buffer = "";

				// The SIGKILL escalation is armed only while the child runs;
				// the close and error paths clear it so an aborted dispatch
				// never holds the process open on the escalation timer.
				let escalationTimer: ReturnType<typeof setTimeout> | null = null;
				const killProc = () => {
					proc.kill("SIGTERM");
					escalationTimer = setTimeout(() => {
						if (!proc.killed) proc.kill("SIGKILL");
					}, 5000);
				};

			const processLine = (line: string) => {
				if (!line.trim()) return;
				let event: any;
				try {
					event = JSON.parse(line);
				} catch {
					return;
				}

				if (event.type === "message_end" && event.message) {
					const msg = event.message as Message;
					currentResult.messages.push(msg);

					if (msg.role === "assistant") {
						currentResult.usage.turns++;
						const usage = msg.usage;
						if (usage) {
							currentResult.usage.input += usage.input || 0;
							currentResult.usage.output += usage.output || 0;
							currentResult.usage.cacheRead += usage.cacheRead || 0;
							currentResult.usage.cacheWrite += usage.cacheWrite || 0;
							currentResult.usage.cost += usage.cost?.total || 0;
							currentResult.usage.contextTokens = usage.totalTokens || 0;
						}
						if (!currentResult.model && msg.model) currentResult.model = msg.model;
						// After the hard timeout fired, residual buffered lines from the
						// dying child must not overwrite the timeout classification, or
						// a killed run presents a mid-run stopReason and classifies done.
						if (currentResult.stopReason !== FAILED_TASK_STOP_REASON) {
							if (msg.stopReason) currentResult.stopReason = msg.stopReason;
							if (msg.errorMessage) currentResult.errorMessage = msg.errorMessage;
						}
					}
					emitUpdate();
				}

				if (event.type === "tool_result_end" && event.message) {
					currentResult.messages.push(event.message as Message);
					emitUpdate();
				}
			};

			proc.stdout.on("data", (data) => {
				buffer += data.toString();
				const lines = buffer.split("\n");
				buffer = lines.pop() || "";
				for (const line of lines) processLine(line);
			});

			proc.stderr.on("data", (data) => {
				currentResult.stderr += data.toString();
			});

			const hardTimeout = setTimeout(() => {
				currentResult.stopReason = FAILED_TASK_STOP_REASON;
				currentResult.errorMessage = `Subagent run exceeded the ${formatDuration(SUBAGENT_HARD_TIMEOUT_MS)} hard timeout and was killed`;
				killProc();
			}, SUBAGENT_HARD_TIMEOUT_MS);

			proc.on("close", (code) => {
				releaseChild(childToken);
				if (buffer.trim()) processLine(buffer);
				clearTimeout(hardTimeout);
				if (escalationTimer !== null) clearTimeout(escalationTimer);
				resolve(code ?? 0);
			});

			proc.on("error", () => {
				releaseChild(childToken);
				clearTimeout(hardTimeout);
				if (escalationTimer !== null) clearTimeout(escalationTimer);
				resolve(1);
			});

			if (signal) {
				const killOnAbort = () => {
					wasAborted = true;
					killProc();
				};
				if (signal.aborted) killOnAbort();
				else signal.addEventListener("abort", killOnAbort, { once: true });
			}
			});
		} catch (spawnError) {
			// The executor threw before the close and error handlers could
			// run (spawn rejecting synchronously): retire the token the
			// registration just issued so the ledger holds no live child
			// with no process behind it, then surface the wiring defect.
			releaseChild(childToken);
			throw spawnError;
		}

		currentResult.exitCode = exitCode;
		if (wasAborted) throw new Error("Subagent was aborted");
		return currentResult;
	} finally {
		if (tmpPromptDir) releasePromptDir(tmpPromptDir);
	}
}

interface DispatchStep {
	agent: string;
	task: string;
	cwd?: string;
}

// Pre-flight validation shared by the detach and blocking-parallel paths:
// rejects an oversized parallel fan-out and, aggregating across all steps
// before anything spawns, unknown agent names. Returns null when the steps
// are dispatchable.
function validateDispatchSteps(
	mode: "single" | "parallel" | "chain",
	steps: DispatchStep[],
	agents: AgentConfig[],
): { message: string; isError: boolean } | null {
	if (mode === "parallel" && steps.length > MAX_PARALLEL_TASKS) {
		return { message: `Too many parallel tasks (${steps.length}). Max is ${MAX_PARALLEL_TASKS}.`, isError: false };
	}
	const unknownNames = [
		...new Set(steps.filter((step) => !agents.some((agent) => agent.name === step.agent)).map((step) => step.agent)),
	];
	if (unknownNames.length > 0) {
		const available = agents.map((agent) => `${agent.name} (${agent.source})`).join(", ") || "none";
		return { message: `Unknown agent(s): ${unknownNames.join(", ")}. Available agents: ${available}.`, isError: true };
	}
	return null;
}

type JobStatus = "running" | "done" | "failed";

interface DetachedJob {
	id: string;
	mode: "single" | "parallel" | "chain";
	agentNames: string[];
	taskPreview: string;
	status: JobStatus;
	results: SingleResult[];
	/** Final outputs stay in the registry until collected via jobs wait or the completion wake. */
	collected: boolean;
	error?: string;
	startedAt: number;
	finishedAt?: number;
	/** The settle record's rendered summary for a re-adopted job, whose per-slot outputs were never streamed into results. */
	settledSummary?: string;
	/**
	 * True for a job rebuilt from the ledger at re-adoption. The watcher
	 * tick's mandate is exactly these jobs: a provisioned child's
	 * completion file lands before the close that triggers its own
	 * closures' settle, so a tick that iterated live dispatches would
	 * absorb their files first and replace the real summary with the
	 * absorb shape. Live jobs settle end to end through their own
	 * closures and never enter the tick's loop.
	 */
	adopted: boolean;
	readonly done: Promise<void>;
	readonly abort: AbortController;
	readonly resolveDone: () => void;
}

function createDetachedJob(id: string, mode: DetachedJob["mode"], steps: DispatchStep[]): DetachedJob {
	let resolveDone!: () => void;
	const done = new Promise<void>((resolve) => {
		resolveDone = resolve;
	});
	const taskPreview = steps[0]?.task ?? "";
	return {
		id,
		mode,
		agentNames: [...new Set(steps.map((step) => step.agent))],
		taskPreview,
		status: "running",
		results: [],
		collected: false,
		startedAt: Date.now(),
		adopted: false,
		done,
		abort: new AbortController(),
		resolveDone,
	};
}

/**
 * Rebuild a DetachedJob from a ledger entry at re-adoption, carrying the
 * entry's original identity (id, mode, agents, task text, timing). The
 * done promise stays unresolved for a live entry until the settle
 * detection resolves it through resolveDone, which the object exposes
 * the same way a dispatched job does; a settled entry lands collected
 * state and its rendered summary on the job so the wake and the jobs
 * tool deliver the persisted payload without per-slot outputs.
 */
function readoptDetachedJob(entry: JobsLedgerEntry): DetachedJob {
	let resolveDone!: () => void;
	const done = new Promise<void>((resolve) => {
		resolveDone = resolve;
	});
	const settle = entry.settle;
	const abort = new AbortController();
	const childPids = entry.slots
		.map((slot) => ({ pid: slot.pid, procStartTime: slot.procStartTime }))
		.filter((child): child is { pid: number; procStartTime?: number } => typeof child.pid === "number" && child.pid >= 1);
	if (childPids.length > 0) {
		// Bind the adopted controller to the recorded children: an abort
		// (quit, new, fork, the process-exit backstop) must reach the real
		// processes, not just a controller nothing observes. SIGTERM is the
		// exit backstop's own best-effort convention; ESRCH from a child
		// already gone is the expected no-op. The recorded start identity
		// decides before every signal: a mismatch means the pid was
		// recycled and names an unrelated process, which the abort must
		// not signal; a gone pid (unreadable) falls through to the caught
		// ESRCH no-op; an unrecorded identity (entries older than the
		// field, platforms without the proc filesystem) keeps today's
		// kill-by-pid degrade rather than silently widening it.
		abort.signal.addEventListener(
			"abort",
			() => {
				for (const { pid, procStartTime } of childPids) {
					if (procStartTime !== undefined) {
						const current = readProcessStartTime(pid);
						if (current !== null && current !== procStartTime) continue;
					}
					try {
						process.kill(pid, "SIGTERM");
					} catch {
						// The child is already dead; nothing to kill.
					}
				}
			},
			{ once: true },
		);
	}
	const job: DetachedJob = {
		id: entry.id,
		mode: entry.mode,
		agentNames: [...entry.agentNames],
		taskPreview: entry.taskPreview,
		status: settle ? settle.status : "running",
		results: [],
		collected: entry.collected,
		startedAt: entry.startedAt,
		adopted: true,
		done,
		abort,
		resolveDone,
	};
	if (settle) {
		job.finishedAt = settle.settledAt;
		job.settledSummary = settle.resultSummary;
		if (settle.error !== undefined) job.error = settle.error;
	}
	return job;
}

/** The ledger instance one dispatch flow writes through: the in-memory file plus its sidecar path. */
interface JobsLedgerContext {
	file: JobsLedgerFile;
	path: string;
}

/**
 * Best-effort persistence boundary for the jobs ledger: the ledger is
 * the durability side channel behind reload-survivable tracking, never
 * the dispatch's success path, so a failed read, merge, or write
 * degrades this transition to in-memory-only (the live registry stays
 * authoritative within the process) rather than failing the dispatch;
 * the next transition's read-merge-write re-converges with whatever is
 * on disk, and the tolerant read already treats a corrupt sidecar as
 * absent. The merge's disk-entry ride-through would otherwise resurrect
 * pruned entries forever (the union cannot tell a pruned entry from one
 * a writer never saw), so the post-merge prune runs here: the collected
 * flag is the tombstone, and once any writer marked a settled entry
 * collected, every later merged write drops it durably.
 */
function persistJobsLedger(context: JobsLedgerContext): void {
	try {
		const disk = readJobsLedger(context.path);
		const merged = disk ? mergeJobsLedgerState(disk, context.file) : context.file;
		pruneCollectedEntries(merged);
		writeJobsLedger(context.path, merged);
	} catch {
		// Best-effort persistence; the in-memory registry carries the transition.
	}
}

/**
 * Run one entry-scoped transition against the context's in-memory file
 * and persist it, best-effort: a missing context (the --no-session
 * case) or a missing entry no-ops, and a failed mutation or write
 * degrades this transition to in-memory-only rather than failing the
 * dispatch the transition rides on.
 */
function withLedgerEntry(
	context: JobsLedgerContext | undefined,
	jobId: string,
	mutate: (entry: JobsLedgerEntry) => void,
): void {
	if (!context) return;
	try {
		const entry = context.file.entries.find((candidate) => candidate.id === jobId);
		if (!entry) return;
		mutate(entry);
		persistJobsLedger(context);
	} catch {
		// Best-effort persistence; the in-memory registry carries the transition.
	}
}

function recordLedgerCreation(context: JobsLedgerContext | undefined, job: DetachedJob): void {
	if (!context) return;
	try {
		appendLedgerEntry(context.file, {
			id: job.id,
			mode: job.mode,
			agentNames: job.agentNames,
			taskPreview: job.taskPreview,
			sessionFile: context.file.sessionFile,
			startedAt: job.startedAt,
		});
		persistJobsLedger(context);
	} catch {
		// Best-effort persistence; the in-memory registry carries the transition.
	}
}

function recordLedgerSlotStartTransition(
	context: JobsLedgerContext | undefined,
	jobId: string,
	seed: JobsLedgerSlotSeed,
): void {
	withLedgerEntry(context, jobId, (entry) => recordLedgerSlotStart(entry, seed));
}

function recordLedgerPidTransition(
	context: JobsLedgerContext | undefined,
	jobId: string,
	slot: number,
	pid: number,
	procStartTime?: number,
): void {
	withLedgerEntry(context, jobId, (entry) => recordLedgerPid(entry, slot, pid, procStartTime));
}

/**
 * The settle transition, recorded by the dispatching instance's finally
 * even when its wake is guarded dead (a shutdown in flight): the
 * durable settle record is what a re-adopting instance delivers from,
 * so it lands before the in-process resolve and wake run.
 */
function recordLedgerSettleTransition(context: JobsLedgerContext | undefined, job: DetachedJob): void {
	withLedgerEntry(context, job.id, (entry) =>
		recordLedgerSettle(entry, {
			status: job.status === "failed" ? "failed" : "done",
			source: "parent",
			resultSummary: jobResultSummary(job),
			settledAt: job.finishedAt,
			error: job.error,
		}),
	);
}

/**
 * Per-slot live nodes of a detached job, in dispatch-slot order.
 * Nodes exist only for steps that actually started (created lazily at
 * step start), so a chain broken on a failed step never publishes its
 * unstarted steps — no ghost rows settling to the job's outcome,
 * matching the blocking convention where rounds start when steps
 * start. Slots still marked running when the job finished never
 * produced a result (the dispatch-error path), so they settle to the
 * job's outcome like the blocking paths' failRunningAgents cleanup —
 * the tree must never show a ghost hourglass.
 */
function detachedAgentNodes(job: DetachedJob, slotNodes: ReadonlyMap<number, DispatchAgentNode>): DispatchAgentNode[] {
	const started = [...slotNodes.entries()].sort(([a], [b]) => a - b).map(([, node]) => node);
	if (job.finishedAt === undefined) return started.map((node) => ({ ...node }));
	return started.map((node) => {
		if (node.status !== "running") return { ...node };
		return {
			...node,
			status: job.status === "failed" ? "failed" : "done",
			finishedAt: node.finishedAt ?? job.finishedAt,
		};
	});
}

/**
 * Publish the job's current state into the shared detached-job
 * snapshots (replace-by-id via upsertDetachedJobSnapshot), so the
 * viewer extension renders detached jobs off live status without the
 * jobs Map (whose collection and wake semantics stay private to this
 * extension) crossing the extension boundary. Called at job creation
 * (no step has started: an empty node map publishes an empty agents
 * array), at each step start (so the running node is visible to the
 * strip and the navigator before the first streamed event, closing
 * the agents:0 window), on every per-agent streaming update, and
 * again at settle. Aborted jobs are
 * skipped: abortion only happens in session teardown, whose
 * session_start clears the shared array, and the killed child settles
 * seconds later — republishing then would re-add a ghost of the dead
 * session, the same race the completion wake's registry-membership
 * check guards.
 */
function publishDetachedJobSnapshot(job: DetachedJob, slotNodes: ReadonlyMap<number, DispatchAgentNode>): void {
	if (job.abort.signal.aborted) return;
	const { detachedJobs } = getSharedDispatchState();
	upsertDetachedJobSnapshot(detachedJobs, {
		id: job.id,
		mode: job.mode,
		status: job.status,
		agentNames: [...job.agentNames],
		taskPreview: job.taskPreview,
		startedAt: job.startedAt,
		finishedAt: job.finishedAt,
		agents: detachedAgentNodes(job, slotNodes),
	});
}

async function runDetachedJob(
	job: DetachedJob,
	steps: DispatchStep[],
	agents: AgentConfig[],
	dispatchDefaults: DispatchDefaults,
	defaultCwd: string,
	makeDetails: (results: SingleResult[]) => SubagentDetails,
	onJobFinished: (job: DetachedJob) => void,
	parentSessionId?: string,
	ledgerContext?: JobsLedgerContext,
): Promise<void> {
	// Per-slot live nodes the update callbacks merge into and every
	// publication carries: the detached counterpart of the blocking
	// paths' syncRegistryAgent, keeping detached detail streaming into
	// the strip and the navigator while the tool call has already
	// returned. Created lazily at step start, so never-started chain
	// steps never enter a snapshot; a node's startedAt is its own
	// step's start, matching the blocking rounds' timing.
	const slotNodes = new Map<number, DispatchAgentNode>();
	const resolveSlotRuntime = (slot: number) =>
		resolveDispatchRuntime(agents.find((candidate) => candidate.name === steps[slot].agent), dispatchDefaults);
	// The slot's completion-file path: derived from the ledger for every
	// dispatched slot of a session-tracked job (the ledger entry names the
	// file its child writes) and absent for the ephemeral --no-session
	// run, which has no ledger and no re-adopting reader to serve.
	const slotCompletionFile = (slot: number): string | undefined =>
		ledgerContext ? completionFilePathFor(ledgerContext.path, job.id, slot) : undefined;
	const startSlot = (slot: number): DispatchAgentNode => {
		const existing = slotNodes.get(slot);
		if (existing) return existing;
		const node: DispatchAgentNode = {
			agent: steps[slot].agent,
			step: job.mode === "chain" ? slot + 1 : undefined,
			status: "running",
			startedAt: Date.now(),
			cwd: steps[slot].cwd ?? defaultCwd,
			...resolveSlotRuntime(slot),
		};
		slotNodes.set(slot, node);
		publishDetachedJobSnapshot(job, slotNodes);
		recordLedgerSlotStartTransition(ledgerContext, job.id, {
			slot,
			agent: node.agent,
			step: node.step,
			cwd: node.cwd,
			model: node.model,
			thinkingLevel: node.thinkingLevel,
			resultFile: slotCompletionFile(slot),
			at: node.startedAt,
		});
		return node;
	};
	// The child pid surfaces synchronously at spawn and lands in the
	// ledger slot node with its kernel start identity, the spawn facts
	// liveness classification at re-adoption consumes and the kill paths
	// verify against; the snapshot node shape stays pid-free by design
	// (the ledger is the durable seam, the snapshots stay the
	// live display shapes).
	const recordSlotPid = (slot: number) => (pid: number) => {
		recordLedgerPidTransition(ledgerContext, job.id, slot, pid, readProcessStartTime(pid));
	};
	const publishSlotUpdate = (slot: number, result: SingleResult) => {
		mergeAgentUpdate(startSlot(slot), agentUpdateFromResult(result, steps[slot].cwd ?? defaultCwd, Date.now()));
		publishDetachedJobSnapshot(job, slotNodes);
	};
	// The per-slot streaming callback handed to runSingleAgent: it only
	// fires when makeDetails is passed alongside, so the wiring passes
	// the execute-scope factory even though no transcript renders the
	// detached details.
	const slotUpdate = (slot: number) => (partial: AgentToolResult<SubagentDetails>) => {
		const result = partial.details?.results[0];
		if (result) publishSlotUpdate(slot, result);
	};
	try {
		let results: SingleResult[];
		if (job.mode === "parallel") {
			results = await mapWithConcurrencyLimit(steps, MAX_CONCURRENCY, (step, slot) => {
				startSlot(slot);
				return runSingleAgent(
					defaultCwd,
					dispatchDefaults,
					agents,
					step.agent,
					step.task,
					step.cwd,
					undefined,
					job.abort.signal,
					slotUpdate(slot),
					makeDetails,
					parentSessionId,
					recordSlotPid(slot),
					slotCompletionFile(slot),
				);
			});
			results.forEach((result, slot) => publishSlotUpdate(slot, result));
		} else if (job.mode === "chain") {
			results = [];
			let previousOutput = "";
			for (let i = 0; i < steps.length; i++) {
				const step = steps[i];
				const taskWithContext = step.task.replace(/\{previous\}/g, previousOutput);
				startSlot(i);
				const result = await runSingleAgent(
					defaultCwd,
					dispatchDefaults,
					agents,
					step.agent,
					taskWithContext,
					step.cwd,
					i + 1,
					job.abort.signal,
					slotUpdate(i),
					makeDetails,
					parentSessionId,
					recordSlotPid(i),
					slotCompletionFile(i),
				);
				results.push(result);
				publishSlotUpdate(i, result);
				if (isFailedResult(result)) break;
				previousOutput = getFinalOutput(result.messages);
			}
		} else {
			const step = steps[0];
			startSlot(0);
			const result = await runSingleAgent(
				defaultCwd,
				dispatchDefaults,
				agents,
				step.agent,
				step.task,
				step.cwd,
				undefined,
				job.abort.signal,
				slotUpdate(0),
				makeDetails,
				parentSessionId,
				recordSlotPid(0),
				slotCompletionFile(0),
			);
			results = [result];
			publishSlotUpdate(0, result);
		}
		job.results = results;
		job.status = results.some(isFailedResult) ? "failed" : "done";
	} catch (error) {
		job.status = "failed";
		job.error = error instanceof Error ? error.message : String(error);
	} finally {
		job.finishedAt = Date.now();
		publishDetachedJobSnapshot(job, slotNodes);
		recordLedgerSettleTransition(ledgerContext, job);
		job.resolveDone();
		onJobFinished(job);
	}
}

function jobElapsed(job: DetachedJob, now: number = Date.now()): string {
	return formatDuration((job.finishedAt ?? now) - job.startedAt);
}

function jobSnapshot(job: DetachedJob): JobStatusSnapshot {
	return {
		id: job.id,
		mode: job.mode,
		agents: job.agentNames,
		status: job.status,
		collected: job.collected,
		elapsedMs: (job.finishedAt ?? Date.now()) - job.startedAt,
	};
}

function jobResultSummary(job: DetachedJob): string {
	if (job.results.length > 0)
		return job.results
			.map((r) => {
				const status = isFailedResult(r)
					? `failed${r.stopReason && r.stopReason !== "end" ? ` (${r.stopReason})` : ""}`
					: "completed";
				return `### [${r.agent}] ${status}\n\n${truncateParallelOutput(getResultOutput(r))}`;
			})
			.join("\n\n---\n\n");
	return job.settledSummary ?? job.error ?? "(no output)";
}

function jobResultMessage(job: DetachedJob): string {
	const status = job.status === "failed" ? "failed" : "completed";
	return `${statusGlyph(job.status)} Detached subagent job ${job.id} (${job.agentNames.join(", ")}, ${job.mode}) ${status}:\n\n${jobResultSummary(job)}`;
}

function formatJobStatusLine(job: DetachedJob): string {
	const state = job.status === "running" ? `running ${jobElapsed(job)}` : `ran ${jobElapsed(job)}`;
	let line = `${statusGlyph(job.status)} ${job.id} [${job.status}] ${job.agentNames.join(", ")} (${job.mode}): ${state}; task: ${formatTaskPreview(job.taskPreview) || "..."}`;
	if (job.status === "running") return line;
	line += job.collected ? "; collected" : "; output ready, collect with jobs wait";
	if (job.status === "failed" && job.error) line += `; error: ${job.error.slice(0, JOB_ERROR_PREVIEW_CHARS)}`;
	return line;
}

const activeJobRegistries = new Set<Map<string, DetachedJob>>();

// Best-effort orphan prevention: "exit" handlers run synchronously, so the
// SIGTERM is still delivered at shutdown (the SIGKILL fallback is not).
process.on("exit", () => {
	for (const registry of activeJobRegistries) {
		for (const job of registry.values()) {
			if (job.status === "running") job.abort.abort();
		}
	}
});

// The re-armed completion watcher (the notification restoration): the
// process-global handle over an armed session's session jobs ledger, so a
// settle a sibling instance writes after a reload (the old instance's
// finally, or a child's completion file the tick absorbs) wakes the
// RELOADED session through its own pi, the wake the pre-reload wiring lost
// when its instance died. The handle converges on globalThis (the jiti
// fresh-instance rule, the fence-ask serve precedent): pi gives every
// extension entrypoint a fresh module instance, so module-level state
// would fork the timer from the stopper and leak one watcher per reload.
// The handle carries an unref'd slow tick (fallback cadence and the
// liveness recheck's ride, since a child dying writes nothing to the
// ledger) plus an fs.watch fast path on the ledger's PARENT directory with
// a basename filter: the ledger write is atomic rename-over, and a watch
// on the file itself would follow the replaced inode and go blind after
// the first settle. Arming and disarming are the session_start and
// session_shutdown handlers' duty (pi docs: defer background resources to
// session_start); the tick itself is the armed instance's closure, so
// delivery runs through the instance whose pi, jobs map, and ledger
// context the adopted jobs belong to. At most one watcher exists per
// process, and session_start disarms before adopting, so a two-instance
// straddle never doubles the handles or double-delivers: the old
// instance's tick resolver dies with its disarm, and the new instance
// replaces the resolver in place.
interface JobsWatcherHandle {
	/** The armed instance's tick, null when disarmed. */
	resolveTick: (() => void) | null;
	/** The unref'd slow-tick interval, null when stopped. */
	timer: ReturnType<typeof setInterval> | null;
	/** The directory watch over the ledger's parent, null when closed or failed. */
	ledgerWatcher: fs.FSWatcher | null;
}

declare global {
	// Language-level escape required by the cross-extension contract: the
	// handle must outlive jiti's per-load module instances, and globalThis
	// is the only scope that does (the fence-ask server precedent).
	var __piSubagentJobsWatcher: JobsWatcherHandle | undefined;
}

function jobsWatcherHandle(): JobsWatcherHandle {
	globalThis.__piSubagentJobsWatcher ??= { resolveTick: null, timer: null, ledgerWatcher: null };
	return globalThis.__piSubagentJobsWatcher;
}

/** Stop every handle the watcher holds and drop the tick resolver. Stopping twice, or without a start, is a no-op. */
function disarmJobsWatcher(): void {
	const handle = globalThis.__piSubagentJobsWatcher;
	if (!handle) return;
	if (handle.timer !== null) {
		clearInterval(handle.timer);
		handle.timer = null;
	}
	if (handle.ledgerWatcher !== null) {
		try {
			handle.ledgerWatcher.close();
		} catch {
			// Already closed; nothing to release.
		}
		handle.ledgerWatcher = null;
	}
	handle.resolveTick = null;
}

/**
 * Arm the watcher over one session's ledger with the calling instance's
 * tick. Any previously armed handles are stopped first, so re-arming on a
 * new session identity re-opens the watch on the new directory instead of
 * watching a stale path, and a same-path re-arm (a reload straddling two
 * instances of one session) replaces the tick resolver without leaking a
 * second set of handles. The directory watch degrades to the slow tick
 * alone when it cannot open (the tick is the correctness carrier; the
 * watch is only latency).
 */
function armJobsWatcher(ledgerPath: string, tick: () => void): void {
	const handle = jobsWatcherHandle();
	disarmJobsWatcher();
	handle.resolveTick = tick;
	handle.timer = setInterval(() => {
		if (handle.resolveTick) handle.resolveTick();
	}, JOBS_WATCHER_TICK_MS);
	handle.timer.unref?.();
	try {
		handle.ledgerWatcher = fs.watch(path.dirname(ledgerPath), (_eventType, filename) => {
			if (filename !== null && !isJobsLedgerFamilyFilename(ledgerPath, filename)) return;
			if (handle.resolveTick) handle.resolveTick();
		});
		handle.ledgerWatcher.unref?.();
	} catch {
		handle.ledgerWatcher = null;
	}
}

const TaskItem = Type.Object({
	agent: Type.String({ description: "Name of the agent to invoke" }),
	task: Type.String({ description: "Task to delegate to the agent" }),
	cwd: Type.Optional(Type.String({ description: "Working directory for the agent process" })),
});

const ChainItem = Type.Object({
	agent: Type.String({ description: "Name of the agent to invoke" }),
	task: Type.String({ description: "Task with optional {previous} placeholder for prior output" }),
	cwd: Type.Optional(Type.String({ description: "Working directory for the agent process" })),
});

const AgentScopeSchema = StringEnum(["user", "project", "both"] as const, {
	description: 'Which agent directories to use. Default: "user". Use "both" to include project-local agents.',
	default: "user",
});

const SubagentParams = Type.Object({
	agent: Type.Optional(Type.String({ description: "Name of the agent to invoke (for single mode)" })),
	task: Type.Optional(Type.String({ description: "Task to delegate (for single mode)" })),
	tasks: Type.Optional(Type.Array(TaskItem, { description: "Array of {agent, task} for parallel execution" })),
	chain: Type.Optional(Type.Array(ChainItem, { description: "Array of {agent, task} for sequential execution" })),
	agentScope: Type.Optional(AgentScopeSchema),
	confirmProjectAgents: Type.Optional(
		Type.Boolean({ description: "Prompt before running project-local agents. Default: true.", default: true }),
	),
	detach: Type.Optional(
		Type.Boolean({
			description:
				'Run in the background: returns job IDs immediately instead of waiting. Collect results later with the jobs tool (status/wait); finished results are also delivered automatically as soon as the job finishes. Agents whose frontmatter sets "detach: false" reject detached dispatch. Default: false.',
			default: false,
		}),
	),
	cwd: Type.Optional(Type.String({ description: "Working directory for the agent process (single mode)" })),
});

const JobsParams = Type.Object({
	action: StringEnum(["status", "wait"] as const, {
		description:
			'Status returns per-job state without blocking. Wait blocks until the jobs finish (or the timeout elapses), then returns final outputs and marks them collected.',
	}),
	id: Type.Optional(Type.String({ description: 'Job ID such as "job-1". Omit to cover all detached jobs in this session.' })),
	timeout: Type.Optional(
		Type.Number({
			description: `Seconds to wait before returning (action "wait"). Default ${JOBS_WAIT_DEFAULT_TIMEOUT_S}, max ${JOBS_WAIT_MAX_TIMEOUT_S}.`,
		}),
	),
});

/** Optional overrides for the routing sidecar paths (tests and pointed setups). */
interface SubagentExtensionOptions {
	/** The tracked groups config path; defaults to provider-groups.json beside this module. */
	groupsConfigPath?: string;
	/** The untracked state sidecar path; defaults to provider-routing.local.json beside this module. */
	routingStatePath?: string;
}

export default function (pi: ExtensionAPI, options: SubagentExtensionOptions = {}) {
	const dispatchState = getSharedDispatchState();
	const dispatchRegistry = dispatchState.registry;
	const jobs = new Map<string, DetachedJob>();
	let nextJobId = 1;
	let shuttingDown = false;
	// The startup-prompt roster memo (undefined = stale, "" = empty roster,
	// non-empty = the rendered section): one discovery per session, computed
	// on first need because session_start carries no prompt options.
	let rosterSection: string | undefined;

	activeJobRegistries.add(jobs);

	// The provider routing session (EXT-43): the tracked groups config and
	// the untracked state sidecar are the declared starting state, read
	// once here (a /reload re-reads them); the working state is this
	// in-memory copy that /provider mutates, read fresh at every dispatch.
	const moduleDir = path.dirname(fileURLToPath(import.meta.url));
	const groupsLoaded = loadProviderGroupsConfig(options.groupsConfigPath ?? path.join(moduleDir, "provider-groups.json"));
	const stateLoaded = loadProviderRoutingState(options.routingStatePath ?? path.join(moduleDir, ROUTING_STATE_FILENAME));
	const routingSession: RoutingSession = createRoutingSession(groupsLoaded.config, stateLoaded.state);
	const routingProblems = [...groupsLoaded.problems, ...stateLoaded.problems];

	const applyProviderGroupSwitch = async (group: string, ctx: ExtensionCommandContext): Promise<void> => {
		const groups = routingSession.config?.groups;
		if (groups === undefined || !(group in groups)) {
			if (ctx.hasUI) {
				const known = groups === undefined ? "no groups config is loaded" : `known groups: ${Object.keys(groups).join(", ")}`;
				ctx.ui.notify(`provider: group "${group}" is not defined; ${known}`, "error");
			}
			return;
		}
		routingSession.state.activeGroup = group;
		const input = await buildDispatchRoutingInput(routingSession, ctx.modelRegistry);
		if (ctx.hasUI) {
			const entries = Object.entries(groups[group]);
			const availableModels = input?.availableModels;
			const unavailable =
				availableModels === undefined
					? []
					: entries.filter(([, model]) => !matchesAvailableModel(model, availableModels)).map(([agent]) => agent);
			ctx.ui.notify(
				unavailable.length === 0
					? `provider: active group switched to "${group}" (${entries.length} ${entries.length === 1 ? "entry" : "entries"}); the next dispatch of every covered agent runs it`
					: `provider: active group switched to "${group}"; ${unavailable.length} of ${entries.length} entries do not currently resolve to an available model (${unavailable.join(", ")}) and their dispatches degrade`,
				unavailable.length === 0 ? "info" : "warning",
			);
		}
	};

	pi.registerCommand("provider", {
		description: "Show or switch the provider routing group and per-agent model overrides",
		handler: async (args, ctx) => {
			const parsed = parseProviderCommandArgs(args ?? "", Object.keys(routingSession.config?.groups ?? {}));
			if (parsed.kind === "usage") {
				if (ctx.hasUI) ctx.ui.notify(`provider: ${parsed.reason}`, "info");
				return;
			}
			if (parsed.kind === "status") {
				const input = await buildDispatchRoutingInput(routingSession, ctx.modelRegistry);
				const discovery = discoverAgents(ctx.cwd, "both");
				const text = buildProviderStatusText(
					discovery.agents,
					input,
					ctx.model ? `${ctx.model.provider}/${ctx.model.id}` : undefined,
					routingSession.config,
					routingProblems,
					routingSession.availabilityProblem,
				);
				if (ctx.hasUI) ctx.ui.notify(text, "info");
				return;
			}
			if (parsed.kind === "pick") {
				const groupNames = Object.keys(routingSession.config?.groups ?? {});
				if (!ctx.hasUI || groupNames.length === 0) {
					if (ctx.hasUI) ctx.ui.notify("provider: no groups are defined in the groups config", "warning");
					return;
				}
				const choice = await ctx.ui.select("Provider group:", groupNames);
				if (choice) await applyProviderGroupSwitch(choice, ctx);
				return;
			}
			if (parsed.kind === "switch") {
				await applyProviderGroupSwitch(parsed.group, ctx);
				return;
			}
			if (parsed.kind === "set") {
				routingSession.state.overrides[parsed.agent] = parsed.model;
				const input = await buildDispatchRoutingInput(routingSession, ctx.modelRegistry);
				const unavailable = input?.availableModels !== undefined && !matchesAvailableModel(parsed.model, input.availableModels);
				if (ctx.hasUI) {
					ctx.ui.notify(
						unavailable
							? `provider: override for ${parsed.agent} set to ${parsed.model}; it does not currently resolve to an available model, so its dispatches degrade`
							: `provider: override for ${parsed.agent} set to ${parsed.model}`,
						unavailable ? "warning" : "info",
					);
				}
				return;
			}
			const had = parsed.agent in routingSession.state.overrides;
			delete routingSession.state.overrides[parsed.agent];
			if (ctx.hasUI) {
				ctx.ui.notify(had ? `provider: override for ${parsed.agent} cleared` : `provider: no override was set for ${parsed.agent}`, "info");
			}
		},
	});

	const killRunningJobs = () => {
		for (const job of jobs.values()) {
			if (job.status === "running") job.abort.abort();
		}
	};

	// The jobs ledger instance this extension instance writes through,
	// keyed to the session file the dispatch executes under: derived
	// lazily at the first detached dispatch (nothing writes a ledger for
	// a session that never dispatches), re-keyed when the session file
	// changes, and absent for the ephemeral --no-session case, whose
	// undefined session file keeps every transition in memory only.
	let jobsLedgerContext: JobsLedgerContext | undefined;
	const ensureJobsLedgerContext = (sessionFile: string | undefined): JobsLedgerContext | undefined => {
		if (!sessionFile) {
			jobsLedgerContext = undefined;
			return undefined;
		}
		const ledgerPath = deriveJobsLedgerPath(sessionFile);
		if (jobsLedgerContext?.file.sessionFile !== sessionFile && ledgerPath) {
			jobsLedgerContext = { file: createJobsLedger(sessionFile), path: ledgerPath };
		}
		return jobsLedgerContext;
	};

	// Delivery's exactly-once seam on the durable side: every in-memory
	// collected mark also lands on the ledger entry, so a re-adopting
	// instance can tell an already-delivered settle from a pending one and
	// re-adoption delivers each completion exactly once across reloads.
	const markJobCollectedInLedger = (job: DetachedJob) => {
		withLedgerEntry(jobsLedgerContext, job.id, (entry) => {
			entry.collected = true;
		});
	};

	// Completion wake: when a detached job finishes, deliver its result with one
	// triggered turn. The check defers to a macrotask so an in-flight jobs wait,
	// which collects in microtasks after resolveDone, keeps owning delivery for
	// the jobs it covers; the shared collected flag keeps delivery exactly once.
	// The registry-membership check drops jobs aborted for a cleared or replaced
	// session, and shuttingDown drops jobs aborted at shutdown, whose sendMessage
	// would otherwise start a ghost run on the dead session.
	const wakeOnCompletion = (job: DetachedJob) => {
		setTimeout(() => {
			if (shuttingDown || job.collected || jobs.get(job.id) !== job) return;
			job.collected = true;
			markJobCollectedInLedger(job);
			pi.sendMessage(
				{
					customType: JOB_RESULT_CUSTOM_TYPE,
					content: jobResultMessage(job),
					display: true,
					details: job.results,
				},
				{ triggerTurn: true },
			);
		}, 0);
	};

	// Reload and resume retain this registry's exit-handler membership while
	// survivors run (the backstop that SIGTERMs them at a clean process exit);
	// once the last running job settles into a shutting-down instance, the
	// membership covers nothing and retires, letting the settled payloads
	// collect instead of accumulating one registry per reload.
	const retireRegistryIfQuiesced = () => {
		if (shuttingDown && !Array.from(jobs.values()).some((job) => job.status === "running")) {
			activeJobRegistries.delete(jobs);
		}
	};

	// Finish a re-adopted job the watcher found settled: stamp the job from
	// the settle record, publish the final snapshot, resolve the done
	// promise (an in-flight jobs wait collects in its microtasks and keeps
	// delivery, exactly like the live path), retire the registry when this
	// shutting-down instance is quiesced, and hand delivery to the wake,
	// whose collected flag keeps it exactly once.
	const finishAdoptedJob = (job: DetachedJob, entry: JobsLedgerEntry): void => {
		const settle = entry.settle;
		if (!settle) return;
		job.status = settle.status;
		job.finishedAt = settle.settledAt;
		job.settledSummary = settle.resultSummary;
		if (settle.error !== undefined) job.error = settle.error;
		upsertDetachedJobSnapshot(getSharedDispatchState().detachedJobs, ledgerEntryToDetachedSnapshot(entry));
		job.resolveDone();
		retireRegistryIfQuiesced();
		wakeOnCompletion(job);
	};

	// The watcher tick: read the session's ledger fresh, absorb child
	// completion files into unsettled entries, and act on every adopted
	// running job whose ledger state moved. A settle record a sibling wrote
	// (the old instance's finally, or a child's completion file) finishes
	// the job through the same delivery path a live dispatch uses; an entry
	// whose every started pid rechecks dead, or whose run outlived the
	// settle bound (the dispatch hard timeout, the pid-reuse mitigation's
	// backstop), dead-finalizes with the outcome-unknown notification
	// instead of wedging a cap slot on a job nobody will ever report. The
	// tick is synchronous by construction (sync fs over an atomically
	// renamed file, sync mutations; the wake itself defers), so ticks
	// cannot overlap and the fs.watch event and the slow tick need no
	// re-entrancy guard. A settle recorded here lands on this instance's
	// ledger context entry first and persists through the merge, so a
	// delivery the shuttingDown guard drops stays a settled-uncollected
	// entry the next re-adoption delivers.
	const runJobsWatcherTick = (): void => {
		const context = jobsLedgerContext;
		if (!context) return;
		const disk = readJobsLedger(context.path);
		if (!disk || disk.sessionFile !== context.file.sessionFile) return;
		const diskById = new Map(disk.entries.map((entry) => [entry.id, entry]));
		let settled = false;
		for (const job of jobs.values()) {
			if (job.status !== "running" || !job.adopted) continue;
			// The reload straddle's ownership rule: while another in-process
			// registry still holds this job running, that instance's closures
			// own the settle end to end, and a provisioned child's completion
			// file lands before the close that triggers their settle write;
			// absorbing it here would replace the full parent summary with
			// the absorb shape. The guard lifts once the sibling's job
			// settles, and the next tick applies its disk settle below.
			let siblingOwns = false;
			for (const registry of activeJobRegistries) {
				if (registry === jobs) continue;
				const sibling = registry.get(job.id);
				if (sibling && sibling !== job && sibling.status === "running") siblingOwns = true;
			}
			if (siblingOwns) continue;
			const diskEntry = diskById.get(job.id);
			if (!diskEntry) continue;
			const contextEntry = context.file.entries.find((candidate) => candidate.id === job.id);
			if (!contextEntry) continue;
			absorbChildCompletions(diskEntry, readChildCompletionFile);
			if (diskEntry.settle) {
				recordLedgerSettle(contextEntry, diskEntry.settle);
				finishAdoptedJob(job, contextEntry);
				settled = true;
				continue;
			}
			const classification = classifyLedgerEntry(diskEntry, defaultLivenessChecker);
			if (classification.klass === "dead") {
				recordLedgerSettle(contextEntry, {
					status: "failed",
					source: "liveness",
					resultSummary: TICK_DEAD_RESULT_SUMMARY,
					error: TICK_DEAD_ERROR,
				});
				finishAdoptedJob(job, contextEntry);
				settled = true;
			} else if (settleBoundExceeded(diskEntry, Date.now(), SUBAGENT_HARD_TIMEOUT_MS)) {
				terminateBoundExceededChildren(diskEntry);
				recordLedgerSettle(contextEntry, {
					status: "failed",
					source: "liveness",
					resultSummary: TICK_BOUND_RESULT_SUMMARY,
					error: TICK_BOUND_ERROR,
				});
				finishAdoptedJob(job, contextEntry);
				settled = true;
			}
		}
		if (settled) persistJobsLedger(context);
		// Stand down when the last adopted job settles: the tick's only
		// remaining duty is the adopted registry, live dispatches never
		// needed the watcher, and the next re-adoption re-arms at
		// session_start. Every tick without a running adopted job lands
		// here, so the disarm fires on the same tick that settled the
		// last one.
		if (!Array.from(jobs.values()).some((candidate) => candidate.adopted && candidate.status === "running")) {
			disarmJobsWatcher();
		}
	};

	/**
	 * SIGTERM the children a bound-exceeded entry still holds, but only
	 * ones the recorded start identity verifies as the originals: a
	 * recycled pid names an unrelated process the bound must not signal,
	 * a gone pid needs no signal, and an unrecorded identity cannot be
	 * verified, so the conservative spare applies (the bound's kill is
	 * additive, and its baseline is no kill at all).
	 */
	function terminateBoundExceededChildren(entry: JobsLedgerEntry): void {
		for (const slot of entry.slots) {
			if (slot.pid === undefined || slot.procStartTime === undefined) continue;
			if (readProcessStartTime(slot.pid) !== slot.procStartTime) continue;
			try {
				process.kill(slot.pid, "SIGTERM");
			} catch {
				// The child is already dead; nothing to kill.
			}
		}
	}

	// The re-adoption path (reload and resume): read the session's ledger
	// tolerantly, consume child completion files, classify by pid liveness,
	// and repopulate the registry the live dispatch paths use. Live entries
	// re-enter the jobs map and the shared snapshots with their original
	// identity and nextJobId moves past them, so the first post-adoption
	// dispatch cannot collide with a re-adopted id; settled-uncollected and
	// dead-finalized entries alike deliver through the wake (the dead
	// class's liveness-source settle is worded outcome-unknown and points
	// at the board, since a board deposit may exist that the ledger never
	// saw) and leave the ledger through the delivered-entry prune, whose
	// post-merge write makes the removal durable against the merge's disk
	// ride-through. Returns the count of live entries adopted, the watcher
	// arm signal. A missing, corrupt, foreign-envelope, or ephemeral-run
	// absence keeps today's clear.
	const readoptDetachedJobs = (sessionFile: string | undefined): number => {
		const ledgerPath = deriveJobsLedgerPath(sessionFile);
		if (!ledgerPath) return 0;
		const ledger = readJobsLedger(ledgerPath);
		if (!ledger || ledger.sessionFile !== sessionFile) return 0;
		const ownEntries = ledger.entries.filter((entry) => entry.sessionFile === ledger.sessionFile);
		for (const entry of ownEntries) absorbChildCompletions(entry, readChildCompletionFile);
		jobsLedgerContext = { file: { ...ledger, entries: ownEntries }, path: ledgerPath };
		let liveAdopted = 0;
		for (const { entry, klass } of classifyLedgerEntries(jobsLedgerContext.file)) {
			if (klass === "dead") {
				recordLedgerSettle(entry, {
					status: "failed",
					source: "liveness",
					resultSummary: "child process no longer running at re-adoption; check the board for any deposit",
					error: "child process not alive at re-adoption",
				});
			}
			if (klass === "live") liveAdopted++;
			const job = readoptDetachedJob(entry);
			jobs.set(job.id, job);
			upsertDetachedJobSnapshot(getSharedDispatchState().detachedJobs, ledgerEntryToDetachedSnapshot(entry));
			if (entry.settle && !entry.collected) wakeOnCompletion(job);
		}
		let maxAdoptedId = 0;
		for (const id of jobs.keys()) {
			const match = /^job-(\d+)$/.exec(id);
			if (match) maxAdoptedId = Math.max(maxAdoptedId, Number(match[1]));
		}
		if (maxAdoptedId >= nextJobId) nextJobId = maxAdoptedId + 1;
		persistJobsLedger(jobsLedgerContext);
		return liveAdopted;
	};

	pi.on("session_start", async (event, ctx) => {
		disarmJobsWatcher();
		killRunningJobs();
		jobs.clear();
		dispatchRegistry.reset();
		// In-place clear: the viewer extension may hold a reference to
		// the shared snapshot array across the session boundary.
		dispatchState.detachedJobs.length = 0;
		nextJobId = 1;
		shuttingDown = false;
		rosterSection = undefined;
		// The ledger context retires with the job state it tracks, so a
		// reused job id in the next session never collides with this
		// session's in-memory entries; the next dispatch re-derives it,
		// or re-adoption seeds it from the previous session's ledger.
		jobsLedgerContext = undefined;
		if (SESSION_START_READOPT_REASONS.has(event.reason)) {
			const liveAdopted = readoptDetachedJobs(ctx?.sessionManager?.getSessionFile());
			if (liveAdopted > 0 && jobsLedgerContext) armJobsWatcher(jobsLedgerContext.path, runJobsWatcherTick);
		}
	});

	// The roster rides a keyed custom section rather than the shared
	// appendSystemPrompt field other writers compose into, and assigns
	// nothing for an empty roster so the section is omitted the way the
	// skills block is; each run receives a fresh copy of the base sections,
	// so the keyed assignment is idempotent across turns.
	pi.on("before_agent_start", async (event, ctx) => {
		if (rosterSection === undefined) {
			rosterSection = formatAgentRosterForPrompt(discoverAgents(ctx.cwd, "both"));
		}
		if (rosterSection !== "") {
			event.systemPromptOptions.sections.agents = rosterSection;
		}
	});

	// The abort scope follows the shutdown reason (the Q2 ruling): a
	// reload or resume is the same session identity continuing, so its
	// running children survive the instance swap, the old instance's
	// settle path still records their outcome in the ledger, and
	// re-adoption on the next load re-attaches them; kill-on-reload is
	// the status quo this replaces, the one that emptied the strip
	// across a /reload. Quit, new, and fork end or replace the session
	// identity the jobs belong to, so their children abort. The exit
	// handler membership retires with the children it would SIGTERM;
	// at reload and resume it stays, so a later clean process exit still
	// SIGTERMs the survivors. shuttingDown stays unconditional: the old
	// instance's wake is dead under every reason.
	pi.on("session_shutdown", async (event) => {
		disarmJobsWatcher();
		shuttingDown = true;
		// The quiescence retirement runs before the reason branch: a reload
		// or resume whose jobs all settled before the shutdown would
		// otherwise leave a registry no future settle will ever fire into,
		// accumulating one entry per reload; the running-check makes the
		// call safe on the abort path too, where the explicit delete below
		// still lands.
		retireRegistryIfQuiesced();
		if (SHUTDOWN_ABORT_REASONS.has(event.reason)) {
			killRunningJobs();
			activeJobRegistries.delete(jobs);
		}
	});

	// Settle-time fallback: completion normally delivers results via the wake,
	// but a job can land finished and uncollected here when completion races
	// settlement processing. The shared collected flag keeps delivery exactly
	// once; an empty or fully collected registry never continues.
	pi.on("agent_before_settle", async (event) => {
		const undelivered = Array.from(jobs.values()).filter((job) => job.status !== "running" && !job.collected);
		if (undelivered.length === 0) return {};

		for (const job of undelivered) {
			job.collected = true;
			markJobCollectedInLedger(job);
		}
		return {
			entries: [
				...event.entries,
				...undelivered.map(
					(job): CustomMessageEntryDraft => ({
						type: "custom_message",
						customType: JOB_RESULT_CUSTOM_TYPE,
						content: jobResultMessage(job),
						display: true,
						details: job.results,
					}),
				),
			],
			continue: event.outcome === "completed" ? true : undefined,
		};
	});

	pi.registerTool({
		name: "jobs",
		label: "Jobs",
		description: [
			"Inspect and collect detached subagent jobs started via the subagent tool's detach option.",
			'action "status" returns per-job state without blocking.',
			'action "wait" blocks until the jobs finish or the timeout elapses, then returns final outputs and marks them collected.',
			"Results persist in the session's job registry until collected or the session ends.",
		].join(" "),
		parameters: JobsParams,

		async execute(_toolCallId, params, signal) {
			if (jobs.size === 0) {
				return {
					content: [
						{
							type: "text",
							text: 'No detached subagent jobs in this session. Start one with the subagent tool and detach: true.',
						},
					],
					details: [] as JobStatusSnapshot[],
				};
			}

			let selected: DetachedJob[];
			if (params.id) {
				const job = jobs.get(params.id);
				if (!job) {
					return {
						content: [
							{
								type: "text",
								text: `Unknown job id: ${params.id}. Known jobs: ${Array.from(jobs.keys()).join(", ")}.`,
							},
						],
						details: Array.from(jobs.values()).map(jobSnapshot),
						isError: true,
					};
				}
				selected = [job];
			} else {
				selected = Array.from(jobs.values());
			}

			if (params.action === "status") {
				return {
					content: [{ type: "text", text: `Detached subagent jobs:\n${selected.map(formatJobStatusLine).join("\n")}` }],
					details: selected.map(jobSnapshot),
				};
			}

			const timeoutSeconds = Math.min(
				Math.max(params.timeout ?? JOBS_WAIT_DEFAULT_TIMEOUT_S, 0),
				JOBS_WAIT_MAX_TIMEOUT_S,
			);
			const timeoutMs = timeoutSeconds * 1000;
			const unfinished = selected.filter((job) => job.status === "running");
			let timedOut = false;
			if (unfinished.length > 0) {
				let waitTimer: ReturnType<typeof setTimeout> | undefined;
				const outcome = await Promise.race([
					Promise.all(unfinished.map((job) => job.done)).then(() => "done" as const),
					new Promise<"timeout">((resolve) => {
						waitTimer = setTimeout(() => resolve("timeout"), timeoutMs);
					}),
					new Promise<"aborted">((resolve) => {
						if (signal) {
							if (signal.aborted) resolve("aborted");
							else signal.addEventListener("abort", () => resolve("aborted"), { once: true });
						}
					}),
				]);
				if (waitTimer) clearTimeout(waitTimer);
				timedOut = outcome === "timeout";
			}

			const parts: string[] = [];
			const collectible = selected.filter((job) => job.status !== "running" && !job.collected);
			for (const job of collectible) {
				job.collected = true;
				markJobCollectedInLedger(job);
			}
			for (const job of collectible) {
				const status = job.status === "failed" ? "failed" : "completed";
				parts.push(`${statusGlyph(job.status)} job ${job.id} (${job.agentNames.join(", ")}) ${status}:\n\n${jobResultSummary(job)}`);
			}
			for (const job of selected.filter((candidate) => candidate.status !== "running" && !collectible.includes(candidate))) {
				const status = job.status === "failed" ? "failed" : "completed";
				parts.push(`${statusGlyph(job.status)} job ${job.id} (${job.agentNames.join(", ")}) ${status} (collected earlier; output not repeated)`);
			}
			const stillRunning = selected.filter((job) => job.status === "running");
			if (stillRunning.length > 0) {
				const list = stillRunning.map((job) => `${job.id} (${job.agentNames.join(", ")}, ${jobElapsed(job)})`).join(", ");
				parts.push(
					timedOut
						? `${statusGlyph("running")} Timed out after ${formatDuration(timeoutMs)} waiting for: ${list}. Call jobs wait again to keep waiting.`
						: `${statusGlyph("running")} Still running: ${list}. Call jobs wait again to collect outputs when they finish.`,
				);
			}
			return {
				content: [{ type: "text", text: parts.join("\n\n---\n\n") }],
				details: selected.map((job): JobWaitSnapshot => ({
					...jobSnapshot(job),
					results: job.results,
				})),
			};
		},
	});

	pi.registerTool({
		name: "subagent",
		label: "Subagent",
		description: [
			"Delegate tasks to specialized subagents with isolated context.",
			"Modes: single (agent + task), parallel (tasks array), chain (sequential with {previous} placeholder).",
			'Set detach: true to run in the background: returns job IDs immediately; collect results with the jobs tool (status/wait). Agents whose frontmatter sets "detach: false" reject detached dispatch.',
			`Default agent scope is "user" (from ${path.join(getAgentDir(), "agents")}).`,
			`To enable project-local agents in ${CONFIG_DIR_NAME}/agents, set agentScope: "both" (or "project").`,
		].join(" "),
		parameters: SubagentParams,

		async execute(_toolCallId, params, signal, onUpdate, ctx) {
			const agentScope: AgentScope = params.agentScope ?? "user";
			// The routing input is built per dispatch from the session working
			// state, so a /provider switch applies to the next dispatch and to
			// any not-yet-started detached slot (the routing reads live state);
			// inert routing yields undefined and the legacy resolution.
			const routingInput = await buildDispatchRoutingInput(routingSession, ctx.modelRegistry);
			const dispatchDefaults: DispatchDefaults = {
				model: ctx.model ? `${ctx.model.provider}/${ctx.model.id}` : undefined,
				thinkingLevel: ctx.thinkingLevel,
				routing: routingInput,
			};
			const parentSessionId = ctx.sessionManager?.getSessionId();
			const discovery = discoverAgents(ctx.cwd, agentScope);
			const agents = discovery.agents;
			// The registry pickup sites record the spawn-time runtime (model
			// and thinking level) on their nodes through the same resolution
			// runSingleAgent spawns with.
			const resolveAgentRuntime = (agentName: string) =>
				resolveDispatchRuntime(agents.find((candidate) => candidate.name === agentName), dispatchDefaults);
			const confirmProjectAgents = params.confirmProjectAgents ?? true;

			const hasChain = (params.chain?.length ?? 0) > 0;
			const hasTasks = (params.tasks?.length ?? 0) > 0;
			const hasSingle = Boolean(params.agent && params.task);
			const modeCount = Number(hasChain) + Number(hasTasks) + Number(hasSingle);

			const makeDetails =
				(mode: "single" | "parallel" | "chain") =>
				(results: SingleResult[]): SubagentDetails => ({
					mode,
					agentScope,
					projectAgentsDir: discovery.projectAgentsDir,
					results,
				});

			if (modeCount !== 1) {
				const available = agents.map((a) => `${a.name} (${a.source})`).join(", ") || "none";
				return {
					content: [
						{
							type: "text",
							text: `Invalid parameters. Provide exactly one mode.\nAvailable agents: ${available}`,
						},
					],
					details: makeDetails("single")([]),
				};
			}

			if (
				(agentScope === "project" || agentScope === "both") &&
				confirmProjectAgents &&
				ctx.hasUI &&
				!ctx.isProjectTrusted()
			) {
				const requestedAgentNames = new Set<string>();
				if (params.chain) for (const step of params.chain) requestedAgentNames.add(step.agent);
				if (params.tasks) for (const t of params.tasks) requestedAgentNames.add(t.agent);
				if (params.agent) requestedAgentNames.add(params.agent);

				const projectAgentsRequested = Array.from(requestedAgentNames)
					.map((name) => agents.find((a) => a.name === name))
					.filter((a): a is AgentConfig => a?.source === "project");

				if (projectAgentsRequested.length > 0) {
					const names = projectAgentsRequested.map((a) => a.name).join(", ");
					const dir = discovery.projectAgentsDir ?? "(unknown)";
					const ok = await ctx.ui.confirm(
						"Run project-local agents?",
						`Agents: ${names}\nSource: ${dir}\n\nProject agents are repo-controlled. Only continue for trusted repositories.`,
					);
					if (!ok)
						return {
							content: [{ type: "text", text: "Canceled: project-local agents not approved." }],
							details: makeDetails(hasChain ? "chain" : hasTasks ? "parallel" : "single")([]),
						};
				}
			}

			const steps: DispatchStep[] = hasChain
				? params.chain!.map((step) => ({ agent: step.agent, task: step.task, cwd: step.cwd }))
				: hasTasks
					? params.tasks!.map((task) => ({ agent: task.agent, task: task.task, cwd: task.cwd }))
					: [{ agent: params.agent!, task: params.task!, cwd: params.cwd }];
			const mode: "single" | "parallel" | "chain" = hasChain ? "chain" : hasTasks ? "parallel" : "single";

			if (params.detach) {
				const rejection = validateDispatchSteps(mode, steps, agents);
				if (rejection) {
					return {
						content: [{ type: "text", text: rejection.message }],
						details: makeDetails(mode)([]),
						isError: rejection.isError,
					};
				}

				const runningJobs = Array.from(jobs.values()).filter((job) => job.status === "running");
				if (runningJobs.length >= MAX_RUNNING_DETACHED_JOBS) {
					return {
						content: [
							{
								type: "text",
								text: `Too many running detached jobs (${runningJobs.length}). Max is ${MAX_RUNNING_DETACHED_JOBS}. Collect finished results with the jobs tool and wait for running jobs to finish before starting more.`,
							},
						],
						details: makeDetails(mode)([]),
						isError: true,
					};
				}

				const blockedNames = [
					...new Set(
						steps
							.filter((step) => agents.find((agent) => agent.name === step.agent)?.detach === false)
							.map((step) => step.agent),
					),
				];
				if (blockedNames.length > 0) {
					return {
						content: [
							{
								type: "text",
								text: `Detached dispatch rejected: agent ${blockedNames.join(", ")} sets "detach: false" in its frontmatter. Dispatch ${blockedNames.length > 1 ? "them" : "it"} in blocking mode (omit detach) instead.`,
							},
						],
						details: makeDetails(mode)([]),
						isError: true,
					};
				}

				const job = createDetachedJob(`job-${nextJobId++}`, mode, steps);
				jobs.set(job.id, job);
				publishDetachedJobSnapshot(job, new Map());
				const ledgerContext = ensureJobsLedgerContext(ctx.sessionManager?.getSessionFile());
				recordLedgerCreation(ledgerContext, job);
				void runDetachedJob(
					job,
					steps,
					agents,
					dispatchDefaults,
					ctx.cwd,
					makeDetails(mode),
					(finishedJob) => {
						retireRegistryIfQuiesced();
						wakeOnCompletion(finishedJob);
					},
					parentSessionId,
					ledgerContext,
				);
				return {
					content: [
						{
							type: "text",
							text: `Detached subagent job ${job.id} started (${mode}: ${job.agentNames.join(", ")}). Collect results with the jobs tool (action "status" or "wait"); finished results are also delivered automatically as soon as the job finishes.`,
						},
					],
					details: makeDetails(mode)([]),
				};
			}

			if (params.chain && params.chain.length > 0) {
				const taskNode = dispatchRegistry.startTask({
					mode: "chain",
					prompt: params.chain[0].task,
				});
				try {
					const results: SingleResult[] = [];
					let previousOutput = "";

					for (let i = 0; i < params.chain.length; i++) {
						const step = params.chain[i];
						const taskWithContext = step.task.replace(/\{previous\}/g, previousOutput);
						const round = dispatchRegistry.startRound(taskNode.id, [
							{ agent: step.agent, step: i + 1, ...resolveAgentRuntime(step.agent) },
						]);

						// Create update callback that includes all previous results
						const chainUpdate: OnUpdateCallback = (partial) => {
							// Combine completed results with current streaming result
							const currentResult = partial.details?.results[0];
							syncRegistryAgent(dispatchRegistry, taskNode.id, round.index, 0, currentResult, step.cwd ?? ctx.cwd);
							if (currentResult && onUpdate) {
								const allResults = [...results, currentResult];
								onUpdate({
									content: partial.content,
									details: makeDetails("chain")(allResults),
								});
							}
						};

						const result = await runSingleAgent(
							ctx.cwd,
							dispatchDefaults,
							agents,
							step.agent,
							taskWithContext,
							step.cwd,
							i + 1,
							signal,
							chainUpdate,
							makeDetails("chain"),
							parentSessionId,
						);
						syncRegistryAgent(dispatchRegistry, taskNode.id, round.index, 0, result, step.cwd ?? ctx.cwd);
						results.push(result);

						const isError = isFailedResult(result);
						if (isError) {
							const errorMsg = getResultOutput(result);
							return {
								content: [{ type: "text", text: `Chain stopped at step ${i + 1} (${step.agent}): ${errorMsg}` }],
								details: makeDetails("chain")(results),
								isError: true,
							};
						}
						previousOutput = getFinalOutput(result.messages);
					}
					return {
						content: [{ type: "text", text: getFinalOutput(results[results.length - 1].messages) || "(no output)" }],
						details: makeDetails("chain")(results),
					};
				} finally {
					// Aborts and dispatch errors throw past the final sync; mark
					// any still-running agent failed so the strip never shows a
					// ghost hourglass. No-op when every agent already settled.
					dispatchRegistry.failRunningAgents(taskNode.id);
				}
			}

			if (params.tasks && params.tasks.length > 0) {
				const rejection = validateDispatchSteps("parallel", steps, agents);
				if (rejection) {
					return {
						content: [{ type: "text", text: rejection.message }],
						details: makeDetails("parallel")([]),
						isError: rejection.isError,
					};
				}

				const taskNode = dispatchRegistry.startTask({
					mode: "parallel",
					prompt: params.tasks[0].task,
				});
				// The round opens with an empty roster: agent nodes are
				// published lazily at worker pickup (startAgent below), so
				// queued agents tick no durations and never render as running
				// rows — the same pattern detached's startSlot follows.
				const dispatchRound = dispatchRegistry.startRound(taskNode.id, []);
				try {
					// Track all results for streaming updates
					const allResults: SingleResult[] = new Array(params.tasks.length);

					// Initialize placeholder results
					for (let i = 0; i < params.tasks.length; i++) {
						allResults[i] = {
							agent: params.tasks[i].agent,
							agentSource: "unknown",
							task: params.tasks[i].task,
							exitCode: -1, // -1 = still running
							messages: [],
							stderr: "",
							usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, contextTokens: 0, turns: 0 },
						};
					}

					const emitParallelUpdate = () => {
						if (onUpdate) {
							const running = allResults.filter((r) => r.exitCode === -1).length;
							const done = allResults.filter((r) => r.exitCode !== -1).length;
							onUpdate({
								content: [
									{ type: "text", text: `Parallel: ${done}/${allResults.length} done, ${running} running...` },
								],
								details: makeDetails("parallel")([...allResults]),
							});
						}
					};

					const results = await mapWithConcurrencyLimit(params.tasks, MAX_CONCURRENCY, async (t, index) => {
						dispatchRegistry.startAgent(taskNode.id, dispatchRound.index, index, {
							agent: t.agent,
							...resolveAgentRuntime(t.agent),
						});
						const result = await runSingleAgent(
							ctx.cwd,
							dispatchDefaults,
							agents,
							t.agent,
							t.task,
							t.cwd,
							undefined,
							signal,
							// Per-task update callback
							(partial) => {
								if (partial.details?.results[0]) {
									allResults[index] = partial.details.results[0];
									syncRegistryAgent(dispatchRegistry, taskNode.id, dispatchRound.index, index, partial.details.results[0], t.cwd ?? ctx.cwd);
									emitParallelUpdate();
								}
							},
							makeDetails("parallel"),
							parentSessionId,
						);
						allResults[index] = result;
						syncRegistryAgent(dispatchRegistry, taskNode.id, dispatchRound.index, index, result, t.cwd ?? ctx.cwd);
						emitParallelUpdate();
						return result;
					});

					const successCount = results.filter((r) => !isFailedResult(r)).length;
					const summaries = results.map((r) => {
						const output = truncateParallelOutput(getResultOutput(r));
						const status = isFailedResult(r)
							? `failed${r.stopReason && r.stopReason !== "end" ? ` (${r.stopReason})` : ""}`
							: "completed";
						return `### [${r.agent}] ${status}\n\n${output}`;
					});
					return {
						content: [
							{
								type: "text",
								text: `Parallel: ${successCount}/${results.length} succeeded\n\n${summaries.join("\n\n---\n\n")}`,
							},
						],
						details: makeDetails("parallel")(results),
					};
				} finally {
					// Aborts and dispatch errors throw past the final sync; mark
					// any still-running agent failed so the strip never shows a
					// ghost hourglass. No-op when every agent already settled.
					dispatchRegistry.failRunningAgents(taskNode.id);
				}
			}

			if (params.agent && params.task) {
				const taskNode = dispatchRegistry.startTask({
					mode: "single",
					prompt: params.task,
				});
				const dispatchRound = dispatchRegistry.startRound(taskNode.id, [{ agent: params.agent, ...resolveAgentRuntime(params.agent) }]);
				try {
					const streamingUpdate: OnUpdateCallback = (partial) => {
						syncRegistryAgent(dispatchRegistry, taskNode.id, dispatchRound.index, 0, partial.details?.results[0], params.cwd ?? ctx.cwd);
						onUpdate?.(partial);
					};
					const result = await runSingleAgent(
						ctx.cwd,
						dispatchDefaults,
						agents,
						params.agent,
						params.task,
						params.cwd,
						undefined,
						signal,
						streamingUpdate,
						makeDetails("single"),
						parentSessionId,
					);
					syncRegistryAgent(dispatchRegistry, taskNode.id, dispatchRound.index, 0, result, params.cwd ?? ctx.cwd);
					const isError = isFailedResult(result);
					if (isError) {
						const errorMsg = getResultOutput(result);
						return {
							content: [{ type: "text", text: `Agent ${result.stopReason || "failed"}: ${errorMsg}` }],
							details: makeDetails("single")([result]),
							isError: true,
						};
					}
					return {
						content: [{ type: "text", text: getFinalOutput(result.messages) || "(no output)" }],
						details: makeDetails("single")([result]),
					};
				} finally {
					// Aborts and dispatch errors throw past the final sync; mark
					// any still-running agent failed so the strip never shows a
					// ghost hourglass. No-op when every agent already settled.
					dispatchRegistry.failRunningAgents(taskNode.id);
				}
			}

			const available = agents.map((a) => `${a.name} (${a.source})`).join(", ") || "none";
			return {
				content: [{ type: "text", text: `Invalid parameters. Available agents: ${available}` }],
				details: makeDetails("single")([]),
			};
		},

		renderCall(args, theme, _context) {
			const scope: AgentScope = args.agentScope ?? "user";
			const detachLabel = args.detach ? theme.fg("warning", " detached") : "";
			if (args.chain && args.chain.length > 0) {
				let text =
					theme.fg("toolTitle", theme.bold("subagent ")) +
					theme.fg("accent", `chain (${args.chain.length} steps)`) +
					theme.fg("muted", ` [${scope}]`) +
					detachLabel;
				for (let i = 0; i < Math.min(args.chain.length, 3); i++) {
					const step = args.chain[i];
					// Clean up {previous} placeholder for display
					const cleanTask = step.task.replace(/\{previous\}/g, "").trim();
					const preview = cleanTask.length > 40 ? `${cleanTask.slice(0, 40)}...` : cleanTask;
					text +=
						"\n  " +
						theme.fg("muted", `${i + 1}.`) +
						" " +
						theme.fg("accent", step.agent) +
						theme.fg("dim", ` ${preview}`);
				}
				if (args.chain.length > 3) text += `\n  ${theme.fg("muted", `... +${args.chain.length - 3} more`)}`;
				return new Text(text, 0, 0);
			}
			if (args.tasks && args.tasks.length > 0) {
				let text =
					theme.fg("toolTitle", theme.bold("subagent ")) +
					theme.fg("accent", `parallel (${args.tasks.length} tasks)`) +
					theme.fg("muted", ` [${scope}]`) +
					detachLabel;
				for (const t of args.tasks.slice(0, 3)) {
					const preview = t.task.length > 40 ? `${t.task.slice(0, 40)}...` : t.task;
					text += `\n  ${theme.fg("accent", t.agent)}${theme.fg("dim", ` ${preview}`)}`;
				}
				if (args.tasks.length > 3) text += `\n  ${theme.fg("muted", `... +${args.tasks.length - 3} more`)}`;
				return new Text(text, 0, 0);
			}
			const agentName = args.agent || "...";
			const preview = args.task ? (args.task.length > 60 ? `${args.task.slice(0, 60)}...` : args.task) : "...";
			let text =
				theme.fg("toolTitle", theme.bold("subagent ")) +
				theme.fg("accent", agentName) +
				theme.fg("muted", ` [${scope}]`) +
				detachLabel;
			text += `\n  ${theme.fg("dim", preview)}`;
			return new Text(text, 0, 0);
		},

		renderResult(result, { expanded }, theme, _context) {
			const details = result.details as SubagentDetails | undefined;
			if (!details || details.results.length === 0) {
				const text = result.content[0];
				return new Text(text?.type === "text" ? text.text : "(no output)", 0, 0);
			}

			const mdTheme = getMarkdownTheme();

			const renderDisplayItems = (items: DisplayItem[], limit?: number) => {
				const toShow = limit ? items.slice(-limit) : items;
				const skipped = limit && items.length > limit ? items.length - limit : 0;
				let text = "";
				if (skipped > 0) text += theme.fg("muted", `... ${skipped} earlier items\n`);
				for (const item of toShow) {
					if (item.type === "text") {
						const preview = expanded ? item.text : item.text.split("\n").slice(0, 3).join("\n");
						text += `${theme.fg("toolOutput", preview)}\n`;
					} else {
						text += `${theme.fg("muted", "→ ") + formatToolCall(item.name, item.args, theme.fg.bind(theme))}\n`;
					}
				}
				return text.trimEnd();
			};

			if (details.mode === "single" && details.results.length === 1) {
				const r = details.results[0];
				const isRunning = r.exitCode === -1;
				const isError = !isRunning && isFailedResult(r);
				const icon = isRunning ? theme.fg("warning", "⏳") : isError ? theme.fg("error", "✗") : theme.fg("success", "✓");
				const displayItems = getDisplayItems(r.messages);
				const finalOutput = getFinalOutput(r.messages);

				if (expanded) {
					const container = new Container();
					let header = `${icon} ${theme.fg("toolTitle", theme.bold(r.agent))}${theme.fg("muted", ` (${r.agentSource})`)}`;
					if (isError && r.stopReason) header += ` ${theme.fg("error", `[${r.stopReason}]`)}`;
					container.addChild(new Text(header, 0, 0));
					if (isError && r.errorMessage)
						container.addChild(new Text(theme.fg("error", `Error: ${r.errorMessage}`), 0, 0));
					container.addChild(new Spacer(1));
					container.addChild(new Text(theme.fg("muted", "─── Task ───"), 0, 0));
					container.addChild(new Text(theme.fg("dim", r.task), 0, 0));
					container.addChild(new Spacer(1));
					container.addChild(new Text(theme.fg("muted", "─── Output ───"), 0, 0));
					if (displayItems.length === 0 && !finalOutput) {
						container.addChild(new Text(theme.fg("muted", "(no output)"), 0, 0));
					} else {
						for (const item of displayItems) {
							if (item.type === "toolCall")
								container.addChild(
									new Text(
										theme.fg("muted", "→ ") + formatToolCall(item.name, item.args, theme.fg.bind(theme)),
										0,
										0,
									),
								);
						}
						if (finalOutput) {
							container.addChild(new Spacer(1));
							container.addChild(new Markdown(finalOutput.trim(), 0, 0, mdTheme));
						}
					}
					const usageStr = formatUsageStats(r.usage, r.model);
					if (usageStr) {
						container.addChild(new Spacer(1));
						container.addChild(new Text(theme.fg("dim", usageStr), 0, 0));
					}
					return container;
				}

				let text = `${icon} ${theme.fg("toolTitle", theme.bold(r.agent))}${theme.fg("muted", ` (${r.agentSource})`)}`;
				if (isError && r.stopReason) text += ` ${theme.fg("error", `[${r.stopReason}]`)}`;
				if (isError && r.errorMessage) text += `\n${theme.fg("error", `Error: ${r.errorMessage}`)}`;
				else if (displayItems.length === 0) text += `\n${theme.fg("muted", "(no output)")}`;
				else {
					text += `\n${renderDisplayItems(displayItems, COLLAPSED_ITEM_COUNT)}`;
					if (displayItems.length > COLLAPSED_ITEM_COUNT) text += `\n${theme.fg("muted", "(Ctrl+O to expand)")}`;
				}
				const usageStr = formatUsageStats(r.usage, r.model);
				if (usageStr) text += `\n${theme.fg("dim", usageStr)}`;
				return new Text(text, 0, 0);
			}

			const aggregateUsage = (results: SingleResult[]) => {
				const total = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, turns: 0 };
				for (const r of results) {
					total.input += r.usage.input;
					total.output += r.usage.output;
					total.cacheRead += r.usage.cacheRead;
					total.cacheWrite += r.usage.cacheWrite;
					total.cost += r.usage.cost;
					total.turns += r.usage.turns;
				}
				return total;
			};

			if (details.mode === "chain") {
				const isRunning = details.results.some((r) => r.exitCode === -1);
				const successCount = details.results.filter((r) => r.exitCode === 0).length;
				const icon = isRunning
					? theme.fg("warning", "⏳")
					: successCount === details.results.length
						? theme.fg("success", "✓")
						: theme.fg("error", "✗");

				if (expanded) {
					const container = new Container();
					container.addChild(
						new Text(
							icon +
								" " +
								theme.fg("toolTitle", theme.bold("chain ")) +
								theme.fg("accent", `${successCount}/${details.results.length} steps`),
							0,
							0,
						),
					);

					for (const r of details.results) {
						const rIcon = r.exitCode === -1 ? theme.fg("warning", "⏳") : r.exitCode === 0 ? theme.fg("success", "✓") : theme.fg("error", "✗");
						const displayItems = getDisplayItems(r.messages);
						const finalOutput = getFinalOutput(r.messages);

						container.addChild(new Spacer(1));
						container.addChild(
							new Text(
								`${theme.fg("muted", `─── Step ${r.step}: `) + theme.fg("accent", r.agent)} ${rIcon}`,
								0,
								0,
							),
						);
						container.addChild(new Text(theme.fg("muted", "Task: ") + theme.fg("dim", r.task), 0, 0));

						// Show tool calls
						for (const item of displayItems) {
							if (item.type === "toolCall") {
								container.addChild(
									new Text(
										theme.fg("muted", "→ ") + formatToolCall(item.name, item.args, theme.fg.bind(theme)),
										0,
										0,
									),
								);
							}
						}

						// Show final output as markdown
						if (finalOutput) {
							container.addChild(new Spacer(1));
							container.addChild(new Markdown(finalOutput.trim(), 0, 0, mdTheme));
						}

						const stepUsage = formatUsageStats(r.usage, r.model);
						if (stepUsage) container.addChild(new Text(theme.fg("dim", stepUsage), 0, 0));
					}

					const usageStr = formatUsageStats(aggregateUsage(details.results));
					if (usageStr) {
						container.addChild(new Spacer(1));
						container.addChild(new Text(theme.fg("dim", `Total: ${usageStr}`), 0, 0));
					}
					return container;
				}

				// Collapsed view
				let text =
					icon +
					" " +
					theme.fg("toolTitle", theme.bold("chain ")) +
					theme.fg("accent", `${successCount}/${details.results.length} steps`);
				for (const r of details.results) {
					const rIcon = r.exitCode === -1 ? theme.fg("warning", "⏳") : r.exitCode === 0 ? theme.fg("success", "✓") : theme.fg("error", "✗");
					const displayItems = getDisplayItems(r.messages);
					text += `\n\n${theme.fg("muted", `─── Step ${r.step}: `)}${theme.fg("accent", r.agent)} ${rIcon}`;
					if (displayItems.length === 0) text += `\n${theme.fg("muted", "(no output)")}`;
					else text += `\n${renderDisplayItems(displayItems, 5)}`;
				}
				const usageStr = formatUsageStats(aggregateUsage(details.results));
				if (usageStr) text += `\n\n${theme.fg("dim", `Total: ${usageStr}`)}`;
				text += `\n${theme.fg("muted", "(Ctrl+O to expand)")}`;
				return new Text(text, 0, 0);
			}

			if (details.mode === "parallel") {
				const running = details.results.filter((r) => r.exitCode === -1).length;
				const successCount = details.results.filter((r) => r.exitCode !== -1 && !isFailedResult(r)).length;
				const failCount = details.results.filter((r) => r.exitCode !== -1 && isFailedResult(r)).length;
				const isRunning = running > 0;
				const icon = isRunning
					? theme.fg("warning", "⏳")
					: failCount > 0
						? theme.fg("warning", "◐")
						: theme.fg("success", "✓");
				const status = isRunning
					? `${successCount + failCount}/${details.results.length} done, ${running} running`
					: `${successCount}/${details.results.length} tasks`;

				if (expanded && !isRunning) {
					const container = new Container();
					container.addChild(
						new Text(
							`${icon} ${theme.fg("toolTitle", theme.bold("parallel "))}${theme.fg("accent", status)}`,
							0,
							0,
						),
					);

					for (const r of details.results) {
						const rIcon = isFailedResult(r) ? theme.fg("error", "✗") : theme.fg("success", "✓");
						const displayItems = getDisplayItems(r.messages);
						const finalOutput = getFinalOutput(r.messages);

						container.addChild(new Spacer(1));
						container.addChild(
							new Text(`${theme.fg("muted", "─── ") + theme.fg("accent", r.agent)} ${rIcon}`, 0, 0),
						);
						container.addChild(new Text(theme.fg("muted", "Task: ") + theme.fg("dim", r.task), 0, 0));

						// Show tool calls
						for (const item of displayItems) {
							if (item.type === "toolCall") {
								container.addChild(
									new Text(
										theme.fg("muted", "→ ") + formatToolCall(item.name, item.args, theme.fg.bind(theme)),
										0,
										0,
									),
								);
							}
						}

						// Show final output as markdown
						if (finalOutput) {
							container.addChild(new Spacer(1));
							container.addChild(new Markdown(finalOutput.trim(), 0, 0, mdTheme));
						}

						const taskUsage = formatUsageStats(r.usage, r.model);
						if (taskUsage) container.addChild(new Text(theme.fg("dim", taskUsage), 0, 0));
					}

					const usageStr = formatUsageStats(aggregateUsage(details.results));
					if (usageStr) {
						container.addChild(new Spacer(1));
						container.addChild(new Text(theme.fg("dim", `Total: ${usageStr}`), 0, 0));
					}
					return container;
				}

				// Collapsed view (or still running)
				let text = `${icon} ${theme.fg("toolTitle", theme.bold("parallel "))}${theme.fg("accent", status)}`;
				for (const r of details.results) {
					const rIcon =
						r.exitCode === -1
							? theme.fg("warning", "⏳")
							: isFailedResult(r)
								? theme.fg("error", "✗")
								: theme.fg("success", "✓");
					const displayItems = getDisplayItems(r.messages);
					text += `\n\n${theme.fg("muted", "─── ")}${theme.fg("accent", r.agent)} ${rIcon}`;
					if (displayItems.length === 0)
						text += `\n${theme.fg("muted", r.exitCode === -1 ? "(running...)" : "(no output)")}`;
					else text += `\n${renderDisplayItems(displayItems, 5)}`;
				}
				if (!isRunning) {
					const usageStr = formatUsageStats(aggregateUsage(details.results));
					if (usageStr) text += `\n\n${theme.fg("dim", `Total: ${usageStr}`)}`;
				}
				if (!expanded) text += `\n${theme.fg("muted", "(Ctrl+O to expand)")}`;
				return new Text(text, 0, 0);
			}

			const text = result.content[0];
			return new Text(text?.type === "text" ? text.text : "(no output)", 0, 0);
		},
	});
}
