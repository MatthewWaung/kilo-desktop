import { ArrowUpRightIcon, LogInIcon, LogOutIcon } from "lucide-react";

import { uiText } from "@kilo-desktop/ui/lib/locale";
import { Button, buttonVariants } from "@kilo-desktop/ui/components/button";
import { ButtonSkeleton } from "@kilo-desktop/ui/components/button-skeleton";
import { ExternalLink } from "@kilo-desktop/ui/components/external-link";
import { ProviderIcon } from "@kilo-desktop/ui/components/provider-icon";
import {
	SettingsSection,
	useSettingsTarget,
} from "@kilo-desktop/ui/components/settings-page-header";
import { SkeletonText } from "@kilo-desktop/ui/components/skeleton";
import { SUMMARY_CARD_SURFACE, SummaryCard } from "@kilo-desktop/ui/components/summary-card";
import { cn } from "@kilo-desktop/ui/lib/utils";

import { KILO_PROFILE_URL, resolveOrganizationAccess } from "../kilo-account";
import { useKiloAccount } from "../use-kilo-account";
import { KiloGatewayAccountLoadingState, KiloGatewayAccountPanel } from "./KiloGatewayAccountPanel";

/**
 * The Kilo panel in Settings → Account, contributed to
 * `kilo.shell/account-panel`: an identity card (Kilo sign-in status, Dashboard,
 * Sign in/out) followed by a separate Billing & team card once signed in. State
 * comes from kilo.core's account domain object.
 */
export function KiloAccountPanel() {
	const auth = useKiloAccount();
	const showDeviceAuth = auth.deviceSignIn.status !== "idle";
	const connected = auth.signedIn === true;
	const signedIn = connected && Boolean(auth.profile);
	const profileFailed = connected && !auth.profile && Boolean(auth.profileError);
	const initialLoading = auth.isLoading && !showDeviceAuth && !auth.profile;
	const showInlineRecovery = showDeviceAuth || profileFailed;
	const showAccountDetails = signedIn || showInlineRecovery;
	const email = auth.profile?.profile.email;
	const orgAccess = resolveOrganizationAccess(auth.profile);

	const target = useSettingsTarget("kilo.shell/kilo-account");
	if (initialLoading) return <KiloRowLoading connected={connected} />;

	return (
		<div
			{...target}
			className="flex min-w-0 flex-col gap-6"
			data-qa-id="account-kilo-row"
			data-state={showAccountDetails ? "expanded" : "summary"}
		>
			<div className={SUMMARY_CARD_SURFACE}>
				<SummaryCard.Row>
					<SummaryCard.Icon>
						<ProviderIcon provider="kilo" variant="color" size={18} fallbackLabel="Kilo" />
					</SummaryCard.Icon>
					<SummaryCard.Content>
						<SummaryCard.Title data-qa-id="account-kilo-title">Kilo</SummaryCard.Title>
						<SummaryCard.Description
							{...(signedIn && email
								? { "data-qa-id": "account-kilo-email" }
								: { "data-qa-id": "account-kilo-status" })}
						>
							{kiloDescription({
								unavailableMessage: auth.connectionUnavailable
									? auth.unavailableMessage
									: undefined,
								showDeviceAuth,
								signedIn,
								profileFailed,
								expired: auth.signInExpired,
								email,
								orgAccessStatus: orgAccess.status,
							})}
						</SummaryCard.Description>
					</SummaryCard.Content>
					<SummaryCard.Actions className="gap-2" data-qa-id="account-kilo-actions">
						{signedIn ? (
							<ExternalLink
								href={KILO_PROFILE_URL}
								onOpen={auth.openExternal}
								className={cn(
									buttonVariants({ variant: "ghost" }),
									"text-muted-foreground hover:text-foreground",
								)}
								data-qa-id="kilo-account-dashboard"
							>
								{uiText("Dashboard", "控制台")}
								<ArrowUpRightIcon data-icon="inline-end" />
							</ExternalLink>
						) : null}
						{/* Sign-out stays available whenever credentials exist, even when
						    the profile fetch failed — otherwise that state is unrecoverable
						    from this page. */}
						{auth.signedIn === true || auth.signInExpired ? (
							<Button
								type="button"
								variant="secondary"
								onClick={auth.signOut}
								data-qa-id="account-kilo-sign-out"
							>
								<LogOutIcon data-icon="inline-start" />
								{uiText("Sign out", "退出登录")}
							</Button>
						) : null}
						{!signedIn &&
						!profileFailed &&
						!showDeviceAuth &&
						!auth.signOutError &&
						!auth.signInExpired ? (
							auth.legacyAccount ? (
								<Button
									type="button"
									variant="secondary"
									disabled={auth.connectionUnavailable}
									onClick={() => auth.reconnect()}
									data-qa-id="account-kilo-reconnect"
								>
									<LogInIcon data-icon="inline-start" />
									{uiText("Reconnect", "重新连接")}
								</Button>
							) : (
								<Button
									type="button"
									variant="secondary"
									disabled={auth.connectionUnavailable}
									onClick={() => auth.signIn()}
									data-qa-id="account-kilo-sign-in"
								>
									<LogInIcon data-icon="inline-start" />
									{uiText("Sign in", "登录")}
								</Button>
							)
						) : null}
					</SummaryCard.Actions>
				</SummaryCard.Row>

				{auth.signOutError ? (
					<div
						data-qa-id="account-kilo-signout-error"
						role="alert"
						className="border-border-subtle flex items-center justify-between gap-2 border-t px-4 py-2.5 text-sm"
					>
						<span data-qa-id="account-kilo-signout-message">{auth.signOutError}</span>
						<Button
							type="button"
							variant="secondary"
							onClick={auth.signOut}
							data-qa-id="account-kilo-signout-retry"
						>
							Retry
						</Button>
					</div>
				) : null}

				{showInlineRecovery ? (
					<div className="border-border-subtle border-t">
						<KiloGatewayAccountPanel showSignOut={false} />
					</div>
				) : null}
			</div>

			{signedIn && !showInlineRecovery ? (
				<SettingsSection
					title={uiText("Billing & team", "账单和团队")}
					headingId="account-billing-heading"
				>
					<div className={SUMMARY_CARD_SURFACE}>
						<KiloGatewayAccountPanel showSignOut={false} />
					</div>
				</SettingsSection>
			) : null}
		</div>
	);
}

