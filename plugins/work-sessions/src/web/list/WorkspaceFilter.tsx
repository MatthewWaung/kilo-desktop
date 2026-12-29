import { FolderSearchIcon, TriangleAlertIcon } from "lucide-react";

import { uiText } from "@kilo-desktop/ui/lib/locale";
import { Button } from "@kilo-desktop/ui/components/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@kilo-desktop/ui/components/tooltip";
import {
	useWorkspacePicker,
	useWorkspacePickerSource,
	WorkspacePickerRoot,
	WorkspacePickerTrigger,
} from "@kilo-desktop/ui/components/workspace-picker";

const EMPTY_LABEL = uiText("All workspaces", "全部工作区");

/** The session list's workspace focus: `null` is "All workspaces"; `unscopedValue` is "No workspace". */
export function WorkspaceFilter({
	value,
	unscopedValue,
	onValueChange,
}: {
	value: string | null;
	unscopedValue: string;
	onValueChange: (value: string | null) => void;
}) {
	return (
		<div className="shrink-0">
			<WorkspacePickerRoot
				contentAlign="end"
				emptyLabel={EMPTY_LABEL}
				unscopedValue={unscopedValue}
				value={value}
				onValueChange={onValueChange}
			>
				<WorkspaceFilterTrigger />
			</WorkspacePickerRoot>
		</div>
	);
}

function WorkspaceFilterTrigger() {
	const { triggerLabel, active, isUnscoped } = useWorkspacePicker();
	const { hasUnavailableFolders, openEdit } = useWorkspacePickerSource();
	const label = uiText(`Filter by workspace: ${triggerLabel}`, `按工作区筛选：${triggerLabel}`);
	const unavailableFolders = active ? hasUnavailableFolders(active.id) : false;

	return (
		<div className="flex items-center gap-0.5">
			<WorkspacePickerTrigger
				aria-label={label}
				render={
					<Button
						type="button"
						variant="ghost"
						size="icon-xs"
						data-qa-id="session-list-workspace-filter"
						data-active={Boolean(active) || isUnscoped || undefined}
						title={label}
						className="text-muted-foreground data-active:text-sidebar-foreground shrink-0 rounded-md"
					/>
				}
			>
				<FolderSearchIcon aria-hidden />
			</WorkspacePickerTrigger>
			{active && unavailableFolders ? (
				<Tooltip>
					<TooltipTrigger
						render={
							<Button
								type="button"
								variant="ghost"
								size="icon-xs"
								className="text-warning shrink-0"
								data-qa-id="workspace-filter-unavailable-folders-indicator"
								aria-label={`${active.name} has unavailable folders`}
								onClick={() => openEdit(active)}
							/>
						}
					>
						<TriangleAlertIcon aria-hidden />
					</TooltipTrigger>
					<TooltipContent>
						{uiText(
							"Open workspace settings to fix unavailable folders.",
							"打开工作区设置，修复不可用的文件夹。",
						)}
					</TooltipContent>
				</Tooltip>
			) : null}
		</div>
	);
}
