import { lstat, realpath } from "node:fs/promises";
import path from "node:path";

import { clipboard, shell, type Clipboard, type Shell } from "electron";

const SAFE_EXTERNAL_PROTOCOLS = new Set(["http:", "https:"]);

export function parseSafeExternalUrl(rawUrl: unknown): string | undefined {
	if (typeof rawUrl !== "string") return undefined;
	try {
		const url = new URL(rawUrl);
		return SAFE_EXTERNAL_PROTOCOLS.has(url.protocol) ? url.href : undefined;
	} catch {
		return undefined;
	}
}

export class ElectronShell {
	constructor(
		private readonly electronShell: Shell = shell,
		private readonly electronClipboard: Clipboard = clipboard,
	) {}

	async openExternal(rawUrl: unknown): Promise<boolean> {
		const url = parseSafeExternalUrl(rawUrl);
		if (!url) return false;
		try {
			await this.electronShell.openExternal(url);
			return true;
		} catch {
			return false;
		}
	}

	copyText(text: string): void {
		this.electronClipboard.writeText(text);
	}

	showItemInFolder(filePath: string): boolean {
		if (!filePath || /[\r\n]/.test(filePath)) return false;
		try {
			this.electronShell.showItemInFolder(filePath);
			return true;
		} catch {
			return false;
		}
	}

	/** Called only by main plugins after authorizing a document, never by a window. */
	async openDocument(filePath: string): Promise<boolean> {
		if (
			!path.isAbsolute(filePath) ||
			path.extname(filePath).toLowerCase() !== ".xlsx" ||
			/\p{Cc}/u.test(filePath) ||
			(process.platform === "win32" &&
				(filePath.startsWith("\\\\.\\") ||
					filePath.startsWith("\\\\?\\") ||
					filePath.slice(2).includes(":")))
		)
			return false;
		try {
			const canonical = await realpath(filePath);
			if (path.relative(filePath, canonical) !== "" || !(await lstat(canonical)).isFile())
				return false;
			return (await this.electronShell.openPath(canonical)) === "";
		} catch {
			return false;
		}
	}

	/** Moves a file or folder to the OS trash; false when the path was refused or the OS failed. */
	async trashItem(filePath: string): Promise<boolean> {
		if (!path.isAbsolute(filePath) || /[\r\n]/.test(filePath)) return false;
		try {
			await this.electronShell.trashItem(filePath);
			return true;
		} catch {
			return false;
		}
	}
}
