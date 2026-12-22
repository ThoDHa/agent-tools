#!/usr/bin/env node
/**
 * Suite for the gated ask log module: extensions/fence-ask/ask-log.ts
 * (the contract slice EXT-70-1; the two hooks of EXT-70-2 and
 * EXT-70-3 code against this surface). Plain node, no framework:
 *
 *   node tests/fence-ask-log.test.mjs
 *
 * The pins cover the module's whole contract: the FENCE_ASK_LOG gate
 * (default off with zero I/O and no file, non-empty enables, empty
 * stays off, read per entry so a mid-suite flip takes effect on the
 * next entry, and the gate value itself never appears in an entry),
 * the default path resolution (the explicit parent hop landing at
 * extensions/ depth, never inside the whitelisted fence-ask/
 * directory, plus the pin seam), the one-line JSON entry serializer
 * (required fields, per-field caps at the wire bounds, cwd on
 * parent-own entries only, optional-field omission, the sessionGrant
 * omitted-versus-null distinction, role parent/middle
 * from the provisioning env, and the never-logged redaction of the
 * child spawn token and the forwarding root path plus the
 * caller-supplied redact list for the parent-side secrets, both
 * sweeps deriving each secret's JSON-escaped spelling from
 * JSON.stringify itself so control characters are covered too), the 0600 create
 * mode and in-order whole-line appends, the best-effort size-bounded
 * rotation (the exact unlink/rename chain including a first rotation
 * over absent siblings, the total footprint bound at the semantic
 * keep-plus-one cap, and the failure discrimination: an ENOENT stays
 * silent as the expected absent-sibling case while any other step
 * failure warns once per rotation attempt), the fail-safe posture (a throwing io seam warns
 * without throwing and the caller's flow is unchanged), and the
 * cross-process append guarantee (two real node subprocesses appending
 * through the real module to one shared file; every line parses and
 * the counts match).
 */

import * as path from "node:path";
import * as fs from "node:fs";
import * as os from "node:os";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";

import {
	ASK_LOG_FILE_NAME,
	FENCE_ASK_LOG_ENV,
	LOG_MAX_BYTES,
	LOG_ROTATION_KEEP,
	askLogGateEnabled,
	askLogPath,
	logAskEvent,
	pinAskLogPath,
	resetAskLogPath,
	serializeAskLogEntry,
} from "../extensions/fence-ask/ask-log.ts";
import { CHILD_ASK_ROOT_ENV, CHILD_ASK_TOKEN_ENV } from "../extensions/fence-ask/ask-wire.ts";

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

function checkDeep(label, actual, expected) {
	total++;
	if (JSON.stringify(actual) !== JSON.stringify(expected)) {
		failed++;
		console.log(`FAIL  ${label}`);
		console.log(`      expected: ${JSON.stringify(expected)}`);
		console.log(`      actual  : ${JSON.stringify(actual)}`);
	}
}

const repoRoot = path.resolve(import.meta.dirname, "..");

// Run `body` with the gate env set to `gateValue` (undefined removes
// the key) and the log path pinned to a fresh hermetic fixture file;
// both the env and the pin restore afterwards and the fixture goes.
async function withGateFixture(gateValue, body) {
	const savedGate = process.env[FENCE_ASK_LOG_ENV];
	const fixtureDir = fs.mkdtempSync(path.join(os.tmpdir(), "fence-ask-log-suite-"));
	const fixturePath = path.join(fixtureDir, ASK_LOG_FILE_NAME);
	pinAskLogPath(fixturePath);
	if (gateValue === undefined) delete process.env[FENCE_ASK_LOG_ENV];
	else process.env[FENCE_ASK_LOG_ENV] = gateValue;
	try {
		await body(fixturePath);
	} finally {
		if (savedGate === undefined) delete process.env[FENCE_ASK_LOG_ENV];
		else process.env[FENCE_ASK_LOG_ENV] = savedGate;
		resetAskLogPath();
		fs.rmSync(fixtureDir, { recursive: true, force: true });
	}
}

