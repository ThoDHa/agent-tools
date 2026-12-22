# The workspace fence family

The fence is the session's directory whitelist: reads, writes, and command operands that resolve outside the allowed scope block instead of silently succeeding. This document is the landing record for the fence family: the policy, the configuration surface, the environment variables, the forwarded-ask channel (units FENCE-1-1 through FENCE-1-4), the ask log (EXT-70-1 through EXT-70-4), the four design properties with their pins, and the residuals stated where they belong. Module-level detail lives in the source headers of `extensions/workspace-fence.ts` and `extensions/fence-ask/`; this page is the map.

## Policy

The allowed scope is the session working directory, the temp directory, and every extra root from the configuration surface below. The verdict decides by resolution, not spelling: every resolution candidate a gated call's operand produces is canonicalized (the realpath of its deepest existing ancestor joined with the unresolved tail, falling back to the operand's own spelling when nothing resolves) before the containment match, so an operand spelled through a symlink planted outside the scope (a dev-root spelling of the rooted repo subtree, for example) passes when its resolution lands inside a root, while any candidate whose resolution escapes the scope fails closed. The canonicalization is an accuracy fix, not a scope relaxation (EXT-72): the admitted file set is identical to what an allowed root's own spelling already reaches. Three postures matter:

- Clean seal: out-of-scope access in an interactive session prompts the
  user; in a headless dispatched child it forwards the ask to the
  parent session over the channel below, waits the bounded wait, and
  blocks fail-closed on deny, timeout, or channel failure.
- Degraded seal: when the fence cannot establish its release seal, it
  blocks out-of-scope access without prompting and without forwarding.
  Degradation never manufactures channel evidence and never auto-grants
  (Decision Log D5, locked with the user).
- Unusable input: calls whose operands cannot be resolved safely block
  with an actionable reason.

An interactive Yes on an out-of-scope ask records a parent-own grant
into the grant ledger; that grant is what later dispatched children
inherit. A child's forwarded-ask grant never composes into any other
process's silent scope. The ask offers a third choice, "Yes, always":
it passes and records the session grant exactly like plain Yes and
additionally merges the granted directory into the machine-local
overlay (an atomic temp-rename write that preserves unknown keys and
existing entries and only ever adds roots), so the next session
admits the directory without a new ask; a failed merge warns and
leaves the session grant intact. The channel-forwarded prompt (child
provenance) keeps its two-choice shape: it is the serving loop's own
select, not a reuse of this one.

The in-session switch is the `/fence` command: `off` disarms the
session, `on` re-arms it, `status` (and bare `/fence`) reports the
armed state plus the launch posture, and any other argument answers
with a usage notify naming off, on, and status. The posture is
converged session state (`extensions/fence-ask/posture.ts`), in-memory
only: no agent tool call can reach it, only the user-typed command
flips it, and a disarmed session is the same inert posture a
`FENCE_DISABLE` launch carries (every gated call passes with no
prompt, no block, no forward). The state does not survive a runtime
replacement: /reload, /new, /resume, and /fork each re-run the
factory and re-seed from the launch-or-inherited posture, so
`FENCE_DISABLE` stays the durable cross-session switch. The posture
crosses dispatch: the subagent spawn site stamps the current posture
into every child's env as `PISCOPE_FENCE_POSTURE` (values `off` and
`on`, both stamped explicitly so no inherited value leaks into a
nested dispatch), and the child's fence seeds from it at registration,
so a child dispatched from a disarmed parent starts disarmed while an armed parent's dispatch stays armed. The stamp is a launch-time snapshot, not a floor, and its reach differs by session kind: a dispatched child is a headless one-shot session, so a stamped-off child runs disarmed for its whole session with no re-arm path (the stamp is then a per-dispatch `FENCE_DISABLE`), while a UI session carrying the same stamp re-arms with `/fence on`; `FENCE_DISABLE` keeps precedence as the whole-session floor regardless of the stamp. While the parent is disarmed, the serving loop's UI ruling surface pends forwarded asks instead of prompting: no dialog reaches the parent and no new ruling authority acts on its word, while the admission auto classes still resolve from the user's earlier word and the cadence policy (an already session-granted directory dedups to a grant with its grant record, an already session-denied directory dedups to a deny, and a child past the outstanding-plus-queue cap takes a cap deny; no deny memory is written in any class), and a re-arm prompts the pended asks on the next serving tick; the staleness bound evicts what outlives the off window, and the asking child fails closed on its own wait bound with the no-authority reason.

## Configuration

- `extensions/workspace-fence.config.json`: the tracked portable
  default extra roots.
- `extensions/workspace-fence.local.json`: the optional untracked
  overlay for machine-dependent roots; its absence is the normal case.
  A "Yes, always" answer on an out-of-scope ask merges the granted
  directory into this file.
