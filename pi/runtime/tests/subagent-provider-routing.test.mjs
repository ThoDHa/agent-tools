#!/usr/bin/env node
/**
 * Provider-routing suite: the routing state layer
 * (extensions/subagent/routing.ts), its seam into the dispatch runtime
 * (extensions/subagent/index.ts), and the data files it reads. Plain
 * node, no test framework:
 *
 *   node tests/subagent-provider-routing.test.mjs
 *
 * Pins, per the EXT-43-1 testing strategy:
 *
 * - the tracked groups config (extensions/subagent/provider-groups.json)
 *   parses valid through the production loader, and its default names a
 *   defined group, so the shipped data cannot drift from the schema.
 * - the untracked local state sidecar
 *   (extensions/subagent/provider-routing.local.json) is gitignored: the
 *   .gitignore carries its explicit deny line, since the /extensions/subagent/
 *   whitelist would otherwise track it. Per the Q4 user ruling the file is
 *   the declared starting state only: the loader reads it, nothing writes
 *   it (a source pin asserts routing.ts carries no write path), and
 *   /provider mutates in-memory session state that dies with the session.
 * - the config and state loaders, hermetically over temp-dir fixtures:
 *   missing files are inert with no problems (routing is opt-in), invalid
 *   JSON and schema violations yield named problems and an inert result,
 *   and valid files normalize (overrides object always present).
 * - the pure precedence resolution: per-agent override, then active group
 *   entry, then frontmatter model, then parent session default; unknown
 *   group names in state and unavailable override/group models degrade to
 *   the next precedence level with a named problem; an agent absent from
 *   the active group degrades silently (partial groups are normal, the
 *   origin is what /provider status surfaces); an unknown agent claims
 *   nothing; no routing input reproduces the legacy
 *   resolveDispatchRuntime model exactly.
 * - next-dispatch freshness: mutating the session state between two
 *   resolution calls flips the second resolution (a /provider switch
 *   applies to the next dispatch, never cached at load).
 * - the availability matcher and the available-model set builder
 *   (provider/id and bare id forms, the optional :thinking suffix
 *   stripped before matching).
 * - the /provider command argument grammar, including the reserved
 *   command words rejecting trailing arguments.
 * - the origin display tokens (the strip's dense segment and the
 *   navigator's detail field value).
 * - the /provider status text builder (parameter-only: active group,
 *   declared default, overrides, loader and availability problems,
 *   per-agent origins, coverage marks, undiscovered group entries).
 * - the /provider command handler over the extension factory on
 *   pointed sidecar paths: switch applies with its notify, unknown
 *   group rejected, set/reset round-trip, usage and pick surfaces,
 *   loader and availability problems surfaced then cleared, and the
 *   flow smoke: a switch then a real dispatch through the harness
 *   re-routes the next dispatch to the switched group's model, read
 *   off the registry node the spawn site records.
 * - the seam, end to end over the stubbed module graph: dispatchDefaults
 *   carries the routing input, resolveDispatchRuntime returns the routed
 *   model with its origin, EXT-36's thinking resolution is untouched
 *   (inheritance stays keyed on the frontmatter pin, so a group-routed
 *   unpinned agent still inherits the session thinking level), the
 *   legacy pair is byte-identical without routing, and the routing
 *   input builder consults the model registry only when routing can
 *   activate and degrades to no filtering when the registry fails.
 *
 * The @earendil-works packages and typebox resolve nowhere in a bare
 * checkout, so the suite registers module-customization hooks stubbing
 * the five bare specifiers the subagent module graph binds at link
 * time, the same link-validation pattern as
 * tests/subagent-thinking-level.test.mjs.
 */

import { register } from "node:module";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

// The flow smoke's dispatch re-invokes this file as its child (the
// spawn site resolves process.argv[1]); the child role exits here,
// before any hooks or fixtures, instead of recursively re-running the
// suite.
if (process.argv[2] === "--mode" && process.argv[3] === "json") process.exit(0);

let failed = 0;
let skipped = 0;
let total = 0;
function check(label, fn) {
	total++;
	try {
		fn();
	} catch (error) {
		failed++;
		console.log(`FAIL  ${label}`);
		console.log(`      ${String(error.message).split("\n").join("\n      ")}`);
	}
}
function skip(label, reason) {
	total++;
	skipped++;
	console.log(`SKIP  ${label}`);
	console.log(`      ${reason}`);
}
async function checkAsync(label, fn) {
	total++;
	try {
		await fn();
	} catch (error) {
		failed++;
		console.log(`FAIL  ${label}`);
		console.log(`      ${String(error.message).split("\n").join("\n      ")}`);
	}
}

