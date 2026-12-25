import { test } from "../../fixtures/shell/theme.js";
import { themeData } from "../../testdata/theme.js";

test.describe("Theme @smoke @packaged", () => {
	test("restores the palette and native chrome after an app restart", async ({ themePage }) => {
		await themePage.verifyThemeSurvivesRestart();
	});

	// End on Light to restore the default for the worker's shared profile.
	test("syncs native appearance live when switching between Dark, System, and Light", async ({
		appShellPage,
		themePage,
	}) => {
		await appShellPage.verifyShellIsLoaded();
		await themePage.openAppearanceSettings();
		for (const source of [
			themeData.sources.dark,
			themeData.sources.system,
			themeData.sources.light,
		]) {
			await test.step(`selects ${source}`, async () => {
				await themePage.selectThemeSource(source);
				await themePage.verifyNativeThemeSource(source);
			});
		}
	});
});
