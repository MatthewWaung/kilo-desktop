import ExcelJS from "exceljs";
import JSZip from "jszip";
import { describe, expect, it } from "vitest";
import {
	applyChanges,
	exportWorkbook,
	loadWorkbook,
	newWorkbook,
	readRange,
	sheetsOf,
} from "./excel";

async function formattedTemplate(blankRowCount: number) {
	const source = new ExcelJS.Workbook();
	const sheet = source.addWorksheet("Bookings");
	sheet.getCell("A1").value = "Booking";
	sheet.getCell("A2").value = "0001";
	sheet.getCell("A3").value = "0002";
	sheet.getCell("B1").font = { bold: true };
	const zip = await JSZip.loadAsync(await source.xlsx.writeBuffer());
	const path = "xl/worksheets/sheet1.xml";
	const xml = await zip.file(path)!.async("string");
	const style = /<c r="B1" s="(\d+)"/.exec(xml)?.[1];
	expect(style).toBeDefined();
	const columns = Array.from({ length: 100 }, (_, index) =>
		sheet
			.getRow(1)
			.getCell(index + 1)
			.address.slice(0, -1),
	);
	const blankRows = Array.from({ length: blankRowCount }, (_, index) => {
		const row = index + 4;
		return `<row r="${row}">${columns.map((column) => `<c r="${column}${row}" s="${style}"/>`).join("")}</row>`;
	});
	zip.file(path, xml.replace("</sheetData>", `${blankRows.join("")}</sheetData>`));
	return zip.generateAsync({ type: "nodebuffer", compression: "STORE" });
}

