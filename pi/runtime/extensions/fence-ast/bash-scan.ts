/**
 * The AST-backed detection layer for the workspace-fence bash pass
 * (unit PISCOPE-2-2, task PISCOPE-2). The lexical walker this module
 * replaces (scanBashWords and its segment/word model) retired with the
 * swap. Substitution is position-blind: ONE traversal collects every
 * expansion node wherever the grammar allows one (command names,
 * arguments, assignment and array values, redirect destinations,
 * interpolating heredoc bodies, case patterns, arithmetic, any
 * position), because bash's expansion is not tied to a syntactic
 * position and a position-enumerated check re-opens a silent-allow
 * hole at every position it fails to name. The EXT-68 safe class
 * narrows the traversal by node structure alone: an operator-free
 * expansion whose sole named child is a special_variable_name spelling an
 * integer-valued special parameter ($?, ${?}, $$, $#, $! - values
 * bash derives from shell state alone, provably integers) records
 * nothing, while every user-data-bearing expansion (ordinary
 * variables and the positional digits, @, *, -, subscripted values,
 * arithmetic, every substitution form) and every operator-carrying
 * brace form (the indirect bang ${!#}, the length hash ${#?}, case
 * modification) floors exactly as before.
 * Operand extraction is
 * deliberately position-aware (the grammar's word positions only):
 * operands are argument pieces, whole file_redirect destinations,
 * assignment and declaration values including array elements, and
 * cd/pushd arguments, while a command_name reads for executor
 * identity, not as an operand (the pinned historical posture), and an
 * expansion-shaped name asks through the substitution traversal. Quoting is
 * grammar structure, not a modeled
 * guess: a quoted operand extracts exactly as a bare one does, while a
 * quoted prose mention is argument data whose pieces still gate.
 *
 * Tree corrections the walk applies (the GPS quirk class, GPS parser
 * corrections for tree-sitter-bash issues #977/#979):
 *
 * - A redirect attached to a heredoc statement hangs inside the
 *   heredoc_redirect node rather than beside the command; the walk
 *   descends heredoc_redirect so the target still extracts, while
 *   heredoc tags, bodies, and content contribute no operands.
 * - A heredoc body is prose bash never parses as commands, but an
 *   interpolating body still runs its expansions; the walk scans
 *   bodies for expansion nodes (which ask). When the statement's
 *   command stream feeds a script consumer (any stdin-script identity
 *   among the stream's tokens: a shell, su, ssh, eval, an interpreter,
 *   or a bare-redirect exec; wrappers and their arguments looked
 *   through; the statement pipeline's last stage owning the
 *   statement's stdin, and every stage of a post-heredoc continuation
 *   pipeline consulted because each receives body-derived bytes), the
 *   body is that script's text, so its words extract and gate exactly
 *   as executor payload words do; a data consumer's heredoc stays
 *   data, and a here-string value under an active seam rides the same
 *   rule - including a pipeline-wide seam, because a here-string on
 *   any pipeline stage puts value-derived bytes on every later
 *   stage's stdin and a script consumer anywhere in the pipeline
 *   executes them (cat forwards its stdin; the posture reads
 *   presence, so an upstream stage that ignores stdin over-asks).
 *   The posture is position-independent, so a statement that merely
 *   mentions a shell word over-asks, the disclosed tradeoff.
 * - The grammar splits a mid-word backslash-newline continuation into
 *   two word nodes where bash glues them into one; bash removes the
 *   pair and splits the rest on whitespace, so the walk re-joins the
 *   words only when the source gap between them is exactly the pair:
 *   `cat foo\<newline>/etc/passwd` is one operand, while an indented
 *   or spaced continuation leaves two words, each gated on its own
 *   text.
 *
 * Deliberate semantic narrowing over the lexical scan, sanctioned by
 * the Decision Log answer to Blocks Q3 (2026-11-25 09:40): heredocs,
 * comments, grouping, and braces now parse to verdicts instead of
 * bailing; the bail class is the parse-health class (rootNode.hasError,
 * ERROR and missing tokens), the GPS parse-health precedent. An
 * ERROR-bearing parse bails to ask, and parser unavailability (load
 * failure, digest mismatch, expired init budget) rejects so the
 * consumer boundary asks fail-safe.
 *
 * The argument-role model (the EXT-52-1 consolidation): the sed
 * pattern-first skip (the EXT-34 closure) generalizes into a
 * per-command role table consulted by the extraction loop, fail-closed
 * at every level - an unmodeled command extracts exactly as before, an
 * unlisted verb or flag spelling keeps the current per-token behavior,
 * and a modeled data position exempts only argument bytes the threat
 * model proves never reach an open, an exec, or a consumer that
 * performs either (the corrected bound: the sed script argument is not
 * shell-executed and not path-extracted, while the sed script write and
 * read targets stay the documented pre-existing EXT-34 residual, their
 * modeling captured as deferred work). The PI-10 user ruling
 * (2026-12-17) carves the awk program operand out of the proof bound by
 * decision: its program-embedded access is interpreter code the fence
 * does not model, the ruled residual recorded below, revisitable
 * through a deferred awk sub-language analysis. The v1 vocabulary: sed (ported
 * verbatim), grep and rg pattern positionals plus -e and --regexp
 * values (matched text, never opened; -f and --file values are real
 * file reads and extract; any unlisted flag spelling collapses the
 * whole command to the current extraction, because a value the table
 * does not model can be a file the tool opens and positional roles
 * shift under unmodeled flag accounting), cut -d/-f/-b/-c values and
 * tr set arguments (character specs the tool consumes; cut file
 * positionals still extract, and tr reads stdin only, never its argv),
 * echo arguments (printed bytes, safe under the stream seam below), and
 * the tasks CLI, verb-keyed (log message and report digest values are
 * data; set's Key=Value positionals join them and new's name, status,
 * and priority values join them on new alone, the one verb whose CLI
 * parser dies on an unknown flag before any open, so the positional-
 * collecting verbs keep the base data set and a data spelling they do
 * not carry collapses to an ask; the taskfile positional, the --dir
 * value, and the report body file argument stay operands, with
 * --project, the identity operands --id and --generation, and the
 * valueless --force boolean admitted beside them; an unlisted verb or
 * flag spelling keeps the current extraction, so drift degrades to an
 * ask), and the git
 * staging family (EXT-60, the user charter ruling that git actions are
 * not file access): the modeled message verbs commit, tag, merge, and
 * stash push/save classify their -m/--message values as message data
 * under git's parse-options cluster semantics, while every path
 * operand keeps extracting and gating exactly as before (the confirmed
 * boundary), and a colon-leading magic pathspec asks family-wide
 * because it can spell the repository root the scan cannot resolve;
 * and awk joins by the PI-10 user ruling (2026-12-17): the program
 * operand and -e/--source values are role-argument data (the sed
 * EXT-34 posture), -f/--file values extract as program-file operands,
 * -v/--assign and -F/--field-separator values and identifier-anchored
 * assignment operands are data awk never opens, the exec-bearing
 * program subset (the system( call form, the quoted pipe-to-command
 * forms) reverts the command to the unmodeled posture through the
 * guard (which asks when the program or another operand carries
 * path-like bytes), and every unlisted flag spelling collapses the
 * whole command to the
 * current extraction (the grep drift doctrine: gawk's unmodeled value
 * flags name real files the tool opens); printf stays unmodeled with
 * the recorded reason (format
 * synthesis escapes). The
 * 2026-11-29 23:50 user directive is the acceptance driver: fencing
 * matches command plus file path, so a path reference in a data-
 * argument position passes while a real operand position gates. The
 * pattern over-ask class narrows to printf and the unmodeled
 * remainder; the awk residual the ruling records: program-embedded
 * opens (getline and print redirection targets) and non-guarded execs
 * (the indirect system(var) corner) stay ungated, the sed script
 * targets' own class, stated in the header residual.
 *
 * The stdin-script seam extends to pipe-fed and xargs-fed streams
 * (EXT-52-1): when a pipeline carries a stdin-script identity stage or
 * an xargs stage (xargs is an argv builder: its stdin words become the
 * command line it executes), the upstream stages argument text becomes
 * seam-feed text whose path-like words gate as scope operands, the
 * same word read the heredoc seam uses, so a data-argument exemption
 * cannot feed bytes past the gate into a consumer that executes them;
 * xargs joining the consumer set also closes the heredoc-fed xargs
 * hole (a body feeding xargs stayed data before, since xargs was not a
 * script identity). The consumer set stays one vocabulary: xargs rides
 * the same raw-dollar backstop as the script identities, a benign
 * dollar toward xargs over-asks (xargs expands nothing), the pinned
 * tradeoff of the uniform posture. The walk publishes the seam
 * contract as data: every seam-active text (a heredoc body, a
 * here-string value, or upstream pipe-fed argument text) lands in the
 * result's seamFeeds beside the consumer identity that executes it, so
 * a consumer of the scan re-parses the published text without
 * re-running the seam analysis. With parallel and xe joining beside
 * xargs (EXT-52-2, the amendment bundle: the pipe-fed deferred-consumer
 * flip closes rather than pins), the consumer set covers the argv
 * builders that execute their stdin as a command line; the residual is
 * the unknown-consumer corner: an identity outside the modeled set that
 * executes stdin stays ungated, the modeled-shape-list doctrine, and
 * the docs name the corner. One doc correction the same bundle binds:
 * the raw-dollar backstop covers the heredoc-body and here-string
 * postures only - the pipe-fed posture carries no raw-dollar backstop,
 * so a dollar-bearing word rides the data exemption toward the consumer
 * unless its literal form is path-like, in which case it gates on that
 * literal resolution (the pass spelling is pinned).
 *
 * The danger policy (EXT-52-2, the consolidation of the retired
 * permission-gate): the walk accumulates the danger trigger classes
 * beside executor and envVector, evaluating three shapes per command
 * node - a recursive rm read over every argument token (any flag order
 * or cluster closes the retired gate's regex gap), a sudo command
 * identity (directory prefixes stripped, one look-through level into
 * the wrapper set so env/time/xargs/exec-prefixed spellings keep
 * asking), and a chmod or chown mode-or-owner positional carrying 777
 * (a filename carrying 777 stops tripping). Data positions stay
 * mention-lenient (the 2026-11-29 23:50 directive). Nested text
 * re-parses recursively for danger under a bounded depth, asking past
 * the bound: executor payloads, and the published seamFeeds consumed as
 * data (never a seam re-analysis, the anti-re-walk guarantee). The
 * nested posture keeps the retired gate's executor-payload recall: the
 * nested text's words trip as words (the child shell or consumer
 * executes the text), so a quoted danger word inside a payload asks
 * where the outer mention class passes. The confined-rm exemption
 * ports over the parsed tree with its doctrine: only fully parsed
 * shapes earn leniency, so the structure check walks an allowlist
 * (program, list, pipeline, subshell, compound, command, name, arg
 * shapes; comments, redirects of every form including heredoc and
 * here-string, loops, negations, and any unmodeled node refuse) and
 * every command node must classify as a recursive rm (a plain-named
 * non-rm companion whose identity is no look-through wrapper and no
 * stdin-script consumer rides instead, the PI-13 compound ruling, so a
 * compound passes exactly when every non-executing segment passes
 * alone) whose operands' processed argv
 * texts are /tmp-confined (case-sensitive identity,
 * exact --recursive, no assignment prefix, plain flag tokens only; an
 * operand may be quoted or escaped, its quote-stripped and
 * escape-processed text confining under the verbatim lexical rule;
 * brace-split shapes refuse, their joined text not the runtime argv),
 * trailing slashes and bare tmp and escaping dotdot refuse). Two
 * leniencies, deliberate and pinned: grouping and subshell shapes now
 * parse, so a subshell-wrapped confined rm earns the exemption the
 * lexical bail refused; and the companion branch admits a plain-named
 * non-rm companion beside a confined rm. CR glued inside a word is
 * ordinary to bash, so
 * the danger token view re-joins adjacent word nodes whose source gap
 * is exactly a CR (the grammar splits them; the byte stays in the
 * word).
 */

import { withBashParse, type BashSyntaxNode } from "./bash-parser.ts";

/** The bash scope pass's extraction stage for one command, as pure data. */
export interface BashScanResult {
	/** The walk met an expansion node (any form bash would expand: $, ${}, $(), $(( )), backticks, process substitution) anywhere in the parsed tree: one position-blind traversal flags every expansion node the grammar produces except the safe class, an operator-free expansion whose sole named child is a special_variable_name spelling an integer-valued special parameter ($?, ${?}, $$, $#, $! - the value bash derives from shell state alone, provably an integer), which records nothing (an operator-carrying brace form, the indirect bang or the length hash, floors; escapes honored by the grammar; single-quoted text exempt except under executor shapes and seam-active heredoc or here-string text carrying a raw $ or backtick; the ANSI-C quoted string is an argument shape whose decoded bytes extract, not an expansion). */
	substitution: boolean;
	/** An executor invocation anywhere in one command node's token stream: a shell/su token with a -c or su long --command flag, ssh, eval, or a payload-carrying interpreter (python, node, perl, ruby, php, Rscript, osascript, lua) with its payload flag. Detection is position-independent over the stream, so a prefixed payload (sudo bash -c, watch bash -c, env python3 -c) re-splits exactly as a bare one does. */
	executor: boolean;
	/** The wrapper spelling when an executor shape rides behind command/env/nohup/nice/timeout/exec in one command node: the walk cannot see through it, so the call floors to ask. */
	interposed: string | null;
	/** The parse carries an ERROR or missing token (broken quoting, malformed syntax): the bail class is parse health, not a syntax vocabulary. */
	bail: boolean;
	/** The assigned variable name when the walk met an assignment in any posture (lone, command prefix, declaration, append, subscript) or an env spelling carrying a hijackable execution vector: the pinned floor (PROMPT_COMMAND, BASH_ENV, ZDOTDIR, ENV, LD_PRELOAD, LD_AUDIT, LD_LIBRARY_PATH, PS4, PATH, CDPATH, FPATH, HISTFILE) plus every LD_ loader-family name outside the inert allowlist. The shell or its loader consumes the value for deferred or indirect execution regardless of its shape, so the assignment itself floors the call to ask. */
	envVector: string | null;
	/** Set when a cd/pushd names no lexically resolvable target (bare cd, -, option-only). */
	cdAsk: string | null;
	/**
	 * Set when a git word stream carries a colon-leading argument token
	 * (EXT-60): a magic pathspec can spell the repository root, which
	 * the scan cannot resolve, so the consumer asks with this detail.
	 * The streams consulted are the top-level git identity (modeled
	 * message-data roles skip), interposer-stripped streams whose
	 * stripped spelling reaches the git identity, and executor-payload
	 * piece streams whose stripped spelling reaches the git identity.
	 * The strip consumes only command/env/nohup/nice/timeout/exec words
	 * plus the duration token a timeout identity positions before its
	 * command, and stops at any other word, assignments and flags
	 * included, so an early stop stays uncovered even when execution
	 * would reach git: env assignment words (env FOO=bar git add :/
	 * passes; the shell-assignment form FOO=bar git add :/ asks
	 * because its identity is git there), flag-carrying interposer
	 * spellings (timeout -k 5, timeout --preserve-status, nice -n 5),
	 * composite durations (timeout 1h30m), cross-token executor
	 * payloads (eval git add :/ passes; the quoted single-token form
	 * asks), and wrappers outside the vocabulary (watch git add :/
	 * passes; sudo is caught by the superuser danger floor, not this
	 * walk). Optional like the other provenance fields so suite scan
	 * injections stay valid; an absent value reads as null.
	 */
	gitMagicPathspecAsk?: string | null;
	/**
	 * Set when a find word stream carries an action flag of the
	 * disqualifying families (PI-12): the executor family (-exec, with
	 * -execdir behind it, and -ok, with -okdir) executes an arbitrary
	 * command over the walked tree whose payload the scan cannot see
	 * through, and the synthesis family (-printf, -fprintf) processes
	 * byte escapes that can synthesize path spellings the operand gate
	 * never saw, so the consumer asks with this detail. The consulted
	 * streams are the top-level find identity and interposer-stripped
	 * streams whose stripped spelling reaches find (the same strip the
	 * EXT-60 git ask runs) and, at executor shapes, the per-token
	 * executor-payload piece streams the git floor consults (PI-18,
	 * the git arm's exact mirror), so a find spelling riding inside a
	 * bash -c or eval payload asks on its first action flag and the
	 * trigger segment names the wrapping command node. The mirrored
	 * boundary stays: a payload whose words are separate argument
	 * tokens (bash -c find inside -exec rm {} \;) keeps its pass, the
	 * same cross-token residual the git floor records.
	 * Optional like the other provenance fields so suite scan
	 * injections stay valid; an absent value reads as null.
	 */
	findActionAsk?: string | null;
	/** Path-like operands in walk order, deduped; empty under substitution or bail. */
	operands: string[];
	/**
	 * Extraction-position provenance per operand text, keyed by operand, the
	 * first extraction winning on dedup (EXT-37): the ask reason names it so
	 * the prompt says exactly which role the path played in the command.
	 * Optional so suite scan injections stay valid; an absent entry reads as
	 * the plain argument posture at the consumer.
	 */
	operandPositions?: Record<string, string>;
	/**
	 * The trigger-segment provenance per operand text, keyed by operand
	 * with the same first-wins dedup as operandPositions (EXT-37): the
	 * value is the exact source text of the construct that extracted the
	 * operand - the owning command node's text for argument, cd-target,
	 * role-table, and interpreter/executor-label postures; the assignment
	 * node's text for assignment-value postures; the file_redirect node's
	 * text for redirect destinations; the heredoc_body node's text and the
	 * here-string value node's text for seam-fed pieces; the argument
	 * node's own source text for pipe-fed pieces (the piped spelling,
	 * quotes included). The ask display shows the segment that caused the
	 * prompt, never the full chained line. Optional like operandPositions
	 * so suite scan injections stay valid; an absent entry reads as the
	 * full command text at the consumer (the fail-safe fallback).
	 */
	operandSegments?: Record<string, string>;
	/**
	 * The first-trigger source text per ask floor, in the machinery's own
	 * flagging order (the expansion traversal over the tree first, then
	 * the walk's backstops and floor set-sites): the exact unchained
	 * command segment whose stream fired the floor (the command node, or
	 * the assignment node for the assignment posture), or the feeding
	 * construct's text for the fed-in backstops. The ask display consumes
	 * each entry with the full-line fail-safe fallback, so a chained
	 * command prompts showing exactly the segment that triggered. Optional
	 * like the other provenance fields so suite scan injections stay
	 * valid; an absent entry reads as the full command text at the
	 * consumer.
	 */
	triggerSegments?: BashTriggerSegments;
	/**
	 * The expansion kinds behind the substitution flag, in first-seen order,
	 * so the bias ask names what it saw. Optional like operandPositions for
	 * the same injection tolerance; an absent or empty list reads as the
	 * generic expansion ask.
	 */
	substitutionKinds?: string[];
	/**
	 * Which posture fired the env-vector floor: a variable assignment or an
	 * env spelling. Optional like the other provenance fields; an absent
	 * value reads as the assignment posture.
	 */
	envVectorPosture?: "assignment" | "env spelling";
	/**
	 * The proven-bounded command-substitution sites (EXT-40), in first-seen
	 * order; the consumer gates each site's inner operands through the
	 * verdict core before allowing the outer command. Optional like the
	 * other provenance fields so suite scan injections stay valid; an
	 * absent or empty list carries no allowance. Only meaningful while
	 * substitution is false: an unbounded site floors the whole call to
	 * the substitution ask before this list is consulted.
	 */
	boundedSubstitutions?: BoundedSubstitutionSite[];
	/**
	 * The seam contract (EXT-52-1): every seam-active text the walk
	 * consumed, paired with the consumer identity that executes it from
	 * its stdin. A heredoc body or here-string value under an active
	 * seam and the upstream argument text of a stage piped toward a
	 * stdin-script or xargs consumer each land here, so a consumer of
	 * the scan re-parses the published text instead of re-running the
	 * seam analysis. Optional like the other provenance fields so suite
	 * scan injections stay valid; an absent or empty list carries no
	 * seam feed.
	 */
	seamFeeds?: BashSeamFeed[];
	/**
	 * The danger trigger classes the walk saw, in first-seen order, the
	 * consolidation of the retired permission-gate's pattern read
	 * (EXT-52-2): "a recursive remove", "a superuser invocation", "a
	 * mode-777 permission change", or "danger past the re-parse depth
	 * bound". A class here does not force an ask: the confined-rm
	 * exemption (dangerExempt) suppresses the recursive-remove class for
	 * a command whose every command node is a recursive rm with
	 * /tmp-confined operand texts or a plain-named non-rm companion (the
	 * PI-13 compound ruling). Optional like the other provenance fields
	 * so suite scan injections stay valid; an absent or empty list
	 * carries no danger trigger.
	 */
	dangerClasses?: string[];
	/**
	 * The confined-rm exemption verdict (EXT-52-2): true when every
	 * command node in the top-level tree classifies as a recursive rm
	 * whose operands' processed argv texts are absolute and lexically
	 * /tmp-confined (quoting and escapes admitted; the text confines),
	 * or rides the companion branch (a plain-named non-rm command whose
	 * identity is no look-through wrapper, the PI-13 compound ruling),
	 * and no refusing shape exists (substitution, parse
	 * error, executor, interposition, deferred-execution vector, comment,
	 * or a redirect of any form, heredoc and here-string included). The
	 * classification runs inside the parse callback, before the bounded
	 * recursive re-parse, so re-parsed payload and seam-feed nodes are
	 * never walked separately: none can exist here without a refusing
	 * shape, because a re-parsed payload only publishes beside an
	 * executor shape and a published seam feed only rides a consumer
	 * command node, and both refuse the exemption. Meaningful only
	 * beside dangerClasses; an absent value reads as not exempt.
	 */
	dangerExempt?: boolean;
}

/** One seam-active text with the consumer that executes it (the EXT-52-1 seam contract), published so a scan consumer re-parses the text without re-running the seam analysis. */
export interface BashSeamFeed {
	/** The consumer identity that executes or consumes the text from its stdin (a stdin-script identity or xargs). */
	consumer: string;
	/** The seam-feed text in the consumer's own word form: quote characters dropped and escapes resolved, the words the consumer actually receives. */
	text: string;
	/** Which posture carried the text to the consumer's stdin. */
	source: "heredoc body" | "here-string value" | "pipe-fed argument text";
}

/** One proven-bounded command-substitution site (EXT-40): the site's inner command gated clean through the walk and its head classifies result-bounded, so the consumer owes the site nothing but the ordinary scope verdict over the inner operands before allowing the outer command. */
export interface BoundedSubstitutionSite {
	/** The inner command's path-like operands in walk order, deduped; the consumer resolves each through the verdict core, and any ask keeps the whole call gated. */
	operands: string[];
	/** Extraction-position provenance per operand, keyed by operand (the EXT-37 posture); an absent entry reads as the plain argument posture. */
	operandPositions?: Record<string, string>;
	/** The exact source text of the command_substitution node (the `$()` spelling), so the site's inner asking operand displays the expression that fed it; an absent value reads as the full command text at the consumer. */
	feed?: string;
}

/** The per-floor first-trigger segment record the ask displays carry (the field doc on BashScanResult.triggerSegments holds the contract). */
export interface BashTriggerSegments {
	substitution?: string;
	interposed?: string;
	envVector?: string;
	cd?: string;
	gitMagicPathspec?: string;
	findAction?: string;
	danger?: string;
}

/**
 * The reason-facing kind name per expansion node type (EXT-37): the
 * substitution bias ask names the expansion kinds it saw instead of a
 * generic expansion. Backtick substitution parses as command_substitution,
 * the grammar's single node for both spellings.
 */
const EXPANSION_KIND_NAMES: Readonly<Record<string, string>> = {
	simple_expansion: "a parameter expansion ($var)",
	expansion: "a brace parameter expansion (${var})",
	command_substitution: "a command substitution",
	process_substitution: "a process substitution",
	arithmetic_expansion: "an arithmetic expansion",
};