- `PISCOPE_EXTRA_ROOTS`: colon-separated absolute paths appended to the
  union.
- `FENCE_DISABLE`: set to any non-empty value at launch, disarms the gate for the whole session (nothing prompts, blocks, or forwards, while every import route stays intact); unset or empty arms the gate. The switch is the single off-switch for both policies (the scope gate and the bash danger pass) and every posture surface (`/fence off`, `status`, the already-disarmed launch notice, the `/fence on` refusal, and the launch-posture line) names both. The posture is a floor: `/fence on` cannot override a launch with `FENCE_DISABLE` set, and `/fence status` reports it; the in-session switch for a fence-on launch is `/fence off` (Policy above).
- `PISCOPE_FENCE_POSTURE`: the propagated posture stamp the subagent spawn site writes into every dispatched child's env, carrying the parent's current posture at spawn (`off` or `on`, always stamped explicitly so no inherited value leaks into a nested dispatch). The exact value `off` disarms the child's session at registration; `on`, absent, empty, or any other value arms, so a foreign value fails closed toward the armed posture. Unlike `FENCE_DISABLE` it is not a floor: `/fence on` works in a UI session carrying the stamp, and `/fence status` names the inherited posture when a stamp disarmed the session; a dispatched child has no user channel, so a stamped-off child runs disarmed for its whole one-shot session with no re-arm path (Policy above). While the stamped-off (or `/fence off`) parent stays disarmed, forwarded asks from still-armed children pend at the parent's serving loop instead of prompting, surfacing on re-arm within the staleness bound (Policy above).

The union evaluates once per process (memoized): a config or env edit
mid-session needs a restart. Dispatched children receive their starting
scope composed at spawn time: config union, parent-own runtime grants,
and the parent session cwd when the dispatch cwd differs from the
parent session cwd. Sibling child-ask grants never compose into that
inheritance; they dedup at ask time instead (properties 1 and 3 below).

## The clean command idioms

The EXT-38 probe round established which command shapes the fence passes headless, and the fleet's instruction files follow the shapes here. The heredoc file-writing idiom (cat feeding a quoted-delimiter heredoc into an in-scope target) parses on the tree-sitter stack and runs unprompted: the deployed lexical fence that predated the AST swap bailed on every heredoc leader with the unmodeled-syntax reason, and the swap is the fix, so a benign body (body text extracts no operand) passes while an interpolating body still asks (its expansion runs) and an out-of-scope redirect target still gates.

Board operations run from the project working directory with no cd prefix: a bare-word task filename extracts no path operand, so `tasks show <task-file>.md` passes as an operand-free command. For a board outside the session scope, the `--dir <board-root>` flag carries the root as an ordinary operand and passes when that root is seeded (an overlay entry or the session subtree); the `cd <board-root> && tasks ...` form asks because the cd target resolves as an operand and an unseeded root is out of scope, and the `--dir` form is its remedy.

Report bodies ride a file redirect: write the body to an in-scope or temp-subtree file and run `tasks report ... < <body-file>`; the redirect source extracts as the one operand and resolves in scope, so the shape passes headless.

Path references inside data arguments do not ask: a tasks log message positional and the `--digest` and `--section` values are argument bytes the CLI prints or stores and never opens or executes, so a log message or report digest carrying an absolute path passes headless, and the same holds for a path named inside an echo argument. The operand positions keep gating: the taskfile positional, the `--dir`, `--slug`, and `--from` values, and the report body file argument extract as paths, so an out-of-scope board root or report body still asks, and a quoted real-access operand such as `cat "/etc/passwd"` still asks. The ANSI-C quoted form (`$'...'`) rides the same quoted-operand posture: bash decodes a fixed C escape table inside it and expands nothing else, so it is an argument shape rather than an expansion, and its decoded bytes gate like their literal twins (`cat $'inside/file.txt'` passes; `cat $'../outside/target.txt'` and the escape-manufactured spellings like `$'\x2e\x2e/outside'` ask, because the bytes bash execs are the decoded ones). The raw-text corners keep refusing any raw `$'...'` spelling in executor payloads, seam bodies, and confined-rm operands, recorded over-asks the fence carries deliberately.

