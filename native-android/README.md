# 栖间原生验证版

独立原生 Android 模块，包名为 `com.sulzhu.qijian.nativeprobe`。不使用 WebView，也不会读写旧栖间的应用私有目录；可与旧栖间同时安装。

## 能验证什么

- 双窗进入晏未晞、言朔各自的会话。
- 在系统文件选择器手动选栖间 JSON 聊天备份，或 32 MiB 以内带聊天的栖间整体备份。只导入两位助手的原文消息，按助手、会话和消息编号去重。不会导入模型密钥、附件或记忆。超限或格式错误会拒绝导入，不覆盖已有记录。
- SQLite 按时间和行号分页，聊天屏幕始终只显示最多 30 条，能向前、向后翻页。导入、读盘和网络都不在界面线程执行。
- 独立配置 HTTPS OpenAI 兼容 `/chat/completions` 接口，发送并保存非流式文字回复。API Key 仅保留在内存；发送时不上传导入的旧聊天，只带当前会话在本验证版中新聊的最近 12 条。当次网络失败会保留输入框中的草稿。
- 未接 Latent、应用记忆、MCP、旧主题与小手机，也没有实测用户的供应商账户。此包不是替换旧栖间的迁移包。

## 构建与检查

用 JDK 17 以上、Android SDK 36 与 Gradle 8.14.3，在本目录执行 `gradle assembleDebug`。

- `python3 checks/paging.py`：通过同一 SQL 验证 3,030 条记录下的分页索引、排序和助手隔离。
- `checks/NativeSmoke.java`：用 JDK 编译测试类和对应的 `NativeStore`、`NativeImport`、`ModelClient`；编译／运行 classpath 先放 Android 版 `org.json`（例如 Maven 坐标 `com.vaadin.external.google:android-json:0.0.20131108.vaadin1`），再放 SDK 的 `android.jar`。只验证导入和接口数据格式，不发真实模型请求。
