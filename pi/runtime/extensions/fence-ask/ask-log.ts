/**
 * fence-ask ask log: the gated, machine-local audit trail of fence ask
 * resolutions
 *
 * One JSON line per ask event (the interactive parent-own asks and the
 * serving loop's forwarded-ask resolutions alike) into
 * extensions/workspace-fence.asks.jsonl, the machine-local sibling of
 * the overlay, so a weeks-later review can reconstruct every scope
 * judgment the fence made without a live session. The whole logging
 * surface lives here so the two hook sites stay thin gated calls:
 *
 * - Gate: FENCE_ASK_LOG enables, mirroring the FENCE_DISABLE launch
 *   posture semantic (any non-empty value on, unset or empty off),
 *   read per entry from process.env, so no shared mutable state
 *   exists at all and the spawn env chain composes the flag into
 *   dispatched children wholesale (a middle serving its own root logs
 *   its own resolutions, which is intended).
 * - Path: askLogPath() resolves the default by an explicit parent hop
 *   from this module's own directory (extensions/fence-ask/, up one
 *   level to extensions/, then the file name). The hop is
 *   load-bearing, not stylistic: the fence-ask/ directory is a
 *   .gitignore whitelist entry, so a same-depth join would land the
 *   runtime log inside tracked-file territory as untracked noise,
 *   while extensions/ depth is auto-ignored by the existing
 *   /extensions/* pattern. pinAskLogPath/resetAskLogPath re-point the
 *   resolution for suites, never the live file.
 * - Entry: serializeAskLogEntry renders one self-contained,
 *   independently parseable JSON line (ts ISO 8601, pid, role parent
 *   or middle derived from childProvisioningFromEnv, surface,
 *   kind, tool, directory, cwd on parent-own entries only, evidence,
 *   command, provenance for child asks, ruling, effects), every free-text
 *   field capped at the wire bounds this module imports, and the
 *   never-logged rules enforced: the child spawn token and the
 *   forwarding root path are redacted from the serialized line when
 *   this process carries provisioning, a caller may pass further
 *   known secrets (the parent side's child token or served root
 *   riding in ask text) through the redact option, swept in both raw
 *   and JSON-escaped spelling, and no environment variable value is
 *   ever read into an entry. Residual, stated not claimed away: a
 *   free-text field capped at its bound can cut inside a secret and
 *   leave the secret's prefix in the line, which the exact-match
 *   sweep cannot match; a prefix of a uuid token or tmpdir root
 *   carries nothing exploitable, and the 0600 user-private file
 *   bounds the exposure.
 * - Append: one fs.appendFileSync per entry, newline-terminated,
 *   mode 0600 at creation. appendFileSync opens, writes, and closes
 *   per entry and never holds a descriptor across entries; a held
 *   descriptor would strand a writer on the rotated-out inode and
 *   break rotation. The atomicity argument rests on the single
 *   whole-line O_APPEND write plus the synchronous single-threaded
 *   event loop keeping one process's lines whole; the honest residual
 *   is that POSIX does not guarantee append atomicity for regular
 *   files on every filesystem (no claim for network filesystems) and
 *   a crash can tear the last line: the log is diagnostic, not
 *   authoritative, and a tolerant reader skips unparseable lines.
 * - Bounds: LOG_MAX_BYTES per file and LOG_ROTATION_KEEP rotated
 *   siblings, both named constants (not env-tunable; the knob surface
 *   stays at exactly one gate), bounding total disk at roughly four
 *   files' worth. Rotation is best-effort and any writer may trigger
 *   it: the size is stated before the append and, past the cap, the
 *   suffix chain shifts unambiguously (unlink the oldest .3, rename
 *   .2 to .3, rename .1 to .2, rename the base to .1; the append
 *   recreates the base). A first rotation on a fresh directory meets
 *   absent siblings and still lands, because each shift step is
 *   individually best-effort: an ENOENT (absent siblings, or a
 *   race's already-claimed target) is the expected case and stays
 *   silent, while any other step failure warns once for the rotation
 *   attempt without blocking the append (a lost line or a
 *   momentarily duplicated short file is acceptable for a diagnostic
 *   log), and the size bound holds because whichever writer wins the
 *   rename enforces it.
 * - Failure posture: logAskEvent is fail-safe end to end; every
 *   failure lands on console.warn and never propagates, so a log
 *   failure never changes the caller's outcome, never throws into a
 *   serving tick, and never blocks the dialog flow.
 * - Cycle safety: childProvisioningFromEnv lives in ask-wire.ts
 *   beside the env keys it reads, so this module imports only
 *   ask-wire.ts and stays a leaf: the serving hook imports logAskEvent
 *   from here through ask-channel.ts and no ask-log-to-ask-channel
 *   edge ever forms a module cycle.
 * - Io seam: AskLogIo injects append/stat/rename/unlink for suites,
 *   mirroring FenceOverlayMergeIo (omitted members are the real
 *   filesystem), so the rotation, mode, and failure pins run without
 *   touching real files and the concurrency pin runs the real module
 *   in real subprocesses.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import {
	MAX_IDENTITY_LENGTH,
	MAX_PATH_LENGTH,
	MAX_REASON_LENGTH,
	MAX_TOOL_NAME_LENGTH,
	childProvisioningFromEnv,
} from "./ask-wire.ts";

/** The gate: any non-empty value enables logging, unset or empty keeps it off. */
export const FENCE_ASK_LOG_ENV = "FENCE_ASK_LOG";

