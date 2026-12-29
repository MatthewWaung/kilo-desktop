import { ChevronRightIcon, FolderIcon, FolderOpenIcon, PlusIcon } from "lucide-react";
import type { ReactNode } from "react";

import { Button } from "@kilo-desktop/ui/components/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@kilo-desktop/ui/components/tooltip";
import {
	useWorkspacePickerSource,
	workspaceGlyphColor,
} from "@kilo-desktop/ui/components/workspace-picker";
import { uiText } from "@kilo-desktop/ui/lib/locale";
import { cn } from "@kilo-desktop/ui/lib/utils";

import type { Workspace } from "../../contracts";

export const ALL_WORKSPACES = uiText("All workspaces", "全部工作区");

export function WorkspaceDisclosure({
	label,
	open,
	controls,
	qaId,
	onToggle,
}: {
	label: string;
	open: boolean;
	controls: string;
	qaId: string;
	onToggle: () => void;
}) {
	return (
		<Button
			type="button"
			variant="ghost"
			size="icon-xs"
			aria-label={label}
			aria-expanded={open}
			aria-controls={controls}
			onClick={onToggle}
			data-qa-id={qaId}
			className="group/directory text-muted-foreground shrink-0 rounded-md aria-expanded:bg-transparent aria-expanded:hover:bg-(color:--ghost-hover)"
		>
			<ChevronRightIcon
				aria-hidden
				className="transition-transform group-aria-expanded/directory:rotate-90"
			/>
		</Button>
	);
}

export function WorkspaceFolderHeader({
	workspace,
	focused,
	open,
	onSelect,
	children,
}: {
	workspace: Workspace;
	focused: boolean;
	open: boolean;
	onSelect: () => void;
	children: ReactNode;
}) {
	const FolderGlyph = open ? FolderOpenIcon : FolderIcon;
	return (
		<div
			className={cn(
				"group/workspace-row flex min-w-0 items-center rounded-md pr-1",
				focused ? "bg-state-selected" : "hover:bg-sidebar-accent focus-within:bg-sidebar-accent",
			)}
		>
			<Button
				type="button"
				variant="ghost"
				aria-pressed={focused}
				data-qa-id={`session-list-workspace-link-${workspace.id}`}
				className="h-[30px] min-w-0 flex-1 justify-start gap-2 rounded-md pl-2 font-normal hover:bg-transparent"
				onClick={onSelect}
			>
				<FolderGlyph aria-hidden color={workspaceGlyphColor(workspace.color)} />
				<span className="truncate">{workspace.name}</span>
			</Button>
			{children}
		</div>
	);
}

export function AddWorkspaceButton() {
	const { isUnavailable, openCreate } = useWorkspacePickerSource();
	const label = uiText("New workspace", "新建工作区");
	if (isUnavailable) return null;

	return (
		<Tooltip>
			<TooltipTrigger
				render={
					<Button
						type="button"
						variant="ghost"
						size="icon-xs"
						aria-label={label}
						data-qa-id="session-list-add-workspace"
						className="text-muted-foreground rounded-md"
						onClick={openCreate}
					/>
				}
			>
				<PlusIcon aria-hidden />
			</TooltipTrigger>
			<TooltipContent side="bottom">{label}</TooltipContent>
		</Tooltip>
	);
}