// Run `body` with the child provisioning env keys set (root/token) or
// removed, restoring both keys afterwards.
function withProvisioning(root, token, body) {
	const savedRoot = process.env[CHILD_ASK_ROOT_ENV];
	const savedToken = process.env[CHILD_ASK_TOKEN_ENV];
	if (root === undefined) delete process.env[CHILD_ASK_ROOT_ENV];
	else process.env[CHILD_ASK_ROOT_ENV] = root;
	if (token === undefined) delete process.env[CHILD_ASK_TOKEN_ENV];
	else process.env[CHILD_ASK_TOKEN_ENV] = token;
	try {
		body();
	} finally {
		if (savedRoot === undefined) delete process.env[CHILD_ASK_ROOT_ENV];
		else process.env[CHILD_ASK_ROOT_ENV] = savedRoot;
		if (savedToken === undefined) delete process.env[CHILD_ASK_TOKEN_ENV];
		else process.env[CHILD_ASK_TOKEN_ENV] = savedToken;
	}
}

// Capture console.warn output while `body` runs, returning the lines.
function capturingWarn(body) {
	const warnings = [];
	const original = console.warn;
	console.warn = (...parts) => warnings.push(parts.join(" "));
	try {
		body();
	} finally {
		console.warn = original;
	}
	return warnings;
}

// An io seam that records every operation in order and delegates to
// the real fs implementations, so a rotation chain pins its exact
// operation sequence while still touching the fixture. Each record
// lands before the real call, so attempts on absent siblings (whose
// real call throws and is swallowed best-effort by the rotation) are
// recorded too.
function recordingIo() {
	const ops = [];
	return {
		ops,
		io: {
			append: (filePath, text) => {
				ops.push(`append:${path.basename(filePath)}`);
				fs.appendFileSync(filePath, text, { mode: 0o600 });
			},
			stat: (filePath) => {
				ops.push(`stat:${path.basename(filePath)}`);
				try {
					return { size: fs.statSync(filePath).size };
				} catch {
					return null;
				}
			},
			rename: (fromPath, toPath) => {
				ops.push(`rename:${path.basename(fromPath)}->${path.basename(toPath)}`);
				fs.renameSync(fromPath, toPath);
			},
			unlink: (filePath) => {
				ops.push(`unlink:${path.basename(filePath)}`);
				fs.unlinkSync(filePath);
			},
		},
	};
}

// The one-entry-per-call parent-own fixture entry with fixed-width
// evidence, so every serialized line carries the same byte length and
// rotation timing stays deterministic.
function sizedEntry(index) {
	return {
		surface: "parent-own",
		kind: "ask-ruled",
		tool: "read",
		directory: "/opt/probe",
		cwd: "/home/session",
		evidence: `entry ${String(index).padStart(3, "0")}`,
		ruling: { decision: "grant", via: "user", choice: "Yes" },
	};
}

function readLines(filePath) {
	return fs.readFileSync(filePath, "utf-8").split("\n").filter((line) => line.length > 0);
}

// --- gate: default off, non-empty on, empty off, read per entry ------

check("the gate predicate is off with the variable unset", askLogGateEnabled({}), false);
check("the gate predicate is on with a non-empty value", askLogGateEnabled({ [FENCE_ASK_LOG_ENV]: "1" }), true);
check("the gate predicate is off with an empty value", askLogGateEnabled({ [FENCE_ASK_LOG_ENV]: "" }), false);
check("the gate constant names the FENCE_ASK_LOG variable", FENCE_ASK_LOG_ENV, "FENCE_ASK_LOG");

await withGateFixture(undefined, async (fixturePath) => {
	const calls = { append: 0, stat: 0 };
	logAskEvent(sizedEntry(0), {
		io: {
			append: () => {
				calls.append++;
			},
			stat: () => {
				calls.stat++;
				return null;
			},
		},
	});
	check("the gate off performs no append calls", calls.append, 0);
	check("the gate off performs no stat calls", calls.stat, 0);
	check("the gate off creates no file", fs.existsSync(fixturePath), false);
});

