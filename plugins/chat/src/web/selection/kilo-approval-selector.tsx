import { useContext } from "react";
import { Chats } from "@kilo-desktop/plugin-core/contracts";
import { toast } from "@kilo-desktop/ui/components/sonner";
import { uiText } from "@kilo-desktop/ui/lib/locale";
import { FastForwardIcon, HandIcon } from "lucide-react";

import { useDomainObject, useDomainObjectState } from "@kilo-desktop/kernel/web";

import {
	AutoApprove,
	approvalModeForChat,
	type ApprovalMode,
	type ComposerActionImplementation,
	type ComposerActionMenu,
	type ComposerActionStateProps,
} from "../../contracts";
import { DraftApprovalContext } from "./draft-approval";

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

function ApprovalMenu({ children, context }: ComposerActionStateProps<ComposerActionMenu>) {
	const autoApprove = useDomainObject(AutoApprove);
	const chats = useDomainObject(Chats);
	const draft = useContext(DraftApprovalContext);
	const chatId = context.chatId;
	const mode =
		useDomainObjectState(AutoApprove, (state) => {
			if (!chatId) return draft?.mode ?? state.mode;
			return approvalModeForChat(state, chatId, (id) => chats?.getState().chats[id]?.parentId);
		}) ?? "manual";
	const selected = APPROVAL_MODES.find((entry) => entry.id === mode) ?? APPROVAL_MODES[0];
	return children({
		label: selected.shortLabel,
		icon: selected.icon,
		ariaLabel: uiText(`Approval mode: ${selected.shortLabel}`, `批准模式：${selected.shortLabel}`),
		disabled: !autoApprove || (!chatId && !draft),
		value: mode,
		align: "end",
		items: APPROVAL_MODES.map(({ id, label, icon }) => ({ id, label, icon })),
		select: (id) => {
			const mode: ApprovalMode = id === "auto" ? "auto" : "manual";
			if (!chatId) {
				draft?.setMode(mode);
				return;
			}
			void autoApprove?.methods.setMode({ mode, chatId }).catch(() => {
				toast.error(uiText("Could not save approval mode", "无法保存批准模式"));
			});
		},
	});
}

/** kilo.chat's approval picker, through its own `composer-action` point. */
export const approvalAction: ComposerActionImplementation = {
	kind: "menu",
	Menu: ApprovalMenu,
};
