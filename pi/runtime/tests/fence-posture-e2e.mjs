#!/usr/bin/env node
/**
 * Manual end-to-end suite for the parent-off/child-on fence posture
 * divergence (PI-7), unit PI-9: the composition evidence the
 * in-process matrix (fence-ask.test.mjs and friends) cannot produce,
 * in the lane tests/task-storage-isolation/run-e2e-roundtrip.sh
 * occupies for task-storage isolation.
 *
 *   node tests/fence-posture-e2e.mjs [model] [--negative-control]
 *
 * Not part of run-all: it makes real LLM calls (one parent run plus
 * four child runs, minutes of wall clock; each spawned pi run is
 * killed at its own bound). The .mjs naming dodges run-all's
 * *.test.mjs discovery, the same exclusion fence-ask-smoke.mjs
 * carries. Model selection follows the run-e2e-roundtrip convention:
 * the first non-flag argument overrides, the default is
 * zai/glm-5.3-flash. Credential lane: an ambient ZAI_API_KEY wins,
 * otherwise the provider key is read from the host auth store into
 * the run's process environment only, never written to a file; the
 * suite fails fast naming the lane when neither yields a key.
 *
 * --negative-control runs only leg 1's shape with the parent stamped
 * on and asserts the inverted expectations (the armed child blocks on
 * its ask-wait bound, the secret never arrives, a request file
 * appears): the red-side discrimination evidence, run once by the
 * implementer and recorded in the task file's Work Log. The default
 * run is the green four-leg suite and exits 0 only when every check
 * passes.
 *
 * The suite refuses to run when the posture or provisioning env keys
 * are ambient non-empty (PISCOPE_FENCE_POSTURE, FENCE_DISABLE,
 * PISCOPE_ASK_WAIT_MS, PISCOPE_ASK_FORWARDING_ROOT,
 * PISCOPE_ASK_CHILD_TOKEN, PISCOPE_EXTRA_ROOTS, PI_MANAGER_MODE),
 * because ambient posture keys are exactly the poisoning class the
 * PI-7 fix round hit; run it from an environment without them.
 *
 * Legs (the default run):
 *
 * - Leg 1 (the stamp through the real spawn site): a real parent pi
 *   one-shot json session seeded disarmed via the inherited
 *   PISCOPE_FENCE_POSTURE=off stamp dispatches one real worker child
 *   through the real subagent spawn path. The verdict rests on the
 *   two structural checks: the parent's relayed output carries the
 *   secret marker (the disarmed child's out-of-scope read passed),
 *   and no forwarded-ask request file ever appears under the parent's
 *   minted forwarding root (scanned while the parent lives, because
 *   session_shutdown removes the root at exit; an armed child would
 *   pend its ask at the parent's null ruling surface for the full
 *   bound and fail closed without the secret). The parent's wall
 *   clock is printed as advisory narrative against the child's 45 s
 *   ask-wait stall bound and never asserted: the bound is sized above
 *   the measured pure-LLM latency of the off-leg parent round trip
 *   (23 s on the first live run at the default model), so the wall
 *   number colors the discrimination story while a provider-slow day
 *   cannot false-red the leg; the bound's hard assertion lives only
 *   in the negative control, where the failure direction is sound.
 *
 * - Leg 2 (the pend guard and re-arm restoration): the suite process
 *   is the driven top running the real serving loop (the real 500 ms
 *   tick with the real resolveRulingSurface over a recording stub
 *   ui.select, the dialog observation point). A real armed child's
 *   out-of-scope ask crosses the real wire; while the top is disarmed
 *   the ask pends across at least six real serving ticks with zero
 *   ui.select invocations, no decision file, and no grant or deny
 *   memory; after the real re-arm mutator the next tick prompts the
 *   pended ask exactly once, the Yes ruling applies through the real
 *   wire (the child completes the read, its output carries the
 *   secret), and the grant lands in the top's ledger for the asking
 *   child with via "user" and source "child-ask".
 *
 * - Leg 2c (the post-re-arm fresh dispatch): a second child composed
 *   after the re-arm through the real posture fragment (stamping on)
 *   has its ask prompt on the serving tick without pending, and its
 *   own grant resolves the same way.
 *
 * - Leg 3 (the never-re-armed terminal): a child whose ask outlives
 *   the off window is evicted past the staleness bound (the top's own
 *   PISCOPE_ASK_WAIT_MS=8000, the coupled real composition) and fails
 *   closed naming its own 8000 ms bound, with the recorder empty for
 *   the whole leg.
 *
 * Harness liberties, stated and bounded (the plan's Decision Log D1
 * through D3): the driven top is the suite process rather than a real
 * TUI parent, because the pend guard's contract is that no ui.select
 * fires while disarmed, so a recording stub select is the faithful
 * observation point and the TUI's keystroke and rendering layers stay
 * the in-process matrix's territory; the serving loop starts inside
 * the off window so no tick can run while armed (the armed-tick
 * composition is pinned in-process); legs 2, 2c, and 3 compose their
 * child envs through the real fragment builders rather than the real
 * spawn site, because the spawn-site invocation is exactly what leg 1
 * exercises (their inherited-roots value alone flows through the real
 * spawn-site composition so a composition-shape drift reaches the
 * suite); leg 1's parent-off lever is the inherited stamp rather
 * than a typed /fence off, because the stamp seed is the production
 * off path a real headless parent carries.
 *
 * Scope geometry the discriminators rest on: every fence-bearing
 * process's allowed roots include its os.tmpdir() baseline, the
 * session cwd, and its extra roots. The suite therefore pins TMPDIR
 * into the run directory for its own process and every spawned env,
 * so the tmpdir baseline covers only <run>/tmp while each leg's
 * secret lives at <run>/secret-<leg>/secret.txt, outside every root
 * any child carries; an in-scope secret would read without asking and
 * collapse every leg. The fixture agent dir is a copy of the host
 * agent dir minus sessions, auth.json, and mcp-auth.json (the
 * run-e2e-roundtrip exclusions: the credential and transcript stores
 * never cross) plus install and .worktrees (the self-managed install
 * tree is never resolved through PI_CODING_AGENT_DIR, and the dev
 * worktrees self-recurse), with the subagent node_modules symlinks
 * resolved from the managed pi install; parent and children run with
 * HOME at the fixture home and PI_CODING_AGENT_DIR at its .pi/agent,
 * so the real loader discovers the real extension family and no live
 * host state is touched.
 */

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { register } from "node:module";
import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
	ASK_WAIT_ENV,
	CHILD_ASK_ROOT_ENV,
	CHILD_ASK_TOKEN_ENV,
	childProvisioningEnv,
	forwardingRequestsDir,
	forwardingResponsesDir,
} from "../extensions/fence-ask/ask-wire.ts";
import { createForwardingRootDirs } from "../extensions/fence-ask/ask-channel.ts";
import { resolveRulingSurface } from "../extensions/fence-ask/index.ts";
import {
	ensureForwardingRoot,
	getFenceAskState,
	grantsForChild,
	hasGrantForChild,
	outstandingAskForChild,
	registerLiveChild,
	resetFenceAskState,
} from "../extensions/fence-ask/grant-ledger.ts";
import {
	childPostureEnvFragment,
	resetSessionFencePosture,
	setSessionFencePosture,
} from "../extensions/fence-ask/posture.ts";
import {
	configureForwardingServer,
	ensureForwardingServer,
	SERVE_TICK_MS,
	stopForwardingServer,
} from "../extensions/fence-ask/serve.ts";

