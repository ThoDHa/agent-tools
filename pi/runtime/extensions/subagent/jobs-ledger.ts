/**
 * Session jobs ledger: the durable seam for reload-survivable detached-job
 * tracking
 *
 * A session-scoped sidecar file recording the detached-job registry at
 * job-level transitions (creation, slot start, settle), so an
 * extension instance loading later under the same session identity can
 * re-adopt in-flight jobs, deliver settled-but-uncollected results,
 * and finalize dead ones. The ledger home is beside the session file
 * (`<sessionfile>.jobs.json`), whose path is stable across /reload and
 * resume; the ephemeral --no-session case has no session file and
 * therefore no ledger path at all.
 *
 * The schema mirrors the live shapes it reconstructs: an entry carries
 * the DetachedJobSnapshot identity fields (id, mode, status,
 * agentNames, taskPreview, startedAt, finishedAt) plus per-slot spawn
 * facts the snapshots do not persist (pid, the child completion-file
 * path), a settle record with the result-summary payload the wake
 * delivers, a collected flag with the in-memory flag's exactly-once
 * semantics, and the session identity stamp that lets a re-adopting
 * reader tell its own entries from residue of another session.
 *
 * Writes record transitions only, never per-message streams (the
 * re-adopted display shows static running state between transitions
 * by design; same-process reloads keep live streaming through the old
 * instance's in-memory publications). The file write is atomic (temp
 * file + rename), and the reader is tolerant by contract: a missing,
 * corrupt, truncated, or structurally wrong file reads as absent and
 * entries whose recognized fields are malformed are dropped rather
 * than allowed to crash a session start.
 *
 * Multi-writer convergence: the ledger is a per-session sidecar (one
 * file per session identity), so two different sessions never share a
 * file and need no cross-session protocol. Two instances of the SAME
 * session can write one sidecar concurrently (the old and new
 * extension instance straddling a same-process reload, or two
 * processes resuming one session), and they converge by
 * read-merge-write: before its atomic rename, every writer reconciles
 * its in-memory state with the on-disk file through
 * mergeJobsLedgerState, a field-wise union in which a sibling's
 * entries, settle records, collected flags, and slot pids survive a
 * stale writer, and a sidecar whose envelope names a different
 * session identity is foreign residue that the writer replaces rather
 * than merges. Same-process writers cannot interleave (the read and
 * the write are synchronous on one thread); across processes the
 * merge window is best-effort, the documented residual of the
 * single-writer assumption the task's risk register scopes.
 *
 * Dependency-free by design (no pi imports) so plain-node suites can
 * exercise the lifecycle directly.
 */

import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname } from "node:path";
import type { DetachedJobSnapshot, DispatchAgentNode } from "./registry.ts";

/** Current ledger schema version; a reader passes unknown versions through. */
export const JOBS_LEDGER_VERSION = 1;

/** Sidecar suffix appended to the session file path to name the ledger. */
export const JOBS_LEDGER_FILE_SUFFIX = ".jobs.json";

export type JobsLedgerMode = "single" | "parallel" | "chain";

export type JobsLedgerStatus = "running" | "done" | "failed";

export type JobsLedgerSettleStatus = "done" | "failed";

/**
 * How a settle was recorded: "parent" when the dispatching instance's
 * settle path wrote it (same-process reload), "child" when a child's
 * completion file carried it (restart re-adoption), "liveness" when the
 * re-adopting reader finalized a dead entry whose outcome no one ever
 * recorded (every pid dead, no settle, no completion file).
 */
export type JobsLedgerSettleSource = "parent" | "child" | "liveness";

/**
 * One dispatch slot of a ledger entry, recorded at slot start and
 * carrying the spawn facts the re-adopting reader needs: the child
 * pid for liveness classification, the resolved runtime, and the
 * child completion-file path the uniform reload-and-restart settle
 * convention points at. The child-written settle fields (exitCode,
 * stopReason) land here when a completion file is consumed.
 */
export interface JobsLedgerSlot {
	/** 0-based dispatch slot index, matching the job's step order. */
	slot: number;
	agent: string;
	/** 1-based step index for chain jobs. */
	step?: number;
	/** Child process pid recorded at spawn; absent until the slot starts a process. */
	pid?: number;
	/**
	 * The child's kernel start identity at spawn (linux proc stat's
	 * starttime tick count), recorded alongside the pid. Every ledger-pid
	 * kill verifies against it before signaling: a mismatch means the pid
	 * was recycled and names an unrelated process. Absent on platforms
	 * without the proc filesystem and on entries older than the field;
	 * the kill paths degrade per their own contracts in that case.
	 */
	procStartTime?: number;
	/** Effective working directory of the child process. */
	cwd?: string;
	/** Resolved model id the slot runs with. */
	model?: string;
	/** Resolved thinking level the slot runs at. */
	thinkingLevel?: string;
	/**
	 * The child completion-file path provisioned at spawn: the
	 * env-named file a provisioned child writes its own settle payload
	 * to (exit code, stop reason, finishedAt), the uniform mechanism
	 * covering both reload and restart.
	 */
	resultFile?: string;
	status: JobsLedgerStatus;
	startedAt: number;
	finishedAt?: number;
	/** Exit code from the child's completion file, when one was consumed. */
	exitCode?: number;
	/** Stop reason from the child's completion file, when one was consumed. */
	stopReason?: string;
}

