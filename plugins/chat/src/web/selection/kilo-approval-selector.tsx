import { uiText } from "@kilo-desktop/ui/lib/locale";
import { FastForwardIcon, HandIcon } from "lucide-react";

import { useDomainObject, useDomainObjectState } from "@kilo-desktop/kernel/web";

import {
	AutoApprove,
	type ApprovalMode,
	type ComposerActionImplementation,
	type ComposerActionMenu,
	type ComposerActionStateProps,
} from "../../contracts";

const APPROVAL_MODES = [
	{
		id: "manual",
		label: uiText("Manually approve", "手动批准"),
		shortLabel: uiText("Manual", "手动"),
		icon: HandIcon,
	},
	{
		id: "auto",
		label: uiText("Automatically approve", "自动批准"),
		shortLabel: uiText("Auto", "自动"),
		icon: FastForwardIcon,
	},
] as const;

const selectMode = (state: { mode: ApprovalMode }) => state.mode;

/** The approval picker: whether permission requests are answered for the person. */
function ApprovalMenu({ children }: ComposerActionStateProps<ComposerActionMenu>) {
	const autoApprove = useDomainObject(AutoApprove);
	const mode = useDomainObjectState(AutoApprove, selectMode) ?? "manual";
	const selected = APPROVAL_MODES.find((entry) => entry.id === mode) ?? APPROVAL_MODES[0];
	return children({
		label: selected.shortLabel,
		icon: selected.icon,
		ariaLabel: uiText(`Approval mode: ${selected.shortLabel}`, `批准模式：${selected.shortLabel}`),
		disabled: !autoApprove,
		value: mode,
		align: "end",
		items: APPROVAL_MODES.map(({ id, label, icon }) => ({ id, label, icon })),
		select: (id) =>
			void autoApprove?.methods
				.setMode({ mode: id === "auto" ? "auto" : "manual" })
				.catch(() => undefined),
	});
}

/** kilo.chat's approval picker, through its own `composer-action` point. */
export const approvalAction: ComposerActionImplementation = {
	kind: "menu",
	Menu: ApprovalMenu,
};
