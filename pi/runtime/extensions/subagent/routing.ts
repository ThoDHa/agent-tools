/**
 * Provider routing state: the groups config, the local state sidecar,
 * the precedence resolution, and the /provider command's pure surface.
 *
 * Two sidecar files follow the cooldown precedent, both living beside
 * this module:
 *
 * - `provider-groups.json` (tracked): named groups mapping agent names
 *   to `provider/model` strings, plus the `default` group field.
 * - `provider-routing.local.json` (untracked, gitignored): the declared
 *   starting state — the active group and per-agent overrides.
 *
 * Per the Q4 user ruling the files are the declared starting state,
 * loaded once at session start; nothing in this module writes them.
 * The `/provider` command mutates the in-memory session working state
 * (`createRoutingSession`), so an in-session switch applies to the next
 * dispatch and dies with the session, and a fresh session or /reload
 * falls back to the declared files.
 *
 * Resolution precedence: the per-agent session override, then the
 * active group's entry, then the agent frontmatter `model`, then the
 * parent session default. Degradation is structural: an unknown group
 * name in the state, an agent absent from the active group, and an
 * override or group entry whose model resolves to no available model
 * all fall through to the next precedence level; the first two kinds
 * of failure are recorded as named problems on the resolution result
 * for `/provider status` to surface (an absent group entry is normal
 * partial coverage and records no problem). Availability is consulted
 * only through the injected `availableModels` set, so resolution stays
 * synchronous and hermetic.
 *
 * Dependency-free by design (node builtins only) so plain-node suites
 * pin every behavior directly.
 */

import * as fs from "node:fs";

/** Filename of the untracked local state sidecar resolved beside the tracked groups config. */
export const ROUTING_STATE_FILENAME = "provider-routing.local.json";

/** Where an agent's effective model was resolved from. */
export type RoutingOrigin = "override" | "group" | "frontmatter" | "session";

/** A parsed, validated groups config. */
export interface ProviderGroupsConfig {
	defaultGroup?: string;
	groups: Record<string, Record<string, string>>;
}

/** The declared starting state (and the session working state's shape). */
export interface ProviderRoutingState {
	activeGroup?: string;
	overrides: Record<string, string>;
}

/** The per-dispatch routing inputs `resolveAgentRouting` consumes. */
export interface RoutingInput {
	config?: ProviderGroupsConfig;
	state?: ProviderRoutingState;
	/**
	 * Every currently available model in both the `provider/id` and the
	 * bare `id` form (see `buildAvailableModelSet`). Absent means no
	 * availability filtering: routing legs are accepted unfiltered.
	 */
	availableModels?: ReadonlySet<string>;
}

/** The session-scoped routing working state one extension instance owns. */
export interface RoutingSession {
	config?: ProviderGroupsConfig;
	state: ProviderRoutingState;
	/** Set when the dispatch-time availability check failed, for `/provider status` to surface; cleared by the next successful fetch. */
	availabilityProblem?: string;
}

/** One agent's resolved routing: the effective model and where it came from. */
export interface AgentRouting {
	model?: string;
	origin?: RoutingOrigin;
	/** The active group's name, set only when the origin is "group". */
	group?: string;
	/** Why routing legs were skipped, in skip order; empty on a clean resolution. */
	problems: string[];
}

interface LoadResult<T> {
	value?: T;
	problems: string[];
}

