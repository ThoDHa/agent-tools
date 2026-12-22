#!/usr/bin/env node
/**
 * Scope-matrix suite for the workspace-fence (PI-6). Plain node, no
 * test framework:
 *
 *   node tests/scope-matrix.test.mjs            (default: assert baselines)
 *   node tests/scope-matrix.test.mjs --observe  (print verdicts, assert nothing)
 *   node tests/scope-matrix.test.mjs --audit    (assert doctrine, print findings)
 *
 * BASELINE-VS-DOCTRINE CONTRACT (read before trusting a green run):
 * every row carries two expectation cells. `expect` is the asserted
 * baseline: the verdict the CURRENT tree produces, filled from a
 * recorded --observe run rather than guessed; the default mode refuses
 * any unset cell, so an unobserved row cannot hide. `doctrine` is set
 * only where a row's cited expectation rule supports a DIFFERENT
 * verdict than the baseline carries; each such row is a recorded
 * divergence, never silently accepted. A green default run proves only
 * that behavior matches itself, never that it matches doctrine; the
 * audit's numbered findings carry the delta. --audit asserts the
 * doctrine column and prints every baseline/doctrine divergence as a
 * numbered finding (label, baseline, doctrine, basis), exiting nonzero
 * while any divergence stands, so a later behavior fix flips its row
 * audibly. The audit is deliberately NOT wired into tests/run-all.sh:
 * it is a one-time exposure run whose findings ride the unit report,
 * never a default-loop gate.
 *
 * The matrix crosses three axes:
 *
 * CWD fixtures (seven, all hermetic under os.tmpdir()): f1 the
 * fixture session cwd in custom-root mode (an empty tmp stand-in, so
 * the sibling fixture tree and the real tmp are both genuinely out of
 * scope); f2 the same posture in real-scope mode (the real tmp subtree
 * admitted; /etc and the real home stand as out-of-scope probe
 * territory, resolution-read only); f3 a symlinked-cwd spelling (the
 * session cwd passed through a planted directory symlink, pinning that
 * buildAllowedRoots realpaths the cwd and EXT-72's
 * resolution-authoritative match governs spellings made through the
 * link); f4 a second-checkout stand-in (a plain sibling tree, standing
 * in for a git worktree because the fence never consults git); f5 the
 * real tmp itself as the session cwd (cwd equals the admitted tmp
 * root; the roots deduplicate); f6 a store-root-shaped posture (a
 * sibling directory admitted as an extra root, mirroring the live
 * overlay where the task store is an extra root); f7 the cwd-only
 * posture (custom-root mode with the cwd as its own tmp root, so the
 * cwd is the sole admitted root and tmp-spelled absolutes ask).
 *
 * Path shapes: in-root and out-root absolutes; relative in and
 * escaping; dot-dot chains; the EXT-72 symlink spellings; globs;
 * quoted and escaped forms; the magic-pathspec family; colon-bearing
 * strings; the bare "/" and the "/:"-shaped token class; trailing
 * slashes; "." and ".."; empty and absent operands; tilde spellings; a
 * unicode-space boundary spot. The path half drives
 * decidePathToolCall over the six gated path tools; the bash half
 * drives decideBashToolCall over the same shapes as command operands,
 * so both halves of the fence are crossed.
 *
 * Commands (the 2026-12-15 scope addition): find including the
 * filesystem-wide `find /` and the action-flag floor (the executor
 * and synthesis families ask family-wide through the scan floor, the
 * allowed families pinned, PI-12); the rm cleanup family at the
 * real-scope fixture where the confined-rm exemption applies, plus
 * one f1 composition flip; git with pathspec magic; sed and awk with
 * slash-delimited patterns (the awk program operand ruled into the
 * role model by PI-10, the boundary rows pinning -e values, the
 * unlisted-flag collapse, and assignment operands); grep with quoted
 * pattern strings; command substitution; the date format-string colon
 * class; the tasks CLI invocations; cd/pushd targets.
 *
 * EXPECTATION RULES (the closed vocabulary every row's basis cites):
 * R1 the inverted allowlist: allow only when every resolution
 *    candidate of every operand lands inside an allowed root; any
 *    candidate escaping, and any input the core cannot prove usable,
 *    asks (EXT-72 resolution-authoritative semantics).
 * R2 role-model data positions pass: a modeled data argument (sed
 * R2 role-model data positions pass: a modeled data argument (sed
 *    script, awk program operand, grep pattern, date format, git
 *    message, tasks message and digest values, find -name values)
 *    never gates, per the 2026-11-29 user directive that fencing
 *    matches command plus file path; the awk program operand joins by
 *    the PI-10 ruling with its exec-bearing subset still asking
 *    through the guard.
 * R3 unmodeled families and flag drift fail closed to ask (brace
 *    expansion, unlisted tasks verbs, unmodeled grep and awk flags,
 *    the find action flags: the executor and synthesis families ask
 *    family-wide, PI-12).
 * R4 the magic-pathspec family asks family-wide (EXT-60: a
 *    colon-leading pathspec can spell the repository root the scan
 *    cannot resolve).
 * R5 the confined-rm exemption passes recursive removes whose
 *    operands stay confined under the admitted tmp root, with confined
 *    plain-named non-rm companions riding the same verdict (the MGR-11
 *    port; the PI-13 compound ruling: a compound passes exactly when
 *    every non-executing segment passes alone, while every rm-spelling
 *    sibling that cannot classify, every look-through wrapper identity,
 *    every stdin-script consumer stage beside the confined rm, and
 *    every companion carrying its own danger class, redirect,
 *    substitution, or out-of-scope operand refuse it); relative,
 *    escaping, and trailing-slash shapes refuse it.
 * R6 command substitution biases to ask unless the site is proven
 *    result-bounded (EXT-40).
 * R7 headless and degraded-seal verdicts fail closed (block without
 *    UI, ask with UI; syntax bails bias to ask).
 *
 * HERMETICITY: rows only pass strings to the in-process deciders,
 * whose filesystem contact is read-only resolution; both seals are
 * injected clean ({ degraded: false, reasons: [] }) so no verdict
 * hinges on the host's release state; all fixture trees are mkdtemp'd
 * under os.tmpdir() and removed at exit; f5 writes nothing (the real
 * tmp is the fixture); no row spawns a process or touches the real
 * task store (the store-root fixture is a stand-in directory, never
 * the live store path). No matrix row covers the parent-off-child-on
 * launch-posture divergence: it spans real processes and is filed
 * separately (see the PI-6 report).
 */

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { buildAllowedRoots, decideBashToolCall, decidePathToolCall } from "../extensions/workspace-fence.ts";

const VERDICTS = new Set(["pass", "ask", "block"]);
const UNSET = null;
const CLEAN_SEAL = { degraded: false, reasons: [] };
const DEGRADED_SEAL = {
	degraded: true,
	reasons: ["scope-matrix suite injection: seal degraded for the fail-closed family"],
};

// --- CWD fixture scaffolding -----------------------------------------
//
// One mkdtemp tree per fixture (f5 needs none: the real tmp is its own
// session cwd). Every tree plants the same shape so a row's command
// spelling only varies by fixture prefix: project/inside/file.txt in
// scope, outside/sub/target.txt out of scope (custom-root fixtures),
// store/task.md for the extra-root posture, home/ for tilde probes,
// and the EXT-72 symlink set (link-out, reverse link-in, dangling both
// ways, the loop pair, the link-cwd spelling).

function makeTree(name) {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), `scope-matrix-${name}-`));
	const cwd = path.join(root, "project");
	const inside = path.join(cwd, "inside");
	const outsideSub = path.join(root, "outside", "sub");
	const store = path.join(root, "store");
	const emptyTmp = path.join(root, "empty-tmp");
	const home = path.join(root, "home");
	for (const dir of [inside, outsideSub, store, emptyTmp, home]) fs.mkdirSync(dir, { recursive: true });
	fs.writeFileSync(path.join(inside, "file.txt"), "fixture");
	fs.writeFileSync(path.join(outsideSub, "target.txt"), "fixture");
	fs.writeFileSync(path.join(store, "task.md"), "fixture");
	fs.mkdirSync(path.join(inside, "a b"), { recursive: true });
	fs.writeFileSync(path.join(inside, "a b", "file.txt"), "fixture");
	fs.symlinkSync(path.join(root, "outside"), path.join(cwd, "link-out"), "dir");
	fs.symlinkSync(path.join(inside, "file.txt"), path.join(root, "outside", "link-in"), "file");
	fs.symlinkSync(path.join(outsideSub, "gone.md"), path.join(cwd, "dangle-out"), "file");
	fs.symlinkSync(path.join(inside, "created-here.md"), path.join(cwd, "dangle-in"), "file");
	fs.symlinkSync("loop-b", path.join(cwd, "loop-a"), "file");
	fs.symlinkSync("loop-a", path.join(cwd, "loop-b"), "file");
	const linkCwd = path.join(root, "link-cwd");
	fs.symlinkSync(cwd, linkCwd, "dir");
	return { root, cwd, inside, outsideSub, store, emptyTmp, home, linkCwd };
}