const stubSources = {
	"@earendil-works/pi-coding-agent": `
export const CONFIG_DIR_NAME = ".pi";
let agentDir = "";
export const setAgentDir = (dir) => { agentDir = dir; };
export const getAgentDir = () => agentDir;
export const formatReadLineRange = () => "";
export const getMarkdownTheme = () => () => "";
export const parseFrontmatter = (content) => {
	const text = String(content);
	if (!text.startsWith("---")) return { frontmatter: {}, body: text };
	const end = text.indexOf("\\n---", 3);
	if (end === -1) return { frontmatter: {}, body: text };
	const bodyStart = text.indexOf("\\n", end + 1);
	const body = bodyStart === -1 ? "" : text.slice(bodyStart + 1);
	const frontmatter = {};
	for (const line of text.slice(4, end).split("\\n")) {
		const match = line.match(/^([A-Za-z][A-Za-z_-]*):\\s*(.*)$/);
		if (match === null) continue;
		let value = match[2];
		if (value.length >= 2 && ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))) {
			value = value.slice(1, -1);
		}
		frontmatter[match[1]] = value;
	}
	return { frontmatter, body };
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

const routing = await import("../extensions/subagent/routing.ts");
const registry = await import("../extensions/subagent/registry.ts");
const subagent = await import("../extensions/subagent/index.ts");
const piCore = await import("stub:@earendil-works/pi-coding-agent");

const WORKTREE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const GROUPS_CONFIG_PATH = path.join(WORKTREE_ROOT, "extensions", "subagent", "provider-groups.json");
const GITIGNORE_PATH = path.join(WORKTREE_ROOT, ".gitignore");
const STATE_FILENAME = "provider-routing.local.json";

function tempFixtureDir() {
	return fs.mkdtempSync(path.join(os.tmpdir(), "provider-routing-pin-"));
}

function writeFixture(dir, name, content) {
	const filePath = path.join(dir, name);
	fs.writeFileSync(filePath, content);
	return filePath;
}

// --- the tracked groups config parses valid through the production loader ---

check("the tracked provider-groups.json parses valid and its default names a defined group", () => {
	const loaded = routing.loadProviderGroupsConfig(GROUPS_CONFIG_PATH);
	if (loaded.problems.length > 0) throw new Error(`the tracked config carries problems: ${loaded.problems.join("; ")}`);
	if (loaded.config === undefined) throw new Error("the tracked config failed to load");
	if (loaded.config.defaultGroup === undefined) throw new Error("the tracked config names no default group");
	if (!(loaded.config.defaultGroup in loaded.config.groups)) {
		throw new Error(`the default group "${loaded.config.defaultGroup}" is not defined in groups`);
	}
	for (const [group, entries] of Object.entries(loaded.config.groups)) {
		const entryNames = Object.keys(entries);
		if (entryNames.length === 0) throw new Error(`group "${group}" defines no agent entries`);
		for (const [agent, model] of Object.entries(entries)) {
			if (typeof model !== "string" || model.trim() === "") {
				throw new Error(`group "${group}" entry "${agent}" is not a non-empty model string`);
			}
		}
	}
});

// --- the untracked state sidecar stays untracked ---

check(".gitignore denies the provider-routing.local.json state sidecar", () => {
	const gitignore = fs.readFileSync(GITIGNORE_PATH, "utf8");
	if (!gitignore.includes(`/extensions/subagent/${STATE_FILENAME}`)) {
		throw new Error(`.gitignore carries no deny line for /extensions/subagent/${STATE_FILENAME}; the /extensions/subagent/ whitelist would track the local state file`);
	}
});

check("routing.ts carries no state-file write path (the Q4 ruling: the session is the working state)", () => {
	const source = fs.readFileSync(path.join(WORKTREE_ROOT, "extensions", "subagent", "routing.ts"), "utf8");
	for (const writer of ["writeFileSync", "writeFile", "appendFile", "rename"]) {
		if (source.includes(writer)) throw new Error(`routing.ts references ${writer}; the state sidecar must stay read-only to the extension`);
	}
});

// --- config loader: valid, missing, and invalid fixtures ---

check("loadProviderGroupsConfig normalizes a valid config", () => {
	const dir = tempFixtureDir();
	try {
		const filePath = writeFixture(
			dir,
			"groups.json",
			JSON.stringify({ default: "zai", groups: { zai: { planner: "zai/glm-5.3" }, flash: { scout: "zai/glm-5.3-flash" } } }),
		);
		const loaded = routing.loadProviderGroupsConfig(filePath);
		if (loaded.problems.length !== 0) throw new Error(`expected no problems, got ${loaded.problems.join("; ")}`);
		if (loaded.config?.defaultGroup !== "zai") throw new Error(`expected defaultGroup zai, got ${loaded.config?.defaultGroup}`);
		if (loaded.config?.groups.zai?.planner !== "zai/glm-5.3") throw new Error("the group entries did not round-trip");
	} finally {
		fs.rmSync(dir, { recursive: true, force: true });
	}
});

check("loadProviderGroupsConfig treats a missing file as inert with no problems (routing is opt-in)", () => {
	const dir = tempFixtureDir();
	try {
		const loaded = routing.loadProviderGroupsConfig(path.join(dir, "absent.json"));
		if (loaded.config !== undefined) throw new Error("expected no config for a missing file");
		if (loaded.problems.length !== 0) throw new Error(`expected no problems, got ${loaded.problems.join("; ")}`);
	} finally {
		fs.rmSync(dir, { recursive: true, force: true });
	}
});

const configInvalidCases = [
	["invalid JSON", "{not json"],
	["a top-level array", "[]"],
	["a top-level string", '"groups"'],
	["a missing groups field", JSON.stringify({ default: "zai" })],
	["a non-object groups field", JSON.stringify({ groups: ["zai"] })],
	["a non-object group entry", JSON.stringify({ default: "zai", groups: { zai: ["planner"] } })],
	["a non-string entry value", JSON.stringify({ default: "zai", groups: { zai: { planner: 3 } } })],
	["an empty entry value", JSON.stringify({ default: "zai", groups: { zai: { planner: "  " } } })],
	["an empty agent key", JSON.stringify({ default: "zai", groups: { zai: { " ": "zai/glm-5.3" } } })],
	["a default naming an undefined group", JSON.stringify({ default: "nope", groups: { zai: { planner: "zai/glm-5.3" } } })],
	["groups without a default field", JSON.stringify({ groups: { zai: { planner: "zai/glm-5.3" } } })],
];
for (const [label, content] of configInvalidCases) {
	check(`loadProviderGroupsConfig reports a problem for ${label} and stays inert`, () => {
		const dir = tempFixtureDir();
		try {
			const filePath = writeFixture(dir, "groups.json", content);
			const loaded = routing.loadProviderGroupsConfig(filePath);
			if (loaded.config !== undefined) throw new Error("expected an inert (undefined) config");
			if (loaded.problems.length === 0) throw new Error("expected at least one named problem");
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});
}

check("loadProviderGroupsConfig accepts an empty groups object as valid and inert", () => {
	const dir = tempFixtureDir();
	try {
		const filePath = writeFixture(dir, "groups.json", JSON.stringify({ groups: {} }));
		const loaded = routing.loadProviderGroupsConfig(filePath);
		if (loaded.problems.length !== 0) throw new Error(`expected no problems, got ${loaded.problems.join("; ")}`);
		if (loaded.config?.defaultGroup !== undefined) throw new Error("an empty groups object names no default");
	} finally {
		fs.rmSync(dir, { recursive: true, force: true });
	}
});

// --- state loader: valid, missing, and invalid fixtures ---

check("loadProviderRoutingState normalizes a valid state file", () => {
	const dir = tempFixtureDir();
	try {
		const filePath = writeFixture(dir, STATE_FILENAME, JSON.stringify({ activeGroup: "flash", overrides: { planner: "zai/glm-5.3" } }));
		const loaded = routing.loadProviderRoutingState(filePath);
		if (loaded.problems.length !== 0) throw new Error(`expected no problems, got ${loaded.problems.join("; ")}`);
		if (loaded.state?.activeGroup !== "flash") throw new Error(`expected activeGroup flash, got ${loaded.state?.activeGroup}`);
		if (loaded.state?.overrides.planner !== "zai/glm-5.3") throw new Error("the override did not round-trip");
	} finally {
		fs.rmSync(dir, { recursive: true, force: true });
	}
});

check("loadProviderRoutingState normalizes an empty state file to an empty overrides object", () => {
	const dir = tempFixtureDir();
	try {
		const filePath = writeFixture(dir, STATE_FILENAME, "{}");
		const loaded = routing.loadProviderRoutingState(filePath);
		if (loaded.problems.length !== 0) throw new Error(`expected no problems, got ${loaded.problems.join("; ")}`);
		if (loaded.state?.activeGroup !== undefined) throw new Error("expected no activeGroup");
		if (typeof loaded.state?.overrides !== "object" || loaded.state.overrides === null) throw new Error("expected a normalized overrides object");
	} finally {
		fs.rmSync(dir, { recursive: true, force: true });
	}
});

check("loadProviderRoutingState treats a missing file as inert with no problems", () => {
	const loaded = routing.loadProviderRoutingState(path.join(os.tmpdir(), "provider-routing-absent", STATE_FILENAME));
	if (loaded.state !== undefined) throw new Error("expected no state for a missing file");
	if (loaded.problems.length !== 0) throw new Error(`expected no problems, got ${loaded.problems.join("; ")}`);
});

const stateInvalidCases = [
	["invalid JSON", "{oops"],
	["a top-level array", "[]"],
	["a non-string activeGroup", JSON.stringify({ activeGroup: 7 })],
	["an empty activeGroup", JSON.stringify({ activeGroup: "" })],
	["a non-object overrides field", JSON.stringify({ overrides: ["planner"] })],
	["a non-string override value", JSON.stringify({ overrides: { planner: true } })],
	["an empty override value", JSON.stringify({ overrides: { planner: "" } })],
];
for (const [label, content] of stateInvalidCases) {
	check(`loadProviderRoutingState reports a problem for ${label} and stays inert`, () => {
		const dir = tempFixtureDir();
		try {
			const filePath = writeFixture(dir, STATE_FILENAME, content);
			const loaded = routing.loadProviderRoutingState(filePath);
			if (loaded.state !== undefined) throw new Error("expected an inert (undefined) state");
			if (loaded.problems.length === 0) throw new Error("expected at least one named problem");
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});
}

// --- resolution: the precedence chain and its degradation ---

const makeAgent = (overrides = {}) => ({
	name: "planner",
	description: "fixture",
	tools: undefined,
	model: "glm-5.3",
	detach: undefined,
	thinkingLevel: undefined,
	systemPrompt: "body",
	source: "user",
	filePath: "/tmp/fixture.md",
	...overrides,
});

const groupConfig = {
	defaultGroup: "zai",
	groups: {
		zai: { planner: "zai/glm-5.3", scout: "zai/glm-5.3-flash" },
		flash: { planner: "zai/glm-5.3-flash", scout: "zai/glm-5.3-flash" },
	},
};

const available = new Set(["zai/glm-5.3", "glm-5.3", "zai/glm-5.3-flash", "glm-5.3-flash"]);

check("resolveAgentRouting: no routing input reproduces the legacy model exactly", () => {
	const frontmatter = routing.resolveAgentRouting(makeAgent(), undefined, "session/model");
	if (frontmatter.model !== "glm-5.3") throw new Error(`expected glm-5.3, got ${frontmatter.model}`);
	if (frontmatter.origin !== "frontmatter") throw new Error(`expected frontmatter origin, got ${frontmatter.origin}`);
	if (frontmatter.problems.length !== 0) throw new Error("expected no problems");
	const session = routing.resolveAgentRouting(makeAgent({ model: undefined }), undefined, "session/model");
	if (session.model !== "session/model") throw new Error(`expected session/model, got ${session.model}`);
	if (session.origin !== "session") throw new Error(`expected session origin, got ${session.origin}`);
});

check("resolveAgentRouting: an unknown agent claims nothing", () => {
	const resolved = routing.resolveAgentRouting(undefined, { config: groupConfig, state: { activeGroup: "zai", overrides: {} } }, "session/model");
	if (resolved.model !== undefined || resolved.origin !== undefined) throw new Error(`expected an empty routing, got ${JSON.stringify(resolved)}`);
});

check("resolveAgentRouting: neither frontmatter nor session carries a model yields none", () => {
	const resolved = routing.resolveAgentRouting(makeAgent({ model: undefined }), undefined, undefined);
	if (resolved.model !== undefined || resolved.origin !== undefined) throw new Error(`expected no model, got ${JSON.stringify(resolved)}`);
});

const precedenceCases = [
	[
		"the per-agent override outranks the group entry",
		{ activeGroup: "zai", overrides: { planner: "zai/glm-5.3-flash" } },
		"zai/glm-5.3-flash",
		"override",
		undefined,
	],
	[
		"the group entry outranks the frontmatter model pin",
		{ activeGroup: "flash", overrides: {} },
		"zai/glm-5.3-flash",
		"group",
		"flash",
	],
	[
		"an agent absent from the active group degrades silently to the frontmatter pin",
		{ activeGroup: "zai", overrides: {} },
		"glm-5.3",
		"frontmatter",
		undefined,
		{ name: "advisor" },
	],
	[
		"an agent absent from the active group and the frontmatter falls to the session default",
		{ activeGroup: "zai", overrides: {} },
		"session/model",
		"session",
		undefined,
		{ name: "advisor" },
	],
];
for (const [label, state, expectedModel, expectedOrigin, expectedGroup, agentOverrides] of precedenceCases) {
	check(`resolveAgentRouting: ${label}`, () => {
		const agent =
			expectedOrigin === "session" ? makeAgent({ ...agentOverrides, model: undefined }) : makeAgent(agentOverrides ?? {});
		const resolved = routing.resolveAgentRouting(agent, { config: groupConfig, state }, "session/model");
		if (resolved.model !== expectedModel) throw new Error(`expected model ${expectedModel}, got ${resolved.model}`);
		if (resolved.origin !== expectedOrigin) throw new Error(`expected origin ${expectedOrigin}, got ${resolved.origin}`);
		if (resolved.group !== expectedGroup) throw new Error(`expected group ${expectedGroup}, got ${resolved.group}`);
		if (resolved.problems.length !== 0) throw new Error(`expected no problems, got ${resolved.problems.join("; ")}`);
	});
}

check("resolveAgentRouting: the state activeGroup outranks the config default group", () => {
	const resolved = routing.resolveAgentRouting(makeAgent(), { config: groupConfig, state: { activeGroup: "flash", overrides: {} } }, undefined);
	if (resolved.model !== "zai/glm-5.3-flash") throw new Error(`expected the flash group model, got ${resolved.model}`);
	if (resolved.group !== "flash") throw new Error(`expected group flash, got ${resolved.group}`);
});

check("resolveAgentRouting: the config default group applies when the state names none", () => {
	const resolved = routing.resolveAgentRouting(makeAgent(), { config: groupConfig, state: { overrides: {} } }, undefined);
	if (resolved.model !== "zai/glm-5.3") throw new Error(`expected the default group model, got ${resolved.model}`);
	if (resolved.group !== "zai") throw new Error(`expected group zai, got ${resolved.group}`);
});

check("resolveAgentRouting: an unknown group name in state degrades to the frontmatter pin with a named problem", () => {
	const resolved = routing.resolveAgentRouting(makeAgent(), { config: groupConfig, state: { activeGroup: "gone", overrides: {} } }, undefined);
	if (resolved.model !== "glm-5.3") throw new Error(`expected the frontmatter model, got ${resolved.model}`);
	if (resolved.origin !== "frontmatter") throw new Error(`expected frontmatter origin, got ${resolved.origin}`);
	if (resolved.problems.length !== 1 || !resolved.problems[0].includes("gone")) {
		throw new Error(`expected one problem naming the unknown group, got ${resolved.problems.join("; ")}`);
	}
});

check("resolveAgentRouting: an unknown group name with no frontmatter degrades to the session default", () => {
	const resolved = routing.resolveAgentRouting(makeAgent({ model: undefined }), { config: groupConfig, state: { activeGroup: "gone", overrides: {} } }, "session/model");
	if (resolved.model !== "session/model") throw new Error(`expected the session model, got ${resolved.model}`);
	if (resolved.origin !== "session") throw new Error(`expected session origin, got ${resolved.origin}`);
	if (resolved.problems.length !== 1) throw new Error(`expected one problem, got ${resolved.problems.join("; ")}`);
});

check("resolveAgentRouting: a group name with no groups config loaded degrades with a named problem", () => {
	const resolved = routing.resolveAgentRouting(makeAgent(), { state: { activeGroup: "zai", overrides: {} } }, undefined);
	if (resolved.model !== "glm-5.3") throw new Error(`expected the frontmatter model, got ${resolved.model}`);
	if (resolved.origin !== "frontmatter") throw new Error(`expected frontmatter origin, got ${resolved.origin}`);
	if (resolved.problems.length !== 1) throw new Error(`expected one problem, got ${resolved.problems.join("; ")}`);
});

check("resolveAgentRouting: an unavailable override model degrades to the group entry with a named problem", () => {
	const state = { activeGroup: "zai", overrides: { planner: "openai/gpt-5" } };
	const resolved = routing.resolveAgentRouting(makeAgent(), { config: groupConfig, state, availableModels: available }, undefined);
	if (resolved.model !== "zai/glm-5.3") throw new Error(`expected the group model, got ${resolved.model}`);
	if (resolved.origin !== "group") throw new Error(`expected group origin, got ${resolved.origin}`);
	if (resolved.problems.length !== 1 || !resolved.problems[0].includes("openai/gpt-5")) {
		throw new Error(`expected one problem naming the unavailable model, got ${resolved.problems.join("; ")}`);
	}
});

check("resolveAgentRouting: an unavailable group entry degrades to the frontmatter pin with a named problem", () => {
	const config = { defaultGroup: "dead", groups: { dead: { planner: "openai/gpt-5" } } };
	const resolved = routing.resolveAgentRouting(makeAgent(), { config, state: { overrides: {} }, availableModels: available }, undefined);
	if (resolved.model !== "glm-5.3") throw new Error(`expected the frontmatter model, got ${resolved.model}`);
	if (resolved.origin !== "frontmatter") throw new Error(`expected frontmatter origin, got ${resolved.origin}`);
	if (resolved.problems.length !== 1 || !resolved.problems[0].includes("openai/gpt-5")) {
		throw new Error(`expected one problem naming the unavailable model, got ${resolved.problems.join("; ")}`);
	}
});

check("resolveAgentRouting: both routing legs unavailable and no frontmatter degrades to the session default", () => {
	const config = { defaultGroup: "dead", groups: { dead: { planner: "openai/gpt-5" } } };
	const state = { overrides: { planner: "google/gemini-3-pro" } };
	const resolved = routing.resolveAgentRouting(makeAgent({ model: undefined }), { config, state, availableModels: available }, "session/model");
	if (resolved.model !== "session/model") throw new Error(`expected the session model, got ${resolved.model}`);
	if (resolved.origin !== "session") throw new Error(`expected session origin, got ${resolved.origin}`);
	if (resolved.problems.length !== 2) throw new Error(`expected two problems, got ${resolved.problems.join("; ")}`);
});

check("resolveAgentRouting: no availability set accepts routing legs unfiltered", () => {
	const state = { activeGroup: "zai", overrides: { planner: "openai/gpt-5" } };
	const resolved = routing.resolveAgentRouting(makeAgent(), { config: groupConfig, state }, undefined);
	if (resolved.model !== "openai/gpt-5") throw new Error(`expected the override model, got ${resolved.model}`);
	if (resolved.origin !== "override") throw new Error(`expected override origin, got ${resolved.origin}`);
	if (resolved.problems.length !== 0) throw new Error(`expected no problems, got ${resolved.problems.join("; ")}`);
});

// --- next-dispatch freshness: a state change between two resolution calls ---

check("mutating the session state between two resolution calls flips the second (the SC-3 pin)", () => {
	const state = { activeGroup: "zai", overrides: {} };
	const input = { config: groupConfig, state };
	const first = routing.resolveAgentRouting(makeAgent(), input, undefined);
	if (first.model !== "zai/glm-5.3" || first.origin !== "group") {
		throw new Error(`expected the zai group routing first, got ${first.model}/${first.origin}`);
	}
	state.activeGroup = "flash";
	const second = routing.resolveAgentRouting(makeAgent(), input, undefined);
	if (second.model !== "zai/glm-5.3-flash" || second.origin !== "group") {
		throw new Error(`expected the flash group routing second, got ${second.model}/${second.origin}`);
	}
});

// --- availability matcher and set builder ---

check("buildAvailableModelSet carries both the provider-qualified and the bare id forms", () => {
	const set = routing.buildAvailableModelSet([
		{ provider: "zai", id: "glm-5.3" },
		{ provider: "zai", id: "glm-5.3-flash" },
	]);
	if (!set.has("zai/glm-5.3")) throw new Error("the provider-qualified form is missing");
	if (!set.has("glm-5.3")) throw new Error("the bare id form is missing");
});

const matcherCases = [
	["an exact provider-qualified pattern matches", "zai/glm-5.3", true],
	["a bare id pattern matches the bare set form", "glm-5.3-flash", true],
	["a :thinking suffix is stripped before matching", "zai/glm-5.3:high", true],
	["a bare pattern with a :thinking suffix matches", "glm-5.3:low", true],
	["an unknown pattern does not match", "openai/gpt-5", false],
	["an empty pattern does not match", "", false],
];
for (const [label, pattern, expected] of matcherCases) {
	check(`matchesAvailableModel: ${label}`, () => {
		const result = routing.matchesAvailableModel(pattern, available);
		if (result !== expected) throw new Error(`expected ${expected}, got ${result}`);
	});
}

// --- the /provider command argument grammar ---

// The defined group names ride every call, exactly as the command
// handler passes them from the loaded config: the grammar is decidable
// only with that context (a lone token is a switch when it names a
// group, a usage error when it names an agent without its model or
// reset verb).
const KNOWN_GROUPS = ["zai", "flash"];

const commandCases = [
	["the empty string parses to status", "", { kind: "status" }],
	["status parses to status", "status", { kind: "status" }],
	["pick parses to the interactive picker", "pick", { kind: "pick" }],
	["a single group token parses to a switch", "zai", { kind: "switch", group: "zai" }],
	["an agent and model parse to a set", "advisor zai/glm-5.3", { kind: "set", agent: "advisor", model: "zai/glm-5.3" }],
	["extra model tokens join into one pattern", "advisor zai glm-5.3", { kind: "set", agent: "advisor", model: "zai glm-5.3" }],
	["an agent and reset parse to a reset", "advisor reset", { kind: "reset", agent: "advisor" }],
	["surrounding whitespace is trimmed", "  zai  ", { kind: "switch", group: "zai" }],
];
for (const [label, raw, expected] of commandCases) {
	check(`parseProviderCommandArgs: ${label}`, () => {
		const parsed = routing.parseProviderCommandArgs(raw, KNOWN_GROUPS);
		const actual = { ...parsed };
		const expectedCopy = { ...expected };
		if (actual.kind !== expectedCopy.kind) throw new Error(`expected kind ${expectedCopy.kind}, got ${actual.kind}`);
		for (const key of Object.keys(expectedCopy)) {
			if (key === "kind") continue;
			if (actual[key] !== expectedCopy[key]) throw new Error(`expected ${key} ${expectedCopy[key]}, got ${actual[key]}`);
		}
	});
}

const commandUsageCases = [
	["a lone agent token names the missing model or reset", "advisor"],
	["reset with extra tokens is a usage error", "advisor reset extra"],
	["reset with no agent is a usage error", "reset"],
	["pick with a trailing token is a usage error", "pick glm-5.3"],
	["status with trailing tokens is a usage error", "status junk"],
];
for (const [label, raw] of commandUsageCases) {
	check(`parseProviderCommandArgs: ${label}`, () => {
		const parsed = routing.parseProviderCommandArgs(raw, KNOWN_GROUPS);
		if (parsed.kind !== "usage") throw new Error(`expected a usage result, got ${JSON.stringify(parsed)}`);
		if (typeof parsed.reason !== "string" || parsed.reason === "") throw new Error("expected a named reason");
	});
}

// --- origin display tokens ---

check("formatRoutingOrigin: the strip token names the group, marks overrides, and stays dense otherwise", () => {
	if (routing.formatRoutingOrigin("group", "zai") !== "zai") throw new Error("expected the group name for a group origin");
	if (routing.formatRoutingOrigin("group", undefined) !== "group") throw new Error("expected the bare group word when the name is missing");
	if (routing.formatRoutingOrigin("override", undefined) !== "override") throw new Error("expected the override marker");
	if (routing.formatRoutingOrigin("frontmatter", undefined) !== "") throw new Error("expected an empty strip token for frontmatter");
	if (routing.formatRoutingOrigin("session", undefined) !== "") throw new Error("expected an empty strip token for session");
	if (routing.formatRoutingOrigin(undefined, undefined) !== "") throw new Error("expected an empty strip token for a pre-wiring node");
});

check("formatRoutingOriginDetail: the navigator field carries the origin word and the group name", () => {
	if (routing.formatRoutingOriginDetail("group", "zai") !== "zai (group)") throw new Error("expected the group name and word");
	if (routing.formatRoutingOriginDetail("group", undefined) !== "group") throw new Error("expected the bare group word");
	if (routing.formatRoutingOriginDetail("override", undefined) !== "override") throw new Error("expected override");
	if (routing.formatRoutingOriginDetail("frontmatter", undefined) !== "frontmatter") throw new Error("expected frontmatter");
	if (routing.formatRoutingOriginDetail("session", undefined) !== "session") throw new Error("expected session");
	if (routing.formatRoutingOriginDetail(undefined, undefined) !== "") throw new Error("expected an empty detail for a pre-wiring node");
});

// --- the /provider status text builder (parameter-only) ---

check("buildProviderStatusText renders the active group, the declared default, and the overrides", () => {
	const text = routing.buildProviderStatusText(
		[],
		{ config: groupConfig, state: { activeGroup: "flash", overrides: { planner: "zai/glm-5.3" } } },
		"session/model",
		groupConfig,
		[],
	);
	const lines = text.split("\n");
	if (!lines.includes("active group: flash")) throw new Error(`expected the active group line, got:\n${text}`);
	if (!lines.includes("declared default: zai")) throw new Error(`expected the declared default line, got:\n${text}`);
	if (!lines.includes("overrides: planner -> zai/glm-5.3")) throw new Error(`expected the overrides line, got:\n${text}`);
	if (lines.some((line) => line.startsWith("problem:"))) throw new Error(`expected no problem lines, got:\n${text}`);
});

check("buildProviderStatusText falls back to the config default and names loader and availability problems", () => {
	const text = routing.buildProviderStatusText(
		[],
		{ config: groupConfig, state: { overrides: {} } },
		undefined,
		groupConfig,
		["provider groups config: fixture problem"],
		"the model registry availability check failed (offline)",
	);
	const lines = text.split("\n");
	if (!lines.includes("active group: zai")) throw new Error(`expected the config default as the active group, got:\n${text}`);
	if (lines.includes("declared default: zai")) throw new Error(`the declared default line must not repeat the active group, got:\n${text}`);
	if (!lines.includes("problem: provider groups config: fixture problem")) throw new Error(`expected the loader problem line, got:\n${text}`);
	if (!lines.includes("problem: the model registry availability check failed (offline)")) {
		throw new Error(`expected the availability problem line, got:\n${text}`);
	}
});

check("buildProviderStatusText renders per-agent origins, coverage marks, and undiscovered entries", () => {
	const text = routing.buildProviderStatusText(
		[makeAgent(), makeAgent({ name: "advisor" })],
		{ config: groupConfig, state: { activeGroup: "zai", overrides: {} }, availableModels: available },
		"session/model",
		groupConfig,
		[],
	);
	const lines = text.split("\n");
	if (!lines.includes("planner: zai/glm-5.3 (group)")) throw new Error(`expected the covered planner line, got:\n${text}`);
	if (!lines.some((line) => line.startsWith("advisor: glm-5.3 (frontmatter)") && line.includes('not covered by group "zai"'))) {
		throw new Error(`expected the uncovered advisor line, got:\n${text}`);
	}
	if (!lines.includes("group entries for undiscovered agents: scout")) throw new Error(`expected the undiscovered line, got:\n${text}`);
});

check("buildProviderStatusText renders no routing as an inert status", () => {
	const text = routing.buildProviderStatusText([makeAgent({ model: undefined })], undefined, undefined, undefined, []);
	if (text !== "active group: (none)\nplanner: (none) (none) [no model source]") {
		throw new Error(`expected the inert status text, got:\n${text}`);
	}
});

// --- the seam: routing threads through resolveDispatchRuntime ---

const runtimeSession = { config: groupConfig, state: { activeGroup: "flash", overrides: { planner: "zai/glm-5.3" } } };

check("resolveDispatchRuntime returns the routed model with its origin at the seam", () => {
	const resolved = subagent.resolveDispatchRuntime(makeAgent(), {
		model: "session/model",
		thinkingLevel: "high",
		routing: { config: groupConfig, state: runtimeSession.state, availableModels: available },
	});
	if (resolved.model !== "zai/glm-5.3") throw new Error(`expected the override model, got ${resolved.model}`);
	if (resolved.routingOrigin !== "override") throw new Error(`expected override origin, got ${resolved.routingOrigin}`);
	if (resolved.routingGroup !== undefined) throw new Error(`expected no group on an override, got ${resolved.routingGroup}`);
});

check("resolveDispatchRuntime records the group origin with the group name", () => {
	const resolved = subagent.resolveDispatchRuntime(makeAgent({ name: "scout" }), {
		routing: { config: groupConfig, state: { activeGroup: "zai", overrides: {} } },
	});
	if (resolved.model !== "zai/glm-5.3-flash") throw new Error(`expected the group model, got ${resolved.model}`);
	if (resolved.routingOrigin !== "group") throw new Error(`expected group origin, got ${resolved.routingOrigin}`);
	if (resolved.routingGroup !== "zai") throw new Error(`expected group zai, got ${resolved.routingGroup}`);
});

check("resolveDispatchRuntime without routing reproduces the legacy pair exactly", () => {
	const resolved = subagent.resolveDispatchRuntime(makeAgent({ thinkingLevel: "max" }), { model: "session/model", thinkingLevel: "high" });
	if (resolved.model !== "glm-5.3") throw new Error(`expected glm-5.3, got ${resolved.model}`);
	if (resolved.thinkingLevel !== "max") throw new Error(`expected max, got ${resolved.thinkingLevel}`);
	if (resolved.routingOrigin !== "frontmatter") throw new Error(`expected the frontmatter origin, got ${resolved.routingOrigin}`);
	const bare = subagent.resolveDispatchRuntime(makeAgent({ model: undefined, thinkingLevel: undefined }), {});
	if (bare.model !== undefined || bare.thinkingLevel !== undefined) throw new Error(`expected the empty pair, got ${JSON.stringify(bare)}`);
	if (bare.routingOrigin !== undefined) throw new Error(`expected no origin with no model source, got ${bare.routingOrigin}`);
});

check("a group-routed agent keeps EXT-36's thinking resolution keyed on the frontmatter pin", () => {
	const unpinned = makeAgent({ name: "scout", model: undefined, thinkingLevel: undefined });
	const resolved = subagent.resolveDispatchRuntime(unpinned, {
		model: "session/model",
		thinkingLevel: "high",
		routing: { config: groupConfig, state: { activeGroup: "zai", overrides: {} } },
	});
	if (resolved.model !== "zai/glm-5.3-flash") throw new Error(`expected the routed model, got ${resolved.model}`);
	if (resolved.routingOrigin !== "group") throw new Error(`expected group origin, got ${resolved.routingOrigin}`);
	if (resolved.thinkingLevel !== "high") {
		throw new Error(`expected the session thinking level to still inherit, got ${resolved.thinkingLevel}`);
	}
	const pinned = makeAgent({ thinkingLevel: "low" });
	const pinnedResolved = subagent.resolveDispatchRuntime(pinned, {
		thinkingLevel: "high",
		routing: { config: groupConfig, state: { activeGroup: "flash", overrides: {} } },
	});
	if (pinnedResolved.thinkingLevel !== "low") throw new Error(`expected the frontmatter level untouched, got ${pinnedResolved.thinkingLevel}`);
});

check("resolveDispatchThinkingLevel is textually untouched by the routing change", () => {
	const indexSource = fs.readFileSync(path.join(WORKTREE_ROOT, "extensions", "subagent", "index.ts"), "utf8");
	const start = indexSource.indexOf("export function resolveDispatchThinkingLevel(");
	if (start === -1) throw new Error("resolveDispatchThinkingLevel not found in index.ts");
	const end = indexSource.indexOf("\n}", start);
	const body = indexSource.slice(start, end);
	if (!body.includes("agent.model ? undefined : dispatchDefaults.thinkingLevel")) {
		throw new Error("the EXT-36 inheritance rule keyed on the frontmatter pin changed");
	}
	if (body.includes("routing")) throw new Error("resolveDispatchThinkingLevel now references routing; re-decide the composition per the plan");
});

// --- the routing input builder: registry use gated on activation, failure degrades ---

await checkAsync("buildDispatchRoutingInput returns undefined when routing is inert", async () => {
	const inert = await routing.buildDispatchRoutingInput({ config: undefined, state: { overrides: {} } }, undefined);
	if (inert !== undefined) throw new Error(`expected undefined for an inert session, got ${JSON.stringify(inert)}`);
	const emptyConfig = await routing.buildDispatchRoutingInput({ config: { groups: {} }, state: { overrides: {} } }, undefined);
	if (emptyConfig !== undefined) throw new Error(`expected undefined for a groups-less config, got ${JSON.stringify(emptyConfig)}`);
});

await checkAsync("buildDispatchRoutingInput activates for a declared activeGroup alone", async () => {
	const input = await routing.buildDispatchRoutingInput(
		{ config: undefined, state: { activeGroup: "zai", overrides: {} } },
		undefined,
	);
	if (input === undefined) throw new Error("expected an input for a declared active group with nothing else");
	if (input.state?.activeGroup !== "zai") throw new Error("expected the declared group on the input");
	const resolved = routing.resolveAgentRouting(makeAgent(), input, undefined);
	if (resolved.model !== "glm-5.3" || resolved.origin !== "frontmatter") {
		throw new Error(`expected the frontmatter degradation, got ${resolved.model}/${resolved.origin}`);
	}
	if (resolved.problems.length !== 1 || !resolved.problems[0].includes("no groups config")) {
		throw new Error(`expected the no-config problem, got ${resolved.problems.join("; ")}`);
	}
});

await checkAsync(
	"buildDispatchRoutingInput consults the registry only when routing can activate and carries both id forms",
	async () => {
		let calls = 0;
		const registryStub = {
			async getAvailable() {
				calls++;
				return [
					{ provider: "zai", id: "glm-5.3" },
					{ provider: "zai", id: "glm-5.3-flash" },
				];
			},
		};
		const input = await routing.buildDispatchRoutingInput(
			{ config: groupConfig, state: { activeGroup: "zai", overrides: {} } },
			registryStub,
		);
		if (calls !== 1) throw new Error(`expected exactly one registry call, got ${calls}`);
		if (input?.availableModels === undefined) throw new Error("expected the available-model set");
		if (!input.availableModels.has("zai/glm-5.3") || !input.availableModels.has("glm-5.3")) {
			throw new Error("expected both the provider-qualified and bare id forms in the set");
		}
		if (input.config !== groupConfig) throw new Error("expected the session config on the input");
	},
);

await checkAsync(
	"buildDispatchRoutingInput activates for session overrides alone and names a problem when the registry fails",
	async () => {
		const input = await routing.buildDispatchRoutingInput({ config: undefined, state: { overrides: { planner: "zai/glm-5.3" } } }, undefined);
		if (input === undefined) throw new Error("expected an input for an override-only session");
		if (input.availableModels !== undefined) throw new Error("expected no availability set without a registry");
		const session = { config: groupConfig, state: { activeGroup: "zai", overrides: {} } };
		const failing = {
			async getAvailable() {
				throw new Error("auth broker unavailable");
			},
		};
		const degraded = await routing.buildDispatchRoutingInput(session, failing);
		if (degraded === undefined) throw new Error("expected a degraded input, not none");
		if (degraded.availableModels !== undefined) throw new Error("expected no availability set after the failure");
		if (typeof session.availabilityProblem !== "string" || session.availabilityProblem === "") {
			throw new Error("expected a named availability problem on the session for /provider status");
		}
		const recovered = await routing.buildDispatchRoutingInput(session, {
			async getAvailable() {
				return [{ provider: "zai", id: "glm-5.3" }];
			},
		});
		if (recovered?.availableModels === undefined) throw new Error("expected the availability set after recovery");
		if (session.availabilityProblem !== undefined) {
			throw new Error(`the stale availability problem survived a successful fetch: ${session.availabilityProblem}`);
		}
	},
);

// --- registry nodes record the origin (behavioral, over the plain registry module) ---

check("registry seeds record routingOrigin and routingGroup onto nodes at creation", () => {
	const reg = registry.createDispatchRegistry();
	const task = reg.startTask({ mode: "single", prompt: "origin pin", now: 1_000 });
	reg.startRound(task.id, [{ agent: "planner", routingOrigin: "group", routingGroup: "zai" }], 1_000);
	const node = reg.getTask(task.id)?.rounds[0]?.agents[0];
	if (node?.routingOrigin !== "group") throw new Error(`expected group origin on the node, got ${node?.routingOrigin}`);
	if (node?.routingGroup !== "zai") throw new Error(`expected zai on the node, got ${node?.routingGroup}`);

	const lazyTask = reg.startTask({ mode: "parallel", prompt: "lazy origin pin", now: 2_000 });
	const round = reg.startRound(lazyTask.id, []);
	reg.startAgent(lazyTask.id, round.index, 0, { agent: "scout", routingOrigin: "override" }, 3_000);
	const lazyNode = reg.getTask(lazyTask.id)?.rounds[0]?.agents[0];
	if (lazyNode?.routingOrigin !== "override") throw new Error(`expected override origin, got ${lazyNode?.routingOrigin}`);
	if (lazyNode?.routingGroup !== undefined) throw new Error(`expected no group, got ${lazyNode?.routingGroup}`);
});

check("mergeAgentUpdate merges the origin fields and an absent field never clobbers", () => {
	const reg = registry.createDispatchRegistry();
	const task = reg.startTask({ mode: "single", prompt: "merge pin", now: 1_000 });
	reg.startRound(task.id, [{ agent: "planner" }], 1_000);
	const node = reg.getTask(task.id)?.rounds[0]?.agents[0];
	registry.mergeAgentUpdate(node, { routingOrigin: "group", routingGroup: "flash" });
	if (node?.routingOrigin !== "group" || node?.routingGroup !== "flash") {
		throw new Error(`expected the origin fields merged, got ${node?.routingOrigin}/${node?.routingGroup}`);
	}
	registry.mergeAgentUpdate(node, { routingOrigin: undefined, routingGroup: undefined });
	if (node?.routingOrigin !== "group" || node?.routingGroup !== "flash") {
		throw new Error("an absent origin update clobbered the recorded origin");
	}
});

// --- the spawn wiring pins (source-level, mirroring the thinking-level suite) ---

check("the dispatch defaults carry the per-dispatch routing input at the execute site", () => {
	const indexSource = fs.readFileSync(path.join(WORKTREE_ROOT, "extensions", "subagent", "index.ts"), "utf8");
	if (!indexSource.includes("buildDispatchRoutingInput(routingSession")) {
		throw new Error("execute no longer builds the routing input from the routing session per dispatch");
	}
	if (!indexSource.includes("routing: routingInput")) {
		throw new Error("dispatchDefaults no longer carries the routing input; every pickup site would lose the routing");
	}
});

check("runSingleAgent still consumes the resolveDispatchRuntime resolution verbatim", () => {
	const indexSource = fs.readFileSync(path.join(WORKTREE_ROOT, "extensions", "subagent", "index.ts"), "utf8");
	if (!indexSource.includes("resolveDispatchRuntime(agent, dispatchDefaults)")) {
		throw new Error("runSingleAgent no longer routes its spawn runtime through resolveDispatchRuntime");
	}
});

// --- the /provider command handler over the extension factory, and the flow smoke ---

function makeProviderStubPi() {
	const commands = {};
	const tools = {};
	const stubPi = {
		on() {},
		registerTool(tool) {
			tools[tool.name] = tool;
		},
		registerCommand(name, command) {
			commands[name] = command;
		},
		sendMessage() {},
	};
	return { stubPi, commands, tools };
}

const HANDLER_GROUPS = {
	default: "zai",
	groups: {
		zai: { planner: "zai/glm-5.3", scout: "zai/glm-5.3-flash" },
		flash: { planner: "zai/glm-5.3-flash", scout: "zai/glm-5.3-flash" },
	},
};

const HANDLER_MODELS = [
	{ provider: "zai", id: "glm-5.3" },
	{ provider: "zai", id: "glm-5.3-flash" },
];

function makeProviderAgentFixture(dir) {
	fs.mkdirSync(path.join(dir, "agents"), { recursive: true });
	fs.writeFileSync(path.join(dir, "agents", "planner.md"), "---\nname: planner\ndescription: fixture planner\n---\n", "utf8");
	fs.writeFileSync(path.join(dir, "agents", "scout.md"), "---\nname: scout\ndescription: fixture scout\nmodel: legacy/frontmatter\n---\n", "utf8");
}

function makeProviderCtx(dir, notifies, models = HANDLER_MODELS) {
	return {
		cwd: dir,
		hasUI: true,
		isProjectTrusted: () => true,
		model: { provider: "zai", id: "session-model" },
		thinkingLevel: "high",
		ui: {
			notify: (text, level) => notifies.push({ text, level }),
			select: async () => "flash",
		},
		modelRegistry: {
			async getAvailable() {
				if (models === null) throw new Error("registry unavailable");
				return models;
			},
		},
	};
}

function loadRoutedFactory(dir, groupsContent, stateContent) {
	const groupsPath = path.join(dir, "groups.json");
	if (groupsContent !== undefined) fs.writeFileSync(groupsPath, JSON.stringify(groupsContent));
	const statePath = path.join(dir, "state.json");
	if (stateContent !== undefined) fs.writeFileSync(statePath, JSON.stringify(stateContent));
	const factory = makeProviderStubPi();
	subagent.default(factory.stubPi, { groupsConfigPath: groupsPath, routingStatePath: statePath });
	return factory;
}

await checkAsync("the provider handler switch applies to session state and the status reflects it", async () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "provider-handler-"));
	try {
		piCore.setAgentDir(dir);
		makeProviderAgentFixture(dir);
		const factory = loadRoutedFactory(dir, HANDLER_GROUPS);
		const notifies = [];
		const ctx = makeProviderCtx(dir, notifies);
		await factory.commands.provider.handler("flash", ctx);
		if (notifies.length !== 1) throw new Error(`expected one notify, got ${JSON.stringify(notifies)}`);
		if (!notifies[0].text.includes('active group switched to "flash"')) throw new Error(`unexpected switch notify: ${notifies[0].text}`);
		if (notifies[0].level !== "info") throw new Error(`expected an info notify, got ${notifies[0].level}`);
		notifies.length = 0;
		await factory.commands.provider.handler("", ctx);
		const status = notifies[0]?.text ?? "";
		if (!status.includes("active group: flash")) throw new Error(`the status does not carry the switched group:\n${status}`);
		if (!status.includes("declared default: zai")) throw new Error(`the status does not carry the declared default:\n${status}`);
		if (!status.includes("planner: zai/glm-5.3-flash (group)")) throw new Error(`the status does not carry the routed model:\n${status}`);
		if (!status.includes("scout: zai/glm-5.3-flash (group)")) throw new Error(`the group entry did not outrank the frontmatter pin:\n${status}`);
	} finally {
		fs.rmSync(dir, { recursive: true, force: true });
	}
});

await checkAsync("the provider handler rejects an unknown group and leaves the state untouched", async () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "provider-handler-"));
	try {
		piCore.setAgentDir(dir);
		makeProviderAgentFixture(dir);
		const factory = loadRoutedFactory(dir, HANDLER_GROUPS);
		const notifies = [];
		await factory.commands.provider.handler("gone", makeProviderCtx(dir, notifies));
		if (notifies.length !== 1) throw new Error(`expected one notify, got ${JSON.stringify(notifies)}`);
		if (!notifies[0].text.includes('"gone" is not a defined group')) throw new Error(`unexpected reject notify: ${notifies[0].text}`);
		if (notifies[0].level !== "info") throw new Error(`expected an info usage notify, got ${notifies[0].level}`);
		notifies.length = 0;
		await factory.commands.provider.handler("", makeProviderCtx(dir, notifies));
		if (!notifies[0].text.includes("active group: zai")) throw new Error(`the rejected switch changed the state:\n${notifies[0].text}`);
	} finally {
		fs.rmSync(dir, { recursive: true, force: true });
	}
});

await checkAsync("the provider handler set and reset round-trip an override", async () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "provider-handler-"));
	try {
		piCore.setAgentDir(dir);
		makeProviderAgentFixture(dir);
		const factory = loadRoutedFactory(dir, HANDLER_GROUPS);
		const notifies = [];
		const ctx = makeProviderCtx(dir, notifies);
		await factory.commands.provider.handler("planner zai/glm-5.3:high", ctx);
		if (!notifies.some((entry) => entry.text.includes("override for planner set to zai/glm-5.3:high"))) {
			throw new Error(`the set notify is missing: ${JSON.stringify(notifies)}`);
		}
		notifies.length = 0;
		await factory.commands.provider.handler("", ctx);
		const status = notifies[0]?.text ?? "";
		if (!status.includes("overrides: planner -> zai/glm-5.3:high")) throw new Error(`the status does not carry the override:\n${status}`);
		if (!status.includes("planner: zai/glm-5.3:high (override)")) throw new Error(`the status does not carry the override origin:\n${status}`);
		notifies.length = 0;
		await factory.commands.provider.handler("planner reset", ctx);
		if (!notifies.some((entry) => entry.text.includes("override for planner cleared"))) {
			throw new Error(`the reset notify is missing: ${JSON.stringify(notifies)}`);
		}
		notifies.length = 0;
		await factory.commands.provider.handler("planner reset", ctx);
		if (!notifies.some((entry) => entry.text.includes("no override was set for planner"))) {
			throw new Error(`the empty-reset notify is missing: ${JSON.stringify(notifies)}`);
		}
	} finally {
		fs.rmSync(dir, { recursive: true, force: true });
	}
});

await checkAsync("the provider handler usage and pick surfaces notify through the ui", async () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "provider-handler-"));
	try {
		piCore.setAgentDir(dir);
		makeProviderAgentFixture(dir);
		const factory = loadRoutedFactory(dir, HANDLER_GROUPS);
		const notifies = [];
		const ctx = makeProviderCtx(dir, notifies);
		await factory.commands.provider.handler("bogus", ctx);
		if (!notifies[0]?.text.includes("not a defined group")) throw new Error(`unexpected usage notify: ${JSON.stringify(notifies)}`);
		if (notifies[0].level !== "info") throw new Error(`expected an info usage notify, got ${notifies[0].level}`);
		notifies.length = 0;
		await factory.commands.provider.handler("pick", ctx);
		if (!notifies.some((entry) => entry.text.includes('switched to "flash"'))) {
			throw new Error(`the pick dialog did not switch: ${JSON.stringify(notifies)}`);
		}
	} finally {
		fs.rmSync(dir, { recursive: true, force: true });
	}
});

await checkAsync("the provider handler status surfaces config loader problems", async () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "provider-handler-"));
	try {
		piCore.setAgentDir(dir);
		const factory = loadRoutedFactory(dir, { default: "gone", groups: { zai: { planner: "zai/glm-5.3" } } });
		const notifies = [];
		await factory.commands.provider.handler("", makeProviderCtx(dir, notifies));
		const status = notifies[0]?.text ?? "";
		if (!status.includes("active group: (none)")) throw new Error(`expected an inert status, got:\n${status}`);
		if (!status.includes("problem: provider groups config:")) throw new Error(`the loader problem is missing:\n${status}`);
	} finally {
		fs.rmSync(dir, { recursive: true, force: true });
	}
});

await checkAsync("the provider handler status surfaces a registry failure and clears it on recovery", async () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "provider-handler-"));
	try {
		piCore.setAgentDir(dir);
		makeProviderAgentFixture(dir);
		const factory = loadRoutedFactory(dir, HANDLER_GROUPS);
		const notifies = [];
		await factory.commands.provider.handler("flash", makeProviderCtx(dir, notifies, null));
		notifies.length = 0;
		await factory.commands.provider.handler("", makeProviderCtx(dir, notifies, null));
		const status = notifies[0]?.text ?? "";
		if (!status.includes("the model registry availability check failed")) throw new Error(`the availability problem is missing:\n${status}`);
		notifies.length = 0;
		await factory.commands.provider.handler("", makeProviderCtx(dir, notifies, HANDLER_MODELS));
		const recovered = notifies[0]?.text ?? "";
		if (recovered.includes("availability check failed")) throw new Error(`the stale availability problem survived recovery:\n${recovered}`);
	} finally {
		fs.rmSync(dir, { recursive: true, force: true });
	}
});

await checkAsync("the flow smoke: a /provider switch re-routes the next dispatch through the harness", async () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "provider-smoke-"));
	try {
		piCore.setAgentDir(dir);
		fs.mkdirSync(path.join(dir, "agents"), { recursive: true });
		fs.writeFileSync(
			path.join(dir, "agents", "smoke-agent.md"),
			"---\nname: smoke-agent\ndescription: smoke fixture\nmodel: legacy/pre-routing\n---\n",
			"utf8",
		);
		const smokeGroups = {
			default: "zai",
			groups: { zai: { "smoke-agent": "zai/glm-5.3" }, flash: { "smoke-agent": "zai/glm-5.3-flash" } },
		};
		const factory = loadRoutedFactory(dir, smokeGroups);
		const notifies = [];
		const ctx = makeProviderCtx(dir, notifies);
		await factory.commands.provider.handler("flash", ctx);
		if (!notifies.some((entry) => entry.text.includes('switched to "flash"'))) throw new Error("the switch notify is missing");
		await factory.tools.subagent.execute(
			"smoke-call",
			{ agent: "smoke-agent", task: "provider flow smoke dispatch" },
			undefined,
			undefined,
			ctx,
		);
		const task = registry
			.getSharedDispatchState()
			.registry.tasks()
			.find((candidate) => candidate.prompt === "provider flow smoke dispatch");
		const node = task?.rounds[0]?.agents[0];
		if (!node) throw new Error("the smoke dispatch recorded no registry node");
		if (node.model !== "zai/glm-5.3-flash") {
			throw new Error(`expected the switched group's model on the next dispatch, got ${node.model}`);
		}
		if (node.routingOrigin !== "group" || node.routingGroup !== "flash") {
			throw new Error(`expected the group origin flash, got ${node.routingOrigin}/${node.routingGroup}`);
		}
	} finally {
		fs.rmSync(dir, { recursive: true, force: true });
	}
});

const passed = total - failed - skipped;
console.log(`\n${passed} passed, ${failed} failed, ${skipped} skipped of ${total} checks`);
if (failed > 0) process.exitCode = 1;
