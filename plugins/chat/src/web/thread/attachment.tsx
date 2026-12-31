import { useState, type FC } from "react";
import {
	CircleAlertIcon,
	FileIcon,
	FilePenLineIcon,
	FileSpreadsheetIcon,
	FileTextIcon,
	PresentationIcon,
	XIcon,
	type LucideIcon,
} from "lucide-react";
import {
	AttachmentPrimitive,
	ComposerPrimitive,
	MessagePrimitive,
	useAuiState,
	useAui,
} from "@assistant-ui/react";
import { Tooltip, TooltipContent, TooltipTrigger } from "@kilo-desktop/ui/components/tooltip";
import { Spinner } from "@kilo-desktop/ui/components/spinner";
import { cn } from "@kilo-desktop/ui/lib/utils";

import { useFileObjectUrl } from "./file-object-url";
import { useLightboxItem, type LightboxItemInput } from "./lightbox/chat-lightbox";
import { TooltipIconButton } from "./tooltip-icon-button";

const useAttachmentFile = () =>
	useAuiState((s) =>
		s.attachment.type === "image" ? (s.attachment.file ?? undefined) : undefined,
	);

// The object URL only exists once its subscription commits, so the inline
// data covers the first frame (a just-sent message would otherwise paint an
// empty tile).
const useAttachmentSrc = () => {
	const file = useAttachmentFile();
	const src = useAuiState((s) =>
		s.attachment.type === "image"
			? s.attachment.content?.find((part) => part.type === "image")?.image
			: undefined,
	);
	return useFileObjectUrl(file) ?? src;
};

/**
 * An image attachment in the viewer: a sent one joins the transcript's
 * gallery, an unsent (composer) one opens on its own.
 */
const useAttachmentLightbox = (gallery: boolean) => {
	const src = useAttachmentSrc();
	const file = useAttachmentFile();
	const name = useAuiState((s) => s.attachment.name);
	const input: LightboxItemInput | null = src
		? {
				kind: "image",
				src,
				...(file ? { file } : {}),
				...(name ? { alt: name, filename: name } : {}),
			}
		: null;
	return useLightboxItem(input, { gallery });
};

type DocumentAppearance = { label: string; color: string } & (
	| { icon: LucideIcon; glyph?: never }
	| { icon?: never; glyph: string }
);

const PDF_DOCUMENT = { label: "PDF", glyph: "PDF", color: "text-red-700 dark:text-red-400" };

function documentType(extension: string, contentType?: string): DocumentAppearance {
	switch (extension) {
		case ".pdf":
			return PDF_DOCUMENT;
		case ".md":
		case ".markdown":
			return {
				label: "Markdown",
				glyph: "M",
				color: "text-neutral-700 dark:text-neutral-300",
			};
		case ".doc":
		case ".docx":
			return { label: "Word", icon: FilePenLineIcon, color: "text-blue-700 dark:text-blue-400" };
		case ".ppt":
		case ".pptx":
			return {
				label: "PowerPoint",
				icon: PresentationIcon,
				color: "text-orange-700 dark:text-orange-400",
			};
		case ".xls":
		case ".xlsx": {
			const glyph = extension.slice(1).toUpperCase();
			return { label: glyph, glyph, color: "text-green-700 dark:text-green-400" };
		}
		case ".csv":
		case ".tsv":
			return {
				label: extension === ".csv" ? "CSV" : "TSV",
				icon: FileSpreadsheetIcon,
				color: "text-muted-foreground",
			};
		default:
			if (contentType === "application/pdf") {
				return PDF_DOCUMENT;
			}
			return contentType?.startsWith("text/")
				? { label: "Text", glyph: "T", color: "text-muted-foreground" }
				: { label: "File", icon: FileIcon, color: "text-muted-foreground" };
	}
}

