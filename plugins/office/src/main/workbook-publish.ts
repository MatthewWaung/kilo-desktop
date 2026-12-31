import { createHash } from "node:crypto";
import { constants } from "node:fs";
import type { FileHandle } from "node:fs/promises";
import { link, lstat, mkdtemp, open, realpath, rename, rmdir, unlink } from "node:fs/promises";
import { basename, dirname, extname, isAbsolute, join } from "node:path";
import { KernelError } from "@kilo-desktop/kernel";

export type WorkbookPublishPhase =
	| { kind: "preparing" }
	| { kind: "waiting"; deadline: number }
	| { kind: "writing-copy" }
	| { kind: "writing-original" }
	| { kind: "choose-copy" };

type WorkbookPublishContext = {
	source: { selectedPath: string; path: string };
	verifySource: () => Promise<void>;
	checkScope: () => void;
	signal?: AbortSignal;
	onProgress: (phase: WorkbookPublishPhase) => void;
	chooseCopy: (defaultName: string) => Promise<string | null>;
};

type Content = { bytes: Buffer } | { write: (file: FileHandle) => Promise<void> };
type PreparedWorkbook = WorkbookPublishContext & Content;
export type WorkbookPublishOptions<T extends Content = Content> = WorkbookPublishContext & {
	prepare: () => Promise<T>;
};

type FileIdentity = { deviceId: string; inode: string };
type WorkbookPublishResult = {
	path: string;
	kind: "original" | "copy";
	identity: FileIdentity;
	hash: string;
};

const invalid = (message: string) => new KernelError("VALIDATION", message);
const samePath = (a: string, b: string) =>
	process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
const sameEntry = (a: { dev: bigint; ino: bigint }, b: { dev: bigint; ino: bigint }) =>
	a.dev === b.dev && a.ino === b.ino;
const lockWaitMs = 20_000;
const lockPollMs = 250;
const sourceLocks = new Set<string>();
const heldByOffice = Symbol("workbook owner file present");
const waitExpired = Symbol("reached workbook lock deadline");
const errorCode = (error: unknown) => (error as NodeJS.ErrnoException | null)?.code;
const isSharingViolation = (error: unknown) => {
	const code = errorCode(error);
	return code === "EBUSY" || code === "ETXTBSY";
};
const isLock = (error: unknown) => error === heldByOffice || isSharingViolation(error);
// EPERM alone does not distinguish locks from other denied operations.
const cannotWrite = (error: unknown) =>
	[
		"EACCES",
		"EPERM",
		"EROFS",
		"ENOSPC",
		"EDQUOT",
		"ENOTSUP",
		"EOPNOTSUPP",
		"EMLINK",
		"ENAMETOOLONG",
	].includes(errorCode(error) ?? "");

function checkActive(options: WorkbookPublishContext) {
	if (options.signal?.aborted)
		throw invalid("Workbook editing was canceled. No changes were saved.");
	options.checkScope();
}

async function verifySource(options: WorkbookPublishContext) {
	checkActive(options);
	await options.verifySource();
	checkActive(options);
}

type Directory = Awaited<ReturnType<typeof readDirectory>>;

async function readDirectory(path: string) {
	const resolved = await realpath(path);
	const entry = await lstat(resolved, { bigint: true });
	if (!entry.isDirectory()) throw invalid("Choose a workbook in a folder.");
	return { resolved, entry };
}

async function withPreparedWorkbook<T>(
	selectedDirectory: string,
	options: PreparedWorkbook,
	mode: number,
	publish: (
		candidate: string,
		directory: string,
		verifyCandidate: () => Promise<{ identity: FileIdentity; hash: string }>,
	) => Promise<T>,
	initialDirectory?: Directory,
): Promise<T> {
	checkActive(options);
	const { resolved: directory, entry } =
		initialDirectory ?? (await readDirectory(selectedDirectory));
	const verifyDirectory = async () => {
		const current = await readDirectory(selectedDirectory);
		if (!samePath(current.resolved, directory) || !sameEntry(entry, current.entry)) {
			throw invalid("The destination folder changed. Select it again.");
		}
	};
	await verifyDirectory();
	checkActive(options);
	const staging = await mkdtemp(join(directory, ".kilo-office-"));
	const candidate = join(staging, "workbook.xlsx");
	const stagingEntry = await lstat(staging, { bigint: true });
	try {
		await verifyDirectory();
		checkActive(options);
		const file = await open(candidate, "wx+", mode);
		const prepared = await (async () => {
			try {
				checkActive(options);
				if ("bytes" in options) await file.writeFile(options.bytes);
				else await options.write(file);
				checkActive(options);
				await file.sync();
				checkActive(options);
				const info = await file.stat({ bigint: true });
				const digest = createHash("sha256");
				let size = 0;
				for await (const chunk of file.createReadStream({ start: 0, autoClose: false })) {
					checkActive(options);
					size += chunk.length;
					digest.update(chunk);
				}
				const hash = digest.digest("hex");
				if (
					BigInt(size) !== info.size ||
					size === 0 ||
					("bytes" in options && hash !== createHash("sha256").update(options.bytes).digest("hex"))
				) {
					throw invalid("Could not verify the workbook before saving.");
				}
				return { info, hash };
			} finally {
				await file.close();
			}
		})();
		const verifyCandidate = async () => {
			checkActive(options);
			await verifyDirectory();
			if (!sameEntry(stagingEntry, await lstat(staging, { bigint: true }))) {
				throw invalid("The prepared workbook folder changed before saving.");
			}
			const current = await lstat(candidate, { bigint: true });
			if (
				!sameEntry(prepared.info, current) ||
				!current.isFile() ||
				prepared.info.size !== current.size ||
				prepared.info.mtimeNs !== current.mtimeNs ||
				prepared.info.ctimeNs !== current.ctimeNs
			) {
				throw invalid("The prepared workbook changed before saving.");
			}
			checkActive(options);
			return {
				identity: { deviceId: String(prepared.info.dev), inode: String(prepared.info.ino) },
				hash: prepared.hash,
			};
		};
		checkActive(options);
		return await publish(candidate, directory, verifyCandidate);
	} finally {
		// Cleanup is best-effort after the commit; don't recurse into a folder that may have moved.
		await (async () => {
			if (!sameEntry(stagingEntry, await lstat(staging, { bigint: true }))) return;
			await unlink(candidate).catch(() => {});
			await rmdir(staging);
		})().catch(() => {});
	}
}

