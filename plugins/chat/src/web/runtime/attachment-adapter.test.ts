import { describe, expect, it, vi } from "vitest";

import { KiloAttachmentAdapter } from "./attachment-adapter";

describe("KiloAttachmentAdapter", () => {
	it("applies the smaller limit when the desktop cannot grant access to a dropped file", async () => {
		const report = vi.fn();
		const handler = {
			extensions: ["xlsx"],
			mediaType: "test/xlsx",
			maxBytes: 1024 ** 3,
			maxBytesWithoutSource: 128 * 1024 ** 2,
			async attach() {
				return "reference";
			},
		};
		const adapter = new KiloAttachmentAdapter(() => [handler], undefined, report);
		const file = new File([], "账单.xlsx");
		Object.defineProperty(file, "size", { value: 128 * 1024 ** 2 + 1 });
		await expect(adapter.add({ file })).rejects.toThrow(/128 MiB/);
		expect(report).toHaveBeenCalledWith(expect.stringMatching(/账单.xlsx.*128 MiB.*(拆分|split)/i));
		const granted = new KiloAttachmentAdapter(
			() => [handler],
			async () => "grant",
		);
		await expect(granted.add({ file })).resolves.toMatchObject({ name: file.name });
	});

	it("explains how to split a file above the handler's limit even on drop", async () => {
		const report = vi.fn();
		const adapter = new KiloAttachmentAdapter(
			() => [
				{
					extensions: ["xlsx"],
					mediaType: "test/xlsx",
					maxBytes: 1024 ** 3,
					async attach() {
						return "reference";
					},
				},
			],
			undefined,
			report,
		);
		const file = new File([], "账单.xlsx");
		Object.defineProperty(file, "size", { value: 1024 ** 3 + 1 });
		await expect(adapter.add({ file })).rejects.toThrow(/1 GiB/);
		expect(report).toHaveBeenCalledWith(expect.stringMatching(/账单.xlsx.*1 GiB.*(拆分|split)/i));
	});

	it("reads a file when it is added, so a send has nothing left to prepare", async () => {
		const adapter = new KiloAttachmentAdapter();

		const attachment = await adapter.add({
			file: new File(["# Notes"], "notes.md", { type: "text/markdown" }),
		});

		expect(attachment).toMatchObject({
			name: "notes.md",
			status: { type: "complete" },
			content: [
				{
					type: "file",
					mimeType: "text/plain",
					data: `data:text/markdown;base64,${btoa("# Notes")}`,
				},
			],
		});
	});

	it("adds a locally handled spreadsheet as a normal attachment without embedding its bytes", async () => {
		const adapter = new KiloAttachmentAdapter(() => [
			{
				extensions: ["xlsx"],
				mediaType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
				maxBytes: 1024,
				async attach() {
					return "Workbook available in this chat.";
				},
			},
		]);
		const file = new File([new Uint8Array([80, 75, 3, 4, 0])], "Budget.XLSX", {
			type: "application/octet-stream",
		});
		const attachment = await adapter.add({ file });

		expect(adapter.accept).toContain(".xlsx");
		expect(attachment).toMatchObject({
			name: "Budget.XLSX",
			type: "file",
			status: { type: "complete" },
			content: [
				{
					type: "file",
					filename: "Budget.XLSX",
					sourceType: "id",
					data: expect.stringMatching(/^kilo-attachment:/),
				},
			],
		});
	});

	it("passes only an opaque source for a host-backed file and keeps it out of model parts", async () => {
		const attach = vi.fn(async () => "Workbook available");
		const file = new File(["data"], "dropped.xlsx");
		const adapter = new KiloAttachmentAdapter(
			() => [{ extensions: ["xlsx"], mediaType: "test/xlsx", maxBytes: 1024, attach }],
			async (candidate) => (candidate === file ? "drop-source-token" : null),
		);
		const added = await adapter.add({ file });
		const { content } = added as unknown as { content: [{ data: string }] };
		const parts = await adapter.resolveParts(
			[{ type: "file", filename: file.name, mime: "test/xlsx", url: content[0].data }],
			"chat-1",
		);

		expect(attach).toHaveBeenCalledExactlyOnceWith({
			chatId: "chat-1",
			file,
			sourceToken: "drop-source-token",
		});
		expect(parts).toEqual([
			{
				type: "file",
				filename: "dropped.xlsx",
				mime: "text/plain",
				url: `data:text/plain;base64,${btoa("Workbook available")}`,
			},
		]);
	});

	it("still refuses a file OpenCode can't read", async () => {
		const adapter = new KiloAttachmentAdapter();

		await expect(
			adapter.add({
				file: new File([new Uint8Array([0, 0, 0, 1])], "blob.bin", {
					type: "application/octet-stream",
				}),
			}),
		).rejects.toThrow("is not an image, a PDF, or readable text");
	});
});
