import { useState } from "react";
import { KernelFilePicker } from "@kilo-desktop/kernel";
import { useDomainObject, useExtensions } from "@kilo-desktop/kernel/web";
import { AttachmentHandler } from "../../contracts";
import { toast } from "@kilo-desktop/ui/components/sonner";
import { uiText } from "@kilo-desktop/ui/lib/locale";
import { useAui, useAuiState } from "@assistant-ui/react";
import { PlusIcon } from "lucide-react";

import type {
	ComposerActionButton,
	ComposerActionImplementation,
	ComposerActionStateProps,
} from "../../contracts";
import { compactContextAction } from "../compaction/compact-context-action";
import { agentAction } from "../selection/kilo-agent-selector";
import { chatOnlyModelAction } from "../selection/chat-only-model-badge";
import { approvalAction } from "../selection/kilo-approval-selector";
import { KiloModelSelectorContent, KiloModelTrigger } from "../selection/kilo-model-selector";
import { pickedAttachmentSources } from "../runtime/attachment-source";
import {
	unavailableFoldersDraftAction,
	unavailableFoldersFooterAction,
} from "./unavailable-folders";

const BINARY_ATTACHMENT_TYPES: Readonly<Record<string, string>> = {
	gif: "image/gif",
	jpeg: "image/jpeg",
	jpg: "image/jpeg",
	pdf: "application/pdf",
	png: "image/png",
	webp: "image/webp",
};

/** The adapter also recognizes text by content, so the native picker offers All files. */
function attachmentExtensions(accept: string): string[] {
	if (accept === "*") return [];
	const extensions = accept.split(",").flatMap((type) => {
		if (type.startsWith(".")) return [type.slice(1)];
		switch (type) {
			case "image/jpeg":
				return ["jpg", "jpeg"];
			case "image/png":
			case "image/gif":
			case "image/webp":
			case "application/pdf":
				return [type.split("/")[1]!];
			case "text/*":
				return ["text", "tsv"];
			default:
				return [];
		}
	});
	return [...new Set(extensions)];
}

function addPickedAttachments(
	files: readonly (
		| { name: string; base64: string; sourceToken?: string | undefined }
		| { name: string; size: number; sourceToken: string }
	)[],
	addAttachment: (file: File) => Promise<unknown>,
): Promise<boolean> {
	// Decode and add each file in selection order without materializing every File at once.
	return files.reduce(
		(previous, picked) =>
			previous.then((rejected) => {
				const { name, sourceToken } = picked;
				const bytes = "base64" in picked ? atob(picked.base64) : "";
				const extension = name.split(".").pop()?.toLowerCase() ?? "";
				const type = Object.hasOwn(BINARY_ATTACHMENT_TYPES, extension)
					? (BINARY_ATTACHMENT_TYPES[extension] ?? "")
					: "";
				const file = new File([Uint8Array.from(bytes, (byte) => byte.charCodeAt(0))], name, {
					type,
				});
				if (sourceToken)
					pickedAttachmentSources.set(file, {
						token: sourceToken,
						size: "size" in picked ? picked.size : file.size,
					});
				return addAttachment(file).then(
					() => rejected,
					() => true,
				);
			}),
		Promise.resolve(false),
	);
}

/** Opens the file picker and adds the chosen files to the composer. */
function AttachButton({ children }: ComposerActionStateProps<ComposerActionButton>) {
	const aui = useAui();
	const editing = useAuiState((s) => s.composer.isEditing);
	const picker = useDomainObject(KernelFilePicker);
	const handlers = useExtensions(AttachmentHandler);
	const [picking, setPicking] = useState(false);

	async function pickNativeFiles() {
		if (!picker || picking) return;
		setPicking(true);
		try {
			const referenceExtensions = handlers.flatMap(({ metadata, implementation }) =>
				implementation && metadata.localReference ? metadata.extensions : [],
			);
			const { files, skipped } = await picker.methods.pick({
				extensions: attachmentExtensions(aui.composer.getState().attachmentAccept),
				...(referenceExtensions.length ? { referenceExtensions } : {}),
			});
			if (skipped > 0) {
				toast.error(uiText("Some selected files could not be read", "部分所选文件无法读取"), {
					description: uiText(
						"Make sure the files are accessible and select fewer files at a time (up to 64 MB total).",
						"请确认文件可访问，并减少一次选择的文件（合计最多 64 MB）。",
					),
				});
			}
			if (await addPickedAttachments(files, (file) => aui.composer.addAttachment(file))) {
				toast.error(
					uiText(
						"Some files are not supported as chat attachments",
						"部分文件暂不支持作为聊天附件",
					),
				);
			}
		} catch {
			toast.error(uiText("Could not select attachments", "无法选择附件"));
		}
	}

	return children({
		icon: PlusIcon,
		tooltip: uiText("Add attachment", "添加附件"),
		disabled: !editing || picking,
		busy: picking,
		run: () => {
			if (picker) {
				void pickNativeFiles().finally(() => setPicking(false));
				return;
			}
			const input = document.createElement("input");
			input.type = "file";
			input.multiple = true;
			input.hidden = true;
			const accept = aui.composer.getState().attachmentAccept;
			if (accept !== "*") input.accept = accept;
			document.body.appendChild(input);
			input.onchange = () => {
				const files = Array.from(input.files ?? []);
				input.remove();
				for (const file of files) {
					void aui.composer.addAttachment(file).catch(() => undefined);
				}
			};
			input.oncancel = () => input.remove();
			input.click();
		},
	});
}

/**
 * kilo.chat's own composer controls, shipped through its `composer-action`
 * point like anyone's (their manifest entries give slot, kind and order).
 */
export const BUILTIN_COMPOSER_ACTIONS: Readonly<Record<string, ComposerActionImplementation>> = {
	attach: { kind: "action", Button: AttachButton },
	agent: agentAction,
	model: { kind: "popover", Trigger: KiloModelTrigger, Content: KiloModelSelectorContent },
	"chat-only-model": chatOnlyModelAction,
	approval: approvalAction,
	"compact-context": compactContextAction,
	"unavailable-folders": unavailableFoldersFooterAction,
	"unavailable-folders-draft": unavailableFoldersDraftAction,
};
