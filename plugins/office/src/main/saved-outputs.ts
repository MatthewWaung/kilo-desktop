import { basename, isAbsolute } from "node:path";
import { mainHost, type PluginSdk } from "@kilo-desktop/kernel";
import { z } from "zod";
import { workbookOperationKey, workbookScopeSchema, type WorkbookScope } from "../contracts";

const fileSchema = z.object({
	path: z
		.string()
		.min(1)
		.refine((path) => isAbsolute(path) && !/\p{Cc}/u.test(path)),
	identity: z.object({ deviceId: z.string().regex(/^\d+$/), inode: z.string().regex(/^\d+$/) }),
	hash: z.string().regex(/^[a-f0-9]{64}$/),
});
export type SavedWorkbookFile = z.output<typeof fileSchema>;

const receiptSchema = workbookScopeSchema.extend({
	callId: z.string().min(1).max(256),
	workbookId: z.uuid(),
	outputId: z.uuid(),
	kind: z.enum(["original", "copy"]),
	file: fileSchema.refine(({ path }) => /\.xlsx$/i.test(path) && basename(path).length <= 255),
});
type Receipt = z.output<typeof receiptSchema>;

const matchesScope = (receipt: Receipt | undefined, scope: WorkbookScope): receipt is Receipt =>
	receipt?.chatId === scope.chatId && receipt.workSessionId === scope.workSessionId;

/**
 * Office owns these receipts, independently of the in-memory drafts and chat transcript.
 * Only committed outputs from a chat tool card are recorded; neither the renderer nor the
 * model supplies a path. The two indexes recover the card and authorize its opaque output ID.
 * Keep a receipt usable in the current run even if local persistence is unavailable.
 */
export function createSavedOutputs(sdk: PluginSdk) {
	const outputs = new Map<string, Receipt>();
	const cards = new Map<string, Receipt>();
	const index = (receipt: Receipt) => {
		outputs.set(receipt.outputId, receipt);
		cards.set(workbookOperationKey(receipt.chatId, receipt.callId), receipt);
	};
	const store = (() => {
		try {
			const kv = mainHost(sdk).storage.kv<{ receipts: unknown }>({
				namespace: "saved-workbook-outputs-v1",
				defaults: { receipts: [] },
			});
			const persisted = kv.get("receipts");
			if (Array.isArray(persisted)) {
				for (const item of persisted) {
					const receipt = receiptSchema.safeParse(item);
					if (receipt.success) index(receipt.data);
				}
			}
			return kv;
		} catch {
			sdk.logger.warn("Could not load saved Excel file receipts.");
			return null;
		}
	})();

	return {
		record(receipt: Receipt) {
			index(receipt);
			try {
				store?.set({ receipts: [...outputs.values()] });
			} catch {
				sdk.logger.warn("Could not persist the saved Excel file receipt.");
			}
		},
		operation(scope: WorkbookScope, callId: string) {
			const receipt = cards.get(workbookOperationKey(scope.chatId, callId));
			if (!matchesScope(receipt, scope)) return null;
			return {
				kind: "saved" as const,
				workbookId: receipt.workbookId,
				saved: {
					kind: receipt.kind,
					name: basename(receipt.file.path),
					outputId: receipt.outputId,
				},
			};
		},
		get(scope: WorkbookScope, id: string, outputId: string) {
			const receipt = outputs.get(outputId);
			return matchesScope(receipt, scope) && receipt.workbookId === id ? receipt.file : null;
		},
	};
}
