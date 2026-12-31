import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { page } from "vitest/browser";

import { definePlugin } from "@kilo-desktop/kernel";
import { createPluginHost, type PluginHost } from "@kilo-desktop/kernel/testing/plugin-host";
import { KernelProvider, RenderContribution } from "@kilo-desktop/kernel/web";
import {
	CHAT_DEFINITIONS,
	ToolRenderer,
	type ToolRendererImplementation,
	type ToolRendererProps,
} from "@kilo-desktop/plugin-chat/contracts";
import chatManifest from "@kilo-desktop/plugin-chat/plugin.json";
import { CORE_DEFINITIONS, toolWireName } from "@kilo-desktop/plugin-core/contracts";
import coreManifest from "@kilo-desktop/plugin-core/plugin.json";
import { WORK_SESSIONS_DEFINITIONS } from "@kilo-desktop/plugin-work-sessions/contracts";
import workSessionsManifest from "@kilo-desktop/plugin-work-sessions/plugin.json";

import manifest from "../../plugin.json";
import {
	OFFICE_DEFINITIONS,
	Workbooks,
	workbookOperationKey,
	type WorkbookOperation,
} from "../contracts";
import { officeWebEntry } from "./index";

const chatId = "chat-a";
const callId = "excel-edit";
const cancelId = "277dde45-9dae-4998-aba6-a5c9c428a463";
const writeTool = "kilo.office/stage_changes";
let host: PluginHost | undefined;

afterEach(async () => {
	cleanup();
	await host?.dispose();
	host = undefined;
});

async function renderEdit(
	overrides: Partial<ToolRendererProps> = {},
	{
		outputAvailable = true,
		restored = null,
	}: { outputAvailable?: boolean; restored?: WorkbookOperation | null } = {},
) {
	let operation = restored;
	const openOutput = vi.fn(
		(_input: { chatId: string; workSessionId: string; id: string; outputId: string }) => ({
			opened: true,
		}),
	);
	let publishOperation: (next: WorkbookOperation) => void = () => {};
	const cancel = vi.fn((_input: { chatId: string; callId: string; cancelId: string }) => ({
		cancelled: true,
	}));
	const main = definePlugin({
		register(sdk) {
			sdk.domainObjects.provide(Workbooks, (ctx) => {
				let revision = 0;
				publishOperation = (next) => {
					operation = next;
					ctx.setState({ updates: { [workbookOperationKey(chatId, callId)]: ++revision } });
				};
				return {
					initialState: { updates: {} },
					methods: {
						attach: () => {
							throw new Error("Unexpected attach");
						},
						operation: () => ({ operation }),
						cancel: (input) => {
							publishOperation({ kind: "cancelled" });
							return cancel(input);
						},
						list: () => ({ workbooks: [] }),
						save: () => ({ workbook: null }),
						canOpenOutput: () => ({ available: outputAvailable }),
						openOutput,
						previewWorkspace: () => {
							throw new Error("Unexpected preview");
						},
					},
				};
			});
		},
	});
	host = await createPluginHost([
		{ manifest: coreManifest, definitions: CORE_DEFINITIONS },
		{ manifest: workSessionsManifest, definitions: WORK_SESSIONS_DEFINITIONS },
		{ manifest: chatManifest, definitions: CHAT_DEFINITIONS },
		{ manifest, definitions: OFFICE_DEFINITIONS, main, web: officeWebEntry },
	]);
	const contribution = host.renderer.extensions
		.list(ToolRenderer)
		.find(({ metadata }) => metadata.tools.includes(writeTool))!;
	const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	const props: ToolRendererProps = {
		chatId,
		workSessionId: "session-a",
		toolCallId: callId,
		toolName: toolWireName(writeTool),
		args: {},
		argsText: "{}",
		status: { type: "running" },
		Original: () => null,
		...overrides,
	};
	render(
		<QueryClientProvider client={queryClient}>
			<KernelProvider kernel={host.renderer}>
				<RenderContribution
					contribution={contribution}
					props={props}
					select={(renderer: ToolRendererImplementation) => renderer.component}
				/>
			</KernelProvider>
		</QueryClientProvider>,
	);
	return { publishOperation, cancel, contribution, openOutput };
}

it("shows a live Excel lock warning and reports that cancelling wrote nothing", async () => {
	const { publishOperation, cancel, contribution } = await renderEdit();
	await expect.element(page.getByText("Edit Excel workbook")).toBeVisible();
	publishOperation({
		kind: "waiting",
		deadline: Date.now() + 20_000,
		name: "Booking.xlsx",
		cancelId,
	});

	const warning = page.getByRole("alert");
	await expect
		.element(warning.getByRole("heading", { name: "Excel file is in use" }))
		.toBeVisible();
	await expect.element(warning.getByText("Booking.xlsx", { exact: true })).toBeVisible();
	await expect.element(warning.getByText(/Save and close this file in Excel/)).toBeVisible();
	await expect.element(page.getByRole("timer")).toMatchTextContent(/\d+s left/);
	await page.getByRole("button", { name: "Cancel edit" }).click();

	await expect.element(page.getByRole("status")).toMatchTextContent(/No changes were written\./);
	await expect.element(warning).not.toBeInTheDocument();
	await expect.element(page.getByRole("button", { name: "Open file" })).not.toBeInTheDocument();
	expect(cancel).toHaveBeenCalledWith({ chatId, callId, cancelId });
	expect(contribution.metadata.standalone).toBe(true);
});

