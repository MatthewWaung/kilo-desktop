import { randomUUID, createHash } from "node:crypto";
import { constants } from "node:fs";
import { link, lstat, mkdtemp, open, realpath, rm, stat } from "node:fs/promises";
import { basename, dirname, extname, isAbsolute, join } from "node:path";
import { KernelError } from "@kilo-desktop/kernel";
import type { z } from "zod";
import { MAX_WORKBOOK_BYTES, isLegacyWorkbookName } from "../contracts";
import type {
	ExcelChange,
	WorkbookScope,
	WorkbookSummary,
	workbookReadSchema,
	workbookStageSchema,
} from "../contracts";
import {
	applyChanges,
	editWorkbook,
	exportWorkbook,
	loadWorkbook,
	newWorkbook,
	readRange,
	sheetsOf,
} from "./excel";
import { loadLegacyWorkbook } from "./legacy-excel";
import type { SavedWorkbookFile } from "./saved-outputs";
import { publishWorkbookChanges, type WorkbookPublishOptions } from "./workbook-publish";

const maxFileBytes = MAX_WORKBOOK_BYTES;
const maxDrafts = 8;
const maxChanges = 200;

type Workbook = Awaited<ReturnType<typeof loadWorkbook>>;
type FileIdentity = SavedWorkbookFile["identity"];
const sameIdentity = (a: FileIdentity, b: FileIdentity) =>
	a.deviceId === b.deviceId && a.inode === b.inode;
type Snapshot = {
	selectedPath: string;
	path: string;
	version: string;
	bytes: Buffer;
	identity: FileIdentity;
};
type ApplyOptions = Pick<
	WorkbookPublishOptions,
	"checkScope" | "signal" | "chooseCopy" | "onProgress"
>;
type Draft = {
	id: string;
	scope: WorkbookScope;
	name: string;
	source: Snapshot | { version: string; bytes: Buffer } | undefined;
	workbook: Workbook;
	editedBytes?: Buffer;
	changes: ExcelChange[];
	revision: number;
	savedRevision: number | null;
	outputName?: string;
	redirected?: boolean;
	busy: boolean;
};

type Authorize = (path: string) => void | Promise<void>;
const invalid = (message: string) => new KernelError("VALIDATION", message);
const sourceChanged = () =>
	new KernelError(
		"CONFLICT",
		"The original workbook changed or is no longer readable. Select it again to use the current version; no copy was written.",
	);
const sameScope = (a: WorkbookScope, b: WorkbookScope) =>
	a.chatId === b.chatId && a.workSessionId === b.workSessionId;
const hasPath = (source: Draft["source"]): source is Snapshot => !!source && "path" in source;
const samePath = (a: string, b: string) =>
	process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
const isXlsx = (path: string) => extname(path).toLowerCase() === ".xlsx";
const isSharingError = (error: unknown) => {
	const code = (error as NodeJS.ErrnoException | null)?.code;
	return code === "EBUSY" || code === "ETXTBSY";
};

async function loadSource(name: string, bytes: Buffer) {
	return isLegacyWorkbookName(name) ? loadLegacyWorkbook(bytes) : loadWorkbook(bytes);
}

export function requireWritable(name: string) {
	if (isLegacyWorkbookName(name))
		throw invalid(
			"Legacy .xls workbooks are read-only. Save a copy as .xlsx in Excel, then attach the new file to this chat to edit it.",
		);
}

function checkPath(path: string, mode: "source" | "destination" = "source") {
	if (
		!isAbsolute(path) ||
		!(isXlsx(path) || (mode === "source" && isLegacyWorkbookName(path))) ||
		/\p{Cc}/u.test(path) ||
		(process.platform === "win32" &&
			(path.startsWith("\\\\.\\") || path.startsWith("\\\\?\\") || path.slice(2).includes(":")))
	) {
		throw invalid(
			mode === "source" ? "Select an .xlsx or .xls workbook." : "Choose an .xlsx destination.",
		);
	}
}

