import { test } from "../../fixtures/office.js";

test("a fresh composer accepts an Excel file as a normal attachment @smoke @packaged", async ({
	appShellPage,
	chatComposerPage,
	officeWorkbooksPage,
	workbookPath,
}) => {
	await appShellPage.verifyShellIsLoaded();
	await chatComposerPage.openDraft();
	await chatComposerPage.dropAttachment({ path: workbookPath, name: "Budget.XLSX" });
	await officeWorkbooksPage.verifyExcelAttachment("Budget.XLSX");
});