await withGateFixture("1", async (fixturePath) => {
	logAskEvent(sizedEntry(0));
	logAskEvent(sizedEntry(1));
	check("the gate on writes one line per entry", readLines(fixturePath).length, 2);
	check("the gate on lands parseable JSON lines", typeof JSON.parse(readLines(fixturePath)[0]).ts, "string");
});

await withGateFixture("", async (fixturePath) => {
	logAskEvent(sizedEntry(0));
	check("an empty gate value stays off", fs.existsSync(fixturePath), false);
});

await withGateFixture("audit", async (fixturePath) => {
	logAskEvent(sizedEntry(0));
	check("the enabled gate wrote the first entry", readLines(fixturePath).length, 1);
	delete process.env[FENCE_ASK_LOG_ENV];
	logAskEvent(sizedEntry(1));
	check("the gate is read per entry: the flip off changes the next entry", readLines(fixturePath).length, 1);
	process.env[FENCE_ASK_LOG_ENV] = "audit";
	logAskEvent(sizedEntry(2));
	check("the gate is read per entry: the flip on resumes logging", readLines(fixturePath).length, 2);
});

// --- default path: the explicit parent hop ---------------------------

check(
	"the default path resolves to extensions/workspace-fence.asks.jsonl beside the overlay",
	askLogPath(),
	path.join(repoRoot, "extensions", ASK_LOG_FILE_NAME),
);
check(
	"the default path never resolves inside the whitelisted fence-ask directory",
	askLogPath().includes("fence-ask"),
	false,
);
check("the default file name is the asks log", ASK_LOG_FILE_NAME, "workspace-fence.asks.jsonl");

{
	const probeDir = fs.mkdtempSync(path.join(os.tmpdir(), "fence-ask-log-suite-"));
	try {
		const probePath = path.join(probeDir, "pinned.asks.jsonl");
		pinAskLogPath(probePath);
		check("a pinned path is honored verbatim", askLogPath(), probePath);
		resetAskLogPath();
		check("reset restores the default parent-hop path", askLogPath(), path.join(repoRoot, "extensions", ASK_LOG_FILE_NAME));
	} finally {
		resetAskLogPath();
		fs.rmSync(probeDir, { recursive: true, force: true });
	}
}

// --- entry contract: fields, caps, omission, role, never-logged ------

withProvisioning(undefined, undefined, () => {
	const line = serializeAskLogEntry({
		surface: "parent-own",
		kind: "ask-ruled",
		tool: "write",
		directory: "/opt/target",
		cwd: "/home/asking",
		evidence: "the ask title text",
		command: "ls . && cat /etc/passwd",
		ruling: { decision: "grant", via: "user", choice: "Yes, always" },
		effects: { sessionGrant: "/opt/target", overlayPersisted: true },
	});
	const parsed = JSON.parse(line);
	check("the entry's ts is ISO 8601", Number.isFinite(Date.parse(parsed.ts)) && parsed.ts.endsWith("Z"), true);
	check("the entry's pid is the writing process", parsed.pid, process.pid);
	check("the entry's role is parent without provisioning", parsed.role, "parent");
	check("the entry carries the surface", parsed.surface, "parent-own");
	check("the entry carries the kind", parsed.kind, "ask-ruled");
	check("the entry carries the tool", parsed.tool, "write");
	check("the entry carries the directory", parsed.directory, "/opt/target");
	check("a parent-own entry carries the cwd", parsed.cwd, "/home/asking");
	check("the entry carries the evidence", parsed.evidence, "the ask title text");
	check("the entry carries the full command as the audit field", parsed.command, "ls . && cat /etc/passwd");
	checkDeep("the entry carries the ruling", parsed.ruling, { decision: "grant", via: "user", choice: "Yes, always" });
	checkDeep("the entry carries the effects", parsed.effects, { sessionGrant: "/opt/target", overlayPersisted: true });
	check("the line carries no trailing newline (the append adds it)", line.endsWith("\n"), false);
});

