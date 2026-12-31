import type { FileHandle } from "node:fs/promises";
import { Readable } from "node:stream";
import { crc32, createDeflateRaw } from "node:zlib";
import { KernelError } from "@kilo-desktop/kernel";
import { Zip, type ZipInputFile } from "fflate";
import {
	fromBuffer,
	fromRandomAccessReader,
	RandomAccessReader,
	type Entry,
	type ZipFile,
} from "yauzl";
import { MAX_LOCAL_WORKBOOK_BYTES, MAX_WORKBOOK_BYTES } from "../contracts";
import { ACTIVE_PART } from "./excel";

export const splitMessage = "工作簿超出处理能力。请按月份、门店或工作表拆分文件后重试。";
const invalid = (message: string) => new KernelError("VALIDATION", message);
const maxEntryBytes = 1024 ** 3;
const maxExpandedBytes = 4 * 1024 ** 3;
const maxParts = 256;
const maxMetadataBytes = 16 * 1024 ** 2;

export type Archive = { zip: ZipFile; entries: Map<string, Entry> };

// yauzl owns descriptors passed to fromFd, even when autoClose is false.
// The caller must keep its verified handle open across all archive passes.
class HandleReader extends RandomAccessReader {
	constructor(private readonly file: FileHandle) {
		super();
	}
	override _readStreamForRange(start: number, end: number) {
		return Readable.from(this.chunks(start, end));
	}
	private async *chunks(start: number, end: number) {
		while (start < end) {
			const bytes = Buffer.allocUnsafe(Math.min(64 * 1024, end - start));
			const { bytesRead } = await this.file.read(bytes, 0, bytes.length, start);
			if (!bytesRead) throw invalid("工作簿内容不完整。");
			start += bytesRead;
			yield bytes.subarray(0, bytesRead);
		}
	}
}

export async function withArchive<T>(
	file: FileHandle | Buffer,
	run: (archive: Archive) => Promise<T>,
) {
	const size = Buffer.isBuffer(file) ? file.length : (await file.stat()).size;
	const options = {
		lazyEntries: true,
		autoClose: false,
		strictFileNames: true,
		validateEntrySizes: true,
	};
	const zip = await new Promise<ZipFile>((resolve, reject) => {
		const done = (error: Error | null, archive: ZipFile) =>
			error ? reject(error) : resolve(archive);
		if (Buffer.isBuffer(file)) fromBuffer(file, options, done);
		else fromRandomAccessReader(new HandleReader(file), size, options, done);
	});
	try {
		const entries = new Map<string, Entry>();
		const names = new Set<string>();
		let expanded = 0;
		await new Promise<void>((resolve, reject) => {
			zip.once("error", reject);
			zip.once("end", resolve);
			zip.on("entry", (entry: Entry) => {
				const path = entry.fileName;
				const key = path.toLowerCase();
				expanded += entry.uncompressedSize;
				if (
					entries.size >= maxParts ||
					expanded > maxExpandedBytes ||
					entry.uncompressedSize > maxEntryBytes
				) {
					reject(invalid(`压缩包内容过大。${splitMessage}`));
					return;
				}
				if (
					path.length > 240 ||
					/[\\:\p{Cc}]/u.test(path) ||
					path
						.replace(/\/$/, "")
						.split("/")
						.some((part) => !part || part === "." || part === "..") ||
					names.has(key) ||
					((entry.externalFileAttributes >>> 16) & 0xf000) === 0xa000 ||
					entry.generalPurposeBitFlag & 1 ||
					ACTIVE_PART.test(path) ||
					![0, 8].includes(entry.compressionMethod) ||
					(path.endsWith("/") && entry.uncompressedSize !== 0)
				) {
					reject(invalid("工作簿包含不安全的压缩条目、加密内容或不支持的格式。"));
					return;
				}
				names.add(key);
				entries.set(path, entry);
				zip.readEntry();
			});
			zip.readEntry();
		});
		return await run({ zip, entries });
	} finally {
		zip.close();
	}
}

