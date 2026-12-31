import { KernelError } from "@kilo-desktop/kernel";
import { SaxesParser, type SaxesTagNS } from "saxes";

export const SHEET_NS = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
export const DOCUMENT_REL_NS =
	"http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const PACKAGE_REL_NS = "http://schemas.openxmlformats.org/package/2006/relationships";
const CONTENT_NS = "http://schemas.openxmlformats.org/package/2006/content-types";

export interface CellPatch {
	row: number;
	column: number;
	address: string;
	value: string | number | boolean | null | { formula: string };
	styleFrom?: number | undefined;
	copiedStyle?: string;
}

export interface SheetPatch {
	cells: Map<string, CellPatch>;
	widths: Map<number, number>;
}

type Span = { start: number; end: number };
type Splice = Span & { text: string };
type Element = Span & { tag: SaxesTagNS; openEnd: number; closeStart: number };
type DecodeRange = (range: string) => {
	from: { row: number; column: number };
	to: { row: number; column: number };
};
const attr = (element: Element, name: string) => element.tag.attributes[name]?.value;
const is = (element: Element, local: string, ns = SHEET_NS) =>
	element.tag.local === local && element.tag.uri === ns;
const qualify = (element: Element, local: string) =>
	element.tag.prefix ? `${element.tag.prefix}:${local}` : local;
function invalid(reason: string): never {
	throw new KernelError(
		"VALIDATION",
		`Cannot safely edit this workbook: ${reason} No changes were saved.`,
	);
}

function decode(bytes: Buffer): string {
	return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
}

// The package has already passed bounded XML/ZIP preflight. Track offsets into
// the original text; serializing an XML tree would rewrite unrelated content.
function walk(
	xml: string,
	enter: (node: Element, ancestors: readonly Element[]) => void,
	leave?: (node: Element, ancestors: readonly Element[]) => void,
) {
	const parser = new SaxesParser({ xmlns: true });
	const stack: Element[] = [];
	let start = 0;
	parser.on("opentagstart", () => {
		start = xml.lastIndexOf("<", parser.position - 1);
	});
	parser.on("opentag", (tag) => {
		const node = { tag, start, openEnd: parser.position, end: 0, closeStart: 0 };
		enter(node, stack);
		stack.push(node);
	});
	parser.on("closetag", () => {
		const node = stack.pop()!;
		node.end = parser.position;
		node.closeStart = node.tag.isSelfClosing
			? node.openEnd - 2
			: xml.lastIndexOf("<", node.end - 1);
		leave?.(node, stack);
	});
	parser.write(xml).close();
}

function splice(xml: string, edits: Splice[]): string {
	const result: string[] = [];
	let cursor = 0;
	for (const { start, end, text } of edits.sort((a, b) => a.start - b.start || a.end - b.end)) {
		if (start < cursor) invalid("the worksheet has overlapping XML records.");
		result.push(xml.slice(cursor, start), text);
		cursor = end;
	}
	return result.join("") + xml.slice(cursor);
}

function workbookPath(parts: ReadonlyMap<string, Buffer>, name: string): Buffer {
	return parts.get(name) ?? invalid(`a required package part (${name}) is missing.`);
}

function addAttribute(node: Element, name: string, value: string): Splice {
	const start = node.openEnd - (node.tag.isSelfClosing ? 2 : 1);
	return { start, end: start, text: ` ${name}="${value}"` };
}