/** The kind the substitution bias reports for an unmodeled redirect destination shape. */
const UNMODELED_REDIRECT_KIND = "an unmodeled redirect destination shape";

/** The kind for a raw $ or backtick the grammar cannot see in an executor payload. */
const EXECUTOR_PAYLOAD_DOLLAR_KIND =
	"a raw $ or backtick in an executor payload (the child shell re-evaluates it)";

/** The kind for a raw $ or backtick the grammar cannot see in a stdin-script body. */
const STDIN_SCRIPT_DOLLAR_KIND =
	"a raw $ or backtick in a stdin-script body (the consumer shell re-evaluates it)";

/** Node types whose presence is substitution: any form bash would expand. The ANSI-C quoted string is deliberately absent: bash decodes a fixed escape table inside $'...' and expands nothing else, so it is an argument shape, not an expansion. Exported for the grammar-vocabulary completeness check (extensions/fence-ast/grammar-vocabulary.ts) and the re-pin gate. */
export const EXPANSION_NODE_TYPES: ReadonlySet<string> = new Set([
	"simple_expansion",
	"expansion",
	"command_substitution",
	"process_substitution",
	"arithmetic_expansion",
]);

/** Argument-shape node types whose resolved text feeds extraction. A translated string ($"...") resolves exactly as its plain double-quoted twin when no translation is installed, so its text strips the marker and reads as string content. An ANSI-C string ($'...') decodes through bash's fixed C escape table and expands nothing else, so its decoded bytes join the quoted operands the same way. Exported for the grammar-vocabulary completeness check. */
export const ARG_NODE_TYPES: ReadonlySet<string> = new Set(["word", "string", "raw_string", "concatenation", "translated_string", "ansi_c_string"]);

/** Subtrees the extraction walk reads nothing from: comments are inert to bash, heredoc tags and bodies are not operands, and a command_name is identity, not an operand. Expansion PRESENCE is independent of this list - the generic traversal reads the full tree - so no skip here can hide an expansion. Exported for the grammar-vocabulary completeness check. */
export const SKIP_SUBTREE_TYPES: ReadonlySet<string> = new Set([
	"comment",
	"heredoc_start",
	"heredoc_end",
	"heredoc_content",
	"command_name",
]);

/** Shell executables whose -c payload a child shell re-evaluates. */
const BASH_EXECUTOR_SHELLS: ReadonlySet<string> = new Set(["bash", "zsh", "sh", "dash", "ksh"]);

/**
 * Redirect operator tokens: anonymous grammar tokens whose node type
 * is the operator text itself. file_redirect children iterate in
 * source order as optional fd, operator, destination, so the operator
 * must not read as an unmodeled destination shape. The set is
 * deliberately not staleness-checked against the grammar's declared
 * surface (grammar-vocabulary.ts): these are anonymous defensive
 * spellings, operator drift degrades to the unmodeled-shape
 * substitution bias (fail-safe), and one spelling here (`<>`) is not
 * declared by the grammar at all - every real `<>` shape carries an
 * ERROR node and bails to ask before this set is ever consulted.
 * Exported for the grammar-vocabulary completeness check.
 */
export const REDIRECT_OPERATOR_TYPES: ReadonlySet<string> = new Set([
	">",
	">>",
	">&",
	"<",
	"<<",
	"<<-",
	"<>",
	"<&",
	"<&-",
	">&-",
	">|",
	"&>",
	"&>>",
]);

/**
 * Wrappers whose arguments the walk cannot see through: command and
 * env re-execute their arguments through PATH lookup, nohup, nice,
 * and timeout exec their program directly, and exec replaces the
 * process with its argument outright; when one of them precedes an
 * executor shape in a command node the scan floors to ask instead of
 * modeling what the wrapper will run. The stdin-script head read
 * strips through these wrappers AND their arguments (flags,
 * assignments, durations) to find the program the wrapper runs.
 */
const BASH_INTERPOSER_WORDS: ReadonlySet<string> = new Set(["command", "env", "nohup", "nice", "timeout", "exec"]);

/**
 * Variables the shell or its loader consumes for deferred or indirect
 * execution rather than as data, the pinned floor of the hijackable
 * family (advisor confirmation memos 19 and 23, review 22, unit 2-3's
 * routed siblings): PROMPT_COMMAND runs at every interactive prompt,
 * BASH_ENV is sourced by every non-interactive shell, ZDOTDIR and ENV
 * point the shell family at startup files, LD_PRELOAD loads into the
 * next exec of any dynamically linked binary, LD_AUDIT is dlopened by
 * the same loader on the next exec and its constructor runs,
 * LD_LIBRARY_PATH redirects the loader's library search on the next
 * exec (a planted matching-soname library executes), PS4 executes its
 * expansion at the first xtrace line, PATH redirects executable
 * lookup on every subsequent command, CDPATH redirects cd's directory
 * lookup the same way (a pre-planted out-of-scope directory receives
 * the cd), FPATH redirects zsh's function autoload lookup (a planted
 * function file executes on the next call), and HISTFILE receives the
 * shell's recorded command lines on exit (an out-of-scope file write
 * whose content re-executes through history expansion). A value's
 * shape proves nothing about what will run, so an assignment in any
 * posture or an env spelling carrying one of these names floors the
 * call to ask regardless of the value.
 */
const BASH_DEFERRED_EXECUTION_VARS: ReadonlySet<string> = new Set([
	"PROMPT_COMMAND",
	"BASH_ENV",
	"ZDOTDIR",
	"ENV",
	"LD_PRELOAD",
	"LD_AUDIT",
	"LD_LIBRARY_PATH",
	"PS4",
	"PATH",
	"CDPATH",
	"FPATH",
	"HISTFILE",
]);

/** The loader-family prefix rule (review 25 DC-2): every LD_ name joins the floor automatically, so the next loader-consumed name needs no pin cycle. The inert allowlist carries the names that only toggle loader diagnostics or binding mode and execute no code. */
const LD_LOADER_NAME_PREFIX = "LD_";
const LD_INERT_LOADER_NAMES: ReadonlySet<string> = new Set(["LD_DEBUG", "LD_BIND_NOW", "LD_TRACE_LOADED_OBJECTS", "LD_SHOW_AUXV"]);

/**
 * The deferred-execution vector test: the pinned name floor plus the
 * loader-family prefix rule. The enumerated set stays the pinned
 * surface every posture pin names; the prefix rule admits the loader
 * family's unnamed siblings without ending the floor's precision.
 */
function isDeferredExecutionVectorName(name: string): boolean {
	if (BASH_DEFERRED_EXECUTION_VARS.has(name)) return true;
	if (!name.startsWith(LD_LOADER_NAME_PREFIX)) return false;
	return !LD_INERT_LOADER_NAMES.has(name);
}

/**
 * A combined-flag token carrying -c, glued-value forms included:
 * bash takes a short option's cluster remainder as the value, so
 * -cpayload, -c'payload', and -c"payload" all arrive as one argument
 * token whose text continues past the flag (bash -lc matches; so does
 * -cu, an inert-junk over-ask accepted fail-safe).
 */
const bashExecutorFlag = /^-[a-zA-Z]*c/;

/** su's long-form command flag spellings: --command VALUE and --command=VALUE carry the payload exactly as the short -c does. */
const bashSuLongCommandFlag = /^(--command|--command=.+)$/;

/** Short-cluster payload-flag test for one interpreter identity's flag characters: the cluster form -xflag matches glued spellings (-c'code') exactly as bashExecutorFlag does for the shells. */
function interpreterPayloadFlagTests(chars: string, longForms: RegExp[] = []): readonly RegExp[] {
	return [new RegExp(`^-[a-zA-Z]*[${chars}]`), ...longForms];
}

/**
 * The payload-carrying interpreters (unit PISCOPE-2-3's routed
 * closure): each carries executable strings through a flag whose
 * argument the interpreter evaluates in its own language, so the
 * payload gates through the same executor machinery as the shells.
 * python -c, node -e/-p and --eval, perl -e, ruby -e, php -r,
 * Rscript -e, osascript -e, lua -e.
 */
const INTERPRETER_PAYLOAD_FLAG_TESTS: Readonly<Record<string, readonly RegExp[]>> = Object.freeze({
	python: interpreterPayloadFlagTests("c"),
	python2: interpreterPayloadFlagTests("c"),
	python3: interpreterPayloadFlagTests("c"),
	node: interpreterPayloadFlagTests("ep", [/^(--eval|--eval=.+)$/]),
	nodejs: interpreterPayloadFlagTests("ep", [/^(--eval|--eval=.+)$/]),
	perl: interpreterPayloadFlagTests("e"),
	ruby: interpreterPayloadFlagTests("e"),
	php: interpreterPayloadFlagTests("r"),
	Rscript: interpreterPayloadFlagTests("e"),
	osascript: interpreterPayloadFlagTests("e"),
	lua: interpreterPayloadFlagTests("e"),
});

/**
 * Raw-text carriers of expansion the SHELL-flavored executor shapes
 * re-evaluate: $ forms and backticks anywhere in the raw command. An
 * interpreter payload is code in the interpreter's language, not
 * shell text, so its dollars and backticks re-evaluate as code, not
 * as shell expansion; the bias stays keyed to the shell flavor.
 */
const bashSubstitutionChars = /[$`]/;

/** sed's script-carrying flags: their value is the edit script, an argument bash never opens. */
const SED_SCRIPT_FLAGS: ReadonlySet<string> = new Set(["-e", "--expression"]);
/** sed's script-file flags: their value names a real file read, so it stays an operand. */
const SED_SCRIPT_FILE_FLAGS: ReadonlySet<string> = new Set(["-f", "--file"]);
/** sed's inline long-form spellings: --expression=SCRIPT and --file=SCRIPTFILE. */
const SED_INLINE_EXPRESSION = /^--expression=(.+)$/;
const SED_INLINE_FILE = /^--file=(.+)$/;

/**
 * The result-bounded substitution vocabulary (EXT-40): command heads
 * whose output provably derives from in-scope ARGUMENTS, never file
 * CONTENTS. The adversarial pass over each entry:
 *
 * - ls: emits entry names of its operands (the operands gate), plus
 *   metadata under -l/-i. The metadata-formatting flags floor by
 *   root: a --time-style value strips its + marker before strftime
 *   emits the remainder (the gate sees the relative word
 *   "+/etc/passwd", the emission carries "/etc/passwd"), and
 *   --format selects the listing shape that carries those fields, so
 *   both join the emitter floor. Residual, accepted with the
 *   approved vocabulary and recorded rather than modeled away: an
 *   in-scope directory can hold an entry whose name is itself a
 *   traversing spelling (../x) or a symlink to outside, and the
 *   substitution route consumes such a name sight-unseen where the
 *   literal route's operand gate would ask. The names still derive
 *   from in-scope arguments (the ruling's contents-versus-arguments
 *   line), and closing the corner would need result inspection the
 *   scan cannot do.
 * - find: entry names under in-scope operands, same residual as ls.
 *   The exec family (and -ok, its prompting twin) is excluded because
 *   it executes; the printf family is excluded because its format
 *   processes byte escapes: find inside -printf '\057etc' emits /etc
 *   while the format spells no slash, so the operand extraction never
 *   gates it. -fls/-fprint/-fprint0 stay allowed: they emit nothing
 *   to stdout (the substitution result is empty) and their file
 *   targets gate as operands. The same disqualifying families floor
 *   the plain form now (PI-12): the findActionAsk scan field asks on
 *   any disqualifying action flag over the top-level find identity
 *   and interposer-stripped find streams - the exec family because it
 *   executes an arbitrary command over the walked tree, the printf
 *   family because its format synthesizes spellings - while
 *   -print/-print0/-ls, the -fprint/-fprint0/-fls file writers
 *   (operand-gated), and -delete (roots-gated) keep their pass.
 * - git: only the ls-files subcommand, whose plain output is tracked
 *   paths under the session cwd. Magic pathspec operands (a leading
 *   :) can spell the repo root and emit paths outside the cwd
 *   subtree, so any colon-leading operand disqualifies; the same
 *   spelling now asks before this bounded classification is even
 *   consulted (the EXT-60 gitMagicPathspecAsk scan field) on the
 *   top-level git identity, on interposer-stripped streams whose
 *   stripped spelling reaches git, and on executor-payload piece
 *   streams reaching git. The strip consumes only
 *   command/env/nohup/nice/timeout/exec words plus the duration
 *   token a timeout identity positions, and stops at any other
 *   word, assignments and flags included. Uncovered residual: env
 *   assignment words before git (env FOO=bar git add :/ passes,
 *   while the shell-assignment form FOO=bar git add :/ asks),
 *   flag-carrying interposer spellings (timeout -k 5, timeout
 *   --preserve-status, nice -n 5), composite durations (timeout
 *   1h30m), cross-token executor payloads (eval git add :/ passes,
 *   the quoted single-token form asks), and wrappers outside the
 *   vocabulary (watch git add :/ passes; sudo is caught by the
 *   superuser danger floor). The emitter
 *   flags floor by root: --format interpolates %xXX hex bytes and
 *   index field values into the emission (a format spelling no slash
 *   emits one), --eol reads file bytes and formats their
 *   line-ending classification into it, and -z emits the names raw
 *   and NUL-joined so the result's words are no longer the quoted
 *   relative paths the operand gate recorded. Residual, recorded: a
 *   repo rooted outside the allowed roots can still emit ../
 *   spellings for files above the cwd; the approved posture is the
 *   plain form run from the session cwd.
 * - basename, dirname: emit name components of their operands, and
 *   the operands gate.
 * - printf: emits its format with directives expanded from its
 *   arguments; every argument gates, but the format's byte-synthesis
 *   escapes (hex, octal, unicode) can spell a slash the argument text
 *   never carries, so an argument carrying a synthesis-class escape
 *   disqualifies. The tab and newline escapes join the floor through
 *   interpretation: printf emits their characters and the result
 *   word-splits, so one argument can free an absolute path into its
 *   own emission word the lexical pieces never carried; each
 *   argument's interpreted text must split into pieces that are not
 *   path-like or already sit among the site's gated operands.
 */
const RESULT_BOUNDED_HEADS: ReadonlySet<string> = new Set(["ls", "find", "git", "basename", "dirname", "printf"]);

/**
 * find action-flag prefixes that disqualify the bounded classification:
 * -exec (and -execdir behind it) executes, -ok (and -okdir) is its
 * prompting twin, and the printf family emits byte-escape-synthesized
 * spellings through its format. The same list is the plain-form
 * action-flag floor's single source (PI-12): the top-level find
 * identity and interposer-stripped find streams consult it verbatim,
 * so both contexts floor on one list and drift between them is
 * structurally impossible (D3).
 */
const FIND_DISQUALIFYING_ARG_PREFIXES: readonly string[] = ["-exec", "-ok", "-printf", "-fprintf"];

/**
 * The two ask-detail classes of the plain-form find action-flag floor
 * (PI-12): the executor family's wording names the arbitrary-command
 * execution over the walked tree, the synthesis family's wording
 * names the byte-escape synthesis the operand gate never saw.
 */
type FindActionFamily = "executor" | "synthesis";

/**
 * The family class of one find argument token under the plain-form
 * action-flag floor (PI-12), matched against
 * FIND_DISQUALIFYING_ARG_PREFIXES - the same list the bounded
 * classification consults, the single source for both contexts (D3) -
 * so the prefix geometry is shared: -exec covers -execdir, -ok covers
 * -okdir, and the printf entries stand exact. The printf entries
 * classify synthesis, the exec and ok entries executor. The allowed
 * families are prefix-disjoint from every entry (-print, -print0,
 * -fprint, -fprint0, -fls, and -delete start with no list entry), a
 * pinned invariant, so no allowed spelling can fire this floor.
 */
function findActionFlagFamily(flag: string): FindActionFamily | null {
	for (const prefix of FIND_DISQUALIFYING_ARG_PREFIXES) {
		if (!flag.startsWith(prefix)) continue;
		return prefix === "-printf" || prefix === "-fprintf" ? "synthesis" : "executor";
	}
	return null;
}

/**
 * printf escape classes that can synthesize arbitrary bytes (a slash
 * among them) from text that spells none: hex \xHH, octal \nnn, and
 * the unicode \uHHHH/\UHHHHHHHH forms. The benign control-character
 * escapes (\n, \t, \r, \a, \b, \v, \f, \\\\, \', \") stay allowed.
 */
const printfSynthesisEscape = /\\(x|u|U|[0-7])/;

/**
 * The floor root for each target flag: the shortest prefix no other
 * entry of the head's option table shares, so every long-option
 * spelling the runtime's unambiguous-abbreviation rule accepts is a
 * longer prefix of the target and starts with the root. A table
 * entry missing can only shorten a derived root, the over-block
 * direction, sweeping benign abbreviations of neighboring flags
 * into the floor; it never leaves a resolving spelling of the target
 * unfloored.
 */
function shortestUnambiguousPrefixRoots(targetFlags: readonly string[], optionTable: readonly string[]): readonly string[] {
	return targetFlags.map((targetFlag) => {
		for (let end = "--".length + 1; end <= targetFlag.length; end++) {
			const candidate = targetFlag.slice(0, end);
			if (optionTable.every((option) => option === targetFlag || !option.startsWith(candidate))) return candidate;
		}
		return targetFlag;
	});
}

/** The git ls-files long options parse-options abbreviates against. */
const GIT_LS_FILES_LONG_OPTIONS: readonly string[] = [
	"--abbrev", "--cached", "--debug", "--deduplicate", "--deleted", "--directory", "--eol",
	"--error-unmatch", "--exclude", "--exclude-from", "--exclude-per-directory", "--exclude-standard",
	"--format", "--full-name", "--help", "--ignored", "--killed", "--modified", "--name-status",
	"--no-empty-directory", "--others", "--porcelain", "--recurse-submodules", "--resolve-undo",
	"--short", "--sparse", "--stage", "--unmerged", "--version", "--with-tree",
];

/**
 * git ls-files flags whose values or emission shape break the
 * arguments-only premise: --format interpolates %xXX hex bytes and
 * index field values into the emission (a format spelling no slash
 * emits one), --eol reads file bytes and formats their line-ending
 * classification into it, and -z emits the names raw and NUL-joined
 * so the result's words are no longer the quoted relative paths the
 * operand gate recorded. The long roots derive from the option
 * table, so every unambiguous abbreviation floors with the full
 * spelling, and the -z letter floors anywhere inside a short-option
 * cluster (git glues short options, -tz is -t and -z).
 */
const GIT_LS_FILES_EMITTER_FLOOR_PREFIXES: readonly string[] = shortestUnambiguousPrefixRoots(["--format", "--eol"], GIT_LS_FILES_LONG_OPTIONS);
const GIT_LS_FILES_EMITTER_FLOOR_SHORT_LETTERS: readonly string[] = ["z"];

/** The ls long options GNU getopt_long abbreviates against. */
const LS_LONG_OPTIONS: readonly string[] = [
	"--all", "--almost-all", "--author", "--block-size", "--classify", "--color", "--context",
	"--dereference", "--dereference-command-line", "--dereference-command-line-symlink-to-dir",
	"--directory", "--dired", "--escape", "--file-type", "--format", "--full-time",
	"--group-directories-first", "--help", "--hide", "--hide-control-chars", "--human-readable",
	"--hyperlink", "--ignore", "--ignore-backups", "--indicator-style", "--inode", "--kibibytes",
	"--literal", "--long", "--no-group", "--numeric-uid-gid", "--quote-name", "--quoting-style",
	"--recursive", "--reverse", "--show-control-chars", "--si", "--size", "--sort", "--tabsize",
	"--time", "--time-style", "--version", "--width", "--zero",
];

/**
 * ls flags that format metadata into the emission under a
 * runtime transformation the argument text cannot show: a --time-style
 * value strips its + marker before strftime emits the remainder, and
 * --format selects the listing shape that carries those fields. The
 * roots derive from the option table, so every unambiguous
 * abbreviation floors with the full spelling: the value enumerations
 * the flag tables document stay out of the gate's reach, the
 * deliberate over-block the dispatch ruling chose.
 */
const LS_EMITTER_FLOOR_PREFIXES: readonly string[] = shortestUnambiguousPrefixRoots(["--time-style", "--format"], LS_LONG_OPTIONS);

/** Whether any argument text starts with any forbidden prefix, the shared shape of the producer floors. */
function argsCarryForbiddenPrefix(args: readonly string[], prefixes: readonly string[]): boolean {
	return args.some((text) => prefixes.some((prefix) => text.startsWith(prefix)));
}

/**
 * Whether any argument text carries a floored short flag letter
 * anywhere inside a single-dash token: short options cluster (-tz is
 * -t and -z), so a prefix root keyed on the glued spelling cannot see
 * the letter in the cluster's tail.
 */
function argsCarryShortFlagLetters(args: readonly string[], letters: readonly string[]): boolean {
	return args.some((text) => text.startsWith("-") && !text.startsWith("--") && letters.some((letter) => text.includes(letter)));
}

/**
 * The bounded-preserving stdin-filter heads (EXT-40): usable as
 * non-first pipeline stages inside a substitution, where their stdin
 * is the bounded output of the stages before them and their emission
 * provably derives from that stdin. The adversarial pass: grep emits
 * matching lines, substrings of its input, and never its pattern;
 * head/tail emit an input prefix/suffix; sort/uniq/cut emit input
 * lines reordered, deduped, or field-sliced; wc emits counts plus its
 * operand names (the operands gate), which is why wc keeps file
 * operands while the others lose them to the content-riding class;
 * the sort and wc files-from family instead reads its input as a
 * name list and emits the named files' contents or those names, so
 * the family floors the stage (see STDIN_FILTER_FLOORS).
 * The synthesizers stay excluded: sed's and awk's scripts and tr's
 * character mapping can compose arbitrary output text regardless of
 * their input, and cat emits contents verbatim, so an inner head
 * outside this set asks (fail-safe).
 */
const STDIN_FILTER_HEADS: ReadonlySet<string> = new Set(["grep", "head", "tail", "sort", "uniq", "wc", "cut"]);

/** The GNU sort long options getopt_long abbreviates against. */
const SORT_LONG_OPTIONS: readonly string[] = [
	"--batch-size", "--buffer-size", "--check", "--check-silent", "--compress-program", "--debug",
	"--dictionary-order", "--field-separator", "--files0-from", "--general-numeric-sort", "--help",
	"--human-numeric-sort", "--ignore-case", "--ignore-leading-blanks", "--ignore-nonprinting",
	"--key", "--merge", "--month-sort", "--numeric-sort", "--output", "--parallel", "--random-sort",
	"--random-source", "--reverse", "--sort", "--stable", "--temporary-directory", "--unique",
	"--version", "--version-sort", "--zero-terminated",
];

/** The GNU wc long options getopt_long abbreviates against. */
const WC_LONG_OPTIONS: readonly string[] = [
	"--bytes", "--chars", "--files0-from", "--help", "--lines", "--max-line-length", "--total",
	"--version", "--words",
];

/**
 * Per-head floors over a filter stage's own arguments: forbidden flag
 * prefixes turn the stage into a content reader or follower even with
 * no file operand (grep -r descends the working directory's contents;
 * tail -F emits a followed file's contents; the sort and wc
 * files-from family reads a name list from its stdin or the named
 * list file and emits those files' contents or their names). A
 * forbidden prefix is the flag family's root, not its full name:
 * GNU getopt_long resolves every unambiguous abbreviation
 * (--files=- means --files0-from=-), so the root floors the whole
 * abbreviation space the runtime accepts; shortestUnambiguousPrefixRoots
 * derives each head's root as the shortest prefix its own option
 * table leaves exact.
 * Separated value flags
 * consume their next argument so an option value never counts as a
 * file positional; and the file-positional budget holds because a
 * stage carrying a bare positional reads files, a class only wc
 * survives (counts, never contents) and grep tolerates exactly one
 * spelling of (its pattern). A glued or =-joined value stays a flag
 * token here, and an =-joined file value still gates through the
 * ordinary operand extraction.
 */
const STDIN_FILTER_FLOORS: Readonly<Record<string, { forbiddenPrefixes: readonly string[]; valueFlags: ReadonlySet<string>; filePositionals: number }>> = {
	grep: {
		forbiddenPrefixes: ["-r", "-R", "--recursive", "--directories", "-d"],
		valueFlags: new Set(["-e", "-f", "-m", "-A", "-B", "-C"]),
		filePositionals: 1,
	},
	head: { forbiddenPrefixes: [], valueFlags: new Set(["-n", "-c"]), filePositionals: 0 },
	tail: { forbiddenPrefixes: ["-F", "--follow"], valueFlags: new Set(["-n", "-c"]), filePositionals: 0 },
	sort: { forbiddenPrefixes: shortestUnambiguousPrefixRoots(["--files0-from"], SORT_LONG_OPTIONS), valueFlags: new Set(["-k", "-t", "-o", "-S", "-T"]), filePositionals: 0 },
	uniq: { forbiddenPrefixes: [], valueFlags: new Set(["-f", "-s", "-w"]), filePositionals: 0 },
	cut: { forbiddenPrefixes: [], valueFlags: new Set(["-b", "-c", "-f", "-d"]), filePositionals: 0 },
	wc: { forbiddenPrefixes: shortestUnambiguousPrefixRoots(["--files0-from"], WC_LONG_OPTIONS), valueFlags: new Set<string>(), filePositionals: Number.POSITIVE_INFINITY },
};

/**
 * Lexically strip a token's directory prefix (the tail after the
 * last slash) so executor and wrapper identity matches across
 * path-qualified spellings (/bin/bash, ./sh, ~/bin/su). Deliberately
 * no filesystem resolution: a missing /bin/bash still gates, because
 * the ask posture keys on the invocation shape, not executable
 * existence.
 */
function bashExecutorTokenIdentity(token: string): string {
	const slash = token.lastIndexOf("/");
	return slash === -1 ? token : token.slice(slash + 1);
}

function isPathLikeBashWord(text: string): boolean {
	if (text.startsWith("/")) return true;
	if (text.startsWith("~")) return true;
	if (text === "..") return true;
	return text.includes("/");
}

const cdOldpwdAskDetail =
	"cd/pushd to - targets $OLDPWD, which the scanner cannot resolve; approve interactively or spell the absolute path";
const cdUnresolvableAskDetail =
	"the cd/pushd target is the shell's home directory or directory stack, which the scanner cannot resolve; approve interactively or spell the absolute path";

const bashWhitespaceSplit = /\s+/;

/**
 * Interpreter identities whose script-flag payload text the interpreter
 * itself re-evaluates (EXT-37 provenance): the payload's path-like words
 * label as interpreter payload so the ask reason says the path came from
 * node -e / python -c / perl -e script text. Label-only recognition: the
 * payload pieces extract through the generic argument-piece posture
 * unchanged, so the recognized shape changes no verdict, only the
 * reason's wording.
 */
const INTERPRETER_PAYLOAD_HEADS: ReadonlySet<string> = new Set(["node", "python", "python3", "perl"]);

/** Sed's script-carrying flags provenance phrase (the -f/--file value is a real file reference). */
const SED_SCRIPT_FILE_POSITION = "a sed script-file flag value";

interface ScanAccumulator {
	substitution: boolean;
	executor: boolean;
	/** True when an executor shape of the SHELL flavor fired: its payload is shell text and joins the raw-dollar bias. Interpreter-flavored payloads are code, not shell text. */
	executorShellText: boolean;
	interposed: string | null;
	bail: boolean;
	envVector: string | null;
	envVectorPosture: "assignment" | "env spelling" | null;
	cdAsk: string | null;
	/** The colon-leading git magic-pathspec ask detail (EXT-60), null until a git word stream (top level, interposer-stripped, or executor payload) carries one; top-level message-data roles skip. */
	gitMagicPathspecAsk: string | null;
	/** The find action-flag ask detail (PI-12), null until a find word stream (top level or interposer-stripped) carries a disqualifying action flag. */
	findActionAsk: string | null;
	operands: string[];
	operandPositions: Record<string, string>;
	operandSegments: Record<string, string>;
	triggerSegments: BashTriggerSegments;
	substitutionKinds: string[];
	seen: Set<string>;
	boundedSubstitutions: BoundedSubstitutionSite[];
	/** Start offsets of the proven-bounded substitution nodes. Span offsets, not node identity: the engine hands each child() call a fresh wrapper object, so identity sets never match across traversals. */
	boundedSiteStarts: Set<number>;
	/** The seam contract the walk publishes: each seam-active text with its consumer identity and source posture (EXT-52-1). */
	seamFeeds: BashSeamFeed[];
	/** The danger trigger classes in first-seen order (EXT-52-2), accumulated beside executor and envVector so early floors can name the class. */
	dangerClasses: string[];
	/** Shell-flavored executor payload texts collected for the bounded danger re-parse (EXT-52-2), in walk order, deduped. */
	dangerPayloadTexts: string[];
}

interface ArgumentToken {
	node: BashSyntaxNode;
	text: string;
	pieces: string[];
}

/**
 * One argument token's extraction role under the per-command table
 * (EXT-52-1): whether the token's own pieces extract through the
 * generic piece loop, pieces pushed unconditionally by role (the
 * glued script-file and pattern-file value slices), and the role's
 * provenance phrase for the token's own extracted pieces when one
 * exists.
 */
interface ArgExtractionRole {
	extract: boolean;
	extraPieces: { text: string; position: string }[];
	position: string | null;
}

function pushOperand(acc: ScanAccumulator, operand: string, position: string, segment?: string): void {
	if (!acc.seen.has(operand)) {
		acc.seen.add(operand);
		acc.operands.push(operand);
		acc.operandPositions[operand] = position;
		if (segment !== undefined) acc.operandSegments[operand] = segment;
	}
}

/** Record one floor's first-trigger segment text, first-wins in the machinery's flagging order, so the display can never disagree with the position the detail names (D6). */
function recordTriggerSegment(acc: ScanAccumulator, floor: keyof BashTriggerSegments, segment: string): void {
	if (acc.triggerSegments[floor] === undefined) acc.triggerSegments[floor] = segment;
}

/** Record one substitution kind for the bias ask, deduped in first-seen order. */
function recordSubstitutionKind(acc: ScanAccumulator, kind: string): void {
	if (!acc.substitutionKinds.includes(kind)) acc.substitutionKinds.push(kind);
}

/**
 * Bash's outside-quote escape rule: a backslash escapes the character
 * after it, so the pair collapses to the escaped character. The
 * grammar keeps escape_sequence nodes in word text, so the processed
 * word text removes them exactly as bash hands the word to exec; the
 * executor payload re-split applies the same rule to its quote-blind
 * pieces (the designed fail-safe over-ask posture).
 */
function unescapeBashText(text: string): string {
	return text.replace(/\\(.)/g, "$1");
}

/**
 * Bash's inside-double-quote escape rule, applied as bash's
 * left-to-right character scan: a backslash acts only before dollar,
 * backtick, double quote, another backslash, or a literal newline. A
 * newline pair vanishes (a line continuation) and the other four
 * collapse to the follower; because the scan consumes the pair it
 * matched, a doubled backslash leaves any following newline literal,
 * and every other backslash stays literal. The processed text is the
 * argv text bash hands to the command, never a manufactured spelling.
 */
function unescapeDoubleQuotedText(text: string): string {
	return text.replace(/\\(\n|[$`"\\]|.)/g, (pair, follower: string) => {
		if (follower === "\n") return "";
		if (follower === "$" || follower === "`" || follower === '"' || follower === "\\") return follower;
		return pair;
	});
}

