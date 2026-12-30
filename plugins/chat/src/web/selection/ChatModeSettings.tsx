import { useDomainObject, useDomainObjectState } from "@kilo-desktop/kernel/web";
import {
	Select,
	SelectContent,
	SelectGroup,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@kilo-desktop/ui/components/select";
import { SettingsPageHeader } from "@kilo-desktop/ui/components/settings-page-header";
import { toast } from "@kilo-desktop/ui/components/sonner";
import { SUMMARY_CARD_SURFACE, SummaryCard } from "@kilo-desktop/ui/components/summary-card";
import { uiText } from "@kilo-desktop/ui/lib/locale";

import { ChatPreferences, DEFAULT_FIXED_AGENT, type FixedAgent } from "../../contracts";

export function ChatModeSettings() {
	const preferences = useDomainObject(ChatPreferences);
	const fixedAgent = useDomainObjectState(ChatPreferences, (state) => state.fixedAgent);
	const title = uiText("Chat mode", "聊天模式");
	const options = [
		{ value: "code", label: uiText("Fixed: Code", "固定为编程") },
		{ value: "ask", label: uiText("Fixed: Ask", "固定为问答") },
		{ value: "plan", label: uiText("Fixed: Plan", "固定为规划") },
		{ value: "debug", label: uiText("Fixed: Debug", "固定为调试") },
		{ value: "switch", label: uiText("Switch in composer", "在输入框切换") },
	] satisfies { value: NonNullable<FixedAgent> | "switch"; label: string }[];

	return (
		<div className="flex min-w-0 flex-col gap-6">
			<SettingsPageHeader />
			<section className={SUMMARY_CARD_SURFACE}>
				<SummaryCard.Row>
					<SummaryCard.Content>
						<SummaryCard.Title>
							<label htmlFor="chat-mode-setting">{title}</label>
						</SummaryCard.Title>
						<SummaryCard.Description>
							{uiText(
								"Fix a mode to hide the picker and turn off Shift+Tab switching. This applies to future messages, not chat history.",
								"固定模式后，输入框会隐藏模式选择器，Shift+Tab 也不再切换模式。设置只影响之后发送的消息，不改聊天记录。",
							)}
						</SummaryCard.Description>
					</SummaryCard.Content>
					<SummaryCard.Actions>
						<Select<NonNullable<FixedAgent> | "switch">
							value={fixedAgent === null ? "switch" : (fixedAgent ?? DEFAULT_FIXED_AGENT)}
							items={options}
							disabled={!preferences}
							onValueChange={(value) => {
								if (!value || !preferences) return;
								void preferences.methods
									.setFixedAgent({ fixedAgent: value === "switch" ? null : value })
									.catch(() => {
										toast.error(uiText("Could not save chat mode", "无法保存聊天模式"));
									});
							}}
						>
							<SelectTrigger
								id="chat-mode-setting"
								data-qa-id="chat-mode-setting"
								variant="secondary"
							>
								<SelectValue />
							</SelectTrigger>
							<SelectContent>
								<SelectGroup>
									{options.map(({ value, label }) => (
										<SelectItem key={value} value={value} data-qa-id={`chat-mode-setting-${value}`}>
											{label}
										</SelectItem>
									))}
								</SelectGroup>
							</SelectContent>
						</Select>
					</SummaryCard.Actions>
				</SummaryCard.Row>
			</section>
		</div>
	);
}