withProvisioning(undefined, undefined, () => {
	const servingParsed = JSON.parse(
		serializeAskLogEntry({
			surface: "serving",
			kind: "ask-auto",
			tool: "read",
			directory: "/opt/served",
			cwd: "/should/not/serialize",
			evidence: "served ask",
		}),
	);
	check("a serving entry omits the cwd field even when handed one", "cwd" in servingParsed, false);
});

withProvisioning(undefined, undefined, () => {
	const sparseParsed = JSON.parse(serializeAskLogEntry({ surface: "serving", kind: "ask-dropped" }));
	check("an absent optional tool field is omitted, not nulled", "tool" in sparseParsed, false);
	check("an absent optional directory field is omitted", "directory" in sparseParsed, false);
	check("an absent evidence field is omitted", "evidence" in sparseParsed, false);
	check("an absent command field is omitted", "command" in sparseParsed, false);
	check("an absent provenance is omitted", "provenance" in sparseParsed, false);
	check("an absent ruling is omitted", "ruling" in sparseParsed, false);
	check("an absent effects is omitted", "effects" in sparseParsed, false);
});

withProvisioning(undefined, undefined, () => {
	const capped = JSON.parse(
		serializeAskLogEntry({
			surface: "parent-own",
			kind: "ask-ruled",
			tool: "x".repeat(200),
			directory: `/${"d".repeat(5000)}`,
			cwd: `/${"c".repeat(5000)}`,
			evidence: "e".repeat(5000),
			command: "c".repeat(5000),
		}),
	);
	check("the tool caps at the wire's tool bound (128)", capped.tool.length, 128);
	check("the directory caps at the wire path bound (4096)", capped.directory.length, 4096);
	check("the cwd caps at the same path bound (4096)", capped.cwd.length, 4096);
	check("the evidence caps at the wire reason bound (4096)", capped.evidence.length, 4096);
	check("the command caps at the wire reason bound (4096)", capped.command.length, 4096);
});

withProvisioning(undefined, undefined, () => {
	const provenance = JSON.parse(
		serializeAskLogEntry({
			surface: "serving",
			kind: "ask-ruled",
			provenance: {
				agentName: "a".repeat(300),
				dispatchLabel: "l".repeat(300),
				directory: `/${"p".repeat(5000)}`,
			},
		}),
	).provenance;
	check("the provenance agentName caps at the wire identity bound (256)", provenance.agentName.length, 256);
	check("the provenance dispatchLabel caps at the identity bound (256)", provenance.dispatchLabel.length, 256);
	check("the provenance directory caps at the path bound (4096)", provenance.directory.length, 4096);
});

withProvisioning(undefined, undefined, () => {
	const ruling = JSON.parse(
		serializeAskLogEntry({
			surface: "parent-own",
			kind: "ask-ruled",
			ruling: { decision: "deny", via: "v".repeat(300), reason: "r".repeat(5000), choice: "c".repeat(300) },
		}),
	).ruling;
	check("the ruling via caps at the short-display bound (128)", ruling.via.length, 128);
	check("the ruling reason caps at the reason bound (4096)", ruling.reason.length, 4096);
	check("the ruling choice caps at the short-display bound (128)", ruling.choice.length, 128);
});

withProvisioning(undefined, undefined, () => {
	const effects = JSON.parse(
		serializeAskLogEntry({
			surface: "parent-own",
			kind: "ask-ruled",
			effects: { sessionGrant: `/${"g".repeat(5000)}`, overlayWarning: "w".repeat(5000) },
		}),
	).effects;
	check("the effects sessionGrant caps at the path bound (4096)", effects.sessionGrant.length, 4096);
	check("the effects overlayWarning caps at the reason bound (4096)", effects.overlayWarning.length, 4096);
});

withProvisioning(undefined, undefined, () => {
	const absentGrant = JSON.parse(
		serializeAskLogEntry({ surface: "serving", kind: "ask-ruled", effects: { overlayPersisted: true } }),
	).effects;
	check("an absent sessionGrant serializes as the key omitted, not nulled", "sessionGrant" in absentGrant, false);
	const nullGrant = JSON.parse(
		serializeAskLogEntry({
			surface: "serving",
			kind: "ask-ruled",
			effects: { sessionGrant: null, overlayPersisted: true },
		}),
	).effects;
	check("a null sessionGrant keeps the key", "sessionGrant" in nullGrant, true);
	check("a null sessionGrant serializes as the value null (the unusable-candidate marker)", nullGrant.sessionGrant, null);
});

