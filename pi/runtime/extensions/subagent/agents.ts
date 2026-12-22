/**
 * Agent discovery and configuration
 */

import * as fs from "node:fs";
import * as path from "node:path";
import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import { CONFIG_DIR_NAME, getAgentDir, parseFrontmatter } from "@earendil-works/pi-coding-agent";

export type AgentScope = "user" | "project" | "both";

export interface AgentConfig {
	name: string;
	description: string;
	tools?: string[];
	model?: string;
	/** Frontmatter `thinkingLevel` (a pi ThinkingLevel value) the dispatch passes as the agent's default `--thinking`. */
	thinkingLevel?: ThinkingLevel;
	/** Frontmatter `detach: false` bars this agent from detached (background) dispatch. */
	detach?: boolean;
	systemPrompt: string;
	source: "user" | "project";
	filePath: string;
}

export interface AgentDiscoveryResult {
	agents: AgentConfig[];
	/** Agents loaded from the user directory (empty when scope is "project"). */
	userAgents: AgentConfig[];
	/** Agents loaded from the project directory (empty when scope is "user" or no project directory exists). */
	projectAgents: AgentConfig[];
	projectAgentsDir: string | null;
}

/**
 * Raw agent frontmatter. Values are `unknown` because `parseFrontmatter` runs a
 * real YAML parser, so any scalar or collection can appear here.
 *
 * A type alias rather than an interface: `parseFrontmatter` constrains its
 * parameter to `Record<string, unknown>`, and only an alias picks up the
 * implicit index signature that satisfies it.
 */
type AgentFrontmatter = {
	name?: unknown;
	description?: unknown;
	tools?: unknown;
	model?: unknown;
	thinkingLevel?: unknown;
	detach?: unknown;
};

const THINKING_LEVELS: readonly ThinkingLevel[] = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];

/**
 * Normalize a frontmatter `thinkingLevel` value to a pi ThinkingLevel.
 *
 * Only the exact vocabulary pi's `--thinking` flag accepts passes through;
 * anything else yields undefined rather than throwing: this runs inside
 * agent discovery, where a single bad file must not take down every other
 * agent in the same directory.
 */
export function parseThinkingLevel(value: unknown): ThinkingLevel | undefined {
	return typeof value === "string" && (THINKING_LEVELS as readonly string[]).includes(value)
		? (value as ThinkingLevel)
		: undefined;
}

/**
 * Normalize a frontmatter `tools` value to a list of tool names.
 *
 * Both spellings are valid YAML and both are in use:
 *
 *     tools: read, bash        # string
 *     tools: [read, bash]      # array
 *
 * so accept either. Anything else (a number, a map, a nested list) yields no
 * tools rather than throwing: this runs inside agent discovery, where a single
 * bad file must not take down every other agent in the same directory.
 */
function parseToolList(value: unknown): string[] | undefined {
	const raw = Array.isArray(value) ? value : typeof value === "string" ? value.split(",") : [];
	const tools = raw
		.filter((t): t is string => typeof t === "string")
		.map((t) => t.trim())
		.filter(Boolean);
	return tools.length > 0 ? tools : undefined;
}

function loadAgentsFromDir(dir: string, source: "user" | "project"): AgentConfig[] {
	const agents: AgentConfig[] = [];

	if (!fs.existsSync(dir)) {
		return agents;
	}

	let entries: fs.Dirent[];
	try {
		entries = fs.readdirSync(dir, { withFileTypes: true });
	} catch {
		return agents;
	}

	for (const entry of entries) {
		if (!entry.name.endsWith(".md")) continue;
		if (!entry.isFile() && !entry.isSymbolicLink()) continue;

		const filePath = path.join(dir, entry.name);
		let content: string;
		try {
			content = fs.readFileSync(filePath, "utf-8");
		} catch {
			continue;
		}

		const { frontmatter, body } = parseFrontmatter<AgentFrontmatter>(content);

		if (typeof frontmatter.name !== "string" || typeof frontmatter.description !== "string") {
			continue;
		}

		agents.push({
			name: frontmatter.name,
			description: frontmatter.description,
			tools: parseToolList(frontmatter.tools),
			model: typeof frontmatter.model === "string" ? frontmatter.model : undefined,
			thinkingLevel: parseThinkingLevel(frontmatter.thinkingLevel),
			detach: typeof frontmatter.detach === "boolean" ? frontmatter.detach : undefined,
			systemPrompt: body,
			source,
			filePath,
		});
	}

	return agents;
}

function isDirectory(p: string): boolean {
	try {
		return fs.statSync(p).isDirectory();
	} catch {
		return false;
	}
}

function findNearestProjectAgentsDir(cwd: string): string | null {
	let currentDir = cwd;
	while (true) {
		const candidate = path.join(currentDir, CONFIG_DIR_NAME, "agents");
		if (isDirectory(candidate)) return candidate;

		const parentDir = path.dirname(currentDir);
		if (parentDir === currentDir) return null;
		currentDir = parentDir;
	}
}

