import { randomUUID } from "node:crypto";
import type { BigIntStats } from "node:fs";
import { lstat, mkdir, open } from "node:fs/promises";
import path from "node:path";

const MAX_PICK_BYTES = 64 * 1024 * 1024;
const MAX_PICK_FILES = 100;
const MAX_SOURCE_GRANTS = 1024;
const SOURCE_GRANT_LIFETIME_MS = 60 * 60 * 1000;

interface SourceIdentity {
	readonly deviceId: string;
	readonly inode: string;
}

type ResolvedSource = { path: string; identity: SourceIdentity; version?: string } | { path: null };

/**
 * Main owns these short-lived bearer grants. Only the OS picker and isolated
 * preload file capture mint them; the permissioned domain resolves but never
 * creates a grant from caller-supplied paths. A grant can be resolved again
 * for queued prompts or retries, but stops authorizing a replaced file.
 */
export class FileSourceGrants {
	readonly #byToken = new Map<
		string,
		{ path: string; identity: SourceIdentity; version: string; expiresAt: number }
	>();

	issue(selected: string, stats: BigIntStats): string | undefined {
		if (!path.isAbsolute(selected) || !stats.isFile() || stats.ino === 0n) return undefined;
		if (this.#byToken.size >= MAX_SOURCE_GRANTS) {
			const oldest = this.#byToken.keys().next().value;
			if (oldest) this.#byToken.delete(oldest);
		}
		const token = randomUUID();
		this.#byToken.set(token, {
			path: selected,
			identity: identityOf(stats),
			version: versionOf(stats),
			expiresAt: Date.now() + SOURCE_GRANT_LIFETIME_MS,
		});
		return token;
	}

	async capture(selected: string, size: number, lastModified: number): Promise<string | null> {
		if (!path.isAbsolute(selected)) return null;
		try {
			const stats = await lstat(selected, { bigint: true });
			if (stats.size !== BigInt(size) || stats.mtimeMs !== BigInt(lastModified)) return null;
			return this.issue(selected, stats) ?? null;
		} catch {
			return null;
		}
	}

	async resolve(token: string): Promise<ResolvedSource> {
		const grant = this.#byToken.get(token);
		if (!grant) return { path: null };
		if (grant.expiresAt > Date.now()) {
			try {
				const stats = await lstat(grant.path, { bigint: true });
				const { deviceId, inode } = identityOf(stats);
				if (
					stats.isFile() &&
					deviceId === grant.identity.deviceId &&
					inode === grant.identity.inode &&
					versionOf(stats) === grant.version &&
					grant.expiresAt > Date.now() &&
					this.#byToken.has(token)
				) {
					return { path: grant.path, identity: grant.identity, version: grant.version };
				}
			} catch {
				// A deleted or inaccessible source is not writable through its grant.
			}
		}
		this.#byToken.delete(token);
		return { path: null };
	}
}

function versionOf(stats: BigIntStats) {
	return `${stats.dev}:${stats.ino}:${stats.size}:${stats.mtimeNs}:${stats.ctimeNs}`;
}

function identityOf(stats: BigIntStats): SourceIdentity {
	return { deviceId: stats.dev.toString(), inode: stats.ino.toString() };
}

/** A Squirrel install keeps the executable in a replaceable app-<version> folder. */
export async function windowsImportDirectory(executable: string): Promise<string | undefined> {
	const versionDirectory = path.dirname(executable);
	if (!/^app-\d/i.test(path.basename(versionDirectory))) return undefined;
	const directory = path.join(path.dirname(versionDirectory), "To Import");
	try {
		await mkdir(directory, { recursive: true });
		if ((await lstat(directory)).isDirectory()) return directory;
	} catch {
		// A missing or unwritable start directory must not prevent an explicit selection.
	}
	return undefined;
}

export async function readPickedFiles(
	paths: readonly string[],
	sources: FileSourceGrants,
	references: readonly string[] = [],
) {
	const referenceExtensions = new Set(references);
	let remaining = MAX_PICK_BYTES;
	let skipped = paths.length - Math.min(paths.length, MAX_PICK_FILES);
	const files: (
		| { name: string; base64: string; sourceToken?: string }
		| { name: string; size: number; sourceToken: string }
	)[] = [];
	for (const selected of paths.slice(0, MAX_PICK_FILES)) {
		try {
			if (referenceExtensions.has(path.extname(selected).slice(1).toLowerCase())) {
				const stats = await lstat(selected, { bigint: true });
				const sourceToken = sources.issue(selected, stats);
				if (!sourceToken) throw new Error("No local file grant");
				files.push({ name: path.basename(selected), size: Number(stats.size), sourceToken });
				continue;
			}
			const { bytes, stats } = await readPickedFile(selected, remaining);
			remaining -= bytes.length;
			const sourceToken = sources.issue(selected, stats);
			files.push({
				name: path.basename(selected),
				base64: bytes.toString("base64"),
				...(sourceToken ? { sourceToken } : {}),
			});
		} catch {
			skipped++;
		}
	}
	return { files, skipped };
}

async function readPickedFile(selected: string, limit: number) {
	const before = await lstat(selected, { bigint: true });
	if (!before.isFile()) throw new Error("Not a regular file");
	const handle = await open(selected, "r");
	try {
		const current = await handle.stat({ bigint: true });
		if (!current.isFile() || current.dev !== before.dev || current.ino !== before.ino) {
			throw new Error("File changed before reading");
		}
		const { size } = current;
		if (size > limit) throw new Error("File exceeds the selection budget");
		const bytes = Buffer.alloc(Number(size));
		for (let offset = 0; offset < bytes.length;) {
			const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset);
			if (bytesRead === 0) throw new Error("File changed while reading");
			offset += bytesRead;
		}
		const after = await handle.stat({ bigint: true });
		if (after.size !== size || after.mtimeNs !== current.mtimeNs) {
			throw new Error("File changed while reading");
		}
		return { bytes, stats: current };
	} finally {
		await handle.close();
	}
}
