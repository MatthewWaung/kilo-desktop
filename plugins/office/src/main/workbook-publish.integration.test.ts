import { readdirSync, writeFileSync } from "node:fs";
import type * as FsPromises from "node:fs/promises";
import {
	mkdir,
	mkdtemp,
	readFile,
	readdir,
	realpath,
	rename,
	rm,
	stat,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { publishWorkbookChanges } from "./workbook-publish";
import type { WorkbookPublishPhase } from "./workbook-publish";

vi.mock("node:fs/promises", async (importOriginal) => {
	const fs = await importOriginal<typeof FsPromises>();
	return { ...fs, mkdtemp: vi.fn(fs.mkdtemp), rename: vi.fn(fs.rename) };
});

const roots: string[] = [];
const originalBytes = Buffer.from("original workbook");
const editedBytes = Buffer.from("edited workbook");

afterEach(async () => {
	vi.useRealTimers();
	vi.resetAllMocks();
	await Promise.all(roots.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

function startWaiting(options: Parameters<typeof publishWorkbookChanges>[0]) {
	vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date", "performance"] });
	let resolveWaiting!: (phase: WorkbookPublishPhase) => void;
	const waiting = new Promise<WorkbookPublishPhase>((resolve) => {
		resolveWaiting = resolve;
	});
	const publication = publishWorkbookChanges({
		...options,
		onProgress(phase) {
			options.onProgress(phase);
			if (phase.kind === "waiting") resolveWaiting(phase);
		},
	});
	return { waiting: Promise.race([waiting, publication]), publication };
}

async function workbookOnDisk() {
	const directory = await realpath(await mkdtemp(join(tmpdir(), "kilo-office-publish-")));
	roots.push(directory);
	const path = join(directory, "Budget.xlsx");
	await writeFile(path, originalBytes);
	const phases: WorkbookPublishPhase[] = [];
	return {
		directory,
		path,
		phases,
		options: {
			source: { selectedPath: path, path },
			prepare: async () => ({ bytes: editedBytes }),
			async verifySource() {
				if (!(await readFile(path)).equals(originalBytes)) throw new Error("Workbook changed");
			},
			checkScope() {},
			onProgress: (phase: WorkbookPublishPhase) => void phases.push(phase),
			chooseCopy: vi.fn(async (_defaultName: string): Promise<string | null> => null),
		},
	};
}

it("publishes a prepared update to the writable original without asking for a filename", async () => {
	const { directory, path, options, phases } = await workbookOnDisk();
	await expect(publishWorkbookChanges(options)).resolves.toMatchObject({
		receipt: { kind: "original", path },
	});
	expect(await readFile(path)).toEqual(editedBytes);
	expect(await readdir(directory)).toEqual(["Budget.xlsx"]);
	expect(phases).toEqual([{ kind: "preparing" }, { kind: "writing-original" }]);
	expect(options.chooseCopy).not.toHaveBeenCalled();
});

it("waits for Excel to close, then updates the original", async () => {
	const { directory, path, options } = await workbookOnDisk();
	const owner = join(directory, "~$Budget.xlsx");
	await writeFile(owner, "Excel owner");
	const { waiting, publication } = startWaiting(options);
	const now = Date.now();
	await expect(waiting).resolves.toEqual({
		kind: "waiting",
		deadline: now + 20_000,
	});
	expect(await readFile(path)).toEqual(originalBytes);
	await rm(owner);
	await vi.advanceTimersByTimeAsync(1000);
	await expect(publication).resolves.toMatchObject({ receipt: { kind: "original", path } });
	expect(await readFile(path)).toEqual(editedBytes);
	expect(options.chooseCopy).not.toHaveBeenCalled();
});

it("leaves the locked original and existing copy alone when the deadline passes", async () => {
	const { directory, path, options, phases } = await workbookOnDisk();
	const owner = join(directory, "~$Budget.xlsx");
	const existing = join(directory, "Budget (edited).xlsx");
	const next = join(directory, "Budget (edited 2).xlsx");
	await writeFile(owner, "Excel owner");
	await writeFile(existing, "keep this file");
	const { waiting, publication } = startWaiting(options);
	await expect(waiting).resolves.toMatchObject({ kind: "waiting" });
	vi.advanceTimersByTime(20_000);
	await expect(publication).resolves.toMatchObject({ receipt: { kind: "copy", path: next } });
	expect(await readFile(path)).toEqual(originalBytes);
	expect(await readFile(existing, "utf8")).toBe("keep this file");
	expect(await readFile(next)).toEqual(editedBytes);
	expect(phases.at(-1)).toEqual({ kind: "writing-copy" });
	expect(options.chooseCopy).not.toHaveBeenCalled();
});

it("keeps the first deadline when Excel reopens the original during preparation", async () => {
	const { directory, path, options, phases } = await workbookOnDisk();
	const owner = join(directory, "~$Budget.xlsx");
	const copy = join(directory, "Budget (edited).xlsx");
	await writeFile(owner, "Excel owner");
	let notifyRelock!: (phase: WorkbookPublishPhase) => void;
	const relocked = new Promise<WorkbookPublishPhase>((resolve) => {
		notifyRelock = resolve;
	});
	const { waiting, publication } = startWaiting({
		...options,
		async prepare() {
			await writeFile(owner, "Excel reopened the workbook");
			return { bytes: editedBytes };
		},
		onProgress(phase) {
			options.onProgress(phase);
			if (phase.kind === "waiting" && phases.some(({ kind }) => kind === "preparing")) {
				notifyRelock(phase);
			}
		},
	});
	const deadline = Date.now() + 20_000;
	await expect(waiting).resolves.toEqual({ kind: "waiting", deadline });
	await rm(owner);
	vi.advanceTimersByTime(12_000);
	await expect(Promise.race([relocked, publication])).resolves.toEqual({
		kind: "waiting",
		deadline,
	});
	vi.advanceTimersByTime(8_000);
	await expect(publication).resolves.toMatchObject({ receipt: { kind: "copy", path: copy } });
	expect(await readFile(path)).toEqual(originalBytes);
	expect(await readFile(copy)).toEqual(editedBytes);
});

it("checks for an Excel lock that appears immediately before replacing the original", async () => {
	const { directory, path, options } = await workbookOnDisk();
	const owner = join(directory, "~$Budget.xlsx");
	const copy = join(directory, "Budget (edited).xlsx");
	const { waiting, publication } = startWaiting({
		...options,
		onProgress(phase) {
			if (phase.kind === "writing-original") writeFileSync(owner, "Excel owner");
		},
	});
	await expect(waiting).resolves.toMatchObject({ kind: "waiting" });
	expect(await readFile(path)).toEqual(originalBytes);
	vi.advanceTimersByTime(20_000);
	await expect(publication).resolves.toMatchObject({ receipt: { kind: "copy", path: copy } });
	expect(await readFile(path)).toEqual(originalBytes);
	expect(await readFile(copy)).toEqual(editedBytes);
});

it("refuses both original and copy after the workbook changes while locked", async () => {
	const { directory, path, options } = await workbookOnDisk();
	await writeFile(join(directory, "~$Budget.xlsx"), "Excel owner");
	const { waiting, publication } = startWaiting(options);
	await expect(waiting).resolves.toMatchObject({ kind: "waiting" });
	await writeFile(path, "newer Excel contents");
	vi.advanceTimersByTime(20_000);
	await expect(publication).rejects.toThrow("Workbook changed");
	expect(await readFile(path, "utf8")).toBe("newer Excel contents");
	expect(await readdir(directory)).toEqual(["Budget.xlsx", "~$Budget.xlsx"].sort());
	expect(options.chooseCopy).not.toHaveBeenCalled();
});

it("cancels a lock wait immediately and releases the canonical source guard", async () => {
	const { directory, path, options } = await workbookOnDisk();
	const owner = join(directory, "~$Budget.xlsx");
	await writeFile(owner, "Excel owner");
	const controller = new AbortController();
	const { waiting, publication } = startWaiting({ ...options, signal: controller.signal });
	await expect(waiting).resolves.toMatchObject({ kind: "waiting" });
	await expect(publishWorkbookChanges(options)).rejects.toThrow(/already being saved/i);
	controller.abort();
	await expect(publication).rejects.toThrow(/canceled/i);
	expect(await readFile(path)).toEqual(originalBytes);
	expect(options.chooseCopy).not.toHaveBeenCalled();
	await rm(owner);
	await expect(publishWorkbookChanges(options)).resolves.toMatchObject({
		receipt: { kind: "original", path },
	});
});

it("asks where to save when the selected workbook's directory denies writes", async () => {
	const { directory, path, options, phases } = await workbookOnDisk();
	const other = await workbookOnDisk();
	const chosen = join(other.directory, "chosen.xlsx");
	options.chooseCopy.mockResolvedValue(chosen);
	const makeTemp = vi.mocked(mkdtemp).getMockImplementation()!;
	vi.mocked(mkdtemp).mockImplementation((prefix) => {
		if (String(prefix).startsWith(directory)) {
			return Promise.reject(
				Object.assign(new Error("directory forbids writes"), { code: "EPERM" }),
			);
		}
		return makeTemp(prefix);
	});
	await expect(publishWorkbookChanges(options)).resolves.toMatchObject({
		receipt: { kind: "copy", path: chosen },
	});
	expect(options.chooseCopy).toHaveBeenCalledExactlyOnceWith("Budget (edited).xlsx");
	expect(phases).not.toContainEqual(expect.objectContaining({ kind: "waiting" }));
	expect(phases.at(-1)).toEqual({ kind: "writing-copy" });
	expect(await readdir(directory)).toEqual(["Budget.xlsx"]);
	expect(await readFile(path)).toEqual(originalBytes);
	expect(await readFile(chosen)).toEqual(editedBytes);
});

it("treats an OS sharing failure during atomic replacement as a lock without an owner marker", async () => {
	const { directory, path, options } = await workbookOnDisk();
	vi.mocked(rename).mockRejectedValueOnce(
		Object.assign(new Error("sharing violation"), { code: "EBUSY" }),
	);
	const { waiting, publication } = startWaiting(options);
	await expect(waiting).resolves.toMatchObject({ kind: "waiting" });
	expect(await readdir(directory)).toEqual(["Budget.xlsx"]);
	expect(await readFile(path)).toEqual(originalBytes);
	await vi.advanceTimersByTimeAsync(1000);
	await expect(publication).resolves.toMatchObject({ receipt: { kind: "original", path } });
	expect(await readFile(path)).toEqual(editedBytes);
});

it("writes only a copy when the OS prevents rereading the original through the deadline", async () => {
	const { directory, path, options } = await workbookOnDisk();
	const copy = join(directory, "Budget (edited).xlsx");
	const { waiting, publication } = startWaiting({
		...options,
		async verifySource() {
			throw Object.assign(new Error("sharing violation"), { code: "EBUSY" });
		},
	});
	await expect(waiting).resolves.toMatchObject({ kind: "waiting" });
	vi.advanceTimersByTime(20_000);
	await expect(publication).resolves.toMatchObject({ receipt: { kind: "copy", path: copy } });
	expect(await readFile(path)).toEqual(originalBytes);
	expect(await readFile(copy)).toEqual(editedBytes);
});

it("does not publish a selected copy when the chat scope disappears during Save As", async () => {
	const { directory, path, options } = await workbookOnDisk();
	const chosen = join(directory, "user-selected.xlsx");
	vi.mocked(mkdtemp).mockRejectedValue(
		Object.assign(new Error("directory denies writes"), { code: "EACCES" }),
	);
	let lostScope = false;
	await expect(
		publishWorkbookChanges({
			...options,
			checkScope() {
				if (lostScope) throw new Error("This chat is closed");
			},
			async chooseCopy() {
				lostScope = true;
				return chosen;
			},
		}),
	).rejects.toThrow("This chat is closed");
	expect(await readFile(path)).toEqual(originalBytes);
	await expect(readFile(chosen)).rejects.toMatchObject({ code: "ENOENT" });
});

it.each([
	{ name: "Budget.xlsx", message: /original workbook/i },
	{ name: "occupied.xlsx", message: /already exists/i },
])("never overwrites the Save As destination $name", async ({ name, message }) => {
	const { directory, path, options } = await workbookOnDisk();
	const existing = join(directory, "occupied.xlsx");
	await writeFile(existing, "keep me");
	options.chooseCopy.mockResolvedValue(join(directory, name));
	// Force Save As without impairing preparation in its chosen directory.
	const rejected = new Error("automatic location denies writing");
	vi.mocked(mkdtemp).mockRejectedValueOnce(Object.assign(rejected, { code: "EACCES" }));
	vi.mocked(mkdtemp).mockRejectedValueOnce(rejected);
	await expect(publishWorkbookChanges(options)).rejects.toThrow(message);
	expect(options.chooseCopy).toHaveBeenCalledOnce();
	expect(await readFile(path)).toEqual(originalBytes);
	expect(await readFile(existing, "utf8")).toBe("keep me");
});

it("never publishes a sibling in a replacement folder created while the original was locked", async () => {
	const root = await realpath(await mkdtemp(join(tmpdir(), "kilo-office-publish-")));
	roots.push(root);
	const selected = join(root, "selected");
	const moved = join(root, "moved");
	await mkdir(selected);
	const path = join(selected, "Budget.xlsx");
	await writeFile(path, originalBytes);
	await writeFile(join(selected, "~$Budget.xlsx"), "Excel owner");
	const chooseCopy = vi.fn(async () => null);
	const { waiting, publication } = startWaiting({
		source: { selectedPath: path, path },
		prepare: async () => ({ bytes: editedBytes }),
		checkScope() {},
		onProgress() {},
		// Deliberately check contents only here, to exercise publisher folder checks independently.
		async verifySource() {
			if (!(await readFile(path)).equals(originalBytes)) throw new Error("Workbook changed");
		},
		chooseCopy,
	});
	await expect(waiting).resolves.toMatchObject({ kind: "waiting" });
	await rename(selected, moved);
	await mkdir(selected);
	await writeFile(path, originalBytes);
	vi.advanceTimersByTime(20_000);
	await expect(publication).rejects.toThrow(/folder changed/i);
	expect(await readdir(selected)).toEqual(["Budget.xlsx"]);
	expect(await readFile(path)).toEqual(originalBytes);
	expect(chooseCopy).not.toHaveBeenCalled();
});

it.each([
	{ chosen: null, expected: null },
	{ chosen: "wrong.csv", expected: /choose an .xlsx destination/i },
	{ chosen: "blocked.xlsx", expected: /could not safely save the copy/i },
])("leaves the original alone if Save As returns $chosen", async ({ chosen, expected }) => {
	const { directory, path, options } = await workbookOnDisk();
	const failure = Object.assign(new Error("directory denies writes"), { code: "EACCES" });
	vi.mocked(mkdtemp).mockRejectedValue(failure);
	options.chooseCopy.mockResolvedValue(chosen === null ? null : join(directory, chosen));
	const publication = publishWorkbookChanges(options);
	if (expected === null) await expect(publication).resolves.toBeNull();
	else await expect(publication).rejects.toThrow(expected);
	expect(options.chooseCopy).toHaveBeenCalledOnce();
	expect(await readdir(directory)).toEqual(["Budget.xlsx"]);
	expect(await readFile(path)).toEqual(originalBytes);
});

it("reports the committed original update if canceled after replacement", async () => {
	const { path, options } = await workbookOnDisk();
	const controller = new AbortController();
	const replace = vi.mocked(rename).getMockImplementation()!;
	vi.mocked(rename).mockImplementationOnce(async (from, to) => {
		await replace(from, to);
		controller.abort();
	});
	const result = await publishWorkbookChanges({ ...options, signal: controller.signal });
	const { dev, ino } = await stat(path, { bigint: true });
	expect(result).toEqual({
		receipt: {
			kind: "original",
			path,
			identity: { deviceId: String(dev), inode: String(ino) },
			hash: expect.stringMatching(/^[a-f0-9]{64}$/),
		},
		prepared: { bytes: editedBytes },
	});
	expect(await readFile(path)).toEqual(editedBytes);
});

it("refuses a copy if the unreadable source no longer resolves to its selected path", async () => {
	const { directory, path, options } = await workbookOnDisk();
	const moved = join(directory, "moved.xlsx");
	const { waiting, publication } = startWaiting({
		...options,
		async verifySource() {
			throw Object.assign(new Error("sharing violation"), { code: "EBUSY" });
		},
	});
	await expect(waiting).resolves.toMatchObject({ kind: "waiting" });
	await rename(path, moved);
	vi.advanceTimersByTime(20_000);
	await expect(publication).rejects.toMatchObject({ code: "CONFLICT" });
	expect(await readdir(directory)).toEqual(["moved.xlsx"]);
	expect(await readFile(moved)).toEqual(originalBytes);
	expect(options.chooseCopy).not.toHaveBeenCalled();
});

it("refuses to replace the original if the prepared file changes after verification", async () => {
	const { directory, path, options } = await workbookOnDisk();
	await expect(
		publishWorkbookChanges({
			...options,
			onProgress(phase) {
				if (phase.kind !== "writing-original") return;
				const staging = readdirSync(directory).find((name) => name.startsWith(".kilo-office-"));
				expect(staging).toBeDefined();
				writeFileSync(join(directory, staging!, "workbook.xlsx"), "not the prepared workbook");
			},
		}),
	).rejects.toThrow(/prepared workbook changed/i);
	expect(await readdir(directory)).toEqual(["Budget.xlsx"]);
	expect(await readFile(path)).toEqual(originalBytes);
});

it("writes a copy if verification of a just-unlocked original crosses the deadline", async () => {
	const { directory, path, options } = await workbookOnDisk();
	const owner = join(directory, "~$Budget.xlsx");
	const copy = join(directory, "Budget (edited).xlsx");
	await writeFile(owner, "Excel owner");
	const { waiting, publication } = startWaiting({
		...options,
		onProgress(phase) {
			if (phase.kind === "writing-original") vi.advanceTimersByTime(20_000);
		},
	});
	await expect(waiting).resolves.toMatchObject({ kind: "waiting" });
	await rm(owner);
	vi.advanceTimersByTime(1000);
	await expect(publication).resolves.toMatchObject({ receipt: { kind: "copy", path: copy } });
	expect(await readFile(path)).toEqual(originalBytes);
	expect(await readFile(copy)).toEqual(editedBytes);
});

it("rejects a Save As destination whose parent is not a folder", async () => {
	const { directory, path, options } = await workbookOnDisk();
	vi.mocked(mkdtemp).mockRejectedValue(Object.assign(new Error("no write"), { code: "EACCES" }));
	options.chooseCopy.mockResolvedValue(join(path, "not-a-folder.xlsx"));
	await expect(publishWorkbookChanges(options)).rejects.toThrow(/choose a workbook in a folder/i);
	expect(await readdir(directory)).toEqual(["Budget.xlsx"]);
	expect(await readFile(path)).toEqual(originalBytes);
});
