import { defineDomainObject, method } from "@kilo-desktop/kernel";
import { z } from "zod";

export const MAX_WORKBOOK_BYTES = 128 * 1024 * 1024;
export const MAX_LOCAL_WORKBOOK_BYTES = 1024 ** 3;
const id = z.string().min(1).max(256);
const name = z.string().min(1).max(255);
const sheet = z.string().min(1).max(31);
const address = z.string().regex(/^[A-Za-z]{1,3}[1-9]\d{0,6}$/);
const range = z.string().regex(/^[A-Za-z]{1,3}[1-9]\d{0,6}(?::[A-Za-z]{1,3}[1-9]\d{0,6})?$/);
const format = z.string().min(1).max(128);
const column = z.string().regex(/^[A-Za-z]{1,3}$/);
const value = z.union([z.string().max(4000), z.number(), z.boolean(), z.null()]);
const formula = z.string().min(1).max(2048);
const revision = z.number().int().nonnegative();

export const workbookScopeSchema = z.object({ chatId: id, workSessionId: id });
export type WorkbookScope = z.output<typeof workbookScopeSchema>;
export const workbookIdSchema = z.object({ id: z.uuid() });
export const workbookReadSchema = workbookIdSchema.extend({ sheet, range });
export const workbookCreateSchema = z.object({ name });
export const excelChangeSchema = z.discriminatedUnion("kind", [
	z.object({
		kind: z.literal("cell"),
		sheet,
		address,
		value,
		format: format.optional(),
		styleFromColumn: column.optional(),
	}),
	z.object({
		kind: z.literal("formula"),
		sheet,
		address,
		formula,
		format: format.optional(),
		styleFromColumn: column.optional(),
	}),
	z.object({ kind: z.literal("addSheet"), sheet }),
	z.object({
		kind: z.literal("columnWidth"),
		sheet,
		column,
		width: z.number().min(1).max(100),
	}),
	z.object({
		kind: z.literal("fillValue"),
		sheet,
		range,
		value,
		format: format.optional(),
		styleFromColumn: column.optional(),
	}),
	z.object({
		kind: z.literal("fillFormula"),
		sheet,
		range,
		formula,
		format: format.optional(),
		styleFromColumn: column.optional(),
	}),
	z.object({ kind: z.literal("copyColumnWidth"), sheet, column, sourceColumn: column }),
]);
export type ExcelChange = z.output<typeof excelChangeSchema>;
export const workbookStageSchema = workbookIdSchema.extend({
	revision,
	changes: z.array(excelChangeSchema).min(1).max(100),
});

const cellPreview = z.object({
	address,
	value,
	formula: formula.optional(),
	format: format.optional(),
});
export type CellPreview = z.output<typeof cellPreview>;
const workbookSummary = z.object({
	id: z.uuid(),
	name,
	revision,
	sheets: z.array(sheet),
	changed: z.number().int().nonnegative(),
	changes: z.array(z.string()),
	formulas: z.array(z.string()),
	outputName: name.nullable(),
});
export type WorkbookSummary = z.output<typeof workbookSummary>;
const nullableWorkbook = z.object({ workbook: workbookSummary.nullable() });
export const workbookList = z.object({ workbooks: z.array(workbookSummary) });
export const workbookSavedSchema = workbookScopeSchema.extend({
	...workbookIdSchema.shape,
	revision,
	mode: z.enum(["copy", "update"]),
	callId: id.optional(),
});

const operationKey = z.object({ chatId: id, callId: id });
export const workbookOperationKey = (chatId: string, callId: string) =>
	JSON.stringify([chatId, callId]);
const workbookReceipt = z.object({
	kind: z.enum(["original", "copy"]),
	name,
	outputId: z.uuid().optional(),
	openFailed: z.boolean().optional(),
});
const outputRequest = workbookScopeSchema.extend({ ...workbookIdSchema.shape, outputId: z.uuid() });
const operationSchema = z.discriminatedUnion("kind", [
	z.object({ kind: z.literal("preparing") }),
	z.object({ kind: z.literal("waiting"), deadline: z.number(), name, cancelId: z.uuid() }),
	z.object({ kind: z.literal("writing-original"), name }),
	z.object({ kind: z.literal("writing-copy"), name }),
	z.object({ kind: z.literal("choose-copy"), name }),
	z.object({ kind: z.literal("draft"), workbook: workbookSummary }),
	z.object({ kind: z.literal("saved"), workbookId: z.uuid(), saved: workbookReceipt }),
	z.object({ kind: z.literal("cancelled") }),
	z.object({ kind: z.literal("conflict") }),
	z.object({ kind: z.literal("failed"), message: z.string() }),
]);
export type WorkbookOperation = z.output<typeof operationSchema>;
export const workbookToolResult = z.object({
	workbook: workbookSummary,
	saved: workbookReceipt.nullable().optional(),
	cancelled: z.boolean().optional(),
});

export const isLegacyWorkbookName = (name: string) => /\.xls$/i.test(name);

export const Workbooks = defineDomainObject({
	id: "kilo.office/workbooks",
	home: "main",
	description: "Chat-scoped Excel workbooks, file edits, and write progress.",
	state: z.object({ updates: z.record(z.string(), z.number()) }),
	methods: {
		attach: method(
			z
				.object({
					chatId: id,
					sourceToken: z.string().min(1).max(4096).optional(),
					name: name.regex(/^[^/\\:\p{Cc}]+\.xlsx?$/iu),
					bytes: z
						.instanceof(Uint8Array)
						.refine(
							(bytes) => bytes.length > 0 && bytes.length <= MAX_WORKBOOK_BYTES,
							"附件超过 128 MiB，请拆分文件后重新添加。",
						)
						.optional(),
				})
				.refine(({ bytes, sourceToken }) => !!bytes || !!sourceToken),
			z.object({ workbook: workbookSummary }),
		),
		operation: method(operationKey, z.object({ operation: operationSchema.nullable() })),
		cancel: method(
			operationKey.extend({ cancelId: z.uuid() }),
			z.object({ cancelled: z.boolean() }),
		),
		list: method(workbookScopeSchema, workbookList),
		save: method(workbookSavedSchema, nullableWorkbook),
		canOpenOutput: method(outputRequest, z.object({ available: z.boolean() })),
		openOutput: method(outputRequest, z.object({ opened: z.boolean() })),
		previewWorkspace: method(
			z.object({ workSessionId: id, path: z.string().min(1).max(4096) }),
			z.object({ name, sheets: z.array(sheet), rows: z.array(z.array(cellPreview)) }),
		),
	},
});

export const OFFICE_DEFINITIONS = { domainObjects: [Workbooks] };