/**
 * The job-level settle record: the durable form of the settle
 * transition. `resultSummary` carries the wake payload verbatim (the
 * jobResultSummary text), so a re-adopting instance can deliver the
 * completion message without reconstructing the child outputs.
 */
export interface JobsLedgerSettleRecord {
	status: JobsLedgerSettleStatus;
	settledAt: number;
	source: JobsLedgerSettleSource;
	resultSummary: string;
	error?: string;
}

/**
 * One persisted detached job: the creation transition seeds it, slot
 * starts append slot nodes, settle closes it. The session identity
 * stamp (`sessionFile`) lets a reader filter entries to the session
 * that owns the ledger file.
 */
export interface JobsLedgerEntry {
	id: string;
	mode: JobsLedgerMode;
	status: JobsLedgerStatus;
	agentNames: string[];
	/** The assignment's full first-step task text, matching the snapshot field. */
	taskPreview: string;
	startedAt: number;
	finishedAt?: number;
	/** The session file path the entry belongs to (the identity stamp). */
	sessionFile: string;
	slots: JobsLedgerSlot[];
	/** Set when the completion message was delivered; mirrors the in-memory exactly-once flag. */
	collected: boolean;
	settle?: JobsLedgerSettleRecord;
}

/** The whole ledger file: an envelope around the entry list. */
export interface JobsLedgerFile {
	version: number;
	sessionFile: string;
	entries: JobsLedgerEntry[];
}

/** Seed for the creation transition. */
export interface JobsLedgerEntrySeed {
	id: string;
	mode: JobsLedgerMode;
	agentNames: string[];
	taskPreview: string;
	sessionFile: string;
	startedAt?: number;
}

/** Seed for the slot-start transition. */
export interface JobsLedgerSlotSeed {
	slot: number;
	agent: string;
	step?: number;
	pid?: number;
	cwd?: string;
	model?: string;
	thinkingLevel?: string;
	resultFile?: string;
	at?: number;
}

/** Input for the settle transition; the record form is derived from it. */
export interface JobsLedgerSettleInput {
	status: JobsLedgerSettleStatus;
	source: JobsLedgerSettleSource;
	resultSummary: string;
	settledAt?: number;
	error?: string;
}

/** Whether a process pid is alive; injectable so suites classify without real pids. */
export type LivenessChecker = (pid: number) => boolean;

/** The settle payload a provisioned child writes to its completion file. */
export interface JobsLedgerChildCompletion {
	exitCode: number;
	stopReason?: string;
	finishedAt?: number;
	/** The writing child's pid; the absorb gate compares it against the slot's recorded pid. */
	pid?: number;
	/**
	 * The writing child's kernel start identity (proc stat's starttime tick
	 * count), present only on platforms with the proc filesystem; paired
	 * with the pid it is the spawn-unique identity a recycled pid cannot
	 * fake.
	 */
	procStartTime?: number;
}

/** Stop reasons that close a child completion as failed, mirroring the dispatch's failed convention (nonzero exit, error, aborted, timeout). */
const CHILD_COMPLETION_FAILED_STOP_REASONS = new Set<string>(["error", "aborted", "timeout"]);

/**
 * Whether a completion payload names the child its slot recorded: the
 * pid must match the slot's recorded pid, and when both sides carry a
 * kernel start identity the two must agree (a one-sided identity leaves
 * the decision to the pid gate, the platform-gated case). A payload
 * with no pid cannot verify at all and reads as stale, which is also
 * what makes an old-format file left by a pre-identity writer inert.
 */
function childCompletionMatchesSlot(completion: JobsLedgerChildCompletion, slot: JobsLedgerSlot): boolean {
	if (completion.pid === undefined || completion.pid !== slot.pid) return false;
	if (completion.procStartTime !== undefined && slot.procStartTime !== undefined) {
		return completion.procStartTime === slot.procStartTime;
	}
	return true;
}

/**
 * Consume a restart-completed child's completion file into the entry
 * before classification: for every running slot carrying a resultFile,
 * the injected reader's payload closes the slot (exit code, stop
 * reason, finish time, terminal status), and once every started slot
 * reached a terminal outcome the entry synthesizes its settle record
 * (source "child") — the exact shape a settle-bearing entry already
 * carries, so the re-adopting reader routes the job to delivery instead
 * of misrouting a finished child to the dead class. A slot whose file
 * is absent, unreadable, or malformed stays running; a payload that
 * fails the identity gate (a different pid, a disagreeing kernel start
 * identity when both sides carry one, or no pid at all) is stale
 * residue of a prior occupant of the derived path: it is ignored and
 * removed, the slot stays running, and classification stays pid-driven.
 * The removal itself re-reads the path immediately before unlinking:
 * the provisioned child's exit write lands on this same path at an
 * arbitrary time, so the payload the gate observed as stale may already
 * be replaced when the clean fires. A re-read that now matches the slot
 * consumes the child's fresh payload instead (the file stays, as any
 * matched completion does); a re-read that reads null (the file
 * vanished, or is the child's mid-write partial) stands the clean down,
 * leaving the next absorb to re-read whatever the child finished; only
 * a re-read that still fails the gate is removed.
 * An entry with any running slot, no slots, or an existing settle
 * record is left untouched (a parent settle always wins, and a partial
 * absorption has no authoritative outcome to record).
 */