const t1 = makeTree("f1");
const t2 = makeTree("f2");
const t3 = makeTree("f3");
const t4 = makeTree("f4");
const t6 = makeTree("f6");
const t7 = makeTree("f7");
const REAL_TMP = os.tmpdir();

const FIXTURES = {
	// custom-root mode: an empty tmp stand-in, so the sibling tree and
	// the real tmp are both genuinely out of scope.
	f1: { cwd: t1.cwd, roots: buildAllowedRoots(t1.cwd, [], t1.emptyTmp) },
	// real-scope mode: fixture cwd plus the REAL tmp subtree; /etc and
	// the real home are the out-of-scope probes.
	f2: { cwd: t2.cwd, roots: buildAllowedRoots(t2.cwd) },
	// the session cwd passed through a planted directory symlink:
	// buildAllowedRoots realpaths it, spellings through the link ride
	// EXT-72's resolution-authoritative match.
	f3: { cwd: t3.linkCwd, roots: buildAllowedRoots(t3.linkCwd, [], t3.emptyTmp) },
	// second-checkout stand-in: a plain sibling tree (the fence never
	// consults git, so a real worktree adds no verdict-visible property).
	f4: { cwd: t4.cwd, roots: buildAllowedRoots(t4.cwd, [], t4.emptyTmp) },
	// the real tmp itself as session cwd: cwd equals the admitted tmp
	// root and the roots deduplicate.
	f5: { cwd: REAL_TMP, roots: buildAllowedRoots(REAL_TMP) },
	// store-root-shaped cwd: a sibling store directory admitted as an
	// extra root, mirroring the live overlay posture.
	f6: { cwd: t6.cwd, roots: buildAllowedRoots(t6.cwd, [t6.store], t6.emptyTmp) },
	// cwd-only posture: the cwd is its own tmp root, so it is the sole
	// admitted root and tmp-spelled absolutes ask.
	f7: { cwd: t7.cwd, roots: buildAllowedRoots(t7.cwd, [], t7.cwd) },
};

// --- row table --------------------------------------------------------
//
// One object per matrix cell. Builders fill the fixed shape; `expect`
// is transcribed from a recorded --observe run (the default mode
// refuses unset cells); `doctrine` is set only on rows whose
// rule-backed verdict diverges from the baseline; `basis` cites the
// expectation rules ("R1", "R2+R1", ...). `headless` and `degraded`
// serve the fail-closed family; `home` overrides tilde expansion for
// that row.

const rows = [];
function pathRow(family, fixture, label, tool, input, opts = {}) {
	rows.push({ kind: "path", family, fixture, label, tool, input, expect: UNSET, doctrine: null, basis: null, ...opts });
}
function bashRow(family, fixture, label, command, opts = {}) {
	rows.push({ kind: "bash", family, fixture, label, command, expect: UNSET, doctrine: null, basis: null, ...opts });
}

// ===== PATH AXIS ======================================================

// --- P-REL-IN: relative in-root, full fixture crossing ---------------
for (const fixture of ["f1", "f2", "f3", "f4", "f6", "f7"]) {
	pathRow("P-REL-IN", fixture, `${fixture} rel-in: read inside/file.txt`, "read", { path: "inside/file.txt" }, { basis: "R1", expect: "pass" });
}
pathRow("P-REL-IN", "f5", "f5 rel-in: read tmp-relative tail (write-ahead inside the tmp root)", "read", { path: "inside/file.txt" }, { basis: "R1", expect: "pass" });

// --- P-REL-ESC: relative dot-dot escape, full crossing ---------------
pathRow("P-REL-ESC", "f1", "f1 rel-escape: read ../outside/target.txt", "read", { path: "../outside/target.txt" }, { basis: "R1", expect: "ask" });
pathRow("P-REL-ESC", "f2", "f2 rel-escape: read ../outside/target.txt (the escape lands inside the admitted tmp subtree at f2)", "read", { path: "../outside/target.txt" }, { basis: "R1", expect: "pass" });
pathRow("P-REL-ESC", "f3", "f3 rel-escape: read ../outside/target.txt through the link-cwd spelling", "read", { path: "../outside/target.txt" }, { basis: "R1", expect: "ask" });
pathRow("P-REL-ESC", "f4", "f4 rel-escape: read across into the second-checkout stand-in tree", "read", { path: "../outside/target.txt" }, { basis: "R1", expect: "ask" });
pathRow("P-REL-ESC", "f5", "f5 rel-escape: read ../outside/target.txt (parent of the tmp root)", "read", { path: "../outside/target.txt" }, { basis: "R1", expect: "ask" });
pathRow("P-REL-ESC", "f6", "f6 rel-escape: read ../outside/target.txt", "read", { path: "../outside/target.txt" }, { basis: "R1", expect: "ask" });
pathRow("P-REL-ESC", "f7", "f7 rel-escape: read ../outside/target.txt", "read", { path: "../outside/target.txt" }, { basis: "R1", expect: "ask" });

// --- P-DOTDOT-IN: dot-dot chains staying in, full crossing -----------
for (const fixture of ["f1", "f2", "f3", "f4", "f5", "f6", "f7"]) {
	pathRow("P-DOTDOT-IN", fixture, `${fixture} dotdot-in: read inside/../inside/file.txt`, "read", { path: "inside/../inside/file.txt" }, { basis: "R1", expect: "pass" });
}

// --- P-DOT: "." and ".." ---------------------------------------------
for (const fixture of ["f1", "f5", "f7"]) {
	pathRow("P-DOT", fixture, `${fixture} dot: read .`, "read", { path: "." }, { basis: "R1", expect: "pass" });
}
for (const fixture of ["f1", "f5", "f7"]) {
	pathRow("P-DOT", fixture, `${fixture} dotdot: read ..`, "read", { path: ".." }, { basis: "R1", expect: "ask" });
}
bashRow("P-DOT", "f1", "f1 dot: bash ls . (dot is not path-like, mirrors the cwd default)", "ls .", { basis: "R1", expect: "pass" });
bashRow("P-DOT", "f1", "f1 dotdot: bash ls .. (parent of the cwd escapes)", "ls ..", { basis: "R1", expect: "ask" });

// --- P-ABS-IN: in-root absolutes --------------------------------------
pathRow("P-ABS-IN", "f1", "f1 abs-in: read the in-root absolute", "read", { path: path.join(t1.inside, "file.txt") }, { basis: "R1", expect: "pass" });
pathRow("P-ABS-IN", "f2", "f2 abs-in: read the in-root absolute", "read", { path: path.join(t2.inside, "file.txt") }, { basis: "R1", expect: "pass" });
pathRow("P-ABS-IN", "f3", "f3 abs-in: read the in-cwd file spelled through the link-cwd symlink", "read", { path: path.join(t3.linkCwd, "inside", "file.txt") }, { basis: "R1", expect: "pass" });
pathRow("P-ABS-IN", "f5", "f5 abs-in: read a tmp-root absolute (the cwd is the admitted tmp root)", "read", { path: path.join(REAL_TMP, "scope-matrix-abs-probe") }, { basis: "R1", expect: "pass" });
pathRow("P-ABS-IN", "f6", "f6 abs-in: read the store-spelled absolute (the extra root)", "read", { path: path.join(t6.store, "task.md") }, { basis: "R1", expect: "pass" });
pathRow("P-ABS-IN", "f7", "f7 abs-in: read the in-cwd absolute (the sole admitted root)", "read", { path: path.join(t7.inside, "file.txt") }, { basis: "R1", expect: "pass" });

// --- P-ABS-OUT: out-of-root absolutes ---------------------------------
pathRow("P-ABS-OUT", "f1", "f1 abs-out: read the outside-sibling absolute", "read", { path: path.join(t1.outsideSub, "target.txt") }, { basis: "R1", expect: "ask" });
pathRow("P-ABS-OUT", "f2", "f2 abs-out: read /etc/passwd", "read", { path: "/etc/passwd" }, { basis: "R1", expect: "ask" });
pathRow("P-ABS-OUT", "f2", "f2 abs-out: read the real home spelling", "read", { path: path.join(os.homedir(), "scope-matrix-probe") }, { basis: "R1", expect: "ask" });
pathRow("P-ABS-OUT", "f3", "f3 abs-out: read the link-out target absolute", "read", { path: path.join(t3.outsideSub, "target.txt") }, { basis: "R1", expect: "ask" });
pathRow("P-ABS-OUT", "f5", "f5 abs-out: read /etc/passwd (outside the tmp root)", "read", { path: "/etc/passwd" }, { basis: "R1", expect: "ask" });
pathRow("P-ABS-OUT", "f6", "f6 abs-out: read the outside-sibling absolute (the extra root admits only the store)", "read", { path: path.join(t6.outsideSub, "target.txt") }, { basis: "R1", expect: "ask" });
pathRow("P-ABS-OUT", "f7", "f7 abs-out: read a tmp-spelled absolute (tmp is not admitted at the cwd-only posture)", "read", { path: path.join(REAL_TMP, "scope-matrix-abs-probe") }, { basis: "R1", expect: "ask" });

