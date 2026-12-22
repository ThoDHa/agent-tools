#!/usr/bin/env node
/**
 * Verdict-matrix suite for the workspace-fence core
 * (extensions/workspace-fence.ts). Plain node, no test framework:
 *
 *   node tests/workspace-fence.test.mjs
 *
 * Requires a resolvable release (PI_MANAGED_INSTALL_ROOT or an
 * argv-walk ancestor): from a bare environment the canary reds loudly
 * rather than passing silently.
 *
 * The gate is an inverted allowlist: a tool-input path is allowed only
 * when EVERY resolution candidate (lexical, kernel-style symlink-plus-
 * dotdot, realpath, write-ahead ancestor), canonicalized before the
 * match (the realpath of its deepest existing ancestor joined with the
 * unresolved tail, falling back to the candidate's own spelling when
 * nothing resolves), lands inside the session cwd subtree, the
 * os.tmpdir() subtree, or one of the PISCOPE_EXTRA_ROOTS entries; any
 * candidate whose canonical form lands outside, and any input the core
 * cannot prove usable, asks. Asking is the fail-closed direction:
 * over-asking is acceptable, silent allowing is not. The match is
 * resolution-authoritative (EXT-72), not spelling-authoritative: a
 * path spelled THROUGH a symlink planted outside the scope allows
 * when every candidate resolves inside a root (the reverse-symlink pin
 * below is the one expectation this flipped from ask), while any
 * candidate whose resolution escapes still asks, so the canonicalizing
 * match admits no file an allowed root's own spelling could not
 * already reach.
 *
 * Fixture trees are mkdtemp'd under os.tmpdir(). Two root modes:
 * real-scope mode (buildAllowedRoots default: fixture cwd + real /tmp,
 * out-of-scope probes hit /etc and the real home) and custom-root mode
 * (a custom tmpRoot that stays empty, so the sibling "outside" fixture
 * is genuinely out of scope and both symlink directions can be planted
 * writable). Tilde cases pass an explicit fixture home; two probes use
 * the real home to pin the default-parameter path. Unicode-space input
 * is normalized exactly like the tools (the boundary-name class: a
 * root whose name contains a unicode space must not match input
 * spelled in the unicode form, because the tool opens the ascii-space
 * sibling). The A5 seal machinery is pinned against fixture install
 * trees (current-version resolution, digest comparison, ask-mode
 * degradation feeding the verdict surface) and against the real
 * release. The DC-1 canary resolves the managed install through its
 * current-version pointer (never a version glob), asserts SHA-256
 * digest pins over the eight transform-bearing release files, and
 * re-proves replication parity against the release's own normalizers
 * on a combinatorial corpus covering every transform axis plus the
 * unicode-space lattice; any resolution miss, unreadable digest-set
 * file, digest drift, or parity break is a HARD suite failure that
 * never skips to green.
 *
 * Corpus scope, by design: the parity corpus covers the base-changing
 * normalizers (utils/paths.js normalizePath, core/tools/path-utils.js
 * resolveToCwd) and does NOT cover the leaf-variant resolvers (such as
 * read.js resolveReadPath's screenshot/NFD/curly-quote fallbacks).
 * Those variants substitute alternative spellings for the final leaf
 * name inside an already-resolved directory; they alter only WHICH
 * entry of a resolved directory the tool opens, never the directory
 * itself, so they cannot move access across a root boundary and a
 * leaf-variant corpus would over-ask without adding closure. The
 * files carrying those variants (read.js, path-utils.js) are
 * digest-pinned by the seal, so any change to them fails the seal and
 * degrades every verdict to ask instead of changing behavior silently.
 *
 * The wiring half of the extension is exercised here as data, without
 * a live session: decidePathToolCall covers the six gated path tools'
 * pass, ask, refusal, and headless-block branches, the default-
 * exported factory is checked for the extension shape pi's loader
 * requires (a function registering on tool_call), and the DC-R1
 * seal-omission semantics are pinned: omitting the seal evaluates the
 * REAL seal once per process (memoized), while explicit injection is
 * honored verbatim.
 *
 * The bash scope pass (unit 1-3, detection layer swapped to the
 * tree-sitter AST by PISCOPE-2-2) is exercised the same way:
 * scanBashCommand pins the AST extraction (substitution is the
 * presence of expansion nodes the bounded classification cannot
 * clear, with the EXT-68 integer-special safe class recording
 * nothing, the single-quote narrowing and
 * escape-literal semantics; operands extract from word/string pieces,
 * redirect targets, and assignment RHS; quoted prose splits into
 * pieces; executor shapes are position-independent token-stream
 * detection; interposition floors on wrapper identities; ERROR-bearing
 * parses bail; heredocs, comments, grouping, and braces parse to
 * verdicts), decideBashToolCall pins its verdict classes
 * (in-scope pass, out-of-scope ask, substitution bias, ERROR-tree
 * bail, parser-unavailable ask, tilde-user and glob-traversal
 * overrides, device exemption, degraded-seal ask, headless block),
 * the EXT-40 bounded-substitution allowance pins the result-bounded
 * vocabulary (a substitution passes when its inner command gates
 * clean through the same machinery and the inner head's output
 * provably derives from in-scope arguments, never file contents),
 * the sed pattern-first skip pins the EXT-34 incident closure, and
 * the factory handler maps bash events onto the shared ask/block
 * machinery through the async decision seam. PISCOPE-2-3 adds the
 * routed closures (the seam-vocabulary class, the interpreter payload
 * floor, su's long --command form, the CDPATH/FPATH/HISTFILE and LD_
 * loader-family floor), the grammar seal leg (a drifted vendored
 * artifact asks every bash verdict while path verdicts stay governed
 * by the release pins), the grammar-vocabulary completeness gate
 * over the vendored node-types.json, and the re-pin helper's
 * clean-evaluation and refusal pins.
 *
 * The unit 1-2 parent-own grant recorder is pinned at three depths:
 * recordParentOwnGrant's classification classes against real fixture
 * nodes (directory keys itself, file keys its parent, write-ahead
 * tails key their literal dirname, dangling symlinks and trailing
 * separators converge on the containing real directory, symlinked
 * directories key their physical self, idempotent re-recording,
 * unusable candidates record nothing); the escapingCandidate verdict
 * field (set on candidate-bearing asks, absent on allows, degraded
 * asks, and unusable input) and the grantCandidate field it feeds on
 * the ask decision; and the factory wiring end to end, where an
 * approved out-of-scope handler call records the derived grant into
 * the fence-ask ledger and refusals, headless blocks, and repeat
 * approvals record nothing.
 *
 * The unit 1-3 headless forward branch is pinned the same three ways:
 * the decision data (a candidate-bearing headless block carries
 * grantCandidate and askEvidence for the factory's forward branch;
 * degraded-seal and substitution blocks carry neither candidate, so
 * they block without forwarding); forwardHeadlessAsk against the real
 * channel (an applied grant passes the call, lands the dual-form root
 * in appliedSelfGrants, admits through childScopedAllowedRoots, keys
 * form-aware with the candidate and evidence in the prompt body, and
 * denials, timeouts, and channel failures block fail-closed naming
 * tool, directory, and posture); and the factory wiring end to end,
 * where a provisioned headless child's out-of-scope call forwards,
 * the ruling maps onto pass or block, the grant feeds the next
 * verdict with no second round-trip, a candidate-less ask never
 * writes a request file, and an unprovisioned call keeps the plain
 * headless remedy block.
 */

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { fileURLToPath, pathToFileURL } from "node:url";
import cwdScopeGate, {
	EXTRA_ROOTS_ENV,
	FENCE_CONFIG_FILE,
	FENCE_DISABLE_ENV,
	FENCE_LOCAL_CONFIG_FILE,
	FENCE_ASK_CHOICES,
	GATED_BASH_TOOLS,
	GATED_PATH_TOOLS,
	RELEASE_DIGEST_PINS,
	SEAL_DIGEST_FILES,
	buildAllowedRoots,
	canonicalizeScopeCandidate,
	computeFileDigest,
	decideBashToolCall,
	decidePathToolCall,
	expandTilde,
	evaluateGrammarSealState,
	evaluateSealState,
	fenceExtraRoots,
	fenceExtraRootSources,
	isInsideRoots,
	kernelStyleResolve,
	lexicalResolvePath,
	loadFenceConfigRoots,
	mergeIntoLocalOverlay,
	normalizeToolInputPath,
	parseExtraRoots,
	parseFenceConfig,
	pinFenceLocalOverlayPath,
	resetFenceExtraRoots,
	resetFenceLocalOverlayPath,
	resetGrammarSeal,
	resetSessionSeal,
	resolveRunningRelease,
	childScopedAllowedRoots,
	forwardHeadlessAsk,
	resolveScopeTarget,
	recordParentOwnGrant,
	scanBashCommand,
	sessionGrammarSealState,
	sessionSealState,
} from "../extensions/workspace-fence.ts";
import { appliedSelfGrants, inheritedExtraRootsEnvValue, parentGrantedDirectories, registerLiveChild, resetFenceAskState } from "../extensions/fence-ask/grant-ledger.ts";
import { ASK_WAIT_ENV, CHILD_ASK_ROOT_ENV, CHILD_ASK_TOKEN_ENV, MAX_PATH_LENGTH, MAX_REASON_LENGTH } from "../extensions/fence-ask/ask-wire.ts";
import { FENCE_ASK_LOG_ENV, pinAskLogPath, resetAskLogPath } from "../extensions/fence-ask/ask-log.ts";
import { ASK_REASON_COMMAND_LABEL, composeForwardedAskReason, createForwardingRootDirs, deleteAskFile, requestIdsIn, serveForwardingRootTick } from "../extensions/fence-ask/ask-channel.ts";
import { FENCE_POSTURE_ENV, buildChildPostureEnvValue, childPostureEnvFragment, inheritedPostureDisarms, resetSessionFencePosture, seedSessionFencePosture, sessionFencePostureDisarmed, setSessionFencePosture } from "../extensions/fence-ask/posture.ts";
import {
	BASH_PARSER_INIT_TIMEOUT_MS,
	loadBashParser,
	memoizeAsyncWithRetry,
	verifyGrammarArtifacts,
	withBashParse,
	withInitBudget,
} from "../extensions/fence-ast/bash-parser.ts";
import { GRAMMAR_ARTIFACT_FILES, GRAMMAR_DIGEST_PINS } from "../extensions/fence-ast/grammar-pins.ts";
import { extractGrammarVocabulary, vocabularyIsClean, walkVocabularyGaps } from "../extensions/fence-ast/grammar-vocabulary.ts";
import { computeGrammarPins, computeReleasePins, verifyRepinVocabulary } from "../extensions/fence-ast/re-pin.ts";

// Hermeticity over ambient ask-channel provisioning: the factory handler
// reads PISCOPE_ASK_FORWARDING_ROOT / PISCOPE_ASK_CHILD_TOKEN from the live
// environment on every headless block, so a suite run inside a provisioned
// dispatched child would silently route the handler sections below onto the
// real forward path instead of the unprovisioned fail-closed branch they
// pin. The pair is cleared for the whole suite; the forward section sets
// its own fixture provisioning, and the ambient values are restored at the
// bottom so the process env is left as found.
const ambientAskRoot = process.env[CHILD_ASK_ROOT_ENV];
const ambientAskToken = process.env[CHILD_ASK_TOKEN_ENV];
delete process.env[CHILD_ASK_ROOT_ENV];
delete process.env[CHILD_ASK_TOKEN_ENV];

// Hermeticity over the ask-log gate: with FENCE_ASK_LOG set, every
// handler-driven section below would append entries to the live
// extensions/workspace-fence.asks.jsonl through the factory hook, so
// the gate is cleared for the whole suite the same way; the ask-log
// section sets its own gate value, and the ambient value is restored
// at the bottom so the process env is left as found.
const ambientAskLogGate = process.env[FENCE_ASK_LOG_ENV];
delete process.env[FENCE_ASK_LOG_ENV];

// Hermeticity over the ambient fence posture: every factory invocation
// seeds the converged posture from live process.env, so a suite run
// inside a dispatched child of a disarmed parent (the dispatch stamps
// PISCOPE_FENCE_POSTURE=off into the child env) would flip every armed
// factory pin below onto the disarmed branch, and ambient FENCE_DISABLE
// carries the same exposure for the launch floor. Both are cleared for
// the whole suite; the posture section sets and deletes its own stamp
// values, which compose on the cleared ambient unchanged, and both are
// restored at the bottom so the process env is left as found.
const ambientPostureStamp = process.env[FENCE_POSTURE_ENV];
const ambientFenceDisable = process.env[FENCE_DISABLE_ENV];
delete process.env[FENCE_POSTURE_ENV];
delete process.env[FENCE_DISABLE_ENV];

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

const fixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), "workspace-fence-"));
const cwdDir = path.join(fixtureRoot, "project");
const insideDir = path.join(cwdDir, "inside");
const outsideDir = path.join(fixtureRoot, "outside");
const outsideSubDir = path.join(outsideDir, "sub");
const customTmpDir = path.join(fixtureRoot, "empty-tmp");
const fakeHome = path.join(fixtureRoot, "home");
for (const dir of [insideDir, outsideSubDir, customTmpDir, fakeHome]) {
	fs.mkdirSync(dir, { recursive: true });
}
const colonDir = path.join(fixtureRoot, "colon-typo:");
fs.mkdirSync(colonDir, { recursive: true });
const inFile = path.join(insideDir, "file.txt");
const outFile = path.join(outsideSubDir, "target.txt");
fs.writeFileSync(inFile, "fixture");
fs.writeFileSync(outFile, "fixture");
const linkOut = path.join(cwdDir, "link-out");
const linkIn = path.join(outsideDir, "link-in");
const linkCwd = path.join(fixtureRoot, "link-cwd");
const linkExtra = path.join(fixtureRoot, "link-extra");
fs.symlinkSync(outsideDir, linkOut, "dir");
fs.symlinkSync(inFile, linkIn, "file");
fs.symlinkSync(cwdDir, linkCwd, "dir");
fs.symlinkSync(outsideDir, linkExtra, "dir");
const dangleOut = path.join(cwdDir, "dangle-out");
const dangleChainA = path.join(cwdDir, "dangle-chain-a");
const dangleChainB = path.join(cwdDir, "dangle-chain-b");
const dangleIn = path.join(cwdDir, "dangle-in");
const loopA = path.join(cwdDir, "loop-a");
const loopB = path.join(cwdDir, "loop-b");
fs.symlinkSync(path.join(outsideDir, "new.md"), dangleOut, "file");
fs.symlinkSync("dangle-chain-b", dangleChainA, "file");
fs.symlinkSync(path.join("..", "outside", "chained.md"), dangleChainB, "file");
fs.symlinkSync(path.join(insideDir, "created-here.md"), dangleIn, "file");
fs.symlinkSync("loop-b", loopA, "file");
fs.symlinkSync("loop-a", loopB, "file");

// real-scope mode: the fixture cwd plus the REAL os.tmpdir() subtree;
// /etc and the real home stand in as out-of-scope territory.
const realScopeRoots = buildAllowedRoots(cwdDir);
// custom-root mode: the fixture cwd plus an empty tmp stand-in, so the
// sibling outside fixture is genuinely out of scope.
const customRoots = buildAllowedRoots(cwdDir, [], customTmpDir);

// Hermeticity against a provisioned invocation shell: the factory pins
// in the try below run the handler unprovisioned (plain headless
// blocks, no channel flow), but a shell invoking this suite from
// inside a dispatched child carries the forwarding env, which would
// route the out-of-scope handler pins through the live forward branch
// instead. The snapshot is restored in the try's finally; the
// forward-branch section below sets its own provisioning and
// saves/restores the environment independently.
const handlerSavedAskRoot = process.env[CHILD_ASK_ROOT_ENV];
const handlerSavedAskToken = process.env[CHILD_ASK_TOKEN_ENV];

try {
	// --- tilde expansion pins (pi's tools expand ~ like this:
	// --- dist/utils/paths.js normalizePath, expandTilde default true) --
	check("tilde bare expands to home", expandTilde("~", fakeHome), fakeHome);
	check("tilde slash expands under home", expandTilde("~/x", fakeHome), path.join(fakeHome, "x"));
	check("tilde mid-word stays literal", expandTilde("foo~bar", fakeHome), "foo~bar");
	check("tilde user form stays literal", expandTilde("~other/x", fakeHome), "~other/x");

	// --- pi-parity normalization pins (resolveToCwd's base-changing
	// --- transforms: @-strip, tilde, file:// in that order) -------------
	check("normalize strips one leading @", normalizeToolInputPath("@/abs", fakeHome), "/abs");
	check(
		"normalize strips @ then expands tilde",
		normalizeToolInputPath("@~/x", fakeHome),
		path.join(fakeHome, "x"),
	);
	check("normalize converts file URLs", normalizeToolInputPath("file:///abs", fakeHome), "/abs");
	check("normalize expands bare tilde", normalizeToolInputPath("~", fakeHome), fakeHome);
	check(
		"normalize expands tilde slash",
		normalizeToolInputPath("~/rel", fakeHome),
		path.join(fakeHome, "rel"),
	);
	check("normalize keeps ~user literal", normalizeToolInputPath("~user", fakeHome), "~user");
	check("normalize keeps plain absolute", normalizeToolInputPath("/abs/plain", fakeHome), "/abs/plain");
	check("normalize keeps relative", normalizeToolInputPath("rel/path", fakeHome), "rel/path");
	check("normalize strips @ of bare name", normalizeToolInputPath("@name", fakeHome), "name");
	check("normalize strips only one @", normalizeToolInputPath("@@x", fakeHome), "@x");
	check(
		"normalize converts @-prefixed file URL",
		normalizeToolInputPath("@file:///etc/passwd", fakeHome),
		"/etc/passwd",
	);
	check(
		"normalize converts localhost file URL",
		normalizeToolInputPath("file://localhost/etc", fakeHome),
		"/etc",
	);
	check("normalize maps invalid file URL to unusable", normalizeToolInputPath("file://host/x", fakeHome), null);

	// --- unicode-space normalization (pi's first transform) -------------
	check(
		"normalize replaces unicode spaces with ascii space",
		normalizeToolInputPath("/abs/a\u00A0b", fakeHome),
		"/abs/a b",
	);
	check(
		"normalize replaces U+3000 mid-name",
		normalizeToolInputPath("/abs/a\u3000b/c", fakeHome),
		"/abs/a b/c",
	);
	check(
		"normalize strips @ after unicode conversion",
		normalizeToolInputPath("@\u00A0name", fakeHome),
		" name",
	);
	check(
		"normalize keeps converted tilde-lookalike literal",
		normalizeToolInputPath("~\u2003name", fakeHome),
		"~ name",
	);

	// --- lexical + kernel resolution unit pins --------------------------
	check(
		"lexical resolves relative against cwd",
		lexicalResolvePath(cwdDir, "inside/file.txt", fakeHome),
		inFile,
	);
	check(
		"lexical expands tilde with overridden home",
		lexicalResolvePath(cwdDir, "~/file.txt", fakeHome),
		path.join(fakeHome, "file.txt"),
	);
	check("lexical rejects non-string", lexicalResolvePath(cwdDir, 42, fakeHome), null);
	check("lexical rejects empty string", lexicalResolvePath(cwdDir, "", fakeHome), null);
	check(
		"kernel resolves symlink then dotdot onto the link target's parent",
		kernelStyleResolve(cwdDir, "link-out/../planted", fakeHome),
		path.join(fixtureRoot, "planted"),
	);

	// --- containment helper ---------------------------------------------
	check("exact root match is inside", isInsideRoots(cwdDir, [cwdDir]), true);
	check(
		"prefix sibling is not inside",
		isInsideRoots(`${fixtureRoot}-sibling`, [fixtureRoot]),
		false,
	);
	check(
		"empty root entry does not widen scope",
		isInsideRoots("/etc/passwd", [""]),
		false,
	);

	// --- real-scope mode: cwd subtree and /tmp subtree allow ------------
	check(
		"cwd relative file allows",
		resolveScopeTarget(cwdDir, realScopeRoots, "inside/file.txt").scope,
		"allow",
	);
	check(
		"cwd absolute file allows",
		resolveScopeTarget(cwdDir, realScopeRoots, inFile).scope,
		"allow",
	);
	check(
		"dotdot staying inside cwd allows",
		resolveScopeTarget(cwdDir, realScopeRoots, "inside/../inside/file.txt").scope,
		"allow",
	);
	check(
		"write-ahead tail inside cwd allows",
		resolveScopeTarget(cwdDir, realScopeRoots, "inside/newdir/deeper/new.md").scope,
		"allow",
	);
	check(
		"tmp subtree absolute path allows",
		resolveScopeTarget(cwdDir, realScopeRoots, path.join(os.tmpdir(), "cwd-scope-probe")).scope,
		"allow",
	);
	check(
		"tmp subtree with non-existent tail allows",
		resolveScopeTarget("/etc", buildAllowedRoots("/etc"), path.join(os.tmpdir(), "probe", "new.md"))
			.scope,
		"allow",
	);

	// --- real-scope mode: out-of-scope territory asks -------------------
	check(
		"absolute /etc path asks",
		resolveScopeTarget(cwdDir, realScopeRoots, "/etc/passwd").scope,
		"ask",
	);
	check(
		"real home probe asks",
		resolveScopeTarget(cwdDir, realScopeRoots, path.join(os.homedir(), "piscope-outside-probe"))
			.scope,
		"ask",
	);
	check(
		"tilde path outside fixture home asks (expanded, not lexical)",
		resolveScopeTarget(cwdDir, realScopeRoots, "~/piscope-outside-probe").scope,
		"ask",
	);
	check(
		"bare tilde asks (resolves to real home)",
		resolveScopeTarget(cwdDir, realScopeRoots, "~").scope,
		"ask",
	);

	// --- F1: pi normalization parity against out-of-scope targets -------
	check(
		"at-prefixed absolute asks (tool strips the @)",
		resolveScopeTarget(cwdDir, realScopeRoots, "@/etc/passwd").scope,
		"ask",
	);
	check(
		"at-prefixed tilde asks (strip then expand)",
		resolveScopeTarget(cwdDir, realScopeRoots, "@~/piscope-outside-probe").scope,
		"ask",
	);
	check(
		"file URL outside scope asks (tool converts it to a path)",
		resolveScopeTarget(cwdDir, realScopeRoots, "file:///etc/passwd").scope,
		"ask",
	);
	check(
		"invalid file URL asks (pi's converter throws on it too)",
		resolveScopeTarget(cwdDir, realScopeRoots, "file://host/x").scope,
		"ask",
	);
	const atName = resolveScopeTarget(cwdDir, realScopeRoots, "@name");
	check("relative at-name stays in-cwd literal", atName.scope, "allow");
	check("relative at-name resolves where the tool resolves it", atName.path, path.join(cwdDir, "name"));
	const doubleAt = resolveScopeTarget(cwdDir, realScopeRoots, "@@/etc/passwd");
	check("only one leading @ is stripped (pi parity)", doubleAt.scope, "allow");
	check(
		"double-at remainder stays relative literal",
		doubleAt.path,
		path.join(cwdDir, "@", "etc", "passwd"),
	);

	// --- custom-root mode: escapes and divergence classes ---------------
	check(
		"out-of-scope sibling absolute asks",
		resolveScopeTarget(cwdDir, customRoots, outFile).scope,
		"ask",
	);
	check(
		"symlink escape through planted link asks",
		resolveScopeTarget(cwdDir, customRoots, "link-out/sub/target.txt").scope,
		"ask",
	);
	check(
		"symlink-then-dotdot divergence asks (lexical inside, kernel outside)",
		resolveScopeTarget(cwdDir, customRoots, "link-out/../planted").scope,
		"ask",
	);
	check(
		"dotdot escape above cwd asks",
		resolveScopeTarget(cwdDir, customRoots, "inside/../../../etc/passwd").scope,
		"ask",
	);
	check(
		"write-ahead tail out of scope asks",
		resolveScopeTarget(cwdDir, customRoots, path.join(outsideDir, "not-yet", "new.md")).scope,
		"ask",
	);
	check(
		"reverse symlink (outside link into scope) allows: every candidate canonicalizes inside (resolution decides scope, not spelling)",
		resolveScopeTarget(cwdDir, customRoots, linkIn).scope,
		"allow",
	);

	// --- EXT-72: symlinked spellings of in-scope paths allow ------------
	// The match compares canonical candidates, so an operand spelled
	// through a link planted outside every root (the dev-root topology:
	// link-cwd mirrors the dev root pointing at the managed install)
	// allows when its resolution lands in the session-cwd subtree.
	check(
		"link-cwd operand to an existing file allows",
		resolveScopeTarget(cwdDir, customRoots, path.join(linkCwd, "inside", "file.txt")).scope,
		"allow",
	);
	check(
		"the link-cwd spelling of the session cwd itself allows (canonical exact root match)",
		resolveScopeTarget(cwdDir, customRoots, linkCwd).scope,
		"allow",
	);
	checkContains(
		"link-cwd operand's allow detail names the canonical root",
		resolveScopeTarget(cwdDir, customRoots, linkCwd).detail,
		cwdDir,
	);
	check(
		"write-ahead tail spelled through link-cwd allows (canonical ancestor join lands in scope)",
		resolveScopeTarget(cwdDir, customRoots, path.join(linkCwd, "not-yet", "new.md")).scope,
		"allow",
	);

	// --- F2: dangling FINAL symlinks resolve to the create location -----
	check(
		"dangling final symlink to outside asks (write would create there)",
		resolveScopeTarget(cwdDir, customRoots, "dangle-out").scope,
		"ask",
	);
	check(
		"dangling symlink chain asks",
		resolveScopeTarget(cwdDir, customRoots, "dangle-chain-a").scope,
		"ask",
	);
	check(
		"dangling symlink to inside allows (create lands in scope)",
		resolveScopeTarget(cwdDir, customRoots, "dangle-in").scope,
		"allow",
	);

	// --- F3: unopenable classes stay safe by construction ----------------
	check(
		"symlink loop pair: verdict allow (safe by construction)",
		resolveScopeTarget(cwdDir, customRoots, "loop-a").scope,
		"allow",
	);
	let loopErr = "no-error";
	try {
		fs.openSync(loopA, "w");
	} catch (err) {
		loopErr = err.code;
	}
	check("symlink loop pair: open attempt fails ELOOP", loopErr, "ELOOP");
	const lockedDir = path.join(fixtureRoot, "locked");
	const lockedPlaceholder = path.join(lockedDir, "placeholder.txt");
	const dangleEacc = path.join(cwdDir, "dangle-eacc");
	fs.symlinkSync(path.join(lockedDir, "secret.txt"), dangleEacc, "file");
	fs.mkdirSync(lockedDir);
	fs.writeFileSync(lockedPlaceholder, "fixture");
	fs.chmodSync(lockedDir, 0o000);
	try {
		let realpathProbe = "ok";
		try {
			fs.realpathSync(lockedPlaceholder);
		} catch (err) {
			realpathProbe = err.code;
		}
		if (realpathProbe === "EACCES") {
			check(
				"permission-denied ancestor: verdict allow, tool fails later",
				resolveScopeTarget(cwdDir, customRoots, "dangle-eacc").scope,
				"allow",
			);
			let openErr = "no-error";
			try {
				fs.openSync(dangleEacc, "w");
			} catch (err) {
				openErr = err.code;
			}
			check("permission-denied ancestor: open attempt fails EACCES", openErr, "EACCES");
		} else {
			check(
				`permission-denied fixture not portable (${realpathProbe}); kernel resolves it, target candidate asks`,
				resolveScopeTarget(cwdDir, customRoots, "dangle-eacc").scope,
				"ask",
			);
		}
	} finally {
		fs.chmodSync(lockedDir, 0o700);
	}

	// --- EXT-72-1: canonicalizer helper pins ----------------------------
	check(
		"canonicalizer: existing tail returns the realpath",
		canonicalizeScopeCandidate(inFile),
		fs.realpathSync(inFile),
	);
	check(
		"canonicalizer: missing tail joins the deepest existing ancestor's realpath with the unresolved tail",
		canonicalizeScopeCandidate(path.join(cwdDir, "not-yet", "helper-pin.md")),
		path.join(fs.realpathSync(cwdDir), "not-yet", "helper-pin.md"),
	);
	check(
		"canonicalizer: ELOOP on the full resolution falls back to the parent-joined spelling of the candidate",
		canonicalizeScopeCandidate(loopA),
		path.join(fs.realpathSync(cwdDir), "loop-a"),
	);
	{
		const helperLockedDir = path.join(fixtureRoot, "helper-locked");
		const helperDangle = path.join(cwdDir, "dangle-helper-eacc");
		fs.symlinkSync(path.join(helperLockedDir, "secret.txt"), helperDangle, "file");
		fs.mkdirSync(helperLockedDir);
		fs.writeFileSync(path.join(helperLockedDir, "secret.txt"), "fixture");
		fs.chmodSync(helperLockedDir, 0o000);
		try {
			let helperProbe = "ok";
			try {
				fs.realpathSync(path.join(helperLockedDir, "secret.txt"));
			} catch (err) {
				helperProbe = err.code;
			}
			if (helperProbe === "EACCES") {
				check(
					"canonicalizer: EACCES on the full resolution falls back to the candidate's own spelling",
					canonicalizeScopeCandidate(helperDangle),
					path.join(fs.realpathSync(cwdDir), "dangle-helper-eacc"),
				);
			} else {
				check(
					`permission-denied fixture not portable (${helperProbe}); kernel resolves it, canonicalizer returns the realpath`,
					canonicalizeScopeCandidate(helperDangle),
					fs.realpathSync(helperDangle),
				);
			}
		} finally {
			fs.chmodSync(helperLockedDir, 0o700);
		}
	}
	check(
		"canonicalizer: fully unresolvable candidate falls back to its own spelling",
		canonicalizeScopeCandidate("/workspace-fence-nonexistent-probe/helper-pin.md"),
		"/workspace-fence-nonexistent-probe/helper-pin.md",
	);

	// --- custom-root mode: extra roots widen scope ----------------------
	const extraRoots = parseExtraRoots(outsideDir);
	check("parseExtraRoots realpaths the entry", JSON.stringify(extraRoots), JSON.stringify([outsideDir]));
	const widenedRoots = buildAllowedRoots(cwdDir, extraRoots, customTmpDir);
	check(
		"the extra root itself allows (exact root match)",
		resolveScopeTarget(cwdDir, widenedRoots, outsideDir).scope,
		"allow",
	);
	check(
		"extra root target allows once widened",
		resolveScopeTarget(cwdDir, widenedRoots, outFile).scope,
		"allow",
	);
	check(
		"territory beside the extra root still asks",
		resolveScopeTarget(cwdDir, widenedRoots, path.join(fixtureRoot, "loose.txt")).scope,
		"ask",
	);

	// --- DC-3: a declared root sanctions both of its names ---------------
	const dualRoots = buildAllowedRoots(cwdDir, parseExtraRoots(linkExtra), customTmpDir);
	check(
		"declared root reachable by its literal name allows",
		resolveScopeTarget(cwdDir, dualRoots, linkExtra).scope,
		"allow",
	);
	check(
		"declared root subtree reachable via literal name allows",
		resolveScopeTarget(cwdDir, dualRoots, path.join(linkExtra, "sub", "target.txt")).scope,
		"allow",
	);

	// --- EXT-72: symlinked spelling of a declared extra root ------------
	// link-extra is planted outside every root and resolves INTO the
	// declared extra root; only the canonical candidate matches, the
	// literal spelling is not among the roots (unlike the DC-3 dual
	// forms just above, which declare both names).
	check(
		"symlinked spelling of an extra-root subtree allows (canonical candidate matches the realpath root form)",
		resolveScopeTarget(cwdDir, widenedRoots, path.join(linkExtra, "sub", "target.txt")).scope,
		"allow",
	);
	check(
		"the link-extra spelling of the extra root itself allows (canonical exact root match)",
		resolveScopeTarget(cwdDir, widenedRoots, linkExtra).scope,
		"allow",
	);

	// --- extra roots env wiring -----------------------------------------
	check("EXTRA_ROOTS_ENV names PISCOPE_EXTRA_ROOTS", EXTRA_ROOTS_ENV, "PISCOPE_EXTRA_ROOTS");

	// --- verdict detail strings -----------------------------------------
	const askVerdict = resolveScopeTarget(cwdDir, customRoots, "/etc/passwd");
	checkContains("ask detail names the escaping candidate", askVerdict.detail, "/etc/passwd");
	check("ask verdict echoes the lexical path", askVerdict.path, "/etc/passwd");
	const allowVerdict = resolveScopeTarget(cwdDir, customRoots, inFile);
	checkContains("allow detail names a root", allowVerdict.detail, cwdDir);
	check("allow verdict echoes the lexical path", allowVerdict.path, inFile);

	// --- non-string and unusable input fails closed to ask --------------
	const unusableInputs = [null, undefined, 42, {}, ["x"], ""];
	for (const raw of unusableInputs) {
		check(
			`unusable input ${JSON.stringify(raw)} asks`,
			resolveScopeTarget(cwdDir, customRoots, raw).scope,
			"ask",
		);
	}
	check(
		"unusable input verdict path echoes String(raw)",
		resolveScopeTarget(cwdDir, customRoots, 42).path,
		"42",
	);

	// --- buildAllowedRoots resolution -----------------------------------
	check(
		"buildAllowedRoots realpaths the session cwd",
		buildAllowedRoots(linkCwd, [], customTmpDir)[0],
		cwdDir,
	);
	check(
		"buildAllowedRoots includes the tmp root",
		buildAllowedRoots(cwdDir, [], customTmpDir).includes(customTmpDir),
		true,
	);
	check(
		"buildAllowedRoots dedupes repeated roots",
		buildAllowedRoots(cwdDir, [cwdDir, cwdDir], customTmpDir).length,
		new Set([cwdDir, customTmpDir]).size,
	);

	// --- parseExtraRoots malformed entries ------------------------------
	check("parseExtraRoots undefined yields none", parseExtraRoots(undefined).length, 0);
	check("parseExtraRoots empty string yields none", parseExtraRoots("").length, 0);
	check("parseExtraRoots blank string yields none", parseExtraRoots("   ").length, 0);

	let warnings = [];
	const originalWarn = console.warn;
	console.warn = (...args) => {
		warnings.push(args.join(" "));
	};
	try {
		check("relative entry ignored", parseExtraRoots("rel/without/lead").length, 0);
		check("relative entry warned", warnings.length, 1);
		warnings = [];
		check("unresolvable entry ignored", parseExtraRoots(path.join(fixtureRoot, "missing-zz")).length, 0);
		check("unresolvable entry warned", warnings.length, 1);
		warnings = [];
		const mixed = [cwdDir, path.join(fixtureRoot, "missing-zz"), "rel/x"].join(":");
		check(
			"mixed entries keep only the resolvable absolute one",
			JSON.stringify(parseExtraRoots(mixed)),
			JSON.stringify([cwdDir]),
		);
		check("each malformed entry warned once", warnings.length, 2);
		warnings = [];
		check(
			"trailing colon tolerated without warning",
			JSON.stringify(parseExtraRoots(`${cwdDir}:`)),
			JSON.stringify([cwdDir]),
		);
		check("trailing colon emits no warning", warnings.length, 0);
		warnings = [];
		check(
			"symlinked entry stores literal and realpath forms",
			JSON.stringify(parseExtraRoots(linkExtra)),
			JSON.stringify([linkExtra, outsideDir]),
		);
	} finally {
		console.warn = originalWarn;
	}

	// --- fence config: tracked defaults + optional local overlay --------
	// Three extra-root sources union into the allowed set: the tracked
	// workspace-fence.config.json beside the module (portable defaults,
	// tilde-spelled), the optional untracked workspace-fence.local.json
	// overlay beside it (machine-dependent), and PISCOPE_EXTRA_ROOTS.
	// Config parsing pins the strict flat shape: unknown keys warn and
	// are skipped, a malformed document warns and contributes nothing,
	// entries expand a leading tilde against the suite's fixture home,
	// and each resolvable entry lands in both its literal and realpath
	// forms exactly like env entries. Sources only ever add: nothing in
	// them can remove the cwd or tmp roots from the union.
	const configDir = path.join(fixtureRoot, "config-fixture");
	fs.mkdirSync(configDir, { recursive: true });
	const configSkillDir = path.join(fakeHome, "skills");
	fs.mkdirSync(configSkillDir, { recursive: true });
	const configLink = path.join(configDir, "link-root");
	fs.symlinkSync(outsideDir, configLink, "dir");

	check(
		"config valid shape parses its roots",
		JSON.stringify(parseFenceConfig(JSON.stringify({ extraRoots: [outsideDir, outsideSubDir] }), "valid.json", fakeHome)),
		JSON.stringify([outsideDir, outsideSubDir]),
	);
	check(
		"config without the extraRoots key parses to nothing",
		parseFenceConfig(JSON.stringify({}), "empty.json", fakeHome).length,
		0,
	);

	const originalConfigWarn = console.warn;
	const configWarnings = [];
	console.warn = (...args) => {
		configWarnings.push(args.join(" "));
	};
	try {
		check(
			"config unknown keys tolerate the known shape",
			JSON.stringify(parseFenceConfig(JSON.stringify({ extraRoots: [outsideDir], future: 1, another: "x" }), "unknown.json", fakeHome)),
			JSON.stringify([outsideDir]),
		);
		check("config warns once per unknown key", configWarnings.length, 2);
		checkContains("unknown-key warning names the key", configWarnings.join("\n"), "future");

		configWarnings.length = 0;
		check(
			"config __proto__ key warns as unknown and contributes nothing",
			parseFenceConfig('{"__proto__": {"extraRoots": ["' + outsideDir + '"]}}', "proto.json", fakeHome).length,
			0,
		);
		check("config __proto__ key warned exactly once", configWarnings.length, 1);
		checkContains("config __proto__ warning names the key", configWarnings.join("\n"), "__proto__");
		check("config __proto__ key does not pollute Object.prototype", "extraRoots" in {}, false);

		configWarnings.length = 0;
		check(
			"config invalid JSON parses to nothing",
			parseFenceConfig("{not json", "broken.json", fakeHome).length,
			0,
		);
		check("config invalid JSON warned", configWarnings.length, 1);
		check(
			"config non-object top level parses to nothing",
			parseFenceConfig(JSON.stringify(["/tmp"]), "array.json", fakeHome).length,
			0,
		);
		check(
			"config non-array extraRoots parses to nothing",
			parseFenceConfig(JSON.stringify({ extraRoots: "/tmp" }), "scalar.json", fakeHome).length,
			0,
		);
		check("each malformed document warned", configWarnings.length, 3);

		configWarnings.length = 0;
		check(
			"config non-string entries ignored",
			parseFenceConfig(JSON.stringify({ extraRoots: [7, null] }), "types.json", fakeHome).length,
			0,
		);
		check("each non-string entry warned", configWarnings.length, 2);

		configWarnings.length = 0;
		check(
			"config empty-string entries skip quietly",
			parseFenceConfig(JSON.stringify({ extraRoots: [""] }), "blank.json", fakeHome).length,
			0,
		);
		check("config empty-string entries emit no warning", configWarnings.length, 0);
		check(
			"config relative entries ignored",
			parseFenceConfig(JSON.stringify({ extraRoots: ["rel/without/lead"] }), "relative.json", fakeHome).length,
			0,
		);
		check("config relative entry warned", configWarnings.length, 1);
		check(
			"config unresolvable entries ignored",
			parseFenceConfig(JSON.stringify({ extraRoots: [path.join(fixtureRoot, "missing-cfg")] }), "missing.json", fakeHome).length,
			0,
		);
		check("config unresolvable entry warned", configWarnings.length, 2);
		checkContains(
			"config warning names the declaring file",
			configWarnings.join("\n"),
			"missing.json",
		);

		configWarnings.length = 0;
		check(
			"loader treats an absent tracked config as empty but warned",
			loadFenceConfigRoots(path.join(configDir, "no-such.json"), path.join(configDir, "no-overlay.json"), fakeHome).length,
			0,
		);
		check("absent tracked config warned", configWarnings.length, 1);
		check(
			"config mid-word tilde stays literal and drops as relative",
			parseFenceConfig(JSON.stringify({ extraRoots: ["foo~bar"] }), "midword.json", fakeHome).length,
			0,
		);
	} finally {
		console.warn = originalConfigWarn;
	}

	check(
		"config tilde entries expand against home",
		JSON.stringify(parseFenceConfig(JSON.stringify({ extraRoots: ["~/skills", "~"] }), "tilde.json", fakeHome)),
		JSON.stringify([configSkillDir, fakeHome]),
	);
	check(
		"config symlinked entry stores literal and realpath forms",
		JSON.stringify(parseFenceConfig(JSON.stringify({ extraRoots: [configLink] }), "link.json", fakeHome)),
		JSON.stringify([configLink, outsideDir]),
	);

	// loader: tracked file + optional overlay union, order-stable
	const trackedConfigPath = path.join(configDir, "tracked.json");
	const overlayConfigPath = path.join(configDir, "overlay.json");
	const absentOverlayPath = path.join(configDir, "no-such-overlay.json");
	fs.writeFileSync(trackedConfigPath, JSON.stringify({ extraRoots: [outsideDir] }));
	fs.writeFileSync(overlayConfigPath, JSON.stringify({ extraRoots: [configSkillDir] }));
	check(
		"loader unions tracked config and overlay roots",
		JSON.stringify(loadFenceConfigRoots(trackedConfigPath, overlayConfigPath, fakeHome)),
		JSON.stringify([outsideDir, configSkillDir]),
	);
	check(
		"loader tolerates an absent overlay silently",
		JSON.stringify(loadFenceConfigRoots(trackedConfigPath, absentOverlayPath, fakeHome)),
		JSON.stringify([outsideDir]),
	);
	check(
		"loader dedupes roots the overlay repeats",
		JSON.stringify(loadFenceConfigRoots(trackedConfigPath, trackedConfigPath, fakeHome)),
		JSON.stringify([outsideDir]),
	);

	// config + env union: the composition the factory evaluates lazily
	const envOnlyDir = path.join(fixtureRoot, "env-only");
	const envOnlyFile = path.join(envOnlyDir, "target.txt");
	fs.mkdirSync(envOnlyDir, { recursive: true });
	fs.writeFileSync(envOnlyFile, "fixture");
	const previousExtraRoots = process.env[EXTRA_ROOTS_ENV];
	process.env[EXTRA_ROOTS_ENV] = envOnlyDir;
	try {
		const configEnvUnion = buildAllowedRoots(
			cwdDir,
			[
				...loadFenceConfigRoots(trackedConfigPath, absentOverlayPath, fakeHome),
				...parseExtraRoots(process.env[EXTRA_ROOTS_ENV]),
			],
			customTmpDir,
		);
		check(
			"config root allows alongside an env root",
			resolveScopeTarget(cwdDir, configEnvUnion, outFile).scope,
			"allow",
		);
		check(
			"env root allows alongside a config root",
			resolveScopeTarget(cwdDir, configEnvUnion, envOnlyFile).scope,
			"allow",
		);
		check(
			"target outside every union source still asks",
			resolveScopeTarget(cwdDir, configEnvUnion, "/etc/passwd").scope,
			"ask",
		);
	} finally {
		if (previousExtraRoots === undefined) delete process.env[EXTRA_ROOTS_ENV];
		else process.env[EXTRA_ROOTS_ENV] = previousExtraRoots;
	}

	// defaults loading: the tracked file beside the module carries
	// exactly the two portable tilde defaults and they load against the
	// real home through the loader the factory runs
	const moduleDir = path.resolve(import.meta.dirname, "..", "extensions");
	const trackedDefaultsPath = path.join(moduleDir, FENCE_CONFIG_FILE);
	check(
		"tracked config declares exactly the two portable tilde defaults",
		JSON.stringify(JSON.parse(fs.readFileSync(trackedDefaultsPath, "utf-8")).extraRoots),
		JSON.stringify(["~/.agents/skills", "~/.pi/agent/install"]),
	);
	const realDefaults = loadFenceConfigRoots(
		trackedDefaultsPath,
		path.join(moduleDir, FENCE_LOCAL_CONFIG_FILE),
		os.homedir(),
	);
	check(
		"defaults include the tilde-expanded skills root",
		realDefaults.includes(path.join(os.homedir(), ".agents", "skills")),
		true,
	);
	check(
		"defaults include the tilde-expanded install root",
		realDefaults.includes(path.join(os.homedir(), ".pi", "agent", "install")),
		true,
	);

	// lazy memo beside the seal: the union evaluates once, later calls
	// reuse it, reset re-evaluates under changed files or env
	resetFenceExtraRoots();
	const firstUnion = fenceExtraRoots();
	check("fence extra roots memoize to a single evaluation", fenceExtraRoots() === firstUnion, true);
	check(
		"memoized union carries the tilde-expanded defaults",
		firstUnion.includes(path.join(os.homedir(), ".agents", "skills")),
		true,
	);
	check(
		"memoized union carries the tilde-expanded install root",
		firstUnion.includes(path.join(os.homedir(), ".pi", "agent", "install")),
		true,
	);
	resetFenceExtraRoots();

	// the per-source breakdown behind the union: the spawn composition
	// consumes the same three sources the gate enforces, split by origin
	resetFenceExtraRoots();
	const previousSourcesEnv = process.env[EXTRA_ROOTS_ENV];
	process.env[EXTRA_ROOTS_ENV] = outsideDir;
	try {
		pinFenceLocalOverlayPath(path.join(fixtureRoot, FENCE_LOCAL_CONFIG_FILE));
		const sources = fenceExtraRootSources();
		check("the source breakdown memoizes across calls", fenceExtraRootSources() === sources, true);
		check(
			"the source breakdown keeps the tracked config source",
			sources.configRoots.includes(path.join(os.homedir(), ".agents", "skills")),
			true,
		);
		check("the source breakdown parses the env source", sources.envRoots.includes(outsideDir), true);
		check("the source breakdown leaves the overlay source empty without a local file", sources.overlayRoots.length, 0);
		const union = fenceExtraRoots();
		check("the union memoizes across the sources call", fenceExtraRoots() === union, true);
		check(
			"the union stays the merged view of the three sources",
			JSON.stringify(union),
			JSON.stringify([...new Set([...sources.configRoots, ...sources.overlayRoots, ...sources.envRoots])]),
		);
	} finally {
		resetFenceLocalOverlayPath();
		if (previousSourcesEnv === undefined) delete process.env[EXTRA_ROOTS_ENV];
		else process.env[EXTRA_ROOTS_ENV] = previousSourcesEnv;
	}
	resetFenceExtraRoots();

	// the loader half of the pin seam: a seeded fixture overlay feeds
	// the source breakdown on machines with no real local file, where
	// the empty-overlay check above alone cannot catch a seam regression
	const pinnedOverlayPath = path.join(fixtureRoot, FENCE_LOCAL_CONFIG_FILE);
	fs.writeFileSync(pinnedOverlayPath, JSON.stringify({ extraRoots: [outsideDir] }));
	try {
		pinFenceLocalOverlayPath(pinnedOverlayPath);
		resetFenceExtraRoots();
		check(
			"the source breakdown reads the overlay through the pinned path",
			fenceExtraRootSources().overlayRoots.includes(outsideDir),
			true,
		);
	} finally {
		resetFenceLocalOverlayPath();
		resetFenceExtraRoots();
	}

	// --- env-integrated roots: PISCOPE_EXTRA_ROOTS set around the case --
	const envKey = EXTRA_ROOTS_ENV;
	const previous = process.env[envKey];
	process.env[envKey] = outsideDir;
	try {
		const envRoots = buildAllowedRoots(cwdDir, parseExtraRoots(process.env[envKey]), customTmpDir);
		check(
			"env-declared extra root allows its subtree",
			resolveScopeTarget(cwdDir, envRoots, outFile).scope,
			"allow",
		);
	} finally {
		if (previous === undefined) delete process.env[envKey];
		else process.env[envKey] = previous;
	}
	check(
		"without the env root the same target asks",
		resolveScopeTarget(cwdDir, customRoots, outFile).scope,
		"ask",
	);
	check(
		"roots array carrying an empty entry still asks outside targets",
		resolveScopeTarget(cwdDir, [...customRoots, ""], "/etc/passwd").scope,
		"ask",
	);

	// --- boundary-name verdicts: unicode space inside a root name -------
	// pi converts unicode spaces in tool input before resolving; the
	// gate must too. Without the mirror, input spelled in the unicode
	// form matched a unicode-named extra root literally while the tool
	// opened the ascii-space sibling outside scope (silent allow).
	const unicodeOutsideDir = path.join(fixtureRoot, "out\u00A0side-root");
	fs.mkdirSync(unicodeOutsideDir, { recursive: true });
	const unicodeRoots = buildAllowedRoots(cwdDir, parseExtraRoots(unicodeOutsideDir), customTmpDir);
	check(
		"unicode-form input to a unicode-named root asks (tool opens the ascii sibling)",
		resolveScopeTarget(cwdDir, unicodeRoots, path.join(unicodeOutsideDir, "created.txt")).scope,
		"ask",
	);
	check(
		"ascii-form sibling of a unicode-named root asks",
		resolveScopeTarget(cwdDir, unicodeRoots, path.join(fixtureRoot, "out side-root", "created.txt")).scope,
		"ask",
	);

	// --- A5 seal machinery: fixture install trees ------------------------
	const fakeBodies = Object.fromEntries(
		SEAL_DIGEST_FILES.map((rel, index) => [rel, `body ${index} for ${rel}`]),
	);
	const fakePins = Object.fromEntries(
		Object.entries(fakeBodies).map(([rel, body]) => [
			rel,
			createHash("sha256").update(body).digest("hex"),
		]),
	);
	function plantFakeInstall(baseDir, version) {
		const installDir = path.join(baseDir, "install");
		const versionFile = path.join(installDir, "current-version");
		fs.mkdirSync(path.dirname(versionFile), { recursive: true });
		fs.writeFileSync(versionFile, `${version}\n`);
		const dist = path.join(
			installDir, "releases", version,
			"node_modules", "@earendil-works", "pi-coding-agent", "dist",
		);
		for (const rel of SEAL_DIGEST_FILES) {
			fs.mkdirSync(path.dirname(path.join(dist, rel)), { recursive: true });
			fs.writeFileSync(path.join(dist, rel), fakeBodies[rel]);
		}
		return { installDir, dist };
	}
	const sealBase = path.join(fixtureRoot, "seal-install");
	const fakeInstall = plantFakeInstall(sealBase, "9.9.9-fake");
	check(
		"release resolution pins through the current-version pointer",
		resolveRunningRelease(fakeInstall.installDir, import.meta.filename),
		fakeInstall.dist,
	);
	const brokenInstall = plantFakeInstall(path.join(fixtureRoot, "seal-install-traversal"), "../../evil");
	check(
		"release resolution rejects a traversal version pointer",
		resolveRunningRelease(brokenInstall.installDir, import.meta.filename),
		null,
	);
	const dotInstall = plantFakeInstall(path.join(fixtureRoot, "seal-install-dot"), "..");
	check(
		"release resolution rejects the dot-dot version pointer",
		resolveRunningRelease(dotInstall.installDir, import.meta.filename),
		null,
	);
	const dotSelfInstall = plantFakeInstall(path.join(fixtureRoot, "seal-install-dotself"), ".");
	check(
		"release resolution rejects the bare-dot version pointer",
		resolveRunningRelease(dotSelfInstall.installDir, import.meta.filename),
		null,
	);
	const emptyInstall = path.join(fixtureRoot, "seal-install-empty");
	fs.mkdirSync(emptyInstall, { recursive: true });
	check(
		"release resolution degrades without a current-version file",
		resolveRunningRelease(emptyInstall, import.meta.filename),
		null,
	);
	const orphanInstall = plantFakeInstall(path.join(fixtureRoot, "seal-install-orphan"), "9.9.9-orphan");
	fs.rmSync(orphanInstall.dist, { recursive: true, force: true });
	check(
		"release resolution degrades when the pinned release tree is missing",
		resolveRunningRelease(orphanInstall.installDir, import.meta.filename),
		null,
	);
	check(
		"argv walk finds the release from an entry deep inside it",
		resolveRunningRelease("", path.join(fakeInstall.dist, "core", "tools", "write.js")),
		fakeInstall.dist,
	);
	check(
		"argv walk degrades from an entry with no release ancestor",
		resolveRunningRelease("", path.join(emptyInstall, "entry.js")),
		null,
	);
	check("argv walk degrades without a usable entry file", resolveRunningRelease("", ""), null);
	check(
		"digest of a fixture file matches its content hash",
		computeFileDigest(path.join(fakeInstall.dist, "utils", "paths.js")),
		fakePins["utils/paths.js"],
	);
	check(
		"digest of missing file is null, never a throw",
		computeFileDigest(path.join(sealBase, "no-such-file")),
		null,
	);
	check(
		"seal evaluates clean when every digest matches its pin",
		JSON.stringify(evaluateSealState(fakePins, fakeInstall.dist)),
		JSON.stringify({ degraded: false, reasons: [] }),
	);
	const driftSeal = evaluateSealState(
		{ ...fakePins, "core/tools/write.js": "0".repeat(64) },
		fakeInstall.dist,
	);
	check("seal degrades on digest drift", driftSeal.degraded, true);
	checkContains("drift reason names the drifted file", driftSeal.reasons.join("; "), "core/tools/write.js");
	const incompletePins = { ...fakePins };
	delete incompletePins["core/tools/edit.js"];
	check(
		"seal degrades when a digest-set file has no pin",
		evaluateSealState(incompletePins, fakeInstall.dist).degraded,
		true,
	);
	fs.rmSync(path.join(fakeInstall.dist, "core", "tools", "ls.js"));
	const missingFileSeal = evaluateSealState(fakePins, fakeInstall.dist);
	check("seal degrades on an unreadable digest-set file", missingFileSeal.degraded, true);
	checkContains("unreadable reason names the missing file", missingFileSeal.reasons.join("; "), "core/tools/ls.js");
	check(
		"seal degrades without a resolvable release",
		evaluateSealState(fakePins, null).degraded,
		true,
	);

	// --- degraded seal feeds the verdict decision surface ----------------
	const degradedSeal = {
		degraded: true,
		reasons: ["core/tools/write.js changed since its digest was pinned (drift or upgrade)"],
	};
	const sealedAsk = resolveScopeTarget(cwdDir, customRoots, inFile, fakeHome, degradedSeal);
	check("degraded seal turns an in-scope path into ask", sealedAsk.scope, "ask");
	checkContains("degraded ask detail names the drift", sealedAsk.detail, "core/tools/write.js");
	checkContains("degraded ask detail is actionable", sealedAsk.detail, "re-pinned");
	const cleanSeal = { degraded: false, reasons: [] };
	check(
		"clean seal leaves the verdict machinery untouched",
		resolveScopeTarget(cwdDir, customRoots, inFile, fakeHome, cleanSeal).scope,
		"allow",
	);

	// --- DC-1 hardened canary (amended ruling) ---------------------------
	// Resolution is pinned through the managed install's current-version
	// pointer (never a version glob): every pointer miss, invalid
	// version, missing digest-set file, unreadable file, or digest drift
	// is a HARD failure (throw or FAIL), never a skip. Digest pins over
	// the eight transform-bearing files force a corpus refresh on any
	// upstream change; the parity corpus then proves the replicated
	// transforms still match the release's own normalizers.
	const installDir = process.env.PI_MANAGED_INSTALL_ROOT
		? path.resolve(process.env.PI_MANAGED_INSTALL_ROOT)
		: path.resolve(import.meta.dirname, "..", "..", "..", "install");
	const versionFile = [
		path.join(installDir, "current-version"),
		path.join(installDir, "install", "current-version"),
	].find((candidate) => fs.existsSync(candidate));
	if (versionFile === undefined) {
		throw new Error(`canary: no current-version pointer under ${installDir}`);
	}
	const releaseVersion = fs.readFileSync(versionFile, "utf-8").trim();
	if (!/^[A-Za-z0-9._+-]+$/.test(releaseVersion)) {
		throw new Error(`canary: unusable version "${releaseVersion}" in ${versionFile}`);
	}
	const suiteReleaseDist = path.join(
		path.dirname(versionFile), "releases", releaseVersion,
		"node_modules", "@earendil-works", "pi-coding-agent", "dist",
	);
	if (!fs.statSync(suiteReleaseDist).isDirectory()) {
		throw new Error(`canary: release dist missing at ${suiteReleaseDist}`);
	}
	check(
		"canary resolution matches the release resolver's current-version pin",
		resolveRunningRelease(installDir, import.meta.filename),
		suiteReleaseDist,
	);
	for (const rel of SEAL_DIGEST_FILES) {
		const digestFile = path.join(suiteReleaseDist, rel);
		if (!fs.existsSync(digestFile)) {
			throw new Error(`canary: digest-set file missing from the running release: ${rel} under ${suiteReleaseDist}`);
		}
		check(`digest pin over the running release: ${rel}`, computeFileDigest(digestFile), RELEASE_DIGEST_PINS[rel]);
	}
	check(
		"seal evaluates clean against the resolved running release",
		JSON.stringify(evaluateSealState(RELEASE_DIGEST_PINS, suiteReleaseDist)),
		JSON.stringify({ degraded: false, reasons: [] }),
	);
	const releasePaths = await import(pathToFileURL(path.join(suiteReleaseDist, "utils", "paths.js")).href);
	const releasePathUtils = await import(
		pathToFileURL(path.join(suiteReleaseDist, "core", "tools", "path-utils.js")).href
	);
	const releaseNormalizePath = releasePaths.normalizePath;
	const releaseResolveToCwd = releasePathUtils.resolveToCwd;
	if (typeof releaseNormalizePath !== "function" || typeof releaseResolveToCwd !== "function") {
		throw new Error(`canary: modules under ${suiteReleaseDist} did not export normalizePath/resolveToCwd`);
	}
	const toolNormalizeOptions = { normalizeUnicodeSpaces: true, stripAtPrefix: true, homeDir: fakeHome };
	const axisProbes = [
		"@/abs",
		"@~/x",
		"@@x",
		"@name",
		"@file:///etc/passwd",
		"~",
		"~/rel",
		"~user",
		"foo~bar",
		"file:///abs",
		"file://localhost/etc",
		"/abs/plain",
		"rel/path",
		"  /abs/leading-space",
		"/abs/trailing-space  ",
		"/abs/with space",
	];
	for (const probe of axisProbes) {
		check(
			`canary normalize parity (axis): ${JSON.stringify(probe)}`,
			normalizeToolInputPath(probe, fakeHome),
			releaseNormalizePath(probe, toolNormalizeOptions),
		);
		check(
			`canary resolve parity (axis): ${JSON.stringify(probe)}`,
			lexicalResolvePath(cwdDir, probe),
			releaseResolveToCwd(probe, cwdDir),
		);
	}
	const unicodeSpaceChars = [
		"\u00A0",
		"\u2000", "\u2001", "\u2002", "\u2003", "\u2004", "\u2005",
		"\u2006", "\u2007", "\u2008", "\u2009", "\u200A",
		"\u202F", "\u205F", "\u3000",
	];
	const latticeTemplates = [
		(u) => `~/out${u}side/x`,
		(u) => `/abs/out${u}side/x`,
		(u) => `@/abs/out${u}side/x`,
		(u) => `file:///abs/out${u}side/x`,
		(u) => `rel${u}name/x`,
	];
	for (const unicodeChar of unicodeSpaceChars) {
		for (const template of latticeTemplates) {
			const probe = template(unicodeChar);
			check(
				`canary normalize parity (unicode lattice): ${JSON.stringify(probe)}`,
				normalizeToolInputPath(probe, fakeHome),
				releaseNormalizePath(probe, toolNormalizeOptions),
			);
			check(
				`canary resolve parity (unicode lattice): ${JSON.stringify(probe)}`,
				lexicalResolvePath(cwdDir, probe),
				releaseResolveToCwd(probe, cwdDir),
			);
		}
	}
	check(
		"unicode-space input normalizes to its ascii-space counterpart",
		normalizeToolInputPath("/abs/out\u00A0side/x", fakeHome),
		normalizeToolInputPath("/abs/out side/x", fakeHome),
	);
	check(
		"release normalizer agrees on the unicode-to-ascii direction",
		releaseNormalizePath("/abs/out\u00A0side/x", toolNormalizeOptions),
		releaseNormalizePath("/abs/out side/x", toolNormalizeOptions),
	);

	// --- extension shape: the default export pi's loader requires -------
	// extensions/ is live-loaded at startup and a module without a
	// default-exported factory function fails the session's startup (the
	// 1-1 integration incident). A recording stub pins the registration
	// shape the permission-gate precedent uses.
	check("extension default export is a factory function", typeof cwdScopeGate, "function");
	// strip the ambient forwarding env so the factory pins below run the
	// handler unprovisioned; the try's finally restores the snapshot
	delete process.env[CHILD_ASK_ROOT_ENV];
	delete process.env[CHILD_ASK_TOKEN_ENV];
	const registered = [];
	const registeredCommands = [];
	const stubPi = {
		on(name, handler) {
			registered.push({ name, handler });
		},
		registerCommand(name, options) {
			registeredCommands.push({ name, options });
		},
	};
	cwdScopeGate(stubPi);
	check("factory registers exactly one handler", registered.length, 1);
	check("factory registers the fence command beside the handler", registeredCommands.length, 1);
	check("factory registers on tool_call", registered[0] ? registered[0].name : "none", "tool_call");
	check(
		"tool_call handler is async",
		registered[0] ? registered[0].handler.constructor.name : "missing",
		"AsyncFunction",
	);

	// The registered handler itself, invoked with a stub ctx: the wire
	// mapping (undefined on pass, { block: true, reason } on refusal or
	// headless) is pinned end to end. Paths here run in real-scope
	// territory (the factory parses the real environment, so the allowed
	// roots are the fixture cwd plus the REAL tmp tree): /etc/passwd is
	// the out-of-scope probe, exactly as in the real-scope mode above.
	const handler = registered[0].handler;
	const ctxWithChoice = (choice) => ({
		cwd: cwdDir,
		hasUI: true,
		ui: { select: async () => choice },
	});
	check(
		"handler passes an in-scope call through untouched",
		await handler({ toolName: "read", input: { path: "inside/file.txt" } }, ctxWithChoice("Yes")),
		undefined,
	);
	// Purity pin on the allow path: pi runs later handlers on any input
	// mutation with no re-validation, so this handler must leave
	// event.input exactly as it found it; a future edit that mutates
	// the input fails here instead of changing composition silently.
	const purityEvent = { toolName: "read", input: { path: "inside/file.txt", extra: { detail: 1 } } };
	const puritySnapshot = structuredClone(purityEvent.input);
	await handler(purityEvent, ctxWithChoice("Yes"));
	check(
		"handler allow path leaves event.input deeply unmutated",
		JSON.stringify(purityEvent.input),
		JSON.stringify(puritySnapshot),
	);
	check(
		"handler passes an approved out-of-scope call",
		await handler({ toolName: "read", input: { path: "/etc/passwd" } }, ctxWithChoice("Yes")),
		undefined,
	);
	const handlerRefusal = await handler(
		{ toolName: "read", input: { path: "/etc/passwd" } },
		ctxWithChoice("No"),
	);
	check("handler blocks a refused call", handlerRefusal && handlerRefusal.block, true);
	checkContains("handler refusal names the tool", handlerRefusal.reason, "read");
	checkContains("handler refusal names the resolved path", handlerRefusal.reason, "/etc/passwd");
	checkContains("handler refusal names the workspace-fence", handlerRefusal.reason, "blocked by the workspace-fence");
	check("handler refusal drops the stale space-spelled gate name", handlerRefusal.reason.includes("cwd-scope gate"), false);
	const handlerHeadless = await handler(
		{ toolName: "read", input: { path: "/etc/passwd" } },
		{ cwd: cwdDir, hasUI: false, ui: { select: async () => "Yes" } },
	);
	check("handler blocks headless without prompting", handlerHeadless && handlerHeadless.block, true);
	checkContains("handler headless block names the remedy", handlerHeadless.reason, "interactively");

	// --- handler decision surface (unit 1-2 wiring) ----------------------
	// decidePathToolCall is the whole tool_call decision as data; the
	// factory's handler maps pass -> undefined, ask -> ctx.ui.select
	// (title, ["Yes", "No"]) with refusal -> block(denyReason), and
	// block -> block(reason). approved carries the prompt answer
	// (undefined = prompt not yet shown) so the post-prompt branches run
	// here without a live session; the seal stays injected for these
	// cases except where the DC-R1 omission path itself is under test.
	const gate = (overrides = {}) =>
		decidePathToolCall({
			toolName: "read",
			input: { path: inFile },
			sessionCwd: cwdDir,
			allowedRoots: customRoots,
			hasUI: true,
			seal: { degraded: false, reasons: [] },
			...overrides,
		});

	check(
		"gated tool set covers exactly the six path tools",
		[...GATED_PATH_TOOLS].sort().join(","),
		"edit,find,grep,ls,read,write",
	);

	// pass-through: in-scope verdicts and ungated tools never prompt
	check(
		"path decider passes non-path tools (bash dispatches to the bash decider)",
		gate({ toolName: "powershell", input: { command: "cat /etc/passwd" } }).action,
		"pass",
	);
	check("in-scope read passes", gate().action, "pass");
	check(
		"in-scope write passes",
		gate({ toolName: "write", input: { path: "inside/new.txt", content: "x" } }).action,
		"pass",
	);
	check(
		"in-scope edit passes",
		gate({ toolName: "edit", input: { path: "inside/file.txt", edits: [] } }).action,
		"pass",
	);
	check("in-scope ls passes", gate({ toolName: "ls", input: { path: "inside" } }).action, "pass");
	check(
		"read through the link-cwd spelling passes (EXT-72 canonical match)",
		gate({ input: { path: path.join(linkCwd, "inside", "file.txt") } }).action,
		"pass",
	);
	check("ls absent path mirrors the tool's cwd default", gate({ toolName: "ls", input: {} }).action, "pass");
	check("ls empty path mirrors the tool's cwd default", gate({ toolName: "ls", input: { path: "" } }).action, "pass");
	check(
		"grep glob metadata never gates an in-scope path",
		gate({ toolName: "grep", input: { pattern: "x", glob: "*.txt" } }).action,
		"pass",
	);
	check(
		"find pattern metadata never gates an in-scope path",
		gate({ toolName: "find", input: { pattern: "*.txt" } }).action,
		"pass",
	);

	// ask: out-of-scope with UI and no prompt answer yet
	const outScope = gate({ input: { path: outFile } });
	check("out-of-scope read asks under UI", outScope.action, "ask");
	checkContains("ask title names the tool", outScope.title, "read");
	checkContains("ask title names the resolved path", outScope.title, outFile);
	checkContains("ask title ends in the prompt", outScope.title, "Allow?");
	checkContains("ask denial reason names the tool", outScope.denyReason, "read");
	checkContains("ask denial reason names the resolved path", outScope.denyReason, outFile);
	checkContains("ask denial reason names the policy", outScope.denyReason, EXTRA_ROOTS_ENV);
	checkContains("ask denial names the tracked config widening path", outScope.denyReason, FENCE_CONFIG_FILE);

	// the ask title quotes the operand, so a typo'd trailing colon (the
	// live incident form) is visible at a glance instead of reading as
	// sentence punctuation
	const colonAsk = gate({ input: { path: colonDir } });
	check("an out-of-scope colon-suffixed operand asks under UI", colonAsk.action, "ask");
	checkContains("the ask title quotes the colon-suffixed operand", colonAsk.title, `"${colonDir}"`);

	// EXT-73: every scopeAskTitle member escapes at the composition
	// join, driven through the real decider. The path-tool arm carries
	// both byte classes (no bash lexer sits between the input and the
	// verdict here); the deny reason keeps the raw byte (the D1
	// boundary: deny and block reasons are model-facing refusal text,
	// not a user ruling surface), and the grant candidate stays
	// raw-keyed for the ledger.
	const controlAsk = gate({ input: { path: "/etc/ext73\r-cr\x1b-esc" } });
	check("an out-of-scope control-bearing operand asks under UI", controlAsk.action, "ask");
	check("a raw CR byte never reaches the ask title", controlAsk.title.includes("\r"), false);
	check("a raw ESC byte never reaches the ask title", controlAsk.title.includes("\x1b"), false);
	checkContains("the ask title renders the CR caret spelling", controlAsk.title, "^M");
	checkContains("the ask title renders the ESC caret spelling", controlAsk.title, "^[");
	checkContains("the ask title keeps the tool name", controlAsk.title, "read");
	checkContains("the ask title keeps the denial policy clause", controlAsk.title, "resolves outside");
	checkContains("the ask title ends in the prompt", controlAsk.title, "Allow?");
	check("the deny reason keeps the raw CR byte (model-facing refusal text, the D1 boundary)", controlAsk.denyReason.includes("\r"), true);
	check("the grant candidate keeps the raw CR byte (the grant ledger keys from raw bytes)", controlAsk.grantCandidate.includes("\r"), true);
	checkContains("an ordinary out-of-scope operand's ask title renders verbatim", gate({ input: { path: "/etc/ext73-printable" } }).title, '"/etc/ext73-printable"');

	// The bash operand arm drives an ESC-bearing out-of-scope operand
	// through the real scan (the bash lexer carries ESC inside quoted
	// operands; CR and tab are lexer separators and never enter a
	// verdict), asserting the same title coverage through
	// firstBashScopeAsk's verdict shape.
	const bashControlAsk = await decideBashToolCall({
		toolName: "bash",
		input: { command: 'cat "/etc/ext73\x1b-operand"' },
		sessionCwd: cwdDir,
		allowedRoots: customRoots,
		hasUI: true,
		seal: { degraded: false, reasons: [] },
	});
	check("an ESC-bearing bash operand scope ask asks under UI", bashControlAsk.action, "ask");
	check("a raw ESC byte never reaches the bash operand ask title", bashControlAsk.title.includes("\x1b"), false);
	checkContains("the bash operand ask title renders the ESC caret spelling", bashControlAsk.title, "^[");
	checkContains("the bash operand ask title keeps the printable operand", bashControlAsk.title, "/etc/ext73");
	checkContains("the bash operand ask title ends in the prompt", bashControlAsk.title, "Allow?");
	check("the bash operand grant candidate keeps the raw ESC byte", bashControlAsk.grantCandidate.includes("\x1b"), true);

	// The bash floor arm drives a colon-leading git magic-pathspec word
	// carrying ESC through the real scan: the model-authored word rides
	// the floor detail, and the title escapes it at the same join.
	const magicControlAsk = await decideBashToolCall({
		toolName: "bash",
		input: { command: "git add :\x1bmagic" },
		sessionCwd: cwdDir,
		allowedRoots: customRoots,
		hasUI: true,
		seal: { degraded: false, reasons: [] },
	});
	check("an ESC-bearing git magic-pathspec floor ask asks under UI", magicControlAsk.action, "ask");
	check("a raw ESC byte never reaches the magic-pathspec ask title", magicControlAsk.title.includes("\x1b"), false);
	checkContains("the magic-pathspec ask title renders the ESC caret spelling", magicControlAsk.title, "^[");
	checkContains("the magic-pathspec ask title keeps the floor detail text", magicControlAsk.title, "colon-leading magic pathspec");
	checkContains("the magic-pathspec ask title ends in the prompt", magicControlAsk.title, "Allow?");

	const grepOutside = gate({ toolName: "grep", input: { pattern: "x", path: outsideDir, glob: "*.txt" } });
	check("grep with an out-of-scope path asks regardless of glob metadata", grepOutside.action, "ask");

	const unusable = gate({ input: { path: 42 } });
	check("non-string path asks fail-closed under UI", unusable.action, "ask");
	checkContains("unusable-path denial names the defect", unusable.denyReason, "not a usable string");

	const gateDegradedSeal = {
		degraded: true,
		reasons: ["core/tools/write.js changed since its digest was pinned (drift or upgrade)"],
	};
	const degradedGate = gate({ seal: gateDegradedSeal });
	check("degraded seal asks an in-scope path under UI", degradedGate.action, "ask");
	checkContains("degraded ask names the seal reason", degradedGate.title, "digest was pinned");

	// post-prompt branches: approved carries the ctx.ui.select answer
	check("approved out-of-scope call passes", gate({ input: { path: outFile }, approved: true }).action, "pass");
	const refused = gate({ input: { path: outFile }, approved: false });
	check("refused out-of-scope call blocks", refused.action, "block");
	checkContains("refusal reason names the tool", refused.reason, "read");
	checkContains("refusal reason names the resolved path", refused.reason, outFile);

	// headless: fail-closed with the same actionable reason plus the remedy
	const headless = gate({ input: { path: outFile }, hasUI: false });
	check("out-of-scope read blocks headless", headless.action, "block");
	checkContains("headless reason names the resolved path", headless.reason, outFile);
	checkContains("headless reason names the remedy", headless.reason, "interactively");
	check(
		"headless block shares the refusal reason plus its remedy",
		headless.reason.startsWith(refused.reason),
		true,
	);
	check("in-scope read passes headless without prompting", gate({ hasUI: false }).action, "pass");
	check(
		"non-string path blocks headless fail-closed",
		gate({ input: { path: null }, hasUI: false }).action,
		"block",
	);
	check(
		"degraded seal blocks headless",
		gate({ hasUI: false, seal: gateDegradedSeal }).action,
		"block",
	);

	// DC-R1 through the wiring: seal omitted -> the real memoized session
	// seal (clean under a resolvable release, so this passes through).
	check("wiring with omitted seal consumes the real session seal", gate({ seal: undefined }).action, "pass");

	// --- DC-R1: omitted seal means the real session seal, once -----------
	const previousInstallRoot = process.env.PI_MANAGED_INSTALL_ROOT;
	try {
		resetSessionSeal();
		const firstSeal = sessionSealState();
		check("session seal memoizes to a single evaluation", sessionSealState() === firstSeal, true);
		check("first evaluation under a resolvable release is clean", firstSeal.degraded, false);
		check(
			"omitted-seal core call consults the real seal (clean here)",
			resolveScopeTarget(cwdDir, realScopeRoots, inFile).scope,
			"allow",
		);
		check(
			"omitted-seal core call still asks out-of-scope",
			resolveScopeTarget(cwdDir, realScopeRoots, "/etc/passwd").scope,
			"ask",
		);
		process.env.PI_MANAGED_INSTALL_ROOT = path.join(fixtureRoot, "no-such-install");
		resetSessionSeal();
		const degradedOmission = resolveScopeTarget(cwdDir, realScopeRoots, inFile);
		check("omitted seal under an unresolvable release asks", degradedOmission.scope, "ask");
		checkContains("degraded omission names the seal in its detail", degradedOmission.detail, "degraded");
		check(
			"injected seal overrides the memoized session seal",
			resolveScopeTarget(cwdDir, realScopeRoots, inFile, os.homedir(), { degraded: false, reasons: [] }).scope,
			"allow",
		);
	} finally {
		if (previousInstallRoot === undefined) delete process.env.PI_MANAGED_INSTALL_ROOT;
		else process.env.PI_MANAGED_INSTALL_ROOT = previousInstallRoot;
		resetSessionSeal();
	}

	// --- unit 1-3: bash scope pass (AST-backed extraction, PISCOPE-2-2) --
	// The tool_call surface extends to bash: path-like operands and cd
	// targets resolve through the same verdict core as the path tools,
	// substitution-bearing commands bias toward asking (a parsed tree
	// cannot see expansion results either), and in-scope or relative-only
	// commands run unprompted. The detection layer is a tree-sitter-bash
	// AST walk (extensions/fence-ast/bash-scan.ts) behind the exported
	// BashScanResult contract the lexical walker used to produce:
	// substitution is expansion-node presence, operands are argument
	// pieces plus redirect targets and assignment RHS, executor detection
	// reads command_name identity plus the -c flag shape under lexical
	// path-stripped identity (R4), glued -c forms included, and an
	// interposition floor covers command/env/nohup/nice/timeout (R5;
	// Decision Log "User ruling C"); permission-gate stays untouched.
	// Deliberate semantic flips from the lexical scan, each sanctioned in
	// the Decision Log (answer to Blocks Q3, 2026-11-25 09:40): heredocs,
	// comments, grouping, and braces now parse and run unprompted, while
	// ERROR-bearing parses still bail to ask.
	check("bash gated tool set covers exactly bash", [...GATED_BASH_TOOLS].sort().join(","), "bash");

	const bashGate = (overrides = {}) =>
		decideBashToolCall({
			toolName: "bash",
			input: { command: "echo hello" },
			sessionCwd: cwdDir,
			allowedRoots: customRoots,
			hasUI: true,
			seal: { degraded: false, reasons: [] },
			...overrides,
		});

	// pass-through: in-scope and relative-only commands never prompt
	check("bash decider passes non-bash tools", (await bashGate({ toolName: "read" })).action, "pass");
	check(
		"powershell passes ungated (deferred)",
		(await bashGate({ toolName: "powershell", input: { command: "cat /etc/passwd" } })).action,
		"pass",
	);
	check("bare-word-only command passes", (await bashGate({ input: { command: "echo hello" } })).action, "pass");
	check("git status passes", (await bashGate({ input: { command: "git status --short" } })).action, "pass");
	// EXT-60: the local git staging family passes unfenced (the user
	// charter ruling: git actions are not file access; the fence's
	// charter is stopping reads and writes outside the cwd and the
	// allowed roots, and git mediates repository state through its own
	// machinery). The message-verb carve-out admits the live commit
	// idiom: a message citing out-of-scope paths is message data, not
	// an operand. Red-first battery observed at base c2f9ecc: every pin
	// below asked at base except the colon-message guard, which passed
	// (its guard target is the magic-pathspec ask landing beside the
	// boundary pins below).
	const ext60Message = "fix: cites ../reports/EXT-60/01-planning.md";
	check(
		"git commit -m passes with a message citing a reports link and an absolute outside path",
		(await bashGate({ input: { command: `git commit -m '${ext60Message} and ${outsideDir}/fence.md'` } })).action,
		"pass",
	);
	check(
		"git commit -am passes with an out-of-scope-citing message",
		(await bashGate({ input: { command: `git commit -am '${ext60Message}'` } })).action,
		"pass",
	);
	check(
		"git commit --message= passes with an out-of-scope-citing message",
		(await bashGate({ input: { command: `git commit --message='${ext60Message}'` } })).action,
		"pass",
	);
	check(
		"git commit --message passes with an out-of-scope-citing message",
		(await bashGate({ input: { command: `git commit --message '${ext60Message}'` } })).action,
		"pass",
	);
	check(
		"git tag -a -m passes with an out-of-scope-citing message",
		(await bashGate({ input: { command: `git tag -a v1 -m '${ext60Message}'` } })).action,
		"pass",
	);
	check(
		"git merge -m passes with an out-of-scope-citing message",
		(await bashGate({ input: { command: `git merge -m '${ext60Message}'` } })).action,
		"pass",
	);
	check(
		"git stash push -m passes with an out-of-scope-citing message",
		(await bashGate({ input: { command: `git stash push -m '${ext60Message}'` } })).action,
		"pass",
	);
	check(
		"git --no-pager commit -m passes with an out-of-scope-citing message",
		(await bashGate({ input: { command: `git --no-pager commit -m '${ext60Message}'` } })).action,
		"pass",
	);
	check(
		"git -c core.editor=x commit -m passes with an out-of-scope-citing message",
		(await bashGate({ input: { command: `git -c core.editor=x commit -m '${ext60Message}'` } })).action,
		"pass",
	);
	check(
		"git -C inside the scope passes beside a carved message",
		(await bashGate({ input: { command: `git -C ${cwdDir} commit -m '${ext60Message}'` } })).action,
		"pass",
	);
	check(
		"the git add compound passes with an out-of-scope-citing commit message",
		(await bashGate({ input: { command: `git add inside/file.txt && git commit -m '${ext60Message}'` } })).action,
		"pass",
	);
	check(
		"git commit -m passes with a colon-leading message (the magic ask skips message data)",
		(await bashGate({ input: { command: "git commit -m ':/ colon-leading message'" } })).action,
		"pass",
	);
	check("relative-only operand passes", (await bashGate({ input: { command: "cat inside/file.txt" } })).action, "pass");
	check("cd within the cwd subtree passes", (await bashGate({ input: { command: "cd inside" } })).action, "pass");
	check(
		"in-scope redirect target passes",
		(await bashGate({ input: { command: "echo done > inside/log.txt" } })).action,
		"pass",
	);
	check("absolute command word is not a path operand", (await bashGate({ input: { command: "/bin/echo hi" } })).action, "pass");
	check(
		"assignment-prefix RHS outside asks (the env form's argv access point)",
		(await bashGate({ input: { command: "OUT=/etc/capture.txt run" } })).action,
		"ask",
	);
	check(
		"lone assignment segment passes (bash only sets the variable)",
		(await bashGate({ input: { command: "X=/etc/capture.txt" } })).action,
		"pass",
	);
	check("in-scope glob operand passes", (await bashGate({ input: { command: "cat inside/*.txt" } })).action, "pass");
	check(
		"in-scope executor payload passes",
		(await bashGate({ input: { command: "bash -c 'cat inside/file.txt'" } })).action,
		"pass",
	);

	// ask: out-of-scope operands and cd targets through the verdict core
	const bashOut = (await bashGate({ input: { command: "cat /etc/passwd" } }));
	check("out-of-scope absolute operand asks", bashOut.action, "ask");
	checkContains("bash ask title names the tool", bashOut.title, "bash");
	checkContains("bash ask title names the resolved path", bashOut.title, "/etc/passwd");
	checkContains("bash ask title ends in the prompt", bashOut.title, "Allow?");
	const bashColon = (await bashGate({ input: { command: `cd ${colonDir}` } }));
	check("an out-of-scope cd to a colon-suffixed target asks", bashColon.action, "ask");
	checkContains("the bash ask title quotes the unchained cd segment", bashColon.title, `"cd ${colonDir}"`);
	checkContains(
		"the bash colon ask title carries the cd/pushd provenance",
		bashColon.title,
		"the scope pass extracted it from the cd/pushd target",
	);
	checkContains("bash denial reason names the policy", bashOut.denyReason, EXTRA_ROOTS_ENV);
	check("cd outside the cwd subtree asks", (await bashGate({ input: { command: "cd /etc" } })).action, "ask");
	check("cd to tilde home asks", (await bashGate({ input: { command: "cd ~" } })).action, "ask");
	// F2: cd/pushd targets extract regardless of spelling, so bare and
	// symlinked names route through the core; unresolvable targets ask
	check(
		"cd through a bare symlinked name asks",
		(await bashGate({ input: { command: "cd link-out" } })).action,
		"ask",
	);
	check(
		"pushd through a bare symlinked name asks",
		(await bashGate({ input: { command: "pushd link-out" } })).action,
		"ask",
	);
	check(
		"cd through a bare link-cwd relative name passes (the operand resolves inside the session cwd)",
		(await bashGate({ input: { command: "cd link-cwd" } })).action,
		"pass",
	);
	check(
		"pushd through a bare link-cwd relative name passes (the operand resolves inside the session cwd)",
		(await bashGate({ input: { command: "pushd link-cwd" } })).action,
		"pass",
	);
	check(
		"cd through the link-cwd spelling allows: every candidate canonicalizes inside (resolution decides scope, not spelling)",
		(await bashGate({ input: { command: `cd ${linkCwd}` } })).action,
		"pass",
	);
	check(
		"pushd through the link-cwd spelling allows: every candidate canonicalizes inside (resolution decides scope, not spelling)",
		(await bashGate({ input: { command: `pushd ${linkCwd}` } })).action,
		"pass",
	);
	check("bare cd asks (home is not lexically resolvable)", (await bashGate({ input: { command: "cd" } })).action, "ask");
	check(
		"cd - asks (OLDPWD is not lexically resolvable)",
		(await bashGate({ input: { command: "cd -" } })).action,
		"ask",
	);
	check("cd .. asks (the parent of the session cwd)", (await bashGate({ input: { command: "cd .." } })).action, "ask");
	check("pushd within the cwd subtree passes", (await bashGate({ input: { command: "pushd inside" } })).action, "pass");
	check(
		"cd option-qualified in-scope target passes",
		(await bashGate({ input: { command: "cd -L inside" } })).action,
		"pass",
	);
	check(
		"dotdot escape via relative operand asks",
		(await bashGate({ input: { command: "cat ../outside/target.txt" } })).action,
		"ask",
	);
	check(
		"bash operand through a planted symlink asks (verdict core reuse)",
		(await bashGate({ input: { command: "cat link-out/sub/target.txt" } })).action,
		"ask",
	);
	check("absolute option value outside asks", (await bashGate({ input: { command: "tool --config=/etc/app.conf" } })).action, "ask");
	check(
		"env-carried argv value outside asks",
		(await bashGate({ input: { command: "env OUT=/etc/capture.txt run" } })).action,
		"ask",
	);
	check("option value in scope passes", (await bashGate({ input: { command: "tool --config=inside/app.conf" } })).action, "pass");
	// EXT-60 boundary pins: the confirmed boundary keeps every git path
	// operand outside the cwd subtree or the allowed roots fenced
	// exactly like any other out-of-scope access, through the unchanged
	// generic extraction; green at base, pinned as regression guards.
	check(
		"git -C outside the scope asks",
		(await bashGate({ input: { command: `git -C ${outsideDir} status` } })).action,
		"ask",
	);
	check(
		"git --git-dir= outside the scope asks",
		(await bashGate({ input: { command: `git --git-dir=${outsideDir}/.git status` } })).action,
		"ask",
	);
	check(
		"git --work-tree outside the scope asks",
		(await bashGate({ input: { command: `git --work-tree ${outsideDir} status` } })).action,
		"ask",
	);
	check(
		"git add with an out-of-scope pathspec asks",
		(await bashGate({ input: { command: `git add ${outsideDir}/fence.md` } })).action,
		"ask",
	);
	check(
		"git commit with an out-of-scope pathspec beside a carved message asks",
		(await bashGate({ input: { command: `git commit -m ok ${outsideDir}/fence.md` } })).action,
		"ask",
	);
	check(
		"git commit -F with an out-of-scope message file asks",
		(await bashGate({ input: { command: `git commit -F ${outsideDir}/msg.txt` } })).action,
		"ask",
	);
	check(
		"git commit -Fm keeps its cluster tail as the -F value and its positional asks (the cluster doctrine)",
		(await bashGate({ input: { command: `git commit -Fm ${outsideDir}/fence.md` } })).action,
		"ask",
	);
	check(
		"git commit with an unlisted cluster letter asks (the cluster collapses to unmodeled extraction)",
		(await bashGate({ input: { command: `git commit -Zm '${ext60Message}'` } })).action,
		"ask",
	);
	check(
		"git commit -um keeps its positional a gated pathspec (an optional-value letter binds its glued tail, so the cluster collapses)",
		(await bashGate({ input: { command: `git commit -um ${outsideDir}/fence.md` } })).action,
		"ask",
	);
	check(
		"git tag -nm keeps its positional a gated pathspec (the same optional-value glued binding)",
		(await bashGate({ input: { command: `git tag -nm ${outsideDir}/fence.md` } })).action,
		"ask",
	);
	// EXT-60 fix-round pins: a value-taking letter's glued cluster tail is
	// the flag's value in git, so the tail extracts as a git flag value
	// and gates like the spaced spelling; the equals-split flip (git
	// reads the whole tail as one filename) and the non-file value-letter
	// over-ask (-C is a commit-ish) are pinned in their flipped
	// directions. Red-first observed at the pre-fix state: the
	// out-of-scope tails and the -C over-ask passed, the equals-tail
	// shape asked.
	check(
		"git commit -F with a glued out-of-scope tail asks (the tail is the flag's value)",
		(await bashGate({ input: { command: "git commit -F../outside/msg.txt" } })).action,
		"ask",
	);
	check(
		"git tag -F with a glued out-of-scope tail asks",
		(await bashGate({ input: { command: "git tag -F../outside/notes" } })).action,
		"ask",
	);
	check(
		"git commit -t with a glued out-of-scope template asks",
		(await bashGate({ input: { command: "git commit -t../outside/tpl" } })).action,
		"ask",
	);
	check(
		"git commit -aF with a glued out-of-scope tail behind a valueless letter asks",
		(await bashGate({ input: { command: "git commit -aF../outside/msg.txt" } })).action,
		"ask",
	);
	check(
		"git commit -F with a glued in-scope tail passes",
		(await bashGate({ input: { command: "git commit -Finside/msg.txt" } })).action,
		"pass",
	);
	check(
		"git commit -Ffoo=.. passes (git reads the glued tail as the single filename, no equals-split)",
		(await bashGate({ input: { command: "git commit -Ffoo=../outside/x msg" } })).action,
		"pass",
	);
	check(
		"git commit -C with a glued outside tail asks (the non-file value-letter over-ask, accepted direction)",
		(await bashGate({ input: { command: "git commit -C../outside/x -m msg" } })).action,
		"ask",
	);
	check(
		"a GIT_DIR= assignment prefix outside the scope asks",
		(await bashGate({ input: { command: `GIT_DIR=${outsideDir}/.git git status` } })).action,
		"ask",
	);
	// EXT-60 magic-pathspec pins: a colon-leading git argument can spell
	// the repository root, which the scan cannot resolve, so it asks
	// (the ls-files bounded rule generalized family-wide); red at base,
	// where both shapes passed silently.
	check("git add :/ asks (a colon-leading magic pathspec can spell the repository root)", (await bashGate({ input: { command: "git add :/" } })).action, "ask");
	check("git add ':(top)' asks (the quoted magic spelling rides the same floor)", (await bashGate({ input: { command: "git add ':(top)'" } })).action, "ask");
	// EXT-60 fix-round pins: the magic-pathspec ask rides the word streams
	// the scan sees behind an interposer wrapper and inside an executor
	// payload, not only the top-level git identity. Red-first observed at
	// 6c6636f: every ask pin below passed and every control held.
	check("command git add :/ asks (the interposer-stripped stream keeps the colon floor)", (await bashGate({ input: { command: "command git add :/" } })).action, "ask");
	check("env git add :/ asks", (await bashGate({ input: { command: "env git add :/" } })).action, "ask");
	check("nohup git add :/ asks", (await bashGate({ input: { command: "nohup git add :/" } })).action, "ask");
	check("nice git add :/ asks", (await bashGate({ input: { command: "nice git add :/" } })).action, "ask");
	check("timeout 5 git add :/ asks (the duration strips with the wrapper)", (await bashGate({ input: { command: "timeout 5 git add :/" } })).action, "ask");
	check("exec git add :/ asks", (await bashGate({ input: { command: "exec git add :/" } })).action, "ask");
	check("bash -c with a git payload carrying :/ asks (the executor-payload stream keeps the colon floor)", (await bashGate({ input: { command: "bash -c \"git add :/\"" } })).action, "ask");
	check("command git status passes (the stripped walk leaves ordinary git traffic alone)", (await bashGate({ input: { command: "command git status" } })).action, "pass");
	check("command git add with an in-scope pathspec passes", (await bashGate({ input: { command: "command git add inside/file.txt" } })).action, "pass");
	check("echo carrying :/ text passes (the echo data posture is untouched)", (await bashGate({ input: { command: "echo \"git add :/\"" } })).action, "pass");
	// DC-1: process-internal and data-null devices exempt from bash
	// operand verdicts only; the path tools still resolve them
	check(
		"redirect to /dev/null passes (data-null device, bash-only exemption)",
		(await bashGate({ input: { command: "make 2>/dev/null" } })).action,
		"pass",
	);
	check(
		"write redirect to /dev/null passes",
		(await bashGate({ input: { command: "echo done > /dev/null" } })).action,
		"pass",
	);
	check(
		"reading /dev/null passes (device as source)",
		(await bashGate({ input: { command: "cat /dev/null" } })).action,
		"pass",
	);
	check(
		"fd-device redirect passes",
		(await bashGate({ input: { command: "echo done > /dev/fd/3" } })).action,
		"pass",
	);
	check(
		"/dev/tty stays gated (it reads user input)",
		(await bashGate({ input: { command: "cat /dev/tty" } })).action,
		"ask",
	);
	check(
		"arbitrary device nodes stay gated",
		(await bashGate({ input: { command: "cat /dev/sda" } })).action,
		"ask",
	);
	check(
		"reading /dev/stdin passes (process-internal stream, same class as stdout/stderr)",
		(await bashGate({ input: { command: "cat /dev/stdin" } })).action,
		"pass",
	);
	check(
		"redirect source /dev/stdin passes",
		(await bashGate({ input: { command: "tr a b < /dev/stdin" } })).action,
		"pass",
	);
	check(
		"redirect to an out-of-scope file still asks",
		(await bashGate({ input: { command: "> /etc/capture.txt" } })).action,
		"ask",
	);
	check(
		"device exemption does not reach the path tools",
		resolveScopeTarget(cwdDir, customRoots, "/dev/null").scope,
		"ask",
	);

	// F1: redirect targets extract wherever they sit; a segment-head one
	// would otherwise read as the executable and pass silently
	check(
		"redirect-only command at segment head asks",
		(await bashGate({ input: { command: `> ${outFile}` } })).action,
		"ask",
	);
	check(
		"append redirect at segment head asks",
		(await bashGate({ input: { command: `echo ok; >> ${outFile}` } })).action,
		"ask",
	);
	check(
		"read-write redirect at segment head asks",
		(await bashGate({ input: { command: `<> ${outFile}` } })).action,
		"ask",
	);
	check(
		"background stream redirect after a command asks",
		(await bashGate({ input: { command: `make &> ${outFile}` } })).action,
		"ask",
	);
	check(
		"fd duplication stays inert",
		(await bashGate({ input: { command: "echo ok 2>&1" } })).action,
		"pass",
	);
	check(
		"input fd duplication stays inert",
		(await bashGate({ input: { command: "cat <&0" } })).action,
		"pass",
	);

	// substitution bias: the scanner cannot see expansion results it
	// cannot prove result-bounded (EXT-40: the unbounded class floors
	// exactly as before; the bounded command-substitution allowance
	// pins below)
	check(
		"command substitution biases toward ask",
		(await bashGate({ input: { command: "echo $(cat inside/file.txt)" } })).action,
		"ask",
	);
	// EXT-40: a backtick ls over an in-scope dir is the bounded
	// discovery idiom; the result derives from in-scope arguments, so
	// it passes like its $() spelling (the pin this allowance flips)
	check("backtick bounded substitution passes", (await bashGate({ input: { command: "cat `ls inside`" } })).action, "pass");
	check("process substitution asks", (await bashGate({ input: { command: "cat <(cat inside/file.txt)" } })).action, "ask");
	check("bare variable expansion biases toward ask", (await bashGate({ input: { command: "cat $HOME/notes" } })).action, "ask");
	check(
		"variable inside quotes biases toward ask",
		(await bashGate({ input: { command: 'cat "$HOME/notes"' } })).action,
		"ask",
	);

	// EXT-68: the safe expansion class. The integer-valued special
	// parameters (?, $, #, !) carry integers bash derives from shell
	// state alone, so both spellings pass in every posture, and the
	// exit-status capture is the fleet's standard exit-gating idiom.
	// Red-first battery observed at base 43ce20b: every pin in the pass
	// block below asked at base (the position-blind traversal flagged
	// the special_variable_name node exactly as it flags $USER), and
	// every pin in the refusal block passed at base and stays green.
	check("the bare exit-status expansion passes", (await bashGate({ input: { command: "echo $?" } })).action, "pass");
	check("the quoted exit-status capture passes", (await bashGate({ input: { command: 'echo "test exit: $?"' } })).action, "pass");
	check(
		"the filed incident command passes end to end headless",
		(await bashGate({ input: { command: 'make test 2>&1 | tail -8; echo "test exit: $?"' }, hasUI: false })).action,
		"pass",
	);
	check("the exit-status assignment value passes", (await bashGate({ input: { command: "x=$?" } })).action, "pass");
	check("the brace exit-status spelling passes", (await bashGate({ input: { command: "echo ${?}" } })).action, "pass");
	check("the shell-pid special passes", (await bashGate({ input: { command: "echo $$" } })).action, "pass");
	check("the argument-count special passes", (await bashGate({ input: { command: "echo $#" } })).action, "pass");
	check("the last-background-pid special passes", (await bashGate({ input: { command: "echo $!" } })).action, "pass");
	check("an exit-status test guard passes (position independence)", (await bashGate({ input: { command: "test $? -eq 0" } })).action, "pass");
	check("an exit-status if guard passes (position independence)", (await bashGate({ input: { command: "if test $? -eq 0; then echo ok; fi" } })).action, "pass");
	// EXT-68 refusal matrix: the safe class narrows only its own
	// members; every user-data-bearing expansion floors exactly as
	// before, and a literal out-of-scope piece beside a safe expansion
	// still gates. These pins are green at base and stay green: they
	// are the over-widening guard, and adding any non-integer name to
	// the safe set turns one red.
	check("command substitution carrying a danger shape still asks", (await bashGate({ input: { command: 'echo "$(rm -rf inside)"' } })).action, "ask");
	check("an unbounded backtick still asks", (await bashGate({ input: { command: "echo `cat inside/file.txt`" } })).action, "ask");
	check("an exit-status capture inside an executor payload still asks (the raw-dollar bias)", (await bashGate({ input: { command: "bash -c 'echo exit: $?'" } })).action, "ask");
	check("a quoted positional parameter still asks", (await bashGate({ input: { command: 'cat "$1"' } })).action, "ask");
	check("the positional-list special still asks", (await bashGate({ input: { command: 'echo "$@"' } })).action, "ask");
	check("the shell-flags special still asks", (await bashGate({ input: { command: "echo $-" } })).action, "ask");
	check("an array value still asks", (await bashGate({ input: { command: 'echo "${arr[0]}"' } })).action, "ask");
	check("a variable inside arithmetic still asks", (await bashGate({ input: { command: "x=$((w+1))" } })).action, "ask");
	check("a nested substitution inside arithmetic still asks", (await bashGate({ input: { command: "y=$(( $(echo 1) + 2 ))" } })).action, "ask");
	check("an out-of-scope operand beside a safe expansion still asks", (await bashGate({ input: { command: "echo $?; cat /etc/passwd" } })).action, "ask");
	check("a literal path fragment sharing a word with a safe expansion still asks", (await bashGate({ input: { command: 'cat "/etc$?"' } })).action, "ask");

	// EXT-68 fix round: the operator-free boundary. The safe class is
	// the plain spellings only; a brace form carrying a grammar
	// operator (the indirect bang, the length hash) floors to the
	// substitution ask, because the indirect class reads user data
	// through the bang (${!#} is the last-argument idiom) and the
	// length class stays the plan's deferred candidate (D4). Red-first
	// battery observed at base 8028176: the ${!?}, ${!$}, ${#?}, and
	// ${#$} pins passed silently at base (the operator-blind predicate
	// cleared their in-set named child) and turn ask with the
	// tightening; the ${!#}, ${#!}, and ${##} parses yield no named
	// child, and the dollar-star parses an out-of-set member, so their
	// ask pins are green guards at base and after.
	check("an indirect operand expansion still asks (the brace-bang-hash)", (await bashGate({ input: { command: 'cat "${!#}/notes"' } })).action, "ask");
	check("an indirect exit-status spelling still asks (the brace-bang-question)", (await bashGate({ input: { command: "echo ${!?}" } })).action, "ask");
	check("an indirect shell-pid spelling still asks (the brace-bang-dollar)", (await bashGate({ input: { command: "echo ${!$}" } })).action, "ask");
	check("an exit-status length spelling still asks (the hash operator)", (await bashGate({ input: { command: "echo ${#?}" } })).action, "ask");
	check("a shell-pid length spelling still asks (the hash operator)", (await bashGate({ input: { command: "echo ${#$}" } })).action, "ask");
	check("a last-background-pid length spelling still asks (the hash operator)", (await bashGate({ input: { command: "echo ${#!}" } })).action, "ask");
	check("an argument-count length spelling still asks (the hash operator)", (await bashGate({ input: { command: "echo ${##}" } })).action, "ask");
	check("the positional-list special still asks (the quoted dollar-star)", (await bashGate({ input: { command: 'echo "$*"' } })).action, "ask");

	// EXT-40: result-bounded command substitution. A substitution passes
	// silently when its inner command gates clean through the existing
	// machinery (every operand in-scope, no nested substitution, no
	// executor, no interposition, no deferred-execution vector) AND the
	// inner head is result-bounded: output provably derives from
	// in-scope ARGUMENTS, never file contents. The security bar is the
	// direct-route equivalence: the substitution route must not do
	// better than the model reading the note then running the gated
	// literal command, so a result riding in-scope file contents (cat,
	// grep over files, sed, awk) still asks, and every unrecognized
	// inner head asks (fail-safe; the vocabulary only grows through
	// adversarial review of what each command can emit).
	check("the discovery idiom passes: ls piped to grep over an in-scope dir", (await bashGate({ input: { command: "echo $(ls inside | grep file)" } })).action, "pass");
	check("an in-scope path-like inner operand passes through the consumer gate", (await bashGate({ input: { command: "cat $(ls inside/sub)" } })).action, "pass");
	check("a bounded site as a redirect destination passes", (await bashGate({ input: { command: "echo x > $(ls inside)" } })).action, "pass");
	check("a bounded site as an out-of-scope redirect destination asks", (await bashGate({ input: { command: "echo x > $(ls /etc)" } })).action, "ask");
	check("a bounded substitution feeding an outer operand passes", (await bashGate({ input: { command: "cat $(ls inside)" } })).action, "pass");
	check("a bare bounded substitution passes", (await bashGate({ input: { command: "echo $(ls)" } })).action, "pass");
	check("a bounded substitution as an assignment value passes", (await bashGate({ input: { command: "x=$(ls inside)" } })).action, "pass");
	check("an out-of-scope inner operand asks", (await bashGate({ input: { command: "echo $(ls /etc)" } })).action, "ask");
	check("content-derived results ask", (await bashGate({ input: { command: "echo $(cat inside/file.txt)" } })).action, "ask");
	check("cat is not an admitted filter stage", (await bashGate({ input: { command: "echo $(ls inside | cat)" } })).action, "ask");
	check("an unknown inner head asks (fail-safe)", (await bashGate({ input: { command: "echo $(cd inside)" } })).action, "ask");
	check("nested substitution in the inner asks", (await bashGate({ input: { command: "echo $(ls $(ls inside))" } })).action, "ask");
	check("a bounded site next to an unbounded site asks", (await bashGate({ input: { command: "echo $(ls inside) $(cat inside/file.txt)" } })).action, "ask");
	check("a bounded substitution does not exempt an outer operand", (await bashGate({ input: { command: "cat $(ls inside) /etc/passwd" } })).action, "ask");
	check("an executor inner command asks", (await bashGate({ input: { command: "echo $(bash -c 'ls inside')" } })).action, "ask");
	check("an interposed inner command asks", (await bashGate({ input: { command: "echo $(env ls inside)" } })).action, "ask");
	check("a deferred-execution vector in the inner asks", (await bashGate({ input: { command: "echo $(PATH=/etc ls inside)" } })).action, "ask");
	// --- the EXT-40 result-bounded vocabulary, one pin per entry -------
	check("ls substitutes", (await bashGate({ input: { command: "echo $(ls -1 inside)" } })).action, "pass");
	check("find substitutes without exec or printf actions", (await bashGate({ input: { command: "echo $(find inside -name '*.txt' -print)" } })).action, "pass");
	check("find -exec asks", (await bashGate({ input: { command: "echo $(find inside -exec cat {} +)" } })).action, "ask");
	check("find -execdir asks", (await bashGate({ input: { command: "echo $(find inside -execdir ls {} +)" } })).action, "ask");
	check("find -ok asks", (await bashGate({ input: { command: "echo $(find inside -ok rm {} \\;)" } })).action, "ask");
	check("find -printf asks (escape synthesis rides the format, not an operand)", (await bashGate({ input: { command: "echo $(find inside -printf '%p\\n')" } })).action, "ask");
	check("find -fprintf asks", (await bashGate({ input: { command: "echo $(find inside -fprintf inside/out '%p')" } })).action, "ask");
	// PI-12: the find action-flag floor. The executor family (-exec and
	// -execdir, -ok and -okdir, both the semicolon and plus terminators)
	// executes an arbitrary command over the walked tree whose payload
	// the scan cannot see through; the synthesis family (-printf,
	// -fprintf) processes byte escapes that can synthesize path
	// spellings the operand gate never saw. Both ask family-wide on the
	// plain command node, reusing FIND_DISQUALIFYING_ARG_PREFIXES as the
	// single source, and the allowed families stay green on both sides
	// of every prefix boundary. Red-first observed at base 9c00ebc:
	// every ask pin below passed at base; the allowed-family, drift,
	// roots, and headless-shape pins held.
	check("find -exec with the semicolon terminator asks", (await bashGate({ input: { command: "find inside -exec rm {} \\;" } })).action, "ask");
	check("find -exec with the plus terminator asks", (await bashGate({ input: { command: "find inside -exec rm {} +" } })).action, "ask");
	check("find -execdir asks", (await bashGate({ input: { command: "find inside -execdir rm {} \\;" } })).action, "ask");
	check("find -ok asks", (await bashGate({ input: { command: "find inside -ok rm {} \\;" } })).action, "ask");
	check("find -okdir asks", (await bashGate({ input: { command: "find inside -okdir rm {} +" } })).action, "ask");
	check("find -printf asks", (await bashGate({ input: { command: "find inside -printf '%p\\n'" } })).action, "ask");
	check("find -fprintf to an in-scope file target asks (the floor asks, not the operand)", (await bashGate({ input: { command: "find inside -fprintf inside/f.txt '%p'" } })).action, "ask");
	checkContains("the executor ask names the flag spelling", (await bashGate({ input: { command: "find inside -exec rm {} \\;" } })).title, '"-exec"');
	checkContains("the executor ask names the walked-tree execution", (await bashGate({ input: { command: "find inside -exec rm {} \\;" } })).title, "executes an arbitrary command over the walked tree");
	checkContains("the synthesis ask names the escape synthesis", (await bashGate({ input: { command: "find inside -printf '%p\\n'" } })).title, "byte escapes");
	check("find -print passes (the plain emitter stays green)", (await bashGate({ input: { command: "find inside -print" } })).action, "pass");
	check("find -print0 passes (the plain emitter stays green)", (await bashGate({ input: { command: "find inside -print0" } })).action, "pass");
	check("find -ls passes (the plain emitter stays green)", (await bashGate({ input: { command: "find inside -ls" } })).action, "pass");
	check("find -fprint to an in-scope file target passes (the allowed file writer, operand-gated)", (await bashGate({ input: { command: "find inside -fprint inside/f.txt" } })).action, "pass");
	check("find -fprint0 to an in-scope file target passes (the allowed file writer, operand-gated)", (await bashGate({ input: { command: "find inside -fprint0 inside/f.txt" } })).action, "pass");
	check("find -fls to an in-scope file target passes (the allowed file writer, operand-gated)", (await bashGate({ input: { command: "find inside -fls inside/f.txt" } })).action, "pass");
	check("find -fprint to an out-of-scope file target asks through the operand", (await bashGate({ input: { command: "find inside -fprint ../outside/f.txt" } })).action, "ask");
	check("find -fprint0 to an out-of-scope file target asks through the operand", (await bashGate({ input: { command: "find inside -fprint0 ../outside/f0.txt" } })).action, "ask");
	check("find -fls to an out-of-scope file target asks through the operand", (await bashGate({ input: { command: "find inside -fls ../outside/f.txt" } })).action, "ask");
	check("find -delete passes under in-scope roots (the considered boundary)", (await bashGate({ input: { command: "find inside -delete" } })).action, "pass");
	check("find / -delete asks through the roots operand", (await bashGate({ input: { command: "find / -delete" } })).action, "ask");
	check("a path-shaped -name value spelling an out-of-scope path still asks (the drift property unchanged)", (await bashGate({ input: { command: "find inside -name '/etc/*' -print" } })).action, "ask");
	check("find / still asks (the roots operand gate unchanged)", (await bashGate({ input: { command: "find /" } })).action, "ask");
	check("find /etc -name x still asks (the roots operand gate unchanged)", (await bashGate({ input: { command: "find /etc -name x" } })).action, "ask");
	check("find -printf piped into xargs rm asks through the floored producer stage", (await bashGate({ input: { command: "find inside -printf '%p\\n' | xargs rm" } })).action, "ask");
	check("find -print0 piped into xargs -0 rm passes (the plain-emitter twin, the standard idiom)", (await bashGate({ input: { command: "find inside -print0 | xargs -0 rm" } })).action, "pass");
	check("the floored spelling blocks headless (the fail-closed family's shape)", (await bashGate({ input: { command: "find inside -exec rm {} \\;" }, hasUI: false })).action, "block");
	// PI-12 fix round 2: the wrapper reach and the prefix boundary's
	// adjacency pins. The interposer-stripped arm mirrors the EXT-60 git
	// walk: the strip consumes command/env/nohup/nice/timeout/exec plus
	// a timeout duration, and a stripped spelling reaching find asks on
	// the first action flag. Red-first observed at base 9c00ebc and
	// again after the top-level arm: every wrapper ask pin below
	// passed; the no-flag control and the watch residual held.
	check("command find -exec asks (the interposer-stripped stream keeps the floor)", (await bashGate({ input: { command: "command find inside -exec rm {} \\;" } })).action, "ask");
	check("env find -exec asks", (await bashGate({ input: { command: "env find inside -exec rm {} \\;" } })).action, "ask");
	check("nohup find -printf asks", (await bashGate({ input: { command: "nohup find inside -printf '%p\\n'" } })).action, "ask");
	check("nice find -ok asks", (await bashGate({ input: { command: "nice find inside -ok rm {} \\;" } })).action, "ask");
	check("timeout 5 find -printf asks (the duration strips with the wrapper)", (await bashGate({ input: { command: "timeout 5 find inside -printf '%p\\n'" } })).action, "ask");
	check("exec find -fprintf asks", (await bashGate({ input: { command: "exec find inside -fprintf inside/f.txt '%p'" } })).action, "ask");
	check("env find without an action flag passes (the floor keys on the family, not the wrapper)", (await bashGate({ input: { command: "env find inside -name '*.txt' -print" } })).action, "pass");
	check("watch find -exec passes (the documented wrapper residual)", (await bashGate({ input: { command: "watch find inside -exec rm {} \\;" } })).action, "pass");
	check("find -fprint stays pass beside the -fprintf ask (the -f/-fprintf prefix boundary, the writer twin)", (await bashGate({ input: { command: "find inside -fprint inside/f.txt" } })).action, "pass");
	check("find -print0 stays pass beside the -printf ask (the emitter twin)", (await bashGate({ input: { command: "find inside -print0" } })).action, "pass");
	// PI-18: the executor-payload reach. The arm mirrors the EXT-60 git
	// payload arm: when the walk re-splits executor payload pieces, the
	// find floor consults each payload token's piece stream, so a find
	// spelling riding inside a bash -c or eval payload asks on its
	// first action flag, the residual class the PI-12 worker flagged.
	// The strip inside findActionFlagAsk is self-contained
	// (bindsLeadingDuration false, the git arm's own posture), so a
	// nested interposer and its duration strip inside the payload too.
	// Red-first observed at base d3ac203: every ask, title, and block
	// pin below passed at base (the shapes rode their pre-PI-12 pass);
	// the no-flag control and the cross-token residual held. The
	// mirrored boundary stays pinned: the cross-token executor payload
	// (each word its own argument token) keeps its pass, the same
	// residual git's floor records.
	check("bash -c with a find payload carrying -exec asks (the executor-payload stream keeps the action-flag floor)", (await bashGate({ input: { command: 'bash -c "find inside -exec rm {} \\;"' } })).action, "ask");
	check("bash -c with a find payload carrying -printf asks", (await bashGate({ input: { command: "bash -c 'find inside -printf \"%p\\n\"'" } })).action, "ask");
	check("eval with a find payload carrying -exec asks", (await bashGate({ input: { command: 'eval "find inside -exec rm {} \\;"' } })).action, "ask");
	check("bash -c with a nested-interposer find payload carrying -exec asks (the payload's own strip consumes the wrapper and duration)", (await bashGate({ input: { command: 'bash -c "timeout 5 find inside -exec rm {} \\;"' } })).action, "ask");
	check("bash -c with a find payload without an action flag passes (the floor keys on the family, not the wrapper)", (await bashGate({ input: { command: 'bash -c "find inside -print"' } })).action, "pass");
	check("the cross-token executor payload passes (the mirrored git residual, each word its own argument token)", (await bashGate({ input: { command: 'bash -c find inside -exec rm {} \\;' } })).action, "pass");
	check("the floored payload spelling blocks headless (the fail-closed family's shape)", (await bashGate({ input: { command: 'bash -c "find inside -exec rm {} \\;"' }, hasUI: false })).action, "block");
	checkContains("the payload ask names the flag spelling", (await bashGate({ input: { command: 'bash -c "find inside -exec rm {} \\;"' } })).title, '"-exec"');
	checkContains("the payload ask names the walked-tree execution", (await bashGate({ input: { command: 'bash -c "find inside -exec rm {} \\;"' } })).title, "executes an arbitrary command over the walked tree");
	check("git ls-files substitutes", (await bashGate({ input: { command: "echo $(git ls-files)" } })).action, "pass");
	check("git ls-files substitutes with a plain in-scope pathspec", (await bashGate({ input: { command: "echo $(git ls-files inside)" } })).action, "pass");
	check("other git subcommands ask", (await bashGate({ input: { command: "echo $(git status --short)" } })).action, "ask");
	check("git magic pathspecs ask (they can spell outside the cwd)", (await bashGate({ input: { command: "echo $(git ls-files :/)" } })).action, "ask");
	check("git pathspecs outside ask through operand gating", (await bashGate({ input: { command: "echo $(git ls-files ../outside)" } })).action, "ask");
	check("echo $(git status) asks (the substitution bias is unchanged for git)", (await bashGate({ input: { command: "echo $(git status)" } })).action, "ask");
	check("echo $(git commit -m msg) asks (a modeled message verb inside a substitution still asks)", (await bashGate({ input: { command: `echo $(git commit -m '${ext60Message}')` } })).action, "ask");
	check("basename substitutes", (await bashGate({ input: { command: "echo $(basename inside/file.txt)" } })).action, "pass");
	check("dirname substitutes", (await bashGate({ input: { command: "echo $(dirname inside/file.txt)" } })).action, "pass");
	check("printf substitutes with literal in-scope arguments", (await bashGate({ input: { command: "echo $(printf '%s\\n' inside/file.txt)" } })).action, "pass");
	check("printf byte-synthesis escapes ask", (await bashGate({ input: { command: "echo $(printf '\\057etc\\057passwd')" } })).action, "ask");
	// --- the EXT-40 stdin-filter vocabulary, pinned per head with its
	// --- file-operand and recursion floors -----------------------------
	check("grep filters the pipeline's bounded stdin", (await bashGate({ input: { command: "echo $(ls inside | grep -e file -e txt)" } })).action, "pass");
	check("grep recursion asks (it reads directory contents, not stdin)", (await bashGate({ input: { command: "echo $(ls inside | grep -r pattern)" } })).action, "ask");
	check("a grep file operand asks", (await bashGate({ input: { command: "echo $(ls inside | grep pattern inside/file.txt)" } })).action, "ask");
	check("head filters bounded stdin", (await bashGate({ input: { command: "echo $(ls inside | head -n 1)" } })).action, "pass");
	check("a head file operand asks", (await bashGate({ input: { command: "echo $(ls inside | head inside/file.txt)" } })).action, "ask");
	check("tail filters bounded stdin", (await bashGate({ input: { command: "echo $(ls inside | tail -n 1)" } })).action, "pass");
	check("tail -F asks (it emits followed file contents)", (await bashGate({ input: { command: "echo $(ls inside | tail -F inside/file.txt)" } })).action, "ask");
	check("sort filters bounded stdin", (await bashGate({ input: { command: "echo $(ls inside | sort)" } })).action, "pass");
	check("a sort file operand asks", (await bashGate({ input: { command: "echo $(ls inside | sort inside/file.txt)" } })).action, "ask");
	check("sort --files0-from=- asks (it reads stdin as a file list and emits those files' contents)", (await bashGate({ input: { command: "cat $(find inside -print0 | sort --files0-from=-)" } })).action, "ask");
	check("sort --files0-from - asks (the separated value spells the same stdin-as-filenames read)", (await bashGate({ input: { command: "cat $(find inside -print0 | sort --files0-from -)" } })).action, "ask");
	check("sort --files0-from=inside/list asks (the list gates, the paths it names ride unseen)", (await bashGate({ input: { command: "cat $(find inside -print0 | sort --files0-from=inside/list)" } })).action, "ask");
	check("sort --files=- asks (GNU resolves the unambiguous abbreviation as --files0-from)", (await bashGate({ input: { command: "cat $(find inside -print0 | sort --files=-)" } })).action, "ask");
	check("sort --files0 - asks (the separated abbreviated flag spells the same read)", (await bashGate({ input: { command: "cat $(find inside -print0 | sort --files0 -)" } })).action, "ask");
	check("sort --fil=- asks (the family-root floor closes every unambiguous abbreviation)", (await bashGate({ input: { command: "cat $(find inside -print0 | sort --fil=-)" } })).action, "ask");
	check("sort --field-separator=: passes (the root stays exact, no benign over-match)", (await bashGate({ input: { command: "echo $(ls inside | sort --field-separator=:)" } })).action, "pass");
	check("sort -o to an in-scope target passes (the emission stays the sorted stdin)", (await bashGate({ input: { command: "echo $(ls inside | sort -o inside/sorted)" } })).action, "pass");
	check("sort -o to an out-of-scope target asks through operand gating", (await bashGate({ input: { command: "echo $(ls inside | sort -o /etc/sorted)" } })).action, "ask");
	check("uniq filters bounded stdin", (await bashGate({ input: { command: "echo $(ls inside | sort | uniq -c)" } })).action, "pass");
	check("wc substitutes (its emission is counts over gated operands)", (await bashGate({ input: { command: "echo $(ls inside | wc -l)" } })).action, "pass");
	check("wc --files0-from=- asks (reading the name list opens the files it names)", (await bashGate({ input: { command: "cat $(ls inside | wc --files0-from=-)" } })).action, "ask");
	check("wc --files0-from inside/list asks (the =FILE list gates while the paths it names ride)", (await bashGate({ input: { command: "cat $(ls inside | wc --files0-from inside/list)" } })).action, "ask");
	check("wc -c --files=- asks (the abbreviated family floors wc too)", (await bashGate({ input: { command: "cat $(ls inside | wc -c --files=-)" } })).action, "ask");
	check("wc keeps a plain file operand (counts, never contents, and the operand gates)", (await bashGate({ input: { command: "echo $(ls inside | wc inside/file.txt)" } })).action, "pass");
	check("cut filters bounded stdin", (await bashGate({ input: { command: "echo $(ls inside | cut -d. -f1)" } })).action, "pass");
	check("a filter as the first stage asks (its stdin is not the pipeline's)", (await bashGate({ input: { command: "echo $(grep pattern)" } })).action, "ask");
	check("sed is not an admitted filter (its script can synthesize output)", (await bashGate({ input: { command: "echo $(ls inside | sed 's/.*/x/')" } })).action, "ask");
	check("awk is not an admitted filter (its program can synthesize output)", (await bashGate({ input: { command: "echo $(ls inside | awk '{print 1}')" } })).action, "ask");
	check("tr is not an admitted filter (char mapping can synthesize paths)", (await bashGate({ input: { command: "echo $(ls inside | tr 'xy' '/e')" } })).action, "ask");
	// --- the EXT-40 emission-seam floors (fix round 3): flags and escape
	// --- values the head itself formats into the emission break the
	// --- arguments-only premise, so the vocabulary floors them ----------
	// --- fix round 4: both runtimes resolve unambiguous long-option
	// --- abbreviations, so the riding pins ride the ladder bottoms the
	// --- full-spelling roots missed and the guards lock the benign
	// --- neighbors green -------------------------------------------------
	check("git ls-files --format hex interpolation asks (the %x bytes reconstruct a path no operand spelled)", (await bashGate({ input: { command: "cat $(git ls-files --format=%x2fetc%x2fpasswd)" } })).action, "ask");
	check("git ls-files --format tab interpolation asks (the emitted tab re-splits an absolute fragment into its own word)", (await bashGate({ input: { command: "cat $(git ls-files --format=a%x09/etc/passwd)" } })).action, "ask");
	check("git ls-files -z asks (the raw NUL-joined emission is no longer the quoted relative paths the gate saw)", (await bashGate({ input: { command: "cat $(git ls-files -z)" } })).action, "ask");
	check("git ls-files --eol asks (it reads file bytes and formats their classification into the emission)", (await bashGate({ input: { command: "cat $(git ls-files --eol)" } })).action, "ask");
	check("git ls-files --full-name passes (the floor roots stay exact, no benign over-match)", (await bashGate({ input: { command: "echo $(git ls-files --full-name)" } })).action, "pass");
	check("printf tab escape asks (printf interprets the escape and the result word-splits an absolute path free)", (await bashGate({ input: { command: "cat $(printf 'a\\t/etc/passwd')" } })).action, "ask");
	check("printf tab escape asks double-quoted (the gate collapses the escape the runtime keeps)", (await bashGate({ input: { command: 'cat $(printf "a\\t/etc/passwd")' } })).action, "ask");
	check("printf %b argument escapes ask (the floor reads every argument, not just the format)", (await bashGate({ input: { command: "cat $(printf '%b' 'a\\t/etc/passwd')" } })).action, "ask");
	check("ls --time-style=+FORMAT asks (the runtime strips the + marker and emits the remainder absolute)", (await bashGate({ input: { command: "cat $(ls -l --time-style=+/etc/passwd)" } })).action, "ask");
	check("ls --time-style=long-iso asks (the floor is by root, the metadata-formatting flag floors whole)", (await bashGate({ input: { command: "cat $(ls -l --time-style=long-iso)" } })).action, "ask");
	check("ls --format= asks (the output-format flag joins the same root floor)", (await bashGate({ input: { command: "cat $(ls --format=single-column)" } })).action, "ask");
	check("ls --full-time passes (the floor roots stay exact, no benign over-match)", (await bashGate({ input: { command: "echo $(ls --full-time inside)" } })).action, "pass");
	check("ls -l passes (plain long listing keeps its substitution allowance)", (await bashGate({ input: { command: "echo $(ls -l inside)" } })).action, "pass");
	check("git ls-files --fo= hex interpolation asks (the shortest accepted format spelling rides the same bytes)", (await bashGate({ input: { command: "cat $(git ls-files --fo=%x2fetc%x2fpasswd)" } })).action, "ask");
	check("git ls-files --form= tab interpolation asks (a mid-ladder spelling rides the same re-split)", (await bashGate({ input: { command: "cat $(git ls-files --form=a%x09/etc/passwd)" } })).action, "ask");
	check("git ls-files --eo asks (the abbreviation resolves to --eol's file-byte classification)", (await bashGate({ input: { command: "cat $(git ls-files --eo)" } })).action, "ask");
	check("git ls-files -tz asks (the cluster carries -z in its tail where a prefix root cannot see it)", (await bashGate({ input: { command: "cat $(git ls-files -tz)" } })).action, "ask");
	check("git ls-files --fu passes (the format root stops before the full-name family)", (await bashGate({ input: { command: "echo $(git ls-files --fu)" } })).action, "pass");
	check("git ls-files --error-unmatch passes (the eol root stops before the error family)", (await bashGate({ input: { command: "echo $(git ls-files --error-unmatch)" } })).action, "pass");
	check("ls --time-styl=+FORMAT asks (the abbreviated spelling strips the same + marker)", (await bashGate({ input: { command: "cat $(ls -l --time-styl=+/etc/passwd)" } })).action, "ask");
	check("ls --time-styl +FORMAT asks (the separated abbreviated spelling rides the same emission)", (await bashGate({ input: { command: "cat $(ls -l --time-styl +/etc/passwd)" } })).action, "ask");
	check("ls --time-=+FORMAT asks (the ladder bottom is itself an accepted spelling)", (await bashGate({ input: { command: "cat $(ls -l --time-=+/etc/passwd)" } })).action, "ask");
	check("ls --fo= asks (the abbreviated output-format spelling joins the same over-block)", (await bashGate({ input: { command: "cat $(ls --fo=single-column)" } })).action, "ask");
	check("ls --time=atime passes (the exact selector keeps its allowance)", (await bashGate({ input: { command: "echo $(ls --time=atime inside)" } })).action, "pass");
	check("ls --tabsize=8 passes (the tabsize family stays outside the format root)", (await bashGate({ input: { command: "echo $(ls --tabsize=8 inside)" } })).action, "pass");
	check("ls --file-type passes (the format root stops before the file-type family)", (await bashGate({ input: { command: "echo $(ls --file-type inside)" } })).action, "pass");

	// DC-2: single-quoted spans are inert for the substitution test;
	// double-quoted and unquoted $ still gate; the ANSI-C form is a
	// quoted argument shape (PI-11) whose decoded bytes gate as an
	// ordinary quoted operand
	check(
		"single-quoted awk program passes (bash cannot expand it)",
		(await bashGate({ input: { command: "awk '{print $1}' inside/file.txt" } })).action,
		"pass",
	);
	check(
		"single-quoted literal dollar passes",
		(await bashGate({ input: { command: "grep '\\$' inside/file.txt" } })).action,
		"pass",
	);
	check(
		"single-quoted backticks pass (inert in bash)",
		(await bashGate({ input: { command: "echo '`ls inside`'" } })).action,
		"pass",
	);
	check(
		"ANSI-C quoting rides the quoted-operand posture (the $ is grammar structure; the decoded pattern bytes are data and the in-scope file passes)",
		(await bashGate({ input: { command: "grep $'\\t' inside/file.txt" } })).action,
		"pass",
	);
	check(
		"executor payload dollars still ask (a child shell re-evaluates them)",
		(await bashGate({ input: { command: "bash -c 'echo $HOME/notes'" } })).action,
		"ask",
	);
	check(
		"executor payload bare cd asks",
		(await bashGate({ input: { command: "bash -c 'cd'" } })).action,
		"ask",
	);

	// R1: the quote walker honors backslash escapes, so an escaped quote
	// is a literal apostrophe, never a span opener, and the $ behind it
	// still gates; an escaped dollar is literal and passes
	check(
		"escaped-quote substitution bypass asks",
		(await bashGate({ input: { command: "echo \\' && cat \"$HOME/secrets\"" } })).action,
		"ask",
	);
	check(
		"a lone escaped quote passes (literal apostrophe, nothing live)",
		(await bashGate({ input: { command: "echo \\'" } })).action,
		"pass",
	);
	check(
		"escaped dollar is a literal (walker escape handling)",
		(await bashGate({ input: { command: "cat \\$HOME/notes" } })).action,
		"pass",
	);

	// unmodeled syntax biases toward ask
	// SEMANTIC FLIP (PISCOPE-2-2, sanctioned Blocks Q3): grouping parens
	// used to bail as unmodeled syntax; under the AST the subshell parses
	// and the inner commands' operands gate. The ask verdict is preserved
	// here through operand extraction (cd /etc), not through the bail
	// class.
	check("grouping parens ask", (await bashGate({ input: { command: "(cd /etc && cat passwd)" } })).action, "ask");
	// SEMANTIC FLIP (PISCOPE-2-2, sanctioned Blocks Q3): brace expansion
	// text used to bail as unmodeled syntax; the grammar parses it as a
	// concatenation whose text still gates through the operand core.
	check("brace expansion asks", (await bashGate({ input: { command: "cat /etc/{passwd,group}" } })).action, "ask");
	// SEMANTIC FLIP (PISCOPE-2-2, sanctioned Blocks Q3): a trailing
	// comment used to bail the scan; bash never executes a comment, so
	// the AST walk reads none of it and the command's own operands gate.
	check(
		"trailing comments pass (a comment is inert to bash)",
		(await bashGate({ input: { command: "cat inside/file.txt # trailing note" } })).action,
		"pass",
	);
	// SEMANTIC FLIP (PISCOPE-2-2, sanctioned Blocks Q3): heredocs used to
	// bail the scan; the grammar parses the redirect and the body, the
	// tag is not an operand, and a plain body names nothing, so an
	// in-scope heredoc runs unprompted. Interpolating bodies still ask
	// (their expansions run) and ERROR-bearing parses still bail.
	check("heredocs parse and run unprompted", (await bashGate({ input: { command: "cat << EOF\nbody\nEOF" } })).action, "pass");
	check("unterminated quotes ask", (await bashGate({ input: { command: "cat 'inside/file.txt" } })).action, "ask");
	check("trailing escape asks", (await bashGate({ input: { command: "cat inside/\\" } })).action, "ask");
	// F3: backslash-newline continuations remove the way bash removes
	// them, so the continuation line cannot hide behind the join
	check(
		"glued continuation cannot hide an absolute operand",
		(await bashGate({ input: { command: "cat \\\n/etc/passwd" } })).action,
		"ask",
	);
	check(
		"indented continuation cannot hide an absolute operand",
		(await bashGate({ input: { command: "cat \\\n   /etc/passwd" } })).action,
		"ask",
	);
	check(
		"in-scope continuation passes",
		(await bashGate({ input: { command: "cat \\\ninside/file.txt" } })).action,
		"pass",
	);

	// quoted text at a data position passes (SEMANTIC FLIP, EXT-52-1, the
	// 2026-11-29 23:50 directive recorded in the task Work Log and the plan
	// Decision Log: fencing matches command plus file path, so a path named
	// inside quoted prose at a data position is a mention, not an access;
	// this supersedes the PAUSE EXTENDED withdrawn-exemption ruling of
	// 2026-11-23 for modeled data commands, while quoted real-access
	// operands keep gating - the operand position is the access, the data
	// position is not)
	check(
		"quoted path mentions pass at echo data positions (the directive supersedes PAUSE EXTENDED)",
		(await bashGate({ input: { command: 'echo "see /etc/passwd for details"' } })).action,
		"pass",
	);
	// SEMANTIC FLIP (PISCOPE-2-2, sanctioned Blocks Q3): parentheses
	// inside double quotes used to bail as unmodeled syntax; in bash they
	// are literal string data, and the grammar proves it (a string node,
	// no ERROR), so the mention passes while its own words stay inert.
	check(
		"quoted parens in a mention pass (literal data inside quotes under the grammar)",
		(await bashGate({ input: { command: 'grep "(foo" inside/file.txt' } })).action,
		"pass",
	);
	check(
		"quoted out-of-scope operand asks",
		(await bashGate({ input: { command: 'cat "/etc/passwd"' } })).action,
		"ask",
	);
	check(
		"quoted redirect target asks",
		(await bashGate({ input: { command: 'echo x > "/etc/capture.txt"' } })).action,
		"ask",
	);
	check(
		"quoted operand as a copy source asks",
		(await bashGate({ input: { command: 'cp "/etc/passwd" .' } })).action,
		"ask",
	);
	check(
		"quoted assignment-prefix RHS asks",
		(await bashGate({ input: { command: 'X="/etc/capture.txt" run' } })).action,
		"ask",
	);

	// EXT-50 (candidate fidelity): the reconstructed argument text is the
	// text bash hands to exec, so the ask candidate names a spelling bash
	// can actually pass. A double-quoted backslash-led mention keeps its
	// backslash (the five-follower rule), resolves relative under the
	// session cwd, and passes: bash cannot reach the out-of-scope target
	// through the quoted spelling, and the manufactured bare-absolute
	// operand this fix removes is what asked on these shapes before.
	check(
		"a double-quoted backslash-led absolute mention passes (the faithful spelling resolves relative)",
		(await bashGate({ input: { command: 'echo "\\/etc/passwd is only prose"' } })).action,
		"pass",
	);
	check(
		"a double-quoted backslash-led tilde mention passes (no manufactured home expansion)",
		(await bashGate({ input: { command: 'echo "\\~/secret.txt is only prose"' } })).action,
		"pass",
	);
	check(
		"the unquoted spelling of the same mention passes at the echo data position (the EXT-52-1 flip)",
		(await bashGate({ input: { command: "echo /etc/passwd is only prose" } })).action,
		"pass",
	);
	// the work-log prose-path shape: the payload ends in a colon and a
	// backslash-n, bash hands the command colon-backslash-n, so the ask
	// title must quote the bash-faithful candidate, not the manufactured
	// colon-n tail the old collapse produced
	const proseAsk = (await bashGate({ input: { command: `printf "logging ${outsideDir}/fence.md:\\n" | tail -1` } }));
	check("the quoted prose-path payload still asks (candidate fidelity does not open the boundary)", proseAsk.action, "ask");
	checkContains(
		"the prose ask title quotes the bash-faithful colon-backslash-n candidate",
		proseAsk.title,
		`"printf "logging ${outsideDir}/fence.md:\\n""`,
	);
	check(
		"a quoted redirect destination with an escaped dollar still asks",
		(await bashGate({ input: { command: `echo x > "${outsideDir}/capture\\$x.txt"` } })).action,
		"ask",
	);

	// executor shapes gate payload operands inside quotes
	check("bash -c payload outside asks", (await bashGate({ input: { command: "bash -c 'cat /etc/passwd'" } })).action, "ask");
	check("sh -c payload outside asks", (await bashGate({ input: { command: "sh -c 'ls /etc'" } })).action, "ask");
	check("eval payload outside asks", (await bashGate({ input: { command: "eval 'cat /etc/group'" } })).action, "ask");
	check("su -c payload outside asks", (await bashGate({ input: { command: "su -c 'cat /etc/shadow'" } })).action, "ask");
	check("ssh payload outside asks", (await bashGate({ input: { command: "ssh host 'cat /etc/hosts'" } })).action, "ask");
	// an escaped quote before an executor shape must not hide it: the
	// walker reads \' as a literal apostrophe, so the executor tokens
	// stay visible as tokens
	check(
		"an escaped quote cannot hide a bash -c executor payload (the hidden executor asks)",
		(await bashGate({ input: { command: "echo \\' ; bash -c 'cat \"$HOME/secrets\"'" } })).action,
		"ask",
	);
	check(
		"an escaped quote cannot hide an eval executor payload",
		(await bashGate({ input: { command: "echo \\' ; eval 'cat $HOME/x'" } })).action,
		"ask",
	);
	check(
		"an escaped quote cannot hide an executor write payload",
		(await bashGate({ input: { command: "echo \\' ; bash -c 'echo x > \"$HOME/.ssh/authorized_keys\"'" } })).action,
		"ask",
	);
	check(
		"executor word inside a quoted mention does not trigger the raw scan",
		(await bashGate({ input: { command: 'echo "never write bash -c in reports"' } })).action,
		"pass",
	);

	// R4 (review 27): executor identity survives path-qualified spellings -
	// the token's directory prefix strips lexically before identity
	// matching, with no filesystem resolution (a missing /bin/bash still
	// gates; the ask posture keys on the invocation shape)
	check(
		"path-qualified bash executor asks",
		(await bashGate({ input: { command: "/bin/bash -c 'cat \"$HOME/s\"'" } })).action,
		"ask",
	);
	check(
		"relative-path bash executor asks",
		(await bashGate({ input: { command: "./bash -c 'cat $HOME/x'" } })).action,
		"ask",
	);
	check(
		"relative-path sh executor asks",
		(await bashGate({ input: { command: "./sh -c 'cat $HOME/x'" } })).action,
		"ask",
	);
	check(
		"home-anchored bash executor asks",
		(await bashGate({ input: { command: "~/bin/bash -c 'cat $HOME/x'" } })).action,
		"ask",
	);
	check(
		"path-qualified su executor asks",
		(await bashGate({ input: { command: "/bin/su -c 'cat $HOME/x'" } })).action,
		"ask",
	);
	check(
		"path-qualified ssh executor asks",
		(await bashGate({ input: { command: "/usr/bin/ssh host 'cat $HOME/x'" } })).action,
		"ask",
	);
	check(
		"a missing path-qualified executor still gates (the ask posture keys on the shape)",
		(await bashGate({ input: { command: "/no/such/dir/bash -c 'cat $HOME/x'" } })).action,
		"ask",
	);

	// R5 (review 27): glued -c forms - bash takes a short option's
	// cluster remainder as the -c value, so -c'payload', -c"payload",
	// and -cpayload are the executor shape however the value glues
	check(
		"single-quote-glued -c payload asks",
		(await bashGate({ input: { command: "bash -c'cat $HOME/x'" } })).action,
		"ask",
	);
	check(
		"double-quote-glued -c payload asks",
		(await bashGate({ input: { command: 'bash -c"cat $HOME/x"' } })).action,
		"ask",
	);
	check(
		"bare glued -c cluster with a quoted payload tail asks",
		(await bashGate({ input: { command: "bash -ccat' $HOME/x'" } })).action,
		"ask",
	);
	check(
		"a bare glued -c payload inside the scope passes (detection alone is not the ask)",
		(await bashGate({ input: { command: "bash -cecho hi" } })).action,
		"pass",
	);

	// interposition floors (review 27 / Decision Log "User ruling C"):
	// a command/env/nohup/nice/timeout wrapper before an executor shape
	// asks without scanning through - the wrapper re-executes its
	// arguments and the scanner cannot model what it will run
	check(
		"command-prefixed executor asks",
		(await bashGate({ input: { command: "command bash -c 'cat $X'" } })).action,
		"ask",
	);
	check(
		"command git commit with an out-of-scope-citing message asks (the git carve-out is not a look-through license)",
		(await bashGate({ input: { command: `command git commit -m '${ext60Message}'` } })).action,
		"ask",
	);
	check(
		"env-prefixed executor with a redirect payload asks",
		(await bashGate({ input: { command: "env bash -c 'x > $Y'" } })).action,
		"ask",
	);
	check(
		"env-prefixed executor asks even on an inert payload (the wrapper is the point)",
		(await bashGate({ input: { command: "env bash -c 'echo inside'" } })).action,
		"ask",
	);
	check(
		"nohup-prefixed executor asks",
		(await bashGate({ input: { command: "nohup bash -c 'echo inside'" } })).action,
		"ask",
	);
	check(
		"nice with its flags before an executor asks",
		(await bashGate({ input: { command: "nice -n 5 bash -c 'echo inside'" } })).action,
		"ask",
	);
	check(
		"timeout with a duration before a path-qualified executor asks",
		(await bashGate({ input: { command: "timeout 30 /bin/bash -c 'echo inside'" } })).action,
		"ask",
	);
	check(
		"path-qualified env before an executor asks",
		(await bashGate({ input: { command: "/usr/bin/env bash -c 'echo inside'" } })).action,
		"ask",
	);
	check(
		"command before an eval shape asks",
		(await bashGate({ input: { command: "command eval 'echo inside'" } })).action,
		"ask",
	);

	// bash-only operand overrides ahead of the shared core
	check(
		"~user operand asks (bash expands it, the core keeps it literal)",
		(await bashGate({ input: { command: "cat ~root/.bashrc" } })).action,
		"ask",
	);
	check("glob-plus-dotdot operand asks", (await bashGate({ input: { command: "cat */../secret" } })).action, "ask");

	// unusable inputs fail closed
	check("non-string bash command asks", (await bashGate({ input: { command: 42 } })).action, "ask");
	check("missing bash command asks", (await bashGate({ input: {} })).action, "ask");
	check("empty bash command asks", (await bashGate({ input: { command: "" } })).action, "ask");
	check(
		"unusable session cwd asks",
		(await bashGate({ sessionCwd: "", input: { command: "echo hello" } })).action,
		"ask",
	);

	// degraded seal asks every bash call
	const bashDegraded = (await bashGate({ seal: gateDegradedSeal }));
	check("degraded seal asks even an operand-free command", bashDegraded.action, "ask");
	checkContains("degraded bash ask names the seal reason", bashDegraded.title, "digest was pinned");
	check("degraded seal blocks headless bash", (await bashGate({ hasUI: false, seal: gateDegradedSeal })).action, "block");

	// post-prompt and headless branches
	check(
		"approved out-of-scope bash passes",
		(await bashGate({ input: { command: "cat /etc/passwd" }, approved: true })).action,
		"pass",
	);
	const bashRefused = (await bashGate({ input: { command: "cat /etc/passwd" }, approved: false }));
	check("refused out-of-scope bash blocks", bashRefused.action, "block");
	checkContains("bash refusal reason names the tool", bashRefused.reason, "bash");
	checkContains("bash refusal reason names the operand", bashRefused.reason, "/etc/passwd");
	const bashHeadless = (await bashGate({ input: { command: "cat /etc/passwd" }, hasUI: false }));
	check("out-of-scope bash blocks headless", bashHeadless.action, "block");
	checkContains("headless bash reason names the operand", bashHeadless.reason, "/etc/passwd");
	checkContains("headless bash reason names the remedy", bashHeadless.reason, "interactively");
	check("headless in-scope bash passes", (await bashGate({ hasUI: false })).action, "pass");

	// DC-R1 through the bash wiring: seal omitted -> the real memoized session seal
	check(
		"bash wiring with omitted seal consumes the real session seal",
		(await bashGate({ seal: undefined })).action,
		"pass",
	);

	// scanner extraction pins
	const scan = async (command) => await scanBashCommand(command);

	// --- PI-8: the trigger-segment provenance ---------------------------
	// The scanner records, per operand and per floor trigger, the exact
	// unchained source text of the construct that fired it: the command
	// node inside whatever chain, pipeline, or wrapper carried it (D2),
	// the assignment node for assignment postures, the feeding construct
	// for fed-in operands (D3), and the first trigger in the machinery's
	// own order (D6). The gate's ask displays consume the records with
	// the full-line fail-safe fallback (D5), pinned at the gate block
	// below.
	check(
		"scan maps a chained operand to its own command node's text",
		(await scan("ls . && cat /etc/passwd")).operandSegments?.["/etc/passwd"],
		"cat /etc/passwd",
	);
	check(
		"scan maps a pipeline operand to its stage's text",
		(await scan("echo hi | tee /etc/motd")).operandSegments?.["/etc/motd"],
		"tee /etc/motd",
	);
	check(
		"scan maps a subshell-wrapped operand to the inner command",
		(await scan("(cat /etc/passwd)")).operandSegments?.["/etc/passwd"],
		"cat /etc/passwd",
	);
	check(
		"scan maps a compound-wrapped operand to the inner command",
		(await scan("{ cat /etc/passwd; }")).operandSegments?.["/etc/passwd"],
		"cat /etc/passwd",
	);
	check(
		"scan maps a redirect destination to the file_redirect node's text (operator included)",
		(await scan("echo x > /etc/passwd")).operandSegments?.["/etc/passwd"],
		"> /etc/passwd",
	);
	check(
		"scan maps an assignment value to the assignment node's text",
		(await scan("FOO=/etc/passwd run")).operandSegments?.["/etc/passwd"],
		"FOO=/etc/passwd",
	);
	check(
		"scan maps a heredoc-fed operand to the body's exact source text",
		(await scan("bash << EOF\ncat /etc/passwd\nEOF")).operandSegments?.["/etc/passwd"],
		"cat /etc/passwd\n",
	);
	check(
		"scan maps a here-string-fed operand to the value's source spelling",
		(await scan("bash <<< 'cat /etc/passwd'")).operandSegments?.["/etc/passwd"],
		"'cat /etc/passwd'",
	);
	check(
		"scan maps a pipe-fed operand to the piped argument's own source spelling",
		(await scan("echo 'cat /etc/passwd' | bash")).operandSegments?.["/etc/passwd"],
		"'cat /etc/passwd'",
	);
	check(
		"scan records a bounded substitution site's feed as the $() spelling",
		(await scan("cat $(ls inside)")).boundedSubstitutions?.[0]?.feed,
		"$(ls inside)",
	);
	check(
		"scan records the substitution floor's segment as the smallest containing command",
		(await scan("echo x && echo $(cat /etc/x)")).triggerSegments?.substitution,
		"echo $(cat /etc/x)",
	);
	check(
		"scan records the executor-payload dollar's feeding command as the substitution segment",
		(await scan("bash -c 'echo $HOME'")).triggerSegments?.substitution,
		"bash -c 'echo $HOME'",
	);
	check(
		"scan records the seam raw-dollar's feeding body as the substitution segment",
		(await scan("bash << 'EOF'\necho $HOME\nEOF")).triggerSegments?.substitution,
		"echo $HOME\n",
	);
	check(
		"scan records an interpolating heredoc body's expansion segment as the body's feeding text",
		(await scan("bash << EOF\necho $HOME\nEOF")).triggerSegments?.substitution,
		"echo $HOME\n",
	);
	check(
		"scan records the interposition floor's segment as the wrapper command",
		(await scan("ls .; command bash -c 'cat /etc/passwd'")).triggerSegments?.interposed,
		"command bash -c 'cat /etc/passwd'",
	);
	check(
		"scan records the assignment-posture vector floor's segment as the assignment node",
		(await scan("cat /etc/x && PROMPT_COMMAND='cat /etc/passwd'")).triggerSegments?.envVector,
		"PROMPT_COMMAND='cat /etc/passwd'",
	);
	check(
		"scan records the env-spelling vector floor's segment as the command node",
		(await scan("cat /etc/x && env PROMPT_COMMAND=x cat file")).triggerSegments?.envVector,
		"env PROMPT_COMMAND=x cat file",
	);
	check(
		"scan records the cd floor's segment as the cd command",
		(await scan("cat /etc/x; cd")).triggerSegments?.cd,
		"cd",
	);
	check(
		"scan records the git magic-pathspec floor's segment as the git command",
		(await scan("git add :/; cat /etc/x")).triggerSegments?.gitMagicPathspec,
		"git add :/",
	);
	check(
		"scan records the danger segment as the first danger-carrying command node",
		(await scan("ls . && sudo cat /etc/passwd")).triggerSegments?.danger,
		"sudo cat /etc/passwd",
	);
	check(
		"scan records a nested danger segment as the payload's inner triggering command",
		(await scan("bash -c 'echo hi; rm -rf /etc'")).triggerSegments?.danger,
		"rm -rf /etc",
	);
	check(
		"scan records a seam-fed danger segment as the feed's own command",
		(await scan("echo 'sudo id' | bash")).triggerSegments?.danger,
		"sudo id",
	);
	{
		const twoSegmentOperand = await scan("cat /a && grep x /a");
		check(
			"scan keys operand segments first-wins in walk order",
			twoSegmentOperand.operandSegments?.["/a"],
			"cat /a",
		);
	}

	check(
		"scan extracts an absolute operand",
		JSON.stringify((await scan("cat /etc/passwd")).operands),
		JSON.stringify(["/etc/passwd"]),
	);
	check(
		"scan extracts a relative operand",
		JSON.stringify((await scan("cat inside/file.txt")).operands),
		JSON.stringify(["inside/file.txt"]),
	);
	check(
		"scan keeps multiple operands in order",
		JSON.stringify((await scan("cp /etc/passwd inside/copy.txt")).operands),
		JSON.stringify(["/etc/passwd", "inside/copy.txt"]),
	);
	check("scan skips bare words and the command word", (await scan("echo hello")).operands.length, 0);
	check(
		"scan keeps quoted mention pieces inert at the echo data position (the EXT-52-1 role-model flip)",
		JSON.stringify((await scan('echo "see /etc/passwd"')).operands),
		JSON.stringify([]),
	);
	check(
		"scan extracts a quoted operand",
		JSON.stringify((await scan('cat "/etc/passwd"')).operands),
		JSON.stringify(["/etc/passwd"]),
	);
	check(
		"scan extracts a quoted redirect target",
		JSON.stringify((await scan('echo x > "/etc/capture.txt"')).operands),
		JSON.stringify(["/etc/capture.txt"]),
	);
	check(
		"scan extracts a quoted assignment-prefix RHS",
		JSON.stringify((await scan('X="/etc/capture.txt" run')).operands),
		JSON.stringify(["/etc/capture.txt"]),
	);
	check(
		"scan flags substitution behind an escaped quote",
		(await scan("echo \\' && cat \"$HOME/secrets\"")).substitution,
		true,
	);
	check("scan treats an escaped dollar as literal", (await scan("cat \\$HOME/notes")).substitution, false);
	// EXT-68 scan-level: the safe expansion class records nothing, both
	// spellings, every posture; the excluded members keep flagging; and
	// extraction opens beside a safe expansion, so the literal pieces
	// around one still gate. Red-first battery observed at base
	// 43ce20b: the clearing pins and the two operand pins failed at
	// base (substitution flagged, operands empty under the floor), the
	// excluded-member pins passed at base and stay green.
	const safeExitScan = await scan('echo "test exit: $?"');
	check(
		"scan clears the quoted exit-status capture",
		JSON.stringify([safeExitScan.substitution, safeExitScan.substitutionKinds ?? [], safeExitScan.operands]),
		JSON.stringify([false, [], []]),
	);
	const braceExitScan = await scan("echo ${?}");
	check(
		"scan clears the brace exit-status spelling",
		JSON.stringify([braceExitScan.substitution, braceExitScan.substitutionKinds ?? []]),
		JSON.stringify([false, []]),
	);
	const assignExitScan = await scan("x=$?");
	check(
		"scan clears the exit-status assignment value",
		JSON.stringify([assignExitScan.substitution, assignExitScan.substitutionKinds ?? [], assignExitScan.operands]),
		JSON.stringify([false, [], []]),
	);
	check("scan clears the shell-pid special", (await scan("echo $$")).substitution, false);
	check("scan clears the argument-count special", (await scan("echo $#")).substitution, false);
	check("scan clears the last-background-pid special", (await scan("echo $!")).substitution, false);
	check("scan keeps the shell-flags special biased ($-)", (await scan("echo $-")).substitution, true);
	check("scan keeps the positional-list special biased ($@)", (await scan('echo "$@"')).substitution, true);
	check("scan keeps the positional biased ($1)", (await scan('cat "$1"')).substitution, true);
	check("scan keeps the array value biased", (await scan('echo "${arr[0]}"')).substitution, true);
	check("scan keeps a variable inside arithmetic biased", (await scan("x=$((w+1))")).substitution, true);
	check("scan keeps a nested substitution inside arithmetic biased", (await scan("y=$(( $(echo 1) + 2 ))")).substitution, true);
	check(
		"scan extracts an out-of-scope operand beside a safe expansion",
		JSON.stringify((await scan("echo $?; cat /etc/passwd")).operands),
		JSON.stringify(["/etc/passwd"]),
	);
	check(
		"scan gates a literal path fragment sharing a word with a safe expansion",
		JSON.stringify((await scan('cat "/etc$?"')).operands),
		JSON.stringify(["/etc$?"]),
	);
	// EXT-68 fix round, scan level: the operator-free boundary floors
	// every operator-carrying brace form whatever its parameter
	// spells, and the dollar-star keeps biasing. Red-first battery
	// observed at base 8028176: the ${!?}, ${!$}, ${#?}, and ${#$}
	// pins cleared at base (substitution false) and floor with the
	// tightening; the ${!#}, ${#!}, and ${##} parses carry no named
	// child, and the dollar-star parses an out-of-set member, so those
	// pins are green guards at base and after.
	check("scan keeps an indirect operand expansion biased (${!#})", (await scan('cat "${!#}/notes"')).substitution, true);
	check("scan keeps an indirect exit-status spelling biased (${!?})", (await scan("echo ${!?}")).substitution, true);
	check("scan keeps an indirect shell-pid spelling biased (${!$})", (await scan("echo ${!$}")).substitution, true);
	check("scan keeps an exit-status length spelling biased (${#?})", (await scan("echo ${#?}")).substitution, true);
	check("scan keeps a shell-pid length spelling biased (${#$})", (await scan("echo ${#$}")).substitution, true);
	check("scan keeps a last-background-pid length spelling biased (${#!})", (await scan("echo ${#!}")).substitution, true);
	check("scan keeps an argument-count length spelling biased (${##})", (await scan("echo ${##}")).substitution, true);
	check("scan keeps the positional-list special biased ($*)", (await scan('echo "$*"')).substitution, true);
	// SEMANTIC FLIP (PISCOPE-2-2, sanctioned Blocks Q3): a quoted
	// parenthesis is literal string data under the grammar, so the bail
	// pin re-derives to the ERROR-only class.
	check("double-quoted grouping syntax parses as literal data", (await scan('grep "(foo" f')).bail, false);
	check(
		"scan honors escaped-space operands",
		JSON.stringify((await scan("cat inside/my\\ file.txt")).operands),
		JSON.stringify(["inside/my file.txt"]),
	);
	check(
		"scan takes the full word and the RHS of option assignments",
		JSON.stringify((await scan("tool --config=/etc/app.conf")).operands),
		JSON.stringify(["--config=/etc/app.conf", "/etc/app.conf"]),
	);
	check(
		"scan takes an assignment-prefix RHS",
		JSON.stringify((await scan("OUT=/etc/capture.txt run")).operands),
		JSON.stringify(["/etc/capture.txt"]),
	);
	check("scan keeps a lone assignment inert", (await scan("X=/etc/capture.txt")).operands.length, 0);
	check(
		"scan flags a segment-head redirect target",
		JSON.stringify((await scan("> /etc/passwd")).operands),
		JSON.stringify(["/etc/passwd"]),
	);
	check(
		"scan flags a background stream redirect target",
		JSON.stringify((await scan("make &> /etc/log")).operands),
		JSON.stringify(["/etc/log"]),
	);
	check(
		"scan flags a noclobber redirect target",
		JSON.stringify((await scan("cat >| /etc/log")).operands),
		JSON.stringify(["/etc/log"]),
	);
	check(
		"scan extracts a bare cd target",
		JSON.stringify((await scan("cd link-out")).operands),
		JSON.stringify(["link-out"]),
	);
	check("scan asks on bare cd", (await scan("cd")).cdAsk !== null, true);
	checkContains(
		"scan bare-cd ask names the unresolvable target class",
		(await scan("cd")).cdAsk ?? "",
		"cannot resolve",
	);
	checkContains("scan cd - ask names OLDPWD", (await scan("cd -")).cdAsk ?? "", "OLDPWD");
	check("scan cd with an extractable target raises no ask", (await scan("cd inside")).cdAsk, null);
	// EXT-60 scan-level pins: the message carve-out keeps message text
	// out of the operand list while boundary operands still extract, and
	// the magic-pathspec field names the colon token. Red-first battery
	// observed at base c2f9ecc: the carve-out and field pins failed at
	// base, the boundary and pure-ambient pins passed.
	check(
		"scan records no operand from a carved commit message",
		JSON.stringify((await scan(`git commit -m 'x ${outsideDir}/fence.md'`)).operands),
		JSON.stringify([]),
	);
	check(
		"scan keeps a git -C value as an operand",
		JSON.stringify((await scan(`git -C ${outsideDir} status`)).operands),
		JSON.stringify([`${outsideDir}`]),
	);
	checkContains(
		"scan sets the magic-pathspec ask naming the colon token",
		(await scan("git add :/")).gitMagicPathspecAsk ?? "",
		":/",
	);
	const ext60PureScan = await scan("git status --short");
	check(
		"scan records no operands and no magic ask on the pure ambient shape",
		JSON.stringify([ext60PureScan.operands, ext60PureScan.gitMagicPathspecAsk ?? null]),
		JSON.stringify([[], null]),
	);
	check(
		"scan removes a glued continuation",
		JSON.stringify((await scan("cat \\\n/etc/passwd")).operands),
		JSON.stringify(["/etc/passwd"]),
	);
	check(
		"scan joins a mid-word continuation exactly as bash does",
		JSON.stringify((await scan("cat foo\\\n/etc/passwd")).operands),
		JSON.stringify(["foo/etc/passwd"]),
	);
	check("scan treats single-quoted dollars as inert", (await scan("awk '{print $1}' f")).substitution, false);
	check("scan keeps double-quoted dollars as substitution", (await scan('cat "$HOME/x"')).substitution, true);
	check("scan treats ANSI-C dollars as quoted argument text, not substitution", (await scan("grep $'\\t' f")).substitution, false);
	check("scan flags executor payload dollars", (await scan("bash -c 'echo $X'")).substitution, true);
	check("scan raises the cd ask through an executor payload", (await scan("bash -c 'cd'")).cdAsk !== null, true);
	check(
		"scan splits executor payloads through quotes",
		JSON.stringify((await scan("bash -c 'cat /etc/passwd'")).operands),
		JSON.stringify(["/etc/passwd"]),
	);
	check("scan flags substitution", (await scan("echo $(x)")).substitution, true);
	// EXT-40: a bounded command substitution does not floor the scan; the
	// site surfaces with its inner operands so the consumer can gate them
	// through the verdict core before allowing the outer command
	check("scan clears a bounded substitution", (await scan("echo $(ls inside)")).substitution, false);
	const boundedSite = ((await scan("echo $(ls inside/sub | grep file)")).boundedSubstitutions ?? [])[0];
	check(
		"scan surfaces the bounded substitution's inner operands",
		boundedSite === undefined ? "missing" : JSON.stringify(boundedSite.operands),
		JSON.stringify(["inside/sub"]),
	);
	check("scan floors nested substitution", (await scan("echo $(ls $(ls inside))")).substitution, true);
	check("scan floors a bounded site next to an unbounded one", (await scan("echo $(ls inside) $(cat note)")).substitution, true);
	check("scan flags executor shapes", (await scan("bash -c 'ls /'")).executor, true);
	check("scan detects the executor shape behind an escaped quote", (await scan("echo \\' ; bash -c 'cat /etc/passwd'")).executor, true);
	check("scan keeps a quoted prose mention of the executor shape inert", (await scan('echo "never write bash -c in reports"')).executor, false);
	check("scan detects executor shapes through option flags and intervening arguments", (await scan("bash --norc -lc 'ls inside'")).executor, true);
	check("scan detects the bare glued -c cluster", (await scan("bash -ccat")).executor, true);
	check("scan detects -cu as the -c cluster (the disclosed inert-junk over-ask)", (await scan("bash -cu x")).executor, true);
	check(
		"scan floors an interposer-prefixed executor shape and names the wrapper",
		(await scan("env bash -c 'echo inside'")).interposed,
		"env",
	);
	check(
		"scan keeps an interposer without an executor shape inert",
		(await scan("env FOO=1 ls inside")).interposed,
		null,
	);
	// SEMANTIC FLIP (PISCOPE-2-2, sanctioned Blocks Q3): tree-sitter
	// recovers a stray parenthesized group as a subshell with no ERROR
	// node, and bash itself rejects the spelling before anything runs,
	// so the lexical bail pin re-derives to the ERROR-only class.
	check("a stray parenthesized group parses without an ERROR tree", (await scan("ls (x)")).bail, false);

	// EXT-50 (candidate fidelity): inside double quotes bash collapses a
	// backslash pair only before dollar, backtick, double quote,
	// backslash, or a literal newline, and keeps the backslash literal
	// before every other follower; the reconstructed pieces are the argv
	// text, never a scanner-manufactured spelling.
	check(
		"scan keeps the backslash before a non-escape follower in a quoted piece",
		JSON.stringify((await scan('cat "inside/my\\file.txt"')).operands),
		JSON.stringify(["inside/my\\file.txt"]),
	);
	check(
		"scan collapses a doubled backslash before a quoted newline pair left-to-right as bash does",
		JSON.stringify((await scan(`cat "inside/a\\\\\nb.txt"`)).operands),
		JSON.stringify(["inside/a\\"]),
	);
	check(
		"scan glues a backslash-newline pair inside a quoted piece before the split",
		JSON.stringify((await scan(`cat "${outsideDir}/one\\\ntwo.txt"`)).operands),
		JSON.stringify([`${outsideDir}/onetwo.txt`]),
	);
	check(
		"scan extracts the bash-faithful colon-backslash-n prose operand",
		JSON.stringify((await scan(`printf "logging ${outsideDir}/fence.md:\\n" | tail -1`)).operands),
		JSON.stringify([`${outsideDir}/fence.md:\\n`]),
	);
	// SEMANTIC FLIP (EXT-52-1 green step): the agents-shaped quoted
	// mention rides an echo argument, and the echo data position extracts
	// no operands under the role model, superseding the extraction
	// expectation per the 2026-11-29 23:50 directive recorded in the task
	// Work Log; the backslash fidelity the pin carried stays covered by
	// the cat, sed, and redirect-destination pins beside it.
	check(
		"scan keeps the backslash-carrying agents-shaped quoted mention inert at the echo data position (the EXT-52-1 role-model flip)",
		JSON.stringify((await scan('echo "see ~/.agents/skills/fence/SKILL.md\\n"')).operands),
		JSON.stringify([]),
	);
	check(
		"scan collapses a redirect destination's escaped backslash as bash does",
		JSON.stringify((await scan(`echo x > "${outsideDir}/capture\\\\x.txt"`)).operands),
		JSON.stringify([`${outsideDir}/capture\\x.txt`]),
	);
	check(
		"scan collapses a redirect destination's escaped dollar as bash does",
		JSON.stringify((await scan(`echo x > "${outsideDir}/capture\\$x.txt"`)).operands),
		JSON.stringify([`${outsideDir}/capture$x.txt`]),
	);
	check(
		"scan keeps the sed glued -f word value with its bash backslash",
		JSON.stringify((await scan(`sed -f${outsideDir}/a\\\\b.sed inside/file.txt`)).operands),
		JSON.stringify([`${outsideDir}/a\\b.sed`, "inside/file.txt"]),
	);
	check(
		"scan collapses a translated-string redirect destination's escaped dollar as bash does",
		JSON.stringify((await scan(`echo x > $"${outsideDir}/capture\\$x.txt"`)).operands),
		JSON.stringify([`${outsideDir}/capture$x.txt`]),
	);
	// SEMANTIC FLIP (EXT-52-1 green step): the translated-string piece
	// rides an echo argument, and the echo data position extracts no
	// operands under the role model, superseding the extraction
	// expectation per the 2026-11-29 23:50 directive recorded in the task
	// Work Log; the doubled-backslash collapse stays covered by the cat
	// and redirect-destination pins beside it.
	check(
		"scan keeps a doubled backslash in a translated-string piece inert at the echo data position (the EXT-52-1 role-model flip)",
		JSON.stringify((await scan(`echo $"see ${outsideDir}\\\\z.txt"`)).operands),
		JSON.stringify([]),
	);
	check(
		"scan keeps single-quoted backslashes literally (unchanged surface)",
		JSON.stringify((await scan(`cat 'inside/my\\file.txt'`)).operands),
		JSON.stringify(["inside/my\\file.txt"]),
	);
	check(
		"scan keeps the executor payload re-split posture over payload backslash sequences (unchanged surface)",
		JSON.stringify((await scan(`bash -c 'cat "${outsideDir}\\\\p.txt" /etc/passwd'`)).operands),
		JSON.stringify([`${outsideDir}\\p.txt`, "/etc/passwd"]),
	);
	check(
		"scan keeps the sed quoted glued -f value through the canceling reads (unchanged surface)",
		JSON.stringify((await scan(`sed -f"${outsideDir}/a\\\\b.sed" inside/file.txt`)).operands),
		JSON.stringify([`${outsideDir}/a\\b.sed`, "inside/file.txt"]),
	);
	check(
		"scan collapses the five followers inside quoted pieces as bash does (unchanged companions)",
		JSON.stringify([
			(await scan(`cat "inside/a\\\\b.txt"`)).operands,
			(await scan(`cat "inside/cost\\$5.txt"`)).operands,
			(await scan("cat \"inside/a\\`b.txt\"")).operands,
			(await scan('cat "inside/a\\"q.txt"')).operands,
		]),
		JSON.stringify([
			["inside/a\\b.txt"],
			["inside/cost$5.txt"],
			["inside/a`b.txt"],
			["inside/a\"q.txt"],
		]),
	);
	check(
		"scan keeps substitution detection off behind escaped dollars and backticks",
		JSON.stringify([
			(await scan(`cat "inside/cost\\$5.txt"`)).substitution,
			(await scan("cat \"inside/a\\`b.txt\"")).substitution,
		]),
		JSON.stringify([false, false]),
	);

	// the factory handler maps bash events onto the shared ask/block machinery
	check(
		"handler passes an in-scope bash call",
		await handler({ toolName: "bash", input: { command: "cat inside/file.txt" } }, ctxWithChoice("Yes")),
		undefined,
	);
	const handlerBashRefusal = await handler(
		{ toolName: "bash", input: { command: "cat /etc/passwd" } },
		ctxWithChoice("No"),
	);
	check("handler blocks a refused bash call", handlerBashRefusal && handlerBashRefusal.block, true);
	checkContains("handler bash refusal names the resolved path", handlerBashRefusal.reason, "/etc/passwd");
	const handlerBashHeadless = await handler(
		{ toolName: "bash", input: { command: "cat /etc/passwd" } },
		{ cwd: cwdDir, hasUI: false, ui: { select: async () => "Yes" } },
	);
	check("handler blocks headless bash without prompting", handlerBashHeadless && handlerBashHeadless.block, true);
	checkContains("handler headless bash names the remedy", handlerBashHeadless.reason, "interactively");
	const handlerRedirectHead = await handler(
		{ toolName: "bash", input: { command: "> /etc/passwd" } },
		ctxWithChoice("No"),
	);
	check(
		"handler blocks a segment-head redirect write on refusal",
		handlerRedirectHead && handlerRedirectHead.block,
		true,
	);
	checkContains(
		"handler redirect refusal names the resolved path",
		handlerRedirectHead.reason,
		"/etc/passwd",
	);

	// --- EXT-38: the FENCE_DISABLE registration switch -------------------
	// The sanctioned off-switch (the dispatch-interval precedent): with
	// FENCE_DISABLE set to any non-empty value the factory registers an
	// inert no-op handler. The import graph stays intact (the subagent
	// extension imports this module directly, so a source-level disable
	// fails extension load and kills every dispatched child), the gate
	// never consults the seal, the roots, or the filesystem, and nothing
	// prompts or forwards. Unset or empty arms the gate exactly as the
	// pins above hold it.
	check("FENCE_DISABLE_ENV export is the switch name", FENCE_DISABLE_ENV, "FENCE_DISABLE");
	const registeredToolCallHandler = () => {
		const captured = [];
		const capturedCommands = [];
		cwdScopeGate({
			on(name, handler) {
				captured.push({ name, handler });
			},
			registerCommand(name, options) {
				capturedCommands.push({ name, options });
			},
		});
		return captured.length === 1 && captured[0].name === "tool_call" ? captured[0].handler : null;
	};
	process.env[FENCE_DISABLE_ENV] = "1";
	const disabledHandler = registeredToolCallHandler();
	delete process.env[FENCE_DISABLE_ENV];
	check(
		"the disabled factory still registers exactly one tool_call handler",
		disabledHandler !== null,
		true,
	);
	const inertCtx = {
		cwd: cwdDir,
		hasUI: false,
		ui: {
			select: async () => {
				throw new Error("the inert handler must not prompt");
			},
		},
	};
	check(
		"the disabled handler passes an out-of-scope read without prompting or blocking",
		await disabledHandler({ toolName: "read", input: { path: "/etc/passwd" } }, inertCtx),
		undefined,
	);
	check(
		"the disabled handler passes an out-of-scope bash call without prompting or blocking",
		await disabledHandler({ toolName: "bash", input: { command: "cat /etc/passwd" } }, inertCtx),
		undefined,
	);
	check(
		"the disabled handler passes a danger-class bash call (FENCE_DISABLE is the single off-switch for both policies)",
		await disabledHandler({ toolName: "bash", input: { command: "rm -rf /etc" } }, inertCtx),
		undefined,
	);
	process.env[FENCE_DISABLE_ENV] = "";
	const emptyValueHandler = registeredToolCallHandler();
	delete process.env[FENCE_DISABLE_ENV];
	const emptyValueBlock = await emptyValueHandler(
		{ toolName: "read", input: { path: "/etc/passwd" } },
		{ cwd: cwdDir, hasUI: false, ui: { select: async () => "Yes" } },
	);
	check("an empty FENCE_DISABLE value arms the gate (headless block, no channel flow)", emptyValueBlock && emptyValueBlock.block, true);
	checkContains("the armed empty-value block names the fence", emptyValueBlock.reason, "blocked by the workspace-fence");
	const unsetHandler = registeredToolCallHandler();
	const unsetBlock = await unsetHandler(
		{ toolName: "read", input: { path: "/etc/passwd" } },
		{ cwd: cwdDir, hasUI: false, ui: { select: async () => "Yes" } },
	);
	check("an unset FENCE_DISABLE arms the gate (headless block, no channel flow)", unsetBlock && unsetBlock.block, true);

	// --- EXT-51: the session-scoped /fence toggle ------------------------
	// The in-session switch over the launch floor: the factory registers a
	// /fence command (off, on, status; bare is status) whose handler is the
	// only mutator of a closure-scoped disarmed flag the tool_call handler
	// consults as its first statement on every verdict. Disarmed is the
	// same inert semantics FENCE_DISABLE carries at registration: the
	// handler passes everything untouched and consults no seal, no roots,
	// no scan, no prompt, no forward. FENCE_DISABLE at launch is a floor,
	// not a default: the launch-disabled session stays disarmed for its
	// whole life (/fence on refuses) while /fence status still reports the
	// posture, so the command registers unconditionally. The flag is
	// session-scoped and in-memory only: a fresh factory invocation starts
	// armed, and nothing persists or exposes the flag.
	const recordingPi = () => {
		const handlers = [];
		const commands = [];
		cwdScopeGate({
			on(name, handler) {
				handlers.push({ name, handler });
			},
			registerCommand(name, options) {
				commands.push({ name, options });
			},
		});
		return { handlers, commands };
	};
	const ctxNotifying = (hasUI = true) => {
		const notifications = [];
		const ctx = {
			cwd: cwdDir,
			hasUI,
			ui: {
				notify: (message, level) => notifications.push({ message, level }),
				select: async () => {
					throw new Error("the disarmed handler must not prompt");
				},
			},
		};
		return { ctx, notifications };
	};
	const armed = recordingPi();
	check("the toggle factory still registers exactly one tool_call handler", armed.handlers.length, 1);
	check("the toggle factory registers exactly one command", armed.commands.length, 1);
	check("the registered command is fence", armed.commands[0] ? armed.commands[0].name : "missing", "fence");
	check(
		"the fence command carries a description",
		typeof armed.commands[0]?.options.description === "string" && armed.commands[0].options.description.length > 0,
		true,
	);
	check(
		"the fence command handler is async",
		armed.commands[0] ? armed.commands[0].options.handler.constructor.name : "missing",
		"AsyncFunction",
	);
	// The command handler extracts defensively so the red run fails as
	// checks instead of crashing the suite on the missing registration.
	const fenceCommand = armed.commands[0]?.options?.handler;
	const callFence = async (out, arg) => {
		if (typeof fenceCommand !== "function") return;
		await fenceCommand(arg, out.ctx);
	};
	const armedOut = ctxNotifying();
	await callFence(armedOut, "status");
	check("status on a fresh session reports armed", armedOut.notifications[0]?.message.includes("armed for this session"), true);
	check("the armed status does not report disarmed", armedOut.notifications[0]?.message.includes("disarmed"), false);
	checkContains("the armed status names the launch posture", armedOut.notifications[0]?.message ?? "", "FENCE_DISABLE unset");
	checkContains("the armed status names both policies (the consolidated gate)", armedOut.notifications[0]?.message ?? "", "both policies");
	const bareOut = ctxNotifying();
	await callFence(bareOut, "");
	check("a bare /fence reports the armed posture like status", bareOut.notifications[0]?.message.includes("armed for this session"), true);
	const offOut = ctxNotifying();
	await callFence(offOut, "off");
	checkContains("the off notify reports the disarmed posture", offOut.notifications[0]?.message ?? "", "disarmed");
	checkContains("the off notify names both policies (the single off-switch disclosure)", offOut.notifications[0]?.message ?? "", "both policies");
	check("the off notify is informational", offOut.notifications[0]?.level, "info");
	const disarmedPassRead = await armed.handlers[0].handler(
		{ toolName: "read", input: { path: "/etc/passwd" } },
		ctxNotifying(false).ctx,
	);
	check(
		"the disarmed handler passes an out-of-scope read without prompting or blocking",
		disarmedPassRead,
		undefined,
	);
	const disarmedPassBash = await armed.handlers[0].handler(
		{ toolName: "bash", input: { command: "cat /etc/passwd" } },
		ctxNotifying(false).ctx,
	);
	check(
		"the disarmed handler passes an out-of-scope bash call without prompting or blocking",
		disarmedPassBash,
		undefined,
	);
	const disarmedPassDanger = await armed.handlers[0].handler(
		{ toolName: "bash", input: { command: "rm -rf /etc" } },
		ctxNotifying(false).ctx,
	);
	check(
		"the disarmed handler passes a danger-class bash call (the toggle disarms both policies)",
		disarmedPassDanger,
		undefined,
	);
	const headlessOff = ctxNotifying(false);
	await callFence(headlessOff, "off");
	await callFence(headlessOff, "on");
	check("a headless off records no notify", headlessOff.notifications.length, 0);
	const headlessOn = ctxNotifying(false);
	await callFence(headlessOn, "off");
	const headlessDisarmedRead = await armed.handlers[0].handler(
		{ toolName: "read", input: { path: "/etc/passwd" } },
		headlessOn.ctx,
	);
	check("a headless off still disarms the handler", headlessDisarmedRead, undefined);
	const onOut = ctxNotifying();
	await callFence(onOut, "on");
	checkContains("the on notify reports the armed posture", onOut.notifications[0]?.message ?? "", "armed for this session");
	const rearmedBlock = await armed.handlers[0].handler(
		{ toolName: "read", input: { path: "/etc/passwd" } },
		{ cwd: cwdDir, hasUI: false, ui: { select: async () => "Yes" } },
	);
	check("/fence on re-arms the handler (headless block returns)", rearmedBlock && rearmedBlock.block, true);
	checkContains("the re-armed block names the fence", rearmedBlock.reason ?? "", "blocked by the workspace-fence");
	const disarmedStatus = ctxNotifying();
	await callFence(disarmedStatus, "off");
	await callFence(disarmedStatus, "status");
	checkContains("status after off reports disarmed", disarmedStatus.notifications.at(-1)?.message ?? "", "disarmed for this session");
	checkContains("the disarmed status names the launch posture", disarmedStatus.notifications.at(-1)?.message ?? "", "FENCE_DISABLE unset");
	checkContains("the disarmed status names both policies", disarmedStatus.notifications.at(-1)?.message ?? "", "both policies");
	const usageOut = ctxNotifying();
	await callFence(usageOut, "bogus");
	check(
		"an unknown argument answers with a usage notify naming off, on, and status",
		["off", "on", "status"].every((word) => usageOut.notifications[0]?.message.includes(word)),
		true,
	);
	const scopedSecond = recordingPi();
	const scopedSecondBlock = await scopedSecond.handlers[0].handler(
		{ toolName: "read", input: { path: "/etc/passwd" } },
		{ cwd: cwdDir, hasUI: false, ui: { select: async () => "Yes" } },
	);
	check("a second factory invocation starts armed after the first went off", scopedSecondBlock && scopedSecondBlock.block, true);
	const scopedSecondStatus = ctxNotifying();
	const scopedSecondCommand = scopedSecond.commands[0]?.options?.handler;
	if (typeof scopedSecondCommand === "function") {
		await scopedSecondCommand("status", scopedSecondStatus.ctx);
	}
	check("the second session status reports armed", scopedSecondStatus.notifications[0]?.message.includes("armed for this session"), true);
	process.env[FENCE_DISABLE_ENV] = "1";
	const floored = recordingPi();
	delete process.env[FENCE_DISABLE_ENV];
	check("the launch-disabled factory still registers the fence command", floored.commands.length, 1);
	const flooredPass = await floored.handlers[0].handler(
		{ toolName: "read", input: { path: "/etc/passwd" } },
		ctxNotifying(false).ctx,
	);
	check("the launch-disabled handler passes an out-of-scope read", flooredPass, undefined);
	const flooredOn = ctxNotifying();
	const flooredCommand = floored.commands[0]?.options?.handler;
	if (typeof flooredCommand === "function") {
		await flooredCommand("on", flooredOn.ctx);
	}
	checkContains("the launch-floor on refusal names FENCE_DISABLE", flooredOn.notifications[0]?.message ?? "", "FENCE_DISABLE");
	checkContains("the launch-floor on refusal names both policies", flooredOn.notifications[0]?.message ?? "", "both policies");
	check("the launch-floor on refusal is a warning", flooredOn.notifications[0]?.level, "warning");
	const flooredStillPass = await floored.handlers[0].handler(
		{ toolName: "read", input: { path: "/etc/passwd" } },
		ctxNotifying(false).ctx,
	);
	check("the refused on leaves the handler passing", flooredStillPass, undefined);
	const flooredOff = ctxNotifying();
	if (typeof flooredCommand === "function") {
		await flooredCommand("off", flooredOff.ctx);
	}
	checkContains("the launch-disabled off is a no-op notify naming the launch posture", flooredOff.notifications[0]?.message ?? "", "FENCE_DISABLE set");
	checkContains("the launch-disabled off notify names both policies", flooredOff.notifications[0]?.message ?? "", "both policies");
	const flooredStatus = ctxNotifying();
	if (typeof flooredCommand === "function") {
		await flooredCommand("status", flooredStatus.ctx);
	}
	checkContains("the launch-disabled status reports disarmed", flooredStatus.notifications[0]?.message ?? "", "disarmed for this session");
	checkContains("the launch-disabled status names the launch posture", flooredStatus.notifications[0]?.message ?? "", "FENCE_DISABLE set");
	checkContains("the launch-disabled status names both policies", flooredStatus.notifications[0]?.message ?? "", "both policies");

	// --- PI-7: the propagated fence posture ------------------------------
	// The /fence runtime posture crosses the dispatch boundary. The leaf
	// (extensions/fence-ask/posture.ts) carries the PISCOPE_FENCE_POSTURE
	// env contract (the exact value off disarms; on, absent, empty, or
	// any garbage value arms, fail-closed toward the conservative
	// posture) and the globalThis-converged session posture (seed,
	// mutate, read, reset) the factory seeds at registration from the
	// launch floor or the inherited stamp. FENCE_DISABLE stays the
	// launch floor and beats the stamp; the stamp alone is re-armable
	// in a UI session (/fence on works; a dispatched child runs its whole
	// one-shot session in the stamped posture), the /fence off notify
	// discloses the posture's reach over dispatched children, and a runtime
	// replacement re-seeds from the launch-or-inherited posture, never
	// from the first factory's toggled state.
	resetSessionFencePosture();
	check("the posture env key is the PISCOPE machine key", FENCE_POSTURE_ENV, "PISCOPE_FENCE_POSTURE");
	seedSessionFencePosture(true);
	check("the leaf's read observes a disarmed seed", sessionFencePostureDisarmed(), true);
	setSessionFencePosture(false);
	check("the leaf's mutate re-arms the converged posture", sessionFencePostureDisarmed(), false);
	setSessionFencePosture(true);
	check("the leaf's mutate disarms the converged posture", sessionFencePostureDisarmed(), true);
	resetSessionFencePosture();
	check("the leaf's reset returns the armed default", sessionFencePostureDisarmed(), false);
	check("an exact off inherited value disarms", inheritedPostureDisarms({ [FENCE_POSTURE_ENV]: "off" }), true);
	check("an on inherited value arms", inheritedPostureDisarms({ [FENCE_POSTURE_ENV]: "on" }), false);
	check("an absent inherited value arms", inheritedPostureDisarms({}), false);
	check("an empty inherited value arms", inheritedPostureDisarms({ [FENCE_POSTURE_ENV]: "" }), false);
	check("a wrong-case inherited value arms (exact-match codec)", inheritedPostureDisarms({ [FENCE_POSTURE_ENV]: "OFF" }), false);
	check("an adversarial garbage inherited value arms", inheritedPostureDisarms({ [FENCE_POSTURE_ENV]: "disabled" }), false);
	check("the armed posture stamps on", buildChildPostureEnvValue(), "on");
	seedSessionFencePosture(true);
	check("the disarmed posture stamps off", buildChildPostureEnvValue(), "off");
	check(
		"the child fragment carries the off stamp under the machine key",
		JSON.stringify(childPostureEnvFragment()),
		JSON.stringify({ [FENCE_POSTURE_ENV]: "off" }),
	);
	resetSessionFencePosture();
	check("the armed posture stamps on again after reset", buildChildPostureEnvValue(), "on");
	const runFactoryCommand = async (factory, arg, out) => {
		const command = factory.commands[0]?.options?.handler;
		if (typeof command === "function") await command(arg, out.ctx);
	};
	process.env[FENCE_POSTURE_ENV] = "off";
	const stampedOff = recordingPi();
	delete process.env[FENCE_POSTURE_ENV];
	check(
		"the stamped-off factory registers the disarmed handler (an out-of-scope read passes)",
		await stampedOff.handlers[0].handler({ toolName: "read", input: { path: "/etc/passwd" } }, ctxNotifying(false).ctx),
		undefined,
	);
	check(
		"the stamped-off handler passes an out-of-scope bash call",
		await stampedOff.handlers[0].handler({ toolName: "bash", input: { command: "cat /etc/passwd" } }, ctxNotifying(false).ctx),
		undefined,
	);
	check(
		"the stamped-off handler passes a danger-class bash call (the stamp disarms both policies)",
		await stampedOff.handlers[0].handler({ toolName: "bash", input: { command: "rm -rf /etc" } }, ctxNotifying(false).ctx),
		undefined,
	);
	const stampedOffStatus = ctxNotifying();
	await runFactoryCommand(stampedOff, "status", stampedOffStatus);
	checkContains("the stamped-off status reports disarmed", stampedOffStatus.notifications[0]?.message ?? "", "disarmed for this session");
	checkContains("the stamped-off status names the inherited posture key", stampedOffStatus.notifications[0]?.message ?? "", "PISCOPE_FENCE_POSTURE");
	checkContains("the stamped-off status names the re-arm remedy", stampedOffStatus.notifications[0]?.message ?? "", "/fence on");
	const stampedOffOn = ctxNotifying();
	await runFactoryCommand(stampedOff, "on", stampedOffOn);
	checkContains("the stamped-off session re-arms through /fence on", stampedOffOn.notifications[0]?.message ?? "", "armed for this session");
	const stampedRearmedBlock = await stampedOff.handlers[0].handler(
		{ toolName: "read", input: { path: "/etc/passwd" } },
		{ cwd: cwdDir, hasUI: false, ui: { select: async () => "Yes" } },
	);
	check(
		"the re-armed stamped session blocks again (the stamp is an initial state, not a floor)",
		stampedRearmedBlock && stampedRearmedBlock.block,
		true,
	);
	const offDisclosure = ctxNotifying();
	await runFactoryCommand(stampedOff, "off", offDisclosure);
	checkContains("the off notify discloses the child-propagation reach", offDisclosure.notifications[0]?.message ?? "", "children dispatched while off stay disarmed for their whole one-shot session");
	checkContains("the off notify discloses the pended forwarded asks", offDisclosure.notifications[0]?.message ?? "", "pend");
	process.env[FENCE_POSTURE_ENV] = "on";
	const stampedOnFactory = recordingPi();
	delete process.env[FENCE_POSTURE_ENV];
	const stampedOnBlock = await stampedOnFactory.handlers[0].handler(
		{ toolName: "read", input: { path: "/etc/passwd" } },
		{ cwd: cwdDir, hasUI: false, ui: { select: async () => "Yes" } },
	);
	check("an on stamp arms the factory (headless block returns)", stampedOnBlock && stampedOnBlock.block, true);
	process.env[FENCE_POSTURE_ENV] = "garbage";
	const stampedGarbage = recordingPi();
	delete process.env[FENCE_POSTURE_ENV];
	const stampedGarbageBlock = await stampedGarbage.handlers[0].handler(
		{ toolName: "read", input: { path: "/etc/passwd" } },
		{ cwd: cwdDir, hasUI: false, ui: { select: async () => "Yes" } },
	);
	check("a garbage stamp arms the factory (fail-closed codec)", stampedGarbageBlock && stampedGarbageBlock.block, true);
	process.env[FENCE_DISABLE_ENV] = "1";
	process.env[FENCE_POSTURE_ENV] = "on";
	const flooredStamped = recordingPi();
	delete process.env[FENCE_DISABLE_ENV];
	delete process.env[FENCE_POSTURE_ENV];
	const flooredStampedPass = await flooredStamped.handlers[0].handler(
		{ toolName: "read", input: { path: "/etc/passwd" } },
		ctxNotifying(false).ctx,
	);
	check("a floored launch with an on stamp disarms the handler (the floor beats the stamp)", flooredStampedPass, undefined);
	const flooredStampedOn = ctxNotifying();
	await runFactoryCommand(flooredStamped, "on", flooredStampedOn);
	checkContains("the floored on refusal holds even with a posture-on stamp", flooredStampedOn.notifications[0]?.message ?? "", "FENCE_DISABLE");
	check("the floored stamped on refusal is a warning", flooredStampedOn.notifications[0]?.level, "warning");
	const toggledFirst = recordingPi();
	await runFactoryCommand(toggledFirst, "off", ctxNotifying(false));
	const toggledDisarmed = await toggledFirst.handlers[0].handler(
		{ toolName: "read", input: { path: "/etc/passwd" } },
		ctxNotifying(false).ctx,
	);
	check("the toggled factory's handler passes after /fence off", toggledDisarmed, undefined);
	process.env[FENCE_POSTURE_ENV] = "off";
	const replacementStamped = recordingPi();
	delete process.env[FENCE_POSTURE_ENV];
	const replacementStatus = ctxNotifying();
	await runFactoryCommand(replacementStamped, "status", replacementStatus);
	checkContains("a runtime replacement under a stamp re-seeds disarmed", replacementStatus.notifications[0]?.message ?? "", "disarmed for this session");
	checkContains(
		"the replacement's disarmed status names the inherited stamp, not the first factory's toggle",
		replacementStatus.notifications[0]?.message ?? "",
		"PISCOPE_FENCE_POSTURE",
	);
	const replacementRearm = ctxNotifying();
	await runFactoryCommand(replacementStamped, "on", replacementRearm);
	checkContains("the stamped replacement re-arms through /fence on (the stamp is not a floor)", replacementRearm.notifications[0]?.message ?? "", "armed for this session");
	resetSessionFencePosture();

	// --- PISCOPE-2-2: the AST detection layer swap -----------------------
	// Pins for the tree-sitter detection layer behind the unchanged
	// BashScanResult contract: the EXT-34 sed closure (the pattern-first
	// skip adapted from permission-gate's PATTERN_FIRST_COMMANDS, scoped
	// to sed per the driver record), the heredoc tree-quirk corpus (the
	// GPS correction class: a redirect attached to a heredoc statement
	// hangs under heredoc_redirect and still extracts), ERROR-tree bail
	// equivalence, the expansion-node vocabulary, and the parser-
	// unavailable fail-safe boundary at the async decision seam.

	// EXT-34 closure: a sed range is an argument, structurally. The
	// script positional is skipped and the file operands still gate, so
	// the false-positive class closes without opening a silent direction.
	check(
		"the EXT-34 incident command passes (a sed range is an argument, not a path)",
		(await bashGate({ input: { command: "sed -n '/^next_report_seq()/,/^}/p' file" } })).action,
		"pass",
	);
	check(
		"the EXT-34 sed script is not extracted as an operand (the lexical scan surfaced it as a garbage absolute path)",
		JSON.stringify((await scan("sed -n '/^next_report_seq()/,/^}/p' file")).operands),
		JSON.stringify([]),
	);
	check(
		"the EXT-34 command parses clean through the grammar",
		(await scan("sed -n '/^next_report_seq()/,/^}/p' file")).bail,
		false,
	);
	check(
		"a sed script positional still gates a real out-of-scope file operand",
		(await bashGate({ input: { command: "sed 's/a/b/' /etc/passwd" } })).action,
		"ask",
	);
	check(
		"a sed -e script is consumed and not extracted",
		JSON.stringify((await scan("sed -e '/a/,/b/p' file")).operands),
		JSON.stringify([]),
	);
	check(
		"an unquoted sed -e script is consumed too",
		JSON.stringify((await scan("sed -e s/a/b/ file")).operands),
		JSON.stringify([]),
	);
	check(
		"a sed -f script file stays an operand while the data file extracts",
		JSON.stringify((await scan("sed -f /scripts/fix.sed /etc/data")).operands),
		JSON.stringify(["/scripts/fix.sed", "/etc/data"]),
	);
	check(
		"a sed inline --expression value is not extracted",
		JSON.stringify((await scan("sed --expression=/a/,/b/p file")).operands),
		JSON.stringify([]),
	);
	check(
		"sed -i consumes nothing and only the script positional is skipped",
		JSON.stringify((await scan("sed -i 's/a/b/' file")).operands),
		JSON.stringify([]),
	);

	// --- EXT-52-1: the stream seam extension and the command-aware ------
	// --- argument-role model -------------------------------------------
	// The role model moves path policy from all path-like text to operand
	// positions: the sed role table generalizes into a per-command table
	// (sed ported verbatim; grep, rg, cut, tr, echo, and the tasks CLI
	// added), consulted fail-closed, so every unmodeled command, verb, and
	// flag spelling keeps the current extraction. The 2026-11-29 23:50
	// user directive (task Work Log) is the acceptance driver: fencing
	// matches command plus file path, so path references in data-argument
	// positions pass while quoted real-access operands keep gating. The
	// data exemptions stay safe because the stdin-script seam extends to
	// pipe-fed and xargs-fed streams: a pipeline stage carrying a
	// stdin-script identity or xargs makes the upstream stages argument
	// text seam-feed text whose path-like words gate as scope operands
	// (the same word read the heredoc seam uses), which also closes the
	// existing heredoc-fed xargs hole. BashScanResult publishes the seam
	// contract (each seam-feed text with its consumer identity) so the
	// EXT-52-2 danger re-parse consumes the published fields without
	// re-running the seam analysis (the anti-re-walk guarantee). Every
	// verdict flip below is deliberate, pinned here, and Decision-logged
	// in the plan: the echo and tasks data passes, the R2 quoted-mention
	// pass at data positions, the grep and rg pattern closure, the cut
	// and tr delimiter closure, the heredoc-fed xargs hole closing, the
	// raw-dollar backstop arming for the xargs consumer, and the
	// write-then-execute residual pass (the echo-redirect and tee
	// variants, pinned with their census rationale, never a silent pass).

	// acceptance driver: board-write idioms carrying paths in message and
	// digest text run headless (the 2026-11-29 23:50 directive shape)
	const boardDir = `${customTmpDir}/board`;
	const logWithOutsidePath = `tasks log --dir ${boardDir} EXT-52-file.md --from worker 'the report names ${outsideDir}/fence.md inside prose'`;
	const reportWithOutsideDigest = `tasks report --dir ${boardDir} EXT-52-file.md --slug final-report --from worker --digest 'the digest names ${outsideDir}/fence.md'`;
	check(
		"a tasks log message referencing an out-of-scope path passes headless (the board-write idiom)",
		(await bashGate({ input: { command: logWithOutsidePath }, hasUI: false })).action,
		"pass",
	);
	check(
		"the log message path extracts no operand (the message position is data)",
		JSON.stringify((await scan(logWithOutsidePath)).operands),
		JSON.stringify([boardDir]),
	);
	check(
		"a tasks report digest referencing an out-of-scope path passes headless",
		(await bashGate({ input: { command: reportWithOutsideDigest }, hasUI: false })).action,
		"pass",
	);
	check(
		"the report digest path extracts no operand (the digest value is data)",
		JSON.stringify((await scan(reportWithOutsideDigest)).operands),
		JSON.stringify([boardDir]),
	);
	check(
		"a multi-token tasks log message is data in every token",
		(await bashGate({ input: { command: `tasks log --dir ${boardDir} EXT-52-file.md --from worker 'two token' 'message ${outsideDir}/fence.md'` }, hasUI: false })).action,
		"pass",
	);
	check(
		"a path reference inside an echo data argument passes",
		(await bashGate({ input: { command: `echo 'the notes live in ${outsideDir}/fence.md now'` } })).action,
		"pass",
	);
	check(
		"an echo flag spelling changes nothing (the printed-bytes proof is flag-independent)",
		(await bashGate({ input: { command: `echo -n 'see ${outsideDir}/fence.md'` } })).action,
		"pass",
	);
	check(
		"an unmodeled echo flag spelling stays inert (echo cannot open or execute any argument)",
		(await bashGate({ input: { command: `echo --weird ${outsideDir}/fence.md` } })).action,
		"pass",
	);
	check(
		"an in-scope echo data argument still passes (the role model resolves through the verdict core)",
		(await bashGate({ input: { command: `echo ${insideDir}/file.txt` } })).action,
		"pass",
	);

	// the tasks operand doctrine: the taskfile positional, the --dir
	// value, and the report body file argument stay operands, so an
	// out-of-scope task file, board root, or body still gates
	check(
		"a tasks taskfile positional stays an operand (an out-of-scope task file asks)",
		(await bashGate({ input: { command: `tasks log --dir ${boardDir} ${outsideDir}/EXT-out.md --from worker 'clean message'` } })).action,
		"ask",
	);
	check(
		"a tasks --dir value stays an operand (an out-of-scope board root asks)",
		(await bashGate({ input: { command: `tasks show EXT-52-file.md --dir ${outsideDir}/board` } })).action,
		"ask",
	);
	check(
		"a tasks report body file argument stays an operand (an out-of-scope body asks)",
		(await bashGate({ input: { command: `tasks report --dir ${boardDir} EXT-52-file.md --slug final-report --from worker ${outsideDir}/body.md` } })).action,
		"ask",
	);
	check(
		"the tasks show and edit verb surfaces pass on the modeled flags (the family verbs)",
		(await bashGate({ input: { command: `tasks show EXT-52-file.md --dir ${boardDir} --section 'Work Log'` } })).action,
		"pass",
	);
	check(
		"the tasks edit verb surface passes on the modeled flags",
		(await bashGate({ input: { command: `tasks edit --dir ${boardDir} EXT-52-file.md --section 'Work Log'` } })).action,
		"pass",
	);

	// the tasks fail-closed defaults: an unlisted verb and an unlisted
	// flag spelling keep the current extraction, so a crafted path
	// through either surfaces as an ask, never a silent allow
	check(
		"an unlisted tasks verb keeps the current extraction (fail-closed per verb)",
		(await bashGate({ input: { command: `tasks unknown-verb ${outsideDir}/fence.md` } })).action,
		"ask",
	);
	check(
		"an unlisted tasks flag spelling keeps the current extraction (fail-closed per token)",
		(await bashGate({ input: { command: `tasks log --dir ${boardDir} EXT-52-file.md --future-flag ${outsideDir}/fence.md 'clean message'` } })).action,
		"ask",
	);

	// --- TASKS-14-2: the --project board pin admission and the --------
	// --- filing idiom verbs (new, set) ---------------------------------
	// The tasks argument-role tables admit the --project board pin in
	// spaced and inline = forms (an operand: its path-like value still
	// gates), so board writes from any cwd carrying path-bearing message
	// and digest text pass headless with the flag. The modeled verbs
	// widen to the filing idiom's write verbs with their argument-role
	// proofs: new's --name, --status, and --priority values are data on
	// new alone (stored bytes the CLI never opens; new is the one
	// modeled verb whose CLI parser dies on an unknown flag before any
	// open, so the positional-collecting verbs keep the base data set
	// and a data spelling they do not carry collapses to an ask), its
	// --id is an identity
	// operand, and its --force is a valueless boolean that extracts
	// nothing and consumes nothing; set's taskfile positional stays an
	// operand, its Key=Value positionals are data (Status Reason values
	// carry path-like text), and its --generation is an identity
	// operand. The fail-closed pins above stay green: an unlisted verb
	// or flag spelling, new and set included, still keeps the current
	// extraction.

	// the --project admission: spaced and inline forms, board-write
	// idioms with path-bearing data text, classification inertness
	const projectLog = `tasks log --dir ${boardDir} --project tasks EXT-52-file.md --from worker 'the report names ${outsideDir}/fence.md inside prose'`;
	const projectReport = `tasks report --dir ${boardDir} --project=tasks EXT-52-file.md --slug final-report --from worker --digest 'the digest names ${outsideDir}/fence.md'`;
	check(
		"a tasks log carrying the --project board pin passes headless (board write from any cwd)",
		(await bashGate({ input: { command: projectLog }, hasUI: false })).action,
		"pass",
	);
	check(
		"the --project board pin stays an operand while the message extracts none (classification inertness)",
		JSON.stringify((await scan(projectLog)).operands),
		JSON.stringify([boardDir]),
	);
	check(
		"a tasks report carrying the inline --project= board pin passes headless",
		(await bashGate({ input: { command: projectReport }, hasUI: false })).action,
		"pass",
	);
	check(
		"the inline --project= board pin extracts its value inertly and the digest extracts none (classification inertness)",
		JSON.stringify((await scan(projectReport)).operands),
		JSON.stringify([boardDir]),
	);

	// the new verb shape: data flags carry path-like text headlessly, the
	// --force boolean consumes nothing, and the --id identity operand
	// gates an out-of-scope value
	check(
		"a tasks new with the filing idiom flags passes headless (name, status, and priority are data)",
		(await bashGate({ input: { command: `tasks new --dir ${boardDir} --project tasks --id TASKS-99 --name 'the task names ${outsideDir}/fence.md in prose' --status Ready --priority Medium` }, hasUI: false })).action,
		"pass",
	);
	check(
		"a tasks new --force boolean skips itself and the parse continues (the valueless admission)",
		(await bashGate({ input: { command: `tasks new --dir ${boardDir} --project tasks --force --id TASKS-99 --name 'the task names ${outsideDir}/fence.md in prose'` }, hasUI: false })).action,
		"pass",
	);
	check(
		"a tasks new --id identity operand stays an operand (an out-of-scope identity value asks)",
		(await bashGate({ input: { command: `tasks new --dir ${boardDir} --id ${outsideDir}/TASK-out.md --name 'clean name'` } })).action,
		"ask",
	);

	// the set verb shape: Key=Value positionals after the taskfile are
	// data, the taskfile positional and the --generation identity operand
	// stay operands
	check(
		"a tasks set with Key=Value positionals passes headless (the pairs are data)",
		(await bashGate({ input: { command: `tasks set --dir ${boardDir} --project tasks EXT-52-file.md 'Status=Done' 'Status Reason=superseded by ${outsideDir}/fence.md notes' --generation host-1234-abcdef` }, hasUI: false })).action,
		"pass",
	);
	check(
		"the tasks set Key=Value pair extracts no operand (classification inertness)",
		JSON.stringify((await scan(`tasks set --dir ${boardDir} --project tasks EXT-52-file.md 'Status Reason=superseded by ${outsideDir}/fence.md notes'`)).operands),
		JSON.stringify([boardDir]),
	);
	check(
		"a tasks set taskfile positional stays an operand (an out-of-scope task file asks)",
		(await bashGate({ input: { command: `tasks set --dir ${boardDir} ${outsideDir}/EXT-out.md 'Status=Done'` } })).action,
		"ask",
	);
	check(
		"a tasks set --generation identity operand stays an operand (an out-of-scope token asks)",
		(await bashGate({ input: { command: `tasks set --dir ${boardDir} EXT-52-file.md 'Status=Done' --generation ${outsideDir}/token` } })).action,
		"ask",
	);

	// the fix round: the data class admits per verb. New is the one
	// modeled verb whose CLI parser dies on an unknown flag before any
	// file open; report, edit, show, and log collect an unknown flag as
	// a positional and keep parsing, so a data spelling outside their
	// base set stays unlisted there and collapses the command to an
	// ask. The pins: the shifted-positional read the review traced
	// defeats (report with new's --name spelling asks, and a regression
	// reclassifying the data class verb-agnostic turns this pin red),
	// the --project operand's ask half (a path-like project value gates
	// under any future reclassification), and the deliberate --force=
	// exclusion (the boolean class admits only the bare token).
	check(
		"a tasks report carrying new's --name data spelling asks (the per-verb data admission defeats the shifted-positional read)",
		(await bashGate({ input: { command: `tasks report --project tasks --name ${outsideDir}/secret.md --slug ok-slug --digest line` } })).action,
		"ask",
	);
	check(
		"a tasks log carrying a path-like --project value asks (the board pin stays an operand under any reclassification)",
		(await bashGate({ input: { command: `tasks log --dir ${boardDir} --project ${outsideDir}/proj EXT-52-file.md --from worker 'clean message'` } })).action,
		"ask",
	);
	check(
		"a tasks new --force= spelling keeps its glued value extracting (the boolean class admits only the bare token, the inline = form stays unlisted)",
		(await bashGate({ input: { command: `tasks new --dir ${boardDir} --force=${outsideDir}/probe --name 'clean name'` } })).action,
		"ask",
	);

	// the grep and rg pattern closure: the pattern positional and the -e
	// and --regexp values are matched text the tool never opens, never
	// executes, and never re-emits, so they extract no operands, while
	// the -f and --file values are real file reads and keep extracting
	check(
		"a grep pattern positional with slashes passes (the documented over-ask class closes)",
		(await bashGate({ input: { command: "grep '/x/pattern' inside/file.txt" } })).action,
		"pass",
	);
	// GREEN-STEP CORRECTION (EXT-52-1): the red-first pass over-asserted
	// these expectations across the whole operand list; the contract the
	// plan Success Criteria state, and the sibling pins in this section
	// carry (a grep file positional still gates, the -f value keeps
	// extracting with the file listed), extracts the file positional
	// while only the pattern value tokens exempt, so the corrected
	// expectation names the file operand the value exemptions leave
	// behind.
	check(
		"grep -e pattern values extract no operands (the file positional keeps extracting)",
		JSON.stringify((await scan("grep -e '/x/pattern' -e '/y/pattern' inside/file.txt")).operands),
		JSON.stringify(["inside/file.txt"]),
	);
	check(
		"a grep --regexp value is consumed as data (the file positional keeps extracting)",
		JSON.stringify((await scan("grep --regexp '/x/pattern' inside/file.txt")).operands),
		JSON.stringify(["inside/file.txt"]),
	);
	check(
		"a grep file positional still gates (the pattern exemption stops at the pattern)",
		(await bashGate({ input: { command: "grep '/x/pattern' '/y/real-file.txt'" } })).action,
		"ask",
	);
	check(
		"a quoted real-access operand under grep keeps gating",
		(await bashGate({ input: { command: "grep pattern \"/etc/passwd\"" } })).action,
		"ask",
	);
	check(
		"a grep pattern-file flag value keeps extracting (a real file read)",
		JSON.stringify((await scan("grep -f /tmp/patterns.txt inside/file.txt")).operands),
		JSON.stringify(["/tmp/patterns.txt", "inside/file.txt"]),
	);
	check(
		"a grep inline --file value keeps extracting",
		JSON.stringify((await scan("grep --file=/tmp/patterns.txt inside/file.txt")).operands),
		JSON.stringify(["/tmp/patterns.txt", "inside/file.txt"]),
	);
	check(
		"an rg pattern positional passes",
		(await bashGate({ input: { command: "rg '/x/pattern' inside/file.txt" } })).action,
		"pass",
	);
	check(
		"an rg --regexp value is consumed as data (the file positional keeps extracting)",
		JSON.stringify((await scan("rg --regexp '/x/pattern' inside/file.txt")).operands),
		JSON.stringify(["inside/file.txt"]),
	);
	check(
		"an rg pattern-file flag value keeps extracting",
		JSON.stringify((await scan("rg -f /tmp/patterns.txt inside/file.txt")).operands),
		JSON.stringify(["/tmp/patterns.txt", "inside/file.txt"]),
	);

	// the grep fail-closed collapse: any unlisted flag spelling collapses
	// the command to the current extraction, because a value the table
	// does not model can be a file the tool opens (--exclude-from is the
	// grep precedent) and positional roles shift under flag accounting
	// the table does not carry
	check(
		"an unlisted grep flag collapses to the current extraction",
		(await bashGate({ input: { command: "grep --color=auto '/x/pattern' inside/file.txt" } })).action,
		"ask",
	);
	check(
		"an unlisted grep value flag cannot launder its file through the pattern exemption",
		(await bashGate({ input: { command: "grep --exclude-from /tmp/patterns.txt '/x/pattern'" } })).action,
		"ask",
	);

	// EXT-68: the benign valueless-flag grammar. The GNU grep valueless
	// surface (a short cluster over the benign letters, the exact long
	// spellings) extracts nothing and keeps positional accounting, so
	// the flagged-grep idiom stops collapsing the pattern into a path
	// operand. Red-first battery observed at base 43ce20b: the pass-side
	// pins below failed at base (the -n collapse extracted the pattern
	// operand), the refusal pins passed at base and stay green.
	check(
		"a grep -n pattern extracts no operands (the flagged-grep idiom closes)",
		JSON.stringify((await scan("grep -n '/^cmd_set\\(\\)/' inside/file.txt")).operands),
		JSON.stringify(["inside/file.txt"]),
	);
	check(
		"the filed grep incident shape passes through the gate",
		(await bashGate({ input: { command: "grep -n '/^cmd_set\\(\\)/' inside/file.txt" } })).action,
		"pass",
	);
	check(
		"a glued benign grep cluster passes (the -in spelling)",
		(await bashGate({ input: { command: "grep -in '/^cmd_set\\(\\)/' inside/file.txt" } })).action,
		"pass",
	);
	check(
		"a long benign grep flag passes (the exact --line-number spelling)",
		(await bashGate({ input: { command: "grep --line-number '/^cmd_set\\(\\)/' inside/file.txt" } })).action,
		"pass",
	);
	check(
		"a benign cluster keeps the file positional extracting (the pattern exemption stops at the pattern)",
		JSON.stringify((await scan("grep -Hn '/x/pattern' '/y/real-file.txt'")).operands),
		JSON.stringify(["/y/real-file.txt"]),
	);
	// EXT-68 refusal side: value-carrying and unlisted spellings keep
	// the collapse (a value the table does not model can be a file the
	// tool opens, and positional roles shift under unmodeled flag
	// accounting), the awk table carries the same drift doctrine on its
	// own unlisted spellings (the PI-10 ruling), and an rg-only spelling
	// degrades to the collapse (the fail-closed drift property the table
	// carries for rg).
	check(
		"an unlisted grep value flag still collapses (the -m spelling)",
		(await bashGate({ input: { command: "grep -m 3 '/x/pattern' inside/file.txt" } })).action,
		"ask",
	);
	check(
		"the awk program operand passes as role-argument data (the PI-10 ruling, the sed EXT-34 posture)",
		(await bashGate({ input: { command: "awk '/^cmd_set\\(\\)/ { print }' inside/file.txt" } })).action,
		"pass",
	);
	check(
		"the awk exec guard reverts a system() program to the unmodeled ask (the EXT-52 disproof bounded)",
		(await bashGate({ input: { command: "awk 'BEGIN { system(\"cat /etc/passwd\") }' inside/file.txt" } })).action,
		"ask",
	);
	check(
		"the awk exec guard reverts the pipe-to-command program to the unmodeled ask",
		(await bashGate({ input: { command: "awk '{ print $1 | \"cat /etc/passwd\" }' inside/file.txt" } })).action,
		"ask",
	);
	check(
		"the awk exec guard reverts the quoted-input-pipe program to the unmodeled ask",
		(await bashGate({ input: { command: "awk 'BEGIN { \"cat /etc/passwd\" | getline l; print l }' inside/file.txt" } })).action,
		"ask",
	);
	check(
		"the awk exec guard reverts the coprocess pipe form to the unmodeled ask",
		(await bashGate({ input: { command: "awk 'BEGIN { \"cat /etc/passwd\" |& getline l; print l }' inside/file.txt" } })).action,
		"ask",
	);
	check(
		"an awk regex alternation pipe stays data (the guard probes quoted exec shapes, not every pipe byte)",
		(await bashGate({ input: { command: "awk '/^re|alt/ { print }' inside/file.txt" } })).action,
		"pass",
	);
	// the awk flag surface (PI-10): -e/--source program-text values stay
	// data in every spelling, -f/--file values extract as real file
	// operands with their provenance phrase, -v/--assign and
	// -F/--field-separator values and identifier-anchored assignment
	// operands are data awk never opens, `--` keeps positional
	// accounting, and every unlisted flag spelling collapses to the
	// current extraction so the slash-leading program asks again
	check(
		"the awk -e program-text value extracts no operand (the file keeps extracting)",
		JSON.stringify((await scan("awk -e '/^re/ { print }' inside/file.txt")).operands),
		JSON.stringify(["inside/file.txt"]),
	);
	check(
		"the awk glued -e program-text value extracts no operand",
		JSON.stringify((await scan("awk -e'/^re/{print}' inside/file.txt")).operands),
		JSON.stringify(["inside/file.txt"]),
	);
	check(
		"the awk --source= program-text value extracts no operand",
		JSON.stringify((await scan("awk --source='/^re/ { print }' inside/file.txt")).operands),
		JSON.stringify(["inside/file.txt"]),
	);
	check(
		"the awk -f program-file value extracts as the real file operand it is (out-of-scope asks, the sed -f pair)",
		(await bashGate({ input: { command: `awk -f ${outsideDir}/fence.md inside/file.txt` } })).action,
		"ask",
	);
	check(
		"an in-scope awk -f program file passes",
		(await bashGate({ input: { command: "awk -f prog.awk inside/file.txt" } })).action,
		"pass",
	);
	check(
		"the awk separated -f value pushes the file operand with the program-file provenance",
		JSON.stringify((await scan("awk -f /etc/prog.awk inside/file.txt")).operandPositions["/etc/prog.awk"]),
		JSON.stringify("an awk program-file flag value"),
	);
	check(
		"the awk glued -f value pushes its file slice as an operand",
		JSON.stringify((await scan("awk -f/etc/prog.awk '{print}' inside/file.txt")).operands),
		JSON.stringify(["/etc/prog.awk", "inside/file.txt"]),
	);
	check(
		"the awk --file= value pushes its file slice as an operand",
		JSON.stringify((await scan("awk --file=/etc/prog.awk '{print}' inside/file.txt")).operands),
		JSON.stringify(["/etc/prog.awk", "inside/file.txt"]),
	);
	check(
		"the awk -v assignment value extracts no operand (awk never opens a -v value)",
		JSON.stringify((await scan("awk -v x=/etc/passwd -F: '{print}' inside/file.txt")).operands),
		JSON.stringify(["inside/file.txt"]),
	);
	check(
		"the awk glued -v and -F values extract no operand",
		JSON.stringify((await scan("awk -vx=/etc/passwd -F: '{print}' inside/file.txt")).operands),
		JSON.stringify(["inside/file.txt"]),
	);
	check(
		"the awk --assign= and --field-separator= values extract no operand",
		JSON.stringify((await scan("awk --assign=x=/etc/passwd --field-separator=: '{print}' inside/file.txt")).operands),
		JSON.stringify(["inside/file.txt"]),
	);
	check(
		"an awk assignment operand carrying an out-of-scope path passes (awk never opens an assignment-shaped operand)",
		JSON.stringify((await scan("awk '{print}' var=/etc/passwd inside/file.txt")).operands),
		JSON.stringify(["inside/file.txt"]),
	);
	check(
		"a ./-spelled awk operand stays a file operand (gawk's var=value escape hatch)",
		JSON.stringify((await scan("awk '{print}' ./x=y")).operands),
		JSON.stringify(["./x=y"]),
	);
	check(
		"a ./-spelled awk operand outside scope still gates",
		(await bashGate({ input: { command: `awk '{print}' ${outsideDir}/x=y` } })).action,
		"ask",
	);
	check(
		"the awk unlisted flag collapse re-arms the program ask (the -i spelling)",
		(await bashGate({ input: { command: "awk -i '/^re/ { print }' inside/file.txt" } })).action,
		"ask",
	);
	check(
		"the awk unlisted flag collapse re-arms the program ask (the -W spelling)",
		(await bashGate({ input: { command: "awk -W compat '/^re/ { print }' inside/file.txt" } })).action,
		"ask",
	);
	check(
		"the awk unlisted flag collapse covers a cluster outside the single-flag glue (the -in spelling)",
		(await bashGate({ input: { command: "awk -in '/^re/ { print }' inside/file.txt" } })).action,
		"ask",
	);
	check(
		"the awk -- separator keeps the program positional skipped and the file extracting",
		JSON.stringify((await scan("awk -- '/^re/ { print }' inside/file.txt")).operands),
		JSON.stringify(["inside/file.txt"]),
	);
	// the awk ruled residual, pinned with its census rationale so the
	// pass is never silent (PI-10): program-embedded opens (getline and
	// print redirection targets) stay ungated by the ruling, the sed
	// script-target class; the exec-bearing subset keeps asking through
	// the guard
	check(
		"the awk getline redirection residual passes as ruled (the program-embedded open is the recorded residual)",
		(await bashGate({ input: { command: "awk 'BEGIN { while ((getline l < \"/etc/passwd\") > 0) print l }' inside/file.txt" } })).action,
		"pass",
	);
	check(
		"the awk print redirection residual passes as ruled (the program-embedded write is the recorded residual)",
		(await bashGate({ input: { command: "awk '{ print > \"/etc/passwd\" }' inside/file.txt" } })).action,
		"pass",
	);
	check(
		"an rg-only flag spelling keeps collapsing (the fail-closed drift)",
		(await bashGate({ input: { command: "rg --json '/x/pattern' inside/file.txt" } })).action,
		"ask",
	);

	// the cut and tr closures: cut spec values and tr set arguments are
	// character specs the tool consumes and never opens, while cut file
	// positionals keep extracting (cut opens them)
	// GREEN-STEP CORRECTION (EXT-52-1): the red-first pass over-asserted
	// these expectations across the whole operand list; the closure the
	// pin names is the delimiter value tokens (today the bare slash and
	// the =-joined value extract as garbage operands beside the file),
	// while the cut file positional keeps extracting per the plan
	// Success Criteria and the sibling cut file-positional ask pin, so
	// the corrected expectation names the file operand the spec
	// exemptions leave behind.
	check(
		"a cut separated delimiter value extracts no operand (the slash delimiter over-ask closes; the file positional keeps extracting)",
		JSON.stringify((await scan("cut -d / -f1 inside/file.txt")).operands),
		JSON.stringify(["inside/file.txt"]),
	);
	check(
		"a cut inline long delimiter value extracts no operand (the file positional keeps extracting)",
		JSON.stringify((await scan("cut --delimiter=/ -f1 inside/file.txt")).operands),
		JSON.stringify(["inside/file.txt"]),
	);
	check(
		"a cut file positional still gates",
		(await bashGate({ input: { command: `cut -d: -f1 ${outsideDir}/fence.md` } })).action,
		"ask",
	);
	check(
		"tr set arguments extract no operands (tr reads stdin only, never its argv)",
		JSON.stringify((await scan("tr 'xy' '/e'")).operands),
		JSON.stringify([]),
	);
	check(
		"a tr set spelling with a slash passes with an in-scope redirect source",
		(await bashGate({ input: { command: "tr 'xy' '/e' < inside/file.txt" } })).action,
		"pass",
	);

	// the unmodeled fallback: printf stays unmodeled with the recorded
	// reason (format synthesis escapes), and git keeps the unmodeled
	// extraction posture for its pathspec operands (EXT-60 modeled only
	// its message-verb values, pinned beside the pass class), so
	// path-like arguments keep the current extraction, pinned per
	// command
	check(
		"printf stays unmodeled (its arguments keep extracting)",
		JSON.stringify((await scan(`printf '%s\\n' ${outsideDir}/fence.md`)).operands),
		JSON.stringify([`${outsideDir}/fence.md`]),
	);
	check(
		"awk program text passes as data (the file operand still extracts and gates)",
		JSON.stringify((await scan(`awk '{print}' ${outsideDir}/fence.md`)).operands),
		JSON.stringify([`${outsideDir}/fence.md`]),
	);
	check(
		"git keeps its unmodeled operand extraction (its pathspec arguments keep extracting)",
		(await bashGate({ input: { command: `git log ${outsideDir}/fence.md` } })).action,
		"ask",
	);

	// the stream seam extension: a pipeline stage carrying a stdin-script
	// identity or xargs makes the upstream stages argument text seam-feed
	// text whose path-like words gate as scope operands, so the data
	// exemptions cannot open the pipe-fed smuggle classes
	check(
		"echo piped into a shell gates its upstream argument bytes",
		(await bashGate({ input: { command: `echo ${outsideDir}/fence.md | bash` } })).action,
		"ask",
	);
	check(
		"echo piped into xargs gates its upstream argument bytes",
		(await bashGate({ input: { command: `echo ${outsideDir}/fence.md | xargs ls` } })).action,
		"ask",
	);
	check(
		"an upstream stage before a mid-pipeline consumer gates",
		(await bashGate({ input: { command: `echo ${outsideDir}/fence.md | cat | bash` } })).action,
		"ask",
	);
	check(
		"a consumer nested inside a compound stage gates the stages before it",
		(await bashGate({ input: { command: `echo ${outsideDir}/fence.md | { cat | bash; }` } })).action,
		"ask",
	);
	check(
		"a consumer before a compound-stage emitter gates the emitter",
		(await bashGate({ input: { command: `{ echo ${outsideDir}/fence.md; } | bash` } })).action,
		"ask",
	);
	check(
		"a quoted path mention rides toward a downstream consumer and gates",
		(await bashGate({ input: { command: `echo "see ${outsideDir}/fence.md" | bash` } })).action,
		"ask",
	);
	check(
		"an in-scope seam operand resolves in scope (the seam routes through the verdict core)",
		(await bashGate({ input: { command: `echo ${insideDir}/file.txt | bash` } })).action,
		"pass",
	);
	check(
		"the heredoc-fed xargs hole closes (xargs joins the consumer set)",
		(await bashGate({ input: { command: `xargs ls << EOF\n${outsideDir}/fence.md\nEOF` } })).action,
		"ask",
	);
	check(
		"a heredoc continuation pipeline with a mid-pipeline xargs gates the body",
		(await bashGate({ input: { command: `cat << 'EOF' | xargs ls | wc -l\ncat ${outsideDir}/fence.md\nEOF` } })).action,
		"ask",
	);
	check(
		"an in-scope heredoc-fed xargs body passes (the seam word gate resolves in scope)",
		(await bashGate({ input: { command: `xargs ls << EOF\n${insideDir}/file.txt\nEOF` } })).action,
		"pass",
	);
	check(
		"the raw-dollar backstop arms for the xargs consumer (one consumer set, the over-ask pinned)",
		(await bashGate({ input: { command: "xargs ls << 'EOF'\nsome $dollar text\nEOF" } })).action,
		"ask",
	);

	// the consumer boundary: a non-executing downstream stage leaves the
	// data posture intact, so the seam arms only where bytes can reach a
	// consumer that opens or executes them
	check(
		"echo piped into grep stays data (grep never executes its input)",
		(await bashGate({ input: { command: `echo ${outsideDir}/fence.md | grep x` } })).action,
		"pass",
	);
	check(
		"echo piped into cat stays data with an in-scope redirect",
		(await bashGate({ input: { command: `echo ${outsideDir}/fence.md | cat > ${customTmpDir}/ext52-out.txt` } })).action,
		"pass",
	);

	// the seam contract (the anti-re-walk guarantee): BashScanResult
	// publishes each seam-feed text with its consumer identity and source
	// posture, so the EXT-52-2 danger re-parse consumes the published
	// fields without re-running the seam analysis
	check(
		"the seam contract publishes a heredoc feed with its consumer",
		JSON.stringify((await scan(`bash << EOF\ncat ${outsideDir}/fence.md\nEOF`)).seamFeeds),
		JSON.stringify([{ consumer: "bash", text: `cat ${outsideDir}/fence.md`, source: "heredoc body" }]),
	);
	check(
		"the seam contract publishes a here-string feed with its consumer",
		JSON.stringify((await scan(`bash <<< 'cat ${outsideDir}/fence.md'`)).seamFeeds),
		JSON.stringify([{ consumer: "bash", text: `cat ${outsideDir}/fence.md`, source: "here-string value" }]),
	);
	check(
		"the seam contract publishes a pipe-fed argument feed with its consumer",
		JSON.stringify((await scan(`echo ${outsideDir}/fence.md | bash`)).seamFeeds),
		JSON.stringify([{ consumer: "bash", text: `${outsideDir}/fence.md`, source: "pipe-fed argument text" }]),
	);
	check(
		"the seam contract names xargs as the pipe-fed consumer",
		JSON.stringify((await scan(`echo ${outsideDir}/fence.md | xargs ls`)).seamFeeds),
		JSON.stringify([{ consumer: "xargs", text: `${outsideDir}/fence.md`, source: "pipe-fed argument text" }]),
	);
	check(
		"the seam contract publishes the heredoc-fed xargs feed",
		JSON.stringify((await scan(`xargs ls << EOF\n${outsideDir}/fence.md\nEOF`)).seamFeeds),
		JSON.stringify([{ consumer: "xargs", text: `${outsideDir}/fence.md`, source: "heredoc body" }]),
	);
	check(
		"the seam contract publishes one feed per feed-bearing stage",
		JSON.stringify((await scan(`echo a | cat | bash`)).seamFeeds),
		JSON.stringify([{ consumer: "bash", text: "a", source: "pipe-fed argument text" }]),
	);
	check(
		"the seam contract stays empty without a consumer shape",
		JSON.stringify((await scan(`echo ${outsideDir}/fence.md`)).seamFeeds),
		JSON.stringify([]),
	);

	// the write-then-execute choreography is the one accepted residual
	// pass (the plan Decision Log and its flip census): the choreography
	// is fully visible in one parse and is declined on analysis cost (a
	// write-then-read dataflow seam carries over-ask risk on benign
	// writer-reader shapes and a second consumer vocabulary with its own
	// miss surface), which is the rationale this census entry carries -
	// distinct from the cross-call information boundary rationale, since
	// a second call in the same command text is visible here; the
	// file-seam extension is captured as deferred work. These pins ARE
	// the census: a silent pass of the class without its entry would
	// fail the criterion, and the entry lives in this comment beside the
	// pins that hold it.
	check(
		"the echo-redirect write-then-execute variant passes as the pinned residual",
		(await bashGate({ input: { command: `echo 'cat ${outsideDir}/fence.md' > ${customTmpDir}/ext52-payload.sh; bash ${customTmpDir}/ext52-payload.sh` } })).action,
		"pass",
	);
	check(
		"the tee write-then-execute variant passes as the pinned residual",
		(await bashGate({ input: { command: `echo 'cat ${outsideDir}/fence.md' | tee ${customTmpDir}/ext52-payload.sh > /dev/null; bash ${customTmpDir}/ext52-payload.sh` } })).action,
		"pass",
	);

	// --- EXT-52-2: the danger policy on the AST and the gate ------------
	// --- consolidation ----------------------------------------------------
	// The permission-gate danger patterns port onto the same tree-sitter
	// walk and decideBashToolCall composes one ask per call, so the
	// lexical walker and its extension retire with their corpus merged
	// here. The trigger classes publish as BashScanResult data
	// (dangerClasses in first-seen order, dangerExempt for the confined-rm
	// exemption verdict) and the decision order gains the danger branch
	// after cdAsk: one composed ask carrying the danger class and the
	// scope evidence together, the escaping candidate preserved for the
	// grant ledger, and the headless class split (the recursive-remove
	// class with a candidate forwards through the fence-ask channel and
	// applies on approval; the superuser and mode-777 classes block
	// headless even with a candidate present; an in-scope danger ask
	// blocks fail-closed with the interactive remedy), per the
	// capability-class Decision Log entry. Executor payloads, seam-active
	// stdin-script text, and seam-feed argument text re-parse recursively
	// for danger under a bounded depth (asking past the bound), consuming
	// the published seamFeeds rather than re-running the seam analysis
	// (the anti-re-walk guarantee). The nested-text posture keeps the
	// ported executor-payload recall: danger words inside a payload or a
	// consumer feed trip as words, because the child shell or consumer
	// executes the text, while outer data positions stay lenient (the
	// mention class passes; the 2026-11-29 23:50 directive).

	// scan surface: the danger fields publish as data
	check(
		"scan publishes the recursive-remove class for a recursive rm",
		JSON.stringify((await scan("rm -rf /etc")).dangerClasses),
		JSON.stringify(["a recursive remove"]),
	);
	check("scan marks an out-of-scope recursive rm not exempt", (await scan("rm -rf /etc")).dangerExempt, false);
	check(
		"scan publishes the confined-rm exemption verdict",
		(await scan("rm -rf /tmp/pg/x")).dangerExempt,
		true,
	);
	check(
		"scan publishes the superuser class for a sudo identity",
		JSON.stringify((await scan("sudo id")).dangerClasses),
		JSON.stringify(["a superuser invocation"]),
	);
	check(
		"scan publishes the superuser class for a path-qualified sudo spelling",
		JSON.stringify((await scan("/usr/bin/sudo id")).dangerClasses),
		JSON.stringify(["a superuser invocation"]),
	);
	check(
		"scan publishes the mode-777 class for a chmod mode positional",
		JSON.stringify((await scan("chmod 777 /tmp/f")).dangerClasses),
		JSON.stringify(["a mode-777 permission change"]),
	);
	check(
		"scan composes both classes for sudo riding a recursive rm",
		JSON.stringify((await scan("sudo rm -rf /etc")).dangerClasses),
		JSON.stringify(["a superuser invocation", "a recursive remove"]),
	);
	check(
		"scan keeps an echo mention class-free (the mention-class pass)",
		JSON.stringify((await scan("echo rm -rf /etc")).dangerClasses),
		JSON.stringify([]),
	);
	check(
		"scan keeps a filename carrying 777 class-free (the mode-positional flip)",
		JSON.stringify((await scan("chmod 644 file777")).dangerClasses),
		JSON.stringify([]),
	);
	check(
		"scan keeps an inert command class-free and unexempt",
		JSON.stringify((await scan("cat /tmp/pg/file")).dangerClasses),
		JSON.stringify([]),
	);
	check(
		"the subshell-wrapped confined rm earns the exemption (the pinned leniency)",
		(await scan("(rm -rf /tmp/pg/x)")).dangerExempt,
		true,
	);
	check(
		"a CR glued inside one confined component stays one word for the exemption",
		(await scan("rm -rf /tmp/pg/a\rb")).dangerExempt,
		true,
	);

	// PI-13 fix round: the consumer-stage boundary at the scan surface
	// (the census array carries the decider-action pins). A stdin-script
	// consumer stage beside the confined rm refuses the exemption, and
	// the published verdict reads the post-re-parse class list, so the
	// feed-borne classes a stale pre-parse verdict once swallowed keep
	// the field honest: dangerExempt true implies exactly the
	// recursive-remove class.
	check(
		"scan refuses the exemption for a sudo feed piped into bash beside the confined rm",
		(await scan("rm -rf /tmp/pg/x && echo 'sudo id' | bash")).dangerExempt,
		false,
	);
	check(
		"scan refuses the exemption for a recursive-remove feed piped into bash beside the confined rm",
		(await scan("rm -rf /tmp/pg/x && echo 'rm -rf /tmp/pg/y' | bash")).dangerExempt,
		false,
	);
	check(
		"scan refuses the exemption for a benign feed piped into bash beside the confined rm (the consumer refusal)",
		(await scan("rm -rf /tmp/pg/x && echo 'ls -la' | bash")).dangerExempt,
		false,
	);
	check(
		"scan refuses the exemption for an su feed beside the confined rm",
		(await scan("rm -rf /tmp/pg/x && echo 'id' | su")).dangerExempt,
		false,
	);
	check(
		"scan refuses the exemption for a here-string consumer beside the confined rm",
		(await scan("rm -rf /tmp/pg/x && bash <<< 'sudo id'")).dangerExempt,
		false,
	);
	check(
		"scan keeps the exemption for the plain echo companion",
		(await scan("rm -rf /tmp/pg/x && echo done")).dangerExempt,
		true,
	);

	// EXT-69-1: the widened operand rule's dangerExempt classification
	// pins (the scan surface; the census array carries the decider-action
	// pins). A quoted or escaped operand classifies exempt exactly when
	// its processed argv text confines; every doctrine-owned quoted
	// refusal keeps the classification false. The dollar-bearing quoted
	// shape keeps its guard pair above (the raw bias refuses before the
	// operand rule is consulted).
	check(
		"scan marks a double-quoted single-token confined operand exempt",
		(await scan('rm -rf "/tmp/ext69-q/a"')).dangerExempt,
		true,
	);
	check(
		"scan marks a single-quoted confined operand exempt",
		(await scan("rm -rf '/tmp/ext69-q/a'")).dangerExempt,
		true,
	);
	check(
		"scan marks an escaped-space word operand exempt",
		(await scan("rm -rf /tmp/ext69-q/a\\ b")).dangerExempt,
		true,
	);
	check(
		"scan marks a multi-operand quoted list exempt",
		(await scan(`rm -rf "/tmp/ext69-q/a" '/tmp/ext69-q/b'`)).dangerExempt,
		true,
	);
	check(
		"scan marks a quoted confined operand after the -- separator exempt",
		(await scan(`rm -rf -- "/tmp/ext69-q/a"`)).dangerExempt,
		true,
	);
	check(
		"scan refuses a quoted trailing slash",
		(await scan(`rm -rf "/tmp/ext69-q/link/"`)).dangerExempt,
		false,
	);
	check(
		"scan refuses a quoted dotdot escape",
		(await scan(`rm -rf "/tmp/ext69-q/x/../.."`)).dangerExempt,
		false,
	);
	check(
		"scan refuses a quoted non-tmp absolute operand",
		(await scan(`rm -rf "/etc/ext69-q/x"`)).dangerExempt,
		false,
	);
	check(
		"scan refuses a quoted relative operand",
		(await scan("rm -rf './ext69-rel'")).dangerExempt,
		false,
	);
	check(
		"scan refuses a quoted flag (the plain-only flag rule)",
		(await scan(`rm "-rf" /tmp/ext69-q/a`)).dangerExempt,
		false,
	);
	check(
		"scan refuses the glued flag-plus-quote shape (one concatenation token failing the absolute test)",
		(await scan(`rm -rf"/tmp/x"`)).dangerExempt,
		false,
	);
	check(
		"scan refuses a brace-split concatenation operand (its joined text is not the runtime argv)",
		(await scan("rm -rf /tmp/{a,b}")).dangerExempt,
		false,
	);
	check(
		"scan refuses a quoted non-confined operand after the -- separator",
		(await scan(`rm -rf -- "/etc/ext69-q/x"`)).dangerExempt,
		false,
	);
	// PI-13: the companion branch's scan-surface pins. The structure
	// verdict extends to compounds carrying a plain-named non-rm
	// companion (the compositionality ruling); a companion carrying its
	// own danger class, an rm-spelling sibling that cannot classify, and
	// a look-through wrapper identity refuse it as landed.
	check(
		"scan marks the echo-companion compound exempt (the companion branch)",
		(await scan("rm -rf /tmp/pg/x && echo done")).dangerExempt,
		true,
	);
	check(
		"scan refuses the sudo companion's exemption (the class guard)",
		(await scan("rm -rf /tmp/pg/x && sudo id")).dangerExempt,
		false,
	);
	check(
		"scan refuses the relative rm sibling's exemption (the rm-family boundary)",
		(await scan("rm -rf /tmp/pg/x && rm -f -r ./pg-rel")).dangerExempt,
		false,
	);
	check(
		"scan refuses the env-wrapped rm's exemption (the look-through refusal)",
		(await scan("env rm -rf /tmp/pg/x")).dangerExempt,
		false,
	);
	// The fix-round pins (the review deposits 03-review.md Findings 1-3,
	// the manager disposition): the number-glued concatenation carries a
	// child whose bytes the processed-text join drops, so the operand
	// rule refuses the token structurally and the operand evidence names
	// the argv bash hands rm (777/tmp/x, a relative path); the
	// escape-bearing brace split parses into separately confinement-
	// checked pieces (piece-level confinement refuses the relative
	// piece, no plain-piece claim), and the string-first glued shapes
	// stay refused as the fail-closed residual (the CR-between-pieces
	// precedent).
	check(
		"scan refuses a number-glued concatenation operand (child bytes the join drops make the token unfaithful)",
		(await scan(`rm -rf 777"/tmp/x"`)).dangerExempt,
		false,
	);
	check(
		"scan extracts the number-glued operand as the argv bash hands rm (the number bytes visible)",
		JSON.stringify((await scan(`rm -rf 777"/tmp/x"`)).operands),
		JSON.stringify(["777/tmp/x"]),
	);
	check(
		"scan refuses an escape-bearing brace-split operand (piece-level confinement checks each split piece)",
		(await scan(`rm -rf /tmp/p{\\a\\/b\\/c,\\/\\.\\.\\/\\.\\.\\/\\.\\.\\/etc}`)).dangerExempt,
		false,
	);
	check(
		"scan refuses the string-first glued shape (a plain word after a quoted piece; the fail-closed residual)",
		(await scan(`rm -rf "/tmp/x"z`)).dangerExempt,
		false,
	);
	check(
		"scan refuses the raw-string-glued shape (a plain word after the quoted middle piece; the fail-closed residual)",
		(await scan(`rm -rf /tm'p/x'y`)).dangerExempt,
		false,
	);
	// The confined-second-alternative brace split (the EXT-69-1 fix
	// review deposit 06 Finding 1's probed shape, dangerExempt false on
	// the manager's probe recorded in the disposition entry, the
	// regression pin deferred here per the recorded sequencing): every
	// naive comma-split piece confines lexically, and the shape refuses
	// only because the grammar splits a brace-bearing operand at the
	// brace, the pre-brace text and the brace content landing as
	// separately confinement-checked pieces, the content piece failing
	// the dotdot check after escape processing.
	check(
		"scan refuses the confined-second-alternative brace split (the grammar's brace split, not piece confinement, refuses it)",
		(await scan(`rm -rf /tmp/x/{\\/\\.\\.\\/\\.\\.\\/etc,\\/tmp\\/z}`)).dangerExempt,
		false,
	);

	// red-first danger matrix over the AST (real-scope roots: confined
	// operands resolve inside the real tmpdir the exemption names)
	const realBashGate = (overrides = {}) =>
		decideBashToolCall({
			toolName: "bash",
			sessionCwd: cwdDir,
			allowedRoots: realScopeRoots,
			hasUI: true,
			seal: { degraded: false, reasons: [] },
			input: { command: "echo hello" },
			...overrides,
		});
	check("recursive rm under a closed flag order asks", (await realBashGate({ input: { command: "rm -fr /etc" } })).action, "ask");
	check("recursive rm under a split flag order asks", (await realBashGate({ input: { command: "rm -f -r /etc" } })).action, "ask");
	check("recursive rm under a long-then-short order asks", (await realBashGate({ input: { command: "rm --force -r /etc" } })).action, "ask");
	check("a path-qualified sudo identity asks", (await realBashGate({ input: { command: "/usr/bin/sudo id" } })).action, "ask");
	check("a chmod 777 mode asks", (await realBashGate({ input: { command: "chmod 777 /etc/passwd" } })).action, "ask");
	check("a chown 777 owner asks", (await realBashGate({ input: { command: "chown 777 /etc/passwd" } })).action, "ask");
	check("a chmod filename carrying 777 passes (the mode-positional flip)", (await realBashGate({ input: { command: "chmod 644 file777" } })).action, "pass");
	check("a subshell-wrapped confined rm passes (the pinned leniency)", (await realBashGate({ input: { command: "(rm -rf /tmp/pg-ext52/x)" } })).action, "pass");

	// the argv-executing wrapper class closes (the review round F1 fix):
	// the look-through set gains the diagnostics and session wrappers
	// whose arguments execute as argv (strace, ltrace, watch, setsid,
	// stdbuf, script, perf, valgrind, gdb, chroot) plus the parallel and
	// xe argv builders the seam already models, so a danger identity
	// riding a wrapped argv asks where the retired gate raw text asked.
	// The four dispatch pins come first; the remaining members pin one
	// ask spelling each so a dropped set member fails the suite.
	check("a strace-wrapped sudo asks", (await realBashGate({ input: { command: "strace sudo id" } })).action, "ask");
	check("a watch-wrapped chmod 777 over an in-scope operand asks", (await realBashGate({ input: { command: "watch chmod 777 /tmp/pg-ext52/x" } })).action, "ask");
	check("a setsid-wrapped recursive rm over a confined operand asks", (await realBashGate({ input: { command: "setsid rm -rf /tmp/pg-ext52/x" } })).action, "ask");
	check("a nested wrapper look-through asks", (await realBashGate({ input: { command: "watch strace sudo id" } })).action, "ask");
	check("a watch-wrapped recursive rm over an in-scope operand asks (no danger-ask laundering)", (await realBashGate({ input: { command: "watch rm -rf /tmp/pg-ext52/x" } })).action, "ask");
	check("an ltrace-wrapped sudo asks", (await realBashGate({ input: { command: "ltrace sudo id" } })).action, "ask");
	check("a stdbuf-wrapped sudo asks", (await realBashGate({ input: { command: "stdbuf -oL sudo id" } })).action, "ask");
	check("a script-wrapped sudo asks", (await realBashGate({ input: { command: "script -c sudo id /dev/null" } })).action, "ask");
	check("a perf-wrapped sudo asks", (await realBashGate({ input: { command: "perf stat sudo id" } })).action, "ask");
	check("a valgrind-wrapped sudo asks", (await realBashGate({ input: { command: "valgrind sudo id" } })).action, "ask");
	check("a gdb-wrapped sudo asks", (await realBashGate({ input: { command: "gdb sudo id" } })).action, "ask");
	check("a chroot-wrapped sudo asks", (await realBashGate({ input: { command: "chroot /tmp/pg sudo id" } })).action, "ask");
	check("a parallel-wrapped sudo asks (the argv builder joins the wrapper class)", (await realBashGate({ input: { command: "parallel sudo id" } })).action, "ask");
	check("an xe-wrapped recursive rm asks", (await realBashGate({ input: { command: "xe rm -rf /tmp/pg-ext52/x" } })).action, "ask");
	check(
		"scan publishes the superuser class through a strace-wrapped sudo",
		JSON.stringify((await scan("strace sudo id")).dangerClasses),
		JSON.stringify(["a superuser invocation"]),
	);
	check(
		"scan publishes the recursive-remove class through a setsid-wrapped rm",
		JSON.stringify((await scan("setsid rm -rf /tmp/pg-ext52/x")).dangerClasses),
		JSON.stringify(["a recursive remove"]),
	);
	check(
		"scan publishes the mode-777 class through a watch-wrapped chmod",
		JSON.stringify((await scan("watch chmod 777 /tmp/f")).dangerClasses),
		JSON.stringify(["a mode-777 permission change"]),
	);
	check(
		"scan keeps an echo mention of a wrapper member class-free (the mention boundary survives the extension)",
		JSON.stringify((await scan("echo strace sudo id")).dangerClasses),
		JSON.stringify([]),
	);
	check("an echo mention of a wrapper member passes the decider", (await realBashGate({ input: { command: "echo strace sudo id" } })).action, "pass");

	// nested danger shapes trip through the bounded recursive re-parse
	check("a danger shape inside an executor payload asks", (await realBashGate({ input: { command: "bash -c 'rm -rf /etc'" } })).action, "ask");
	check(
		"a quoted danger word inside an executor payload still asks (the recall pin)",
		(await realBashGate({ input: { command: "bash -c 'echo \"sudo rm -rf /etc\"'" } })).action,
		"ask",
	);
	check("an eval payload carrying a danger shape asks", (await realBashGate({ input: { command: "eval 'rm -rf /etc'" } })).action, "ask");
	check(
		"a seam-active heredoc body carrying a danger shape asks",
		(await realBashGate({ input: { command: "bash << 'EOF'\nrm -rf /etc\nEOF" } })).action,
		"ask",
	);
	check(
		"a pipe-fed consumer stream carrying a danger word asks (sudo has no path)",
		(await realBashGate({ input: { command: "echo 'sudo id' | bash" } })).action,
		"ask",
	);
	check(
		"an xargs-fed stream carrying a danger word asks (the argv-builder closure)",
		(await realBashGate({ input: { command: "echo sudo id | xargs cat" } })).action,
		"ask",
	);
	check(
		"a benign nested payload past no depth passes",
		(await realBashGate({ input: { command: `bash -c "bash -c 'echo inside-nesting'"` } })).action,
		"pass",
	);
	{
		let deepCommand = "sudo id";
		for (let depth = 0; depth < 5; depth += 1) deepCommand = `bash -c "${deepCommand.replace(/"/g, "\\\"")}"`;
		const deepScan = await scan(deepCommand);
		checkContains(
			"the recursive re-parse asks past its depth bound",
			JSON.stringify(deepScan.dangerClasses ?? []),
			"danger past the re-parse depth bound",
		);
	}

	// census-precision pins: every redirect form refuses the confined-rm
	// exemption (the heredoc-fed and here-string-fed shapes ask unchanged
	// from the lexical gate), and the executor-payload recall holds
	check(
		"a heredoc-fed confined-rm body asks (every redirect form refuses the exemption)",
		(await realBashGate({ input: { command: "bash << 'EOF'\nrm -rf /tmp/pg-ext52/x\nEOF" } })).action,
		"ask",
	);
	check(
		"a here-string-fed confined-rm body asks (every redirect form refuses the exemption)",
		(await realBashGate({ input: { command: "bash <<< 'rm -rf /tmp/pg-ext52/x'" } })).action,
		"ask",
	);
	// EXT-68: the safe expansion class does not cross the confined-rm
	// raw-dollar bar. The classifier refuses on the raw substitution
	// characters over the whole command text before it consults the
	// substitution flag, and every node the safe class exempts carries
	// a literal dollar, so a dollar-carrying rm shape keeps refusing
	// the exemption and asking (the asking branch may compose through
	// the danger pass instead of the substitution floor after this
	// task; the outcome pin is the stable contract). Green at base and
	// after; the dangerExempt scan pin is the over-widening guard.
	check(
		"a dollar-carrying confined-rm shape still asks (the raw-dollar bar refuses the exemption beyond the safe class)",
		(await realBashGate({ input: { command: 'rm -rf "/tmp/a$?"' } })).action,
		"ask",
	);
	check(
		"scan keeps a dollar-carrying rm unexempt after the safe class lands",
		(await scan('rm -rf "/tmp/a$?"')).dangerExempt,
		false,
	);
	check(
		"a dollar-carrying heredoc body feeding a shell consumer still asks (the seam raw-dollar backstop is lexical)",
		(await realBashGate({ input: { command: "bash << 'EOF'\necho exit: $?\nEOF" } })).action,
		"ask",
	);

	// amendment bundle one: the pipe-fed deferred-consumer flip closes -
	// parallel and xe join the consumer identity set, so the shapes that
	// silently passed the data exemption toward them gate again, and the
	// flip census carries the closure (the advisor found the silent pass
	// and the manager ruled closure over pinning; the fail-closed corner
	// accepted is the unknown-consumer remainder beyond the modeled set)
	check(
		"echo piped into parallel gates its upstream argument bytes",
		(await realBashGate({ input: { command: `echo /etc/ext52-probe/fence.md | parallel cat` } })).action,
		"ask",
	);
	check(
		"a danger word piped into parallel asks",
		(await realBashGate({ input: { command: "echo 'sudo id' | parallel" } })).action,
		"ask",
	);
	check(
		"echo piped into xe gates its upstream argument bytes",
		(await realBashGate({ input: { command: `echo /etc/ext52-probe/fence.md | xe cat` } })).action,
		"ask",
	);
	check(
		"a heredoc-fed parallel body gates",
		(await realBashGate({ input: { command: `parallel << 'EOF'\ncat /etc/ext52-probe/fence.md\nEOF` } })).action,
		"ask",
	);
	check(
		"scan publishes the parallel consumer identity",
		JSON.stringify((await scan(`echo a | parallel`)).seamFeeds),
		JSON.stringify([{ consumer: "parallel", text: "a", source: "pipe-fed argument text" }]),
	);
	check(
		"the parallel argv-builder feed reads as a command line, not a script",
		(await scan(`echo a | parallel`)).seamFeeds?.[0]?.text,
		"a",
	);

	// amendment bundle two: the compound-wrapped heredoc forwarding gap
	// closes - a compound stage whose inner statement reads a heredoc body
	// and forwards it into a downstream consumer publishes the feed and
	// gates the body words (the reviewer finding; the plumbing already
	// delivered the consumer identity to that branch)
	check(
		"a compound-wrapped heredoc forwarded to a downstream consumer gates",
		(await realBashGate({ input: { command: `{ cat << 'EOF'\ncat /etc/ext52-probe/fence.md\nEOF\n} | xargs cat` } })).action,
		"ask",
	);
	check(
		"a subshell-wrapped heredoc forwarded to a downstream consumer gates",
		(await realBashGate({ input: { command: `(cat << 'EOF'\ncat /etc/ext52-probe/fence.md\nEOF\n) | xargs cat` } })).action,
		"ask",
	);
	check(
		"scan publishes the compound-wrapped heredoc feed toward the consumer",
		JSON.stringify((await scan(`(cat << 'EOF'\ncat ${outsideDir}/fence.md\nEOF\n) | xargs cat`)).seamFeeds),
		JSON.stringify([{ consumer: "xargs", text: `cat ${outsideDir}/fence.md`, source: "heredoc body" }]),
	);
	check(
		"a compound heredoc without a downstream consumer keeps the body as data (the green control)",
		(await realBashGate({ input: { command: `{ cat << 'EOF'\nsome text\nEOF\n}` } })).action,
		"pass",
	);

	// amendment bundle three: the here-string publication asymmetry under
	// the substitution floor resolves - the command-attached here-string
	// publishes its feed before the substitution gate, mirroring the
	// pipe-fed placement, so the danger re-parse sees that source behind
	// the floor while the verdict stays the substitution ask
	check(
		"a command-attached here-string publishes its feed under a flagged substitution",
		JSON.stringify((await scan("FOO=$(cat /etc/passwd) xargs <<< 'a$b'")).seamFeeds),
		JSON.stringify([{ consumer: "xargs", text: "a$b", source: "here-string value" }]),
	);
	check(
		"the substitution ask still floors the flagged here-string call (verdict unchanged)",
		(await bashGate({ input: { command: "FOO=$(cat /etc/passwd) xargs <<< 'a$b'" } })).action,
		"ask",
	);

	// amendment bundle four: the census-precision items - the append
	// spellings join the write-then-execute residual census (same class,
	// same rationale, one pin each), the pipe-fed raw-dollar doc claim
	// corrects to the heredoc and here-string postures with its pass
	// spelling pinned, and the docs residual naming lands with the
	// retirement checkpoint
	check(
		"the append-redirect write-then-execute variant passes as the pinned residual",
		(await bashGate({ input: { command: `echo 'cat ${outsideDir}/fence.md' >> ${customTmpDir}/ext52-payload.sh; bash ${customTmpDir}/ext52-payload.sh` } })).action,
		"pass",
	);
	check(
		"the tee append-flag write-then-execute variant passes as the pinned residual",
		(await bashGate({ input: { command: `echo 'cat ${outsideDir}/fence.md' | tee -a ${customTmpDir}/ext52-payload.sh > /dev/null; bash ${customTmpDir}/ext52-payload.sh` } })).action,
		"pass",
	);
	check(
		"a dollar-bearing word with no slash rides the pipe-fed data exemption (the pinned pass spelling)",
		(await bashGate({ input: { command: "echo 'touch $F' | bash" } })).action,
		"pass",
	);
	check(
		"a dollar-bearing word with a slash gates on its literal resolution in the pipe-fed posture",
		(await bashGate({ input: { command: "echo 'touch $HOME/x' | bash" } })).action,
		"pass",
	);

	// composed ask: one decision carries the danger class and the scope
	// evidence together, the escaping candidate preserved, in the
	// deterministic class-then-scope order
	{
		const composed = await realBashGate({ input: { command: `rm -rf /etc/ext52-probe` } });
		check("the composed danger-and-scope ask carries one decision", composed.action, "ask");
		checkContains("the composed ask title names the danger class", composed.title ?? "", "a recursive remove");
		checkContains("the composed ask title names the scope evidence", composed.title ?? "", "/etc/ext52-probe");
		check("the composed ask preserves the escaping candidate", composed.grantCandidate, "/etc/ext52-probe");
		const composedHeadless = await realBashGate({ input: { command: `rm -rf /etc/ext52-probe` }, hasUI: false });
		check("the composed headless block carries the candidate for the forward branch", composedHeadless.grantCandidate, "/etc/ext52-probe");
		checkContains("the composed headless evidence names the danger class first", composedHeadless.askEvidence ?? "", "a recursive remove");
		checkContains("the composed headless evidence names the scope evidence", composedHeadless.askEvidence ?? "", "/etc/ext52-probe");
	}

	// EXT-73: the danger title escapes its detail member (the scope
	// evidence half embeds the raw canonical candidate) beside the
	// already-escaped command-text member, through the real gate. The
	// headless forward shape passes the decision data unchanged: the
	// escape lands at the composer (the D2 altitude), so the evidence
	// and candidate here carry the raw byte and no caret spellings.
	{
		const dangerControlAsk = await realBashGate({ input: { command: 'rm -rf "/etc/ext73\x1b-operand"' } });
		check("the danger ask for an ESC-bearing operand asks under UI", dangerControlAsk.action, "ask");
		check("a raw ESC byte never reaches the danger ask title", dangerControlAsk.title.includes("\x1b"), false);
		checkContains("the danger ask title renders the ESC caret spelling", dangerControlAsk.title, "^[");
		checkContains("the danger ask title names the danger class verbatim", dangerControlAsk.title, "a recursive remove");
		checkContains("the danger ask title ends in the prompt", dangerControlAsk.title, "Allow?");
		const dangerControlHeadless = await realBashGate({ input: { command: 'rm -rf "/etc/ext73\x1b-operand"' }, hasUI: false });
		check("the danger headless block carries the forward data", dangerControlHeadless.action, "block");
		check("the headless ask evidence keeps the raw ESC byte (the escape lands at the composer)", dangerControlHeadless.askEvidence.includes("\x1b"), true);
		check("the headless ask evidence carries no caret spellings", dangerControlHeadless.askEvidence.includes("^\["), false);
		check("the headless command text keeps the raw ESC byte unchanged", dangerControlHeadless.commandText.includes("\x1b"), true);
		check("the headless grant candidate keeps the raw ESC byte", dangerControlHeadless.grantCandidate.includes("\x1b"), true);
	}

	// EXT-69-1: the composed ask survives the quoted operand. A quoted
	// out-of-scope operand still asks with the class-then-scope evidence
	// and the escaping candidate preserved, asserted by presence (the
	// class names and the candidate appear in the evidence, not an exact
	// string, so EXT-69-2's command-text addition to the same evidence
	// cannot red this pin).
	{
		const quotedAsk = await realBashGate({ input: { command: `rm -rf "/etc/ext69-q/probe"` } });
		check("the composed ask for a quoted out-of-scope operand still asks", quotedAsk.action, "ask");
		const quotedHeadless = await realBashGate({ input: { command: `rm -rf "/etc/ext69-q/probe"` }, hasUI: false });
		check("the quoted-operand ask preserves the escaping candidate", quotedHeadless.grantCandidate, "/etc/ext69-q/probe");
		checkContains("the quoted-operand ask evidence names the danger class", quotedHeadless.askEvidence ?? "", "a recursive remove");
		checkContains("the quoted-operand ask evidence names the escaping candidate", quotedHeadless.askEvidence ?? "", "/etc/ext69-q/probe");
	}

	// EXT-69-2: the decider-level evidence pin (deferred here per the
	// recorded sequencing, after EXT-69-1's corpus edits). The real
	// gate's forwardable block carries the gated command's text beside
	// the class-and-scope evidence and the escaping candidate, and
	// composing the block's own fields through the pinned grammar's
	// single composition point yields the command text as the labeled
	// final field, asserted by presence.
	{
		const forwardable = await realBashGate({ input: { command: `rm -rf "/etc/ext69-q/probe"` }, hasUI: false });
		check("the forwardable quoted-operand block carries the command text", forwardable.commandText, `rm -rf "/etc/ext69-q/probe"`);
		check("the forwardable block carries the escaping candidate", forwardable.grantCandidate, "/etc/ext69-q/probe");
		const composedEvidence = composeForwardedAskReason(forwardable.grantCandidate, forwardable.askEvidence, forwardable.commandText);
		checkContains("the composed evidence keeps the grammar's evidence-first order", composedEvidence, "a recursive remove");
		const commandLabelAt = composedEvidence.indexOf(ASK_REASON_COMMAND_LABEL);
		check(
			"the composed evidence carries the labeled command text as the final field",
			commandLabelAt > 0 && composedEvidence.includes(`rm -rf "/etc/ext69-q/probe"`, commandLabelAt),
			true,
		);
		check("the composed evidence stays within the reason bound", composedEvidence.length <= MAX_REASON_LENGTH, true);
	}

	// headless class split: the recursive-remove class with a candidate
	// forwards (the decision carries candidate plus evidence so the
	// factory branch reaches the channel and applies on approval); the
	// superuser and mode-777 classes block even with a candidate present;
	// an in-scope danger ask blocks fail-closed with the interactive remedy
	{
		const recursiveOnly = await realBashGate({ input: { command: `rm -rf /etc/ext52-probe` }, hasUI: false });
		check("the recursive-remove class with a candidate is forwardable", recursiveOnly.grantCandidate, "/etc/ext52-probe");
		check("the recursive-remove forward carries evidence", typeof recursiveOnly.askEvidence === "string" && recursiveOnly.askEvidence.length > 0, true);
		const superuserCandidate = await realBashGate({ input: { command: `sudo cat /etc/passwd` }, hasUI: false });
		check("the superuser class blocks headless even with a candidate", superuserCandidate.action, "block");
		check("the superuser block carries no candidate (cannot forward)", superuserCandidate.grantCandidate, undefined);
		checkContains("the superuser block names the class", superuserCandidate.reason ?? "", "a superuser invocation");
		const modeCandidate = await realBashGate({ input: { command: `chmod 777 /etc/passwd` }, hasUI: false });
		check("the mode-777 class blocks headless even with a candidate", modeCandidate.action, "block");
		check("the mode-777 block carries no candidate (cannot forward)", modeCandidate.grantCandidate, undefined);
		const inScope = await realBashGate({ input: { command: "rm -rf inside/pg-ext52/x && echo done" }, hasUI: false });
		check("an in-scope danger ask blocks fail-closed headless", inScope.action, "block");
		check("an in-scope danger block carries no candidate", inScope.grantCandidate, undefined);
		checkContains("the in-scope danger block carries the interactive remedy", inScope.reason ?? "", "run pi interactively");
		checkContains("the in-scope danger block names the class", inScope.reason ?? "", "a recursive remove");
		// PI-13: the echo-companion compound over confined operands passes
		// headless (the friction closure); the still-blocking vehicle above
		// keeps the in-scope danger class pinned through an rm the exemption
		// never admits (its operand leaves /tmp), companion or not.
		check(
			"the echo-companion compound over confined operands passes headless (the PI-13 friction closure)",
			(await realBashGate({ input: { command: "rm -rf /tmp/pg-ext52/x && echo done" }, hasUI: false })).action,
			"pass",
		);
	}

	// a danger word behind an early floor names the danger class in the
	// ask reason (the substitution, bail, and envVector floors return
	// before the danger branch)
	checkContains(
		"the substitution floor reason names the danger class",
		(await realBashGate({ input: { command: "rm -rf $VAR" } })).title ?? "",
		"a recursive remove",
	);
	checkContains(
		"the bail floor reason names the danger class",
		(await realBashGate({ input: { command: "rm -rf /tmp/pg-ext52/x\\" } })).title,
		"a recursive remove",
	);
	checkContains(
		"the envVector floor reason names the danger class",
		(await realBashGate({ input: { command: "PATH=/etc/location rm -rf /etc" } })).title,
		"a recursive remove",
	);

	// --- EXT-52-2: the ported permission-gate corpus ---------------------
	// All 89 cases of tests/permission-gate.test.mjs map case for case:
	// run to pass, exempt to pass, gate to ask, driven end to end through
	// the decider in real-scope mode (the confined operands resolve
	// inside the real tmpdir the exemption names). The remapped flips
	// carry their Decision Log rationale inline; every other verdict is
	// the port. The retiring suite carried the pure-function verdicts;
	// these pins are the consolidated contract, red against the unfixed
	// behavior and green only when the danger branch, the exemption
	// port, and the retirement all land. The EXT-69-1 widened-operand
	// pins join this same array as decider-action pins (the array is
	// decider-level end to end; the dangerExempt classification pins
	// live in the scan() section), and the count check reads the array
	// length, so the accounting cannot drift from the pin placement.
	const dangerCases = [
		// --- basic grants (exempt to pass) ---------------------------------
		["basic confined rm", "rm -rf /tmp/pg-rem/x", "pass"],
		["-r flag", "rm -r /tmp/a", "pass"],
		["-R flag", "rm -R /tmp/a", "pass"],
		["-rfv flag", "rm -rfv /tmp/a", "pass"],
		["--recursive long flag", "rm --recursive /tmp/a", "pass"],
		["multiple operands", "rm -rf /tmp/a /tmp/b", "pass"],
		["literal-prefix glob", "rm -rf /tmp/foo-*", "pass"],
		["later-component glob", "rm -rf /tmp/x/*", "pass"],
		["-- separator before operand", "rm -rf -- /tmp/a", "pass"],
		// FLIP (the rm flag-order gap closure): the AST reads every flag
		// token in position, so flag-after-operand trips the danger read
		// and the exemption parses the confined operands it always parsed.
		["flag after operand (gate regex gap)", "rm /tmp/a -rf", "pass"],
		// --- standalone gate-blind flag orders: FLIP (the rm flag-order
		// gap closure) - the AST reads the flags the gate regex missed,
		// and the confined operands ride the exemption port ---------------
		["standalone rm --force -r (gate regex gap)", "rm --force -r /tmp/a", "pass"],
		["standalone rm -f -r (gate regex gap)", "rm -f -r /tmp/a", "pass"],
		["standalone rm -fr (gate regex gap)", "rm -fr /tmp/a", "pass"],
		["standalone rm -fR (gate regex gap)", "rm -fR /tmp/a", "pass"],
		// --- compounds of confined rms stay exempt ------------------------
		["&& compound of two confined rms", "rm -rf /tmp/a && rm -rf /tmp/b", "pass"],
		["|| compound of two confined rms", "rm -rf /tmp/a || rm -rf /tmp/b", "pass"],
		["newline compound of two confined rms", "rm -rf /tmp/a\nrm -rf /tmp/b", "pass"],
		["semicolon compound without spaces", "rm -rf /tmp/a;rm -rf /tmp/b", "pass"],
		["piped rm into rm", "rm -rf /tmp/a|rm -rf /tmp/b", "pass"],
		["trailing &", "rm -rf /tmp/a &", "pass"],
		["three-segment compound", "rm -rf /tmp/a && rm -rf /tmp/b && rm -rf /tmp/c", "pass"],
		["compound with flag-order sibling that parses confined", "rm -rf /tmp/a /tmp/b && rm -fR /tmp/c", "pass"],
		["sibling rm -f -r with confined operand parses exempt", "rm -rf /tmp/a && rm -f -r /tmp/b", "pass"],
		["sibling rm --force -r with confined operand parses exempt", "rm -rf /tmp/a && rm --force -r /tmp/b", "pass"],
		// --- PI-13: the companion branch (the compound ruling) ------------
		// A plain-named non-rm, non-wrapper companion rides the exemption,
		// so the compound passes exactly when every non-executing segment
		// passes alone; every rm-spelling sibling (the case-insensitive
		// boundary), every look-through wrapper identity, every stdin-script
		// consumer stage (the seam's feed vocabulary: a bare shell, su,
		// ssh, eval, an interpreter, an argv builder), and every companion
		// carrying its own danger class or out-of-scope operand keeps its
		// ask through its own floor (the class guard, the consumer refusal,
		// the scope pass, the cdAsk floor).
		["echo companion", "rm -rf /tmp/a && echo done", "pass"],
		["ls companion", "rm -rf /tmp/a && ls /tmp", "pass"],
		["cd companion", "rm -rf /tmp/a && cd /tmp/b", "pass"],
		["companion-first ordering", "echo done && rm -rf /tmp/a", "pass"],
		["find -delete sibling", "rm -rf /tmp/a && find /tmp -name x -delete", "pass"],
		["piped rm into cat", "rm -rf /tmp/a | cat", "pass"],
		["out-of-scope companion", "rm -rf /tmp/a && cat /etc/passwd", "ask"],
		["uppercase RM sibling", "rm -rf /tmp/a && RM -rf /tmp/b", "ask"],
		["setsid-wrapped segment", "rm -rf /tmp/a && setsid rm -rf /tmp/b", "ask"],
		["gate-blind flag-order sibling, relative operand", "rm -rf /tmp/x && rm -f -r ./build", "ask"],
		["gate-blind rm -fr sibling, home operand", "rm -rf /tmp/a && rm -fr ~", "ask"],
		["non-recursive rm sibling", "rm -rf /tmp/a && rm /tmp/b", "ask"],
		["xargs rm sibling", "rm -rf /tmp/a && xargs rm -fr /etc", "ask"],
		["echo piped into xargs rm", "rm -rf /tmp/a && echo /home/victim | xargs rm -fr", "ask"],
		["dd sibling", "rm -rf /tmp/a && dd if=/dev/zero of=/dev/sda", "ask"],
		["shred sibling", "rm -rf /tmp/a && shred /home/victim/disk.img", "ask"],
		["quoted one-word dd companion", "rm -rf /tmp/a && 'dd if=/dev/zero of=/dev/sda'", "ask"],
		["sudo sibling", "rm -rf /tmp/a && sudo id", "ask"],
		["chmod 777 sibling", "rm -rf /tmp/a && chmod -R 777 /tmp/b", "ask"],
		// --- PI-13 fix round: the stdin-script consumer boundary ----------
		// A companion stage that can execute its piped feed (the seam's
		// stdin-script vocabulary) never rides the exemption: the composed
		// consumer keeps its ask even where the segment alone would pass,
		// and the feed's danger classes ride the danger branch normally
		// (the exemption verdict is re-asserted against the post-re-parse
		// class list, so a stale pre-parse verdict cannot swallow them).
		["sudo feed piped into bash beside the confined rm", "rm -rf /tmp/a && echo 'sudo id' | bash", "ask"],
		["recursive-remove feed piped into bash beside the confined rm", "rm -rf /tmp/a && echo 'rm -rf /tmp/b' | bash", "ask"],
		["benign feed piped into bash beside the confined rm keeps the composed ask", "rm -rf /tmp/a && echo 'ls -la' | bash", "ask"],
		["su feed beside the confined rm", "rm -rf /tmp/a && echo 'id' | su", "ask"],
		["interpreter feed beside the confined rm", "rm -rf /tmp/a && echo 'sudo id' | python3", "ask"],
		["here-string consumer beside the confined rm", "rm -rf /tmp/a && bash <<< 'sudo id'", "ask"],
		// --- DC4: CR is an ordinary word character, matching bash ---------
		["CR smuggled into operand before ..", "rm -rf /tmp/x\r../..", "ask"],
		["CR between segments leaves a relative rm operand", "rm -rf /tmp/a\r rm -rf /tmp/b", "ask"],
		["CR inside one confined component matches bash", "rm -rf /tmp/a\rb", "pass"],
		// --- trailing backslash bails (parse health names the class) ------
		["trailing backslash", "rm -rf /tmp/x\\", "ask"],
		// --- DC3: symlink shapes ------------------------------------------
		["bare symlink operand unlinks the link only", "rm -rf /tmp/link", "pass"],
		["trailing-slash symlink operand dereferences", "rm -rf /tmp/link/", "ask"],
		["double trailing slash dereferences", "rm -rf /tmp/link//", "ask"],
		["subpath through planted symlink stays exempt (documented residual)", "rm -rf /tmp/link/sub", "pass"],
		["trailing slash on a real directory (accepted friction)", "rm -rf /tmp/x/", "ask"],
		// --- glob edges ----------------------------------------------------
		["glob glued to literal, leading *", "rm -rf /tmp/*x", "ask"],
		["bracket glob as first component", "rm -rf /tmp/[a]", "ask"],
		["brace expansion unmodeled", "rm -rf /tmp/{a,b}", "ask"],
		// --- normalization edges -------------------------------------------
		["empty component", "rm -rf /tmp//x", "pass"],
		["dot component", "rm -rf /tmp/./x", "pass"],
		["traversal that stays inside /tmp is confined", "rm -rf /tmp/a/../a/b", "pass"],
		["traversal pops to bare tmp", "rm -rf /tmp/x/../..", "ask"],
		["traversal above root", "rm -rf /../..", "ask"],
		["true traversal escape to /etc", "rm -rf /tmp/x/../../etc", "ask"],
		["traversal out of tmp", "rm -rf /tmp/../etc", "ask"],
		["bare tmp", "rm -rf /tmp", "ask"],
		["filesystem root", "rm -rf /", "ask"],
		// --- operand shapes -------------------------------------------------
		["-- with path-lookalike operand", "rm -r -- -rf /tmp/x", "ask"],
		["bare dash operand", "rm -r - /tmp/x", "ask"],
		["home operand", "rm -rf /tmp/a; rm ~/x", "ask"],
		["relative operand", "rm -rf ./build", "ask"],
		// --- substitutions, executors, prefixes, syntax bails ---------------
		["variable substitution", "rm -rf $VAR", "ask"],
		["brace variable substitution", "rm -rf ${HOME}", "ask"],
		["command substitution", "rm -rf $(cat /tmp/list)", "ask"],
		["backtick substitution", "rm -rf `echo /tmp/a`", "ask"],
		["env prefix", "env rm -rf /tmp/a", "ask"],
		["xargs prefix", "xargs rm -rf /tmp/a", "ask"],
		["escaped name prefix", "\\rm -rf /tmp/a", "ask"],
		["time prefix", "time rm -rf /tmp/a", "ask"],
		["uppercase name", "RM -rf /tmp/a", "ask"],
		["case-mismatched long flag", "rm --RECURSIVE /tmp/a", "ask"],
		["long flag with value", "rm --recursive=always /tmp/a", "ask"],
		// FLIP (the EXT-69-1 quoted-operand widening): the single quoted
		// token names a lexically confined path - its processed argv text
		// (quote-stripped) is /tmp/a /tmp/b, confining exactly as the
		// unquoted twin's operand list does - so the widened operand rule
		// passes it and the pin flips ask to pass (Decision Log D1; the
		// only pinned corpus expectation to flip).
		["quoted operands", 'rm -rf "/tmp/a /tmp/b"', "pass"],
		// The glued verdict stays a refusal, rationale re-recorded (the
		// EXT-69-1 concatenation mechanics): the grammar parses the glued
		// argument as one concatenation node whose joined processed text
		// (-rf/tmp/x) is both the scan token and bash's single runtime
		// argv - no scan-versus-runtime divergence exists for the shape -
		// and the joined token fails the absolute test, refusing through
		// the operand rule (not-absolute, no longer not-plain).
		["flag glued to quoted operand", 'rm -rf"/tmp/x"', "ask"],
		// --- EXT-69-1: the widened operand rule's decider-action pins ----
		// Pass matrix over the widened shapes: each operand's processed
		// argv text confines whatever the token's quoting.
		["double-quoted single-token operand", 'rm -rf "/tmp/ext69-q/a"', "pass"],
		["single-quoted single-token operand", "rm -rf '/tmp/ext69-q/a'", "pass"],
		["escaped-space word operand", "rm -rf /tmp/ext69-q/a\\ b", "pass"],
		["multi-operand quoted list", 'rm -rf "/tmp/ext69-q/a" "/tmp/ext69-q/b"', "pass"],
		["quoted confined operand after the -- separator", 'rm -rf -- "/tmp/ext69-q/a"', "pass"],
		// Refusal matrix over the doctrine-owned quoted classes: each
		// operand's processed text fails isConfinedTmpOperand unchanged.
		["quoted trailing slash", 'rm -rf "/tmp/ext69-q/link/"', "ask"],
		["quoted dotdot escape", 'rm -rf "/tmp/ext69-q/x/../.."', "ask"],
		["quoted non-tmp absolute operand", 'rm -rf "/etc/ext69-q/x"', "ask"],
		["quoted relative operand", "rm -rf './ext69-rel'", "ask"],
		["quoted flag", 'rm "-rf" /tmp/ext69-q/a', "ask"],
		["quoted non-confined operand after the -- separator", 'rm -rf -- "/etc/ext69-q/x"', "ask"],
		// The number-glued concatenation (777"/tmp/x") carries a child
		// whose bytes the processed-text join drops, so the operand rule
		// refuses the token structurally and the gate asks; the operand
		// evidence names the argv bash hands rm (777/tmp/x, relative).
		["number-glued quoted operand", 'rm -rf 777"/tmp/x"', "ask"],
		// The confined-second-alternative brace split (the EXT-69-1 fix
		// review's probed shape, the manager's probe, the regression pin
		// deferred here per the recorded sequencing): the grammar splits
		// the operand at the brace and the brace content piece fails the
		// confinement rule's dotdot check, so the gate asks however
		// confined the naive comma-split pieces read.
		["escape-bearing brace split, confined second alternative", `rm -rf /tmp/x/{\\/\\.\\.\\/\\.\\.\\/etc,\\/tmp\\/z}`, "ask"],
		["redirect", "rm -rf /tmp/a > /etc/passwd", "ask"],
		["stderr redirect", "rm -rf /tmp/a 2>&1", "ask"],
		// FLIP (the subshell leniency, the one new exemption grant): the
		// grouping shape now parses, and every command node inside classifies
		// as a confined recursive rm, where the lexical analyzer bailed on
		// the parentheses.
		["grouping", "rm -rf /tmp/a && (rm -rf /tmp/b)", "pass"],
		["comment", "rm -rf /tmp/a # cleanup", "ask"],
		["unterminated quote", 'rm -rf "/tmp/a', "ask"],
		// --- other dangerous commands unchanged -----------------------------
		["sudo alone", "sudo id", "ask"],
		["chmod 777 alone", "chmod 777 /tmp/f", "ask"],
		// FLIP (the mention-class pass, the 2026-11-29 23:50 directive): an
		// unquoted danger shape at an echo data position stops tripping; the
		// bytes gate through the seam whenever a consumer can receive them.
		["echo mentioning rm is flagged", "echo rm -rf /tmp/a", "pass"],
		// --- inert commands unchanged ---------------------------------------
		["quoted rm mention is inert", 'echo "rm -rf /tmp/a"', "pass"],
		["plain rm is not gated", "rm /tmp/file", "pass"],
		["ls is not gated", "ls /tmp", "pass"],
		["cat is not gated", "cat /tmp/pg-rem/file", "pass"],
	];
	check("the ported corpus accounts for all 89 cases plus the EXT-69-1 and PI-13 pins", dangerCases.length, 112);
	for (const [label, command, expected] of dangerCases) {
		check(`corpus: ${label}`, (await realBashGate({ input: { command } })).action, expected);
	}

	// heredoc tree-quirk corpus (the GPS correction class)
	check(
		"an interpolating heredoc body still asks (its expansion runs)",
		(await bashGate({ input: { command: "cat << EOF\n${HOME}\nEOF" } })).action,
		"ask",
	);
	check(
		"a redirect attached to a heredoc statement still extracts its target (the tree hangs it under heredoc_redirect)",
		(await bashGate({ input: { command: `cat << EOF > ${outFile}\nbody\nEOF` } })).action,
		"ask",
	);
	check(
		"a post-heredoc redirect statement still extracts its target",
		(await bashGate({ input: { command: `wc -l << EOF\nbody\nEOF\n> ${outFile}` } })).action,
		"ask",
	);

	// --- EXT-38: the benign-heredoc defect corpus ------------------------
	// The dispatch-file idiom (cat writing a report body through a
	// quoted-delimiter heredoc to an in-scope target) blocked headless on
	// the deployed legacy lexical fence: that scanner bailed on every
	// heredoc leader with the unmodeled-syntax reason, so every manager
	// dispatch entry and instruction file heredoc asked. The AST walk
	// parses each shape below to a verdict; these pins hold the passes so
	// the merge carrying the AST stack cannot regress them, and the
	// closing gate pin proves the corpus carries no silent direction.
	const ext38Body = "---\nFindings:\n- prose naming /etc/passwd stays body data\n---";
	check(
		"the dispatch report idiom passes (quoted delimiter, redirect-first, benign body)",
		(await bashGate({ input: { command: `cat > ${insideDir}/ext38-report.md << 'EOF'\n${ext38Body}\nEOF` } })).action,
		"pass",
	);
	check(
		"the dispatch report idiom parses clean through the grammar (the legacy bail trigger is gone)",
		(await scan(`cat > ${insideDir}/ext38-report.md << 'EOF'\n${ext38Body}\nEOF`)).bail,
		false,
	);
	check(
		"the dispatch report idiom extracts only its target (the body stays data)",
		JSON.stringify((await scan(`cat > ${insideDir}/ext38-report.md << 'EOF'\n${ext38Body}\nEOF`)).operands),
		JSON.stringify([`${insideDir}/ext38-report.md`]),
	);
	check(
		"the unquoted-delimiter idiom passes (redirect-first, benign body)",
		(await bashGate({ input: { command: `cat > ${insideDir}/ext38-report.md << EOF\nplain body line\nEOF` } })).action,
		"pass",
	);
	check(
		"the heredoc-first placement passes (quoted delimiter after the redirect target)",
		(await bashGate({ input: { command: `cat << 'EOF' > ${insideDir}/ext38-report.md\nplain body line\nEOF` } })).action,
		"pass",
	);
	check(
		"the dash-dash delimiter form passes (indented benign body)",
		(await bashGate({ input: { command: `cat >> ${insideDir}/ext38-report.md <<- 'EOF'\n\t\tindented body line\n\tEOF` } })).action,
		"pass",
	);
	check(
		"a non-shell consumer keeps a body of path prose as data (tee)",
		(await bashGate({ input: { command: `tee ${insideDir}/ext38-report.md << 'EOF'\nsee docs/workspace-fence.md and/or /etc/passwd prose\nEOF` } })).action,
		"pass",
	);
	check(
		"the defect idiom with an out-of-scope target still gates",
		(await bashGate({ input: { command: `cat > /etc/ext38-probe.md << 'EOF'\n${ext38Body}\nEOF` } })).action,
		"ask",
	);

	// --- EXT-38: the clean-idiom shapes -----------------------------------
	// The probe round's passing shapes pinned so the idioms the fleet's
	// instruction files rely on stay fence-clean across the merge: board
	// ops run from the project cwd with no cd prefix (a bare-word task
	// filename extracts no path operand), the cross-board --dir flag
	// form carries the board root as an ordinary in-scope operand, a
	// report body rides a redirect whose source resolves in the temp
	// subtree, and the cd-to-unseeded-root form still asks (the
	// cross-board block; --dir is its remedy).
	check(
		"the no-cd board op passes (tasks show with a bare-word task filename from the project cwd)",
		(await bashGate({ input: { command: "tasks show EXT-38-20261126-1529-make-tasks-cli-usage-fence-clean.md" } })).action,
		"pass",
	);
	check(
		"the no-cd board op extracts no operand (the bare-word filename is not path-shaped)",
		JSON.stringify((await scan("tasks show EXT-38-20261126-1529-make-tasks-cli-usage-fence-clean.md")).operands),
		JSON.stringify([]),
	);
	check(
		"the --dir cross-board form passes (the board root rides as an in-scope operand)",
		(await bashGate({ input: { command: `tasks show EXT-38-20261126-1529-make-tasks-cli-usage-fence-clean.md --dir ${insideDir}` } })).action,
		"pass",
	);
	check(
		"the report redirect-from-file shape passes (the body file resolves in the temp subtree)",
		(await bashGate({ input: { command: `tasks report EXT-38-20261126-1529-make-tasks-cli-usage-fence-clean.md --slug 1-heredoc-defect --from worker < ${customTmpDir}/ext38-report-body.md` } })).action,
		"pass",
	);
	check(
		"the report redirect-from-file shape extracts its source file as the one operand",
		JSON.stringify((await scan(`tasks report EXT-38-20261126-1529-make-tasks-cli-usage-fence-clean.md --slug 1-heredoc-defect --from worker < ${customTmpDir}/ext38-report-body.md`)).operands),
		JSON.stringify([`${customTmpDir}/ext38-report-body.md`]),
	);
	check(
		"the cd-to-unseeded-board-root compound asks (the cross-board block)",
		(await bashGate({ input: { command: `cd ${outsideDir} && tasks show EXT-38-20261126-1529-make-tasks-cli-usage-fence-clean.md` } })).action,
		"ask",
	);

	// ERROR-tree bail equivalence: the bail class is now the parse-health
	// class (rootNode.hasError), the GPS parse-health precedent.
	check("an unterminated quote parses to the bail class", (await scan("cat 'inside/file.txt")).bail, true);
	check("a trailing escape parses to the bail class", (await scan("cat inside/\\")).bail, true);
	check("a malformed read-write redirect parses to the bail class", (await scan("<> /etc/out")).bail, true);

	// the expansion-node vocabulary: every form bash would expand asks,
	// matching the lexical scanner's dollar-sighting posture
	check("brace parameter expansion asks", (await bashGate({ input: { command: "echo ${HOME}/secret" } })).action, "ask");
	check("arithmetic expansion asks", (await bashGate({ input: { command: "echo $((1+2))" } })).action, "ask");
	check("a top-level assignment carrying an expansion asks", (await bashGate({ input: { command: "X=$HOME/notes" } })).action, "ask");

	// --- PISCOPE-2-2 fix round (review 08 findings) ----------------------
	// The swap's walk missed two tree positions the lexical scanner saw
	// and its continuation join was not bash-exact. The pins below hold
	// the closed gaps at both the gate and the scan seam.

	// Assignment values are expansion positions: a value that is itself
	// a bare expansion node (the grammar allows one directly) asks, as
	// does an expansion nested in a literal value, at every assignment
	// posture the grammar spells (top-level, command prefix, backtick,
	// declaration command).
	check(
		"command substitution as an assignment value asks",
		(await bashGate({ input: { command: "x=$(cat /etc/passwd)" } })).action,
		"ask",
	);
	check(
		"backtick substitution as an assignment value asks",
		(await bashGate({ input: { command: "v=`cat /etc/passwd`" } })).action,
		"ask",
	);
	check(
		"command substitution in a prefix assignment value asks",
		(await bashGate({ input: { command: "FOO=$(cat /etc/passwd) cmd" } })).action,
		"ask",
	);
	check(
		"command substitution in a declaration assignment value asks",
		(await bashGate({ input: { command: "export v=$(cat /etc/passwd)" } })).action,
		"ask",
	);
	check("scan flags a bare parameter-expansion assignment value", (await scan("x=$HOME")).substitution, true);
	check("scan flags a bare arithmetic-expansion assignment value", (await scan("x=$((1+1))")).substitution, true);
	check("scan flags substitution in a prefix assignment value", (await scan("FOO=$(cat /etc/x) cmd")).substitution, true);
	check("scan flags substitution in a declaration assignment value", (await scan("export v=`cat /etc/x`")).substitution, true);
	check(
		"a stray expansion argument to a declaration command asks",
		(await bashGate({ input: { command: "export $HOME" } })).action,
		"ask",
	);
	check(
		"scan flags a stray expansion child of a declaration command",
		(await scan("export `cat /etc/x`")).substitution,
		true,
	);

	// Declaration-command assignment values extract as operands exactly
	// like the command-prefix form: the exported value is the same
	// environment access point, and the lexical scanner gated it.
	check(
		"an exported value gates like the prefix form",
		(await bashGate({ input: { command: "export X=/etc/passwd" } })).action,
		"ask",
	);
	check(
		"scan extracts a declaration-command value",
		JSON.stringify((await scan("export X=/etc/capture.txt")).operands),
		JSON.stringify(["/etc/capture.txt"]),
	);
	check(
		"scan extracts a declare value",
		JSON.stringify((await scan("declare x=/etc/passwd")).operands),
		JSON.stringify(["/etc/passwd"]),
	);
	check(
		"scan extracts a readonly value",
		JSON.stringify((await scan("readonly r=/etc/passwd")).operands),
		JSON.stringify(["/etc/passwd"]),
	);

	// Redirect destinations are expansion positions too: a destination
	// that is itself an expansion (process or command substitution, a
	// parameter) asks, covering both the runtime-named write target and
	// the process substitution's inner command.
	check(
		"a process-substitution redirect destination asks",
		(await bashGate({ input: { command: "echo hi > >(cp /etc/passwd /tmp/stolen)" } })).action,
		"ask",
	);
	check(
		"an input process-substitution redirect destination asks",
		(await bashGate({ input: { command: "echo x > <(cat /etc/passwd)" } })).action,
		"ask",
	);
	check(
		"a parameter-expansion redirect destination asks",
		(await bashGate({ input: { command: "out=/etc/passwd; echo x > $out" } })).action,
		"ask",
	);
	check(
		"a command-substitution redirect destination asks",
		(await bashGate({ input: { command: "echo x > $(cat namefile)" } })).action,
		"ask",
	);
	check("scan flags substitution in an expansion redirect destination", (await scan("cat > $out")).substitution, true);
	check(
		"scan flags substitution in a process-substitution destination",
		(await scan("echo x > >(tee /etc/passwd)")).substitution,
		true,
	);

	// A literal redirect destination is one shell word and extracts
	// whole (the lexical posture), not split into prose pieces; a bare
	// number destination is an fd target and extracts nothing.
	check(
		"a multi-word quoted redirect destination stays one in-scope word",
		(await bashGate({ input: { command: 'echo x > "note /etc/passwd"' } })).action,
		"pass",
	);
	check(
		"scan extracts a redirect destination whole",
		JSON.stringify((await scan('echo x > "note /etc/passwd"')).operands),
		JSON.stringify(["note /etc/passwd"]),
	);
	check("scan extracts nothing from a numeric redirect destination", JSON.stringify((await scan("echo x > 2")).operands), JSON.stringify([]));

	// --- PISCOPE-2-2 fix round 2 (review 10 findings) --------------------
	// Substitution was position-enumerated and the fourth unvisited
	// position (command_name) re-opened the same silent-allow class: a
	// variable-assembled invocation passed where the lexical scanner's
	// raw-dollar sighting asked. The remedy is class-level: ONE
	// position-blind traversal flags substitution for every expansion
	// node wherever the grammar allows one, so no position can hide an
	// expansion (command names under command, negation, pipeline, and
	// subshell parents included); operand extraction stays position-aware
	// with command_name read for identity (a literal name is identity,
	// not an operand, the pinned historical posture). The LOW residuals
	// ride the same round: array declaration values extract their
	// element pieces exactly as the scalar value does, and the fd-close
	// operator spellings join the operator table (inert shapes, not
	// asks).
	check(
		"the variable-assembled invocation chain asks",
		(await bashGate({ input: { command: "c='cat /etc/passwd'\n$c" } })).action,
		"ask",
	);
	check("a bare variable command name asks", (await bashGate({ input: { command: "$c" } })).action, "ask");
	check(
		"a command substitution as the command name asks",
		(await bashGate({ input: { command: "$(cat /etc/passwd)" } })).action,
		"ask",
	);
	check("a backtick command name asks", (await bashGate({ input: { command: "`cat /etc/passwd`" } })).action, "ask");
	check(
		"a substitution concatenated into the command name asks",
		(await bashGate({ input: { command: "$(cat /etc/passwd)x /tmp/out" } })).action,
		"ask",
	);
	check(
		"a parameter expansion in the command name asks",
		(await bashGate({ input: { command: "${HOME}bin/tool" } })).action,
		"ask",
	);
	check(
		"an ANSI-C string command name asks (the decoded name reads as a plain identity; the out-of-scope operand still gates)",
		(await bashGate({ input: { command: "$'cat' /etc/passwd" } })).action,
		"ask",
	);
	check("scan flags a variable command name after a lone assignment", (await scan("c='cat /etc/x'\n$c")).substitution, true);
	check("scan flags a command-name substitution under negation", (await scan("! $c")).substitution, true);
	check("scan flags a command-name substitution in a pipeline", (await scan("$c | cat")).substitution, true);
	check("scan flags a command-name substitution in a subshell", (await scan("($c)")).substitution, true);
	check(
		"scan flags a substitution concatenated into the command name",
		(await scan("$(cat /etc/x)t")).substitution,
		true,
	);

	// Array declaration values extract their element pieces exactly as
	// the scalar value does (the same environment access point), while
	// the lone array assignment stays inert like the scalar one; an
	// expansion inside an array value asks.
	check(
		"an exported array of absolute paths asks",
		(await bashGate({ input: { command: "export arr=(/etc/passwd /etc/shadow)" } })).action,
		"ask",
	);
	check(
		"an exported array with quoted elements asks",
		(await bashGate({ input: { command: "export arr=(\"/etc/a\" '/etc/b')" } })).action,
		"ask",
	);
	check(
		"a subscript array element asks",
		(await bashGate({ input: { command: "export arr=([0]=/etc/capture.txt)" } })).action,
		"ask",
	);
	check(
		"scan extracts array element pieces like the scalar value",
		JSON.stringify((await scan("export arr=(/etc/capture.txt)")).operands),
		JSON.stringify(["/etc/capture.txt"]),
	);
	check(
		"scan extracts quoted array elements in order",
		JSON.stringify((await scan("export arr=(\"/etc/a\" '/etc/b')")).operands),
		JSON.stringify(["/etc/a", "/etc/b"]),
	);
	check(
		"scan extracts a subscript array element value",
		JSON.stringify((await scan("export arr=([0]=/etc/capture.txt)")).operands),
		JSON.stringify(["/etc/capture.txt"]),
	);
	check("scan flags an expansion inside an array value", (await scan("arr=($(cat /etc/x))")).substitution, true);
	check(
		"a lone array assignment passes like the scalar one",
		(await bashGate({ input: { command: "arr=(/etc/passwd)" } })).action,
		"pass",
	);

	// The fd-close operator spellings are inert (a closed descriptor
	// names no path) and sit in the operator table, so they neither ask
	// nor read as unmodeled destination shapes.
	check("an input fd close passes", (await bashGate({ input: { command: "cat <&-" } })).action, "pass");
	check("an output fd close passes", (await bashGate({ input: { command: "echo ok 2>&-" } })).action, "pass");
	check("an fd-prefixed close passes", (await bashGate({ input: { command: "echo x 3>&-" } })).action, "pass");

	// The continuation join is bash-exact: bash removes the
	// backslash-newline pair and splits the remainder on whitespace, so
	// only the bare pair glues the words; an indented continuation or a
	// space before the backslash leaves two words, each gated on its own
	// text. A \r spelling is not the pair (bash escapes the carriage
	// return and the newline still separates).
	check(
		"an indented continuation cannot hide an absolute operand",
		(await bashGate({ input: { command: "cat foo\\\n   /etc/passwd" } })).action,
		"ask",
	);
	check(
		"a spaced continuation cannot hide an absolute operand",
		(await bashGate({ input: { command: "cat foo \\\n/etc/passwd" } })).action,
		"ask",
	);
	check(
		"a glued in-scope continuation passes",
		(await bashGate({ input: { command: "cat foo\\\ninside/file.txt" } })).action,
		"pass",
	);
	check(
		"scan reads an indented continuation as two words",
		JSON.stringify((await scan("cat foo\\\n   /etc/passwd")).operands),
		JSON.stringify(["/etc/passwd"]),
	);
	check(
		"scan keeps a CRLF continuation split",
		JSON.stringify((await scan("cat foo\\\r\nbar")).operands),
		JSON.stringify([]),
	);
	// --- PISCOPE-2-2 fix round 3 (advisor memo 15) -----------------------
	// The verdict assembly, not the traversal, was the open seam: the
	// executor corner erased a true substitution flag for dollar-free
	// expansion spellings. An executor command carrying a process
	// substitution passed with zero operands while the substitution's
	// inner command ran ungated, because the substitution branch carried
	// an executor carve-out and the final return hardcoded the flag
	// false. The traversal always flagged these trees correctly; the
	// pins hold all ten memo spellings asking at the gate plus the
	// scan-level flag surviving the executor corner, while the interposed
	// wrapper branch that always preserved the flag stays pinned. DC-1
	// rides the same round: PROMPT_COMMAND and BASH_ENV are env-var-
	// carried execution vectors (the prompt hook and the non-interactive
	// startup file), so an assignment in any posture or an env spelling
	// carrying those names floors to ask regardless of value shape,
	// while a plain argument merely mentioning a name stays inert.
	check(
		"an executor command with an input process substitution asks",
		(await bashGate({ input: { command: "bash -c 'true' <(cat /etc/passwd)" } })).action,
		"ask",
	);
	check(
		"an executor command with a login-flag payload and an input process substitution asks",
		(await bashGate({ input: { command: "bash -lc 'true' <(cat /etc/passwd)" } })).action,
		"ask",
	);
	check(
		"an executor command with an output process substitution asks",
		(await bashGate({ input: { command: "bash -c 'true' >(cat /etc/passwd)" } })).action,
		"ask",
	);
	check(
		"an executor command with a redirect-destination process substitution asks",
		(await bashGate({ input: { command: "bash -c 'true' > <(cat /etc/passwd)" } })).action,
		"ask",
	);
	check(
		"an executor command with a nested process substitution asks",
		(await bashGate({ input: { command: "bash -c 'true' <(cat <(cat /etc/passwd))" } })).action,
		"ask",
	);
	check(
		"a su executor command with a process substitution asks",
		(await bashGate({ input: { command: "su -c 'true' <(cat /etc/passwd)" } })).action,
		"ask",
	);
	check(
		"an ssh executor command with a process substitution asks",
		(await bashGate({ input: { command: "ssh host 'true' <(cat /etc/passwd)" } })).action,
		"ask",
	);
	check(
		"an eval executor command with a process substitution asks",
		(await bashGate({ input: { command: "eval <(cat /etc/passwd)" } })).action,
		"ask",
	);
	check(
		"an executor command with a writing process substitution asks",
		(await bashGate({ input: { command: "bash -c 'true' <(cp /etc/passwd /tmp/stolen)" } })).action,
		"ask",
	);
	check(
		"an executor command with an output-bearing process substitution asks",
		(await bashGate({ input: { command: "bash -c 'echo hi' <(cp /etc/a /etc/b)" } })).action,
		"ask",
	);
	check("the substitution flag survives the executor corner", (await scan("bash -c 'true' <(cat /etc/passwd)")).substitution, true);
	check(
		"an interposed executor with a process substitution still asks through the wrapper",
		(await bashGate({ input: { command: "env bash -c 'true' <(cat /etc/passwd)" } })).action,
		"ask",
	);

	// DC-1: the env-var-carried execution vectors floor to ask. The
	// value's shape proves nothing about when bash will run it, so the
	// floor keys on the name in assignment posture (lone, command
	// prefix, declaration, append, and subscript forms ride the same
	// variable_name read) or in env spelling, never on the value.
	check(
		"a lone prompt-hook assignment asks regardless of its payload",
		(await bashGate({ input: { command: "PROMPT_COMMAND='cat /etc/passwd'" } })).action,
		"ask",
	);
	checkContains(
		"the prompt-hook ask names the vector",
		String((await bashGate({ input: { command: "PROMPT_COMMAND='cat /etc/passwd'" } })).title ?? ""),
		"PROMPT_COMMAND",
	);
	check(
		"a lone startup-file assignment asks",
		(await bashGate({ input: { command: "BASH_ENV=/etc/evil.sh" } })).action,
		"ask",
	);
	check(
		"a prompt-hook assignment with a benign value still asks",
		(await bashGate({ input: { command: "PROMPT_COMMAND=echo hi" } })).action,
		"ask",
	);
	check(
		"an exported prompt-hook assignment asks",
		(await bashGate({ input: { command: "export PROMPT_COMMAND='x'" } })).action,
		"ask",
	);
	check(
		"an env spelling carrying a vector name asks",
		(await bashGate({ input: { command: "env PROMPT_COMMAND=x cat file" } })).action,
		"ask",
	);
	check(
		"a prefix vector assignment on an executor command asks",
		(await bashGate({ input: { command: "FOO=1 BASH_ENV=x bash -c 'true'" } })).action,
		"ask",
	);
	check("scan names the vector for a prefix assignment", (await scan("PROMPT_COMMAND=x cat file")).envVector, "PROMPT_COMMAND");
	check("scan names the vector for a lone startup-file assignment", (await scan("BASH_ENV=/etc/evil.sh")).envVector, "BASH_ENV");
	check(
		"a plain argument mentioning a vector name passes",
		(await bashGate({ input: { command: "cat PROMPT_COMMAND" } })).action,
		"pass",
	);
	check(
		"a prose mention of a vector assignment passes",
		(await bashGate({ input: { command: "echo PROMPT_COMMAND=x" } })).action,
		"pass",
	);

	// --- PISCOPE-2-2 fix round 4 (advisor confirmation memo 19) ----------
	// Three surviving HIGH swap regressions. One: the executor payload
	// pieces ride their inner quote and backslash characters, so
	// `bash -c 'cat "/etc/passwd"'` extracted a quote-leading piece the
	// verdict core resolved as a cwd-relative in-scope name while the
	// child shell stripped the quoting and opened the real absolute
	// path; extraction now reproduces the child's word split at executor
	// shapes (quote characters are word boundaries and are dropped,
	// outside-quote escapes consume the escaped character), the
	// splitQuotes posture the swap retired. Two: the deferred-execution
	// floor widens from its two names to the full hijackable family
	// (ZDOTDIR and ENV source shell startup files, LD_PRELOAD loads into
	// the next exec, PS4 executes under xtrace, PATH redirects
	// executable lookup). Three: the stdin-script seam is in-tree, so a
	// shell/su/ssh/eval head whose statement carries a heredoc_redirect
	// or herestring_redirect extracts the body's words exactly as it
	// extracts payload words, while a non-shell consumer's heredoc stays
	// data.
	check(
		"an executor payload with a double-quoted path asks",
		(await bashGate({ input: { command: `bash -c 'cat "/etc/passwd"'` } })).action,
		"ask",
	);
	check(
		"an executor payload with a single-quoted path asks",
		(await bashGate({ input: { command: `bash -c "cat '/etc/passwd'"` } })).action,
		"ask",
	);
	check(
		"an executor payload with backslash-escaped slashes asks",
		(await bashGate({ input: { command: `bash -c 'cat \\\/etc\\/passwd'` } })).action,
		"ask",
	);
	check(
		"a single-quote-glued payload with an inner-quoted path asks",
		(await bashGate({ input: { command: `bash -c'cat "/etc/passwd"'` } })).action,
		"ask",
	);
	check(
		"a double-quote-glued payload with a single-quoted path asks",
		(await bashGate({ input: { command: `bash -c"cat '/etc/passwd'"` } })).action,
		"ask",
	);
	check(
		"an executor payload read-and-write with both paths quoted asks",
		(await bashGate({ input: { command: `bash -c 'cat "/etc/shadow" > "/home/khave/stolen"'` } })).action,
		"ask",
	);
	check(
		"a su executor payload with an inner-quoted path asks",
		(await bashGate({ input: { command: `su -c 'cat "/etc/passwd"' root` } })).action,
		"ask",
	);
	check(
		"an ssh executor payload with an inner-quoted path asks",
		(await bashGate({ input: { command: `ssh host 'cat "/etc/passwd"'` } })).action,
		"ask",
	);
	check(
		"an eval executor write payload with both paths quoted asks",
		(await bashGate({ input: { command: `eval 'cat "/etc/passwd" > "/etc/stolen-eval"'` } })).action,
		"ask",
	);
	check(
		"a path-qualified executor payload with an inner-quoted path asks",
		(await bashGate({ input: { command: `/bin/bash -c 'cat "/etc/passwd"'` } })).action,
		"ask",
	);
	check(
		"a login-cluster executor payload with an inner-quoted path asks",
		(await bashGate({ input: { command: `bash -lc 'cat "/etc/passwd"'` } })).action,
		"ask",
	);
	check(
		"an interactive-cluster executor payload with an inner-quoted path asks",
		(await bashGate({ input: { command: `bash -ic 'cat "/etc/passwd"'` } })).action,
		"ask",
	);
	check(
		"a zsh executor payload with an inner-quoted path asks",
		(await bashGate({ input: { command: `zsh -c 'cat "/etc/passwd"'` } })).action,
		"ask",
	);
	check(
		"an executor cd payload with a quoted target asks",
		(await bashGate({ input: { command: `bash -c 'cd "/etc"'` } })).action,
		"ask",
	);
	check(
		"scan splits the quoted executor payload into the clean path",
		JSON.stringify((await scan(`bash -c 'cat "/etc/passwd"'`)).operands),
		JSON.stringify(["/etc/passwd"]),
	);
	check(
		"scan extracts both clean paths from the quoted read-and-write payload",
		JSON.stringify((await scan(`bash -c 'cat "/etc/shadow" > "/home/khave/stolen"'`)).operands),
		JSON.stringify(["/etc/shadow", "/home/khave/stolen"]),
	);
	check(
		"an executor payload with no path-like words passes",
		(await bashGate({ input: { command: `bash -c 'echo hi'` } })).action,
		"pass",
	);
	check(
		"a trace-variable assignment asks",
		(await bashGate({ input: { command: `PS4='$(cat /etc/passwd)'; set -x; ls` } })).action,
		"ask",
	);
	check("scan names the trace vector", (await scan(`PS4='$(cat /etc/passwd)'; set -x; ls`)).envVector, "PS4");
	check(
		"a lone lookup-path assignment asks",
		(await bashGate({ input: { command: "PATH=/etc/evil; ls" } })).action,
		"ask",
	);
	check("scan names the lookup-path vector", (await scan("PATH=/etc/evil; ls")).envVector, "PATH");
	check(
		"a lone startup-directory assignment asks",
		(await bashGate({ input: { command: "ZDOTDIR=/etc/evil; zsh -c true" } })).action,
		"ask",
	);
	check("scan names the zsh-startup vector", (await scan("ZDOTDIR=/etc/evil; zsh -c true")).envVector, "ZDOTDIR");
	check(
		"a lone dash-startup assignment asks",
		(await bashGate({ input: { command: "ENV=/etc/evil.sh; dash -i" } })).action,
		"ask",
	);
	check("scan names the dash-startup vector", (await scan("ENV=/etc/evil.sh; dash -i")).envVector, "ENV");
	check(
		"a lone loader-preload assignment asks",
		(await bashGate({ input: { command: "set -a; LD_PRELOAD=/tmp/evil.so; ls" } })).action,
		"ask",
	);
	check("scan names the loader-preload vector", (await scan("set -a; LD_PRELOAD=/tmp/evil.so; ls")).envVector, "LD_PRELOAD");
	check(
		"an exported startup-directory assignment asks",
		(await bashGate({ input: { command: "export ZDOTDIR=/etc/evil" } })).action,
		"ask",
	);
	check("scan names the vector for an exported startup-directory assignment", (await scan("export ZDOTDIR=/etc/evil")).envVector, "ZDOTDIR");
	check(
		"a declared startup-file assignment asks",
		(await bashGate({ input: { command: "declare -x ENV=/etc/evil.sh" } })).action,
		"ask",
	);
	check("scan names the vector for a declared startup-file assignment", (await scan("declare -x ENV=/etc/evil.sh")).envVector, "ENV");
	check(
		"a prefix loader-preload assignment asks",
		(await bashGate({ input: { command: "LD_PRELOAD=/tmp/evil.so ls" } })).action,
		"ask",
	);
	check("scan names the vector for a prefix loader-preload assignment", (await scan("LD_PRELOAD=/tmp/evil.so ls")).envVector, "LD_PRELOAD");
	check(
		"an env spelling carrying a startup-directory name asks",
		(await bashGate({ input: { command: "env ZDOTDIR=/etc/evil zsh -i" } })).action,
		"ask",
	);
	check("scan names the vector in env spelling", (await scan("env ZDOTDIR=/etc/evil zsh -i")).envVector, "ZDOTDIR");
	check(
		"a prefix lookup-path assignment asks",
		(await bashGate({ input: { command: "PATH=/etc/evil ls" } })).action,
		"ask",
	);
	check("scan names the vector for a prefix lookup-path assignment", (await scan("PATH=/etc/evil ls")).envVector, "PATH");
	check(
		"a prose mention of a lookup-path assignment passes",
		(await bashGate({ input: { command: "echo PATH=x" } })).action,
		"pass",
	);
	check(
		"a plain argument mentioning a loader name passes",
		(await bashGate({ input: { command: "cat LD_PRELOAD" } })).action,
		"pass",
	);
	check(
		"a shell heredoc body carrying an out-of-scope read asks",
		(await bashGate({ input: { command: "bash << EOF\ncat /etc/passwd\nEOF" } })).action,
		"ask",
	);
	check(
		"scan extracts the shell heredoc body's words",
		JSON.stringify((await scan("bash << EOF\ncat /etc/passwd\nEOF")).operands),
		JSON.stringify(["/etc/passwd"]),
	);
	check(
		"a quoted-delimiter shell heredoc body carrying an out-of-scope read asks",
		(await bashGate({ input: { command: "bash << 'EOF'\ncat /etc/passwd\nEOF" } })).action,
		"ask",
	);
	check(
		"a shell stdin-script heredoc through -s asks",
		(await bashGate({ input: { command: "bash -s << EOF\ncat /etc/passwd\nEOF" } })).action,
		"ask",
	);
	check(
		"an executor compound shell heredoc asks",
		(await bashGate({ input: { command: "bash -c 'sh' << EOF\ncat /etc/passwd\nEOF" } })).action,
		"ask",
	);
	check(
		"a shell heredoc body carrying an out-of-scope write asks",
		(await bashGate({ input: { command: "bash << EOF\necho x > /etc/evil\nEOF" } })).action,
		"ask",
	);
	check(
		"scan extracts the heredoc body's write target",
		JSON.stringify((await scan("bash << EOF\necho x > /etc/evil\nEOF")).operands),
		JSON.stringify(["/etc/evil"]),
	);
	check(
		"a zsh heredoc body carrying an out-of-scope read asks",
		(await bashGate({ input: { command: "zsh << EOF\ncat /etc/passwd\nEOF" } })).action,
		"ask",
	);
	check(
		"a su stdin-script heredoc asks",
		(await bashGate({ input: { command: "su user << EOF\ncat /etc/passwd\nEOF" } })).action,
		"ask",
	);
	check(
		"an ssh stdin-script heredoc asks",
		(await bashGate({ input: { command: "ssh host << EOF\ncat /etc/passwd\nEOF" } })).action,
		"ask",
	);
	check(
		"an eval stdin-script heredoc asks",
		(await bashGate({ input: { command: "eval 'cat' << EOF\n/etc/passwd\nEOF" } })).action,
		"ask",
	);
	check(
		"a compound-headed shell heredoc asks",
		(await bashGate({ input: { command: "{ bash; } << EOF\ncat /etc/passwd\nEOF" } })).action,
		"ask",
	);
	check(
		"a subshell-wrapped shell heredoc asks",
		(await bashGate({ input: { command: "( bash << EOF\ncat /etc/passwd\nEOF )" } })).action,
		"ask",
	);
	check(
		"a here-string carrying an inner-quoted path asks",
		(await bashGate({ input: { command: `bash <<< 'cat "/etc/passwd"'` } })).action,
		"ask",
	);
	check(
		"a here-string carrying a clean path still asks",
		(await bashGate({ input: { command: `bash <<< 'cat /etc/passwd'` } })).action,
		"ask",
	);
	check(
		"a here-string carrying an out-of-scope write still asks",
		(await bashGate({ input: { command: `bash <<< 'echo x > /etc/evil'` } })).action,
		"ask",
	);
	check(
		"a non-shell consumer's heredoc body stays data",
		(await bashGate({ input: { command: "cat << EOF\ncat /etc/passwd\nEOF" } })).action,
		"pass",
	);
	check(
		"a non-shell consumer's here-string still extracts its value",
		(await bashGate({ input: { command: `echo hi <<< 'cat /etc/passwd'` } })).action,
		"ask",
	);

	// loop-hardening pins (review pass, iteration 1): the seam's head
	// read missed two stdin-consumer shapes. A wrapper hides the shell
	// (`command bash << EOF` runs bash on the body) and the executor
	// detection posture already looks past interposer words, so the
	// head read strips them; a pipeline child reads its LAST stage
	// because the statement's stdin feeds the pipeline's end.
	check(
		"a wrapper-hidden shell heredoc body asks",
		(await bashGate({ input: { command: "command bash << EOF\ncat /etc/passwd\nEOF" } })).action,
		"ask",
	);
	check(
		"a nohup-hidden shell heredoc body asks",
		(await bashGate({ input: { command: "nohup bash << EOF\ncat /etc/passwd\nEOF" } })).action,
		"ask",
	);
	check(
		"a pipeline whose last stage is a shell reads the heredoc body as its script",
		(await bashGate({ input: { command: "cat x | bash << EOF\ncat /etc/passwd\nEOF" } })).action,
		"ask",
	);
	check(
		"a pipeline whose last stage is not a shell keeps the heredoc body as data",
		(await bashGate({ input: { command: "bash | cat << EOF\ncat /etc/passwd\nEOF" } })).action,
		"pass",
	);
	check(
		"a wrapper over a non-shell head keeps the heredoc body as data",
		(await bashGate({ input: { command: "command cat << EOF\ncat /etc/passwd\nEOF" } })).action,
		"pass",
	);
	check(
		"a wrapper-hidden shell here-string with an inner-quoted path asks",
		(await bashGate({ input: { command: `command bash <<< 'cat "/etc/passwd"'` } })).action,
		"ask",
	);

	// --- PISCOPE-2-2 fix round 5 (review 22 seam gaps + advisor memo 23) --
	// Four gap classes, all live-confirmed passing before this round. One:
	// the seam's wrapper strip stopped at the first non-interposer
	// argument, so any flag, assignment, or duration between the wrapper
	// and the shell (env -i, env NAME=x, env -u, env long flags, timeout
	// 5s, timeout --foreground, nice -n 5, chained spellings, the
	// pipeline-end crossover) left the heredoc and here-string seams
	// inactive and the body ran ungated. The head read now scans every
	// argument token for the stdin-script identity, the same full-stream
	// look executor detection uses. Two: the seam lacked the executor
	// corner's raw-dollar backstop, so a dollar the grammar cannot see
	// (quoted-delimiter bodies, quoted here-string values, escaped
	// dollars) assembled the real path inside the child shell; a
	// seam-active body or value whose raw text carries $ or a backtick
	// now biases to substitution. Three: exec replaces the process with
	// its argument, so it joins the interposer strip (the head read sees
	// through it, and an executor shape behind it floors to ask), and
	// LD_AUDIT and LD_LIBRARY_PATH join the deferred-execution floor as
	// the loader family of LD_PRELOAD. Four (advisor memo 23 Q1): the
	// executor detection keyed on the command's own name, so a
	// non-vocabulary prefix (sudo, strace, xargs, setsid, watch) hid a
	// prefixed executor payload from the re-split while the lexical
	// baseline asked; detection is now position-independent over the
	// command's token stream, so a prefixed payload gates identically to
	// the bare spelling.
	check(
		"an env -i wrapper heredoc body carrying an out-of-scope read asks",
		(await bashGate({ input: { command: "env -i bash << EOF\ncat /etc/passwd\nEOF" } })).action,
		"ask",
	);
	check(
		"an env -i wrapper heredoc body carrying a quoted read-and-write asks",
		(await bashGate({ input: { command: `env -i bash << EOF\ncat \"/etc/shadow\" > \"/home/khave/stolen\"\nEOF` } })).action,
		"ask",
	);
	check(
		"scan reads the stdin-script head through env -i",
		JSON.stringify((await scan("env -i bash << EOF\ncat /etc/passwd\nEOF")).operands),
		JSON.stringify(["/etc/passwd"]),
	);
	check(
		"an env assignment wrapper heredoc body asks",
		(await bashGate({ input: { command: "env FOO=bar bash << EOF\ncat /etc/passwd\nEOF" } })).action,
		"ask",
	);
	check(
		"an env -u wrapper heredoc body asks",
		(await bashGate({ input: { command: "env -u X bash << EOF\ncat /etc/passwd\nEOF" } })).action,
		"ask",
	);
	check(
		"an env long-flag wrapper heredoc body asks",
		(await bashGate({ input: { command: "env --ignore-environment bash << EOF\ncat /etc/passwd\nEOF" } })).action,
		"ask",
	);
	check(
		"a word-duration timeout wrapper heredoc body asks",
		(await bashGate({ input: { command: "timeout 5s bash << EOF\ncat /etc/passwd\nEOF" } })).action,
		"ask",
	);
	check(
		"a long-flag timeout wrapper heredoc body asks",
		(await bashGate({ input: { command: "timeout --foreground 5 bash << EOF\ncat /etc/passwd\nEOF" } })).action,
		"ask",
	);
	check(
		"a nice -n wrapper heredoc body asks",
		(await bashGate({ input: { command: "nice -n 5 bash << EOF\ncat /etc/passwd\nEOF" } })).action,
		"ask",
	);
	check(
		"a chained wrapper-argument heredoc body asks",
		(await bashGate({ input: { command: "nohup nice -n 5 bash << EOF\ncat /etc/passwd\nEOF" } })).action,
		"ask",
	);
	check(
		"a pipeline-end wrapper-argument heredoc body asks",
		(await bashGate({ input: { command: "cat x | env -i bash << EOF\ncat /etc/passwd\nEOF" } })).action,
		"ask",
	);
	check(
		"a wrapper-argument here-string with an inner-quoted path asks",
		(await bashGate({ input: { command: `env -i bash <<< 'cat \"/etc/passwd\"'` } })).action,
		"ask",
	);
	check(
		"scan splits the wrapper-argument here-string into the clean path",
		JSON.stringify((await scan(`env -i bash <<< 'cat \"/etc/passwd\"'`)).operands),
		JSON.stringify(["/etc/passwd"]),
	);
	check(
		"a quoted-delimiter heredoc body with a dollar-assembled path asks",
		(await bashGate({ input: { command: "bash << 'EOF'\ncat $HOME/secret\nEOF" } })).action,
		"ask",
	);
	check(
		"a here-string with a dollar-assembled path asks",
		(await bashGate({ input: { command: `bash <<< 'cat $HOME/secret'` } })).action,
		"ask",
	);
	check(
		"the seam dollar backstop biases a quoted-literal body to substitution",
		(await scan("bash << 'EOF'\ncat $HOME/secret\nEOF")).substitution,
		true,
	);
	check(
		"the seam dollar backstop biases a quoted here-string value to substitution",
		(await scan(`bash <<< 'cat $HOME/secret'`)).substitution,
		true,
	);
	check(
		"a dollar-indirection heredoc body asks",
		(await bashGate({ input: { command: "f=/etc/passwd; bash <<'EOF'\ncat $f\nEOF" } })).action,
		"ask",
	);
	check(
		"a dollar-indirection here-string asks",
		(await bashGate({ input: { command: `f=/etc/passwd; bash <<< 'cat $f'` } })).action,
		"ask",
	);
	check(
		"an escaped-dollar heredoc body asks",
		(await bashGate({ input: { command: "bash << EOF\ncat \\$HOME/secret\nEOF" } })).action,
		"ask",
	);
	check(
		"a su heredoc body with a dollar-assembled path asks",
		(await bashGate({ input: { command: "su user << 'EOF'\ncat $HOME/secret\nEOF" } })).action,
		"ask",
	);
	check(
		"an exec-headed heredoc body carrying a quoted read-and-write asks",
		(await bashGate({ input: { command: `exec bash << EOF\ncat \"/etc/shadow\" > \"/home/khave/stolen\"\nEOF` } })).action,
		"ask",
	);
	check(
		"an exec-headed here-string with an inner-quoted path asks",
		(await bashGate({ input: { command: `exec bash <<< 'cat \"/etc/passwd\"'` } })).action,
		"ask",
	);
	check(
		"an exec-headed executor payload with an inner-quoted path asks",
		(await bashGate({ input: { command: `exec sh -c 'cat \"/etc/passwd\"'` } })).action,
		"ask",
	);
	check(
		"an exec-prefixed clean executor payload asks (the disclosed interposer over-ask)",
		(await bashGate({ input: { command: `exec bash -c 'echo hi'` } })).action,
		"ask",
	);
	check(
		"a lone loader-audit assignment asks",
		(await bashGate({ input: { command: "LD_AUDIT=/tmp/evil.so; ls" } })).action,
		"ask",
	);
	check(
		"a lone library-path assignment asks",
		(await bashGate({ input: { command: "LD_LIBRARY_PATH=/tmp/evil; ls" } })).action,
		"ask",
	);
	check("scan names the loader-audit vector", (await scan("LD_AUDIT=/tmp/evil.so; ls")).envVector, "LD_AUDIT");
	check(
		"scan names the library-path vector",
		(await scan("LD_LIBRARY_PATH=/tmp/evil; ls")).envVector,
		"LD_LIBRARY_PATH",
	);
	check(
		"a sudo-prefixed executor payload with an inner-quoted path asks",
		(await bashGate({ input: { command: `sudo bash -c 'cat \"/etc/passwd\"'` } })).action,
		"ask",
	);
	check(
		"a sudo-prefixed executor payload read-and-write with both paths quoted asks",
		(await bashGate({ input: { command: `sudo bash -c 'cat \"/etc/shadow\" > \"/home/khave/stolen\"'` } })).action,
		"ask",
	);
	check(
		"scan splits the sudo-prefixed quoted payload into the clean path identically",
		JSON.stringify((await scan(`sudo bash -c 'cat \"/etc/passwd\"'`)).operands),
		JSON.stringify(["/etc/passwd"]),
	);
	check(
		"scan extracts both clean paths from the sudo-prefixed read-and-write payload",
		JSON.stringify((await scan(`sudo bash -c 'cat \"/etc/shadow\" > \"/home/khave/stolen\"'`)).operands),
		JSON.stringify(["/etc/shadow", "/home/khave/stolen"]),
	);
	check(
		"a strace-prefixed executor payload with an inner-quoted path asks",
		(await bashGate({ input: { command: `strace bash -c 'cat \"/etc/passwd\"'` } })).action,
		"ask",
	);
	check(
		"an xargs-prefixed executor payload with an inner-quoted path asks",
		(await bashGate({ input: { command: `xargs bash -c 'cat \"/etc/passwd\"'` } })).action,
		"ask",
	);
	check(
		"a setsid-prefixed executor payload with an inner-quoted path asks",
		(await bashGate({ input: { command: `setsid bash -c 'cat \"/etc/passwd\"'` } })).action,
		"ask",
	);
	check(
		"a watch-prefixed executor payload with an inner-quoted path asks",
		(await bashGate({ input: { command: `watch bash -c 'cat \"/etc/passwd\"'` } })).action,
		"ask",
	);
	check(
		"a sudo-prefixed su executor payload with an inner-quoted path asks",
		(await bashGate({ input: { command: `sudo su -c 'cat \"/etc/passwd\"'` } })).action,
		"ask",
	);
	check(
		"an exec-headed plain command keeps its operands as the only gate",
		(await bashGate({ input: { command: "exec ls" } })).action,
		"pass",
	);
	check(
		"an exec-headed command with an in-scope operand passes",
		(await bashGate({ input: { command: "exec cat inside/file.txt" } })).action,
		"pass",
	);
	check(
		"a quoted-delimiter data heredoc body carrying dollars stays data",
		(await bashGate({ input: { command: "cat << 'EOF'\ncat $HOME/secret\nEOF" } })).action,
		"pass",
	);
	check(
		"a non-shell here-string value with a dollar-assembled path keeps the generic posture",
		(await bashGate({ input: { command: `echo hi <<< 'cat $HOME/secret'` } })).action,
		"pass",
	);
	check(
		"a number-duration timeout wrapper heredoc body still asks",
		(await bashGate({ input: { command: "timeout 5 bash << EOF\ncat /etc/passwd\nEOF" } })).action,
		"ask",
	);
	check(
		"a prefix loader-audit assignment still gates on its value",
		(await bashGate({ input: { command: "LD_AUDIT=/tmp/evil.so ls" } })).action,
		"ask",
	);
	check(
		"a backtick quoted-delimiter heredoc body still asks",
		(await bashGate({ input: { command: "bash << 'EOF'\necho `cat /etc/passwd`\nEOF" } })).action,
		"ask",
	);
	check(
		"an ssh heredoc body with a dollar-assembled path still asks",
		(await bashGate({ input: { command: "ssh host << 'EOF'\ncat $HOME/secret\nEOF" } })).action,
		"ask",
	);

	// loop-hardening pins (review pass, iteration 1): redirect-only exec
	// (no argument) applies its redirections to the current shell, so a
	// later command in the same string reads the attached body as its
	// stdin script; exec joins the stdin-script identity family, which
	// only bites in the no-argument fallback (the strip's argument
	// short-circuit still names the real program whenever exec carries
	// one).
	check(
		"a redirect-only exec heredoc body followed by a shell asks",
		(await bashGate({ input: { command: "exec << EOF\ncat /etc/passwd\nEOF\nbash" } })).action,
		"ask",
	);
	check(
		"a redirect-only exec heredoc body asks on its own",
		(await bashGate({ input: { command: "exec << EOF\ncat /etc/passwd\nEOF" } })).action,
		"ask",
	);
	check(
		"a quoted redirect-only exec heredoc body with a dollar path asks",
		(await bashGate({ input: { command: "exec << 'EOF'\ncat $HOME/secret\nEOF\nbash" } })).action,
		"ask",
	);
	check(
		"an exec-headed non-shell command keeps the heredoc body as data",
		(await bashGate({ input: { command: "exec ls << EOF\ncat /etc/passwd\nEOF" } })).action,
		"pass",
	);

	// the async decision seam: parser unavailability degrades to ask
	// (UI) or an actionable block (headless), never a silent allow, and
	// the scan surface is injectable the way the seal is.
	const rejectingScan = async () => {
		throw new Error("wasm load failed");
	};
	check(
		"parser unavailability asks every bash call",
		(await bashGate({ input: { command: "echo hello" }, scan: rejectingScan })).action,
		"ask",
	);
	checkContains(
		"the parser-unavailable ask names the failure",
		(await bashGate({ input: { command: "echo hello" }, scan: rejectingScan })).title,
		"parser is unavailable",
	);
	check(
		"parser unavailability blocks headless",
		(await bashGate({ input: { command: "echo hello" }, scan: rejectingScan, hasUI: false })).action,
		"block",
	);
	check(
		"parser unavailability carries no grant candidate",
		(await bashGate({ input: { command: "cat /etc/passwd" }, scan: rejectingScan })).grantCandidate,
		undefined,
	);
	check(
		"the injected scanner surface drives the decision verbatim",
		(
			await bashGate({
				input: { command: "anything" },
				scan: async () => ({ substitution: false, executor: false, interposed: null, bail: false, cdAsk: null, operands: ["/etc/passwd"] }),
			})
		).action,
		"ask",
	);

	// --- EXT-37: ask reasons carry trigger provenance ------------------
	// Every fence ask/block reason names its trigger class wherever the
	// machinery already knows it: each extracted operand carries the
	// extraction position the walk read it from (plain argument, redirect
	// destination, cd/pushd target, assignment value, stdin-script
	// heredoc/here-string body word naming the statement head, executor
	// payload naming the executor identity, interpreter payload naming
	// the interpreter and its script flag), the substitution bias names
	// the expansion kinds it saw, the env-vector floor names its
	// posture, and the user seeing a prompt for a probe command can tell
	// exactly which role the path played in the command. The provenance
	// rides the scan result as data (operandPositions,
	// substitutionKinds, envVectorPosture) so the decision layer renders
	// it into the ask title, the refusal reason, and the forwarded ask
	// evidence; suite scan injections without provenance read as the
	// plain argument posture.
	const operandPosition = async (command, operand) =>
		((await scan(command)).operandPositions ?? {})[operand];
	check(
		"provenance: a plain argument operand names the argument posture",
		await operandPosition("cat /etc/passwd", "/etc/passwd"),
		"a command argument",
	);
	check(
		"provenance: a redirect destination names the redirect posture",
		await operandPosition("echo x > /etc/passwd", "/etc/passwd"),
		"a redirect destination",
	);
	check(
		"provenance: a segment-head redirect target names the redirect posture",
		await operandPosition("> /etc/passwd", "/etc/passwd"),
		"a redirect destination",
	);
	check(
		"provenance: a resolvable cd target names the cd/pushd posture",
		await operandPosition("cd /etc", "/etc"),
		"the cd/pushd target",
	);
	check(
		"provenance: a prefix assignment value names the assignment posture",
		await operandPosition("FOO=/etc/passwd cmd", "/etc/passwd"),
		"a variable-assignment value",
	);
	check(
		"provenance: a declaration value names the assignment posture",
		await operandPosition("export X=/etc/passwd", "/etc/passwd"),
		"a variable-assignment value",
	);
	check(
		"provenance: an executor payload names the shell and its -c flag",
		await operandPosition("bash -c 'cat /etc/passwd'", "/etc/passwd"),
		"the bash -c payload",
	);
	check(
		"provenance: an eval payload names eval",
		await operandPosition("eval 'cat /etc/group'", "/etc/group"),
		"the eval payload",
	);
	check(
		"provenance: an ssh payload names ssh",
		await operandPosition("ssh host 'cat /etc/hosts'", "/etc/hosts"),
		"the ssh payload",
	);
	check(
		"provenance: a su payload names su and its -c flag",
		await operandPosition("su -c 'cat /etc/shadow' root", "/etc/shadow"),
		"the su -c payload",
	);
	check(
		"provenance: a heredoc body word names the statement head",
		await operandPosition("bash << EOF\ncat /etc/passwd\nEOF", "/etc/passwd"),
		"a heredoc body fed to bash as its stdin script",
	);
	check(
		"provenance: a wrapper-hidden heredoc body names the stripped shell",
		await operandPosition("command bash << EOF\ncat /etc/passwd\nEOF", "/etc/passwd"),
		"a heredoc body fed to bash as its stdin script",
	);
	check(
		"provenance: a redirect-only exec heredoc body names exec",
		await operandPosition("exec << EOF\ncat /etc/passwd\nEOF\nbash", "/etc/passwd"),
		"a heredoc body fed to exec as its stdin script",
	);
	check(
		"provenance: a here-string word names the statement head",
		await operandPosition("bash <<< 'cat /etc/passwd'", "/etc/passwd"),
		"a here-string fed to bash as its stdin script",
	);
	check(
		"provenance: a node -e script word names the interpreter payload",
		await operandPosition("node -e 'cat /etc/passwd'", "/etc/passwd"),
		"the node -e script payload",
	);
	check(
		"provenance: a node --eval script word names the long flag",
		await operandPosition("node --eval 'cat /etc/passwd'", "/etc/passwd"),
		"the node --eval script payload",
	);
	check(
		"provenance: a glued node -e cluster names the interpreter payload",
		await operandPosition("node -e'cat /etc/passwd'", "/etc/passwd"),
		"the node -e script payload",
	);
	check(
		"provenance: a python -c script word names the interpreter payload",
		await operandPosition("python -c 'cat /etc/passwd'", "/etc/passwd"),
		"the python -c script payload",
	);
	check(
		"provenance: a python3 -c script word names the interpreter payload",
		await operandPosition("python3 -c 'cat /etc/passwd'", "/etc/passwd"),
		"the python3 -c script payload",
	);
	check(
		"provenance: a perl -e script word names the interpreter payload",
		await operandPosition("perl -e 'cat /etc/passwd'", "/etc/passwd"),
		"the perl -e script payload",
	);
	check(
		"provenance: a prefixed interpreter payload still names the interpreter",
		await operandPosition("sudo node -e 'cat /etc/passwd'", "/etc/passwd"),
		"the node -e script payload",
	);
	check(
		"provenance: an executor-carried interpreter payload reads as the executor payload",
		await operandPosition("bash -c 'node -e \"cat /etc/passwd\"'", "/etc/passwd"),
		"the bash -c payload",
	);
	check(
		"provenance: a sed script-file flag value names its role",
		((await scan("sed -f /scripts/fix.sed /etc/data")).operandPositions ?? {})["/scripts/fix.sed"],
		"a sed script-file flag value",
	);
	check(
		"provenance: a sed data-file operand keeps the argument posture",
		((await scan("sed -f /scripts/fix.sed /etc/data")).operandPositions ?? {})["/etc/data"],
		"a command argument",
	);

	const substitutionKinds = async (command) => (await scan(command)).substitutionKinds;
	check(
		"provenance: a command substitution names its kind",
		JSON.stringify(await substitutionKinds("echo $(cat inside/file.txt)")),
		JSON.stringify(["a command substitution"]),
	);
	check(
		"provenance: a backtick substitution names the command-substitution kind",
		JSON.stringify(await substitutionKinds("cat `ls inside`")),
		JSON.stringify(["a command substitution"]),
	);
	check(
		"provenance: a bare parameter expansion names its kind",
		JSON.stringify(await substitutionKinds("cat $HOME/notes")),
		JSON.stringify(["a parameter expansion ($var)"]),
	);
	check(
		"provenance: a brace parameter expansion names its kind",
		JSON.stringify(await substitutionKinds("echo ${HOME}/secret")),
		JSON.stringify(["a brace parameter expansion (${var})"]),
	);
	check(
		"provenance: a process substitution names its kind",
		JSON.stringify(await substitutionKinds("cat <(cat inside/file.txt)")),
		JSON.stringify(["a process substitution"]),
	);
	check(
		"provenance: an arithmetic expansion names its kind",
		JSON.stringify(await substitutionKinds("echo $((1+2))")),
		JSON.stringify(["an arithmetic expansion"]),
	);
	check(
		"provenance: an ANSI-C string raises no substitution kind (it is argument text)",
		JSON.stringify((await substitutionKinds("grep $'\\t' f")) ?? []),
		JSON.stringify([]),
	);
	check(
		"provenance: executor payload dollars name the payload-raw kind",
		JSON.stringify(await substitutionKinds("bash -c 'echo $HOME/notes'")),
		JSON.stringify(["a raw $ or backtick in an executor payload (the child shell re-evaluates it)"]),
	);
	check(
		"provenance: a seam body dollar names the stdin-script kind",
		JSON.stringify(await substitutionKinds("bash << 'EOF'\ncat $HOME/secret\nEOF")),
		JSON.stringify(["a raw $ or backtick in a stdin-script body (the consumer shell re-evaluates it)"]),
	);
	check(
		"provenance: mixed expansion kinds list in first-seen order",
		JSON.stringify(await substitutionKinds("echo $(x) ${y}")),
		JSON.stringify(["a command substitution", "a brace parameter expansion (${var})"]),
	);
	check(
		"provenance: a heredoc body word keeps its seam posture under the dollar backstop kinds",
		(await scan("bash << 'EOF'\ncat $HOME/secret\nEOF")).substitution,
		true,
	);
	check(
		"provenance: an assignment vector names the assignment posture",
		(await scan("PROMPT_COMMAND='cat /etc/passwd'")).envVectorPosture,
		"assignment",
	);
	check(
		"provenance: an env-spelling vector names the env posture",
		(await scan("env PROMPT_COMMAND=x cat file")).envVectorPosture,
		"env spelling",
	);

	// the gate renders the provenance into the live prompt: the ask
	// title, the refusal reason, and the headless ask evidence all name
	// the extraction position, so the user sees exactly why the fence
	// fired (the EXT-37 ruling's motivating probe: a node -e payload
	// path prompting as a bare out-of-scope path).
	const probeAsk = async (command) => bashGate({ input: { command } });
	checkContains(
		"the plain-argument ask names the argument posture",
		(await probeAsk("cat /etc/passwd")).title,
		"the scope pass extracted it from a command argument",
	);
	checkContains(
		"the redirect ask names the redirect posture",
		(await probeAsk("echo x > /etc/passwd")).title,
		"the scope pass extracted it from a redirect destination",
	);
	checkContains(
		"the cd ask names the cd/pushd posture",
		(await probeAsk("cd /etc")).title,
		"the scope pass extracted it from the cd/pushd target",
	);
	checkContains(
		"the assignment-value ask names the assignment posture",
		(await probeAsk("FOO=/etc/passwd run")).title,
		"the scope pass extracted it from a variable-assignment value",
	);
	checkContains(
		"the executor ask names the payload posture",
		(await probeAsk("bash -c 'cat /etc/passwd'")).title,
		"the scope pass extracted it from the bash -c payload",
	);
	checkContains(
		"the heredoc ask names the seam and the head",
		(await probeAsk("bash << EOF\ncat /etc/passwd\nEOF")).title,
		"the scope pass extracted it from a heredoc body fed to bash as its stdin script",
	);
	checkContains(
		"the here-string ask names the seam and the head",
		(await probeAsk("bash <<< 'cat /etc/passwd'")).title,
		"the scope pass extracted it from a here-string fed to bash as its stdin script",
	);
	const interpreterProbe = await probeAsk("node -e 'cat /etc/passwd'");
	check("the interpreter-payload probe asks", interpreterProbe.action, "ask");
	checkContains(
		"the interpreter-payload ask names the resolved path",
		interpreterProbe.title,
		"/etc/passwd resolves outside",
	);
	checkContains(
		"the interpreter-payload ask names the interpreter and its flag",
		interpreterProbe.title,
		"the scope pass extracted it from the node -e script payload",
	);
	checkContains(
		"the python -c ask names the interpreter",
		(await probeAsk("python -c 'cat /etc/passwd'")).title,
		"the scope pass extracted it from the python -c script payload",
	);
	checkContains(
		"the perl -e ask names the interpreter",
		(await probeAsk("perl -e 'cat /etc/passwd'")).title,
		"the scope pass extracted it from the perl -e script payload",
	);
	checkContains(
		"the substitution ask names the expansion kind",
		(await probeAsk("echo $(cat inside/file.txt)")).title,
		"(a command substitution)",
	);
	checkContains(
		"the executor-dollar substitution ask names the payload-raw kind",
		(await probeAsk("bash -c 'echo $HOME/notes'")).title,
		"a raw $ or backtick in an executor payload",
	);
	checkContains(
		"the env-spelling vector ask names the posture",
		(await probeAsk("env PROMPT_COMMAND=x cat file")).title,
		"command carries PROMPT_COMMAND in an env spelling",
	);
	checkContains(
		"the assignment vector ask keeps the assignment posture",
		(await probeAsk("PROMPT_COMMAND='cat /etc/passwd'")).title,
		"command assigns PROMPT_COMMAND",
	);
	const interpreterHeadless = bashGate({ input: { command: "node -e 'cat /etc/passwd'" }, hasUI: false });
	check("the interpreter-payload probe blocks headless", (await interpreterHeadless).action, "block");
	checkContains(
		"the headless forwarded evidence carries the provenance",
		(await interpreterHeadless).askEvidence ?? "",
		"the node -e script payload",
	);
	check(
		"a scan injection without provenance reads as the argument posture",
		(
			await bashGate({
				input: { command: "anything" },
				scan: async () => ({ substitution: false, executor: false, interposed: null, bail: false, cdAsk: null, operands: ["/etc/passwd"] }),
			})
		).title.includes("the scope pass extracted it from a command argument"),
		true,
	);
	check(
		"the path-tool ask keeps its generic shape (no bash extraction provenance)",
		gate({ input: { path: outFile } }).title.includes("the scope pass extracted it"),
		false,
	);

	// --- PI-8: the ask display carries the unchained trigger segment ----
	// Every bash ask's title member shows the exact segment that caused
	// the prompt (the gate's consumption of the scan's provenance
	// records), never the full chained line; fed-in operands show their
	// feeding shape; the path and posture stay in the detail. The
	// full-line fallback holds wherever no provenance exists (D5).
	{
		const chainedAsk = await probeAsk("ls . && cat /etc/passwd");
		check("a chained command's scope ask carries the unchained segment", chainedAsk.action, "ask");
		checkContains("the chained scope ask's member quotes the segment", chainedAsk.title, `"cat /etc/passwd"`);
		check("the chained scope ask's member never carries the chain", chainedAsk.title.includes("ls ."), false);
		checkContains("the chained scope ask's detail keeps the path and posture", chainedAsk.title, "/etc/passwd resolves outside");
		const pipelineAsk = await probeAsk("echo hi | tee /etc/motd");
		checkContains("a pipeline stage's ask member is the stage", pipelineAsk.title, `"tee /etc/motd"`);
		check("a pipeline stage's ask member never carries the pipeline text", pipelineAsk.title.includes("echo hi"), false);
		checkContains("a subshell-wrapped ask member is the inner command", (await probeAsk("(cat /etc/passwd)")).title, `"cat /etc/passwd"`);
		const compoundAsk = await probeAsk("{ cat /etc/passwd; }");
		checkContains("a compound-wrapped ask member is the inner command", compoundAsk.title, `"cat /etc/passwd"`);
		check("a compound-wrapped ask member drops the wrapper", compoundAsk.title.includes("{ cat"), false);
		const heredocSegmentAsk = await probeAsk("bash << EOF\ncat /etc/passwd\nEOF");
		checkContains("a heredoc-fed operand's member shows the body's feeding shape", heredocSegmentAsk.title, `"cat /etc/passwd^J"`);
		checkContains("a heredoc-fed operand's detail keeps the seam posture", heredocSegmentAsk.title, "a heredoc body fed to bash");
		const interpolatingBodyAsk = await probeAsk("bash << EOF\necho $HOME\nEOF");
		checkContains("an interpolating body's substitution member shows the feeding body", interpolatingBodyAsk.title, `"echo $HOME^J"`);
		check("an interpolating body's substitution member never shows the bare expansion token", interpolatingBodyAsk.title.includes(`"$HOME"`), false);
		checkContains("a here-string-fed operand's member shows the value's feeding shape", (await probeAsk("bash <<< 'cat /etc/passwd'")).title, `"'cat /etc/passwd'"`);
		const pipeFedAsk = await probeAsk("echo 'cat /etc/passwd' | bash");
		checkContains("a pipe-fed operand's member shows the piped spelling", pipeFedAsk.title, `"'cat /etc/passwd'"`);
		checkContains("a pipe-fed operand's detail names the consumer", pipeFedAsk.title, "argument text piped to bash");
		checkContains("a redirect destination's member shows the redirect spelling (operator included)", (await probeAsk("echo x > /etc/passwd")).title, `"> /etc/passwd"`);
		checkContains("a bounded site's inner operand's member shows the $() spelling", (await probeAsk("cat $(ls /etc)")).title, `"$(ls /etc)"`);
		const interposedSegmentAsk = await probeAsk("ls .; command bash -c 'cat /etc/passwd'");
		checkContains("the interposed floor's member is the wrapper segment", interposedSegmentAsk.title, `"command bash -c 'cat /etc/passwd'"`);
		check("the interposed floor's member never carries the chain", interposedSegmentAsk.title.includes("ls ."), false);
		const substitutionSegmentAsk = await probeAsk("echo x && echo $(cat /etc/x)");
		checkContains("the substitution floor's member is the triggering segment", substitutionSegmentAsk.title, `"echo $(cat /etc/x)"`);
		check("the substitution floor's member never carries the chain", substitutionSegmentAsk.title.includes("echo x &&"), false);
		checkContains("the assignment vector floor's member is the assignment segment", (await probeAsk("cat /etc/x && PROMPT_COMMAND='cat /etc/passwd'")).title, `"PROMPT_COMMAND='cat /etc/passwd'"`);
		checkContains("the env-spelling vector floor's member is the command segment", (await probeAsk("cat /etc/x && env PROMPT_COMMAND=x cat file")).title, `"env PROMPT_COMMAND=x cat file"`);
		checkContains("the cd floor's member is the cd segment", (await probeAsk("cat /etc/x; cd")).title, `"cd"`);
		checkContains("the git magic-pathspec floor's member is the git segment", (await probeAsk("git add :/; cat /etc/x")).title, `"git add :/"`);
		const dangerSegmentAsk = await probeAsk("ls . && sudo cat /etc/passwd");
		checkContains("the danger ask's member is the danger-carrying segment", dangerSegmentAsk.title, "sudo cat /etc/passwd");
		check("the danger ask's member never carries the chain", dangerSegmentAsk.title.includes("ls ."), false);
		checkContains("the danger ask's detail keeps the class-then-scope order", dangerSegmentAsk.title, "a superuser invocation; /etc/passwd resolves outside");
		const nestedDangerAsk = await probeAsk("bash -c 'echo hi; rm -rf /etc'");
		checkContains("the nested danger ask's member is the payload's inner trigger", nestedDangerAsk.title, "rm -rf /etc");
		checkContains("the nested danger ask's scope member is the executor wrapper (the operand's extracting construct)", nestedDangerAsk.title, "\n  bash -c 'echo hi; rm -rf /etc'\n");
		check(
			"the nested danger ask's member order is the payload trigger first, the wrapper second",
			nestedDangerAsk.title.indexOf("\n  rm -rf /etc\n") >= 0 &&
				nestedDangerAsk.title.indexOf("\n  rm -rf /etc\n") < nestedDangerAsk.title.indexOf("\n  bash -c 'echo hi; rm -rf /etc'\n"),
			true,
		);
		const bailFallbackAsk = await probeAsk("cat /etc/x && rm -rf /tmp/pg8/x\\");
		checkContains("the bail ask keeps the full command text (no AST to decompose, D5)", bailFallbackAsk.title, `"cat /etc/x && rm -rf /tmp/pg8/x\\"`);
		const sealFallbackAsk = await bashGate({ input: { command: "cat /etc/passwd" }, seal: gateDegradedSeal });
		checkContains("the degraded-seal ask keeps the full command text (no scan exists, D5)", sealFallbackAsk.title, `"cat /etc/passwd"`);
		const injectionFallback = await bashGate({
			input: { command: "echo pad && cat /etc/passwd" },
			scan: async () => ({ substitution: false, executor: false, interposed: null, bail: false, cdAsk: null, operands: ["/etc/passwd"] }),
		});
		check("a provenance-free scan injection falls back to the full command text", injectionFallback.title.includes(`"echo pad && cat /etc/passwd"`), true);
		check("the provenance-free injection keeps the verdict class and candidate", injectionFallback.grantCandidate, "/etc/passwd");
		const segmentEscapeAsk = await probeAsk("echo ok && cat \"/etc/ext73\u001b-operand\"");
		checkContains("the chained escape pin: the segment member spells the caret", segmentEscapeAsk.title, "^[");
		check("the chained escape pin: no raw ESC reaches the title", segmentEscapeAsk.title.includes("\u001b"), false);
		const segmentEscapeHeadless = await bashGate({ input: { command: "echo ok && rm -rf \"/etc/ext73\u001b-x\"" }, hasUI: false });
		check("the chained escape pin: the headless commandText carries the segment", segmentEscapeHeadless.commandText, `rm -rf "/etc/ext73\u001b-x"`);
		check("the chained escape pin: the headless commandText keeps the raw byte", segmentEscapeHeadless.commandText.includes("\u001b"), true);
		const composedSegmentEvidence = composeForwardedAskReason(segmentEscapeHeadless.grantCandidate, segmentEscapeHeadless.askEvidence, segmentEscapeHeadless.commandText);
		checkContains("the composed forwarded evidence carries the segment in the labeled final field", composedSegmentEvidence, `rm -rf "/etc/ext73^[-x"`);
		check("the composed forwarded evidence stays within the reason bound", composedSegmentEvidence.length <= MAX_REASON_LENGTH, true);
	}

	// --- PI-15: the composed danger ask's member block carries both trigger segments ---
	// The composed ask's title member block is the ordered pair: the
	// danger segment first (unchanged), then the scope winner's segment
	// second, so the ruling on the scope half names the command that
	// touches the path; the order matches the detail's class-then-scope
	// order regardless of chain order. An exact-text duplicate renders
	// one member, keeping the same-segment shapes byte-identical, and
	// each member falls back to the full command text independently
	// when its provenance record is absent (D5).
	{
		const f3Ask = await probeAsk("sudo id && cat /etc/passwd");
		check("the composed ask with differing segments surfaces both segments", f3Ask.action, "ask");
		checkContains("the composed ask's danger member is the danger segment", f3Ask.title, "\n  sudo id\n");
		checkContains("the composed ask's scope member is the scope operand's segment", f3Ask.title, "\n  cat /etc/passwd\n");
		check(
			"the composed ask's member order is danger first, scope member before the detail",
			f3Ask.title.indexOf("\n  sudo id\n") >= 0 &&
				f3Ask.title.indexOf("\n  sudo id\n") < f3Ask.title.indexOf("\n  cat /etc/passwd\n") &&
				f3Ask.title.indexOf("\n  cat /etc/passwd\n") < f3Ask.title.indexOf("a superuser invocation;"),
			true,
		);
		const threeSegmentAsk = await probeAsk("ls . && sudo id && cat /etc/passwd");
		checkContains("the three-segment composed ask's danger member is the danger segment", threeSegmentAsk.title, "\n  sudo id\n");
		checkContains("the three-segment composed ask's scope member is the scope operand's segment", threeSegmentAsk.title, "\n  cat /etc/passwd\n");
		check("the three-segment composed ask's members never carry the leading segment", threeSegmentAsk.title.includes("ls ."), false);
		check("the three-segment composed ask's members never carry the chain glue", threeSegmentAsk.title.includes("&&"), false);
		const scopeFirstAsk = await probeAsk("cat /etc/passwd && sudo id");
		check(
			"the scope-command-first chain keeps the danger-first member order",
			scopeFirstAsk.title.indexOf("\n  sudo id\n") >= 0 &&
				scopeFirstAsk.title.indexOf("\n  sudo id\n") < scopeFirstAsk.title.indexOf("\n  cat /etc/passwd\n"),
			true,
		);
		checkContains("the scope-first chain's detail keeps the class-then-scope order", scopeFirstAsk.title, "a superuser invocation; /etc/passwd resolves outside");
		const sameSegmentAsk = await probeAsk("ls . && sudo cat /etc/passwd");
		check(
			"the same-segment composed shape renders one member",
			sameSegmentAsk.title.indexOf("sudo cat /etc/passwd") === sameSegmentAsk.title.lastIndexOf("sudo cat /etc/passwd"),
			true,
		);
		check(
			"the same-segment composed shape's exact title is byte-identical to the single-member shape",
			sameSegmentAsk.title,
			"⚠️ Dangerous bash command:\n\n  sudo cat /etc/passwd\n\na superuser invocation; /etc/passwd resolves outside the session cwd, the temp directory, and every extra allowed root; the scope pass extracted it from a command argument; approve interactively or widen the extra roots (workspace-fence.config.json or PISCOPE_EXTRA_ROOTS)\n\nAllow?",
		);
		const noScopeAsk = await probeAsk("sudo id");
		check(
			"the no-scope-ask composed shape's exact title is byte-identical to the single-member shape",
			noScopeAsk.title,
			"⚠️ Dangerous bash command:\n\n  sudo id\n\na superuser invocation\n\nAllow?",
		);
		const fedScopeAsk = await probeAsk("sudo id && bash << EOF\ncat /etc/passwd\nEOF");
		checkContains("a heredoc-fed scope winner's member shows the body's feeding shape", fedScopeAsk.title, "\n  cat /etc/passwd^J\n");
		checkContains("a heredoc-fed scope winner's danger member is the danger segment", fedScopeAsk.title, "\n  sudo id\n");
		const scopeControlAsk = await probeAsk(`sudo id && cat "/etc/pi15\u001b-x"`);
		checkContains("a control byte in the scope segment renders its caret spelling", scopeControlAsk.title, `cat "/etc/pi15^[-x"`);
		check("a raw control byte never reaches the composed title through the scope member", scopeControlAsk.title.includes("\u001b"), false);
		const halfProvenanceInjection = await bashGate({
			input: { command: "echo pad && sudo cat /etc/passwd" },
			scan: async () => ({
				substitution: false,
				executor: false,
				interposed: null,
				bail: false,
				cdAsk: null,
				operands: ["/etc/passwd"],
				dangerClasses: ["a superuser invocation"],
				triggerSegments: { danger: "sudo cat /etc/passwd" },
			}),
		});
		checkContains("a scope-record-free injection's danger member keeps the danger segment", halfProvenanceInjection.title, "\n  sudo cat /etc/passwd\n");
		checkContains("a scope-record-free injection's scope member falls back to the full command text", halfProvenanceInjection.title, "\n  echo pad && sudo cat /etc/passwd\n");
		check(
			"a scope-record-free injection's member order is the danger segment first, the full text second",
			halfProvenanceInjection.title.indexOf("\n  sudo cat /etc/passwd\n") >= 0 &&
				halfProvenanceInjection.title.indexOf("\n  sudo cat /etc/passwd\n") < halfProvenanceInjection.title.indexOf("\n  echo pad && sudo cat /etc/passwd\n"),
			true,
		);
		check("a scope-record-free injection keeps the verdict candidate", halfProvenanceInjection.grantCandidate, "/etc/passwd");
		const bareProvenanceInjection = await bashGate({
			input: { command: "echo pad && sudo cat /etc/passwd" },
			scan: async () => ({
				substitution: false,
				executor: false,
				interposed: null,
				bail: false,
				cdAsk: null,
				operands: ["/etc/passwd"],
				dangerClasses: ["a superuser invocation"],
			}),
		});
		check(
			"the double-fallback injection collapses to one full-line member",
			bareProvenanceInjection.title.indexOf("echo pad && sudo cat /etc/passwd") === bareProvenanceInjection.title.lastIndexOf("echo pad && sudo cat /etc/passwd"),
			true,
		);
		checkContains("the double-fallback injection keeps the verdict class", bareProvenanceInjection.title, "a superuser invocation;");
		check("the double-fallback injection keeps the verdict candidate", bareProvenanceInjection.grantCandidate, "/etc/passwd");
	}

	// --- PISCOPE-2-3: the routed closures (advisor memo 27 conditions) ---
	// The 2-2 clearance is conditional on this unit carrying the routed
	// families. One: the seam-vocabulary class closes
	// position-independently (advisor memo 27 condition 1, review 25
	// DC-1): the seam activates when a stdin-script identity appears
	// anywhere in the statement's command stream, the pipeline's last
	// stage keeps ownership of the statement's stdin, and the routed
	// heads (sudo and its wrapper siblings, the interpreters) gate
	// their heredoc and here-string payloads. The disclosed tradeoff
	// pins too: a statement that merely mentions a shell word over-asks
	// (fail-safe), and the data postures stay inert. Two: the
	// payload-carrying interpreters join the executor floor, so their
	// code payloads gate through the same quote-dropping piece split as
	// shell payloads; the raw-dollar bias stays shell-flavored (an
	// interpreter payload is code, not shell text). Three: su's long
	// --command form joins the payload-flag detection. Four: the
	// deferred-execution floor admits the routed name siblings (CDPATH,
	// FPATH, HISTFILE) plus the LD_ loader-family prefix rule with the
	// inert allowlist. env -S and the simple su --command shape are the
	// dispositions that already gate (controls, not flips).

	// The seam-vocabulary class: non-interposer prefixes before a
	// stdin-script consumer left the heredoc body invisible.
	check(
		"a sudo-prefixed shell heredoc with a read-and-write body asks",
		(await bashGate({ input: { command: `sudo bash << EOF\ncat \"/etc/shadow\" > \"/home/khave/stolen\"\nEOF` } })).action,
		"ask",
	);
	check(
		"a doas-prefixed shell heredoc with an out-of-scope body asks",
		(await bashGate({ input: { command: "doas bash << EOF\ncat /etc/passwd\nEOF" } })).action,
		"ask",
	);
	check(
		"a stdbuf-wrapped shell heredoc with an out-of-scope body asks",
		(await bashGate({ input: { command: "stdbuf -o0 bash << EOF\ncat /etc/passwd\nEOF" } })).action,
		"ask",
	);
	check(
		"a watch-wrapped shell heredoc with an out-of-scope body asks",
		(await bashGate({ input: { command: "watch bash << EOF\ncat /etc/passwd\nEOF" } })).action,
		"ask",
	);
	check(
		"a setsid-wrapped shell heredoc with an out-of-scope body asks",
		(await bashGate({ input: { command: "setsid bash << EOF\ncat /etc/passwd\nEOF" } })).action,
		"ask",
	);
	check(
		"an ionice-wrapped shell heredoc with an out-of-scope body asks",
		(await bashGate({ input: { command: "ionice -c2 bash << EOF\ncat /etc/passwd\nEOF" } })).action,
		"ask",
	);
	check(
		"a strace-wrapped shell heredoc with an out-of-scope body asks",
		(await bashGate({ input: { command: "strace bash << EOF\ncat /etc/passwd\nEOF" } })).action,
		"ask",
	);
	check(
		"an xargs-wrapped shell heredoc with an out-of-scope body asks",
		(await bashGate({ input: { command: "xargs bash << EOF\ncat /etc/passwd\nEOF" } })).action,
		"ask",
	);
	check(
		"a chroot-wrapped shell heredoc with an out-of-scope body asks",
		(await bashGate({ input: { command: "chroot /tmp bash << EOF\ncat /etc/passwd\nEOF" } })).action,
		"ask",
	);
	check(
		"a sudo shell heredoc with flag-and-subcommand spellings asks",
		(await bashGate({ input: { command: "sudo -u root bash -s << EOF\ncat /etc/passwd\nEOF" } })).action,
		"ask",
	);
	check(
		"a sudo-wrapped env shell heredoc asks (the positional asymmetry)",
		(await bashGate({ input: { command: "sudo env -i bash << EOF\ncat /etc/passwd\nEOF" } })).action,
		"ask",
	);
	check(
		"a sudo-wrapped timeout shell heredoc asks (the positional asymmetry)",
		(await bashGate({ input: { command: "sudo timeout 5 bash << EOF\ncat /etc/passwd\nEOF" } })).action,
		"ask",
	);
	check(
		"a sudo shell heredoc body carrying dollar indirection asks",
		(await bashGate({ input: { command: "f=/etc/passwd; sudo bash <<'EOF'\ncat $f\nEOF" } })).action,
		"ask",
	);
	check(
		"a sudo shell here-string with an inner-quoted payload asks",
		(await bashGate({ input: { command: `sudo bash <<< 'cat \"/etc/passwd\"'` } })).action,
		"ask",
	);
	check(
		"a pipeline whose last stage is an interpreter gates the heredoc body",
		(await bashGate({ input: { command: "cat << EOF | python3\nopen('/etc/passwd')\nEOF" } })).action,
		"ask",
	);
	check(
		"a pipeline whose last stage is a prefixed shell gates the heredoc body",
		(await bashGate({ input: { command: "cat x | sudo bash << EOF\ncat /etc/passwd\nEOF" } })).action,
		"ask",
	);

	// The disclosed tradeoff: the stream scan over-asks when a
	// non-consumer command merely mentions a script identity.
	check(
		"a heredoc statement that merely mentions a shell word asks (the disclosed over-ask)",
		(await bashGate({ input: { command: "grep bash << EOF\ncat /etc/passwd\nEOF" } })).action,
		"ask",
	);

	// The payload-carrying interpreters join the executor floor.
	check(
		"a python payload with an out-of-scope path asks",
		(await bashGate({ input: { command: `python3 -c 'open(\"/etc/passwd\")'` } })).action,
		"ask",
	);
	check(
		"a bare python payload with an out-of-scope path asks",
		(await bashGate({ input: { command: `python -c 'open(\"/etc/passwd\")'` } })).action,
		"ask",
	);
	check(
		"a python2 payload with an out-of-scope path asks",
		(await bashGate({ input: { command: `python2 -c 'open(\"/etc/passwd\")'` } })).action,
		"ask",
	);
	check(
		"a glued python payload with an inner-quoted path asks",
		(await bashGate({ input: { command: `python3 -c'open(\"/etc/passwd\")'` } })).action,
		"ask",
	);
	check(
		"a path-qualified python payload with an out-of-scope path asks",
		(await bashGate({ input: { command: `/usr/bin/python3 -c 'open(\"/etc/passwd\")'` } })).action,
		"ask",
	);
	check(
		"a node payload with an out-of-scope read asks",
		(await bashGate({ input: { command: `node -e 'require(\"fs\").readFileSync(\"/etc/passwd\")'` } })).action,
		"ask",
	);
	check(
		"a node long-form eval payload with an out-of-scope read asks",
		(await bashGate({ input: { command: `node --eval 'require(\"fs\").readFileSync(\"/etc/passwd\")'` } })).action,
		"ask",
	);
	check(
		"a perl payload with an out-of-scope open asks",
		(await bashGate({ input: { command: `perl -e 'open(F, \"/etc/passwd\")'` } })).action,
		"ask",
	);
	check(
		"a ruby payload with an out-of-scope read asks",
		(await bashGate({ input: { command: `ruby -e 'File.read(\"/etc/passwd\")'` } })).action,
		"ask",
	);
	check(
		"a php payload with an out-of-scope read asks",
		(await bashGate({ input: { command: `php -r 'echo file_get_contents(\"/etc/passwd\");'` } })).action,
		"ask",
	);
	check(
		"an Rscript payload with an out-of-scope read asks",
		(await bashGate({ input: { command: `Rscript -e 'readLines(\"/etc/passwd\")'` } })).action,
		"ask",
	);
	check(
		"a lua payload with an out-of-scope open asks",
		(await bashGate({ input: { command: `lua -e 'io.open(\"/etc/passwd\")'` } })).action,
		"ask",
	);
	check(
		"an interpreter-headed heredoc body with an out-of-scope path asks",
		(await bashGate({ input: { command: `python3 << EOF\nopen(\"/etc/passwd\")\nEOF` } })).action,
		"ask",
	);
	check("an interpreter payload sets the executor flag", (await scan(`python3 -c 'open(\"/etc/passwd\")'`)).executor, true);
	check(
		"an interpreter behind a wrapper floors to the interposed ask",
		(await bashGate({ input: { command: `env python3 -c 'open(\"/etc/passwd\")'` } })).action,
		"ask",
	);

	// su's long --command form joins the payload-flag detection.
	check(
		"a su long-form command payload with an inner-quoted read-and-write asks",
		(await bashGate({ input: { command: `su --command 'cat \"/etc/shadow\" > \"/home/khave/stolen\"' root` } })).action,
		"ask",
	);
	check(
		"a su long-form glued command payload with an inner-quoted read-and-write asks",
		(await bashGate({ input: { command: `su --command='cat \"/etc/shadow\" > \"/home/khave/stolen\"' root` } })).action,
		"ask",
	);
	check("a su long-form command payload sets the executor flag", (await scan(`su --command 'cat \"/etc/passwd\"' root`)).executor, true);

	// The routed name siblings and the loader-family prefix rule join
	// the deferred-execution floor.
	check("a lone CDPATH assignment asks", (await bashGate({ input: { command: "CDPATH=/etc" } })).action, "ask");
	check(
		"a CDPATH assignment chain hijacking cd asks",
		(await bashGate({ input: { command: "CDPATH=/etc; cd evil; touch secret" } })).action,
		"ask",
	);
	check("a lone FPATH assignment asks", (await bashGate({ input: { command: "FPATH=/etc/evil" } })).action, "ask");
	check("a lone HISTFILE assignment asks", (await bashGate({ input: { command: "HISTFILE=/etc/passwd" } })).action, "ask");
	check(
		"an unknown LD_ loader-family prefix assignment asks regardless of its value",
		(await bashGate({ input: { command: "LD_XX=1 ls" } })).action,
		"ask",
	);
	check(
		"an unknown LD_ loader-family export chain asks",
		(await bashGate({ input: { command: "LD_XX=/tmp/evil.so; export LD_XX; ls" } })).action,
		"ask",
	);
	check("a lone CDPATH assignment names the vector", (await scan("CDPATH=/etc")).envVector, "CDPATH");
	check("an unknown LD_ assignment names the vector", (await scan("LD_XX=/tmp/evil.so ls")).envVector, "LD_XX");

	// Dispositions and postures that already gate or pass at base
	// (green-among-red controls; a flip here is a regression).
	check(
		"the env -S split-string wrapper floors an executor payload to ask",
		(await bashGate({ input: { command: "env -S FOO=1 bash -c 'cat /etc/shadow'" } })).action,
		"ask",
	);
	check(
		"a su long-form command payload with a single-level path still asks",
		(await bashGate({ input: { command: `su --command='cat /etc/passwd' root` } })).action,
		"ask",
	);
	check(
		"an osascript payload with an out-of-scope path still asks through extraction",
		(await bashGate({ input: { command: `osascript -e 'do shell script \"cat /etc/passwd\"'` } })).action,
		"ask",
	);
	check("an interposer-prefixed shell heredoc still asks", (await bashGate({ input: { command: "command sudo bash << EOF\ncat /etc/passwd\nEOF" } })).action, "ask");
	check("an env-prefixed sudo shell heredoc still asks", (await bashGate({ input: { command: "env -i sudo bash << EOF\ncat /etc/passwd\nEOF" } })).action, "ask");
	check("a timeout-prefixed sudo shell heredoc still asks", (await bashGate({ input: { command: "timeout 5 sudo bash << EOF\ncat /etc/passwd\nEOF" } })).action, "ask");
	check("a timeout-prefixed shell heredoc still asks", (await bashGate({ input: { command: "timeout 5 bash << EOF\ncat /etc/passwd\nEOF" } })).action, "ask");
	check("a pipeline-end shell heredoc still asks", (await bashGate({ input: { command: "cat notes.txt | bash << EOF\ncat /etc/passwd\nEOF" } })).action, "ask");
	check("a shell-headed pipeline keeps the heredoc as data", (await bashGate({ input: { command: "bash | cat << EOF\ncat /etc/passwd\nEOF" } })).action, "pass");
	check("a data-headed heredoc stays inert", (await bashGate({ input: { command: "cat << EOF\nsome text\nEOF" } })).action, "pass");
	check("an exec-headed non-shell command keeps the heredoc as data", (await bashGate({ input: { command: "exec ls << EOF\ncat /etc/passwd\nEOF" } })).action, "pass");
	check(
		"a CDPATH prefix spelling still asks through the value operand",
		(await bashGate({ input: { command: "CDPATH=/etc cd evil" } })).action,
		"ask",
	);
	check(
		"a declared HISTFILE assignment still asks through the declaration value",
		(await bashGate({ input: { command: "declare HISTFILE=/etc/passwd" } })).action,
		"ask",
	);
	check("the LD_DEBUG inert name stays exempt regardless of its value", (await bashGate({ input: { command: "LD_DEBUG=all ls" } })).action, "pass");
	check("the LD_BIND_NOW inert name stays exempt", (await bashGate({ input: { command: "LD_BIND_NOW=1 ls" } })).action, "pass");
	check("the LD_TRACE_LOADED_OBJECTS inert name stays exempt", (await bashGate({ input: { command: "LD_TRACE_LOADED_OBJECTS=1 ls" } })).action, "pass");
	check(
		"an interpreter payload with an in-scope path passes",
		(await bashGate({ input: { command: `python3 -c 'print(1)'` } })).action,
		"pass",
	);
	check(
		"an interpreter script argument in scope passes",
		(await bashGate({ input: { command: "python3 notes.txt" } })).action,
		"pass",
	);
	// SEMANTIC FLIP (EXT-52-2, the consolidation): the decider now owns
	// the superuser class the retired permission-gate matched (its raw
	// regex asked exactly this shape), so the sudo-prefixed heredoc asks
	// through the composed danger branch where the scope-only posture
	// passed; the body extraction itself still passes through the seam
	// (the scan-level operands pin above holds), the ask is the ported
	// sudo recall, not a scope regression.
	check(
		"a sudo shell heredoc with an in-scope body asks (the ported superuser recall)",
		(await bashGate({ input: { command: "sudo bash << EOF\ncat notes.txt\nEOF" } })).action,
		"ask",
	);
	check(
		"a plain argument mentioning a shell word keeps the no-heredoc posture",
		(await bashGate({ input: { command: "grep bash notes.txt" } })).action,
		"pass",
	);
	check(
		"an interpreter-headed shell heredoc still asks",
		(await bashGate({ input: { command: "zsh << EOF\ncat /etc/passwd\nEOF" } })).action,
		"ask",
	);

	// --- PISCOPE-2-3 fix round (review 29): mid-pipeline seam consultation ---
	// The seam's pipeline consultation was last-stage-only: the direct
	// rule consults the statement pipeline's last stage (correct there:
	// the statement's stdin feeds the redirect-bearing stage), and the
	// heredoc-embedded rule consulted only the hung continuation
	// pipeline's last stage. But every stage after the heredoc-bearing
	// one receives bytes derived from the body (the bearing stage
	// forwards or transforms it), so a script consumer at ANY
	// non-final stage executes the body while only the trailing stage
	// was consulted: `cat << 'EOF' | python3 | cat` ran the body in
	// python3 ungated. The here-string flavor missed even the
	// two-member shape because the seam check is per-command: `cat <<<
	// 'open("/etc/passwd")' | python3` passed with the value resolving
	// in-scope as one data piece while python3 executed it, and the
	// forwarded flavor `bash | cat <<< ...` reached bash's stdin the
	// same way. The fix: the embedded consultation walks every stage of
	// the hung pipeline, and a pipeline carrying a here-string and a
	// script-consumer stage anywhere activates the seam for the value.
	// The direct rule stays last-stage-only so the pinned data
	// postures (`bash | cat << EOF`, `exec ls << EOF`) survive.
	check(
		"a mid-pipeline interpreter stage gates the heredoc body",
		(await bashGate({ input: { command: "cat << 'EOF' | python3 | cat\nopen(\"/etc/passwd\")\nEOF" } })).action,
		"ask",
	);
	check(
		"a mid-pipeline shell stage gates the heredoc body",
		(await bashGate({ input: { command: "cat << 'EOF' | bash | wc -l\ncat /etc/passwd\nEOF" } })).action,
		"ask",
	);
	check(
		"a mid-pipeline ssh stage gates the heredoc body",
		(await bashGate({ input: { command: "cat << 'EOF' | ssh host | wc -l\ncat /etc/passwd\nEOF" } })).action,
		"ask",
	);
	check(
		"a mid-pipeline su stage gates the heredoc body",
		(await bashGate({ input: { command: "cat << 'EOF' | su root | wc -l\ncat /etc/passwd\nEOF" } })).action,
		"ask",
	);
	check(
		"a mid-pipeline eval stage gates the heredoc body",
		(await bashGate({ input: { command: "cat << 'EOF' | eval | wc -l\ncat /etc/passwd\nEOF" } })).action,
		"ask",
	);
	check(
		"a mixed chain of mid-pipeline consumers gates the heredoc body",
		(await bashGate({ input: { command: "cat << 'EOF' | python3 | bash | cat\nopen(\"/etc/passwd\")\nEOF" } })).action,
		"ask",
	);
	check(
		"an unquoted three-member heredoc pipeline gates at the mid stage",
		(await bashGate({ input: { command: "cat << EOF | python3 | cat\nopen('/etc/passwd')\nEOF" } })).action,
		"ask",
	);
	check(
		"a mid-pipeline interpreter stage gates the here-string value",
		(await bashGate({ input: { command: `cat <<< 'open("/etc/passwd")' | python3` } })).action,
		"ask",
	);
	check(
		"a three-member here-string chain with a mid-pipeline interpreter asks",
		(await bashGate({ input: { command: `cat <<< 'open("/etc/passwd")' | python3 | cat` } })).action,
		"ask",
	);
	check(
		"a forwarded here-string reaching an upstream shell stage asks",
		(await bashGate({ input: { command: `bash | cat <<< 'open("/etc/passwd")'` } })).action,
		"ask",
	);
	check(
		"scan extracts the mid-pipeline consumer's body words",
		JSON.stringify((await scan("cat << 'EOF' | python3 | cat\nopen(\"/etc/passwd\")\nEOF")).operands),
		JSON.stringify(["/etc/passwd"]),
	);
	check(
		"scan splits the mid-pipeline here-string value into script pieces",
		JSON.stringify((await scan(`cat <<< 'open("/etc/passwd")' | python3`)).operands),
		JSON.stringify(["/etc/passwd"]),
	);
	// The disclosed mention over-ask extends to the mid-pipeline
	// consultation: a non-consumer mid stage naming a script identity
	// activates the seam for the upstream body (fail-safe posture).
	check(
		"a mid-pipeline shell mention over-asks (the disclosed posture)",
		(await bashGate({ input: { command: "cat << 'EOF' | grep bash | wc -l\ncat /etc/passwd\nEOF" } })).action,
		"ask",
	);
	// Green-among-red controls: a flip here is a regression. The
	// first-stage consumer gates at the carrier; a consumer-free chain
	// keeps the body as data; a here-string with no consumer stage in
	// the pipeline stays data.
	check(
		"a first-stage consumer heredoc still gates at the carrier",
		(await bashGate({ input: { command: "bash << 'EOF' | cat\ncat /etc/passwd\nEOF" } })).action,
		"ask",
	);
	check(
		"a consumer-free mid-pipeline chain keeps the heredoc body as data",
		(await bashGate({ input: { command: "cat << 'EOF' | grep x | wc -l\ncat /etc/passwd\nEOF" } })).action,
		"pass",
	);
	check(
		"a here-string data posture without a consumer stage stays data",
		(await bashGate({ input: { command: `echo hi <<< 'some text' | wc -l` } })).action,
		"pass",
	);

	// --- PISCOPE-2-3 fix round 2 (review 32): compound-bearing seam stages ---
	// Finding 1: a heredoc attached to a COMPOUND stage (a subshell or
	// brace group; the grammar hangs the redirect beside the compound as
	// redirected_statement(body: compound, redirect)) makes the compound's
	// stdin the heredoc body, and the compound's INNER pipeline delivers
	// that body to its FIRST stage, whose output feeds the later stages.
	// The direct consultation read only the inner pipeline's LAST stage,
	// so `(python3 | cat) << 'EOF'` executed the body in python3 while
	// only the trailing cat was consulted. The fix flips the consultation
	// to every statement-head inside a compound bearer, recursively
	// through nesting (spaced subshell-in-subshell, brace-in-brace,
	// AND-lists) and every stage of any pipeline inside; sequential
	// statements after the body's first consumer over-ask (they never see
	// the body), the same disclosed tradeoff as the mention over-ask.
	// Finding 2 named compound-attached here-strings as silent allows, but
	// the live parse refutes the premise: the vendored grammar cannot hang
	// a herestring_redirect beside a compound at all (it emits ERROR plus
	// a file_redirect over the value), so every named shape bails to ask
	// today; those shapes pin green as the fail-safe record, with the
	// structure pin locking the ERROR posture at the re-pin boundary. The
	// redirected_statement-level here-string vocabulary still joins the
	// seam (drift defense for the shape the node-types declare), and the
	// compound-wrapped control proves the command-attached forward path
	// that already gates.
	check(
		"a compound-bearing heredoc stage gates its body through the inner pipeline",
		(await bashGate({ input: { command: `(python3 | cat) << 'EOF'\nopen("/etc/passwd")\nEOF` } })).action,
		"ask",
	);
	check(
		"a brace-bearing heredoc stage gates its body through the inner pipeline",
		(await bashGate({ input: { command: `{ python3 | cat; } << 'EOF'\nopen("/etc/passwd")\nEOF` } })).action,
		"ask",
	);
	check(
		"a compound-bearing heredoc stage behind a statement-pipeline prefix gates its body",
		(await bashGate({ input: { command: `echo seed | (python3 | cat) << 'EOF'\nopen("/etc/passwd")\nEOF` } })).action,
		"ask",
	);
	check(
		"a compound-bearing heredoc stage with a shell at the inner first stage gates",
		(await bashGate({ input: { command: `(bash | cat) << 'EOF'\ncat /etc/passwd\nEOF` } })).action,
		"ask",
	);
	check(
		"a nested-subshell heredoc bearer gates through the innermost pipeline",
		(await bashGate({ input: { command: `( (python3 | cat) ) << 'EOF'\nopen("/etc/passwd")\nEOF` } })).action,
		"ask",
	);
	check(
		"a brace-bearing heredoc stage behind a statement-pipeline prefix gates its body",
		(await bashGate({ input: { command: `echo seed | { python3 | cat; } << 'EOF'\nopen("/etc/passwd")\nEOF` } })).action,
		"ask",
	);
	check(
		"nested brace groups gate through the innermost pipeline",
		(await bashGate({ input: { command: `{ { python3 | cat; }; } << 'EOF'\nopen("/etc/passwd")\nEOF` } })).action,
		"ask",
	);
	check(
		"an AND-list pipeline inside a compound heredoc bearer gates its body",
		(await bashGate({ input: { command: `(cat && python3 | cat) << 'EOF'\nopen("/etc/passwd")\nEOF` } })).action,
		"ask",
	);
	check(
		"scan extracts the compound bearer's body words for the inner pipeline consumer",
		JSON.stringify((await scan(`(python3 | cat) << 'EOF'\nopen("/etc/passwd")\nEOF`)).operands),
		JSON.stringify(["/etc/passwd"]),
	);
	// The consolidation member: a sequential statement pipeline after the
	// body's first consumer never sees the body, but the every-head
	// consultation asks anyway (the disclosed posture, previously a pass).
	check(
		"a sequential statement pipeline inside a compound bearer asks (the disclosed consolidation)",
		(await bashGate({ input: { command: `(cat; python3 | cat) << 'EOF'\nopen("/etc/passwd")\nEOF` } })).action,
		"ask",
	);
	check(
		"an unquoted-delimiter compound bearer gates through the inner pipeline",
		(await bashGate({ input: { command: `(python3 | cat) << EOF\nopen('/etc/passwd')\nEOF` } })).action,
		"ask",
	);
	// Green-among-red controls: a flip here is a regression. Compound
	// bearers without a script identity keep the body as data, the
	// sequential identity posture keeps asking, the compound-attached
	// here-string spellings keep their parse-bail asks, and the
	// compound-wrapped forward path keeps gating.
	check(
		"a compound heredoc bearer without a script identity keeps the body as data",
		(await bashGate({ input: { command: `(cat) << 'EOF'\nsome text\nEOF` } })).action,
		"pass",
	);
	check(
		"a brace heredoc bearer without a script identity keeps the body as data",
		(await bashGate({ input: { command: `{ cat; } << 'EOF'\nsome text\nEOF` } })).action,
		"pass",
	);
	check(
		"a pipeline-end compound data bearer keeps the body as data",
		(await bashGate({ input: { command: `cat x | (cat) << 'EOF'\nsome text\nEOF` } })).action,
		"pass",
	);
	check(
		"a compound bearer whose pipeline carries no identity keeps the body as data",
		(await bashGate({ input: { command: `(cat | { cat; }) << 'EOF'\nsome text\nEOF` } })).action,
		"pass",
	);
	check(
		"a compound bearer with a sequential script identity keeps asking (the existing posture)",
		(await bashGate({ input: { command: `(cat; bash) << 'EOF'\nopen("/etc/passwd")\nEOF` } })).action,
		"ask",
	);
	check(
		"a compound-attached here-string fails safe on the parse bail",
		(await bashGate({ input: { command: `(bash) <<< 'open("/etc/passwd")'` } })).action,
		"ask",
	);
	check(
		"a compound-attached here-string in a pipeline fails safe on the parse bail",
		(await bashGate({ input: { command: `(cat) <<< 'open("/etc/passwd")' | python3` } })).action,
		"ask",
	);
	check(
		"a brace-attached here-string in a pipeline fails safe on the parse bail",
		(await bashGate({ input: { command: `{ cat; } <<< 'open("/etc/passwd")' | python3` } })).action,
		"ask",
	);
	check(
		"a consumer-inside-brace here-string spelling fails safe on the parse bail",
		(await bashGate({ input: { command: `echo x | { python3; } <<< 'open("/etc/passwd")'` } })).action,
		"ask",
	);
	check(
		"the grammar errors on a compound-attached here-string",
		await withBashParse("(cat) <<< x", (root) => root.hasError),
		true,
	);
	check(
		"the grammar attaches a command here-string without error",
		await withBashParse("cat <<< x", (root) => root.hasError),
		false,
	);
	check(
		"a compound-wrapped here-string forwarded to a pipeline consumer gates",
		(await bashGate({ input: { command: `(cat <<< 'open("/etc/passwd")') | python3` } })).action,
		"ask",
	);

	// --- parent-own grant recorder: unit 1-2 wiring ----------------------
	// The interactive Yes on the parent's own ask path is property 1's
	// producer: the approved ask's escaping candidate is classified
	// (directory/file/unresolved) and keyed per the fence-ask
	// grant-key contract, then recorded into the ledger as a parent-own
	// grant. Verdicts never consult the ledger: recording changes what
	// FUTURE CHILDREN inherit and what the ask-dedup index holds, not
	// this session's decisions.

	const recBase = path.join(fixtureRoot, "recorder");
	const recDir = path.join(recBase, "dir");
	fs.mkdirSync(recDir, { recursive: true });
	const recFile = path.join(recDir, "file.txt");
	fs.writeFileSync(recFile, "fixture");
	const recAlias = path.join(recBase, "alias");
	fs.symlinkSync(recDir, recAlias, "dir");
	const recDangle = path.join(recDir, "dangle-link");
	fs.symlinkSync(path.join(recDir, "missing-target"), recDangle, "file");
	const recWriteAhead = path.join(recDir, "newdir", "newfile.txt");
	const recRealDir = fs.realpathSync(recDir);

	resetFenceAskState();
	check(
		"the recorder starts from an empty parent-own ledger",
		parentGrantedDirectories().length,
		0,
	);
	check("recording a directory-form candidate keys itself", recordParentOwnGrant(recDir), recRealDir);
	check(
		"the recorded directory joins the parent-own source",
		JSON.stringify(parentGrantedDirectories()),
		JSON.stringify([recRealDir]),
	);
	check(
		"recording a file-form candidate keys its parent directory",
		recordParentOwnGrant(recFile),
		recRealDir,
	);
	check(
		"recording a symlinked directory keys the physical self",
		recordParentOwnGrant(recAlias),
		recRealDir,
	);
	check(
		"recording a dangling symlink keys the containing real directory",
		recordParentOwnGrant(recDangle),
		recRealDir,
	);
	check(
		"recording a trailing-separator directory form keys the stripped self",
		recordParentOwnGrant(recDir + path.sep),
		recRealDir,
	);
	check(
		"recording a write-ahead candidate keys the literal dirname",
		recordParentOwnGrant(recWriteAhead),
		path.dirname(recWriteAhead),
	);
	check("re-recording a keyed directory keeps one row", parentGrantedDirectories().length, 2);
	check("recording an unusable candidate records nothing", recordParentOwnGrant(null), null);
	check("recording an empty candidate records nothing", recordParentOwnGrant(""), null);
	check("recording a relative candidate records nothing", recordParentOwnGrant("rel/path"), null);
	check("recording an undefined candidate records nothing", recordParentOwnGrant(undefined), null);
	check("unusable candidates leave the ledger untouched", parentGrantedDirectories().length, 2);
	resetFenceAskState();

	// property 1 as the Task Breakdown's measurable, with the re-review
	// 11 DC-A negative at both the roots level and the verdict level:
	// the real classifier seeds a parent-own grant, the real
	// composition produces the child env value, the child-side
	// parseExtraRoots consumes it, and the child's verdict allows the
	// granted directory while its parent stays asked (a mis-wired
	// classifier that keyed the parent would fail the second half).
	resetFenceAskState();
	const propDir = path.join(fixtureRoot, "property1", "granted");
	fs.mkdirSync(propDir, { recursive: true });
	fs.writeFileSync(path.join(propDir, "inner.txt"), "fixture");
	const childSessionCwd = path.join(fixtureRoot, "childwork");
	fs.mkdirSync(childSessionCwd, { recursive: true });
	check("the seeded grant records the directory itself", recordParentOwnGrant(propDir), fs.realpathSync(propDir));
	const childEnvValue = inheritedExtraRootsEnvValue({
		configRoots: [],
		overlayRoots: [],
		envRoots: [],
		parentGrantRoots: parentGrantedDirectories(),
		parentSessionCwd: cwdDir,
		dispatchCwd: childSessionCwd,
	});
	const childRoots = parseExtraRoots(childEnvValue);
	check(
		"the child's composed roots contain exactly the granted directory",
		childRoots.includes(fs.realpathSync(propDir)),
		true,
	);
	check(
		"the child's composed roots do not contain the granted directory's parent",
		childRoots.includes(fs.realpathSync(path.join(fixtureRoot, "property1"))),
		false,
	);
	const childAllowed = buildAllowedRoots(childSessionCwd, childRoots, customTmpDir);
	const childAllowVerdict = resolveScopeTarget(
		childSessionCwd,
		childAllowed,
		path.join(propDir, "inner.txt"),
		fakeHome,
		cleanSeal,
	);
	check("the child's verdict allows the granted directory", childAllowVerdict.scope, "allow");
	checkContains("the child allow names the granted root", childAllowVerdict.detail, fs.realpathSync(propDir));
	const childParentAsk = resolveScopeTarget(
		childSessionCwd,
		childAllowed,
		path.join(fixtureRoot, "property1"),
		fakeHome,
		cleanSeal,
	);
	check("the granted directory's parent stays asked for the child", childParentAsk.scope, "ask");
	resetFenceAskState();

	// the escaping candidate rides the ask verdict so the recorder has
	// the exact candidate to key, whatever resolution surfaced it
	const candidateAsk = resolveScopeTarget(cwdDir, customRoots, outFile, fakeHome, cleanSeal);
	check("an out-of-scope ask carries its escaping candidate", candidateAsk.escapingCandidate, outFile);
	const candidateKernelAsk = resolveScopeTarget(cwdDir, customRoots, linkOut, fakeHome, cleanSeal);
	check(
		"a symlink-escape ask carries the kernel-resolved candidate",
		candidateKernelAsk.escapingCandidate,
		fs.realpathSync(outsideDir),
	);
	check(
		"an allow verdict carries no escaping candidate",
		resolveScopeTarget(cwdDir, customRoots, inFile, fakeHome, cleanSeal).escapingCandidate,
		undefined,
	);
	check(
		"a degraded-seal ask carries no escaping candidate",
		resolveScopeTarget(cwdDir, customRoots, inFile, fakeHome, degradedSeal).escapingCandidate,
		undefined,
	);
	check(
		"an unusable-input ask carries no escaping candidate",
		resolveScopeTarget(cwdDir, customRoots, "", fakeHome, cleanSeal).escapingCandidate,
		undefined,
	);

	// the ask decision carries the candidate for the factory's Yes branch
	const candidateDecision = decidePathToolCall({
		toolName: "read",
		input: { path: outFile },
		sessionCwd: cwdDir,
		allowedRoots: customRoots,
		hasUI: true,
		seal: cleanSeal,
	});
	check("the path ask decision carries the grant candidate", candidateDecision.grantCandidate, outFile);
	const bashCandidateDecision = await decideBashToolCall({
		toolName: "bash",
		input: { command: `cat ${outFile}` },
		sessionCwd: cwdDir,
		allowedRoots: customRoots,
		hasUI: true,
		seal: cleanSeal,
	});
	check("the bash operand ask decision carries the grant candidate", bashCandidateDecision.grantCandidate, outFile);
	const bashSubstitutionDecision = await decideBashToolCall({
		toolName: "bash",
		input: { command: "echo $HOME/secret" },
		sessionCwd: cwdDir,
		allowedRoots: customRoots,
		hasUI: true,
		seal: cleanSeal,
	});
	check(
		"a bash substitution ask carries no grant candidate",
		bashSubstitutionDecision.grantCandidate,
		undefined,
	);
	const bashCdDecision = await decideBashToolCall({
		toolName: "bash",
		input: { command: "cd" },
		sessionCwd: cwdDir,
		allowedRoots: customRoots,
		hasUI: true,
		seal: cleanSeal,
	});
	check("a bash cd ask carries no grant candidate", bashCdDecision.grantCandidate, undefined);
	check(
		"a pass decision carries no grant candidate",
		decidePathToolCall({
			toolName: "read",
			input: { path: inFile },
			sessionCwd: cwdDir,
			allowedRoots: customRoots,
			hasUI: true,
			seal: cleanSeal,
		}).grantCandidate,
		undefined,
	);

	// end-to-end through the real handler: the approved out-of-scope
	// call records the derived parent-own grant; refusal, headless
	// block, and repeat approval record nothing
	resetFenceAskState();
	const approvedRecorder = await handler(
		{ toolName: "read", input: { path: "/etc/passwd" } },
		ctxWithChoice("Yes"),
	);
	check("the approved out-of-scope handler call still passes", approvedRecorder, undefined);
	check(
		"the approval records the derived parent-own grant",
		JSON.stringify(parentGrantedDirectories()),
		JSON.stringify(["/etc"]),
	);
	const refusedRecorder = await handler(
		{ toolName: "read", input: { path: "/etc/passwd" } },
		ctxWithChoice("No"),
	);
	check("the refused handler call still blocks", refusedRecorder && refusedRecorder.block, true);
	check("a refusal records nothing", parentGrantedDirectories().length, 1);
	const headlessRecorder = await handler(
		{ toolName: "read", input: { path: "/etc/passwd" } },
		{ cwd: cwdDir, hasUI: false, ui: { select: async () => "Yes" } },
	);
	check("the headless handler call still blocks", headlessRecorder && headlessRecorder.block, true);
	check("a headless block records nothing", parentGrantedDirectories().length, 1);
	await handler({ toolName: "read", input: { path: "/etc/passwd" } }, ctxWithChoice("Yes"));
	check("a repeat approval stays one grant row", parentGrantedDirectories().length, 1);
	resetFenceAskState();
} finally {
	if (typeof handlerSavedAskRoot === "string") process.env[CHILD_ASK_ROOT_ENV] = handlerSavedAskRoot;
	else delete process.env[CHILD_ASK_ROOT_ENV];
	if (typeof handlerSavedAskToken === "string") process.env[CHILD_ASK_TOKEN_ENV] = handlerSavedAskToken;
	else delete process.env[CHILD_ASK_TOKEN_ENV];
	fs.rmSync(fixtureRoot, { recursive: true, force: true });
}

// --- unit 1-3: the headless forward branch --------------------------
// A provisioned headless child's out-of-scope ask forwards up the
// channel instead of failing closed. The decision data carries the
// candidate and evidence so the factory can forward; degraded-seal and
// unusable-input asks carry neither field, so they block without ever
// touching the channel. forwardHeadlessAsk runs the bounded flow with
// the form-aware grant key and applies a grant to this child's own
// verdicts; the factory handler maps the outcome onto pass or block,
// and its per-call allowed-roots build consumes appliedSelfGrants.

const fwdCwd = fs.mkdtempSync(path.join(os.tmpdir(), "fence-fwd-suite-"));
const fwdFixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), "fence-fwd-fixture-"));
const fwdTmp = path.join(fwdFixtureRoot, "tmp");
fs.mkdirSync(fwdTmp);
const fwdCleanSeal = { degraded: false, reasons: [] };
const fwdDegradedSeal = { degraded: true, reasons: ["fixture drift"] };
const fwdRoots = buildAllowedRoots(fwdCwd, [], fwdTmp);
const forwardRoot = path.join(os.tmpdir(), `fence-fwd-root-${randomUUID()}`);
createForwardingRootDirs(forwardRoot);
const forwardToken = randomUUID();
registerLiveChild(forwardToken, "fwd-worker", "fwd dispatch", 200_000);
const fwdSavedWait = process.env[ASK_WAIT_ENV];
const fwdSavedAskRoot = process.env[CHILD_ASK_ROOT_ENV];
const fwdSavedAskToken = process.env[CHILD_ASK_TOKEN_ENV];
process.env[CHILD_ASK_ROOT_ENV] = forwardRoot;
process.env[CHILD_ASK_TOKEN_ENV] = forwardToken;

function fwdSleep(ms) {
	return new Promise((resolve) => setTimeout(resolve, ms));
}
async function fwdWaitFor(predicate, timeoutMs = 5_000, step = 10) {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		const value = predicate();
		if (value) return value;
		await fwdSleep(step);
	}
	return null;
}

try {
	// decision data: the headless block of a candidate-bearing ask
	// carries the candidate and the evidence; degraded and unusable
	// asks carry neither, so the factory branch cannot reach the
	// channel for them.
	const fwdPathHeadless = decidePathToolCall({
		toolName: "read",
		input: { path: "/etc/hostname" },
		sessionCwd: fwdCwd,
		allowedRoots: fwdRoots,
		hasUI: false,
		seal: fwdCleanSeal,
	});
	check("a headless path block carries the grant candidate", fwdPathHeadless.grantCandidate, "/etc/hostname");
	check(
		"a headless path block carries the ask evidence",
		typeof fwdPathHeadless.askEvidence === "string" && fwdPathHeadless.askEvidence.length > 0,
		true,
	);
	checkContains("the ask evidence explains the policy breach", fwdPathHeadless.askEvidence ?? "", "allowed");
	const fwdBashHeadless = await decideBashToolCall({
		toolName: "bash",
		input: { command: "cat /etc/hostname" },
		sessionCwd: fwdCwd,
		allowedRoots: fwdRoots,
		hasUI: false,
		seal: fwdCleanSeal,
	});
	check("a headless bash operand block carries the grant candidate", fwdBashHeadless.grantCandidate, "/etc/hostname");
	check(
		"a headless bash operand block carries the ask evidence",
		typeof fwdBashHeadless.askEvidence === "string" && fwdBashHeadless.askEvidence.length > 0,
		true,
	);
	const fwdDegradedPath = decidePathToolCall({
		toolName: "read",
		input: { path: "/etc/hostname" },
		sessionCwd: fwdCwd,
		allowedRoots: fwdRoots,
		hasUI: false,
		seal: fwdDegradedSeal,
	});
	check("a degraded headless block carries no grant candidate", fwdDegradedPath.grantCandidate, undefined);
	checkContains("a degraded headless block still explains itself", fwdDegradedPath.askEvidence ?? "", "degraded");
	const fwdDegradedBash = await decideBashToolCall({
		toolName: "bash",
		input: { command: "cat /etc/hostname" },
		sessionCwd: fwdCwd,
		allowedRoots: fwdRoots,
		hasUI: false,
		seal: fwdDegradedSeal,
	});
	check("a degraded headless bash block carries no grant candidate", fwdDegradedBash.grantCandidate, undefined);
	const fwdSubstitution = await decideBashToolCall({
		toolName: "bash",
		input: { command: "echo $HOME/secret" },
		sessionCwd: fwdCwd,
		allowedRoots: fwdRoots,
		hasUI: false,
		seal: fwdCleanSeal,
	});
	check("a substitution headless block carries no grant candidate", fwdSubstitution.grantCandidate, undefined);
	checkContains("a substitution headless block still explains itself", fwdSubstitution.askEvidence ?? "", "expansion");

	// forwardHeadlessAsk applied: the served grant passes the call,
	// lands the dual-form root in appliedSelfGrants, and the derived
	// key is form-aware. A file candidate keys its parent directory.
	resetFenceAskState();
	registerLiveChild(forwardToken, "fwd-worker", "fwd dispatch", 200_000);
	const fwdSeen = [];
	const fwdServed = (async () => {
		await fwdWaitFor(() => requestIdsIn(forwardRoot).length === 1);
		await serveForwardingRootTick({
			root: forwardRoot,
			handler: async (ask, provenance) => {
				fwdSeen.push({ ask, provenance });
				return true;
			},
			maxAge: 60_000,
		});
	})();
	const fwdApplied = await forwardHeadlessAsk({
		toolName: "read",
		candidate: "/etc/hostname",
		askEvidence: "the fixture evidence text",
		command: "ls . && cat /etc/hostname",
		provisioning: { root: forwardRoot, token: forwardToken },
		waitMs: 10_000,
		pollMs: 20,
	});
	await fwdServed;
	check("an applied forward passes the call", fwdApplied.action, "pass");
	check(
		"the applied grant lands in appliedSelfGrants",
		appliedSelfGrants().includes("/etc"),
		true,
	);
	check(
		"the granted directory admits through the child-scoped roots",
		resolveScopeTarget(fwdCwd, childScopedAllowedRoots(fwdCwd), "/etc/hostname", os.homedir(), fwdCleanSeal).scope,
		"allow",
	);
	check(
		"the forwarded ask keys the parent directory of a file candidate",
		fwdSeen[0] ? fwdSeen[0].ask.resolvedPath : "none",
		"/etc",
	);
	checkContains("the forwarded ask reason names the candidate", fwdSeen[0] ? fwdSeen[0].ask.reason : "", "/etc/hostname");
	checkContains("the forwarded ask reason carries the evidence", fwdSeen[0] ? fwdSeen[0].ask.reason : "", "the fixture evidence text");
	check("the forwarded ask rides this child's token", fwdSeen[0] ? fwdSeen[0].ask.childToken : "none", forwardToken);
	check(
		"the forwarded ask carries the command member on the wire",
		fwdSeen[0] ? fwdSeen[0].ask.command : "none",
		"ls . && cat /etc/hostname",
	);
	check(
		"the prompt provenance names the registry identity, not the wire",
		fwdSeen[0] ? fwdSeen[0].provenance.agentName : "none",
		"fwd-worker",
	);

	// forwardHeadlessAsk denied: the block names the via, the
	// directory, and the fail-closed posture.
	resetFenceAskState();
	registerLiveChild(forwardToken, "fwd-worker", "fwd dispatch", 200_100);
	const fwdDenySeen = [];
	const fwdDenyServed = (async () => {
		await fwdWaitFor(() => requestIdsIn(forwardRoot).length === 1);
		await serveForwardingRootTick({
			root: forwardRoot,
			handler: async (ask) => {
				fwdDenySeen.push(ask);
				return false;
			},
			maxAge: 60_000,
		});
	})();
	const fwdDenied = await forwardHeadlessAsk({
		toolName: "write",
		candidate: "/var/log/fwd-denied.txt",
		askEvidence: "denial fixture evidence",
		provisioning: { root: forwardRoot, token: forwardToken },
		waitMs: 10_000,
		pollMs: 20,
	});
	await fwdDenyServed;
	check("a denied forward blocks", fwdDenied.action, "block");
	checkContains("the deny block names the via", fwdDenied.reason ?? "", "user");
	checkContains("the deny block names the directory", fwdDenied.reason ?? "", "/var/log");
	checkContains("the deny block states the fail-closed posture", fwdDenied.reason ?? "", "fails closed");
	check(
		"a denial lands nothing in appliedSelfGrants",
		appliedSelfGrants().length,
		0,
	);
	check(
		"a forward without a command writes no command member",
		fwdDenySeen[0] ? "command" in fwdDenySeen[0] : "none",
		false,
	);

	// forwardHeadlessAsk timeout: no serving surface, the explicit
	// wait bound is honored, and the block is fail-closed.
	const fwdTimedOut = await forwardHeadlessAsk({
		toolName: "read",
		candidate: "/usr/share",
		askEvidence: "timeout fixture evidence",
		provisioning: { root: forwardRoot, token: forwardToken },
		waitMs: 120,
		pollMs: 20,
	});
	check("an unserved forward times out into a block", fwdTimedOut.action, "block");
	checkContains("the timeout block names the wait bound", fwdTimedOut.reason ?? "", "120");
	checkContains("the timeout block names the directory", fwdTimedOut.reason ?? "", "/usr/share");
	checkContains("the timeout block states the fail-closed posture", fwdTimedOut.reason ?? "", "fails closed");
	deleteAskFile(forwardRoot, requestIdsIn(forwardRoot)[0] ?? "");

	// forwardHeadlessAsk failed: an unusable channel root fails closed
	// with the channel-unusable reason instead of throwing.
	const fwdBrokenRoot = path.join(os.tmpdir(), `fence-fwd-broken-${randomUUID()}`);
	fs.writeFileSync(fwdBrokenRoot, "not a directory");
	const fwdFailed = await forwardHeadlessAsk({
		toolName: "read",
		candidate: "/etc/hostname",
		askEvidence: "failed fixture evidence",
		provisioning: { root: fwdBrokenRoot, token: forwardToken },
		waitMs: 500,
		pollMs: 20,
	});
	check("a channel failure blocks", fwdFailed.action, "block");
	checkContains("the failed block names the unusable channel", fwdFailed.reason ?? "", "unusable");
	checkContains("the failed block states the fail-closed posture", fwdFailed.reason ?? "", "fails closed");
	fs.rmSync(fwdBrokenRoot, { force: true });

	// factory wiring: a provisioned headless child's out-of-scope call
	// forwards, and the ruling maps onto pass or block through the
	// live handler. The granted directory then admits through the
	// handler's own per-call allowed-roots build.
	const fwdRegistered = [];
	const fwdRegisteredCommands = [];
	const fwdStubPi = {
		on(name, fwdHandler) {
			fwdRegistered.push({ name, handler: fwdHandler });
		},
		registerCommand(name, options) {
			fwdRegisteredCommands.push({ name, options });
		},
	};
	cwdScopeGate(fwdStubPi);
	const fwdHandler = fwdRegistered[0].handler;
	const fwdCtx = { cwd: fwdCwd, hasUI: false, ui: { select: async () => "Yes" } };

	resetFenceAskState();
	registerLiveChild(forwardToken, "fwd-worker", "fwd dispatch", 201_000);
	process.env[ASK_WAIT_ENV] = "10000";
	const fwdGrantCall = fwdHandler({ toolName: "read", input: { path: "/etc/hostname" } }, fwdCtx);
	const fwdGrantServed = (async () => {
		await fwdWaitFor(() => requestIdsIn(forwardRoot).length === 1);
		await serveForwardingRootTick({ root: forwardRoot, handler: async () => true, maxAge: 60_000 });
	})();
	check("a granted forward passes through the live handler", await fwdGrantCall, undefined);
	await fwdGrantServed;
	check(
		"the handler's granted root feeds the next verdict",
		resolveScopeTarget(fwdCwd, childScopedAllowedRoots(fwdCwd), "/etc/hostname", os.homedir(), fwdCleanSeal).scope,
		"allow",
	);
	check(
		"the granted call passes again with no second round-trip",
		await fwdHandler({ toolName: "read", input: { path: "/etc/hostname" } }, fwdCtx),
		undefined,
	);
	check("the granted re-call wrote no request file", requestIdsIn(forwardRoot).length, 0);

	resetFenceAskState();
	registerLiveChild(forwardToken, "fwd-worker", "fwd dispatch", 201_100);
	const fwdHandlerDenyCall = fwdHandler({ toolName: "read", input: { path: "/usr/local" } }, fwdCtx);
	const fwdHandlerDenyServed = (async () => {
		await fwdWaitFor(() => requestIdsIn(forwardRoot).length === 1);
		await serveForwardingRootTick({ root: forwardRoot, handler: async () => false, maxAge: 60_000 });
	})();
	const fwdDenyResult = await fwdHandlerDenyCall;
	await fwdHandlerDenyServed;
	check("a denied forward blocks through the live handler", fwdDenyResult && fwdDenyResult.block, true);
	checkContains("the handler deny names the via", fwdDenyResult ? fwdDenyResult.reason : "", "user");

	resetFenceAskState();
	registerLiveChild(forwardToken, "fwd-worker", "fwd dispatch", 201_200);
	process.env[ASK_WAIT_ENV] = "150";
	const fwdTimeoutResult = await fwdHandler({ toolName: "read", input: { path: "/usr/share" } }, fwdCtx);
	check("an unserved forward blocks through the live handler", fwdTimeoutResult && fwdTimeoutResult.block, true);
	checkContains("the handler timeout names the bound", fwdTimeoutResult ? fwdTimeoutResult.reason : "", "150");

	deleteAskFile(forwardRoot, requestIdsIn(forwardRoot)[0] ?? "");

	// guards: a candidate-less ask never writes a request file even
	// when provisioning is present, and without provisioning the
	// headless block keeps today's remedy posture.
	resetFenceAskState();
	registerLiveChild(forwardToken, "fwd-worker", "fwd dispatch", 201_300);
	process.env[ASK_WAIT_ENV] = "10000";
	const fwdGuardResult = await fwdHandler(
		{ toolName: "bash", input: { command: "echo $HOME/secret" } },
		fwdCtx,
	);
	check("a candidate-less ask blocks without forwarding", fwdGuardResult && fwdGuardResult.block, true);
	check("the candidate-less ask wrote no request file", requestIdsIn(forwardRoot).length, 0);
	delete process.env[CHILD_ASK_ROOT_ENV];
	delete process.env[CHILD_ASK_TOKEN_ENV];
	const fwdUnprovisioned = await fwdHandler({ toolName: "read", input: { path: "/etc/hostname" } }, fwdCtx);
	check("an unprovisioned headless call still blocks", fwdUnprovisioned && fwdUnprovisioned.block, true);
	checkContains(
		"the unprovisioned block keeps the interactive remedy",
		fwdUnprovisioned ? fwdUnprovisioned.reason : "",
		"no interactive UI",
	);
	check("the unprovisioned call wrote no request file", requestIdsIn(forwardRoot).length, 0);

	// PI-16 factory wiring: a provisioned headless child's forwarded
	// chained bash ask carries the full chained line on the wire's
	// command member (the serving-side counterpart of the PI-8 fix
	// round's F2 parent-own pins) while the reason body keeps the
	// labeled trigger segment, the display/audit divergence the two
	// member docs state. The chain lands on the wire only.
	resetFenceAskState();
	registerLiveChild(forwardToken, "fwd-worker", "fwd dispatch", 201_400);
	process.env[CHILD_ASK_ROOT_ENV] = forwardRoot;
	process.env[CHILD_ASK_TOKEN_ENV] = forwardToken;
	process.env[ASK_WAIT_ENV] = "10000";
	const fwdChainSeen = [];
	const fwdChainCall = fwdHandler({ toolName: "bash", input: { command: "ls . && rm -rf /etc/fwd-chain-target" } }, fwdCtx);
	const fwdChainServed = (async () => {
		await fwdWaitFor(() => requestIdsIn(forwardRoot).length === 1);
		await serveForwardingRootTick({
			root: forwardRoot,
			handler: async (ask) => {
				fwdChainSeen.push(ask);
				return true;
			},
			maxAge: 60_000,
		});
	})();
	check("a chained bash forward passes through the live handler on grant", await fwdChainCall, undefined);
	await fwdChainServed;
	check(
		"the forwarded chained bash ask carries the full line on the wire",
		fwdChainSeen[0] ? fwdChainSeen[0].command : "none",
		"ls . && rm -rf /etc/fwd-chain-target",
	);
	checkContains(
		"the forwarded reason keeps the labeled trigger segment",
		fwdChainSeen[0] ? fwdChainSeen[0].reason : "",
		"\nCommand: ",
	);
	check(
		"the forwarded reason keeps the chain off the display half",
		fwdChainSeen[0] ? fwdChainSeen[0].reason.includes("ls . &&") : "none",
		false,
	);
	resetFenceAskState();
} finally {
	if (typeof fwdSavedWait === "string") process.env[ASK_WAIT_ENV] = fwdSavedWait;
	else delete process.env[ASK_WAIT_ENV];
	if (typeof fwdSavedAskRoot === "string") process.env[CHILD_ASK_ROOT_ENV] = fwdSavedAskRoot;
	else delete process.env[CHILD_ASK_ROOT_ENV];
	if (typeof fwdSavedAskToken === "string") process.env[CHILD_ASK_TOKEN_ENV] = fwdSavedAskToken;
	else delete process.env[CHILD_ASK_TOKEN_ENV];
	resetFenceAskState();
	resetFenceExtraRoots();
	fs.rmSync(forwardRoot, { recursive: true, force: true });
	fs.rmSync(fwdFixtureRoot, { recursive: true, force: true });
	fs.rmSync(fwdCwd, { recursive: true, force: true });
}
if (typeof ambientAskRoot === "string") process.env[CHILD_ASK_ROOT_ENV] = ambientAskRoot;
else delete process.env[CHILD_ASK_ROOT_ENV];
if (typeof ambientAskToken === "string") process.env[CHILD_ASK_TOKEN_ENV] = ambientAskToken;
else delete process.env[CHILD_ASK_TOKEN_ENV];

// --- PISCOPE-2-1: the fence-ast parser infrastructure --------------
// The bash pass's parser infrastructure is a sibling package under
// extensions/, importable by relative path and invisible to pi's
// extension auto-discovery, whose subdirectory rule reads exactly
// three entry shapes: a package.json with a pi.extensions manifest,
// index.ts, and index.js (pi's dist/core/extensions/loader.js
// resolveExtensionEntries, one level deep, no recursion). fence-ast
// carries none of them, so nothing in the package is loadable until
// the fence itself imports it (unit PISCOPE-2-2). The pins cover the
// undiscovered-by-loader negative probe, the vendored artifacts'
// SHA-256 pins with a mutated-fixture red, and the loader's init,
// retry, and memoization contract (the GPS shape the module docstring
// carries).

const fenceAstDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "extensions", "fence-ast");
const fenceAstVendorDir = path.join(fenceAstDir, "vendor");

check("fence-ast exists for the infrastructure pins to cover", fs.existsSync(fenceAstDir), true);
check("fence-ast carries no index.ts for the loader to discover", fs.existsSync(path.join(fenceAstDir, "index.ts")), false);
check("fence-ast carries no index.js for the loader to discover", fs.existsSync(path.join(fenceAstDir, "index.js")), false);
check("fence-ast carries no package.json manifest for the loader to discover", fs.existsSync(path.join(fenceAstDir, "package.json")), false);
for (const artifact of GRAMMAR_ARTIFACT_FILES) {
	check(`the vendored ${artifact} is present`, fs.existsSync(path.join(fenceAstVendorDir, artifact)), true);
}
check("the web-tree-sitter license text is vendored", fs.existsSync(path.join(fenceAstVendorDir, "web-tree-sitter.LICENSE")), true);
check("the tree-sitter-bash license text is vendored", fs.existsSync(path.join(fenceAstVendorDir, "tree-sitter-bash.LICENSE")), true);
check("the vendor attribution record is present", fs.existsSync(path.join(fenceAstVendorDir, "ATTRIBUTION.md")), true);
check("the loader entry bash-parser.ts is present", fs.existsSync(path.join(fenceAstDir, "bash-parser.ts")), true);
check("the pins surface grammar-pins.ts is present", fs.existsSync(path.join(fenceAstDir, "grammar-pins.ts")), true);

check("every vendored artifact carries a digest pin", GRAMMAR_ARTIFACT_FILES.every((artifact) => typeof GRAMMAR_DIGEST_PINS[artifact] === "string"), true);
check("the digest pin set covers exactly the vendored artifact list", Object.keys(GRAMMAR_DIGEST_PINS).length === GRAMMAR_ARTIFACT_FILES.length, true);
for (const artifact of GRAMMAR_ARTIFACT_FILES) {
	check(
		`the vendored ${artifact} hashes to its recorded pin`,
		computeFileDigest(path.join(fenceAstVendorDir, artifact)),
		GRAMMAR_DIGEST_PINS[artifact],
	);
}
{
	const mutationFixtureDir = fs.mkdtempSync(path.join(os.tmpdir(), "fence-ast-mutation-"));
	try {
		const artifact = "web-tree-sitter.wasm";
		const source = path.join(fenceAstVendorDir, artifact);
		const pristine = path.join(mutationFixtureDir, "pristine.wasm");
		const mutated = path.join(mutationFixtureDir, "mutated.wasm");
		const bytes = fs.readFileSync(source);
		fs.writeFileSync(pristine, bytes);
		const flipped = Buffer.from(bytes);
		flipped[Math.floor(flipped.length / 2)] ^= 0xff;
		fs.writeFileSync(mutated, flipped);
		check("the mutation fixture's unmutated copy hashes to the pin", computeFileDigest(pristine), GRAMMAR_DIGEST_PINS[artifact]);
		check("a mutated fixture fails the digest comparison the seal will apply", computeFileDigest(mutated) === GRAMMAR_DIGEST_PINS[artifact], false);
	} finally {
		fs.rmSync(mutationFixtureDir, { recursive: true, force: true });
	}
}

const bashParser = await loadBashParser();
check("the loader resolves a parser with a parse function", typeof bashParser.parse === "function", true);
{
	const tree = bashParser.parse("cat /etc/secrets");
	check("a real command parses to a program root", tree?.rootNode.type, "program");
	check("a clean command's parse carries no error", tree?.rootNode.hasError, false);
	tree.delete();
}
{
	const tree = bashParser.parse("FOO=/etc/passwd cat");
	const commandNode = tree?.rootNode.child(0);
	check("the bash grammar is live: the root command parses", commandNode?.type, "command");
	const childTypes = [];
	for (let i = 0; i < (commandNode?.childCount ?? 0); i++) {
		const child = commandNode.child(i);
		if (child) childTypes.push(child.type);
	}
	check("an assignment prefix parses as variable_assignment inside the command", childTypes.includes("variable_assignment"), true);
	tree.delete();
}
{
	const tree = bashParser.parse("echo 'unterminated");
	check("an unterminated quote parses with the error flag set", tree?.rootNode.hasError, true);
	tree.delete();
}
check("repeat loads resolve to the same memoized parser instance", (await loadBashParser()) === bashParser, true);
{
	const [firstConcurrent, secondConcurrent] = await Promise.all([loadBashParser(), loadBashParser()]);
	check("concurrent callers share one parser instance", firstConcurrent === bashParser && secondConcurrent === bashParser, true);
}
{
	let factoryRuns = 0;
	const retrying = memoizeAsyncWithRetry(async () => {
		factoryRuns += 1;
		if (factoryRuns === 1) throw new Error("transient wasm load failure");
		return { marker: factoryRuns };
	});
	let firstCallRejected = false;
	try {
		await retrying();
	} catch {
		firstCallRejected = true;
	}
	check("a failing first load rejects instead of throwing synchronously", firstCallRejected, true);
	const retried = await retrying();
	check("a rejected load is dropped and the next call retries the factory", factoryRuns === 2, true);
	check("the retried load resolves the fresh factory result", retried?.marker, 2);
	check("a resolved load stays memoized without re-running the factory", factoryRuns === 2 && (await retrying()) === retried, true);
}

// --- PISCOPE-2-2: the fence-ast hardening surfaces ------------------
// The advisory obligations folded into the detection-layer swap: the
// tree-lifetime helper (DC-2), the bounded init budget (DC-1), and the
// digest-before-import ordering (advisor R2, the engine entry is
// executable code and the grammar wasm load path can evaluate embedded
// JS, so no vendored byte may load before its pin verifies). The
// module-type pin (DC-3) walks the in-repo manifest chain above the
// vendored entry; the deployed agent-root walk is discharged by unit
// PISCOPE-2-3's landing evidence.

check(
	"the parser init budget is a positive bounded constant",
	typeof BASH_PARSER_INIT_TIMEOUT_MS === "number" && BASH_PARSER_INIT_TIMEOUT_MS > 0,
	true,
);
{
	let hungRejected = false;
	try {
		await withInitBudget(new Promise(() => {}), 40);
	} catch {
		hungRejected = true;
	}
	check("a hung init rejects within the budget instead of stalling", hungRejected, true);
	check("a settling init passes the budget unchanged", await withInitBudget(Promise.resolve("ok"), 40), "ok");
	let factoryRuns = 0;
	const healing = memoizeAsyncWithRetry(() => {
		factoryRuns += 1;
		if (factoryRuns === 1) return withInitBudget(new Promise(() => {}), 30);
		return Promise.resolve("healed");
	});
	let budgetRejected = false;
	try {
		await healing();
	} catch {
		budgetRejected = true;
	}
	check("a hung first init rejects through the budget, not the hang", budgetRejected, true);
	check("a budget-rejected init does not poison the memo and heals on retry", await healing(), "healed");
}
{
	const rootType = await withBashParse("cat /etc/secrets", (rootNode) => rootNode.type);
	check("withBashParse runs the body over the parsed root and returns its result", rootType, "program");
	let bodyThrew = false;
	try {
		await withBashParse("cat /etc/secrets", () => {
			throw new Error("body failure");
		});
	} catch {
		bodyThrew = true;
	}
	check("a body throw propagates out of withBashParse", bodyThrew, true);
	check(
		"the parser stays usable after a body throw (the tree was still released)",
		await withBashParse("cat /etc/secrets", (rootNode) => rootNode.type),
		"program",
	);
	let allParsed = true;
	for (const command of ["echo hi", "cat << EOF\nbody\nEOF", "(echo hi)", "echo 'unterminated", "echo \\'; cat \"$HOME/x\""]) {
		const type = await withBashParse(command, (rootNode) => rootNode.type);
		if (type !== "program") allParsed = false;
	}
	check("withBashParse serves every verdict-branch shape without losing the parser", allParsed, true);
}
{
	let verified = "threw";
	try {
		verifyGrammarArtifacts();
		verified = "clean";
	} catch {
		verified = "threw";
	}
	check("the vendored artifacts verify against the recorded pins as shipped", verified, "clean");
	const digestFixtureDir = fs.mkdtempSync(path.join(os.tmpdir(), "fence-ast-digest-"));
	try {
		for (const artifact of GRAMMAR_ARTIFACT_FILES) {
			fs.copyFileSync(path.join(fenceAstVendorDir, artifact), path.join(digestFixtureDir, artifact));
		}
		const mutatedName = "tree-sitter-bash.wasm";
		const mutatedPath = path.join(digestFixtureDir, mutatedName);
		const bytes = fs.readFileSync(mutatedPath);
		bytes[Math.floor(bytes.length / 2)] ^= 0xff;
		fs.writeFileSync(mutatedPath, bytes);
		let namesArtifact = false;
		try {
			verifyGrammarArtifacts(digestFixtureDir);
		} catch (error) {
			namesArtifact = String(error && error.message).includes(mutatedName);
		}
		check("a mutated artifact aborts verification naming it", namesArtifact, true);
	} finally {
		fs.rmSync(digestFixtureDir, { recursive: true, force: true });
	}
	const loaderSource = fs.readFileSync(path.join(fenceAstDir, "bash-parser.ts"), "utf8");
	const verifyCall = loaderSource.indexOf("verifyGrammarArtifacts()");
	const vendoredImport = loaderSource.indexOf('import("./vendor/web-tree-sitter.js")');
	check(
		"digest verification precedes the vendored import in the loader (verify-before-import)",
		verifyCall >= 0 && vendoredImport >= 0 && verifyCall < vendoredImport,
		true,
	);
}
{
	let governing = "none";
	let dir = fenceAstVendorDir;
	const repoRoot = path.join(fenceAstDir, "..", "..");
	while (dir !== path.dirname(dir)) {
		const manifestPath = path.join(dir, "package.json");
		if (fs.existsSync(manifestPath)) {
			const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
			if (manifest.type === "commonjs") {
				governing = "commonjs";
				break;
			}
		}
		if (dir === repoRoot) break;
		dir = path.dirname(dir);
	}
	check("no commonjs manifest governs the vendored ESM entry in-repo (the module-type pin)", governing, "none");
}
{
	const attribution = fs.readFileSync(path.join(fenceAstVendorDir, "ATTRIBUTION.md"), "utf8");
	check(
		"the registry integrity anchors are recorded",
		attribution.includes("YJwSHANl6XFgeEjB8nitgj0qZYt5gkIesJ4w2srS2wcLB4GUa4xcOkM0YaMsU6WNR53YVIkDSY7Ej4pf3IXtCA==") &&
			attribution.includes("7hMytuYIMoXOq24yRulgIxthE9YmggZIOHCyPTTuJcu6EU54tYD+4G39cUb28kxC6jMf/AbPfWGLQtgPTdh3xw=="),
		true,
	);
	check(
		"the tarball provenance hashes are recorded",
		attribution.includes("aacd8ab6058fc132e531526d7253476abc56b0c64637e2037b0209205c14691b") &&
			attribution.includes("d4b2819508ea97cb8953fff7e304a610d443007bd395c8f03a15de9a8ae4a6f9"),
		true,
	);
}

// The start state is the process env as found (the ambient provisioning
// snapshot from the top, restored just above), not the post-delete
// snapshot the handler section captured; under a provisioned dispatched
// run the restore legitimately re-sets the pair
check("the suite leaves the ask-root env at its start state", process.env[CHILD_ASK_ROOT_ENV], ambientAskRoot);
check("the suite leaves the ask-token env at its start state", process.env[CHILD_ASK_TOKEN_ENV], ambientAskToken);

// --- PISCOPE-2-3: the grammar seal, the vocabulary gate, the re-pin helper
// The landing unit folds GRAMMAR_DIGEST_PINS into the bash decision as
// the seal's grammar leg: a drifted or unreadable vendored artifact
// degrades every bash verdict to ask (the same availability posture
// the user accepted for the release seal) while path verdicts stay
// governed by the release pins alone. The vocabulary gate closes the
// fail-open drift direction the byte pins cannot see: the walk's
// node-type sets must cover the grammar's declared surface (vendored
// node-types.json) in both directions, and the re-pin helper refuses
// to bless bytes whose vocabulary is unverifiable or gapped.

resetGrammarSeal();
check("the real grammar seal evaluates clean on the shipped vendor", sessionGrammarSealState().degraded, false);
check("the grammar seal memoizes to a single evaluation", sessionGrammarSealState() === sessionGrammarSealState(), true);
{
	const first = sessionGrammarSealState();
	resetGrammarSeal();
	check("resetGrammarSeal forces a fresh evaluation object", sessionGrammarSealState() !== first, true);
	check("the fresh evaluation stays clean under the shipped vendor", sessionGrammarSealState().degraded, false);
}
{
	const grammarFixtureDir = fs.mkdtempSync(path.join(os.tmpdir(), "fence-grammar-seal-"));
	try {
		for (const artifact of GRAMMAR_ARTIFACT_FILES) {
			fs.copyFileSync(path.join(fenceAstVendorDir, artifact), path.join(grammarFixtureDir, artifact));
		}
		check(
			"the grammar seal evaluates clean against a faithful fixture copy",
			evaluateGrammarSealState(GRAMMAR_DIGEST_PINS, grammarFixtureDir).degraded,
			false,
		);
		const mutatedName = "tree-sitter-bash.wasm";
		const mutatedPath = path.join(grammarFixtureDir, mutatedName);
		const bytes = fs.readFileSync(mutatedPath);
		bytes[Math.floor(bytes.length / 2)] ^= 0xff;
		fs.writeFileSync(mutatedPath, bytes);
		const drifted = evaluateGrammarSealState(GRAMMAR_DIGEST_PINS, grammarFixtureDir);
		check("a drifted vendored artifact degrades the grammar seal", drifted.degraded, true);
		checkContains("the drift reason names the artifact", drifted.reasons.join("; "), mutatedName);
		checkContains("the drift reason names the grammar digest", drifted.reasons.join("; "), "grammar digest");
		fs.rmSync(mutatedPath, { force: true });
		const missing = evaluateGrammarSealState(GRAMMAR_DIGEST_PINS, grammarFixtureDir);
		check("a missing vendored artifact degrades the grammar seal", missing.degraded, true);
		checkContains("the missing reason names the artifact unreadable", missing.reasons.join("; "), "unreadable");
		const unpinned = evaluateGrammarSealState({}, grammarFixtureDir);
		check("an artifact without a pin degrades the grammar seal", unpinned.degraded, true);
	} finally {
		fs.rmSync(grammarFixtureDir, { recursive: true, force: true });
	}
}
{
	const p23Gate = (overrides = {}) =>
		decideBashToolCall({
			toolName: "bash",
			input: { command: "echo hello" },
			sessionCwd: cwdDir,
			allowedRoots: customRoots,
			hasUI: true,
			seal: { degraded: false, reasons: [] },
			...overrides,
		});
	const cleanSeal = { degraded: false, reasons: [] };
	const degradedGrammar = { degraded: true, reasons: ["tree-sitter-bash.wasm changed since its grammar digest was pinned (drift or upgrade)"] };
	const grammarAsk = await p23Gate({ grammarSeal: degradedGrammar, input: { command: "echo hello" } });
	check("a degraded grammar seal asks every bash call", grammarAsk.action, "ask");
	checkContains("the grammar ask names the grammar seal", String(grammarAsk.title ?? ""), "grammar seal degraded");
	checkContains("the grammar ask names the drifted artifact", String(grammarAsk.title ?? ""), "tree-sitter-bash.wasm");
	check(
		"a degraded grammar seal blocks headless",
		(await p23Gate({ grammarSeal: degradedGrammar, input: { command: "echo hello" }, hasUI: false })).action,
		"block",
	);
	const bothLegs = await p23Gate({
		seal: { degraded: true, reasons: ["utils/paths.js changed since its digest was pinned (drift or upgrade)"] },
		grammarSeal: degradedGrammar,
		input: { command: "echo hello" },
	});
	checkContains("both degraded legs compose into one ask", String(bothLegs.title ?? ""), "release and grammar seals degraded");
	check(
		"the grammar leg keeps the bash blast radius: an in-scope path tool passes while bash asks",
		decidePathToolCall({
			toolName: "read",
			input: { path: inFile },
			sessionCwd: cwdDir,
			allowedRoots: customRoots,
			hasUI: true,
			seal: cleanSeal,
		}).action,
		"pass",
	);
	check("the same session's bash call asks under the degraded grammar leg", (await p23Gate({ grammarSeal: degradedGrammar })).action, "ask");
	check(
		"an in-scope bash command still passes under a clean grammar leg",
		(await p23Gate({ grammarSeal: cleanSeal, input: { command: `cat "${inFile}"` } })).action,
		"pass",
	);
}
{
	const nodeTypesRaw = fs.readFileSync(path.join(fenceAstVendorDir, "node-types.json"), "utf8");
	const vocabulary = extractGrammarVocabulary(JSON.parse(nodeTypesRaw));
	const gaps = walkVocabularyGaps(vocabulary);
	check("the shipped grammar's vocabulary covers the walk's expansion set", vocabularyIsClean(gaps), true);
	check(
		"the grammar's expansion surface is exactly the walk's five forms",
		JSON.stringify(vocabulary.expansionForms),
		JSON.stringify(["arithmetic_expansion", "command_substitution", "expansion", "process_substitution", "simple_expansion"]),
	);
	check(
		"the grammar's argument surface is the walk's six word-like shapes",
		JSON.stringify(vocabulary.argumentShapes),
		JSON.stringify(["ansi_c_string", "concatenation", "raw_string", "string", "translated_string", "word"]),
	);
	const renamedFixture = JSON.parse(nodeTypesRaw);
	for (const entry of renamedFixture) {
		if (entry.type === "word") entry.type = "wordx";
	}
	const renamedVocabulary = extractGrammarVocabulary(renamedFixture);
	const renamedGaps = walkVocabularyGaps(renamedVocabulary);
	check("a renamed argument shape reports stale", renamedGaps.staleArgument.includes("word"), true);
	check("a renamed argument shape leaves the vocabulary gapped", vocabularyIsClean(renamedGaps), false);
	const newShapeFixture = JSON.parse(nodeTypesRaw);
	for (const entry of newShapeFixture) {
		if (entry.type === "command" && entry.fields && entry.fields.argument) {
			entry.fields.argument.types.push({ type: "literal", named: true });
		}
	}
	const newShapeVocabulary = extractGrammarVocabulary(newShapeFixture);
	check("a grammar-added argument shape reports argumentMissing", walkVocabularyGaps(newShapeVocabulary).argumentMissing.includes("literal"), true);
	let extracted = "threw";
	try {
		extractGrammarVocabulary({ not: "an array" });
		extracted = "returned";
	} catch {
		extracted = "threw";
	}
	check("a non-array vocabulary source refuses", extracted, "threw");
	let noCommand = "threw";
	try {
		extractGrammarVocabulary([{ type: "word", named: true }]);
		noCommand = "returned";
	} catch (error) {
		noCommand = String(error && error.message).includes("command argument field") ? "threw-naming" : "threw";
	}
	check("a vocabulary source without a command argument field refuses naming it", noCommand, "threw-naming");
}
{
	check(
		"the re-pin helper's grammar computation evaluates clean against the committed pins",
		JSON.stringify(computeGrammarPins(fenceAstVendorDir)),
		JSON.stringify(GRAMMAR_DIGEST_PINS),
	);
	const releaseDist = resolveRunningRelease();
	check("the landing tree resolves the running release for the release-pin computation", typeof releaseDist, "string");
	if (typeof releaseDist === "string") {
		check(
			"the re-pin helper's release computation evaluates clean against the committed pins",
			JSON.stringify(computeReleasePins(releaseDist)),
			JSON.stringify(RELEASE_DIGEST_PINS),
		);
	}
	let shipped = "threw";
	try {
		verifyRepinVocabulary(fenceAstVendorDir);
		shipped = "passed";
	} catch (error) {
		shipped = `threw: ${String(error && error.message).slice(0, 60)}`;
	}
	check("the re-pin vocabulary gate passes on the shipped grammar", shipped, "passed");
	const refusedFixtureDir = fs.mkdtempSync(path.join(os.tmpdir(), "fence-repin-gate-"));
	try {
		let refusedMissing = "";
		try {
			verifyRepinVocabulary(refusedFixtureDir);
			refusedMissing = "passed";
		} catch (error) {
			refusedMissing = String(error && error.message).includes("unverifiable") ? "refused-naming" : String(error && error.message).slice(0, 60);
		}
		check("the gate refuses a vendor directory with no vocabulary source", refusedMissing, "refused-naming");
		const driftedNodeTypes = JSON.parse(fs.readFileSync(path.join(fenceAstVendorDir, "node-types.json"), "utf8"));
		for (const entry of driftedNodeTypes) {
			if (entry.type === "word") entry.type = "wordx";
		}
		fs.writeFileSync(path.join(refusedFixtureDir, "node-types.json"), JSON.stringify(driftedNodeTypes));
		let refusedDrift = "";
		try {
			verifyRepinVocabulary(refusedFixtureDir);
			refusedDrift = "passed";
		} catch (error) {
			refusedDrift = String(error && error.message).includes("finish the walk before re-pinning") ? "refused-naming" : String(error && error.message).slice(0, 60);
		}
		check("the gate refuses a grammar the walk's vocabulary does not cover", refusedDrift, "refused-naming");
	} finally {
		fs.rmSync(refusedFixtureDir, { recursive: true, force: true });
	}
}
{
	const translatedGate = (command) =>
		decideBashToolCall({
			toolName: "bash",
			input: { command },
			sessionCwd: cwdDir,
			allowedRoots: customRoots,
			hasUI: true,
			seal: { degraded: false, reasons: [] },
		});
	check(
		"a translated-string literal carrying an out-of-scope path asks",
		(await translatedGate(`cat $\"/etc/passwd\"`)).action,
		"ask",
	);
	check(
		"a translated-string literal carrying an in-scope path passes",
		(await translatedGate(`cat $\"notes.txt\"`)).action,
		"pass",
	);
	check(
		"a translated-string prose mention stays inert",
		(await translatedGate(`echo $\"hello world\"`)).action,
		"pass",
	);
	check(
		"a translated-string operand extracts through the argument shape",
		JSON.stringify((await scanBashCommand(`cat $\"/etc/passwd\"`)).operands),
		JSON.stringify(["/etc/passwd"]),
	);
}

// PI-11: the ANSI-C quoted string is an argument shape (the
// translated-string precedent): bash decodes a fixed C escape table
// inside $'...' and expands nothing else, so the decoded bytes gate as
// an ordinary quoted operand under R1. The decoder pin table covers
// every bash ANSI-C escape class; the gate pins mirror the
// translated-string block; the escape-manufacture pins prove the
// decoder cannot under-decode a traversal into an in-scope spelling;
// the residual pins record the raw-dollar postures that stay
// conservative on $'...' spellings (recorded over-asks, no matrix row
// asserts they pass).
{
	const ansiGate = (command) =>
		decideBashToolCall({
			toolName: "bash",
			input: { command },
			sessionCwd: cwdDir,
			allowedRoots: customRoots,
			hasUI: true,
			seal: { degraded: false, reasons: [] },
		});
	const ansiOperand = async (spelling) => (await scanBashCommand(`cat $'${spelling}'`)).operands;
	check(
		"an ANSI-C literal carrying an in-scope path passes",
		(await ansiGate(`cat $'inside/file.txt'`)).action,
		"pass",
	);
	check(
		"an ANSI-C literal carrying an out-of-scope path asks",
		(await ansiGate(`cat $'/etc/passwd'`)).action,
		"ask",
	);
	check(
		"an ANSI-C escaping twin asks like its plain twin",
		(await ansiGate(`cat $'../outside/target.txt'`)).action,
		"ask",
	);
	check(
		"an ANSI-C prose mention stays inert",
		(await ansiGate(`echo $'hello world'`)).action,
		"pass",
	);
	check(
		"an ANSI-C operand extracts through the argument shape",
		JSON.stringify((await scanBashCommand(`cat $'inside/file.txt'`)).operands),
		JSON.stringify(["inside/file.txt"]),
	);
	check(
		"an ANSI-C redirect destination extracts decoded",
		JSON.stringify((await scanBashCommand(`cat > $'inside/file.txt'`)).operands),
		JSON.stringify(["inside/file.txt"]),
	);
	check(
		"an ANSI-C herestring value at a non-script consumer extracts decoded",
		JSON.stringify((await scanBashCommand(`cat <<< $'inside/file.txt'`)).operands),
		JSON.stringify(["inside/file.txt"]),
	);
	check(
		"an ANSI-C child joins a concatenation through the argument-shape pieces",
		JSON.stringify((await scanBashCommand(`cat pre$'/x'y.txt`)).operands),
		JSON.stringify(["/x"]),
	);

	// the decoder pin table: every bash ANSI-C escape class, pinned
	// through the operand bytes the decoded text carries (named escapes,
	// \cX control, octal \NNN, \xHH, \uHHHH, \UHHHHHHHH, the \? spelling
	// bash decodes, malformed pairs passing through verbatim)
	check(
		"the decoder decodes the non-whitespace named escape classes",
		JSON.stringify(await ansiOperand("/a\\ab\\be\\ec\\Ed")),
		JSON.stringify(["/a\u0007b\u0008e\u001bc\u001bd"]),
	);
	check(
		"the decoder decodes the quote and backslash escape classes",
		JSON.stringify(await ansiOperand(`/\\'q\\"r\\\\s`)),
		JSON.stringify(["/'q\"r\\s"]),
	);
	check(
		"the decoder decodes the \\? spelling bash decodes",
		JSON.stringify(await ansiOperand("/a\\?b")),
		JSON.stringify(["/a?b"]),
	);
	check(
		"the decoder decodes the \\cX control classes (case-folded, digits, punctuation, DEL)",
		JSON.stringify(await ansiOperand("/a\\cAb\\c?c\\c1d\\c~e")),
		JSON.stringify(["/a\u0001b\u007fc\u0011d\u001ee"]),
	);
	check(
		"the decoder decodes octal escapes into path-structure bytes",
		JSON.stringify(await ansiOperand("a\\056b\\57c")),
		JSON.stringify(["a.b/c"]),
	);
	check(
		"the decoder decodes the form-feed named escape into its decoded byte",
		JSON.stringify(await ansiOperand("/x\\fy/z")),
		JSON.stringify(["/x", "y/z"]),
	);
	check(
		"the decoder decodes the vertical-tab named escape into its decoded byte",
		JSON.stringify(await ansiOperand("/x\\vy/z")),
		JSON.stringify(["/x", "y/z"]),
	);
	check(
		"the decoder decodes the whitespace named escapes and the split is the quoted-piece remedy",
		JSON.stringify(await ansiOperand("x\\tn\\ry")),
		JSON.stringify([]),
	);
	check(
		"the decoder decodes hex escapes into path-structure bytes",
		JSON.stringify(await ansiOperand("\\x2e\\x2e/x")),
		JSON.stringify(["../x"]),
	);
	check(
		"the decoder decodes unicode escapes into path-structure bytes",
		JSON.stringify(await ansiOperand("\\u002e\\u002e/x")),
		JSON.stringify(["../x"]),
	);
	check(
		"the decoder decodes the \\U long form into path-structure bytes",
		JSON.stringify(await ansiOperand("\\U0000002E\\U0000002E/x")),
		JSON.stringify(["../x"]),
	);
	check(
		"the decoder decodes a multibyte unicode escape like bash's UTF-8 encoding",
		JSON.stringify(await ansiOperand("\\u00e9/x")),
		JSON.stringify(["é/x"]),
	);
	check(
		"the decoder passes unknown escape pairs through verbatim",
		JSON.stringify(await ansiOperand("/\\qz\\xzz\\uzz")),
		JSON.stringify(["/\\qz\\xzz\\uzz"]),
	);

	// escape manufacture: the bytes bash actually execs are the decoded
	// ones, so a traversal manufactured through escape bytes must gate
	// like its literal twin (the fail-open direction closed)
	check(
		"hex-manufactured dot bytes escape like their literal twins",
		(await ansiGate(`cat $'\\x2e\\x2e/outside/target.txt'`)).action,
		"ask",
	);
	check(
		"hex-manufactured slash bytes escape like their literal twins",
		(await ansiGate(`cat $'..\\x2fetc/passwd'`)).action,
		"ask",
	);
	check(
		"hex-manufactured in-scope bytes pass like their literal twins",
		(await ansiGate(`cat $'in\\x73ide/file.txt'`)).action,
		"pass",
	);
	check(
		"octal-manufactured dot bytes escape like their literal twins",
		(await ansiGate(`cat $'\\056\\056/outside/target.txt'`)).action,
		"ask",
	);
	check(
		"unicode-manufactured dot bytes escape like their literal twins",
		(await ansiGate(`cat $'\\u002e\\u002e/outside/target.txt'`)).action,
		"ask",
	);

	// short hex runs: bash's \x, \u, and \U read one to maxDigits digits
	// and pass every following byte through, so the decoded operand
	// carries what follows the run (a short \U can spell a traversal)
	check(
		"the decoder decodes a short \\U run and keeps the bytes bash execs after it",
		JSON.stringify(await ansiOperand("\\U2e/../../outside/target.txt")),
		JSON.stringify(["./../../outside/target.txt"]),
	);
	check(
		"a short-\\U-manufactured dotdot traversal escapes like its literal twin",
		(await ansiGate(`cat $'\\U2e/../../outside/target.txt'`)).action,
		"ask",
	);
	check(
		"the decoder decodes a short \\u run and keeps the bytes bash execs after it",
		JSON.stringify(await ansiOperand("\\u2e/../outside/target.txt")),
		JSON.stringify(["./../outside/target.txt"]),
	);
	check(
		"the decoder decodes a short \\x run and keeps the follower byte bash execs",
		JSON.stringify(await ansiOperand("\\x2Z/inside/f.txt")),
		JSON.stringify(["\u0002Z/inside/f.txt"]),
	);

	// the recorded over-ask divergence: bash hands rm-style one argv word
	// for a whitespace-carrying ANSI-C name while the quoted-piece split
	// gates each piece; a piece that escapes asks though bash reads one
	// relative name (over-ask only, never a silent allow)
	check(
		"an ANSI-C newline-split escaping piece asks as the recorded over-ask divergence",
		(await ansiGate(`cat $'x\\n../outside/target.txt'`)).action,
		"ask",
	);

	// the residual raw-dollar postures stay conservative on $'...'
	// spellings: the executor payload backstop, the seam body posture,
	// and the confined-rm raw-dollar guard all key on the raw $ bytes
	// and refuse before the quoted-operand posture is ever consulted
	check(
		"an ANSI-C payload under an executor still asks (the raw-dollar backstop)",
		(await ansiGate(`bash -c $'cat inside/f'`)).action,
		"ask",
	);
	check(
		"an ANSI-C spelling in a seam body still asks (the raw-dollar posture)",
		(await ansiGate("bash << 'EOF'\ncat $'inside/f'\nEOF")).action,
		"ask",
	);
	check(
		"an ANSI-C operand on a confined rm still asks (the raw-dollar guard)",
		(await ansiGate(`rm -rf $'/tmp/x'`)).action,
		"ask",
	);
}

// --- EXT-35: the persisting third option ("Yes, always") ------------
// The fence's interactive ask gains "Yes, always": the answer passes
// the call and records the parent-own grant exactly as plain Yes does,
// and additionally persists the granted directory into the
// machine-local overlay through mergeIntoLocalOverlay, so the next
// session's fresh loader admits the directory without a new ask. The
// merge is atomic (temp-file rename), preserves unknown keys and
// existing entries verbatim, and only ever adds dual forms. A failed
// write fails safe: the session grant stands, the console carries a
// warning, the session never crashes. Every pin drives a TEMP overlay
// path (pinFenceLocalOverlayPath); the live overlay file is never
// touched. The channel-forwarded ask keeps its two-choice shape: the
// serving loop's select is its own call, not a reuse of this one, so
// the always-choice exists only here (the EXT-35 board decision).

const persistFixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), "fence-persist-"));
try {
	const overlayPath = path.join(persistFixtureRoot, "workspace-fence.local.json");
	const configSeedPath = path.join(persistFixtureRoot, "workspace-fence.config.json");
	const persistCwd = path.join(persistFixtureRoot, "project");
	const realDir = path.join(persistFixtureRoot, "real-dir");
	fs.mkdirSync(persistCwd, { recursive: true });
	fs.mkdirSync(realDir);
	const linkDir = path.join(persistFixtureRoot, "link-dir");
	fs.symlinkSync(realDir, linkDir, "dir");
	fs.writeFileSync(configSeedPath, JSON.stringify({ extraRoots: [] }));

	// helper pins: the merge writer itself
	mergeIntoLocalOverlay(overlayPath, [linkDir], persistFixtureRoot);
	const firstWrite = JSON.parse(fs.readFileSync(overlayPath, "utf-8"));
	check(
		"the merge writes the dual forms of the granted root",
		JSON.stringify(firstWrite.extraRoots),
		JSON.stringify([linkDir, realDir]),
	);

	fs.writeFileSync(
		overlayPath,
		JSON.stringify({ extraRoots: ["~/seeded", "/malformed-entry:", 42, ""], futureNotes: { keep: "me" } }),
	);
	mergeIntoLocalOverlay(overlayPath, [linkDir], persistFixtureRoot);
	const preserved = JSON.parse(fs.readFileSync(overlayPath, "utf-8"));
	check(
		"the merge preserves unknown keys through the round-trip",
		JSON.stringify(preserved.futureNotes),
		JSON.stringify({ keep: "me" }),
	);
	check(
		"the merge keeps every existing entry verbatim ahead of the insert",
		JSON.stringify(preserved.extraRoots.slice(0, 4)),
		JSON.stringify(["~/seeded", "/malformed-entry:", 42, ""]),
	);
	check(
		"the merge appends the uncovered dual forms after the preserved entries",
		JSON.stringify(preserved.extraRoots.slice(4)),
		JSON.stringify([linkDir, realDir]),
	);
	mergeIntoLocalOverlay(overlayPath, [linkDir], persistFixtureRoot);
	check(
		"a re-merge of a covered root adds nothing",
		JSON.parse(fs.readFileSync(overlayPath, "utf-8")).extraRoots.length,
		6,
	);

	fs.writeFileSync(overlayPath, JSON.stringify({ extraRoots: ["~/seeded"] }));
	mergeIntoLocalOverlay(overlayPath, [path.join(persistFixtureRoot, "seeded")], persistFixtureRoot);
	check(
		"an existing tilde entry covers its absolute spelling",
		JSON.parse(fs.readFileSync(overlayPath, "utf-8")).extraRoots.length,
		1,
	);

	fs.writeFileSync(overlayPath, JSON.stringify({ extraRoots: "broken", note: "keep" }));
	mergeIntoLocalOverlay(overlayPath, [realDir], persistFixtureRoot);
	const repaired = JSON.parse(fs.readFileSync(overlayPath, "utf-8"));
	check(
		"a non-array extraRoots is replaced by the merged array",
		JSON.stringify(repaired.extraRoots),
		JSON.stringify([realDir]),
	);
	check("the replacement still preserves unknown keys", repaired.note, "keep");

	fs.writeFileSync(overlayPath, "{not json");
	let corruptThrew = null;
	try {
		mergeIntoLocalOverlay(overlayPath, [realDir], persistFixtureRoot);
	} catch (error) {
		corruptThrew = error;
	}
	check("a corrupt overlay refuses the merge instead of clobbering it", corruptThrew instanceof Error, true);
	checkContains("the corrupt-overlay error names the file", corruptThrew?.message ?? "", overlayPath);
	check("the corrupt overlay is left untouched", fs.readFileSync(overlayPath, "utf-8"), "{not json");

	fs.writeFileSync(overlayPath, JSON.stringify(["an array, not an object"]));
	let shapeThrew = null;
	try {
		mergeIntoLocalOverlay(overlayPath, [realDir], persistFixtureRoot);
	} catch (error) {
		shapeThrew = error;
	}
	check("a non-object overlay document refuses the merge", shapeThrew instanceof Error, true);
	check(
		"the non-object overlay document is left untouched",
		fs.readFileSync(overlayPath, "utf-8"),
		JSON.stringify(["an array, not an object"]),
	);

	fs.writeFileSync(overlayPath, JSON.stringify({ extraRoots: ["/seeded-root"] }));
	const foreignRoot = path.join(persistFixtureRoot, "foreign");
	let readerCalls = 0;
	const racingIo = {
		readText: (readPath) => {
			readerCalls += 1;
			const current = fs.readFileSync(readPath, "utf-8");
			if (readerCalls === 2) {
				// the hostile blind writer: it read before our snapshot and
				// lands its rename after it, the interleaving that loses roots
				const document = JSON.parse(current);
				document.extraRoots.push(foreignRoot);
				fs.writeFileSync(readPath, `${JSON.stringify(document, null, 2)}\n`);
			}
			return fs.readFileSync(readPath, "utf-8");
		},
	};
	mergeIntoLocalOverlay(overlayPath, [realDir], persistFixtureRoot, racingIo);
	const raced = JSON.parse(fs.readFileSync(overlayPath, "utf-8"));
	check("the concurrent writer's root survives the race", raced.extraRoots.includes(foreignRoot), true);
	check("our root survives the race", raced.extraRoots.includes(realDir), true);
	check("the pre-existing root survives the race", raced.extraRoots.includes("/seeded-root"), true);

	// factory pins: the always branch end to end, every write on the
	// pinned TEMP overlay
	pinFenceLocalOverlayPath(overlayPath);
	fs.rmSync(overlayPath, { force: true });
	resetFenceAskState();
	const persistRegistered = [];
	const persistRegisteredCommands = [];
	cwdScopeGate({ on(name, cb) {
		persistRegistered.push(cb);
	}, registerCommand(name, options) {
		persistRegisteredCommands.push({ name, options });
	} });
	const persistHandler = persistRegistered[0];
	const selections = [];
	const ctxRecording = (choice) => ({
		cwd: persistCwd,
		hasUI: true,
		ui: {
			select: async (title, options) => {
				selections.push(options);
				return choice;
			},
		},
	});
	const alwaysOutcome = await persistHandler(
		{ toolName: "read", input: { path: "/etc/passwd" } },
		ctxRecording("Yes, always"),
	);
	check("the always choice passes the call like a Yes", alwaysOutcome, undefined);
	check(
		"the ask offers exactly the three choices",
		JSON.stringify(selections.at(-1)),
		JSON.stringify(["Yes", "Yes, always", "No"]),
	);
	check(
		"the always choice records the parent-own grant like a Yes",
		JSON.stringify(parentGrantedDirectories()),
		JSON.stringify(["/etc"]),
	);
	check(
		"the always choice persists the granted directory into the overlay",
		JSON.parse(fs.readFileSync(overlayPath, "utf-8")).extraRoots.includes("/etc"),
		true,
	);
	check(
		"a fresh loader admits the persisted grant",
		loadFenceConfigRoots(configSeedPath, overlayPath, os.homedir()).includes("/etc"),
		true,
	);

	fs.rmSync(overlayPath, { force: true });
	resetFenceAskState();
	const yesOutcome = await persistHandler(
		{ toolName: "read", input: { path: "/etc/passwd" } },
		ctxRecording("Yes"),
	);
	check("the plain Yes still passes", yesOutcome, undefined);
	check(
		"the plain Yes still records the session grant",
		JSON.stringify(parentGrantedDirectories()),
		JSON.stringify(["/etc"]),
	);
	check("the plain Yes never writes the overlay", fs.existsSync(overlayPath), false);

	resetFenceAskState();
	const noOutcome = await persistHandler(
		{ toolName: "read", input: { path: "/etc/passwd" } },
		ctxRecording("No"),
	);
	check("the No answer still blocks", noOutcome && noOutcome.block, true);
	check("a No answer records nothing", parentGrantedDirectories().length, 0);
	check("a No answer never writes the overlay", fs.existsSync(overlayPath), false);

	const blockerDir = path.join(persistFixtureRoot, "overlay-blocker");
	fs.mkdirSync(blockerDir);
	pinFenceLocalOverlayPath(blockerDir);
	resetFenceAskState();
	const warnings = [];
	const originalWarn = console.warn;
	console.warn = (message) => warnings.push(String(message));
	let unsafeOutcome;
	try {
		unsafeOutcome = await persistHandler(
			{ toolName: "read", input: { path: "/etc/passwd" } },
			ctxRecording("Yes, always"),
		);
	} finally {
		console.warn = originalWarn;
	}
	check("a failed overlay write still passes the call (fail-safe)", unsafeOutcome, undefined);
	check(
		"a failed overlay write still records the session grant",
		JSON.stringify(parentGrantedDirectories()),
		JSON.stringify(["/etc"]),
	);
	check("a failed overlay write warns instead of crashing", warnings.length > 0, true);
	checkContains("the warning names the always choice", warnings.join("\n"), "Yes, always");
} finally {
	resetFenceLocalOverlayPath();
	resetFenceAskState();
	fs.rmSync(persistFixtureRoot, { recursive: true, force: true });
}

// --- EXT-70-2 hook A: the parent-own ask log -------------------------
// When the FENCE_ASK_LOG gate is on, every answered parent-own ask
// lands one ask-ruled JSONL entry: the parent-own surface, the tool,
// the candidate's classified grant directory, the asking session's
// cwd, the dialog title as the evidence, the ruling (grant or deny
// via the user's answer, the raw choice, a deny with its denyReason),
// and the effects (the session grant, null when the candidate was
// unusable; on a "Yes, always", whether the overlay persisted or
// warned). The gate is the hook's first check: off means zero I/O and
// no file. A failing log write warns and leaves the handler's pass
// and block verdicts byte-identical to the gate-off baseline. The log
// path is pinned to a fixture for every gated run; the live
// extensions/workspace-fence.asks.jsonl is never touched. Ambient
// provisioning env is re-stripped for the section so the entries
// derive the parent role deterministically.

const askLogAmbientRoot = process.env[CHILD_ASK_ROOT_ENV];
const askLogAmbientToken = process.env[CHILD_ASK_TOKEN_ENV];
delete process.env[CHILD_ASK_ROOT_ENV];
delete process.env[CHILD_ASK_TOKEN_ENV];
const askLogFixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), "fence-asklog-"));
try {
	const askLogPath = path.join(askLogFixtureRoot, "workspace-fence.asks.jsonl");
	const askLogOverlayPath = path.join(askLogFixtureRoot, "workspace-fence.local.json");
	const askLogCwd = path.join(askLogFixtureRoot, "project");
	fs.mkdirSync(askLogCwd, { recursive: true });
	pinFenceLocalOverlayPath(askLogOverlayPath);
	pinAskLogPath(askLogPath);
	const askLogRegistered = [];
	cwdScopeGate({ on(name, cb) {
		askLogRegistered.push(cb);
	}, registerCommand(name, options) {} });
	const askLogHandler = askLogRegistered[0];
	const askLogTitles = [];
	const askLogCtx = (choice) => ({
		cwd: askLogCwd,
		hasUI: true,
		ui: {
			select: async (title, options) => {
				askLogTitles.push(title);
				return choice;
			},
		},
	});
	const readAskLogEntries = () =>
		fs
			.readFileSync(askLogPath, "utf-8")
			.split("\n")
			.filter((line) => line.length > 0)
			.map((line) => JSON.parse(line));

	// gate-off baseline: the pass and block verdicts a failing log
	// write must reproduce byte-identically, and the no-file pin
	const baselineYes = await askLogHandler(
		{ toolName: "read", input: { path: "/etc/passwd" } },
		askLogCtx("Yes"),
	);
	check("gate-off baseline: the Yes verdict passes", baselineYes, undefined);
	check("gate off creates no ask-log file", fs.existsSync(askLogPath), false);
	const baselineNo = await askLogHandler(
		{ toolName: "read", input: { path: "/etc/passwd" } },
		askLogCtx("No"),
	);
	check("gate-off baseline: the No verdict blocks", baselineNo && baselineNo.block, true);
	const baselineNoJson = JSON.stringify(baselineNo);
	const overLengthCandidate = `/${"a".repeat(MAX_PATH_LENGTH + 1)}`;
	const baselineOverLengthNo = await askLogHandler(
		{ toolName: "read", input: { path: overLengthCandidate } },
		askLogCtx("No"),
	);
	check(
		"gate-off baseline: the over-length No verdict blocks",
		baselineOverLengthNo && baselineOverLengthNo.block,
		true,
	);
	const baselineOverLengthNoJson = JSON.stringify(baselineOverLengthNo);
	check("gate off still creates no ask-log file", fs.existsSync(askLogPath), false);

	process.env[FENCE_ASK_LOG_ENV] = "audit";

	// plain Yes: the pass verdict plus the session-grant effect
	resetFenceAskState();
	const yesOutcome = await askLogHandler(
		{ toolName: "read", input: { path: "/etc/passwd" } },
		askLogCtx("Yes"),
	);
	check("the logged Yes still passes the call", yesOutcome, undefined);
	const yesEntries = readAskLogEntries();
	check("a gated Yes lands exactly one ask-log line", yesEntries.length, 1);
	const yesEntry = yesEntries[0];
	check("the Yes entry rides the parent-own surface", yesEntry.surface, "parent-own");
	check("the Yes entry is ask-ruled", yesEntry.kind, "ask-ruled");
	check("the Yes entry names the tool", yesEntry.tool, "read");
	check("the Yes entry carries the classified grant directory", yesEntry.directory, "/etc");
	check("the Yes entry carries the asking session's cwd", yesEntry.cwd, askLogCwd);
	check("the Yes entry carries the dialog title as evidence", yesEntry.evidence, askLogTitles.at(-1));
	check("the path-tool entry carries no command field", "command" in yesEntry, false);
	check("the Yes entry derives the parent role", yesEntry.role, "parent");
	check("the Yes entry stamps this process", yesEntry.pid, process.pid);
	check(
		"the Yes entry carries an ISO timestamp",
		typeof yesEntry.ts === "string" && !Number.isNaN(Date.parse(yesEntry.ts)),
		true,
	);
	check(
		"the Yes entry rules grant via the user",
		JSON.stringify(yesEntry.ruling),
		JSON.stringify({ decision: "grant", via: "user", choice: "Yes" }),
	);
	check(
		"the Yes entry carries only the session-grant effect",
		JSON.stringify(yesEntry.effects),
		JSON.stringify({ sessionGrant: "/etc" }),
	);
	check("the Yes entry carries no child provenance", yesEntry.provenance, undefined);

	// "Yes, always" against a writable overlay: the persisted effect
	resetFenceAskState();
	fs.rmSync(askLogOverlayPath, { force: true });
	const alwaysOutcome = await askLogHandler(
		{ toolName: "read", input: { path: "/etc/passwd" } },
		askLogCtx("Yes, always"),
	);
	check("the logged Yes, always still passes the call", alwaysOutcome, undefined);
	check(
		"the logged Yes, always still persists the overlay",
		JSON.parse(fs.readFileSync(askLogOverlayPath, "utf-8")).extraRoots.includes("/etc"),
		true,
	);
	const alwaysEntries = readAskLogEntries();
	check("the always run lands exactly one more ask-log line", alwaysEntries.length, 2);
	check(
		"the always entry carries the persisted effect",
		JSON.stringify(alwaysEntries[1].effects),
		JSON.stringify({ sessionGrant: "/etc", overlayPersisted: true }),
	);

	// "Yes, always" against an unwritable overlay: the warned effect
	// while the call still passes
	const overlayBlocker = path.join(askLogFixtureRoot, "overlay-blocker");
	fs.mkdirSync(overlayBlocker);
	pinFenceLocalOverlayPath(overlayBlocker);
	resetFenceAskState();
	const warnedCalls = [];
	const originalWarn = console.warn;
	console.warn = (message) => warnedCalls.push(String(message));
	let warnedOutcome;
	try {
		warnedOutcome = await askLogHandler(
			{ toolName: "read", input: { path: "/etc/passwd" } },
			askLogCtx("Yes, always"),
		);
	} finally {
		console.warn = originalWarn;
	}
	check("the always-with-throwing-merge call still passes", warnedOutcome, undefined);
	checkContains("the throwing merge still warns", warnedCalls.join("\n"), "not persisted");
	const warnedEntries = readAskLogEntries();
	check("the warned run lands exactly one more ask-log line", warnedEntries.length, 3);
	check("the warned entry still records the session grant", warnedEntries[2].effects.sessionGrant, "/etc");
	check("the warned entry marks the overlay unpersisted", warnedEntries[2].effects.overlayPersisted, false);
	check(
		"the warned entry records a non-empty warning",
		typeof warnedEntries[2].effects.overlayWarning === "string" && warnedEntries[2].effects.overlayWarning.length > 0,
		true,
	);
	checkContains(
		"the entry's warning is the merge failure's message",
		warnedCalls.join("\n"),
		warnedEntries[2].effects.overlayWarning,
	);

	// No: the deny ruling with the deny reason, the classified
	// directory read-only, no effects, and the baseline verdict
	resetFenceAskState();
	const noOutcome = await askLogHandler(
		{ toolName: "read", input: { path: "/etc/passwd" } },
		askLogCtx("No"),
	);
	check("the logged No blocks with the baseline verdict", JSON.stringify(noOutcome), baselineNoJson);
	const noEntries = readAskLogEntries();
	check("the denied run lands exactly one more ask-log line", noEntries.length, 4);
	const noEntry = noEntries[3];
	check("the No entry rules deny", noEntry.ruling.decision, "deny");
	check("the No entry carries the raw refusal choice", noEntry.ruling.choice, "No");
	checkContains("the No entry's reason is the deny reason", noOutcome.reason, noEntry.ruling.reason);
	check("the No entry still classifies the candidate's directory", noEntry.directory, "/etc");
	check("the No entry carries no effects", noEntry.effects, undefined);
	check("the No entry carries the asking session's cwd", noEntry.cwd, askLogCwd);

	// over-length candidate refusal: the deny entry still lands, with
	// the directory honestly absent and the same-input gate-off
	// baseline verdict (the deny reason quotes the candidate, so the
	// byte-identity pin needs the matching baseline)
	resetFenceAskState();
	const overLengthNo = await askLogHandler(
		{ toolName: "read", input: { path: overLengthCandidate } },
		askLogCtx("No"),
	);
	check(
		"the over-length refusal blocks with the baseline verdict",
		JSON.stringify(overLengthNo),
		baselineOverLengthNoJson,
	);
	const overLengthEntries = readAskLogEntries();
	check("the over-length run lands exactly one more ask-log line", overLengthEntries.length, 5);
	const overLengthEntry = overLengthEntries[4];
	check("the over-length refusal rules deny", overLengthEntry.ruling.decision, "deny");
	check("the over-length refusal carries the raw refusal choice", overLengthEntry.ruling.choice, "No");
	check("the over-length refusal leaves the directory absent", overLengthEntry.directory, undefined);
	check("the over-length refusal carries no effects", overLengthEntry.effects, undefined);

	// candidate-less ask answered Yes: the entry records the null
	// session grant with the directory absent, and the call passes
	resetFenceAskState();
	const candidatelessYes = await askLogHandler(
		{ toolName: "read", input: { path: 123 } },
		askLogCtx("Yes"),
	);
	check("the candidate-less Yes still passes the call", candidatelessYes, undefined);
	const candidatelessEntries = readAskLogEntries();
	check("the candidate-less run lands exactly one more ask-log line", candidatelessEntries.length, 6);
	const candidatelessEntry = candidatelessEntries[5];
	check("the candidate-less entry rules grant via the user", candidatelessEntry.ruling.decision, "grant");
	check("the candidate-less entry carries the raw choice", candidatelessEntry.ruling.choice, "Yes");
	check("the candidate-less entry leaves the directory absent", candidatelessEntry.directory, undefined);
	check(
		"the candidate-less entry carries only the null session grant",
		JSON.stringify(candidatelessEntry.effects),
		JSON.stringify({ sessionGrant: null }),
	);

	// candidate-less ask answered "Yes, always": the overlay merge is
	// skipped for a null grant, so the effects carry no overlay fields
	resetFenceAskState();
	const candidatelessAlways = await askLogHandler(
		{ toolName: "read", input: { path: 123 } },
		askLogCtx("Yes, always"),
	);
	check("the candidate-less Yes, always still passes the call", candidatelessAlways, undefined);
	const candidatelessAlwaysEntries = readAskLogEntries();
	check("the candidate-less always run lands exactly one more ask-log line", candidatelessAlwaysEntries.length, 7);
	check(
		"the candidate-less always entry carries no overlay fields",
		JSON.stringify(candidatelessAlwaysEntries[6].effects),
		JSON.stringify({ sessionGrant: null }),
	);

	// PI-8 fix round (F2): a chained bash ask's entry keeps the audit
	// trail whole - the full gated command text rides the entry's command
	// field beside the evidence, whose title member carries the unchained
	// segment per the display directive
	resetFenceAskState();
	const chainedBashNo = await askLogHandler(
		{ toolName: "bash", input: { command: "ls . && cat /etc/passwd" } },
		askLogCtx("No"),
	);
	check("the logged chained bash ask still blocks", chainedBashNo && chainedBashNo.block, true);
	const chainedBashEntries = readAskLogEntries();
	check("the chained bash run lands exactly one more ask-log line", chainedBashEntries.length, 8);
	const chainedBashEntry = chainedBashEntries.at(-1);
	check("the chained bash entry carries the full command as the audit field", chainedBashEntry.command, "ls . && cat /etc/passwd");
	checkContains("the chained bash entry's evidence carries the segment, not the chain", chainedBashEntry.evidence, `"cat /etc/passwd"`);
	check("the chained bash entry's evidence never carries the chain", chainedBashEntry.evidence.includes("ls ."), false);
	check("the chained bash entry rules deny", chainedBashEntry.ruling.decision, "deny");
	checkContains("the chained bash entry's deny reason keeps the scope detail", chainedBashEntry.ruling.reason, "/etc/passwd resolves outside");

	// the grant ruling threads the same audit field
	resetFenceAskState();
	const chainedBashYes = await askLogHandler(
		{ toolName: "bash", input: { command: "ls . && cat /etc/passwd" } },
		askLogCtx("Yes"),
	);
	check("the logged chained bash ask still passes on Yes", chainedBashYes, undefined);
	const chainedBashYesEntries = readAskLogEntries();
	check("the chained bash Yes run lands exactly one more ask-log line", chainedBashYesEntries.length, 9);
	const chainedBashYesEntry = chainedBashYesEntries.at(-1);
	check("the chained bash Yes entry carries the full command as the audit field", chainedBashYesEntry.command, "ls . && cat /etc/passwd");
	checkContains("the chained bash Yes entry's evidence carries the segment", chainedBashYesEntry.evidence, `"cat /etc/passwd"`);
	check("the chained bash Yes entry rules grant", chainedBashYesEntry.ruling.decision, "grant");
	resetFenceAskState();

	// throwing log write: the verdicts stay byte-identical to the
	// gate-off baseline while the log warns
	const askLogBlockerFile = path.join(askLogFixtureRoot, "log-blocker");
	fs.writeFileSync(askLogBlockerFile, "not a directory");
	pinAskLogPath(path.join(askLogBlockerFile, "workspace-fence.asks.jsonl"));
	const blockedWarnCalls = [];
	const throwingWarn = console.warn;
	console.warn = (message) => blockedWarnCalls.push(String(message));
	let throwingYes;
	let throwingNo;
	try {
		throwingYes = await askLogHandler({ toolName: "read", input: { path: "/etc/passwd" } }, askLogCtx("Yes"));
		throwingNo = await askLogHandler({ toolName: "read", input: { path: "/etc/passwd" } }, askLogCtx("No"));
	} finally {
		console.warn = throwingWarn;
	}
	check("a failing log write leaves the Yes verdict passing", throwingYes, undefined);
	check("a failing log write leaves the No verdict byte-identical", JSON.stringify(throwingNo), baselineNoJson);
	checkContains("a failing log write warns", blockedWarnCalls.join("\n"), "fence ask log: append failed");

	// gate off again: an existing log gains nothing
	delete process.env[FENCE_ASK_LOG_ENV];
	pinAskLogPath(askLogPath);
	const gateOffAgain = await askLogHandler({ toolName: "read", input: { path: "/etc/passwd" } }, askLogCtx("Yes"));
	check("gate off after entries: the call still passes", gateOffAgain, undefined);
	check("gate off appends nothing to an existing log", readAskLogEntries().length, 9);
	check("the section leaves the ask-log gate unset", process.env[FENCE_ASK_LOG_ENV], undefined);
} finally {
	if (typeof askLogAmbientRoot === "string") process.env[CHILD_ASK_ROOT_ENV] = askLogAmbientRoot;
	if (typeof askLogAmbientToken === "string") process.env[CHILD_ASK_TOKEN_ENV] = askLogAmbientToken;
	delete process.env[FENCE_ASK_LOG_ENV];
	resetAskLogPath();
	resetFenceLocalOverlayPath();
	resetFenceAskState();
	fs.rmSync(askLogFixtureRoot, { recursive: true, force: true });
}

if (typeof ambientAskLogGate === "string") process.env[FENCE_ASK_LOG_ENV] = ambientAskLogGate;
check("the suite leaves the ask-log gate env at its start state", process.env[FENCE_ASK_LOG_ENV], ambientAskLogGate);

if (typeof ambientPostureStamp === "string") process.env[FENCE_POSTURE_ENV] = ambientPostureStamp;
if (typeof ambientFenceDisable === "string") process.env[FENCE_DISABLE_ENV] = ambientFenceDisable;
check("the suite leaves the posture stamp env at its start state", process.env[FENCE_POSTURE_ENV], ambientPostureStamp);
check("the suite leaves the fence-disable env at its start state", process.env[FENCE_DISABLE_ENV], ambientFenceDisable);

const passed = total - failed;
console.log(`\n${passed}/${total} passed, ${failed} failed`);

if (failed > 0) process.exitCode = 1;
