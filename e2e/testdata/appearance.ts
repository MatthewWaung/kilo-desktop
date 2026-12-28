/** Settings > Appearance text-size controls (mirrors the app's 12–18px range and defaults). */
export type TextSizeSetting = {
	id: "ui" | "chat";
	title: string;
	resetLabel: string;
	cssVar: string;
	defaultPx: number;
};

const interfaceTextSize: TextSizeSetting = {
	id: "ui",
	title: "Interface text size",
	resetLabel: "Reset interface text size",
	cssVar: "--app-ui-text-size",
	defaultPx: 14,
};

const chatTextSize: TextSizeSetting = {
	id: "chat",
	title: "Chat text size",
	resetLabel: "Reset chat text size",
	cssVar: "--app-chat-text-size",
	defaultPx: 15,
};

export const appearanceData = {
	domainId: "kilo.shell/appearance",
	ownerId: "kilo.shell",
	/** `DEFAULT_APPEARANCE` in kilo.shell's contracts. */
	defaults: {
		source: "light",
		themeId: "kilo",
		accentId: "theme",
		sidebarVibrancy: true,
		textSizes: { ui: interfaceTextSize.defaultPx, chat: chatTextSize.defaultPx },
	},
	// The default Light theme uses 64% glass opacity.
	sidebarVibrancy: {
		cssVar: "--shell-glass-opacity",
		onOpacity: "64%",
		offOpacity: "100%",
		// <html> paints the sidebar colour at that opacity; the alpha is dropped when opaque.
		translucentBackground: /\/ 0\.64\)$/,
		opaqueBackground: /^(?:rgb\([^)]*\)|color\(srgb [\d.]+ [\d.]+ [\d.]+\))$/,
	},
	textSizeRange: { minPx: 12, maxPx: 18 },
	// Each slider paired with the one it must leave alone.
	textSizeSettings: [
		{ setting: interfaceTextSize, other: chatTextSize },
		{ setting: chatTextSize, other: interfaceTextSize },
	],
} as const;

export const px = (size: number): string => `${size}px`;

export type ColorTheme = {
	id: string;
	name: string;
	/** The theme's background as sRGB channels. */
	background: number[];
};

export type AccentColor = {
	id: string;
	name: string;
	/** As the browser reports computed colours (slider fill; also the ring unless `ringRgb` is set). */
	rgb: string;
	/** Ring colour (selected theme card, slider thumb) when the theme sets its own ring; defaults to `rgb`. */
	ringRgb?: string;
};

/** Settings > Appearance color theme and accent controls, as seen in the default Light theme. */
export const colorThemeData = {
	accentColor: {
		selectedThemeCard: "light",
		// "Theme" shows a label instead of a colour, so its expected colour (Kilo's own accent) lives
		// here; the custom accents are read from their swatches.
		theme: {
			id: "theme",
			name: "Theme",
			rgb: "rgb(10, 10, 10)",
			ringRgb: "rgb(115, 115, 115)",
		} satisfies AccentColor,
	},
} as const;
