/**
 * 栖间页面入口注册表。
 *
 * 一级目录顺序由下方列表统一管理。
 * 增减设置入口，只需修改此注册表；
 * 实际功能内容在对应组件中实现，不通过追加覆盖 CSS 来改变布局。
 */
export const maintenanceSettingsSection = '备份、诊断、说明'

export const settingItems = [
  ['外观与主题','主题包、背景'],
  ['聊天与消息','聊天展示、思考、信息注入、表情包管理、工具调用'],
  ['供应商与订阅','中转、订阅账号、聚合线路'],
  ['模型功能','生图、语音、听觉'],
  ['AI 用量账本','助手、站点、模型消费记录'],
  ['世界书与 MCP','世界书、MCP、SKILL'],
  ['记忆管理','记忆查看、检索、整理'],
  ['工作流','定时触发、主动消息与自主生活'],
  ['安卓原生设置','通知、助手文件、应用锁、设备权限与后台运行'],
  [maintenanceSettingsSection,'备份与恢复、问题诊断、工具看板、使用说明、关于栖间'],
] as const

export type SettingsSection = (typeof settingItems)[number][0]

/** 只覆盖一级目录显示名；路由与入口元数据保持不变。 */
export const settingsDirectoryLabels: Partial<Record<SettingsSection,string>> = {
  '外观与主题':'外观',
  '聊天与消息':'聊天展示',
  '供应商与订阅':'模型渠道',
  'AI 用量账本':'AI 用量',
  '安卓原生设置':'安卓权限',
}

/** 二级页面和需要独立选择助手的功能统一登记。 */
export const settingTabs: Record<string, readonly string[]> = {
  '外观与主题':['全局主题','助手主题'],
  '模型功能':['生图','语音','听觉'],
  'AI 用量账本':['Token 金额','Token 使用明细'],
  '聊天与消息':['聊天展示','信息注入','表情包管理','工具调用'],
  '工作流':['工作流','自主生活'],
  '世界书与 MCP':['世界书','MCP','SKILL'],
  [maintenanceSettingsSection]:['备份与恢复','问题诊断','工具看板','使用说明','关于栖间'],
}
export const assistantSettingTabs = new Set(['信息注入','助手主题','生图','语音','听觉','SKILL','记忆管理','自主生活','工具看板','Token 金额','Token 使用明细'])
