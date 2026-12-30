import { StrictMode } from "react";
import { cleanup } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";

import {
	definePlugin,
	KernelClipboard,
	KernelError,
	KernelOs,
	type DomainObjectProvider,
	type PluginEntry,
} from "@kilo-desktop/kernel";
import { createPluginHost, type PluginHost } from "@kilo-desktop/kernel/testing/plugin-host";
import coreManifest from "@kilo-desktop/plugin-core/plugin.json";
import {
	CORE_DEFINITIONS,
	KiloAccount,
	KiloTerms,
	KILO_TERMS_VERSION,
	Models,
	modelKey,
	type AiProvider,
	type AiProviderOAuthAuthorization,
	type CustomAiProvider,
	type ModelsState,
} from "@kilo-desktop/plugin-core/contracts";

import shellManifest from "../../../plugin.json";
import { Navigation, SettingsSection, SHELL_DEFINITIONS } from "../../contracts";
import { renderShell } from "../../testing";
import { SIGNED_OUT } from "../account/test-harness";
import { AiProviderList } from "./AiProviderList";

const KILO: AiProvider = {
	id: "kilo",
	name: "Kilo Gateway",
	connected: true,
	source: "kilo",
	env: [],
	canDisconnect: false,
};

function catalog(id: string, name: string, connected: boolean): AiProvider {
	return { id, name, connected, source: "api", env: [], canDisconnect: connected };
}

const POPULAR: Record<string, string> = {
	anthropic: "Anthropic",
	deepseek: "DeepSeek",
	openai: "OpenAI",
	google: "Google",
	openrouter: "OpenRouter",
	vercel: "Vercel",
};

/** Kilo's gateway plus every popular AI provider, `connected` ones connected with a key. */
function aiProviders(connected: string[] = [], extra: AiProvider[] = []) {
	const entries = [
		KILO,
		...Object.entries(POPULAR).map(([id, name]) => catalog(id, name, connected.includes(id))),
		...extra,
	];
	return Object.fromEntries(entries.map((entry) => [entry.id, entry]));
}

const VLLM: AiProvider = {
	id: "vllm",
	name: "Local vLLM",
	connected: true,
	source: "custom",
	env: [],
	canDisconnect: true,
};

const SAVED_VLLM: CustomAiProvider = {
	aiProviderId: "vllm",
	name: "Local vLLM",
	baseUrl: "http://127.0.0.1:8000/v1",
	apiFormat: "openai-compatible",
	models: [{ modelId: "qwen", name: "Qwen" }],
};

interface FakeModelsOptions {
	readonly ready?: boolean;
	readonly aiProviders?: Record<string, AiProvider>;
	readonly saved?: Record<string, CustomAiProvider>;
}

/**
 * Stands in for kilo.core's models: AI providers the test controls and
 * mutations that change them the way kilo.core's re-read would. Each method
 * is a spy; queue a failure or a hang with `failNext` / `hangNext`.
 */
function fakeCore(options: FakeModelsOptions) {
	let models: DomainObjectProvider<typeof Models> | undefined;
	const saved: Record<string, CustomAiProvider> = { ...options.saved };
	const failures = new Map<string, Error[]>();
	const hangs = new Set<string>();
	const guard = (method: string) => {
		const failure = failures.get(method)?.shift();
		if (failure) throw failure;
		if (hangs.delete(method)) return new Promise<never>(() => undefined);
		return undefined;
	};
	const setProviders = (
		update: (current: Record<string, AiProvider>) => Record<string, AiProvider>,
	) => models!.update((state) => ({ ...state, aiProviders: update(state.aiProviders) }));

	const oauthAuthorization: { current: AiProviderOAuthAuthorization } = {
		current: {
			url: "https://chatgpt.com/oauth/authorize",
			method: "auto",
			instructions: "Complete authorization in your browser.",
		},
	};
	let completeResolver: (() => void) | undefined;
	const deferNextOAuthComplete = () => {
		let resolve!: () => void;
		const promise = new Promise<void>((res) => {
			resolve = res;
		});
		completeResolver = resolve;
		return promise;
	};
	let pendingOAuthComplete: Promise<void> | undefined;

	const methods = {
		refresh: vi.fn(async () => {
			await guard("refresh");
			models!.update((state) => ({ ...state, ready: true }));
		}),
		connectAiProvider: vi.fn(
			async ({
				aiProviderId,
			}: {
				aiProviderId: string;
				apiKey: string;
				metadata?: Record<string, string> | undefined;
			}) => {
				await guard("connectAiProvider");
				setProviders((current) => ({
					...current,
					[aiProviderId]: {
						...current[aiProviderId]!,
						connected: true,
						source: "api",
						canDisconnect: true,
					},
				}));
			},
		),
		authorizeAiProviderOAuth: vi.fn(
			async (_input: {
				aiProviderId: string;
				method: number;
				inputs?: Record<string, string> | undefined;
			}) => {
				await guard("authorizeAiProviderOAuth");
				return oauthAuthorization.current;
			},
		),
		completeAiProviderOAuth: vi.fn(
			async ({
				aiProviderId,
			}: {
				aiProviderId: string;
				method: number;
				code?: string | undefined;
			}) => {
				await guard("completeAiProviderOAuth");
				if (pendingOAuthComplete) {
					const gate = pendingOAuthComplete;
					pendingOAuthComplete = undefined;
					await gate;
				}
				setProviders((current) => ({
					...current,
					[aiProviderId]: {
						...current[aiProviderId]!,
						connected: true,
						source: "oauth",
						canDisconnect: true,
					},
				}));
			},
		),
		cancelAiProviderOAuth: vi.fn((_input: { aiProviderId: string }) => undefined),
		disconnectAiProvider: vi.fn(async ({ aiProviderId }: { aiProviderId: string }) => {
			await guard("disconnectAiProvider");
			setProviders((current) => {
				const { [aiProviderId]: removed, ...rest } = current;
				if (!removed || removed.source === "custom") return rest;
				return { ...rest, [aiProviderId]: { ...removed, connected: false, canDisconnect: false } };
			});
		}),
		saveCustomAiProvider: vi.fn(async (provider: CustomAiProvider) => {
			await guard("saveCustomAiProvider");
			saved[provider.aiProviderId] = provider;
			setProviders((current) => ({
				...current,
				[provider.aiProviderId]: { ...VLLM, id: provider.aiProviderId, name: provider.name },
			}));
			const entries = provider.models.map(({ modelId, name }) => ({
				aiProviderId: provider.aiProviderId,
				modelId,
				name,
				variants: [],
				attachments: false,
				reasoning: false,
				free: false,
				byok: false,
			}));
			models!.update((state) => ({
				...state,
				models: Object.fromEntries(entries.map((entry) => [modelKey(entry), entry])),
			}));
		}),
		customAiProvider: vi.fn(async ({ aiProviderId }: { aiProviderId: string }) => {
			await guard("customAiProvider");
			return saved[aiProviderId] ?? null;
		}),
		presentEnv: vi.fn(async ({ names }: { names: string[] }) => ({ names })),
	};

	const openExternal = vi.fn((_url: string) => true);
	const writeText = vi.fn((_text: string) => undefined);

	const initialState: ModelsState = {
		ready: options.ready ?? true,
		followingAccount: false,
		aiProviders: options.aiProviders ?? aiProviders(),
		models: {},
		defaults: {},
		preferences: { byAgent: {}, variants: {}, recent: [], favorites: [], autoFreeModels: true },
		gatewayCatalog: { details: [], fetchedAt: null },
	};
	const main: PluginEntry = definePlugin({
		register(sdk) {
			models = sdk.domainObjects.provide(Models, () => ({
				initialState,
				methods: {
					...methods,
					refreshGatewayCatalog: () => undefined,
					remember: () => undefined,
					recordRecent: () => undefined,
					setFavorite: () => undefined,
					setAutoFreeModels: () => undefined,
				},
			}));
		},
	});
	return {
		main,
		methods,
		openExternal,
		writeText,
		setOAuthAuthorization: (next: AiProviderOAuthAuthorization) => {
			oauthAuthorization.current = next;
		},
		deferOAuthComplete: () => {
			pendingOAuthComplete = deferNextOAuthComplete();
			return () => completeResolver?.();
		},
		failNext: (method: keyof typeof methods, error: Error) =>
			failures.set(method, [...(failures.get(method) ?? []), error]),
		hangNext: (method: keyof typeof methods) => hangs.add(method),
		setProviders: (next: Record<string, AiProvider>) => setProviders(() => next),
	};
}

