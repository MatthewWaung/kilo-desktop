import { uiText } from "@kilo-desktop/ui/lib/locale";

import type { Workspace } from "../../contracts";
import type { SessionActivity } from "./session-activity";
import type {
	SessionListSection,
	SessionListSectionRow,
	SessionListView,
} from "./session-list-view";

export interface WorkspaceFolderSection {
	readonly workspace: Workspace;
	readonly key: string;
	readonly rows: readonly SessionListSectionRow[];
	readonly note: string | null;
}

function emptyWorkspaceLabel(workspace: Workspace): string {
	return uiText(`No sessions in ${workspace.name}`, `${workspace.name} 中暂无会话`);
}

/**
 * Workspace folders own ordinary sessions in the Status and Workspace views.
 * Keep global shelves and alternate groupings in their own order, and never
 * duplicate a session in the directory and a shelf.
 */
export function arrangeWorkspaceFolders(input: {
	readonly sections: readonly SessionListSection[];
	readonly workspaces: readonly Workspace[];
	readonly activities: Readonly<Record<string, SessionActivity>>;
	readonly view: Pick<SessionListView, "focus" | "status">;
	readonly groupingId: SessionListView["grouping"];
	readonly filteredEmpty: string | null;
}) {
	const { sections, workspaces, activities, view, groupingId, filteredEmpty } = input;
	const showFolderSessions =
		(groupingId === "lifecycle" || groupingId === "workspace") && view.status !== "archived";
	const rowsByWorkspace = new Map<string, SessionListSectionRow[]>(
		workspaces.map(({ id }) => [id, []]),
	);
	const beforeDirectory: SessionListSection[] = [];
	const afterDirectory: SessionListSection[] = [];
	const workspacesWithShelfRows = new Set<string>();
	for (const section of sections) {
		const workspaceRows = section.workspaceId
			? rowsByWorkspace.get(section.workspaceId)
			: undefined;
		if (showFolderSessions && section.tone === "workspace" && workspaceRows) {
			workspaceRows.push(...section.rows);
			continue;
		}
		let shelf = section;
		if (showFolderSessions && section.tone === "active") {
			const rows = section.rows.filter((row) => {
				const id = activities[row.id]?.workspaceId;
				const folderRows = id ? rowsByWorkspace.get(id) : undefined;
				if (!folderRows) return true;
				folderRows.push(row);
				return false;
			});
			if (rows.length === 0) continue;
			shelf = { ...section, rows };
		}
		for (const row of shelf.rows) {
			const id = activities[row.id]?.workspaceId;
			if (id) workspacesWithShelfRows.add(id);
		}
		if (shelf.tone === "pinned" || shelf.tone === "attention") beforeDirectory.push(shelf);
		else afterDirectory.push(shelf);
	}

	const folders: WorkspaceFolderSection[] = workspaces
		.toSorted((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
		.map((workspace) => {
			const rows = rowsByWorkspace.get(workspace.id) ?? [];
			const focused = view.focus === workspace.id;
			let note: string | null = null;
			if (rows.length === 0 && showFolderSessions) {
				if (!focused && view.focus !== null) {
					note = uiText("Workspace is filtered out", "当前未显示此工作区的会话");
				} else if (workspacesWithShelfRows.has(workspace.id)) {
					note = uiText("No other sessions", "暂无其他会话");
				} else {
					note =
						filteredEmpty ??
						(focused ? emptyWorkspaceLabel(workspace) : uiText("No sessions yet", "暂无会话"));
				}
			} else if (focused && sections.length === 0) {
				note = filteredEmpty ?? emptyWorkspaceLabel(workspace);
			} else if (workspacesWithShelfRows.has(workspace.id)) {
				note = uiText("Sessions are grouped below", "会话显示在下方分组中");
			}
			return { workspace, key: `workspace:${workspace.id}`, rows, note };
		});
	return { beforeDirectory, folders, afterDirectory };
}
