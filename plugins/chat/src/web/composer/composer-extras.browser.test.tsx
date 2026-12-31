import { afterEach, describe, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";

import type { ReactNode } from "react";

import type { PluginEntry } from "@kilo-desktop/kernel";

import { AttachmentHandler, chatPaneObject, ComposerAction } from "../../contracts";

import { agentPane, chatSummary, workSession } from "../../test/chat-host";
import {
	assistantMessage,
	FakeKiloServer,
	userMessage,
	type RecordedRequest,
} from "../../test/fake-kilo-server";
import { renderChat } from "../../test/render-chat";

afterEach(() => {
	vi.unstubAllGlobals();
});

const input = () => page.getByTestId("kilo-composer-input");

function serverWithChat(cost = 0) {
	const server = new FakeKiloServer();
	const prompt = userMessage("ses_a", "msg_u1", "Hello");
	const answer = assistantMessage("ses_a", "msg_a1", "msg_u1", [
		{ type: "text", text: "Done.", time: { start: 1, end: 2 } },
	]);
	Object.assign(answer.info, {
		cost,
		tokens: { input: 1_200, output: 300, reasoning: 0, cache: { read: 0, write: 0 } },
	});
	server.addChat({
		id: "ses_a",
		directory: "/projects/app",
		title: "Fix login",
		messages: [prompt, answer],
	});
	return server;
}

async function promptsTo(server: FakeKiloServer, chatId: string): Promise<RecordedRequest[]> {
	let prompts: RecordedRequest[] = [];
	await vi.waitFor(() => {
		prompts = server.requestsTo("POST", `/session/${chatId}/prompt_async`);
		expect(prompts.length).toBeGreaterThan(0);
	});
	return prompts;
}

const textOf = (prompt: RecordedRequest) =>
	(prompt.body as { parts: { type: string; text?: string }[] }).parts
		.filter((part) => part.type === "text")
		.map((part) => part.text)
		.join("");

describe("attachments", () => {
	it("adds the files picked from the attach button", async () => {
		await renderChat();
		const click = vi.spyOn(HTMLInputElement.prototype, "click").mockImplementation(() => {});

		await page.getByTestId("kilo-composer-action-attach").click();
		const picker = document.querySelector<HTMLInputElement>('input[type="file"]')!;
		expect(picker.multiple).toBe(true);
		expect(click).toHaveBeenCalled();
		const transfer = new DataTransfer();
		transfer.items.add(new File(["# Notes"], "notes.md", { type: "text/markdown" }));
		transfer.items.add(new File(["%PDF-1.4"], "invoice.pdf", { type: "application/pdf" }));
		transfer.items.add(new File(["Plain notes"], "readme.txt", { type: "text/plain" }));
		picker.files = transfer.files;
		picker.dispatchEvent(new Event("change"));

		const tiles = page.getByTestId("chat-attachment-tile");
		const markdown = tiles.filter({ hasText: "notes.md" });
		const pdf = tiles.filter({ hasText: "invoice.pdf" });
		const text = tiles.filter({ hasText: "readme.txt" });
		await expect.element(markdown.getByRole("img", { name: "Markdown" })).toHaveTextContent("M");
		await expect.element(pdf.getByRole("img", { name: "PDF" })).toHaveTextContent("PDF");
		await expect.element(text.getByRole("img", { name: "Text" })).toHaveTextContent("T");
		await expect.element(markdown.getByText("Markdown", { exact: true })).not.toBeInTheDocument();
		await expect.element(text.getByText("Text", { exact: true })).not.toBeInTheDocument();
		await expect.element(page.getByRole("button", { name: "Remove file" })).toHaveLength(3);
		expect(document.querySelector('input[type="file"]')).toBeNull();
	});

	it("adds files from the desktop picker without opening a browser selector", async () => {
		const pickFiles = vi.fn(() => ({
			files: [
				{ name: "invoice.pdf", base64: btoa("%PDF-1.4") },
				{ name: "notes.md", base64: btoa("# Notes") },
			],
			skipped: 0,
		}));
		await renderChat({ pickFiles });
		await page.getByTestId("kilo-composer-action-attach").click();
		await expect
			.element(page.getByTestId("chat-attachment-filename").filter({ hasText: "invoice.pdf" }))
			.toBeVisible();
		await expect
			.element(page.getByTestId("chat-attachment-filename").filter({ hasText: "notes.md" }))
			.toBeVisible();
		expect(pickFiles).toHaveBeenCalledWith(
			{ extensions: expect.arrayContaining(["pdf", "png", "csv", "md"]) },
			expect.anything(),
		);
		expect(document.querySelector('input[type="file"]')).toBeNull();
	});

	it("adds Excel through the same picker and dropzone before the first message", async () => {
		const attach = vi.fn(async () => "Excel workbook reference");
		const body = "PK\u0003\u0004\u0000";
		const pickFiles = vi.fn(() => ({
			files: [{ name: "picked.xlsx", size: 1024 ** 3, sourceToken: "native-source-token" }],
			skipped: 0,
		}));
		const { server } = await renderChat({
			pickFiles,
			plugins: [
				{
					manifest: {
						manifestVersion: 1,
						id: "acme.spreadsheets",
						displayName: "Spreadsheets",
						version: "1.0.0",
						contributes: {
							extensions: {
								[AttachmentHandler.id]: [
									{
										id: "xlsx",
										extensions: ["xlsx"],
										mediaType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
										maxBytes: 1024 ** 3,
										localReference: true,
									},
									{
										id: "xls",
										extensions: ["xls"],
										mediaType: "application/vnd.ms-excel",
										maxBytes: 1024,
									},
								],
							},
						},
					},
					web: {
						register(sdk) {
							sdk.extensions.implement(AttachmentHandler, "xlsx", { attach });
							sdk.extensions.implement(AttachmentHandler, "xls", { attach });
						},
					},
				},
			],
		});
		await page.getByTestId("kilo-composer-action-attach").click();
		const tiles = page.getByTestId("chat-attachment-tile");
		await expect
			.element(
				tiles
					.and(page.getByRole("button", { name: /picked\s*\.xlsx/i }))
					.getByRole("img", { name: "XLSX", exact: true }),
			)
			.toBeVisible();
		expect(pickFiles).toHaveBeenCalledWith(
			{ extensions: expect.arrayContaining(["xlsx", "xls", "pdf"]), referenceExtensions: ["xlsx"] },
			expect.anything(),
		);

		const dataTransfer = new DataTransfer();
		dataTransfer.items.add(new File([body], "Dropped.XLS", { type: "application/octet-stream" }));
		input()
			.element()
			.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer }));
		await expect
			.element(
				tiles
					.and(page.getByRole("button", { name: /Dropped\s*\.xls/i }))
					.getByRole("img", { name: "XLS", exact: true }),
			)
			.toBeVisible();
		expect(attach).not.toHaveBeenCalled();
		await page.getByTestId("kilo-composer-send").click();
		const [request] = await promptsTo(server, "ses_new_1");
		expect(attach).toHaveBeenCalledTimes(2);
		expect(attach).toHaveBeenCalledWith({
			chatId: "ses_new_1",
			file: expect.objectContaining({ name: "picked.xlsx", size: 0 }),
			sourceToken: "native-source-token",
		});
		expect(JSON.stringify(request?.body)).not.toContain("native-source-token");
		expect(attach).toHaveBeenCalledWith({
			chatId: "ses_new_1",
			file: expect.objectContaining({ name: "Dropped.XLS" }),
		});
		expect(request?.body).toMatchObject({
			parts: ["picked.xlsx", "Dropped.XLS"].map((filename) => ({
				type: "file",
				filename,
				mime: "text/plain",
				url: `data:text/plain;base64,${btoa("Excel workbook reference")}`,
			})),
		});
	});

	it("adds a file pasted into the input", async () => {
		await renderChat();
		await input().click();
		const transfer = new DataTransfer();
		transfer.items.add(new File(["png"], "shot.png", { type: "image/png" }));
		input()
			.element()
			.dispatchEvent(
				new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: transfer }),
			);

		await expect.element(page.getByRole("button", { name: "Remove file" })).toBeInTheDocument();
	});
});