async function snapshot(
	path: string,
	authorize?: Authorize,
	expected?: Snapshot,
): Promise<Snapshot> {
	checkPath(path);
	try {
		const resolved = await realpath(path);
		checkPath(resolved);
		await authorize?.(resolved);
		const incoming = await lstat(resolved, { bigint: true });
		if (!incoming.isFile() || incoming.size > BigInt(maxFileBytes) || incoming.size === 0n) {
			throw invalid("Select a non-empty workbook no larger than 8 MiB.");
		}
		const fingerprint = (entry: typeof incoming) =>
			`${entry.dev}:${entry.ino}:${entry.size}:${entry.mtimeNs}:${entry.ctimeNs}`;
		const before = fingerprint(incoming);
		if (
			expected &&
			(!samePath(resolved, expected.path) || !expected.version.startsWith(`${before}:`))
		)
			throw sourceChanged();
		const flags =
			constants.O_RDONLY |
			(process.platform === "win32" ? 0 : constants.O_NOFOLLOW | constants.O_NONBLOCK);
		const file = await open(resolved, flags);
		try {
			if (fingerprint(await file.stat({ bigint: true })) !== before) throw sourceChanged();
			const bytes = Buffer.alloc(Number(incoming.size));
			const { bytesRead } = await file.read({ buffer: bytes, length: bytes.length, position: 0 });
			if (
				bytesRead !== bytes.length ||
				fingerprint(await file.stat({ bigint: true })) !== before ||
				!samePath(await realpath(path), resolved) ||
				fingerprint(await lstat(resolved, { bigint: true })) !== before
			)
				throw sourceChanged();
			await authorize?.(resolved);
			return {
				selectedPath: path,
				path: resolved,
				version: `${before}:${createHash("sha256").update(bytes).digest("hex")}`,
				identity: { deviceId: String(incoming.dev), inode: String(incoming.ino) },
				bytes,
			};
		} finally {
			await file.close();
		}
	} catch (error) {
		if (error instanceof KernelError || (expected && isSharingError(error))) throw error;
		throw invalid("Could not read the workbook. Check that it still exists and is not locked.");
	}
}

async function prepareSourceChanges(source: { bytes: Buffer }, changes: ExcelChange[]) {
	const edited = await editWorkbook(source.bytes, changes);
	if (edited.bytes.length > maxFileBytes) throw invalid("The edited workbook would exceed 8 MiB.");
	return edited;
}

async function prepareChanges(source: Draft["source"], changes: ExcelChange[]) {
	if (source) return prepareSourceChanges(source, changes);
	const workbook = newWorkbook();
	applyChanges(workbook, changes);
	return { workbook, bytes: undefined };
}

function summary(draft: Draft): WorkbookSummary {
	return {
		id: draft.id,
		name: draft.name,
		revision: draft.revision,
		sheets: sheetsOf(draft.workbook),
		changed: draft.savedRevision === draft.revision ? 0 : draft.changes.length,
		changes: draft.changes.slice(-20).map((change) => {
			switch (change.kind) {
				case "addSheet":
					return `Add sheet ${change.sheet}`;
				case "columnWidth":
					return `${change.sheet}!${change.column}: set column width to ${change.width}`;
				case "copyColumnWidth":
					return `${change.sheet}!${change.column}: copy width from ${change.sourceColumn}`;
				case "fillFormula":
					return `${change.sheet}!${change.range}: fill formula`;
				case "formula":
					return `${change.sheet}!${change.address}: set formula`;
				case "cell":
					return `${change.sheet}!${change.address}: ${change.value === null ? "clear value" : "set value"}`;
			}
		}),
		formulas: draft.changes
			.flatMap((change) =>
				change.kind === "formula" || change.kind === "fillFormula"
					? [
							`${change.sheet}!${change.kind === "formula" ? change.address : change.range}: =${change.formula.replace(/^=/, "")}`,
						]
					: [],
			)
			.slice(-10),
		outputName: draft.outputName ?? null,
	};
}

