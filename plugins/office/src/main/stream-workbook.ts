import type { FileHandle } from "node:fs/promises";
import { KernelError } from "@kilo-desktop/kernel";
import { SaxesParser } from "saxes";
import type { CellPreview, ExcelChange } from "../contracts";
import {
	ACTIVE_TYPE,
	attachmentPatches,
	columnLetters,
	rectangle,
	validateSheetName,
} from "./excel";
import {
	type Archive,
	readMetadata,
	splitMessage,
	withArchive,
	writeArchive,
} from "./stream-archive";
import { mergeRows, readSheet, selectRows } from "./stream-sheet";
import { patchPackage, workbookLayout } from "./xlsx-patch";

const invalid = (message: string) => new KernelError("VALIDATION", message);
const sheetPath = /^xl\/worksheets\/sheet[1-9]\d{0,5}\.xml$/;
const stringsPath = "xl/sharedStrings.xml";
const chainPath = "xl/calcChain.xml";

async function layout(archive: Archive, editing: boolean, signal?: AbortSignal) {
	const parts = new Map<string, Buffer>();
	let total = 0;
	for (const [path, entry] of archive.entries) {
		if (sheetPath.test(path) || path === stringsPath || path === chainPath || path.endsWith("/"))
			continue;
		if (
			!editing &&
			![
				"xl/workbook.xml",
				"xl/_rels/workbook.xml.rels",
				"[Content_Types].xml",
				"_rels/.rels",
			].includes(path)
		)
			continue;
		if (
			editing &&
			!/^(?:\[Content_Types\]\.xml|_rels\/\.rels|xl\/(?:workbook|styles|metadata|theme\/theme\d+)\.xml|xl\/_rels\/workbook\.xml\.rels|docProps\/(?:core|app|custom)\.xml)$/.test(
				path,
			)
		)
			throw invalid("工作簿包含外部链接、连接、签名或其他暂不支持编辑的内容。原文件未修改。");
		total += entry.uncompressedSize;
		if (total > 32 * 1024 ** 2) throw invalid(splitMessage);
		// Read one member at a time to bound concurrent decompression.
		// react-doctor-disable-next-line react-doctor/async-await-in-loop
		const bytes = await readMetadata(archive, path, signal);
		if (path.endsWith(".rels") || path === "[Content_Types].xml" || path === "xl/workbook.xml") {
			const parser = new SaxesParser({ xmlns: true });
			parser.on("doctype", () => {
				throw invalid("工作簿含有不支持的文档声明。");
			});
			parser.on("opentag", (tag) => {
				const attr = (name: string) => tag.attributes[name]?.value ?? "";
				const type = attr("Type") || attr("ContentType");
				if (ACTIVE_TYPE.test(type)) throw invalid("不支持含宏或嵌入对象的工作簿。");
				if (
					editing &&
					(attr("TargetMode") ||
						/externalLink|connections|digital-signature/i.test(type) ||
						(tag.local === "definedName" && attr("name") !== "_xlnm._FilterDatabase") ||
						["externalReferences", "pivotCaches", "fileSharing", "workbookProtection"].includes(
							tag.local,
						))
				)
					throw invalid("工作簿包含外部引用、受保护内容或不支持的结构，无法安全编辑。");
			});
			parser.write(new TextDecoder("utf-8", { fatal: true }).decode(bytes)).close();
		}
		parts.set(path, bytes);
	}
	const { names, sheets } = workbookLayout(parts);
	if (names.length > 64) throw invalid(`工作表数量超过 64 张。${splitMessage}`);
	if (!names.length || [...sheets.values()].some((path) => !archive.entries.has(path)))
		throw invalid("工作簿缺少有效的工作表。");
	for (const name of names) validateSheetName(name);
	return { parts, names, sheets };
}

// A draft keeps only sheet names and a bounded cache of requested ranges.
// Every access reopens the pinned source and checks its version in the caller.
export class StreamWorkbook {
	private readonly ranges = new Map<string, CellPreview[][]>();
	private constructor(
		readonly names: string[],
		private readonly sheets: Map<string, string>,
	) {}

