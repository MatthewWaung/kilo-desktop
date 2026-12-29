import { KILO_TERMS_URL } from "@kilo-desktop/plugin-core/contracts";
import { uiText } from "@kilo-desktop/ui/lib/locale";

export function ProviderTermsNotice({ action }: { action: "connect" | "save" }) {
	return (
		<span className="text-muted-foreground text-sm">
			{action === "connect"
				? uiText("By clicking Connect, you agree to the ", "点击连接即同意 ")
				: uiText("By saving this provider, you agree to the ", "保存此服务商即同意 ")}
			<a href={KILO_TERMS_URL} target="_blank" rel="noreferrer" className="underline">
				{uiText("Kilo Terms of Service", "Kilo 服务条款")}
			</a>
			{uiText(".", "。")}
		</span>
	);
}
