import { test } from "../../fixtures/shell/ai-providers.js";

test.describe("AI Providers settings", () => {
	test("opens AI Providers with the MoreCup AI setup entry above the AI providers kilo.core lists @smoke", async ({
		appShellPage,
		aiProvidersPage,
	}) => {
		await appShellPage.verifyShellIsLoaded();
		await appShellPage.openSettings();
		await aiProvidersPage.openFromSettings();
		await aiProvidersPage.verifyMoreCupSetup();
		await aiProvidersPage.verifyProvidersListed();
		await appShellPage.leaveSettings();
		await appShellPage.verifyShellIsLoaded();
	});
});
