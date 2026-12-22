/**
 * fence-ask channel: the filesystem half of the forwarded-ask channel
 *
 * Unit FENCE-1-3's consumer obligations over the pure contracts in
 * ask-wire.ts and grant-ledger.ts, in one fs-bearing module:
 *
 * - createForwardingRootDirs creates the forwarding root, requests/,
 *   and responses/ at mode 0700, discharging the F4 obligation (an
 *   other-user-readable root would publish every request's token,
 *   paths, and provenance). The server calls it once per process at
 *   the first spawn; nothing else creates channel directories.
 * - writeForwardedAsk / writeForwardedDecision are the atomic writes:
 *   each body lands through a temporary file and a rename, so the
 *   other side never reads a half-written message. Both validate
 *   through the wire constructors and throw on programmer error.
 * - readForwardedDecision is the child's echo-checked decision read:
 *   missing file, unparseable body, or a mismatched echo all return
 *   null and the caller keeps waiting. The echo check is the accident
 *   guard, not integrity (the ask-wire header carries the same-user
 *   residual).
 * - forwardOutOfScopeAsk is the child-side flow the fence's headless
 *   branch and the nested proxy both run: write the ask, poll within
 *   the wait bound, and resolve into applied (onGrant fired once),
 *   denied, timeout, or failed, each non-applied outcome carrying the
 *   actionable fail-closed reason naming the tool, the directory, and
 *   the closed posture. A timeout removes the request file best-
 *   effort; a consumed decision file is removed best-effort. The
 *   reason field is truncated to the wire bound and the optional
 *   command member normalizes at the same boundary (absent or empty
 *   writes no member, a present value head-keep slices to the bound,
 *   the audit-field cap), so an over-bound command cannot throw the
 *   validated write and turn a legitimate ask into a failed flow; the
 *   identity fields are display-at-most and the parent's prompt never
 *   trusts them.
 * - serveForwardingRootTick is one parent-side sweep: expire stale
 *   hosts first (their files go with them), sweep orphaned files by
 *   age, then walk the request files oldest-first (review 17 DC-1:
 *   prompting is serial, so the longest-waiting ask surfaces first;
 *   the accepted residual and the multi-child knob are stated in
 *   docs/workspace-fence.md). Admittance runs once per id
 *   (pendingRequestLocation): an unknown id admits, an outstanding id
 *   rules through the injected handler (registry-bound provenance in,
 *   boolean ruling or null out), queued and coalesced ids wait, and a
 *   null handler pends entries for staleness instead of dropping
 *   them. Rulings resolve through resolveChildAsk and write one
 *   decision per involved request id; a null ruling (no authority) is
 *   a dropChildAsk eviction with no deny memory, because no authority
 *   ruled. Refused unknown children get silence and a deleted file:
 *   an unregistered identity burns its own wait bound fail-closed.
 * - logServingAskEvent is this module's gated ask-log write (the
 *   EXT-70 hook B): every resolution the serving sweep produces
 *   lands one entry in the machine-local ask log through ask-log.ts.
 *   ruleOnOutstanding logs ask-ruled with the ruling and the session
 *   grant it produced, provenance from promptProvenanceForRequest,
 *   and a null ruling logs ask-dropped with no deny memory; a ruling
 *   whose outstanding target is gone still logs one ask-ruled entry
 *   carrying the ruling and the vanished-asker note, with no effects
 *   and no decision write; the
 *   admit-outcome switch logs ask-auto for granted-dedup,
 *   denied-dedup, and denied-cap (via and reason from the written
 *   wire decision, provenance from the registry's childIdentity,
 *   because these classes never pend and promptProvenanceForRequest
 *   has nothing bound there) and ask-refused for an unknown child
 *   with the provenance honestly absent; every one of these sites
 *   whose code path holds a parsed ask also carries the ask's command
 *   member (the wire's audit field), honestly absent when the ask
 *   rode none; the eviction paths parse
 *   the ask file before deleteAskFile so expireStaleAsks-driven
 *   ask-dropped entries carry the tool, directory, evidence, command,
 *   and the registry provenance, each honestly absent when the file no
 *   longer describes the ask or the child is no longer registered.
 *   The eviction read is gated alongside the write, so a gate-off
 *   tick performs zero reads on the stale-eviction path. Every
 *   write is gated on FENCE_ASK_LOG (zero I/O when off),
 *   fail-safe (a log failure never changes a sweep outcome), and
 *   redacts the ask's child token and the served root in raw and
 *   JSON-escaped spelling, so a middle logging a grandchild's ask
 *   never serializes the grandchild's token. The aged orphan-file
 *   sweeps stay unlogged by design: their evictions were already
 *   logged under the inserts above, or the files are never-admitted
 *   garbage.
 * - askPromptTitle composes the ctx.ui prompt title from the ask and
 *   the provenance, naming the child, the dispatch label, the resolved
 *   path, and the ask evidence, ending in the Allow? question; the
 *   resolved path escapes through escapeControlBytesForDisplay at the
 *   title join, while the ask reason body arrives control-safe from
 *   composeForwardedAskReason and is not re-escaped.
 * - composeForwardedAskReason is the pinned reason-body grammar's
 *   single composition point (EXT-69 Part B: candidate, then classes
 *   and scope detail, then the labeled command text), escaping the
 *   head members' and the command text's C0 control bytes at that
 *   point (the budget arithmetic consumes the escaped head's length)
 *   and middle-eliding an over-bound
 *   command text with the explicit marker under MAX_REASON_LENGTH;
 *   escapeControlBytesForDisplay is the same control-escape helper the
 *   fence's interactive danger title applies at its own composition
 *   point.
 *
 * Nested dispatch (report 13 DC-1, designed within the wire
 * contracts): a dispatched child that dispatches its own children
 * mints and serves its own root (serve.ts starts the server there)
 * and proxies unresolved grandchild asks UP through the ordinary
 * child-ask channel under its own token (childProxyHandler in
 * serve.ts). The top prompts once per proxied ask with the middle's
 * registry identity; the grandchild's identity and evidence ride the
 * reason field as display content; the resulting grant binds the
 * grandchild in the middle's ledger and never touches the middle's
 * own verdict set. Caps stay bounded per hop: the middle's token
 * carries 1 outstanding + 3 queue at the top regardless of how many
 * grandchildren proxy through it. The pass-through alternative (the
 * grandchild writing straight into the top's root) was rejected: the
 * top's ledger does not know the grandchild token, and a cross-
 * process registration surface would multiply the prompt caps.
 *
 * Same-user wall (stated, not claimed away): every function here is
 * honest file I/O under the tmpdir subtree both fence sides already
 * allow. Any same-user process that learns the root can forge requests
 * or responses; the 0700 mode, the unguessable root name, and the
 * token registry raise the cost against accidents and processes that
 * have not learned the root, and no integrity wall is claimed.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { randomUUID } from "node:crypto";
import {
	ASK_FILE_SUFFIX,
	MAX_REASON_LENGTH,
	POLL_INTERVAL_MS,
	askFileName,
	createForwardedAsk,
	createForwardedDecision,
	decisionMatchesRequest,
	forwardingRequestsDir,
	forwardingResponsesDir,
	parseForwardedAsk,
	parseForwardedDecision,
	serializeForwardedAsk,
	serializeForwardedDecision,
} from "./ask-wire.ts";
import type { DecisionVia, ForwardedAsk, ForwardedDecision } from "./ask-wire.ts";

// The validated provisioning reader lives in ask-wire.ts beside the
// env keys it reads; this re-export keeps the existing importers on
// their ask-channel import path while ask-log.ts consumes ask-wire
// directly, so no ask-log-to-ask-channel module edge exists.
export { childProvisioningFromEnv } from "./ask-wire.ts";
import {
	ASK_HOST_STALE_MS,
	admitChildAsk,
	childIdentity,
	dropChildAsk,
	expireStaleAsks,
	pendingRequestLocation,
	promptProvenanceForRequest,
	resolveChildAsk,
} from "./grant-ledger.ts";
import type { AskPromptProvenance } from "./grant-ledger.ts";
import { askLogGateEnabled, logAskEvent } from "./ask-log.ts";
import type { AskLogEntry, AskLogProvenance } from "./ask-log.ts";

/** The default wait between response polls inside the child flow. */
const FLOW_POLL_MS = POLL_INTERVAL_MS;