/**
 * A draft is an in-memory workbook snapshot plus a journal owned by one chat.
 * Edits to an attachment patch its original package before committing. An authorized file stays
 * pinned to its snapshot until publication succeeds; if redirected to a copy,
 * subsequent edits follow that copy. Byte-only drafts never acquire a path
 * unless a copy is successfully saved.
 */
export class WorkbookDrafts {
	private readonly drafts = new Map<string, Draft>();

	private get(scope: WorkbookScope, id: string) {
		const draft = this.drafts.get(id);
		if (!draft || !sameScope(scope, draft.scope))
			throw invalid("This workbook is not available in this chat.");
		return draft;
	}

	private add(scope: WorkbookScope, name: string, workbook: Workbook, source?: Draft["source"]) {
		if (this.drafts.size >= maxDrafts)
			throw invalid(
				"Too many open workbook drafts. Close old chats or restart Desktop after exporting their drafts.",
			);
		const draft: Draft = {
			id: randomUUID(),
			scope,
			name,
			workbook,
			source,
			changes: [],
			revision: 0,
			savedRevision: source ? 0 : null,
			busy: false,
		};
		this.drafts.set(draft.id, draft);
		return summary(draft);
	}

	prune(keep: (scope: WorkbookScope) => boolean) {
		for (const [id, draft] of this.drafts)
			if (!draft.busy && !keep(draft.scope)) this.drafts.delete(id);
	}

	async importPath(
		scope: WorkbookScope,
		path: string,
		checkScope: () => void = () => {},
		selection?: { name: string; bytes: Buffer; identity: FileIdentity },
	) {
		const source = await snapshot(path);
		if (
			selection &&
			(basename(path) !== selection.name ||
				source.identity.deviceId !== selection.identity.deviceId ||
				source.identity.inode !== selection.identity.inode ||
				!source.bytes.equals(selection.bytes))
		)
			throw sourceChanged();
		const existing = () =>
			[...this.drafts.values()].find(
				(draft) =>
					sameScope(scope, draft.scope) &&
					draft.source &&
					hasPath(draft.source) &&
					samePath(source.path, draft.source.path) &&
					source.version === draft.source.version,
			);
		checkScope();
		const opened = existing();
		if (opened) return summary(opened);
		const workbook = await loadSource(path, source.bytes);
		checkScope();
		const concurrent = existing();
		return concurrent ? summary(concurrent) : this.add(scope, basename(path), workbook, source);
	}

	async importBytes(scope: WorkbookScope, name: string, bytes: Buffer, checkScope: () => void) {
		const version = createHash("sha256").update(bytes).digest("hex");
		const existing = () =>
			[...this.drafts.values()].find(
				(draft) =>
					sameScope(scope, draft.scope) && draft.name === name && draft.source?.version === version,
			);
		checkScope();
		const opened = existing();
		if (opened) return summary(opened);
		const workbook = await loadSource(name, bytes);
		checkScope();
		const concurrent = existing();
		return concurrent ? summary(concurrent) : this.add(scope, name, workbook, { bytes, version });
	}