withProvisioning("/tmp/valid-forwarding-root", "token-uuid-value", () => {
	const middleLine = serializeAskLogEntry({ surface: "serving", kind: "ask-ruled" });
	check("the role stamps middle under valid provisioning env", JSON.parse(middleLine).role, "middle");
});

withProvisioning("not/absolute", "", () => {
	const invalidLine = serializeAskLogEntry({ surface: "serving", kind: "ask-ruled" });
	check("the role stamps parent when the provisioning env is invalid", JSON.parse(invalidLine).role, "parent");
});

withProvisioning("/tmp/valid-forwarding-root", "secret-child-token", () => {
	const leakingLine = serializeAskLogEntry({
		surface: "serving",
		kind: "ask-ruled",
		evidence: "the child tried secret-child-token from /tmp/valid-forwarding-root",
	});
	check("the child spawn token never appears in a serialized entry", leakingLine.includes("secret-child-token"), false);
	check("the forwarding root path never appears in a serialized entry", leakingLine.includes("/tmp/valid-forwarding-root"), false);
	checkContains("the redaction marker stands where the token rode in", leakingLine, "[redacted]");
});

withProvisioning(undefined, undefined, () => {
	const savedGate = process.env[FENCE_ASK_LOG_ENV];
	process.env[FENCE_ASK_LOG_ENV] = "gate-value-that-must-never-log";
	try {
		const gateValueLine = serializeAskLogEntry({ surface: "parent-own", kind: "ask-ruled", evidence: "plain" });
		check("the gate value itself never appears in an entry", gateValueLine.includes("gate-value-that-must-never-log"), false);
	} finally {
		if (savedGate === undefined) delete process.env[FENCE_ASK_LOG_ENV];
		else process.env[FENCE_ASK_LOG_ENV] = savedGate;
	}
});

// --- caller redact list: the parent-role never-logged secrets --------

withProvisioning(undefined, undefined, () => {
	const parentLine = serializeAskLogEntry(
		{
			surface: "serving",
			kind: "ask-ruled",
			evidence: "the child asks with parent-side-token-7f3 from /tmp/parent-served-root",
		},
		process.env,
		["parent-side-token-7f3", "/tmp/parent-served-root"],
	);
	check("the parent role with a caller redact list strips the known token", parentLine.includes("parent-side-token-7f3"), false);
	check("the caller redact list strips the known served root", parentLine.includes("/tmp/parent-served-root"), false);
	checkContains("the redaction marker stands where the caller secret rode in", parentLine, "[redacted]");
	check(
		"the caller redact list also sweeps a secret's JSON-escaped spelling",
		serializeAskLogEntry(
			{ surface: "serving", kind: "ask-ruled", evidence: 'carries qu"ote-secret inside' },
			process.env,
			['qu"ote-secret'],
		).includes('qu\\"ote-secret'),
		false,
	);
});

// Control characters serialize under JSON escape spellings (a tab
// becomes the two characters backslash and t), so the sweep derives
// each secret's escaped spelling from JSON.stringify itself; pins for
// both sweeps cover a secret carrying a control character.
withProvisioning("/tmp/valid-forwarding-root", "tab-token\tvalue", () => {
	const controlLine = serializeAskLogEntry({
		surface: "serving",
		kind: "ask-ruled",
		evidence: "the child carried tab-token\tvalue through its evidence text",
	});
	check("a control-character provisioning token never appears raw", controlLine.includes("tab-token\tvalue"), false);
	check(
		"a control-character provisioning token never survives its JSON-escaped spelling",
		controlLine.includes("tab-token\\tvalue"),
		false,
	);
	checkContains("the marker stands where the control-character token rode in", controlLine, "[redacted]");
});

