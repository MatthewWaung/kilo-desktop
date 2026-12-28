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
		if (!terms || busy) return false;
		setBusy(true);
		setError(null);
		try {
			await terms.methods.accept({ version: KILO_TERMS_VERSION });
		} catch {
			setError("Could not save your acceptance. Try again.");
			setBusy(false);
			return false;
		}
		setBusy(false);
		onAccepted?.();
		return true;
	};

	return { pending, busy, error, accept };
}