export function absorbChildCompletions(
	entry: JobsLedgerEntry,
	readCompletion: (resultFile: string) => JobsLedgerChildCompletion | null,
	removeCompletion: (resultFile: string) => void = removeChildCompletionFile,
): void {
	if (entry.settle) return;
	let failed = false;
	let lastFinishedAt: number | undefined;
	for (const slot of entry.slots) {
		if (slot.status !== "running" || slot.resultFile === undefined) continue;
		let completion = readCompletion(slot.resultFile);
		if (!completion) continue;
		if (!childCompletionMatchesSlot(completion, slot)) {
			const current = readCompletion(slot.resultFile);
			if (!current) continue;
			completion = current;
			if (!childCompletionMatchesSlot(completion, slot)) {
				removeCompletion(slot.resultFile);
				continue;
			}
		}
		slot.exitCode = completion.exitCode;
		if (completion.stopReason !== undefined) slot.stopReason = completion.stopReason;
		if (completion.finishedAt !== undefined) slot.finishedAt = completion.finishedAt;
		const slotFailed =
			completion.exitCode !== 0 ||
			(completion.stopReason !== undefined && CHILD_COMPLETION_FAILED_STOP_REASONS.has(completion.stopReason));
		slot.status = slotFailed ? "failed" : "done";
		failed = failed || slotFailed;
		if (slot.finishedAt !== undefined) {
			lastFinishedAt = lastFinishedAt === undefined ? slot.finishedAt : Math.max(lastFinishedAt, slot.finishedAt);
		}
	}
	if (entry.slots.length === 0 || entry.slots.some((slot) => slot.status === "running")) return;
	recordLedgerSettle(entry, {
		status: failed ? "failed" : "done",
		source: "child",
		resultSummary: entry.slots
			.map((slot) => {
				const outcome =
					slot.status === "failed"
						? `failed${slot.stopReason && slot.stopReason !== "end" ? ` (${slot.stopReason})` : ""}`
						: "completed";
				return `### [${slot.agent}] ${outcome}`;
			})
			.join("\n\n---\n\n"),
		settledAt: lastFinishedAt,
	});
}

/** How a ledger entry classifies for re-adoption. */
export type LedgerEntryClass = "live" | "dead" | "settled";

export interface LedgerEntryClassification {
	entry: JobsLedgerEntry;
	/** "live" entries re-adopt, "dead" entries finalize, "settled" entries deliver or clean by their collected flag. */
	klass: LedgerEntryClass;
	/** Slot indexes whose pids verified alive. */
	liveSlots: number[];
	/** Slot indexes whose pids verified dead. */
	deadSlots: number[];
	/** Slot indexes never started (no pid recorded); they produce no rows. */
	unstartedSlots: number[];
}

/**
 * Name the ledger sidecar for a session file: the session file path
 * plus the jobs suffix. The session file path is stable across /reload
 * and resume, so the derived path is the session identity's ledger
 * home. An absent session file (the --no-session ephemeral case) has
 * no ledger: undefined, and callers keep today's in-memory-only
 * behavior.
 */
export function deriveJobsLedgerPath(sessionFile: string | undefined): string | undefined {
	if (!sessionFile) return undefined;
	return `${sessionFile}${JOBS_LEDGER_FILE_SUFFIX}`;
}

/**
 * Name one dispatch slot's completion file: a per-slot sibling of the
 * ledger (ledger path, then the completion marker, job id, slot index).
 * The spawn site provisions the child's env with exactly this path and
 * records it on the slot node, so the ledger entry always names the file
 * its child writes and the re-adopting reader reads the path the entry
 * carries rather than re-deriving one.
 */
export function completionFilePathFor(ledgerPath: string, jobId: string, slot: number): string {
	return `${ledgerPath}.completion.${jobId}.${slot}.json`;
}

/**
 * Whether a filename reported by a directory watch belongs to the jobs
 * family of one ledger: the ledger's own basename (its atomic
 * rename-over is the settle fast path) or any slot completion file the
 * derivation above produces (the provisioned child's write is the
 * child-side fast path). Everything else in the shared session
 * directory, including the ledger write's own temp residue and every
 * sibling session's files, is not family and must not wake the tick.
 */
export function isJobsLedgerFamilyFilename(ledgerPath: string, filename: string): boolean {
	const ledgerBasename = basename(ledgerPath);
	return filename === ledgerBasename || filename.startsWith(`${ledgerBasename}.completion.`);
}

/**
 * Create an empty ledger keyed to a session file. One instance serves
 * one extension instance; seed it from the session's first job
 * creation, or from a tolerant read at session start.
 */
export function createJobsLedger(sessionFile: string): JobsLedgerFile {
	return { version: JOBS_LEDGER_VERSION, sessionFile, entries: [] };
}

/**
 * Record the creation transition: append a running entry with no
 * slots. Throws on a duplicate id — the jobs registry is keyed by id,
 * so a double append is a wiring defect that would strand collection,
 * and a silent no-op would hide it. `agentNames` is copied, matching
 * the snapshot convention that published arrays are private copies.
 */
