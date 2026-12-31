import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { FileSpreadsheetIcon, TriangleAlertIcon } from "lucide-react";
import { useEffect, useState } from "react";

import { KernelError, type DomainObjectHandle } from "@kilo-desktop/kernel";
import { useDomainObject, useDomainObjectState } from "@kilo-desktop/kernel/web";
import { toolResultText, type ToolRendererProps } from "@kilo-desktop/plugin-chat/contracts";
import { Chats } from "@kilo-desktop/plugin-core/contracts";
import { Alert, AlertDescription, AlertTitle } from "@kilo-desktop/ui/components/alert";
import { Button } from "@kilo-desktop/ui/components/button";
import { Card, CardContent, CardHeader, CardTitle } from "@kilo-desktop/ui/components/card";
import { uiText } from "@kilo-desktop/ui/lib/locale";
import {
	Workbooks,
	workbookOperationKey,
	workbookToolResult,
	type WorkbookOperation,
	type WorkbookScope,
} from "../contracts";

function actionLabel(toolName: string) {
	if (toolName.endsWith("list_workbooks"))
		return uiText("List Excel workbooks", "列出 Excel 工作簿");
	if (toolName.endsWith("create_workbook"))
		return uiText("Create an Excel workbook", "创建 Excel 工作簿");
	if (toolName.endsWith("read_range")) return uiText("Read Excel cells", "读取 Excel 单元格");
	return uiText("Edit Excel workbook", "编辑 Excel 表格");
}

type OperationStatus = Exclude<WorkbookOperation, { kind: "waiting" }>;

function operationLabel(operation: OperationStatus, historical: boolean) {
	switch (operation.kind) {
		case "preparing":
			return uiText("Preparing Excel changes…", "正在准备 Excel 更改…");
		case "writing-original":
			return uiText(`Updating ${operation.name}…`, `正在更新 ${operation.name}…`);
		case "writing-copy":
			return uiText("Saving a copy…", "正在保存副本…");
		case "choose-copy":
			return uiText(
				"Choose a new filename in the Save As dialog.",
				"请在系统另存为窗口中选一个新文件名。",
			);
		case "draft":
			return historical
				? uiText(
						`Prepared a draft of ${operation.workbook.name}.`,
						`已准备 ${operation.workbook.name} 的草稿。`,
					)
				: uiText(
						`${operation.workbook.name} has not been written to disk.`,
						`${operation.workbook.name} 尚未写入磁盘。`,
					);
		case "saved":
			return `${savedLabel(operation.saved.kind)} ${operation.saved.name}`;
		case "cancelled":
			return uiText("Operation cancelled. No changes were written.", "操作已取消，未写入更改。");
		case "conflict":
			return uiText(
				"The original changed or can no longer be verified. Attach the latest version to try again. No changes were written.",
				"原件已变更或无法核验。请重新附加最新版本后再试；本次未写入更改。",
			);
		case "failed":
			return operation.message;
	}
}

function savedLabel(kind: "original" | "copy") {
	return kind === "original"
		? uiText("Saved to the original file:", "已保存到原文件：")
		: uiText("Saved as a copy:", "已另存为副本：");
}

function SavedFileUnavailable() {
	return (
		<p className="mt-1">
			{uiText(
				"Open this file from its saved location instead.",
				"此卡片无法直接打开文件，请到保存的位置打开。",
			)}
		</p>
	);
}

function Countdown({ deadline }: { deadline: number }) {
	const [seconds, setSeconds] = useState(() =>
		Math.max(0, Math.ceil((deadline - Date.now()) / 1000)),
	);
	useEffect(() => {
		const timer = window.setInterval(
			() => setSeconds(Math.max(0, Math.ceil((deadline - Date.now()) / 1000))),
			250,
		);
		return () => window.clearInterval(timer);
	}, [deadline]);
	return (
		<span className="tabular-nums" role="timer">
			{uiText(`${seconds}s left`, `剩余 ${seconds} 秒`)}
		</span>
	);
}

function historicalOperation(result: unknown): OperationStatus | null {
	let decoded = workbookToolResult.safeParse(result);
	if (!decoded.success) {
		try {
			decoded = workbookToolResult.safeParse(JSON.parse(toolResultText(result)));
		} catch {
			return null;
		}
	}
	if (!decoded.success) return null;
	const { workbook, saved, cancelled } = decoded.data;
	if (cancelled) return { kind: "cancelled" };
	return saved ? { kind: "saved", workbookId: workbook.id, saved } : { kind: "draft", workbook };
}

