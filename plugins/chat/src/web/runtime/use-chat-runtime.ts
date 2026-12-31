import {
	MessageNotSentError,
	type AssistantRuntime,
	type Attachment,
	type CompleteAttachment,
} from "@assistant-ui/react";
import { useOpenCodeRuntime } from "@assistant-ui/react-opencode";
import { useEffect, useRef, useState, type RefObject } from "react";

import { useDomainObject, useExtensions, useKernel } from "@kilo-desktop/kernel/web";
import { Chats } from "@kilo-desktop/plugin-core/contracts";
import { toast } from "@kilo-desktop/ui/components/sonner";
import { useLatestRef } from "@kilo-desktop/ui/hooks/use-latest-ref";

import { AttachmentHandler, PromptQueues } from "../../contracts";
import { KiloAttachmentAdapter } from "./attachment-adapter";
import { createChatBackend, type ChatBackendOptions } from "./chat-backend";
import { handleFailedEdit } from "./failed-edit";
import { createFirstPromptHandover, type UnsentMessage } from "./first-prompt-handover";
import { createMainPromptQueue } from "./main-prompt-queue";
import type { QueuePromptOptions } from "./queued-prompt";

const isWorking = (status: string | undefined) => status === "busy" || status === "retry";

function reportQueueError(context: string, error: unknown) {
	if (error instanceof MessageNotSentError) {
		toast.error("Could not queue the message", { description: error.message });
		return;
	}
	console.error(context, error);
}

export interface ChatRuntimeOptions extends Omit<ChatBackendOptions, "getSystem"> {
	/** The chat to open; absent for a draft. */
	readonly chatId: string | null;
	readonly getSystem: NonNullable<ChatBackendOptions["getSystem"]>;
	/** The thread's chat id once it is known (a draft's after its first send). */
	readonly onChatId?: (chatId: string | undefined) => void;
	/**
	 * Read once, at mount. For a thread whose unmount is final (the New
	 * Session page's): a draft's first message it hadn't sent when it
	 * unmounted goes to main's prompt queue, else its text to the work
	 * session's draft through `keepDraft` (`createFirstPromptHandover`).
	 */
	readonly firstPromptHandover?: {
		readonly keepDraft: (workSessionId: string, text: string) => void;
	};
}

function queuePromptOptions(
	current: ChatRuntimeOptions,
	attachments: KiloAttachmentAdapter,
): QueuePromptOptions {
	return {
		resolveAttachments: (parts, chatId) => attachments.resolveParts(parts, chatId),
		getSystem: current.getSystem,
		...(current.getAgent ? { getAgent: current.getAgent } : {}),
		...(current.getModel ? { getModel: current.getModel } : {}),
		...(current.getVariant ? { getVariant: current.getVariant } : {}),
		...(current.getKnownCommandNames ? { getKnownCommandNames: current.getKnownCommandNames } : {}),
		...(current.resolveParts ? { resolveParts: current.resolveParts } : {}),
	};
}

const isComplete = (attachment: Attachment): attachment is CompleteAttachment =>
	attachment.status.type === "complete";

/**
 * Notes each composer draft with something in it: the send empties the
 * composer before the runtime asks for the chat, so while the chat is
 * requested the last one noted is the message being sent. (Kilo's attachments
 * are complete once added, so a send never waits on them.)
 */
function followDraft(runtime: AssistantRuntime, note: (message: UnsentMessage) => void) {
	const composer = runtime.thread.composer;
	const noteCurrent = () => {
		const { text, attachments } = composer.getState();
		if (!text.trim() && attachments.length === 0) return;
		note({ text, attachments: attachments.filter(isComplete) });
	};
	noteCurrent();
	return composer.subscribe(noteCurrent);
}

type FirstPromptHandover = ReturnType<typeof createFirstPromptHandover>;