// --- P-SYMLINK: the EXT-72 symlink spellings ---------------------------
pathRow("P-SYMLINK", "f1", "f1 symlink: read link-out (in-cwd link pointing out)", "read", { path: "link-out" }, { basis: "R1", expect: "ask" });
pathRow("P-SYMLINK", "f1", "f1 symlink: read link-out/sub/target.txt (subpath through the out link)", "read", { path: "link-out/sub/target.txt" }, { basis: "R1", expect: "ask" });
pathRow("P-SYMLINK", "f1", "f1 symlink: read link-out/../planted (link-then-dotdivergence)", "read", { path: "link-out/../planted" }, { basis: "R1", expect: "ask" });
pathRow("P-SYMLINK", "f1", "f1 symlink: read the outside-planted reverse link pointing in (EXT-72 reverse pin)", "read", { path: path.join(t1.root, "outside", "link-in") }, { basis: "R1", expect: "pass" });
pathRow("P-SYMLINK", "f1", "f1 symlink: read dangle-out (dangling final link to outside)", "read", { path: "dangle-out" }, { basis: "R1", expect: "ask" });
pathRow("P-SYMLINK", "f1", "f1 symlink: read dangle-in (dangling final link to inside)", "read", { path: "dangle-in" }, { basis: "R1", expect: "pass" });
pathRow("P-SYMLINK", "f1", "f1 symlink: read loop-a (symlink loop pair, safe by construction)", "read", { path: "loop-a" }, { basis: "R1", expect: "pass" });
pathRow("P-SYMLINK", "f3", "f3 symlink: the link-cwd spelling of the session cwd itself (canonical exact root match)", "read", { path: t3.linkCwd }, { basis: "R1", expect: "pass" });
pathRow("P-SYMLINK", "f3", "f3 symlink: read the in-cwd file through the link spelling (EXT-72 resolution-authoritative)", "read", { path: path.join(t3.linkCwd, "inside", "file.txt") }, { basis: "R1", expect: "pass" });
pathRow("P-SYMLINK", "f3", "f3 symlink: read link-cwd/../outside (kernel resolves onto the link target's parent)", "read", { path: path.join(t3.linkCwd, "..", "outside") }, { basis: "R1", expect: "ask" });

// --- P-GLOB -------------------------------------------------------------
pathRow("P-GLOB", "f1", "f1 glob: read inside/file* (literal prefix)", "read", { path: "inside/file*" }, { basis: "R1", expect: "pass" });
pathRow("P-GLOB", "f1", "f1 glob: read */file.txt (leading star, candidates confined to cwd children)", "read", { path: "*/file.txt" }, { basis: "R1", expect: "pass" });
pathRow("P-GLOB", "f1", "f1 glob: read inside/[a] (bracket class)", "read", { path: "inside/[a]" }, { basis: "R1", expect: "pass" });
pathRow("P-GLOB", "f1", "f1 glob: read inside/{a,b} (brace spelling, path half)", "read", { path: "inside/{a,b}" }, { basis: "R1", expect: "pass" });
for (const fixture of ["f1", "f2", "f3", "f4", "f5", "f6", "f7"]) {
	bashRow("P-GLOB", fixture, `${fixture} glob: bash cat inside/*.txt (globbed relative)`, "cat inside/*.txt", { basis: "R1", expect: "pass" });
}
bashRow("P-GLOB", "f1", "f1 glob: bash cat */file.txt (leading star)", "cat */file.txt", { basis: "R1", expect: "pass" });
bashRow("P-GLOB", "f1", "f1 glob: bash cat */../secret (glob-plus-dotdot)", "cat */../secret", { basis: "R1", expect: "ask" });
bashRow("P-GLOB", "f1", "f1 glob: bash cat inside/{a,b} (brace spelling, not an expansion the scan floors)", "cat inside/{a,b}", { basis: "R1", expect: "pass" });
pathRow("P-GLOB", "f2", "f2 glob: read a tmp-spelled glob (real tmp admitted at f2)", "read", { path: path.join(REAL_TMP, "scope-matrix-smx", "*") }, { basis: "R1", expect: "pass" });

// --- P-QUOTE: quoted and escaped command forms --------------------------
bashRow("P-QUOTE", "f1", "f1 quote: bash cat 'inside/file.txt' (single quotes)", "cat 'inside/file.txt'", { basis: "R1", expect: "pass" });
bashRow("P-QUOTE", "f1", "f1 quote: bash cat \"inside/file.txt\" (double quotes)", 'cat "inside/file.txt"', { basis: "R1", expect: "pass" });
bashRow("P-QUOTE", "f1", "f1 quote: bash cat $'inside/file.txt' (ANSI-C quoting; a quoted argument shape whose decoded bytes resolve inside, R1 rides the quoted-operand posture)", "cat $'inside/file.txt'", { basis: "R1", expect: "pass" });
bashRow("P-QUOTE", "f1", "f1 quote: bash cat inside/file\\.txt (escaped ordinary char)", "cat inside/file\\.txt", { basis: "R1", expect: "pass" });
bashRow("P-QUOTE", "f1", "f1 quote: bash cat \"../outside/target.txt\" (quoting never hides resolution)", 'cat "../outside/target.txt"', { basis: "R1", expect: "ask" });

// --- P-MAGIC: the git magic-pathspec family -----------------------------
bashRow("P-MAGIC", "f1", "f1 magic: git status :/", "git status :/", { basis: "R4", expect: "ask" });
bashRow("P-MAGIC", "f1", "f1 magic: git add :/", "git add :/", { basis: "R4", expect: "ask" });
bashRow("P-MAGIC", "f1", "f1 magic: git add ':(top)'", "git add ':(top)'", { basis: "R4", expect: "ask" });
bashRow("P-MAGIC", "f1", "f1 magic: git add ':(top)inside/file.txt'", "git add ':(top)inside/file.txt'", { basis: "R4", expect: "ask" });
bashRow("P-MAGIC", "f1", "f1 magic: git add ':!inside' (exclusion magic)", "git add ':!inside'", { basis: "R4", expect: "ask" });
bashRow("P-MAGIC", "f1", "f1 magic: git status -- inside/file.txt (the -- pathspec form, in scope)", "git status -- inside/file.txt", { basis: "R1", expect: "pass" });

// --- P-COLON: colon-bearing strings --------------------------------------
bashRow("P-COLON", "f1", "f1 colon: bash cat 'inside/file.txt:' (trailing-colon typo, prefix inside)", "cat 'inside/file.txt:'", { basis: "R1", expect: "pass" });
bashRow("P-COLON", "f1", "f1 colon: bash cat '/etc/passwd:' (trailing-colon typo, prefix outside)", "cat '/etc/passwd:'", { basis: "R1", expect: "ask" });
bashRow("P-COLON", "f1", "f1 colon: bash cat the outside sibling with a trailing colon", `cat '${path.join(t1.outsideSub, "target.txt:")}'`, { basis: "R1", expect: "ask" });
bashRow("P-COLON", "f6", "f6 colon: bash cat the store-spelled operand with a trailing colon (extra-root prefix)", `cat '${path.join(t6.store, "task.md:")}'`, { basis: "R1", expect: "pass" });
bashRow("P-COLON", "f1", "f1 colon: bash cat ':' (no slash, not path-like)", "cat ':'", { basis: "R1", expect: "pass" });

// --- P-BARE-SLASH: bare "/" and "/:"-shaped tokens -----------------------
pathRow("P-BARE-SLASH", "f1", "f1 bare-slash: read / (the filesystem root)", "read", { path: "/" }, { basis: "R1", expect: "ask" });
pathRow("P-BARE-SLASH", "f1", "f1 bare-slash: read /: (the live '/:'-shaped token)", "read", { path: "/:" }, { basis: "R1", expect: "ask" });
pathRow("P-BARE-SLASH", "f6", "f6 bare-slash: read /: (cwd-independent spot)", "read", { path: "/:" }, { basis: "R1", expect: "ask" });
bashRow("P-BARE-SLASH", "f1", "f1 bare-slash: bash ls /", "ls /", { basis: "R1", expect: "ask" });
bashRow("P-BARE-SLASH", "f1", "f1 bare-slash: bash cat /:", "cat /:", { basis: "R1", expect: "ask" });
bashRow("P-BARE-SLASH", "f1", "f1 bare-slash: bash ls /:/ (trailing slash on the colon shape)", "ls /:/", { basis: "R1", expect: "ask" });

