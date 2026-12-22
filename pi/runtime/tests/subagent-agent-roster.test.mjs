#!/usr/bin/env node
/**
 * Unit suite for the agent-roster discovery extension and formatter
 * (extensions/subagent/agents.ts) and the startup-prompt wiring
 * (extensions/subagent/index.ts), plain node, no test framework:
 *
 *   node tests/subagent-agent-roster.test.mjs
 *
 * Covers the per-source discovery lists (userAgents/projectAgents beside the
 * unchanged merged agents map), the formatAgentRosterForPrompt rendering
 * (intro line naming the subagent tool, the dispatch-semantics legend, the
 * <available_agents> block with per-agent name/description/scope, the
 * user+project collision label carrying the user description, the
 * (no description) placeholder, whitespace collapse, the 200-character
 * bound with truncation marker shared by names and descriptions, XML
 * escaping, the empty-string return for an empty discovery), and the session
 * wiring (the roster section
 * lands on before_agent_start after a session_start, stays memoized across
 * turns, refreshes after the next session_start, and is omitted entirely for
 * an empty roster).
 *
 * The suite follows tests/subagent-module-load.test.mjs's shim convention:
 * module-customization hooks stub the bare @earendil-works and typebox
 * specifiers, with getAgentDir returning a test-owned temp directory and a
 * minimal real parseFrontmatter, so the suite writes real agent files and
 * exercises the real discovery, formatter, and factory code. Everything is
 * hermetic: no live pi session, no network, no real ~/.pi reads.
 */

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { register } from "node:module";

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

function checkContains(label, haystack, needle) {
	check(label, haystack.includes(needle) ? "yes" : "no", "yes");
}

function checkNotContains(label, haystack, needle) {
	check(label, haystack.includes(needle) ? "no" : "yes", "yes");
}

const fixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), "subagent-roster-"));
const emptyRoot = fs.mkdtempSync(path.join(os.tmpdir(), "subagent-roster-empty-"));
const userAgentsDir = path.join(fixtureRoot, "agents");
const projectCwd = path.join(fixtureRoot, "project");
const projectAgentsDir = path.join(projectCwd, "stub-agents-dir", "agents");
const emptyCwd = emptyRoot;
for (const dir of [userAgentsDir, projectAgentsDir, emptyCwd]) fs.mkdirSync(dir, { recursive: true });

const longDescription = `The description content runs well past the roster bound for the coder agent so the formatter must truncate it before advertising it. ${"filler ".repeat(40)}`.trim();

function writeAgent(dir, fileName, frontmatter, body = "System prompt body.") {
	const needsQuotes = (value) => String(value).includes("\n") || String(value) !== String(value).trim();
	const lines = Object.entries(frontmatter).map(([key, value]) =>
		needsQuotes(value) ? `${key}: "${value}"` : `${key}: ${value}`,
	);
	fs.writeFileSync(path.join(dir, fileName), `---\n${lines.join("\n")}\n---\n\n${body}\n`);
}

writeAgent(userAgentsDir, "scout.md", { name: "scout", description: "Fast recon agent" });
writeAgent(userAgentsDir, "planner.md", { name: "planner", description: "Plans\nimplementations\tacross lines" });
writeAgent(userAgentsDir, "coder.md", { name: "coder", description: longDescription });
writeAgent(userAgentsDir, "empty-desc.md", { name: "empty-desc", description: "" });
writeAgent(userAgentsDir, "blank-desc.md", { name: "blank-desc", description: "   \t  " });
writeAgent(userAgentsDir, '"esc<aper>" & co.md', { name: 'esc"<aper>&', description: "Writes <tags> & \"quotes\" here" });
writeAgent(projectAgentsDir, "reviewer.md", { name: "reviewer", description: "Reviews landed code" });
writeAgent(projectAgentsDir, "scout.md", { name: "scout", description: "Project-scoped recon" });
writeAgent(userAgentsDir, "doublet-first.md", { name: "doublet", description: "First same-name file" });
writeAgent(userAgentsDir, "doublet-second.md", { name: "doublet", description: "Second same-name file" });
const longName = `wide\nname ${"segment ".repeat(45)}`.trim();
writeAgent(userAgentsDir, "wide-name.md", { name: longName, description: "Named across lines and past the bound" });

