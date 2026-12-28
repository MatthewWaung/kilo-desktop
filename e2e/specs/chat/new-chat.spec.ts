import { test } from "../../fixtures/chat.js";

test.use({ appIsolationKey: "new-chat" });

/**
 * A new chat before its first message: the New Session page's session
 * starter, and an Agent pane added to an existing session. Asserts the layout
 * and the composer's controls; sending lives in the composer specs.
 */
test.describe("New chat", () => {
	test("the New Session page selects the default workspace and hides tool tiles @smoke", async ({
		appShellPage,
		newChatPage,
	}) => {
		await appShellPage.verifyShellIsLoaded();
		await newChatPage.openNewSessionPage({ keepWorkspace: true });
		await newChatPage.verifyHeadlineAboveStarter("在 默认 中要做什么？");
		await newChatPage.verifySelectedWorkspace("默认");
		await newChatPage.verifyLocationAboveStarter();
		await newChatPage.verifyComposerPlaceholder("输入消息");
		await newChatPage.verifyMessageInputVisible();
		await newChatPage.verifyAddAttachmentVisible();
		await newChatPage.verifySendVisible();
		await newChatPage.verifyNoToolTiles();
	});

	test("an Agent pane added to a session opens with the composer docked at the bottom @smoke", async ({
		appShellPage,
		newChatPage,
	}) => {
		await appShellPage.verifyShellIsLoaded();
		await newChatPage.openAgentPaneDraft();
		await newChatPage.verifyComposerDocked();
		await newChatPage.verifyComposerPlaceholder("输入消息");
		await newChatPage.verifyMessageInputVisible();
		await newChatPage.verifySendVisible();
	});
});
