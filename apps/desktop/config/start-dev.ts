import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";

import { DEV_RELAUNCH_FILE_ENV, takeDevRelaunch } from "./dev-relaunch.js";

// Runs `electron-forge start` and starts it again whenever the app asks to
// relaunch (see dev-relaunch.ts), so Restart works in development.
const forgeCli = createRequire(import.meta.url).resolve(
	"@electron-forge/cli/dist/electron-forge.js",
);
const FORGE_APP_ARGS = ["--remote-debugging-port=9222"];
const SAFE_MODE_SWITCH = "--safe-mode";
const requestFile = path.join(tmpdir(), `kilo-dev-relaunch-${process.pid}.json`);
const freshProfile =
	process.env.KILO_DEV_FRESH === "1" ? mkdtempSync(path.join(tmpdir(), "kilo-dev-fresh-")) : null;
const freshEnv = freshProfile
	? {
			XDG_CONFIG_HOME: path.join(freshProfile, "config"),
			XDG_DATA_HOME: path.join(freshProfile, "data"),
			XDG_CACHE_HOME: path.join(freshProfile, "cache"),
			XDG_STATE_HOME: path.join(freshProfile, "state"),
			KILO_TEST_HOME: path.join(freshProfile, "home"),
			ANACONDA_SKIP_KEYRING: "1",
		}
	: {};
if (freshProfile) {
	FORGE_APP_ARGS.push(`--user-data-dir=${path.join(freshProfile, "desktop")}`);
	process.stdout.write(`Fresh Kilo Dev data: ${freshProfile}\n`);
}

let stopping = false;
let child: ReturnType<typeof spawn> | undefined;

for (const signal of ["SIGINT", "SIGTERM"] as const) {
	process.on(signal, () => {
		stopping = true;
		child?.kill(signal);
	});
}
process.on("exit", () => rmSync(requestFile, { force: true }));

function start(safeMode: boolean): void {
	rmSync(requestFile, { force: true });
	child = spawn(
		process.execPath,
		[forgeCli, "start", "--", ...FORGE_APP_ARGS, ...(safeMode ? [SAFE_MODE_SWITCH] : [])],
		{
			stdio: "inherit",
			env: { ...process.env, ...freshEnv, [DEV_RELAUNCH_FILE_ENV]: requestFile },
		},
	);
	child.on("exit", (code, signal) => {
		const relaunch = stopping ? undefined : takeDevRelaunch(requestFile);
		if (relaunch) start(relaunch.safeMode);
		else process.exit(code ?? (signal ? 1 : 0));
	});
}

start(false);
