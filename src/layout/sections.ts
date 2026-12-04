/**
 * 栖间页面入口注册表。
 *
 * 已通过验收的一级页面布局保持不动。
 * 增减二级设置入口，只需修改这个列表；
 * 实际功能内容在对应组件中实现，不通过追加覆盖 CSS 来改变布局。
 */
export const settingItems = [
  ['外观与主题','主题包、背景'],
  ['供应商与订阅','中转、订阅账号、聚合线路'],
  ['模型功能','生图、语音、听觉'],
  ['聊天与消息','聊天展示、思考、信息注入、工具调用'],
  ['世界书与 MCP','世界书、MCP、SKILL'],
  ['记忆管理','记忆查看、检索、整理'],
  ['工作流','定时任务、主动消息与自主生活'],
  ['应用锁','应用锁设置'],
  ['安卓原生设置','通知、文件、设备权限、后台运行'],
  ['数据与连接','备份与恢复、可选云同步'],
  ['诊断与维护','请求诊断、工具看板、Token 用量'],
  ['AI 用量账本','助手、站点、模型消费记录'],
  ['关于栖间','版本、更新、使用说明']
] as const

export type SettingsSection = (typeof settingItems)[number][0]

/** 只覆盖一级目录显示名；路由、子页标题与入口元数据保持不变。 */
export const settingsDirectoryLabels: Partial<Record<SettingsSection,string>> = {
  '外观与主题':'外观',
  '聊天与消息':'聊天展示',
  '供应商与订阅':'模型渠道',
  'AI 用量账本':'AI 用量',
  '安卓原生设置':'安卓权限',
  '数据与连接':'备份与同步',
  '诊断与维护':'诊断',
  '关于栖间':'关于',
}

/** 二级页面和需要独立选择助手的功能统一登记。 */
export const settingTabs: Record<string, readonly string[]> = {
  '外观与主题':['全局主题','助手主题'],
  '模型功能':['生图','语音','听觉'],
  '聊天与消息':['聊天展示','信息注入','工具调用'],
  '工作流':['工作流','自主生活'],
  '世界书与 MCP':['世界书','MCP','SKILL'],
  '数据与连接':['备份与恢复','可选云同步'],
  '诊断与维护':['请求诊断','工具看板','Token 用量'],
}
export const assistantSettingTabs = new Set(['信息注入','助手主题','生图','语音','听觉','SKILL','记忆管理','自主生活','工具看板','AI 用量账本'])

export const settingGroups = [
  { title:'基础与外观', items:settingItems.filter(([name])=>['外观与主题','聊天与消息'].includes(name)) },
  { title:'模型与对话', items:settingItems.filter(([name])=>['供应商与订阅','模型功能','AI 用量账本'].includes(name)) },
  { title:'记忆与扩展', items:settingItems.filter(([name])=>['世界书与 MCP','记忆管理','工作流','应用锁'].includes(name)) },
  { title:'系统与关于', items:settingItems.filter(([name])=>['安卓原生设置','数据与连接','诊断与维护','关于栖间'].includes(name)) },
]
