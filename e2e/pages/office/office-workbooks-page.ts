import {
	expectElementToBeVisible,
	getLocatorByRole,
	getLocatorByTestId,
} from "@anaconda/playwright-utils";

export class OfficeWorkbooksPage {
	async verifyExcelAttachment(name: string): Promise<void> {
		const label = name.replace(/\.(xlsx?)$/i, " .$1");
		const format = name.slice(name.lastIndexOf(".") + 1).toUpperCase();
		const attachment = getLocatorByTestId("chat-attachment-tile").and(
			getLocatorByRole("button", { name: `${format} ${label}`, exact: true }),
		);
		await expectElementToBeVisible(
			attachment,
			"The shared composer should show the Excel type and workbook filename",
		);
	}
}
