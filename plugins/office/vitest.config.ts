import react from "@vitejs/plugin-react";
import { playwright } from "@vitest/browser-playwright";
import { defineConfig } from "vitest/config";

import { createCoverageConfig } from "../../vitest.coverage.shared.mjs";

export default defineConfig({
	cacheDir: ".vitest/cache",
	test: {
		coverage: {
			...createCoverageConfig(),
			include: ["src/main/**"],
		},
		projects: [
			{
				test: { name: "unit", include: ["src/**/*.test.ts"], environment: "node" },
			},
			{
				plugins: [react({ compiler: true, exclude: [/\/node_modules\//, /\/\.vitest\//] })],
				resolve: { dedupe: ["react", "react-dom", "@tanstack/react-query"] },
				test: {
					name: "browser",
					include: ["src/web/**/*.browser.test.tsx"],
					browser: {
						enabled: true,
						headless: true,
						provider: playwright(),
						screenshotDirectory: ".vitest/screenshots",
						locators: { testIdAttribute: "data-qa-id" },
						instances: [{ browser: "chromium" }],
					},
				},
			},
		],
	},
});