	create(scope: WorkbookScope, name: string) {
		let safeName = name
			.replace(/[<>:"/\\|?*\p{Cc}]/gu, "_")
			.replace(/\.xlsx$/i, "")
			.slice(0, 180)
			.replace(/[.\s]+$/g, "");
		if (/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(safeName))
			safeName = `Workbook-${safeName}`;
		return this.add(scope, `${safeName || "Workbook"}.xlsx`, newWorkbook());
	}

	list(scope: WorkbookScope) {
		return [...this.drafts.values()].filter((draft) => sameScope(scope, draft.scope)).map(summary);
	}

	read(scope: WorkbookScope, input: z.output<typeof workbookReadSchema>) {
		return readRange(this.get(scope, input.id).workbook, input.sheet, input.range);
	}

	private async withRevision<T>(
		scope: WorkbookScope,
		id: string,
		revision: number,
		action: (draft: Draft) => Promise<T>,
	) {
		const draft = this.get(scope, id);
		if (draft.busy)
			throw invalid("The workbook is busy. Try again after the current operation finishes.");
		if (draft.revision !== revision)
			throw invalid("The draft changed. Review the latest revision and try again.");
		draft.busy = true;
		try {
			return await action(draft);
		} finally {
			draft.busy = false;
		}
	}

	async apply(
		scope: WorkbookScope,
		input: z.output<typeof workbookStageSchema>,
		options: ApplyOptions,
	) {
		return this.withRevision(scope, input.id, input.revision, async (draft) => {
			requireWritable(draft.name);
			const source = draft.source;
			if (options.signal?.aborted)
				return { workbook: summary(draft), saved: null, cancelled: true, file: null };
			const changes = [...draft.changes, ...input.changes];
			if (changes.length > maxChanges)
				throw invalid(
					"This draft has reached its change limit. Save it before adding more changes.",
				);
			if (hasPath(source)) {
				const publication = await publishWorkbookChanges({
					...options,
					source,
					prepare: () => prepareSourceChanges(source, changes),
					verifySource: async () => {
						const current = await snapshot(source.selectedPath, undefined, source).catch(
							(error) => {
								if (isSharingError(error)) throw error;
								throw sourceChanged();
							},
						);
						if (current.version !== source.version || !samePath(current.path, source.path))
							throw sourceChanged();
					},
				});
				if (!publication)
					return { workbook: summary(draft), saved: null, cancelled: true, file: null };
				const {
					receipt,
					prepared: { workbook, bytes },
				} = publication;
				const hash = createHash("sha256").update(bytes).digest("hex");
				const next = await snapshot(receipt.path).catch(() => null);
				// A later external update must never be adopted as the new editing baseline.
				draft.source =
					next?.bytes.equals(bytes) && sameIdentity(next.identity, receipt.identity)
						? next
						: {
								...source,
								path: receipt.path,
								selectedPath: receipt.path,
								bytes,
								version: "unavailable",
							};
				draft.redirected ||= receipt.kind === "copy";
				draft.workbook = workbook;
				delete draft.editedBytes;
				draft.revision++;
				draft.changes = [];
				draft.savedRevision = draft.revision;
				draft.name = basename(receipt.path);
				draft.outputName = draft.name;
				return {
					workbook: summary(draft),
					saved: {
						kind: draft.redirected ? ("copy" as const) : ("original" as const),
						name: draft.name,
						outputId: randomUUID(),
					},
					file: { path: receipt.path, identity: receipt.identity, hash },
					cancelled: false,
				};
			}
			options.onProgress({ kind: "preparing" });
			const { workbook, bytes } = await prepareChanges(source, changes);
			options.checkScope();
			if (options.signal?.aborted)
				return { workbook: summary(draft), saved: null, cancelled: true, file: null };
			draft.workbook = workbook;
			if (bytes) draft.editedBytes = bytes;
			draft.revision++;
			draft.changes = changes;
			return { workbook: summary(draft), saved: null, cancelled: false, file: null };
		});
	}

	stage(
		scope: WorkbookScope,
		input: z.output<typeof workbookStageSchema>,
		checkScope: () => void = () => {},
	) {
		return this.withRevision(scope, input.id, input.revision, async (draft) => {
			requireWritable(draft.name);
			const changes = [...draft.changes, ...input.changes];
			if (changes.length > maxChanges)
				throw invalid(
					"This draft has reached its change limit. Export a copy and select it as a new draft.",
				);
			const { workbook, bytes } = await prepareChanges(draft.source, changes);
			checkScope();
			draft.workbook = workbook;
			if (bytes) draft.editedBytes = bytes;
			draft.changes = changes;
			draft.revision++;
			return summary(draft);
		});
	}

	save(
		scope: WorkbookScope,
		id: string,
		revision: number,
		mode: "copy" | "update",
		destination: string,
		checkScope: () => void = () => {},
	) {
		if (mode !== "copy") throw invalid("Only saving to a new workbook copy is supported.");
		return this.withRevision(scope, id, revision, async (draft) => {
			requireWritable(draft.name);
			checkPath(destination, "destination");
			const verifySource = async () => {
				if (!draft.source || !("path" in draft.source)) return;
				const current = await snapshot(draft.source.selectedPath).catch(() => {
					throw sourceChanged();
				});
				if (current.version !== draft.source.version || !samePath(current.path, draft.source.path))
					throw sourceChanged();
			};
			await verifySource();
			const bytes =
				draft.editedBytes ?? draft.source?.bytes ?? (await exportWorkbook(draft.workbook));
			if (bytes.length > maxFileBytes) throw invalid("The exported workbook would exceed 8 MiB.");
			let staging: string | undefined;
			try {
				const parent = await realpath(dirname(destination));
				const target = join(parent, basename(destination));
				if (draft.source && "path" in draft.source && samePath(target, draft.source.path))
					throw invalid("The original is protected. Choose a new filename.");
				const { dev, ino } = await stat(parent, { bigint: true });
				staging = await mkdtemp(join(parent, ".kilo-office-"));
				const candidate = join(staging, "workbook.xlsx");
				const file = await open(candidate, "wx", 0o600);
				try {
					await file.writeFile(bytes);
					await file.sync();
				} finally {
					await file.close();
				}
				const prepared = await snapshot(candidate);
				if (!prepared.bytes.equals(bytes))
					throw invalid("Could not verify the workbook copy before export.");
				await verifySource();
				const currentParent = await stat(parent, { bigint: true });
				if (
					currentParent.dev !== dev ||
					currentParent.ino !== ino ||
					!samePath(await realpath(dirname(destination)), parent)
				) {
					throw invalid("The destination folder changed. Select it again.");
				}
				checkScope();
				// A same-volume hard link publishes atomically and fails if any file or link already occupies the target.
				await link(candidate, target);
				const outputId = randomUUID();
				const outputFile: SavedWorkbookFile = {
					path: target,
					identity: prepared.identity,
					hash: createHash("sha256").update(bytes).digest("hex"),
				};
				const saved = await snapshot(target).catch(() => null);
				draft.source =
					saved?.bytes.equals(bytes) && sameIdentity(saved.identity, prepared.identity)
						? saved
						: { ...prepared, selectedPath: target, path: target, version: "unavailable" };
				draft.redirected = true;
				delete draft.editedBytes;
				draft.changes = [];
				draft.name = basename(target);
				draft.outputName = draft.name;
				draft.savedRevision = revision;
				return { workbook: summary(draft), outputId, file: outputFile };
			} catch (error) {
				if (error instanceof KernelError) throw error;
				if ((error as NodeJS.ErrnoException).code === "EEXIST")
					throw invalid("A file already exists at the destination. Choose a new filename.");
				throw invalid(
					"Could not safely export the copy. Choose a writable folder on a drive that supports hard links.",
				);
			} finally {
				if (staging) await rm(staging, { recursive: true, force: true }).catch(() => {});
			}
		});
	}
}

export async function verifySavedWorkbook(file: SavedWorkbookFile) {
	checkPath(file.path, "destination");
	const current = await snapshot(file.path);
	return (
		samePath(current.path, file.path) &&
		sameIdentity(current.identity, file.identity) &&
		current.version.endsWith(`:${file.hash}`)
	);
}

export async function previewWorkbook(path: string, authorize: Authorize) {
	await authorize(path);
	const { bytes } = await snapshot(path, authorize);
	const workbook = await loadSource(path, bytes);
	const sheets = sheetsOf(workbook);
	await authorize(path);
	return {
		name: basename(path),
		sheets,
		rows: sheets[0] ? readRange(workbook, sheets[0], "A1:H16") : [],
	};
}
