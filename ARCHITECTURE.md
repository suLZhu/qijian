# 空房子框架说明（Agent 化后，4.8）

## 本地模式（4.8 起默认）

`apiFetch()`（`src/apiBase.mjs`）在没有配置服务器地址时，把 `/api/*` 直接交给浏览器内的 `src/localBackend.mjs` 应答，**不发网络请求**：

```
/api/chat          直连上游 OpenAI 兼容接口（流式透传 + 时间注入 + 多 Key 换用）
/api/models        直连上游模型列表
/api/state         本地快照（localStorage，上限 4.5 MB）
/api/memory/*      记忆检索 + 治理记录（candidate/active/archived/rejected）+ transition + PATCH
/api/workspace/*   本机工作区
其他 /api/*        同源服务器的等价实现或明确报错
```

配置了服务器地址后自动回到「云端代理模式」，行为与之前一致；两种模式的数据互不影响。

本地模式下记忆相关模块（连通关系见下）：

- `memoryLocalOrganize.mjs`：本地规则整理，不调用模型。按「轮数 / 字数 / 天数」判断是否整理，只认「请记住」与明确偏好句式等可核对原句；积压从最旧一批排空（含归档会话），不跳过旧记录；另有静默维护（去重合并、空闲归档）。AI 提炼整理已下线，不接回；服务器模式另有手动云模型整理（确认费用、结果只进候选）。
- 本机夜记（`localDream.mjs`）：模板生成文学夜记，不联网、不做事实整固；画像/关联为存量数据，只读展示与召回。夜记不进事实记忆、不进历史索引的事实召回。
- `memoryModels.mjs`：向量模型槽位在用；`embedText()` 调 `/v1/embeddings`，`cosine()` 供记忆召回排序，失败退关键词。历史原文检索未做向量，靠词面/模糊/同义词。
- `historyIndex.mjs`：本地历史倒排索引（bigram+词+同义词扩展+IDF），内存态懒构建、增量同步，覆盖同一助手全部可访问聊天（含归档窗）；私密窗/私密消息/`memoryHistoryAllowed` 不允许的内容在 sync 时即排除，删除即移除。支持关键词、模糊、时间范围、role 组合查询；命中带证据锚点（sessionId/messageId/at/role）与 inject/searchable 注入分级。
- 自动预检：每轮结合当前消息+最近 6 轮检索，不要求回忆关键词；高相关注入 ≤5 条/约 2400 字，低相关舍弃；自然时间表达作范围过滤；有预检命中时跳过旧跨窗钩子（`oldChatHooks.mjs` 仍作兜底）。诊断记 `history_preflight`。
- 自主检索工具：`search_history` / `read_context` / `search_by_time` 常驻挂载不靠话术，只读免确认，单轮调用与结果字数有上限（历史工具专用 cap）；`conversation_search` 保留兼容。没命中≠没发生，提示词禁止编造。
- `repeatedMentions.mjs`：本地频次检测重复提及（≥3 次且跨窗或跨天），后台节流生成候选走现有候选通道，推给助手用 `memory_store_candidate` 判断存入或拒绝，用户也可在治理面板处理；同主题已有记录不再提议，拒绝即墓碑；私密/敏感不提议。服务器模式未接此推送（本地模式已通）。
- Latent/外置记忆库：经 MCP 接入（如 `latent_session_start` 开场召回），`latentWindowRecall.mjs` 防同一窗口重复开场调用；外置库与本机长期记忆、历史原文检索分工互补，不混写。原文回查不依赖外置或长期记忆写入成功。
- 上下文预算：轻量档最近 12 条+字数上限；`guardRequestBudget` 总预算 90k 字符封顶，优先裁 system 召回块并记诊断。
- 销毁与恢复：销毁留不含正文的标记（tombstone），备份携带、恢复时优先拦截旧包带回；本地模式已通，服务器模式销毁/备份未覆盖标记。

## 原则
- 这是独立的新项目，不修改 Kelivo，也不复用 Kelivo 的用户数据。
- 所有数据归属使用稳定 `assistantId`（如 `assistant-yanweixi`）；`displayName` 仅用于界面展示，改名不改变数据归属。身份由服务端根据运行记录确定，模型无法在工具参数里冒充其他人物。
- 暂时不绑定任何特定模型。模型通过 OpenAI-compatible adapter（`src/server/agent/OpenAICompatibleProvider.mjs`）非流式接入，工具循环需要完整的一轮 assistant 回复（含全部 tool_calls）才能执行。
- 先把数据结构、页面入口、权限边界和服务端接口稳定下来，再根据实际模型能力调整体验。

