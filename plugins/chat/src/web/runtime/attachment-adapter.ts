import {
	generateId,
	MessageNotSentError,
	type Attachment,
	type CompleteAttachment,
	type PendingAttachment,
} from "@assistant-ui/react";
import type { AttachmentHandlerImplementation } from "../../contracts";
import { pickedAttachmentSources } from "./attachment-source";
import type { PromptPart } from "./prompt-options";
import { bytesToBase64 } from "@assistant-ui/core/internal";
import { OpenCodeAttachmentAdapter } from "@assistant-ui/react-opencode";
import { uiText } from "@kilo-desktop/ui/lib/locale";

type LocalHandler = AttachmentHandlerImplementation & {
	readonly extensions: readonly string[];
	readonly mediaType: string;
	readonly maxBytes: number;
	readonly maxBytesWithoutSource?: number | undefined;
};

const localPrefix = "kilo-attachment:";

export function isLocalAttachmentPart(part: PromptPart): part is PromptPart & { url: string } {
	return part.type === "file" && typeof part.url === "string" && part.url.startsWith(localPrefix);
}

/**
 * Ordinary files are encoded when added, while local handlers keep a File
 * and a ready-to-send placeholder. Binding the latter to a chat happens only
 * when the destination is known. Neither kind needs assistant-ui's upload
 * step, so a queued send does not appear in the transcript prematurely.
 */
export class KiloAttachmentAdapter extends OpenCodeAttachmentAdapter {
	// The complete attachment owns its File. This weak index is only used to
	// find it after the SDK flattens the attachment into a prompt part.
	private readonly files = new Map<string, { file: WeakRef<File>; sourceToken: string | null }>();

	constructor(
		private readonly handlers: () => readonly LocalHandler[] = () => [],
		private readonly sourceTokenForFile: (file: File) => Promise<string | null> = async () => null,
		private readonly reportError: (message: string) => void = () => {},
	) {
		super();
		const standard = this.accept;
		Object.defineProperty(this, "accept", {
			get: () =>
				[
					standard,
					...new Set(
						this.handlers().flatMap(({ extensions }) => extensions.map((ext) => `.${ext}`)),
					),
				].join(","),
		});
	}

	private handlerFor(file: File) {
		const extension = /\.([^.]+)$/.exec(file.name)?.[1]?.toLowerCase();
		return this.handlers().find(({ extensions }) => extension && extensions.includes(extension));
	}

	private async addLocal(file: File, handler: LocalHandler): Promise<CompleteAttachment> {
		const picked = pickedAttachmentSources.get(file);
		const size = picked?.size ?? file.size;
		const sourceToken =
			picked?.token ??
			(size > 0 && size <= handler.maxBytes
				? await this.sourceTokenForFile(file).catch(() => null)
				: null);
		const maxBytes =
			sourceToken || size > handler.maxBytes
				? handler.maxBytes
				: (handler.maxBytesWithoutSource ?? handler.maxBytes);
		if (size === 0 || size > maxBytes) {
			const limit = maxBytes === 1024 ** 3 ? "1 GiB" : `${maxBytes / 1024 ** 2} MiB`;
			const message =
				size === 0
					? uiText(`${file.name} is empty.`, `「${file.name}」是空文件。`)
					: uiText(
							`${file.name} is too large (${(size / 1024 ** 2).toFixed(2)} MiB). The limit is ${limit}. Split the file and attach the smaller files.`,
							`「${file.name}」过大（${(size / 1024 ** 2).toFixed(2)} MiB），单文件上限为 ${limit}。请拆分文件后重新添加。`,
						);
			this.reportError(message);
			throw new Error(message);
		}
		for (const [id, entry] of this.files) if (!entry.file.deref()) this.files.delete(id);
		const id = generateId();
		this.files.set(id, { file: new WeakRef(file), sourceToken });
		return {
			id,
			type: "file",
			name: file.name,
			contentType: handler.mediaType,
			file,
			status: { type: "complete" },
			content: [
				{
					type: "file",
					filename: file.name,
					mimeType: handler.mediaType,
					sourceType: "id",
					data: `${localPrefix}${id}`,
				},
			],
		};
	}

	async resolveParts(
		parts: readonly PromptPart[],
		chatId: string | undefined,
	): Promise<readonly PromptPart[]> {
		const resolved: PromptPart[] = [];
		for (const part of parts) {
			if (!isLocalAttachmentPart(part)) {
				resolved.push(part);
				continue;
			}
			const entry = this.files.get(part.url.slice(localPrefix.length));
			const file = entry?.file.deref();
			const handler = file && this.handlerFor(file);
			if (!file || !handler || !chatId) {
				throw new MessageNotSentError(
					"A local attachment is no longer available. Remove it and attach the file again.",
				);
			}
			try {
				const sourceToken = entry?.sourceToken;
				// Prepare one at a time: a handler may expand a compressed document in main.
				// react-doctor-disable-next-line react-doctor/async-await-in-loop
				const text = await handler.attach({
					chatId,
					file,
					...(sourceToken ? { sourceToken } : {}),
				});
				const base64 = bytesToBase64(new TextEncoder().encode(text));
				resolved.push({
					type: "file",
					filename: file.name,
					mime: "text/plain",
					url: `data:text/plain;base64,${base64}`,
				});
			} catch (error) {
				throw new MessageNotSentError(
					error instanceof Error ? error.message : `Could not prepare ${file.name}.`,
				);
			}
		}
		return resolved;
	}

	override async remove(attachment?: Attachment) {
		if (attachment) this.files.delete(attachment.id);
	}

	override async add(state: { file: File }): Promise<PendingAttachment> {
		const handler = this.handlerFor(state.file);
		const attachment = handler
			? await this.addLocal(state.file, handler)
			: await this.send(await super.add(state));
		// `add` is typed to return pending attachments, but assistant-ui reads
		// the status, and a complete one is ready to send as it is.
		return attachment as unknown as PendingAttachment;
	}
}
