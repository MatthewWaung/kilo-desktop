import { mainHost, type KvStore, type PluginSdk } from "@kilo-desktop/kernel";

import {
	isOnboardingFinished,
	ONBOARDING_VERSION,
	Onboarding,
	type OnboardingState,
} from "../contracts";

const SKIPPED: OnboardingState = { outcome: "skipped", version: ONBOARDING_VERSION };

interface OnboardingStore extends Record<string, unknown> {
	onboarding: OnboardingState;
	/** Origin's (kilo-ui's) outcome was taken over (once). */
	importedFromOrigin?: boolean;
}

export interface OnboardingOptions {
	/** Opt in to the first-run tour in test hosts. */
	readonly showOnboarding?: boolean;
	/** Reads the outcome origin's kilo-ui saved; null when there is none. */
	readonly readOriginOnboarding?: (sdk: PluginSdk) => string | null;
	/** Called whenever onboarding is shown, completed, or skipped. */
	readonly onEvent?: (
		event: "onboarding-shown" | "onboarding-completed" | "onboarding-skipped",
	) => void;
}

/**
 * Persists whether onboarding was finished or skipped (kilo.shell's kv). The
 * renderer host decides when to show it; analytics come from the events.
 * Normal launches open home directly. Report a skipped tour for unfinished
 * profiles without writing an outcome or emitting a user action. Packaged
 * tests opt in with `KILO_SKIP_ONBOARDING=0` or bypass storage with `1`.
 */
export function provideOnboarding(sdk: PluginSdk, options: OnboardingOptions = {}): void {
	const override = globalThis.process?.env?.["KILO_SKIP_ONBOARDING"];
	const skipForE2e = override === "1";
	const showOnboarding = options.showOnboarding ?? override === "0";
	const store = skipForE2e
		? undefined
		: mainHost(sdk).storage.kv<OnboardingStore>({
				namespace: "onboarding",
				defaults: { onboarding: { outcome: null, version: null } },
			});
	const readOrigin = options.readOriginOnboarding;
	if (store && readOrigin) {
		try {
			importOriginOnboarding(store, () => readOrigin(sdk));
		} catch (error) {
			sdk.logger.warn(
				`Could not import origin's onboarding outcome; will try again next launch: ${error instanceof Error ? error.message : String(error)}`,
			);
		}
	}

	sdk.domainObjects.provide(Onboarding, (ctx) => {
		function record(outcome: "completed" | "skipped"): void {
			const next: OnboardingState = { outcome, version: ONBOARDING_VERSION };
			store?.set({ onboarding: next });
			ctx.setState(next);
			ctx.emit(outcome, {});
			options.onEvent?.(outcome === "completed" ? "onboarding-completed" : "onboarding-skipped");
		}
		const saved = store?.get("onboarding") ?? SKIPPED;
		return {
			initialState: showOnboarding || isOnboardingFinished(saved) ? saved : SKIPPED,
			methods: {
				complete: () => record("completed"),
				skip: () => record("skipped"),
				markShown: () => {
					ctx.emit("shown", {});
					options.onEvent?.("onboarding-shown");
				},
			},
		};
	});
}

/**
 * Takes over origin's flat `{outcome, closedAt, version}` record once, without
 * overwriting an outcome recorded here. Origin's records written before
 * versioning have no `version`; null keeps them at v1, as origin read them.
 */
function importOriginOnboarding(store: KvStore<OnboardingStore>, read: () => string | null): void {
	if (store.get("importedFromOrigin") === true) return;
	const origin = parseOrigin(read());
	const adopt = origin !== null && store.get("onboarding").outcome === null;
	store.set({ ...(adopt ? { onboarding: origin } : {}), importedFromOrigin: true });
}

function parseOrigin(raw: string | null): OnboardingState | null {
	if (raw === null) return null;
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch {
		return null;
	}
	if (typeof parsed !== "object" || parsed === null) return null;
	const { outcome, version } = parsed as Record<string, unknown>;
	if (outcome !== "completed" && outcome !== "skipped") return null;
	return { outcome, version: typeof version === "number" ? version : null };
}
