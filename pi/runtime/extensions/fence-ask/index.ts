/**
 * fence-ask entry point: the live extension surface (unit FENCE-1-3)
 *
 * The package's other modules are inert libraries; this file is the
 * entry pi's loader discovers under the extensions directory one level
 * deep, so its default export must stay a factory or every session's
 * startup fails. Two registrations:
 *
 * - session_start configures the serving loop's per-tick ruling-surface
 *   resolver (configureForwardingServer) with the documented role
 *   selection (resolveRulingSurface): a process carrying ask-channel
 *   provisioning is a
 *   dispatched middle and proxies unresolved asks up through its own
 *   token (childProxyHandler), so nested dispatch composes within the
 *   wire contracts and caps stay bounded per hop; a session with UI
 *   prompts through the captured ctx.ui with askPromptTitle, whose
 *   provenance comes from the ledger's registry-bound lookup — while
 *   the parent's fence posture is disarmed (PI-7) the UI branch
 *   resolves null instead, so forwarded asks pend rather than prompt
 *   the parent TUI; a
 *   process with neither surface resolves null, so outstanding entries
 *   pend and the staleness bound evicts them, and every downstream
 *   asker fails closed on its own wait bound. The resolver is read per
 *   tick, so the role tracks the current process env and UI, not the
 *   session_start snapshot. The spawn-site start (unit 1-4, DC-2)
 *   already installs the proxy role as the default for provisioned
 *   processes, so a one-shot json middle never depends on this event
 *   to serve its nested root; session_start layers the UI surface and
 *   replaces the default in place, behavior-neutrally for provisioned
 *   processes.
 *
 * - session_shutdown stops the server and removes the forwarding root
 *   this process created at its first spawn (stopForwardingServer),
 *   the teardown half of the 0700 tree lifecycle. A SIGKILL'd process
 *   skips this path and leaks a bounded, authority-free tree for tmp
 *   reaping; the residual is stated in serve.ts, not claimed away.
 *
 * The parent-own grant recorder stays in workspace-fence's interactive
 * Yes branch (unit 1-2): this entry never records grants, because a
 * child-ask ruling belongs to the ledger's child-ask source and never
 * composes into another process's silent scope (the settled reading b).
 *
 * The prompt here keeps its two-choice shape (EXT-35): this select is
 * the serving loop's own ruling surface, not a reuse of the fence's
 * interactive ask, so the fence's "Yes, always" choice does not land
 * here and a child-ask ruling persists nothing into the machine-local
 * overlay; a persisted widening is the parent's own interactive ask's
 * decision, never a side effect of ruling on a child's forwarded ask.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { askPromptTitle, childProvisioningFromEnv } from "./ask-channel.ts";
import type { AskRulingHandler } from "./ask-channel.ts";
import { childProxyHandler, configureForwardingServer, stopForwardingServer } from "./serve.ts";
import { sessionFencePostureDisarmed } from "./posture.ts";

/** The structural slice of the pi session context the role selection reads. */
interface RulingSurfaceContext {
	hasUI: boolean;
	ui: { select: (title: string, choices: string[]) => Promise<string> };
}

/**
 * The per-tick role selection over the ruling surface: a process
 * carrying ask-channel provisioning is a dispatched middle and proxies
 * unresolved asks up through its own token (childProxyHandler), so
 * nested dispatch composes within the wire contracts; a session with
 * UI prompts through the captured ctx.ui with askPromptTitle — except
 * while the converged session posture (extensions/fence-ask/posture.ts)
 * is disarmed: the guard returns null so outstanding entries pend with
 * no prompt and no ruling, while the admission auto classes still
 * resolve from the user's earlier word and the cap policy (session
 * dedup writes its grant or deny decision, the cap writes its cap
 * deny) and no deny memory is written in any class; the next tick
 * after re-arm prompts them, and the staleness bound evicts
 * what outlives the off window; a process with neither surface
 * resolves null the same way. The resolver is read per tick, so the
 * role and the guard track the current process env, UI, and posture,
 * not a session_start snapshot. Exported for the suite's role and
 * guard pins; the factory wires it as the serving loop's resolver.
 */
export function resolveRulingSurface(ctx: RulingSurfaceContext): AskRulingHandler | null {
	if (childProvisioningFromEnv() !== null) return childProxyHandler();
	if (!ctx.hasUI) return null;
	if (sessionFencePostureDisarmed()) return null;
	return async (ask, provenance) => {
		const choice = await ctx.ui.select(askPromptTitle(ask, provenance), ["Yes", "No"]);
		return choice === "Yes";
	};
}

export default function (pi: ExtensionAPI) {
	pi.on("session_start", (_event, ctx) => {
		configureForwardingServer({
			resolveHandler: () => resolveRulingSurface(ctx),
		});
	});
	pi.on("session_shutdown", () => {
		stopForwardingServer({ removeRoot: true });
	});
}