The exit-status capture idiom passes: `$?` and the other integer-valued special parameters (`$$`, `$#`, `$!`, brace spellings like `${?}` included) carry integers bash derives from shell state alone, so `make test 2>&1 | tail -8; echo "test exit: $?"` and every other gated-command exit check run unprompted. The pass covers the operator-free spellings only: a brace form carrying a grammar operator still asks (the indirect expansions `${!#}`, `${!?}`, `${!$}` read user data through the bang, the length forms `${#?}`, `${#!}`, `${#$}` stay the plan's deferred length class, and the brace spellings `${#}` and `${!}` parse operator-carrying in the grammar itself). Every user-data-bearing expansion still asks: `$var` and `${var}`, the positional parameters `$1`/`$@`/`$*`, `$-`, array values like `${arr[0]}`, and arithmetic carrying a variable or a nested substitution. The raw-text corners keep their fail-safe posture: a `$?` inside a heredoc or here-string body feeding a script consumer, or inside an executor payload, still asks, because both postures read raw dollars the grammar cannot see through.

The flagged-grep idiom passes: a grep or rg pattern positional extracts as matched text the tool never opens, and the benign valueless flag surface (short clusters over the GNU grep valueless letters like `-n`, `-in`, `-rn`, and the exact long spellings like `--line-number`) keeps that pattern-first accounting instead of collapsing it, so `grep -n '/^cmd_set\\(\\)/' inside/file.txt` runs unprompted. Value-carrying and unlisted spellings (`-m 3`, `--exclude-from`, `--color=auto`, rg-only flags) still collapse to the default extraction and ask. The awk program operand passes by the PI-10 ruling (the sed EXT-34 posture): a slash-leading program such as `awk '/^re/ { print }' inside/file.txt` runs unprompted because the program text is interpreter code the fence classifies as data, the `-f` program files, the input files, and the assignment-shaped operands keep their real roles (out-of-scope `-f` values and input files still ask), an unlisted awk flag spelling (gawk's `-i`, `-l`, `-o`, `-W`) collapses the command so the program asks again, and the exec-bearing program subset reverts to the unmodeled posture (a program carrying `system(` or a quoted pipe-to-command form re-enters the generic walk, which asks when the program or another operand carries path-like bytes). The ruling records its residual, never silent: program-embedded opens (`getline l < "/etc/passwd"`, `print > "/etc/passwd"`) pass ungated, the same class as sed's script-embedded read/write targets, and an indirect `system(var)` with the command assembled outside the program is the indirection corner.

The find action flags ask family-wide (PI-12): the executor family (`-exec`, `-execdir` behind it, `-ok`, `-okdir`, either the `\;` or `+` terminator) executes an arbitrary command over the walked tree whose payload the scan cannot see through, and the synthesis family (`-printf`, `-fprintf`) processes byte escapes in its format that can synthesize path spellings the operand gate never saw, so `find inside -exec rm {} \;` and `find inside -printf '%p\n'` ask whether or not any operand gates, on the plain find identity and behind the command/env/nohup/nice/timeout/exec wrappers (a timeout duration strips with the wrapper). The allowed families keep their pass: the plain emitters (`-print`, `-print0`, `-ls`), the file writers (`-fprint`, `-fprint0`, `-fls`, gated by their file-target operands), and `-delete` (gated by the roots operand), prefix-disjoint from every floored spelling, so the list is one and the boundary is pinned on both sides. The residual is recorded, not modeled: flag-carrying interposer spellings (`timeout -k 5`), composite durations (`timeout 1h30m`), and wrappers outside the vocabulary (`watch find`) keep their pass. A find spelling riding inside an executor payload asks through the payload's own piece stream (PI-18, the git magic-pathspec floor's payload arm mirrored): `bash -c "find inside -exec rm {} \;"` and `eval "find inside -exec rm {} \;"` ask, and the payload strip is self-contained (`bindsLeadingDuration` false), so the nested-interposer shape (`bash -c "timeout 5 find inside -exec rm {} \;"`) strips the wrapper and its duration inside the payload too. The mirrored boundary keeps its pass: a payload whose words are separate argument tokens (`bash -c find inside -exec rm {} \;`) stays uncovered, the same cross-token residual the git magic-pathspec floor records. The friction cost is deliberate: `find -exec` and `find -ok` are common cleanup idioms, and each call now prompts once under UI with the flag named in the reason.

Scratch cleanup rides the confined-rm exemption, so the mandated end-of-task /tmp cleanup needs no ask when it keeps the confined shape (the MGR-11 lone-rm ruling stays the aligned fleet writing doctrine; the PI-13 compound ruling admits plain-named companions beside it): an `rm -rf` whose every operand is a single token naming an absolute path confined under /tmp, unquoted, fully quoted, or escape-processed, passes alone (`rm -rf /tmp/llm/scratch`, `rm -rf "/tmp/llm/scratch"`, and `rm -rf /tmp/llm/my\ dir` all run unprompted) and may carry a plain-named non-rm companion whose own operands stay clean (`rm -rf /tmp/llm/scratch && echo done` runs unprompted too), with no redirect, no comment, and no wrapper identity in the shape. The contract's refusals are the doctrine: no trailing slash (rm dereferences a symlink operand), no expansion (any dollar or backtick anywhere refuses), the name and flags plain-only (a quoted `-rf` lands in the operand bucket and refuses), the first component after tmp not glob-leading (later components may glob), and no operand resolving outside /tmp. Drift asks: the cd-then-relative cleanup (`cd /tmp/llm && rm -rf scratch`), any rm-spelling sibling the rule cannot classify (a non-recursive, relative, home-operand, or `RM`-spelled shape), a `$VAR` operand, a brace-split operand (`/tmp/{a,b}`), and a companion carrying its own danger class or out-of-scope operand (`sudo id`, `cat /etc/passwd`), or a companion stage that consumes stdin as script (a piped bare shell, su, interpreter, or argv builder: `echo 'sudo id' | bash` asks even beside a confined rm, its feed's danger words gating through the consumer refusal), all fall outside the exemption and surface the composed ask, which now carries the command text (the forwarded-ask channel below).

