import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { page } from "vitest/browser";

import { ComposerContext, type ComposerTokenUsage } from "./composer-context";

const tokens: ComposerTokenUsage = {
	input: 0,
	output: 0,
	reasoning: 0,
	cacheRead: 0,
	cacheWrite: 0,
};

function renderUsage(used: number, total: number) {
	const { baseElement } = render(
		<ComposerContext
			usage={{ used, total }}
			tokens={tokens}
			modelUsage={[
				{ id: "provider/sonnet", model: "Claude Sonnet", inputTokens: 10_000, outputTokens: 2_000 },
			]}
		/>,
	);
	return page.elementLocator(baseElement);
}

afterEach(() => cleanup());

describe("ComposerContext", () => {
	it("shows the share of the context window in use without opening the popover", async () => {
		const trigger = renderUsage(68_000, 200_000).getByRole("button", { name: "Context usage" });
		await expect.element(trigger.getByText("34%", { exact: true })).toBeVisible();
	});

	it("shows no share while the context window is unknown", async () => {
		await expect
			.element(renderUsage(68_000, 0).getByTestId("kilo-composer-context-percent"))
			.not.toBeInTheDocument();
	});

	it("shows Unknown for the context limit in the popover when the window is unknown", async () => {
		const root = renderUsage(68_000, 0);
		await root.getByRole("button", { name: "Context usage" }).click();
		const popover = root.getByTestId("kilo-composer-context-popover");
		await expect.element(popover.getByText("68.0K / Unknown")).toBeVisible();
		await expect.element(popover.getByText("0%")).not.toBeInTheDocument();
	});

	it("keeps model names and token counts without cost shares", async () => {
		const root = renderUsage(68_000, 200_000);
		await root.getByRole("button", { name: "Context usage" }).click();
		const popover = root.getByTestId("kilo-composer-context-popover");
		await expect.element(popover.getByText("68.0K / 200.0K")).toBeVisible();
		await expect.element(popover.getByText("34%")).toBeVisible();
		await expect.element(popover.getByText("Claude Sonnet")).toBeVisible();
		await expect.element(popover.getByText("10.0k in · 2.0k out")).toBeVisible();
		await expect.element(popover.getByRole("meter")).not.toBeInTheDocument();
	});
});
