import { CircleAlertIcon, LogInIcon, LogOutIcon, SettingsIcon, UserIcon } from "lucide-react";

import { KernelOs } from "@kilo-desktop/kernel";
import { useContextKey, useDomainObject, useDomainObjectState } from "@kilo-desktop/kernel/web";
import { Models, MORECUP_PROVIDER, type ModelsState } from "@kilo-desktop/plugin-core/contracts";
import { uiText } from "@kilo-desktop/ui/lib/locale";
import { Spinner } from "@kilo-desktop/ui/components/spinner";
import { Avatar, AvatarFallback } from "@kilo-desktop/ui/components/avatar";
import { Button } from "@kilo-desktop/ui/components/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuGroup,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "@kilo-desktop/ui/components/dropdown-menu";
import {
	SidebarMenu,
	SidebarMenuButton,
	SidebarMenuItem,
} from "@kilo-desktop/ui/components/sidebar";
import { Skeleton } from "@kilo-desktop/ui/components/skeleton";

import { MORECUP_SETUP_DIALOG, Navigation } from "../../contracts";
import {
	ACCOUNT_SETTINGS_SECTION,
	activeOrganizationName,
	initialsFor,
	resolveOrganizationAccess,
	type DeviceSignInStatus,
} from "./kilo-account";
import { useKiloAccount } from "./use-kilo-account";
import { useTermsAcceptance } from "./use-terms-acceptance";

const MORECUP_DASHBOARD_URL = "https://www.morecupai.com/dashboard";
const selectMoreCupConnected = (state: ModelsState) =>
	state.aiProviders[MORECUP_PROVIDER.aiProviderId]?.connected === true;
const selectCustomProviderConnected = (state: ModelsState) =>
	Object.values(state.aiProviders).some(
		(provider) => provider.connected && provider.source === "custom",
	);

/** Device sign-in statuses where the panel on the Account settings page owns the UI. */
const ACTIVE_DEVICE_SIGN_IN: readonly DeviceSignInStatus[] = [
	"initiating",
	"waiting",
	"confirming",
	"finishing",
];

function AccountSkeleton() {
	return (
		<SidebarMenu>
			<SidebarMenuItem>
				<div
					className="flex h-8 min-w-0 items-center gap-2 px-2"
					data-qa-id="sidebar-kilo-account-loading"
					role="status"
					aria-label={uiText("Loading account", "正在加载账户")}
					aria-busy="true"
				>
					<Skeleton className="size-[22px] shrink-0 rounded-full" />
					<Skeleton className="h-3.5 w-24 max-w-full" />
				</div>
			</SidebarMenuItem>
		</SidebarMenu>
	);
}

/**
 * The account entry at the foot of the left sidebar, drawn by the frame.
 * Connected MoreCup users get a dashboard shortcut instead of the Kilo account entry.
 * Otherwise pending terms take precedence because the account server starts after acceptance.
 * Hide the ordinary sign-in shortcut when a custom provider is connected, but
 * leave Account settings, recovery actions, and signed-in accounts available.
 * Otherwise offer one-click device sign-in. A failed profile load links to the
 * Account settings page, which owns retry and logout for that state.
 * Shows a stable account-row skeleton while auth or profile state is pending,
 * and renders nothing when Kilo is unavailable.
 */