function openPart(archive: Archive, entry: Entry, raw = false) {
	return new Promise<Readable>((resolve, reject) => {
		const done = (error: Error | null, stream: Readable) =>
			error ? reject(error) : resolve(stream);
		if (raw && entry.compressionMethod === 8)
			archive.zip.openReadStream(
				entry,
				{ decompress: false, decrypt: null, start: null, end: null },
				done,
			);
		else archive.zip.openReadStream(entry, done);
	});
}

export async function* partChunks(archive: Archive, path: string, signal?: AbortSignal) {
	const entry = archive.entries.get(path);
	if (!entry) throw invalid("工作簿缺少必需的文件。");
	const stream = await openPart(archive, entry);
	let size = 0;
	let crc = 0;
	for await (const chunk of stream) {
		signal?.throwIfAborted();
		const bytes: Buffer = chunk;
		size += bytes.length;
		if (size > entry.uncompressedSize) throw invalid(splitMessage);
		crc = crc32(bytes, crc);
		yield bytes;
	}
	if (size !== entry.uncompressedSize || crc !== entry.crc32)
		throw invalid("工作簿内容损坏，无法校验。");
}

export async function readMetadata(archive: Archive, path: string, signal?: AbortSignal) {
	if ((archive.entries.get(path)?.uncompressedSize ?? 0) > maxMetadataBytes)
		throw invalid(`工作簿的辅助信息过大。${splitMessage}`);
	const chunks: Buffer[] = [];
	for await (const bytes of partChunks(archive, path, signal)) chunks.push(bytes);
	return Buffer.concat(chunks);
}

// A ZIP entry whose payload is already deflated can be passed through unchanged.
// Flush each chunk before reading the next so even a slow disk bounds memory.
export async function writeArchive(
	archive: Archive,
	output: FileHandle | undefined,
	changed: Map<string, Buffer | AsyncIterable<Buffer> | null>,
	signal?: AbortSignal,
) {
	let position = 0;
	const memory: Uint8Array[] = [];
	let pending: Uint8Array[] = [];
	const zip = new Zip((error, chunk) => {
		if (error) throw error;
		pending.push(chunk);
	});
	const flush = async () => {
		for (const chunk of pending) {
			signal?.throwIfAborted();
			if (position + chunk.length > (output ? MAX_LOCAL_WORKBOOK_BYTES : MAX_WORKBOOK_BYTES))
				throw invalid(`编辑后的文件超过 ${output ? "1 GiB" : "128 MiB"}。${splitMessage}`);
			if (output) {
				const { bytesWritten } = await output.write(chunk, 0, chunk.length, position);
				if (bytesWritten !== chunk.length) throw invalid("写入工作簿时磁盘空间不足。");
			} else memory.push(chunk);
			position += chunk.length;
		}
		pending = [];
	};
	for (const [path, entry] of archive.entries) {
		const replacement = changed.get(path);
		if (replacement === null) continue;
		const stream: ZipInputFile = {
			filename: path,
			compression: replacement ? 8 : entry.compressionMethod,
			size: replacement ? 0 : entry.uncompressedSize,
			crc: replacement ? 0 : entry.crc32,
		};
		zip.add(stream);
		if (replacement) {
			const input = Buffer.isBuffer(replacement) ? [replacement] : replacement;
			const contents = async function* () {
				for await (const bytes of input) {
					signal?.throwIfAborted();
					stream.size += bytes.length;
					if (stream.size > maxEntryBytes) throw invalid(splitMessage);
					stream.crc = crc32(bytes, stream.crc);
					yield bytes;
				}
			};
			const source = Readable.from(contents());
			const deflated = source.pipe(createDeflateRaw({ level: 3 }));
			source.on("error", (error) => deflated.destroy(error));
			try {
				for await (const chunk of deflated) {
					stream.ondata!(null, chunk, false);
					await flush();
				}
			} finally {
				source.destroy();
			}
		} else {
			// ZIP entries must be written in sequence, with disk backpressure.
			// react-doctor-disable-next-line react-doctor/async-await-in-loop
			const raw = await openPart(archive, entry, true);
			for await (const chunk of raw) {
				stream.ondata!(null, chunk, false);
				await flush();
			}
		}
		stream.ondata!(null, new Uint8Array(), true);
		await flush();
	}
	zip.end();
	await flush();
	return output ?? Buffer.concat(memory, position);
}