const savedWorkbookId = "8ed53448-f67f-47f0-b5fc-fa6fc3eddf52";
const savedOutputId = "8ed53448-f67f-47f0-b5fc-fa6fc3eddf53";
const draftResult = {
	workbook: {
		id: savedWorkbookId,
		name: "Booking.xlsx",
		revision: 1,
		sheets: ["Sheet1"],
		changed: 0,
		changes: [],
		formulas: [],
		outputName: null,
	},
};

it("opens the saved original from both the filename and the button on a replayed card", async () => {
	const id = savedWorkbookId;
	const outputId = savedOutputId;
	const name = "Booking.xlsx";
	const { openOutput } = await renderEdit({
		status: { type: "complete" },
		result: {
			workbook: { ...draftResult.workbook, outputName: name },
			saved: { kind: "original", name, outputId },
		},
	});

	const filename = page.getByRole("button", { name, exact: true });
	await expect.element(filename).toBeVisible();
	await expect.element(page.getByRole("status")).toMatchTextContent(/Saved to the original file/);
	await filename.click();
	await page.getByRole("button", { name: "Open file", exact: true }).click();
	await expect.poll(() => openOutput.mock.calls.length).toBe(2);
	expect(openOutput).toHaveBeenNthCalledWith(
		1,
		{ chatId, workSessionId: "session-a", id, outputId },
		expect.anything(),
	);
	expect(openOutput.mock.calls[1]).toEqual(openOutput.mock.calls[0]);

	openOutput.mockReturnValueOnce({ opened: false });
	await filename.click();
	await expect.element(page.getByRole("alert")).toMatchTextContent(/Could not open the file/);
});

it("reports a failed automatic open without hiding the saved file or its retry action", async () => {
	const { publishOperation, openOutput } = await renderEdit();
	publishOperation({
		kind: "saved",
		workbookId: savedWorkbookId,
		saved: { kind: "original", name: "Booking.xlsx", outputId: savedOutputId, openFailed: true },
	});
	await expect
		.element(page.getByRole("status"))
		.toHaveTextContent("Saved to the original file: Booking.xlsx");
	const warning = page.getByText("Saved, but could not open automatically.");
	await expect.element(warning).toBeVisible();
	expect(openOutput).not.toHaveBeenCalled();
	await page.getByRole("button", { name: "Open file", exact: true }).click();
	await expect.element(warning).not.toBeInTheDocument();
	expect(openOutput).toHaveBeenCalledTimes(1);
});

it("shows an expired copy receipt without offering to open it", async () => {
	const { publishOperation, openOutput } = await renderEdit({}, { outputAvailable: false });
	publishOperation({
		kind: "saved",
		workbookId: "8ed53448-f67f-47f0-b5fc-fa6fc3eddf52",
		saved: {
			kind: "copy",
			name: "Booking copy.xlsx",
			outputId: "8ed53448-f67f-47f0-b5fc-fa6fc3eddf53",
		},
	});
	await expect
		.element(page.getByRole("status"))
		.toHaveTextContent("Saved as a copy: Booking copy.xlsx");
	await expect
		.element(page.getByRole("button", { name: "Booking copy.xlsx" }))
		.not.toBeInTheDocument();
	await expect.element(page.getByRole("button", { name: "Open file" })).not.toBeInTheDocument();
	await expect
		.element(page.getByText("Open this file from its saved location instead."))
		.toBeVisible();
	expect(openOutput).not.toHaveBeenCalled();
});

it("restores a manual Save As result over its historical draft", async () => {
	const name = "Booking copy.xlsx";
	const { openOutput } = await renderEdit(
		{ status: { type: "complete" }, result: draftResult },
		{
			restored: {
				kind: "saved",
				workbookId: savedWorkbookId,
				saved: { kind: "copy", name, outputId: savedOutputId },
			},
		},
	);
	await expect.element(page.getByRole("status")).toHaveTextContent(`Saved as a copy: ${name}`);
	await expect.element(page.getByRole("button", { name, exact: true })).toBeVisible();
	await page.getByRole("button", { name: "Open file", exact: true }).click();
	expect(openOutput).toHaveBeenCalledWith(
		{ chatId, workSessionId: "session-a", id: savedWorkbookId, outputId: savedOutputId },
		expect.anything(),
	);
});

it("explains where to open a legacy saved file with no output ID", async () => {
	const { openOutput } = await renderEdit({
		status: { type: "complete" },
		result: { ...draftResult, saved: { kind: "original", name: "Booking.xlsx" } },
	});
	await expect
		.element(page.getByRole("status"))
		.toHaveTextContent("Saved to the original file: Booking.xlsx");
	await expect
		.element(page.getByText("Open this file from its saved location instead."))
		.toBeVisible();
	await expect.element(page.getByRole("button", { name: "Open file" })).not.toBeInTheDocument();
	await expect.element(page.getByRole("button", { name: "Booking.xlsx" })).not.toBeInTheDocument();
	expect(openOutput).not.toHaveBeenCalled();
});
