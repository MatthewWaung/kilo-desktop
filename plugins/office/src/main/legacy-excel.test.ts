import { expect, it } from "vitest";
import * as XLS from "xlsx";
import { MAX_WORKBOOK_BYTES } from "../contracts";
import { readRange, sheetsOf } from "./excel";
import { loadLegacyWorkbook } from "./legacy-excel";

function fixture(bookType: "biff5" | "biff8", large = false) {
	const book = XLS.utils.book_new();
	XLS.utils.book_append_sheet(
		book,
		XLS.utils.aoa_to_sheet([["Amount", 42, false], [{ t: "n", v: 45689, z: "yyyy-mm-dd" }]]),
		"Detail",
	);
	if (large) {
		XLS.utils.book_append_sheet(
			book,
			XLS.utils.aoa_to_sheet(Array.from({ length: 160 }, (_, i) => [`Detailed entry ${i}`, i])),
			"Entries",
		);
	}
	return XLS.write(book, { bookType, type: "buffer" }) as Buffer;
}

it.each(["biff5", "biff8"] as const)("reads real %s cell values and dates", async (bookType) => {
	const book = await loadLegacyWorkbook(fixture(bookType));
	expect(sheetsOf(book)).toEqual(["Detail"]);
	expect(readRange(book, "Detail", "A1:C1")).toEqual([
		[
			{ address: "A1", value: "Amount" },
			{ address: "B1", value: 42 },
			{ address: "C1", value: false },
		],
	]);
	expect(readRange(book, "Detail", "A2")[0]?.[0]?.value).toBe("2025-02-01T00:00:00.000Z");
});

it("reads additional sheets when the workbook uses regular sectors", async () => {
	const book = await loadLegacyWorkbook(fixture("biff8", true));
	expect(sheetsOf(book)).toEqual(["Detail", "Entries"]);
	expect(readRange(book, "Entries", "A160:B160")).toEqual([
		[
			{ address: "A160", value: "Detailed entry 159" },
			{ address: "B160", value: 159 },
		],
	]);
});

it("rejects incomplete compound files and non-workbook data", async () => {
	await expect(loadLegacyWorkbook(fixture("biff8").subarray(0, 512))).rejects.toThrow(
		/\.xls workbook/,
	);
	await expect(loadLegacyWorkbook(Buffer.from("Name,Amount\nItem,42"))).rejects.toThrow(
		/\.xls workbook/,
	);
});

function compoundFile(name: string, stream: Buffer) {
	const file: unknown = XLS.CFB.utils.cfb_new();
	XLS.CFB.utils.cfb_add(file, name, stream);
	return XLS.CFB.write(file, { type: "buffer" }) as Buffer;
}

it("decodes text using the BIFF5 workbook's Windows code page", async () => {
	const file: unknown = XLS.CFB.read(fixture("biff5"), { type: "buffer" });
	const stream = Buffer.from(XLS.CFB.find(file, "/Book").content);
	const label = stream.indexOf("Amount", 0, "ascii");
	expect(label).toBeGreaterThan(0);
	// The writer replaces non-ASCII BIFF5 labels. Supply the Windows-1252 byte directly.
	stream[label] = 0x80;
	const book = await loadLegacyWorkbook(compoundFile("Book", stream));
	expect(readRange(book, "Detail", "A1")).toEqual([[{ address: "A1", value: "€mount" }]]);
});

it("rejects workbooks larger than the local attachment limit", async () => {
	expect(MAX_WORKBOOK_BYTES).toBe(128 * 1024 ** 2);
	const bytes = Buffer.alloc(MAX_WORKBOOK_BYTES + 512);
	fixture("biff8").copy(bytes);
	await expect(loadLegacyWorkbook(bytes)).rejects.toThrow(/128 MiB.*拆分/);
});

it("rejects a workbook stream shorter than its directory entry claims", async () => {
	const bytes = fixture("biff8");
	const directoryStart = (bytes.readUInt32LE(48) + 1) * (1 << bytes.readUInt16LE(30));
	const streamEntry = bytes.indexOf(Buffer.from("Workbook\0", "utf16le"), directoryStart);
	expect(streamEntry).toBeGreaterThan(directoryStart);
	bytes.writeUInt32LE(bytes.readUInt32LE(streamEntry + 120) + 64, streamEntry + 120);
	await expect(loadLegacyWorkbook(bytes)).rejects.toThrow(/\.xls workbook/);
});

it("rejects cyclic compound-file allocation chains", async () => {
	const bytes = fixture("biff8");
	const sectorSize = 1 << bytes.readUInt16LE(30);
	const firstFatSector = bytes.readUInt32LE(76);
	const directorySector = bytes.readUInt32LE(48);
	bytes.writeUInt32LE(directorySector, (firstFatSector + 1) * sectorSize + directorySector * 4);
	await expect(loadLegacyWorkbook(bytes)).rejects.toThrow(/\.xls workbook/);
});

it("requires a BIFF workbook stream and rejects password-protection markers", async () => {
	const file: unknown = XLS.CFB.read(fixture("biff8"), { type: "buffer" });
	const stream = XLS.CFB.find(file, "/Workbook").content as Buffer;
	await expect(loadLegacyWorkbook(compoundFile("Other", stream))).rejects.toThrow(/\.xls workbook/);
	await expect(
		loadLegacyWorkbook(compoundFile("Workbook", Buffer.from("Not BIFF"))),
	).rejects.toThrow(/\.xls workbook/);
	await expect(loadLegacyWorkbook(compoundFile("EncryptedPackage", stream))).rejects.toThrow(
		/password-protected/i,
	);

	const bofEnd = 4 + stream.readUInt16LE(2);
	const filePass = Buffer.from([0x2f, 0, 4, 0, 0, 0, 0, 0]);
	const marked = Buffer.concat([stream.subarray(0, bofEnd), filePass, stream.subarray(bofEnd)]);
	await expect(loadLegacyWorkbook(compoundFile("Workbook", marked))).rejects.toThrow(
		/password-protected/i,
	);
	await expect(
		loadLegacyWorkbook(compoundFile("Workbook", stream.subarray(0, bofEnd + 5))),
	).rejects.toThrow(/\.xls workbook/);
});

it("rejects legacy workbooks that exceed the worksheet limit", async () => {
	const book = XLS.utils.book_new();
	for (let index = 0; index < 65; index++) {
		XLS.utils.book_append_sheet(book, XLS.utils.aoa_to_sheet([[index]]), `Sheet${index}`);
	}
	const bytes = XLS.write(book, { bookType: "biff8", type: "buffer" }) as Buffer;
	await expect(loadLegacyWorkbook(bytes)).rejects.toThrow(/\.xls workbook/);
});