describe("the / menu", () => {
	it("lists Kilo's commands for the chat's folder and inserts the chosen one as a chip", async () => {
		const host = await renderChat();
		await input().click();
		await userEvent.keyboard("/rev");

		await page.getByText("Review the changes").click();
		await expect
			.element(page.getByLabelText("command: review", { exact: false }))
			.toBeInTheDocument();
		expect(host.server.requestsTo("GET", "/command").map((request) => request.directory)).toContain(
			"/projects/app",
		);
	});
});

describe("Enter while the agent works", () => {
	it("queues the text, and on an empty composer sends the next queued prompt now", async () => {
		const server = serverWithChat();
		await renderChat({
			server,
			pane: agentPane({ object: chatPaneObject("ses_a") }),
			chats: [chatSummary("ses_a")],
		});
		await expect.element(page.getByText("Done.")).toBeVisible();
		await vi.waitFor(() => expect(server.openStreams).toBe(1));
		server.emit("session.status", { sessionID: "ses_a", status: { type: "busy" } });
		await expect.element(page.getByTestId("kilo-composer-stop")).toBeVisible();

		await input().click();
		await userEvent.keyboard("Queued by Enter");
		await userEvent.keyboard("{Enter}");
		await expect
			.poll(() => page.getByTestId("kilo-composer-queue-toggle").element().textContent)
			.toContain("1 queued");
		expect(server.requestsTo("POST", "/session/ses_a/prompt_async")).toHaveLength(0);

		await userEvent.keyboard("{Enter}");
		await vi.waitFor(() =>
			expect(server.requestsTo("POST", "/session/ses_a/abort")).toHaveLength(1),
		);
		server.emit("session.idle", { sessionID: "ses_a" });
		const [prompt] = await promptsTo(server, "ses_a");
		expect(textOf(prompt!)).toBe("Queued by Enter");
	});
});

