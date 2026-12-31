import { mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { KernelError } from "@kilo-desktop/kernel";
import ExcelJS from "exceljs";
import JSZip from "jszip";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ExcelChange } from "../contracts";
import { previewWorkbook, WorkbookDrafts } from "./workbooks";

const roots: string[] = [];
const scope = { chatId: "chat", workSessionId: "work" };
const otherChat = { ...scope, chatId: "other" };

afterEach(async () => {
	await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function inputs() {
	const root = await mkdtemp(join(tmpdir(), "kilo-office-"));
	roots.push(root);
	const source = join(root, "source.xlsx");
	const output = join(root, "output.xlsx");
	const book = new ExcelJS.Workbook();
	book.addWorksheet("Detail").getCell("A1").value = 25;
	book.addWorksheet("Rates").getCell("B1").value = 0.2;
	await book.xlsx.writeFile(source);
	return { source, output, original: await readFile(source) };
}

it("previews the first sheet only after authorizing the selected file", async () => {
	const { source, original } = await inputs();
	const resolved = await realpath(source);
	const preview = await previewWorkbook(source, (path) => {
		expect([source, resolved]).toContain(path);
	});
	expect(preview).toMatchObject({ name: "source.xlsx", sheets: ["Detail", "Rates"] });
	expect(preview.rows[0]?.[0]).toEqual({ address: "A1", value: 25 });
	expect(preview.rows).toHaveLength(16);
	expect(await readFile(source)).toEqual(original);

	const missing = join(source, "does-not-exist.xlsx");
	await expect(
		previewWorkbook(missing, () => {
			throw new KernelError("PERMISSION_DENIED", "Workbook not authorized");
		}),
	).rejects.toThrow("Workbook not authorized");
});

it("applies consecutive changes directly to the selected file without asking for a destination", async () => {
	const drafts = new WorkbookDrafts();
	const { source } = await inputs();
	const opened = await drafts.importPath(scope, source);
	const chooseCopy = async () => {
		throw new Error("A writable source needs no dialog");
	};
	const phases: string[] = [];
	for (const [revision, value] of [50, 75].entries()) {
		const { workbook, saved } = await drafts.apply(
			scope,
			{
				id: opened.id,
				revision,
				changes: [{ kind: "cell", sheet: "Detail", address: "A1", value }],
			},
			{ checkScope: () => {}, chooseCopy, onProgress: ({ kind }) => phases.push(kind) },
		);
		expect(workbook).toMatchObject({ revision: revision + 1, changed: 0 });
		expect(saved).toMatchObject({
			kind: "original",
			name: "source.xlsx",
			outputId: expect.any(String),
		});
		const disk = new ExcelJS.Workbook();
		await disk.xlsx.readFile(source);
		expect(disk.getWorksheet("Detail")?.getCell("A1").value).toBe(value);
	}
	expect(phases).toContain("writing-original");
});

it("adds a column and formula to the original template without rewriting unrelated parts", async () => {
	const { source, original } = await inputs();
	const before = await JSZip.loadAsync(original);
	const sheetPath = "xl/worksheets/sheet1.xml";
	const sheet = await before.file(sheetPath)!.async("string");
	const validation =
		'<dataValidations count="1"><dataValidation type="list" sqref="A2:A10"><formula1>&quot;one,two&quot;</formula1></dataValidation></dataValidations>';
	before.file(sheetPath, sheet.replace("<pageMargins", `${validation}<pageMargins`));
	const custom =
		'<?xml version="1.0" encoding="UTF-8"?><Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/custom-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes"><property fmtid="{D5CDD505-2E9C-101B-9397-08002B2CF9AE}" pid="2" name="Template"><vt:lpwstr>Retain me</vt:lpwstr></property></Properties>';
	before.file("docProps/custom.xml", custom);
	const rels = await before.file("_rels/.rels")!.async("string");
	before.file(
		"_rels/.rels",
		rels.replace(
			"</Relationships>",
			'<Relationship Id="rId99" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/custom-properties" Target="docProps/custom.xml"/></Relationships>',
		),
	);
	const types = await before.file("[Content_Types].xml")!.async("string");
	before.file(
		"[Content_Types].xml",
		types.replace(
			"</Types>",
			'<Override PartName="/docProps/custom.xml" ContentType="application/vnd.openxmlformats-officedocument.custom-properties+xml"/></Types>',
		),
	);
	await writeFile(source, await before.generateAsync({ type: "nodebuffer" }));
	const drafts = new WorkbookDrafts();
	const opened = await drafts.importPath(scope, source);
	const result = await drafts.apply(
		scope,
		{
			id: opened.id,
			revision: 0,
			changes: [
				{ kind: "cell", sheet: "Detail", address: "B1", value: "备注" },
				{ kind: "cell", sheet: "Detail", address: "B2", value: "测试数据" },
				{ kind: "formula", sheet: "Detail", address: "B3", formula: "A1*2" },
			],
		},
		{
			checkScope() {},
			onProgress() {},
			async chooseCopy() {
				throw new Error("Selected template should be updated at the same path");
			},
		},
	);
	expect(result.saved).toMatchObject({
		kind: "original",
		name: "source.xlsx",
		outputId: expect.any(String),
	});
	expect(await readdir(dirname(source))).toEqual(["source.xlsx"]);
	const after = await JSZip.loadAsync(await readFile(source));
	expect(Object.keys(after.files).sort()).toEqual(Object.keys(before.files).sort());
	for (const part of Object.values(before.files)) {
		if (part.dir || [sheetPath, "xl/workbook.xml"].includes(part.name)) continue;
		expect(await after.file(part.name)!.async("nodebuffer")).toEqual(
			await part.async("nodebuffer"),
		);
	}
	const xml = await after.file(sheetPath)!.async("string");
	expect(xml).toContain(validation);
	const disk = new ExcelJS.Workbook();
	await disk.xlsx.readFile(source);
	const edited = disk.getWorksheet("Detail")!;
	expect(edited.getCell("A1").value).toBe(25);
	expect(edited.getCell("B1").value).toBe("备注");
	expect(edited.getCell("B2").value).toBe("测试数据");
	expect(edited.getCell("B3").formula).toBe("A1*2");
});

const applyOptions = {
	checkScope() {},
	onProgress() {},
	async chooseCopy() {
		throw new Error("The original should stay at the selected path");
	},
};

it("reads and edits a local workbook above the byte attachment limit without expanding unrelated sheets", async () => {
	const { source, original } = await inputs();
	const zip = await JSZip.loadAsync(original);
	const other = "xl/worksheets/sheet2.xml";
	const xml = await zip.file(other)!.async("string");
	zip.file(other, xml.replace("</worksheet>", " ".repeat(9 * 1024 * 1024) + "</worksheet>"));
	await writeFile(source, await zip.generateAsync({ type: "nodebuffer", compression: "STORE" }));
	const drafts = new WorkbookDrafts();
	const { id, sheets } = await drafts.importPath(scope, source);
	expect(sheets).toEqual(["Detail", "Rates"]);
	expect(await drafts.read(scope, { id, sheet: "Rates", range: "B1" })).toEqual([
		[{ address: "B1", value: 0.2 }],
	]);
	const saved = await drafts.apply(
		scope,
		{
			id,
			revision: 0,
			changes: [{ kind: "fillValue", sheet: "Detail", range: "B1:B3", value: "备注" }],
		},
		applyOptions,
	);
	expect(saved.saved?.kind).toBe("original");
	const after = await JSZip.loadAsync(await readFile(source));
	expect(await after.file(other)!.async("string")).toBe(await zip.file(other)!.async("string"));
	expect(await drafts.read(scope, { id, sheet: "Detail", range: "A1:B1" })).toEqual([
		[
			{ address: "A1", value: 25 },
			{ address: "B1", value: "备注" },
		],
	]);
	expect(await drafts.read(scope, { id, sheet: "Detail", range: "B3" })).toEqual([
		[{ address: "B3", value: "备注" }],
	]);
	await writeFile(source, original);
	await expect(drafts.read(scope, { id, sheet: "Detail", range: "B3" })).rejects.toThrow(
		/changed/i,
	);
});

it("reads and edits a byte-only workbook above the small reader limit and saves only to a chosen copy", async () => {
	const { original, source, output } = await inputs();
	const zip = await JSZip.loadAsync(original);
	const other = "xl/worksheets/sheet2.xml";
	const xml = await zip.file(other)!.async("string");
	zip.file(other, xml.replace("</worksheet>", " ".repeat(17 * 1024 * 1024) + "</worksheet>"));
	const bytes = await zip.generateAsync({ type: "nodebuffer", compression: "STORE" });
	const drafts = new WorkbookDrafts();
	const { id } = await drafts.importBytes(scope, "report.xlsx", bytes, () => {});
	const edit = await drafts.apply(
		scope,
		{
			id,
			revision: 0,
			changes: [{ kind: "cell", sheet: "Detail", address: "B1", value: "备注" }],
		},
		applyOptions,
	);
	expect(edit.saved).toBeNull();
	expect(await drafts.read(scope, { id, sheet: "Detail", range: "B1" })).toEqual([
		[{ address: "B1", value: "备注" }],
	]);
	await drafts.save(scope, id, 1, "copy", output);
	expect(await readFile(source)).toEqual(original);
	const reopened = await drafts.importPath(otherChat, output);
	expect(await drafts.read(otherChat, { id: reopened.id, sheet: "Detail", range: "B1" })).toEqual([
		[{ address: "B1", value: "备注" }],
	]);
});

it("streams a highly compressed worksheet and explains an oversized edit without modifying it", async () => {
	const { source, original } = await inputs();
	const zip = await JSZip.loadAsync(original);
	const path = "xl/worksheets/sheet1.xml";
	const xml = await zip.file(path)!.async("string");
	zip.file(path, xml.replace("</row>", " ".repeat(9 * 1024 * 1024) + "</row>"));
	const bytes = await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
	await writeFile(source, bytes);
	const drafts = new WorkbookDrafts();
	const { id } = await drafts.importPath(scope, source);
	await expect(
		drafts.apply(
			scope,
			{
				id,
				revision: 0,
				changes: [{ kind: "cell", sheet: "Detail", address: "A1", value: 10 }],
			},
			applyOptions,
		),
	).rejects.toThrow(/拆分文件/);
	expect(await readFile(source)).toEqual(bytes);
	expect(await readdir(dirname(source))).toEqual(["source.xlsx"]);
});

it("edits sparse rows and sheets without disturbing style or shared string entries", async () => {
	const { source } = await inputs();
	const template = new ExcelJS.Workbook();
	const detail = template.addWorksheet("Detail");
	detail.getCell("C2").value = "original";
	detail.getCell("C2").font = { bold: true };
	detail.getCell("E2").value = "untouched";
	detail.getCell("A5").value = { formula: "1+1", result: 2 };
	template.addWorksheet("Rates");
	await template.xlsx.writeFile(source);
	const before = await JSZip.loadAsync(await readFile(source));
	const drafts = new WorkbookDrafts();
	const opened = await drafts.importPath(scope, source);
	await expect(
		drafts.apply(
			scope,
			{
				id: opened.id,
				revision: 0,
				changes: [
					{ kind: "cell", sheet: "Detail", address: "B1", value: false },
					{ kind: "cell", sheet: "Detail", address: "B2", value: " =< & >\r " },
					{ kind: "cell", sheet: "Detail", address: "C2", value: null },
					{ kind: "fillFormula", sheet: "Detail", range: "F2:F3", formula: 'CONCAT(E2,"/",$E$2)' },
					{ kind: "cell", sheet: "Rates", address: "A1", value: 0.5 },
				],
			},
			applyOptions,
		),
	).resolves.toMatchObject({ saved: { kind: "original" } });
	const after = await JSZip.loadAsync(await readFile(source));
	const strings = "xl/sharedStrings.xml";
	expect(await after.file(strings)!.async("string")).toBe(
		(await before.file(strings)!.async("string")).replace('count="2"', 'count="1"'),
	);
	const saved = new ExcelJS.Workbook();
	await saved.xlsx.readFile(source);
	const sheet = saved.getWorksheet("Detail")!;
	expect(sheet.getCell("B1").value).toBe(false);
	expect(sheet.getCell("B2").value).toBe(" =< & >\r ");
	expect(sheet.getCell("C2").value).toBeNull();
	expect(sheet.getCell("C2").font.bold).toBe(true);
	expect(sheet.getCell("E2").value).toBe("untouched");
	expect(sheet.getCell("A5").value).toEqual({ formula: "1+1", result: 2 });
	expect(sheet.getCell("F2").formula).toBe('_xlfn.CONCAT(E2,"/",$E$2)');
	expect(sheet.getCell("F3").formula).toBe('_xlfn.CONCAT(E3,"/",$E$2)');
	expect(saved.getWorksheet("Rates")!.getCell("A1").value).toBe(0.5);
});

it.each([
	["protected sheet", '<sheetProtection sheet="1"/>', "B4", /protected/],
	[
		"array follower",
		'<row r="2"><c r="A2"><f t="array" ref="A2:B2">1+1</f><v>2</v></c></row>',
		"B2",
		/array/,
	],
	[
		"unsupported formula",
		'<row r="2"><c r="A2"><f>NOTSUPPORTED(1)</f></c></row>',
		"B4",
		/safely recalculated/,
	],
] as const)(
	"leaves the source and draft unchanged for a batch involving a %s",
	async (_, addition, address, error) => {
		const { source, original } = await inputs();
		const zip = await JSZip.loadAsync(original);
		const part = "xl/worksheets/sheet1.xml";
		const xml = await zip.file(part)!.async("string");
		const at = addition.startsWith("<row") ? "</sheetData>" : "<pageMargins";
		zip.file(part, xml.replace(at, addition + at));
		const bytes = await zip.generateAsync({ type: "nodebuffer" });
		await writeFile(source, bytes);
		const drafts = new WorkbookDrafts();
		const opened = await drafts.importPath(scope, source);
		await expect(
			drafts.apply(
				scope,
				{
					id: opened.id,
					revision: 0,
					changes: [
						{ kind: "cell", sheet: "Rates", address: "C2", value: 4 },
						{ kind: "cell", sheet: "Detail", address, value: 10 },
					],
				},
				applyOptions,
			),
		).rejects.toThrow(error);
		expect(await readFile(source)).toEqual(bytes);
		expect(drafts.list(scope)[0]?.revision).toBe(0);
	},
);

it.each([
	[{ kind: "addSheet", sheet: "New sheet" }, /structure or styles/],
	[
		{
			kind: "formula",
			sheet: "Detail",
			address: "B1",
			formula: 'WEBSERVICE("https://example.test")',
		},
		/supported Excel functions/,
	],
] satisfies [ExcelChange, RegExp][])(
	"rejects an unsupported imported-workbook change without saving",
	async (change, error) => {
		const { source, original } = await inputs();
		const drafts = new WorkbookDrafts();
		const opened = await drafts.importPath(scope, source);
		await expect(
			drafts.apply(scope, { id: opened.id, revision: 0, changes: [change] }, applyOptions),
		).rejects.toThrow(error);
		expect(await readFile(source)).toEqual(original);
	},
);

it("does not change a table but allows an edit beyond it", async () => {
	const { source } = await inputs();
	const template = new ExcelJS.Workbook();
	template
		.addWorksheet("Detail")
		.addTable({ name: "Entries", ref: "A1", columns: [{ name: "Quantity" }], rows: [[1], [2]] });
	await template.xlsx.writeFile(source);
	const original = await readFile(source);
	const drafts = new WorkbookDrafts();
	const opened = await drafts.importPath(scope, source);
	const edit = (address: string) =>
		drafts.apply(
			scope,
			{
				id: opened.id,
				revision: 0,
				changes: [{ kind: "cell", sheet: "Detail", address, value: 10 }],
			},
			applyOptions,
		);
	await expect(edit("A2")).rejects.toThrow(/belongs to an Excel table/);
	expect(await readFile(source)).toEqual(original);
	await expect(edit("C2")).resolves.toMatchObject({ saved: { kind: "original" } });
	const table = "xl/tables/table1.xml";
	const before = await JSZip.loadAsync(original);
	const after = await JSZip.loadAsync(await readFile(source));
	expect(await after.file(table)!.async("nodebuffer")).toEqual(
		await before.file(table)!.async("nodebuffer"),
	);
});

it("removes the outdated calculation chain as one unit when an existing formula changes", async () => {
	const { source, original } = await inputs();
	const zip = await JSZip.loadAsync(original);
	const workbookPath = "xl/workbook.xml";
	const relationPath = "xl/_rels/workbook.xml.rels";
	const typesPath = "[Content_Types].xml";
	const sheetPath = "xl/worksheets/sheet1.xml";
	const chain = "xl/calcChain.xml";
	const workbook = (await zip.file(workbookPath)!.async("string")).replace(/<calcPr[^>]*\/>/, "");
	zip.file(workbookPath, workbook);
	const relationship =
		'<Relationship Id="rId99" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/calcChain" Target="calcChain.xml"/>';
	const override =
		'<Override PartName="/xl/calcChain.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.calcChain+xml"/>';
	const relations = await zip.file(relationPath)!.async("string");
	const types = await zip.file(typesPath)!.async("string");
	zip.file(relationPath, relations.replace("</Relationships>", `${relationship}</Relationships>`));
	zip.file(typesPath, types.replace("</Types>", `${override}</Types>`));
	zip.file(
		chain,
		'<calcChain xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><c r="A1" i="1"/></calcChain>',
	);
	zip.file(
		sheetPath,
		(await zip.file(sheetPath)!.async("string")).replace("<v>25</v>", "<f>5*5</f><v>25</v>"),
	);
	await writeFile(source, await zip.generateAsync({ type: "nodebuffer" }));
	const drafts = new WorkbookDrafts();
	const opened = await drafts.importPath(scope, source);
	await drafts.apply(
		scope,
		{
			id: opened.id,
			revision: 0,
			changes: [{ kind: "cell", sheet: "Detail", address: "A1", value: 26 }],
		},
		applyOptions,
	);
	const after = await JSZip.loadAsync(await readFile(source));
	expect(after.file(chain)).toBeNull();
	expect(await after.file(relationPath)!.async("string")).toBe(relations);
	expect(await after.file(typesPath)!.async("string")).toBe(types);
	expect(await after.file(workbookPath)!.async("string")).toBe(
		workbook.replace("</workbook>", '<calcPr fullCalcOnLoad="1"/></workbook>'),
	);
	expect(drafts.read(scope, { id: opened.id, sheet: "Detail", range: "A1" })).toEqual([
		[{ address: "A1", value: 26 }],
	]);
});

it.each([
	[
		"external link",
		'Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" TargetMode="External" Target="https://example.test"',
		/external links/,
	],
	[
		"digital signature",
		'Type="http://schemas.openxmlformats.org/package/2006/relationships/digital-signature/origin" Target="_xmlsignatures/origin.sigs"',
		/digital signatures/,
	],
] as const)(
	"rejects write-back when the workbook has an %s relationship",
	async (_, attributes, error) => {
		const { source, original } = await inputs();
		const zip = await JSZip.loadAsync(original);
		const path = "_rels/.rels";
		const relationships = await zip.file(path)!.async("string");
		zip.file(
			path,
			relationships.replace(
				"</Relationships>",
				`<Relationship Id="rId99" ${attributes}/></Relationships>`,
			),
		);
		const bytes = await zip.generateAsync({ type: "nodebuffer" });
		await writeFile(source, bytes);
		const drafts = new WorkbookDrafts();
		const opened = await drafts.importPath(scope, source);
		await expect(
			drafts.apply(
				scope,
				{
					id: opened.id,
					revision: 0,
					changes: [{ kind: "cell", sheet: "Detail", address: "A1", value: 10 }],
				},
				applyOptions,
			),
		).rejects.toThrow(error);
		expect(await readFile(source)).toEqual(bytes);
	},
);

it("offers cancellation before preparing changes to an already-open workbook", async () => {
	const drafts = new WorkbookDrafts();
	const { source, original } = await inputs();
	const draft = await drafts.importPath(scope, source);
	await writeFile(join(dirname(source), "~$source.xlsx"), "Excel owner file");
	const cancel = new AbortController();
	let notifyWaiting!: () => void;
	const waiting = new Promise<void>((resolve) => {
		notifyWaiting = resolve;
	});
	const edit = drafts.apply(
		scope,
		{
			id: draft.id,
			revision: 0,
			changes: [{ kind: "addSheet", sheet: "Unsupported in an attachment" }],
		},
		{
			...applyOptions,
			signal: cancel.signal,
			onProgress(phase) {
				if (phase.kind === "waiting") notifyWaiting();
			},
		},
	);
	try {
		await expect(Promise.race([waiting, edit])).resolves.toBeUndefined();
	} finally {
		cancel.abort();
	}
	await expect(edit).rejects.toThrow(/canceled/i);
	expect(await readFile(source)).toEqual(original);
});

it("writes timed-out edits to a sibling and keeps later edits on that copy", async () => {
	const drafts = new WorkbookDrafts();
	const { source, original } = await inputs();
	const draft = await drafts.importPath(scope, source);
	const owner = join(dirname(source), "~$source.xlsx");
	await writeFile(owner, "Excel owner file");
	vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date", "performance"] });
	try {
		let notify!: () => void;
		const waiting = new Promise<void>((resolve) => {
			notify = resolve;
		});
		const chooseCopy = vi.fn(async () => null);
		const edit = (revision: number, value: number) =>
			drafts.apply(
				scope,
				{
					id: draft.id,
					revision,
					changes: [{ kind: "cell", sheet: "Detail", address: "A1", value }],
				},
				{
					checkScope() {},
					chooseCopy,
					onProgress(phase) {
						if (phase.kind === "waiting") notify();
					},
				},
			);
		const first = edit(0, 50);
		await Promise.race([waiting, first]);
		vi.advanceTimersByTime(20_000);
		await expect(first).resolves.toMatchObject({
			saved: { kind: "copy", name: "source (edited).xlsx" },
		});
		await expect(edit(1, 75)).resolves.toMatchObject({
			saved: { kind: "copy", name: "source (edited).xlsx" },
		});
		const copy = new ExcelJS.Workbook();
		await copy.xlsx.readFile(join(dirname(source), "source (edited).xlsx"));
		expect(copy.getWorksheet("Detail")?.getCell("A1").value).toBe(75);
		expect(await readFile(source)).toEqual(original);
		expect(chooseCopy).not.toHaveBeenCalled();
	} finally {
		vi.useRealTimers();
	}
});

describe("Excel drafts", () => {
	it("reads the selected source, stages a real formula, and writes only the approved copy", async () => {
		const drafts = new WorkbookDrafts();
		const { source, output, original } = await inputs();
		const opened = await drafts.importPath(scope, source);
		expect(drafts.read(scope, { id: opened.id, sheet: "Detail", range: "A1" })).toEqual([
			[{ address: "A1", value: 25 }],
		]);
		const staged = await drafts.stage(scope, {
			id: opened.id,
			revision: opened.revision,
			changes: [
				{ kind: "formula", sheet: "Detail", address: "B1", formula: "ROUND(A1*(1+Rates!B1),2)" },
			],
		});
		await expect(readFile(output)).rejects.toMatchObject({ code: "ENOENT" });
		await drafts.save(scope, staged.id, staged.revision, "copy", output);
		const result = new ExcelJS.Workbook();
		await result.xlsx.readFile(output);
		expect(result.getWorksheet("Detail")?.getCell("B1").formula).toBe("ROUND(A1*(1+Rates!B1),2)");
		expect(await readFile(source)).toEqual(original);
	});

	it("rejects other chats and refuses to export after the selected original changes", async () => {
		const drafts = new WorkbookDrafts();
		const { source, output } = await inputs();
		const opened = await drafts.importPath(scope, source);
		expect(() => drafts.read(otherChat, { id: opened.id, sheet: "Detail", range: "A1" })).toThrow();
		const staged = await drafts.stage(scope, {
			id: opened.id,
			revision: 0,
			changes: [{ kind: "cell", sheet: "Detail", address: "A1", value: 90 }],
		});
		await writeFile(source, "external change");
		await expect(drafts.save(scope, staged.id, staged.revision, "copy", output)).rejects.toThrow(
			/changed/i,
		);
		await expect(readFile(output)).rejects.toMatchObject({ code: "ENOENT" });
	});
});

function setCell(id: string, revision: number, value: number) {
	return {
		id,
		revision,
		changes: [{ kind: "cell" as const, sheet: "Sheet1", address: "A1", value }],
	};
}

describe("draft ownership and publication", () => {
	it("accumulates more than one change without applying stale or failed batches", async () => {
		const drafts = new WorkbookDrafts();
		const draft = drafts.create(scope, "Analysis.xlsx");
		const first = await drafts.stage(scope, setCell(draft.id, 0, 30));
		await expect(drafts.stage(scope, setCell(draft.id, 0, 31))).rejects.toThrow(/latest revision/i);
		await expect(
			drafts.stage(scope, {
				id: draft.id,
				revision: first.revision,
				changes: [
					{ kind: "cell", sheet: "Sheet1", address: "A1", value: 99 },
					{ kind: "cell", sheet: "Missing sheet", address: "B1", value: 1 },
				],
			}),
		).rejects.toThrow();
		const next = await drafts.stage(scope, {
			id: draft.id,
			revision: first.revision,
			changes: [{ kind: "formula", sheet: "Sheet1", address: "B1", formula: "A1*2" }],
		});
		expect(next).toMatchObject({ name: "Analysis.xlsx", revision: 2, changed: 2 });
		expect(drafts.read(scope, { id: draft.id, sheet: "Sheet1", range: "A1:B1" })).toEqual([
			[
				{ address: "A1", value: 30 },
				{ address: "B1", value: null, formula: "A1*2" },
			],
		]);
	});

	it("does not publish if the chat becomes unavailable during export", async () => {
		const drafts = new WorkbookDrafts();
		const { source, output } = await inputs();
		const draft = drafts.create(scope, "Report.xlsx");
		const staged = await drafts.stage(scope, setCell(draft.id, 0, 30));
		await expect(
			drafts.save(scope, staged.id, staged.revision, "copy", output, () => {
				throw new KernelError("PERMISSION_DENIED", "Chat closed");
			}),
		).rejects.toThrow("Chat closed");
		expect(await readdir(dirname(output))).toEqual(["source.xlsx"]);
		expect(drafts.list(scope)).toMatchObject([{ revision: 1, changed: 1, outputName: null }]);
		await expect(
			drafts.save(scope, staged.id, staged.revision, "copy", output),
		).resolves.toMatchObject({
			workbook: { outputName: "output.xlsx" },
			outputId: expect.any(String),
		});
		await expect(drafts.importPath(scope, join(dirname(source), "missing.xlsx"))).rejects.toThrow(
			/could not read/i,
		);
	});

	it("does not replace a preexisting destination or the imported file", async () => {
		const drafts = new WorkbookDrafts();
		const { source, output, original } = await inputs();
		const opened = await drafts.importPath(scope, source);
		expect(await drafts.importPath(scope, source)).toMatchObject({ id: opened.id });
		await writeFile(output, "KEEP ME");
		await expect(drafts.save(scope, opened.id, 0, "copy", output)).rejects.toThrow(
			/already exists/i,
		);
		await expect(drafts.save(scope, opened.id, 0, "copy", source)).rejects.toThrow(
			/original is protected/i,
		);
		expect(await readFile(output, "utf8")).toBe("KEEP ME");
		expect(await readFile(source)).toEqual(original);
	});
});
