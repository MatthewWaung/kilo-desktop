import { defineExtensionPoint, implementation } from "@kilo-desktop/kernel";
import { z } from "zod";

export interface AttachmentHandlerImplementation {
	/** Bind a selected file to the destination chat. Return only model-visible reference text. */
	attach(input: {
		readonly chatId: string;
		readonly file: File;
		/** Opaque desktop grant, absent when the attachment has only browser bytes. */
		readonly sourceToken?: string;
	}): Promise<string>;
}

export const AttachmentHandler = defineExtensionPoint({
	id: "kilo.chat/attachment-handler",
	kind: "additive",
	description:
		"Processes a file added through the shared chat attachment entry without sending its bytes to the model.",
	metadata: z.object({
		extensions: z.array(z.string().regex(/^[a-z0-9]+$/)).min(1),
		mediaType: z.string().min(1),
		maxBytes: z.number().int().positive(),
		maxBytesWithoutSource: z.number().int().positive().optional(),
		/** Request an OS grant instead of copying file contents through the picker. */
		localReference: z.boolean().optional(),
	}),
	implementation: implementation<AttachmentHandlerImplementation>("renderer"),
});