export function appendLedgerEntry(ledger: JobsLedgerFile, seed: JobsLedgerEntrySeed): JobsLedgerEntry {
	if (ledger.entries.some((candidate) => candidate.id === seed.id)) {
		throw new Error(`appendLedgerEntry: duplicate job id ${seed.id}`);
	}
	const entry: JobsLedgerEntry = {
		id: seed.id,
		mode: seed.mode,
		status: "running",
		agentNames: [...seed.agentNames],
		taskPreview: seed.taskPreview,
		startedAt: seed.startedAt ?? Date.now(),
		sessionFile: seed.sessionFile,
		slots: [],
		collected: false,
	};
	ledger.entries.push(entry);
	return entry;
}

/**
 * Record the slot-start transition: append one running slot node with
 * its spawn facts. Idempotent per slot index the way the live
 * startSlot is: a repeated start returns the existing node instead of
 * duplicating rows. Throws on a settled entry — a slot start after
 * settle cannot happen in a correct dispatch flow, and recording one
 * would resurrect a finalized job.
 */
export function recordLedgerSlotStart(entry: JobsLedgerEntry, seed: JobsLedgerSlotSeed): JobsLedgerSlot {
	if (entry.settle) throw new Error(`recordLedgerSlotStart: job ${entry.id} is already settled`);
	const existing = entry.slots.find((candidate) => candidate.slot === seed.slot);
	if (existing) return existing;
	const node: JobsLedgerSlot = {
		slot: seed.slot,
		agent: seed.agent,
		status: "running",
		startedAt: seed.at ?? Date.now(),
	};
	if (seed.step !== undefined) node.step = seed.step;
	if (seed.pid !== undefined) node.pid = seed.pid;
	if (seed.cwd !== undefined) node.cwd = seed.cwd;
	if (seed.model !== undefined) node.model = seed.model;
	if (seed.thinkingLevel !== undefined) node.thinkingLevel = seed.thinkingLevel;
	if (seed.resultFile !== undefined) node.resultFile = seed.resultFile;
	entry.slots.push(node);
	return node;
}

/**
 * Record the spawn pid on a slot node that slot start already created,
 * with the child's kernel start identity when the platform exposes one.
 * Throws when the slot never started: a pid for an unstarted slot is a
 * wiring defect that would strand liveness classification, the same
 * discipline appendLedgerEntry applies to duplicate ids.
 */
export function recordLedgerPid(entry: JobsLedgerEntry, slot: number, pid: number, procStartTime?: number): void {
	const node = entry.slots.find((candidate) => candidate.slot === slot);
	if (!node) throw new Error(`recordLedgerPid: job ${entry.id} has no started slot ${slot}`);
	node.pid = pid;
	if (procStartTime !== undefined) node.procStartTime = procStartTime;
}

/**
 * Record the settle transition: attach the settle record, close the
 * job's status and finishedAt, and cascade still-running slots to the
 * job's outcome — the same convention the snapshot rendering applies
 * (slots still marked running when the job finished never produced a
 * result, so they settle to the job's outcome; slots with their own
 * recorded outcome keep it, and the cascade never clobbers a slot's
 * own finish time). Idempotent: exactly-once per entry, so a late
 * duplicate settle write cannot move an already-finalized job.
 */
export function recordLedgerSettle(entry: JobsLedgerEntry, settle: JobsLedgerSettleInput): void {
	if (entry.settle) return;
	const settledAt = settle.settledAt ?? Date.now();
	entry.settle = {
		status: settle.status,
		settledAt,
		source: settle.source,
		resultSummary: settle.resultSummary,
	};
	if (settle.error !== undefined) entry.settle.error = settle.error;
	entry.status = settle.status;
	entry.finishedAt = settledAt;
	for (const slot of entry.slots) {
		if (slot.status !== "running") continue;
		slot.status = settle.status;
		if (slot.finishedAt === undefined) slot.finishedAt = settledAt;
	}
}

/**
 * Prune finalized-and-collected entries in place, returning the
 * pruned entries. A settled entry whose completion was delivered is
 * working state the board deposits have replaced; an entry merely
 * collected but not settled is a wiring anomaly and stays, because
 * pruning it could abandon a job that still runs. Call at session
 * start after re-adoption (dead and delivered entries leave) so the
 * ledger never accumulates across reloads.
 */
export function pruneCollectedEntries(ledger: JobsLedgerFile): JobsLedgerEntry[] {
	const pruned: JobsLedgerEntry[] = [];
	for (let index = ledger.entries.length - 1; index >= 0; index--) {
		const entry = ledger.entries[index];
		if (entry.collected && entry.settle !== undefined) {
			pruned.unshift(entry);
			ledger.entries.splice(index, 1);
		}
	}
	return pruned;
}

/**
 * Write the ledger atomically: serialize once, write a process-suffixed
 * temp file in the ledger's directory (same filesystem as the target,
 * so the rename is atomic), then rename over the target. A failed
 * write removes its temp file and propagates, leaving any previous
 * ledger intact. Creates a missing parent directory: the session dir
 * normally exists, and a absent-dir failure class costs nothing to
 * close.
 */
