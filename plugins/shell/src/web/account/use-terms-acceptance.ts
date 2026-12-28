import { useState } from "react";

import { useDomainObject, useDomainObjectState } from "@kilo-desktop/kernel/web";
import {
	KILO_TERMS_VERSION,
	KiloTerms,
	type TermsState,
} from "@kilo-desktop/plugin-core/contracts";

const pendingTerms = (state: TermsState) => !state.accepted;

export function useTermsAcceptance(onAccepted?: () => void) {
	const terms = useDomainObject(KiloTerms);
	const pending = useDomainObjectState(KiloTerms, pendingTerms);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);

	const accept = async () => {
		if (!terms || busy) return;
		setBusy(true);
		setError(null);
		try {
			await terms.methods.accept({ version: KILO_TERMS_VERSION });
			onAccepted?.();
		} catch {
			setError("Could not save your acceptance. Try again.");
		}
		setBusy(false);
	};

	return { pending, busy, error, accept };
}
