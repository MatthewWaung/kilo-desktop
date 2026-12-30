import type { FC } from "react";
import { FolderIcon, GitForkIcon } from "lucide-react";

import type { DomainObjectState } from "@kilo-desktop/kernel";
import { useDomainObjectState } from "@kilo-desktop/kernel/web";
import { Workspaces } from "@kilo-desktop/plugin-work-sessions/contracts";

import { useComposerUsageView } from "../usage/use-session-model-usage";
import { ComposerContext as ComposerUsage } from "../usage/composer-context";
import { ComposerActionSlotView, useComposerContext } from "./composer-actions";

const basename = (path: string) =>
	path
		.replace(/[\\/]+$/u, "")
		.split(/[\\/]/u)
		.at(-1) ?? path;

export const ComposerSessionMode: FC<{ isWorktree: boolean; name?: string | undefined }> = ({
	isWorktree,
	name,
}) => {
	const label = isWorktree ? (name ?? "Worktree") : "Local";
	const Icon = isWorktree ? GitForkIcon : FolderIcon;
	return (
		<span
			data-qa-id="kilo-composer-session-mode"
			aria-label={`Session mode ${label}`}
			title={label}
			className="text-foreground/70 flex h-7 min-w-0 items-center gap-1.5 text-xs"
		>
			<Icon className="text-foreground/40 size-3 shrink-0" aria-hidden />
			<span className="truncate">{label}</span>
		</span>
	);
};

/**
 * The strip under a chat's composer: where the chat works (its folder or
 * worktree), branch actions on the left, and usage controls on the right.
 * A new chat in a session already knows where it works, so it shows the
 * strip before its first message, with no usage yet.
 */
export const ComposerFooter: FC = () => {
	const view = useComposerUsageView();
	const { directory, workspaceId } = useComposerContext();
	const workspace = useDomainObjectState(
		Workspaces,
		(state: DomainObjectState<typeof Workspaces>) =>
			state.workspaces.find((candidate) => candidate.id === workspaceId),
	);
	const workspaceDirectory =
		workspace?.folders.find((folder) => folder.isPrimary)?.path ?? workspace?.folders[0]?.path;
	const isWorktree =
		workspaceDirectory !== undefined && directory !== null && directory !== workspaceDirectory;

	return (
		<div
			data-qa-id="kilo-composer-footer"
			className="bg-pane @container relative z-10 flex w-full min-w-0 items-center justify-between gap-2 overflow-visible"
		>
			<div
				aria-hidden
				className="bg-pane pointer-events-none absolute -inset-x-4 -top-1.5 -bottom-1.5"
			/>
			<div className="relative flex min-w-0 flex-1 items-center gap-2 overflow-hidden pl-2.5 @min-[32rem]:gap-4">
				<ComposerSessionMode
					isWorktree={isWorktree}
					name={isWorktree ? basename(directory) : undefined}
				/>
				<ComposerActionSlotView slot="footer" />
			</div>
			{view ? (
				<div className="relative flex shrink-0 items-center">
					<ComposerActionSlotView slot="footer-end" />
					<ComposerUsage
						usage={view.context}
						tokens={view.tokenUsage}
						modelUsage={view.modelUsage}
					/>
				</div>
			) : null}
		</div>
	);
};