describe("Excel workbook engine", () => {
	it("round-trips literal identifiers, formats, sheets, and translated formulas without invented results", async () => {
		const workbook = newWorkbook();
		applyChanges(workbook, [
			{ kind: "addSheet", sheet: "Budget plan" },
			{ kind: "cell", sheet: "Budget plan", address: "A1", value: "00123" },
			{ kind: "cell", sheet: "Budget plan", address: "B1", value: 12.5, format: "0.00" },
			{ kind: "columnWidth", sheet: "Budget plan", column: "B", width: 22 },
			{
				kind: "fillFormula",
				sheet: "Budget plan",
				range: "C1:D2",
				formula: "=SUM(B1,$B$1)",
				format: "0.00",
			},
		]);

		const reloaded = await loadWorkbook(await exportWorkbook(workbook));
		expect(sheetsOf(reloaded)).toEqual(["Sheet1", "Budget plan"]);
		expect(readRange(reloaded, "Budget plan", "A1:D2")).toEqual([
			[
				{ address: "A1", value: "00123" },
				{ address: "B1", value: 12.5, format: "0.00" },
				{ address: "C1", value: null, formula: "SUM(B1,$B$1)", format: "0.00" },
				{ address: "D1", value: null, formula: "SUM(C1,$B$1)", format: "0.00" },
			],
			[
				{ address: "A2", value: null },
				{ address: "B2", value: null },
				{ address: "C2", value: null, formula: "SUM(B2,$B$1)", format: "0.00" },
				{ address: "D2", value: null, formula: "SUM(C2,$B$1)", format: "0.00" },
			],
		]);
		expect(reloaded.getWorksheet("Budget plan")?.getColumn("B").width).toBe(22);
	});

	it("opens a template with more than 100,000 formatted blank cells", async () => {
		const workbook = await loadWorkbook(await formattedTemplate(1001));
		expect(readRange(workbook, "Bookings", "A1:A3")).toEqual([
			[{ address: "A1", value: "Booking" }],
			[{ address: "A2", value: "0001" }],
			[{ address: "A3", value: "0002" }],
		]);
		expect(workbook.getWorksheet("Bookings")?.getCell("CV1004").font).toMatchObject({ bold: true });
	});

	it("explains how to reduce a workbook over the cell record limit", async () => {
		await expect(loadWorkbook(await formattedTemplate(2500))).rejects.toThrow(
			/250,000 cell record limit.*formatted blank cells.*Clear unused formatting/,
		);
	});

	it("reports a cell stored on the wrong row separately from a size limit", async () => {
		const zip = await JSZip.loadAsync(await formattedTemplate(0));
		const path = "xl/worksheets/sheet1.xml";
		const xml = await zip.file(path)!.async("string");
		zip.file(path, xml.replace('<c r="A3"', '<c r="A4"'));
		await expect(loadWorkbook(await zip.generateAsync({ type: "nodebuffer" }))).rejects.toThrow(
			/mismatched cell addresses.*new \.xlsx copy/,
		);
	});

	it("retains date, cached formula, and common formatting from the source workbook", async () => {
		const source = new ExcelJS.Workbook();
		const sheet = source.addWorksheet("Invoice");
		sheet.getCell("A1").value = new Date("2026-05-04T00:00:00.000Z");
		sheet.getCell("A1").numFmt = "yyyy-mm-dd";
		sheet.getCell("B1").value = 123;
		sheet.getCell("B1").numFmt = "00000";
		sheet.getCell("B1").font = { bold: true, name: "Arial" };
		sheet.getCell("B1").fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF102030" } };
		sheet.getRow(1).height = 27;
		sheet.getCell("C1").value = { formula: "SUM(B1,2)", result: 125 };
		const workbook = await loadWorkbook(Buffer.from(await source.xlsx.writeBuffer()));
		applyChanges(workbook, [
			{ kind: "cell", sheet: "Invoice", address: "A2", value: "=plain text" },
		]);

		const saved = await loadWorkbook(await exportWorkbook(workbook));
		expect(readRange(saved, "Invoice", "A1:C1")).toEqual([
			[
				{ address: "A1", value: "2026-05-04T00:00:00.000Z", format: "yyyy-mm-dd" },
				{ address: "B1", value: 123, format: "00000" },
				{ address: "C1", value: 125, formula: "SUM(B1,2)" },
			],
		]);
		expect(readRange(saved, "Invoice", "A2")).toEqual([[{ address: "A2", value: "=plain text" }]]);
		expect(saved.getWorksheet("Invoice")?.getCell("B1").font).toMatchObject({
			bold: true,
			name: "Arial",
		});
		expect(saved.getWorksheet("Invoice")?.getCell("B1").fill).toMatchObject({
			fgColor: { argb: "FF102030" },
		});
		expect(saved.getWorksheet("Invoice")?.getRow(1).height).toBe(27);
	});

	it("leaves previews unchanged when a batch contains a disallowed formula", () => {
		const book = newWorkbook();
		expect(() =>
			applyChanges(book, [
				{ kind: "cell", sheet: "Sheet1", address: "A1", value: 1 },
				{
					kind: "formula",
					sheet: "Sheet1",
					address: "A2",
					formula: '=WEBSERVICE("https://example.test")',
				},
			]),
		).toThrow(/local cell references and supported Excel functions/);
		expect(readRange(book, "Sheet1", "A1:A2")).toEqual([
			[{ address: "A1", value: null }],
			[{ address: "A2", value: null }],
		]);
	});

	it("allows preview but not editing or export for unsupported OOXML features", async () => {
		const source = new ExcelJS.Workbook();
		source.addWorksheet("Numbers").getCell("A1").value = 42;
		const zip = await JSZip.loadAsync(await source.xlsx.writeBuffer());
		const path = "xl/worksheets/sheet1.xml";
		const sheet = await zip.file(path)!.async("string");
		zip.file(
			path,
			sheet.replace(
				"</worksheet>",
				'<conditionalFormatting sqref="A1"><cfRule type="expression" priority="1"><formula>A1&gt;0</formula></cfRule></conditionalFormatting></worksheet>',
			),
		);
		const workbook = await loadWorkbook(await zip.generateAsync({ type: "nodebuffer" }));

		expect(readRange(workbook, "Numbers", "A1")).toEqual([[{ address: "A1", value: 42 }]]);
		expect(() =>
			applyChanges(workbook, [{ kind: "cell", sheet: "Numbers", address: "A1", value: 0 }]),
		).toThrow(/only be previewed/);
		await expect(exportWorkbook(workbook)).rejects.toThrow(/only be previewed/);
	});

	it("never writes back a workbook with an external relationship", async () => {
		const source = new ExcelJS.Workbook();
		source.addWorksheet("Numbers").getCell("A1").value = {
			text: "link label",
			hyperlink: "https://example.test/external",
		};
		const workbook = await loadWorkbook(Buffer.from(await source.xlsx.writeBuffer()));
		expect(readRange(workbook, "Numbers", "A1")).toEqual([
			[{ address: "A1", value: "link label" }],
		]);
		await expect(exportWorkbook(workbook)).rejects.toThrow(/only be previewed/);
	});

	it("limits the actual expanded size and the number of requested cells", async () => {
		const book = newWorkbook();
		const zip = await JSZip.loadAsync(await exportWorkbook(book));
		zip.file("xl/metadata.xml", " ".repeat(9 * 1024 * 1024));
		await expect(
			loadWorkbook(await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" })),
		).rejects.toThrow(/supported size limit/);
		expect(() => readRange(book, "Sheet1", "A1:A1001")).toThrow(/at most 1000 cells/);
	});

	it("rejects workbook XML containing a DTD before handing it to ExcelJS", async () => {
		const source = new ExcelJS.Workbook();
		source.addWorksheet("Numbers");
		const zip = await JSZip.loadAsync(await source.xlsx.writeBuffer());
		const path = "xl/workbook.xml";
		const workbook = await zip.file(path)!.async("string");
		zip.file(
			path,
			workbook.replace(
				"<workbook ",
				'<!DOCTYPE workbook [<!ENTITY x SYSTEM "file:///not-a-workbook">]><workbook ',
			),
		);
		await expect(loadWorkbook(await zip.generateAsync({ type: "nodebuffer" }))).rejects.toThrow(
			/document type declaration/,
		);
	});
});
