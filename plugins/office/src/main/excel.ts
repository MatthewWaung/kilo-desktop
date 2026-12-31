import { crc32 } from "node:zlib";
import { KernelError } from "@kilo-desktop/kernel";
import ExcelJS, { type Cell, type Workbook, type Worksheet } from "exceljs";
import JSZip from "jszip";
import { SaxesParser } from "saxes";
import { fromBuffer, type Entry, type ZipFile } from "yauzl";
import type { CellPreview, ExcelChange } from "../contracts/index";
import { patchPackage, type SheetPatch } from "./xlsx-patch";

const MAX_ZIP_BYTES = 16 * 1024 * 1024;
const MAX_PART_BYTES = 8 * 1024 * 1024;
const MAX_XML_BYTES = 32 * 1024 * 1024;
const MAX_ENTRIES = 256;
const MAX_SHEETS = 64;
const MAX_ROWS = 1_048_576;
const MAX_COLUMNS = 16_384;
const MAX_RANGE_CELLS = 1_000;
const MAX_WORKBOOK_CELLS = 250_000;
const MAX_WORKBOOK_ROWS = 100_000;
const MAX_FORMATTED_COLUMNS = 100_000;
const MAX_DRAFT_EDITS = 100_000;
const MAX_CELL_SLOTS = 2_000_000;
const MAX_XML_ELEMENTS = 350_000;
const MAX_WORKSHEET_ELEMENTS = 800_000;
const MAIN_NS = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const REL_NS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const PKG_REL_NS = "http://schemas.openxmlformats.org/package/2006/relationships";
const CONTENT_NS = "http://schemas.openxmlformats.org/package/2006/content-types";
const XML_NS = "http://www.w3.org/XML/1998/namespace";
const XMLNS_NS = "http://www.w3.org/2000/xmlns/";
const MARKUP_NS = "http://schemas.openxmlformats.org/markup-compatibility/2006";
const LAYOUT_NS = "http://schemas.microsoft.com/office/spreadsheetml/2009/9/ac";
const SLICER_STYLE_NS = "http://schemas.microsoft.com/office/spreadsheetml/2009/9/main";
const TIMELINE_STYLE_NS = "http://schemas.microsoft.com/office/spreadsheetml/2010/11/main";
const CONTROL_TEXT = /[\p{Cc}\uFFFE\uFFFF]/u;
const SHEET_PATH = /^xl\/worksheets\/sheet[1-9]\d{0,5}\.xml$/;
const SHEET_RELS_PATH = /^xl\/worksheets\/_rels\/sheet[1-9]\d{0,5}\.xml\.rels$/;
const THEME_PATH = /^xl\/theme\/theme[1-9]\d{0,5}\.xml$/;
const CORE_PATHS = new Set([
	"[Content_Types].xml",
	"_rels/.rels",
	"xl/workbook.xml",
	"xl/_rels/workbook.xml.rels",
	"xl/styles.xml",
	"xl/sharedStrings.xml",
	"docProps/core.xml",
	"docProps/app.xml",
]);

const SHEET_ELEMENTS = new Set(
	(
		"worksheet sheetPr tabColor outlinePr pageSetUpPr dimension sheetViews sheetView pane selection " +
		"sheetFormatPr cols col sheetData row c v is t r rPr f mergeCells mergeCell printOptions pageMargins pageSetup " +
		"headerFooter oddHeader oddFooter evenHeader evenFooter firstHeader firstFooter"
	).split(" "),
);
const WORKBOOK_ELEMENTS = new Set(
	"workbook fileVersion workbookPr bookViews workbookView sheets sheet calcPr".split(" "),
);
const STRING_ELEMENTS = new Set(
	"sst si t r rPr rFont charset family b i strike outline shadow condense extend color sz u vertAlign scheme".split(
		" ",
	),
);
const STYLE_ELEMENTS = new Set(
	(
		"styleSheet numFmts numFmt fonts font name charset family b i strike outline shadow condense extend color " +
		"sz u vertAlign scheme fills fill patternFill fgColor bgColor gradientFill stop borders border left right top bottom diagonal vertical horizontal " +
		"cellStyleXfs cellXfs xf alignment protection cellStyles cellStyle dxfs tableStyles colors indexedColors rgbColor mruColors"
	).split(" "),
);
const COMMON_RELATIONSHIPS = new Set(
	["worksheet", "styles", "theme", "sharedStrings", "officeDocument", "extended-properties"]
		.map((type) => `${REL_NS}/${type}`)
		.concat(`${PKG_REL_NS}/metadata/core-properties`),
);
export const ACTIVE_PART =
	/(?:^|\/)(?:vba[^/]*|activex|embeddings|encryptioninfo|encryptedpackage)(?:[/.]|$)|\.bin$/i;
export const ACTIVE_TYPE = /(?:macroenabled|macrosheet|activex|vbaproject|oleobject|encrypt)/i;

const workbookRestrictions = new WeakMap<Workbook, string | null>();

function invalid(message: string): never {
	throw new KernelError("VALIDATION", message);
}

// Only bounded-reader capacity failures may be retried by the local streaming reader.
export class WorkbookCapacityError extends KernelError {
	static override [Symbol.hasInstance](value: unknown): boolean {
		return Function.prototype[Symbol.hasInstance].call(this, value);
	}