const stubSources = {
	"@earendil-works/pi-coding-agent": `
export const CONFIG_DIR_NAME = "stub-agents-dir";
export const formatReadLineRange = () => "";
export const getAgentDir = () => process.env.PI_SUBAGENT_ROSTER_TEST_USER_DIR ?? ${JSON.stringify(fixtureRoot)};
export const getMarkdownTheme = () => () => "";
export const parseFrontmatter = (content) => {
	const match = /^---\\r?\\n([\\s\\S]*?)\\r?\\n---\\r?\\n?/.exec(content);
	if (!match) return { frontmatter: {}, body: content };
	const frontmatter = {};
	const lines = match[1].split(/\\r?\\n/);
	for (let index = 0; index < lines.length; index++) {
		const line = lines[index];
		const separator = line.indexOf(":");
		if (separator === -1) continue;
		const key = line.slice(0, separator).trim();
		let value = line.slice(separator + 1).trim();
		if (value.startsWith('"') && !value.endsWith('"')) {
			const continuation = [];
			while (index + 1 < lines.length) {
				index++;
				continuation.push(lines[index]);
				if (lines[index].endsWith('"')) break;
			}
			value = value + "\\n" + continuation.join("\\n");
		}
		if (value.length >= 2 && ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))) {
			value = value.slice(1, -1);
		}
		if (key !== "") frontmatter[key] = value;
	}
	return { frontmatter, body: content.slice(match[0].length) };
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

const { discoverAgents, formatAgentRosterForPrompt } = await import("../extensions/subagent/agents.ts");

// --- discoverAgents: the per-source lists beside the unchanged merged map ---

const both = discoverAgents(projectCwd, "both");
check(
	"the both-scope merged map keeps project winning on a name collision",
	both.agents.find((agent) => agent.name === "scout")?.source,
	"project",
);
check(
	"the both-scope merged map still lists every discoverable agent name",
	both.agents.map((agent) => agent.name).sort().join(","),
	["blank-desc", "coder", "doublet", "empty-desc", 'esc"<aper>&', "planner", "reviewer", "scout", longName].sort().join(","),
);
check(
	"the both-scope per-source user list carries the user directory's agents",
	both.userAgents.filter((agent) => agent.source !== "user").length,
	0,
);
check(
	"the both-scope per-source project list carries the project directory's agents",
	both.projectAgents.filter((agent) => agent.source !== "project").length,
	0,
);
check(
	"the both-scope per-source lists cover the collision from both sides",
	`${both.userAgents.some((agent) => agent.name === "scout")},${both.projectAgents.some((agent) => agent.name === "scout")}`,
	"true,true",
);
check(
	"the both-scope discovery reports the project agents directory",
	both.projectAgentsDir,
	projectAgentsDir,
);
check(
	"the merged map resolves a same-name pair inside one directory to the last occurrence",
	both.agents.find((agent) => agent.name === "doublet")?.description,
	"Second same-name file",
);

const userOnly = discoverAgents(projectCwd, "user");
check(
	"the user-scope discovery leaves the project list empty",
	userOnly.projectAgents.length,
	0,
);
check(
	"the user-scope merged map resolves the collision to the user definition",
	userOnly.agents.find((agent) => agent.name === "scout")?.source,
	"user",
);

const projectOnly = discoverAgents(projectCwd, "project");
check(
	"the project-scope discovery leaves the user list empty",
	projectOnly.userAgents.length,
	0,
);
check(
	"the project-scope merged map carries only project agents",
	projectOnly.agents.every((agent) => agent.source === "project"),
	true,
);

const emptyUserDir = path.join(emptyRoot, "user-agents");
fs.mkdirSync(emptyUserDir, { recursive: true });
process.env.PI_SUBAGENT_ROSTER_TEST_USER_DIR = emptyUserDir;
const emptyDiscovery = discoverAgents(path.join(emptyRoot, "session"), "both");
check(
	"an empty discovery carries empty merged and per-source lists",
	`${emptyDiscovery.agents.length},${emptyDiscovery.userAgents.length},${emptyDiscovery.projectAgents.length}`,
	"0,0,0",
);

// --- formatAgentRosterForPrompt: rendering and edge behavior ---

const roster = formatAgentRosterForPrompt(both);

checkContains("the roster intro names the subagent tool", roster, "The following agents can be dispatched through the subagent tool.");
checkContains(
	"the roster legend states the default user dispatch scope",
	roster,
	'Dispatch defaults to agentScope "user"',
);
checkContains(
	"the roster legend states the project dispatch parameters",
	roster,
	'agentScope "both" (or "project")',
);
checkContains(
	"the roster legend qualifies the trust gate for interactive sessions",
	roster,
	"in interactive untrusted projects, pass the project-agents trust gate",
);
checkContains(
	"the roster legend states headless sessions dispatch project agents without confirmation",
	roster,
	"headless sessions dispatch them without confirmation",
);
checkNotContains(
	"the roster legend no longer states the trust gate without the interactive qualifier",
	roster,
	"and pass the interactive project-agents trust gate",
);
checkContains(
	"the roster legend states the collision resolution",
	roster,
	'resolves to the project definition under "both"/"project" and to the user definition under "user"',
);

checkContains("the roster opens the available_agents block", roster, "<available_agents>");
checkContains("the roster closes the available_agents block", roster, "</available_agents>");
checkContains("the roster renders a user-scoped agent entry", roster, "<name>planner</name>");
check(
	"the roster renders the collision as one user+project entry",
	roster.split("<name>scout</name>").length - 1,
	1,
);
check(
	"the roster renders a same-name pair inside one directory once with the resolved description",
	`${roster.split("<name>doublet</name>").length - 1}|${(roster.match(/<name>doublet<\/name>\n    <description>([^<]*)<\/description>/) ?? [])[1]}`,
	"1|Second same-name file",
);
checkContains(
	"the collision entry carries the user definition's description",
	roster,
	"<description>Fast recon agent</description>",
);
checkContains(
	"the collision entry is labeled user+project",
	roster.match(/<name>scout<\/name>[\s\S]*?<scope>([^<]+)<\/scope>/)?.[1],
	"user+project",
);
checkContains(
	"the roster labels a project-only agent with the project scope",
	roster.match(/<name>reviewer<\/name>[\s\S]*?<scope>([^<]+)<\/scope>/)?.[1],
	"project",
);

checkContains(
	"the roster collapses a multi-line description to one line",
	roster,
	"<description>Plans implementations across lines</description>",
);
checkContains(
	"the roster renders the placeholder for an empty description",
	roster,
	"<name>empty-desc</name>\n    <description>(no description)</description>",
);
checkContains(
	"the roster renders the placeholder for a whitespace-only description",
	roster,
	"<name>blank-desc</name>\n    <description>(no description)</description>",
);

const renderedCoderDescription = roster.match(/<name>coder<\/name>\n    <description>([^<]*)<\/description>/)?.[1] ?? "";
check(
	"the roster truncates an over-bound description to the constant plus the marker",
	`${renderedCoderDescription.length > 200},${renderedCoderDescription.endsWith("…")}`,
	"true,true",
);
check(
	"the truncated description keeps the bound's worth of the original text",
	renderedCoderDescription.slice(0, -1),
	longDescription.replace(/\s+/g, " ").trim().slice(0, 200),
);

checkContains(
	"the roster XML-escapes a name carrying markup characters",
	roster,
	"<name>esc&quot;&lt;aper&gt;&amp;</name>",
);
checkContains(
	"the roster XML-escapes a description carrying markup characters",
	roster,
	"<description>Writes &lt;tags&gt; &amp; &quot;quotes&quot; here</description>",
);
const renderedWideName =
	roster.match(/<name>([^<]*)<\/name>\n    <description>Named across lines and past the bound<\/description>/)?.[1] ?? "";
check(
	"the roster collapses a multi-line name to a single bounded line with the marker",
	`${renderedWideName.includes("\n")},${renderedWideName.length},${renderedWideName.endsWith("…")}`,
	"false,201,true",
);
check(
	"the hardened name keeps the bound's worth of the collapsed original",
	renderedWideName.slice(0, -1),
	longName.replace(/\s+/g, " ").trim().slice(0, 200),
);
checkNotContains("the roster emits no raw markup characters from agent frontmatter", roster, "<aper>");

check(
	"an empty discovery renders the empty string",
	formatAgentRosterForPrompt(emptyDiscovery),
	"",
);
delete process.env.PI_SUBAGENT_ROSTER_TEST_USER_DIR;

const projectOnlyRoster = formatAgentRosterForPrompt(projectOnly);
checkContains("a project-only discovery renders its agents with project labels", projectOnlyRoster, "<scope>project</scope>");
checkNotContains("a project-only discovery renders no user labels", projectOnlyRoster, "<scope>user</scope>");
checkNotContains(
	"a project-only discovery renders no collision labels",
	projectOnlyRoster,
	"<scope>user+project</scope>",
);

// --- the wiring: session_start invalidation and before_agent_start memoization ---

const subagent = await import("../extensions/subagent/index.ts");
check("the subagent module graph links under the roster shims", typeof subagent.default, "function");

function driveFactory() {
	const handlers = new Map();
	const stubPi = new Proxy(
		{},
		{
			get(_target, prop) {
				const method = String(prop);
				return (...args) => {
					if (method === "on") handlers.set(String(args[0]), args[1]);
				};
			},
		},
	);
	subagent.default(stubPi);
	return handlers;
}

async function runBeforeAgentStart(handlers, cwd) {
	const sections = {};
	await handlers.get("before_agent_start")({ systemPromptOptions: { sections } }, { cwd });
	return sections;
}

const wiredHandlers = driveFactory();
check(
	"the factory registers the before_agent_start handler",
	wiredHandlers.has("before_agent_start"),
	true,
);

await wiredHandlers.get("session_start")({ reason: "startup" }, {});
const firstSections = await runBeforeAgentStart(wiredHandlers, projectCwd);
check(
	"the section lands after a session_start",
	typeof firstSections.agents,
	"string",
);
check(
	"the section equals the formatter's output for the same directories",
	firstSections.agents,
	roster,
);

writeAgent(userAgentsDir, "late-arrival.md", { name: "late-arrival", description: "Added after the first turn" });
const secondSections = await runBeforeAgentStart(wiredHandlers, projectCwd);
check(
	"a second turn keeps the memoized section without recomputing",
	secondSections.agents,
	firstSections.agents,
);
checkNotContains("the memoized section omits an agent added mid-session", secondSections.agents, "late-arrival");

await wiredHandlers.get("session_start")({ reason: "reload" }, {});
const rewarmedSections = await runBeforeAgentStart(wiredHandlers, projectCwd);
check(
	"a re-fired session_start invalidates the memo and the next turn picks the new agent up",
	rewarmedSections.agents.includes("<name>late-arrival</name>"),
	true,
);

const equalitySections = await runBeforeAgentStart(wiredHandlers, projectCwd);
check(
	"the advertised roster equals a fresh discovery over the same directories",
	equalitySections.agents,
	formatAgentRosterForPrompt(discoverAgents(projectCwd, "both")),
);

const emptyHandlers = driveFactory();
await emptyHandlers.get("session_start")({ reason: "new" }, {});
process.env.PI_SUBAGENT_ROSTER_TEST_USER_DIR = emptyUserDir;
const emptySections = await runBeforeAgentStart(emptyHandlers, path.join(emptyRoot, "session"));
delete process.env.PI_SUBAGENT_ROSTER_TEST_USER_DIR;
check(
	"an empty roster omits the section entirely",
	"agents" in emptySections,
	false,
);

fs.rmSync(fixtureRoot, { recursive: true, force: true });
fs.rmSync(emptyRoot, { recursive: true, force: true });

const passed = total - failed;
console.log(`\n${passed}/${total} passed, ${failed} failed`);
if (failed > 0) process.exitCode = 1;