/** The default log file, the machine-local sibling of the overlay at extensions/ depth. */
export const ASK_LOG_FILE_NAME = "workspace-fence.asks.jsonl";

/** Per-file size cap before the suffix chain rotates. */
export const LOG_MAX_BYTES = 1024 * 1024;

/** Rotated siblings kept beside the base file (.1 .2 .3; no .0 tier exists). */
export const LOG_ROTATION_KEEP = 3;

/** Replacement text for the never-logged values redacted out of a line. */
const REDACTED = "[redacted]";

/**
 * Whether the ask log is on for this entry: FENCE_ASK_LOG non-empty.
 * Read per call, never cached, so a gate flip takes effect on the
 * next entry and no shared mutable state exists.
 */
export function askLogGateEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
	return (env[FENCE_ASK_LOG_ENV] ?? "").length > 0;
}

/** The default log path: this module's directory up one level, then the file name. */
let pinnedAskLogPath: string | null = null;

/**
 * The log file the next entry lands in: the pinned path when a suite
 * pinned one, otherwise the parent-hop default beside the overlay.
 */
export function askLogPath(): string {
	if (pinnedAskLogPath !== null) return pinnedAskLogPath;
	const moduleDirectory = path.dirname(fileURLToPath(import.meta.url));
	const extensionsDirectory = path.dirname(moduleDirectory);
	return path.join(extensionsDirectory, ASK_LOG_FILE_NAME);
}

/** Point the append target at a suite fixture path, never the live file. */
export function pinAskLogPath(logPath: string): void {
	pinnedAskLogPath = logPath;
}

/** Restore the default parent-hop path after a pinAskLogPath. */
export function resetAskLogPath(): void {
	pinnedAskLogPath = null;
}

/** Which surface produced the entry. */
export type AskLogSurface = "parent-own" | "serving";

/** Which resolution class the entry records. */
export type AskLogKind = "ask-ruled" | "ask-auto" | "ask-dropped" | "ask-refused";

/** The registry-bound child identity, child asks only; display-only fields stay out. */
export interface AskLogProvenance {
	/** The spawn-registry agent name. */
	agentName: string;
	/** The spawn-registry dispatch label. */
	dispatchLabel: string;
	/** The admitted grant-scope directory from the parsed ask. */
	directory?: string;
}

/** The ruling the entry records; null rulings ride ask-dropped instead. */
export interface AskLogRuling {
	/** Grant or deny. */
	decision: "grant" | "deny";
	/** How the ruling landed (user, session-dedup, session-deny, cap). */
	via?: string;
	/** The deny reason or the ruling's own note. */
	reason?: string;
	/** The raw dialog choice, parent-own ruled entries only. */
	choice?: string;
}

/** The side effects the ruling produced, when they exist. */
export interface AskLogEffects {
	/** The session grant recorded: omitted when not applicable, null when the candidate was unusable. */
	sessionGrant?: string | null;
	/** Whether the overlay persistence ran. */
	overlayPersisted?: boolean;
	/** The persistence warning when the overlay write failed. */
	overlayWarning?: string;
}

/** One ask event as the hooks hand it in; optional fields may be absent. */
export interface AskLogEntry {
	/** Parent's own interactive ask, or the serving loop's forwarded ask. */
	surface: AskLogSurface;
	/** The resolution class. */
	kind: AskLogKind;
	/** The gated tool name (the wire's tool bound). */
	tool?: string;
	/** The grant-scope directory. */
	directory?: string;
	/** The asking session's cwd; serialized on parent-own entries only. */
	cwd?: string;
	/** The ask title/reason text the dialog surfaced or the child sent. */
	evidence?: string;
	/**
	 * The gated bash command's full text on both surfaces: the audit
	 * context field riding beside the evidence, whose title member
	 * carries the unchained trigger segment since PI-8. The dialogs keep
	 * the segment per the display directive; the audit trail keeps the
	 * whole command here. Parent-own entries read it from the gated
	 * call; serving entries read it off the wire's ForwardedAsk command
	 * member, threaded through the forward flow and the proxy hop.
	 * Absent for path tools and asks whose wire carried none.
	 */
	command?: string;
	/** Registry-bound provenance, child asks only. */
	provenance?: AskLogProvenance | null;
	/** The ruling; absent on drops and refusals. */
	ruling?: AskLogRuling | null;
	/** The ruling's side effects, when they exist. */
	effects?: AskLogEffects | null;
}

