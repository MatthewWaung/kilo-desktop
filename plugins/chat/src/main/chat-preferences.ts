import { mainHost, type PluginSdk } from "@kilo-desktop/kernel";

import {
	ChatPreferences,
	DEFAULT_FIXED_AGENT,
	fixedAgentSchema,
	type FixedAgent,
} from "../contracts";

export function activateChatPreferences(sdk: PluginSdk): void {
	const store = mainHost(sdk).storage.kv<{ fixedAgent: FixedAgent }>({
		namespace: "chat-preferences",
		defaults: { fixedAgent: DEFAULT_FIXED_AGENT },
	});
	sdk.domainObjects.provide(ChatPreferences, (ctx) => {
		const fixedAgent = fixedAgentSchema.safeParse(store.get("fixedAgent"));
		return {
			initialState: { fixedAgent: fixedAgent.success ? fixedAgent.data : DEFAULT_FIXED_AGENT },
			methods: {
				setFixedAgent: ({ fixedAgent }) => {
					store.set({ fixedAgent });
					ctx.setState({ fixedAgent });
				},
			},
		};
	});
}