function WorkbookLockWarning({
	operation,
	cancelling,
	onCancel,
}: {
	operation: Extract<WorkbookOperation, { kind: "waiting" }>;
	cancelling: boolean;
	onCancel: () => void;
}) {
	return (
		<>
			<Alert className="border-warning/60 bg-warning-surface py-3">
				<TriangleAlertIcon className="text-warning-foreground!" aria-hidden="true" />
				<AlertTitle className="font-semibold" role="heading" aria-level={4}>
					{uiText("Excel file is in use", "Excel 文件正被占用")}
				</AlertTitle>
				<AlertDescription className="text-card-foreground flex flex-col gap-1.5">
					<strong className="break-all">{operation.name}</strong>
					<div>
						{uiText(
							"Save and close this file in Excel to let Kilo update the original. If it stays in use, Kilo will save the changes to a copy instead.",
							"请在 Excel 中保存并关闭此文件，Kilo 才能更新原文件。如果到时仍被占用，更改将保存到副本。",
						)}
					</div>
				</AlertDescription>
			</Alert>
			<div className="flex flex-wrap items-center gap-3">
				<Countdown key={operation.deadline} deadline={operation.deadline} />
				<Button
					type="button"
					variant="outline"
					size="sm"
					disabled={cancelling}
					data-qa-id="office-workbook-cancel"
					onClick={onCancel}
				>
					{uiText("Cancel edit", "取消编辑")}
				</Button>
			</div>
		</>
	);
}

type CardAction =
	| { kind: "cancel"; cancelId: string }
	| { kind: "save"; id: string; revision: number }
	| { kind: "open"; id: string; outputId: string };

function WorkbookOperationContent({
	handle,
	scope,
	callId,
	result,
	fallback,
}: {
	handle: DomainObjectHandle<typeof Workbooks>;
	scope: WorkbookScope;
	callId: string;
	result: unknown;
	fallback: string;
}) {
	const revision = useDomainObjectState(
		Workbooks,
		(state) => state.updates[workbookOperationKey(scope.chatId, callId)],
	);
	const chatSessionId = useDomainObjectState(
		Chats,
		(state) => state.chats[scope.chatId]?.workSessionId,
	);
	const queryClient = useQueryClient();
	const queryKey = ["office", "operation", scope.chatId, callId];
	const status = useQuery({
		queryKey: [...queryKey, scope.workSessionId, chatSessionId, revision],
		queryFn: () => handle.methods.operation({ chatId: scope.chatId, callId }),
	});
	const operation = status.data?.operation;
	const shownOperation = operation ?? historicalOperation(result);
	const saved = shownOperation?.kind === "saved" ? shownOperation : null;
	const output = saved?.saved.outputId
		? { ...scope, id: saved.workbookId, outputId: saved.saved.outputId }
		: null;
	const availability = useQuery({
		queryKey: ["office", "saved-output", output, chatSessionId],
		enabled: output !== null,
		queryFn: () => (output ? handle.methods.canOpenOutput(output) : { available: false }),
	});
	const canOpen = availability.data?.available && !availability.isError;
	const outputUnavailable =
		saved &&
		(output
			? availability.isError || availability.data?.available === false
			: status.isSuccess || status.isError);
	const open =
		output && canOpen
			? () => action.mutate({ kind: "open", id: output.id, outputId: output.outputId })
			: null;
	const action = useMutation({
		mutationFn: async (action: CardAction) => {
			switch (action.kind) {
				case "cancel":
					await handle.methods.cancel({ chatId: scope.chatId, callId, cancelId: action.cancelId });
					break;
				case "save":
					await handle.methods.save({
						...scope,
						callId,
						id: action.id,
						revision: action.revision,
						mode: "copy",
					});
					break;
				case "open": {
					const { opened } = await handle.methods.openOutput({
						...scope,
						id: action.id,
						outputId: action.outputId,
					});
					if (!opened) throw new Error();
					return "opened";
				}
			}
		},
		onSettled: (_data, _error, action) => {
			if (action.kind !== "open") return queryClient.invalidateQueries({ queryKey });
		},
	});
	return (
		<CardContent className="flex flex-col items-start gap-3">
			{shownOperation?.kind === "waiting" ? (
				<WorkbookLockWarning
					operation={shownOperation}
					cancelling={action.isPending}
					onCancel={() => action.mutate({ kind: "cancel", cancelId: shownOperation.cancelId })}
				/>
			) : saved ? (
				<div className="min-w-0 wrap-break-word">
					<p role="status">
						{savedLabel(saved.saved.kind)}{" "}
						{open ? (
							<button
								type="button"
								className="text-info-foreground max-w-full cursor-pointer text-start wrap-break-word underline underline-offset-2 disabled:cursor-default"
								disabled={action.isPending}
								data-qa-id="office-workbook-output-link"
								onClick={open}
							>
								{saved.saved.name}
							</button>
						) : (
							saved.saved.name
						)}
					</p>
					{saved.saved.kind === "copy" ? (
						<p>{uiText("The original file was not changed.", "原文件没有改动。")}</p>
					) : null}
					{saved.saved.openFailed && !outputUnavailable && action.data !== "opened" ? (
						<p>
							{uiText("Saved, but could not open automatically.", "文件已保存，但未能自动打开。")}
						</p>
					) : null}
					{outputUnavailable ? <SavedFileUnavailable /> : null}
				</div>
			) : (
				<p className="wrap-break-word" role="status">
					{shownOperation ? operationLabel(shownOperation, !operation) : fallback}
				</p>
			)}
			{operation?.kind === "draft" ? (
				<Button
					type="button"
					variant="outline"
					size="xs"
					disabled={action.isPending}
					data-qa-id="office-workbook-save-copy"
					onClick={() =>
						action.mutate({
							kind: "save",
							id: operation.workbook.id,
							revision: operation.workbook.revision,
						})
					}
				>
					{uiText("Save As…", "另存为…")}
				</Button>
			) : null}
			{open ? (
				<Button
					type="button"
					variant="outline"
					size="xs"
					disabled={action.isPending}
					data-qa-id="office-workbook-open-output"
					onClick={open}
				>
					{uiText("Open file", "打开文件")}
				</Button>
			) : null}
			{action.error ? (
				<p role="alert">
					{action.variables?.kind === "open"
						? uiText(
								"Could not open the file. It may have moved or changed, or your system may not have an app for .xlsx files.",
								"打不开文件。文件可能已移动或改动，或者系统没有设置打开 .xlsx 的应用。",
							)
						: action.error instanceof KernelError
							? action.error.message
							: uiText("Could not finish the workbook action.", "无法完成工作簿操作。")}
				</p>
			) : null}
		</CardContent>
	);
}