function AttachmentDocumentPreview({
	name,
	contentType,
	canRemove,
}: {
	name: string;
	contentType: string | undefined;
	canRemove: boolean;
}) {
	const suffix = /\.[a-z0-9]{1,8}$/i.exec(name);
	const extension = suffix && suffix.index > 0 ? suffix[0] : "";
	const stem = extension ? name.slice(0, -extension.length) : name;
	const { label, icon: Icon, color, glyph } = documentType(extension.toLowerCase(), contentType);

	return (
		<span className="flex size-full min-w-0 flex-col items-center justify-center gap-1 px-1">
			<span
				className={cn(
					"flex max-w-full items-center gap-1 text-[11px] font-semibold",
					canRemove && Icon && "pe-4",
					color,
				)}
			>
				{Icon ? (
					<>
						<Icon aria-hidden="true" className="size-6 shrink-0" />
						<span className="truncate">{label}</span>
					</>
				) : (
					<svg role="img" aria-label={label} viewBox="0 0 24 24" className="size-6 shrink-0">
						<path
							d="M5.5 2.75h9L20.5 9v10.25a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2V4.75a2 2 0 0 1 2-2ZM14.5 2.75V7a2 2 0 0 0 2 2h4"
							fill="none"
							stroke="currentColor"
							strokeWidth="1.5"
							strokeLinejoin="round"
						/>
						<text
							x="12"
							y="16.75"
							textAnchor="middle"
							fill="currentColor"
							fontSize={glyph?.length === 4 ? 5.75 : glyph?.length === 1 ? 10 : 7}
						>
							{glyph}
						</text>
					</svg>
				)}
			</span>
			<span
				data-qa-id="chat-attachment-filename"
				className="text-foreground flex max-w-full px-1 text-xs"
			>
				<span className="min-w-0 truncate">{stem}</span>
				{extension && <span className="shrink-0">{extension}</span>}
			</span>
		</span>
	);
}

/**
 * A plain `<img>`, not a loading-state avatar: sending remounts the tile as
 * the message swaps ids, and an avatar shows its fallback icon for a frame on
 * every mount, even for an image the browser already has decoded.
 */
const AttachmentThumb: FC = () => {
	const src = useAttachmentSrc();
	const [failedSrc, setFailedSrc] = useState<string | null>(null);

	if (!src || failedSrc === src) {
		return (
			<span className="flex size-full items-center justify-center">
				<FileTextIcon className="aui-attachment-tile-fallback-icon text-muted-foreground/80 size-6 stroke-[1.5]" />
			</span>
		);
	}
	return (
		<img
			src={src}
			alt="Attachment preview"
			decoding="sync"
			draggable={false}
			onError={() => setFailedSrc(src)}
			className="aui-attachment-tile-image size-full object-cover"
		/>
	);
};