async function checkWritableSource(path: string, options: WorkbookPublishContext) {
	const flags =
		constants.O_RDWR |
		(process.platform === "win32" ? 0 : constants.O_NOFOLLOW | constants.O_NONBLOCK);
	const file = await open(path, flags);
	try {
		checkActive(options);
		const source = await file.stat();
		if (!source.isFile()) throw invalid("The original is no longer a workbook file.");
		return source.mode & 0o777;
	} finally {
		await file.close();
	}
}

async function checkOfficeOwnerFile(options: WorkbookPublishContext) {
	// Excel may allow reads while keeping an owner file beside the workbook.
	const paths = new Set([options.source.selectedPath, options.source.path]);
	const entries = await Promise.all(
		Array.from(paths, (path) =>
			lstat(join(dirname(path), `~$${basename(path)}`)).catch((error: unknown) => {
				if (errorCode(error) !== "ENOENT") throw error;
				return null;
			}),
		),
	);
	checkActive(options);
	if (entries.some((entry) => entry?.isFile())) throw heldByOffice;
}

async function waitForRetry(ms: number, options: WorkbookPublishContext) {
	checkActive(options);
	await new Promise<void>((resolve) => {
		const done = () => {
			clearTimeout(timer);
			options.signal?.removeEventListener("abort", done);
			resolve();
		};
		const timer = setTimeout(done, ms);
		options.signal?.addEventListener("abort", done, { once: true });
	});
	checkActive(options);
}

async function probeOriginal(options: WorkbookPublishContext) {
	await checkOfficeOwnerFile(options);
	await verifySource(options);
	return checkWritableSource(options.source.path, options);
}

async function writeOriginal(
	options: PreparedWorkbook,
	waitUntil?: number,
): Promise<WorkbookPublishResult> {
	const source = options.source.path;
	const mode = await probeOriginal(options);
	return withPreparedWorkbook(
		dirname(source),
		options,
		mode,
		async (candidate, directory, verifyCandidate) => {
			if (!samePath(directory, dirname(source))) {
				throw invalid("The original workbook's folder changed. Select it again.");
			}
			options.onProgress({ kind: "writing-original" });
			const verified = await verifyCandidate();
			await checkOfficeOwnerFile(options);
			await checkWritableSource(source, options);
			await verifySource(options);
			if (waitUntil !== undefined && performance.now() >= waitUntil) throw waitExpired;
			// Atomic replacement is the commit point. A cancellation after it must not turn success into failure.
			await rename(candidate, source);
			return { kind: "original", path: source, ...verified };
		},
	);
}

function copyName(path: string, index = 1) {
	const stem = basename(path, extname(path));
	let name = stem;
	while (Buffer.byteLength(name) > 225) name = name.slice(0, -1);
	return `${name} (edited${index === 1 ? "" : ` ${index}`}).xlsx`;
}

function checkCopyPath(path: string) {
	if (
		!isAbsolute(path) ||
		extname(path).toLowerCase() !== ".xlsx" ||
		/\p{Cc}/u.test(path) ||
		(process.platform === "win32" &&
			(path.startsWith("\\\\.\\") || path.startsWith("\\\\?\\") || path.slice(2).includes(":")))
	) {
		throw invalid("Choose an .xlsx destination.");
	}
}

async function verifySourceForCopy(options: WorkbookPublishContext, timedOut: boolean) {
	try {
		await verifySource(options);
	} catch (error) {
		// A sharing violation after the deadline can hide newer contents. Permit a copy,
		// never a replacement, and still reject known conflicts from the snapshot verifier.
		if (!timedOut || !isSharingViolation(error)) throw error;
		checkActive(options);
		const realSource = await realpath(options.source.selectedPath).catch(() => null);
		if (!realSource || !samePath(realSource, options.source.path)) {
			throw new KernelError(
				"CONFLICT",
				"The original workbook changed. Select it again; no copy was written.",
			);
		}
		checkActive(options);
	}
}