function defaultSleep(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

function describeError(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function atomicWriteFileSync(filePath: string, body: string): void {
	const tmp = `${filePath}.tmp-${randomUUID()}`;
	fs.writeFileSync(tmp, body);
	fs.renameSync(tmp, filePath);
}

/**
 * Create the forwarding root and its requests/ and responses/
 * subdirectories at mode 0700 (the F4 consumer obligation). Idempotent:
 * an existing tree is tolerated and nothing is chmod'ed, because the
 * server creates the tree once per process before any child exists.
 */
export function createForwardingRootDirs(root: string): void {
	fs.mkdirSync(root, { recursive: true, mode: 0o700 });
	fs.mkdirSync(forwardingRequestsDir(root), { recursive: true, mode: 0o700 });
	fs.mkdirSync(forwardingResponsesDir(root), { recursive: true, mode: 0o700 });
}

/** Atomically write one validated ask into requests/. */
export function writeForwardedAsk(root: string, ask: ForwardedAsk): void {
	const valid = createForwardedAsk(ask);
	const name = askFileName(valid.requestId);
	if (name === null) throw new TypeError("forwarded ask request id must be a uuid v4 string");
	atomicWriteFileSync(path.join(forwardingRequestsDir(root), name), serializeForwardedAsk(valid));
}

/** Atomically write one validated decision into responses/. */
export function writeForwardedDecision(root: string, decision: ForwardedDecision): void {
	const valid = createForwardedDecision(decision);
	const name = askFileName(valid.requestId);
	if (name === null) throw new TypeError("forwarded decision request id must be a uuid v4 string");
	atomicWriteFileSync(path.join(forwardingResponsesDir(root), name), serializeForwardedDecision(valid));
}

function readFileSyncOrNull(filePath: string): string | null {
	try {
		return fs.readFileSync(filePath, "utf8");
	} catch {
		return null;
	}
}

/**
 * Read and echo-check the decision for one request: the response file
 * named after the request id, wire-parsed, honoring only decisions
 * whose echo fields match this child's this request. Anything else
 * (missing file, bad body, foreign echo) returns null.
 */
export function readForwardedDecision(
	root: string,
	requestId: string,
	childToken: string,
): ForwardedDecision | null {
	const name = askFileName(requestId);
	if (name === null) return null;
	const text = readFileSyncOrNull(path.join(forwardingResponsesDir(root), name));
	if (text === null) return null;
	const decision = parseForwardedDecision(text);
	if (decision === null) return null;
	return decisionMatchesRequest(decision, requestId, childToken) ? decision : null;
}

/** The uuid request ids currently sitting in requests/. */
export function requestIdsIn(root: string): string[] {
	let names: string[];
	try {
		names = fs.readdirSync(forwardingRequestsDir(root));
	} catch {
		return [];
	}
	const ids: string[] = [];
	for (const name of names) {
		if (!name.endsWith(ASK_FILE_SUFFIX)) continue;
		const id = name.slice(0, name.length - ASK_FILE_SUFFIX.length);
		if (askFileName(id) === name) ids.push(id);
	}
	return ids;
}

/** Best-effort removal of one request file; missing is fine. */
export function deleteAskFile(root: string, requestId: string): void {
	const name = askFileName(requestId);
	if (name === null) return;
	try {
		fs.unlinkSync(path.join(forwardingRequestsDir(root), name));
	} catch {
		// The sweep or the eviction path may already have removed it.
	}
}

/** Best-effort removal of one response file; missing is fine. */
export function deleteDecisionFile(root: string, requestId: string): void {
	const name = askFileName(requestId);
	if (name === null) return;
	try {
		fs.unlinkSync(path.join(forwardingResponsesDir(root), name));
	} catch {
		// The child may have consumed and removed it already.
	}
}

/** One child-side forward flow's resolution. */
export type ForwardFlowOutcome =
	| { status: "applied"; decision: ForwardedDecision }
	| { status: "denied"; decision: ForwardedDecision; blockReason: string }
	| { status: "timeout"; blockReason: string }
	| { status: "failed"; blockReason: string };

/** Everything forwardOutOfScopeAsk needs from its caller. */
export interface ForwardFlowOptions {
	/** The forwarding root (env provisioning or the caller's root). */
	root: string;
	/** This child's spawn token. */
	childToken: string;
	/** The gated tool whose call asked (display on the parent prompt). */
	toolName: string;
	/** The derived grant-scope directory (the grant-key contract). */
	directory: string;
	/** The ask evidence rendered in the prompt body (truncated). */
	reason: string;
	/**
	 * The gated bash command's full chained line (the audit half),
	 * riding the wire's optional command member for the serving-side
	 * ask-log entries; omitted for path-tool asks. Normalized at this
	 * boundary like the reason: absent or empty writes no member, and a
	 * present value is head-keep sliced to MAX_REASON_LENGTH, matching
	 * the audit-field cap the parent-own entries log under.
	 */
	command?: string;
	/** Honest self-description, display-at-most on the parent side. */
	identityAgentName: string;
	/** Honest self-description, display-at-most on the parent side. */
	identityDispatchLabel: string;
	/** The bounded wait; the fence branch passes resolveAskWaitMs(env). */
	waitMs: number;
	/** Poll spacing; defaults to the GPS-calibrated bound. */
	pollMs?: number;
	/** Called once with the granted root when the ruling is a grant. */
	onGrant?: (grantedRoot: string) => void;
	/** Injectable pause for suites; defaults to a real timer. */
	sleep?: (ms: number) => Promise<void>;
}

/**
 * Run one child-side forwarded ask to resolution: write the ask, poll
 * the bounded wait, honor only echo-matching decisions, and resolve
 * into applied, denied, timeout, or failed. Never throws: channel I/O
 * failures resolve into the failed outcome with the actionable
 * fail-closed reason, because the caller is a tool_call branch whose
 * contract is pass or block, never a crash.
 */
export async function forwardOutOfScopeAsk(options: ForwardFlowOptions): Promise<ForwardFlowOutcome> {
	const { root, childToken, toolName, directory, identityAgentName, identityDispatchLabel, waitMs } = options;
	const pollMs = options.pollMs ?? FLOW_POLL_MS;
	const pause = options.sleep ?? defaultSleep;
	const requestId = randomUUID();
	const reason = options.reason.slice(0, MAX_REASON_LENGTH);
	const command =
		typeof options.command === "string" && options.command.length > 0
			? options.command.slice(0, MAX_REASON_LENGTH)
			: undefined;
	try {
		writeForwardedAsk(root, {
			requestId,
			childToken,
			agentName: identityAgentName,
			dispatchLabel: identityDispatchLabel,
			toolName,
			resolvedPath: directory,
			reason,
			...(command === undefined ? {} : { command }),
			askedAt: Date.now(),
		});
	} catch (error) {
		return {
			status: "failed",
			blockReason: `${toolName} blocked by the workspace-fence: the ask-forwarding channel is unusable for ${directory} under ${root}: ${describeError(error)}; the call fails closed`,
		};
	}
	const startedAt = performance.now();
	const deadline = startedAt + waitMs;
	while (performance.now() < deadline) {
		await pause(pollMs);
		const decision = readForwardedDecision(root, requestId, childToken);
		if (decision !== null) {
			deleteDecisionFile(root, requestId);
			if (decision.decision === "grant") {
				options.onGrant?.(decision.grantedRoot ?? directory);
				return { status: "applied", decision };
			}
			return {
				status: "denied",
				decision,
				blockReason: `${toolName} blocked by the workspace-fence: the forwarded ask for ${directory} was denied via ${decision.via}: ${decision.reason}; the call fails closed`,
			};
		}
	}
	deleteAskFile(root, requestId);
	return {
		status: "timeout",
		blockReason: `${toolName} blocked by the workspace-fence: the forwarded ask for ${directory} received no decision from the parent session within ${waitMs} ms; no authority ruled, so the call fails closed`,
	};
}

/**
 * A denial whose provenance crosses a proxy hop: the ruling surface
 * answers false with the via the ruling authority used and its own
 * reason text, so the ledger below the hop can honor the wire's
 * cap-versus-user distinction instead of flattening every denial into
 * the user's word. Plain boolean answers keep their meaning: true is
 * a grant, false is the user's refusal.
 */
export interface RuledDenial {
	answer: false;
	via: DecisionVia;
	reason: string;
}

/** The ruling surface the serving tick calls for outstanding asks. */
export type AskRulingHandler = (
	ask: ForwardedAsk,
	provenance: AskPromptProvenance,
) => Promise<boolean | RuledDenial | null>;

/** Everything one serving sweep needs from its caller. */
export interface TickOptions {
	/** The forwarding root to serve. */
	root: string;
	/**
	 * The ruling surface: boolean or structured denial for answered,
	 * null for no authority (drops the entry without deny memory). Null
	 * handler means this process has no prompting surface: outstanding
	 * entries pend for the staleness bound instead of being ruled or
	 * dropped.
	 */
	handler: AskRulingHandler | null;
	/** Injectable clock; defaults to Date.now. */
	now?: () => number;
	/** The staleness bound; defaults to the locked host bound. */
	maxAge?: number;
	/**
	 * Suite probe firing immediately before the eviction's gated read,
	 * once per read attempt with the evicted request id: a gate-off
	 * tick never reaches the read, which is how the zero-read pin
	 * observes the gate. Production callers omit it.
	 */
	probeEvictionRead?: (requestId: string) => void;
}

/** What one serving sweep did, for pins and diagnostics. */
export interface TickSummary {
	prompted: number;
	resolved: number;
	dropped: number;
	refused: number;
	servedDedup: number;
	servedDeny: number;
	swept: number;
	unparseable: number;
}

/**
 * The registry-bound provenance for one auto-resolved ask: the spawn
 * registry's identity for the ask's token plus the parsed ask's own
 * grant-scope directory. The auto classes (dedup, cap) never pend,
 * so promptProvenanceForRequest has no binding for them and this is
 * the capture that works; null only when the registry has no
 * identity for the token.
 */
function servingProvenanceFor(ask: ForwardedAsk): AskLogProvenance | null {
	const identity = childIdentity(ask.childToken);
	if (identity === undefined) return null;
	return { agentName: identity.agentName, dispatchLabel: identity.dispatchLabel, directory: ask.resolvedPath };
}

/**
 * One gated serving-loop log write: the gate is checked here so a
 * disabled log performs zero work, and the call is wrapped so no
 * future failure-posture change in ask-log.ts can throw into the
 * sweep. The redact list carries the ask's child token and the
 * served root, whichever role logs: a middle proxying a grandchild's
 * ask never serializes the grandchild's token, and no serving entry
 * carries a forwarding root path.
 */
function logServingAskEvent(entry: AskLogEntry, redact: string[]): void {
	if (!askLogGateEnabled()) return;
	try {
		logAskEvent(entry, { redact });
	} catch {
		// logAskEvent is fail-safe (it warns and never throws); this
		// guard keeps the sweep's outcomes independent of the module's
		// failure posture even if that contract drifts.
	}
}

/**
 * One parent-side sweep of the forwarding root: staleness first, then
 * orphan-file sweeps, then every request file through the admit-once
 * guard. Never throws on file-level surprises: unreadable and
 * unparseable files are skipped or dropped fail-closed, and the next
 * sweep self-heals.
 */
export async function serveForwardingRootTick(options: TickOptions): Promise<TickSummary> {
	const root = options.root;
	const nowMs = (options.now ?? Date.now)();
	const maxAge = options.maxAge ?? ASK_HOST_STALE_MS;
	const summary: TickSummary = {
		prompted: 0,
		resolved: 0,
		dropped: 0,
		refused: 0,
		servedDedup: 0,
		servedDeny: 0,
		swept: 0,
		unparseable: 0,
	};
	for (const evictedId of expireStaleAsks(nowMs, maxAge)) {
		const name = askLogGateEnabled() ? askFileName(evictedId) : null;
		if (name !== null) options.probeEvictionRead?.(evictedId);
		const text = name === null ? null : readFileSyncOrNull(path.join(forwardingRequestsDir(root), name));
		const evictedAsk = text === null ? null : parseForwardedAsk(text);
		logServingAskEvent(
			{
				surface: "serving",
				kind: "ask-dropped",
				tool: evictedAsk?.toolName,
				directory: evictedAsk?.resolvedPath,
				evidence: evictedAsk?.reason,
				command: evictedAsk?.command,
				provenance: evictedAsk === null ? null : servingProvenanceFor(evictedAsk),
			},
			evictedAsk === null ? [root] : [evictedAsk.childToken, root],
		);
		deleteAskFile(root, evictedId);
	}
	const sweepAgeMs = maxAge * 2;
	sweepAgedRequestFiles(root, nowMs, sweepAgeMs, summary);
	sweepAgedResponseFiles(root, nowMs, sweepAgeMs, summary);
	// Bound-aware ordering (review 17 DC-1): prompting is serial, so the
	// walk surfaces the longest-waiting ask first; equal mtimes keep
	// readdir order, and unstatable files sort last rather than blocking
	// the sweep.
	const orderedRequests = requestIdsIn(root)
		.map((requestId) => {
			const name = askFileName(requestId);
			if (name === null) return { requestId, name, mtimeMs: Number.POSITIVE_INFINITY };
			try {
				return { requestId, name, mtimeMs: fs.statSync(path.join(forwardingRequestsDir(root), name)).mtimeMs };
			} catch {
				return { requestId, name, mtimeMs: Number.POSITIVE_INFINITY };
			}
		})
		.sort((a, b) => a.mtimeMs - b.mtimeMs);
	for (const { requestId, name } of orderedRequests) {
		const location = pendingRequestLocation(requestId);
		const text = readFileSyncOrNull(path.join(forwardingRequestsDir(root), name));
		if (text === null) continue;
		const ask = parseForwardedAsk(text);
		if (ask === null) {
			if (location === "outstanding") {
				// The ledger awaits a ruling the file can no longer describe:
				// drop it fail-closed rather than prompt without evidence.
				dropChildAsk(requestId);
				deleteAskFile(root, requestId);
				logServingAskEvent({ surface: "serving", kind: "ask-dropped" }, [root]);
				summary.unparseable++;
			}
			continue;
		}
		if (location === "outstanding") {
			await ruleOnOutstanding(options, ask, requestId, summary);
			continue;
		}
		if (location === "queued" || location === "coalesced") continue;
		const outcome = admitChildAsk(requestId, ask.childToken, ask.resolvedPath, nowMs);
		switch (outcome.kind) {
			case "refused-unknown-child":
				deleteAskFile(root, requestId);
				logServingAskEvent(
					{
						surface: "serving",
						kind: "ask-refused",
						tool: ask.toolName,
						directory: ask.resolvedPath,
						evidence: ask.reason,
						command: ask.command,
						provenance: null,
					},
					[ask.childToken, root],
				);
				summary.refused++;
				break;
			case "granted-dedup":
			case "denied-dedup":
			case "denied-cap": {
				writeForwardedDecision(root, outcome.decision);
				deleteAskFile(root, requestId);
				logServingAskEvent(
					{
						surface: "serving",
						kind: "ask-auto",
						tool: ask.toolName,
						directory: ask.resolvedPath,
						evidence: ask.reason,
						command: ask.command,
						provenance: servingProvenanceFor(ask),
						ruling: {
							decision: outcome.decision.decision,
							via: outcome.decision.via,
							reason: outcome.decision.reason,
						},
					},
					[ask.childToken, root],
				);
				if (outcome.kind === "granted-dedup") summary.servedDedup++;
				else summary.servedDeny++;
				break;
			}
			case "coalesced":
			case "queued":
				break;
			case "outstanding":
				await ruleOnOutstanding(options, ask, requestId, summary);
				break;
		}
	}
	return summary;
}

/**
 * The note carried by a ruling whose outstanding target is gone: the
 * authority did rule, so the audit trail keeps the ruling, but there
 * was no ledger entry left to apply it to and no grant was recorded.
 * The no-target condition leads; the vanished asker is the production
 * cause.
 */
const VANISHED_ASKER_NOTE =
	"ruling landed with no outstanding target: the asker vanished mid-prompt before it was applied";

/**
 * Rule on one outstanding entry through the injected handler, then
 * apply the answer through the ledger and write one decision per
 * involved request id. A null handler pends (staleness will evict);
 * a null answer drops without deny memory; a thrown handler answer is
 * treated as no authority, never as a denial. A structured denial
 * hands its via and reason to the ledger, so a cap denial that
 * crosses a proxy hop stays a cap denial below it instead of
 * recording as the user's word. A ruling whose outstanding target is
 * gone (the asking child exited mid-prompt) still logs one ask-ruled
 * entry carrying the ruling and the vanished-asker note, with no
 * effects, no decision write, and the request file removed with the
 * ruling.
 */
async function ruleOnOutstanding(
	options: TickOptions,
	ask: ForwardedAsk,
	requestId: string,
	summary: TickSummary,
): Promise<void> {
	if (options.handler === null) return;
	const provenance = promptProvenanceForRequest(requestId);
	if (provenance === null) return;
	summary.prompted++;
	const logProvenance: AskLogProvenance = {
		agentName: provenance.agentName,
		dispatchLabel: provenance.dispatchLabel,
		directory: provenance.directory,
	};
	let ruling: boolean | RuledDenial | null;
	try {
		ruling = await options.handler(ask, provenance);
	} catch {
		ruling = null;
	}
	if (ruling === null) {
		logServingAskEvent(
			{
				surface: "serving",
				kind: "ask-dropped",
				tool: ask.toolName,
				directory: ask.resolvedPath,
				evidence: ask.reason,
				command: ask.command,
				provenance: logProvenance,
			},
			[ask.childToken, options.root],
		);
		dropChildAsk(requestId);
		deleteAskFile(options.root, requestId);
		summary.dropped++;
		return;
	}
	const outcome =
		typeof ruling === "boolean"
			? resolveChildAsk(requestId, ruling)
			: resolveChildAsk(requestId, ruling.answer, Date.now(), { via: ruling.via, reason: ruling.reason });
	if (outcome.kind !== "resolved") {
		const decision = (typeof ruling === "boolean" ? ruling : ruling.answer) ? "grant" : "deny";
		const via = typeof ruling === "boolean" ? "user" : ruling.via;
		const composedReason =
			typeof ruling === "boolean" ? VANISHED_ASKER_NOTE : `${VANISHED_ASKER_NOTE}; ${ruling.reason}`;
		logServingAskEvent(
			{
				surface: "serving",
				kind: "ask-ruled",
				tool: ask.toolName,
				directory: ask.resolvedPath,
				evidence: ask.reason,
				command: ask.command,
				provenance: logProvenance,
				ruling: { decision, via, reason: composedReason },
			},
			[ask.childToken, options.root],
		);
		deleteAskFile(options.root, requestId);
		return;
	}
	for (const decision of outcome.decisions) {
		try {
			writeForwardedDecision(options.root, decision);
		} catch {
			continue;
		}
		deleteAskFile(options.root, decision.requestId);
	}
	logServingAskEvent(
		{
			surface: "serving",
			kind: "ask-ruled",
			tool: ask.toolName,
			directory: ask.resolvedPath,
			evidence: ask.reason,
			command: ask.command,
			provenance: logProvenance,
			ruling: {
				decision: outcome.decisions[0].decision,
				via: outcome.decisions[0].via,
				reason: outcome.decisions[0].reason,
			},
			effects:
				outcome.grants.length > 0 ? { sessionGrant: outcome.grants[0].directory } : undefined,
		},
		[ask.childToken, options.root],
	);
	summary.resolved++;
}

/**
 * Remove request files with no ledger entry whose mtime exceeds the
 * sweep age: unparseable garbage, decisions already consumed by their
 * writer, and files whose entry was evicted elsewhere. Files with a
 * live ledger location (queued entries can outlive the sweep age)
 * never sweep.
 */
function sweepAgedRequestFiles(root: string, nowMs: number, sweepAgeMs: number, summary: TickSummary): void {
	for (const requestId of requestIdsIn(root)) {
		if (pendingRequestLocation(requestId) !== null) continue;
		const name = askFileName(requestId);
		if (name === null) continue;
		const filePath = path.join(forwardingRequestsDir(root), name);
		let mtimeMs: number;
		try {
			mtimeMs = fs.statSync(filePath).mtimeMs;
		} catch {
			continue;
		}
		if (nowMs - mtimeMs > sweepAgeMs) {
			try {
				fs.unlinkSync(filePath);
				summary.swept++;
			} catch {
				// Already gone.
			}
		}
	}
}

/** Remove response files older than the sweep age (the GC tier). */
function sweepAgedResponseFiles(root: string, nowMs: number, sweepAgeMs: number, summary: TickSummary): void {
	let names: string[];
	try {
		names = fs.readdirSync(forwardingResponsesDir(root));
	} catch {
		return;
	}
	for (const name of names) {
		const filePath = path.join(forwardingResponsesDir(root), name);
		let mtimeMs: number;
		try {
			mtimeMs = fs.statSync(filePath).mtimeMs;
		} catch {
			continue;
		}
		if (nowMs - mtimeMs > sweepAgeMs) {
			try {
				fs.unlinkSync(filePath);
				summary.swept++;
			} catch {
				// Already gone.
			}
		}
	}
}

/**
 * The reason-body label introducing the command text, the pinned
 * grammar's final field (EXT-69 Part B, shared contract: candidate,
 * then classes and scope detail, then the labeled command text).
 */
export const ASK_REASON_COMMAND_LABEL = "\nCommand: ";

/**
 * The explicit marker an over-bound command text carries at its elided
 * middle: never a silent tail slice, so a long command cannot render a
 * benign prefix (the command name and flags lead the head, trailing
 * operands keep the tail, and the marker labels the evidence partial).
 */
export const ASK_REASON_COMMAND_ELIDED = "[command text elided]";

const CONTROL_BYTE_SPELLINGS = [
	"^@", "^A", "^B", "^C", "^D", "^E", "^F", "^G", "^H", "^I", "^J", "^K", "^L", "^M",
	"^N", "^O", "^P", "^Q", "^R", "^S", "^T", "^U", "^V", "^W", "^X", "^Y", "^Z", "^[",
	"^\\", "^]", "^^", "^_",
];

const CONTROL_BYTE_PATTERN = /[\u0000-\u001f]/g;

/**
 * Spell a text's C0 control bytes (0x00-0x1f, ESC included) as visible
 * caret notation (^M, ^[, ^I), so terminal line-rewrite bytes cannot
 * spoof the visible evidence a user rules on (EXT-69 DC3). Printable
 * bytes pass through unchanged, so ordinary text renders verbatim.
 */
export function escapeControlBytesForDisplay(text: string): string {
	return text.replace(CONTROL_BYTE_PATTERN, (byte) => CONTROL_BYTE_SPELLINGS[byte.charCodeAt(0)]);
}

/**
 * Compose a forwarded ask's reason body under the pinned shared
 * grammar (EXT-69 Part B, cross-referenced by EXT-64 and EXT-70): the
 * escaping candidate first, then the ask evidence's classes and scope
 * detail, then the labeled command text as the final field when one
 * exists. The head members' and the command text's control bytes are
 * escaped at this single composition point, the command budget computed
 * on the escaped head's length, and an over-bound text is middle-elided
 * with the explicit marker, so the composed body stays within
 * MAX_REASON_LENGTH whenever the escaped candidate-and-evidence head
 * leaves room for the label; the bound slices downstream of this point
 * (the flow's write bound and the nested-proxy compose bound) stay
 * no-ops for that flow. A head that alone meets the bound returns
 * unmodified, where the downstream bound slices govern as before.
 *
 * @param candidate The verdict's escaping candidate, the body's lead field.
 * @param askEvidence The ask verdict's policy detail (classes and scope detail).
 * @param commandText The gated command's unchained trigger segment when the gated call carries one (the full line only as the fail-safe fallback when no provenance record exists); omitted for path-tool asks. The full chained line for the audit trail rides the separate wire command member, never this parameter.
 * @returns The composed reason body, at most MAX_REASON_LENGTH characters when the head fits.
 */
export function composeForwardedAskReason(candidate: string, askEvidence: string, commandText?: string): string {
	const safeCandidate = escapeControlBytesForDisplay(candidate);
	const safeEvidence = escapeControlBytesForDisplay(askEvidence);
	const head = `${safeCandidate}: ${safeEvidence}`;
	if (typeof commandText !== "string" || commandText.length === 0) return head;
	const budget = MAX_REASON_LENGTH - head.length - ASK_REASON_COMMAND_LABEL.length;
	if (budget <= 0) return head;
	const safeCommand = escapeControlBytesForDisplay(commandText);
	if (safeCommand.length <= budget) return `${head}${ASK_REASON_COMMAND_LABEL}${safeCommand}`;
	const visible = budget - ASK_REASON_COMMAND_ELIDED.length;
	if (visible <= 0) return head;
	const headKeep = Math.floor(visible / 2);
	const tailKeep = visible - headKeep;
	return `${head}${ASK_REASON_COMMAND_LABEL}${safeCommand.slice(0, headKeep)}${ASK_REASON_COMMAND_ELIDED}${safeCommand.slice(safeCommand.length - tailKeep)}`;
}

/**
 * The ctx.ui prompt title for one forwarded ask (advisor memo F5):
 * provenance comes from the caller's registry-bound lookup, never from
 * the wire fields; the ask's own evidence rides the body, and a body
 * composed by composeForwardedAskReason carries the command text as
 * its final labeled field. The registry directory and dispatch label
 * members escape through the display helper at this surface
 * (defense-in-depth over the mint-point escape in formatTaskPreview,
 * idempotent over already-escaped text; the label is model-derived, the
 * one-line preview of the dispatch task, while agentName stays verbatim
 * as config-minted). Mirrors the fence's interactive title
 * shape, ending in the Allow? question.
 */
export function askPromptTitle(ask: ForwardedAsk, provenance: AskPromptProvenance): string {
	const safeDirectory = escapeControlBytesForDisplay(provenance.directory);
	const safeDispatchLabel = escapeControlBytesForDisplay(provenance.dispatchLabel);
	return `⚠️ ${ask.toolName} outside the allowed scope, requested by child session ${provenance.agentName} (${safeDispatchLabel}):\n\n  ${safeDirectory}\n\n${ask.reason}\n\nAllow?`;
}