/** Settings → AI Providers as the settings area draws it: the list below Kilo Gateway's panel. */
function AiProvidersPage() {
	return <AiProviderList hiddenAiProviderIds={["kilo"]} />;
}

function StrictAiProvidersPage() {
	return (
		<StrictMode>
			<AiProviderList hiddenAiProviderIds={["kilo"]} />
		</StrictMode>
	);
}

let host: PluginHost | undefined;

afterEach(async () => {
	await host?.dispose();
	host = undefined;
});

async function renderList(
	options: FakeModelsOptions & {
		withoutModels?: boolean;
		strict?: boolean;
		/** Queues failures or hangs before the list first renders. */
		setup?: (core: ReturnType<typeof fakeCore>) => void;
	} = {},
) {
	const core = fakeCore(options);
	options.setup?.(core);
	host = await createPluginHost(
		[
			{
				manifest: coreManifest,
				definitions: CORE_DEFINITIONS,
				...(options.withoutModels ? {} : { main: core.main }),
			},
			{
				manifest: shellManifest,
				definitions: SHELL_DEFINITIONS,
				web: definePlugin({
					register(sdk) {
						sdk.extensions.implement(SettingsSection, "ai-providers", {
							component: options.strict ? StrictAiProvidersPage : AiProvidersPage,
						});
					},
				}),
			},
		],
		{ host: { desktop: true } },
	);
	host.main.kernelSdk.domainObjects.provide(KernelOs, () => ({
		initialState: {},
		methods: {
			openExternal: ({ url }) => core.openExternal(url),
			showItemInFolder: () => {},
			showLogs: () => ({ revealed: true }),
			logFilePath: () => "/logs/main.log",
		},
	}));
	host.main.kernelSdk.domainObjects.provide(KernelClipboard, () => ({
		initialState: {},
		methods: {
			writeText: ({ text }) => core.writeText(text),
		},
	}));
	host.renderSlot(SettingsSection, {}, { select: (section) => section.component });
	return { screen: page, ...core };
}

async function openCustomDialog(screen: typeof page) {
	await screen.getByTestId("kilo-providers-add-provider").click();
	await screen.getByTestId("kilo-providers-add-custom").click();
	await expect.element(screen.getByTestId("kilo-providers-custom-dialog")).toBeVisible();
}