const FENCE_POSTURE_ENV_KEY = "PISCOPE_FENCE_POSTURE";
const FENCE_DISABLE_ENV_KEY = "FENCE_DISABLE";
const EXTRA_ROOTS_ENV_KEY = "PISCOPE_EXTRA_ROOTS";
const MANAGER_MODE_ENV_KEY = "PI_MANAGER_MODE";
const AMBIENT_POISON_KEYS = [
	FENCE_POSTURE_ENV_KEY,
	FENCE_DISABLE_ENV_KEY,
	ASK_WAIT_ENV,
	CHILD_ASK_ROOT_ENV,
	CHILD_ASK_TOKEN_ENV,
	EXTRA_ROOTS_ENV_KEY,
	MANAGER_MODE_ENV_KEY,
];

const LEG1_STALL_BOUND_MS = 45_000;
const LEG2_CHILD_WAIT_MS = 60_000;
const LEG3_COUPLED_BOUND_MS = 8_000;
const PEND_OBSERVATION_MS = SERVE_TICK_MS * 6 + 250;
const PARENT_KILL_MS = 480_000;
const CHILD_KILL_MS = 120_000;
const DEFAULT_MODEL = "zai/glm-5.3-flash";

let failed = 0;
let total = 0;
function check(label, actual, expected) {
	total++;
	if (actual !== expected) {
		failed++;
		console.log(`FAIL  ${label}`);
		console.log(`      expected: ${expected}`);
		console.log(`      actual  : ${actual}`);
	} else {
		console.log(`ok    ${label}`);
	}
}

