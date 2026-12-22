/**
 * The fence session posture: the converged surface behind /fence and
 * the cross-process stamp (PI-7)
 *
 * The /fence runtime state used to live in a closure inside
 * workspace-fence.ts, invisible to the two readers outside that
 * extension: the subagent spawn site (which stamps each child's env
 * at dispatch) and the fence-ask entry (whose UI ruling branch must
 * pend forwarded asks while the parent is disarmed). pi evaluates
 * each extension entrypoint's modules in a fresh jiti instance
 * (moduleCache: false), so module-level state and closures fork per
 * entrypoint; the posture therefore converges on globalThis, the
 * established in-repo precedent (grant-ledger's getFenceAskState,
 * serve.ts's __piFenceAskServer, registry.ts). The fence factory
 * seeds the converged posture at registration from the launch floor
 * plus the inherited posture env, the /fence command stays the only
 * mutator, the spawn site and the resolver read it, and suites reset
 * it (the resetFenceAskState pattern). Uninitialized reads default to
 * armed, so a process where the fence extension never registered
 * keeps the conservative posture.
 *
 * The env contract: PISCOPE_FENCE_POSTURE carries the parent's
 * posture at spawn, with the values off and on. The exact value off
 * disarms; on, absent, empty, or any other value arms, so a foreign
 * value fails closed toward the conservative armed posture. The spawn
 * site stamps both states explicitly, overwriting any inherited stale
 * value, so a nested dispatch can never leak a grandparent's posture
 * into a grandchild. FENCE_DISABLE stays the launch floor and beats
 * the stamp: the factory seeds disarmed when either source says off,
 * but only FENCE_DISABLE makes /fence on refuse; the stamp alone is a
 * re-armable initial state. Spoof surface: the stamp is written only
 * by the parent's trusted spawn site reading in-process state the
 * child cannot reach, the child's env is fixed at exec, and no
 * child-reachable surface (forwarded ask fields, request or response
 * files) feeds this module.
 *
 * This module is dependency-free beside ask-wire.ts so every
 * extension instance can load it without dragging the fence module
 * graph along.
 */

/** Child env key carrying the spawning parent's fence posture. */
export const FENCE_POSTURE_ENV = "PISCOPE_FENCE_POSTURE";

/** The disarmed posture value; the only env value that disarms. */
const POSTURE_OFF = "off";

/** The armed posture value; the stamp's armed spelling. */
const POSTURE_ON = "on";

/** The two posture values the stamp and the codec speak. */
export type FencePostureValue = typeof POSTURE_OFF | typeof POSTURE_ON;

/** The converged session posture slot: one boolean, mutated in place. */
interface SessionFencePosture {
	disarmed: boolean;
}

declare global {
	// Language-level escape required by the cross-extension contract: pi
	// gives every extension entrypoint a fresh module instance (jiti,
	// moduleCache: false), so the posture must live on globalThis, which
	// no module system scopes.
	var __piFenceSessionPosture: SessionFencePosture | undefined;
}

function sessionFencePosture(): SessionFencePosture {
	globalThis.__piFenceSessionPosture ??= { disarmed: false };
	return globalThis.__piFenceSessionPosture;
}

/**
 * Whether an inherited PISCOPE_FENCE_POSTURE value disarms: the exact
 * value off disarms; on, absent, empty, or any other value arms, so a
 * foreign value fails closed toward the armed posture.
 */
export function inheritedPostureDisarms(env: NodeJS.ProcessEnv = process.env): boolean {
	return env[FENCE_POSTURE_ENV] === POSTURE_OFF;
}

/**
 * The registration-time seed: the fence factory calls this once per
 * invocation from the launch floor plus the inherited posture, so a
 * runtime replacement (/reload, /new, /resume, /fork re-run the
 * factory) re-seeds from the launch-or-inherited posture and never
 * carries the previous session's toggled state across.
 */
export function seedSessionFencePosture(disarmed: boolean): void {
	sessionFencePosture().disarmed = disarmed;
}

/**
 * The runtime mutator: the /fence command is the only caller, so no
 * agent tool call can flip the posture and every posture change is
 * the user's own typed word.
 */
export function setSessionFencePosture(disarmed: boolean): void {
	sessionFencePosture().disarmed = disarmed;
}

/**
 * Whether the converged session posture is disarmed: the read the
 * fence handler consults first on every gated call, the spawn site
 * consults at dispatch, and the ask serving loop's UI branch consults
 * per tick. Uninitialized defaults to armed.
 */
export function sessionFencePostureDisarmed(): boolean {
	return sessionFencePosture().disarmed;
}

/**
 * Reset the converged posture to the armed default, keeping the state
 * object's identity. Suite isolation hook: production posture lives
 * for the process lifetime and nothing in production resets it.
 */
export function resetSessionFencePosture(): void {
	sessionFencePosture().disarmed = false;
}

/**
 * The posture value stamping into a child env: the current converged
 * posture spelled in the env contract's vocabulary, so the spawn site
 * writes both states explicitly and an inherited stale value can
 * never leak through a spread.
 */
export function buildChildPostureEnvValue(): FencePostureValue {
	return sessionFencePostureDisarmed() ? POSTURE_OFF : POSTURE_ON;
}

/**
 * The child env fragment for one dispatch: exactly the posture key
 * under FENCE_POSTURE_ENV with the current converged posture's value.
 * The spawn site spreads this after process.env, so the stamp
 * overwrites whatever inherited value the process env carried.
 */
export function childPostureEnvFragment(): Record<string, string> {
	return { [FENCE_POSTURE_ENV]: buildChildPostureEnvValue() };
}
