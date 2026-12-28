import type { PluginSdk } from "@kilo-desktop/kernel";

import { Dialog } from "../../contracts";
import { MoreCupDialog } from "./MoreCupDialog";

export function activateAiProviders(sdk: PluginSdk): void {
	sdk.extensions.implement(Dialog, "morecup", MoreCupDialog);
}