describe("the footer", () => {
	it("shows where a chat works and its context usage without footer metrics or costs", async () => {
		const server = serverWithChat(0.42);
		await renderChat({
			server,
			pane: agentPane({ object: chatPaneObject("ses_a") }),
			chats: [chatSummary("ses_a")],
		});

		const footer = page.getByTestId("kilo-composer-footer");
		await expect
			.element(footer.getByTestId("kilo-composer-session-mode"))
			.toHaveTextContent("Local");
		const trigger = footer.getByTestId("kilo-composer-context");
		await expect.element(trigger).toBeVisible();
		await expect
			.element(footer.getByTestId("kilo-composer-footer-tokens-in"))
			.not.toBeInTheDocument();
		await expect
			.element(footer.getByTestId("kilo-composer-footer-tokens-out"))
			.not.toBeInTheDocument();
		await expect.element(footer.getByTestId("kilo-composer-footer-cost")).not.toBeInTheDocument();
		await trigger.click();

		const popover = page.getByTestId("kilo-composer-context-popover");
		await expect.element(popover.getByRole("progressbar", { name: "Context used" })).toBeVisible();
		await expect.element(popover.getByText("Token usage")).toBeVisible();
		await expect.element(popover.getByText("1.2K", { exact: true })).toBeVisible();
		await expect.element(popover.getByText("session", { exact: true })).not.toBeInTheDocument();
		await expect.element(popover.getByText("last turn", { exact: true })).not.toBeInTheDocument();
		expect(popover.element().textContent).not.toMatch(/\$\d/);
	});

	it("sits below the composer, leaving its bottom edge uncovered", async () => {
		await renderChat({
			server: serverWithChat(0.42),
			pane: agentPane({ object: chatPaneObject("ses_a") }),
			chats: [chatSummary("ses_a")],
		});
		await expect.element(page.getByTestId("kilo-composer-session-mode")).toBeVisible();

		const composer = document.querySelector(".aui-composer-root")!.getBoundingClientRect();
		const footer = page.getByTestId("kilo-composer-footer").element().getBoundingClientRect();
		// The footer's backdrop reaches 6px (`-top-1.5`) above it: that must stay in the gap.
		expect(footer.top - composer.bottom).toBeGreaterThanOrEqual(6);
	});

	it("names a worktree chat's worktree", async () => {
		const server = new FakeKiloServer();
		server.addChat({
			id: "ses_a",
			directory: "/worktrees/fix-login",
			title: "Fix login",
			messages: [userMessage("ses_a", "msg_u1", "Hello")],
		});
		await renderChat({
			server,
			directory: "/worktrees/fix-login",
			workSession: workSession({ directory: "/worktrees/fix-login", branch: "fix-login" }),
			pane: agentPane({ object: chatPaneObject("ses_a") }),
			chats: [chatSummary("ses_a", { directory: "/worktrees/fix-login" })],
		});

		await expect
			.element(page.getByTestId("kilo-composer-session-mode"))
			.toHaveTextContent("fix-login");
	});
});