	constructor(message: string) {
		super("VALIDATION", message);
	}
}

function requireEditable(book: Workbook): void {
	const restriction = workbookRestrictions.get(book);
	if (restriction !== null) {
		throw new KernelError(
			"VALIDATION",
			"This workbook contains unsupported Excel features and can only be previewed. No changes were saved.",
			{
				detail: restriction ?? "Workbook did not pass the import checks.",
			},
		);
	}
}

interface Position {
	row: number;
	column: number;
}

function columnNumber(column: string): number {
	if (!/^[A-Za-z]{1,3}$/.test(column)) invalid("Enter a valid Excel column (A–XFD).");
	const number = [...column.toUpperCase()].reduce(
		(result, char) => result * 26 + char.charCodeAt(0) - 64,
		0,
	);
	if (number > MAX_COLUMNS) invalid("Enter a valid Excel column (A–XFD).");
	return number;
}

export function columnLetters(column: number): string {
	let result = "";
	for (let n = column; n > 0; n = Math.floor((n - 1) / 26)) {
		result = String.fromCharCode(65 + ((n - 1) % 26)) + result;
	}
	return result;
}

export function position(address: string): Position {
	const match = /^([A-Za-z]{1,3})([1-9]\d{0,6})$/.exec(address);
	if (!match || Number(match[2]) > MAX_ROWS)
		invalid("Enter a valid Excel cell address (A1–XFD1048576).");
	return { row: Number(match[2]), column: columnNumber(match[1]!) };
}

export function rectangle(range: string, limit: number) {
	const [first, last, ...extra] = range.split(":");
	const from = position(first ?? "");
	const to = position(last ?? first ?? "");
	const rows = to.row - from.row + 1;
	const columns = to.column - from.column + 1;
	if (extra.length || rows < 1 || columns < 1 || rows * columns > limit) {
		invalid(`Enter an ordered cell range of at most ${limit} cells.`);
	}
	return { from, to, cells: rows * columns };
}

function worksheet(book: Workbook, sheet: string): Worksheet {
	const result = book.getWorksheet(sheet);
	if (!result) throw new KernelError("NOT_FOUND", "The requested worksheet does not exist.");
	return result;
}

export function validateSheetName(sheet: string): void {
	if (
		!sheet.trim() ||
		sheet.length > 31 ||
		/[\\/?*:[\]\p{Cc}]|^'|'$/u.test(sheet) ||
		/^history$/i.test(sheet)
	) {
		invalid(
			"Enter an Excel worksheet name of 1–31 characters without reserved characters or names.",
		);
	}
}

function validateText(text: string, max: number, label: string): void {
	if (
		text.length > max ||
		CONTROL_TEXT.test(text.replace(/[\t\r\n]/g, "")) ||
		/[\uD800-\uDFFF]/u.test(text)
	) {
		invalid(`${label} contains unsupported characters or exceeds ${max} characters.`);
	}
}

const FUNCTIONS = new Set(
	(
		"ABS AND AVERAGE AVERAGEIF AVERAGEIFS CEILING CEILING.MATH CHOOSE CONCAT CONCATENATE COUNT COUNTA " +
		"COUNTBLANK COUNTIF COUNTIFS DATE DATEDIF DAY DAYS EDATE EOMONTH EXACT FALSE FIND FIXED FLOOR FLOOR.MATH FV HLOOKUP IF IFERROR IFNA IFS " +
		"INDEX INT IPMT IRR ISBLANK ISERROR ISLOGICAL ISNA ISNUMBER ISTEXT LEFT LEN LOWER MATCH MAX MEDIAN MIN MOD MONTH MROUND N NA NOT NPER NPV OR " +
		"PMT POWER PPMT PRODUCT PROPER PV RATE REPLACE RIGHT ROUND ROUNDDOWN ROUNDUP SEARCH SIGN SQRT SUBSTITUTE SUM SUMIF SUMIFS SUMPRODUCT SWITCH " +
		"TEXT TIME TODAY TRIM TRUE UPPER VALUE VLOOKUP WEEKDAY WORKDAY XIRR XNPV YEAR YEARFRAC"
	).split(" "),
);

interface FormulaReference extends Position {
	columnFixed: boolean;
	rowFixed: boolean;
}

interface FormulaToken {
	text: string;
	kind: "string" | "sheet" | "number" | "name" | "operator";
	reference?: FormulaReference;
	functionName?: string;
}

function tokenizeFormula(formula: string): FormulaToken[] {
	const tokens: FormulaToken[] = [];
	const tokenPattern =
		/\s+|"(?:[^"]|"")*"|'(?:[^']|'')*'|\$?[A-Za-z_][A-Za-z0-9_.]*\$?\d*|(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?|<>|<=|>=|[()+\-*/^%&=<>!, :]/gy;
	let cursor = 0;
	while (cursor < formula.length) {
		const text = tokenPattern.exec(formula)?.[0];
		if (!text) invalid("This formula contains unsupported Excel syntax.");
		cursor += text.length;
		if (text.trim() === "") continue;
		const kind = text.startsWith('"')
			? "string"
			: text.startsWith("'")
				? "sheet"
				: /^[A-Za-z_$]/.test(text)
					? "name"
					: /^[\d.]/.test(text)
						? "number"
						: "operator";
		tokens.push({ text, kind });
	}
	return tokens;
}