withProvisioning(undefined, undefined, () => {
	const callerControlLine = serializeAskLogEntry(
		{ surface: "serving", kind: "ask-ruled", evidence: "evidence carries newline-secret\nvalue inside" },
		process.env,
		["newline-secret\nvalue"],
	);
	check("a control-character caller secret never appears raw", callerControlLine.includes("newline-secret\nvalue"), false);
	check(
		"a control-character caller secret never survives its JSON-escaped spelling",
		callerControlLine.includes("newline-secret\\nvalue"),
		false,
	);
	checkContains("the marker stands where the control-character caller secret rode", callerControlLine, "[redacted]");
});

await withGateFixture("1", async (fixturePath) => {
	logAskEvent(
		{ ...sizedEntry(0), evidence: "carries parent-side-token-7f3 through the append path" },
		{ redact: ["parent-side-token-7f3"] },
	);
	const line = readLines(fixturePath)[0];
	check("logAskEvent threads the redact option into the sweep", line.includes("parent-side-token-7f3"), false);
	checkContains("the redacted caller secret leaves the marker in the written file", line, "[redacted]");
	check("the redacted entry still parses as a whole line", typeof JSON.parse(line).ts, "string");
});

// --- append and mode -------------------------------------------------

await withGateFixture("1", async (fixturePath) => {
	logAskEvent(sizedEntry(0));
	logAskEvent(sizedEntry(1));
	logAskEvent(sizedEntry(2));
	const lines = readLines(fixturePath);
	check("entries append in order", lines.map((line) => JSON.parse(line).evidence).join(","), "entry 000,entry 001,entry 002");
	check("every appended line parses", lines.every((line) => typeof JSON.parse(line).ts === "string"), true);
	if (process.platform !== "win32") {
		check("the file is created with mode 0600", fs.statSync(fixturePath).mode & 0o777, 0o600);
	}
});

// --- rotation: the exact chain, the bound, best-effort posture -------

{
	const maxBytes = serializeAskLogEntry(sizedEntry(0)).length + 1;
	await withGateFixture("1", async (fixturePath) => {
		const recorded = recordingIo();
		const base = path.basename(fixturePath);
		const rotationOps = [
			`unlink:${base}.3`,
			`rename:${base}.2->${base}.3`,
			`rename:${base}.1->${base}.2`,
			`rename:${base}->${base}.1`,
		];
		for (let i = 0; i < 3; i++) logAskEvent(sizedEntry(i), { io: recorded.io, maxBytes, keep: LOG_ROTATION_KEEP });
		checkDeep(
			"the rotation chain shifts unambiguously: state the size, unlink the oldest, shift each sibling down, rename the base, append",
			recorded.ops,
			[
				`stat:${base}`,
				`append:${base}`,
				`stat:${base}`,
				...rotationOps,
				`append:${base}`,
				`stat:${base}`,
				...rotationOps,
				`append:${base}`,
			],
		);
	});
}

await withGateFixture("1", async (fixturePath) => {
	const lineBytes = serializeAskLogEntry(sizedEntry(0)).length + 1;
	const maxBytes = lineBytes + 1;
	for (let i = 0; i < 40; i++) logAskEvent(sizedEntry(i), { maxBytes, keep: LOG_ROTATION_KEEP });
	check("the rotated base lands on .1", fs.existsSync(`${fixturePath}.1`), true);
	check("the rotation keeps .2 and .3 siblings", fs.existsSync(`${fixturePath}.2`) && fs.existsSync(`${fixturePath}.3`), true);
	check("no suffix beyond the kept tier exists", fs.existsSync(`${fixturePath}.4`), false);
	check("the base was recreated by the append", fs.existsSync(fixturePath), true);
	const files = [fixturePath, `${fixturePath}.1`, `${fixturePath}.2`, `${fixturePath}.3`];
	check("the tier count stays at base plus the kept siblings", files.filter((p) => fs.existsSync(p)).length, 4);
	check(
		"every surviving file holds its size within the cap plus one line",
		files.every((p) => fs.statSync(p).size <= maxBytes + lineBytes),
		true,
	);
	check(
		"the total footprint stays within the semantic bound: keep plus one files at cap-plus-a-line each",
		files.reduce((sum, p) => sum + fs.statSync(p).size, 0) <= (LOG_ROTATION_KEEP + 1) * (maxBytes + lineBytes),
		true,
	);
	const firstEvidenceOf = (p) => JSON.parse(readLines(p)[0]).evidence;
	const order = files.map(firstEvidenceOf);
	checkDeep(
		"the suffix chain carries oldest-to-newest content (.3 oldest, base newest)",
		order,
		[...order].sort((a, b) => b.localeCompare(a)),
	);
	check("the newest line lives in the recreated base", JSON.parse(readLines(fixturePath).at(-1)).evidence, "entry 039");
});