export function SidebarAccount() {
	const navigation = useDomainObject(Navigation);
	const os = useDomainObject(KernelOs);
	const moreCupConnected = useDomainObjectState(Models, selectMoreCupConnected);
	const customProviderConnected = useDomainObjectState(Models, selectCustomProviderConnected);
	const desktop = useContextKey("kernel/desktop");
	const terms = useTermsAcceptance();
	const auth = useKiloAccount();
	const openSettings = (section?: string) =>
		void navigation?.methods.openSettings(section ? { section } : {}).catch(() => undefined);
	const openAccountSettings = () => openSettings(ACCOUNT_SETTINGS_SECTION);

	if (moreCupConnected) {
		return (
			<Button
				type="button"
				variant="outline"
				className="min-w-0 flex-1"
				disabled={!os}
				onClick={() =>
					void os?.methods.openExternal({ url: MORECUP_DASHBOARD_URL }).catch(() => undefined)
				}
				data-qa-id="sidebar-morecup-usage"
			>
				<span className="truncate">{uiText("View quota and usage", "查看额度和用量")}</span>
			</Button>
		);
	}

	if (desktop && terms.pending) {
		return (
			<Button
				type="button"
				variant="outline"
				className="mr-3 min-w-0 flex-1"
				onClick={() =>
					void navigation?.methods
						.openDialog({ dialog: MORECUP_SETUP_DIALOG })
						.catch(() => undefined)
				}
				data-qa-id="sidebar-morecup-connect"
			>
				{uiText("Connect MoreCup AI", "连接 MoreCup AI")}
			</Button>
		);
	}
	if (auth.connectionUnavailable) return null;
	if (auth.isLoading || auth.signedIn === null) return <AccountSkeleton />;

	if (ACTIVE_DEVICE_SIGN_IN.includes(auth.deviceSignIn.status)) {
		return (
			<Button
				type="button"
				variant="outline"
				className="min-w-0 flex-1"
				onClick={openAccountSettings}
				data-qa-id="sidebar-kilo-signing-in"
			>
				<Spinner data-icon="inline-start" aria-hidden="true" />
				{uiText("Signing in…", "正在登录…")}
			</Button>
		);
	}

	if (auth.signedIn === false) {
		const fenced = Boolean(auth.signOutError);
		const expired = auth.signInExpired;
		const finishSignOut = fenced || expired;
		const reconnect = auth.legacyAccount && !finishSignOut;
		if (customProviderConnected && !finishSignOut && !reconnect) return null;
		return (
			<Button
				type="button"
				variant={finishSignOut ? "default" : "outline"}
				className="min-w-0 flex-1"
				onClick={() => {
					if (finishSignOut) auth.signOut();
					else if (reconnect) auth.reconnect();
					else auth.signIn();
					openAccountSettings();
				}}
				data-qa-id={
					fenced
						? "sidebar-kilo-signout-retry"
						: expired
							? "sidebar-kilo-logout"
							: "sidebar-kilo-login"
				}
			>
				{finishSignOut ? (
					<LogOutIcon data-icon="inline-start" />
				) : (
					<LogInIcon data-icon="inline-start" />
				)}
				{fenced
					? uiText("Retry sign out", "重试退出")
					: expired
						? uiText("Sign out", "退出登录")
						: reconnect
							? uiText("Reconnect", "重新连接")
							: uiText("Sign in", "登录")}
			</Button>
		);
	}

	const profile = auth.profile?.profile;
	if (auth.signedIn !== true) return null;

	// Profile failed to load: the Account settings page renders the retry/logout
	// UI for this state, so route the user there instead of hiding the dock.
	if (!profile) {
		if (!auth.profileError) return <AccountSkeleton />;
		return (
			<Button
				type="button"
				variant="outline"
				className="min-w-0 flex-1"
				onClick={openAccountSettings}
				data-qa-id="sidebar-kilo-profile-error"
			>
				<CircleAlertIcon data-icon="inline-start" />
				{uiText("Account unavailable", "账户暂不可用")}
			</Button>
		);
	}

	const orgSwitchStatus = auth.organizationSwitch.status;
	if (
		orgSwitchStatus === "starting" ||
		orgSwitchStatus === "waiting" ||
		orgSwitchStatus === "finishing"
	) {
		return (
			<Button
				type="button"
				variant="outline"
				className="min-w-0 flex-1"
				onClick={openAccountSettings}
				data-qa-id="sidebar-kilo-authorizing-org"
			>
				<Spinner data-icon="inline-start" aria-hidden="true" />
				{uiText("Authorizing org…", "正在授权组织…")}
			</Button>
		);
	}

	const orgAccess = resolveOrganizationAccess(auth.profile);
	if (orgAccess.status === "needs_authorization" || orgAccess.status === "blocked") {
		return (
			<Button
				type="button"
				variant="outline"
				className="min-w-0 flex-1"
				onClick={openAccountSettings}
				data-qa-id="sidebar-kilo-org-required"
			>
				<CircleAlertIcon data-icon="inline-start" />
				{orgAccess.status === "blocked"
					? uiText("Org access blocked", "组织访问受限")
					: uiText("Authorize org", "授权组织")}
			</Button>
		);
	}

	const accountName = profile.name?.trim() || profile.email;
	const orgName = activeOrganizationName(auth.profile);
	const initials = initialsFor(profile.name, profile.email);

	return (
		<SidebarMenu>
			<SidebarMenuItem className="has-data-open:bg-sidebar-accent hover:bg-sidebar-accent rounded-md transition-colors">
				<DropdownMenu>
					<DropdownMenuTrigger
						render={
							<SidebarMenuButton
								aria-label={`Account menu for ${accountName}`}
								className="data-open:text-sidebar-accent-foreground h-8 w-full min-w-0 gap-2! px-2 hover:bg-transparent data-open:bg-transparent data-open:hover:bg-transparent"
								data-qa-id="sidebar-kilo-account"
							/>
						}
					>
						<Avatar className="size-[22px] after:hidden">
							<AvatarFallback className="text-2xs">{initials || <UserIcon />}</AvatarFallback>
						</Avatar>
						<div className="grid min-w-0 flex-1 text-left text-sm">
							<span className="truncate font-medium">{accountName}</span>
						</div>
					</DropdownMenuTrigger>
					<DropdownMenuContent side="top" align="start">
						<DropdownMenuGroup>
							<DropdownMenuLabel className="p-0 font-normal">
								<div className="flex items-center gap-2.5 px-1 py-1.5 text-left text-sm">
									<Avatar>
										<AvatarFallback>{initials || <UserIcon />}</AvatarFallback>
									</Avatar>
									<div className="grid min-w-0 flex-1 text-left text-sm leading-tight">
										<span className="truncate font-medium">{accountName}</span>
										<span className="text-muted-foreground truncate text-xs">{profile.email}</span>
										{orgName ? (
											<span
												className="text-muted-foreground truncate text-xs"
												data-qa-id="sidebar-kilo-org-name"
											>
												{orgName}
											</span>
										) : null}
									</div>
								</div>
							</DropdownMenuLabel>
						</DropdownMenuGroup>
						<DropdownMenuSeparator />
						<DropdownMenuGroup>
							<DropdownMenuItem onClick={() => openSettings()} data-qa-id="sidebar-kilo-settings">
								<SettingsIcon />
								{uiText("Settings", "设置")}
							</DropdownMenuItem>
							<DropdownMenuItem onClick={auth.signOut} data-qa-id="sidebar-kilo-logout">
								<LogOutIcon />
								{uiText("Sign out", "退出登录")}
							</DropdownMenuItem>
						</DropdownMenuGroup>
					</DropdownMenuContent>
				</DropdownMenu>
			</SidebarMenuItem>
		</SidebarMenu>
	);
}
