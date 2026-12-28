import { test } from "../../fixtures/notebook.js";
import { SIGNED_OUT_LAUNCH_ENV } from "../../testdata/account.js";

// Its own worker app, launched signed out. A worker option can't be set inside
// a describe group, so the signed-out spec lives in its own file.
test.use({ appLaunchEnv: SIGNED_OUT_LAUNCH_ENV });

test.describe("Notebook signed out @smoke @packaged", () => {
	test("does not offer the Open notebook command to a signed-out user", async ({
		appShellPage,
		notebookPage,
	}) => {
		await appShellPage.verifyShellIsLoaded();
		await notebookPage.openLauncher();
		await notebookPage.verifyNotebookNeedsSignIn();
	});
});
