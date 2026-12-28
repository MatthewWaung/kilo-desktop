/** The renderer declares its language before the plugins load. */
export function isSimplifiedChinese(): boolean {
	const language = globalThis.document?.documentElement.lang.toLowerCase();
	return language === "zh-cn" || language === "zh-hans" || language === "zh";
}

export function uiText(english: string, chinese: string): string {
	return isSimplifiedChinese() ? chinese : english;
}
