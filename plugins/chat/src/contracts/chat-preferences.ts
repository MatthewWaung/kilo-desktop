import { defineDomainObject, method } from "@kilo-desktop/kernel";
import { z } from "zod";

export const fixedAgentSchema = z.enum(["code", "ask", "plan", "debug"]).nullable();
export type FixedAgent = z.output<typeof fixedAgentSchema>;
export const DEFAULT_FIXED_AGENT: FixedAgent = "code";

export const ChatPreferences = defineDomainObject({
	id: "kilo.chat/preferences",
	home: "main",
	description: "The fixed chat mode, or whether the composer lets users switch modes.",
	state: z.object({ fixedAgent: fixedAgentSchema }),
	methods: {
		setFixedAgent: method(z.object({ fixedAgent: fixedAgentSchema }), z.undefined()),
	},
});