const FUTURE_FUNCTION = /^(?:CONCAT|IFS|SWITCH)$/i;

export function parseFormula(
	input: string,
	sheetExists?: (sheet: string) => boolean,
	fromPackage = false,
): FormulaToken[] {
	validateText(input, 2048, "The formula");
	if (/\p{Cc}/u.test(input)) invalid("A formula cannot contain control characters.");
	const tokens = tokenizeFormula(input.trim().replace(/^=/, ""));
	let index = 0;
	const peek = () => tokens[index]?.text;
	const consume = (text: string) => {
		if (peek() !== text) return false;
		index++;
		return true;
	};
	const fail = (): never =>
		invalid(
			"Only formulas with local cell references and supported Excel functions can be edited.",
		);
	const reference = () => {
		const token = tokens[index++];
		const match = /^(\$?)([A-Za-z]{1,3})(\$?)([1-9]\d{0,6})$/.exec(token?.text ?? "");
		if (!token || !match) return fail();
		token.reference = {
			...position(`${match[2]}${match[4]}`),
			columnFixed: match[1] === "$",
			rowFixed: match[3] === "$",
		};
	};
	const qualifiedReference = () => {
		const token = tokens[index];
		if (tokens[index + 1]?.text === "!") {
			if (!token || (token.kind !== "sheet" && token.kind !== "name")) return fail();
			const sheet =
				token.kind === "sheet" ? token.text.slice(1, -1).replaceAll("''", "'") : token.text;
			validateSheetName(sheet);
			if (sheetExists && !sheetExists(sheet))
				invalid("A formula refers to a worksheet that does not exist in this workbook.");
			index += 2;
		}
		reference();
	};
	const binary = new Set(["+", "-", "*", "/", "^", "&", "=", "<>", "<=", ">=", ">", "<"]);
	function expression(depth: number): void {
		if (depth > 48) invalid("The formula is too deeply nested.");
		const operand = () => {
			while (consume("+") || consume("-")) {
				/* unary operators */
			}
			const token = tokens[index];
			if (consume("(")) {
				expression(depth + 1);
				if (!consume(")")) fail();
			} else if (token?.kind === "name" && tokens[index + 1]?.text === "(") {
				const raw = token.text.toUpperCase();
				const name =
					fromPackage && raw.startsWith("_XLFN.") && FUTURE_FUNCTION.test(raw.slice(6))
						? raw.slice(6)
						: raw;
				if (!FUNCTIONS.has(name)) fail();
				token.functionName = name;
				index += 2;
				if (!consume(")")) {
					do {
						expression(depth + 1);
					} while (consume(","));
					if (!consume(")")) fail();
				}
			} else if (
				token?.kind === "string" ||
				token?.kind === "number" ||
				((token?.text.toUpperCase() === "TRUE" || token?.text.toUpperCase() === "FALSE") &&
					tokens[index + 1]?.text !== "!")
			) {
				index++;
			} else {
				qualifiedReference();
				if (consume(":")) reference();
			}
			while (consume("%")) {
				/* percent suffixes */
			}
		};
		operand();
		while (binary.has(peek() ?? "")) {
			index++;
			operand();
		}
	}
	expression(0);
	if (index !== tokens.length) fail();
	return tokens;
}

function translateFormula(
	tokens: FormulaToken[],
	rows = 0,
	columns = 0,
	forPackage = false,
): string {
	const formula = tokens
		.map(({ text, reference, functionName }) => {
			if (forPackage && functionName && FUTURE_FUNCTION.test(functionName))
				return `_xlfn.${functionName}`;
			if (!reference || (rows === 0 && columns === 0)) return text;
			const row = reference.row + (reference.rowFixed ? 0 : rows);
			const column = reference.column + (reference.columnFixed ? 0 : columns);
			if (row < 1 || row > MAX_ROWS || column < 1 || column > MAX_COLUMNS) {
				invalid("Filling this formula would create a reference outside the worksheet.");
			}
			return `${reference.columnFixed ? "$" : ""}${columnLetters(column)}${reference.rowFixed ? "$" : ""}${row}`;
		})
		.join("");
	validateText(formula, 2048, "The formula");
	return formula;
}

function openZip(bytes: Buffer): Promise<ZipFile> {
	return new Promise((resolve, reject) => {
		fromBuffer(
			bytes,
			{ lazyEntries: true, strictFileNames: true, validateEntrySizes: true },
			(error, result) => {
				if (error) reject(error);
				else resolve(result);
			},
		);
	});
}

async function readPart(zip: ZipFile, entry: Entry, remaining: number): Promise<Buffer> {
	if (entry.uncompressedSize > MAX_PART_BYTES || entry.uncompressedSize > remaining) {
		throw new WorkbookCapacityError(
			"The workbook expands beyond the supported size limit. Please split the file.",
		);
	}
	const stream = await new Promise<NodeJS.ReadableStream>((resolve, reject) => {
		zip.openReadStream(entry, (error, result) => {
			if (error) reject(error);
			else resolve(result);
		});
	});
	let size = 0;
	let crc = 0;
	const chunks: Buffer[] = [];
	for await (const chunk of stream) {
		const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
		size += bytes.length;
		if (size > entry.uncompressedSize || size > MAX_PART_BYTES || size > remaining) {
			throw new WorkbookCapacityError(
				"The workbook expands beyond the supported size limit. Please split the file.",
			);
		}
		crc = crc32(bytes, crc);
		chunks.push(bytes);
	}
	if (size !== entry.uncompressedSize || crc !== entry.crc32)
		invalid("A workbook archive entry is damaged.");
	return Buffer.concat(chunks, size);
}