/** The injectable fs seam, mirroring FenceOverlayMergeIo; omitted members are the real filesystem. */
export interface AskLogIo {
	/** Append the newline-terminated line, creating at mode 0600. */
	append?: (filePath: string, text: string) => void;
	/** The file's current size, or null when absent. */
	stat?: (filePath: string) => { size: number } | null;
	/** Shift one rotation sibling onto the next suffix. */
	rename?: (fromPath: string, toPath: string) => void;
	/** Remove the oldest rotation sibling. */
	unlink?: (filePath: string) => void;
}

/** Per-call knobs: the io seam, scaled-down bounds for suites, and caller-known secrets. */
export interface AskLogOptions {
	/** The fs seam; omitted members are the real filesystem. */
	io?: AskLogIo;
	/** The per-file size cap; defaults to LOG_MAX_BYTES. */
	maxBytes?: number;
	/** The rotated siblings kept; defaults to LOG_ROTATION_KEEP. */
	keep?: number;
	/**
	 * Caller-known secrets swept from the line beside the
	 * provisioning-derived ones; the parent side passes the child
	 * token and the served root it knows. Opaque secret values only,
	 * tokens and paths: the sweep rewrites every occurrence in the
	 * serialized line, so a JSON structural fragment or a short
	 * common substring would corrupt the line's own structure.
	 */
	redact?: string[];
}

/** Cap a free-text field at a wire bound, tolerating non-string runtime values. */
function capText(value: unknown, bound: number): string | undefined {
	if (value === undefined || value === null) return undefined;
	const text = typeof value === "string" ? value : String(value);
	if (text.length === 0) return undefined;
	return text.length <= bound ? text : text.slice(0, bound);
}

/**
 * The JSON-escaped spelling of a never-logged value: exactly the form
 * the serialized line carries inside a string, derived from
 * JSON.stringify itself so the full escape grammar (backslash, quote,
 * and every control character) is covered, not a hand-rolled subset
 * a control-character secret could slip past.
 */
function jsonEscaped(value: string): string {
	return JSON.stringify(value).slice(1, -1);
}

/**
 * One ask event as a newline-free JSON line: the fixed header (ts,
 * pid, role, surface, kind), then each present field capped at its
 * wire bound, in a stable field order so the lines grep uniformly.
 * The cwd serializes on parent-own entries only. The never-logged
 * rules hold structurally (no env value is ever read into an entry)
 * plus the redaction sweep: when this process carries child
 * provisioning, the serialized line is scanned and the child spawn
 * token and the forwarding root path are replaced, whichever field
 * they tried to ride in on. The `redact` list adds caller-known
 * secrets swept the same way in both raw and JSON-escaped spelling.
 * `env` defaults to process.env for the role derivation.
 */
export function serializeAskLogEntry(
	entry: AskLogEntry,
	env: NodeJS.ProcessEnv = process.env,
	redact: string[] = [],
): string {
	const provisioning = childProvisioningFromEnv(env);
	const provenance = entry.provenance;
	const ruling = entry.ruling;
	const effects = entry.effects;
	const serialized = {
		ts: new Date().toISOString(),
		pid: process.pid,
		role: provisioning !== null ? "middle" : "parent",
		surface: entry.surface,
		kind: entry.kind,
		tool: capText(entry.tool, MAX_TOOL_NAME_LENGTH),
		directory: capText(entry.directory, MAX_PATH_LENGTH),
		cwd: entry.surface === "parent-own" ? capText(entry.cwd, MAX_PATH_LENGTH) : undefined,
		evidence: capText(entry.evidence, MAX_REASON_LENGTH),
		command: capText(entry.command, MAX_REASON_LENGTH),
		provenance:
			provenance === undefined || provenance === null
				? undefined
				: {
						agentName: capText(provenance.agentName, MAX_IDENTITY_LENGTH),
						dispatchLabel: capText(provenance.dispatchLabel, MAX_IDENTITY_LENGTH),
						directory: capText(provenance.directory, MAX_PATH_LENGTH),
					},
		ruling:
			ruling === undefined || ruling === null
				? undefined
				: {
						decision: ruling.decision,
						via: capText(ruling.via, MAX_TOOL_NAME_LENGTH),
						reason: capText(ruling.reason, MAX_REASON_LENGTH),
						choice: capText(ruling.choice, MAX_TOOL_NAME_LENGTH),
					},
		effects:
			effects === undefined || effects === null
				? undefined
				: {
						sessionGrant: effects.sessionGrant === null ? null : capText(effects.sessionGrant, MAX_PATH_LENGTH),
						overlayPersisted: effects.overlayPersisted,
						overlayWarning: capText(effects.overlayWarning, MAX_REASON_LENGTH),
					},
	};
	let line = JSON.stringify(serialized);
	const provisioningSecrets =
		provisioning !== null
			? [
					provisioning.token,
					jsonEscaped(provisioning.token),
					provisioning.root,
					jsonEscaped(provisioning.root),
				]
			: [];
	const callerSecrets = [...redact, ...redact.map(jsonEscaped)];
	for (const secret of [...provisioningSecrets, ...callerSecrets]) {
		if (secret.length === 0 || !line.includes(secret)) continue;
		line = line.split(secret).join(REDACTED);
	}
	return line;
}