await withGateFixture("1", async (fixturePath) => {
	const maxBytes = serializeAskLogEntry(sizedEntry(0)).length + 1;
	const warnings = capturingWarn(() => {
		logAskEvent(sizedEntry(0), { maxBytes, keep: LOG_ROTATION_KEEP });
		logAskEvent(sizedEntry(1), { maxBytes, keep: LOG_ROTATION_KEEP });
	});
	check("absent siblings on a first rotation stay silent: ENOENT is the expected case", warnings.length, 0);
	check(
		"a first rotation on a fresh directory meets absent siblings and still lands the base on .1",
		fs.existsSync(`${fixturePath}.1`),
		true,
	);
	check("the recreated base carries the newest entry", readLines(fixturePath).length, 1);
	check("the rotated-out file carries the older entry", readLines(`${fixturePath}.1`).length, 1);
});

await withGateFixture("1", async (fixturePath) => {
	const maxBytes = serializeAskLogEntry(sizedEntry(0)).length + 1;
	const epermRename = {
		rename: () => {
			const refusal = new Error("rename refused");
			refusal.code = "EPERM";
			throw refusal;
		},
	};
	let threw = null;
	const warnings = capturingWarn(() => {
		try {
			for (let i = 0; i < 3; i++) logAskEvent(sizedEntry(i), { io: epermRename, maxBytes, keep: LOG_ROTATION_KEEP });
		} catch (error) {
			threw = error;
		}
	});
	check("a persistent non-ENOENT rename failure never throws", threw, null);
	check("a persistent non-ENOENT rename failure warns exactly once per rotation attempt", warnings.length, 2);
	check("every rotation warning names the ask log", warnings.every((w) => w.includes("fence ask log")), true);
	check("every rotation warning carries the failing step's message", warnings.every((w) => w.includes("rename refused")), true);
	check("the appends continued through the refused rotations", readLines(fixturePath).length, 3);
	check("a refused rotation leaves no half-built sibling chain", fs.existsSync(`${fixturePath}.1`), false);
});

// --- failure posture: warn, never throw, caller unchanged ------------

await withGateFixture("1", async (fixturePath) => {
	const throwingAppend = {
		append: () => {
			throw new Error("disk gone");
		},
	};
	let threw = null;
	const warnings = capturingWarn(() => {
		try {
			logAskEvent(sizedEntry(0), { io: throwingAppend });
		} catch (error) {
			threw = error;
		}
	});
	check("a throwing append seam warns once", warnings.length, 1);
	check("logAskEvent never throws on a failing append", threw, null);
	checkContains("the warning names the ask log", warnings[0] ?? "", "fence ask log");
	checkContains("the warning carries the error message", warnings[0] ?? "", "disk gone");
	checkContains("the warning states the caller's outcome is unchanged", warnings[0] ?? "", "unchanged");
	logAskEvent(sizedEntry(1));
	check("a later call after a failed one still logs", readLines(fixturePath).length, 1);
});

await withGateFixture("1", async () => {
	let appendCalls = 0;
	const throwingStat = {
		stat: () => {
			throw new Error("stat exploded");
		},
		append: () => {
			appendCalls++;
		},
	};
	const warnings = capturingWarn(() => {
		logAskEvent(sizedEntry(0), { io: throwingStat });
	});
	check("a throwing stat seam warns", warnings.length, 1);
	check("a throwing stat seam never reaches the append", appendCalls, 0);
});