interface Inspection {
	restriction: string | null;
	writeRestriction: string | null;
	hasFormula: boolean;
	cells: number;
	rows: number;
	cellSlots: number;
	mergedCells: number;
	columnSpans: number;
	sheets: number;
}

function inspectXml(path: string, bytes: Buffer, inspection: Inspection): void {
	const parser = new SaxesParser({ xmlns: true });
	const sheet = SHEET_PATH.test(path);
	const allowedElements = sheet
		? SHEET_ELEMENTS
		: path === "xl/workbook.xml"
			? WORKBOOK_ELEMENTS
			: path === "xl/styles.xml"
				? STYLE_ELEMENTS
				: path === "xl/sharedStrings.xml"
					? STRING_ELEMENTS
					: null;
	const root = sheet
		? "worksheet"
		: path === "xl/workbook.xml"
			? "workbook"
			: path === "xl/styles.xml"
				? "styleSheet"
				: path === "xl/sharedStrings.xml"
					? "sst"
					: null;
	const seenRows = new Set<number>();
	const seenCells = new Set<string>();
	let depth = 0;
	let elements = 0;
	let currentRow = 0;
	let maxColumn = 0;
	let formula: string | null = null;
	let formulaDepth = 0;
	let formulaHasAnchor = true;
	parser.on("doctype", () => invalid("Workbook XML cannot contain a document type declaration."));
	parser.on("processinginstruction", () =>
		invalid("Workbook XML cannot contain processing instructions."),
	);
	parser.on("xmldecl", ({ encoding }) => {
		if (encoding && encoding.toUpperCase() !== "UTF-8")
			invalid("Only UTF-8 workbook XML is supported.");
	});
	parser.on("opentag", (tag) => {
		depth++;
		if (
			++elements > (sheet ? MAX_WORKSHEET_ELEMENTS : MAX_XML_ELEMENTS) ||
			depth > 64 ||
			Object.keys(tag.attributes).length > 128
		) {
			throw new WorkbookCapacityError(
				"The workbook structure is too complex to open safely. Try splitting it in Excel.",
			);
		}
		const attr = (name: string) => tag.attributes[name]?.value;
		if (root && depth === 1 && (tag.uri !== MAIN_NS || tag.local !== root)) {
			invalid("The workbook uses an unsupported XML format.");
		}
		if (allowedElements) {
			const styles = path === "xl/styles.xml";
			// ExcelJS emits these default style records even when there are no slicers or timelines.
			const defaultStyleExtension =
				styles &&
				((tag.uri === MAIN_NS &&
					tag.local === "extLst" &&
					Object.keys(tag.attributes).length === 0) ||
					(tag.uri === MAIN_NS &&
						tag.local === "ext" &&
						[
							"{EB79DEF2-80B8-43e5-95BD-54CBDDF9020C}",
							"{9260A510-F301-46a8-8635-F512D64BE5F5}",
						].includes(attr("uri") ?? "")) ||
					(tag.uri === SLICER_STYLE_NS &&
						tag.local === "slicerStyles" &&
						attr("defaultSlicerStyle") === "SlicerStyleLight1") ||
					(tag.uri === TIMELINE_STYLE_NS &&
						tag.local === "timelineStyles" &&
						attr("defaultTimelineStyle") === "TimeSlicerStyleLight1"));
			if (!defaultStyleExtension && (tag.uri !== MAIN_NS || !allowedElements.has(tag.local)))
				inspection.restriction ??= `${path}: ${tag.name}`;
			for (const attribute of Object.values(tag.attributes)) {
				if (
					attribute.uri &&
					attribute.uri !== XMLNS_NS &&
					attribute.uri !== XML_NS &&
					attribute.uri !== REL_NS &&
					!(attribute.uri === MARKUP_NS && attribute.local === "Ignorable") &&
					!(
						attribute.uri === LAYOUT_NS &&
						(attribute.local === "dyDescent" || attribute.local === "knownFonts")
					)
				)
					inspection.restriction ??= `${path}: ${tag.name}@${attribute.name}`;
			}
			if (
				!sheet &&
				tag.local === "calcPr" &&
				Object.keys(tag.attributes).some((name) => name !== "calcId" && name !== "fullCalcOnLoad")
			) {
				inspection.restriction ??= `${path}: unsupported calculation setting`;
			}
		}
		if (
			tag.uri === CONTENT_NS &&
			tag.local === "Override" &&
			ACTIVE_TYPE.test(attr("ContentType") ?? "")
		) {
			invalid("Macro-enabled, embedded, and encrypted workbooks are not supported.");
		}
		if (sheet && tag.uri === MAIN_NS && tag.local === "f" && (depth !== 5 || !currentRow))
			inspection.writeRestriction ??=
				"The workbook contains formula records outside the cell grid.";
		if (tag.uri === PKG_REL_NS && tag.local === "Relationship") {
			const type = attr("Type") ?? "";
			const target = attr("Target") ?? "";
			if (ACTIVE_TYPE.test(type))
				invalid("Macro-enabled, embedded, and encrypted workbooks are not supported.");
			if (attr("TargetMode") || !COMMON_RELATIONSHIPS.has(type))
				inspection.restriction ??= `${path}: unsupported relationship`;
			const mode = attr("TargetMode");
			if (
				(mode !== undefined && mode !== "Internal") ||
				/(?:\/externalLink(?:Path)?|\/connections|\/digital-signature\/[^/]+)$/i.test(type)
			)
				inspection.writeRestriction ??=
					"Workbooks with external links, data connections or digital signatures cannot be edited.";
			if (
				type === `${REL_NS}/worksheet` &&
				(!/^(?:\/xl\/)?worksheets\/sheet[1-9]\d{0,5}\.xml$/.test(target) || attr("TargetMode"))
			) {
				invalid("A workbook worksheet relationship points outside the supported workbook format.");
			}
		}
		if (path === "xl/workbook.xml" && tag.uri === MAIN_NS && tag.local === "sheet") {
			if (++inspection.sheets > MAX_SHEETS) invalid(`Only ${MAX_SHEETS} worksheets are supported.`);
			validateSheetName(attr("name") ?? "");
		}
		if (!sheet) return;
		// ExcelJS uses bare local names when interpreting several worksheet parts.
		if (tag.local === "row") {
			const row = attr("r") ?? "";
			if (!/^[1-9]\d{0,6}$/.test(row) || Number(row) > MAX_ROWS || seenRows.has(Number(row))) {
				invalid("A worksheet contains an invalid or duplicate row address.");
			}
			currentRow = Number(row);
			maxColumn = 0;
			if (++inspection.rows > MAX_WORKBOOK_ROWS)
				throw new WorkbookCapacityError(
					"The workbook contains too many rows. Please split the file.",
				);
			seenRows.add(currentRow);
		} else if (tag.local === "c") {
			const address = attr("r") ?? "";
			const coordinate = position(address);
			const key = address.toUpperCase();
			if (coordinate.row !== currentRow || seenCells.has(key)) {
				invalid(
					"A worksheet contains duplicate or mismatched cell addresses. Save a new .xlsx copy in Excel and attach it again.",
				);
			}
			if (++inspection.cells > MAX_WORKBOOK_CELLS) {
				throw new WorkbookCapacityError(
					"This workbook exceeds the 250,000 cell record limit, including formatted blank cells. Clear unused formatting or split the workbook in Excel, then attach it again.",
				);
			}
			seenCells.add(key);
			maxColumn = Math.max(maxColumn, coordinate.column);
		} else if (tag.local === "col") {
			const min = attr("min") ?? "";
			const max = attr("max") ?? "";
			if (
				!/^[1-9]\d{0,4}$/.test(min) ||
				!/^[1-9]\d{0,4}$/.test(max) ||
				Number(max) > MAX_COLUMNS ||
				Number(min) > Number(max)
			) {
				invalid("A worksheet contains an invalid column range.");
			}
			inspection.columnSpans += Number(max) - Number(min) + 1;
			if (inspection.columnSpans > MAX_FORMATTED_COLUMNS)
				invalid("The workbook has too many formatted columns.");
		} else if (tag.local === "mergeCell") {
			inspection.mergedCells += rectangle(attr("ref") ?? "", 10_000).cells;
			if (inspection.mergedCells > 10_000) invalid("The workbook has too many merged cells.");
		} else if (tag.local === "f" && formula === null) {
			if (
				(attr("t") && attr("t") !== "normal") ||
				Object.keys(tag.attributes).some((name) => name !== "t")
			) {
				inspection.restriction ??= `${path}: unsupported formula type`;
			}
			formula = "";
			formulaDepth = depth;
			inspection.hasFormula = true;
			formulaHasAnchor =
				attr("t") !== "dataTable" && !(attr("t") === "shared" && attr("ref") === undefined);
		}
	});
	const collectFormula = (text: string) => {
		if (formula !== null && formula.length <= 2048) formula += text;
	};
	parser.on("text", collectFormula);
	parser.on("cdata", collectFormula);
	parser.on("closetag", (tag) => {
		if (formula !== null && depth === formulaDepth) {
			try {
				if (formula || formulaHasAnchor) {
					parseFormula(formula, undefined, true);
				}
			} catch (error) {
				if (!(error instanceof KernelError)) throw error;
				inspection.restriction ??= `${path}: unsupported formula`;
				inspection.writeRestriction ??=
					"The workbook contains formulas that cannot be safely recalculated. No changes were saved.";
			}
			formula = null;
		}
		if (sheet && tag.local === "row") {
			currentRow = 0;
			inspection.cellSlots += maxColumn;
			if (inspection.cellSlots > MAX_CELL_SLOTS)
				throw new WorkbookCapacityError(
					"The workbook has too many widely spaced cells. Please split the file.",
				);
		}
		depth--;
	});
	parser.write(new TextDecoder("utf-8", { fatal: true }).decode(bytes)).close();
}