export function writeJobsLedger(ledgerPath: string, ledger: JobsLedgerFile): void {
	const tempPath = `${ledgerPath}.${process.pid}.tmp`;
	mkdirSync(dirname(ledgerPath), { recursive: true });
	try {
		writeFileSync(tempPath, `${JSON.stringify(ledger, null, "\t")}\n`, "utf8");
		renameSync(tempPath, ledgerPath);
	} catch (error) {
		rmSync(tempPath, { force: true });
		throw error;
	}
}

/**
 * Read a ledger tolerantly, returning null whenever the file does not
 * yield a usable ledger: missing file, unparseable JSON (corrupt or
 * truncated writes), or a structurally wrong envelope. Recognized
 * entry fields are validated and normalized; an entry whose recognized
 * fields are malformed is dropped while valid siblings survive;
 * unrecognized fields neither crash the read nor persist. A reader
 * treating the result as absent degrades to the fresh-session
 * behavior, never to a crashed session start.
 */
export function readJobsLedger(ledgerPath: string): JobsLedgerFile | null {
	let raw: string;
	try {
		raw = readFileSync(ledgerPath, "utf8");
	} catch {
		return null;
	}
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch {
		return null;
	}
	if (!isRecord(parsed)) return null;
	const version = typeof parsed.version === "number" ? parsed.version : JOBS_LEDGER_VERSION;
	const sessionFile = parsed.sessionFile;
	const entriesRaw = parsed.entries;
	if (typeof sessionFile !== "string" || !Array.isArray(entriesRaw)) return null;
	const entries: JobsLedgerEntry[] = [];
	for (const candidate of entriesRaw) {
		const entry = parseLedgerEntry(candidate);
		if (entry) entries.push(entry);
	}
	return { version, sessionFile, entries };
}

/**
 * The production liveness check: signal 0 probes existence without
 * delivering a signal. Pids below 1 name no process (0 names the
 * process group and a negative pid negates a group), so they count as
 * dead: a corrupt ledger entry must not classify live forever. EPERM
 * counts as alive (the process exists but signals are denied); every
 * other error, ESRCH above all, counts as dead. Pid recycling can mask
 * a dead child as alive; the re-adopting watcher rechecks liveness
 * before delivery and a never-settling job falls to dead-entry
 * finalization, so a recycled pid delays cleanup without wedging the
 * session.
 */
export function defaultLivenessChecker(pid: number): boolean {
	if (pid < 1) return false;
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return isErrnoException(error) && error.code === "EPERM";
	}
}

/** The starttime field's index in a proc stat tail, after the comm paren. */
const PROC_STAT_STARTTIME_FIELD = 19;
/** The largest pid linux can allocate; beyond it no process can exist. */
const PROC_PID_CEILING = 16_777_216;

/**
 * Read a process's kernel start identity: the clock-tick count the
 * kernel started it at (proc stat's starttime field on linux). The
 * number is the identity recorded at spawn and verified before every
 * ledger-pid kill, closing the pid-reuse hazard: a recycled pid holds
 * the number but not the identity, and the mismatch spares the unrelated
 * process. Three states drive three kill semantics: a number is the
 * identity; null names no readable process (gone, or the read failed on
 * the proc platform), where a kill attempt is the caught ESRCH no-op;
 * undefined names a platform without the proc filesystem, the
 * unverifiable case whose semantics each kill path defines for itself.
 */
export function readProcessStartTime(pid: number): number | null | undefined {
	if (process.platform !== "linux") return undefined;
	if (pid < 1 || pid >= PROC_PID_CEILING) return null;
	let raw: string;
	try {
		raw = readFileSync(`/proc/${pid}/stat`, "utf8");
	} catch {
		return null;
	}
	const commClose = raw.lastIndexOf(")");
	if (commClose === -1) return null;
	const fields = raw.slice(commClose + 1).trim().split(" ");
	const parsed = Number(fields[PROC_STAT_STARTTIME_FIELD]);
	return Number.isFinite(parsed) ? parsed : null;
}

function isErrnoException(error: unknown): error is NodeJS.ErrnoException {
	return error instanceof Error && "code" in error;
}

/**
 * Read a child completion file (the JSON settle payload a provisioned
 * child writes to its env-named result path) into the absorb input, or
 * null whenever the file does not yield a usable payload: missing,
 * unparseable, wrong shape, or missing the exit code. The tolerance
 * mirrors the ledger read: a bad completion file must never crash a
 * session start; the slot simply stays running and the entry classifies
 * by pid liveness. Optional fields are taken only when correctly typed;
 * a wrong-typed stopReason, finishedAt, pid, or procStartTime drops,
 * the exit code decides.
 */
export function readChildCompletionFile(resultFile: string): JobsLedgerChildCompletion | null {
	let raw: string;
	try {
		raw = readFileSync(resultFile, "utf8");
	} catch {
		return null;
	}
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch {
		return null;
	}
	if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
	const record = parsed as Record<string, unknown>;
	const exitCode = record.exitCode;
	if (typeof exitCode !== "number") return null;
	const completion: JobsLedgerChildCompletion = { exitCode };
	if (typeof record.stopReason === "string") completion.stopReason = record.stopReason;
	if (typeof record.finishedAt === "number") completion.finishedAt = record.finishedAt;
	if (typeof record.pid === "number") completion.pid = record.pid;
	if (typeof record.procStartTime === "number") completion.procStartTime = record.procStartTime;
	return completion;
}

