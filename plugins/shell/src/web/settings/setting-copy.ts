import { isSimplifiedChinese } from "@kilo-desktop/ui/lib/locale";

const titles: Readonly<Record<string, string>> = {
	"kilo.shell/general": "通用",
	"kilo.work-sessions/notifications": "通知",
	"kilo.work-sessions/cleanup": "清理",
	"kilo.marketplace/kilo-marketplace": "助手行为",
	"kilo.local-inference/local-model-server": "本地模型服务",
	"kilo.environments/environments": "Conda 环境",
	"kilo.notebook/notebooks": "笔记本",
	"kilo.developer/tools": "开发者工具",
	"kilo.shell/ai": "AI",
	"kilo.chat/chat-modes": "聊天",
	"kilo.shell/about": "关于",
	"kilo.shell/account": "账户",
	"kilo.shell/appearance": "外观",
	"kilo.shell/keyboard-shortcuts": "快捷键",
	"kilo.shell/privacy": "隐私",
	"kilo.shell/ai-providers": "AI 服务商",
	"kilo.shell/user-plugins": "插件",
	"kilo.shell/external-ai-apps": "外部 AI 应用",
	"kilo.shell/theme": "主题",
	"kilo.shell/color-theme": "配色方案",
	"kilo.shell/accent-color": "强调色",
	"kilo.shell/sidebar-vibrancy": "侧边栏透明效果",
	"kilo.shell/interface-text-size": "界面字号",
	"kilo.shell/chat-text-size": "聊天字号",
	"kilo.shell/usage-analytics": "共享使用统计和崩溃报告",
	"kilo.shell/kilo-account": "Kilo 账户",
	"kilo.shell/add-ai-provider": "添加 AI 服务商",
};

const descriptions: Readonly<Record<string, string>> = {
	"kilo.shell/about": "查看应用版本、管理更新和查找日志。",
	"kilo.shell/account": "查看登录状态并管理账户。",
	"kilo.shell/appearance": "调整 Kilo 在这台设备上的外观。",
	"kilo.shell/keyboard-shortcuts": "查看、修改或停用快捷键。",
	"kilo.shell/privacy": "管理这台设备的使用统计和崩溃报告。",
	"kilo.shell/ai-providers": "选择模型的服务商。",
	"kilo.shell/user-plugins": "使用个人插件目录中安装的插件。",
	"kilo.shell/external-ai-apps": "允许 Cursor、Claude Code 等应用使用 Kilo Desktop 的工具。",
};

/** Translate only known contributions, preserving names from other plugins. */
export function settingTitle(entry: { key: string; metadata: { title: string } }): string {
	return isSimplifiedChinese() ? (titles[entry.key] ?? entry.metadata.title) : entry.metadata.title;
}

export function sectionDescription(entry: {
	key: string;
	metadata: { description?: string | undefined };
}) {
	return isSimplifiedChinese()
		? (descriptions[entry.key] ?? entry.metadata.description)
		: entry.metadata.description;
}