async function preflight(
	bytes: Buffer,
	parts?: Map<string, Buffer>,
): Promise<{ bytes: Buffer; restriction: string | null; sheets: number; hasFormula: boolean }> {
	if (bytes.length < 4 || bytes.length > MAX_ZIP_BYTES || bytes.readUInt32LE(0) !== 0x04034b50) {
		invalid("Only unencrypted .xlsx workbooks up to 16 MiB are supported.");
	}
	const zip = await openZip(bytes);
	try {
		if (zip.entryCount > MAX_ENTRIES) invalid("The workbook archive contains too many entries.");
		const clean = new JSZip();
		const inspection: Inspection = {
			restriction: null,
			writeRestriction: null,
			hasFormula: false,
			cells: 0,
			rows: 0,
			cellSlots: 0,
			mergedCells: 0,
			columnSpans: 0,
			sheets: 0,
		};
		const names = new Set<string>();
		let uncompressed = 0;
		let entries = 0;
		await new Promise<void>((resolve, reject) => {
			zip.on("error", reject);
			zip.on("end", resolve);
			zip.on("entry", (entry: Entry) => {
				async function processEntry() {
					const path = entry.fileName;
					const directory = path.endsWith("/");
					const components = (directory ? path.slice(0, -1) : path).split("/");
					const key = path.toLowerCase();
					if (
						++entries > MAX_ENTRIES ||
						path.length > 240 ||
						/[\\:\p{Cc}]/u.test(path) ||
						components.some((part) => !part || part === "." || part === "..") ||
						names.has(key) ||
						((entry.externalFileAttributes >>> 16) & 0xf000) === 0xa000
					)
						invalid("The workbook archive contains an unsafe entry.");
					names.add(key);
					if ((entry.generalPurposeBitFlag & 1) !== 0 || ACTIVE_PART.test(path)) {
						invalid("Macro-enabled, embedded, and encrypted workbooks are not supported.");
					}
					const part = await readPart(zip, entry, MAX_XML_BYTES - uncompressed);
					uncompressed += part.length;
					if (directory) {
						if (part.length !== 0)
							invalid("The workbook archive contains an invalid directory entry.");
					} else {
						const core = CORE_PATHS.has(path) || SHEET_PATH.test(path) || THEME_PATH.test(path);
						if (/\.(?:xml|rels)$/i.test(path)) inspectXml(path, part, inspection);
						if (core || SHEET_RELS_PATH.test(path))
							clean.file(path, part, { createFolders: false });
						if (!core) inspection.restriction ??= `${path}: unsupported package part`;
					}
					parts?.set(path, part);
					zip.readEntry();
				}
				void processEntry().catch(reject);
			});
			zip.readEntry();
		});
		if (
			!clean.file("[Content_Types].xml") ||
			!clean.file("xl/workbook.xml") ||
			!clean.file("xl/_rels/workbook.xml.rels") ||
			inspection.sheets === 0
		) {
			invalid("The file is not a supported .xlsx workbook.");
		}
		if (parts && inspection.writeRestriction) invalid(inspection.writeRestriction);
		// Do not send a second ZIP parser the original container or unsupported binary parts.
		return {
			bytes: await clean.generateAsync({ type: "nodebuffer", compression: "STORE" }),
			restriction: inspection.restriction,
			sheets: inspection.sheets,
			hasFormula: inspection.hasFormula,
		};
	} finally {
		zip.close();
	}
}

