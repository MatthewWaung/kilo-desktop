import { FileSpreadsheetIcon } from "lucide-react";

import { definePlugin } from "@kilo-desktop/kernel";
import { AttachmentHandler, ToolRenderer } from "@kilo-desktop/plugin-chat/contracts";
import { PaneKind } from "@kilo-desktop/plugin-work-sessions/contracts";

import { Workbooks, isLegacyWorkbookName, MAX_WORKBOOK_BYTES } from "../contracts/index.js";
import { uiText } from "@kilo-desktop/ui/lib/locale";
import { WorkbookReadToolCall, WorkbookWriteToolCall } from "./WorkbookToolCall.js";
import { WorkbookPane } from "./WorkbookPane.js";

export const officeWebEntry = definePlugin({
	register(sdk) {
		for (const format of ["xlsx", "xls"]) {
			sdk.extensions.implementWith(AttachmentHandler, format, (ctx) => ({
				async attach({ chatId, file, sourceToken }) {
					const workbooks = ctx.domainObjects.get(Workbooks);
					if (!workbooks) throw new Error("Excel attachments require the Desktop app.");
					const local = !!sourceToken;
					if (!local && file.size > MAX_WORKBOOK_BYTES)
						throw new Error(
							uiText(
								"Attachment exceeds 128 MiB. Split it into smaller files and attach them again.",
								"附件超过 128 MiB，请拆分文件后重新添加。",
							),
						);
					const { workbook } = await workbooks.methods.attach({
						chatId,
						name: file.name,
						...(local ? {} : { bytes: new Uint8Array(await file.arrayBuffer()) }),
						...(sourceToken ? { sourceToken } : {}),
					});
					const usage = isLegacyWorkbookName(workbook.name)
						? "This legacy workbook is read-only. You can inspect it with the Excel workbook tools. For edit requests, ask the user to save a copy as .xlsx in Excel and attach the new file to this chat."
						: "For edits to this attachment, use the Office stage_changes tool with this workbook ID, not a path. It can add content in an unused column and copy styles and column width from the adjacent column. Do not search for a same-name file, edit with shell or other tools, or create an alternative copy if Office cannot make the edit. Explain the limitation instead. Report a save only when the Office tool confirms it.";
					return `Excel attachment ${JSON.stringify(workbook.name)} is available in this chat as workbook ID ${workbook.id}. ${usage}`;
				},
			}));
		}
		sdk.extensions.implement(ToolRenderer, "workbook-read", { component: WorkbookReadToolCall });
		sdk.extensions.implement(ToolRenderer, "workbook-write", { component: WorkbookWriteToolCall });
		sdk.extensions.implement(PaneKind, "workbook", {
			component: WorkbookPane,
			icon: FileSpreadsheetIcon,
		});
	},
});