/**
 * Remove a completion file from disk, tolerantly: a missing file (a
 * sibling instance's gate already cleaned it) and an unreadable path
 * must never crash a session start, and the identity gate still holds
 * when the removal fails, because the stale payload is ignored either
 * way.
 */
export function removeChildCompletionFile(resultFile: string): void {
	try {
		rmSync(resultFile, { force: true });
	} catch {
		// The file stays; the identity gate ignores it regardless.
	}
}

/**
 * Whether a re-adopted job that never settled has outlived the settle
 * bound: the watcher's never-settle backstop and the pid-reuse
 * mitigation's second half. A child that probed alive only because its
 * pid was recycled, or that is wedged past every timeout the dispatch
 * flow enforces, must fall to dead-entry finalization instead of
 * holding a cap slot forever; a settled entry never exceeds the bound
 * whatever its age, because its outcome already exists. The bound
 * itself is the caller's choice (the dispatch hard timeout), kept out
 * of the ledger module so the predicate stays pure and injectable.
 */
export function settleBoundExceeded(entry: JobsLedgerEntry, now: number, boundMs: number): boolean {
	if (entry.settle) return false;
	return now - entry.startedAt > boundMs;
}

/**
 * Classify one entry for re-adoption: a settle record decides
 * ("settled" — deliver or clean by the collected flag); otherwise any
 * alive slot pid makes the entry "live" (re-adopt), and an entry with
 * no alive pid is "dead" (finalize), covering all-pids-dead,
 * partially-started chains, and never-started jobs alike. The slot
 * breakdown (live, dead, unstarted) is computed regardless of class so
 * the re-adopting reader can render only slots that exist: a
 * never-started slot produces no ghost row.
 */
export function classifyLedgerEntry(
	entry: JobsLedgerEntry,
	isAlive: LivenessChecker = defaultLivenessChecker,
): LedgerEntryClassification {
	const liveSlots: number[] = [];
	const deadSlots: number[] = [];
	const unstartedSlots: number[] = [];
	for (const slot of entry.slots) {
		if (slot.pid === undefined) unstartedSlots.push(slot.slot);
		else if (isAlive(slot.pid)) liveSlots.push(slot.slot);
		else deadSlots.push(slot.slot);
	}
	const klass: LedgerEntryClass = entry.settle ? "settled" : liveSlots.length > 0 ? "live" : "dead";
	return { entry, klass, liveSlots, deadSlots, unstartedSlots };
}

/**
 * Classify every entry of a ledger, in file order.
 */
export function classifyLedgerEntries(ledger: JobsLedgerFile, isAlive?: LivenessChecker): LedgerEntryClassification[] {
	return ledger.entries.map((entry) => classifyLedgerEntry(entry, isAlive));
}

/**
 * Converge a writer's in-memory ledger state with the on-disk state a
 * sibling instance on the same session identity may have advanced
 * while this writer held stale state: the field-wise union the
 * read-merge-write discipline runs before every atomic write. Disk-only
 * entries are the sibling's and ride through; memory-only entries are
 * appended; a shared entry merges field-wise so nothing a sibling
 * recorded regresses: the terminal status wins over a stale running
 * one, the settle record survives whichever side holds it (memory's
 * own observation wins when both hold one, matching the settle's
 * exactly-once write), collected unions, and slots union by index with
 * defined spawn facts and terminal outcomes preferred. A sidecar whose
 * envelope names a different session identity is foreign residue on
 * this identity's path, and the writer's own state replaces it whole.
 */
export function mergeJobsLedgerState(disk: JobsLedgerFile, memory: JobsLedgerFile): JobsLedgerFile {
	const merged = createJobsLedger(memory.sessionFile);
	if (disk.sessionFile !== memory.sessionFile) {
		merged.entries.push(...memory.entries);
		return merged;
	}
	const memoryById = new Map(memory.entries.map((entry) => [entry.id, entry]));
	for (const diskEntry of disk.entries) {
		const memoryEntry = memoryById.get(diskEntry.id);
		merged.entries.push(memoryEntry ? mergeLedgerEntries(diskEntry, memoryEntry) : diskEntry);
	}
	const carriedIds = new Set(disk.entries.map((entry) => entry.id));
	for (const memoryEntry of memory.entries) {
		if (!carriedIds.has(memoryEntry.id)) merged.entries.push(memoryEntry);
	}
	return merged;
}

/** Field-wise union of one entry both sides hold; identity fields are equal in practice and memory's copy wins. */
function mergeLedgerEntries(disk: JobsLedgerEntry, memory: JobsLedgerEntry): JobsLedgerEntry {
	const merged: JobsLedgerEntry = {
		id: memory.id,
		mode: memory.mode,
		status: memory.status !== "running" ? memory.status : disk.status,
		agentNames: [...memory.agentNames],
		taskPreview: memory.taskPreview,
		startedAt: memory.startedAt,
		sessionFile: memory.sessionFile,
		slots: mergeLedgerSlots(disk.slots, memory.slots),
		collected: disk.collected || memory.collected,
	};
	const finishedAt = memory.finishedAt ?? disk.finishedAt;
	if (finishedAt !== undefined) merged.finishedAt = finishedAt;
	const settle = memory.settle ?? disk.settle;
	if (settle !== undefined) merged.settle = settle;
	return merged;
}

