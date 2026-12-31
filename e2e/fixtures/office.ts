import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { OfficeWorkbooksPage } from "../pages/office/office-workbooks-page.js";
import { test as chatTest } from "./chat.js";

export const test = chatTest.extend<{
	officeWorkbooksPage: OfficeWorkbooksPage;
	workbookPath: string;
}>({
	// oxlint-disable-next-line no-empty-pattern -- Playwright requires `{}` destructuring
	workbookPath: async ({}, use) => {
		const folder = await mkdtemp(join(tmpdir(), "kilo-office-smoke-"));
		try {
			const path = join(folder, "Budget.XLSX");
			await writeFile(path, Uint8Array.of(0x50, 0x4b, 3, 4, 0));
			await use(path);
		} finally {
			await rm(folder, { recursive: true, force: true });
		}
	},
	appIsolationKey: "office",
	// oxlint-disable-next-line no-empty-pattern -- Playwright requires `{}` destructuring
	officeWorkbooksPage: async ({}, use) => {
		await use(new OfficeWorkbooksPage());
	},
});
