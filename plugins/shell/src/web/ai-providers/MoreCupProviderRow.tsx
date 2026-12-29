import { useDomainObject } from "@kilo-desktop/kernel/web";
import { MORECUP_PROVIDER } from "@kilo-desktop/plugin-core/contracts";
import { Button } from "@kilo-desktop/ui/components/button";
import { ProviderIcon } from "@kilo-desktop/ui/components/provider-icon";
import { SummaryCard } from "@kilo-desktop/ui/components/summary-card";
import { uiText } from "@kilo-desktop/ui/lib/locale";

import { MORECUP_SETUP_DIALOG, Navigation } from "../../contracts";

export function MoreCupProviderRow() {
	const navigation = useDomainObject(Navigation);
	return (
		<SummaryCard.Row data-qa-id="kilo-providers-row-morecup">
			<SummaryCard.Icon>
				<ProviderIcon
					provider={MORECUP_PROVIDER.aiProviderId}
					size={18}
					fallbackLabel="MoreCup AI"
				/>
			</SummaryCard.Icon>
			<SummaryCard.Content>
				<SummaryCard.Title>MoreCup AI</SummaryCard.Title>
				<SummaryCard.Description>
					{uiText("Use GPT, Gemini and DeepSeek.", "使用 GPT、Gemini 和 DeepSeek。")}
				</SummaryCard.Description>
			</SummaryCard.Content>
			<SummaryCard.Actions>
				<Button
					type="button"
					variant="secondary"
					disabled={!navigation}
					onClick={() =>
						void navigation?.methods
							.openDialog({ dialog: MORECUP_SETUP_DIALOG })
							.catch(() => undefined)
					}
				>
					{uiText("Connect MoreCup AI", "连接 MoreCup AI")}
				</Button>
			</SummaryCard.Actions>
		</SummaryCard.Row>
	);
}
