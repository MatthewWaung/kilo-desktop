import { test } from "../../fixtures/git.js";

test.use({ appIsolationKey: "git-init" });

test.describe("Git init", () => {
	test("shows chat Git controls only for a repository @smoke @packaged", async ({
		appShellPage,
		gitInitPage,
		plainWorkspace,
	}) => {
		await appShellPage.verifyShellIsLoaded();
		await gitInitPage.openNewSession(plainWorkspace.path, plainWorkspace.name);
		await gitInitPage.startChat();
		await gitInitPage.initializeOutsideTheApp(plainWorkspace.path);
	});
});