await withGateFixture(undefined, async () => {
	const warnings = capturingWarn(() => {
		logAskEvent(sizedEntry(0), {
			io: {
				append: () => {
					throw new Error("should never run");
				},
			},
		});
	});
	check("the gate off silences even a throwing seam: no warning", warnings.length, 0);
});

// --- cross-process appends: two subprocesses, one shared file ---------

{
	const sharedDir = fs.mkdtempSync(path.join(os.tmpdir(), "fence-ask-log-suite-"));
	const sharedPath = path.join(sharedDir, ASK_LOG_FILE_NAME);
	const moduleUrl = pathToFileURL(path.join(repoRoot, "extensions", "fence-ask", "ask-log.ts")).href;
	const entriesPerChild = 25;
	const driverSource = `
const { pinAskLogPath, logAskEvent } = await import(${JSON.stringify(moduleUrl)});
pinAskLogPath(${JSON.stringify(sharedPath)});
for (let i = 0; i < ${entriesPerChild}; i++) {
	logAskEvent({
		surface: "parent-own",
		kind: "ask-ruled",
		tool: "read",
		directory: "/opt/shared",
		cwd: process.cwd(),
		evidence: "proc " + process.pid + " entry " + i,
		ruling: { decision: "grant", via: "user", choice: "Yes" },
	});
}
process.stdout.write("done " + process.pid + "\\n");
`;
	const driverPath = path.join(os.tmpdir(), `fence-ask-log-driver-${randomUUID()}.mjs`);
	fs.writeFileSync(driverPath, driverSource);
	const childEnv = { ...process.env, [FENCE_ASK_LOG_ENV]: "1" };
	delete childEnv[CHILD_ASK_ROOT_ENV];
	delete childEnv[CHILD_ASK_TOKEN_ENV];
	try {
		const runs = await Promise.all(
			[0, 1].map(
				(n) =>
					new Promise((resolve) => {
						const child = spawn(process.execPath, [driverPath], {
							env: childEnv,
							stdio: ["ignore", "pipe", "pipe"],
						});
						let stdout = "";
						let stderr = "";
						const killer = setTimeout(() => child.kill("SIGKILL"), 30_000);
						child.stdout.on("data", (chunk) => {
							stdout += chunk;
						});
						child.stderr.on("data", (chunk) => {
							stderr += chunk;
						});
						child.on("close", (code) => {
							clearTimeout(killer);
							resolve({ code, stdout, stderr, n });
						});
					}),
			),
		);
		for (const run of runs) {
			check(`the subprocess ${run.n} exited cleanly`, run.code, 0);
		}
		const lines = readLines(sharedPath);
		check("every appended line from both processes parses", lines.every((line) => typeof JSON.parse(line).ts === "string"), true);
		check("the two subprocesses' entries all landed", lines.length, entriesPerChild * 2);
		const pids = [...new Set(lines.map((line) => String(JSON.parse(line).pid)))];
		check("both writer processes appear in the log", pids.length, 2);
		for (const pid of pids) {
			check(
				`the writer ${pid} contributed exactly its own entry count`,
				lines.filter((line) => String(JSON.parse(line).pid) === pid).length,
				entriesPerChild,
			);
		}
		check(
			"no line tore across the process boundary (each carries whole fields)",
			lines.every((line) => {
				const parsed = JSON.parse(line);
				return parsed.surface === "parent-own" && parsed.kind === "ask-ruled" && typeof parsed.evidence === "string";
			}),
			true,
		);
	} finally {
		fs.rmSync(driverPath, { force: true });
		fs.rmSync(sharedDir, { recursive: true, force: true });
	}
}

// --- constants: the named bounds --------------------------------------

check("the per-file cap is one MiB", LOG_MAX_BYTES, 1024 * 1024);
check("the kept rotation tier is three siblings", LOG_ROTATION_KEEP, 3);

// ----------------------------------------------------------------------

const passed = total - failed;
console.log(`\n${passed}/${total} passed, ${failed} failed`);
if (failed > 0) process.exitCode = 1;
