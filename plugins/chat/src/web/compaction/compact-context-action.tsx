import { useAuiState } from "@assistant-ui/react";
import { useState } from "react";

import { uiText } from "@kilo-desktop/ui/lib/locale";

import type {
	ComposerActionButton,
	ComposerActionImplementation,
	ComposerActionStateProps,
} from "../../contracts";
import { useRunClientSlashCommand } from "../slash-commands/client-slash-commands";

function CompactContextIcon({ className }: { readonly className?: string }) {
	return (
		<svg
			className={className}
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			strokeLinecap="round"
			strokeLinejoin="round"
			aria-hidden="true"
		>
			<circle cx="12" cy="12" r="10.5" strokeWidth="1.25" strokeOpacity="0.25" />
			<path d="M12 5v5m-2.5-2.5 2.5 2.5 2.5-2.5M12 19v-5m-2.5 2.5 2.5-2.5 2.5 2.5M5 12h2m2 0h2m2 0h2m2 0h2" />
		</svg>
	);
}

function CompactContextButton({
	children,
	context,
}: ComposerActionStateProps<ComposerActionButton>) {
	const hasMessages = useAuiState((s) => s.thread.messages.length > 0);
	const running = useAuiState((s) => s.thread.isRunning);
	const [pending, setPending] = useState(false);
	const run = useRunClientSlashCommand();
	const disabled = running || pending;
	const tooltip = running
		? uiText("Wait for the agent to finish", "等当前回复结束后再压缩")
		: uiText("Compact context (/compact)", "压缩上下文（/compact）");

	return children({
		icon: CompactContextIcon,
		ariaLabel: uiText("Compact context", "压缩上下文"),
		tooltip,
		hidden: !context.chatId || !hasMessages,
		disabled,
		busy: pending,
		run: () => {
			if (disabled) return;
			setPending(true);
			void run("kilo.chat/compact", { preserveDraft: true }).finally(() => setPending(false));
		},
	});
}

export const compactContextAction: ComposerActionImplementation = {
	kind: "action",
	Button: CompactContextButton,
};