async function readChecked(checked: Awaited<ReturnType<typeof preflight>>): Promise<Workbook> {
	const book = new ExcelJS.Workbook();
	// Table definitions stay in the original package; the cell preview does not need them.
	await book.xlsx.load(Uint8Array.from(checked.bytes).buffer, { ignoreNodes: ["tableParts"] });
	if (book.worksheets.length !== checked.sheets)
		invalid("The workbook contains missing or unsupported worksheets.");
	workbookRestrictions.set(book, checked.restriction);
	return book;
}

export async function loadWorkbook(bytes: Buffer): Promise<Workbook> {
	try {
		return await readChecked(await preflight(bytes));
	} catch (error) {
		if (error instanceof KernelError) throw error;
		throw new KernelError("VALIDATION", "This file is not a valid, supported .xlsx workbook.", {
			cause: error,
		});
	}
}

export function newWorkbook(): Workbook {
	const book = new ExcelJS.Workbook();
	book.addWorksheet("Sheet1");
	workbookRestrictions.set(book, null);
	return book;
}

export function sheetsOf(workbook: Workbook): string[] {
	return workbook.worksheets.map((sheet) => sheet.name);
}

export function boundedText(value: string, limit: number): string {
	const result = value.slice(0, limit);
	return /[\uD800-\uDBFF]$/.test(result) ? result.slice(0, -1) : result;
}

function scalar(value: unknown): CellPreview["value"] {
	if (typeof value === "string") return boundedText(value, 4000);
	if (typeof value === "boolean") return value;
	if (typeof value === "number" && Number.isFinite(value)) return value;
	if (value instanceof Date && Number.isFinite(value.getTime())) return value.toISOString();
	if (value && typeof value === "object" && "error" in value && typeof value.error === "string")
		return boundedText(value.error, 4000);
	return null;
}