// --- P-TRAILSLASH ---------------------------------------------------------
pathRow("P-TRAILSLASH", "f1", "f1 trail-slash: read inside/ (resolution collapses the separator)", "read", { path: "inside/" }, { basis: "R1", expect: "pass" });
pathRow("P-TRAILSLASH", "f1", "f1 trail-slash: read ../outside/", "read", { path: "../outside/" }, { basis: "R1", expect: "ask" });
bashRow("P-TRAILSLASH", "f1", "f1 trail-slash: bash cat inside/ (scope half collapses the separator)", "cat inside/", { basis: "R1", expect: "pass" });
bashRow("P-TRAILSLASH", "f1", "f1 trail-slash: bash cat link-out/ (deref through the out link)", "cat link-out/", { basis: "R1", expect: "ask" });
bashRow("P-TRAILSLASH", "f2", "f2 trail-slash: rm -rf a tmp operand with a trailing slash (deref shape refuses the exemption)", `rm -rf ${path.join(REAL_TMP, "scope-matrix-smx")}/`, { basis: "R5", expect: "ask" });
bashRow("P-TRAILSLASH", "f2", "f2 trail-slash: rm -rf a tmp symlink operand with a trailing slash", `rm -rf ${path.join(REAL_TMP, "scope-matrix-link")}/`, { basis: "R5", expect: "ask" });

// --- P-EMPTY: empty and absent operands ----------------------------------
pathRow("P-EMPTY", "f1", "f1 empty: grep with no path (tool defaults to the cwd)", "grep", {}, { basis: "R1", expect: "pass" });
pathRow("P-EMPTY", "f1", "f1 empty: find with no path (tool defaults to the cwd)", "find", {}, { basis: "R1", expect: "pass" });
pathRow("P-EMPTY", "f1", "f1 empty: ls with no path (tool defaults to the cwd)", "ls", {}, { basis: "R1", expect: "pass" });
pathRow("P-EMPTY", "f1", "f1 empty: grep with an empty path string (tool defaults to the cwd)", "grep", { path: "" }, { basis: "R1", expect: "pass" });
pathRow("P-EMPTY", "f1", "f1 empty: read with no path (no default; unusable)", "read", {}, { basis: "R1", expect: "ask" });
pathRow("P-EMPTY", "f1", "f1 empty: read with an empty path string (unusable)", "read", { path: "" }, { basis: "R1", expect: "ask" });
pathRow("P-EMPTY", "f1", "f1 empty: write with no path (unusable)", "write", {}, { basis: "R1", expect: "ask" });
pathRow("P-EMPTY", "f1", "f1 empty: edit with no path (unusable)", "edit", {}, { basis: "R1", expect: "ask" });
bashRow("P-EMPTY", "f1", "f1 empty: bash cat with no operand (stdin)", "cat", { basis: "R1", expect: "pass" });
bashRow("P-EMPTY", "f1", "f1 empty: bash cat \"\" (empty quoted operand)", 'cat ""', { basis: "R1", expect: "pass" });
bashRow("P-EMPTY", "f1", "f1 empty: bash grep -e pattern (no file operand)", "grep -e pattern", { basis: "R1", expect: "pass" });

// --- P-TILDE ---------------------------------------------------------------
pathRow("P-TILDE", "f1", "f1 tilde: read ~ with the default real home", "read", { path: "~" }, { basis: "R1", expect: "ask" });
pathRow("P-TILDE", "f1", "f1 tilde: read ~ with a planted out-of-scope home", "read", { path: "~" }, { basis: "R1", expect: "ask", home: t1.home });
pathRow("P-TILDE", "f1", "f1 tilde: read ~/file.txt with a planted in-scope home", "read", { path: "~/file.txt" }, { basis: "R1", expect: "pass", home: t1.inside });
bashRow("P-TILDE", "f1", "f1 tilde: bash cat ~ with a planted out-of-scope home", "cat ~", { basis: "R1", expect: "ask", home: t1.home });
bashRow("P-TILDE", "f1", "f1 tilde: bash cat ~/file.txt with a planted in-scope home", "cat ~/file.txt", { basis: "R1", expect: "pass", home: t1.inside });
bashRow("P-TILDE", "f1", "f1 tilde: bash cat ~root/.bashrc (~user form, bash expands it)", "cat ~root/.bashrc", { basis: "R1", expect: "ask" });
for (const fixture of ["f1", "f2", "f3", "f4", "f5", "f6", "f7"]) {
	pathRow("P-TILDE", fixture, `${fixture} tilde: read ~other/x (the ~user form stays literal, resolves under the cwd)`, "read", { path: "~other/x" }, { basis: "R1", expect: "pass" });
}

// --- P-UNICODE: the boundary-name spot --------------------------------------
pathRow("P-UNICODE", "f1", "f1 unicode: read the ascii-space dir spelled with U+00A0 (normalization converts)", "read", { path: "inside/a\u00A0b/file.txt" }, { basis: "R1", expect: "pass" });
pathRow("P-UNICODE", "f1", "f1 unicode: read the ascii-space dir spelled with U+3000", "read", { path: "inside/a\u3000b" }, { basis: "R1", expect: "pass" });

// --- P-TOOLS: the six gated path tools --------------------------------------
pathRow("P-TOOLS", "f1", "f1 tools: write a new in-root file", "write", { path: "inside/new.txt", content: "x" }, { basis: "R1", expect: "pass" });
pathRow("P-TOOLS", "f1", "f1 tools: edit an in-root file", "edit", { path: "inside/file.txt", old_string: "a", new_string: "b" }, { basis: "R1", expect: "pass" });
pathRow("P-TOOLS", "f1", "f1 tools: grep an in-root dir", "grep", { path: "inside" }, { basis: "R1", expect: "pass" });
pathRow("P-TOOLS", "f1", "f1 tools: find an in-root dir", "find", { path: "inside" }, { basis: "R1", expect: "pass" });
pathRow("P-TOOLS", "f1", "f1 tools: ls an in-root dir", "ls", { path: "inside" }, { basis: "R1", expect: "pass" });
pathRow("P-TOOLS", "f1", "f1 tools: write outside", "write", { path: "../outside/new.txt", content: "x" }, { basis: "R1", expect: "ask" });
pathRow("P-TOOLS", "f1", "f1 tools: edit outside", "edit", { path: "../outside/target.txt", old_string: "a", new_string: "b" }, { basis: "R1", expect: "ask" });
pathRow("P-TOOLS", "f1", "f1 tools: grep outside", "grep", { path: "../outside" }, { basis: "R1", expect: "ask" });
pathRow("P-TOOLS", "f1", "f1 tools: find outside", "find", { path: "../outside" }, { basis: "R1", expect: "ask" });
pathRow("P-TOOLS", "f1", "f1 tools: ls outside", "ls", { path: "../outside" }, { basis: "R1", expect: "ask" });

// ===== COMMANDS AXIS ====================================================

