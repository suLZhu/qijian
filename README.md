# 栖间 · 私人 AI 聊天与陪伴

栖间是一个以 Android 为主、也可在浏览器运行的 AI 前端。默认使用本机模式，不必部署服务器。**本机模式不等于离线生成**：聊天、语音和生图等网络请求仍会发给你配置的模型渠道。可选服务器连接用于同步，未连接时不把会话同步到栖间服务器。

- **第一次用、换机或从 Operit 搬家**：[栖间使用说明](docs/USER_GUIDE.md)，与 App 里的「设置 → 备份、诊断、说明 → 使用说明」共用一份。
- **本分支验收说明：** [5.84-test 验收速查](docs/USER_GUIDE.md#584-test-验收速查)。先核对验收包上的版本；源码更新不表示安装包已经发出。
- **看当前安装版本**：进 App「设置 → 备份、诊断、说明 → 使用说明」。GitHub 上的开发分支不代表已安装的 APK。
- **分支**：`main` 保留稳定版本，`develop` 是日常迭代和测试包来源。安装验收包前先备份；升级尽量同签名覆盖安装，不先卸载或清数据。

## 能做什么

| 功能 | 入口或特点 |
| --- | --- |
| 聊天和语音 | 双窗进入对应助手；支持多个会话、流式回复、图片与文件、语音条、表情包。模型支持视觉时才能读图。语音与通话需要相应权限和模型配置。 |
| 模型与工具 | 在「模型渠道」配 API、订阅或聚合线路，在「模型功能」按助手配语音、听觉和生图。GPT、Grok 支持新增订阅授权；Claude、Gemini 暂走 API。世界书、MCP、SKILL 按助手选择，调用能力以模型和渠道为准。 |
| 记忆和小手机 | 聊天原文尽量全留本机，每轮只带最近 12 条；本地历史索引+自动预检+自主检索工具可跨窗查很久以前的原话，不依赖长期记忆是否写入。「记忆管理」维护候选、已生效和归档记录，重复提及会生成候选推助手判断；「记忆回廊」供搜索回看。夜梦回响是文学夜记非事实。私人相册与小组件在小手机；情绪状态在聊天顶栏小人的状态小卡里看。 |
| 第二屏和自动化 | 主页左滑进入小手机，底部有 2×2 小日历；快捷栏可直达聊天室；朋友圈入口已去掉、旧数据保留；工作流已退役：定时改助手自定闹钟（每日固定时间探索、早上天气）+ 哨兵查岗，旧工作流可一键转自定闹钟、数据保留。自主生活使用独立开关。 |
| 外观和诊断 | 内置花笺、我的蜡笔本和晴空电台；可导入外部主题包。AI 用量按助手及实际渠道核对；请求问题看「问题诊断」或「工具看板」。 |
| 备份和搬家 | 模型、世界书、MCP 或整体备份；聊天和记忆可按助手分项恢复，备份携带销毁标记，已销毁条目不被旧备份带回。Operit 聊天、记忆各自导入，确认助手后，导入的 Operit 记忆直接生效并参与召回治理。 |

## 开发与验收

当前 CI 使用 Node.js 22、JDK 21、Android SDK 36。命令从仓库根目录运行：

```sh
npm ci
npm run dev
npm test
npm run build
```

浏览器回归见 [Browser regression suites](docs/browser-regression.md)，安卓实测见 [真机验收清单](docs/android-test-checklist.md)。浏览器模拟并不替代真机、系统权限或真实模型渠道测试。

Android Debug APK（需已安装 JDK 和 Android SDK）：

```sh
npm run android:sync
cd android
./gradlew assembleDebug
```

Windows 最后一行用 `gradlew.bat assembleDebug`。产物位于 `android/app/build/outputs/apk/debug/`。发布前核对包版本号、applicationId 与签名，不覆盖稳定发布的 APK。

## 项目文件

- `src/`：React 界面、本机数据与应用逻辑；`src/server.mjs`、`src/server/` 是可选的服务端。
- `android/`：Capacitor Android 壳与系统能力桥接。
- `tests/`：单元、集成与浏览器用例；`docs/`：使用与验收说明。

进一步阅读：[可选服务器部署](docs/deployment.md) · [工作流](docs/workflows.md) · [记忆隐私与恢复](docs/memory-privacy-and-recovery.md) · [主题包验收](docs/theme-pack-checklist.md) · [订阅渠道](docs/subscription-access.md)。