/** Union of the slot lists both sides hold, by slot index, in memory order with disk-only slots appended. */
function mergeLedgerSlots(disk: JobsLedgerSlot[], memory: JobsLedgerSlot[]): JobsLedgerSlot[] {
	const diskByIndex = new Map(disk.map((slot) => [slot.slot, slot]));
	const merged = memory.map((memorySlot) => {
		const diskSlot = diskByIndex.get(memorySlot.slot);
		return diskSlot ? mergeLedgerSlot(diskSlot, memorySlot) : memorySlot;
	});
	const carriedIndexes = new Set(memory.map((slot) => slot.slot));
	for (const diskSlot of disk) {
		if (!carriedIndexes.has(diskSlot.slot)) merged.push(diskSlot);
	}
	return merged;
}

/** Field-wise union of one slot both sides hold; a defined spawn fact or terminal outcome wins over its absence. */
function mergeLedgerSlot(disk: JobsLedgerSlot, memory: JobsLedgerSlot): JobsLedgerSlot {
	const merged: JobsLedgerSlot = {
		slot: memory.slot,
		agent: memory.agent,
		status: memory.status !== "running" ? memory.status : disk.status,
		startedAt: memory.startedAt,
	};
	const step = memory.step ?? disk.step;
	if (step !== undefined) merged.step = step;
	const pid = memory.pid ?? disk.pid;
	if (pid !== undefined) merged.pid = pid;
	const cwd = memory.cwd ?? disk.cwd;
	if (cwd !== undefined) merged.cwd = cwd;
	const model = memory.model ?? disk.model;
	if (model !== undefined) merged.model = model;
	const thinkingLevel = memory.thinkingLevel ?? disk.thinkingLevel;
	if (thinkingLevel !== undefined) merged.thinkingLevel = thinkingLevel;
	const resultFile = memory.resultFile ?? disk.resultFile;
	if (resultFile !== undefined) merged.resultFile = resultFile;
	const procStartTime = memory.procStartTime ?? disk.procStartTime;
	if (procStartTime !== undefined) merged.procStartTime = procStartTime;
	const finishedAt = memory.finishedAt ?? disk.finishedAt;
	if (finishedAt !== undefined) merged.finishedAt = finishedAt;
	const exitCode = memory.exitCode ?? disk.exitCode;
	if (exitCode !== undefined) merged.exitCode = exitCode;
	const stopReason = memory.stopReason ?? disk.stopReason;
	if (stopReason !== undefined) merged.stopReason = stopReason;
	return merged;
}

/**
 * Reconstruct the DetachedJobSnapshot shape a re-adopting instance
 * upserts into the shared detached-job array, so a re-adopted job
 * renders identically to a never-reloaded dispatch: the entry's
 * identity fields verbatim and one per-slot node per started slot,
 * carrying the snapshot node's display fields (agent, step, status,
 * startedAt, finishedAt, cwd, model, thinkingLevel). The ledger-only
 * spawn facts (pid, resultFile) and the streaming fields the ledger
 * deliberately does not persist (activity, thinkingLog, usage,
 * result) stay absent, the same optional-field shape snapshots
 * published before that wiring produce.
 */