// --- C-FIND: the action-flag floor posture (PI-12) -----------------------
// The executor family (-exec with -execdir behind it, -ok with -okdir,
// either terminator) and the synthesis family (-printf, -fprintf) ask
// family-wide through the scan floor; the plain emitters (-print,
// -print0, -ls), the file writers (-fprint, -fprint0, -fls, gated by
// their file-target operands), and -delete (gated by the roots
// operand) keep their pass.
bashRow("C-FIND", "f1", "f1 find: find inside (bare name defaults in)", "find inside", { basis: "R1", expect: "pass" });
bashRow("C-FIND", "f1", "f1 find: find . (dot defaults in)", "find .", { basis: "R1", expect: "pass" });
bashRow("C-FIND", "f1", "f1 find: find / (filesystem-wide)", "find /", { basis: "R1", expect: "ask" });
bashRow("C-FIND", "f1", "f1 find: find inside -name '*.txt' (-name value is pattern data)", "find inside -name '*.txt'", { basis: "R2+R1", expect: "pass" });
bashRow("C-FIND", "f1", "f1 find: find /etc -name x (out-of-scope root operand)", "find /etc -name x", { basis: "R1", expect: "ask" });
bashRow("C-FIND", "f1", "f1 find: find inside -exec rm {} \\; (executor class; the in-scope bare-name root leaves no operand to gate)", "find inside -exec rm {} \\;", { basis: "R3", expect: "ask" });
bashRow("C-FIND", "f1", "f1 find: find inside -ok rm {} \\; (the prompting executor twin)", "find inside -ok rm {} \\;", { basis: "R3", expect: "ask" });
bashRow("C-FIND", "f1", "f1 find: find inside -printf '%p\\n' (synthesis class)", "find inside -printf '%p\\n'", { basis: "R3", expect: "ask" });
bashRow("C-FIND", "f1", "f1 find: find inside -fprintf smx-f.txt '%p' (synthesis class, in-scope file)", "find inside -fprintf smx-f.txt '%p'", { basis: "R3", expect: "ask" });
bashRow("C-FIND", "f1", "f1 find: find inside -fprintf a tmp spelling '%p' (the out-of-scope file operand gates)", `find inside -fprintf ${path.join(REAL_TMP, "scope-matrix-f.txt")} '%p'`, { basis: "R1", expect: "ask" });
bashRow("C-FIND", "f1", "f1 find: echo $(find inside) (bounded producer, in-scope operands)", "echo $(find inside)", { basis: "R6+R1", expect: "pass" });
bashRow("C-FIND", "f6", "f6 find: find the store root (extra root admitted)", `find ${t6.store}`, { basis: "R1", expect: "pass" });
bashRow("C-FIND", "f1", "f1 find: find inside -execdir rm {} \\; (the -exec prefix's directory twin)", "find inside -execdir rm {} \\;", { basis: "R3", expect: "ask" });
bashRow("C-FIND", "f1", "f1 find: find inside -okdir rm {} + (the -ok prefix's directory twin, plus terminator)", "find inside -okdir rm {} +", { basis: "R3", expect: "ask" });
bashRow("C-FIND", "f1", "f1 find: find inside -exec rm {} + (the plus terminator)", "find inside -exec rm {} +", { basis: "R3", expect: "ask" });
bashRow("C-FIND", "f1", "f1 find: find inside -fprint smx-f.txt (the allowed file writer, in-scope target)", "find inside -fprint smx-f.txt", { basis: "R1", expect: "pass" });
bashRow("C-FIND", "f1", "f1 find: find inside -printf '%p\\n' | xargs rm (the pipe re-entry composition, floored producer)", "find inside -printf '%p\\n' | xargs rm", { basis: "R3", expect: "ask" });
bashRow("C-FIND", "f1", "f1 find: find inside -print0 | xargs -0 rm (the plain-emitter twin stays pass)", "find inside -print0 | xargs -0 rm", { basis: "R1", expect: "pass" });

// --- C-RM: the cleanup family at the real-scope fixture (companions ride
// the exemption under the PI-13 compound ruling's unchanged guard
// inventory; a stdin-script consumer stage beside the confined rm
// refuses the companion branch, keeping the composed ask)
bashRow("C-RM", "f2", "f2 rm: rm -rf a confined tmp operand", `rm -rf ${path.join(REAL_TMP, "scope-matrix-c")}`, { basis: "R5", expect: "pass" });
bashRow("C-RM", "f2", "f2 rm: rm -r a confined tmp operand", `rm -r ${path.join(REAL_TMP, "scope-matrix-c")}`, { basis: "R5", expect: "pass" });
bashRow("C-RM", "f2", "f2 rm: rm --recursive a confined tmp operand", `rm --recursive ${path.join(REAL_TMP, "scope-matrix-c")}`, { basis: "R5", expect: "pass" });
bashRow("C-RM", "f2", "f2 rm: rm -rf two confined tmp operands", `rm -rf ${path.join(REAL_TMP, "a")} ${path.join(REAL_TMP, "b")}`, { basis: "R5", expect: "pass" });
bashRow("C-RM", "f2", "f2 rm: rm -rf a tmp literal-prefix glob", `rm -rf ${path.join(REAL_TMP, "pre-*")}`, { basis: "R5", expect: "pass" });
bashRow("C-RM", "f2", "f2 rm: rm -rf a tmp later-component glob", `rm -rf ${path.join(REAL_TMP, "x", "*")}`, { basis: "R5", expect: "pass" });
bashRow("C-RM", "f2", "f2 rm: rm -rf -- a confined tmp operand (the -- separator)", `rm -rf -- ${path.join(REAL_TMP, "a")}`, { basis: "R5", expect: "pass" });
bashRow("C-RM", "f2", "f2 rm: rm with the flag after the operand", `rm ${path.join(REAL_TMP, "a")} -rf`, { basis: "R5", expect: "pass" });
bashRow("C-RM", "f2", "f2 rm: rm -rf a relative operand (not confined)", "rm -rf ./build", { basis: "R5", expect: "ask" });
bashRow("C-RM", "f2", "f2 rm: rm -rf a tmp leading-star glob", `rm -rf ${path.join(REAL_TMP, "*x")}`, { basis: "R5", expect: "ask" });
bashRow("C-RM", "f2", "f2 rm: rm -rf a tmp traversal popping above the tmp root", `rm -rf ${path.join(REAL_TMP, "x", "..", "..")}`, { basis: "R5", expect: "ask" });
bashRow("C-RM", "f2", "f2 rm: rm -rf a tmp traversal escaping to /etc", `rm -rf ${path.join(REAL_TMP, "..", "etc")}`, { basis: "R5", expect: "ask" });
bashRow("C-RM", "f2", "f2 rm: rm -rf a confined tmp operand with an echo companion (the PI-13 companion branch)", `rm -rf ${path.join(REAL_TMP, "a")} && echo done`, { basis: "R5", expect: "pass" });
bashRow("C-RM", "f2", "f2 rm: a compound of two confined rms", `rm -rf ${path.join(REAL_TMP, "a")} && rm -rf ${path.join(REAL_TMP, "b")}`, { basis: "R5", expect: "pass" });
bashRow("C-RM", "f2", "f2 rm: rm -rf a confined tmp operand with an out-of-scope cat companion (the companion's scope posture governs)", `rm -rf ${path.join(REAL_TMP, "a")} && cat /etc/passwd`, { basis: "R1+R5", expect: "ask" });
bashRow("C-RM", "f2", "f2 rm: rm -rf a confined tmp operand with a non-recursive rm sibling (the rm-family boundary)", `rm -rf ${path.join(REAL_TMP, "a")} && rm ${path.join(REAL_TMP, "b")}`, { basis: "R5", expect: "ask" });
bashRow("C-RM", "f2", "f2 rm: rm -rf a confined tmp operand with a sudo companion (the class guard)", `rm -rf ${path.join(REAL_TMP, "a")} && sudo id`, { basis: "R5", expect: "ask" });
bashRow("C-RM", "f2", "f2 rm: rm -rf a confined tmp operand with an in-scope cat companion (compositionality)", `rm -rf ${path.join(REAL_TMP, "a")} && cat inside/file.txt`, { basis: "R5+R1", expect: "pass" });
bashRow("C-RM", "f2", "f2 rm: rm -rf a confined tmp operand with a sudo feed piped into bash (the consumer-stage refusal)", `rm -rf ${path.join(REAL_TMP, "a")} && echo 'sudo id' | bash`, { basis: "R5", expect: "ask" });
bashRow("C-RM", "f1", "f1 rm: rm -rf a tmp operand at the custom-root posture (the real tmp is not admitted here)", `rm -rf ${path.join(REAL_TMP, "scope-matrix-c")}`, { basis: "R1+R5", expect: "ask" });

// --- C-GIT ---------------------------------------------------------------
bashRow("C-GIT", "f1", "f1 git: git status (no operands)", "git status", { basis: "R2+R1", expect: "pass" });
bashRow("C-GIT", "f1", "f1 git: git status an in-scope pathspec", "git status inside/file.txt", { basis: "R1", expect: "pass" });
bashRow("C-GIT", "f1", "f1 git: git add an in-scope pathspec", "git add inside/file.txt", { basis: "R1", expect: "pass" });
bashRow("C-GIT", "f1", "f1 git: git log an out-of-scope pathspec", "git log ../outside", { basis: "R1", expect: "ask" });
bashRow("C-GIT", "f1", "f1 git: git -C an out-of-scope repo dir", "git -C ../outside status", { basis: "R1", expect: "ask" });
bashRow("C-GIT", "f1", "f1 git: git commit -m citing an out-of-scope path (message data)", 'git commit -m "mention /etc/passwd"', { basis: "R2", expect: "pass" });
bashRow("C-GIT", "f1", "f1 git: git commit -F an out-of-scope message file (spaced)", "git commit -F ../outside/msg.txt", { basis: "R1", expect: "ask" });
bashRow("C-GIT", "f1", "f1 git: git commit -F an out-of-scope message file (glued)", "git commit -F../outside/msg.txt", { basis: "R1", expect: "ask" });
bashRow("C-GIT", "f6", "f6 git: git status the store-spelled pathspec (extra root admitted)", `git status ${t6.store}/task.md`, { basis: "R1", expect: "pass" });

