import { useQuery } from "@tanstack/react-query";

import { useDomainObject } from "@kilo-desktop/kernel/web";
import { FileEntity, type PaneProps } from "@kilo-desktop/plugin-work-sessions/contracts";
import { Badge } from "@kilo-desktop/ui/components/badge";
import { Table, TableBody, TableCell, TableRow } from "@kilo-desktop/ui/components/table";
import { uiText } from "@kilo-desktop/ui/lib/locale";

import { Workbooks, isLegacyWorkbookName } from "../contracts/index.js";

export function WorkbookPane({ pane, workSessionId, visible }: PaneProps) {
	const path = pane.object?.type === FileEntity.id ? pane.object.id : undefined;
	const workbooks = useDomainObject(Workbooks);
	const preview = useQuery({
		queryKey: ["office", "workspace-preview", workSessionId, path],
		queryFn: () => {
			if (!workbooks || !path) throw new Error("Workbook preview is unavailable.");
			return workbooks.methods.previewWorkspace({ workSessionId, path });
		},
		enabled: visible && Boolean(workbooks && path),
		retry: false,
	});
	const header = preview.data?.name ?? pane.title;
	return (
		<section
			className="flex h-full min-h-0 flex-col"
			aria-label={header}
			data-qa-id="office-workbook-preview"
		>
			<header className="border-border flex flex-wrap items-center gap-2 border-b px-4 py-3">
				<h2 className="min-w-0 truncate font-medium" title={header}>
					{header}
				</h2>
				<Badge variant="outline">{uiText("Read-only", "只读")}</Badge>
			</header>
			{!workbooks || !path ? (
				<p className="text-muted-foreground p-4 text-sm">
					{uiText("Workbook preview is unavailable.", "无法预览此工作簿。")}
				</p>
			) : preview.isError ? (
				<p role="alert" className="text-destructive p-4 text-sm">
					{uiText("Could not preview this workbook.", "无法预览此工作簿。")}
				</p>
			) : preview.data ? (
				<div className="flex min-h-0 flex-1 flex-col gap-3 overflow-auto p-4">
					<p className="text-muted-foreground text-xs">
						{preview.data.sheets[0]
							? uiText(
									`First sheet preview: ${preview.data.sheets[0]}`,
									`首张工作表预览：${preview.data.sheets[0]}`,
								)
							: uiText("No worksheets.", "没有工作表。")}
					</p>
					{isLegacyWorkbookName(preview.data.name) ? (
						<p className="text-muted-foreground text-sm">
							{uiText(
								".xls files can only be viewed in Kilo. To edit this workbook, open it in Excel, choose File → Save As → Excel Workbook (.xlsx), then attach the new file to your chat.",
								"Kilo 只能读取和预览 .xls 文件。如需编辑，请在 Excel 中选择「文件 → 另存为 → Excel 工作簿 (.xlsx)」，再将新文件添加到聊天。",
							)}
						</p>
					) : null}
					{preview.data.rows.some((row) => row.length > 0) ? (
						<Table className="w-auto border-collapse" aria-label={preview.data.sheets[0]}>
							<TableBody>
								{preview.data.rows.map((row) => {
									const firstCell = row[0];
									if (!firstCell) return null;
									return (
										<TableRow key={firstCell.address}>
											{row.map(({ address, value, formula }) => {
												const expression = formula
													? formula.startsWith("=")
														? formula
														: `=${formula}`
													: undefined;
												return (
													<TableCell
														className="border-border min-w-24 border"
														key={address}
														title={expression ? `${address}: ${expression}` : address}
													>
														<span className="block max-w-72 truncate">
															{value === null ? expression : String(value)}
														</span>
													</TableCell>
												);
											})}
										</TableRow>
									);
								})}
							</TableBody>
						</Table>
					) : (
						<p className="text-muted-foreground text-sm">
							{uiText("No cells to preview.", "没有可预览的单元格。")}
						</p>
					)}
				</div>
			) : (
				<p role="status" className="text-muted-foreground p-4 text-sm">
					{uiText("Loading preview…", "正在加载预览…")}
				</p>
			)}
		</section>
	);
}
