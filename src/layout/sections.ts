/**
 * 栖间设置入口注册表（215）。
 *
 * 设置首页是开放式 2 列十字细线格，共 15 格一屏直达（2 列顺排，「记忆」与「生活日常」同排，末格「说明」单独占半行）；
 * 顺序与文案以顾惟清单为准，逐字不改。13 格是独立子页（单行顶栏），
 * 「模型管理」「生活日常」是聚合子页（保留单层紧凑页签）。
 * 实际功能内容在对应组件中实现，不通过追加覆盖 CSS 来改变布局。
 */
export const settingsGridItems = [
  '全局主题','聊天展示',
  '表情包','Token量',
  '模型管理','世界书',
  'MCP','SKILL',
  '记忆',
  '生活日常','权限',
  '备份','诊断',
  '工具看板','说明',
] as const

export type SettingsSection = (typeof settingsGridItems)[number]

/** 聚合子页的单层页签；不在此表的 13 格均为独立子页，无页签栏。 */
export const aggregateSettingTabs: Record<string, readonly string[]> = {
  '模型管理':['供应商','生图','语音','听觉'],
  '生活日常':['工作流','自主生活'],
}

/** 内容按助手区分、顶栏右侧保留 ⇄ 助手名的页面/页签。 */
export const assistantSettingTabs = new Set([
  '聊天展示','世界书','SKILL','记忆','权限','工具看板','Token量',
  '生图','语音','听觉','自主生活',
])