function toolStatusLabel({ status, isError }: ToolRendererProps) {
	if (isError || status.type === "incomplete") return uiText("Not completed", "未完成");
	if (status.type === "running" || status.type === "requires-action") {
		return uiText("In progress", "进行中");
	}
	return uiText("Completed", "已完成");
}

export function WorkbookReadToolCall(props: ToolRendererProps) {
	return (
		<div
			className="text-muted-foreground flex flex-wrap items-center gap-2 py-1 text-sm"
			data-qa-id="office-workbook-tool-call"
		>
			<FileSpreadsheetIcon className="size-3.5 shrink-0" aria-hidden="true" />
			<span>{actionLabel(props.toolName)}</span>
			<span className="text-xs">{toolStatusLabel(props)}</span>
		</div>
	);
}

export function WorkbookWriteToolCall(props: ToolRendererProps) {
	const { toolName, chatId, workSessionId, toolCallId, result } = props;
	const workbooks = useDomainObject(Workbooks);
	const fallback = toolStatusLabel(props);
	const history = workbooks && chatId && workSessionId ? null : historicalOperation(result);
	return (
		<Card className="my-2 min-w-0" data-qa-id="office-workbook-tool-call">
			<CardHeader>
				<CardTitle className="flex items-center gap-2" role="heading" aria-level={3}>
					<FileSpreadsheetIcon className="size-4 shrink-0" aria-hidden="true" />
					{actionLabel(toolName)}
				</CardTitle>
			</CardHeader>
			{workbooks && chatId && workSessionId ? (
				<WorkbookOperationContent
					key={workbookOperationKey(chatId, toolCallId)}
					handle={workbooks}
					scope={{ chatId, workSessionId }}
					callId={toolCallId}
					result={result}
					fallback={fallback}
				/>
			) : (
				<CardContent className="wrap-break-word">
					{history ? operationLabel(history, true) : fallback}
					{history?.kind === "saved" ? <SavedFileUnavailable /> : null}
				</CardContent>
			)}
		</Card>
	);
}