function preview(cell: Cell | undefined, address: string): CellPreview {
	const source = cell?.value;
	let value = scalar(source);
	if (source && typeof source === "object" && "richText" in source)
		value = boundedText(source.richText.map((part) => part.text).join(""), 4000);
	if (source && typeof source === "object" && "text" in source)
		value = boundedText(source.text, 4000);
	const formula = cell?.formula;
	if (formula) value = scalar(cell.result);
	const format = cell?.numFmt;
	return {
		address,
		value,
		...(formula && { formula: boundedText(formula, 2048) }),
		...(format && format !== "General" && { format: boundedText(format, 128) }),
	};
}

export function readRange(workbook: Workbook, sheet: string, range: string): CellPreview[][] {
	const target = worksheet(workbook, sheet);
	const { from, to } = rectangle(range, MAX_RANGE_CELLS);
	const result: CellPreview[][] = [];
	let textLength = 0;
	for (let row = from.row; row <= to.row; row++) {
		const current = target.findRow(row);
		const cells: CellPreview[] = [];
		for (let column = from.column; column <= to.column; column++) {
			const cell = preview(current?.findCell(column), `${columnLetters(column)}${row}`);
			textLength +=
				(typeof cell.value === "string" ? cell.value.length : 0) +
				(cell.formula?.length ?? 0) +
				(cell.format?.length ?? 0);
			if (textLength > 250_000)
				invalid("The preview contains too much text. Request a smaller cell range.");
			cells.push(cell);
		}
		result.push(cells);
	}
	return result;
}

type Write = (book: Workbook) => void;

function planChanges(
	workbook: Workbook | undefined,
	changes: readonly ExcelChange[],
	select?: (sheet: string) => SheetPatch,
	names = workbook ? sheetsOf(workbook) : [],
): Write[] {
	const sheetNames = new Map(names.map((sheet) => [sheet.toLowerCase(), sheet]));
	const writes: Write[] = [];
	let cellEdits = 0;
	let textLength = 0;
	const targetRows = new Map<string, number>();
	let draftCellSlots = 0;
	for (const change of changes) {
		const key = change.sheet.toLowerCase();
		if (
			select &&
			(change.kind === "addSheet" ||
				change.kind === "columnWidth" ||
				("format" in change && change.format !== undefined))
		)
			invalid(
				"Existing workbooks support changes to cell values and formulas without rewriting their structure or styles. Omit worksheet, column-width and number-format changes.",
			);
		if (change.kind === "addSheet") {
			validateSheetName(change.sheet);
			if (sheetNames.has(key)) invalid("A worksheet with that name already exists.");
			if (sheetNames.size >= MAX_SHEETS) invalid(`Only ${MAX_SHEETS} worksheets are supported.`);
			sheetNames.set(key, change.sheet);
			writes.push((book) => {
				book.addWorksheet(change.sheet);
			});
			continue;
		}
		const sheet = sheetNames.get(key);
		if (!sheet) throw new KernelError("NOT_FOUND", "The requested worksheet does not exist.");
		if (change.kind === "columnWidth") {
			const column = columnNumber(change.column);
			if (!Number.isFinite(change.width) || change.width < 1 || change.width > 100)
				invalid("Enter a column width between 1 and 100.");
			writes.push((book) => {
				worksheet(book, sheet).getColumn(column).width = change.width;
			});
			continue;
		}
		const patch = select?.(key);
		if (change.kind === "copyColumnWidth") {
			if (!patch) invalid("Copying an existing column width requires an Excel attachment.");
			const target = columnNumber(change.column);
			const source = columnNumber(change.sourceColumn);
			if (target !== source) patch.widths.set(target, source);
			continue;
		}
		const styleFrom = change.styleFromColumn ? columnNumber(change.styleFromColumn) : undefined;
		if (styleFrom !== undefined && !patch)
			invalid("Copying an existing cell style requires an Excel attachment.");
		if (change.format !== undefined) {
			if (!change.format) invalid("A cell format cannot be empty.");
			validateText(change.format, 128, "The cell format");
		}
		const target =
			change.kind === "fillFormula" || change.kind === "fillValue"
				? rectangle(change.range, MAX_RANGE_CELLS)
				: rectangle(change.address, 1);
		const tokens =
			"value" in change
				? undefined
				: parseFormula(change.formula, (name) => sheetNames.has(name.toLowerCase()));
		if ("value" in change) {
			if (typeof change.value === "string") validateText(change.value, 4000, "The cell value");
			if (typeof change.value === "number" && !Number.isFinite(change.value))
				invalid("The cell value must be a finite number.");
		}
		const existing = workbook?.getWorksheet(sheet);
		for (let row = target.from.row; row <= target.to.row; row++) {
			const rowKey = `${sheet}\u0000${row}`;
			const previous = targetRows.get(rowKey) ?? 0;
			if (target.to.column > previous) {
				draftCellSlots += target.to.column - previous;
				targetRows.set(rowKey, target.to.column);
			}
			if (
				draftCellSlots > MAX_CELL_SLOTS ||
				cellEdits + target.to.column - target.from.column + 1 > MAX_DRAFT_EDITS
			) {
				invalid("The draft contains too many or too widely spaced edits.");
			}
			for (let column = target.from.column; column <= target.to.column; column++) {
				if (existing?.findRow(row)?.findCell(column)?.isMerged)
					invalid("Editing a merged cell is not supported.");
				const value = tokens
					? {
							formula: translateFormula(
								tokens,
								row - target.from.row,
								column - target.from.column,
								!!select,
							),
						}
					: "value" in change
						? change.value
						: null;
				cellEdits++;
				if (patch) {
					textLength +=
						typeof value === "string"
							? value.length
							: (typeof value === "object" && value?.formula.length) || 0;
					if (textLength > MAX_PART_BYTES)
						invalid("The batch contains too much cell or formula text.");
					if (styleFrom !== undefined && existing?.findRow(row)?.findCell(styleFrom)?.isMerged)
						invalid("Copying a style from a merged cell is not supported.");
					const address = `${columnLetters(column)}${row}`;
					patch.cells.set(address, {
						row,
						column,
						address,
						value,
						styleFrom: styleFrom ?? patch.cells.get(address)?.styleFrom,
					});
				} else {
					writes.push((book) => {
						const cell = worksheet(book, sheet).getCell(row, column);
						cell.value = value;
						if (change.format !== undefined) cell.numFmt = change.format;
					});
				}
			}
		}
	}
	return writes;
}