function replaceAttribute(xml: string, node: Element, name: string, value: string): Splice {
	// Match whole attribute tokens, not text in another attribute's quoted value.
	const open = xml.slice(node.start, node.openEnd);
	for (const token of open.matchAll(/\s+([^\s=]+)\s*=\s*("[^"]*"|'[^']*')/g)) {
		if (token[1] !== name) continue;
		const start = node.start + token.index + token[0].length - token[2]!.length + 1;
		return { start, end: start + token[2]!.length - 2, text: value };
	}
	return addAttribute(node, name, value);
}

function appendChildren(node: Element, text: string): Splice {
	return node.tag.isSelfClosing
		? { start: node.closeStart, end: node.end, text: `>${text}</${node.tag.name}>` }
		: { start: node.closeStart, end: node.closeStart, text };
}

function escape(value: string): string {
	return value
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;")
		.replaceAll("\r", "&#13;");
}

function renderCell(parent: Element, patch: CellPatch, style?: string): string {
	const c = qualify(parent, "c");
	const v = qualify(parent, "v");
	const selectedStyle = patch.copiedStyle ?? style;
	const head = `<${c} r="${patch.address}"${selectedStyle === undefined ? "" : ` s="${selectedStyle}"`}`;
	const value = patch.value;
	if (value === null) return `${head}/>`;
	if (typeof value === "string") {
		const inline = qualify(parent, "is");
		const t = qualify(parent, "t");
		const text = escape(value.replace(/_x[0-9a-f]{4}_/gi, (token) => `_x005F_${token.slice(1)}`));
		return `${head} t="inlineStr"><${inline}><${t} xml:space="preserve">${text}</${t}></${inline}></${c}>`;
	}
	if (typeof value === "object") {
		const f = qualify(parent, "f");
		return `${head}><${f}>${escape(value.formula)}</${f}></${c}>`;
	}
	const type = typeof value === "boolean" ? ' t="b"' : "";
	return `${head}${type}><${v}>${typeof value === "boolean" ? Number(value) : value}</${v}></${c}>`;
}

function renderRows(sheetData: Element, rows: readonly [number, CellPatch[]][]): string {
	const row = qualify(sheetData, "row");
	return rows
		.map(
			([number, cells]) =>
				`<${row} r="${number}">${cells.map((cell) => renderCell(sheetData, cell)).join("")}</${row}>`,
		)
		.join("");
}

function lowerBound<T>(values: readonly T[], minimum: number, key: (value: T) => number) {
	let low = 0;
	let high = values.length;
	while (low < high) {
		const mid = Math.floor((low + high) / 2);
		if (key(values[mid]!) < minimum) low = mid + 1;
		else high = mid;
	}
	return low;
}

type ColumnSpan = { node: Element; min: number; max: number };

function worksheetFormats(
	xml: string,
	patches: readonly CellPatch[],
	widths: ReadonlyMap<number, number>,
	decodeRange: DecodeRange,
): Splice[] {
	const sources = new Map<number, Map<number, string | undefined>>();
	for (const { row, styleFrom } of patches) {
		if (styleFrom === undefined) continue;
		const cells = sources.get(row) ?? new Map();
		cells.set(styleFrom, undefined);
		sources.set(row, cells);
	}
	if (!sources.size && !widths.size) return [];
	const rowStyles = new Map<number, string>();
	const columns: ColumnSpan[] = [];
	let cols: Element | undefined;
	let sheetData: Element | undefined;
	let root: Element | undefined;
	let defaultWidth: string | undefined;
	walk(xml, (node, parents) => {
		const parent = parents.at(-1);
		if (!parents.length) root = node;
		if (parents.length === 1) {
			if (is(node, "cols")) {
				if (cols) invalid("the worksheet has multiple column layouts.");
				cols = node;
			}
			if (is(node, "sheetFormatPr")) defaultWidth = attr(node, "defaultColWidth");
			if (is(node, "sheetData")) sheetData = node;
		}
		if (parent && parent === cols) {
			if (!is(node, "col")) invalid("the worksheet has an unsupported column layout.");
			const min = Number(attr(node, "min"));
			const max = Number(attr(node, "max"));
			if (min <= (columns.at(-1)?.max ?? 0))
				invalid("the worksheet has overlapping or unordered column ranges.");
			columns.push({ node, min, max });
		}
		if (parent && parent === sheetData && is(node, "row")) {
			const row = Number(attr(node, "r"));
			const style = attr(node, "s");
			if (
				sources.has(row) &&
				style !== undefined &&
				/^(?:1|true)$/.test(attr(node, "customFormat") ?? "")
			)
				rowStyles.set(row, style);
		}
		if (parents.length === 3 && sheetData && parents[1] === sheetData && is(node, "c")) {
			const cells = sources.get(Number(attr(parent!, "r")));
			if (!cells) return;
			const { column } = decodeRange(attr(node, "r") ?? "").from;
			if (cells.has(column)) cells.set(column, attr(node, "s"));
		}
	});
	const columnAt = (column: number) => {
		const range = columns[lowerBound(columns, column, ({ max }) => max)];
		return range && range.min <= column ? range.node : undefined;
	};
	for (const patch of patches) {
		const { row, styleFrom } = patch;
		if (styleFrom === undefined) continue;
		const sourceColumn = columnAt(styleFrom);
		const style =
			sources.get(row)?.get(styleFrom) ??
			rowStyles.get(row) ??
			(sourceColumn ? attr(sourceColumn, "style") : undefined) ??
			"0";
		if (!/^\d{1,8}$/.test(style)) invalid("a source cell has an invalid style reference.");
		patch.copiedStyle = style;
	}
	if (!widths.size) return [];
	if (!sheetData || !root) invalid("the target worksheet has no cell grid.");
	const edits: Splice[] = [];
	const targets = [...widths.keys()].sort((a, b) => a - b);
	const widthOf = (column: number) => {
		const node = columnAt(column);
		const width = (node ? attr(node, "width") : undefined) ?? defaultWidth;
		if (
			width !== undefined &&
			(!/^(?:\d+\.?\d*|\.\d+)(?:[Ee][+-]?\d+)?$/.test(width) || Number(width) > 255)
		)
			invalid("the source column has an invalid width.");
		return width;
	};
	const newColumn = (parent: Element, column: number, width: string) =>
		`<${qualify(parent, "col")} min="${column}" max="${column}" width="${width}" customWidth="1"/>`;
	if (!cols) {
		// Without a column layout, every column already shares the sheet default.
		return [];
	}
	const colGroup = cols;
	let next = 0;
	const insertBefore = (limit: number) => {
		let text = "";
		while (targets[next] !== undefined && targets[next]! < limit) {
			const column = targets[next++]!;
			const width = widthOf(widths.get(column)!);
			if (width !== undefined && width !== defaultWidth) text += newColumn(colGroup, column, width);
		}
		return text;
	};
	for (const { node, min, max } of columns) {
		const prefix = insertBefore(min);
		let start = min;
		let replacement = "";
		while (targets[next] !== undefined && targets[next]! <= max) {
			const column = targets[next++]!;
			const width = widthOf(widths.get(column)!);
			if (width === (attr(node, "width") ?? defaultWidth)) continue;
			if (start < column) replacement += columnRecord(xml, node, start, column - 1);
			replacement += columnRecord(xml, node, column, column, { width });
			start = column + 1;
		}
		if (replacement && start <= max) replacement += columnRecord(xml, node, start, max);
		if (prefix || replacement)
			edits.push({
				start: node.start,
				end: node.end,
				text: prefix + (replacement || xml.slice(node.start, node.end)),
			});
	}
	const tail = insertBefore(Infinity);
	if (tail) edits.push(appendChildren(cols, tail));
	return edits;
}

function columnRecord(
	xml: string,
	node: Element,
	min: number,
	max: number,
	resize?: { width: string | undefined },
) {
	const edits = [
		replaceAttribute(xml, node, "min", String(min)),
		replaceAttribute(xml, node, "max", String(max)),
	];
	if (resize?.width !== undefined) {
		edits.push(replaceAttribute(xml, node, "width", resize.width));
		edits.push(replaceAttribute(xml, node, "customWidth", "1"));
	} else if (resize) {
		const open = xml.slice(node.start, node.openEnd);
		for (const token of open.matchAll(/\s+([^\s=]+)\s*=\s*(?:"[^"]*"|'[^']*')/g)) {
			if (token[1] !== "width" && token[1] !== "customWidth") continue;
			const start = node.start + token.index;
			edits.push({ start, end: start + token[0].length, text: "" });
		}
	}
	return splice(
		xml.slice(node.start, node.end),
		edits.map(({ start, end, text }) => ({
			start: start - node.start,
			end: end - node.start,
			text,
		})),
	);
}

function patchSheet(
	xml: string,
	{ cells, widths }: SheetPatch,
	decodeRange: DecodeRange,
	address: (row: number, column: number) => string,
	tableRanges: ReadonlyMap<string, string>,
) {
	const patches = [...cells.values()];
	const formatEdits = worksheetFormats(xml, patches, widths, decodeRange);
	const byRow = new Map<number, CellPatch[]>();
	for (const patch of patches) {
		const row = byRow.get(patch.row) ?? [];
		row.push(patch);
		byRow.set(patch.row, row);
	}
	const pending = [...byRow].sort(([a], [b]) => a - b);
	for (const cells of byRow.values()) cells.sort((a, b) => a.column - b.column);
	const edits = formatEdits;
	let dimension: Element | undefined;
	let sheetData: Element | undefined;
	let rowIndex = 0;
	let lastRow = 0;
	let cellIndex = 0;
	let lastColumn = 0;
	let rowPatches: CellPatch[] | undefined;
	let editedCell: CellPatch | undefined;
	let formulaChanged = patches.some(({ value }) => value !== null && typeof value === "object");
	let sharedStringsRemoved = 0;
	let rangeChecks = 0;
	const guardRange = (value: string, reason: string) => {
		const { from, to } = decodeRange(value.replaceAll("$", ""));
		for (
			let i = lowerBound(pending, from.row, ([row]) => row);
			i < pending.length && pending[i]![0] <= to.row;
			i++
		) {
			if (++rangeChecks > 1_000_000)
				invalid("the worksheet has too many overlapping features to verify.");
			const cells = pending[i]![1];
			const match = cells[lowerBound(cells, from.column, ({ column }) => column)];
			if (match && match.column <= to.column) invalid(reason);
		}
	};
	for (const ref of tableRanges.values())
		guardRange(ref, "an edited cell belongs to an Excel table.");
	walk(
		xml,
		(node, parents) => {
			const parent = parents.at(-1);
			if (parents.length === 1) {
				if (is(node, "sheetProtection")) invalid("the target worksheet is protected.");
				if (is(node, "dimension")) dimension = node;
				if (is(node, "sheetData")) {
					if (sheetData) invalid("the worksheet contains multiple cell grids.");
					sheetData = node;
				}
			}
			if (parents.length === 2 && parent && is(parent, "tableParts") && is(node, "tablePart")) {
				const id = relationshipId(node);
				if (!id || !tableRanges.has(id)) invalid("a worksheet table definition is missing.");
			}
			if (
				parents.length === 2 &&
				parent &&
				((is(parent, "mergeCells") && is(node, "mergeCell")) ||
					(is(parent, "hyperlinks") && is(node, "hyperlink")))
			) {
				const range = attr(node, "ref");
				if (range) guardRange(range, "an edited cell belongs to a merged range or hyperlink.");
			}
			if (parent === sheetData && parent && is(node, "row")) {
				const row = Number(attr(node, "r"));
				if (row <= lastRow) invalid("worksheet rows are not in coordinate order.");
				lastRow = row;
				const first = rowIndex;
				while (pending[rowIndex] && pending[rowIndex]![0] < row) rowIndex++;
				if (rowIndex > first)
					edits.push({
						start: node.start,
						end: node.start,
						text: renderRows(parent, pending.slice(first, rowIndex)),
					});
				rowPatches = pending[rowIndex]?.[0] === row ? pending[rowIndex++]![1] : undefined;
				cellIndex = 0;
				lastColumn = 0;
			}
			if (
				sheetData &&
				parents[1] === sheetData &&
				parents.length === 3 &&
				parent &&
				is(parent, "row")
			) {
				if (!is(node, "c")) {
					if (rowPatches) invalid("an edited row contains unsupported structures.");
					return;
				}
				if (!rowPatches) return;
				const column = decodeRange(attr(node, "r") ?? "").from.column;
				if (column <= lastColumn) invalid("cells on an edited row are not in coordinate order.");
				lastColumn = column;
				const first = cellIndex;
				while (rowPatches[cellIndex] && rowPatches[cellIndex]!.column < column) cellIndex++;
				if (cellIndex > first)
					edits.push({
						start: node.start,
						end: node.start,
						text: rowPatches
							.slice(first, cellIndex)
							.map((cell) => renderCell(parent, cell))
							.join(""),
					});
				editedCell = rowPatches[cellIndex]?.column === column ? rowPatches[cellIndex++] : undefined;
				if (
					editedCell &&
					Object.keys(node.tag.attributes).some((key) => !["r", "s", "t"].includes(key))
				)
					invalid("an edited cell has unsupported metadata.");
			}
			if (
				sheetData &&
				parents[1] === sheetData &&
				parents.length === 4 &&
				is(node, "f") &&
				parent &&
				is(parent, "c")
			) {
				const range = attr(node, "ref");
				if (range && ["shared", "array", "dataTable"].includes(attr(node, "t") ?? ""))
					guardRange(range, "an edited cell belongs to a shared, array or data-table formula.");
				if (editedCell) {
					if (
						Object.keys(node.tag.attributes).some(
							(key) => key !== "t" || attr(node, key) !== "normal",
						)
					)
						invalid("an edited cell has a shared, array or data-table formula.");
					formulaChanged = true;
				}
			}
			if (
				editedCell &&
				parent &&
				is(parent, "c") &&
				!["f", "v", "is"].some((name) => is(node, name))
			)
				invalid("an edited cell contains unsupported structures.");
		},
		(node, parents) => {
			const parent = parents.at(-1);
			if (editedCell && parent && is(node, "c") && is(parent, "row")) {
				const style = attr(node, "s");
				if (style !== undefined && !/^\d{1,8}$/.test(style))
					invalid("an edited cell has an invalid style reference.");
				if (attr(node, "t") === "s") sharedStringsRemoved++;
				edits.push({
					start: node.start,
					end: node.end,
					text: renderCell(parent, editedCell, style),
				});
				editedCell = undefined;
			}
			if (parent === sheetData && is(node, "row") && rowPatches) {
				if (cellIndex < rowPatches.length)
					edits.push(
						appendChildren(
							node,
							rowPatches
								.slice(cellIndex)
								.map((cell) => renderCell(node, cell))
								.join(""),
						),
					);
				const spans = attr(node, "spans");
				const bounds = /^(\d+):(\d+)$/.exec(spans ?? "");
				if (bounds) {
					const first = Math.min(Number(bounds[1]), rowPatches[0]!.column);
					const last = Math.max(Number(bounds[2]), rowPatches.at(-1)!.column);
					if (`${first}:${last}` !== spans)
						edits.push(replaceAttribute(xml, node, "spans", `${first}:${last}`));
				}
				rowPatches = undefined;
			}
			if (node === sheetData && rowIndex < pending.length)
				edits.push(appendChildren(node, renderRows(node, pending.slice(rowIndex))));
		},
	);
	if (!sheetData) invalid("the target worksheet has no cell grid.");
	const ref = dimension && attr(dimension, "ref");
	if (dimension && ref) {
		const bounds = decodeRange(ref);
		for (const { row, column } of patches) {
			bounds.from.row = Math.min(bounds.from.row, row);
			bounds.from.column = Math.min(bounds.from.column, column);
			bounds.to.row = Math.max(bounds.to.row, row);
			bounds.to.column = Math.max(bounds.to.column, column);
		}
		const first = address(bounds.from.row, bounds.from.column);
		const last = address(bounds.to.row, bounds.to.column);
		const next = first === last ? first : `${first}:${last}`;
		if (ref !== next) edits.push(replaceAttribute(xml, dimension, "ref", next));
	}
	return { bytes: Buffer.from(splice(xml, edits), "utf8"), formulaChanged, sharedStringsRemoved };
}

function relationshipId(node: Element) {
	return Object.values(node.tag.attributes).find(
		(attribute) => attribute.uri === DOCUMENT_REL_NS && attribute.local === "id",
	)?.value;
}

function tableRangesForSheet(parts: ReadonlyMap<string, Buffer>, path: string) {
	const relative = path.slice("xl/worksheets/".length);
	const rel = parts.get(`xl/worksheets/_rels/${relative}.rels`);
	const ranges = new Map<string, string>();
	if (!rel) return ranges;
	walk(decode(rel), (node, parents) => {
		if (
			parents.length !== 1 ||
			!is(node, "Relationship", PACKAGE_REL_NS) ||
			attr(node, "Type") !== `${DOCUMENT_REL_NS}/table`
		)
			return;
		const target = /^(?:\.\.\/|\/xl\/)(tables\/table[1-9]\d{0,5}\.xml)$/.exec(
			attr(node, "Target") ?? "",
		);
		const id = attr(node, "Id");
		if (!target || !id || ranges.has(id))
			invalid("the worksheet has an unsupported table relationship.");
		const xml = decode(workbookPath(parts, `xl/${target[1]}`));
		walk(xml, (table, ancestors) => {
			if (ancestors.length) return;
			const ref = attr(table, "ref");
			if (!is(table, "table") || !ref) invalid("the worksheet has an invalid table range.");
			ranges.set(id, ref);
		});
	});
	return ranges;
}

export function workbookLayout(parts: ReadonlyMap<string, Buffer>) {
	if ([...parts.keys()].some((name) => /(?:^|\/)_xmlsignatures\//i.test(name)))
		invalid("the workbook is digitally signed.");
	const workbook = decode(workbookPath(parts, "xl/workbook.xml"));
	const relationsPath = "xl/_rels/workbook.xml.rels";
	const relations = decode(workbookPath(parts, relationsPath));
	const relationships = new Map<string, string>();
	const relationshipIds = new Set<string>();
	const chains: Element[] = [];
	walk(relations, (node, parents) => {
		if (!parents.length && !is(node, "Relationships", PACKAGE_REL_NS))
			invalid("the workbook relationship part is invalid.");
		if (parents.length !== 1 || !is(node, "Relationship", PACKAGE_REL_NS)) return;
		const id = attr(node, "Id") ?? "";
		if (!id || relationshipIds.has(id)) invalid("workbook package relationships are ambiguous.");
		relationshipIds.add(id);
		const type = attr(node, "Type");
		if (type === `${DOCUMENT_REL_NS}/calcChain`) chains.push(node);
		if (type !== `${DOCUMENT_REL_NS}/worksheet`) return;
		const target = attr(node, "Target") ?? "";
		if (!/^(?:\/xl\/)?worksheets\/sheet[1-9]\d{0,5}\.xml$/.test(target))
			invalid("worksheet package relationships are ambiguous.");
		relationships.set(id, target.startsWith("/") ? target.slice(1) : `xl/${target}`);
	});
	const sheets = new Map<string, string>();
	const names: string[] = [];
	let calcPr: Element | undefined;
	let appendBefore: Element | undefined;
	let root: Element | undefined;
	walk(workbook, (node, parents) => {
		if (parents.length === 0) root = node;
		if (parents.length === 1 && is(node, "calcPr")) calcPr = node;
		if (
			parents.length === 1 &&
			[
				"oleSize",
				"customWorkbookViews",
				"pivotCaches",
				"smartTagPr",
				"smartTagTypes",
				"webPublishing",
				"fileRecoveryPr",
				"webPublishObjects",
				"extLst",
			].some((name) => is(node, name))
		)
			appendBefore ??= node;
		if (parents.length !== 2 || !is(node, "sheet") || !is(parents[1]!, "sheets")) return;
		const name = attr(node, "name")?.toLowerCase();
		const path = relationships.get(relationshipId(node) ?? "");
		if (!name || !path || sheets.has(name) || [...sheets.values()].includes(path))
			invalid("worksheet package relationships are ambiguous.");
		sheets.set(name, path);
		names.push(attr(node, "name")!);
	});
	return { sheets, names, workbook, relationsPath, relations, chains, calcPr, appendBefore, root };
}

export function patchPackage(
	parts: Map<string, Buffer>,
	selected: ReadonlyMap<string, SheetPatch>,
	decodeRange: DecodeRange,
	address: (row: number, column: number) => string,
	hasFormula: boolean,
) {
	const { sheets, workbook, relationsPath, relations, chains, calcPr, appendBefore, root } =
		workbookLayout(parts);
	let formulaChanged = false;
	let sharedStringsRemoved = 0;
	for (const [sheet, patches] of selected) {
		const path = sheets.get(sheet) ?? invalid("the requested worksheet does not exist.");
		const result = patchSheet(
			decode(workbookPath(parts, path)),
			patches,
			decodeRange,
			address,
			tableRangesForSheet(parts, path),
		);
		parts.set(path, result.bytes);
		formulaChanged ||= result.formulaChanged;
		sharedStringsRemoved += result.sharedStringsRemoved;
	}
	if (sharedStringsRemoved) {
		const stringsPath = "xl/sharedStrings.xml";
		const strings = decode(workbookPath(parts, stringsPath));
		walk(strings, (node, parents) => {
			if (parents.length || !is(node, "sst")) return;
			const count = attr(node, "count");
			if (count === undefined) return;
			const remaining = Number(count) - sharedStringsRemoved;
			if (!/^\d{1,10}$/.test(count) || remaining < 0)
				invalid("the shared string count is invalid.");
			parts.set(
				stringsPath,
				Buffer.from(splice(strings, [replaceAttribute(strings, node, "count", String(remaining))])),
			);
		});
	}
	if (formulaChanged && chains.length) {
		// The calculation chain is derived ordering data; Excel recreates it.
		if (
			chains.length !== 1 ||
			!["calcChain.xml", "/xl/calcChain.xml"].includes(attr(chains[0]!, "Target") ?? "") ||
			!parts.has("xl/calcChain.xml")
		)
			invalid("the calculation chain has an unsupported layout.");
		parts.delete("xl/calcChain.xml");
		parts.set(relationsPath, Buffer.from(splice(relations, [{ ...chains[0]!, text: "" }])));
		const contentPath = "[Content_Types].xml";
		const content = decode(workbookPath(parts, contentPath));
		const remove: Splice[] = [];
		walk(
			content,
			() => {},
			(node, parents) => {
				if (
					parents.length === 1 &&
					is(node, "Override", CONTENT_NS) &&
					attr(node, "PartName") === "/xl/calcChain.xml"
				)
					remove.push({ ...node, text: "" });
			},
		);
		if (remove.length) parts.set(contentPath, Buffer.from(splice(content, remove)));
	}
	if (!formulaChanged && !(hasFormula && [...selected.values()].some(({ cells }) => cells.size)))
		return;
	if (calcPr && attr(calcPr, "fullCalcOnLoad") !== "1") {
		parts.set(
			"xl/workbook.xml",
			Buffer.from(splice(workbook, [replaceAttribute(workbook, calcPr, "fullCalcOnLoad", "1")])),
		);
	} else if (!calcPr && root) {
		const text = `<${qualify(root, "calcPr")} fullCalcOnLoad="1"/>`;
		const at = appendBefore?.start ?? root.closeStart;
		parts.set("xl/workbook.xml", Buffer.from(splice(workbook, [{ start: at, end: at, text }])));
	}
}