async function writeCopy(
	options: PreparedWorkbook,
	selectedDirectory: string,
	names: Iterable<string>,
	timedOut: boolean,
	initialDirectory?: Directory,
): Promise<WorkbookPublishResult | null> {
	options.onProgress({ kind: "writing-copy" });
	return withPreparedWorkbook(
		selectedDirectory,
		options,
		0o600,
		async (candidate, directory, verifyCandidate) => {
			for (const name of names) {
				const path = join(directory, name);
				if (samePath(options.source.path, path) || samePath(options.source.selectedPath, path)) {
					throw invalid("The destination is the original workbook. Choose a new filename.");
				}
				const verified = await verifyCandidate();
				await verifySourceForCopy(options, timedOut);
				try {
					// Named only at the commit point, and never over an existing file, link, or directory.
					await link(candidate, path);
					return { kind: "copy", path, ...verified };
				} catch (error) {
					if (errorCode(error) !== "EEXIST") throw error;
				}
			}
			return null;
		},
		initialDirectory,
	);
}

function* siblingNames(source: string) {
	for (let index = 1; index <= 100; index++) yield copyName(source, index);
}

async function writeFallback(
	options: PreparedWorkbook,
	selectedParent: Directory | undefined,
	timedOut: boolean,
) {
	await verifySourceForCopy(options, timedOut);
	if (selectedParent) {
		try {
			const result = await writeCopy(
				options,
				dirname(options.source.selectedPath),
				siblingNames(options.source.selectedPath),
				timedOut,
				selectedParent,
			);
			if (result) return result;
		} catch (error) {
			if (!cannotWrite(error)) throw error;
		}
	}
	checkActive(options);
	options.onProgress({ kind: "choose-copy" });
	checkActive(options);
	const selected = await options.chooseCopy(copyName(options.source.selectedPath));
	checkActive(options);
	if (selected === null) return null;
	checkCopyPath(selected);
	try {
		const result = await writeCopy(options, dirname(selected), [basename(selected)], timedOut);
		if (result) return result;
	} catch (error) {
		if (error instanceof KernelError) throw error;
		throw invalid(
			"Could not safely save the copy. Choose a writable folder on a drive that supports hard links.",
		);
	}
	throw invalid("A file already exists at the destination. Choose a new filename.");
}

async function publishWithFallback<T extends Content>(options: WorkbookPublishOptions<T>) {
	const selectedParent = await readDirectory(dirname(options.source.selectedPath)).catch(
		(error: unknown) => {
			if (cannotWrite(error)) return undefined;
			throw error;
		},
	);
	// Both probes share one deadline: reopening Excel must not restart the countdown.
	let wait: { deadline: number; until: number } | undefined;
	async function tryOriginal<R>(attempt: (until?: number) => Promise<R>) {
		while (!wait || performance.now() < wait.until) {
			checkActive(options);
			try {
				return { kind: "success", value: await attempt(wait?.until) } as const;
			} catch (error) {
				checkActive(options);
				if (error === waitExpired) break;
				if (cannotWrite(error)) return { kind: "fallback", timedOut: false } as const;
				if (!isLock(error)) throw error;
				wait ??= { deadline: Date.now() + lockWaitMs, until: performance.now() + lockWaitMs };
				options.onProgress({ kind: "waiting", deadline: wait.deadline });
			}
			const remaining = wait.until - performance.now();
			if (remaining <= 0) break;
			await waitForRetry(Math.min(lockPollMs, remaining), options);
		}
		return { kind: "fallback", timedOut: true } as const;
	}

	const preflight = await tryOriginal(() => probeOriginal(options));
	if (preflight.kind === "fallback") await verifySourceForCopy(options, preflight.timedOut);
	checkActive(options);
	options.onProgress({ kind: "preparing" });
	checkActive(options);
	// Keep patch errors out of filesystem retries, and reuse the same patch if the file relocks.
	const prepared = await options.prepare();
	const ready = { ...options, ...prepared };
	const publication =
		preflight.kind === "fallback"
			? preflight
			: await tryOriginal((until) => writeOriginal(ready, until));
	const receipt =
		publication.kind === "success"
			? publication.value
			: await writeFallback(ready, selectedParent, publication.timedOut);
	return receipt ? { receipt, prepared } : null;
}

export async function publishWorkbookChanges<T extends Content>(
	options: WorkbookPublishOptions<T>,
) {
	checkActive(options);
	const key =
		process.platform === "win32" ? options.source.path.toLowerCase() : options.source.path;
	if (sourceLocks.has(key))
		throw invalid("This workbook is already being saved. Try again shortly.");
	sourceLocks.add(key);
	let previousPhase: WorkbookPublishPhase["kind"] | undefined;
	try {
		return await publishWithFallback({
			...options,
			onProgress(phase) {
				if (phase.kind === previousPhase) return;
				previousPhase = phase.kind;
				options.onProgress(phase);
			},
		});
	} finally {
		sourceLocks.delete(key);
	}
}
