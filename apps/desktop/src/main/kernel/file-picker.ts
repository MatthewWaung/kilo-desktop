import { lstat, mkdir, open } from "node:fs/promises";
import path from "node:path";

const MAX_PICK_BYTES = 64 * 1024 * 1024;
const MAX_PICK_FILES = 100;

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

export async function readPickedFiles(paths: readonly string[]) {
	let remaining = MAX_PICK_BYTES;
	let skipped = paths.length - Math.min(paths.length, MAX_PICK_FILES);
	const files: { name: string; base64: string }[] = [];
	for (const selected of paths.slice(0, MAX_PICK_FILES)) {
		try {
			const bytes = await readPickedFile(selected, remaining);
			remaining -= bytes.length;
			files.push({ name: path.basename(selected), base64: bytes.toString("base64") });
		} catch {
			skipped++;
		}
	}
	return { files, skipped };
}

async function readPickedFile(selected: string, limit: number): Promise<Buffer> {
	const before = await lstat(selected);
	if (!before.isFile()) throw new Error("Not a regular file");
	const handle = await open(selected, "r");
	try {
		const current = await handle.stat();
		if (!current.isFile() || current.dev !== before.dev || current.ino !== before.ino) {
			throw new Error("File changed before reading");
		}
		const { size } = current;
		if (size > limit) throw new Error("File exceeds the selection budget");
		const bytes = Buffer.alloc(size);
		for (let offset = 0; offset < bytes.length;) {
			const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset);
			if (bytesRead === 0) throw new Error("File changed while reading");
			offset += bytesRead;
		}
		if ((await handle.stat()).size !== size) throw new Error("File changed while reading");
		return bytes;
	} finally {
		await handle.close();
	}
}