describe("MoreCup AI setup", () => {
	afterEach(cleanup);

	async function renderFirstRun() {
		const core = fakeCore({ ready: false, aiProviders: {} });
		const accept = vi.fn();
		const { renderer } = await renderShell([], {
			desktop: true,
			core(sdk) {
				core.main.register?.(sdk);
				const terms: DomainObjectProvider<typeof KiloTerms> = sdk.domainObjects.provide(
					KiloTerms,
					() => ({
						initialState: { version: KILO_TERMS_VERSION, accepted: false, acceptedAt: null },
						methods: {
							accept({ version }) {
								accept(version);
								terms.setState({ version, accepted: true, acceptedAt: 1 });
								sdk.context.set("termsAccepted", true);
								return terms.state;
							},
						},
					}),
				);
			},
		});
		return { core, accept, navigation: renderer.kernelSdk.domainObjects.get(Navigation)! };
	}

	it("shows the custom provider setup and validation in Simplified Chinese", async () => {
		const root = document.documentElement;
		const previous = root.lang;
		root.lang = "zh-CN";
		try {
			const { navigation } = await renderFirstRun();
			await navigation.methods.openSettings({ section: "kilo.shell/ai-providers" });
			await page.getByRole("button", { name: "添加 AI 服务商" }).click();
			const dialog = page.getByRole("dialog", { name: "添加自定义 AI 服务商" });
			await expect.element(dialog.getByLabelText("服务商名称")).toBeVisible();
			await expect.element(dialog.getByRole("link", { name: "Kilo 服务条款" })).toBeVisible();
			const apiFormat = dialog.getByRole("combobox", { name: "API 格式" });
			await expect.element(apiFormat.getByText("兼容 OpenAI", { exact: true })).toBeVisible();
			await dialog.getByRole("button", { name: "高级设置", exact: false }).click();
			await expect.element(dialog.getByLabelText("请求头名称")).toBeVisible();
			await dialog.getByRole("button", { name: "添加 AI 服务商" }).click();
			await expect.element(dialog.getByText("请输入服务商名称")).toBeVisible();
			await dialog.getByRole("button", { name: "取消" }).click();
			await expect.element(dialog).not.toBeInTheDocument();
		} finally {
			root.lang = previous;
		}
	});

	it("opens provider settings before consent and records consent when saving a valid custom provider", async () => {
		const { core, accept, navigation } = await renderFirstRun();
		await navigation.methods.openSettings({ section: "kilo.shell/ai-providers" });
		const moreCup = page.getByTestId("kilo-providers-row-morecup");
		await expect.element(moreCup.getByText("MoreCup AI", { exact: true })).toBeVisible();
		await expect.element(page.getByTestId("kilo-providers-row-kilo")).not.toBeInTheDocument();
		await moreCup.getByRole("button", { name: "Connect MoreCup AI" }).click();
		const moreCupDialog = page.getByRole("dialog", { name: "连接 MoreCup AI" });
		await expect.element(moreCupDialog).toBeVisible();
		await moreCupDialog.getByRole("button", { name: "取消" }).click();
		await expect.element(moreCupDialog).not.toBeInTheDocument();
		expect(accept).not.toHaveBeenCalled();
		await page.getByTestId("kilo-providers-add-provider").click();
		let dialog = page.getByTestId("kilo-providers-custom-dialog");
		await expect.element(dialog).toBeVisible();
		await dialog.getByRole("button", { name: "Cancel" }).click();
		await expect.element(dialog).not.toBeInTheDocument();
		expect(accept).not.toHaveBeenCalled();
		expect(core.methods.refresh).not.toHaveBeenCalled();

		await page.getByTestId("kilo-providers-add-provider").click();
		dialog = page.getByTestId("kilo-providers-custom-dialog");
		await expect.element(dialog.getByRole("link", { name: "Kilo Terms of Service" })).toBeVisible();
		await dialog.getByTestId("kilo-providers-custom-save").click();
		await expect.element(dialog.getByText("Enter a provider name")).toBeVisible();
		expect(accept).not.toHaveBeenCalled();

		await dialog.getByTestId("kilo-providers-custom-name").fill("Example AI");
		await dialog.getByTestId("kilo-providers-custom-url").fill("https://example.com/v1");
		await dialog.getByTestId("kilo-providers-model-id-input").fill("example-model");
		await dialog.getByTestId("kilo-providers-custom-save").click();
		await expect.element(page.getByTestId("kilo-providers-row-example-ai")).toBeVisible();
		await expect.element(page.getByText("AI provider added", { exact: true })).toBeVisible();
		await expect.element(page.getByText("You can select its models in chat.")).toBeVisible();
		expect(accept).toHaveBeenCalledExactlyOnceWith(KILO_TERMS_VERSION);
		expect(accept).toHaveBeenCalledBefore(core.methods.saveCustomAiProvider);
	});

	it("keeps Settings while replacing or hiding the Kilo sign-in for connected providers", async () => {
		const core = fakeCore({ aiProviders: {} });
		const signIn = vi.fn(async () => ({ signedIn: false }));
		await renderShell([], {
			desktop: true,
			core(sdk) {
				core.main.register?.(sdk);
				sdk.context.set("termsAccepted", true);
				sdk.domainObjects.provide(KiloAccount, () => ({
					initialState: SIGNED_OUT,
					methods: {
						signIn,
						reconnect: signIn,
						confirmSignIn: vi.fn(),
						cancelSignIn: vi.fn(),
						selectOrganization: vi.fn(async () => ({ switched: true })),
						cancelOrganizationSwitch: vi.fn(),
						dismissOrganizationError: vi.fn(),
						signOut: vi.fn(),
						refresh: vi.fn(),
					},
				}));
			},
			beforeRender(main) {
				main.kernelSdk.domainObjects.provide(KernelOs, () => ({
					initialState: {},
					methods: {
						openExternal: ({ url }) => core.openExternal(url),
						showItemInFolder: () => {},
						showLogs: () => ({ revealed: true }),
						logFilePath: () => "/logs/main.log",
					},
				}));
			},
		});

		const controls = page.getByRole("region", { name: "User controls" });
		const signInButton = controls.getByTestId("sidebar-kilo-login");
		const usage = controls.getByRole("button", { name: "View quota and usage" });
		const settingsButton = controls.getByRole("button", { name: "Settings" });
		await expect.element(signInButton).toBeVisible();

		core.setProviders({ vllm: VLLM });
		await expect.element(signInButton).not.toBeInTheDocument();
		await expect.element(usage).not.toBeInTheDocument();
		await expect.element(settingsButton).toBeVisible();
		await settingsButton.click();
		await page.getByTestId("settings-section-account").click();
		await expect
			.element(page.getByTestId("account-page").getByRole("button", { name: "Sign in" }))
			.toBeVisible();
		await page.getByTestId("settings-close").click();

		core.setProviders({
			vllm: VLLM,
			morecup: { ...catalog("morecup", "MoreCup AI", true), source: "custom" },
		});
		await expect.element(usage).toBeVisible();
		await expect.element(signInButton).not.toBeInTheDocument();
		const settings = settingsButton.element();
		expect(settings.getBoundingClientRect().right).toBeLessThanOrEqual(
			usage.element().getBoundingClientRect().left,
		);
		await usage.click();
		await vi.waitFor(() =>
			expect(core.openExternal).toHaveBeenCalledExactlyOnceWith(
				"https://www.morecupai.com/dashboard",
			),
		);
		expect(signIn).not.toHaveBeenCalled();

		core.setProviders({ vllm: VLLM });
		await expect.element(usage).not.toBeInTheDocument();
		await expect.element(signInButton).not.toBeInTheDocument();

		core.setProviders({});
		await expect.element(signInButton).toBeVisible();
		await expect.element(usage).not.toBeInTheDocument();
	});

	it("opens the invitation and saves the three presets only after explicit consent", async () => {
		const { core, accept, navigation } = await renderFirstRun();
		await navigation.methods.openDialog({ dialog: "kilo.shell/morecup" });
		const dialog = page.getByRole("dialog", { name: "连接 MoreCup AI" });
		await expect.element(dialog).toBeVisible();
		await expect
			.element(dialog.getByRole("link", { name: "注册或登录 MoreCup AI" }))
			.toHaveAttribute("href", "https://www.morecupai.com/login?invite=37LUV8SP5X");
		await dialog.getByLabelText("API Key").fill(" test-key ");
		expect(accept).not.toHaveBeenCalled();
		expect(core.methods.saveCustomAiProvider).not.toHaveBeenCalled();
		core.failNext("saveCustomAiProvider", new Error("Network unavailable"));
		await expect.element(dialog.getByRole("link", { name: "Kilo Terms of Service" })).toBeVisible();
		await dialog.getByRole("button", { name: "连接" }).click();
		await expect.element(dialog.getByRole("alert")).toBeVisible();
		await dialog.getByRole("button", { name: "连接" }).click();
		await expect.element(dialog).not.toBeInTheDocument();
		expect(accept).toHaveBeenCalledWith(KILO_TERMS_VERSION);
		expect(accept).toHaveBeenCalledOnce();
		expect(core.methods.saveCustomAiProvider.mock.calls.at(-1)?.[0]).toEqual({
			aiProviderId: "morecup",
			name: "MoreCup AI",
			baseUrl: "https://api.morecupai.com/v1",
			apiFormat: "openai-compatible",
			apiKey: "test-key",
			models: [
				{ modelId: "gpt-6.2-sol", name: "GPT 6.2 Sol" },
				{ modelId: "gemini-4-neon", name: "Gemini 4 Neon" },
				{ modelId: "deepseek-v4.1-flash", name: "DeepSeek V4.1 Flash" },
			],
		});
	});
});