/** The runtime's backend over `services`, calling the latest options through `latest`. */
function chatRuntimeBackend(
	services: ChatRuntimeOptions["services"],
	latest: RefObject<ChatRuntimeOptions>,
	handover: FirstPromptHandover | null,
	attachments: KiloAttachmentAdapter,
) {
	return createChatBackend({
		services,
		directoryOf: (chatId) => latest.current.directoryOf(chatId),
		createChat: () => {
			const create = () => latest.current.createChat();
			return handover ? handover.createChat(create) : create();
		},
		onCreateFailed: (error) => latest.current.onCreateFailed?.(error),
		getSystem: (chatId) => latest.current.getSystem(chatId),
		getAgent: () => latest.current.getAgent?.(),
		getModel: () => latest.current.getModel?.(),
		getVariant: () => latest.current.getVariant?.(),
		getKnownCommandNames: () => latest.current.getKnownCommandNames?.() ?? [],
		prepareModel: async (model) => {
			await latest.current.prepareModel?.(model);
		},
		resolveParts: async (parts) => (await latest.current.resolveParts?.(parts)) ?? parts,
		resolveAttachments: (parts, chatId) => attachments.resolveParts(parts, chatId),
		onPrompted: (chatId) => latest.current.onPrompted?.(chatId),
		onPromptFailed: (chatId) => latest.current.onPromptFailed?.(chatId),
	});
}

/**
 * One pane's transcript runtime over react-opencode. The backend is made once
 * (callbacks are read through a ref) so a re-render never swaps the runtime's
 * registry; a different chat remounts the hook's owner instead. Its prompt
 * queue is the chat's queue in main (`createMainPromptQueue`), so it outlives
 * the runtime.
 */
export function useChatRuntime(options: ChatRuntimeOptions): AssistantRuntime {
	const latest = useLatestRef(options);
	const queue = useDomainObject(PromptQueues);
	const conversations = useDomainObject(Chats);
	const domains = useLatestRef({ queue, conversations });
	const handlers = useLatestRef(useExtensions(AttachmentHandler));
	const kernel = useKernel();
	const [adapters] = useState(() => ({
		attachments: new KiloAttachmentAdapter(
			() =>
				handlers.current.flatMap(({ metadata, implementation }) =>
					implementation ? [{ ...metadata, attach: implementation.attach }] : [],
				),
			(file) => kernel.fileSourceToken(file),
			(message) => toast.error(message),
		),
	}));
	const [handover] = useState(() =>
		options.firstPromptHandover
			? createFirstPromptHandover({
					queue: () => domains.current.queue,
					prompt: () => queuePromptOptions(latest.current, adapters.attachments),
					keepDraft: (workSessionId, text) =>
						latest.current.firstPromptHandover?.keepDraft(workSessionId, text),
					onError: (error) => reportQueueError("[kilo.chat] First message handover", error),
				})
			: null,
	);
	useEffect(() => {
		if (!handover) return;
		handover.attach();
		return () => handover.detach();
	}, [handover]);
	// One backend per services: a new one would swap the runtime's registry.
	const [owned, setOwned] = useState(() => ({
		services: options.services,
		backend: chatRuntimeBackend(options.services, latest, handover, adapters.attachments),
	}));
	if (owned.services !== options.services) {
		setOwned({
			services: options.services,
			backend: chatRuntimeBackend(options.services, latest, handover, adapters.attachments),
		});
	}
	const backend = owned.backend;
	const [initialChatId] = useState(options.chatId);
	const threadChatId = useRef(initialChatId);
	const createQueue = () =>
		createMainPromptQueue({
			queue: () => domains.current.queue,
			chatId: () => threadChatId.current,
			chatWorking: () => {
				const chatId = threadChatId.current;
				const chats = domains.current.conversations?.getState().chats;
				return !!chatId && isWorking(chats?.[chatId]?.activity.status);
			},
			prompt: () => queuePromptOptions(latest.current, adapters.attachments),
			...(handover ? { onTaken: () => handover.taken() } : {}),
			onError: (error) => reportQueueError("[kilo.chat] Queued prompt", error),
		});
	const runtime = useOpenCodeRuntime({
		backend,
		...(initialChatId ? { initialSessionId: initialChatId } : {}),
		onThreadIdChange: (chatId) => {
			if (chatId) threadChatId.current = chatId;
			latest.current.onChatId?.(chatId);
		},
		messageQueue: {
			cancelBehavior: "pause",
			// Also gives every real thread extras, which the composer input tells
			// assistant-ui's empty placeholder thread apart by.
			userControls: true,
			create: createQueue,
		},
		adapters,
		onError: (error) => {
			handleFailedEdit(error);
		},
	});
	useEffect(
		() => (handover ? followDraft(runtime, (message) => handover.noteDraft(message)) : undefined),
		[handover, runtime],
	);
	return runtime;
}