function readJsonFile(filePath: string, label: string): LoadResult<unknown> {
	let text: string;
	try {
		text = fs.readFileSync(filePath, "utf8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return { problems: [] };
		const reason = error instanceof Error ? error.message : String(error);
		return { problems: [`${label}: cannot read ${filePath}: ${reason}`] };
	}
	try {
		return { value: JSON.parse(text), problems: [] };
	} catch (error) {
		const reason = error instanceof Error ? error.message : String(error);
		return { problems: [`${label}: ${filePath} is not valid JSON: ${reason}`] };
	}
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nonEmptyString(value: unknown): value is string {
	return typeof value === "string" && value.trim() !== "";
}

/**
 * Read and validate the tracked groups config at filePath. A missing
 * file is inert with no problems: routing is opt-in through the file's
 * presence. Invalid JSON and schema violations come back as an inert
 * config with named problems, so dispatches continue on the legacy
 * behavior while `/provider status` surfaces the failure.
 */
export function loadProviderGroupsConfig(filePath: string): { config?: ProviderGroupsConfig; problems: string[] } {
	const read = readJsonFile(filePath, "provider groups config");
	if (read.value === undefined) return { problems: read.problems };
	const problems: string[] = [];
	const raw = read.value;
	if (!isPlainObject(raw)) {
		return { problems: [...read.problems, `provider groups config: ${filePath} must be a JSON object`] };
	}
	if (!isPlainObject(raw.groups)) {
		return { problems: [...read.problems, `provider groups config: ${filePath}: "groups" must be an object of groups`] };
	}
	const groups: Record<string, Record<string, string>> = {};
	for (const [groupName, entries] of Object.entries(raw.groups)) {
		if (!nonEmptyString(groupName)) {
			problems.push(`provider groups config: ${filePath}: a group name must be a non-empty string`);
			continue;
		}
		if (!isPlainObject(entries)) {
			problems.push(`provider groups config: ${filePath}: group "${groupName}" must be an object mapping agent names to model strings`);
			continue;
		}
		const mapped: Record<string, string> = {};
		for (const [agentName, model] of Object.entries(entries)) {
			if (!nonEmptyString(agentName)) {
				problems.push(`provider groups config: ${filePath}: group "${groupName}" has an empty agent name`);
				continue;
			}
			if (!nonEmptyString(model)) {
				problems.push(`provider groups config: ${filePath}: group "${groupName}" entry "${agentName}" must be a non-empty model string`);
				continue;
			}
			mapped[agentName] = model;
		}
		groups[groupName] = mapped;
	}
	const groupNames = Object.keys(groups);
	let defaultGroup: string | undefined;
	if (raw.default !== undefined) {
		if (!nonEmptyString(raw.default)) {
			problems.push(`provider groups config: ${filePath}: "default" must be a non-empty string naming a defined group`);
		} else if (!(raw.default in groups)) {
			problems.push(`provider groups config: ${filePath}: "default" names "${raw.default}", which is not a defined group`);
		} else {
			defaultGroup = raw.default;
		}
	} else if (groupNames.length > 0) {
		problems.push(`provider groups config: ${filePath}: "default" must name the group to activate when groups are defined`);
	}
	if (problems.length > 0) return { problems };
	return { config: { defaultGroup, groups }, problems: [] };
}

/**
 * Read and validate the untracked state sidecar at filePath. The same
 * posture as the groups config: missing is inert and silent, invalid is
 * inert with named problems. The file is the declared starting state;
 * nothing here writes it.
 */
export function loadProviderRoutingState(filePath: string): { state?: ProviderRoutingState; problems: string[] } {
	const read = readJsonFile(filePath, "provider routing state");
	if (read.value === undefined) return { problems: read.problems };
	const problems: string[] = [];
	const raw = read.value;
	if (!isPlainObject(raw)) {
		return { problems: [...read.problems, `provider routing state: ${filePath} must be a JSON object`] };
	}
	let activeGroup: string | undefined;
	if (raw.activeGroup !== undefined) {
		if (!nonEmptyString(raw.activeGroup)) {
			problems.push(`provider routing state: ${filePath}: "activeGroup" must be a non-empty string when present`);
		} else {
			activeGroup = raw.activeGroup;
		}
	}
	const overrides: Record<string, string> = {};
	if (raw.overrides !== undefined) {
		if (!isPlainObject(raw.overrides)) {
			problems.push(`provider routing state: ${filePath}: "overrides" must be an object mapping agent names to model strings`);
		} else {
			for (const [agentName, model] of Object.entries(raw.overrides)) {
				if (!nonEmptyString(agentName)) {
					problems.push(`provider routing state: ${filePath}: overrides has an empty agent name`);
					continue;
				}
				if (!nonEmptyString(model)) {
					problems.push(`provider routing state: ${filePath}: the override for "${agentName}" must be a non-empty model string`);
					continue;
				}
				overrides[agentName] = model;
			}
		}
	}
	if (problems.length > 0) return { problems };
	return { state: { activeGroup, overrides }, problems: [] };
}

/**
 * Open the session working state: a copy of the declared sidecar state
 * (so later hand edits or /provider writes to the same object never
 * alias the loaded record) beside the loaded groups config. The /provider
 * command mutates `state`; dispatches read it fresh every time.
 */
export function createRoutingSession(config?: ProviderGroupsConfig, declared?: ProviderRoutingState): RoutingSession {
	return {
		config,
		state: { activeGroup: declared?.activeGroup, overrides: { ...(declared?.overrides ?? {}) } },
	};
}

/**
 * Build the available-model set from a model registry listing: every
 * model enters in both the `provider/id` form and the bare `id` form,
 * the two spellings `matchesAvailableModel` accepts. Empty or absent
 * provider/id parts are skipped rather than poisoning the set with
 * degenerate keys.
 */
export function buildAvailableModelSet(models: ReadonlyArray<{ provider: string; id: string }>): Set<string> {
	const available = new Set<string>();
	for (const model of models) {
		if (typeof model?.provider === "string" && model.provider !== "" && typeof model?.id === "string" && model.id !== "") {
			available.add(`${model.provider}/${model.id}`);
			available.add(model.id);
		}
	}
	return available;
}

/**
 * Strip pi's optional `:thinking` suffix from a `--model` pattern
 * (everything after the last colon, when a non-empty pattern remains),
 * then match the exact set forms. The set — not pi's fuzzy matching —
 * is the availability oracle here, so an unmatched pattern only means
 * "no available model spells itself this way", the condition
 * degradation guards against.
 */
export function matchesAvailableModel(pattern: string, available: ReadonlySet<string>): boolean {
	if (pattern === "") return false;
	const suffixStart = pattern.lastIndexOf(":");
	const stripped = suffixStart > 0 && suffixStart < pattern.length - 1 ? pattern.slice(0, suffixStart) : pattern;
	return available.has(stripped);
}

/**
 * Resolve one agent's effective model through the precedence chain:
 * the per-agent session override, the active group's entry, the agent
 * frontmatter `model`, the parent session default. An unknown agent
 * claims nothing (the dispatch fails before spawning). Routing legs
 * whose model fails the availability set degrade to the next level
 * with a named problem; with no set they are accepted unfiltered. An
 * agent absent from the active group degrades silently (partial group
 * coverage is normal; the origin is what status surfaces). No routing
 * input at all reproduces the legacy `agent.model ?? sessionModel`
 * exactly, with the origin naming where the model came from.
 */
export function resolveAgentRouting(
	agent: { name: string; model?: string } | undefined,
	routing: RoutingInput | undefined,
	sessionModel?: string,
): AgentRouting {
	const problems: string[] = [];
	if (!agent) return { problems };
	const state = routing?.state;
	const config = routing?.config;
	const availableModels = routing?.availableModels;

	const override = state?.overrides[agent.name];
	if (nonEmptyString(override)) {
		if (availableModels !== undefined && !matchesAvailableModel(override, availableModels)) {
			problems.push(`override ${override} for agent "${agent.name}" resolves to no available model; degrading`);
		} else {
			return { model: override, origin: "override", problems };
		}
	}

	const groupName = state?.activeGroup ?? config?.defaultGroup;
	if (nonEmptyString(groupName)) {
		const entries = config?.groups[groupName];
		if (entries === undefined) {
			problems.push(
				config === undefined
					? `the state names active group "${groupName}" but no groups config is loaded; degrading`
					: `the active group "${groupName}" is not defined in the groups config; degrading`,
			);
		} else {
			const entry = entries[agent.name];
			if (nonEmptyString(entry)) {
				if (availableModels !== undefined && !matchesAvailableModel(entry, availableModels)) {
					problems.push(`group "${groupName}" model ${entry} for agent "${agent.name}" resolves to no available model; degrading`);
				} else {
					return { model: entry, origin: "group", group: groupName, problems };
				}
			}
		}
	}

	if (agent.model !== undefined) return { model: agent.model, origin: "frontmatter", problems };
	if (sessionModel !== undefined) return { model: sessionModel, origin: "session", problems };
	return { problems };
}

/**
 * Build the per-dispatch routing input from the session working state.
 * Inert sessions (no group entries, no overrides, no declared active
 * group) return undefined so dispatchDefaults carries no routing and
 * the legacy resolution runs untouched. A declared activeGroup alone
 * activates, so a state naming a group whose groups config failed to
 * load surfaces that degradation instead of hiding the declaration as
 * inert. The model registry is consulted only when routing can
 * activate, once per dispatch, and a failure degrades to no
 * availability filtering with a named problem on the session for
 * `/provider status`.
 */
export async function buildDispatchRoutingInput(
	session: RoutingSession | undefined,
	registry: { getAvailable(): Promise<ReadonlyArray<{ provider: string; id: string }>> } | undefined,
): Promise<RoutingInput | undefined> {
	if (!session) return undefined;
	const hasGroups = Object.keys(session.config?.groups ?? {}).length > 0;
	const hasOverrides = Object.keys(session.state.overrides).length > 0;
	const hasDeclaredGroup = nonEmptyString(session.state.activeGroup);
	if (!hasGroups && !hasOverrides && !hasDeclaredGroup) return undefined;
	let availableModels: Set<string> | undefined;
	if (registry) {
		try {
			availableModels = buildAvailableModelSet(await registry.getAvailable());
			session.availabilityProblem = undefined;
		} catch (error) {
			const reason = error instanceof Error ? error.message : String(error);
			session.availabilityProblem = `the model registry availability check failed (${reason}); routing entries are not availability-filtered this dispatch`;
			availableModels = undefined;
		}
	}
	return { config: session.config, state: session.state, availableModels };
}

/**
 * The strip's dense routing segment: the active group name for a group
 * origin (the bare word when the name is missing), the override marker
 * for an override origin, and empty for frontmatter/session origins and
 * pre-wiring records, so those render the baseline chip unchanged.
 */
export function formatRoutingOrigin(origin: string | undefined, group: string | undefined): string {
	if (origin === "group") return nonEmptyString(group) ? group : "group";
	if (origin === "override") return "override";
	return "";
}

/**
 * The navigator detail field's routing value: the origin word, with the
 * group name attached for a group origin. Empty for pre-wiring records
 * so the field renders nothing for them.
 */
export function formatRoutingOriginDetail(origin: string | undefined, group: string | undefined): string {
	if (origin === undefined || origin === "") return "";
	if (origin === "group") return nonEmptyString(group) ? `${group} (group)` : "group";
	return origin;
}

/**
 * The `/provider status` text: the active group (and the declared
 * default when the state switched away from it), the overrides, the
 * config-loader and availability problems, one line per discovered
 * agent with its effective model and routing origin plus its coverage
 * marks, and the group entries naming agents discovery did not find.
 * Parameter-only by design: the caller passes the session config, the
 * loader problems, and the availability problem explicitly, so the
 * status surface is testable hermetically without an extension
 * instance.
 */
export function buildProviderStatusText(
	agents: ReadonlyArray<{ name: string; model?: string }>,
	routing: RoutingInput | undefined,
	sessionModel: string | undefined,
	config: ProviderGroupsConfig | undefined,
	loaderProblems: readonly string[],
	availabilityProblem?: string,
): string {
	const lines: string[] = [];
	const activeGroup = routing?.state?.activeGroup ?? routing?.config?.defaultGroup;
	lines.push(`active group: ${activeGroup ?? "(none)"}`);
	if (activeGroup !== undefined && config?.defaultGroup !== undefined && activeGroup !== config.defaultGroup) {
		lines.push(`declared default: ${config.defaultGroup}`);
	}
	const overrides = Object.entries(routing?.state?.overrides ?? {});
	if (overrides.length > 0) {
		lines.push(`overrides: ${overrides.map(([agent, model]) => `${agent} -> ${model}`).join(", ")}`);
	}
	for (const problem of loaderProblems) lines.push(`problem: ${problem}`);
	if (availabilityProblem !== undefined) lines.push(`problem: ${availabilityProblem}`);
	const groupEntries = activeGroup === undefined ? undefined : routing?.config?.groups[activeGroup];
	const covered = new Set(groupEntries === undefined ? [] : Object.keys(groupEntries));
	const overridden = new Set(Object.keys(routing?.state?.overrides ?? {}));
	for (const agent of agents) {
		const resolved = resolveAgentRouting(agent, routing, sessionModel);
		const marks: string[] = [];
		if (resolved.model === undefined) marks.push("no model source");
		marks.push(...resolved.problems);
		if (activeGroup !== undefined && !covered.has(agent.name) && !overridden.has(agent.name)) {
			marks.push(`not covered by group "${activeGroup}"`);
		}
		lines.push(`${agent.name}: ${resolved.model ?? "(none)"} (${resolved.origin ?? "none"})${marks.length > 0 ? ` [${marks.join("; ")}]` : ""}`);
	}
	const undiscovered = [...covered].filter((name) => !agents.some((agent) => agent.name === name));
	if (undiscovered.length > 0) lines.push(`group entries for undiscovered agents: ${undiscovered.join(", ")}`);
	return lines.join("\n");
}

/** The /provider command's parsed argument surface. */
export type ProviderCommandArgs =
	| { kind: "status" }
	| { kind: "pick" }
	| { kind: "switch"; group: string }
	| { kind: "set"; agent: string; model: string }
	| { kind: "reset"; agent: string }
	| { kind: "usage"; reason: string };

const PROVIDER_USAGE =
	"use '/provider' for status, '/provider <group>' to switch the active group, '/provider pick' for the group picker, '/provider <agent> <model>' to set a per-agent override, or '/provider <agent> reset' to clear one";

/**
 * Parse `/provider` arguments. Grammar: empty or "status" is the status
 * surface, "pick" the interactive group picker, a single token naming a
 * defined group (per groupNames) a group switch, `<agent> reset` an
 * override reset, `<agent> <model...>` an override set (extra tokens
 * join into one pattern). A single token that names no defined group is
 * a usage result: read as a group it does not exist, and read as an
 * agent it lacks its model or reset verb, so the reason names the
 * defined groups and the surface. "status", "pick", and "reset" are
 * reserved and never parse as group or agent names: a reserved word
 * with trailing tokens is a usage result ("status" and "pick" take no
 * arguments), so no reserved word is ever read as a group or agent
 * name. Anything else unusable is a usage result carrying the reason
 * and the surface description.
 */
export function parseProviderCommandArgs(raw: string, groupNames?: readonly string[]): ProviderCommandArgs {
	const tokens = raw.trim().split(/\s+/).filter((token) => token !== "");
	if (tokens.length === 0) return { kind: "status" };
	if (tokens[0] === "status") {
		if (tokens.length > 1) return { kind: "usage", reason: `status takes no arguments; ${PROVIDER_USAGE}` };
		return { kind: "status" };
	}
	if (tokens[0] === "pick") {
		if (tokens.length > 1) return { kind: "usage", reason: `pick takes no arguments; ${PROVIDER_USAGE}` };
		return { kind: "pick" };
	}
	if (tokens.length === 1) {
		if (tokens[0] === "reset") return { kind: "usage", reason: `reset names an agent; ${PROVIDER_USAGE}` };
		if (groupNames === undefined || !groupNames.includes(tokens[0])) {
			const known =
				groupNames !== undefined && groupNames.length > 0
					? `defined groups: ${groupNames.join(", ")}`
					: "no groups are defined";
			return { kind: "usage", reason: `"${tokens[0]}" is not a defined group (${known}); ${PROVIDER_USAGE}` };
		}
		return { kind: "switch", group: tokens[0] };
	}
	if (tokens.length === 2 && tokens[1] === "reset") return { kind: "reset", agent: tokens[0] };
	if (tokens[1] === "reset") return { kind: "usage", reason: `reset takes no model argument; ${PROVIDER_USAGE}` };
	if (tokens[0] === "reset") return { kind: "usage", reason: `reset names an agent; ${PROVIDER_USAGE}` };
	return { kind: "set", agent: tokens[0], model: tokens.slice(1).join(" ") };
}