describe("AiProviderList", () => {
	it("says provider management needs the desktop app without kilo.core's models", async () => {
		const { screen } = await renderList({ withoutModels: true });
		await expect
			.element(screen.getByTestId("kilo-providers-page"))
			.toHaveAttribute("data-state", "unavailable");
		await expect.element(screen.getByTestId("kilo-providers-unavailable")).toBeVisible();
	});

	it("asks kilo.core to read the AI providers, showing a placeholder until they arrive", async () => {
		const { screen, methods } = await renderList({
			ready: false,
			setup: (core) => core.hangNext("refresh"),
		});

		await vi.waitFor(() => expect(methods.refresh).toHaveBeenCalledOnce());
		await expect.element(screen.getByTestId("kilo-providers-loading-provider")).toBeVisible();
		await expect.element(screen.getByTestId("kilo-providers-add-provider")).toBeDisabled();
	});

	it("shows a failed read with a retry, and the list once it succeeds", async () => {
		const { screen, methods } = await renderList({
			ready: false,
			aiProviders: aiProviders(["anthropic"]),
			setup: (core) => core.failNext("refresh", new KernelError("UNAVAILABLE", "catalog offline")),
		});

		await expect
			.element(screen.getByTestId("kilo-providers-error"))
			.toMatchTextContent(/catalog offline/);
		await expect.element(screen.getByTestId("kilo-providers-add-provider")).toBeDisabled();
		await screen.getByTestId("kilo-providers-retry").click();

		await expect.element(screen.getByTestId("kilo-providers-row-anthropic")).toBeVisible();
		await expect.element(screen.getByTestId("kilo-providers-error")).not.toBeInTheDocument();
		expect(methods.refresh).toHaveBeenCalledTimes(2);
	});

	it("leaves out AI providers drawn by a panel and those a plugin manages", async () => {
		const { screen } = await renderList({
			aiProviders: aiProviders(
				["openai"],
				[{ ...VLLM, id: "local-server", name: "Local Model Server", source: "plugin" }],
			),
		});
		await expect.element(screen.getByTestId("kilo-providers-row-openai")).toBeVisible();
		await expect.element(screen.getByTestId("kilo-providers-row-kilo")).not.toBeInTheDocument();
		await expect
			.element(screen.getByTestId("kilo-providers-row-local-server"))
			.not.toBeInTheDocument();
	});

	it("keeps one dialog shell mounted across provider setup steps", async () => {
		const { screen } = await renderList();
		await screen.getByTestId("kilo-providers-add-provider").click();
		await expect.element(screen.getByTestId("kilo-providers-add-dialog")).toBeVisible();
		const dialog = document.querySelector('[data-slot="dialog-content"]');
		expect(dialog).not.toBeNull();
		const dialogWidth = dialog!.getBoundingClientRect().width;

		await screen.getByTestId("kilo-providers-add-anthropic").click();
		await expect.element(screen.getByTestId("kilo-providers-connect-dialog")).toBeVisible();
		expect(document.querySelector('[data-slot="dialog-content"]')).toBe(dialog);

		await screen.getByRole("button", { name: "Back" }).click();
		await screen.getByTestId("kilo-providers-add-custom").click();
		await expect.element(screen.getByTestId("kilo-providers-custom-dialog")).toBeVisible();
		expect(document.querySelector('[data-slot="dialog-content"]')).toBe(dialog);
		expect(document.querySelectorAll('[data-slot="dialog-content"]')).toHaveLength(1);
		expect(dialog!.getBoundingClientRect().width).toBe(dialogWidth);
	});

	it("lists the popular AI providers to add, then a custom one", async () => {
		const { screen } = await renderList({ aiProviders: aiProviders(["openai"]) });
		await expect
			.element(screen.getByTestId("kilo-providers-add-provider"))
			.toHaveTextContent("Add AI Provider");
		await screen.getByTestId("kilo-providers-add-provider").click();
		const dialog = screen.getByTestId("kilo-providers-add-dialog");
		await expect.element(dialog.getByRole("heading", { name: "Add AI Provider" })).toBeVisible();
		await expect.element(screen.getByTestId("kilo-providers-add-anthropic")).toBeVisible();
		await expect.element(screen.getByTestId("kilo-providers-add-openai")).not.toBeInTheDocument();
		await expect.element(screen.getByTestId("kilo-providers-add-kilo")).not.toBeInTheDocument();
		await expect.element(screen.getByTestId("kilo-providers-add-custom")).toBeVisible();
	});

	it("opens custom provider configuration directly when every popular provider is added", async () => {
		const { screen } = await renderList({ aiProviders: aiProviders(Object.keys(POPULAR)) });
		await screen.getByTestId("kilo-providers-add-provider").click();
		await expect
			.element(screen.getByRole("heading", { name: "Add custom AI provider" }))
			.toBeVisible();
		await expect.element(screen.getByRole("button", { name: "Back" })).not.toBeInTheDocument();
		await expect.element(screen.getByRole("button", { name: "Cancel" })).toBeVisible();
	});

	it("connects a catalog provider with an API key", async () => {
		const { screen, methods } = await renderList();
		await screen.getByTestId("kilo-providers-add-provider").click();
		await screen.getByTestId("kilo-providers-add-anthropic").click();
		await expect.element(screen.getByRole("heading", { name: "Add Anthropic" })).toBeVisible();
		await screen.getByTestId("kilo-providers-connect").click();
		await expect.element(screen.getByText("API key is required")).toBeVisible();

		await screen.getByTestId("kilo-providers-api-key").fill("sk-ant");
		await screen.getByTestId("kilo-providers-connect").click();

		await vi.waitFor(() =>
			expect(methods.connectAiProvider).toHaveBeenCalledWith(
				{ aiProviderId: "anthropic", apiKey: "sk-ant" },
				expect.anything(),
			),
		);
		await expect
			.element(screen.getByTestId("kilo-providers-connect-dialog"))
			.not.toBeInTheDocument();
		await expect
			.element(screen.getByTestId("kilo-providers-row-anthropic").getByText("API key"))
			.toBeVisible();
		await expect.element(screen.getByTestId("kilo-providers-add-provider")).toBeEnabled();
	});

	it("keeps the connect dialog open with the reason a key was refused", async () => {
		const { screen, failNext } = await renderList();
		failNext("connectAiProvider", new KernelError("BUSINESS", "That key was refused."));
		await screen.getByTestId("kilo-providers-add-provider").click();
		await screen.getByTestId("kilo-providers-add-anthropic").click();
		await screen.getByTestId("kilo-providers-api-key").fill("sk-bad");
		await screen.getByTestId("kilo-providers-connect").click();

		const dialog = screen.getByTestId("kilo-providers-connect-dialog");
		await expect.element(dialog.getByText("That key was refused.")).toBeVisible();
		await screen.getByRole("button", { name: "Back" }).click();
		await expect.element(screen.getByTestId("kilo-providers-add-dialog")).toBeVisible();
	});

	it("replaces the API key for a connected catalog provider", async () => {
		const { screen, methods } = await renderList({ aiProviders: aiProviders(["openai"]) });

		await expect
			.element(screen.getByTestId("kilo-providers-row-openai"))
			.toHaveAttribute("data-state", "summary");
		await screen.getByTestId("kilo-providers-toggle-openai").click();
		const editor = screen.getByTestId("kilo-providers-editor-openai");
		const input = editor.getByTestId("kilo-providers-edit-api-key");
		await expect.element(input).toHaveValue("");
		await expect.element(input).toHaveAttribute("type", "password");
		await screen.getByTestId("kilo-providers-edit-api-key-visibility").click();
		await expect.element(input).toHaveAttribute("type", "text");
		await input.fill("sk-new");
		await screen.getByTestId("kilo-providers-edit-save").click();

		await vi.waitFor(() =>
			expect(methods.connectAiProvider).toHaveBeenCalledWith(
				{ aiProviderId: "openai", apiKey: "sk-new" },
				expect.anything(),
			),
		);
		await expect
			.element(screen.getByTestId("kilo-providers-row-openai"))
			.toHaveAttribute("data-state", "summary");
		await expect
			.element(screen.getByTestId("kilo-providers-editor-openai"))
			.not.toBeInTheDocument();
	});

	it("keeps an API key save error inside the expanded provider editor", async () => {
		const { screen, failNext } = await renderList({ aiProviders: aiProviders(["openai"]) });
		failNext("connectAiProvider", new KernelError("BUSINESS", "credential store unavailable"));

		await screen.getByTestId("kilo-providers-row-trigger-openai").click();
		const editor = screen.getByTestId("kilo-providers-editor-openai");
		await editor.getByTestId("kilo-providers-edit-api-key").fill("sk-new");
		await editor.getByTestId("kilo-providers-edit-save").click();

		await expect.element(editor.getByText("credential store unavailable")).toBeVisible();
		await expect.element(screen.getByTestId("kilo-providers-error")).not.toBeInTheDocument();
		await expect
			.element(screen.getByTestId("kilo-providers-row-openai"))
			.toHaveAttribute("data-state", "expanded");

		await editor.getByRole("button", { name: "Cancel" }).click();
		await expect
			.element(screen.getByTestId("kilo-providers-error"))
			.toHaveTextContent("credential store unavailable");
	});

	it("does not surface an earlier provider's editor error after another provider fails", async () => {
		const { screen, failNext } = await renderList({
			aiProviders: aiProviders(["openai"], [VLLM]),
			saved: { vllm: SAVED_VLLM },
		});
		failNext("connectAiProvider", new KernelError("BUSINESS", "credential store unavailable"));
		failNext("saveCustomAiProvider", new KernelError("BUSINESS", "config write failed"));

		await screen.getByTestId("kilo-providers-toggle-openai").click();
		const apiEditor = screen.getByTestId("kilo-providers-editor-openai");
		await apiEditor.getByTestId("kilo-providers-edit-api-key").fill("sk-bad");
		await apiEditor.getByTestId("kilo-providers-edit-save").click();
		await expect.element(apiEditor.getByText("credential store unavailable")).toBeVisible();

		await screen.getByTestId("kilo-providers-toggle-vllm").click();
		const customEditor = screen.getByTestId("kilo-providers-editor-vllm");
		await customEditor.getByTestId("kilo-providers-custom-url").fill("http://127.0.0.1:9000/v1");
		await customEditor.getByTestId("kilo-providers-custom-save").click();

		await expect.element(customEditor.getByText("config write failed")).toBeVisible();
		await expect.element(screen.getByTestId("kilo-providers-error")).not.toBeInTheDocument();
	});

	it("loads saved custom models before opening the editor", async () => {
		const { screen, methods } = await renderList({
			aiProviders: aiProviders([], [VLLM]),
			saved: { vllm: SAVED_VLLM },
			strict: true,
		});
		const editor = screen.getByTestId("kilo-providers-editor-vllm");
		await vi.waitFor(() => expect(methods.customAiProvider).toHaveBeenCalled());
		await expect.element(editor).not.toBeVisible();

		await screen.getByTestId("kilo-providers-toggle-vllm").click();
		await expect
			.element(editor.getByTestId("kilo-providers-model-row-0"))
			.toHaveTextContent("qwen");
		expect(methods.customAiProvider).toHaveBeenCalledTimes(1);
	});

	it("edits a custom provider inline and collapses after saving", async () => {
		const { screen, methods } = await renderList({
			aiProviders: aiProviders([], [VLLM]),
			saved: { vllm: SAVED_VLLM },
		});

		await screen.getByTestId("kilo-providers-toggle-vllm").click();
		const editor = screen.getByTestId("kilo-providers-editor-vllm");
		await expect
			.element(editor.getByTestId("kilo-providers-custom-name"))
			.toHaveValue("Local vLLM");
		await expect
			.element(editor.getByTestId("kilo-providers-custom-url"))
			.toHaveValue("http://127.0.0.1:8000/v1");
		await expect
			.element(editor.getByTestId("kilo-providers-model-row-0"))
			.toHaveTextContent("qwen");
		await editor.getByTestId("kilo-providers-custom-url").fill("http://127.0.0.1:9000/v1");
		await editor.getByTestId("kilo-providers-custom-save").click();

		await vi.waitFor(() =>
			expect(methods.saveCustomAiProvider).toHaveBeenCalledWith(
				{
					aiProviderId: "vllm",
					name: "Local vLLM",
					baseUrl: "http://127.0.0.1:9000/v1",
					apiFormat: "openai-compatible",
					models: [{ modelId: "qwen", name: "Qwen", reasoning: false, attachments: false }],
				},
				expect.anything(),
			),
		);
		await expect
			.element(screen.getByTestId("kilo-providers-row-vllm"))
			.toHaveAttribute("data-state", "summary");

		await screen.getByTestId("kilo-providers-toggle-vllm").click();
		await expect
			.element(editor.getByTestId("kilo-providers-custom-url"))
			.toHaveValue("http://127.0.0.1:9000/v1");
	});

	it("explains a custom provider it can't read back for editing", async () => {
		const { screen } = await renderList({ aiProviders: aiProviders([], [VLLM]) });

		await screen.getByTestId("kilo-providers-toggle-vllm").click();

		await expect.element(screen.getByText("Local vLLM can't be edited here.")).toBeVisible();
		await screen.getByRole("button", { name: "Close" }).click();
		await expect
			.element(screen.getByTestId("kilo-providers-row-vllm"))
			.toHaveAttribute("data-state", "summary");
	});

	it("shows why a custom provider couldn't be read and lets the user retry", async () => {
		const { screen, methods } = await renderList({
			aiProviders: aiProviders([], [VLLM]),
			saved: { vllm: SAVED_VLLM },
			setup: (core) =>
				core.failNext("customAiProvider", new KernelError("UNAVAILABLE", "Kilo isn't running.")),
		});

		await screen.getByTestId("kilo-providers-toggle-vllm").click();

		await expect.element(screen.getByText("Kilo isn't running.")).toBeVisible();
		expect(methods.customAiProvider).toHaveBeenCalledTimes(1);

		await screen.getByTestId("kilo-providers-custom-retry").click();
		await expect
			.element(screen.getByTestId("kilo-providers-model-row-0"))
			.toHaveTextContent("qwen");
		expect(methods.customAiProvider).toHaveBeenCalledTimes(2);
	});

	it("removes a custom provider's stored key on request", async () => {
		const { screen, methods } = await renderList({
			aiProviders: aiProviders([], [VLLM]),
			saved: { vllm: { ...SAVED_VLLM, apiKey: "********" } },
		});

		await screen.getByTestId("kilo-providers-toggle-vllm").click();
		const editor = screen.getByTestId("kilo-providers-editor-vllm");
		await editor.getByTestId("kilo-providers-custom-key-remove").click();
		await expect.element(editor.getByText("Removal pending")).toBeVisible();
		await editor.getByTestId("kilo-providers-custom-save").click();

		await vi.waitFor(() =>
			expect(methods.saveCustomAiProvider.mock.calls[0]?.[0]).toMatchObject({ apiKey: "" }),
		);
	});

	it("discards unsaved custom provider edits on cancel", async () => {
		const { screen, methods } = await renderList({
			aiProviders: aiProviders([], [VLLM]),
			saved: { vllm: SAVED_VLLM },
		});

		await screen.getByTestId("kilo-providers-toggle-vllm").click();
		const editor = screen.getByTestId("kilo-providers-editor-vllm");
		await editor.getByTestId("kilo-providers-custom-name").fill("Renamed");
		await editor.getByRole("button", { name: "Cancel" }).click();
		await expect
			.element(screen.getByTestId("kilo-providers-row-vllm"))
			.toHaveAttribute("data-state", "summary");

		await screen.getByTestId("kilo-providers-toggle-vllm").click();
		await expect
			.element(
				screen.getByTestId("kilo-providers-editor-vllm").getByTestId("kilo-providers-custom-name"),
			)
			.toHaveValue("Local vLLM");
		expect(methods.saveCustomAiProvider).not.toHaveBeenCalled();
		expect(methods.customAiProvider).toHaveBeenCalledTimes(1);
	});

	it("saves a custom provider after validation", async () => {
		const { screen, methods } = await renderList();
		await openCustomDialog(screen);
		await screen.getByTestId("kilo-providers-custom-save").click();
		await expect.element(screen.getByText("Enter a provider name")).toBeVisible();

		await screen.getByTestId("kilo-providers-custom-name").fill("Local vLLM");
		await screen.getByTestId("kilo-providers-custom-url").fill("http://127.0.0.1:8000/v1");
		await screen.getByTestId("kilo-providers-custom-key").fill("sk-local");
		await screen.getByTestId("kilo-providers-model-id-input").fill("qwen");
		await screen.getByTestId("kilo-providers-custom-save").click();

		await vi.waitFor(() =>
			expect(methods.saveCustomAiProvider).toHaveBeenCalledWith(
				{
					aiProviderId: "local-vllm",
					name: "Local vLLM",
					baseUrl: "http://127.0.0.1:8000/v1",
					apiFormat: "openai-compatible",
					apiKey: "sk-local",
					models: [{ modelId: "qwen", name: "qwen", reasoning: false, attachments: false }],
				},
				expect.anything(),
			),
		);
		await expect
			.element(screen.getByTestId("kilo-providers-custom-dialog"))
			.not.toBeInTheDocument();
		await expect.element(screen.getByTestId("kilo-providers-row-local-vllm")).toBeVisible();
	});

	it("saves the API format, reasoning, image support and headers chosen", async () => {
		const { screen, methods } = await renderList();
		await openCustomDialog(screen);
		await screen.getByTestId("kilo-providers-custom-name").fill("Claude Proxy");
		await screen.getByTestId("kilo-providers-custom-url").fill("https://proxy.example.com/v1");
		await screen.getByTestId("kilo-providers-custom-npm").click();
		await screen.getByRole("option", { name: "Anthropic Messages" }).click();
		await screen.getByTestId("kilo-providers-model-id-input").fill("claude");
		await screen.getByTestId("kilo-providers-model-reasoning-input").click();
		await screen.getByTestId("kilo-providers-add-model").click();
		await screen.getByTestId("kilo-providers-model-images-all").click();
		await screen.getByTestId("kilo-providers-custom-advanced").click();
		await screen.getByTestId("kilo-providers-header-key-input").fill("X-Team");
		await screen.getByTestId("kilo-providers-header-value-input").fill("desktop");
		await screen.getByTestId("kilo-providers-add-header").click();
		await screen.getByTestId("kilo-providers-custom-save").click();

		await vi.waitFor(() =>
			expect(methods.saveCustomAiProvider.mock.calls[0]?.[0]).toEqual({
				aiProviderId: "claude-proxy",
				name: "Claude Proxy",
				baseUrl: "https://proxy.example.com/v1",
				apiFormat: "anthropic-messages",
				headers: { "X-Team": "desktop" },
				models: [{ modelId: "claude", name: "claude", reasoning: true, attachments: true }],
			}),
		);
	});

	it("generates a unique provider id when the provider name is already in use", async () => {
		const { screen, methods } = await renderList();
		await openCustomDialog(screen);
		await screen.getByTestId("kilo-providers-custom-name").fill("Anthropic");
		await screen.getByTestId("kilo-providers-custom-url").fill("https://example.com/v1");
		await screen.getByTestId("kilo-providers-model-id-input").fill("model");
		await screen.getByTestId("kilo-providers-custom-save").click();

		await vi.waitFor(() =>
			expect(methods.saveCustomAiProvider.mock.calls[0]?.[0]).toMatchObject({
				aiProviderId: "anthropic-2",
			}),
		);
	});

	it("rejects a half-filled custom header row", async () => {
		const { screen, methods } = await renderList();
		await openCustomDialog(screen);
		await screen.getByTestId("kilo-providers-custom-name").fill("Local vLLM");
		await screen.getByTestId("kilo-providers-custom-url").fill("http://127.0.0.1:8000/v1");
		await screen.getByTestId("kilo-providers-model-id-input").fill("qwen");
		await screen.getByTestId("kilo-providers-custom-advanced").click();
		await screen.getByTestId("kilo-providers-header-key-input").fill("Authorization");
		await screen.getByTestId("kilo-providers-custom-save").click();
		await expect.element(screen.getByText("Header name and value are both required")).toBeVisible();
		expect(methods.saveCustomAiProvider).not.toHaveBeenCalled();
	});

	it("rejects a duplicated model id from the add row", async () => {
		const { screen } = await renderList();
		await openCustomDialog(screen);
		await screen.getByTestId("kilo-providers-model-id-input").fill("duplicate");
		await screen.getByTestId("kilo-providers-add-model").click();
		await expect.element(screen.getByTestId("kilo-providers-model-row-0")).toBeVisible();
		await screen.getByTestId("kilo-providers-model-id-input").fill("duplicate");
		await screen.getByTestId("kilo-providers-add-model").click();
		await expect
			.element(screen.getByTestId("kilo-providers-model-id-input"))
			.toHaveAttribute("aria-invalid", "true");
		await expect.element(screen.getByText('Model ID "duplicate" is already added')).toBeVisible();
	});

	it("confirms before removing a custom provider definition", async () => {
		const { screen, methods } = await renderList({ aiProviders: aiProviders([], [VLLM]) });
		await expect
			.element(screen.getByTestId("kilo-providers-row-vllm").getByText("Custom"))
			.toBeVisible();
		await screen.getByTestId("kilo-providers-delete-vllm").click();
		await expect.element(screen.getByTestId("kilo-providers-remove-dialog")).toBeVisible();
		await expect
			.element(screen.getByTestId("kilo-providers-remove-confirm"))
			.toHaveTextContent("Delete AI provider");
		expect(methods.disconnectAiProvider).not.toHaveBeenCalled();

		await screen.getByTestId("kilo-providers-remove-confirm").click();
		await vi.waitFor(() =>
			expect(methods.disconnectAiProvider).toHaveBeenCalledWith(
				{ aiProviderId: "vllm" },
				expect.anything(),
			),
		);
		await expect.element(screen.getByTestId("kilo-providers-row-vllm")).not.toBeInTheDocument();
	});

	it("includes environment-sourced credentials in the list, with their variables on request", async () => {
		const { screen, methods } = await renderList({
			aiProviders: aiProviders(
				["anthropic"],
				[
					{
						id: "amazon-bedrock",
						name: "Amazon Bedrock",
						connected: true,
						source: "env",
						env: ["AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY", "AWS_REGION"],
						canDisconnect: false,
					},
				],
			),
		});
		const row = screen.getByTestId("kilo-providers-row-amazon-bedrock");
		await expect.element(row.getByText("Environment Variables")).toBeVisible();
		await expect
			.element(screen.getByTestId("kilo-providers-row-anthropic").getByText("API key"))
			.toBeVisible();
		await expect
			.element(screen.getByTestId("kilo-providers-delete-amazon-bedrock"))
			.not.toBeInTheDocument();
		await expect.element(row).toHaveAttribute("data-state", "summary");
		expect(methods.presentEnv).not.toHaveBeenCalled();

		await screen.getByTestId("kilo-providers-toggle-amazon-bedrock").click();
		await expect.element(row).toHaveAttribute("data-state", "expanded");
		await expect.element(screen.getByText("AWS_ACCESS_KEY_ID")).toBeVisible();
		await expect.element(screen.getByText("AWS_REGION")).toBeVisible();
		await screen.getByTestId("kilo-providers-row-trigger-amazon-bedrock").click();
		await expect.element(row).toHaveAttribute("data-state", "summary");
	});

	it("does not treat autoloaded credentials as a stored API key", async () => {
		const { screen, methods } = await renderList({
			aiProviders: aiProviders(
				[],
				[
					{
						id: "amazon-bedrock",
						name: "Amazon Bedrock",
						connected: true,
						source: "config",
						env: ["AWS_ACCESS_KEY_ID", "AWS_PROFILE"],
						canDisconnect: false,
					},
				],
			),
		});
		methods.presentEnv.mockResolvedValue({ names: ["AWS_PROFILE"] });
		await expect
			.element(
				screen.getByTestId("kilo-providers-row-amazon-bedrock").getByText("System credentials"),
			)
			.toBeVisible();
		await screen.getByTestId("kilo-providers-toggle-amazon-bedrock").click();
		await expect
			.element(
				screen.getByText(
					"Amazon Bedrock is connected using credentials already available on this machine, not a stored API key.",
				),
			)
			.toBeVisible();
		await expect.element(screen.getByText("AWS_PROFILE")).toBeVisible();
		await expect.element(screen.getByText("AWS_ACCESS_KEY_ID")).not.toBeInTheDocument();
	});

	it("disables provider actions while a change is pending", async () => {
		const { screen, hangNext } = await renderList({
			aiProviders: aiProviders(["openai", "anthropic"]),
		});
		hangNext("disconnectAiProvider");
		await screen.getByRole("button", { name: "Delete OpenAI" }).click();
		await expect.element(screen.getByTestId("kilo-providers-delete-anthropic")).toBeDisabled();
		await expect.element(screen.getByTestId("kilo-providers-add-provider")).toBeDisabled();
	});

	it("clears an earlier error when a later provider action succeeds", async () => {
		const { screen, failNext, methods } = await renderList({
			aiProviders: aiProviders(["openai", "anthropic"]),
		});
		failNext("disconnectAiProvider", new KernelError("BUSINESS", "credential store unavailable"));
		await screen.getByTestId("kilo-providers-delete-openai").click();
		await expect
			.element(screen.getByTestId("kilo-providers-error"))
			.toHaveTextContent("credential store unavailable");

		await screen.getByTestId("kilo-providers-delete-anthropic").click();
		await vi.waitFor(() => expect(methods.disconnectAiProvider).toHaveBeenCalledTimes(2));
		await expect.element(screen.getByTestId("kilo-providers-error")).not.toBeInTheDocument();
		await expect
			.element(screen.getByTestId("kilo-providers-row-anthropic"))
			.not.toBeInTheDocument();
	});

	it("follows AI providers kilo.core reads later", async () => {
		const { screen, setProviders } = await renderList();
		await expect.element(screen.getByTestId("kilo-providers-inventory")).not.toBeInTheDocument();

		setProviders(aiProviders(["deepseek"]));

		await expect.element(screen.getByTestId("kilo-providers-row-deepseek")).toBeVisible();
	});

	it("shows recommended providers above a searchable list of all other catalog providers", async () => {
		const { screen, methods } = await renderList({
			aiProviders: aiProviders(
				[],
				[
					{
						...catalog("groq", "Groq", false),
						description: "Ultra-fast inference",
					},
					{
						...catalog("mistral", "Mistral AI", false),
						description: "European frontier models",
					},
				],
			),
		});

		await screen.getByTestId("kilo-providers-add-provider").click();
		await expect.element(screen.getByTestId("kilo-providers-add-recommended")).toBeVisible();
		await expect.element(screen.getByTestId("kilo-providers-add-all")).toBeVisible();
		await expect.element(screen.getByTestId("kilo-providers-add-groq")).toBeVisible();
		await expect.element(screen.getByTestId("kilo-providers-add-mistral")).toBeVisible();

		await screen.getByTestId("kilo-providers-add-search").fill("mistral");
		await expect
			.element(screen.getByTestId("kilo-providers-add-recommended"))
			.not.toBeInTheDocument();
		await expect.element(screen.getByTestId("kilo-providers-add-mistral")).toBeVisible();
		await expect.element(screen.getByTestId("kilo-providers-add-groq")).not.toBeInTheDocument();

		await screen.getByTestId("kilo-providers-add-mistral").click();
		await expect.element(screen.getByRole("heading", { name: "Add Mistral AI" })).toBeVisible();
		await screen.getByTestId("kilo-providers-api-key").fill("sk-mistral");
		await screen.getByTestId("kilo-providers-connect").click();

		await vi.waitFor(() =>
			expect(methods.connectAiProvider).toHaveBeenCalledWith(
				{ aiProviderId: "mistral", apiKey: "sk-mistral" },
				expect.anything(),
			),
		);
		await expect.element(screen.getByTestId("kilo-providers-row-mistral")).toBeVisible();
	});

	it("re-enables Add AI Provider after adding and removing a provider under StrictMode", async () => {
		const { screen } = await renderList({ strict: true });

		await screen.getByTestId("kilo-providers-add-provider").click();
		await screen.getByTestId("kilo-providers-add-anthropic").click();
		await screen.getByTestId("kilo-providers-api-key").fill("sk-ant");
		await screen.getByTestId("kilo-providers-connect").click();

		await expect.element(screen.getByTestId("kilo-providers-row-anthropic")).toBeVisible();
		await expect.element(screen.getByTestId("kilo-providers-add-provider")).toBeEnabled();

		await screen.getByTestId("kilo-providers-delete-anthropic").click();
		await expect
			.element(screen.getByTestId("kilo-providers-row-anthropic"))
			.not.toBeInTheDocument();
		await expect.element(screen.getByTestId("kilo-providers-add-provider")).toBeEnabled();
	});

	it("lets the user pick between OAuth methods and API key when a provider offers custom auth options", async () => {
		const openaiWithAuth: AiProvider = {
			...catalog("openai", "OpenAI", false),
			authMethods: [
				{ type: "oauth", label: "ChatGPT Pro/Plus (browser)" },
				{ type: "oauth", label: "ChatGPT Pro/Plus (headless)" },
				{ type: "api", label: "Manually enter API Key" },
			],
		};
		const { screen, methods, openExternal, writeText, setOAuthAuthorization, deferOAuthComplete } =
			await renderList({
				strict: true,
				aiProviders: {
					...aiProviders(),
					openai: openaiWithAuth,
				},
			});

		await screen.getByTestId("kilo-providers-add-provider").click();
		await screen.getByTestId("kilo-providers-add-openai").click();

		await expect.element(screen.getByTestId("kilo-providers-auth-methods")).toBeVisible();
		await expect
			.element(screen.getByTestId("kilo-providers-auth-method-0"))
			.toHaveTextContent("ChatGPT Pro/Plus (browser)");
		await expect
			.element(screen.getByTestId("kilo-providers-auth-method-1"))
			.toHaveTextContent("ChatGPT Pro/Plus (headless)");
		await expect
			.element(screen.getByTestId("kilo-providers-auth-method-2"))
			.toHaveTextContent("Manually enter API Key");

		// Headless OAuth displays confirmation code and allows copying before completion
		setOAuthAuthorization({
			url: "https://auth.openai.com/codex/device",
			method: "auto",
			instructions: "Enter code: ABCD-1234",
		});
		const finishOAuth = deferOAuthComplete();
		await screen.getByTestId("kilo-providers-auth-method-1").click();

		await expect
			.element(screen.getByTestId("kilo-providers-oauth-device-code"))
			.toHaveTextContent("ABCD-1234");
		await vi.waitFor(() =>
			expect(openExternal).toHaveBeenCalledWith("https://auth.openai.com/codex/device"),
		);

		await screen.getByTestId("kilo-providers-oauth-copy-code").click();
		await vi.waitFor(() => expect(writeText).toHaveBeenCalledWith("ABCD-1234"));

		finishOAuth();
		await vi.waitFor(() =>
			expect(methods.completeAiProviderOAuth).toHaveBeenCalledWith(
				{ aiProviderId: "openai", method: 1 },
				expect.anything(),
			),
		);
		await expect
			.element(screen.getByTestId("kilo-providers-connect-dialog"))
			.not.toBeInTheDocument();
		await expect
			.element(screen.getByTestId("kilo-providers-row-openai").getByText("ChatGPT"))
			.toBeVisible();
		await expect.element(screen.getByTestId("kilo-providers-delete-openai")).toBeVisible();
	});

	it("collects prompt metadata when connecting a provider with API key prompts", async () => {
		const azureProvider: AiProvider = {
			...catalog("azure", "Azure", false),
			authMethods: [
				{
					type: "api",
					label: "API key",
					prompts: [
						{
							type: "select",
							key: "endpointType",
							message: "Endpoint type",
							options: [
								{ label: "Resource name", value: "resourceName" },
								{ label: "Base URL", value: "baseURL" },
							],
						},
						{
							type: "text",
							key: "resourceName",
							message: "Resource name",
							when: { key: "endpointType", op: "eq", value: "resourceName" },
						},
						{
							type: "text",
							key: "baseURL",
							message: "Endpoint URL",
							when: { key: "endpointType", op: "eq", value: "baseURL" },
						},
					],
				},
			],
		};
		const { screen, methods } = await renderList({
			aiProviders: aiProviders([], [azureProvider]),
		});

		await screen.getByTestId("kilo-providers-add-provider").click();
		await screen.getByTestId("kilo-providers-add-azure").click();
		await screen.getByTestId("kilo-providers-api-key").fill("sk-azure");
		await screen.getByTestId("kilo-providers-prompt-resourceName").fill("my-models");
		await screen.getByTestId("kilo-providers-connect").click();

		await vi.waitFor(() =>
			expect(methods.connectAiProvider).toHaveBeenCalledWith(
				{
					aiProviderId: "azure",
					apiKey: "sk-azure",
					metadata: { endpointType: "resourceName", resourceName: "my-models" },
				},
				expect.anything(),
			),
		);
		// Metadata-bearing API providers do not expose the bare key-only inline editor.
		await expect.element(screen.getByTestId("kilo-providers-row-azure")).toBeVisible();
		await expect.element(screen.getByTestId("kilo-providers-toggle-azure")).not.toBeInTheDocument();
		await expect.element(screen.getByTestId("kilo-providers-delete-azure")).toBeVisible();
	});

	it("clears stale API connect errors when returning to the login method selector", async () => {
		const bedrockProvider: AiProvider = {
			...catalog("amazon-bedrock", "Amazon Bedrock", false),
		};
		const { screen, failNext } = await renderList({
			aiProviders: aiProviders([], [bedrockProvider]),
		});
		failNext("connectAiProvider", new KernelError("BUSINESS", "Invalid Bedrock API key."));

		await screen.getByTestId("kilo-providers-add-provider").click();
		await screen.getByTestId("kilo-providers-add-amazon-bedrock").click();
		await screen.getByTestId("kilo-providers-auth-method-1").click();
		await screen.getByTestId("kilo-providers-api-key").fill("bad-key");
		await screen.getByTestId("kilo-providers-connect").click();

		const dialog = screen.getByTestId("kilo-providers-connect-dialog");
		await expect.element(dialog.getByText("Invalid Bedrock API key.")).toBeVisible();
		await screen.getByRole("button", { name: "Back" }).click();
		await expect.element(screen.getByTestId("kilo-providers-auth-methods")).toBeVisible();
		await screen.getByTestId("kilo-providers-auth-method-0").click();
		await expect.element(dialog.getByText("Invalid Bedrock API key.")).not.toBeInTheDocument();
	});

	it("ignores late OAuth authorization resolution after the dialog closes", async () => {
		let resolveAuthorize!: (auth: AiProviderOAuthAuthorization) => void;
		const openaiWithAuth: AiProvider = {
			...catalog("openai", "OpenAI", false),
			authMethods: [
				{ type: "oauth", label: "ChatGPT Pro/Plus (browser)" },
				{ type: "api", label: "Manually enter API Key" },
			],
		};
		const { screen, methods, openExternal } = await renderList({
			aiProviders: {
				...aiProviders(),
				openai: openaiWithAuth,
			},
		});
		methods.authorizeAiProviderOAuth.mockImplementationOnce(
			() =>
				new Promise<AiProviderOAuthAuthorization>((resolve) => {
					resolveAuthorize = resolve;
				}),
		);

		await screen.getByTestId("kilo-providers-add-provider").click();
		await screen.getByTestId("kilo-providers-add-openai").click();
		await screen.getByTestId("kilo-providers-auth-method-0").click();
		await expect.element(screen.getByTestId("kilo-providers-oauth-authorizing")).toBeVisible();

		await screen.getByRole("button", { name: "Close" }).click();
		await expect
			.element(screen.getByTestId("kilo-providers-connect-dialog"))
			.not.toBeInTheDocument();

		resolveAuthorize({
			url: "https://chatgpt.com/oauth/authorize",
			method: "auto",
			instructions: "Complete authorization in your browser.",
		});
		await Promise.resolve();
		await Promise.resolve();
		expect(openExternal).not.toHaveBeenCalled();
		expect(methods.completeAiProviderOAuth).not.toHaveBeenCalled();
	});

	it("virtualizes the all-providers catalog list when many providers are available", async () => {
		const many = Array.from({ length: 80 }, (_, index) =>
			catalog(`extra-${String(index).padStart(3, "0")}`, `Extra Provider ${index}`, false),
		);
		const { screen } = await renderList({
			aiProviders: aiProviders([], many),
		});

		await screen.getByTestId("kilo-providers-add-provider").click();
		const list = screen.getByTestId("kilo-providers-add-all");
		await expect.element(list).toBeVisible();
		await expect.element(screen.getByTestId("kilo-providers-add-extra-000")).toBeVisible();

		const renderedButtons = list.element().querySelectorAll("button").length;
		expect(renderedButtons).toBeGreaterThan(0);
		expect(renderedButtons).toBeLessThan(many.length);

		await screen.getByTestId("kilo-providers-add-search").fill("Extra Provider 79");
		await expect.element(screen.getByTestId("kilo-providers-add-extra-079")).toBeVisible();
	});
});