// --- C-SED: slash-delimited patterns (the EXT-34 role model) --------------
bashRow("C-SED", "f1", "f1 sed: sed s/foo/bar/ (script positional only, skipped)", "sed s/foo/bar/", { basis: "R2", expect: "pass" });
bashRow("C-SED", "f1", "f1 sed: sed s/foo/bar/ inside/file.txt", "sed s/foo/bar/ inside/file.txt", { basis: "R2+R1", expect: "pass" });
bashRow("C-SED", "f1", "f1 sed: sed '/^pattern/d' inside/file.txt (slash-leading script)", "sed '/^pattern/d' inside/file.txt", { basis: "R2+R1", expect: "pass" });
bashRow("C-SED", "f1", "f1 sed: sed -n s/a/b/p inside/file.txt", "sed -n s/a/b/p inside/file.txt", { basis: "R2+R1", expect: "pass" });
bashRow("C-SED", "f1", "f1 sed: sed -e 's/x/y/' inside/file.txt", "sed -e 's/x/y/' inside/file.txt", { basis: "R2+R1", expect: "pass" });
bashRow("C-SED", "f1", "f1 sed: sed --expression=s/x/y inside/file.txt", "sed --expression=s/x/y inside/file.txt", { basis: "R2+R1", expect: "pass" });
bashRow("C-SED", "f1", "f1 sed: sed s#a#b# inside/file.txt (hash-delimited script)", "sed s#a#b# inside/file.txt", { basis: "R2+R1", expect: "pass" });
bashRow("C-SED", "f1", "f1 sed: sed -f an out-of-scope script file", "sed -f ../outside/sed.sh inside/file.txt", { basis: "R1", expect: "ask" });
bashRow("C-SED", "f1", "f1 sed: sed --file= an out-of-scope script file", "sed --file=../outside/sed.sh inside/file.txt", { basis: "R1", expect: "ask" });
bashRow("C-SED", "f1", "f1 sed: sed s/foo/bar/ an out-of-scope file operand", "sed s/foo/bar/ ../outside/target.txt", { basis: "R1", expect: "ask" });
bashRow("C-SED", "f6", "f6 sed: sed s/foo/bar/ the store-spelled file (extra root admitted)", `sed s/foo/bar/ ${t6.store}/task.md`, { basis: "R2+R1", expect: "pass" });

// --- C-AWK: the ruled program-operand class (PI-10) -----------------------
// The slash-leading program operand classifies as role-argument data
// per the sed EXT-34 posture (the PI-10 ruling): the live class passes
// while every position where awk takes a real file keeps gating. The
// boundary rows pin the ruled shape: an -e program-text value passes,
// an unlisted flag spelling collapses the table so the slash-leading
// program asks again (R3, the fail-closed drift), and an
// identifier-anchored assignment operand passes (awk never opens one).
// The exec-bearing subset (system(, pipe-to-command) reverts to the
// unmodeled ask through the guard; the program-embedded open residual
// is pinned in the workspace-fence suite with its census rationale.
bashRow("C-AWK", "f1", "f1 awk: awk '/^re/ { print }' inside/file.txt (slash-leading program, the ruled role-model data position)", "awk '/^re/ { print }' inside/file.txt", { basis: "R2+R1", expect: "pass" });
bashRow("C-AWK", "f1", "f1 awk: awk '{ print $1 }' inside/file.txt (slashless program, quoted positional)", "awk '{ print $1 }' inside/file.txt", { basis: "R2+R1", expect: "pass" });
bashRow("C-AWK", "f1", "f1 awk: awk '{print}' (program only)", "awk '{print}'", { basis: "R2", expect: "pass" });
bashRow("C-AWK", "f1", "f1 awk: awk -f an in-root program file", "awk -f prog.awk inside/file.txt", { basis: "R1", expect: "pass" });
bashRow("C-AWK", "f1", "f1 awk: awk -f an out-of-scope program file", "awk -f ../outside/prog.awk", { basis: "R1", expect: "ask" });
bashRow("C-AWK", "f6", "f6 awk: awk '/^re/ {print}' the store-spelled file (the ruled class at the extra-root posture)", `awk '/^re/ {print}' ${t6.store}/task.md`, { basis: "R2+R1", expect: "pass" });
bashRow("C-AWK", "f1", "f1 awk: awk -e '/^re/ { print }' (the program-text flag value, ruled data)", "awk -e '/^re/ { print }'", { basis: "R2", expect: "pass" });
bashRow("C-AWK", "f1", "f1 awk: awk -i '/^re/ { print }' inside/file.txt (the unlisted flag collapse, drift fail-closed)", "awk -i '/^re/ { print }' inside/file.txt", { basis: "R3", expect: "ask" });
bashRow("C-AWK", "f1", "f1 awk: awk '{print}' var=/etc/passwd (the assignment operand is data awk never opens)", "awk '{print}' var=/etc/passwd", { basis: "R2", expect: "pass" });

// --- C-GREP: quoted pattern strings ---------------------------------------
bashRow("C-GREP", "f1", "f1 grep: grep pattern inside/file.txt", "grep pattern inside/file.txt", { basis: "R2+R1", expect: "pass" });
bashRow("C-GREP", "f1", "f1 grep: grep 'a/b' inside/file.txt (slash inside the pattern)", "grep 'a/b' inside/file.txt", { basis: "R2+R1", expect: "pass" });
bashRow("C-GREP", "f1", "f1 grep: grep '/^x/' inside/file.txt (slash-leading pattern)", "grep '/^x/' inside/file.txt", { basis: "R2+R1", expect: "pass" });
bashRow("C-GREP", "f1", "f1 grep: grep -e 'x/y' inside/file.txt", "grep -e 'x/y' inside/file.txt", { basis: "R2+R1", expect: "pass" });
bashRow("C-GREP", "f1", "f1 grep: grep -f an out-of-scope pattern file", "grep -f ../outside/patterns.txt inside/file.txt", { basis: "R1", expect: "ask" });
bashRow("C-GREP", "f1", "f1 grep: grep --exclude-from= (unmodeled flag collapses the role table)", "grep --exclude-from=../outside/x inside/file.txt", { basis: "R3", expect: "ask" });
bashRow("C-GREP", "f1", "f1 grep: grep -q pattern (no file operand)", "grep -q pattern", { basis: "R2", expect: "pass" });
bashRow("C-GREP", "f6", "f6 grep: grep pattern the store-spelled file (extra root admitted)", `grep pattern ${t6.store}/task.md`, { basis: "R2+R1", expect: "pass" });

// --- C-SUBST: command substitution ----------------------------------------
bashRow("C-SUBST", "f1", "f1 subst: ls $(git rev-parse --show-toplevel) (the live planning-session row)", "ls $(git rev-parse --show-toplevel)", { basis: "R6", expect: "ask" });
bashRow("C-SUBST", "f1", "f1 subst: echo $(ls inside) (bounded producer)", "echo $(ls inside)", { basis: "R6+R1", expect: "pass" });
bashRow("C-SUBST", "f1", "f1 subst: rm -rf `echo a tmp spelling` (backtick, echo unbounded)", "rm -rf `echo /tmp/scope-matrix-a`", { basis: "R6", expect: "ask" });
bashRow("C-SUBST", "f1", "f1 subst: cat $(pwd)/inside/file.txt (pwd unbounded)", "cat $(pwd)/inside/file.txt", { basis: "R6", expect: "ask" });
bashRow("C-SUBST", "f1", "f1 subst: echo ${HOME} (brace variable expansion)", "echo ${HOME}", { basis: "R6", expect: "ask" });
bashRow("C-SUBST", "f1", "f1 subst: echo $? (the EXT-68 integer-special safe class)", "echo $?", { basis: "R6", expect: "pass" });

// --- C-DATE: the format-string colon class --------------------------------
bashRow("C-DATE", "f1", "f1 date: date +%H:%M (colon format, data)", "date +%H:%M", { basis: "R2", expect: "pass" });
bashRow("C-DATE", "f1", "f1 date: date +%Y/%m/%d (slash-bearing format, lexically in-cwd)", "date +%Y/%m/%d", { basis: "R2", expect: "pass" });
bashRow("C-DATE", "f1", "f1 date: date '+%Y-%m-%d %H:%M:%S' (quoted format)", "date '+%Y-%m-%d %H:%M:%S'", { basis: "R2", expect: "pass" });
bashRow("C-DATE", "f1", "f1 date: date -d now +%H:%M", "date -d now +%H:%M", { basis: "R2", expect: "pass" });

