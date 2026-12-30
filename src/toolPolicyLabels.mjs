// 工具权限页面的中文显示层（P1-8）。
// 只负责「显示」：内部 mode（auto/ask/deny）与工具 ID 一律保持不变，
// 服务端 ToolPolicy.mjs 的校验值、请求体、落库字段完全不受影响。

export const POLICY_MODES = ['auto', 'deny'] // ask 假模式已删：权限全开，只有禁止是真边界

export const POLICY_LABELS = {
  auto: '自动执行',
  deny: '禁止执行',
}

export function policyLabel(mode) {
  return POLICY_LABELS[String(mode)] || String(mode || '')
}

// 顶部说明：整段中文化，不再出现 auto / ask / deny 这类开发者术语。
export const POLICY_HELP = '自动执行：工具直接运行 · 禁止执行：一律拒绝。权限全开，只有你明确禁止的才拦，模型无法绕过。'

// 工具 ID → 中文用途。ID 原样保留在页面上（便于对照日志），中文用途只是辅助说明。
const TOOL_PURPOSES = {
  autonomous_app_lock:'自主生活 · 试锁已选应用',
  autonomous_app_unlock:'自主生活 · 解除临时应用锁',
  phone_files_list:'手机文件 · 列出文件',
  phone_file_read:'手机文件 · 读取',
  phone_file_create:'手机文件 · 新建',
  phone_file_replace:'手机文件 · 修改',
  builtin_game_start:'游戏屋 · 开局',builtin_game_status:'游戏屋 · 存档进度',public_calendar:'公共小日历',
  sugar_jar:'糖罐 · 代码收藏',
  phone_widget_mount:'挂载互动桌面图标',
  mini_phone_desktop:'小手机 · 布置自己房间桌面',
  chat_send_image:'在聊天发送生成图片',
  chat_send_voice:'发送助手语音条',
  ledger_add: '共享记账 · 记一笔',
  ledger_add_entry: '共享记账 · 记一笔',
  ledger_list: '共享记账 · 查看账目',
  memory_search: '搜索长期记忆',
  memory_session_start:'记忆 · 换窗召回',
  memory_correct: '记忆 · 撤回更正',
  memory_supersede: '记忆 · 变迁',
  memory_append:'记忆 · 写回',
  memory_cleanup:'记忆 · 清理',
  memory_unresolved:'记忆 · 未解决清单',
  memory_thread_close:'记忆 · 会话收尾',
  worldbook_list: '世界书 · 列表',
  worldbook_read: '世界书 · 读取',
  worldbook_create: '世界书 · 新增条目',
  worldbook_update: '世界书 · 更新条目',
  worldbook_archive: '世界书 · 归档',
  worldbook_preview: '世界书 · 预览',
  context_diagnose: '上下文诊断',
  skill_list: 'SKILL 技能 · 列表',
  skill_read: 'SKILL 技能 · 取全文',
  skill_create: 'SKILL 技能 · 新建',
  skill_update: 'SKILL 技能 · 修改',
  skill_set_enabled: 'SKILL 技能 · 启停',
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
  incoming_call:'通话 · 来电响铃',schedule_incoming_call:'通话 · 定来电',
  life_workflow_list:'自主生活 · 看自己的工作流',
  life_workflow_create:'自主生活 · 新建工作流',
  life_workflow_update:'自主生活 · 改工作流/定下次唤醒',
  life_workflow_delete:'自主生活 · 删工作流',
  set_alarm:'自主生活 · 定一次醒来',
  followup_prefs:'自主生活 · 追问节奏',
  plan_note:'自主生活 · 计划便签',
  send_group_message:'自主生活 · 发群聊消息',
  web_search:'联网搜索',web_read:'自主读网页',open_web_page:'打开网页（私聊）',get_weather:'查天气',
  qijian_capabilities:'能力清单',qijian_tool_lookup:'查找工具目录',qijian_tool_describe:'读取工具定义',qijian_tool_execute:'执行已发现工具',
  autonomous_app_lock_status:'查岗 · 查应用锁状态',
  workspace_list:'工作区 · 列目录',workspace_read:'工作区 · 读文件',workspace_search:'工作区 · 搜索',
  workspace_write:'工作区 · 写文件',workspace_replace:'工作区 · 修改文件',workspace_delete:'工作区 · 删除',
  workspace_git:'工作区 · Git 查看',workspace_git_commit:'工作区 · Git 提交',workspace_exec:'工作区 · 执行命令',
  theme_pack_list:'主题包 · 列表',theme_pack_apply:'主题包 · 应用',theme_pack_save:'主题包 · 保存并应用',
}

export function toolPurpose(toolId) {
  const id = String(toolId || '')
  if (TOOL_PURPOSES[id]) return TOOL_PURPOSES[id]
  // 未登记的工具（含 MCP 动态工具）不编造用途：返回空串，UI 只显示原始 ID。
  return ''
}
