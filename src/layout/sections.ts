/**
 * 栖间页面入口注册表。
 *
 * 已通过验收的一级页面布局保持不动。
 * 增减二级设置入口，只需修改这个列表；
 * 实际功能内容在对应组件中实现，不通过追加覆盖 CSS 来改变布局。
 */
export const settingItems = [
  ['外观与主题','主题包、背景'],
  ['供应商与订阅','中转、订阅账号'],
  ['模型功能','聊天模型、生图、视频、语音、听觉'],
  ['聊天与消息','聊天展示、思考、信息注入'],
  ['世界书与 MCP','世界书、MCP、SKILL'],
  ['记忆管理','记忆查看、检索、整理'],
  ['工具与扩展','工具开关、调用轮数、应用锁'],
  ['主动任务','定时任务、自主生活'],
  ['安卓原生设置','通知、文件、设备权限、后台运行'],
  ['数据与连接','备份与恢复、可选云同步'],
  ['诊断与维护','请求诊断、工具看板、缓存'],
  ['AI 用量账本','助手、站点、模型消费记录'],
  ['关于栖间','版本、更新、使用说明']
] as const

export type SettingsSection = (typeof settingItems)[number][0]

/** 二级页面和需要独立选择助手的功能统一登记。 */
export const settingTabs: Record<string, readonly string[]> = {
  '外观与主题':['全局主题','助手主题'],
  '模型功能':['聊天模型','模型目录','生图','视频','语音','听觉'],
  '聊天与消息':['聊天展示','信息注入'],
  '世界书与 MCP':['世界书','MCP','SKILL'],
  '主动任务':['定时任务','自主生活'],
  '数据与连接':['备份与恢复','可选云同步'],
  '诊断与维护':['请求诊断','工具看板','缓存'],
}
export const assistantSettingTabs = new Set(['定时任务','自主生活','记忆管理','工具看板','SKILL','助手主题','听觉'])

export const settingGroups = [
  { title:'基础与外观', items:settingItems.filter(([name])=>['外观与主题','聊天与消息'].includes(name)) },
  { title:'模型与对话', items:settingItems.filter(([name])=>['供应商与订阅','模型功能','AI 用量账本'].includes(name)) },
  { title:'记忆与扩展', items:settingItems.filter(([name])=>['世界书与 MCP','记忆管理','工具与扩展','主动任务'].includes(name)) },
  { title:'系统与关于', items:settingItems.filter(([name])=>['安卓原生设置','数据与连接','诊断与维护','关于栖间'].includes(name)) },
]