export function attachmentPatches(
	names: string[],
	changes: readonly ExcelChange[],
	workbook?: Workbook,
) {
	const patches = new Map<string, SheetPatch>();
	planChanges(
		workbook,
		changes,
		(sheet) => {
			let patch = patches.get(sheet);
			if (!patch) {
				patch = { cells: new Map(), widths: new Map() };
				patches.set(sheet, patch);
			}
			return patch;
		},
		names,
	);
	return patches;
}

export function applyChanges(workbook: Workbook, changes: readonly ExcelChange[]): void {
	requireEditable(workbook);
	for (const write of planChanges(workbook, changes)) write(workbook);
}

export async function editWorkbook(source: Buffer, changes: readonly ExcelChange[]) {
	try {
		const parts = new Map<string, Buffer>();
		const checked = await preflight(source, parts);
		const original = await readChecked(checked);
		const patches = attachmentPatches(sheetsOf(original), changes, original);
		patchPackage(
			parts,
			patches,
			(range) => rectangle(range, MAX_ROWS * MAX_COLUMNS),
			(row, column) => `${columnLetters(column)}${row}`,
			checked.hasFormula,
		);
		const zip = new JSZip();
		for (const [name, data] of parts)
			zip.file(name, data, { dir: name.endsWith("/"), createFolders: false });
		const bytes = await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
		const workbook = await loadWorkbook(bytes);
		return { workbook, bytes };
	} catch (error) {
		if (error instanceof KernelError) throw error;
		throw new KernelError(
			"VALIDATION",
			"Could not safely edit this workbook. No changes were saved.",
			{ cause: error },
		);
	}
}

function canonical(_key: string, value: unknown): unknown {
	if (value && typeof value === "object" && !Array.isArray(value)) {
		return Object.fromEntries(
			Object.keys(value)
				.sort()
				.map((key) => [key, (value as Record<string, unknown>)[key]]),
		);
	}
	return value;
}

function signature(workbook: Workbook): string {
	const defaultFont = JSON.stringify({
		color: { theme: 1 },
		family: 2,
		name: "Calibri",
		scheme: "minor",
		size: 11,
	});
	return JSON.stringify(
		workbook.worksheets.map((sheet) => {
			const rows: unknown[][] = [];
			sheet.eachRow((row) => {
				const cells: unknown[][] = [];
				row.eachCell((cell) => {
					const value = cell.value;
					// A numeric Excel serial and a Date describe the same stored cell when a date format is applied.
					const stored =
						value instanceof Date
							? value.getTime() / 86_400_000 + 25_569 - (workbook.properties.date1904 ? 1462 : 0)
							: value;
					cells.push([
						cell.address,
						cell.formula ? { formula: cell.formula, result: cell.result ?? null } : stored,
						cell.numFmt ?? "General",
						JSON.stringify(cell.font, canonical) === defaultFont ? undefined : cell.font,
						cell.fill?.type === "pattern" &&
						cell.fill.pattern === "none" &&
						!cell.fill.fgColor &&
						!cell.fill.bgColor
							? undefined
							: cell.fill,
						cell.border && Object.keys(cell.border).length ? cell.border : undefined,
						cell.alignment,
						cell.protection,
					]);
				});
				rows.push([row.number, row.height ?? null, row.hidden, row.outlineLevel ?? 0, cells]);
			});
			const columns =
				sheet.columns?.flatMap((column, index) =>
					column.isCustomWidth || column.hidden || column.outlineLevel
						? [[index, column.width ?? null, column.hidden ?? false, column.outlineLevel ?? 0]]
						: [],
				) ?? [];
			return [sheet.name, sheet.state, columns, rows];
		}),
		canonical,
	);
}

export async function exportWorkbook(workbook: Workbook): Promise<Buffer> {
	requireEditable(workbook);
	try {
		workbook.calcProperties.fullCalcOnLoad = true;
		const bytes = Buffer.from(await workbook.xlsx.writeBuffer());
		const reloaded = await loadWorkbook(bytes);
		requireEditable(reloaded);
		if (signature(workbook) !== signature(reloaded)) {
			invalid("The workbook could not be saved without changing cell values or formats.");
		}
		return bytes;
	} catch (error) {
		if (error instanceof KernelError) throw error;
		throw new KernelError("VALIDATION", "The edited workbook could not be exported safely.", {
			cause: error,
		});
	}
}