/** The real fs seam members, used wherever AskLogIo omits a member. */
function defaultIo(): Required<AskLogIo> {
	return {
		append: (filePath: string, text: string): void => {
			fs.appendFileSync(filePath, text, { mode: 0o600 });
		},
		stat: (filePath: string): { size: number } | null => {
			try {
				return { size: fs.statSync(filePath).size };
			} catch {
				return null;
			}
		},
		rename: (fromPath: string, toPath: string): void => {
			fs.renameSync(fromPath, toPath);
		},
		unlink: (filePath: string): void => {
			fs.unlinkSync(filePath);
		},
	};
}

/** A not-found failure: the expected absent-sibling case inside rotation. */
function isMissingPathError(error: unknown): boolean {
	return (error as NodeJS.ErrnoException).code === "ENOENT";
}

/**
 * Shift the rotation suffix chain one step: unlink the oldest
 * sibling, rename each younger sibling onto the next-older suffix,
 * rename the base onto .1; the caller's append recreates the base.
 * Every step is individually best-effort: an ENOENT is the expected
 * absent-sibling or already-claimed case and stays silent, any other
 * step failure warns once for the whole attempt, and no step failure
 * blocks the append that follows (the next entry past the cap
 * retries the rotation).
 */
function rotateLog(filePath: string, io: AskLogIo, keep: number): void {
	const suffix = (n: number): string => `${filePath}.${n}`;
	let stepFailure: unknown = null;
	const recordStepFailure = (error: unknown): void => {
		if (isMissingPathError(error)) return;
		stepFailure ??= error;
	};
	try {
		io.unlink(suffix(keep));
	} catch (error) {
		recordStepFailure(error);
	}
	for (let n = keep - 1; n >= 1; n--) {
		try {
			io.rename(suffix(n), suffix(n + 1));
		} catch (error) {
			recordStepFailure(error);
		}
	}
	try {
		io.rename(filePath, suffix(1));
	} catch (error) {
		recordStepFailure(error);
	}
	if (stepFailure !== null) {
		const message = stepFailure instanceof Error ? stepFailure.message : String(stepFailure);
		console.warn(
			`fence ask log: rotation step failed (${message}); the append continues and the per-file cap may be exceeded until a later rotation succeeds`,
		);
	}
}

/**
 * Append one ask event to the log: gate first (off means zero I/O and
 * no file), then serialize, rotate when the stated size already sits
 * at the cap, and append the whole line in one call. Never throws:
 * every failure lands on console.warn and the caller's outcome is
 * unchanged. The log is diagnostic, so a lost or torn line is
 * acceptable; the append itself is the atomicity unit (one
 * newline-terminated write, no descriptor held across entries).
 */
export function logAskEvent(entry: AskLogEntry, options: AskLogOptions = {}): void {
	const io = { ...defaultIo(), ...options.io };
	const maxBytes = options.maxBytes ?? LOG_MAX_BYTES;
	const keep = options.keep ?? LOG_ROTATION_KEEP;
	try {
		if (!askLogGateEnabled()) return;
		const line = `${serializeAskLogEntry(entry, process.env, options.redact)}\n`;
		const filePath = askLogPath();
		const stated = io.stat(filePath);
		if (stated !== null && stated.size >= Math.max(1, maxBytes)) rotateLog(filePath, io, Math.max(1, keep));
		io.append(filePath, line);
	} catch (error) {
		console.warn(
			`fence ask log: append failed, this ask is unlogged (${error instanceof Error ? error.message : String(error)}); the ask's outcome is unchanged`,
		);
	}
}
