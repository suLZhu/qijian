// 工具权限页面的中文显示层（P1-8）。
// 只负责「显示」：内部 mode（auto/ask/deny）与工具 ID 一律保持不变，
// 服务端 ToolPolicy.mjs 的校验值、请求体、落库字段完全不受影响。

export const POLICY_MODES = ['auto', 'ask', 'deny']

export const POLICY_LABELS = {
  auto: '自动执行',
  ask: '执行前询问',
  deny: '禁止执行',
}

export function policyLabel(mode) {
  return POLICY_LABELS[String(mode)] || String(mode || '')
}

// 顶部说明：整段中文化，不再出现 auto / ask / deny 这类开发者术语。
export const POLICY_HELP = '自动执行：工具直接运行 · 执行前询问：每次先等你批准 · 禁止执行：一律拒绝。权限由服务端强制生效，模型无法绕过。'

// 工具 ID → 中文用途。ID 原样保留在页面上（便于对照日志），中文用途只是辅助说明。
const TOOL_PURPOSES = {
  autonomous_app_lock:'自主生活 · 试锁已选应用',
  autonomous_app_unlock:'自主生活 · 解除临时应用锁',
  phone_files_list:'手机文件 · 列出文件',
  phone_file_read:'手机文件 · 读取',
  phone_file_create:'手机文件 · 新建',
  phone_file_replace:'手机文件 · 修改',
  sugar_jar:'糖罐 · 代码收藏',
  phone_widget_mount:'挂载互动桌面图标',
  mini_phone_desktop:'小手机 · 布置自己房间桌面',
  chat_send_image:'在聊天发送生成图片',
  chat_send_voice:'发送助手语音条',
  ledger_add: '共享记账 · 记一笔',
  ledger_add_entry: '共享记账 · 记一笔',
  ledger_list: '共享记账 · 查看账目',
  memory_search: '搜索长期记忆',
  memory_add: '新增长期记忆',
  memory_list: '记忆维护 · 列自己的长期记忆',
  memory_read: '记忆维护 · 读一条记忆全文与版本',
  memory_correct: '记忆维护 · 纠正一条记忆',
  memory_supersede: '记忆维护 · 新值取代旧值',
  memory_merge: '记忆维护 · 合并重复记忆',
  memory_archive: '记忆维护 · 归档记忆',
  memory_restore: '记忆维护 · 恢复/回滚记忆',
  memory_summary_edit: '记忆维护 · 改摘要',
  memory_conflict_scan: '记忆维护 · 冲突扫描',
  memory_reindex: '记忆维护 · 索引校验',
  memory_batch_edit: '记忆维护 · 批量预览修改',
  memory_recall_debug: '记忆维护 · 召回调试',
  worldbook_search: '搜索世界书',
  worldbook_create_entry: '世界书 · 新增条目',
  worldbook_update_entry: '世界书 · 更新条目',
  worldbook_search_entries: '世界书 · 搜索条目',
  worldbook_list: '世界书 · 列表',
  worldbook_read: '世界书 · 读取',
  worldbook_create: '世界书 · 新增条目',
  worldbook_update: '世界书 · 更新条目',
  worldbook_archive: '世界书 · 归档',
  worldbook_preview: '世界书 · 预览',
  context_diagnose: '上下文诊断',
  study_room: '书房 · 自己的日记灵感草稿作品',
  coread_shelf: '共读小屋 · 共同书架',
  coread_read: '共读小屋 · 按章读书',
  coread_progress: '共读小屋 · 阅读进度',
  coread_annotate: '共读小屋 · 批注与回复',
  coread_review: '共读小屋 · 书评与读书笔记',
  candy_cabinet: '糖果柜 · 自己的柜子装修层板装饰',
  candy_jar: '糖果柜 · 自己的糖罐',
  candy_collect: '糖果柜 · 把一句真话做成糖收藏',
  candy_piece: '糖果柜 · 自己的糖与背面感想',
  candy_random: '糖果柜 · 随机摸一颗糖',
  private_album: '相册 · 自己存图与分享单件',
  workflow_create: '安排后台工作流',
  workflow_manage: '暂停或恢复助手工作流',
  workflow_list: '查看助手工作流',
}

export function toolPurpose(toolId) {
  const id = String(toolId || '')
  if (TOOL_PURPOSES[id]) return TOOL_PURPOSES[id]
  // 未登记的工具（含 MCP 动态工具）不编造用途：返回空串，UI 只显示原始 ID。
  return ''
}