The data typing carries a consumer bound: argument bytes piped into a stage that reads stdin as script or as the command line it executes (a shell, an interpreter, su, ssh, eval, or an argv builder: xargs, parallel, or xe) gate as words from that stream on both policies, so `echo /etc/passwd | xargs ls` asks even though the echo argument alone passes, a danger shape piped toward such a consumer asks (`echo 'sudo id' | bash`), and a heredoc body forwarded through a compound stage into a downstream consumer gates too. The raw-dollar backstop covers the heredoc-body and here-string postures only: the pipe-fed posture has none, so a dollar-bearing word rides the data exemption toward the consumer unless its literal form is path-like (`echo 'touch $F' | bash` passes; the spelling is pinned). The consumer set stays a modeled-shape list: an unknown identity outside it that executes stdin stays ungated, the accepted fail-closed corner, and no closure beyond the modeled set is claimed.

## The consolidated bash danger pass

The EXT-52 consolidation retired the second bash gate (the permission-gate extension and its lexical walker) and moved the danger patterns onto the same tree-sitter walk the scope pass reads, so one parse feeds both policies and one composed ask answers every bash call. The trigger classes: a recursive rm under any flag order or cluster (`rm -fr`, `rm -f -r`, and `rm --force -r` ask where the retired regex was order-blind), a sudo command identity (directory prefixes stripped; wrapper spellings keep asking through a one-level look-through: the env, time, xargs, command, nohup, nice, timeout, and exec re-executors, the argv-executing diagnostics and session wrappers strace, ltrace, watch, setsid, stdbuf, script, perf, valgrind, gdb, and chroot, and the parallel and xe argv builders, so a danger identity riding a wrapped argv asks where the retired gate raw text asked), and a chmod or chown whose mode or owner positional carries 777 (a filename carrying 777 no longer trips). Path references in data arguments stay exempt per the 2026-11-29 23:50 directive: an unquoted or quoted danger shape at an echo or tasks data position passes, because the stream seam re-gates the bytes whenever a consumer can receive them.

Nested danger re-parses recursively under a bounded depth (asking past the bound): an executor payload (`bash -c 'rm -rf /etc'`), a seam-active heredoc or here-string body, or a piped consumer stream gates, and a quoted danger word inside an executor payload still asks (the ported recall). The confined-rm exemption ports with its doctrine: only fully parsed shapes earn leniency, so every redirect form (file redirects, heredocs, and here-strings included), comment, loop, substitution, executor, and interposition refuses, and two leniencies are pinned: a subshell-wrapped confined rm earns the exemption the lexical bail refused, and the PI-13 compound ruling admits a plain-named companion, so a command node whose name the danger read's own identity evaluation spells neither rm, a look-through wrapper, nor a stdin-script consumer rides as a companion and the compound passes exactly when every non-executing segment passes alone: a consumer stage beside the confined rm keeps the composed ask even where its segment alone would pass, and the exemption survives only while the final post-re-parse class list stays the recursive-remove class, so a feed's appended classes defeat it rather than riding under the pre-parse verdict. Every rm-spelling command node must classify as a plain recursive rm (the name and the flags plain-only; a quoted `-rf` lands in the operand bucket, where its text fails the confinement rule) whose operands are single tokens, unquoted, fully quoted, or escape-processed (a double-quoted, single-quoted, or escaped word, or a concatenation of such pieces), each passing the argv-fidelity gate: the token's processed text, the quote-stripped escape-processed text bash hands rm (the same read the danger pass trusts for its triggers), must satisfy the verbatim operand rule unchanged (absolute, no trailing slash, /tmp-rooted, the component after tmp not glob-leading, dotdot components resolving inside). The guards above the rule are unchanged (any raw dollar or backtick anywhere refuses, so a quoted operand cannot smuggle an expansion), and the boundary's discovered corners refuse as landed: a concatenation carrying a child outside the argument shapes (the grammar's number node, as in `777"/tmp/x"`: bytes the processed-text join drops) refuses structurally while the operand evidence stays argv-faithful (the evidence names `777/tmp/x`, the relative path bash would remove); a brace-bearing operand refuses because the grammar splits it at the brace (the pre-brace text and the brace content land as separately confinement-checked pieces, the content piece failing the dotdot or relative checks), while the faithful escaped-literal spelling (`rm -rf /tmp/\{a,b\}`) passes because bash does not expand escaped braces; the glued flag-plus-quote form (`rm -rf"/tmp/x"`) refuses through the operand rule (its joined token is the one argv bash runs, and it is not absolute); and the faithful string-first glued shapes (`rm -rf "/tmp/x"z`) refuse with the plain-piece discriminator, a recorded fail-closed residual (the CR-between-pieces precedent).

The composed ask carries the danger class and the scope evidence together with the escaping candidate preserved for the grant ledger, its title's member block carrying both trigger segments (the danger segment first, the scope operand's segment second, an exact-text duplicate shown once) in the class-then-scope order the detail keeps regardless of chain order, and a danger word behind the substitution, bail, or envVector floor names its class in that floor's reason. Headless, the capability-class split governs: the recursive-remove class with a scope candidate forwards through the fence-ask channel and applies on approval (same-user write power is already destruction-equivalent over user-writable files, so the channel adds no capability class beyond what the same-user residual concedes), while the superuser and mode-777 classes block headless even with a candidate present, and an in-scope danger ask blocks fail-closed with the interactive remedy.

