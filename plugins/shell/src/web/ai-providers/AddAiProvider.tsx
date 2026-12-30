import { useExtensions } from "@kilo-desktop/kernel/web";
import { toast } from "@kilo-desktop/ui/components/sonner";
import { uiText } from "@kilo-desktop/ui/lib/locale";

import { AiProviderPanel, type DialogProps } from "../../contracts";
import { AddProviderDialog } from "./AddProviderDialog";
import { groupAiProviders } from "./ai-provider-rows";
import { useAiProviders, type AiProvidersModel } from "./use-ai-providers";

export function AddAiProvider({
	providers,
	hiddenAiProviderIds,
	close,
}: {
	readonly providers: AiProvidersModel;
	readonly hiddenAiProviderIds: readonly string[];
	readonly close: () => void;
}) {
	const { popular, other } = groupAiProviders(providers.aiProviders, new Set(hiddenAiProviderIds));
	// Mutation failures remain in the form so the user can retry without re-entering anything.
	const submit = async (work: Promise<void>, onSuccess?: () => void) => {
		await work.then(
			() => {
				close();
				onSuccess?.();
			},
			() => undefined,
		);
	};

	return (
		<AddProviderDialog
			open
			recommended={popular}
			other={other}
			blockedIds={Object.keys(providers.aiProviders)}
			pending={providers.pending}
			termsPending={providers.termsPending}
			connectError={providers.connectError}
			saveError={providers.saveError}
			onOpenChange={(open) => {
				if (!open) close();
			}}
			onResetConnect={providers.resetConnect}
			onResetSave={providers.resetSave}
			onConnect={(provider, apiKey, metadata) =>
				submit(providers.connect(provider.id, apiKey, metadata))
			}
			onAuthorizeOAuth={(provider, method, inputs) =>
				providers.authorizeOAuth(provider.id, method, inputs)
			}
			onCompleteOAuth={(provider, method, code) =>
				providers.completeOAuth(provider.id, method, code)
			}
			onCancelOAuth={(provider) => providers.cancelOAuth(provider.id)}
			onOpenExternal={providers.openExternal}
			onCopyText={providers.copyText}
			onSaveCustom={(input) =>
				submit(providers.saveCustom(input), () => {
					toast.success(uiText("AI provider added", "已添加 AI 服务商"), {
						description: uiText(
							"You can select its models in chat.",
							"现在可以在聊天中选择它的模型。",
						),
					});
				})
			}
		/>
	);
}

export function AddAiProviderDialog({ close }: DialogProps) {
	const providers = useAiProviders();
	const panels = useExtensions(AiProviderPanel);
	return (
		<AddAiProvider
			providers={providers}
			hiddenAiProviderIds={panels.map(({ metadata }) => metadata.aiProviderId)}
			close={close}
		/>
	);
}