describe("a new chat's footer", () => {
	it("says where it will work before its first message, without usage yet", async () => {
		await renderChat({
			directory: "/worktrees/fix-login",
			workSession: workSession({ directory: "/worktrees/fix-login", branch: "fix-login" }),
		});

		const footer = page.getByTestId("kilo-composer-footer");
		await expect
			.element(footer.getByTestId("kilo-composer-session-mode"))
			.toHaveTextContent("fix-login");
		await expect
			.element(footer.getByRole("button", { name: "Context usage" }))
			.not.toBeInTheDocument();
	});

	it("shows the footer composer actions, such as the branch", async () => {
		await renderChat({
			plugins: [footerContributor(() => <span data-qa-id="test-branch">main</span>)],
		});

		await expect
			.element(page.getByTestId("kilo-composer-footer").getByTestId("test-branch"))
			.toHaveTextContent("main");
	});
});

describe("unavailable workspace folders", () => {
	const warning = () => page.getByTestId("kilo-composer-unavailable-folders");

	it("warns under a chat's composer and opens the workspace's settings", async () => {
		const host = await renderChat({
			server: serverWithChat(),
			pane: agentPane({ object: chatPaneObject("ses_a") }),
			chats: [chatSummary("ses_a")],
			unavailableFolderIds: ["f-lib"],
		});

		await expect.element(warning()).toHaveAccessibleName("App has unavailable folders");
		await warning().click();
		expect(host.workspaceEdited).toHaveBeenCalledWith({ workspaceId: "w-app" });
	});

	it("warns under a new chat's composer", async () => {
		await renderChat({ unavailableFolderIds: ["f-lib"] });

		await expect
			.element(
				page.getByTestId("kilo-composer-footer").getByTestId("kilo-composer-unavailable-folders"),
			)
			.toBeVisible();
	});

	it("stays out of the way while every folder is there", async () => {
		await renderChat();
		await expect.element(input()).toBeVisible();

		await expect.element(warning()).not.toBeInTheDocument();
	});

	it("says nothing for a chat outside any workspace", async () => {
		await renderChat({ workspaceId: null, unavailableFolderIds: ["f-lib"] });
		await expect.element(input()).toBeVisible();

		await expect.element(warning()).not.toBeInTheDocument();
	});
});

/** A plugin putting `view` in the composer's footer slot. */
function footerContributor(view: () => ReactNode) {
	return {
		manifest: {
			manifestVersion: 1,
			id: "test.footer",
			displayName: "Footer",
			version: "1.0.0",
			contributes: {
				extensions: {
					"kilo.chat/composer-action": [
						{ id: "branch", slot: "footer", kind: "view", title: "Branch" },
					],
				},
			},
		},
		web: {
			register(sdk) {
				sdk.extensions.implement(ComposerAction, "branch", { kind: "view", Component: view });
			},
		} satisfies PluginEntry,
	};
}
