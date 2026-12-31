import { KernelError } from "@kilo-desktop/kernel";
import ExcelJS, { type Workbook } from "exceljs";
import { MAX_WORKBOOK_BYTES } from "../contracts";

const signature = Buffer.from("d0cf11e0a1b11ae1", "hex");
const END = -2;
const FREE = -1;
const MAX_SHEETS = 64;
const MAX_CELLS = 100_000;
const CELL_RECORDS = new Set([0x0006, 0x00d6, 0x00fd, 0x0201, 0x0203, 0x0204, 0x0205, 0x027e]);

function invalid(): never {
	throw new KernelError("VALIDATION", "This file is not a valid, supported .xls workbook.");
}

function workbookStream(bytes: Buffer): Buffer {
	if (bytes.length < 512 || !bytes.subarray(0, 8).equals(signature)) invalid();
	const major = bytes.readUInt16LE(26);
	const sectorSize = major === 3 ? 512 : major === 4 ? 4096 : invalid();
	if (
		bytes.readUInt16LE(28) !== 0xfffe ||
		bytes.readUInt16LE(30) !== (major === 3 ? 9 : 12) ||
		bytes.readUInt16LE(32) !== 6 ||
		bytes.readUInt32LE(56) !== 4096 ||
		bytes.length % sectorSize !== 0
	)
		invalid();
	const sectorCount = bytes.length / sectorSize - 1;
	const sector = (id: number) => {
		if (id < 0 || id >= sectorCount) invalid();
		return bytes.subarray((id + 1) * sectorSize, (id + 2) * sectorSize);
	};
	const fatCount = bytes.readUInt32LE(44);
	const difatCount = bytes.readUInt32LE(72);
	if (fatCount === 0 || fatCount + difatCount > sectorCount) invalid();
	const fatSectors = new Set<number>();
	const addFat = (id: number) => {
		if (id === FREE) return;
		if (fatSectors.size >= fatCount || fatSectors.has(id) || id < 0 || id >= sectorCount) invalid();
		fatSectors.add(id);
	};
	for (let offset = 76; offset < 512; offset += 4) addFat(bytes.readInt32LE(offset));
	let difat = bytes.readInt32LE(68);
	const seenDifat = new Set<number>();
	for (let i = 0; i < difatCount; i++) {
		if (seenDifat.has(difat) || fatSectors.has(difat)) invalid();
		seenDifat.add(difat);
		const page = sector(difat);
		for (let offset = 0; offset < sectorSize - 4; offset += 4) addFat(page.readInt32LE(offset));
		difat = page.readInt32LE(sectorSize - 4);
	}
	if (fatSectors.size !== fatCount || (difatCount > 0 && difat !== END)) invalid();
	const fat = Buffer.concat(Array.from(fatSectors, sector));
	if (fat.length < sectorCount * 4) invalid();

	function chain(start: number, allocation: Buffer, chunk: typeof sector, limit: number) {
		const seen = new Set<number>();
		const parts: Buffer[] = [];
		for (let index = start; index !== END; index = allocation.readInt32LE(index * 4)) {
			if (index < 0 || index >= allocation.length / 4 || seen.has(index) || parts.length >= limit)
				invalid();
			seen.add(index);
			parts.push(chunk(index));
		}
		return Buffer.concat(parts);
	}

	const directory = chain(bytes.readInt32LE(48), fat, sector, Math.ceil((1024 * 128) / sectorSize));
	const count = directory.length / 128;
	if (!count || directory[66] !== 5) invalid();
	const stream = (offset: number, limit: number) => {
		const start = directory.readInt32LE(offset + 116);
		const size = directory.readUInt32LE(offset + 120);
		if (!size || size > limit || (major === 4 && directory.readUInt32LE(offset + 124))) invalid();
		return { start, size };
	};
	let entry: number | undefined;
	const pending = [directory.readInt32LE(76)];
	const seen = new Set<number>();
	// Follow only the root's children (the directory stores siblings as a binary tree).
	while (pending.length) {
		const index = pending.pop()!;
		if (index === FREE) continue;
		if (index <= 0 || index >= count || seen.has(index)) invalid();
		seen.add(index);
		const offset = index * 128;
		pending.push(directory.readInt32LE(offset + 68), directory.readInt32LE(offset + 72));
		if (directory[offset + 66] !== 2) continue;
		const length = directory.readUInt16LE(offset + 64);
		if (length < 2 || length > 64 || length % 2 !== 0) invalid();
		const name = directory.toString("utf16le", offset, offset + length - 2).toLowerCase();
		if (name === "encryptedpackage" || name === "encryptioninfo") encrypted();
		if (name !== "workbook" && name !== "book") continue;
		if (entry !== undefined) invalid();
		entry = offset;
	}
	if (entry === undefined) invalid();
	const { start, size } = stream(entry, bytes.length);
	const readRegular = (first: number, length: number) =>
		chain(first, fat, sector, Math.ceil(length / sectorSize));
	let data: Buffer;
	if (size >= 4096) {
		data = readRegular(start, size);
	} else {
		const root = stream(0, bytes.length);
		const miniStream = readRegular(root.start, root.size).subarray(0, root.size);
		const miniFatSectors = bytes.readUInt32LE(64);
		if (!miniFatSectors || miniFatSectors > sectorCount) invalid();
		const miniFat = readRegular(bytes.readInt32LE(60), miniFatSectors * sectorSize);
		data = chain(
			start,
			miniFat,
			(index) => {
				if ((index + 1) * 64 > miniStream.length) invalid();
				return miniStream.subarray(index * 64, (index + 1) * 64);
			},
			Math.ceil(size / 64),
		);
	}
	if (data.length < size) invalid();
	return data.subarray(0, size);
}