Filename discovery through an `ls | grep` pipeline trips the substitution bias the moment its result feeds an expansion, so discovery uses literal filenames; a tasks-CLI verb that lists current task filenames is the durable replacement and is flagged to the manager as out-of-territory work (the CLI lives in the dotfiles repo's shell/, outside the fence territory).

## The forwarded-ask channel

A provisioned headless child whose gated call escapes scope writes a
forwarded ask under the forwarding root and polls for a decision:

- Provisioning: the spawn site mints one forwarding root per parent
  process (session id plus random component under the temp subtree,
  created at mode 0700) and stamps every dispatched child's env with
  `PISCOPE_ASK_FORWARDING_ROOT` and a per-child uuid token in
  `PISCOPE_ASK_CHILD_TOKEN`. The serving loop admits only asks carrying
  a token the parent issued and has not released.
- The bound: a child waits at most 120 seconds, overridable with
  `PISCOPE_ASK_WAIT_MS` (a missing or unusable override means the
  default). A missing decision after the bound means no authority
  ruled, never a denial, and the call blocks fail-closed. Raising the
  override is the multi-child knob: it extends every child's patience
  and, through the serving staleness bound, the parent's host lifetime
  together.
- Caps: one outstanding ask per child, same-directory asks coalesce,
  a queue to three, and a deny verdict beyond that, so a loop of
  out-of-scope calls cannot prompt-spam the parent.
- Provenance: the parent-side prompt names the child from the ledger's
  registry-bound lookup, never from the wire fields; the ask's own
  evidence rides the body. Denials carry their decision path (`via`:
  user, session-dedup, session-deny, or cap). A user-class denial
  writes the session's deny memory, so a later ask for that directory
  resolves without a new prompt; a cap denial judges the child's ask
  cadence, not the directory, and records nothing, so the directory
  stays askable once the cap clears.
- Command text and title surfaces: a forwarded danger ask's reason
  body follows a pinned grammar (the shared contract EXT-64 and EXT-70
  compose against): the escaping candidate first, then the danger
  classes and scope detail, then the gated command's trigger segment
  on a labeled `Command:` line as the final field (the unchained
  segment per the display directive; the full line only as the
  fail-safe fallback when no provenance record exists). The audit
  half rides separately: the `ForwardedAsk` wire message carries an
  optional `command` member with the gated command's full chained
  line, bounded like the reason at 4096 characters and absent for
  path-tool asks, threaded through the forward flow and the proxy
  hop, and the serving-side ask-log entries record it in the
  `command` field the parent-own entries already carry. The reason
  head members' (the candidate and the ask evidence) and the command
  text's C0 control bytes and ESC render as visible caret notation
  (`^M`, `^[`) at the single composition point, the command budget
  computed on the escaped head's length, so terminal line-rewrite
  bytes cannot spoof the evidence the user rules on; the same helper
  covers the interactive ruling surfaces: the scope ask title's path
  and detail members, the
  danger title's detail member, the forwarded ask prompt title's
  registry directory and dispatch label, and the nested-proxy
  compose's directory and dispatch label members (the two label wraps
  defense-in-depth over the mint, idempotent over the minted form),
  while deny and block refusal reasons stay raw model-facing text and
  the grant ledger keys from the raw candidate bytes; the registry
  dispatch label is the one-line preview of the model-authored
  dispatch task, minted control-safe in formatTaskPreview after the
  whitespace collapse with the spellings counting toward its
  80-character cap, the same form the jobs status line derives, while
  the detached snapshot's taskPreview keeps the raw full text for the
  multi-line surfaces; an over-bound
  command text is middle-elided with an explicit `[command text
  elided]` marker (the command name and flags lead the head, trailing
  operands keep the tail, the marker labels the evidence partial), and
  the composed body stays within the 4096-character reason bound
  whenever the escaped head leaves room for the label (a head that
  alone meets the bound, or leaves no room for the marker, returns the
  evidence head unmodified, where the downstream bound slices govern as
  before). Residuals stated: the nested-proxy compose prepends the
  middle's own head and tail-slices at the same bound with no marker,
  so a near-bound nested ask can lose its command-text tail unmarked
  (the deeper fix belongs to the EXT-64 composition work); the escape
  set is exactly C0 plus ESC, so Unicode bidi control characters pass
  verbatim (the TUI's actual bidi rendering is unverified, the gating
  fact for any future extension of the set).
