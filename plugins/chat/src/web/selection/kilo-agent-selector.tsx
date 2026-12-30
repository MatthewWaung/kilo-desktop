import { uiText } from "@kilo-desktop/ui/lib/locale";
import type {
	ComposerActionImplementation,
	ComposerActionMenu,
	ComposerActionStateProps,
} from "../../contracts";
import { useChatAgentSelection } from "./ChatAgentSelectionContext";
import { findCatalogAgent, OPTIMISTIC_AGENT_CATALOG } from "./agent-catalog";

const agentNames: Readonly<Record<string, string>> = {
	code: "编程",
	plan: "规划",
	ask: "问答",
	debug: "调试",
};

function agentLabel(agent: { name: string; displayName: string }) {
	return uiText(agent.displayName, agentNames[agent.name] ?? agent.displayName);
}

/** The agent picker's menu: the agents Kilo offers, with their colours. */
function AgentMenu({ children }: ComposerActionStateProps<ComposerActionMenu>) {
	const { agent, setAgent, catalog, isFixed, isCatalogPending, isCatalogError } =
		useChatAgentSelection();
	if (isFixed) return null;
	const displayCatalog = catalog ?? (isCatalogPending ? OPTIMISTIC_AGENT_CATALOG : undefined);
	const agents = displayCatalog?.agents ?? [];
	const selected = findCatalogAgent(displayCatalog, agent);
	return children({
		label: selected ? (
			agentLabel(selected)
		) : (
			<span className="text-muted-foreground">{uiText("Select agent", "选择助手")}</span>
		),
		...(selected ? { icon: selected.icon } : {}),
		...(selected?.color ? { color: selected.color } : {}),
		ariaLabel: uiText("Select agent", "选择助手"),
		busy: isCatalogPending,
		disabled: isCatalogError || agents.length === 0,
		...(agent === undefined ? {} : { value: agent }),
		items: agents.map((entry) => ({
			id: entry.name,
			label: agentLabel(entry),
			icon: entry.icon,
			...(entry.color ? { color: entry.color } : {}),
		})),
		select: setAgent,
	});
}

/** kilo.chat's agent picker, through its own `composer-action` point. */
export const agentAction: ComposerActionImplementation = { kind: "menu", Menu: AgentMenu };
