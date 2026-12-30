import { createContext } from "react";

import type { ApprovalMode } from "../../contracts";

export const DraftApprovalContext = createContext<{
	mode: ApprovalMode;
	setMode: (mode: ApprovalMode) => void;
} | null>(null);
