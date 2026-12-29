import {
	click,
	expectElementToBeHidden,
	expectElementToBeVisible,
	fill,
	getLocatorByRole,
	getLocatorByTestId,
} from "@anaconda/playwright-utils";
import { getPage } from "@anaconda/playwright-utils/page-utils";

import { git } from "../../utils/hermetic-git.js";
import {
	openNewSessionInNewWorkspace,
	waitForSessionStartedBySend,
} from "../chat/agent-session.js";

/** Git controls on the New Session page and the chat's composer footer. */
export class GitInitPage {
	private readonly launcher = () => getLocatorByTestId("launcher-location");
	private readonly footer = () =>
		getLocatorByTestId("kilo-agent-pane").getByTestId("kilo-composer-footer");

	async openNewSession(folderPath: string, name: string): Promise<void> {
		await openNewSessionInNewWorkspace(folderPath, name);
		await expectElementToBeHidden(this.launcher().getByTestId("launcher-isolation"), {
			message: "A folder that is not a repository offers no worktree isolation",
		});
		await expectElementToBeHidden(this.launcher().getByRole("button", { name: "Initialize Git" }), {
			message: "The New Session page should not prompt to initialize a plain folder",
		});
	}

	async startChat(): Promise<void> {
		await fill(getLocatorByRole("textbox", { name: "Message input" }), "Hello");
		await click(getLocatorByTestId("kilo-composer-send"));
		await waitForSessionStartedBySend();
		await expectElementToBeVisible(
			this.footer(),
			"The composer footer should show once the chat starts",
		);
		await expectElementToBeHidden(this.footer().getByRole("button", { name: "Initialize Git" }), {
			message: "The chat should not prompt to initialize a plain folder",
		});
		await expectElementToBeHidden(this.footer().getByTestId("git-branch-label"), {
			message: "A plain folder should not have a branch label",
		});
	}

	/** The app refreshes its Git detection when the window regains focus. */
	async initializeOutsideTheApp(folderPath: string): Promise<void> {
		git(folderPath, ["init", "-b", "main"]);
		await getPage().evaluate(() => globalThis.dispatchEvent(new Event("focus")));
		await expectElementToBeVisible(
			this.footer().getByTestId("git-branch-label"),
			"The chat should show a branch label once the repository exists",
		);
	}
}
