import { describe, expect, it } from "vitest";

import { createLinkedTransports } from "../transport";
import { createRendererKernel } from "./renderer-kernel";

function renderer() {
	return createRendererKernel({
		windowId: "main",
		platform: "mac",
		transport: createLinkedTransports().connectRenderer("main"),
		registrations: [],
	});
}

describe("renderer kernel: dropped files", () => {
	it("knows no local paths or source grants without a host (browser mode)", async () => {
		const kernel = renderer();
		const file = new File(["x"], "project");
		expect(kernel.pathForFile(file)).toBeNull();
		await expect(kernel.fileSourceToken(file)).resolves.toBeNull();
	});
});
