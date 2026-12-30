import { test } from "../../fixtures/chat.js";

test.use({ appIsolationKey: "chat-approval" });

test.describe("Chat approval selector", () => {
	test("defaults new drafts to Auto and offers Manual @smoke", async ({
		appShellPage,
		chatComposerPage,
		chatApprovalSelectorPage,
	}) => {
		await appShellPage.verifyShellIsLoaded();
		await chatComposerPage.openDraft();
		await chatApprovalSelectorPage.verifyApprovalLabel("Auto");
		await chatApprovalSelectorPage.openApprovalSelector();
		await chatApprovalSelectorPage.verifyApprovalModeIsSelected("auto");
		await chatApprovalSelectorPage.selectManualApproval();
		await chatApprovalSelectorPage.verifyApprovalLabel("Manual");
		await chatApprovalSelectorPage.openApprovalSelector();
		await chatApprovalSelectorPage.verifyApprovalModeIsSelected("manual");
		await chatApprovalSelectorPage.closeWithEscape();
	});

	test("persists Manual for the chat without changing the next draft @smoke", async ({
		appShellPage,
		chatComposerPage,
		chatApprovalSelectorPage,
	}) => {
		try {
			await appShellPage.verifyShellIsLoaded();
			await chatComposerPage.openDraft();
			await chatApprovalSelectorPage.openApprovalSelector();
			await chatApprovalSelectorPage.selectManualApproval();
			await chatApprovalSelectorPage.verifyApprovalMenuClosed();
			await chatApprovalSelectorPage.createPersistedChat("Keep this chat on Manual approval.");
			await chatApprovalSelectorPage.verifyApprovalLabel("Manual");
			await chatApprovalSelectorPage.reloadApp();
			await chatApprovalSelectorPage.switchToPersistedChat(0);
			await chatApprovalSelectorPage.verifyApprovalLabel("Manual");

			await chatApprovalSelectorPage.switchToNewChat();
			await chatApprovalSelectorPage.verifyApprovalLabel("Auto");
		} finally {
			await chatApprovalSelectorPage.cleanupCreatedChats();
		}
	});
});