- Nested dispatch: a child that dispatches its own children mints and
  serves its own root and proxies unresolved grandchild asks up through
  its own token; the grandchild's identity rides the reason field as
  display content. The spawn-site server start installs the proxy role
  as the default for provisioned processes, so a one-shot json middle
  never depends on `session_start` delivery to serve its root; caps
  stay bounded per hop (one outstanding plus three queue at the top no
  matter how many grandchildren proxy through a middle). A denial's
  provenance crosses the hop with it: a top user refusal records the
  middle's deny memory, a top cap denial forwards as the block reason
  without writing memory, and every non-grant still blocks fail-closed.
  The ask log's one-entry-per-resolution counts resolutions per
  serving hop: a proxied ask's single user ruling lands one
  `ask-ruled` entry at the top's serving sweep (provenance from the
  middle's registry identity) and one at the middle's sweep for the
  grandchild's ask (provenance from the middle's own ledger), so one
  logical ask resolves into one entry per hop, not one entry total.
- Lifecycle: the forwarding root is removed when the owning process's
  session shuts down normally. A process killed without its shutdown
  path (SIGKILL, hard kill) leaks a bounded, authority-free tree: the
  tokens die with the owning process's in-memory registry, so no live
  process honors the leaked root's contents, and OS tmp reaping is the
  backstop.

## The ask log

The ask log is the machine-local audit trail of every ask resolution the fence made, the parent's own interactive asks and the serving loop's forwarded-ask resolutions alike, so a weeks-later review can reconstruct the scope judgments without a live session. The whole logging surface lives in `extensions/fence-ask/ask-log.ts`, with one gated insert at the factory's interactive ask branch in `extensions/workspace-fence.ts` and gated writes across the serving sweep in `extensions/fence-ask/ask-channel.ts`. The gate is the `FENCE_ASK_LOG` environment variable: any non-empty value enables logging and unset or empty keeps it off, the same launch-posture semantic `FENCE_DISABLE` established. The gate is read per entry from the environment with no cached state, and the spawn env chain composes the flag into dispatched children wholesale, which is intended: a middle serving its own root logs its own resolutions. Enabling requires a relaunch, which for a whole-session audit is the correct capture boundary (all or nothing). A disabled log performs zero I/O and creates no file, and the serving loop's stale-eviction read is gated on the same check, so a gate-off tick performs zero reads on that path too.

The log lands in `extensions/workspace-fence.asks.jsonl`, the machine-local sibling of the overlay, resolved by an explicit parent-hop join from the ask-log module's directory (`extensions/fence-ask/` up one level to `extensions/`, then the file name), so the runtime file stays out of the gitignore-whitelisted `fence-ask/` directory and is auto-ignored by the existing `/extensions/*` pattern. The bounds are named constants, not env-tunable, keeping the knob surface at exactly one gate: 1 MiB per file (`LOG_MAX_BYTES`) and three rotated siblings (`.1`, `.2`, `.3`; no `.0` tier exists), bounding total disk at roughly 4 MiB. Rotation is best-effort and any writer may trigger it: the size is stated before the append and, past the cap, the suffix chain shifts unambiguously (unlink the oldest `.3`, rename each younger sibling onto the next suffix, rename the base onto `.1`; the append recreates the base). An ENOENT is the expected absent-sibling case and stays silent; any other rotation-step failure warns once for the attempt without blocking the append, so the bound is best-effort: a persistent rotation failure can exceed it until a later rotation succeeds.

