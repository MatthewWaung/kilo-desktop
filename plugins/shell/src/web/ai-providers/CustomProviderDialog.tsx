import {
	ChevronDownIcon,
	ExternalLinkIcon,
	PlusIcon,
	RotateCcwIcon,
	Trash2Icon,
} from "lucide-react";
import { useId, useState, type FormEvent, type ReactNode } from "react";

import { Badge } from "@kilo-desktop/ui/components/badge";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "@kilo-desktop/ui/components/table";
import { Spinner } from "@kilo-desktop/ui/components/spinner";
import { Button } from "@kilo-desktop/ui/components/button";
import { ExternalLink } from "@kilo-desktop/ui/components/external-link";
import {
	Collapsible,
	CollapsibleContent,
	CollapsibleTrigger,
} from "@kilo-desktop/ui/components/collapsible";
import {
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@kilo-desktop/ui/components/dialog";
import {
	Field,
	FieldDescription,
	FieldError,
	FieldGroup,
	FieldLabel,
	FieldLegend,
	FieldSet,
} from "@kilo-desktop/ui/components/field";
import { Input } from "@kilo-desktop/ui/components/input";
import { Separator } from "@kilo-desktop/ui/components/separator";
import { Checkbox } from "@kilo-desktop/ui/components/checkbox";
import {
	Select,
	SelectContent,
	SelectGroup,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@kilo-desktop/ui/components/select";
import { KernelOs } from "@kilo-desktop/kernel";
import { useDomainObject } from "@kilo-desktop/kernel/web";
import type {
	CustomAiProvider,
	CustomAiProviderApiFormat,
} from "@kilo-desktop/plugin-core/contracts";

import { uiText } from "@kilo-desktop/ui/lib/locale";

import { ApiKeyField } from "./ApiKeyField";
import {
	emptyForm,
	findDuplicate,
	formFromCustomAiProvider,
	generateProviderID,
	getApiFormatItems,
	toCustomAiProvider,
	validateHeaders,
	type CustomProviderFormState,
	type HeaderRow,
	type ModelRow,
} from "./custom-provider";

/** Same docs deep-link as Kilo VS Code / Cursor custom provider UI. */
const CUSTOM_PROVIDER_DOCS_URL = "https://kilo.ai/docs/ai-providers#custom-provider";
const MODEL_ROW_LAYOUT =
	"grid min-w-0 grid-cols-[minmax(8rem,1fr)_5.5rem_5.5rem_4rem] items-center gap-2";
const HEADER_ROW_LAYOUT =
	"grid min-w-0 grid-cols-[minmax(8rem,1fr)_minmax(10rem,1.5fr)_4rem] items-center gap-2";

type CustomProviderFormProps = {
	/** The saved provider being edited; null adds a new one. */
	existing: CustomAiProvider | null;
	blockedIds: readonly string[];
	pending: boolean;
	error: string | null;
	/**
	 * `dialog` renders inside a `DialogContent` with its own header, scroll
	 * region, and footer; `inline` renders bare fields and actions for an
	 * expanded settings row.
	 */
	layout?: "dialog" | "inline";
	footerNotice?: ReactNode;
	onBack?: () => void;
	onCancel(): void;
	onSubmit(provider: CustomAiProvider): Promise<void>;
};

export const EMBEDDED_CUSTOM_PROVIDER_CONTENT_CLASS_NAME =
	"max-h-[min(48rem,calc(100dvh-4rem))] grid-rows-[auto_minmax(0,1fr)_auto] gap-0 overflow-hidden p-0";

function emptyModel(): ModelRow {
	return { rowID: crypto.randomUUID(), id: "", reasoning: false, supportsImages: false };
}

function emptyHeader(): HeaderRow {
	return { rowID: crypto.randomUUID(), key: "", value: "" };
}

export function CustomProviderForm({
	existing,
	blockedIds,
	pending,
	error,
	layout = "dialog",
	footerNotice,
	onBack,
	onCancel,
	onSubmit,
}: CustomProviderFormProps) {
	const os = useDomainObject(KernelOs);
	// Several inline editors can be expanded at once, so field ids must be unique per form.
	const fieldId = useId();
	const ids = {
		name: `${fieldId}-name`,
		npm: `${fieldId}-npm`,
		url: `${fieldId}-url`,
		key: `${fieldId}-key`,
		modelId: `${fieldId}-model-id`,
		headerKey: `${fieldId}-header-key`,
		headerValue: `${fieldId}-header-value`,
	};
	const inline = layout === "inline";
	const editing = existing !== null;
	const apiFormatItems = getApiFormatItems();
	const [form, setForm] = useState<CustomProviderFormState>(() =>
		existing ? formFromCustomAiProvider(existing) : emptyForm(),
	);
	const [modelDraft, setModelDraft] = useState<ModelRow>(emptyModel);
	const [modelDraftError, setModelDraftError] = useState<string | null>(null);
	const [headerDraft, setHeaderDraft] = useState<HeaderRow>(emptyHeader);
	const [headerDraftError, setHeaderDraftError] = useState<string | null>(null);
	const [localError, setLocalError] = useState<string | null>(null);
	const [apiKeyChanged, setApiKeyChanged] = useState(false);
	const [advancedOpen, setAdvancedOpen] = useState(() =>
		existing ? Object.keys(existing.headers ?? {}).length > 0 : false,
	);
	const formError = localError ?? error;
	const apiKeyRemovalPending = editing && apiKeyChanged && !form.apiKey.trim();

	const addModel = () => {
		const id = modelDraft.id.trim();
		if (!id) {
			setModelDraftError(uiText("Enter a model ID", "请输入模型 ID"));
			return;
		}
		if (form.models.some((model) => model.id === id)) {
			setModelDraftError(uiText(`Model ID "${id}" is already added`, `模型 ID「${id}」已添加`));
			return;
		}
		setForm((current) => ({
			...current,
			models: [...current.models, { ...modelDraft, id }],
		}));
		setModelDraft(emptyModel());
		setModelDraftError(null);
	};

	const addHeader = () => {
		const header = {
			...headerDraft,
			key: headerDraft.key.trim(),
			value: headerDraft.value.trim(),
		};
		const validationError = validateHeaders([...form.headers, header]);
		if (validationError) {
			setHeaderDraftError(validationError);
			return;
		}
		setForm((current) => ({
			...current,
			headers: [...current.headers, header],
		}));
		setHeaderDraft(emptyHeader());
		setHeaderDraftError(null);
	};

	const submit = (event: FormEvent) => {
		event.preventDefault();
		const aiProviderId = existing?.aiProviderId ?? generateProviderID(form.name, blockedIds);
		const pendingModel = modelDraft.id.trim() ? [{ ...modelDraft, id: modelDraft.id.trim() }] : [];
		const models = [...form.models, ...pendingModel];
		const model = findDuplicate(models.map((row) => row.id));
		if (model) {
			setModelDraftError(
				uiText(`Model ID "${model}" is already added`, `模型 ID「${model}」已添加`),
			);
			return;
		}
		const pendingHeader =
			headerDraft.key.trim() || headerDraft.value.trim()
				? [{ ...headerDraft, key: headerDraft.key.trim(), value: headerDraft.value.trim() }]
				: [];
		const headers = [...form.headers, ...pendingHeader];
		const headerError = validateHeaders(headers);
		if (headerError) {
			setAdvancedOpen(true);
			setHeaderDraftError(headerError);
			return;
		}
		const provider = toCustomAiProvider(
			{ ...form, models, headers },
			{ aiProviderId, apiKey: apiKeyChanged ? form.apiKey.trim() : undefined },
		);
		if ("error" in provider) {
			setLocalError(provider.error);
			return;
		}
		setLocalError(null);
		setHeaderDraftError(null);
		void onSubmit(provider.value);
	};

	const updateModel = (index: number, patch: Partial<ModelRow>) => {
		setForm((current) => ({
			...current,
			models: current.models.map((row, rowIndex) =>
				rowIndex === index ? { ...row, ...patch } : row,
			),
		}));
	};

	const updateAllModels = (patch: Partial<ModelRow>) => {
		setForm((current) => ({
			...current,
			models: current.models.map((row) => ({ ...row, ...patch })),
		}));
	};

	const allModelsSupportReasoning =
		form.models.length > 0 && form.models.every((model) => model.reasoning);
	const allModelsSupportImages =
		form.models.length > 0 && form.models.every((model) => model.supportsImages);

	const setupGuideLink = (
		<ExternalLink
			href={CUSTOM_PROVIDER_DOCS_URL}
			onOpen={(url) => void os?.methods.openExternal({ url }).catch(() => undefined)}
		>
			{uiText("Setup guide", "配置指南")}
			<ExternalLinkIcon className="ml-1 inline size-3" />
		</ExternalLink>
	);

	const cancelOrBack = onBack ? (
		<Button type="button" variant="secondary" disabled={pending} onClick={onBack}>
			{uiText("Back", "返回")}
		</Button>
	) : (
		<Button type="button" variant="secondary" disabled={pending} onClick={onCancel}>
			{uiText("Cancel", "取消")}
		</Button>
	);
	const submitButton = (
		<Button type="submit" disabled={pending} data-qa-id="kilo-providers-custom-save">
			{pending ? <Spinner data-icon="inline-start" aria-hidden="true" /> : null}
			{pending
				? editing
					? uiText("Saving…", "正在保存…")
					: uiText("Adding…", "正在添加…")
				: editing
					? uiText("Save changes", "保存更改")
					: uiText("Add AI Provider", "添加 AI 服务商")}
		</Button>
	);

	return (
		<form onSubmit={submit} className={inline ? "flex min-w-0 flex-col gap-5" : "contents"}>
			{inline ? null : (
				<DialogHeader className="px-4 pt-4 pr-12">
					<DialogTitle>
						{editing
							? uiText("Edit custom provider", "编辑自定义服务商")
							: uiText("Add custom AI provider", "添加自定义 AI 服务商")}
					</DialogTitle>
					<DialogDescription>
						{uiText(
							"Add an OpenAI- or Anthropic-compatible endpoint. ",
							"添加兼容 OpenAI 或 Anthropic 的接口。",
						)}
						{setupGuideLink}
					</DialogDescription>
				</DialogHeader>
			)}
			<div className={inline ? "min-w-0" : "scroll-fade-y min-h-0 overflow-y-auto px-4 py-4"}>
				<FieldGroup className="gap-5">
					<FieldGroup className="grid gap-4 sm:grid-cols-2">
						<Field>
							<FieldLabel htmlFor={ids.name}>{uiText("Provider name", "服务商名称")}</FieldLabel>
							<Input
								id={ids.name}
								value={form.name}
								onChange={(event) =>
									setForm((current) => ({ ...current, name: event.target.value }))
								}
								placeholder="Local vLLM"
								data-qa-id="kilo-providers-custom-name"
							/>
						</Field>
						<Field>
							<FieldLabel htmlFor={ids.npm}>{uiText("API format", "API 格式")}</FieldLabel>
							<Select
								items={apiFormatItems}
								value={form.apiFormat}
								onValueChange={(value) => {
									if (value == null) return;
									setForm((current) => ({
										...current,
										apiFormat: value as CustomAiProviderApiFormat,
									}));
								}}
							>
								<SelectTrigger
									id={ids.npm}
									className="w-full"
									data-qa-id="kilo-providers-custom-npm"
								>
									<SelectValue>
										{(value) => apiFormatItems.find((item) => item.value === value)?.label ?? value}
									</SelectValue>
								</SelectTrigger>
								<SelectContent>
									<SelectGroup>
										{apiFormatItems.map((item) => (
											<SelectItem key={item.value} value={item.value}>
												{item.label}
											</SelectItem>
										))}
									</SelectGroup>
								</SelectContent>
							</Select>
						</Field>
					</FieldGroup>

					<Field>
						<FieldLabel htmlFor={ids.url}>{uiText("Base URL", "接口地址")}</FieldLabel>
						<Input
							id={ids.url}
							value={form.baseURL}
							onChange={(event) =>
								setForm((current) => ({ ...current, baseURL: event.target.value }))
							}
							placeholder="https://api.example.com/v1"
							data-qa-id="kilo-providers-custom-url"
						/>
					</Field>

					<Field className="gap-2.5">
						<div className="flex items-center justify-between gap-3">
							<FieldLabel htmlFor={ids.key}>{uiText("API key", "API 密钥")}</FieldLabel>
							<Badge variant={apiKeyRemovalPending ? "destructive" : "secondary"}>
								{apiKeyRemovalPending
									? uiText("Removal pending", "待移除")
									: editing && apiKeyChanged
										? uiText("New key", "新密钥")
										: uiText("Optional", "选填")}
							</Badge>
						</div>
						<ApiKeyField
							id={ids.key}
							value={form.apiKey}
							placeholder={
								editing
									? uiText("Enter a new API key", "请输入新的 API 密钥")
									: uiText("Enter an API key", "请输入 API 密钥")
							}
							qaId="kilo-providers-custom-key"
							onChange={(value) => {
								setApiKeyChanged(value.trim().length > 0);
								setForm((current) => ({ ...current, apiKey: value }));
							}}
						/>
						<div className="flex items-center justify-between gap-3">
							<FieldDescription className="min-w-0">
								{apiKeyRemovalPending
									? uiText(
											"Any stored key will be removed when you save.",
											"保存后将移除已存储的密钥。",
										)
									: editing
										? uiText(
												"Leave blank to keep the current authentication settings.",
												"留空可保留当前认证设置。",
											)
										: uiText(
												"Only needed when the endpoint requires authentication.",
												"仅在接口需要身份验证时填写。",
											)}
							</FieldDescription>
							{editing ? (
								<Button
									type="button"
									variant="ghost"
									size="xs"
									className={
										apiKeyRemovalPending
											? "-mr-1.5 w-auto shrink-0"
											: "text-destructive hover:text-destructive -mr-1.5 w-auto shrink-0"
									}
									onClick={() => {
										setApiKeyChanged(!apiKeyRemovalPending);
										setForm((current) => ({ ...current, apiKey: "" }));
									}}
									data-qa-id="kilo-providers-custom-key-remove"
								>
									{apiKeyRemovalPending ? (
										<RotateCcwIcon data-icon="inline-start" />
									) : (
										<Trash2Icon data-icon="inline-start" />
									)}
									{apiKeyRemovalPending
										? uiText("Keep stored key", "保留已存储的密钥")
										: uiText("Remove stored key", "移除已存储的密钥")}
								</Button>
							) : null}
						</div>
					</Field>

					<Separator />

					<FieldSet className="gap-3">
						<div className="flex flex-col gap-1">
							<FieldLegend variant="label" className="mb-0">
								{uiText("Models", "模型")}
							</FieldLegend>
							<FieldDescription>
								{uiText("Add each model ID exposed by this endpoint.", "添加此接口提供的模型 ID。")}
							</FieldDescription>
						</div>
						<div className="border-border overflow-hidden rounded-lg border">
							<div className="scroll-fade-y max-h-60 overflow-y-auto">
								<Table className="table-fixed" aria-label={uiText("Models", "模型")}>
									<TableHeader>
										<TableRow>
											<TableHead scope="col">{uiText("Model ID", "模型 ID")}</TableHead>
											<TableHead scope="col" className="w-[5.5rem] text-center">
												{uiText("Reasoning", "推理")}
											</TableHead>
											<TableHead scope="col" className="w-[5.5rem] text-center">
												{uiText("Images", "图片")}
											</TableHead>
											<TableHead scope="col" className="w-16">
												<span className="sr-only">{uiText("Actions", "操作")}</span>
											</TableHead>
										</TableRow>
									</TableHeader>
									{form.models.length > 0 ? (
										<TableBody>
											<TableRow>
												<TableCell className="text-muted-foreground font-medium">
													{uiText("All models", "所有模型")}
												</TableCell>
												<TableCell className="text-center">
													<Checkbox
														checked={allModelsSupportReasoning}
														onCheckedChange={(checked) => updateAllModels({ reasoning: checked })}
														aria-label={uiText(
															"Toggle reasoning support for all models",
															"切换所有模型的推理支持",
														)}
														data-qa-id="kilo-providers-model-reasoning-all"
													/>
												</TableCell>
												<TableCell className="text-center">
													<Checkbox
														checked={allModelsSupportImages}
														onCheckedChange={(checked) =>
															updateAllModels({ supportsImages: checked })
														}
														aria-label={uiText(
															"Toggle image input support for all models",
															"切换所有模型的图片输入支持",
														)}
														data-qa-id="kilo-providers-model-images-all"
													/>
												</TableCell>
												<TableCell />
											</TableRow>
											{form.models.map((model, index) => (
												<TableRow
													key={model.rowID}
													data-qa-id={`kilo-providers-model-row-${index}`}
												>
													<TableCell className="truncate font-mono">{model.id}</TableCell>
													<TableCell className="text-center">
														<Checkbox
															checked={model.reasoning}
															onCheckedChange={(checked) =>
																updateModel(index, { reasoning: checked })
															}
															aria-label={uiText(
																`Reasoning support for ${model.id}`,
																`${model.id} 的推理支持`,
															)}
															data-qa-id={`kilo-providers-model-reasoning-${index}`}
														/>
													</TableCell>
													<TableCell className="text-center">
														<Checkbox
															checked={model.supportsImages}
															onCheckedChange={(checked) =>
																updateModel(index, { supportsImages: checked })
															}
															aria-label={uiText(
																`Image input support for ${model.id}`,
																`${model.id} 的图片输入支持`,
															)}
															data-qa-id={`kilo-providers-model-images-${index}`}
														/>
													</TableCell>
													<TableCell className="text-center">
														<Button
															type="button"
															variant="ghost"
															size="icon-xs"
															aria-label={uiText(`Remove ${model.id}`, `移除 ${model.id}`)}
															onClick={() =>
																setForm((current) => ({
																	...current,
																	models: current.models.filter(
																		(_, rowIndex) => rowIndex !== index,
																	),
																}))
															}
															data-qa-id={`kilo-providers-model-remove-${index}`}
														>
															<Trash2Icon />
														</Button>
													</TableCell>
												</TableRow>
											))}
										</TableBody>
									) : null}
								</Table>
							</div>
							<Field
								data-invalid={Boolean(modelDraftError)}
								className="border-border border-t p-2.5"
							>
								<FieldLabel htmlFor={ids.modelId} className="sr-only">
									{uiText("Model ID", "模型 ID")}
								</FieldLabel>
								<div className={MODEL_ROW_LAYOUT}>
									<Input
										id={ids.modelId}
										className="min-w-40 flex-1"
										placeholder={uiText("e.g. gpt-4.1", "例如 gpt-4.1")}
										value={modelDraft.id}
										aria-invalid={Boolean(modelDraftError) || undefined}
										onChange={(event) => {
											setModelDraft((current) => ({ ...current, id: event.target.value }));
											setModelDraftError(null);
										}}
										onKeyDown={(event) => {
											if (event.key !== "Enter") return;
											event.preventDefault();
											addModel();
										}}
										data-qa-id="kilo-providers-model-id-input"
									/>
									<div className="flex justify-center">
										<Checkbox
											checked={modelDraft.reasoning}
											onCheckedChange={(checked) =>
												setModelDraft((current) => ({ ...current, reasoning: checked }))
											}
											aria-label={uiText("Reasoning support for new model", "新模型支持推理")}
											data-qa-id="kilo-providers-model-reasoning-input"
										/>
									</div>
									<div className="flex justify-center">
										<Checkbox
											checked={modelDraft.supportsImages}
											onCheckedChange={(checked) =>
												setModelDraft((current) => ({ ...current, supportsImages: checked }))
											}
											aria-label={uiText("Image input support for new model", "新模型支持图片输入")}
											data-qa-id="kilo-providers-model-images-input"
										/>
									</div>
									<Button
										type="button"
										variant="outline"
										size="sm"
										className="w-full"
										disabled={!modelDraft.id.trim()}
										onClick={addModel}
										data-qa-id="kilo-providers-add-model"
									>
										<PlusIcon data-icon="inline-start" />
										{uiText("Add", "添加")}
									</Button>
								</div>
								{modelDraftError ? <FieldError>{modelDraftError}</FieldError> : null}
							</Field>
						</div>
					</FieldSet>

					<Collapsible open={advancedOpen} onOpenChange={setAdvancedOpen}>
						<div className="border-border overflow-hidden rounded-lg border">
							<CollapsibleTrigger
								type="button"
								className="group hover:bg-muted flex w-full items-center justify-between gap-3 px-3 py-2.5 text-left transition-colors"
								data-qa-id="kilo-providers-custom-advanced"
							>
								<div className="min-w-0">
									<p className="text-sm font-medium">{uiText("Advanced settings", "高级设置")}</p>
									<p className="text-muted-foreground text-xs">
										{uiText("Custom request headers", "自定义请求头")}
										{form.headers.length ? ` · ${form.headers.length}` : ""}
									</p>
								</div>
								<ChevronDownIcon className="text-muted-foreground size-4 transition-transform group-aria-expanded:rotate-180" />
							</CollapsibleTrigger>
							<CollapsibleContent>
								<Separator />
								<FieldSet className="gap-2 p-3">
									<FieldLegend className="sr-only">
										{uiText("Custom headers", "自定义请求头")}
									</FieldLegend>
									<FieldDescription>
										{uiText(
											"Header values are saved to your configuration. Use {env:MY_API_TOKEN} for secrets.",
											"请求头的值会保存到配置中。敏感信息请通过 {env:MY_API_TOKEN} 引用环境变量。",
										)}
									</FieldDescription>
									<div className="border-border overflow-hidden rounded-lg border">
										<div className="scroll-fade-y max-h-48 overflow-y-auto">
											<Table
												className="table-fixed"
												aria-label={uiText("Custom request headers", "自定义请求头")}
											>
												<TableHeader>
													<TableRow>
														<TableHead scope="col" className="w-[40%]">
															{uiText("Name", "名称")}
														</TableHead>
														<TableHead scope="col">{uiText("Value", "值")}</TableHead>
														<TableHead scope="col" className="w-16">
															<span className="sr-only">{uiText("Actions", "操作")}</span>
														</TableHead>
													</TableRow>
												</TableHeader>
												{form.headers.length > 0 ? (
													<TableBody>
														{form.headers.map((header, index) => (
															<TableRow key={header.rowID}>
																<TableCell
																	className="truncate font-mono text-xs"
																	title={header.key}
																>
																	{header.key}
																</TableCell>
																<TableCell
																	className="truncate font-mono text-xs"
																	title={header.value}
																>
																	{header.value}
																</TableCell>
																<TableCell className="text-center">
																	<Button
																		type="button"
																		variant="ghost"
																		size="icon-xs"
																		aria-label={uiText(
																			`Remove header ${index + 1}`,
																			`移除第 ${index + 1} 个请求头`,
																		)}
																		onClick={() =>
																			setForm((current) => ({
																				...current,
																				headers: current.headers.filter(
																					(_, rowIndex) => rowIndex !== index,
																				),
																			}))
																		}
																		data-qa-id={`kilo-providers-header-remove-${index}`}
																	>
																		<Trash2Icon />
																	</Button>
																</TableCell>
															</TableRow>
														))}
													</TableBody>
												) : null}
											</Table>
										</div>
										<Field
											data-invalid={Boolean(headerDraftError)}
											className="border-border border-t p-2.5"
										>
											<div className={HEADER_ROW_LAYOUT}>
												<Field className="gap-0">
													<FieldLabel htmlFor={ids.headerKey} className="sr-only">
														{uiText("Header name", "请求头名称")}
													</FieldLabel>
													<Input
														id={ids.headerKey}
														placeholder={uiText("e.g. Authorization", "例如 Authorization")}
														value={headerDraft.key}
														aria-invalid={Boolean(headerDraftError) || undefined}
														onChange={(event) => {
															setHeaderDraft((current) => ({
																...current,
																key: event.target.value,
															}));
															setHeaderDraftError(null);
														}}
														onKeyDown={(event) => {
															if (event.key !== "Enter") return;
															event.preventDefault();
															addHeader();
														}}
														data-qa-id="kilo-providers-header-key-input"
													/>
												</Field>
												<Field className="gap-0">
													<FieldLabel htmlFor={ids.headerValue} className="sr-only">
														{uiText("Header value", "请求头的值")}
													</FieldLabel>
													<Input
														id={ids.headerValue}
														placeholder={uiText(
															"e.g. Bearer {env:API_TOKEN}",
															"例如 Bearer {env:API_TOKEN}",
														)}
														value={headerDraft.value}
														aria-invalid={Boolean(headerDraftError) || undefined}
														onChange={(event) => {
															setHeaderDraft((current) => ({
																...current,
																value: event.target.value,
															}));
															setHeaderDraftError(null);
														}}
														onKeyDown={(event) => {
															if (event.key !== "Enter") return;
															event.preventDefault();
															addHeader();
														}}
														data-qa-id="kilo-providers-header-value-input"
													/>
												</Field>
												<Button
													type="button"
													variant="outline"
													size="sm"
													className="w-full"
													disabled={!headerDraft.key.trim() || !headerDraft.value.trim()}
													onClick={addHeader}
													data-qa-id="kilo-providers-add-header"
												>
													<PlusIcon data-icon="inline-start" />
													{uiText("Add", "添加")}
												</Button>
											</div>
											{headerDraftError ? <FieldError>{headerDraftError}</FieldError> : null}
										</Field>
									</div>
								</FieldSet>
							</CollapsibleContent>
						</div>
					</Collapsible>

					{formError ? (
						<Field data-invalid>
							<FieldError>{formError}</FieldError>
						</Field>
					) : null}
				</FieldGroup>
			</div>
			{inline ? (
				<div className="flex flex-wrap items-center justify-between gap-2">
					<p className="text-muted-foreground text-xs">
						{uiText(
							"OpenAI- or Anthropic-compatible endpoint. ",
							"兼容 OpenAI 或 Anthropic 的接口。",
						)}
						{setupGuideLink}
					</p>
					<div className="ml-auto flex gap-2">
						{cancelOrBack}
						{submitButton}
					</div>
				</div>
			) : (
				<DialogFooter className="m-0 rounded-b-xl px-4 py-3 sm:items-center">
					{footerNotice ? <div className="min-w-0 sm:mr-auto">{footerNotice}</div> : null}
					{cancelOrBack}
					{submitButton}
				</DialogFooter>
			)}
		</form>
	);
}