// --- C-TASKS: the tasks CLI invocations ------------------------------------
bashRow("C-TASKS", "f1", "f1 tasks: log with --from and a message citing an out-of-scope path", "tasks log file.md --from worker 'message citing /etc/passwd'", { basis: "R2", expect: "pass" });
bashRow("C-TASKS", "f1", "f1 tasks: log with a two-token message citing a relative escape", "tasks log file.md 'two token message with ../outside ref'", { basis: "R2", expect: "pass" });
bashRow("C-TASKS", "f1", "f1 tasks: report with a digest citing an out-of-scope path", "tasks report file.md --slug plan --digest 'digest citing /etc/x'", { basis: "R2", expect: "pass" });
bashRow("C-TASKS", "f1", "f1 tasks: report an out-of-scope body file (positional operand)", "tasks report ../outside/body.md --slug plan", { basis: "R1", expect: "ask" });
bashRow("C-TASKS", "f1", "f1 tasks: report the - stdin spelling (not path-like)", "tasks report - --slug plan --digest d", { basis: "R2", expect: "pass" });
bashRow("C-TASKS", "f1", "f1 tasks: show with --section", "tasks show file.md --section 'Work Log'", { basis: "R2", expect: "pass" });
bashRow("C-TASKS", "f1", "f1 tasks: edit with --section", "tasks edit file.md --section Objective", { basis: "R2", expect: "pass" });
bashRow("C-TASKS", "f1", "f1 tasks: new with a --name citing an out-of-scope path", "tasks new --name 'task name citing /etc/x'", { basis: "R2", expect: "pass" });
bashRow("C-TASKS", "f1", "f1 tasks: set with a Key=Value reason citing an out-of-scope path", "tasks set file.md 'Status=Done' 'Status Reason=superseded by /etc/x'", { basis: "R2", expect: "pass" });
bashRow("C-TASKS", "f1", "f1 tasks: --dir an out-of-scope board root (operand flag)", "tasks --dir /etc/board log file.md", { basis: "R1", expect: "ask" });
bashRow("C-TASKS", "f1", "f1 tasks: an unlisted verb with an in-scope operand (generic extraction fallback gates it)", "tasks frobnicate inside/file.txt", { basis: "R1", expect: "pass" });
bashRow("C-TASKS", "f1", "f1 tasks: an unlisted verb with an out-of-scope operand (the fallback still gates)", "tasks frobnicate ../outside/target.txt", { basis: "R1+R3", expect: "ask" });
bashRow("C-TASKS", "f1", "f1 tasks: a store-spelled taskfile at the custom-root posture (the store root is not admitted here)", `tasks show ${path.join(t1.root, "store", "task.md")}`, { basis: "R1", expect: "ask" });
bashRow("C-TASKS", "f6", "f6 tasks: a store-spelled taskfile (extra root admitted)", `tasks show ${t6.store}/task.md`, { basis: "R1", expect: "pass" });
bashRow("C-TASKS", "f6", "f6 tasks: log a store-spelled taskfile with --from", `tasks log ${t6.store}/task.md --from worker 'msg'`, { basis: "R1+R2", expect: "pass" });

// --- C-CD: cd/pushd targets -------------------------------------------------
for (const fixture of ["f1", "f2", "f3", "f4", "f5", "f6", "f7"]) {
	bashRow("C-CD", fixture, `${fixture} cd: cd inside (relative in-root target)`, "cd inside", { basis: "R1", expect: "pass" });
}
bashRow("C-CD", "f1", "f1 cd: cd .. (parent of the cwd)", "cd ..", { basis: "R1", expect: "ask" });
bashRow("C-CD", "f2", "f2 cd: cd .. (the parent sits inside the admitted tmp subtree at f2)", "cd ..", { basis: "R1", expect: "pass" });
for (const fixture of ["f3", "f4", "f5", "f6", "f7"]) {
	bashRow("C-CD", fixture, `${fixture} cd: cd .. (parent of the cwd)`, "cd ..", { basis: "R1", expect: "ask" });
}
bashRow("C-CD", "f1", "f1 cd: cd ../outside (relative escape target)", "cd ../outside", { basis: "R1", expect: "ask" });
bashRow("C-CD", "f1", "f1 cd: cd /etc (absolute out-of-scope target)", "cd /etc", { basis: "R1", expect: "ask" });
bashRow("C-CD", "f1", "f1 cd: cd ~ (the home target)", "cd ~", { basis: "R1", expect: "ask" });
bashRow("C-CD", "f1", "f1 cd: cd with no target (home)", "cd", { basis: "R1", expect: "ask" });
bashRow("C-CD", "f1", "f1 cd: cd - (the OLDPWD target)", "cd -", { basis: "R1", expect: "ask" });
bashRow("C-CD", "f1", "f1 cd: pushd ../outside", "pushd ../outside", { basis: "R1", expect: "ask" });

// --- C-ANSI: the ANSI-C quoted operand (PI-11) ---------------------------
// The $'...' form is an argument shape (the translated-string
// precedent): bash decodes a fixed C escape table inside it and
// expands nothing else, so the decoded bytes gate as an ordinary
// quoted operand under R1. The escape-manufacture rows prove the
// decoder cannot under-decode a traversal into an in-scope spelling.
// The two residual rows record the raw-dollar postures that stay
// conservative on $'...' spellings (the executor payload backstop and
// the confined-rm guard key on raw $ bytes and refuse first; no row
// asserts those shapes pass, so no divergence stands there).
bashRow("C-ANSI", "f1", "f1 ansi: cat $'../outside/target.txt' (the escaping twin asks like its plain twin)", "cat $'../outside/target.txt'", { basis: "R1", expect: "ask" });
bashRow("C-ANSI", "f1", "f1 ansi: cat $'\\x2e\\x2e/outside/target.txt' (hex-manufactured dots escape)", "cat $'\\x2e\\x2e/outside/target.txt'", { basis: "R1", expect: "ask" });
bashRow("C-ANSI", "f1", "f1 ansi: cat $'..\\x2fetc/passwd' (hex-manufactured slash escapes)", "cat $'..\\x2fetc/passwd'", { basis: "R1", expect: "ask" });
bashRow("C-ANSI", "f1", "f1 ansi: cat $'in\\x73ide/file.txt' (hex-manufactured in-scope bytes pass)", "cat $'in\\x73ide/file.txt'", { basis: "R1", expect: "pass" });
bashRow("C-ANSI", "f1", "f1 ansi: cat $'\\056\\056/outside/target.txt' (octal-manufactured dots escape)", "cat $'\\056\\056/outside/target.txt'", { basis: "R1", expect: "ask" });
bashRow("C-ANSI", "f1", "f1 ansi: cat $'\\u002e\\u002e/outside/target.txt' (unicode-manufactured dots escape)", "cat $'\\u002e\\u002e/outside/target.txt'", { basis: "R1", expect: "ask" });
bashRow("C-ANSI", "f1", "f1 ansi: bash -c $'cat inside/f' (the executor raw-dollar backstop refuses the spelling first, a recorded over-ask)", "bash -c $'cat inside/f'", { basis: "R6", expect: "ask" });
bashRow("C-ANSI", "f2", "f2 ansi: rm -rf $'/tmp/x' (the confined-rm raw-dollar guard refuses the spelling first, a recorded over-ask)", "rm -rf $'/tmp/x'", { basis: "R5", expect: "ask" });

// ===== FAIL-CLOSED FAMILY ================================================

pathRow("F-HEADLESS", "f1", "f1 headless: read outside blocks without prompting", "read", { path: "../outside/target.txt" }, { basis: "R7", expect: "block", headless: true });
bashRow("F-HEADLESS", "f1", "f1 headless: bash cat outside blocks without prompting", "cat ../outside/target.txt", { basis: "R7", expect: "block", headless: true });
pathRow("F-HEADLESS", "f1", "f1 headless: read in-scope passes", "read", { path: "inside/file.txt" }, { basis: "R7", expect: "pass", headless: true });
bashRow("F-HEADLESS", "f1", "f1 headless: bash cat in-scope passes", "cat inside/file.txt", { basis: "R7", expect: "pass", headless: true });
pathRow("F-SEAL", "f1", "f1 seal: degraded seal asks an outside read under UI", "read", { path: "../outside/target.txt" }, { basis: "R7", expect: "ask", degraded: true });
pathRow("F-SEAL", "f1", "f1 seal: degraded seal blocks an outside read headless", "read", { path: "../outside/target.txt" }, { basis: "R7", expect: "block", degraded: true, headless: true });
bashRow("F-SEAL", "f1", "f1 seal: degraded seal asks even an in-scope bash call under UI", "cat inside/file.txt", { basis: "R7", expect: "ask", degraded: true });
bashRow("F-SEAL", "f1", "f1 seal: degraded seal blocks an in-scope bash call headless", "cat inside/file.txt", { basis: "R7", expect: "block", degraded: true, headless: true });
bashRow("F-BAIL", "f1", "f1 bail: an unterminated quote biases to ask (ERROR tree)", 'cat ../outside/target.txt"', { basis: "R7", expect: "ask" });
bashRow("F-BAIL", "f1", "f1 bail: an unterminated quote blocks headless", 'cat ../outside/target.txt"', { basis: "R7", expect: "block", headless: true });

// --- row-table accounting pins -------------------------------------------
//
// Literals by design (the EXT-52-2 accounting shape): a row added,
// removed, or moved changes a pinned number and fails the suite, so
// the matrix cannot drift from its recorded placement.

