import { KernelError } from "@kilo-desktop/kernel";
import { Readable } from "node:stream";
import { SaxesParser } from "saxes";
import type { CellPreview } from "../contracts";
import { boundedText, columnLetters, parseFormula, position, rectangle } from "./excel";
import { partChunks, readMetadata, splitMessage, type Archive } from "./stream-archive";
import { SHEET_NS, type SheetPatch } from "./xlsx-patch";

const invalid = (message: string) => new KernelError("VALIDATION", message);
const maxFragment = 8 * 1024 ** 2;
const maxSelected = 16 * 1024 ** 2;
const footer = Number.POSITIVE_INFINITY;
type Fragment = { row: number; xml: string };

// Keep only the current row and the metadata on either side of sheetData.
// Saxes offsets count UTF-16 code units, so slicing the original decoded text
// preserves whitespace, XML escapes, and all unrelated cells on edited rows.
async function* fragments(chunks: AsyncIterable<Buffer>, editing: boolean) {
	const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
	const parser = new SaxesParser();
	let pending = "";
	let offset = 0;
	let depth = 0;
	let previousRow = 0;
	let currentRow = 0;
	let column = 0;
	let grid = false;
	let finished = false;
	let formula: string | undefined;
	const queue: Fragment[] = [];
	const emit = (row: number, end: number) => {
		const length = end - offset;
		queue.push({ row, xml: pending.slice(0, length) });
		pending = pending.slice(length);
		offset = end;
	};
	parser.on("doctype", () => {
		throw invalid("工作表包含不支持的文档声明。");
	});
	parser.on("xmldecl", ({ encoding }) => {
		if (encoding && encoding.toLowerCase() !== "utf-8") throw invalid("仅支持 UTF-8 工作表。");
	});

	parser.on("opentag", ({ name, attributes, isSelfClosing }) => {
		depth++;
		if (depth > 64 || (depth === 1 && (name !== "worksheet" || attributes.xmlns !== SHEET_NS)))
			throw invalid("工作表结构不受支持。");
		if (depth > 1 && attributes.xmlns && attributes.xmlns !== SHEET_NS)
			throw invalid("工作表使用了不支持的命名空间。");
		if (
			editing &&
			["sheetProtection", "tableParts", "oleObjects", "controls", "extLst"].includes(name)
		)
			throw invalid("工作表含有保护、表格或扩展对象，无法安全编辑。原文件未修改。");
		if (name === "sheetData" && depth === 2) {
			if (grid || finished) throw invalid("工作表包含重复的单元格区域。");
			if (isSelfClosing && !editing) {
				finished = true;
				return;
			}
			if (isSelfClosing) throw invalid("暂不支持编辑空工作表。");
			grid = true;
			emit(0, parser.position);
		} else if (grid && depth === 3) {
			currentRow = Number(attributes.r);
			if (
				name !== "row" ||
				!Number.isInteger(currentRow) ||
				currentRow <= previousRow ||
				currentRow > 1048576
			)
				throw invalid("工作表包含无效或重复的行。");
			previousRow = currentRow;
			column = 0;
		} else if (grid && depth === 4) {
			const address = position(attributes.r ?? "");
			if (name !== "c" || address.row !== currentRow || address.column <= column)
				throw invalid("工作表包含无效或重复的单元格。");
			column = address.column;
		} else if (editing && name === "f") {
			if (
				!grid ||
				depth !== 5 ||
				(attributes.t && attributes.t !== "normal") ||
				Object.keys(attributes).some((key) => key !== "t")
			)
				throw invalid("工作表含有共享、数组或其他不支持的公式，无法安全编辑。");
			formula = "";
		}
	});
	const text = (value: string) => {
		if (formula !== undefined) {
			formula += value;
			if (formula.length > 2048) throw invalid("公式过长，无法安全编辑。");
		}
	};
	parser.on("text", text);
	parser.on("cdata", text);
	parser.on("closetag", ({ name }) => {
		if (grid && depth === 3) emit(currentRow, parser.position);
		if (grid && depth === 2) {
			grid = false;
			finished = true;
		}
		if (name === "f" && formula !== undefined) {
			parseFormula(formula, undefined, true);
			formula = undefined;
		}
		depth--;
	});
	for await (const bytes of chunks) {
		const xml = decoder.decode(bytes, { stream: true });
		pending += xml;
		parser.write(xml);
		if (pending.length > maxFragment || queue.some((item) => item.xml.length > maxFragment))
			throw invalid(`工作表中的单行或元数据过大。${splitMessage}`);
		yield* queue;
		queue.length = 0;
	}
	parser.write(decoder.decode()).close();
	if (!finished) throw invalid("工作表没有可用的单元格区域。");
	yield { row: footer, xml: pending };
}

function parseRow(
	xml: string,
	from: number,
	to: number,
	formats: string[],
	strings: Map<number, string>,
	references: Set<CellPreview>,
) {
	const parser = new SaxesParser();
	const cells = new Map<number, CellPreview>();
	let cell: CellPreview | undefined;
	let type = "";
	let value = "";
	let field = "";
	let formula = "";
	let column = 0;
	parser.on("opentag", ({ name, attributes }) => {
		if (name === "c") {
			column = position(attributes.r ?? "").column;
			if (column < from || column > to) return;
			type = attributes.t ?? "n";
			value = "";
			formula = "";
			cell = { address: attributes.r!, value: null };
			const format = formats[Number(attributes.s ?? 0)];
			if (format && format !== "General") cell.format = boundedText(format, 128);
		}
		if (name === "v" || name === "t" || name === "f") field = name;
	});
	const text = (part: string) => {
		if (!cell) return;
		if (field === "f") formula += part;
		if (field === "v" || field === "t") value += part;
	};
	parser.on("text", text);
	parser.on("cdata", text);
	parser.on("closetag", ({ name }) => {
		if (name === field) field = "";
		if (name !== "c" || !cell) return;
		if (formula) cell.formula = boundedText(formula, 2048);
		if (type === "s") {
			const index = Number(value);
			if (!/^\d+$/.test(value) || !Number.isSafeInteger(index))
				throw invalid("共享字符串索引无效。");
			strings.set(index, "");
			references.add(cell);
			cell.value = index;
		} else if (type === "b") cell.value = value === "1";
		else if (type === "n")
			cell.value = value && Number.isFinite(Number(value)) ? Number(value) : null;
		else cell.value = boundedText(value, 4000);
		cells.set(column, cell);
		cell = undefined;
	});
	parser.write(xml).close();
	return cells;
}