## 统一 Agent Runner

聊天、定时任务、主动唤醒共用同一条执行管线（`src/server/agent/`）：

```
AgentRunStore   运行记录（agent_runs，含 idempotency_key、conversation_id、task_id）
AgentRunner     ≤5 轮工具循环；AbortController 取消；身份/凭证服务端解析
ToolRegistry    内置工具（memory_search/memory_add/worldbook_search/ledger_list/ledger_add）；聊天工具循环另有定时任务工具（scheduled_task_list/create/manage，走 /api/tasks 与 /api/workflows/manage）
                + 按人物隔离、按连接命名空间化的 MCP 工具；单个 MCP 掉线不阻断运行
ToolExecutor    策略门（auto/ask/deny）→ tool_call_logs 落账 → 调用 → 终态 → 事件
ToolPolicy      每助手每工具的权限等级，服务端强制，模型无法绕过
ApprovalGate    ask 挂起；进程内 resolver，重启后旧挂起不可重放（只能清理）
AgentEventBus   run/round/tool 事件，SSE 推送给看板
TaskScheduler   到期任务原子认领（乐观锁），经同一 Runner 执行，绑定原 conversationId
ProactiveHeat   Jiwen 积温：elapsed×rate×mode 累积，满温 → wake → 统一 Runner
                → 答案经 deliver 回调投递收件箱；沉默/失败绝不假造消息
MemoryStore     记忆治理：candidate/active/archived/rejected 状态机 + 墓碑去重
                + Recall Ledger + FTS5(trigram) 只索引 active
MemoryAutoOrganize  服务器记忆整理：后台 tick 只做数据库维护，不启动模型任务；
                模型提炼仅用户在记忆面板手动触发（确认费用后经 Runner 提炼，
                结果只进候选区）。本地模式无此链路，只有规则整理。
OpenAICompatibleProvider  非流式 chat 适配器；上游失败统一包装为 502
fakeMcp.mjs     进程内 Fake MCP（echo/delayed_success/always_fail/write_once/
                requires_approval/large_result），仅供测试注入
```

### 硬规则
- 每次运行最多 5 个模型回合（`MAX_ROUNDS`，硬上限）。
- 工具失败以 `role=tool` 回传模型，由模型决定重试/换方法/如实说明；运行本身不因工具失败而崩溃。
- 写操作（`readOnly: false`）不自动重试；读操作最多一次自动重试。工具级超时 30 秒。
- `policy=ask` 的工具挂起等待用户批准/拒绝；拒绝结果以 `[未批准]` 回传模型；审批 5 分钟超时。
- 每次工具调用（含失败/取消/被拒）都写入 `tool_call_logs`，终态幂等、eventId 去重、Token 等秘密脱敏。
- `POST /api/agent/runs` 支持 `idempotencyKey`：同键返回原运行（`reused: true`），绝不重复执行写操作。
- 服务重启时把孤儿 `running` 运行标记为 `failed/SERVER_RESTART`，绝不永远转圈。

## 模块与状态

| 模块 | 当前框架 | 后续适配 |
|---|---|---|
| 房间/聊天 | 独立房间、多会话、流式请求、真实工具调用状态卡 | — |
| 人物设置 | 角色名称、描述、定义、开场白 | 角色卡导入导出 |
| 世界书 | 人物隔离、关键词/常驻条目召回 | 优先级、预算、导入导出 |
| 长期记忆 | 分类条目 + 治理状态机（候选/生效/归档/拒绝）、Recall Ledger、跳回来源会话、**本地规则整理 + 静默维护 + 本机夜记 + 可选向量召回 + 历史倒排索引/自动预检/自主检索三工具 + 重复提及候选 + 销毁标记**（服务器模式另有手动云模型整理；重复提及推送与销毁标记仅本地模式） | 外接 MemoryProvider、向量历史检索、生命周期粗粒度摘要 |
| 定时任务 | 持久化队列、到期扫描、原子认领、经 Runner 执行、绑定会话 | 重试策略细化 |
| MCP | 远程 Streamable HTTP、加密 Token、按人物隔离、审批策略、真实执行落账 | 超时分级、更多传输方式 |
| 主动生活 | Jiwen 积温、免打扰、收件箱投递、调试轨迹 | PWA/ntfy 推送、日记写入 |
| 供应商 / 模型 | 多供应商多 Key、OpenAI 兼容端点、模型编辑（模态/能力/上下文/内置工具）、模型测试卡片 | 更多厂商协议 |
| 外观 / 美化包 | tokens + 背景（色/图）+ 气泡 + 字体 + 图标；整机皮肤、背景取色（明暗自适应）、线性图标集 | 整套图标资源包、状态栏联动 |
| 工具调用看板 | 运行卡片、调用记录（7 态）、SSE、审批、策略、记忆治理 | — |
| 客厅/娱乐房 | 留言原型 / 模块入口 | 实时同步、按需接入 |