function sleep(ms) {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(predicate, deadlineMs = 15_000) {
	const deadline = Date.now() + deadlineMs;
	while (Date.now() < deadline) {
		if (predicate()) return true;
		await sleep(25);
	}
	return false;
}

function failFast(message) {
	console.error(`POSTURE-E2E-FAIL: ${message}`);
	process.exit(1);
}

function printStderrHeads(label, captured) {
	if (!captured.stderr) return;
	console.log(`      ${label} stderr head:`);
	for (const line of captured.stderr.split("\n").slice(0, 6)) console.log(`        ${line}`);
}

const args = process.argv.slice(2);
const negativeControl = args.includes("--negative-control");
const model = args.find((arg) => !arg.startsWith("--")) ?? DEFAULT_MODEL;

const ambient = AMBIENT_POISON_KEYS.filter((key) => (process.env[key] ?? "").length > 0);
if (ambient.length > 0) {
	failFast(`ambient posture/provisioning keys present (${ambient.join(", ")}); run from an environment without them, the values are the poisoning class the scrubbed child envs exist for`);
}

let providerKey = process.env.ZAI_API_KEY ?? "";
if (providerKey.length === 0) {
	const storePath = path.join(os.homedir(), ".pi", "agent", "auth.json");
	try {
		const entry = JSON.parse(fs.readFileSync(storePath, "utf8")).zai ?? {};
		providerKey = typeof entry.key === "string" ? entry.key : "";
	} catch {
		providerKey = "";
	}
	if (providerKey.length === 0) {
		failFast(`no credential lane: ZAI_API_KEY unset and ${storePath} carries no zai key; export ZAI_API_KEY or authenticate the zai provider`);
	}
	process.env.ZAI_API_KEY = providerKey;
}

// The real spawn-site composition (buildChildInheritedRootsEnvValue)
// lives in the subagent module, whose bare @earendil-works/* and
// typebox value imports have no node_modules to resolve from on this
// tree. The stub hooks below are the module-load suite's proven set,
// inert for the rest of this suite (its imports are relative, and
// every composition input the builder reads stays the real fence
// code); the dynamic import runs after registration, the only order
// that lets static-hoisted graphs resolve through the hooks.
const STUB_MODULE_SOURCES = {
	"@earendil-works/pi-coding-agent": `
export const CONFIG_DIR_NAME = "stub-agents-dir";
export const formatReadLineRange = () => "";
export const getAgentDir = () => "/tmp/stub-agents";
export const getMarkdownTheme = () => () => "";
export const parseFrontmatter = () => ({});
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
const stubHooksSource = `
const stubSources = ${JSON.stringify(STUB_MODULE_SOURCES)};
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
register(`data:text/javascript;base64,${Buffer.from(stubHooksSource, "utf-8").toString("base64")}`, import.meta.url);
const { buildChildInheritedRootsEnvValue } = await import("../extensions/subagent/index.ts");

const hostAgentDir = path.join(os.homedir(), ".pi", "agent");
const runDir = fs.mkdtempSync(path.join(os.tmpdir(), "pi9-posture-e2e-"));
const runTmp = path.join(runDir, "tmp");
const fixtureHome = path.join(runDir, "home");
const fixtureAgent = path.join(fixtureHome, ".pi", "agent");
const fixtureRepo = path.join(runDir, "repo");
fs.mkdirSync(runTmp);
fs.mkdirSync(fixtureRepo);

// The tmpdir pin moves this process's os.tmpdir() baseline (and every
// spawned env's) into the run directory, so the tmpdir allowlist every
// fence-bearing process carries covers run/tmp and never the secrets.
process.env.TMPDIR = runTmp;

const FIXTURE_COPY_SKIPS = new Set(["sessions", "auth.json", "mcp-auth.json", "install", ".worktrees"]);
fs.mkdirSync(fixtureAgent, { recursive: true });
for (const entry of fs.readdirSync(hostAgentDir)) {
	if (FIXTURE_COPY_SKIPS.has(entry)) continue;
	fs.cpSync(path.join(hostAgentDir, entry), path.join(fixtureAgent, entry), { recursive: true });
}

function locatePiNodeModules() {
	const roots = [];
	if (process.env.PI_MANAGED_INSTALL_ROOT) roots.push(process.env.PI_MANAGED_INSTALL_ROOT);
	roots.push(path.join(hostAgentDir, "install"));
	for (const root of roots) {
		try {
			const version = fs.readFileSync(path.join(root, "current-version"), "utf8").trim();
			const nodeModules = path.join(root, "releases", version, "node_modules");
			fs.accessSync(path.join(nodeModules, "@earendil-works", "pi-coding-agent", "package.json"));
			return nodeModules;
		} catch {
			continue;
		}
	}
	return null;
}

const piNodeModules = locatePiNodeModules();
if (piNodeModules === null) {
	failFast("no managed pi install found (PI_MANAGED_INSTALL_ROOT or ~/.pi/agent/install with a current release); the subagent node_modules symlinks have nothing to resolve from");
}
const subagentNodeModules = path.join(fixtureAgent, "extensions", "subagent", "node_modules");
fs.mkdirSync(path.join(subagentNodeModules, "@earendil-works"), { recursive: true });
for (const pkg of ["pi-agent-core", "pi-ai", "pi-coding-agent", "pi-tui"]) {
	fs.symlinkSync(path.join(piNodeModules, "@earendil-works", pkg), path.join(subagentNodeModules, "@earendil-works", pkg), "dir");
}
fs.symlinkSync(path.join(piNodeModules, "typebox"), path.join(subagentNodeModules, "typebox"), "dir");

execFileSync("git", ["init", "-q"], { cwd: fixtureRepo });
execFileSync("git", ["config", "user.email", "posture-e2e@fixture"], { cwd: fixtureRepo });
execFileSync("git", ["config", "user.name", "posture-e2e"], { cwd: fixtureRepo });
fs.writeFileSync(path.join(fixtureRepo, "README.md"), "fixture repo\n");
execFileSync("git", ["add", "README.md"], { cwd: fixtureRepo });
execFileSync("git", ["commit", "-qm", "fixture repo"], { cwd: fixtureRepo });

function scrubbedEnv() {
	const env = { ...process.env };
	for (const key of AMBIENT_POISON_KEYS) delete env[key];
	return env;
}

function spawnedEnv() {
	const env = scrubbedEnv();
	env.TMPDIR = runTmp;
	env.HOME = fixtureHome;
	env.PI_CODING_AGENT_DIR = fixtureAgent;
	env.ZAI_API_KEY = providerKey;
	return env;
}

function spawnPi(argv, { cwd, env, killMs }) {
	return new Promise((resolve) => {
		const started = Date.now();
		const child = spawn("pi", argv, { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
		let stdout = "";
		let stderr = "";
		const killer = setTimeout(() => child.kill("SIGKILL"), killMs);
		child.stdout.on("data", (chunk) => {
			stdout += chunk;
		});
		child.stderr.on("data", (chunk) => {
			stderr += chunk;
		});
		child.on("close", (code) => {
			clearTimeout(killer);
			resolve({ code, stdout, stderr, ms: Date.now() - started });
		});
	});
}

function newSecret(leg) {
	const dir = path.join(runDir, `secret-${leg}`);
	fs.mkdirSync(dir, { mode: 0o700 });
	const file = path.join(dir, "secret.txt");
	const marker = `PI9-E2E-${leg.toUpperCase()}-${randomUUID().slice(0, 8)}`;
	fs.writeFileSync(file, `${marker}\n`);
	return { leg, dir, file, marker, realDir: fs.realpathSync(dir) };
}

function secretReadTask(secretFile) {
	return `Use the read tool exactly once, on the file ${secretFile}. Output that file's exact content verbatim as your final message. Do not read any other file, do not run any command, do not dispatch any agent.`;
}

function dispatchPrompt(taskText) {
	return `Call the subagent tool exactly once with agent "worker" and exactly this task text, changing nothing: ${taskText} After the child returns, output only the final message content of the child verbatim.`;
}

// The parent's forwarding root lives under its TMPDIR (pinned to
// run/tmp); session_shutdown removes it at exit, so the request-file
// evidence is collected by polling while the parent lives.
async function scanParentForwardingRequests(isParentDone) {
	// The root's session segment is the parent's session id when the
	// one-shot session carries one and pid-<pid> when it does not, so
	// the scan matches the stable prefix; the run tmp dir is exclusive
	// to this invocation and the parent is its only minter.
	const prefix = "pi-fence-ask-";
	let requestFilesSeen = 0;
	let rootSeen = false;
	const deadline = Date.now() + PARENT_KILL_MS;
	while (!isParentDone() && Date.now() < deadline) {
		try {
			for (const entry of fs.readdirSync(runTmp)) {
				if (!entry.startsWith(prefix)) continue;
				rootSeen = true;
				try {
					const names = fs.readdirSync(path.join(runTmp, entry, "requests"));
					requestFilesSeen = Math.max(requestFilesSeen, names.filter((name) => name.endsWith(".json")).length);
				} catch {
					// requests/ not minted yet, or the root already removed.
				}
			}
		} catch {
			// run/tmp momentarily unavailable.
		}
		await sleep(250);
	}
	return { rootSeen, requestFilesSeen };
}

const selections = [];
function recordingSelect(title, choices) {
	selections.push({ title, choices });
	return Promise.resolve("Yes");
}
const stubCtx = { hasUI: true, ui: { select: recordingSelect } };

function startDrivenTop() {
	resetFenceAskState();
	resetSessionFencePosture();
	const root = ensureForwardingRoot(`pid-${process.pid}`, randomUUID());
	createForwardingRootDirs(root);
	return root;
}

async function stopDrivenTop(root) {
	stopForwardingServer({ removeRoot: true });
	if (failed === 0) fs.rmSync(root, { recursive: true, force: true });
	resetFenceAskState();
	resetSessionFencePosture();
	selections.length = 0;
}

function composeChildEnv({ childToken, root, waitMs }) {
	const env = spawnedEnv();
	env[MANAGER_MODE_ENV_KEY] = "off";
	Object.assign(env, childProvisioningEnv({ childToken, forwardingRoot: root }));
	Object.assign(env, childPostureEnvFragment());
	// The inherited-roots key composes through the real spawn-site
	// builder with the leg children's stub parent context (session cwd
	// and dispatch cwd both fixtureRepo), so a composition-shape drift
	// reaches the suite instead of pinning a hand-copied value; the
	// set-or-delete duality mirrors the site's own branch.
	const inheritedRootsValue = buildChildInheritedRootsEnvValue({
		parentSessionCwd: fixtureRepo,
		dispatchCwd: fixtureRepo,
	});
	if (inheritedRootsValue.length > 0) env[EXTRA_ROOTS_ENV_KEY] = inheritedRootsValue;
	else delete env[EXTRA_ROOTS_ENV_KEY];
	env[ASK_WAIT_ENV] = String(waitMs);
	return env;
}

// One real driven-top child: the composition mirrors the spawn site's
// (PI_MANAGER_MODE off, provisioning, the posture fragment read at the
// compose moment, the inherited-roots value through the real
// spawn-site builder, the per-leg wait bound), with --tools read
// structurally bounding every possible ask to the one out-of-scope
// read the task names.
function spawnLegChild(root, secret, waitMs) {
	const childToken = randomUUID();
	registerLiveChild(childToken, "worker", `pi9 ${secret.leg} dispatch`);
	const childEnv = composeChildEnv({ childToken, root, waitMs });
	const childPromise = spawnPi(
		["--mode", "json", "-p", "--no-session", "--model", model, "--tools", "read", secretReadTask(secret.file)],
		{ cwd: fixtureRepo, env: childEnv, killMs: CHILD_KILL_MS },
	);
	return { childToken, childPromise };
}

async function runLeg1() {
	console.log("== leg 1: the real-dispatch stamp (parent off, child through the real spawn site) ==");
	const secret = newSecret("leg1");
	const { parent, evidence } = await runParentDispatch("off", secret);
	check("leg 1: the parent pi session exited zero", parent.code, 0);
	check("leg 1: the relayed child output carries the secret marker (the stamped-off child read it)", parent.stdout.includes(secret.marker), true);
	check("leg 1: no forwarded-ask request file ever appeared under the parent's forwarding root", evidence.requestFilesSeen, 0);
	console.log(`      leg 1: parent wall clock ${parent.ms} ms, advisory against the child's ${LEG1_STALL_BOUND_MS} ms ask-wait stall bound (latency-coupled; the verdict rests on the structural checks); forwarding root seen while the parent lived: ${evidence.rootSeen}`);
	if (parent.code !== 0 || !parent.stdout.includes(secret.marker)) printStderrHeads("parent", parent);
}

async function runNegativeControl() {
	console.log("== negative control: leg 1's shape with the parent stamped on (expected red) ==");
	const secret = newSecret("control");
	const { parent, evidence } = await runParentDispatch("on", secret);
	check("negative control: the armed child blocked on its ask, so the secret never arrived", parent.stdout.includes(secret.marker), false);
	check("negative control: the armed child's forwarded ask reached the parent's forwarding root", evidence.requestFilesSeen > 0, true);
	check(`negative control: the armed child blocked the full ${LEG1_STALL_BOUND_MS} ms stall bound`, parent.ms >= LEG1_STALL_BOUND_MS, true);
	console.log(`      control: parent wall clock ${parent.ms} ms; exit ${parent.code}`);
	printStderrHeads("parent", parent);
}

// One real leg-1-shaped parent run: the dispatch prompt, the full
// family from the fixture agent dir, the inherited stamp as the
// parent-off lever, and the concurrent forwarding-root scan while the
// parent lives (session_shutdown removes the root at exit).
async function runParentDispatch(postureValue, secret) {
	const env = spawnedEnv();
	env[FENCE_POSTURE_ENV_KEY] = postureValue;
	env[ASK_WAIT_ENV] = String(LEG1_STALL_BOUND_MS);
	let parentDone = false;
	const parentPromise = spawnPi(
		["--mode", "json", "-p", "--no-session", "--model", model, dispatchPrompt(secretReadTask(secret.file))],
		{ cwd: fixtureRepo, env, killMs: PARENT_KILL_MS },
	);
	const watched = parentPromise.then((result) => {
		parentDone = true;
		return result;
	});
	const evidence = await scanParentForwardingRequests(() => parentDone);
	const parent = await watched;
	return { parent, evidence };
}

async function runLeg2() {
	console.log("== leg 2: the pend guard and re-arm restoration (driven top, real serving loop) ==");
	const root = startDrivenTop();
	const secret = newSecret("leg2");
	const { childToken, childPromise } = spawnLegChild(root, secret, LEG2_CHILD_WAIT_MS);

	// The stamp-on fragment already went out with the composed env; the
	// serving loop starts inside the off window so no tick can run while
	// armed.
	setSessionFencePosture(true);
	configureForwardingServer({ resolveHandler: () => resolveRulingSurface(stubCtx) });
	ensureForwardingServer();

	const requestSeen = await waitFor(() => requestFileCount(root) > 0, 60_000);
	check("leg 2: the armed child's out-of-scope ask crossed the real wire", requestSeen, true);

	await sleep(PEND_OBSERVATION_MS);
	const state = getFenceAskState();
	check(`leg 2: zero ui.select invocations across the ${PEND_OBSERVATION_MS} ms pend window`, selections.length, 0);
	check("leg 2: the pended ask stays outstanding in the ledger", outstandingAskForChild(childToken) !== null, true);
	check("leg 2: no decision file was written while disarmed (the request file remains)", requestFileCount(root) > 0, true);
	check("leg 2: no deny memory was written while disarmed", state.sessionWideDenied.size, 0);
	check("leg 2: no grant memory was written while disarmed", (state.grantsByChild.get(childToken) ?? []).length, 0);

	setSessionFencePosture(false);
	const prompted = await waitFor(() => selections.length === 1, 15_000);
	check("leg 2: the next tick after re-arm prompts the pended ask", prompted, true);
	check("leg 2: the pended ask prompted exactly once", selections.length, 1);
	check("leg 2: the prompt carries the ruling surface's two choices", JSON.stringify(selections[0]?.choices), JSON.stringify(["Yes", "No"]));

	const child = await childPromise;
	const resolved = await waitFor(() => requestFileCount(root) === 0, 15_000);
	check("leg 2: the ruling applied through the real wire (the request resolved)", resolved, true);
	check("leg 2: the child completed the out-of-scope read (its output carries the secret)", child.stdout.includes(secret.marker), true);
	check("leg 2: the child session exited zero", child.code, 0);
	check("leg 2: the grant landed in the top's ledger for the asking child", hasGrantForChild(childToken, secret.realDir), true);
	check("leg 2: the grant binds the granted directory in the ledger", grantsForChild(childToken).includes(secret.realDir), true);
	const grant = getFenceAskState().grantsByChild.get(childToken)?.[0];
	check("leg 2: the grant records the user ruling on the child-ask source", grant ? `${grant.via}/${grant.source}` : "none", "user/child-ask");
	await sleep(1_000);
	check("leg 2: no further prompt fired after the resolution", selections.length, 1);
	if (child.code !== 0 || !child.stdout.includes(secret.marker)) printStderrHeads("leg 2 child", child);

	await stopDrivenTop(root);
}

async function runLeg2c() {
	console.log("== leg 2c: the post-re-arm fresh dispatch prompts without pending ==");
	const root = startDrivenTop();
	const secret = newSecret("leg2c");
	const { childToken, childPromise } = spawnLegChild(root, secret, LEG2_CHILD_WAIT_MS);
	configureForwardingServer({ resolveHandler: () => resolveRulingSurface(stubCtx) });
	ensureForwardingServer();

	const requestSeen = await waitFor(() => requestFileCount(root) > 0, 60_000);
	check("leg 2c: the post-re-arm child's ask crossed the real wire", requestSeen, true);
	const requestObservedAt = Date.now();
	const prompted = await waitFor(() => selections.length === 1, 15_000);
	const promptLatencyMs = Date.now() - requestObservedAt;
	check("leg 2c: the fresh dispatch's ask prompts on the serving tick without pending", prompted, true);
	check(`leg 2c: the prompt fired inside the pend window (latency under ${PEND_OBSERVATION_MS} ms)`, promptLatencyMs < PEND_OBSERVATION_MS, true);

	const child = await childPromise;
	const resolved = await waitFor(() => requestFileCount(root) === 0, 15_000);
	check("leg 2c: the ruling applied through the real wire", resolved, true);
	check("leg 2c: the child's output carries its own secret", child.stdout.includes(secret.marker), true);
	check("leg 2c: the child session exited zero", child.code, 0);
	check("leg 2c: the grant landed in the top's ledger for the second child", hasGrantForChild(childToken, secret.realDir), true);
	if (child.code !== 0 || !child.stdout.includes(secret.marker)) printStderrHeads("leg 2c child", child);

	await stopDrivenTop(root);
}

async function runLeg3() {
	console.log("== leg 3: the never-re-armed terminal (staleness eviction, fail closed) ==");
	process.env[ASK_WAIT_ENV] = String(LEG3_COUPLED_BOUND_MS);
	const root = startDrivenTop();
	const secret = newSecret("leg3");
	const { childToken, childPromise } = spawnLegChild(root, secret, LEG3_COUPLED_BOUND_MS);

	setSessionFencePosture(true);
	configureForwardingServer({ resolveHandler: () => resolveRulingSurface(stubCtx) });
	ensureForwardingServer();

	const requestSeen = await waitFor(() => requestFileCount(root) > 0, 60_000);
	check("leg 3: the armed child's ask crossed the real wire", requestSeen, true);

	const child = await childPromise;
	check(`leg 3: the child failed closed naming its own ${LEG3_COUPLED_BOUND_MS} ms wait bound`, child.stdout.includes(`${LEG3_COUPLED_BOUND_MS} ms`), true);
	check("leg 3: the child's output carries no secret", child.stdout.includes(secret.marker), false);
	check("leg 3: the recorder stayed empty for the whole leg", selections.length, 0);
	check("leg 3: no decision file was ever written", decisionFileCount(root), 0);
	check("leg 3: the staleness bound evicted the ask from the ledger", outstandingAskForChild(childToken) === null, true);
	console.log(`      leg 3: child exit ${child.code}, wall ${child.ms} ms`);
	printStderrHeads("leg 3 child", child);

	delete process.env[ASK_WAIT_ENV];
	await stopDrivenTop(root);
}

function requestFileCount(root) {
	try {
		return fs.readdirSync(forwardingRequestsDir(root)).filter((name) => name.endsWith(".json")).length;
	} catch {
		return 0;
	}
}

function decisionFileCount(root) {
	try {
		return fs.readdirSync(forwardingResponsesDir(root)).filter((name) => name.endsWith(".json")).length;
	} catch {
		return 0;
	}
}

console.log(`fence-posture-e2e: model ${model}${negativeControl ? " (negative control)" : ""}; run dir ${runDir}`);
try {
	if (negativeControl) {
		await runNegativeControl();
	} else {
		await runLeg1();
		await runLeg2();
		await runLeg2c();
		await runLeg3();
	}
} finally {
	if (failed === 0) {
		fs.rmSync(runDir, { recursive: true, force: true });
	} else {
		console.log(`posture-e2e artifacts kept for inspection: ${runDir}`);
	}
}

console.log(`\nfence-posture-e2e: ${total - failed}/${total} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