async function sharedStrings(archive: Archive, strings: Map<number, string>, signal?: AbortSignal) {
	if (!strings.size) return;
	const parser = new SaxesParser();
	let index = -1;
	let capture = false;
	let phonetic = false;
	let text = "";
	let remaining = strings.size;
	const decoder = new TextDecoder("utf-8", { fatal: true });
	parser.on("doctype", () => {
		throw invalid("共享字符串包含不支持的声明。");
	});
	parser.on("opentag", ({ name }) => {
		if (name === "si") {
			index++;
			text = "";
		}
		if (name === "rPh") phonetic = true;
		if (name === "t") capture = !phonetic && strings.has(index);
	});
	const collect = (value: string) => {
		if (capture) text = boundedText(text + value, 4000);
	};
	parser.on("text", collect);
	parser.on("cdata", collect);
	parser.on("closetag", ({ name }) => {
		if (name === "t") capture = false;
		if (name === "rPh") phonetic = false;
		if (name === "si" && strings.has(index)) {
			strings.set(index, text);
			remaining--;
		}
	});
	for await (const chunk of partChunks(archive, "xl/sharedStrings.xml", signal)) {
		parser.write(decoder.decode(chunk, { stream: true }));
		if (remaining === 0) return;
	}
	parser.write(decoder.decode()).close();
	if (remaining) throw invalid("工作簿缺少部分共享字符串。");
}

async function formatsOf(archive: Archive, signal?: AbortSignal) {
	if (!archive.entries.has("xl/styles.xml")) return [];
	const formats: string[] = [];
	const custom = new Map<string, string>();
	const parser = new SaxesParser();
	let cellFormats = false;
	parser.on("doctype", () => {
		throw invalid("格式定义包含不支持的声明。");
	});
	parser.on("opentag", ({ name, attributes }) => {
		if (name === "cellXfs") cellFormats = true;
		if (name === "numFmt" && attributes.numFmtId && attributes.formatCode)
			custom.set(attributes.numFmtId, attributes.formatCode);
		if (name === "xf" && cellFormats) {
			const id = attributes.numFmtId ?? "0";
			if (formats.length >= 65536) throw invalid(`单元格格式过多。${splitMessage}`);
			formats.push(custom.get(id) ?? (id === "0" ? "General" : `Excel #${id}`));
		}
	});
	parser.on("closetag", ({ name }) => {
		if (name === "cellXfs") cellFormats = false;
	});
	parser.write((await readMetadata(archive, "xl/styles.xml", signal)).toString("utf8")).close();
	return formats;
}

export async function readSheet(
	archive: Archive,
	path: string,
	range: string,
	signal?: AbortSignal,
) {
	const { from, to } = rectangle(range, 1000);
	const formats = await formatsOf(archive, signal);
	const strings = new Map<number, string>();
	const rows = new Map<number, Map<number, CellPreview>>();
	const references = new Set<CellPreview>();
	for await (const part of fragments(partChunks(archive, path, signal), false)) {
		if (part.row > to.row) break;
		if (part.row < from.row) continue;
		const cells = parseRow(part.xml, from.column, to.column, formats, strings, references);
		rows.set(part.row, cells);
		if (part.row === to.row) break;
	}
	await sharedStrings(archive, strings, signal);
	for (const cell of references) cell.value = strings.get(cell.value as number)!;
	const result: CellPreview[][] = [];
	for (let row = from.row; row <= to.row; row++) {
		const cells: CellPreview[] = [];
		for (let col = from.column; col <= to.column; col++)
			cells.push(
				rows.get(row)?.get(col) ?? { address: `${columnLetters(col)}${row}`, value: null },
			);
		result.push(cells);
	}
	return result;
}

export async function selectRows(
	archive: Archive,
	path: string,
	patch: SheetPatch,
	signal?: AbortSignal,
) {
	const rows = new Set([...patch.cells.values()].map((cell) => cell.row));
	const parts: string[] = [];
	let length = 0;
	for await (const part of fragments(partChunks(archive, path, signal), true)) {
		if (part.row !== 0 && part.row !== footer && !rows.has(part.row)) continue;
		length += part.xml.length;
		if (length > maxSelected) throw invalid(`本次修改涉及的行过多。${splitMessage}`);
		parts.push(part.xml);
	}
	return Buffer.from(parts.join(""));
}

export async function* mergeRows(
	archive: Archive,
	path: string,
	patched: Buffer,
	signal?: AbortSignal,
) {
	const modified = fragments(Readable.from([patched]), false);
	let next = await modified.next();
	for await (const part of fragments(partChunks(archive, path, signal), false)) {
		while (!next.done && next.value.row < part.row) {
			yield Buffer.from(next.value.xml);
			next = await modified.next();
		}
		if (!next.done && next.value.row === part.row) {
			yield Buffer.from(next.value.xml);
			next = await modified.next();
		} else yield Buffer.from(part.xml);
	}
	if (!next.done) throw invalid("工作表修改未能完整写入。");
}