/** The named single-follower escapes of bash's ANSI-C table (the C string rules). */
const ANSI_C_NAMED_ESCAPES: Readonly<Record<string, string>> = {
	a: "\u0007",
	b: "\u0008",
	e: "\u001b",
	E: "\u001b",
	f: "\u000c",
	n: "\n",
	r: "\r",
	t: "\t",
	v: "\u000b",
	'\\': "\\",
	"'": "'",
	'"': '"',
	"?": "?",
};

function isHexDigit(ch: string): boolean {
	return (ch >= "0" && ch <= "9") || (ch >= "a" && ch <= "f") || (ch >= "A" && ch <= "F");
}

/**
 * Read the longest run of hex digits bash's \x, \u, and \U forms
 * accept (two, four, and eight), decoded to the escape's numeric
 * value alongside the run's actual digit count; an empty run reports
 * null and the caller passes the pair through verbatim (bash's own
 * malformed-pair behavior). The count is what the caller advances by:
 * bash stops a run at the first non-hex byte and passes that byte and
 * everything after it through, so the escape's true width is the
 * digits read, never the form's maximum.
 */
function readHexRun(text: string, start: number, maxDigits: number): { value: number; width: number } | null {
	let digits = "";
	let index = start;
	while (index < text.length && digits.length < maxDigits && isHexDigit(text[index])) {
		digits += text[index];
		index++;
	}
	return digits.length === 0 ? null : { value: parseInt(digits, 16), width: digits.length };
}

/**
 * Bash's ANSI-C $'...' decoding: a fixed escape table over the bytes
 * between the quote markers, and nothing else - no parameter
 * expansion, no command substitution, no glob, so the decoded text is
 * a pure function of the source bytes and R1's resolution-candidate
 * allowlist applies to it exactly as to any quoted operand. The table
 * (verified against bash 5.x byte-for-byte): the named escapes (\a \b
 * \e \E \f \n \r \t \v \\ \' \" plus the \? spelling bash decodes),
 * \cX (the follower uppercased and masked to its control character,
 * \c? giving DEL), octal \NNN (one to three digits, masked to a
 * byte), hex \xHH (one to two digits), and unicode \uHHHH / \UHHHHHHHH
 * (one to four and one to eight digits) decoded as codepoints. Unknown
 * or malformed pairs pass through verbatim, bash's own behavior.
 *
 * Two fidelity notes the fence's scope verdicts are insensitive to:
 * octal and hex values above 127 decode as the Latin-1 codepoint of
 * the byte bash emits (the leaf bytes differ, but path-structure
 * bytes - slash, dot, dotdot - are all ASCII, so no resolution
 * candidate moves across a root boundary), and a \u0000-adjacent
 * shape decodes as U+0000 where bash's C-string word model drops the
 * tail after the NUL (a NUL manufactures no path structure either).
 * A trailing backslash passes through verbatim; the grammar only
 * produces escaped quotes there, and an unterminated spelling is an
 * ERROR tree that bails before this function runs.
 */
function unescapeAnsiCString(text: string): string {
	let decoded = "";
	for (let index = 0; index < text.length; index++) {
		const current = text[index];
		if (current !== "\\") {
			decoded += current;
			continue;
		}
		const follower = text[index + 1];
		if (follower === undefined) {
			decoded += current;
			continue;
		}
		const named = ANSI_C_NAMED_ESCAPES[follower];
		if (named !== undefined) {
			decoded += named;
			index++;
			continue;
		}
		if (follower === "c") {
			const control = text[index + 2];
			if (control === undefined) {
				decoded += "\\c";
				index++;
			} else {
				decoded += control === "?" ? "\u007f" : String.fromCodePoint(control.toUpperCase().charCodeAt(0) & 0x1f);
				index += 2;
			}
			continue;
		}
		if (follower >= "0" && follower <= "7") {
			let digits = "";
			let octalIndex = index + 1;
			while (octalIndex < text.length && digits.length < 3 && text[octalIndex] >= "0" && text[octalIndex] <= "7") {
				digits += text[octalIndex];
				octalIndex++;
			}
			decoded += String.fromCodePoint(parseInt(digits, 8) & 0xff);
			index += digits.length;
			continue;
		}
		if (follower === "x" || follower === "u" || follower === "U") {
			const maxDigits = follower === "x" ? 2 : follower === "u" ? 4 : 8;
			const run = readHexRun(text, index + 2, maxDigits);
			if (run === null) {
				decoded += `\\${follower}`;
				index++;
			} else if (run.value > 0x10ffff) {
				decoded += text.slice(index, index + 2 + run.width);
				index += 1 + run.width;
			} else {
				decoded += String.fromCodePoint(run.value);
				index += 1 + run.width;
			}
			continue;
		}
		decoded += current + follower;
		index++;
	}
	return decoded;
}

/**
 * The quote-stripped, escape-processed text of one argument-shape
 * node: a word unescapes as bash does, a raw_string strips its single
 * quotes and keeps backslashes literally (bash cannot process escapes
 * there), a string strips its double quotes and applies the
 * double-quote five-follower rule (dollar, backtick, double quote, and
 * backslash pairs collapse to the follower, a backslash-newline pair
 * vanishes, every other backslash stays literal), a translated string
 * strips its $" marker and reads as its plain double-quoted twin (no
 * translation installed means the text passes through unchanged), an
 * ANSI-C string strips its $' markers and applies bash's fixed C
 * escape table (nothing else expands inside the form, so the decoded
 * bytes are exactly what bash hands to exec), and a concatenation
 * joins its parts. This text drives identity, flag, and cd matching.
 */
function processedTextOf(node: BashSyntaxNode): string {
	switch (node.type) {
		case "word":
			return unescapeBashText(node.text);
		case "raw_string":
			return node.text.slice(1, -1);
		case "string":
			return unescapeDoubleQuotedText(node.text.slice(1, -1));
		case "translated_string":
			return unescapeDoubleQuotedText(node.text.slice(2, -1));
		case "ansi_c_string":
			return unescapeAnsiCString(node.text.slice(2, -1));
		case "concatenation": {
			let joined = "";
			for (let i = 0; i < node.childCount; i++) {
				const child = node.child(i);
				if (child && ARG_NODE_TYPES.has(child.type)) joined += processedTextOf(child);
			}
			return joined;
		}
		default:
			return node.text;
	}
}

/**
 * The operand pieces of one argument-shape node, in extraction order.
 * A word is one piece (its whitespace arrives from escapes, which
 * never split a bash word). Quoted and concatenated text splits on
 * whitespace into pieces, the user-settled R2 remedy: a path named
 * inside quoted prose gates, while the prose around it stays inert.
 * String pieces carry the double-quote five-follower rule applied
 * before the split, so a backslash-newline pair glues its surrounding
 * text the way bash removes it and every piece is argv text; raw_string
 * pieces keep backslashes literally; ANSI-C string pieces apply the
 * fixed C escape table before the split (bash hands one argv word
 * while the quoted-piece split gates each piece, the recorded
 * over-ask-only divergence, a whitespace-carrying filename is not a
 * traversal). A concatenation's number child
 * (the grammar's bare numeric node, as in 777"/tmp/x") is bytes the
 * argument-shape filter would otherwise drop, so its text glues onto
 * the adjacent piece: bash hands the bytes through inside one word,
 * and an operand evidence without them would name a path bash does
 * not remove.
 */
function piecesOfNode(node: BashSyntaxNode): string[] {
	switch (node.type) {
		case "word":
			return [processedTextOf(node)];
		case "raw_string": {
			const inner = node.text.slice(1, -1);
			return inner.split(bashWhitespaceSplit).filter((piece) => piece.length > 0);
		}
		case "translated_string": {
			const inner = unescapeDoubleQuotedText(node.text.slice(2, -1));
			return inner.split(bashWhitespaceSplit).filter((piece) => piece.length > 0);
		}
		case "ansi_c_string": {
			const inner = unescapeAnsiCString(node.text.slice(2, -1));
			return inner.split(bashWhitespaceSplit).filter((piece) => piece.length > 0);
		}
		case "string": {
			const inner = unescapeDoubleQuotedText(node.text.slice(1, -1));
			return inner.split(bashWhitespaceSplit).filter((piece) => piece.length > 0);
		}
		case "concatenation": {
			const parts: string[] = [];
			let leadingGlue = "";
			for (let i = 0; i < node.childCount; i++) {
				const child = node.child(i);
				if (!child) continue;
				if (child.type === "number") {
					const text = processedTextOf(child);
					if (parts.length > 0) parts[parts.length - 1] += text;
					else leadingGlue += text;
					continue;
				}
				if (!ARG_NODE_TYPES.has(child.type)) continue;
				const childPieces = piecesOfNode(child);
				if (childPieces.length === 0) continue;
				childPieces[0] = leadingGlue + childPieces[0];
				leadingGlue = "";
				parts.push(...childPieces);
			}
			if (leadingGlue !== "") parts.push(leadingGlue);
			return parts.flatMap((piece) => piece.split(bashWhitespaceSplit)).filter((piece) => piece.length > 0);
		}
		default:
			return [];
	}
}

/**
 * Match one token text as an interpreter's script-carrying flag: -e for
 * node and perl, -c for python and python3, --eval for node. Returns the
 * flag spelling for the provenance phrase plus the glued payload
 * remainder when the script rides the flag token itself (bash's
 * short-option cluster rule: letters after the value-taking letter are
 * its value, and --eval= glues the same way); null when the flag is
 * separated from its payload, and null overall when the text is not that
 * identity's flag at all.
 */
function interpreterScriptFlag(identity: string, text: string): { spelling: string; gluedRemainder: string | null } | null {
	if (text.startsWith("--")) {
		if (identity !== "node") return null;
		const match = /^--eval(?:=(.*))?$/.exec(text);
		return match === null ? null : { spelling: "--eval", gluedRemainder: match[1] ?? null };
	}
	const flagLetter =
		identity === "python" || identity === "python3"
			? "c"
			: identity === "node" || identity === "perl"
				? "e"
				: null;
	if (flagLetter === null) return null;
	const match = /^-([a-z]*?)([ec])([\s\S]*)$/.exec(text);
	if (match === null || match[2] !== flagLetter) return null;
	return {
		spelling: `-${match[2]}`,
		gluedRemainder: match[3].length > 0 ? match[3] : null,
	};
}

/**
 * The interpreter-payload provenance per argument-token index: for each
 * interpreter identity in the token stream, the first script flag after
 * it locates the payload argument (the flag's own token when glued, the
 * next token when separated), and that argument's pieces label as the
 * interpreter payload. Position-independent over the stream, the same
 * posture executor detection uses, so a prefixed spelling labels exactly
 * as the bare one does. Interpreter labels take precedence over the
 * executor phrase: the interpreter posture relabels its payload
 * argument more precisely than the executor floor's generic phrase,
 * which covers the command's remaining arguments only when no
 * interpreter label exists.
 */
function interpreterPayloadLabels(tokenTexts: string[]): Map<number, string> {
	const labels = new Map<number, string>();
	for (let i = 0; i < tokenTexts.length; i++) {
		const identity = bashExecutorTokenIdentity(tokenTexts[i]);
		if (!INTERPRETER_PAYLOAD_HEADS.has(identity)) continue;
		for (let j = i + 1; j < tokenTexts.length; j++) {
			const match = interpreterScriptFlag(identity, tokenTexts[j]);
			if (match === null) continue;
			// tokenTexts[0] is the command name, so argument-token index is
			// token index minus one: a glued payload labels the flag's own
			// argument token, a separated payload labels the next one. A
			// separated flag with no following token labels nothing.
			const payloadArgIndex = match.gluedRemainder !== null ? j - 1 : j;
			if (payloadArgIndex >= 0 && payloadArgIndex < tokenTexts.length - 1) {
				labels.set(payloadArgIndex, `the ${identity} ${match.spelling} script payload`);
			}
			return labels;
		}
	}
	return labels;
}

/**
 * The executor-payload provenance phrase: the first executor shape in
 * the token stream, spelled as the invocation it is (a shell or su with
 * its -c flag, bare ssh, or eval), mirroring
 * tokensCarryExecutorShape's scan order. The trailing fallback is
 * reachable for executor postures the named shapes do not spell (a
 * su --command payload); it keeps the phrase total there.
 */
function executorPayloadLabel(tokenTexts: string[]): string {
	for (let index = 0; index < tokenTexts.length; index++) {
		const identity = bashExecutorTokenIdentity(tokenTexts[index]);
		if (identity === "eval") return "the eval payload";
		if (identity === "ssh") return "the ssh payload";
		if (BASH_EXECUTOR_SHELLS.has(identity) || identity === "su") {
			for (let next = index + 1; next < tokenTexts.length; next++) {
				if (bashExecutorFlag.test(tokenTexts[next])) return `the ${identity} -c payload`;
			}
		}
	}
	return "the executor payload";
}

function makeArgumentToken(node: BashSyntaxNode): ArgumentToken {
	return { node, text: processedTextOf(node), pieces: piecesOfNode(node) };
}

/**
 * The processed text of one command node's name child: the identity
 * read shared by the command handler and the redirected-statement
 * seam.
 */
function commandNameText(node: BashSyntaxNode): string {
	for (let i = 0; i < node.childCount; i++) {
		const child = node.child(i);
		if (!child || child.type !== "command_name") continue;
		for (let j = 0; j < child.childCount; j++) {
			const nameChild = child.child(j);
			if (nameChild && ARG_NODE_TYPES.has(nameChild.type)) return processedTextOf(nameChild);
		}
	}
	return "";
}

/**
 * The child shell's word split of an executor payload (the lexical
 * splitQuotes posture this walk carries over): quote characters are
 * word boundaries and are dropped, and an outside-quote escape
 * consumes the escaped character, so `cat "/etc/passwd"` inside a
 * payload splits to the same words the child shell executes. Applied
 * to argument tokens at executor shapes and, through the seam below,
 * to stdin-script heredoc body and here-string text, whose consumer
 * word-splits it the same way.
 */
