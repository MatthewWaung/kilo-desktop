import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { openExternal, openPath, showItemInFolder, trashItem, writeText } = vi.hoisted(() => ({
	openExternal: vi.fn(),
	openPath: vi.fn(),
	showItemInFolder: vi.fn(),
	trashItem: vi.fn(),
	writeText: vi.fn(),
}));

vi.mock("electron", () => ({
	clipboard: { writeText },
	shell: { openExternal, openPath, showItemInFolder, trashItem },
}));

import { ElectronShell, parseSafeExternalUrl } from "./ElectronShell.js";

describe("ElectronShell", () => {
	beforeEach(() => {
		openExternal.mockReset();
		openPath.mockReset();
		showItemInFolder.mockReset();
		trashItem.mockReset();
		writeText.mockReset();
	});

	it.each([
		["https://anaconda.com", "https://anaconda.com/"],
		["http://localhost:5173/path", "http://localhost:5173/path"],
	])("accepts safe external URL %s", (input, expected) => {
		expect(parseSafeExternalUrl(input)).toBe(expected);
	});

	it.each(["javascript:alert(1)", "file:///tmp/secret", "kilo-desktop://app/", "bad"])(
		"rejects unsafe URL %s",
		(input) => {
			expect(parseSafeExternalUrl(input)).toBeUndefined();
		},
	);

	it("rejects non-string external URLs", () => {
		expect(parseSafeExternalUrl(undefined)).toBeUndefined();
		expect(parseSafeExternalUrl(42)).toBeUndefined();
		expect(parseSafeExternalUrl({ href: "https://anaconda.com" })).toBeUndefined();
	});

	it("opens safe URLs and reports failures", async () => {
		openExternal.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error("blocked"));
		const adapter = new ElectronShell();
		await expect(adapter.openExternal("https://anaconda.com")).resolves.toBe(true);
		await expect(adapter.openExternal("https://anaconda.com")).resolves.toBe(false);
		await expect(adapter.openExternal("javascript:alert(1)")).resolves.toBe(false);
		expect(openExternal).toHaveBeenCalledTimes(2);
	});

	it("writes text without exposing clipboard reads", () => {
		const adapter = new ElectronShell();
		adapter.copyText("λ Anaconda");
		expect(writeText).toHaveBeenCalledWith("λ Anaconda");
		expect("readText" in adapter).toBe(false);
	});

	it("reveals valid file paths in the native file manager", () => {
		const adapter = new ElectronShell();

		expect(adapter.showItemInFolder("/models/tiny.gguf")).toBe(true);
		expect(adapter.showItemInFolder("model\n.gguf")).toBe(false);
		showItemInFolder.mockImplementationOnce(() => {
			throw new Error("unavailable");
		});
		expect(adapter.showItemInFolder("/models/missing.gguf")).toBe(false);
		expect(showItemInFolder).toHaveBeenCalledTimes(2);
		expect(showItemInFolder).toHaveBeenCalledWith("/models/tiny.gguf");
	});

	it("opens a regular .xlsx with its default app without allowing other paths", async () => {
		const root = await realpath(await mkdtemp(join(tmpdir(), "kilo-open-document-")));
		try {
			const workbook = join(root, "Saved.xlsx");
			const folder = join(root, "folder.xlsx");
			const otherFile = join(root, "script.exe");
			await Promise.all([
				writeFile(workbook, "workbook"),
				mkdir(folder),
				writeFile(otherFile, "not a document"),
			]);
			const adapter = new ElectronShell();
			openPath.mockResolvedValueOnce("").mockResolvedValueOnce("No default application");
			await expect(adapter.openDocument(workbook)).resolves.toBe(true);
			await expect(adapter.openDocument(workbook)).resolves.toBe(false);
			for (const invalid of [folder, otherFile, "relative.xlsx", join(root, "missing.xlsx")]) {
				await expect(adapter.openDocument(invalid)).resolves.toBe(false);
			}
			expect(openPath.mock.calls).toEqual([[workbook], [workbook]]);
		} finally {
			await rm(root, { recursive: true, force: true });
		}
	});

	it("moves absolute paths to the trash and reports failures", async () => {
		trashItem.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error("locked"));
		const adapter = new ElectronShell();

		await expect(adapter.trashItem("/work/a.txt")).resolves.toBe(true);
		await expect(adapter.trashItem("/work/locked.txt")).resolves.toBe(false);
		await expect(adapter.trashItem("relative.txt")).resolves.toBe(false);
		await expect(adapter.trashItem("/work/a\n.txt")).resolves.toBe(false);
		expect(trashItem).toHaveBeenCalledTimes(2);
		expect(trashItem).toHaveBeenCalledWith("/work/a.txt");
	});
});