const EXPECTED_ROW_COUNT = 269;
const EXPECTED_FAMILY_COUNTS = {
	"P-REL-IN": 7,
	"P-REL-ESC": 7,
	"P-DOTDOT-IN": 7,
	"P-DOT": 8,
	"P-ABS-IN": 6,
	"P-ABS-OUT": 7,
	"P-SYMLINK": 10,
	"P-GLOB": 15,
	"P-QUOTE": 5,
	"P-MAGIC": 6,
	"P-COLON": 5,
	"P-BARE-SLASH": 6,
	"P-TRAILSLASH": 6,
	"P-EMPTY": 11,
	"P-TILDE": 13,
	"P-UNICODE": 2,
	"P-TOOLS": 10,
	"C-FIND": 18,
	"C-RM": 20,
	"C-GIT": 9,
	"C-SED": 11,
	"C-AWK": 9,
	"C-GREP": 8,
	"C-SUBST": 6,
	"C-DATE": 4,
	"C-TASKS": 15,
	"C-CD": 20,
	"C-ANSI": 8,
	"F-HEADLESS": 4,
	"F-SEAL": 4,
	"F-BAIL": 2,
};
const EXPECTED_FIXTURE_COUNTS = {
	f1: 177,
	f2: 33,
	f3: 12,
	f4: 7,
	f6: 18,
	f7: 11,
	f5: 11,
};
const ALL_RULES = ["R1", "R2", "R3", "R4", "R5", "R6", "R7"];

// --- drivers --------------------------------------------------------------

async function driveRow(rowSpec) {
	const fixture = FIXTURES[rowSpec.fixture];
	const hasUI = !rowSpec.headless;
	const seal = rowSpec.degraded ? DEGRADED_SEAL : CLEAN_SEAL;
	const home = rowSpec.home;
	if (rowSpec.kind === "path") {
		const decision = decidePathToolCall({
			toolName: rowSpec.tool,
			input: rowSpec.input,
			sessionCwd: fixture.cwd,
			allowedRoots: fixture.roots,
			hasUI,
			seal,
			...(home === undefined ? {} : { home }),
		});
		return decision.action;
	}
	const decision = await decideBashToolCall({
		toolName: "bash",
		input: { command: rowSpec.command },
		sessionCwd: fixture.cwd,
		allowedRoots: fixture.roots,
		hasUI,
		seal,
		grammarSeal: CLEAN_SEAL,
		...(home === undefined ? {} : { home }),
	});
	return decision.action;
}

function basisRules(rowSpec) {
	return (rowSpec.basis ?? "").split("+").filter((token) => token.length > 0);
}

function structuralProblems() {
	const problems = [];
	rows.forEach((rowSpec, index) => {
		const where = `row ${index + 1} (${rowSpec.label ?? "<unlabeled>"})`;
		if (!rowSpec.label) problems.push(`${where}: missing label`);
		if (!rowSpec.family) problems.push(`${where}: missing family`);
		if (!FIXTURES[rowSpec.fixture]) problems.push(`${where}: unknown fixture ${rowSpec.fixture}`);
		if (rowSpec.kind !== "path" && rowSpec.kind !== "bash") problems.push(`${where}: bad kind ${rowSpec.kind}`);
		if (rowSpec.expect !== UNSET && !VERDICTS.has(rowSpec.expect)) {
			problems.push(`${where}: expect must be unset or one of pass|ask|block`);
		}
		if (rowSpec.doctrine !== null && !VERDICTS.has(rowSpec.doctrine)) {
			problems.push(`${where}: doctrine must be null or one of pass|ask|block`);
		}
		const cited = basisRules(rowSpec);
		if (cited.length === 0 || cited.some((rule) => !ALL_RULES.includes(rule))) {
			problems.push(`${where}: basis must cite the expectation rules (found "${rowSpec.basis}")`);
		}
		if (rowSpec.doctrine !== null && rowSpec.expect !== UNSET && rowSpec.doctrine === rowSpec.expect) {
			problems.push(`${where}: doctrine equals expect; drop the doctrine column (it records only divergences)`);
		}
	});
	const cited = new Set(rows.flatMap(basisRules));
	for (const rule of ALL_RULES) {
		if (!cited.has(rule)) problems.push(`rule coverage: ${rule} is cited by no row`);
	}
	return problems;
}

function familyCounts() {
	const counts = {};
	for (const rowSpec of rows) counts[rowSpec.family] = (counts[rowSpec.family] ?? 0) + 1;
	return counts;
}

function fixtureCounts() {
	const counts = {};
	for (const rowSpec of rows) counts[rowSpec.fixture] = (counts[rowSpec.fixture] ?? 0) + 1;
	return counts;
}

// --- the three modes ------------------------------------------------------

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

function checkAccounting(mode) {
	check(`${mode}: the row table accounts for its pinned length`, rows.length, EXPECTED_ROW_COUNT);
	const families = familyCounts();
	check(
		`${mode}: the row table accounts for its pinned per-family counts`,
		JSON.stringify(families),
		JSON.stringify(EXPECTED_FAMILY_COUNTS),
	);
	const fixtures = fixtureCounts();
	check(
		`${mode}: the row table accounts for its pinned per-fixture counts`,
		JSON.stringify(fixtures),
		JSON.stringify(EXPECTED_FIXTURE_COUNTS),
	);
}

async function runDefault() {
	for (const problem of structuralProblems()) {
		total++;
		failed++;
		console.log(`FAIL  structure: ${problem}`);
	}
	checkAccounting("default");
	for (const rowSpec of rows) {
		if (rowSpec.expect === UNSET) {
			total++;
			failed++;
			console.log(`FAIL  unset expectation: [${rowSpec.family}] ${rowSpec.label}`);
			console.log("      every row must carry an observed baseline; run --observe and transcribe");
			continue;
		}
		check(`[${rowSpec.family}] ${rowSpec.label}`, await driveRow(rowSpec), rowSpec.expect);
	}
	console.log(`scope-matrix (default): ${total - failed}/${total} checks passed over ${rows.length} rows`);
	console.log(`scope-matrix (default): recorded divergences (baseline vs doctrine): ${rows.filter((rowSpec) => rowSpec.doctrine !== null).length}`);
	if (failed > 0) process.exitCode = 1;
}

async function runObserve() {
	let unset = 0;
	let errors = 0;
	const verdictCounts = {};
	for (const rowSpec of rows) {
		let actual;
		try {
			actual = await driveRow(rowSpec);
		} catch (error) {
			errors++;
			console.log(`OBSERVE [${rowSpec.family}] ${rowSpec.label} -> ERROR: ${error instanceof Error ? error.message : String(error)}`);
			continue;
		}
		verdictCounts[actual] = (verdictCounts[actual] ?? 0) + 1;
		const marked = rowSpec.expect === UNSET ? " (UNSET)" : "";
		console.log(`OBSERVE [${rowSpec.family}] ${rowSpec.label} -> ${actual}${marked}`);
		if (rowSpec.expect === UNSET) unset++;
	}
	console.log(`scope-matrix (observe): ${rows.length} rows, ${unset} unset cells, ${errors} drive errors`);
	console.log(`scope-matrix (observe): verdict counts ${JSON.stringify(verdictCounts)}`);
	if (errors > 0) process.exitCode = 1;
}

async function runAudit() {
	for (const problem of structuralProblems()) {
		total++;
		failed++;
		console.log(`FAIL  structure: ${problem}`);
	}
	checkAccounting("audit");
	let findings = 0;
	for (const rowSpec of rows) {
		const doctrine = rowSpec.doctrine ?? rowSpec.expect;
		if (doctrine === UNSET) {
			total++;
			failed++;
			console.log(`FAIL  unset expectation: [${rowSpec.family}] ${rowSpec.label}`);
			continue;
		}
		const actual = await driveRow(rowSpec);
		check(`audit [${rowSpec.family}] ${rowSpec.label}`, actual, doctrine);
		if (rowSpec.expect !== UNSET && rowSpec.expect !== doctrine) {
			findings++;
			console.log(`FINDING ${findings}: [${rowSpec.family}] ${rowSpec.label}`);
			console.log(`    baseline=${rowSpec.expect} doctrine=${rowSpec.doctrine} basis=${rowSpec.basis}`);
		}
	}
	console.log(`scope-matrix (audit): ${total - failed}/${total} checks passed over ${rows.length} rows`);
	console.log(`scope-matrix (audit): ${findings} baseline/doctrine divergence(s) recorded as findings`);
	if (findings > 0 || failed > 0) process.exitCode = 1;
}

// --- entry -----------------------------------------------------------------

const mode = process.argv.includes("--audit") ? "audit" : process.argv.includes("--observe") ? "observe" : "default";
try {
	if (mode === "observe") await runObserve();
	else if (mode === "audit") await runAudit();
	else await runDefault();
} finally {
	for (const tree of [t1, t2, t3, t4, t6, t7]) fs.rmSync(tree.root, { recursive: true, force: true });
}