function executorPayloadPieces(text: string): string[] {
	return text
		.split(/[\s'"]+/)
		.filter((piece) => piece.length > 0)
		.map(unescapeBashText);
}

/**
 * Whether an identity consumes stdin as a script or as the command
 * line it executes: the shell family reads its script from stdin when
 * run without arguments, su spawns a shell, ssh runs the remote shell
 * on stdin, eval executes the command line its arguments join, and the
 * interpreters read stdin as their script when given no script
 * argument. xargs joins the set (EXT-52-1) beside parallel and xe
 * (EXT-52-2, the amendment bundle closing the pipe-fed
 * deferred-consumer flip): all three are argv builders, not script
 * consumers, but their stdin words become the command line they
 * execute, so the same word gate applies. The raw-dollar posture note
 * corrects with the bundle: the raw-dollar backstop lives only on the
 * heredoc-body and here-string consume paths, so the argv builders
 * carry no raw-dollar backstop at all - a benign dollar toward one
 * passes when no path-like word rides with it, the pinned pass
 * spelling, and the pipe-fed doc claim narrows to the heredoc and
 * here-string postures. exec is not carried
 * here: its membership is argument-sensitive and lives in
 * commandCarriesStdinScriptIdentity.
 */
const STDIN_SCRIPT_IDENTITIES: ReadonlySet<string> = new Set([
	...BASH_EXECUTOR_SHELLS,
	"su",
	"ssh",
	"eval",
	...Object.keys(INTERPRETER_PAYLOAD_FLAG_TESTS),
	"xargs",
	"parallel",
	"xe",
]);

/** The consumer identities that build and execute a command line from their stdin (the argv-builder class whose feed phrase reads command line). */
const ARGV_BUILDER_CONSUMERS: ReadonlySet<string> = new Set(["xargs", "parallel", "xe"]);

/**
 * The default provenance phrase: an operand whose extraction position no
 * caller named (the generic argument-shape fallback and scan injections
 * without provenance) reads as the plain argument posture.
 */
const ARGUMENT_POSITION = "a command argument";

/**
 * Push the path-like words of one stdin-script text (a heredoc body, a
 * here-string value handed to such a consumer, or the upstream
 * argument text of a stage piped toward one) as operands,
 * deduped in walk order, naming the seam's activating consumer (the
 * position-independent seam's first stdin-script identity, head or
 * not; EXT-37: the seam source is the trigger provenance).
 */
function pushStdinScriptPieces(text: string, acc: ScanAccumulator, position: string, segment: string): void {
	for (const piece of executorPayloadPieces(text)) {
		if (isPathLikeBashWord(piece)) pushOperand(acc, piece, position, segment);
	}
}

/**
 * The seam-feed publication form: the text run through the consumer's
 * word split (quote characters dropped, escapes resolved) and
 * re-joined, so the published text is the bytes the consumer actually
 * receives rather than the source spelling that carried them (a
 * raw_string's quotes, a heredoc body's trailing newline).
 */
function seamFeedText(text: string): string {
	return executorPayloadPieces(text).join(" ");
}

/**
 * The provenance phrase for one seam feed: the source posture and the
 * activating consumer. xargs consumes stdin words as the command line
 * it builds, not as a script, so its phrase says command line; the
 * script identities read stdin as script text and say script.
 */
function seamSourcePosition(source: BashSeamFeed["source"], consumer: string): string {
	const ride = ARGV_BUILDER_CONSUMERS.has(consumer) ? "as its stdin command line" : "as its stdin script";
	if (source === "heredoc body") return `a heredoc body fed to ${consumer} ${ride}`;
	if (source === "here-string value") return `a here-string fed to ${consumer} ${ride}`;
	return `argument text piped to ${consumer} ${ride}`;
}

/**
 * Consume one seam-active stdin-script text (a heredoc body, a
 * here-string value, or upstream pipe-fed argument text): the feed
 * publishes to the seam contract first (the publication is data for
 * the scan consumer, not extraction, so it lands even under an
 * already-flagged substitution); raw dollars or backticks bias to
 * substitution (the executor corner's backstop, the kind named for the
 * ask's expansion kinds), otherwise the path-like words extract as
 * operands named by the position string (EXT-37: the seam source is
 * the trigger provenance). Already-flagged substitution short-circuits
 * extraction so it never runs behind an ask the walk has already
 * raised.
 */
function consumeStdinScriptText(text: string, acc: ScanAccumulator, position: string, consumer: string, source: BashSeamFeed["source"]): void {
	acc.seamFeeds.push({ consumer, text: seamFeedText(text), source });
	if (acc.substitution) return;
	if (bashSubstitutionChars.test(text)) {
		acc.substitution = true;
		recordSubstitutionKind(acc, STDIN_SCRIPT_DOLLAR_KIND);
		recordTriggerSegment(acc, "substitution", text);
	} else {
		pushStdinScriptPieces(text, acc, position, text);
	}

}

/** The danger trigger class phrase for a recursive rm shape. */
export const DANGER_CLASS_RECURSIVE_REMOVE = "a recursive remove";

/** The danger trigger class phrase for a sudo command identity. */
export const DANGER_CLASS_SUPERUSER = "a superuser invocation";

/** The danger trigger class phrase for a chmod or chown mode or owner positional carrying 777. */
export const DANGER_CLASS_MODE_777 = "a mode-777 permission change";

/** The class pushed when the bounded recursive danger re-parse would descend past its depth bound; the verdict asks (fail-closed). */
export const DANGER_CLASS_REPARSE_DEPTH = "danger past the re-parse depth bound";

/** The bounded recursive danger re-parse depth (EXT-52-2): the outer payloads and seam feeds sit at depth 1, each nested executor payload one deeper, and a text arriving past this bound asks. */
const MAX_DANGER_REPARSE_DEPTH = 4;

/** Command identities whose arguments the danger read looks through for an embedded dangerous command (the wrapped-command wrappers: sudo names its command, the argv builders and exec replace into it, env/time re-execute it, and the diagnostics and session wrappers strace, ltrace, watch, setsid, stdbuf, script, perf, valgrind, gdb, and chroot run their argument argv, closing the review round F1 blind spot the retired gate raw text covered). The look-through is one identity evaluation per dangerous token found, never a raw-text pattern pass. */
const DANGER_LOOKTHROUGH_IDENTITIES: ReadonlySet<string> = new Set([
	"sudo",
	"env",
	"command",
	"nohup",
	"nice",
	"timeout",
	"exec",
	"time",
	"xargs",
	"strace",
	"ltrace",
	"watch",
	"setsid",
	"stdbuf",
	"script",
	"perf",
	"valgrind",
	"gdb",
	"chroot",
	"parallel",
	"xe",
]);

/** Node types the confined-rm exemption's structure check allows: the fully parsed shapes that earn leniency. Comments, redirects of every form, loops, negations, declarations, and any unmodeled or future node type refuse (the doctrine: only fully parsed shapes earn leniency, and an unlisted type fails closed against grammar drift). */
const EXEMPT_STRUCTURE_NODE_TYPES: ReadonlySet<string> = new Set([
	"program",
	"list",
	"pipeline",
	"subshell",
	"compound_statement",
	"command",
	"command_name",
	"word",
	"number",
	"string",
	"raw_string",
	"concatenation",
	"translated_string",
]);

/** One danger-view token: the processed argv text plus whether the token is a plain unquoted word (a word node carrying no escape_sequence), the plainness the exemption's name-and-flag rule requires (operands admit quoted tokens through their processed text instead), and the token's own node so the widened operand rule can read the shape the text was joined from. */
interface DangerToken {
	text: string;
	plain: boolean;
	node: BashSyntaxNode;
}

/**
 * Whether one node is a plain unquoted word: a word node whose raw
 * text carries no backslash and whose subtree carries no
 * escape_sequence. An escaped spelling (a leading escaped command name,
 * an escaped byte in an operand) is quoted in the Word sense the
 * retired gate's analyzer refused, and the grammar lexes some escape
 * spellings into the word text without an escape_sequence node, so the
 * raw-byte test carries the doctrine where the node walk cannot.
 */
function isPlainWordNode(node: BashSyntaxNode): boolean {
	if (node.type !== "word") return false;
	if (node.text.includes("\\")) return false;
	let plain = true;
	const visit = (current: BashSyntaxNode): void => {
		if (current.type === "escape_sequence") plain = false;
		for (let i = 0; i < current.childCount; i++) {
			const child = current.child(i);
			if (child) visit(child);
		}
	};
	visit(node);
	return plain;
}

/**
 * The danger-view tokens of one command node: the name plus every
 * argument-shape and number child (the grammar emits chmod numeric
 * modes as number nodes), quote-stripped and escape-processed, with
 * bash's word-gluing restored where the grammar splits it: adjacent
 * word nodes join when the source gap is exactly a backslash-newline
 * pair (bash removes the pair) or exactly a CR (bash keeps the byte in
 * the word; the grammar treats it as whitespace). The joined text is
 * the argv text bash hands the command, the only text the danger read
 * and the exemption classification may judge.
 */
function dangerTokensOf(node: BashSyntaxNode): DangerToken[] {
	const tokens: DangerToken[] = [];
	let previousEnd: number | null = null;
	let previousPlain = false;
	for (let i = 0; i < node.childCount; i++) {
		const child = node.child(i);
		if (!child) continue;
		if (child.type === "command_name") {
			for (let j = 0; j < child.childCount; j++) {
				const nameChild = child.child(j);
				if (nameChild && ARG_NODE_TYPES.has(nameChild.type)) tokens.push({ text: processedTextOf(nameChild), plain: isPlainWordNode(nameChild), node: nameChild });
			}
			previousEnd = null;
			previousPlain = false;
			continue;
		}
		if (!ARG_NODE_TYPES.has(child.type) && child.type !== "number") continue;
		const token: DangerToken = { text: processedTextOf(child), plain: isPlainWordNode(child), node: child };
		if (previousEnd !== null && previousPlain && token.plain && child.type === "word") {
			const between = node.text.slice(previousEnd - node.startIndex, child.startIndex - node.startIndex);
			if (between === "\\\n") {
				// bash removes the continuation pair and glues the words.
				tokens[tokens.length - 1].text += token.text;
				previousEnd = child.endIndex;
				continue;
			}
			if (between === "\r") {
				// bash keeps the CR inside the word; the grammar split it.
				tokens[tokens.length - 1].text += `\r${token.text}`;
				previousEnd = child.endIndex;
				continue;
			}
		}
		tokens.push(token);
		previousEnd = child.endIndex;
		previousPlain = token.plain;
	}
	return tokens;
}

/** Record one danger class, deduped in first-seen order. */
function recordDangerClass(acc: ScanAccumulator, className: string): void {
	if (!acc.dangerClasses.includes(className)) acc.dangerClasses.push(className);
}

/** Whether one flag token signals recursion, the danger read's case-insensitive argv test (the retired gate matched case-insensitively, so --RECURSIVE keeps asking); the exact-match exemption keeps its own case-sensitive test below. */
function isRecursiveFlagToken(text: string): boolean {
	const lowered = text.toLowerCase();
	return lowered === "--recursive" || lowered.startsWith("--recursive") || (!lowered.startsWith("--") && lowered.startsWith("-") && lowered.length > 1 && /r/i.test(lowered));
}

/** Whether the flag tokens after an rm identity signal recursion under any order or cluster (the port that closes the retired gate's regex gap). */
function rmTokensCarryRecursion(tokens: string[]): boolean {
	let optionsEnded = false;
	for (const text of tokens) {
		if (optionsEnded) break;
		if (text === "--") {
			optionsEnded = true;
			continue;
		}
		if (text.startsWith("-") && text.length > 1 && isRecursiveFlagToken(text)) return true;
	}
	return false;
}

/** Whether the first positional after a chmod or chown identity (the mode or owner spec) carries 777; a filename carrying 777 reads as a later positional and stops tripping (the pinned flip). */
function modePositionalCarries777(tokens: string[]): boolean {
	for (const text of tokens) {
		if (text.startsWith("-") && text.length > 1) continue;
		return /777/.test(text);
	}
	return false;
}

/**
 * The danger trigger evaluation over one command's token texts,
 * position-independent within the stream the way executor detection
 * is: an rm identity evaluates its following flags, a sudo identity
 * records the superuser class and looks through its remaining tokens,
 * and a chmod or chown identity evaluates its mode-or-owner positional.
 * Multiple triggers compose; the ask detail names every class. Returns
 * whether any trigger condition fired (the segment provenance keys on
 * the firing, not on the deduped class list, so a nested trigger whose
 * class the word recall recorded first still names its own command
 * node's text).
 */
function tokenStreamDanger(tokens: string[], acc: ScanAccumulator): boolean {
	let fired = false;
	for (let i = 0; i < tokens.length; i++) {
		const identity = bashExecutorTokenIdentity(tokens[i]).toLowerCase();
		if (identity === "sudo") {
			recordDangerClass(acc, DANGER_CLASS_SUPERUSER);
			fired = true;
			tokenStreamDanger(tokens.slice(i + 1), acc);
		} else if (identity === "rm") {
			if (rmTokensCarryRecursion(tokens.slice(i + 1))) {
				recordDangerClass(acc, DANGER_CLASS_RECURSIVE_REMOVE);
				fired = true;
			}
		} else if (identity === "chmod" || identity === "chown") {
			if (modePositionalCarries777(tokens.slice(i + 1))) {
				recordDangerClass(acc, DANGER_CLASS_MODE_777);
				fired = true;
			}
		}
	}
	return fired;
}

/**
 * The danger trigger accumulation for one command node (EXT-52-2): the
 * node's own identity evaluates first; a wrapper identity from the
 * look-through set evaluates its arguments as the embedded command's
 * stream (env rm, time rm, xargs rm keep asking where the retired
 * gate's raw-text match asked), while an argument-data mention under a
 * non-wrapper identity (echo rm, cat sudo) stays class-free - the
 * mention-class pass. Shell-flavored executor payloads join the
 * re-parse inputs when payloadOut is provided.
 */
function accumulateNodeDanger(node: BashSyntaxNode, acc: ScanAccumulator, payloadOut: string[] | null): void {
	const tokens = dangerTokensOf(node);
	if (tokens.length === 0) return;
	const texts = tokens.map((token) => token.text);
	const identity = bashExecutorTokenIdentity(texts[0]).toLowerCase();
	let fired = false;
	if (identity === "rm" || identity === "sudo" || identity === "chmod" || identity === "chown") {
		fired = tokenStreamDanger(texts, acc);
	} else if (DANGER_LOOKTHROUGH_IDENTITIES.has(identity)) {
		fired = tokenStreamDanger(texts.slice(1), acc);
	}
	if (fired) recordTriggerSegment(acc, "danger", node.text);
	if (payloadOut !== null && tokens.length > 1 && executorShapeInTokens(texts).shell) {
		const payloadText = texts.slice(1).join(" ");
		if (!payloadOut.includes(payloadText)) payloadOut.push(payloadText);
		recordTriggerSegment(acc, "substitution", node.text);
	}
}

/** The danger trigger classes in a nested-text word stream (the ported executor-payload recall): the child shell or consumer executes the words, so danger words trip wherever they sit in the stream, quoting dropped by the consumer's word split. */
function wordStreamDangerClasses(words: string[]): string[] {
	const classes: string[] = [];
	for (let i = 0; i < words.length; i++) {
		const identity = bashExecutorTokenIdentity(words[i]).toLowerCase();
		if (identity === "sudo") {
			if (!classes.includes(DANGER_CLASS_SUPERUSER)) classes.push(DANGER_CLASS_SUPERUSER);
		} else if (identity === "rm") {
			if (words.slice(i + 1).some((word) => isRecursiveFlagToken(word)) && !classes.includes(DANGER_CLASS_RECURSIVE_REMOVE)) classes.push(DANGER_CLASS_RECURSIVE_REMOVE);
		} else if (identity === "chmod" || identity === "chown") {
			if (words.slice(i + 1).some((word) => /777/.test(word)) && !classes.includes(DANGER_CLASS_MODE_777)) classes.push(DANGER_CLASS_MODE_777);
		}
	}
	return classes;
}

/**
 * Whether one widened operand token's processed text is the argv bash
 * hands rm: the premise the quoted-operand widening (EXT-69-1) stands
 * on. Strings, raw strings, and escaped words resolve text faithfully
 * (quoting and escapes change no path resolution). A concatenation is
 * faithful only when every piece is an argument-shape node and no
 * bare-word piece follows the first. A child outside the argument
 * shapes (the grammar's number node, as in 777"/tmp/x": bytes the
 * processed-text join drops) makes the token unfaithful outright, so
 * the confinement check never judges a text bash did not hand rm.
 * Unquoted word adjacency beyond the glued position is refused by the
 * plain-piece discriminator (tree-sitter folds brace-split spellings
 * such as /tmp/{a,b} into concatenations of pieces), which is not
 * exactly bash's brace split: the grammar splits a brace-bearing
 * operand at the brace, the pre-brace text and the whole brace
 * content landing as separately confinement-checked pieces, so
 * escape-bearing brace-split shapes refuse through the confinement
 * rule over those pieces (the content piece failing the dotdot or
 * relative checks), never through a claim about comma-split tokens. The glued prefix form (rm -rf"/tmp/x", one
 * plain word at the first position) stays faithful: bash glues it
 * into one argv, and its joined text fails the confinement rule on
 * its own. One fail-closed residual rides the discriminator: a
 * faithful string-first glued shape (rm -rf "/tmp/x"z, the
 * string-first image of the glued prefix form) refuses with it,
 * recorded per the CR-between-pieces precedent rather than modeled.
 * Translated strings and every unmodeled node type refuse; a
 * translated string's $" marker carries a raw dollar anyway, which
 * the substitution bias refuses first.
 */
function quotedOperandIsArgvFaithful(token: DangerToken): boolean {
	const node = token.node;
	if (node.type === "string" || node.type === "raw_string" || node.type === "word") return true;
	if (node.type === "concatenation") {
		let sawPiece = false;
		for (let i = 0; i < node.childCount; i++) {
			const child = node.child(i);
			if (!child || !ARG_NODE_TYPES.has(child.type)) return false;
			if (sawPiece && isPlainWordNode(child)) return false;
			sawPiece = true;
		}
		return true;
	}
	return false;
}

/**
 * The confined-rm classification of one command node, the ported
 * segment rule with the quoted-operand widening (EXT-69-1): the name
 * must be the exact case-sensitive unquoted "rm" (RM refuses; the
 * danger read is case-insensitive and fires, so the verdict still
 * asks), no assignment prefix may ride the node, the flag tokens stay
 * plain-only (a quoted or escaped dash token is not a flag; it lands
 * in the operand bucket, where its text fails the confinement rule)
 * and carry recursion under the exact --recursive or the /r/i cluster
 * rule, and every other token is an operand: its processed
 * argv text - the quote-stripped, escape-processed text bash hands rm,
 * the same read the danger pass trusts - must be lexically
 * /tmp-confined under the verbatim operand rule below, with the
 * widened admission (string, raw_string, escaped word, concatenation)
 * gated by the argv-fidelity check above so a token whose processed
 * text is not the runtime argv (the brace-split class) refuses.
 */
function classifyConfinedRmCommand(node: BashSyntaxNode, tokens: DangerToken[]): boolean {
	const name = tokens[0];
	if (!name.plain || name.text !== "rm") return false;
	for (let i = 0; i < node.childCount; i++) {
		const child = node.child(i);
		if (child && child.type === "variable_assignment") return false;
	}
	let recursive = false;
	let optionsEnded = false;
	const operands: string[] = [];
	for (const token of tokens.slice(1)) {
		if (!optionsEnded && token.plain && token.text.startsWith("-") && token.text !== "-") {
			if (token.text === "--") optionsEnded = true;
			else if (token.text === "--recursive") recursive = true;
			else if (!token.text.startsWith("--") && /r/i.test(token.text)) recursive = true;
			continue;
		}
		if (!token.plain && !quotedOperandIsArgvFaithful(token)) return false;
		operands.push(token.text);
	}
	return recursive && operands.length > 0 && operands.every(isConfinedTmpOperand);
}

/** The tmp root component and operand rule, ported verbatim from the retired gate's analyzer. */
const tmpRootComponent = "tmp";
const leadingGlobChar = /^[*?\[]/;

/**
 * Decide whether one rm path operand stays inside /tmp by lexical
 * normalization alone (the retired gate's rule, ported verbatim): the
 * operand must be absolute and must not end with a slash (a trailing
 * slash makes rm dereference a symlink operand), dot and dotdot
 * components resolve with an escaping dotdot failing, the component
 * after tmp must exist and must not begin with a glob metacharacter,
 * and later components may glob (the literal prefix is confined
 * already).
 *
 * @param operand one rm path operand after quote and escape removal
 * @returns true when the operand is confined under /tmp
 */
function isConfinedTmpOperand(operand: string): boolean {
	if (!operand.startsWith("/")) return false;
	if (operand.endsWith("/")) return false;
	const components: string[] = [];
	for (const part of operand.split("/")) {
		if (part === "" || part === ".") continue;
		if (part === "..") {
			if (components.length === 0) return false;
			components.pop();
			continue;
		}
		components.push(part);
	}
	if (components.length < 2 || components[0] !== tmpRootComponent) return false;
	return !leadingGlobChar.test(components[1]);
}

/**
 * The exemption's class guard over one accumulator: at least one
 * recorded class and every recorded class the recursive-remove class,
 * the exact class set the exemption is entitled to suppress the danger
 * branch for. The structure verdict and the post-re-parse re-assertion
 * share this one definition, so the published verdict and the walk
 * cannot drift apart on what the class list must contain.
 */
function exemptionClassGuardsHold(acc: ScanAccumulator): boolean {
	return acc.dangerClasses.length > 0 && acc.dangerClasses.every((className) => className === DANGER_CLASS_RECURSIVE_REMOVE);
}

/**
 * The confined-rm exemption's structure verdict over one tree: every
 * named node must sit inside the allowlisted fully parsed shapes, every
 * command node must classify as a confined recursive rm or ride the
 * companion branch (PI-13's compound ruling: a plain unquoted name that
 * the danger read's own identity evaluation does not spell rm with,
 * does not recognize as a look-through wrapper, and does not find in
 * the seam's stdin-script consumer vocabulary rides as a companion, so
 * the compound passes exactly when every non-executing segment passes
 * alone and a consumer stage - a bare shell, su, ssh, eval, an
 * interpreter, an argv builder - never rides, keeping the compound's
 * ask even where its segment alone would pass; every rm-spelling node,
 * every wrapper and consumer identity, every quoted or escaped or
 * empty name, must classify and refuses when it cannot), and the
 * accumulator's refusal preconditions
 * must hold (substitution, parse error, executor, interposition,
 * deferred-execution vector, and the raw substitution characters refuse
 * before the walk). Shapes that produce nested texts (executors,
 * redirects) refuse on their own precondition, so the nested command
 * nodes never widen the verdict - the check is structural honesty, and
 * the nested walks classify their command nodes the same way. The
 * verdict is provisional: runBashScan re-asserts the class guards
 * against the accumulator after the danger re-parse, so the published
 * verdict names the final class list.
 */
function treeClassifiesTmpConfinedRmOnly(rootNode: BashSyntaxNode, acc: ScanAccumulator, command: string): boolean {
	if (bashSubstitutionChars.test(command)) return false;
	if (acc.substitution || acc.bail || acc.executor || acc.interposed !== null || acc.envVector !== null) return false;
	if (!exemptionClassGuardsHold(acc)) return false;
	let classified = true;
	const visit = (current: BashSyntaxNode): void => {
		if (!classified || !current.isNamed) return;
		if (current.type === "command") {
			const tokens = dangerTokensOf(current);
			if (classifyConfinedRmCommand(current, tokens)) return;
			const name = tokens[0];
			if (name && name.plain) {
				const identity = bashExecutorTokenIdentity(name.text).toLowerCase();
				const rides = identity !== "rm"
					&& !DANGER_LOOKTHROUGH_IDENTITIES.has(identity)
					&& !STDIN_SCRIPT_IDENTITIES.has(identity);
				if (rides) return;
			}
			classified = false;
			return;
		}
		if (!EXEMPT_STRUCTURE_NODE_TYPES.has(current.type)) {
			classified = false;
			return;
		}
		for (let i = 0; i < current.childCount; i++) {
			const child = current.child(i);
			if (child) visit(child);
		}
	};
	visit(rootNode);
	return classified;
}

/**
 * The bounded recursive danger re-parse (EXT-52-2): each text runs the
 * nested word scan (the recall posture), then parses and walks its
 * command nodes through the same trigger read, collecting the next
 * depth's shell-flavored payloads. A text arriving past the depth bound
 * pushes the depth class; the verdict asks (fail-closed). The inputs
 * are the walk's published payload texts and seamFeeds - the seam
 * analysis never re-runs here (the anti-re-walk guarantee).
 */
async function reparseDangerTexts(texts: string[], depth: number, acc: ScanAccumulator): Promise<void> {
	for (const text of texts) {
		if (text.trim().length === 0) continue;
		if (depth > MAX_DANGER_REPARSE_DEPTH) {
			const before = acc.dangerClasses.length;
			recordDangerClass(acc, DANGER_CLASS_REPARSE_DEPTH);
			if (acc.dangerClasses.length > before) recordTriggerSegment(acc, "danger", text);
			continue;
		}
		for (const className of wordStreamDangerClasses(executorPayloadPieces(text))) {
			recordDangerClass(acc, className);
		}
		const nestedPayloads: string[] = [];
		await withBashParse(text, (root) => walkDangerTree(root, acc, nestedPayloads));
		if (nestedPayloads.length > 0) await reparseDangerTexts(nestedPayloads, depth + 1, acc);
	}
}

/** The danger-only descent over one re-parsed tree: command nodes evaluate through the trigger read, shell-flavored payloads collect for the next depth, and every other node descends (heredoc bodies and comments are words the nested scan already covered). */
function walkDangerTree(node: BashSyntaxNode, acc: ScanAccumulator, payloadOut: string[]): void {
	if (node.type === "command") {
		accumulateNodeDanger(node, acc, payloadOut);
		return;
	}
	for (let i = 0; i < node.childCount; i++) {
		const child = node.child(i);
		if (child) walkDangerTree(child, acc, payloadOut);
	}
}
/**
 * The program child of one command_substitution node: the single named
 * child between the operator tokens ($()/backtick pairs), or null when
 * the substitution carries none (an empty $()) or more than one (a
 * list, which the classification does not read and the site asks).
 */
function substitutionProgram(node: BashSyntaxNode): BashSyntaxNode | null {
	const named: BashSyntaxNode[] = [];
	for (let i = 0; i < node.childCount; i++) {
		const child = node.child(i);
		if (child && child.isNamed) named.push(child);
	}
	return named.length === 1 ? named[0] : null;
}

/**
 * The stage commands of one substitution program when the shape is one
 * the classification reads: a single command, a pure pipeline of
 * commands, or one of those carrying redirects (their destinations
 * gate through the walk's ordinary file_redirect handling). Anything
 * else (a list, a compound, a negation) returns null and the site
 * asks; an anonymous pipeline child is an operator token (|, |&) and
 * is skipped, a named non-command child disqualifies.
 */
function boundedStageCommands(program: BashSyntaxNode): BashSyntaxNode[] | null {
	if (program.type === "command") return [program];
	if (program.type === "redirected_statement") {
		for (let i = 0; i < program.childCount; i++) {
			const child = program.child(i);
			if (child === null || child.type === "file_redirect" || child.type === "heredoc_redirect") continue;
			return boundedStageCommands(child);
		}
		return null;
	}
	if (program.type !== "pipeline") return null;
	const stages: BashSyntaxNode[] = [];
	for (let i = 0; i < program.childCount; i++) {
		const child = program.child(i);
		if (child === null) continue;
		if (child.type === "command") {
			stages.push(child);
			continue;
		}
		if (!child.isNamed) continue;
		return null;
	}
	return stages.length > 0 ? stages : null;
}

/**
 * The argument-shape nodes of one stage command in grammar order: the
 * node-level form of stageArgTexts' collection, so the printf floor
 * can interpret each argument's text the way its producer receives
 * it.
 */
function stageArgumentNodes(stage: BashSyntaxNode): BashSyntaxNode[] {
	const nodes: BashSyntaxNode[] = [];
	for (let i = 0; i < stage.childCount; i++) {
		const child = stage.child(i);
		if (child && (ARG_NODE_TYPES.has(child.type) || child.type === "number")) nodes.push(child);
	}
	return nodes;
}

/**
 * The argument texts of one stage command in grammar order: argument-
 * shape tokens plus the bare number tokens the grammar emits for
 * option values (head -n 1), quote-stripped and escape-processed by
 * the shared text read. The command name and assignment prefixes read
 * through their own handlers, not here.
 */
function stageArgTexts(stage: BashSyntaxNode): string[] {
	return stageArgumentNodes(stage).map(processedTextOf);
}

/**
 * Whether one stage's head and arguments keep the result-bounded
 * producer classification: the head must be in the vocabulary, find
 * must carry no exec or printf action flag, git must be the ls-files
 * subcommand with no magic pathspec and no emitter flag, ls must
 * carry no metadata-formatting flag, and printf must carry no
 * byte-synthesis escape and no escape-interpreted piece outside the
 * operands the inner walk gates. basename and dirname need no floor
 * of their own; their operands gate through the ordinary extraction.
 */
function producerStageClassifiesBounded(identity: string, stage: BashSyntaxNode, innerOperands: readonly string[]): boolean {
	if (!RESULT_BOUNDED_HEADS.has(identity)) return false;
	const args = stageArgTexts(stage);
	if (identity === "find") {
		return !argsCarryForbiddenPrefix(args, FIND_DISQUALIFYING_ARG_PREFIXES);
	}
	if (identity === "git") {
		if (argsCarryForbiddenPrefix(args, GIT_LS_FILES_EMITTER_FLOOR_PREFIXES)) return false;
		if (argsCarryShortFlagLetters(args, GIT_LS_FILES_EMITTER_FLOOR_SHORT_LETTERS)) return false;
		let subcommandSeen = false;
		for (const text of args) {
			if (text.startsWith("-")) continue;
			if (text.startsWith(":")) return false;
			if (!subcommandSeen) {
				if (text !== "ls-files") return false;
				subcommandSeen = true;
			}
		}
		return subcommandSeen;
	}
	if (identity === "ls") {
		return !argsCarryForbiddenPrefix(args, LS_EMITTER_FLOOR_PREFIXES);
	}
	if (identity === "printf") {
		if (args.some((text) => printfSynthesisEscape.test(text))) return false;
		return printfPiecesStayWithinGatedOperands(stage, innerOperands);
	}
	return true;
}

/**
 * The escape-interpreted floor for printf stages: printf interprets
 * the tab and newline escapes in its arguments at runtime, and the
 * substitution result then word-splits, so one argument can free an
 * absolute path into its own emission word the lexical piece split
 * never saw (printf 'a\t/etc/passwd' emits the words "a" and
 * "/etc/passwd" while its text gates as one relative operand). The
 * floor interprets those two escapes over each argument's text, splits
 * the interpreted text the way the extraction splits quoted text, and
 * holds the stage bounded only when every interpreted piece is either
 * not path-like or a word the inner walk already gates as one of the
 * site's operands, the premise the vocabulary restores: every word
 * the emission can carry is a gated operand. Only those two escapes
 * interpret here: the synthesis-class escapes that can also produce
 * whitespace floor earlier, and the remaining control escapes produce
 * characters the default IFS does not split on.
 */
function printfPiecesStayWithinGatedOperands(stage: BashSyntaxNode, innerOperands: readonly string[]): boolean {
	for (const node of stageArgumentNodes(stage)) {
		const interpreted = processedTextOf(node).replace(/\\t/g, "\t").replace(/\\n/g, "\n");
		for (const piece of interpreted.split(bashWhitespaceSplit)) {
			if (piece.length > 0 && isPathLikeBashWord(piece) && !innerOperands.includes(piece)) return false;
		}
	}
	return true;
}

/**
 * Whether one stdin-filter stage keeps the bounded classification: no
 * disqualifying flag spelling, and the file-positional budget holds.
 * wc's budget is unlimited: its emission is counts (plus its gated
 * operand names), never contents, so its file operands ride; the
 * files-from family floors it like sort, because wc then opens every
 * file the name list names and prints those names, the list file's
 * contents. A separated value flag consumes its next argument so the
 * value never counts as a file positional, and after -- every
 * argument counts.
 */
function stdinFilterStageClassifiesBounded(identity: string, stage: BashSyntaxNode): boolean {
	const floors = STDIN_FILTER_FLOORS[identity];
	if (floors === undefined) return false;
	const args = stageArgTexts(stage);
	let filePositionals = 0;
	let endOfFlags = false;
	for (let i = 0; i < args.length; i++) {
		const text = args[i];
		if (endOfFlags) {
			filePositionals++;
			continue;
		}
		if (text === "--") {
			endOfFlags = true;
			continue;
		}
		if (!text.startsWith("-")) {
			filePositionals++;
			continue;
		}
		if (floors.forbiddenPrefixes.some((prefix) => text.startsWith(prefix))) return false;
		if (floors.valueFlags.has(text)) i++;
	}
	return filePositionals <= floors.filePositionals;
}

/**
 * Classify one command_substitution node against the EXT-40 allowance:
 * the site is bounded when its shape is a single command, a pure
 * pipeline, or one of those carrying redirects; the inner program
 * gates clean through this walk (no expansion of any kind, no
 * executor, no interposition, no deferred-execution vector, no
 * unresolvable cd, no parse error); no pipeline stage carries a
 * substitution site of its own (nested substitution asks); and every
 * stage's head classifies into the result-bounded vocabulary with the
 * first stage a producer, because a filter's stdin is inherited from
 * the fence's process, content the scan cannot see, so filters ride
 * only behind producers. Returns the site's inner operands for the
 * consumer's scope gate, or null when anything fails, the fail-safe
 * direction: the site stays in the substitution ask.
 */
function classifyBoundedSubstitution(node: BashSyntaxNode, source: string): BoundedSubstitutionSite | null {
	const program = substitutionProgram(node);
	if (program === null) return null;
	const stages = boundedStageCommands(program);
	if (stages === null) return null;
	const inner = walkTree(program, source);
	if (inner.substitution || inner.executor || inner.interposed !== null || inner.bail || inner.envVector !== null || inner.cdAsk !== null) {
		return null;
	}
	if (inner.boundedSubstitutions.length > 0) return null;
	for (let i = 0; i < stages.length; i++) {
		const identity = bashExecutorTokenIdentity(commandNameText(stages[i]));
		if (!producerStageClassifiesBounded(identity, stages[i], inner.operands)) {
			if (i === 0 || !stdinFilterStageClassifiesBounded(identity, stages[i])) return null;
		}
	}
	return { operands: inner.operands, operandPositions: inner.operandPositions };
}

/**
 * The brace expansion's operator-field vocabulary, enumerated from the
 * vendored grammar's node-types.json (the expansion node's operator
 * field, digest-pinned): the indirect bang, the length hash, the
 * case-modification letters and marks, and the substring and
 * default-value operators. An operator-carrying brace form is outside
 * the safe class whatever its parameter spells: the bang reads user
 * data indirectly (${!#} is the last-argument idiom), the hash is the
 * length class the plan defers, so every operator token floors the
 * node back to the substitution ask. The delimiters (${ and }) are
 * not operators and do not belong here.
 */
const EXPANSION_OPERATOR_TOKENS: ReadonlySet<string> = new Set([
	"!", "#", "##", "%", "%%", "*", "+", ",", ",,", "-", "/", "/#", "/%", "//",
	":", ":+", ":-", ":=", ":?", "=", "?", "@",
	"A", "E", "K", "L", "P", "Q", "U", "^", "^^", "a", "k", "u",
]);

/**
 * The integer-valued special parameters whose values bash derives
 * from shell state alone: ? is the last exit status (0 to 255), $ the
 * shell's pid, # the positional-argument count, and ! the last
 * background command's pid. None can carry user data, a path, or a
 * command's output, so an expansion spelling one of them is provably
 * integer wherever it stands and joins no substitution ask. The set
 * is the pinned surface: variable_name spellings (ordinary variables
 * and the positional digits $0 through $9), @, *, and - stay
 * excluded (their values are user-controlled strings), so an edit
 * that adds any of them re-opens the silent-allow hole the refusal
 * pins name.
 */
const BASH_INTEGER_SPECIAL_PARAMETERS: ReadonlySet<string> = new Set(["?", "$", "#", "!"]);

/**
 * The safe-expansion class test (EXT-68): an operator-free
 * simple_expansion or brace expansion whose sole named child carrying
 * the parameter identity is a special_variable_name spelling one of
 * the integer-valued special parameters. The grammar already
 * separates the classes ($? parses special_variable_name while $USER
 * and the positional digits parse variable_name; a subscripted brace
 * form carries a subscript), so the test keys on node structure, not
 * on a lexical approximation, and both spellings ($name and ${name})
 * route through it. The brace form's operator field is unnamed, so
 * the test probes the non-named children explicitly: any operator
 * token floors the node, and the sole-named-child invariant is
 * enforced structurally (a second named child returns false) rather
 * than left to the grammar's child count, so the safe class stays
 * exactly the plain spellings regardless of grammar drift.
 */
function isIntegerSpecialExpansion(node: BashSyntaxNode): boolean {
	if (node.type !== "simple_expansion" && node.type !== "expansion") return false;
	let namedChildren = 0;
	let integerSpecial = false;
	for (let i = 0; i < node.childCount; i++) {
		const child = node.child(i);
		if (!child) continue;
		if (!child.isNamed) {
			if (EXPANSION_OPERATOR_TOKENS.has(child.text)) return false;
			continue;
		}
		namedChildren++;
		if (namedChildren > 1) return false;
		if (child.type !== "special_variable_name") return false;
		integerSpecial = BASH_INTEGER_SPECIAL_PARAMETERS.has(child.text);
	}
	return namedChildren === 1 && integerSpecial;
}

/**
 * The generic expansion traversal: one full-tree walk that floors the
 * substitution ask for every expansion the bounded-substitution
 * classification (EXT-40) cannot clear, wherever the grammar allows
 * one. Bash expands in every syntactic position it can spell, so
 * expansion PRESENCE must not depend on which positions the extraction
 * walk knows how to read; the position-enumerated substitution checks
 * this traversal replaces missed every position they did not name. The
 * walk visits every node including skip-listed subtrees (a command
 * name, a comment's neighborhood, a heredoc body): comments and quoted
 * heredoc bodies are leaves carrying no expansion children, and an
 * expansion node anywhere else means bash will expand there. A command
 * substitution node is the one candidate for the allowance: its site
 * classifies through classifyBoundedSubstitution, and a proven-bounded
 * site records instead of flooring, while every other expansion kind
 * (parameter, brace, arithmetic, process substitution) floors
 * directly - except the EXT-68 safe class, the integer-valued special
 * parameters, which records nothing. The ANSI-C quoted string is not
 * an expansion kind here: it is an argument shape (bash decodes a
 * fixed escape table inside $'...' and expands nothing else), so the
 * traversal passes it by and the argument extraction reads its
 * decoded bytes. The walk descends past a
 * classified site to keep the kind
 * list complete: a proven-bounded site carries no expansion of its
 * own, so the descent floors nothing, and an unbounded site's nested
 * expansions record their kinds and floor idempotently.
 */
function flagExpansionSites(node: BashSyntaxNode, acc: ScanAccumulator, source: string, containingCommand: string | null = null, containingFeed: string | null = null): void {
	if (node.type === "command_substitution") {
		recordSubstitutionKind(acc, EXPANSION_KIND_NAMES.command_substitution);
		const site = classifyBoundedSubstitution(node, source);
		if (site === null) {
			acc.substitution = true;
			recordTriggerSegment(acc, "substitution", containingCommand ?? containingFeed ?? node.text);
		} else {
			acc.boundedSubstitutions.push({ ...site, feed: node.text });
			acc.boundedSiteStarts.add(node.startIndex);
		}
	} else if (EXPANSION_NODE_TYPES.has(node.type) && !isIntegerSpecialExpansion(node)) {
		acc.substitution = true;
		recordTriggerSegment(acc, "substitution", containingCommand ?? containingFeed ?? node.text);
		const kind = EXPANSION_KIND_NAMES[node.type];
		if (kind !== undefined) recordSubstitutionKind(acc, kind);
	}
	for (let i = 0; i < node.childCount; i++) {
		const child = node.child(i);
		if (!child) continue;
		// The trigger provenance tracks the smallest containing chain element
		// (D2: the command node) and, past any command node, the feeding
		// construct whose text the fed-in display shows (a heredoc body or a
		// here-string value; the grammar's interpolating bodies carry no
		// command ancestor above their expansions).
		const childCommand = node.type === "command" ? node.text : containingCommand;
		const childFeed = node.type === "heredoc_body" ? node.text : node.type === "herestring_redirect" && ARG_NODE_TYPES.has(child.type) ? child.text : containingFeed;
		flagExpansionSites(child, acc, source, childCommand, childFeed);
	}
}

/**
 * The value-side pieces of one variable_assignment: the scalar value's
 * pieces, or an array value's element pieces (the grammar allows an
 * array directly in value position, and each element is one of the
 * argument-shape nodes). The name and `=` siblings are not values.
 */
function assignmentValuePieces(node: BashSyntaxNode): string[] {
	for (let i = 0; i < node.childCount; i++) {
		const child = node.child(i);
		if (!child) continue;
		if (ARG_NODE_TYPES.has(child.type)) return piecesOfNode(child);
		if (child.type === "array") {
			const pieces: string[] = [];
			for (let j = 0; j < child.childCount; j++) {
				const element = child.child(j);
				if (element && ARG_NODE_TYPES.has(element.type)) pieces.push(...piecesOfNode(element));
			}
			return pieces;
		}
	}
	return [];
}

/**
 * The name of one variable_assignment: the grammar folds the plain
 * name, the append operator, and the subscript form under the same
 * variable_name read, either as a direct child or inside a subscript
 * node.
 */
function assignmentName(node: BashSyntaxNode): string | null {
	for (let i = 0; i < node.childCount; i++) {
		const child = node.child(i);
		if (!child) continue;
		if (child.type === "variable_name") return child.text;
		if (child.type === "subscript") {
			for (let j = 0; j < child.childCount; j++) {
				const inner = child.child(j);
				if (inner && inner.type === "variable_name") return inner.text;
			}
		}
	}
	return null;
}

/**
 * The env-var-carried execution-vector floor: an assignment node
 * carrying a deferred-execution variable name flags the vector
 * regardless of the value's shape. Runs in every assignment posture
 * (lone statement-level, command prefix, declaration), before any
 * extraction gating, because the name alone is the ask condition.
 */
function flagDeferredExecutionVector(node: BashSyntaxNode, acc: ScanAccumulator): void {
	if (acc.envVector !== null) return;
	const name = assignmentName(node);
	if (name !== null && isDeferredExecutionVectorName(name)) {
		acc.envVector = name;
		acc.envVectorPosture = "assignment";
		recordTriggerSegment(acc, "envVector", node.text);
	}
}

/**
 * One variable_assignment in walk order: a deferred-execution variable
 * name flags the vector in every posture, and substitution rides the
 * generic expansion traversal (an expansion anywhere in the assignment
 * - value, array element, subscript - asks), so the rest of this
 * handler only extracts. When extraction is on and no substitution
 * fired, the value's path-like pieces push as operands, the prefix-form
 * posture: an assignment riding a command or a declaration command
 * (export/declare/readonly/typeset) carries the environment value the
 * command's child processes see, array elements included. A leading
 * `=` on a piece is the subscript assignment separator the grammar
 * folds into the element word, not part of the value (the scalar path
 * sees the same separator as a sibling node). A lone statement-level
 * assignment extracts nothing (bash only sets the variable), so the
 * caller turns extraction off there while the vector flag still runs.
 */
function scanAssignment(node: BashSyntaxNode, acc: ScanAccumulator, extractOperands: boolean): void {
	flagDeferredExecutionVector(node, acc);
	if (!extractOperands || acc.substitution) return;
	for (const piece of assignmentValuePieces(node)) {
		const value = piece.startsWith("=") ? piece.slice(1) : piece;
		if (isPathLikeBashWord(value)) pushOperand(acc, value, "a variable-assignment value", node.text);
		const eq = value.indexOf("=");
		if (eq > 0) {
			const tail = value.slice(eq + 1);
			if (isPathLikeBashWord(tail)) pushOperand(acc, tail, "a variable-assignment value", node.text);
		}
	}
}

/**
 * Whether a token text carries an executor shape, mirroring the
 * lexical scanner's segment rule over one command node's tokens: an
 * eval or ssh identity anywhere, a shell/su identity followed
 * anywhere later by a -c-carrying flag (su's long --command forms
 * included), or an interpreter identity followed anywhere later by
 * its payload flag. The shell boolean distinguishes the flavors: a
 * shell-flavored payload is shell text whose raw dollars and
 * backticks re-evaluate, while an interpreter payload is code in the
 * interpreter's language and does not join the raw-text bias.
 */
function executorShapeInTokens(tokens: string[]): { any: boolean; shell: boolean } {
	let any = false;
	let shell = false;
	for (let index = 0; index < tokens.length; index++) {
		const identity = bashExecutorTokenIdentity(tokens[index]);
		if (identity === "eval" || identity === "ssh") {
			any = true;
			shell = true;
			continue;
		}
		const shellLike = BASH_EXECUTOR_SHELLS.has(identity) || identity === "su";
		const interpreterFlags = INTERPRETER_PAYLOAD_FLAG_TESTS[identity];
		if (!shellLike && !interpreterFlags) continue;
		let flagged = false;
		for (let next = index + 1; next < tokens.length; next++) {
			if (shellLike && (bashExecutorFlag.test(tokens[next]) || (identity === "su" && bashSuLongCommandFlag.test(tokens[next])))) {
				flagged = true;
				break;
			}
			if (interpreterFlags && interpreterFlags.some((test) => test.test(tokens[next]))) {
				flagged = true;
				break;
			}
		}
		if (flagged) {
			any = true;
			if (shellLike) shell = true;
		}
	}
	return { any, shell };
}

/**
 * Per-argument extraction roles for a sed command (the EXT-34
 * closure). Returns one entry per argument token: whether the token
 * extracts as an operand, plus pieces to push unconditionally (the
 * inline and glued script-file values, which are proven file
 * references by role). Position- and role-based, adapted from GPS's
 * pattern-first walker: the first positional is the edit script (an
 * argument bash never opens), an expression flag consumes its value
 * as script, a script-file flag consumes its value as a real file
 * operand, and once a script exists (from -e/--expression/-f/--file
 * or the first positional) every remaining positional is a file
 * operand. Token texts arrive already shell-processed through
 * processedTextOf, so the glued script-file value pushes its slice
 * without a second unescape (a second pass would halve backslash runs
 * bash keeps). Deviation from GPS, deliberate: GPS consumes a separated
 * `-i`'s next argument as an in-place suffix, but GNU sed's suffix
 * attaches only in glued or =-form, so consuming a separated argument
 * would drop a real file operand, which in this fence is the silent
 * direction (GPS leans on an existence probe this fence does not
 * have), so -i consumes nothing here.
 */
function sedArgRoles(argTokens: ArgumentToken[]): ArgExtractionRole[] {
	const roles: ArgExtractionRole[] = argTokens.map(() => ({ extract: true, extraPieces: [], position: null }));
	let explicitScript = false;
	let scriptPositionalSkipped = false;
	let endOfFlags = false;
	let pending: "script" | "script-file" | null = null;
	for (let i = 0; i < argTokens.length; i++) {
		const text = argTokens[i].text;
		if (pending !== null) {
			roles[i].extract = pending === "script-file";
			if (pending === "script-file") roles[i].position = SED_SCRIPT_FILE_POSITION;
			pending = null;
			continue;
		}
		if (!endOfFlags && text.length > 1 && text.startsWith("-")) {
			if (text === "--") {
				endOfFlags = true;
				roles[i].extract = false;
				continue;
			}
			if (SED_SCRIPT_FLAGS.has(text)) {
				roles[i].extract = false;
				explicitScript = true;
				pending = "script";
				continue;
			}
			if (SED_SCRIPT_FILE_FLAGS.has(text)) {
				roles[i].extract = false;
				explicitScript = true;
				pending = "script-file";
				continue;
			}
			if (SED_INLINE_EXPRESSION.test(text) || SED_INLINE_FILE.test(text)) {
				roles[i].extract = false;
				explicitScript = true;
				if (SED_INLINE_FILE.test(text)) roles[i].extraPieces.push({ text: text.slice("--file=".length), position: SED_SCRIPT_FILE_POSITION });
				continue;
			}
			if (!text.startsWith("--") && text.length > 2) {
				const first2 = text.slice(0, 2);
				if (first2 === "-e") {
					roles[i].extract = false;
					explicitScript = true;
					continue;
				}
				if (first2 === "-f") {
					roles[i].extract = false;
					explicitScript = true;
					roles[i].extraPieces.push({ text: text.slice(2), position: SED_SCRIPT_FILE_POSITION });
					continue;
				}
			}
			roles[i].extract = false;
			continue;
		}
		if (explicitScript) continue;
		if (!scriptPositionalSkipped) {
			roles[i].extract = false;
			scriptPositionalSkipped = true;
			continue;
		}
	}
	return roles;
}

/** The provenance phrase for a grep or rg pattern-file flag value (a real file read). */
const GREP_PATTERN_FILE_POSITION = "a pattern-file flag value";

/**
 * grep's valueless short-flag letters (the GNU grep surface whose
 * letters consume no separate value): the matcher selectors E F G P,
 * the output and behavior flags i v w x c l L n H h o q s b a I Z,
 * the recursion flags r R, and the obsolete u y. The value-carrying
 * letters (e f, plus m A B C d D and the rest) stay unlisted: their
 * values are unmodeled (a max-count, a context spec, an include or
 * exclude list), and a value the table does not model can be a file
 * the tool opens, so those spellings keep the collapse. A cluster is
 * benign only when every letter is benign: a value-carrying letter
 * mid-cluster shifts positional accounting the table does not carry,
 * so -ne collapses (the fail-closed direction; the separated -e form
 * is modeled).
 */
const GREP_VALUELESS_FLAG_LETTERS: ReadonlySet<string> = new Set([
	"E", "F", "G", "P",
	"i", "v", "w", "x", "c", "l", "L", "n", "H", "h", "o", "q", "s", "b", "a", "I", "Z",
	"r", "R", "u", "y",
]);

/**
 * The exact long spellings of the same valueless flags. Long forms
 * outside this exact set (value-carrying flags, =-joined spellings,
 * abbreviations, rg-only spellings) keep the collapse: the table
 * models exact words, and drift degrades to ask. -I, -u, and -y have
 * no long spellings in the GNU surface, so they appear only in the
 * letter set.
 */
const GREP_VALUELESS_LONG_FLAGS: ReadonlySet<string> = new Set([
	"--extended-regexp", "--fixed-strings", "--basic-regexp", "--perl-regexp",
	"--ignore-case", "--invert-match", "--word-regexp", "--line-regexp",
	"--count", "--files-with-matches", "--files-without-match", "--only-matching",
	"--line-number", "--with-filename", "--no-filename", "--quiet", "--silent",
	"--byte-offset", "--text", "--null", "--recursive", "--dereference-recursive",
]);

/** The benign valueless short-cluster test: every letter of the cluster must sit in the valueless letter set (the leading dash is not a letter). */
function isBenignGrepFlagCluster(text: string): boolean {
	for (let i = 1; i < text.length; i++) {
		if (!GREP_VALUELESS_FLAG_LETTERS.has(text[i])) return false;
	}
	return true;
}

/**
 * Argument roles for grep and rg (the EXT-52-1 vocabulary): the first
 * positional (absent -e/--regexp/-f/--file) is the pattern, matched
 * against gated contents and never opened, executed, or re-emitted, so
 * it extracts nothing; every later positional is a file operand and
 * extracts; -e and --regexp values are pattern data and extract
 * nothing; -f and --file values are real file reads and extract with
 * the pattern-file phrase. The valueless widening (EXT-68): a short
 * cluster whose every letter sits in the benign valueless letter set,
 * and any exact long spelling from the benign long set, extracts
 * nothing and keeps positional accounting, so the flagged-grep idiom
 * (grep -n pattern file) stops collapsing the pattern into a path
 * operand. Fail-closed: any other flag spelling (value-carrying,
 * =-joined, abbreviated, rg-only) collapses the whole command to the
 * current extraction (null),
 * because a value this table does not model can be a file the tool
 * opens (the --exclude-from class) and positional roles shift under
 * flag accounting the table does not carry. The set serves rg too:
 * rg's extra valueless spellings stay unlisted and degrade to ask,
 * the fail-closed drift property.
 */
function grepArgRoles(argTokens: ArgumentToken[]): ArgExtractionRole[] | null {
	const roles: ArgExtractionRole[] = argTokens.map(() => ({ extract: true, extraPieces: [], position: null }));
	let patternSeen = false;
	let pending: "pattern" | "file" | null = null;
	let endOfFlags = false;
	for (let i = 0; i < argTokens.length; i++) {
		const text = argTokens[i].text;
		if (pending !== null) {
			roles[i].extract = pending === "file";
			if (pending === "file") roles[i].position = GREP_PATTERN_FILE_POSITION;
			pending = null;
			continue;
		}
		if (!endOfFlags && text.length > 1 && text.startsWith("-")) {
			if (text === "--") {
				endOfFlags = true;
				roles[i].extract = false;
				continue;
			}
			if (text === "-e" || text === "--regexp") {
				roles[i].extract = false;
				patternSeen = true;
				pending = "pattern";
				continue;
			}
			if (text === "-f" || text === "--file") {
				roles[i].extract = false;
				patternSeen = true;
				pending = "file";
				continue;
			}
			if (text.startsWith("--regexp=")) {
				roles[i].extract = false;
				patternSeen = true;
				continue;
			}
			if (text.startsWith("--file=")) {
				roles[i].extract = false;
				patternSeen = true;
				roles[i].extraPieces.push({ text: text.slice("--file=".length), position: GREP_PATTERN_FILE_POSITION });
				continue;
			}
			if (!text.startsWith("--") && text.length > 2) {
				if (text[1] === "e") {
					roles[i].extract = false;
					patternSeen = true;
					continue;
				}
				if (text[1] === "f") {
					roles[i].extract = false;
					patternSeen = true;
					roles[i].extraPieces.push({ text: text.slice(2), position: GREP_PATTERN_FILE_POSITION });
					continue;
				}
			}
			if (!text.startsWith("--")) {
				if (isBenignGrepFlagCluster(text)) {
					roles[i].extract = false;
					continue;
				}
			} else if (GREP_VALUELESS_LONG_FLAGS.has(text)) {
				roles[i].extract = false;
				continue;
			}
			return null;
		}
		if (!patternSeen) {
			roles[i].extract = false;
			patternSeen = true;
		}
	}
	return roles;
}

/** cut's spec-carrying short flags: their values are character specs the tool consumes and never opens. */
const CUT_SPEC_FLAGS: ReadonlySet<string> = new Set(["-d", "-f", "-b", "-c"]);

/** cut's spec-carrying long flags: required-argument forms whose values are character specs. */
const CUT_SPEC_LONG_FLAGS: ReadonlySet<string> = new Set(["--delimiter", "--fields", "--bytes", "--characters"]);

/**
 * The provenance phrase for an awk program-file flag value (a real file
 * read; PI-10).
 */
const AWK_PROGRAM_FILE_POSITION = "an awk program-file flag value";

/**
 * awk's argument roles (PI-10, the ruled awk program class). The ruling
 * follows the sed EXT-34 posture: the program operand and -e/--source
 * values are role-argument data the fence never opens, so the confirmed
 * live false positive (`awk '/^re/ { print }' file` asking on the
 * slash-leading program text) passes. The proof: the program text is
 * interpreter code awk consumes as data; bash never opens it, and the
 * single-quoted spelling carries no bash expansion. The ruled surface:
 *
 * - The first positional that is neither assignment-shaped nor a flag is
 *   the program text (POSIX: absent -e and -f, the first operand is the
 *   program) and extracts nothing.
 * - The -e/--source values in separated, glued, and =-joined spellings
 *   are program text and extract nothing.
 * - An operand matching the identifier-anchored assignment shape
 *   (^[A-Za-z_][A-Za-z_0-9]*=) is assignment data awk itself never
 *   opens, and extracts nothing; a ./-spelled operand keeps its slash
 *   and stays a file operand (gawk's documented escape hatch for a file
 *   literally named var=value).
 * - `--` ends option processing with positional accounting unchanged
 *   (the first positional is still the program when none was given).
 * - Fail-closed drift follows the grep doctrine, not sed's: any flag
 *   spelling outside the modeled set collapses the whole command to the
 *   current extraction (null), because gawk's unmodeled value flags name
 *   real files the tool opens (-i source files, -l extensions, -o
 *   pretty-print output, -W options, the obsolete -mf/-mr) and
 *   positional roles shift under flag accounting the table does not
 *   carry. A cluster is modeled only as single-flag glue (one value-flag
 *   letter followed by its value); any other cluster collapses.
 *
 * The exec guard (the EXT-52 interpreter-code disproof bounded): awk
 * program text can execute (the POSIX-core system() function, the
 * pipe-to-command forms), so the exempted program bytes are probed for
 * an anchored system( call form and the quoted pipe-to-command shapes,
 * and a program carrying one does not earn the exemption: the command
 * reverts to the unmodeled posture, the fail-safe side, which asks
 * when the program or another operand carries path-like bytes. The
 * probe is a
 * lexical test in the raw-dollar-backstop precedent: its false-positive
 * direction is over-ask (a program whose string literal merely mentions
 * system( asks; the remedy is approving interactively or moving the
 * program into a -f file, which stays a file operand and gates), and
 * its false-negative direction is the recorded residual: an indirect
 * system(var) call with the command assembled from -v values or input
 * data passes, the program-semantic indirection corner, symmetrical to
 * sed's documented script-target residual. Program-embedded opens
 * (getline and print redirection targets) pass ungated by the same
 * ruling and stay pinned as the residual class, never silent.
 */
const AWK_EXEC_GUARD_SYSTEM_CALL = /\bsystem\s*\(/;
const AWK_EXEC_GUARD_PIPE_COMMAND = /(?:["']\s*\|&?)|(?:\|\s*&?\s*["'])/;

/** The identifier-anchored operand-assignment shape: var=value with a leading identifier name, the operand awk itself never opens. */
const AWK_ASSIGNMENT_OPERAND = /^[A-Za-z_][A-Za-z_0-9]*=/;;

function awkArgRoles(argTokens: ArgumentToken[]): ArgExtractionRole[] | null {
	const roles: ArgExtractionRole[] = argTokens.map(() => ({ extract: true, extraPieces: [], position: null }));
	let explicitProgram = false;
	let programPositionalSkipped = false;
	let endOfFlags = false;
	let pending: "source" | "program-file" | "assign" | "field" | null = null;
	const programTexts: string[] = [];
	for (let i = 0; i < argTokens.length; i++) {
		const text = argTokens[i].text;
		if (pending !== null) {
			if (pending === "program-file") roles[i].position = AWK_PROGRAM_FILE_POSITION;
			else {
				roles[i].extract = false;
				if (pending === "source") programTexts.push(text);
			}
			pending = null;
			continue;
		}
		if (!endOfFlags && text.length > 1 && text.startsWith("-")) {
			if (text === "--") {
				endOfFlags = true;
				roles[i].extract = false;
				continue;
			}
			if (text === "-e" || text === "--source") {
				roles[i].extract = false;
				explicitProgram = true;
				pending = "source";
				continue;
			}
			if (text === "-f" || text === "--file") {
				roles[i].extract = false;
				explicitProgram = true;
				pending = "program-file";
				continue;
			}
			if (text === "-v" || text === "--assign") {
				roles[i].extract = false;
				pending = "assign";
				continue;
			}
			if (text === "-F" || text === "--field-separator") {
				roles[i].extract = false;
				pending = "field";
				continue;
			}
			if (text.startsWith("--source=")) {
				roles[i].extract = false;
				explicitProgram = true;
				programTexts.push(text.slice("--source=".length));
				continue;
			}
			if (text.startsWith("--file=")) {
				roles[i].extract = false;
				explicitProgram = true;
				roles[i].extraPieces.push({ text: text.slice("--file=".length), position: AWK_PROGRAM_FILE_POSITION });
				continue;
			}
			if (text.startsWith("--assign=") || text.startsWith("--field-separator=")) {
				roles[i].extract = false;
				continue;
			}
			if (!text.startsWith("--") && text.length > 2) {
				const value = text.slice(2);
				switch (text[1]) {
					case "e":
						roles[i].extract = false;
						explicitProgram = true;
						programTexts.push(value);
						continue;
					case "f":
						roles[i].extract = false;
						explicitProgram = true;
						roles[i].extraPieces.push({ text: value, position: AWK_PROGRAM_FILE_POSITION });
						continue;
					case "v":
						roles[i].extract = false;
						continue;
					case "F":
						roles[i].extract = false;
						continue;
				}
			}
			return null;
		}
		if (AWK_ASSIGNMENT_OPERAND.test(text)) {
			roles[i].extract = false;
			continue;
		}
		if (!explicitProgram && !programPositionalSkipped) {
			roles[i].extract = false;
			programPositionalSkipped = true;
			programTexts.push(text);
			continue;
		}
	}
	if (programTexts.some((programText) => AWK_EXEC_GUARD_SYSTEM_CALL.test(programText) || AWK_EXEC_GUARD_PIPE_COMMAND.test(programText))) return null;
	return roles;
}

/**
 * Argument roles for cut (the EXT-52-1 vocabulary): -d/-f/-b/-c values
 * (separated, glued, and =-joined long forms included) are character
 * specs the tool consumes and never opens, so they extract nothing;
 * every positional is a file operand and extracts (cut opens its file
 * arguments). No collapse on unlisted flags: cut's positional role
 * never shifts (every positional opens regardless of flag accounting),
 * so an unlisted flag token keeps the current per-token extraction.
 */
function cutArgRoles(argTokens: ArgumentToken[]): ArgExtractionRole[] {
	const roles: ArgExtractionRole[] = argTokens.map(() => ({ extract: true, extraPieces: [], position: null }));
	let pending = false;
	let endOfFlags = false;
	for (let i = 0; i < argTokens.length; i++) {
		const text = argTokens[i].text;
		if (pending) {
			roles[i].extract = false;
			pending = false;
			continue;
		}
		if (!endOfFlags && text.length > 1 && text.startsWith("-")) {
			if (text === "--") {
				endOfFlags = true;
				roles[i].extract = false;
				continue;
			}
			if (CUT_SPEC_FLAGS.has(text) || CUT_SPEC_LONG_FLAGS.has(text)) {
				roles[i].extract = false;
				pending = true;
				continue;
			}
			if (text.startsWith("--")) {
				for (const longFlag of CUT_SPEC_LONG_FLAGS) {
					if (text.startsWith(`${longFlag}=`)) {
						roles[i].extract = false;
						break;
					}
				}
				continue;
			}
			if (text.length > 2 && CUT_SPEC_FLAGS.has(text.slice(0, 2))) roles[i].extract = false;
			continue;
		}
	}
	return roles;
}

/**
 * Argument roles for tr (the EXT-52-1 vocabulary): tr reads stdin only
 * and never opens an argument, so every positional is a character set
 * that extracts nothing; its flag surface is bare letters and valueless
 * long forms (complement, delete, squeeze, truncate), so flag tokens
 * carry nothing to extract either. The proof is flag-independent: no
 * tr spelling opens or executes an argument, so the table does not
 * collapse on unlisted flags.
 */
function trArgRoles(argTokens: ArgumentToken[]): ArgExtractionRole[] {
	return argTokens.map(() => ({ extract: false, extraPieces: [], position: null }));
}

/**
 * Argument roles for echo (the EXT-52-1 vocabulary, the acceptance
 * driver's data command): every argument is printed bytes, an argument
 * bash never opens and never executes, so the whole table exempts. The
 * proof is flag-independent (echo cannot open or execute any argument
 * under any flag spelling), and the stream seam re-gates the bytes
 * whenever a script consumer or xargs can receive them, so the
 * exemption opens no access path.
 */
function echoArgRoles(argTokens: ArgumentToken[]): ArgExtractionRole[] {
	return argTokens.map(() => ({ extract: false, extraPieces: [], position: null }));
}

/** The tasks CLI verbs the fence family actually uses, the filing idiom's write verbs new and set included; any other verb keeps the current extraction (fail-closed per verb). */
const TASKS_MODELED_VERBS: ReadonlySet<string> = new Set(["log", "report", "edit", "show", "new", "set"]);

/** The tasks CLI flags whose values are data on every modeled verb (printed or stored bytes the CLI never opens: the report digest and section); the base set the positional-collecting verbs keep unchanged, so a data spelling outside it on those verbs stays unlisted and collapses. */
const TASKS_DATA_FLAGS: ReadonlySet<string> = new Set(["--digest", "--section"]);

/** The data flags a single verb admits (new's --name, --status, and --priority values: stored bytes the CLI never opens, task names carrying path-like text by design). The class is per verb on purpose: new is the one modeled verb whose CLI parser dies on an unknown flag before any file open, so its extra data spellings cannot reach the shifted-positional read a positional-collecting verb (report, edit, show, log) offers; the operand and boolean classes stay verb-agnostic because they are shift-safe (an operand value keeps gating under any positional shift, the boolean skips only itself). */
const TASKS_VERB_DATA_FLAGS: Readonly<Record<string, ReadonlySet<string>>> = {
	new: new Set(["--name", "--status", "--priority"]),
};

/** The tasks CLI flags whose values are operands (board roots, the project board pin, and the --id and --generation identity operands the CLI resolves). */
const TASKS_OPERAND_FLAGS: ReadonlySet<string> = new Set(["--dir", "--slug", "--from", "--project", "--id", "--generation"]);

/** The valueless tasks CLI flags that skip only themselves (a boolean-class admission: the token extracts nothing and consumes nothing); an inline = spelling stays unlisted and collapses. */
const TASKS_BOOLEAN_FLAGS: ReadonlySet<string> = new Set(["--force"]);

/** The tasks CLI flag spellings that admit an inline = value, derived from the data and operand sets at module scope so the tables and this pattern cannot drift; the boolean class stays out by design (a --force= spelling stays unlisted and the command collapses to the default extraction). */
const TASKS_INLINE_FLAG_PATTERN = new RegExp(
	`^(--(?:${[...TASKS_DATA_FLAGS, ...TASKS_OPERAND_FLAGS, ...Object.values(TASKS_VERB_DATA_FLAGS).flatMap((flags) => [...flags])].map((flag) => flag.slice(2)).join("|")})=)(.*)$`,
);

/** Whether a tasks verb admits a flag spelling as data: the base set on every modeled verb, plus the per-verb record (new alone today). */
function tasksAdmitsDataFlag(verb: string, flag: string): boolean {
	return TASKS_DATA_FLAGS.has(flag) || (TASKS_VERB_DATA_FLAGS[verb]?.has(flag) ?? false);
}

/**
 * Argument roles for the tasks CLI (the EXT-52-1 vocabulary), verb-
 * keyed: the taskfile positional stays an operand on every modeled
 * verb; log message positionals are data (the board-write idiom the
 * acceptance driver names); report positionals after the taskfile are
 * body file arguments and stay operands; set positionals after the
 * taskfile are Key=Value pairs and are data (Status Reason values
 * carry path-like text the CLI stores verbatim); new carries no
 * positionals (the CLI refuses one) and edit and show carry no
 * message argument, so extra positionals keep extracting (fail-
 * closed). --dir, --slug, and --from values stay operands; --project
 * (the board pin, a project name the CLI resolves structurally and
 * never opens) joins them so a path-like value still gates; --id and
 * --generation are identity operands the same way. --digest and
 * --section values are data on every modeled verb; new's --name,
 * --status, and --priority values are data on new alone: new's CLI
 * parser dies on an unknown flag before any file open, while report,
 * edit, show, and log collect an unknown flag as a positional and
 * keep parsing, so on those verbs a data spelling outside the base
 * set stays unlisted and collapses the command to an ask instead of
 * exempting a path the CLI would read (stored bytes either way; task
 * names carry path-like text by design and the CLI never opens one);
 * --force is a valueless boolean
 * whose token extracts nothing and consumes nothing, its inline =
 * spelling staying unlisted and collapsing. Fail-closed: an unlisted
 * verb collapses the command (null), and an unlisted flag spelling
 * collapses the command (null), because positional roles shift under
 * flag accounting the table does not carry and an unconsumed value
 * would read as a message positional.
 */
function tasksArgRoles(argTokens: ArgumentToken[]): ArgExtractionRole[] | null {
	if (argTokens.length === 0 || !TASKS_MODELED_VERBS.has(argTokens[0].text)) return null;
	const verb = argTokens[0].text;
	const roles: ArgExtractionRole[] = argTokens.map(() => ({ extract: true, extraPieces: [], position: null }));
	let pending: "data" | "operand" | null = null;
	let endOfFlags = false;
	let positionalIndex = 0;
	for (let i = 1; i < argTokens.length; i++) {
		const text = argTokens[i].text;
		if (pending !== null) {
			roles[i].extract = pending === "operand";
			pending = null;
			continue;
		}
		if (!endOfFlags && text.length > 1 && text.startsWith("-")) {
			if (text === "--") {
				endOfFlags = true;
				roles[i].extract = false;
				continue;
			}
			if (tasksAdmitsDataFlag(verb, text)) {
				roles[i].extract = false;
				pending = "data";
				continue;
			}
			if (TASKS_OPERAND_FLAGS.has(text)) {
				roles[i].extract = false;
				pending = "operand";
				continue;
			}
			if (TASKS_BOOLEAN_FLAGS.has(text)) {
				roles[i].extract = false;
				continue;
			}
			if (text.startsWith("--")) {
				const inline = TASKS_INLINE_FLAG_PATTERN.exec(text);
				if (inline === null) return null;
				const flag = inline[1].slice(0, -1);
				const isOperand = TASKS_OPERAND_FLAGS.has(flag);
				if (!isOperand && !tasksAdmitsDataFlag(verb, flag)) return null;
				roles[i].extract = isOperand;
				continue;
			}
			return null;
		}
		if (positionalIndex === 0) {
			positionalIndex = 1;
			continue;
		}
		if (verb === "log" || verb === "set") roles[i].extract = false;
	}
	return roles;
}

/** The git global flags whose value (the spaced next token or the inline =-tail) the subcommand walk steps over; their values still extract through the roles the modeled verbs return. */
const GIT_GLOBAL_VALUE_FLAGS: ReadonlySet<string> = new Set([
	"-C", "--git-dir", "--work-tree", "--namespace", "--exec-path", "-c", "--config-env", "--attr-source",
]);

/** The valueless git global flags that skip only themselves in the subcommand walk; any other pre-subcommand dash token collapses the walk to null. */
const GIT_GLOBAL_FLAGLESS_FLAGS: ReadonlySet<string> = new Set([
	"-p", "--paginate", "--no-pager", "--no-replace-objects", "--bare", "--no-optional-locks",
	"--glob-pathspecs", "--noglob-pathspecs", "--icase-pathspecs", "--literal-pathspecs",
]);

/** The git verbs whose -m/--message values are message data (EXT-60); any other subcommand keeps the current extraction. */
const GIT_MESSAGE_VERBS: ReadonlySet<string> = new Set(["commit", "tag", "merge", "stash"]);

/** The extraction position for a value-taking git flag's glued cluster tail (the fix round): the tail is that flag's value in git, so it gates as the file or object the flag names. */
const GIT_FLAG_VALUE_POSITION = "a git flag value";

/** Valueless single-dash letters per modeled message verb; the parse-options cluster doctrine advances past them, and a spaced optional-value letter binds nothing, matching git. */
const GIT_MESSAGE_VERB_VALUELESS_LETTERS: Record<string, string> = {
	commit: "aeinoqsuvS",
	tag: "asdvnlfe",
	merge: "nqve",
	stash: "pkuaq",
};

/** Optional-value single-dash letters per modeled message verb (commit -u/--untracked-files, -S/--gpg-sign, tag -n/--num): parse-options binds such a letter's GLUED cluster tail as its value, so a multi-letter cluster carrying one collapses to null, while a lone spelling binds nothing and advances. */
const GIT_MESSAGE_VERB_OPTIONAL_LETTERS: Record<string, string> = {
	commit: "uS",
	tag: "n",
	merge: "",
	stash: "",
};

/** Value-taking single-dash letters per modeled message verb; the first one in a cluster consumes the cluster tail as its value, and only m marks that value message data; m with an empty tail also consumes the next argument as message data. A non-m letter with an empty tail consumes nothing further: the model does not consume the next argv for a required value where real git parse-options does, so a following -m carves the token after it as message data (`git commit -F -m ../outside/f` passes); the divergence routes to EXT-66, the git parse lane. */
const GIT_MESSAGE_VERB_VALUE_LETTERS: Record<string, string> = {
	commit: "CcFmt",
	tag: "mFu",
	merge: "msX",
	stash: "m",
};

/**
 * Argument roles for the git family (EXT-60), the confirmed boundary:
 * ambient-repo git subcommands stay outside the fence's path charter,
 * and the one ask class live ambient-git traffic hit was path-like
 * text inside message values, so the modeled message verbs (commit,
 * tag, merge, and stash with its push/save action word) classify
 * their -m/--message values as message data. Everything else keeps
 * today's default extraction: spaced and =-joined -C, --git-dir,
 * --work-tree, and -F values, pathspec positionals, and the =-joined
 * pieces of unlisted long flags all extract and gate, which is the
 * ruled boundary; a value-taking letter's glued cluster tail is that
 * letter's value in git, so the tail extracts as a git flag value
 * (the fix round) and the boundary holds for glued spellings too.
 * The subcommand walk is parse-only and fail-
 * closed: valueless globals skip themselves, listed value-taking
 * globals skip their spaced or inline value, and any other dash-
 * leading token before the subcommand collapses the command to null
 * (today's extraction), so drift degrades to over-ask, never silent-
 * allow. The cluster rule follows git's parse-options semantics
 * letter by letter: valueless letters advance, the first value-taking
 * letter consumes the cluster tail as its value (m with an empty tail
 * also consumes the next argument, as message data), a non-m letter's
 * glued tail extracts as a git flag value while m's tail is message
 * data, and an unlisted letter anywhere collapses the command to
 * null, so `git commit -am 'msg'` carves the message while
 * `git commit -Fm ../outside` keeps the positional a gated pathspec.
 * A non-m letter with an empty tail consumes nothing further: the
 * model does not consume the next argv for a required value where
 * real git parse-options does, so a following -m carves the token
 * after it as message data (`git commit -F -m ../outside/f` passes);
 * the divergence routes to EXT-66, the git parse lane. An
 * optional-value letter (commit
 * -u, -S; tag -n) inside a
 * multi-letter cluster binds its glued tail under parse-options, so
 * such a cluster collapses too: `git commit -um ../outside` keeps the
 * positional a gated pathspec instead of reading as message data.
 * Unmodeled subcommands, including stash actions other than
 * push/save, return null.
 */
function gitArgRoles(argTokens: ArgumentToken[]): ArgExtractionRole[] | null {
	const roles: ArgExtractionRole[] = argTokens.map(() => ({ extract: true, extraPieces: [], position: null }));
	let verb: string | null = null;
	let verbIndex = -1;
	let index = 0;
	while (index < argTokens.length) {
		const text = argTokens[index].text;
		if (!text.startsWith("-")) {
			verb = text;
			verbIndex = index;
			break;
		}
		if (GIT_GLOBAL_FLAGLESS_FLAGS.has(text)) {
			index++;
			continue;
		}
		if (GIT_GLOBAL_VALUE_FLAGS.has(text)) {
			index += 2;
			continue;
		}
		const eq = text.indexOf("=");
		if (eq > 0 && GIT_GLOBAL_VALUE_FLAGS.has(text.slice(0, eq))) {
			index++;
			continue;
		}
		return null;
	}
	if (verb === null || !GIT_MESSAGE_VERBS.has(verb)) return null;
	let scanStart = verbIndex + 1;
	if (verb === "stash") {
		const action = argTokens[scanStart]?.text;
		if (action !== "push" && action !== "save") return null;
		scanStart++;
	}
	const valueless = GIT_MESSAGE_VERB_VALUELESS_LETTERS[verb] ?? "";
	const valueTaking = GIT_MESSAGE_VERB_VALUE_LETTERS[verb] ?? "";
	const optional = GIT_MESSAGE_VERB_OPTIONAL_LETTERS[verb] ?? "";
	let pendingMessage = false;
	for (let i = scanStart; i < argTokens.length; i++) {
		const text = argTokens[i].text;
		if (pendingMessage) {
			roles[i].extract = false;
			pendingMessage = false;
			continue;
		}
		if (!text.startsWith("-")) continue;
		if (text === "--") break;
		if (text.startsWith("--")) {
			if (text === "--message") {
				roles[i].extract = false;
				pendingMessage = true;
			} else if (text.startsWith("--message=")) {
				roles[i].extract = false;
			}
			continue;
		}
		const letters = text.slice(1);
		let clusterTakesNext = false;
		for (let j = 0; j < letters.length; j++) {
			const letter = letters[j];
			if (letters.length > 1 && optional.includes(letter)) return null;
			if (valueless.includes(letter)) continue;
			if (valueTaking.includes(letter)) {
				if (letter === "m") {
					roles[i].extract = false;
					if (letters.slice(j + 1) === "") clusterTakesNext = true;
				} else if (j + 1 < letters.length) {
					roles[i].extract = false;
					roles[i].extraPieces.push({ text: letters.slice(j + 1), position: GIT_FLAG_VALUE_POSITION });
				}
				break;
			}
			return null;
		}
		if (letters.length === 0) return null;
		if (clusterTakesNext) pendingMessage = true;
	}
	return roles;
}

/** The ask detail for a colon-leading git magic-pathspec token, shared by the top-level detector and the stripped-stream walk. */
function gitMagicPathspecAskDetail(word: string): string {
	return `git argument "${word}" is a colon-leading magic pathspec, which can spell the repository root the scan cannot resolve; approve interactively or spell the pathspec explicitly`;
}

/** The ask detail for one find action-flag token, per family: the executor wording names the execution risk, the synthesis wording names the byte-escape synthesis. */
function findActionAskDetail(flag: string, family: FindActionFamily): string {
	if (family === "executor") {
		return `find action flag "${flag}" executes an arbitrary command over the walked tree whose payload the scan cannot see through; approve interactively or drop the flag`;
	}
	return `find action flag "${flag}" processes byte escapes in its format that can synthesize path spellings the operand gate never saw; approve interactively or drop the flag`;
}

/** The duration token a timeout spelling positions before its command: a bare or unit-suffixed number (5, 10s, 0.5m). A bare-integer duration parses as a number node, so the top-level argument stream may not carry it at all. */
const TIMEOUT_DURATION_PATTERN = /^\d+(?:\.\d+)?[smhd]?$/;

/**
 * The colon-leading magic-pathspec ask over one git word stream (the
 * EXT-60 fix round): the walk strips the leading BASH_INTERPOSER_WORDS
 * identities (command, env, nohup, nice, timeout, exec), plus, when
 * bindsLeadingDuration holds, the duration token a timeout identity
 * positions before its command (a stream hung from the timeout
 * identity itself; a payload stream is self-contained, so its nested
 * interposer words and timeout durations strip inside the while
 * walk), and when the stripped spelling reaches the git identity it
 * asks on the first colon-leading token that follows. The strip stops
 * at any word outside that closed vocabulary, assignments and flags
 * included, and an early stop stays uncovered even when execution
 * would reach git: env assignment words (env FOO=bar git add :/
 * passes; the shell-assignment form FOO=bar git add :/ asks because
 * its identity is git there), flag-carrying interposer spellings
 * (timeout -k 5, timeout --preserve-status, nice -n 5), composite
 * durations (timeout 1h30m), cross-token executor payloads (the
 * caller forms one piece stream per executor argument token, so eval
 * git add :/ passes while the quoted single-token form asks), and
 * wrappers outside the vocabulary (watch git add :/ passes; sudo is
 * caught by the superuser danger floor, not this walk). The ask
 * detail names the raw token.
 */
function gitColonMagicPathspecAsk(bindsLeadingDuration: boolean, words: string[]): string | null {
	let index = 0;
	if (bindsLeadingDuration && index < words.length && TIMEOUT_DURATION_PATTERN.test(words[index])) index++;
	while (index < words.length && BASH_INTERPOSER_WORDS.has(bashExecutorTokenIdentity(words[index]))) {
		const interposer = bashExecutorTokenIdentity(words[index]);
		index++;
		if (interposer === "timeout" && index < words.length && TIMEOUT_DURATION_PATTERN.test(words[index])) index++;
	}
	if (index >= words.length || bashExecutorTokenIdentity(words[index]) !== "git") return null;
	for (let i = index + 1; i < words.length; i++) {
		if (words[i].startsWith(":")) return gitMagicPathspecAskDetail(words[i]);
	}
	return null;
}

/**
 * The find action-flag ask over one find word stream (PI-12): the
 * walk strips the leading BASH_INTERPOSER_WORDS identities (command,
 * env, nohup, nice, timeout, exec), plus, when bindsLeadingDuration
 * holds, the duration token a timeout identity positions before its
 * command, and when the stripped spelling reaches the find identity
 * it asks on the first action-flag token that follows. The strip is
 * the EXT-60 git walk's with find in place of git, so the same early
 * stop stays uncovered even when execution would reach find: env
 * assignment words (env FOO=bar find -exec passes), flag-carrying
 * interposer spellings (timeout -k 5, nice -n 5), composite durations
 * (timeout 1h30m), and wrappers outside the vocabulary (watch find
 * passes; sudo is caught by the superuser danger floor, not this
 * walk). Executor-payload piece streams ride through the same walk
 * (PI-18): the handleCommand payload arm passes one re-split payload
 * token's pieces with bindsLeadingDuration false, so the strip is
 * self-contained and a nested interposer plus its duration strip
 * inside the payload too. The mirrored boundary: a payload whose
 * words are separate argument tokens stays uncovered, the same
 * cross-token residual the git floor records.
 */
function findActionFlagAsk(bindsLeadingDuration: boolean, words: string[]): string | null {
	let index = 0;
	if (bindsLeadingDuration && index < words.length && TIMEOUT_DURATION_PATTERN.test(words[index])) index++;
	while (index < words.length && BASH_INTERPOSER_WORDS.has(bashExecutorTokenIdentity(words[index]))) {
		const interposer = bashExecutorTokenIdentity(words[index]);
		index++;
		if (interposer === "timeout" && index < words.length && TIMEOUT_DURATION_PATTERN.test(words[index])) index++;
	}
	if (index >= words.length || bashExecutorTokenIdentity(words[index]) !== "find") return null;
	for (let i = index + 1; i < words.length; i++) {
		const family = findActionFlagFamily(words[i]);
		if (family !== null) return findActionAskDetail(words[i], family);
	}
	return null;
}

/**
 * The per-command argument-role table (EXT-52-1): the sed closure
 * generalized. Returns one role per argument token for a modeled
 * command, or null for an unmodeled command, the fail-closed fallback:
 * null keeps the current all-path-like-text extraction unchanged.
 * Every entry carries its threat-model proof in its own doc comment;
 * the dispatch-level default is the proof for the unmodeled remainder.
 * The git family joins in EXT-60 with the message-verb carve-out and
 * fail-closed walk gitArgRoles documents.
 */
function commandArgRoles(identity: string, argTokens: ArgumentToken[]): ArgExtractionRole[] | null {
	if (identity === "sed") return sedArgRoles(argTokens);
	if (identity === "awk") return awkArgRoles(argTokens);
	if (identity === "grep" || identity === "rg") return grepArgRoles(argTokens);
	if (identity === "cut") return cutArgRoles(argTokens);
	if (identity === "tr") return trArgRoles(argTokens);
	if (identity === "echo") return echoArgRoles(argTokens);
	if (identity === "tasks") return tasksArgRoles(argTokens);
	if (identity === "git") return gitArgRoles(argTokens);
	return null;
}

/**
 * cd/pushd target detection over one command node's piece stream (the
 * command's name piece plus every argument's pieces), ported from the
 * lexical scanner's segment rule: a cd or pushd piece followed by the
 * first non-option piece pushes that target as an operand (bare and
 * symlinked names route through the verdict core); a lone `-` names
 * OLDPWD and an exhausted stream names home or the directory stack,
 * both shell state the walk cannot resolve, so the call asks.
 */
function detectCdTarget(pieces: string[], acc: ScanAccumulator, segment: string): void {
	for (let index = 0; index < pieces.length; index++) {
		const piece = pieces[index];
		if (piece !== "cd" && piece !== "pushd") continue;
		let resolved = false;
		for (let next = index + 1; next < pieces.length; next++) {
			const target = pieces[next];
			if (target === "cd" || target === "pushd") break;
			if (target === "-") {
				if (acc.cdAsk === null) {
					acc.cdAsk = cdOldpwdAskDetail;
					recordTriggerSegment(acc, "cd", segment);
				}
				resolved = true;
				break;
			}
			if (target.startsWith("-")) continue;
			pushOperand(acc, target, "the cd/pushd target", segment);
			resolved = true;
			break;
		}
		if (!resolved && acc.cdAsk === null) {
			acc.cdAsk = cdUnresolvableAskDetail;
			recordTriggerSegment(acc, "cd", segment);
		}
	}
}

/**
 * The structured walk of one command node: identity reads, executor
 * and wrapper shapes, then operand extraction (argument pieces with
 * per-piece assignment RHS, prefix assignment values, cd targets).
 * Substitution needs no handling here: the generic expansion traversal
 * has already flagged any expansion anywhere in the tree, including
 * this command's name, arguments, and assignment prefixes, and the
 * extraction phases stay gated on it. The extraction phases run only
 * when no substitution fired, matching the lexical scanner's early
 * return: expansion results are invisible to the walk, so extracted
 * operands would be guesses. The vector flag runs before that gate in
 * every posture (assignment name, env spelling), because the ask
 * condition is the name, not the value. The stdin-script seam state
 * joins the command's own identity with the pipeline-level seam the
 * walk passes in (seamFeeds): a here-string attached to this command
 * feeds a script consumer elsewhere in the pipeline, so its value is
 * script text wherever it actually lands, and extracts with the
 * raw-dollar backstop exactly as an own-identity value does.
 */
function handleCommand(node: BashSyntaxNode, acc: ScanAccumulator, source: string, seamFeeds: string | null = null, pipeConsumer: string | null = null): void {
	const nameText = commandNameText(node);
	const identity = bashExecutorTokenIdentity(nameText);
	const argTokens: ArgumentToken[] = [];
	const assignments: BashSyntaxNode[] = [];
	const herestrings: BashSyntaxNode[] = [];
	const seamIdentity = seamFeeds ?? commandCarriesStdinScriptIdentity(node);
	for (let i = 0; i < node.childCount; i++) {
		const child = node.child(i);
		if (!child) continue;
		if (child.type === "variable_assignment") {
			assignments.push(child);
		} else if (ARG_NODE_TYPES.has(child.type)) {
			const previous = argTokens[argTokens.length - 1];
			if (previous && joinWordsAcrossContinuation(previous.node, child, source)) {
				previous.text += processedTextOf(child);
				previous.pieces = [previous.pieces.join("") + piecesOfNode(child).join("")];
			} else {
				argTokens.push(makeArgumentToken(child));
			}
		} else if (child.type === "file_redirect") {
			handleFileRedirect(child, acc);
		} else if (child.type === "herestring_redirect") {
			if (seamIdentity !== null) herestrings.push(child);
			else walkNode(child, acc, source);
		} else {
			walkNode(child, acc, source);
		}
	}
	const tokenTexts = [nameText, ...argTokens.map((token) => token.text)];

	// The danger trigger read (EXT-52-2) runs before the substitution
	// gate: the classes accumulate beside executor and envVector so a
	// danger word behind the substitution, bail, or envVector floor names
	// its class in that floor's ask reason, and shell-flavored payload
	// texts collect for the bounded danger re-parse on every branch.
	accumulateNodeDanger(node, acc, acc.dangerPayloadTexts);

	// The pipe-fed seam contract publishes before the substitution gate:
	// the publication is data for the scan consumer, not extraction, so
	// the feed text lands even when the call already floors to the
	// substitution ask (the published text is what lets a consumer name
	// a danger class behind that floor without re-running the seam
	// analysis).
	if (pipeConsumer !== null && argTokens.length > 0) {
		acc.seamFeeds.push({
			consumer: pipeConsumer,
			text: seamFeedText(argTokens.map((token) => token.node.text).join(" ")),
			source: "pipe-fed argument text",
		});
	}

	for (const assignment of assignments) scanAssignment(assignment, acc, false);

	if (identity === "env") {
		for (const token of argTokens) {
			const eq = token.text.indexOf("=");
			const name = eq > 0 ? token.text.slice(0, eq) : null;
			if (name !== null && isDeferredExecutionVectorName(name)) {
				if (acc.envVector === null) {
					acc.envVector = name;
					acc.envVectorPosture = "env spelling";
					recordTriggerSegment(acc, "envVector", node.text);
				}
				break;
			}
		}
	}

	// Executor detection is position-independent over the command's
	// full token stream, the same look the interposed check uses: an
	// eval/ssh identity, a shell/su identity followed by a -c or su
	// long --command flag, or an interpreter identity followed by its
	// payload flag anywhere in the stream sets the executor flag, so a
	// payload under a non-vocabulary prefix (sudo bash -c, watch bash
	// -c, exec sh -c, env python3 -c) re-splits and gates exactly as
	// the bare spelling does. The shell flavor rides separately: only
	// a shell-flavored payload is shell text whose raw dollars join
	// the substitution bias.
	const executorShape = executorShapeInTokens(tokenTexts);
	if (executorShape.any) acc.executor = true;
	if (executorShape.shell) acc.executorShellText = true;

	for (let index = 0; index < tokenTexts.length; index++) {
		if (!BASH_INTERPOSER_WORDS.has(bashExecutorTokenIdentity(tokenTexts[index]))) continue;
		if (executorShapeInTokens(tokenTexts.slice(index + 1)).any) {
			if (acc.interposed === null) {
				acc.interposed = tokenTexts[index];
				recordTriggerSegment(acc, "interposed", node.text);
			}
			break;
		}
	}

	// The command-attached here-string seam consume runs before the
	// substitution gate (EXT-52-2, the publication-asymmetry amendment):
	// the feed publication is data for the scan consumer, so it lands
	// even when the call already floors to the substitution ask, exactly
	// mirroring the pipe-fed placement above; consumeStdinScriptText
	// itself short-circuits extraction behind an already-flagged
	// substitution, so the verdict is unchanged and only the published
	// feed becomes visible to the danger re-parse.
	for (const herestring of herestrings) {
		for (let i = 0; i < herestring.childCount; i++) {
			const value = herestring.child(i);
			if (value && ARG_NODE_TYPES.has(value.type)) {
				consumeStdinScriptText(value.text, acc, seamSourcePosition("here-string value", seamIdentity), seamIdentity, "here-string value");
			}
		}
	}

	if (acc.substitution) return;

	if (acc.executor) {
		for (const token of argTokens) token.pieces = executorPayloadPieces(token.node.text);
	}
	const interpreterLabels = interpreterPayloadLabels(tokenTexts);
	const executorLabel = acc.executor && interpreterLabels.size === 0 ? executorPayloadLabel(tokenTexts) : null;

	const cdPieces = [nameText, ...argTokens.flatMap((token) => token.pieces)];
	detectCdTarget(cdPieces, acc, node.text);

	const roles = commandArgRoles(identity, argTokens);
	// The git magic-pathspec ask (EXT-60) runs family-wide and data-
	// role-aware over the top-level git identity, and rides the same
	// ask over interposer-stripped and executor-payload word streams
	// whose stripped spelling reaches git (the fix round): a
	// colon-leading argument can spell the repository root, which the
	// scan cannot resolve, so it asks whether or not the verb is
	// modeled, while a modeled message value beginning with a colon
	// stays data and skips at the top level; the stripped and payload
	// streams carry no modeled data roles and ask on every
	// colon-leading token. The strip consumes only
	// command/env/nohup/nice/timeout/exec words plus the duration
	// token a timeout identity positions and stops at any other word,
	// assignments and flags included, so the uncovered residual is an
	// early stop even when execution would reach git: env assignment
	// words (env FOO=bar git add :/ passes; the shell-assignment form
	// FOO=bar git add :/ asks), flag-carrying interposer spellings
	// (timeout -k 5, timeout --preserve-status, nice -n 5), composite
	// durations (timeout 1h30m), cross-token executor payloads (eval
	// git add :/ passes; the quoted single-token form asks), and
	// wrappers outside the vocabulary (watch git add :/ passes; sudo
	// is caught by the superuser danger floor, not this ask).
	if (acc.gitMagicPathspecAsk === null) {
		if (identity === "git") {
			for (let i = 0; i < argTokens.length; i++) {
				if (!argTokens[i].text.startsWith(":")) continue;
				if (roles !== null && !roles[i].extract) continue;
				acc.gitMagicPathspecAsk = gitMagicPathspecAskDetail(argTokens[i].text);
				recordTriggerSegment(acc, "gitMagicPathspec", node.text);
				break;
			}
		} else if (BASH_INTERPOSER_WORDS.has(identity)) {
			const ask = gitColonMagicPathspecAsk(identity === "timeout", argTokens.map((token) => token.text));
			if (ask !== null) {
				acc.gitMagicPathspecAsk = ask;
				recordTriggerSegment(acc, "gitMagicPathspec", node.text);
			}
		}
		if (acc.executor && acc.gitMagicPathspecAsk === null) {
			for (const token of argTokens) {
				const ask = gitColonMagicPathspecAsk(false, token.pieces);
				if (ask !== null) {
					acc.gitMagicPathspecAsk = ask;
					recordTriggerSegment(acc, "gitMagicPathspec", node.text);
					break;
				}
			}
		}
	}
	// The find action-flag ask (PI-12) runs family-wide over the
	// top-level find identity: an -exec spelling executes an arbitrary
	// command over the walked tree whose payload the scan cannot see
	// through, and a -printf spelling processes byte escapes that can
	// synthesize path spellings the operand gate never saw, so both ask
	// whether or not any operand gates. The list consulted is
	// FIND_DISQUALIFYING_ARG_PREFIXES, the single source the bounded
	// classification consults too, so no separate find vocabulary can
	// drift. The allowed families are prefix-disjoint from every list
	// entry (-print, -print0, -fprint, -fprint0, -fls, -delete), the
	// pinned boundary that keeps their pass. At executor shapes the
	// third arm below mirrors the EXT-60 git payload arm (PI-18): each
	// re-split payload token's piece stream consults the same walk with
	// bindsLeadingDuration false, so a find spelling riding inside a
	// bash -c or eval payload asks on its first action flag and the
	// trigger segment names the wrapping command node. The mirrored
	// boundary: a payload whose words are separate argument tokens
	// (bash -c find inside -exec rm {} \;) keeps its pass, the same
	// cross-token residual git's floor records.
	if (acc.findActionAsk === null) {
		if (identity === "find") {
			for (let i = 0; i < argTokens.length; i++) {
				const family = findActionFlagFamily(argTokens[i].text);
				if (family === null) continue;
				acc.findActionAsk = findActionAskDetail(argTokens[i].text, family);
				recordTriggerSegment(acc, "findAction", node.text);
				break;
			}
		} else if (BASH_INTERPOSER_WORDS.has(identity)) {
			const ask = findActionFlagAsk(identity === "timeout", argTokens.map((token) => token.text));
			if (ask !== null) {
				acc.findActionAsk = ask;
				recordTriggerSegment(acc, "findAction", node.text);
			}
		}
		if (acc.executor && acc.findActionAsk === null) {
			for (const token of argTokens) {
				const ask = findActionFlagAsk(false, token.pieces);
				if (ask !== null) {
					acc.findActionAsk = ask;
					recordTriggerSegment(acc, "findAction", node.text);
					break;
				}
			}
		}
	}
	for (let i = 0; i < argTokens.length; i++) {
		if (roles && !roles[i].extract) {
			for (const extra of roles[i].extraPieces) pushOperand(acc, extra.text, extra.position, node.text);
			continue;
		}
		const position =
			(roles !== null && roles[i].position !== null ? roles[i].position : null)
			?? (interpreterLabels.has(i) ? interpreterLabels.get(i) : null)
			?? executorLabel
			?? ARGUMENT_POSITION;
		for (const piece of argTokens[i].pieces) {
			if (isPathLikeBashWord(piece)) pushOperand(acc, piece, position, node.text);
			const eq = piece.indexOf("=");
			if (eq > 0) {
				const value = piece.slice(eq + 1);
				if (isPathLikeBashWord(value)) pushOperand(acc, value, position, node.text);
			}
		}
	}
	for (const assignment of assignments) scanAssignment(assignment, acc, true);

	// The pipe-fed seam gate runs after the role table: a modeled data
	// position exempts the ordinary extraction, but the same argument
	// bytes gate here as seam-feed words whenever a downstream stage can
	// receive them, the same word read the heredoc seam uses.
	if (pipeConsumer !== null) {
		const pipePosition = seamSourcePosition("pipe-fed argument text", pipeConsumer);
		for (const token of argTokens) pushStdinScriptPieces(token.node.text, acc, pipePosition, token.node.text);
	}
}

/**
 * One file_redirect: the syntax proves its destination names a file,
 * so a literal destination extracts wherever it sits (a segment-head
 * one would otherwise read as the executable) regardless of
 * path-likedness, whole, as the one shell word bash hands to exec, not
 * split into prose pieces. An fd-duplication destination (`2>&1`, a
 * bare number) and the fd-close spellings (`2>&-`) carry no path and
 * extract nothing; any other destination shape the table does not
 * model biases to substitution, while an ERROR child stays with the
 * parse-health bail the whole tree already carries. Expansion
 * destinations (process or command substitution, a parameter) are
 * unmodeled shapes here and already ask through the generic traversal,
 * except a command substitution the EXT-40 classification proven-
 * bounded: its result is the site's bounded output, so the destination
 * keeps the allowance and extracts nothing (the result is invisible to
 * the walk). Destinations hung under a heredoc_redirect reach here
 * through the generic descent, the GPS quirk correction.
 */
function handleFileRedirect(node: BashSyntaxNode, acc: ScanAccumulator): void {
	for (let i = 0; i < node.childCount; i++) {
		const child = node.child(i);
		if (!child) continue;
		if (child.type === "file_descriptor" || REDIRECT_OPERATOR_TYPES.has(child.type)) continue;
		if (child.type === "ERROR") continue;
		if (child.type === "number") continue;
		if (!ARG_NODE_TYPES.has(child.type)) {
			if (acc.boundedSiteStarts.has(child.startIndex)) continue;
			acc.substitution = true;
			recordSubstitutionKind(acc, UNMODELED_REDIRECT_KIND);
			recordTriggerSegment(acc, "substitution", node.text);
			continue;
		}
		pushOperand(acc, processedTextOf(child), "a redirect destination", node.text);
	}
}

/**
 * The structured walk of one pipeline node: stages feed each other in
 * order, so a here-string attached to any stage puts value-derived
 * bytes on every later stage's stdin, and a script consumer anywhere
 * in the pipeline executes those bytes as its stdin script (review
 * 29: `cat <<< 'open("/etc/passwd")' | python3` passed while the
 * per-command seam check saw only cat's data posture). The pipeline
 * pre-scans its stages with the position-independent stream looks
 * (streamFindCarrier over commandCarriesHerestring and
 * commandCarriesStdinScriptIdentityGuarded, the identity look reading
 * the consumer's name off the found command): a
 * here-string on any stage plus a script identity on any stage
 * makes every here-string under the pipeline ride the seam, so the
 * value extracts as script pieces with the raw-dollar backstop
 * wherever it actually lands, and the ask reasons name the pipeline's
 * script consumer. A pipeline carrying no here-string
 * walks exactly as the generic descent did, and a heredoc never
 * appears inside a pipeline stage (the grammar hangs heredocs under
 * redirected_statement), so heredoc postures are unaffected here.
 */
function handlePipeline(node: BashSyntaxNode, acc: ScanAccumulator, source: string, seamFeeds: string | null, pipeConsumer: string | null = null): void {
	let herestringSeen = false;
	let consumerIdentity: string | null = null;
	for (let i = 0; i < node.childCount; i++) {
		const stage = node.child(i);
		if (!stage) continue;
		if (streamFindCarrier(stage, commandCarriesHerestring) !== null) herestringSeen = true;
		if (consumerIdentity === null) {
			const bearer = streamFindCarrier(stage, commandCarriesStdinScriptIdentityGuarded);
			if (bearer !== null) consumerIdentity = commandCarriesStdinScriptIdentity(bearer);
		}
	}
	const pipelineSeam = seamFeeds ?? (herestringSeen && consumerIdentity !== null ? consumerIdentity : null);
	// The pipe-fed seam: each stage's argument bytes feed the nearest
	// downstream stage carrying a consumer identity (a stdin-script
	// identity or xargs, compound bearers descended), or the consumer the
	// enclosing walk piped in when the pipeline ends without one, so
	// upstream argument text gates wherever a downstream stage can
	// execute or argv-build it. A consumer stage's own arguments feed
	// only consumers after it, never itself.
	const feedConsumers: (string | null)[] = new Array(node.childCount).fill(null);
	let downstreamConsumer = pipeConsumer;
	for (let i = node.childCount - 1; i >= 0; i--) {
		feedConsumers[i] = downstreamConsumer;
		const stage = node.child(i);
		if (!stage) continue;
		const bearer = streamFindCarrier(stage, commandCarriesStdinScriptIdentityGuarded);
		if (bearer !== null) downstreamConsumer = commandCarriesStdinScriptIdentity(bearer);
	}
	for (let i = 0; i < node.childCount; i++) {
		const stage = node.child(i);
		if (!stage) continue;
		if (stage.type === "command") handleCommand(stage, acc, source, pipelineSeam, feedConsumers[i]);
		else walkNode(stage, acc, source, pipelineSeam, feedConsumers[i]);
	}
}

/**
 * The stdin-script identity one command node's token stream carries,
 * or null when none: the shell family, su, ssh, eval, or an
 * interpreter identity anywhere among the name and argument tokens (a
 * quoted or path-qualified spelling strips to its identity first),
 * the same position-independent posture executor detection uses. The
 * first identity found is the seam's activating consumer, the name the
 * ask reasons carry. exec is argument-sensitive: it counts only when
 * no argument names a program (every non-flag, non-interposer argument
 * would be the program exec replaces the process with), so `exec <<
 * EOF` with a trailing shell activates the seam while `exec ls << EOF`
 * keeps the heredoc as data. A statement that merely mentions a shell
 * word among its arguments therefore over-asks (fail-safe), the
 * disclosed tradeoff of the position-independent posture.
 */
function commandCarriesStdinScriptIdentity(command: BashSyntaxNode): string | null {
	const tokens = [commandNameText(command)];
	for (let i = 0; i < command.childCount; i++) {
		const child = command.child(i);
		if (child && ARG_NODE_TYPES.has(child.type)) tokens.push(processedTextOf(child));
	}
	let execSeen = false;
	for (const token of tokens) {
		const identity = bashExecutorTokenIdentity(token);
		if (STDIN_SCRIPT_IDENTITIES.has(identity)) return identity;
		if (identity === "exec") execSeen = true;
		if (BASH_INTERPOSER_WORDS.has(identity) || token.startsWith("-")) continue;
		if (execSeen) return null;
	}
	return execSeen ? "exec" : null;
}

/**
 * Whether one stream node attaches a here-string redirect. The
 * child-type loop stays total over node types on purpose: command
 * attachment is the only spelling the vendored grammar emits today (a
 * here-string beside a compound parses as ERROR plus a file_redirect,
 * live-confirmed), a redirected_statement-level attachment is declared
 * in node-types but not emitted, and the predicate must still see the
 * declared shape the day a grammar upgrade starts producing it so the
 * pipeline seam arms for the redirected_statement branch that consumes
 * it; guarding the loop to commands would silence that detection.
 */
function commandCarriesHerestring(node: BashSyntaxNode): boolean {
	for (let i = 0; i < node.childCount; i++) {
		const child = node.child(i);
		if (child && child.type === "herestring_redirect") return true;
	}
	return false;
}

function commandCarriesStdinScriptIdentityGuarded(node: BashSyntaxNode): boolean {
	return node.type === "command" && commandCarriesStdinScriptIdentity(node) !== null;
}

/**
 * The first stream node (a pipeline stage, compound heads included)
 * whose subtree carries the predicate, or null when none: the shared
 * descent behind the pipeline seam's two position-independent looks, a
 * here-string attachment and a stdin-script identity. The identity
 * look reads the consumer's name off the found command node.
 */
function streamFindCarrier(node: BashSyntaxNode, carries: (node: BashSyntaxNode) => boolean): BashSyntaxNode | null {
	if (carries(node)) return node;
	for (let i = 0; i < node.childCount; i++) {
		const child = node.child(i);
		if (child) {
			const found = streamFindCarrier(child, carries);
			if (found !== null) return found;
		}
	}
	return null;
}

/**
 * The compound statement containers a redirected statement's body can
 * spell: descending into one from the direct consultation flips the
 * visit to every-statement-head mode, because the compound's stdin is
 * the statement's redirect input and its inner stream delivers that
 * input from its head.
 */
const COMPOUND_BEARER_TYPES: ReadonlySet<string> = new Set([
	"subshell",
	"compound_statement",
	"list",
]);

/**
 * The stdin-script identity a redirected statement's stdin feeds, or
 * null when none: any command in the statement (compound and grouped
 * heads included, wrappers and their arguments looked through)
 * carrying a stdin-script identity, or the pipeline rule naming one.
 * The direct pipeline rule reads a pipeline child's LAST stage because
 * a statement's stdin feeds the redirect-bearing stage (`cat x | bash
 * << EOF` runs bash on the body, `bash | cat << EOF` feeds the body
 * to cat as data). A compound bearer inverts that rule: the grammar
 * hangs the redirect beside a subshell or brace group
 * (redirected_statement with a compound body), the compound's stdin
 * is the body, and its inner
 * pipeline delivers the body to its FIRST stage, whose output feeds
 * the later stages. Descending into a compound bearer therefore
 * flips the consultation to every statement-head inside it,
 * recursively through nesting and through AND-lists, and to every
 * stage of any pipeline inside (`(python3 | cat) << 'EOF'` executes
 * the body in python3, the review 32 finding; the direct read alone
 * consulted only cat). Sequential statements after the body's first
 * consumer over-ask under the flip (they never see the body), the
 * same disclosed tradeoff as the mention over-ask. A pipeline hanging
 * INSIDE a heredoc_redirect is the opposite posture: every stage
 * after the heredoc-bearing one receives bytes derived from the body
 * (the bearing stage forwards or transforms it), so the embedded walk
 * consults EVERY stage of the hung pipeline, and any script-consumer
 * stage means the body executes there (`cat << EOF | python3 | cat`
 * runs the body in python3, the review 29 finding). The grammar
 * nests the hung continuation as a pipeline inside a pipeline, and
 * the walk descends both levels stage by stage. Activation is the
 * position-independent posture (review 25 DC-1, advisor memo 27
 * condition 1): the seam no longer depends on which command name the
 * statement head names, so sudo, doas, and every other non-vocabulary
 * prefix before a shell gates the body.
 */
function statementActivatesStdinScriptSeam(node: BashSyntaxNode, heredocRedirects: BashSyntaxNode[]): string | null {
	let found: string | null = null;
	const visit = (current: BashSyntaxNode, embedded: boolean): void => {
		if (found !== null) return;
		if (current.type === "command") {
			const identity = commandCarriesStdinScriptIdentity(current);
			if (identity !== null) found = identity;
			return;
		}
		if (current.type === "pipeline") {
			if (embedded) {
				for (let i = 0; i < current.childCount; i++) {
					const stage = current.child(i);
					if (stage) visit(stage, true);
				}
			} else {
				const last = current.child(current.childCount - 1);
				if (last) visit(last, COMPOUND_BEARER_TYPES.has(last.type));
			}
			return;
		}
		for (let i = 0; i < current.childCount; i++) {
			const child = current.child(i);
			if (child && child.type !== "heredoc_redirect") {
				visit(child, embedded || COMPOUND_BEARER_TYPES.has(child.type));
			}
		}
	};
	visit(node, false);
	if (found !== null) return found;
	for (const redirect of heredocRedirects) {
		for (let i = 0; i < redirect.childCount && found === null; i++) {
			const child = redirect.child(i);
			if (child) visit(child, true);
		}
	}
	return found;
}

/**
 * One redirected_statement: the grammar hangs the command (or the
 * compound bearer), the attached redirect operators, and the heredoc
 * under this wrapper, so this handler walks every child in grammar
 * order (the file_redirect targets still extract per the GPS quirk
 * correction) and adds the stdin-script seam: when the statement's
 * command stream feeds a script consumer (statementActivatesStdinScriptSeam:
 * any stdin-script identity in the stream, the statement pipeline's
 * last stage owning the statement's stdin, every statement-head
 * inside a compound bearer because the compound's stdin is the body,
 * every stage of a heredoc-embedded continuation pipeline consulted
 * because each receives body-derived bytes), every heredoc body under
 * the statement is that consumer's script text and its path-like
 * words extract as operands, exactly as executor payload words do,
 * and a body whose raw text carries a $ or backtick biases to
 * substitution (the executor corner's backstop: a quoted delimiter
 * makes the body literal to the grammar while the child shell still
 * expands it). Heredoc bodies gate on the statement's own seam only:
 * the heredoc replaces the statement's stdin, so pipeline-fed bytes
 * never reach it and an upstream seam never makes one script text.
 * A here-string attached at the redirected-statement level joins the
 * same vocabulary under the statement seam OR the pipeline seam the
 * walk passes in (seamFeeds): the value is script text wherever a
 * consumer executes it, and the compound-wrapped spellings that
 * forward it downstream are exactly the pipeline-seam case. The
 * vendored grammar currently errors on every compound-attached
 * here-string spelling (ERROR plus a file_redirect over the value,
 * which bails fail-safe), so the branch is drift defense for the
 * attachment the node-types declare; a data consumer's redirect
 * payloads contribute nothing (they are data), and an interpolating
 * payload under substitution stays behind the substitution ask with
 * operands empty.
 */
function handleRedirectedStatement(node: BashSyntaxNode, acc: ScanAccumulator, source: string, seamFeeds: string | null = null, pipeConsumer: string | null = null): void {
	const heredocRedirects: BashSyntaxNode[] = [];
	const herestringRedirects: BashSyntaxNode[] = [];
	for (let i = 0; i < node.childCount; i++) {
		const child = node.child(i);
		if (!child) continue;
		if (child.type === "heredoc_redirect") {
			heredocRedirects.push(child);
			continue;
		}
		if (child.type === "herestring_redirect") {
			herestringRedirects.push(child);
			continue;
		}
		walkNode(child, acc, source, seamFeeds, pipeConsumer);
	}
	const statementSeam = statementActivatesStdinScriptSeam(node, heredocRedirects);
	if (statementSeam !== null) {
		for (const redirect of heredocRedirects) {
			for (let i = 0; i < redirect.childCount; i++) {
				const child = redirect.child(i);
				if (!child) continue;
				if (child.type === "heredoc_body") {
					consumeStdinScriptText(child.text, acc, seamSourcePosition("heredoc body", statementSeam), statementSeam, "heredoc body");
				} else {
					walkNode(child, acc, source, null, pipeConsumer);
				}
			}
		}
	} else {
		for (const redirect of heredocRedirects) {
			for (let i = 0; i < redirect.childCount; i++) {
				const child = redirect.child(i);
				if (!child) continue;
				if (child.type === "heredoc_body") {
					// The compound-wrapped forwarding gap (EXT-52-2, the
					// amendment bundle): a statement whose body stays data
					// under its own seam can still sit inside a compound
					// stage piped to a downstream consumer, and the body
					// bytes reach that consumer - so a piped-in consumer
					// consumes the body exactly as the pipe-fed gate
					// consumes argument bytes; without a downstream
					// consumer the body stays data.
					if (pipeConsumer !== null) {
						consumeStdinScriptText(child.text, acc, seamSourcePosition("heredoc body", pipeConsumer), pipeConsumer, "heredoc body");
					}
				} else {
					walkNode(child, acc, source, null, pipeConsumer);
				}
			}
		}
	}
	if (statementSeam !== null || seamFeeds !== null) {
		const origin = statementSeam ?? seamFeeds;
		for (const redirect of herestringRedirects) {
			for (let i = 0; i < redirect.childCount; i++) {
				const value = redirect.child(i);
				if (value && ARG_NODE_TYPES.has(value.type)) {
					consumeStdinScriptText(value.text, acc, seamSourcePosition("here-string value", origin), origin, "here-string value");
				}
			}
		}
	} else {
		for (const redirect of herestringRedirects) walkNode(redirect, acc, source, null, pipeConsumer);
	}
}

function walkNode(node: BashSyntaxNode, acc: ScanAccumulator, source: string, seamFeeds: string | null = null, pipeConsumer: string | null = null): void {
	if (SKIP_SUBTREE_TYPES.has(node.type)) return;
	if (node.type === "heredoc_body") return;
	if (node.type === "redirected_statement") {
		handleRedirectedStatement(node, acc, source, seamFeeds, pipeConsumer);
		return;
	}
	if (node.type === "file_redirect") {
		handleFileRedirect(node, acc);
		return;
	}
	if (node.type === "command") {
		handleCommand(node, acc, source, seamFeeds, pipeConsumer);
		return;
	}
	if (node.type === "pipeline") {
		handlePipeline(node, acc, source, seamFeeds, pipeConsumer);
		return;
	}
	if (node.type === "variable_assignment") {
		scanAssignment(node, acc, false);
		return;
	}
	if (node.type === "declaration_command") {
		for (let i = 0; i < node.childCount; i++) {
			const child = node.child(i);
			if (child && child.type === "variable_assignment") scanAssignment(child, acc, true);
		}
		return;
	}
	if (EXPANSION_NODE_TYPES.has(node.type)) {
		return;
	}
	if (ARG_NODE_TYPES.has(node.type)) {
		for (const piece of piecesOfNode(node)) {
			if (isPathLikeBashWord(piece)) pushOperand(acc, piece, ARGUMENT_POSITION, node.text);
		}
		return;
	}
	for (let i = 0; i < node.childCount; i++) {
		const child = node.child(i);
		if (child) walkNode(child, acc, source, seamFeeds, pipeConsumer);
	}
}

/**
 * Re-join the words bash glues across a backslash-newline
 * continuation: bash removes the pair from the input stream and then
 * splits the remainder on whitespace, so two adjacent word nodes are
 * one exec-time word only when the source span between them is exactly
 * the pair. Whitespace after the newline (an indented continuation) or
 * before the backslash leaves two words, and a `\r` spelling is not
 * the pair (bash escapes the carriage return and the newline still
 * separates), so each shape stays split and gates on its own text.
 * Known simplification, deliberate: with two consecutive continuations
 * only the first pair joins (the merged token keeps the first node's
 * endIndex for the next gap check); every traced shape lands
 * verdict-equivalent or over-ask.
 */
function joinWordsAcrossContinuation(
	previous: BashSyntaxNode,
	current: BashSyntaxNode,
	source: string,
): boolean {
	if (previous.type !== "word" || current.type !== "word") return false;
	return source.slice(previous.endIndex, current.startIndex) === "\\\n";
}

/**
 * The full walk of one parsed tree: the expansion-site traversal
 * (unbounded floors plus the EXT-40 bounded classification), then the
 * structured extraction walk. runBashScan assembles the verdict from
 * the accumulator; the bounded-substitution classification reuses this
 * same walk per substitution site, so the inner command gates through
 * the identical machinery the outer command does.
 */
function walkTree(rootNode: BashSyntaxNode, source: string): ScanAccumulator {
	const acc: ScanAccumulator = {
		substitution: false,
		executor: false,
		executorShellText: false,
		interposed: null,
		bail: rootNode.hasError,
		envVector: null,
		envVectorPosture: null,
		cdAsk: null,
		gitMagicPathspecAsk: null,
		findActionAsk: null,
		operands: [],
		operandPositions: {},
		operandSegments: {},
		triggerSegments: {},
		substitutionKinds: [],
		seen: new Set<string>(),
		boundedSubstitutions: [],
		boundedSiteStarts: new Set<number>(),
		seamFeeds: [],
		dangerClasses: [],
		dangerPayloadTexts: [],
	};
	flagExpansionSites(rootNode, acc, source);
	walkNode(rootNode, acc, source);
	return acc;
}

/**
 * Extract one command's scan from its parsed tree: the walk collects
 * substitution (with the expansion kinds behind the flag, and the
 * proven-bounded substitution sites the EXT-40 classification cleared),
 * executor, interposition, the execution-vector name and posture,
 * operands with their extraction-position provenance, cdAsk, the git
 * magic-pathspec ask (EXT-60), the find action-flag ask (PI-12), the
 * seam
 * contract (EXT-52-1), and the danger trigger classes (EXT-52-2). The
 * assembly (assembleScanVerdict) mirrors the lexical scanner's decision
 * order, the confined-rm exemption classifies over the same tree, and
 * the bounded recursive danger re-parse then runs over the published
 * payload texts and seamFeeds before the provenance merge publishes
 * everything as one result. The bail flag is the parse's own health:
 * any ERROR or missing token in the tree.
 */
export async function runBashScan(command: string): Promise<BashScanResult> {
	const walked = await withBashParse(command, (rootNode) => {
		const acc = walkTree(rootNode, command);
		const verdict = assembleScanVerdict(acc, command);
		const dangerExempt = treeClassifiesTmpConfinedRmOnly(rootNode, acc, command);
		return { acc, verdict, dangerExempt };
	});
	// The bounded recursive danger re-parse runs after the walk over the
	// published inputs: the shell-flavored executor payload texts the walk
	// collected and the seamFeeds the seam published (consumed as data,
	// never a seam re-analysis, the anti-re-walk guarantee). The nested
	// triggers append to the same accumulator before the provenance merge,
	// and the exemption verdict survives the merge only while the final
	// class list stays exactly the recursive-remove class: appended
	// feed-borne classes defeat the exemption instead of riding under the
	// pre-parse verdict (the class guards re-asserted against the final
	// list, so dangerExempt true always implies the published classes).
	await reparseDangerTexts([...walked.acc.dangerPayloadTexts, ...walked.acc.seamFeeds.map((feed) => feed.text)], 1, walked.acc);
	const dangerExempt = walked.dangerExempt && exemptionClassGuardsHold(walked.acc);
	return withProvenance(walked.acc, { ...walked.verdict, dangerExempt });
}

/**
 * The assembly branch the walk's accumulator feeds: interposition
 * first; then the substitution flag,
 * authoritative in every corner (the position-blind traversal flagged
 * the tree, and no assembly branch may erase what it saw - the
 * executor carve-out this ordering once carried silently allowed an
 * executor command with a dollar-free process substitution while the
 * substitution's inner command ran); then the executor raw-text
 * dollar test for the node-invisible payload dollars a quoted string
 * carries (the raw text is not an expansion node, but a child shell
 * re-evaluates its payload - the test is shell-flavored: an
 * interpreter payload is code, not shell text, and does not bias),
 * with the seam's own backstop already
 * folded into the walk: a seam-active heredoc body or here-string
 * value whose raw text carries a $ or backtick flags substitution
 * where the grammar cannot see it; then the deferred-execution vector
 * floor. The danger classes ride the accumulator on every branch and
 * merge through withProvenance after the danger re-parse.
 */
function assembleScanVerdict(acc: ScanAccumulator, command: string): Omit<BashScanResult, "operandPositions" | "operandSegments" | "triggerSegments" | "substitutionKinds" | "boundedSubstitutions" | "seamFeeds" | "dangerClasses" | "gitMagicPathspecAsk" | "findActionAsk"> {
	if (acc.interposed !== null) {
		return { substitution: acc.substitution, executor: acc.executor, bail: acc.bail, envVector: acc.envVector, envVectorPosture: acc.envVectorPosture, cdAsk: null, operands: [], interposed: acc.interposed };
	}
	if (acc.substitution) {
		return { substitution: true, executor: false, bail: true, envVector: acc.envVector, envVectorPosture: acc.envVectorPosture, cdAsk: null, operands: [], interposed: null };
	}
	if (acc.executor && acc.executorShellText && bashSubstitutionChars.test(command)) {
		recordSubstitutionKind(acc, EXECUTOR_PAYLOAD_DOLLAR_KIND);
		return { substitution: true, executor: false, bail: true, envVector: acc.envVector, envVectorPosture: acc.envVectorPosture, cdAsk: null, operands: [], interposed: null };
	}
	return { substitution: false, executor: acc.executor, bail: acc.bail, envVector: acc.envVector, envVectorPosture: acc.envVectorPosture, cdAsk: acc.cdAsk, operands: acc.operands, interposed: null };
}

/**
 * Merge the provenance record into one return shape: every BashScanResult
 * the walk produces carries the operand provenance, the substitution
 * kinds, the bounded substitution sites, and the vector posture the
 * accumulation saw, so the consumer's reasons name the trigger class
 * on every branch.
 */
function withProvenance(
	acc: ScanAccumulator,
	shape: Omit<BashScanResult, "operandPositions" | "operandSegments" | "triggerSegments" | "substitutionKinds" | "boundedSubstitutions" | "seamFeeds" | "dangerClasses" | "gitMagicPathspecAsk" | "findActionAsk">,
): BashScanResult {
	return { ...shape, operandPositions: acc.operandPositions, operandSegments: acc.operandSegments, triggerSegments: acc.triggerSegments, substitutionKinds: acc.substitutionKinds, boundedSubstitutions: acc.boundedSubstitutions, seamFeeds: acc.seamFeeds, dangerClasses: acc.dangerClasses, gitMagicPathspecAsk: acc.gitMagicPathspecAsk, findActionAsk: acc.findActionAsk };
}