function kiloDescription(input: {
	unavailableMessage: string | undefined;
	showDeviceAuth: boolean;
	signedIn: boolean;
	profileFailed: boolean;
	expired: boolean;
	email: string | undefined;
	orgAccessStatus: "ready" | "needs_authorization" | "blocked" | "context_unavailable";
}): string {
	if (input.unavailableMessage) return input.unavailableMessage;
	if (input.showDeviceAuth)
		return uiText("Finish connecting your Kilo account.", "请完成 Kilo 账户连接。");
	if (input.profileFailed)
		return uiText(
			"Your account is connected, but its profile could not be loaded.",
			"账户已连接，但无法加载个人资料。",
		);
	if (input.signedIn) {
		const base = `Signed in as ${input.email ?? "your Kilo account"}`;
		if (input.orgAccessStatus === "needs_authorization") {
			return `${base} · Organization authorization required`;
		}
		if (input.orgAccessStatus === "blocked") {
			return `${base} · Organization access blocked`;
		}
		return base;
	}
	if (input.expired)
		return uiText(
			"Your sign-in has expired or was revoked. Sign out, then sign in again.",
			"登录已过期或被撤销，请退出后重新登录。",
		);
	return uiText("Not signed in.", "未登录。");
}

/**
 * Mirrors `KiloAccountPanel` while auth loads. Once credentials are known to
 * exist, the account details panel is reserved too, so a slow profile fetch
 * doesn't pop ~200px of balance/actions in under the row.
 */
function KiloRowLoading({ connected }: { connected: boolean }) {
	return (
		<div
			className="flex min-w-0 flex-col gap-6"
			data-qa-id="account-kilo-row"
			data-state="loading"
			aria-busy="true"
		>
			<div className={SUMMARY_CARD_SURFACE}>
				<SummaryCard.Row>
					<SummaryCard.Icon>
						<ProviderIcon provider="kilo" variant="color" size={18} fallbackLabel="Kilo" />
					</SummaryCard.Icon>
					<SummaryCard.Content>
						<SummaryCard.Title data-qa-id="account-kilo-title">Kilo</SummaryCard.Title>
						<SummaryCard.Description>
							<SkeletonText className="w-40" />
						</SummaryCard.Description>
					</SummaryCard.Content>
					<SummaryCard.Actions className="gap-2">
						{connected ? (
							<ButtonSkeleton>
								{uiText("Dashboard", "控制台")}
								<ArrowUpRightIcon data-icon="inline-end" />
							</ButtonSkeleton>
						) : null}
						<AccountActionSkeleton signedIn={connected} />
					</SummaryCard.Actions>
				</SummaryCard.Row>
			</div>
			{connected ? (
				<SettingsSection
					title={uiText("Billing & team", "账单和团队")}
					headingId="account-billing-heading"
				>
					<div className={SUMMARY_CARD_SURFACE}>
						<KiloGatewayAccountLoadingState showSignOut={false} />
					</div>
				</SettingsSection>
			) : null}
		</div>
	);
}

/** Sized to the Sign in / Sign out button the loaded row will show. */
function AccountActionSkeleton({ signedIn }: { signedIn: boolean }) {
	return signedIn ? (
		<ButtonSkeleton>
			<LogOutIcon data-icon="inline-start" />
			{uiText("Sign out", "退出登录")}
		</ButtonSkeleton>
	) : (
		<ButtonSkeleton>
			<LogInIcon data-icon="inline-start" />
			{uiText("Sign in", "登录")}
		</ButtonSkeleton>
	);
}