function encrypted(): never {
	throw new KernelError("VALIDATION", "Password-protected .xls workbooks are not supported.");
}

function checkRecords(data: Buffer) {
	if (
		data.length < 8 ||
		data.readUInt16LE(0) !== 0x0809 ||
		data.readUInt16LE(2) < 4 ||
		![0x0500, 0x0600].includes(data.readUInt16LE(4)) ||
		data.readUInt16LE(6) !== 0x0005
	)
		invalid();
	let sheets = 0;
	let cells = 0;
	for (let offset = 0; offset < data.length;) {
		if (offset + 4 > data.length) invalid();
		const type = data.readUInt16LE(offset);
		const length = data.readUInt16LE(offset + 2);
		const end = offset + 4 + length;
		if (end > data.length) invalid();
		if (type === 0x002f) encrypted(); // BIFF FilePass, not an editable sheet protection flag.
		if (type === 0x0085 && ++sheets > MAX_SHEETS) invalid();
		if (type === 0x00bd || type === 0x00be) cells += Math.ceil(length / (type === 0x00bd ? 6 : 2));
		else if (CELL_RECORDS.has(type)) cells++;
		if (cells > MAX_CELLS)
			throw new KernelError(
				"VALIDATION",
				"旧版 .xls 超过 10 万条单元格记录，请拆分文件后重新添加。",
			);
		offset = end;
		if (type === 0 && length === 0) {
			if (data.subarray(offset).some((byte) => byte !== 0)) invalid();
			break;
		}
	}
	if (!sheets) invalid();
}

export async function loadLegacyWorkbook(bytes: Buffer): Promise<Workbook> {
	if (bytes.length > MAX_WORKBOOK_BYTES)
		throw new KernelError("VALIDATION", "旧版 .xls 超过 128 MiB，请拆分文件后重新添加。");
	try {
		const data = workbookStream(bytes);
		checkRecords(data);
		const { read, set_cptable } = await import("xlsx");
		set_cptable(await import("xlsx/dist/cpexcel"));
		const source = read(data, {
			type: "buffer",
			cellFormula: false,
			cellHTML: false,
			cellText: false,
			cellDates: true,
			cellNF: true,
		});
		const result = new ExcelJS.Workbook();
		let cells = 0;
		if (!source.SheetNames.length || source.SheetNames.length > MAX_SHEETS) invalid();
		for (const name of source.SheetNames) {
			const sheet = result.addWorksheet(name);
			for (const [address, cell] of Object.entries(source.Sheets[name] ?? {})) {
				if (address.startsWith("!")) continue;
				if (++cells > MAX_CELLS || !/^[A-Z]{1,2}[1-9]\d{0,4}$/.test(address)) invalid();
				const value: unknown = cell.v;
				if (cell.t === "e" || value == null) continue;
				if (
					typeof value !== "string" &&
					typeof value !== "number" &&
					typeof value !== "boolean" &&
					!(value instanceof Date)
				)
					continue;
				const target = sheet.getCell(address);
				target.value = value;
				if (typeof cell.z === "string") target.numFmt = cell.z;
			}
		}
		return result;
	} catch (error) {
		if (error instanceof KernelError) throw error;
		return invalid();
	}
}