One JSON line per ask event, self-contained and independently parseable, fields in a stable order: `ts` (ISO 8601), `pid`, `role` (`parent` or `middle`, derived from the child-provisioning env), `surface` (`parent-own` or `serving`), `kind` (`ask-ruled`, `ask-auto`, `ask-dropped`, or `ask-refused`), `tool` (the gated tool name, capped at 128), `directory` and `cwd` (the grant-scope directory and, on parent-own entries only, the asking session's cwd, both capped at 4096), `evidence` (the ask text the dialog surfaced or the child sent, capped at 4096), `command` (the gated bash command's full text on both surfaces, capped at 4096: parent-own entries read the gated call, serving entries read the wire's `ForwardedAsk.command` member threaded through the forward flow and the proxy hop, absent for path tools and asks whose wire carried none), `provenance` (child asks only: `agentName`, `dispatchLabel`, and `directory` from the spawn registry's token-bound lookup, never the wire's self-asserted identity fields), `ruling` (`decision` grant or deny, `via` user, session-dedup, session-deny, or cap, `reason`, and the raw dialog `choice` when one answered), and `effects` on grant rulings (parent-own entries record the `sessionGrant`, null when the candidate was unusable, plus whether the overlay persisted and its warning when the write failed; serving entries record only the `sessionGrant` the ruling produced, absent when the ruling granted nothing). A tolerant reader skips unparseable lines.

The entry classes follow the resolution paths. The parent's own dialog rulings land `ask-ruled` entries with `via: user`, the raw choice, and the effects. The serving sweep lands one entry per resolution: the handler's rulings land `ask-ruled` (a null ruling lands `ask-dropped` with no deny memory), and a ruling whose asker vanished mid-prompt still lands one `ask-ruled` entry carrying the ruling and a reason note naming the vanished asker (`ruling landed with no outstanding target: the asker vanished mid-prompt before it was applied`, composed with a structured denial's own reason when one rode the ruling), with no `effects` and no decision file, and the ruling tick removes the request file alongside the entry; the admit-outcome switch lands `ask-auto` for the classes that never pend (`via` session-dedup, session-deny, or cap; provenance from the ledger's token lookup) and `ask-refused` for an unknown token with the provenance honestly absent, and the stale evictions land `ask-dropped` carrying `tool`, `directory`, `evidence`, and `command` from the ask file parsed before deletion, with provenance from the registry when the parse succeeded and honestly absent when the child is no longer registered (the common case by eviction time). An unparseable ask file lands `ask-dropped` with the evidence honestly absent. The aged orphan-file sweeps stay unlogged by design: their evictions were already logged under the entries above, or the files were never-admitted garbage.

The append is one whole-line `fs.appendFileSync` per entry, newline-terminated, mode 0600 at creation, and no descriptor is held across entries (a held descriptor would strand a writer on the rotated-out inode and break rotation). Every hook checks the gate first and wraps the write in try/catch: a log failure warns on console and never changes the gated call's pass or block outcome, never throws into the serving tick, and never blocks the dialog flow.

The child spawn token, the forwarding root path, and environment variable values are never logged. The serialized line is swept for the provisioning-derived token and root in both raw and JSON-escaped spelling, and the serving inserts hand in the ask's child token and the served root as caller-known secrets, so a middle proxying a grandchild's ask never serializes the grandchild's token. Exactly the evidence the dialog surfaced is logged by design, command text and paths included: it is the review material.

Stated, not claimed away; the multi-writer and secrets residuals also live in the `extensions/fence-ask/ask-log.ts` module header, and the 0600 fact lives there as the creation-time mode.

- Multi-writer atomicity: POSIX does not guarantee append atomicity for regular files on every filesystem and no claim is made for network filesystems; a crash can tear the last line. The log is diagnostic, not authoritative. Rotation races between concurrent writers are best-effort: a lost line or a momentarily duplicated short file is acceptable, and the size bound holds because whichever writer wins the rename enforces it.
- Secrets posture: the surfaced evidence persists beyond the screen in a user-private file, and no redaction pass over command text exists because there is no reliable secret grammar and one would corrupt the evidence the log exists to capture. A free-text field capped at its bound can cut inside a secret and leave the secret's prefix in the line, which the exact-match sweep cannot match; a prefix of a uuid token or tmpdir root carries nothing exploitable, and the 0600 user-private file bounds the exposure.
- Machine-local doctrine: the log sits in the repo tree like the overlay and shares its synced-or-cloud-backed-home exposure; on a synced or cloud-backed home the rotating bound churns sync traffic proportional to the rotated tier sizes, roughly 4 MiB per full rotation cycle.
- 0600 at creation only: the private mode is applied when the file is created. An already-existing log file or rotation sibling keeps whatever mode it has, and nothing re-asserts the mode on later appends, so the private-by-permissions guarantee is exactly as strong as the creation-time mode.

## The four properties and their pins

1. A child's starting scope is the parent's current granted scope:
   pinned by the spawn-composition pins (parent-own grants compose,
   sibling grants do not) in `tests/fence-ask.test.mjs` and the
   workspace-fence suite.
2. Out-of-scope access asks up instead of failing closed, bounded and
   fail-closed on every non-grant outcome: pinned end to end in the
   fence-ask suite (apply, deny, timeout, channel failure) and at the
   live factory handler level in the workspace-fence suite.
3. Grants are per child: a grant for child A is invisible to child B's
   checks: pinned at the ledger and channel levels in the fence-ask
   suite.
4. Session grant memory: a different child asking for a directory
   already granted this session resolves granted without a user
   round-trip (`session-dedup`): pinned at the ledger and served-tick
   levels in the fence-ask suite, and at the parent-side recorder in
   the workspace-fence suite.

## Residuals

Stated, not claimed away; each also lives in the module header where
the code carries it.

- Same-user wall: parent, children, and every descendant run as one OS
  user. A provisioned child holds the root and token in its env, the
  temp subtree is an always-allowed root, and `/proc/<pid>/environ` is
  same-user readable, so hostile same-user code (including
  prompt-injected code inside a child) can forge both sides of a
  forwarded ask and the honor site will accept it with no user
  round-trip. The echo check is an accident guard, not integrity. The
  statements live at the honor site (`workspace-fence.ts` header), the
  channel (`ask-channel.ts` header), and the wire (`ask-wire.ts`
  header).
- Write-then-execute choreography (the consolidated gate's accepted
  residual): an echo or tee payload written into an in-scope tmp file
  (truncate, append, or `tee -a` spellings, all pinned) and executed by
  a later statement in the same command text passes where the
  pre-consolidation gates asked, because the choreography is fully
  visible in one parse and is declined on analysis cost (a
  write-then-read dataflow seam would over-ask benign writer-reader
  shapes and add a second consumer vocabulary); the cross-call variant
  stays invisible behind the one-call-at-a-time boundary. The file-seam
  extension is captured as deferred work.
- Sed script write and read targets: the sed script argument is not
  shell-executed and not path-extracted, but the script's own write
  and read commands name files the tool opens, the pre-existing EXT-34
  residual; modeling the targets is a per-command sub-language
  analysis, captured as deferred work.
- Consumer vocabulary bound: the seam consumer set is a modeled-shape
  list (the shells, su, ssh, eval, the interpreters, a redirect-only
  exec, and the argv builders xargs, parallel, and xe), so an unknown
  identity outside it that executes stdin stays ungated; the corner is
  accepted fail-closed and no closure beyond the modeled set is
  claimed. The raw-dollar backstop covers the heredoc-body and
  here-string postures only; the pipe-fed posture has none.
- Env chain: the spawn composes the parent env wholesale, so the root
  path and token ride every grandchild's env through the plain spawn
  chain. Leaked by design; keeping other users out rests on the 0700
  root mode, not on env hygiene.
- Serial prompting: the serving loop prompts one ask at a time while
  each child's wait bound runs independently. With N concurrent
  children asking distinct directories and per-prompt human latency h,
  the Nth ask surfaces at roughly (N-1)*h against the 120s default:
  past h = 120s/(N-1) the ask surfaces after its own deadline and is
  never shown, and at around 40 seconds per prompt the third child's
  decision lands past its bound. The accepted mitigation is
  bound-aware ordering (the longest-waiting ask surfaces first) plus
  `PISCOPE_ASK_WAIT_MS` as the multi-child knob; batching all pending
  asks into one surface was rejected because one Yes would grant N
  directories at once, against the per-ask provenance discipline.
- Wall-clock: the child wait deadline runs on a monotonic clock, but
  the ask records and staleness sweep use wall time; a clock step
  shifts staleness judgment, never a fail-closed outcome.

## Deferred work

Enumerated for the task record; none of it blocks the channel.

- The `/var/tmp` seed cleanup identified during FENCE-1 is
  manager-owned and deliberately not touched by the landing unit.
- The composed e2e round-trip suite's sanctioned-write leg is red at
  source (board resolution from the hosted service cwd; analysis in the
  PIRELOC-1 record and `tests/README.md`).
- A distributed parent-side serving surface (parallel prompting) would
  remove the serial residual entirely at the cost of the per-ask
  provenance shape; rejected for now, revisitable if concurrent-child
  dispatch becomes the common posture.