	static async open(file: FileHandle | Buffer) {
		return withArchive(file, async (archive) => {
			const { names, sheets } = await layout(archive, false);
			return new StreamWorkbook(names, sheets);
		});
	}

	async read(file: FileHandle | Buffer, sheet: string, range: string, signal?: AbortSignal) {
		const path = this.sheets.get(sheet.toLowerCase());
		if (!path) throw new KernelError("NOT_FOUND", "找不到指定工作表。");
		const key = JSON.stringify([path, range]);
		const cached = this.ranges.get(key);
		if (cached) return cached;
		const rows = await withArchive(file, (archive) => readSheet(archive, path, range, signal));
		if (Buffer.byteLength(JSON.stringify(rows)) <= 64 * 1024) {
			if (this.ranges.size >= 16) this.ranges.delete(this.ranges.keys().next().value!);
			this.ranges.set(key, rows);
		}
		return rows;
	}

	async write(
		file: FileHandle | Buffer,
		output: FileHandle | undefined,
		changes: ExcelChange[],
		signal?: AbortSignal,
	) {
		const patches = attachmentPatches(this.names, changes);
		const expected = new Map<string, Buffer>();
		const written = await withArchive(file, async (archive) => {
			const { parts, sheets } = await layout(archive, true, signal);
			const modified = new Map<string, Buffer | AsyncIterable<Buffer> | null>();
			const original = new Map(parts);
			if (archive.entries.has(chainPath)) parts.set(chainPath, Buffer.alloc(0));
			let needStrings = false;
			let selectedBytes = 0;
			for (const [name, patch] of patches) {
				const path = sheets.get(name)!;
				// Only one worksheet parser may hold a decompression buffer at a time.
				// react-doctor-disable-next-line react-doctor/async-await-in-loop
				const selected = await selectRows(archive, path, patch, signal);
				selectedBytes += selected.length;
				if (selectedBytes > 32 * 1024 ** 2)
					throw invalid(`本次修改涉及的内容过多。${splitMessage}`);
				if (
					archive.entries.has(stringsPath) &&
					/\bt\s*=\s*["']s["']/.test(selected.toString("utf8"))
				)
					needStrings = true;
				parts.set(path, selected);
			}
			if (needStrings && archive.entries.has(stringsPath)) {
				const strings = await readMetadata(archive, stringsPath, signal);
				parts.set(stringsPath, strings);
				original.set(stringsPath, strings);
			}
			patchPackage(
				parts,
				patches,
				(range) => rectangle(range, 1048576 * 16384),
				(row, col) => `${columnLetters(col)}${row}`,
				true,
			);
			for (const [path, bytes] of parts) {
				if (sheetPath.test(path)) modified.set(path, mergeRows(archive, path, bytes, signal));
				else if (path !== chainPath && original.get(path) !== bytes) modified.set(path, bytes);
			}
			for (const name of patches.keys()) expected.set(name, parts.get(sheets.get(name)!)!);
			if (archive.entries.has(chainPath) && !parts.has(chainPath)) modified.set(chainPath, null);
			return writeArchive(archive, output, modified, signal);
		});
		// Reopen the staged ZIP and verify the selected rows and worksheet metadata.
		const result = await StreamWorkbook.open(written);
		if (result.names.join("\0") !== this.names.join("\0"))
			throw invalid("写入后的工作表目录发生变化。");
		await withArchive(written, async (archive) => {
			for (const [name, patch] of patches) {
				// Verify each staged worksheet before allocating the next parser.
				// react-doctor-disable-next-line react-doctor/async-await-in-loop
				const selected = await selectRows(archive, this.sheets.get(name)!, patch, signal);
				if (!selected.equals(expected.get(name)!)) throw invalid("工作表修改未能完整写入。");
			}
		});
		return { workbook: result, bytes: Buffer.isBuffer(written) ? written : undefined };
	}
}
