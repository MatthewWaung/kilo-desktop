import { describe, expect, it } from "vitest";

import {
	fallbackTotalsFromMessages,
	formatCompactCount,
	lastAssistantTokens,
	parseSessionModelUsage,
	resolveServerSessionId,
	toComposerUsageView,
	type SessionModelUsage,
	type ThreadUsageMessage,
} from "./session-model-usage";

const usage: SessionModelUsage = {
	sessionIDs: ["ses-1"],
	totals: {
		steps: 3,
		cost: 0.0125,
		tokens: {
			input: 12_400,
			output: 3_200,
			reasoning: 0,
			cache: { read: 0, write: 0 },
		},
	},
	models: [
		{
			providerID: "anthropic",
			modelID: "claude-sonnet",
			steps: 2,
			cost: 0.01,
			tokens: {
				input: 10_000,
				output: 2_000,
				reasoning: 0,
				cache: { read: 0, write: 0 },
			},
		},
		{
			providerID: "kilo",
			modelID: "moonshotai/kimi-k2.7-code-20260612",
			steps: 1,
			cost: 0.0025,
			tokens: {
				input: 2_400,
				output: 1_200,
				reasoning: 0,
				cache: { read: 0, write: 0 },
			},
		},
	],
};

describe("session-model-usage mapper", () => {
	it("formats compact counts", () => {
		expect(formatCompactCount(0)).toBe("0");
		expect(formatCompactCount(999)).toBe("999");
		expect(formatCompactCount(1_200)).toBe("1.2K");
		expect(formatCompactCount(1_000_000)).toBe("1.0M");
	});

	it("keeps model names and input/output counts in the composer view", () => {
		const view = toComposerUsageView({
			usage,
			fallback: { input: 0, output: 0 },
			contextWindow: undefined,
			catalog: [
				{
					id: "anthropic/claude-sonnet",
					name: "Anthropic: Claude Sonnet (50% off)",
					providerID: "anthropic",
					modelID: "claude-sonnet",
				},
			],
		});
		expect(view.modelUsage).toEqual([
			{
				id: "anthropic/claude-sonnet",
				model: "Claude Sonnet",
				inputTokens: 10_000,
				outputTokens: 2_000,
			},
			{
				id: "kilo/moonshotai/kimi-k2.7-code-20260612",
				model: "kimi-k2.7-code",
				inputTokens: 2_400,
				outputTokens: 1_200,
			},
		]);
	});

	it("uses last-assistant occupancy for the ring, not billed totals", () => {
		const messages: ThreadUsageMessage[] = [
			{
				role: "user",
				content: [{ type: "text" }],
			},
			{
				role: "assistant",
				metadata: { steps: [{ usage: { inputTokens: 8_000, outputTokens: 500 } }] },
			},
			{
				role: "assistant",
				parts: [
					{
						type: "data",
						name: "opencode-step-finish",
						data: {
							tokens: { input: 1_200, output: 300, reasoning: 100, cache: { read: 50, write: 0 } },
						},
					},
				],
			},
		];
		expect(lastAssistantTokens(messages)).toEqual({
			input: 1_200,
			output: 300,
			reasoning: 100,
			cache: { read: 50, write: 0 },
		});
		expect(fallbackTotalsFromMessages(messages)).toEqual({
			input: 9_200,
			output: 800,
			reasoning: 100,
			cache: { read: 50, write: 0 },
		});
	});

	it("reads OpenCode metadata.custom tokens", () => {
		const messages: ThreadUsageMessage[] = [
			{
				role: "assistant",
				metadata: {
					custom: {
						tokens: { input: 37_700, output: 200, reasoning: 0, cache: { read: 0, write: 0 } },
					},
				},
			},
			{
				role: "assistant",
				metadata: {
					custom: {
						tokens: { input: 60_700, output: 232, reasoning: 0, cache: { read: 0, write: 0 } },
					},
				},
			},
		];
		expect(lastAssistantTokens(messages)).toEqual({
			input: 60_700,
			output: 232,
			reasoning: 0,
			cache: { read: 0, write: 0 },
		});

		const lastTokens = lastAssistantTokens(messages);
		const view = toComposerUsageView({
			usage,
			fallback: { input: 0, output: 0 },
			...(lastTokens === undefined ? {} : { tokens: lastTokens }),
			contextWindow: 500_000,
			catalog: undefined,
		});
		expect(view.context).toEqual({
			used: 60_932,
			total: 500_000,
		});
		expect(view.tokenUsage).toEqual({
			input: 12_400,
			output: 3_200,
			reasoning: 0,
			cacheRead: 0,
			cacheWrite: 0,
		});
	});

	it("builds the composer view from API totals and occupancy", () => {
		const view = toComposerUsageView({
			usage: {
				...usage,
				totals: {
					...usage.totals,
					tokens: {
						input: 12_400,
						output: 3_200,
						reasoning: 800,
						cache: { read: 5_000, write: 400 },
					},
				},
			},
			fallback: { input: 1, output: 2 },
			tokens: {
				input: 10_000,
				output: 2_000,
				reasoning: 3_000,
				cache: { read: 4_000, write: 1_200 },
			},
			contextWindow: 200_000,
			catalog: [
				{
					id: "anthropic/claude-sonnet",
					name: "Claude Sonnet",
					providerID: "anthropic",
					modelID: "claude-sonnet",
				},
			],
		});
		expect(view.context).toEqual({
			used: 20_200,
			total: 200_000,
		});
		expect(view.tokenUsage).toEqual({
			input: 12_400,
			output: 3_200,
			reasoning: 800,
			cacheRead: 5_000,
			cacheWrite: 400,
		});
	});

	it("falls back to message tokens when the API payload is missing", () => {
		const view = toComposerUsageView({
			usage: undefined,
			fallback: { input: 1_200, output: 800 },
			contextWindow: undefined,
			catalog: undefined,
		});
		expect(view.context).toEqual({ used: 0, total: 0 });
		expect(view.tokenUsage).toEqual({
			input: 1_200,
			output: 800,
			reasoning: 0,
			cacheRead: 0,
			cacheWrite: 0,
		});
		expect(view.modelUsage).toEqual([]);
	});

	it("parses a session model-usage payload and rejects junk", () => {
		expect(
			parseSessionModelUsage({ totals: { cost: 1, tokens: { input: 2, output: 3 } } }),
		).toEqual({
			sessionIDs: [],
			totals: {
				steps: 0,
				cost: 1,
				tokens: { input: 2, output: 3, reasoning: 0, cache: { read: 0, write: 0 } },
			},
			models: [],
		});
		expect(parseSessionModelUsage(null)).toBeUndefined();
		expect(parseSessionModelUsage({ models: [] })).toBeUndefined();
	});
});

describe("resolveServerSessionId", () => {
	it("prefers the runtime extras session id", () => {
		expect(
			resolveServerSessionId({
				sessionId: "ses_abc",
				remoteId: "ses_other",
				threadId: "__LOCALID_x",
			}),
		).toBe("ses_abc");
	});

	it("falls back to the remote id once initialization swaps it in", () => {
		expect(resolveServerSessionId({ remoteId: "ses_remote", threadId: "__LOCALID_x" })).toBe(
			"ses_remote",
		);
	});

	it("refuses the optimistic local placeholder before the remote id resolves", () => {
		expect(resolveServerSessionId({ threadId: "__LOCALID_mcuBplO" })).toBeUndefined();
	});

	it("refuses every placeholder-like id regardless of which source carries it", () => {
		expect(
			resolveServerSessionId({ sessionId: "__LOCALID_a", remoteId: "__LOCALID_b" }),
		).toBeUndefined();
	});

	it("refuses ids that merely start with the ses substring", () => {
		expect(
			resolveServerSessionId({ remoteId: "session-1", threadId: "session-1" }),
		).toBeUndefined();
	});
});