## 服务端接口（Agent 相关新增）
- `POST /api/agent/runs`（body 可含 `idempotencyKey`、`conversationId`）· `GET /api/agent/runs`
- `GET /api/agent/runs/:id`（运行 + 工具日志）· `POST /api/agent/runs/:id/cancel`
- `GET /api/agent/events`（SSE）· `GET/POST /api/agent/approvals`、`POST /api/agent/approvals/:logId`
- `GET/PUT /api/agent/policies`
- `GET /api/tool-logs`、`POST /api/tool-logs`、`PUT /api/tool-logs/:id`
- `GET /api/proactive`（含 heat）、`POST /api/proactive`（configure/wake/cool/dismiss）
- 记忆治理：`GET/POST /api/memory/records`、`GET /api/memory/records/:id`、`POST /api/memory/records/:id/transition`
- 记忆整理（服务器模式）：`GET/PUT /api/memory/auto-config`（策略 + 待整理状态）、`POST /api/memory/auto-config/run`（手动立即整理，忽略阈值，调用云模型；后台不自动跑）
- 本机工作区：`GET/PUT /api/workspace`（根目录 + 启用/写入/命令开关）、`POST /api/workspace/run`（list/read/search/write/replace/delete/git/git_commit/exec，路径强制限制在根目录内）
- 定时任务 `POST /api/tasks`、`POST /api/workflows/manage` 支持 `conversationId`

## 数据库迁移（全部幂等，可重复启动）
- `agent_runs`：`task_id`、`idempotency_key`（唯一索引）列自动补加。
- `scheduled_tasks`：`created_by`、`temporary`、`conversation_id` 列自动补加。
- `proactive_events`：`run_id` 列自动补加（PRAGMA 探测）。
- `tool_call_logs`：7 态迁移（success→succeeded、error→failed、超时 running→timed_out）。
- 身份迁移：`mcp_connections`/`api_keys`/`scheduled_tasks` 去除 person CHECK 约束并把中文名重映射为 id；快照 v2→v3（键换稳定 id），重复运行不复制不丢失。
- 新表：`tool_policies`、`proactive_settings`、`proactive_heat`、`memory_records`、`recall_ledger`、`memory_records_fts`（trigram）、`memory_auto_config`（每人一条整理策略 + 水位线）、`workspace_config`（每人一条本机工作区配置）。

## 数据与安全
- MCP Token 与模型 API Key 使用服务端 AES-256-GCM 加密；`AI_HOME_SECRET_KEY` 丢失后无法解密旧凭证。
- 远程 MCP 仅允许 HTTPS，拒绝本地/私有网络地址。
- 工具日志对 Token/Authorization/自定义请求头脱敏；参数默认只存安全摘要。
- 应用状态快照大小上限 2 MB；附件原文件暂未持久化上传。

## 测试与发布
```bash
npm run build      # tsc -b && vite build
npm run lint       # oxlint（0 error，少量 hooks 风格警告）
node --check src/server.mjs
npm test           # 全量 node:test（Agent 验收 / 记忆 / 备份 / 线路 / 本地后端 等 60+ 项）
```

发版：`package.json` 的 `version` 与 `android/app/build.gradle` 的 `versionName` / `versionCode` 一起改；`main` 上打 tag（如 `v4.8`）。

自动化测试用脚本化模型（fetch stub）+ 进程内 Fake MCP 驱动真实 Runner/Executor/审批门；真实模型 + 远程 MCP 的端到端验证仍待真实凭证。