const AttachmentUI: FC = () => {
	const aui = useAui();
	const isComposer = aui.attachment.source !== "message";
	const [nameTooltipOpen, setNameTooltipOpen] = useState(false);

	const isImage = useAuiState((s) => s.attachment.type === "image");
	const name = useAuiState((s) => s.attachment.name);
	const contentType = useAuiState((s) => s.attachment.contentType);

	const uploadState = useAuiState((s) =>
		s.attachment.status.type === "running"
			? "uploading"
			: s.attachment.status.type === "incomplete" && s.attachment.status.reason === "error"
				? "error"
				: undefined,
	);
	const isUploading = uploadState === "uploading";
	const isError = uploadState === "error";

	const errorMessage = useAuiState((s) =>
		s.attachment.status.type === "incomplete" && s.attachment.status.reason === "error"
			? (s.attachment.status.message ?? "Upload failed")
			: undefined,
	);
	const {
		ref: lightboxRef,
		open: openLightbox,
		lightbox,
		available: lightboxAvailable,
	} = useAttachmentLightbox(!isComposer);

	return (
		<Tooltip open={nameTooltipOpen} onOpenChange={setNameTooltipOpen}>
			<AttachmentPrimitive.Root
				className={cn(
					"aui-attachment-root relative",
					isComposer && "animate-in fade-in-0 zoom-in-95 duration-200 motion-reduce:animate-none",
					isImage && !isComposer && "aui-attachment-root-message only:*:first:size-24",
				)}
			>
				<TooltipTrigger
					data-qa-id="chat-attachment-tile"
					closeOnClick={isImage}
					className={cn(
						"aui-attachment-tile bg-muted relative block overflow-hidden rounded-[calc(var(--composer-radius)-var(--composer-padding))] outline-none after:pointer-events-none after:absolute after:inset-0 after:rounded-[inherit] after:ring-1 after:ring-black/10 after:ring-inset focus-visible:ring-3 focus-visible:ring-ring/50 dark:after:ring-white/10",
						isImage
							? "size-14 cursor-pointer transition-transform hover:after:bg-foreground/10 active:scale-[0.96] motion-reduce:transition-none"
							: "h-14 w-[100px] max-w-full cursor-pointer",
						isError && "after:ring-destructive/60 dark:after:ring-destructive/60",
						lightboxAvailable && "cursor-zoom-in",
					)}
					render={
						isImage ? (
							<button
								type="button"
								ref={lightboxRef}
								onClick={openLightbox}
								aria-label={`Image attachment${isError ? ", upload failed" : isUploading ? ", uploading" : ""}`}
							/>
						) : (
							<button type="button" onClick={() => setNameTooltipOpen(true)} />
						)
					}
				>
					{isImage ? (
						<AttachmentThumb />
					) : (
						<AttachmentDocumentPreview
							name={name}
							contentType={contentType}
							canRemove={isComposer}
						/>
					)}
					{isUploading && (
						<span
							aria-hidden="true"
							className="aui-attachment-tile-uploading bg-background/60 animate-in fade-in-0 absolute inset-0 flex items-center justify-center backdrop-blur-[2px] motion-reduce:animate-none"
						>
							<Spinner className="text-muted-foreground size-4" />
						</span>
					)}
					{isError && (
						<span
							aria-hidden="true"
							className="aui-attachment-tile-error bg-background/70 animate-in fade-in-0 absolute inset-0 flex items-center justify-center backdrop-blur-[2px] motion-reduce:animate-none"
						>
							<CircleAlertIcon className="text-destructive size-4" />
						</span>
					)}
				</TooltipTrigger>
				{lightbox}
				{isComposer && <AttachmentRemove />}
			</AttachmentPrimitive.Root>
			<TooltipContent
				data-qa-id="chat-attachment-details"
				side="top"
				className="flex-col items-start wrap-anywhere"
			>
				<AttachmentPrimitive.Name />
				{errorMessage && <p className="aui-attachment-error-message">{errorMessage}</p>}
			</TooltipContent>
		</Tooltip>
	);
};

const AttachmentRemove: FC = () => {
	return (
		<AttachmentPrimitive.Remove
			render={
				<TooltipIconButton
					tooltip="Remove file"
					className="aui-attachment-tile-remove absolute end-1 top-1 size-5 rounded-full bg-black/50! text-white backdrop-blur-sm after:absolute after:-inset-1.5 hover:bg-black/70! hover:text-white! active:scale-[0.96] motion-reduce:transition-none"
					side="top"
				/>
			}
		>
			<XIcon className="aui-attachment-remove-icon size-3 stroke-[2.5]" />
		</AttachmentPrimitive.Remove>
	);
};

export const UserMessageAttachments: FC = () => {
	return (
		<div className="aui-user-message-attachments-end col-span-full col-start-1 row-start-1 flex w-full flex-wrap justify-end gap-2">
			<MessagePrimitive.Attachments>{() => <AttachmentUI />}</MessagePrimitive.Attachments>
		</div>
	);
};

export const ComposerAttachments: FC = () => {
	return (
		<div className="aui-composer-attachments flex w-full flex-row items-center gap-2 overflow-x-auto empty:hidden">
			<ComposerPrimitive.Attachments>{() => <AttachmentUI />}</ComposerPrimitive.Attachments>
		</div>
	);
};