export function discoverAgents(cwd: string, scope: AgentScope): AgentDiscoveryResult {
	const userDir = path.join(getAgentDir(), "agents");
	const projectAgentsDir = findNearestProjectAgentsDir(cwd);

	const userAgents = scope === "project" ? [] : loadAgentsFromDir(userDir, "user");
	const projectAgents = scope === "user" || !projectAgentsDir ? [] : loadAgentsFromDir(projectAgentsDir, "project");

	const agentMap = new Map<string, AgentConfig>();

	if (scope === "both") {
		for (const agent of userAgents) agentMap.set(agent.name, agent);
		for (const agent of projectAgents) agentMap.set(agent.name, agent);
	} else if (scope === "user") {
		for (const agent of userAgents) agentMap.set(agent.name, agent);
	} else {
		for (const agent of projectAgents) agentMap.set(agent.name, agent);
	}

	return { agents: Array.from(agentMap.values()), userAgents, projectAgents, projectAgentsDir };
}

const AGENT_ROSTER_FIELD_MAX_LENGTH = 200;
const AGENT_ROSTER_FIELD_TRUNCATION_MARKER = "…";
const AGENT_ROSTER_NO_DESCRIPTION_PLACEHOLDER = "(no description)";

interface AgentRosterEntry {
	name: string;
	description: string;
	scope: "user" | "project" | "user+project";
}

/**
 * Render the agent roster as a startup-prompt section following the
 * harness's skills-block precedent: an intro line naming the subagent tool,
 * a legend stating the dispatch semantics, and an `<available_agents>` block
 * with one entry per discoverable agent (name, description, scope). A name
 * defined in both scopes renders once, labeled `user+project`, carrying the
 * user definition's description because that is what the default `user`
 * dispatch resolves to. Returns an empty string for an empty discovery so
 * the caller omits the section entirely.
 */
export function formatAgentRosterForPrompt(discovery: AgentDiscoveryResult): string {
	const entries = buildRosterEntries(discovery.userAgents, discovery.projectAgents);
	if (entries.length === 0) return "";

	const lines = [
		"The following agents can be dispatched through the subagent tool.",
		'Dispatch defaults to agentScope "user": user agents dispatch without extra parameters.',
		'Project agents additionally require agentScope "both" (or "project") and, in interactive untrusted projects, pass the project-agents trust gate; headless sessions dispatch them without confirmation.',
		'A name defined in both scopes resolves to the project definition under "both"/"project" and to the user definition under "user".',
		"",
		"<available_agents>",
	];
	for (const entry of entries) {
		lines.push("  <agent>");
		lines.push(`    <name>${escapeXml(entry.name)}</name>`);
		lines.push(`    <description>${escapeXml(entry.description)}</description>`);
		lines.push(`    <scope>${entry.scope}</scope>`);
		lines.push("  </agent>");
	}
	lines.push("</available_agents>");
	return lines.join("\n");
}

function buildRosterEntries(userAgents: AgentConfig[], projectAgents: AgentConfig[]): AgentRosterEntry[] {
	// Last occurrence wins per name, matching the merged map's resolution.
	const latestUserByName = new Map(userAgents.map((agent) => [agent.name, agent]));
	const latestProjectByName = new Map(projectAgents.map((agent) => [agent.name, agent]));
	const entries: AgentRosterEntry[] = [];
	for (const [name, agent] of latestUserByName) {
		entries.push({
			name: renderRosterName(name),
			description: renderRosterDescription(agent.description),
			scope: latestProjectByName.has(name) ? "user+project" : "user",
		});
	}
	for (const [name, agent] of latestProjectByName) {
		if (latestUserByName.has(name)) continue;
		entries.push({ name: renderRosterName(name), description: renderRosterDescription(agent.description), scope: "project" });
	}
	return entries;
}

function renderRosterName(rawName: string): string {
	return boundRosterField(rawName.replace(/\s+/g, " ").trim());
}

function renderRosterDescription(rawDescription: string): string {
	const collapsed = rawDescription.replace(/\s+/g, " ").trim();
	if (collapsed === "") return AGENT_ROSTER_NO_DESCRIPTION_PLACEHOLDER;
	return boundRosterField(collapsed);
}

function boundRosterField(collapsed: string): string {
	if (collapsed.length <= AGENT_ROSTER_FIELD_MAX_LENGTH) return collapsed;
	return collapsed.slice(0, AGENT_ROSTER_FIELD_MAX_LENGTH) + AGENT_ROSTER_FIELD_TRUNCATION_MARKER;
}

function escapeXml(text: string): string {
	return text
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;")
		.replace(/'/g, "&apos;");
}
