import { mkdir, mkdtemp, readFile, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { definePlugin, KernelDialogs, KernelFilePicker } from "@kilo-desktop/kernel";
import {
	createMemoryStorage,
	createTestHost,
	createTestKernelPair,
} from "@kilo-desktop/kernel/testing";
import {
	Chats,
	CORE_DEFINITIONS,
	Tool,
	type ChatSummary,
} from "@kilo-desktop/plugin-core/contracts";
import coreManifest from "@kilo-desktop/plugin-core/plugin.json";
import {
	WORK_SESSIONS_DEFINITIONS,
	WorkSessions,
	Workspaces,
	type Authorization,
	type AuthorizeRule,
} from "@kilo-desktop/plugin-work-sessions/contracts";
import sessionsManifest from "@kilo-desktop/plugin-work-sessions/plugin.json";
import ExcelJS from "exceljs";
import JSZip from "jszip";
import { expect, it, vi } from "vitest";
import * as XLS from "xlsx";
import manifest from "../../plugin.json";
import { OFFICE_DEFINITIONS, Workbooks } from "../contracts";
import { officeMainEntry } from "./index";

const scope = { chatId: "chat", workSessionId: "session" };
const chat: ChatSummary = {
	id: scope.chatId,
	title: "Workbook test",
	directory: null,
	parentId: null,
	workSessionId: scope.workSessionId,
	workspaceId: null,
	worktreeBranch: null,
	workspaceFolders: [],
	createdAt: 0,
	updatedAt: 0,
	activity: { status: "idle", pendingPermissionIds: [], pendingQuestionIds: [] },
};

function legacyWorkbook() {
	const book = XLS.utils.book_new();
	XLS.utils.book_append_sheet(book, XLS.utils.aoa_to_sheet([["预算", 42, true]]), "Detail");
	return XLS.write(book, { bookType: "biff8", type: "buffer" }) as Buffer;
}

const unexpected = () => {
	throw new Error("Unexpected test call");
};
const core = {
	manifest: coreManifest,
	definitions: CORE_DEFINITIONS,
	entry: definePlugin({
		register(sdk) {
			sdk.domainObjects.provide(Chats, () => ({
				initialState: {
					ready: true,
					chats: { [chat.id]: chat, peer: { ...chat, id: "peer" } },
					declinedSignInTools: [],
				},
				methods: {
					create: unexpected,
					setWorktreeBranch: unexpected,
					fork: unexpected,
					chatConfig: unexpected,
					rename: unexpected,
					delete: unexpected,
					prompt: unexpected,
					abort: unexpected,
					setArchived: unexpected,
					permissionRequests: unexpected,
					replyPermission: unexpected,
					replyQuestion: unexpected,
					rejectQuestion: unexpected,
					declineSignInTools: unexpected,
				},
			}));
		},
	}),
};

it("previews only files authorized inside the current work-session folders", async () => {
	const root = await realpath(await mkdtemp(join(tmpdir(), "kilo-office-preview-")));
	const folder = join(root, "workspace");
	const source = join(folder, "input.XLSX");
	const outside = join(root, "outside.xlsx");
	const authorize = vi.fn<(input: { path: string; rule: AuthorizeRule }) => Authorization>(
		({ path }) => ({ allowed: true, path }),
	);
	const sessions = { manifest: sessionsManifest, definitions: WORK_SESSIONS_DEFINITIONS };
	const entry = definePlugin({
		register(sdk) {
			sdk.domainObjects.provide(Workspaces, () => ({
				initialState: {
					workspaces: [
						{
							id: "project",
							name: "Project",
							folders: [{ id: "folder", path: folder, isPrimary: true, position: 0 }],
							createdAt: 0,
							updatedAt: 0,
						},
					],
					activeId: null,
					unavailableFolderIds: [],
				},
				methods: {
					authorize,
					create: unexpected,
					update: unexpected,
					remove: unexpected,
					setActive: unexpected,
					checkFolders: unexpected,
					newFolderLocation: unexpected,
					newFolderPath: unexpected,
					rememberNewFolderLocation: unexpected,
					revealInFileManager: unexpected,
				},
			}));
			sdk.domainObjects.provide(WorkSessions, () => ({
				initialState: {
					workSessions: [
						{
							id: scope.workSessionId,
							title: "Workbook test",
							titleSource: "default" as const,
							workspaceId: "project",
							directory: folder,
							branch: null,
							chatIds: [],
							pinned: false,
							archived: false,
							archiveChangedAt: 0,
							createdAt: 0,
							updatedAt: 0,
						},
					],
				},
				methods: {
					create: unexpected,
					createChat: unexpected,
					forkChat: unexpected,
					rename: unexpected,
					setPinned: unexpected,
					setArchived: unexpected,
					setBranch: unexpected,
					remove: unexpected,
					isolationOptions: unexpected,
					requestOpen: unexpected,
				},
			}));
		},
	});
	const office = { manifest, definitions: OFFICE_DEFINITIONS };
	const { main, renderer } = await createTestKernelPair({
		main: [
			{ ...sessions, entry },
			{ ...office, entry: officeMainEntry },
		],
		renderer: [sessions, office],
		host: createTestHost({ desktop: true }),
	});
	try {
		await mkdir(folder);
		const book = new ExcelJS.Workbook();
		book.addWorksheet("Detail").getCell("A1").value = 25;
		await book.xlsx.writeFile(source);
		await book.xlsx.writeFile(outside);
		const workbooks = renderer.kernelSdk.domainObjects.get(Workbooks)!;
		const preview = (path: string) =>
			workbooks.methods.previewWorkspace({ workSessionId: scope.workSessionId, path });
		await expect(preview(outside)).rejects.toThrow(/inside a folder/i);
		expect(authorize).not.toHaveBeenCalled();
		const legacy = join(folder, "legacy.XLS");
		await writeFile(legacy, legacyWorkbook());
		const legacyPreview = await preview(legacy);
		expect(legacyPreview).toMatchObject({ name: "legacy.XLS", sheets: ["Detail"] });
		expect(legacyPreview.rows[0]?.[0]).toEqual({ address: "A1", value: "预算" });
		authorize.mockReturnValueOnce({ allowed: true, path: outside });
		await expect(preview(source)).rejects.toThrow(/inside a folder/i);
		const result = await preview(source);
		expect(result).toMatchObject({ name: "input.XLSX", sheets: ["Detail"] });
		expect(result.rows[0]?.[0]).toEqual({ address: "A1", value: 25 });
		expect(authorize).toHaveBeenCalledWith(
			{ path: source, rule: "inside" },
			{ pluginId: "kilo.office", process: "main" },
		);
	} finally {
		await main.stop();
		await rm(root, { recursive: true, force: true });
	}
});

it("keeps byte attachments in memory and restores the originating Save As card", async () => {
	const root = await mkdtemp(join(tmpdir(), "kilo-office-kernel-"));
	const source = join(root, "input.xlsx");
	const output = join(root, "copy.xlsx");
	const openDocument = vi.fn(async (_path: string) => true);
	const storage = createMemoryStorage();
	const office = { manifest, definitions: OFFICE_DEFINITIONS };
	const boot = () =>
		createTestKernelPair({
			main: [core, { ...office, entry: officeMainEntry }],
			renderer: [{ manifest: coreManifest, definitions: CORE_DEFINITIONS }, office],
			host: createTestHost({ desktop: true }),
			mainHostServices: (pluginId) => (pluginId === manifest.id ? { openDocument, storage } : {}),
		});
	const { main, renderer } = await boot();
	try {
		const book = new ExcelJS.Workbook();
		book.addWorksheet("Sheet1").getCell("A1").value = 25;
		await book.xlsx.writeFile(source);
		const open = vi.fn(unexpected);
		const save = vi
			.fn<() => { path: string | null }>()
			.mockReturnValueOnce({ path: null })
			.mockReturnValue({ path: output });
		const message = vi.fn(unexpected);
		main.kernelSdk.domainObjects.provide(KernelDialogs, () => ({
			initialState: {},
			methods: { open, save, message },
		}));
		const workbooks = renderer.kernelSdk.domainObjects.get(Workbooks)!;
		const attachment = {
			chatId: scope.chatId,
			name: "input.XLSX",
			bytes: new Uint8Array(await readFile(source)),
		};
		await expect(workbooks.methods.attach({ ...attachment, chatId: "another" })).rejects.toThrow(
			/no longer available/i,
		);
		await expect(
			workbooks.methods.attach({ ...attachment, name: "../input.xlsx" }),
		).rejects.toThrow();
		await expect(
			workbooks.methods.attach({ ...attachment, bytes: new Uint8Array([1, 2, 3]) }),
		).rejects.toThrow(/workbook/i);
		await expect(
			workbooks.methods.previewWorkspace({ workSessionId: "another", path: source }),
		).rejects.toThrow(/inside a folder of this work session/i);
		await expect(workbooks.methods.list(scope)).resolves.toEqual({ workbooks: [] });
		const selected = await workbooks.methods.attach(attachment);
		const draft = selected.workbook;
		expect(draft.name).toBe("input.XLSX");
		await expect(workbooks.methods.attach(attachment)).resolves.toMatchObject({
			workbook: { id: draft.id },
		});
		expect(open).not.toHaveBeenCalled();
		expect(JSON.stringify(selected)).not.toContain(root);
		const tools = main.kernelSdk.extensions.list(Tool);
		const run = (
			id: string,
			input: unknown,
			external = false,
			signal = new AbortController().signal,
		) => {
			const tool = tools.find(({ key }) => key === `kilo.office/${id}`)!.implementation!;
			return tool.run(tool.input.parse(input), {
				...scope,
				external,
				signal,
				callId: `${id}-call`,
				workspaceId: null,
			});
		};
		expect(() => run("list_workbooks", {}, true)).toThrow(/current Desktop chat/i);
		expect(() => run("list_workbooks", {}, false, AbortSignal.abort())).toThrow(/cancelled/i);
		expect(run("list_workbooks", {})).toMatchObject({ workbooks: [{ id: draft.id }] });
		expect(run("create_workbook", { name: "Summary.xlsx" })).toMatchObject({
			workbook: { name: "Summary.xlsx", sheets: ["Sheet1"] },
		});
		const unknownOutput = { ...scope, id: draft.id, outputId: randomUUID() };
		await expect(workbooks.methods.canOpenOutput(unknownOutput)).resolves.toEqual({
			available: false,
		});
		await expect(workbooks.methods.openOutput(unknownOutput)).resolves.toEqual({ opened: false });
		expect(openDocument).not.toHaveBeenCalled();
		expect(run("read_range", { id: draft.id, sheet: "Sheet1", range: "A1" })).toMatchObject({
			rows: [[{ value: 25 }]],
		});
		await run("stage_changes", {
			id: draft.id,
			revision: 0,
			changes: [{ kind: "cell", sheet: "Sheet1", address: "A1", value: 50 }],
		});
		const card = { chatId: scope.chatId, callId: "stage_changes-call" };
		await expect(workbooks.methods.operation(card)).resolves.toMatchObject({
			operation: { kind: "draft", workbook: { id: draft.id, revision: 1 } },
		});
		await expect(workbooks.methods.operation({ ...card, chatId: "another" })).resolves.toEqual({
			operation: null,
		});
		const exportInput = {
			...scope,
			id: draft.id,
			revision: 1,
			mode: "copy" as const,
			callId: card.callId,
		};
		await expect(workbooks.methods.save({ ...exportInput, mode: "update" })).rejects.toThrow(
			/new workbook copy/i,
		);
		await expect(workbooks.methods.save({ ...exportInput, revision: 0 })).rejects.toThrow(
			/latest draft/i,
		);
		expect(save).not.toHaveBeenCalled();
		await expect(workbooks.methods.save(exportInput)).resolves.toEqual({ workbook: null });
		expect(message).not.toHaveBeenCalled();
		await expect(readFile(output)).rejects.toMatchObject({ code: "ENOENT" });
		await expect(workbooks.methods.save(exportInput)).resolves.toMatchObject({
			workbook: { outputName: "copy.xlsx" },
		});
		const { operation } = await workbooks.methods.operation(card);
		expect(operation).toMatchObject({ kind: "saved", saved: { kind: "copy", name: "copy.xlsx" } });
		if (operation?.kind !== "saved" || !operation.saved.outputId)
			throw new Error("Missing save receipt");
		const copyRequest = { ...scope, id: draft.id, outputId: operation.saved.outputId };
		await expect(workbooks.methods.openOutput(unknownOutput)).resolves.toEqual({ opened: false });
		const otherScope = { ...copyRequest, workSessionId: "another" };
		await expect(workbooks.methods.canOpenOutput(otherScope)).resolves.toEqual({
			available: false,
		});
		await expect(workbooks.methods.openOutput(otherScope)).rejects.toMatchObject({
			code: "PERMISSION_DENIED",
		});
		expect(openDocument).not.toHaveBeenCalled();
		await expect(workbooks.methods.canOpenOutput(copyRequest)).resolves.toEqual({
			available: true,
		});
		await expect(workbooks.methods.openOutput(copyRequest)).resolves.toEqual({ opened: true });
		expect(openDocument).toHaveBeenCalledExactlyOnceWith(await realpath(output));
		const restarted = await boot();
		try {
			const restored = restarted.renderer.kernelSdk.domainObjects.get(Workbooks)!.methods;
			const restoredCard = await restored.operation(card);
			expect(restoredCard).toEqual({ operation });
			expect(JSON.stringify(restoredCard)).not.toContain(root);
			await expect(restored.operation({ ...card, chatId: "peer" })).resolves.toEqual({
				operation: null,
			});
			await expect(restored.openOutput({ ...copyRequest, chatId: "peer" })).resolves.toEqual({
				opened: false,
			});
			await expect(restored.openOutput({ ...copyRequest, id: randomUUID() })).resolves.toEqual({
				opened: false,
			});
			await expect(restored.list(scope)).resolves.toEqual({ workbooks: [] });
			await expect(restored.canOpenOutput(copyRequest)).resolves.toEqual({ available: true });
			await expect(restored.openOutput(copyRequest)).resolves.toEqual({ opened: true });
			expect(openDocument).toHaveBeenCalledTimes(2);
			expect(openDocument).toHaveBeenLastCalledWith(await realpath(output));
			await expect(restored.openOutput(otherScope)).rejects.toMatchObject({
				code: "PERMISSION_DENIED",
			});
			const exported = new ExcelJS.Workbook();
			const savedBytes = await readFile(output);
			await exported.xlsx.readFile(output);
			expect(exported.getWorksheet("Sheet1")?.getCell("A1").value).toBe(50);
			exported.getWorksheet("Sheet1")!.getCell("A1").value = 123;
			await exported.xlsx.writeFile(output);
			await expect(restored.canOpenOutput(copyRequest)).resolves.toEqual({ available: false });
			await expect(restored.openOutput(copyRequest)).resolves.toEqual({ opened: false });
			await rename(output, join(root, "previous-copy.xlsx"));
			await writeFile(output, savedBytes, { flag: "wx" });
			await expect(restored.canOpenOutput(copyRequest)).resolves.toEqual({ available: false });
			await expect(restored.openOutput(copyRequest)).resolves.toEqual({ opened: false });
			expect(openDocument).toHaveBeenCalledTimes(2);
		} finally {
			await restarted.main.stop();
		}

		const bytes = new Uint8Array(legacyWorkbook());
		await expect(workbooks.methods.attach({ ...attachment, name: "fake.xls" })).rejects.toThrow(
			/\.xls workbook/i,
		);
		const { workbook } = await workbooks.methods.attach({
			...attachment,
			name: "legacy.XLS",
			bytes,
		});
		expect(workbook).toMatchObject({ name: "legacy.XLS", sheets: ["Detail"] });
		expect(run("read_range", { id: workbook.id, sheet: "Detail", range: "A1:C1" })).toMatchObject({
			rows: [[{ value: "预算" }, { value: 42 }, { value: true }]],
		});
		await expect(
			run("stage_changes", {
				id: workbook.id,
				revision: 0,
				changes: [{ kind: "cell", sheet: "Detail", address: "A1", value: 50 }],
			}),
		).rejects.toThrow(/read-only.*save a copy as \.xlsx in Excel.*attach the new file/i);
		await expect(
			workbooks.methods.save({ ...exportInput, id: workbook.id, revision: 0 }),
		).rejects.toThrow(/read-only.*save a copy as \.xlsx in Excel.*attach the new file/i);
		expect(message).not.toHaveBeenCalled();
		expect(save).toHaveBeenCalledTimes(2);
		const file = await stat(source, { bigint: true });
		const pickedPath = await realpath(source);
		const identity = { deviceId: String(file.dev), inode: String(file.ino) };
		const legacy = join(root, "selected.xls");
		await writeFile(legacy, bytes);
		const legacyStats = await stat(legacy, { bigint: true });
		main.kernelSdk.domainObjects.provide(KernelFilePicker, () => ({
			initialState: {},
			methods: {
				pick: unexpected,
				resolveSource: ({ token }) => {
					if (token === "legacy")
						return {
							path: legacy,
							identity: { deviceId: String(legacyStats.dev), inode: String(legacyStats.ino) },
						};
					return token === "picked-source" ? { path: pickedPath, identity } : { path: null };
				},
			},
		}));
		const selectedLegacy = await workbooks.methods.attach({
			chatId: scope.chatId,
			name: "selected.xls",
			sourceToken: "legacy",
		});
		expect(
			run("read_range", { id: selectedLegacy.workbook.id, sheet: "Detail", range: "B1" }),
		).toMatchObject({ rows: [[{ value: 42 }]] });
		await expect(
			workbooks.methods.attach({ ...attachment, name: "input.xlsx", sourceToken: "unknown" }),
		).rejects.toThrow(/attach it again/i);
		await expect(
			workbooks.methods.attach({
				...attachment,
				name: "input.xlsx",
				sourceToken: "picked-source",
				bytes: new Uint8Array([1, 2, 3]),
			}),
		).rejects.toThrow(/changed/i);
		const authorized = await workbooks.methods.attach({
			...attachment,
			name: "input.xlsx",
			sourceToken: "picked-source",
		});
		const edit = {
			id: authorized.workbook.id,
			revision: 0,
			changes: [{ kind: "cell", sheet: "Sheet1", address: "A1", value: 72 }],
		};
		const owner = join(root, "~$input.xlsx");
		await writeFile(owner, "Excel owner file");
		const inFlight = Promise.resolve(run("stage_changes", edit)).catch((error: unknown) => error);
		const pending = await vi.waitFor(async () => {
			const { operation } = await workbooks.methods.operation(card);
			if (operation?.kind !== "waiting") throw new Error("Waiting status not yet visible");
			return operation;
		});
		expect(pending.deadline - Date.now()).toBeGreaterThan(0);
		await expect(workbooks.methods.cancel({ ...card, cancelId: randomUUID() })).resolves.toEqual({
			cancelled: false,
		});
		await expect(
			workbooks.methods.cancel({ ...card, cancelId: pending.cancelId }),
		).resolves.toEqual({ cancelled: true });
		await expect(inFlight).resolves.toMatchObject({ message: expect.stringMatching(/cancel/i) });
		await expect(workbooks.methods.operation(card)).resolves.toEqual({
			operation: { kind: "cancelled" },
		});
		expect(openDocument).toHaveBeenCalledTimes(2);
		expect(await readFile(source)).toEqual(Buffer.from(attachment.bytes));
		await rm(owner);
		const written = await run("stage_changes", edit);
		expect(written).toMatchObject({ saved: { kind: "original", name: "input.xlsx" } });
		expect(JSON.stringify(written)).not.toContain(pickedPath);
		expect(JSON.stringify(written)).not.toContain("picked-source");
		const original = await workbooks.methods.operation(card);
		expect(original).toMatchObject({ operation: { kind: "saved", saved: { kind: "original" } } });
		if (original.operation?.kind !== "saved" || !original.operation.saved.outputId)
			throw new Error("Missing original save receipt");
		await expect(
			workbooks.methods.openOutput({
				...scope,
				id: edit.id,
				outputId: original.operation.saved.outputId,
			}),
		).resolves.toEqual({ opened: true });
		expect(openDocument).toHaveBeenLastCalledWith(pickedPath);
		const updated = new ExcelJS.Workbook();
		await updated.xlsx.readFile(source);
		const conflicted = new ExcelJS.Workbook();
		conflicted.addWorksheet("Sheet1").getCell("A1").value = 111;
		await conflicted.xlsx.writeFile(source);
		await expect(run("stage_changes", { ...edit, revision: 1 })).rejects.toMatchObject({
			code: "CONFLICT",
		});
		await expect(workbooks.methods.operation(card)).resolves.toEqual({
			operation: { kind: "conflict" },
		});
		await updated.xlsx.readFile(source);
		expect(updated.getWorksheet("Sheet1")?.getCell("A1").value).toBe(111);
		expect(save).toHaveBeenCalledTimes(2);
		expect(message).not.toHaveBeenCalled();
	} finally {
		await main.stop();
		await rm(root, { recursive: true, force: true });
	}
});

it.each([
	{ locked: false, kind: "original", filename: "Budget.xlsx", persists: true, opens: true },
	{ locked: false, kind: "original", filename: "Budget.xlsx", persists: false, opens: false },
	{ locked: true, kind: "copy", filename: "Budget (edited).xlsx", persists: true, opens: true },
])(
	"saves a formatted remarks column to the $kind and opens the result (receipt persisted: $persists)",
	async ({ locked, kind, filename, persists, opens }) => {
		const root = await realpath(await mkdtemp(join(tmpdir(), "kilo-office-restart-")));
		const source = join(root, "Budget.xlsx");
		const storage = createMemoryStorage();
		if (!persists) {
			const kv = storage.kv;
			storage.kv = (options) => ({
				...kv(options),
				set() {
					throw new Error("Storage is not writable");
				},
			});
		}
		const openDocument = vi.fn(async (_path: string) => true);
		if (!opens) openDocument.mockRejectedValueOnce(new Error("No app associated"));
		const office = { manifest, definitions: OFFICE_DEFINITIONS };
		const boot = () =>
			createTestKernelPair({
				main: [core, { ...office, entry: officeMainEntry }],
				renderer: [{ manifest: coreManifest, definitions: CORE_DEFINITIONS }, office],
				host: createTestHost({ desktop: true }),
				mainHostServices: (pluginId) => (pluginId === manifest.id ? { storage, openDocument } : {}),
			});
		const card = { chatId: scope.chatId, callId: "budget-edit" };
		try {
			const book = new ExcelJS.Workbook();
			const sheet = book.addWorksheet("Sheet1");
			sheet.getColumn("U").width = 27;
			sheet.getColumn("V").width = 18;
			sheet.getColumn("W").width = 18;
			sheet.getCell("U1").value = "Status";
			sheet.getCell("U1").font = { bold: true };
			sheet.getCell("U2").value = 25;
			sheet.getCell("U2").numFmt = "0.00";
			sheet.getCell("U3").value = 42;
			sheet.getCell("U3").alignment = { horizontal: "right" };
			book.addWorksheet("Untouched").getCell("A1").value = "Keep";
			await book.xlsx.writeFile(source);
			const bytes = await readFile(source);
			const { dev, ino } = await stat(source, { bigint: true });
			const first = await boot();
			const result = await (async () => {
				try {
					first.main.kernelSdk.domainObjects.provide(KernelFilePicker, () => ({
						initialState: {},
						methods: {
							pick: unexpected,
							resolveSource: ({ token }) =>
								token === "budget-selection"
									? { path: source, identity: { deviceId: String(dev), inode: String(ino) } }
									: { path: null },
						},
					}));
					const workbooks = first.renderer.kernelSdk.domainObjects.get(Workbooks)!.methods;
					const { workbook } = await workbooks.attach({
						chatId: scope.chatId,
						name: "Budget.xlsx",
						sourceToken: "budget-selection",
					});
					const stage = first.main.kernelSdk.extensions
						.list(Tool)
						.find(({ key }) => key === "kilo.office/stage_changes")!.implementation!;
					openDocument.mockImplementationOnce(async (path) => {
						expect((await workbooks.operation(card)).operation).toMatchObject({
							kind: "saved",
							saved: { kind, name: filename },
						});
						expect(path).toBe(join(root, filename));
						if (!opens) throw new Error("No app associated");
						return true;
					});
					if (locked) await writeFile(join(root, "~$Budget.xlsx"), "Excel owner file");
					vi.useFakeTimers({ toFake: ["performance"] });
					const saved = stage.run(
						stage.input.parse({
							id: workbook.id,
							revision: workbook.revision,
							changes: [
								{
									kind: "cell",
									sheet: "Sheet1",
									address: "V1",
									value: "备注",
									styleFromColumn: "U",
								},
								{
									kind: "cell",
									sheet: "Sheet1",
									address: "V2",
									value: "测试数据",
									styleFromColumn: "U",
								},
								{
									kind: "cell",
									sheet: "Sheet1",
									address: "V3",
									value: "测试数据",
									styleFromColumn: "U",
								},
								{ kind: "copyColumnWidth", sheet: "Sheet1", column: "V", sourceColumn: "U" },
							],
						}),
						{
							...scope,
							callId: card.callId,
							workspaceId: null,
							external: false,
							signal: new AbortController().signal,
						},
					);
					if (locked) {
						await Promise.race([
							vi.waitFor(async () => {
								expect((await workbooks.operation(card)).operation?.kind).toBe("waiting");
							}),
							saved,
						]);
						vi.advanceTimersByTime(20_000);
					}
					const toolResult = await saved;
					expect(toolResult).toMatchObject({
						saved: { kind, name: filename, ...(!opens ? { openFailed: true } : {}) },
					});
					if (opens) expect(toolResult).not.toMatchObject({ saved: { openFailed: true } });
					expect(JSON.stringify(toolResult)).not.toContain(root);
					expect(JSON.stringify(toolResult)).not.toContain("budget-selection");
					const { operation } = await workbooks.operation(card);
					if (operation?.kind !== "saved" || !operation.saved.outputId)
						throw new Error("Missing automatic save receipt");
					const request = { ...scope, id: workbook.id, outputId: operation.saved.outputId };
					expect(openDocument).toHaveBeenCalledExactlyOnceWith(join(root, filename));
					openDocument.mockClear();
					return { operation, request };
				} finally {
					vi.useRealTimers();
					await first.main.stop();
				}
			})();
			const target = join(root, filename);
			if (locked) expect(await readFile(source)).toEqual(bytes);
			const edited = new ExcelJS.Workbook();
			await edited.xlsx.readFile(target);
			const savedSheet = edited.getWorksheet("Sheet1")!;
			expect(savedSheet.getColumn("V").width).toBe(27);
			expect(savedSheet.getColumn("U").width).toBe(27);
			expect(savedSheet.getColumn("W").width).toBe(18);
			expect(savedSheet.getCell("V1").value).toBe("备注");
			expect(savedSheet.getCell("V2").value).toBe("测试数据");
			expect(savedSheet.getCell("V3").value).toBe("测试数据");
			expect(savedSheet.getCell("V4").value).toBeNull();
			expect(savedSheet.getCell("V1").font.bold).toBe(true);
			expect(savedSheet.getCell("V2").numFmt).toBe("0.00");
			expect(savedSheet.getCell("V3").alignment.horizontal).toBe("right");
			expect(savedSheet.getCell("U2").value).toBe(25);
			const before = await JSZip.loadAsync(bytes);
			const after = await JSZip.loadAsync(await readFile(target));
			expect(Object.keys(after.files).sort()).toEqual(Object.keys(before.files).sort());
			for (const part of Object.values(before.files)) {
				if (part.dir || part.name === "xl/worksheets/sheet1.xml") continue;
				expect(await after.file(part.name)?.async("nodebuffer"), part.name).toEqual(
					await part.async("nodebuffer"),
				);
			}
			const restarted = await boot();
			try {
				const restored = restarted.renderer.kernelSdk.domainObjects.get(Workbooks)!.methods;
				expect(openDocument).not.toHaveBeenCalled();
				if (!persists) {
					await expect(restored.operation(card)).resolves.toEqual({ operation: null });
					await expect(restored.openOutput(result.request)).resolves.toEqual({ opened: false });
					expect(openDocument).not.toHaveBeenCalled();
					return;
				}
				await expect(restored.operation(card)).resolves.toEqual({ operation: result.operation });
				await expect(restored.list(scope)).resolves.toEqual({ workbooks: [] });
				await expect(restored.canOpenOutput(result.request)).resolves.toEqual({ available: true });
				await expect(restored.openOutput(result.request)).resolves.toEqual({ opened: true });
				expect(openDocument).toHaveBeenCalledExactlyOnceWith(await realpath(target));
				await rm(target);
				await expect(restored.canOpenOutput(result.request)).resolves.toEqual({ available: false });
				await expect(restored.openOutput(result.request)).resolves.toEqual({ opened: false });
				expect(openDocument).toHaveBeenCalledTimes(1);
			} finally {
				await restarted.main.stop();
			}
		} finally {
			await rm(root, { recursive: true, force: true });
		}
	},
);
