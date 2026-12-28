import { useId, useState } from "react";

import type { DomainObjectHandle } from "@kilo-desktop/kernel";
import { useDomainObject } from "@kilo-desktop/kernel/web";
import {
	connectedMoreCupModels,
	KILO_TERMS_URL,
	Models,
	MORECUP_PROVIDER,
} from "@kilo-desktop/plugin-core/contracts";
import { Button } from "@kilo-desktop/ui/components/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@kilo-desktop/ui/components/dialog";
import { Field, FieldLabel } from "@kilo-desktop/ui/components/field";

import type { DialogProps } from "../../contracts";
import { useTermsAcceptance } from "../account/use-terms-acceptance";
import { ApiKeyField } from "./ApiKeyField";

const INVITATION_URL = "https://www.morecupai.com/login?invite=37LUV8SP5X";

async function saveProvider(models: DomainObjectHandle<typeof Models>, apiKey: string) {
	await models.methods.saveCustomAiProvider({ ...MORECUP_PROVIDER, apiKey });
	if (!connectedMoreCupModels(models.getState()).length) await models.methods.refresh(undefined);
	return connectedMoreCupModels(models.getState()).length > 0;
}

export function MoreCupDialog({ close }: DialogProps) {
	const models = useDomainObject(Models);
	const terms = useTermsAcceptance();
	const inputId = useId();
	const [key, setKey] = useState("");
	const [status, setStatus] = useState<"idle" | "saving" | "error">("idle");
	const saving = status === "saving";
	const apiKey = key.trim();

	const connect = async () => {
		if (!models || !apiKey || saving) return;
		setStatus("saving");
		if (terms.pending && !(await terms.accept())) {
			setStatus("idle");
			return;
		}
		const connected = await saveProvider(models, apiKey).catch(() => false);
		if (connected) close();
		else setStatus("error");
	};

	return (
		<Dialog open onOpenChange={(open) => !open && !saving && close()}>
			<DialogContent showCloseButton={!saving}>
				<DialogHeader>
					<DialogTitle>连接 MoreCup AI</DialogTitle>
					<DialogDescription>只需配置一次，之后就能直接选择模型开始聊天。</DialogDescription>
				</DialogHeader>
				<form
					className="flex flex-col gap-4"
					onSubmit={(event) => {
						event.preventDefault();
						void connect();
					}}
				>
					<ol className="list-decimal space-y-2 pl-5 text-sm">
						<li>
							<a
								className="font-medium underline underline-offset-4"
								href={INVITATION_URL}
								target="_blank"
								rel="noreferrer"
							>
								注册或登录 MoreCup AI
							</a>
						</li>
						<li>在网站左侧打开「API Key 管理」，创建并复制密钥。</li>
					</ol>
					<Field>
						<FieldLabel htmlFor={inputId}>API Key</FieldLabel>
						<ApiKeyField
							id={inputId}
							qaId="morecup-api-key"
							value={key}
							onChange={setKey}
							placeholder="粘贴刚才复制的密钥"
							disabled={saving}
						/>
					</Field>
					{terms.pending && (
						<p className="text-muted-foreground text-sm">
							首次使用请阅读{" "}
							<a href={KILO_TERMS_URL} target="_blank" rel="noreferrer" className="underline">
								Kilo 服务条款
							</a>
							。
						</p>
					)}
					{(status === "error" || terms.error) && (
						<p role="alert" className="text-destructive text-sm">
							{terms.error
								? "无法保存条款确认记录，请重试。"
								: "无法连接 MoreCup AI，请检查网络和密钥后重试。"}
						</p>
					)}
					<DialogFooter>
						<Button type="button" variant="outline" disabled={saving} onClick={close}>
							取消
						</Button>
						<Button type="submit" disabled={!apiKey || saving || !models}>
							{saving ? "正在连接…" : terms.pending ? "同意条款并连接" : "连接"}
						</Button>
					</DialogFooter>
				</form>
			</DialogContent>
		</Dialog>
	);
}