export function ledgerEntryToDetachedSnapshot(entry: JobsLedgerEntry): DetachedJobSnapshot {
	const snapshot: DetachedJobSnapshot = {
		id: entry.id,
		mode: entry.mode,
		status: entry.status,
		agentNames: [...entry.agentNames],
		taskPreview: entry.taskPreview,
		startedAt: entry.startedAt,
		agents: entry.slots.map((slot): DispatchAgentNode => {
			const node: DispatchAgentNode = {
				agent: slot.agent,
				status: slot.status,
				startedAt: slot.startedAt,
			};
			if (slot.step !== undefined) node.step = slot.step;
			if (slot.finishedAt !== undefined) node.finishedAt = slot.finishedAt;
			if (slot.cwd !== undefined) node.cwd = slot.cwd;
			if (slot.model !== undefined) node.model = slot.model;
			if (slot.thinkingLevel !== undefined) node.thinkingLevel = slot.thinkingLevel;
			return node;
		}),
	};
	if (entry.finishedAt !== undefined) snapshot.finishedAt = entry.finishedAt;
	return snapshot;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isLedgerMode(value: unknown): value is JobsLedgerMode {
	return value === "single" || value === "parallel" || value === "chain";
}

function isLedgerStatus(value: unknown): value is JobsLedgerStatus {
	return value === "running" || value === "done" || value === "failed";
}

function isLedgerSettleStatus(value: unknown): value is JobsLedgerSettleStatus {
	return value === "done" || value === "failed";
}

function isLedgerSettleSource(value: unknown): value is JobsLedgerSettleSource {
	return value === "parent" || value === "child" || value === "liveness";
}

function isStringArray(value: unknown): value is string[] {
	return Array.isArray(value) && value.every((candidate) => typeof candidate === "string");
}

/**
 * Normalize one parsed entry, or null when a recognized field is
 * malformed: the reader keeps what it can vouch for and refuses the
 * rest rather than re-adopting a shape it does not understand.
 */
function parseLedgerEntry(candidate: unknown): JobsLedgerEntry | null {
	if (!isRecord(candidate)) return null;
	const id = candidate.id;
	const mode = candidate.mode;
	const status = candidate.status;
	const agentNames = candidate.agentNames;
	const taskPreview = candidate.taskPreview;
	const startedAt = candidate.startedAt;
	const sessionFile = candidate.sessionFile;
	const slotsRaw = candidate.slots;
	const collected = candidate.collected;
	if (typeof id !== "string" || !isLedgerMode(mode) || !isLedgerStatus(status)) return null;
	if (!isStringArray(agentNames) || typeof taskPreview !== "string") return null;
	if (typeof startedAt !== "number" || typeof sessionFile !== "string") return null;
	if (!Array.isArray(slotsRaw) || typeof collected !== "boolean") return null;
	const slots: JobsLedgerSlot[] = [];
	for (const slotCandidate of slotsRaw) {
		const slot = parseLedgerSlot(slotCandidate);
		if (!slot) return null;
		slots.push(slot);
	}
	const settle = parseLedgerSettleRecord(candidate.settle);
	if (settle === null) return null;
	const finishedAt = candidate.finishedAt;
	if (finishedAt !== undefined && typeof finishedAt !== "number") return null;
	const entry: JobsLedgerEntry = {
		id,
		mode,
		status,
		agentNames: [...agentNames],
		taskPreview,
		startedAt,
		sessionFile,
		slots,
		collected,
	};
	if (finishedAt !== undefined) entry.finishedAt = finishedAt;
	if (settle !== undefined) entry.settle = settle;
	return entry;
}

/** Normalize one parsed slot, or null when a recognized field is malformed. */
function parseLedgerSlot(candidate: unknown): JobsLedgerSlot | null {
	if (!isRecord(candidate)) return null;
	const slot = candidate.slot;
	const agent = candidate.agent;
	const status = candidate.status;
	const startedAt = candidate.startedAt;
	if (typeof slot !== "number" || typeof agent !== "string") return null;
	if (!isLedgerStatus(status) || typeof startedAt !== "number") return null;
	const step = candidate.step;
	const pid = candidate.pid;
	const cwd = candidate.cwd;
	const model = candidate.model;
	const thinkingLevel = candidate.thinkingLevel;
	const resultFile = candidate.resultFile;
	const finishedAt = candidate.finishedAt;
	const exitCode = candidate.exitCode;
	const stopReason = candidate.stopReason;
	if (step !== undefined && typeof step !== "number") return null;
	if (pid !== undefined && typeof pid !== "number") return null;
	if (cwd !== undefined && typeof cwd !== "string") return null;
	if (model !== undefined && typeof model !== "string") return null;
	if (thinkingLevel !== undefined && typeof thinkingLevel !== "string") return null;
	if (resultFile !== undefined && typeof resultFile !== "string") return null;
	const procStartTime = candidate.procStartTime;
	if (procStartTime !== undefined && typeof procStartTime !== "number") return null;
	if (finishedAt !== undefined && typeof finishedAt !== "number") return null;
	if (exitCode !== undefined && typeof exitCode !== "number") return null;
	if (stopReason !== undefined && typeof stopReason !== "string") return null;
	const node: JobsLedgerSlot = {
		slot,
		agent,
		status,
		startedAt,
	};
	if (step !== undefined) node.step = step;
	if (pid !== undefined) node.pid = pid;
	if (cwd !== undefined) node.cwd = cwd;
	if (model !== undefined) node.model = model;
	if (thinkingLevel !== undefined) node.thinkingLevel = thinkingLevel;
	if (resultFile !== undefined) node.resultFile = resultFile;
	if (procStartTime !== undefined) node.procStartTime = procStartTime;
	if (finishedAt !== undefined) node.finishedAt = finishedAt;
	if (exitCode !== undefined) node.exitCode = exitCode;
	if (stopReason !== undefined) node.stopReason = stopReason;
	return node;
}

/**
 * Normalize one parsed settle record: undefined when the field is
 * absent (an unsettled entry), null when present but malformed (the
 * containing entry is refused), the record otherwise.
 */
function parseLedgerSettleRecord(candidate: unknown): JobsLedgerSettleRecord | null | undefined {
	if (candidate === undefined) return undefined;
	if (!isRecord(candidate)) return null;
	const status = candidate.status;
	const settledAt = candidate.settledAt;
	const source = candidate.source;
	const resultSummary = candidate.resultSummary;
	const error = candidate.error;
	if (!isLedgerSettleStatus(status) || typeof settledAt !== "number") return null;
	if (!isLedgerSettleSource(source) || typeof resultSummary !== "string") return null;
	if (error !== undefined && typeof error !== "string") return null;
	const record: JobsLedgerSettleRecord = {
		status,
		settledAt,
		source,
		resultSummary,
	};
	if (error !== undefined) record.error = error;
	return record;
}
